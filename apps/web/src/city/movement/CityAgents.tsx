import { useFrame, useThree } from "@react-three/fiber";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type Clock, Group } from "three";
import type { Surface } from "../../data/capabilities.ts";
import { useData } from "../../data/react.ts";
import { type DataStore, dataStore } from "../../data/store.ts";
import { type AnchorSource, worldAnchors } from "../../overlays/host/index.ts";
import { getSettingsStore } from "../../overlays/settings/store.ts";
import { debugHookRequested } from "../../testHooks.ts";
import { createAgentWords, type ProjectsSource, storeProjects } from "../../wiring/agentWords.ts";
import { AgentsLayer } from "../agents/index.ts";
import { agentLabel } from "../agents/label.ts";
import { buildLabelEntries } from "../agents/labelEntries.ts";
import type { AgentLabelEntry, AgentView, Placement } from "../agents/types.ts";
import { troubleDetail } from "../attention/detail.ts";
import { breakSpots, useBreakPlan } from "../breaks/usePlan.ts";
import { crewAttribution } from "../crew/attention/attribution.ts";
import { useAttributedView } from "../crew/strict-attribution/index.ts";
import {
  drawnHelpers,
  movingSessions,
  restingSessions,
  walkingHelpers,
} from "../crew/subagents/bodies.ts";
import { TeamDecorations } from "../crew/teams/TeamDecorations.tsx";
import { CITY_LAYOUT } from "../layout/index.ts";
import { presentationEpoch } from "../runtime/epoch.ts";
import { rebuildPresentation } from "../runtime/rebuild.ts";
import { agentAnchorId } from "./AgentLabels.tsx";
import { crewLabelEntries, type LabelStore, labelRows, movementLabels } from "./labels.ts";
import { type LineCount, type LineCountStore, movementLineCounts } from "./lineCounts.ts";
import { buildModels, listEntries } from "./models.ts";
import { CONFIRM_MS, createNavigator, type NavAgent, type Navigator } from "./navigator.ts";
import { RouteLines } from "./RouteLines.tsx";
import { loadActivityAreas, usePrefersReducedMotion } from "./settings.ts";
import { countedInLine, lineEnd, silhouettes } from "./silhouette.ts";
import { drawnWays } from "./ways.ts";
import { wobbleOffset } from "./wobble.ts";

const covers = silhouettes(CITY_LAYOUT);
/** For what is worn by one with no body. */
const OUT_OF_SIGHT: Placement = { x: 0, y: -1000, z: 0, heading: 0 };
/** Over the heads of those a line's count stands for. */
const COUNT_HEIGHT = 3.4;

export interface CityAgentsProps {
  store?: DataStore;
  anchors?: AnchorSource;
  labels?: LabelStore;
  lineCounts?: LineCountStore;
  /** Where one city shows several projects: the project of each agent, for its colour. */
  projectOf?: ((agentId: string) => string | undefined) | undefined;
  /** The projects the labels' words are read from, where `store` does not hold them as they are. */
  wordsFrom?: ProjectsSource | undefined;
  /** What the page is: a watch is given no recorded text. */
  surface: Surface;
  /** Overrides the system preference (the settings panel will pass its own). */
  reducedMotion?: boolean;
}

function localStorageOrNull(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The navigation clock between two frames, read without moving it: `getElapsedTime` would take
 * the time since the last frame out of the next one's delta.
 */
const navNow = (clock: Clock) =>
  (clock.elapsedTime + (clock.running ? (performance.now() - clock.oldTime) / 1000 : 0)) * 1000;

/** `?debug=movement` exposes a read-only snapshot of navigation for end-to-end checks. */
function debugEnabled(): boolean {
  try {
    return debugHookRequested(window.location.search, "movement");
  } catch {
    return false;
  }
}

/**
 * The store's agents in the city: maps them to block agents, walks them with the navigator, and
 * publishes their labels (world-labels slot) and label anchors. Mounted inside the `<Canvas>`.
 */
export function CityAgents(props: CityAgentsProps) {
  // Each project gets its own: nobody walks out of one city and into the next.
  const projectId = useData((s) => s.projectId, props.store ?? dataStore);
  const stands = useData((s) => s.state !== null, props.store ?? dataStore);
  // So does a city that emptied: who stood in it, where they were and who was left to a waiting
  // line's count go with it, and none of it comes back with whoever is there next (M12.06).
  const [seen, setSeen] = useState({ stands, emptied: 0 });
  if (stands !== seen.stands) {
    setSeen({ stands, emptied: stands ? seen.emptied : seen.emptied + 1 });
  }
  return <ProjectAgents key={`${seen.emptied} ${projectId}`} {...props} />;
}

function ProjectAgents({
  store = dataStore,
  anchors = worldAnchors,
  labels = movementLabels,
  lineCounts = movementLineCounts,
  projectOf,
  wordsFrom,
  reducedMotion,
  surface,
}: CityAgentsProps) {
  const projectId = useData((s) => s.projectId, store);
  const state = useData((s) => s.state, store);
  const agents = useData((s) => s.agents, store);
  const recordedAttention = useData((s) => s.attention, store);
  // M5.13: strict attribution drops heuristic records once, for everything below.
  const slice = useMemo(
    () => ({
      agents: state?.agents ?? {},
      teams: state?.teams ?? {},
      attention: recordedAttention,
    }),
    [state, recordedAttention],
  );
  const { attention } = useAttributedView(slice);
  const prefersReduced = usePrefersReducedMotion();
  const reduced = reducedMotion ?? prefersReduced;

  const navRef = useRef<Navigator | null>(null);
  if (navRef.current === null) {
    navRef.current = createNavigator({
      confirmMs: CONFIRM_MS,
      drawnAt: (id) => drawnHelpers(anchors).get(id),
    });
  }
  const nav = navRef.current;
  useEffect(() => nav.setReducedMotion(reduced), [nav, reduced]);

  // Back from a long absence the walkers snap to where their paths end (ARCHITECTURE.md 2.8).
  const clock = useThree((s) => s.clock);
  const epoch = useSyncExternalStore(
    presentationEpoch.subscribe,
    presentationEpoch.getSnapshot,
    presentationEpoch.getSnapshot,
  );
  const seenEpoch = useRef(epoch.epoch);
  useEffect(() => {
    if (seenEpoch.current === epoch.epoch) return;
    seenEpoch.current = epoch.epoch;
    rebuildPresentation(nav, clock.getElapsedTime() * 1000, reduced, epoch.hiddenForMs);
  }, [epoch, nav, clock, reduced]);

  const table = useMemo(() => loadActivityAreas(localStorageOrNull()), []);
  const placements = useRef(new Map<string, Placement>());
  const placementFor = useCallback((id: string) => {
    let p = placements.current.get(id);
    if (p === undefined) {
      p = { x: 0, y: 0, z: 0, heading: 0 };
      placements.current.set(id, p);
    }
    return p;
  }, []);

  // M9.08: the break plan, about once a second (never per frame); its spots become intents.
  const plan = useBreakPlan({ store });
  const spots = useMemo(() => breakSpots(plan, CITY_LAYOUT), [plan]);

  const activity = state?.activity;
  const models = useMemo(
    () =>
      state === null || activity === undefined
        ? null
        : buildModels(
            {
              agents,
              activity,
              attention,
              tasks: state.tasks,
              sessions: state.sessions,
              toolCalls: state.toolCalls,
              teams: state.teams,
              breaks: plan.agents,
              breakSpots: spots,
            },
            table,
            placementFor,
          ),
    [agents, activity, attention, table, placementFor, state, plan, spots],
  );

  // A departing bot keeps its last look until it has walked out of the city.
  const lastViews = useRef(new Map<string, AgentView>());
  const [pruned, setPruned] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `pruned` re-runs this after departed bots are dropped from the ref
  const views = useMemo(() => {
    if (models === null) return [];
    const live = new Set<string>();
    for (const v of models.views) {
      live.add(v.id);
      lastViews.current.set(v.id, v);
    }
    // A subagent that gained a known parent is the crew layer's now: its old block view goes.
    for (const v of models.crew) lastViews.current.delete(v.id);
    // It keeps only a decision still open: old work and trouble do not walk out with it.
    const leaving = [...lastViews.current.values()]
      .filter((v) => !live.has(v.id))
      .map(({ attention: _, ...v }) => {
        const open = models.closed.views.find((c) => c.id === v.id)?.attention;
        return {
          ...v,
          activity: "unknown" as const,
          atWork: false,
          ...(open === undefined ? {} : { attention: open }),
        };
      });
    return [...models.views, ...leaving];
  }, [models, pruned]);

  const entries = useRef<readonly AgentLabelEntry[]>([]);
  const offsets = useRef(new Map<string, number>());
  // Subagents the crew layer draws: no block agent, so no entry from `AgentsLayer`; the agent
  // list still names them.
  const crewEntries = useRef<readonly AgentLabelEntry[]>([]);
  const crewIds = useRef<ReadonlySet<string>>(new Set());
  // Closed agents with a decision open: listed, with no body (M11.06).
  const closedEntries = useRef<readonly AgentLabelEntry[]>([]);
  const closedCrewIds = useRef<ReadonlySet<string>>(new Set());
  // Stands in the scene for the listed agents nothing draws, so selecting one holds: the
  // interaction layer clears the selection of an agent whose object is gone. Invisible and empty,
  // so it is never picked or marked, and the camera does not move to it.
  const bodiless = useMemo(() => {
    const group = new Group();
    group.visible = false;
    group.userData.crewAgentIds = [];
    return group;
  }, []);
  const activeCrewIds = useRef<ReadonlySet<string>>(new Set());
  const walked = useRef<ReadonlySet<string>>(new Set());
  const urgent = useRef<ReadonlySet<string>>(new Set());
  const onBreak = useRef<ReadonlySet<string>>(new Set());
  const bodyIds = useCallback(() => lastViews.current.keys(), []);
  const shown = useRef(
    new Map<
      string,
      Pick<NavAgent, "state" | "onTheWay" | "toward" | "stoppedToward" | "guessed">
    >(),
  );
  const anchorPoint = useRef<[number, number, number]>([0, 0, 0]);

  // M11.13: the described words, and the one timer that paints a held sentence.
  const repaint = useRef(() => {});
  const describer = useMemo(
    () =>
      createAgentWords({
        read: wordsFrom ?? storeProjects(store),
        surface,
        now: store.now,
        repaint: () => repaint.current(),
      }),
    [wordsFrom, store, surface],
  );
  useEffect(() => () => describer.dispose(), [describer]);

  // Who the waiting lines leave to their counts, kept as state only so that a change renders.
  const [waiting, setWaiting] = useState<{
    readonly ids: ReadonlySet<string>;
    readonly counts: readonly LineCount[];
  }>({ ids: new Set(), counts: [] });
  const undrawn = useRef(waiting.ids);
  const countedKey = useRef("");
  const kept = useRef<ReadonlySet<string>>(new Set());
  /** Set once this city is taken away: another may stand in its place and write the rows. */
  const gone = useRef(false);
  const publishLabels = useCallback(() => {
    if (gone.current) return;
    const drawnByCrew = new Set(crewEntries.current.map((entry) => entry.id));
    bodiless.userData.crewAgentIds = closedEntries.current
      .map((entry) => entry.id)
      .filter((id) => !drawnByCrew.has(id))
      .concat([...undrawn.current]);
    labels.set(
      labelRows(
        listEntries(entries.current, crewEntries.current, closedEntries.current),
        (id) => nav.get(id),
        urgent.current,
        new Set([...crewIds.current, ...closedCrewIds.current]),
        onBreak.current,
        describer.words(),
        walkingHelpers(anchors),
      ),
    );
  }, [labels, nav, bodiless, describer, anchors]);
  repaint.current = publishLabels;
  // Before the effects that publish, so that a second run of them finds the city standing again.
  // Its own bots still report as they are taken away, after the next city has written.
  useLayoutEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  // At once, not after a render: privacy must not leave a name on screen.
  useLayoutEffect(() => getSettingsStore().subscribe(publishLabels), [publishLabels]);
  // And what the words read that the drawn store does not hold.
  useLayoutEffect(() => wordsFrom?.subscribe?.(publishLabels), [wordsFrom, publishLabels]);

  const countLines = useCallback(() => {
    const ids = new Set<string>();
    const counts: LineCount[] = [];
    // Those already standing: the desks, then each line as it is drawn.
    const standing = nav
      .list()
      .filter((a) => lastViews.current.has(a.id) && !a.queued && !a.onTheWay && !a.gone)
      .map(({ x, z }) => ({ x, z }));
    for (const [area, line] of nav.lines()) {
      const here = line.flatMap((id) => {
        const a = lastViews.current.has(id) ? nav.get(id) : undefined;
        return a === undefined ? [] : [{ ...a, keep: kept.current.has(id) }];
      });
      const counted = countedInLine(covers, here, standing);
      for (const id of counted) ids.add(id);
      standing.push(...here.filter((w) => !counted.includes(w.id)));
      if (counted.length === 0) continue;
      // One is marked where it stands. A crowd is marked where the drawn places end, however far
      // the line has filled: nearer the desks the pill lies under their names.
      const alone = counted.length === 1 ? here.find((w) => w.id === counted[0]) : undefined;
      const { x, z } = alone ?? lineEnd(CITY_LAYOUT, area);
      counts.push({ area, count: counted.length, ids: counted, x, y: COUNT_HEIGHT, z });
    }
    // The store drops a repeat, and takes it again after an effect has cleared it.
    lineCounts.set(counts);
    const key = JSON.stringify([[...ids], counts]);
    if (key === countedKey.current) return;
    countedKey.current = key;
    undrawn.current = ids;
    setWaiting({ ids, counts });
    publishLabels();
  }, [nav, publishLabels, lineCounts]);

  const publishPositions = useCallback(() => {
    const point = anchorPoint.current;
    for (const a of nav.list()) {
      // Crew has navigation intents too, but its visible bots own their anchors.
      if (!lastViews.current.has(a.id)) {
        // Nor is its path drawn, which it may have had until its parent was known, nor is it still
        // walking or standing by the city's word: its own helpers go by that.
        drawnWays(anchors).delete(a.id);
        movingSessions(anchors).delete(a.id);
        restingSessions(anchors).delete(a.id);
        continue;
      }
      const p = placementFor(a.id);
      p.x = a.x;
      p.z = a.z;
      p.heading = a.heading;
      p.facesWay = a.facesWay;
      // The crew layer steps aside only from where a session stands.
      if (a.facesWay) restingSessions(anchors).delete(a.id);
      else restingSessions(anchors).add(a.id);
      if (a.onTheWay) movingSessions(anchors).add(a.id);
      else movingSessions(anchors).delete(a.id);
      const way = a.toward === null ? null : nav.route(a.id);
      if (way === null) drawnWays(anchors).delete(a.id);
      else drawnWays(anchors).set(a.id, way);
      if (undrawn.current.has(a.id)) {
        // No body, so no name over one and nothing to point at.
        anchors.removeAnchor(agentAnchorId(a.id));
        continue;
      }
      // The tipsy sway on the walk back from the bar: sideways of the heading, none when reduced.
      if (a.returnProgress !== null) {
        const sway = wobbleOffset(a.returnProgress, reduced);
        p.x += Math.cos(a.heading) * sway;
        p.z -= Math.sin(a.heading) * sway;
      }
      point[0] = p.x;
      point[1] = p.y + (offsets.current.get(a.id) ?? 0);
      point[2] = p.z;
      anchors.setAnchor(agentAnchorId(a.id), point);
    }
  }, [nav, anchors, placementFor, reduced]);

  const onLabels = useCallback(
    (next: readonly AgentLabelEntry[]) => {
      entries.current = next;
      offsets.current = new Map(next.map((e) => [e.id, e.offsetY]));
      publishLabels();
    },
    [publishLabels],
  );

  // Before paint, so the first frame already draws every bot where navigation put it.
  const placedOnce = useRef(false);
  useLayoutEffect(() => {
    if (models === null) return;
    activeCrewIds.current = new Set(models.crew.map((v) => v.id));
    nav.sync(models.intents, {
      place: !placedOnce.current,
      nowMs: navNow(clock),
      crew: activeCrewIds.current,
    });
    placedOnce.current = true;
    // Crew owns its return/fade clock. Keep its last list row while its drawn anchor exists.
    const retained = crewEntries.current
      .filter(
        (entry) =>
          !activeCrewIds.current.has(entry.id) &&
          state?.agents[entry.id]?.finishedAt !== undefined &&
          anchors.getAnchor(agentAnchorId(entry.id)) !== undefined,
      )
      .map((entry) => {
        const record = attention.find((item) => item.agentId === entry.id);
        if (record === undefined) return { ...entry, status: "Completed" };
        const detail = troubleDetail(record);
        const current = agentLabel({
          id: entry.id,
          kind: "subagent",
          activity: "unknown",
          placement: entry.anchor,
          attention: {
            level: record.level,
            heuristic: record.heuristic,
            waitUncertain: record.waitUncertain === true,
            ...(detail === undefined ? {} : { detail: detail.text }),
          },
        });
        return { ...entry, status: `Completed; ${current.status}` };
      });
    crewEntries.current = [...crewLabelEntries(models.crew), ...retained];
    crewIds.current = new Set(crewEntries.current.map((entry) => entry.id));
    closedEntries.current = buildLabelEntries([...models.closed.views, ...models.closed.crew]);
    closedCrewIds.current = new Set(models.closed.crew.map((v) => v.id));
    onBreak.current = new Set(plan.agents.keys());
    urgent.current = new Set(
      attention.filter((record) => record.level === "needs_you").map((record) => record.agentId),
    );
    // Never counted away: whoever asks or has trouble, and whoever leads to one who asks, every
    // parent up the chain and a team's lead.
    const { dots } = crewAttribution({
      agents: state?.agents ?? {},
      teams: state?.teams ?? {},
      attention,
    });
    const keep = new Set([
      ...attention.filter((record) => record.level !== "waiting").map((record) => record.agentId),
      ...Object.keys(dots),
    ]);
    kept.current = keep;
    countLines();
    publishPositions();
    publishLabels();
  }, [
    models,
    nav,
    clock,
    publishPositions,
    publishLabels,
    anchors,
    state,
    attention,
    plan,
    countLines,
  ]);

  // A layout effect, so the project being left clears its rows before the next one adds its own.
  useLayoutEffect(
    () => () => {
      for (const id of lastViews.current.keys()) {
        anchors.removeAnchor(agentAnchorId(id));
        restingSessions(anchors).delete(id);
        movingSessions(anchors).delete(id);
        drawnWays(anchors).delete(id);
      }
      labels.set([]);
      lineCounts.set([]);
    },
    [anchors, labels, lineCounts],
  );

  useEffect(() => {
    if (import.meta.env.VITE_TV_TEST_HOOKS !== "1" || !debugEnabled()) return;
    const w = window as unknown as { __taskvilleMovement?: () => unknown };
    // With the recorded activity, which the label now words differently.
    w.__taskvilleMovement = () =>
      nav
        .list()
        .map((a) => ({ ...a, recorded: entries.current.find((e) => e.id === a.id)?.status }));
    return () => {
      delete w.__taskvilleMovement;
    };
  }, [nav]);

  // Priority -1: runs before the bots' own frame callbacks read their placement.
  useFrame((frame) => {
    nav.tick(frame.clock.elapsedTime * 1000);
    countLines();
    publishPositions();
    // The crew layer says who of its helpers is walking; that changes with no domain event.
    const walks = walkingHelpers(anchors);
    if (walks.size !== walked.current.size || [...walks].some((id) => !walked.current.has(id))) {
      walked.current = new Set(walks);
      publishLabels();
    }
    // A clock-only fade can remove a crew anchor without another domain event.
    let crewGone = false;
    for (const entry of crewEntries.current) {
      if (
        !activeCrewIds.current.has(entry.id) &&
        anchors.getAnchor(agentAnchorId(entry.id)) === undefined
      ) {
        crewGone = true;
        break;
      }
    }
    if (crewGone) {
      crewEntries.current = crewEntries.current.filter(
        (entry) =>
          activeCrewIds.current.has(entry.id) ||
          anchors.getAnchor(agentAnchorId(entry.id)) !== undefined,
      );
      crewIds.current = new Set(crewEntries.current.map((entry) => entry.id));
      publishLabels();
    }
    let changed = false;
    let gone = false;
    for (const a of nav.list()) {
      const before = shown.current.get(a.id);
      if (
        before === undefined ||
        before.state !== a.state ||
        before.onTheWay !== a.onTheWay ||
        before.toward !== a.toward ||
        before.stoppedToward !== a.stoppedToward ||
        before.guessed !== a.guessed
      ) {
        const { state, onTheWay, toward, stoppedToward, guessed } = a;
        shown.current.set(a.id, { state, onTheWay, toward, stoppedToward, guessed });
        changed = true;
      }
      if (a.gone) gone = true;
    }
    if (changed) publishLabels();
    if (!gone) return;
    for (const a of nav.list()) {
      if (!a.gone) continue;
      const ownedAnchor = lastViews.current.has(a.id);
      lastViews.current.delete(a.id);
      placements.current.delete(a.id);
      shown.current.delete(a.id);
      if (ownedAnchor) anchors.removeAnchor(agentAnchorId(a.id));
      restingSessions(anchors).delete(a.id);
      movingSessions(anchors).delete(a.id);
      drawnWays(anchors).delete(a.id);
    }
    nav.prune();
    setPruned((n) => n + 1);
  }, -1);

  // A counted one has nothing floating over it. A teammate stays in its team's queue.
  const decorated = (models?.views ?? []).flatMap((view) =>
    !waiting.ids.has(view.id)
      ? [view]
      : view.kind === "teammate"
        ? [{ ...view, placement: OUT_OF_SIGHT }]
        : [],
  );

  return (
    <>
      <AgentsLayer
        agents={views}
        projectId={projectId}
        projectOf={projectOf}
        reducedMotion={reduced}
        undrawn={waiting.ids}
        onLabels={onLabels}
        now={store.now}
      />
      <primitive object={bodiless} />
      <RouteLines nav={nav} ids={bodyIds} projectOf={(id) => projectOf?.(id) ?? projectId} />
      <TeamDecorations views={decorated} store={store} surface={surface} projectOf={projectOf} />
    </>
  );
}
