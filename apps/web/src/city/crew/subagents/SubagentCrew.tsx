import { type ThreeEvent, useFrame } from "@react-three/fiber";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Group, type Mesh, type Object3D, type Sprite, Vector3 } from "three";
import { type Agent, type Attention, presenceIndex } from "../../../data/domain.ts";
import { useData } from "../../../data/react.ts";
import { type DataStore, dataStore } from "../../../data/store.ts";
import { type AnchorSource, worldAnchors } from "../../../overlays/host/index.ts";
import { carded } from "../../../overlays/miniature/occupied.ts";
import { NO_PROJECT, projectColor } from "../../agents/identity.ts";
import { LABEL_HEIGHT } from "../../agents/labelEntries.ts";
import { colorMaterial, sharedGeometries } from "../../agents/resources.ts";
import { FADE_STEPS, pointerMaterial, robotMaterials } from "../../agents/robot/materials.ts";
import {
  createRobot,
  MAX_STEP,
  type Robot,
  type RobotInput,
  STEP_EPSILON,
  viewerOf,
} from "../../agents/robot/robot.ts";
import type { AgentView } from "../../agents/types.ts";
import type { WorkArea } from "../../agents/workLoop.ts";
import { useAttentionMarks } from "../../attention/useAttentionMarks.ts";
import { CITY_LAYOUT } from "../../layout/index.ts";
import { agentAnchorId } from "../../movement/AgentLabels.tsx";
import { type Aside, createAside, type Drawn, walkAside } from "./aside.ts";
import { drawnHelpers, movingSessions, restingSessions, walkingHelpers } from "./bodies.ts";
import { collapseCrew, crewMarkerLabel, recordedWork } from "./crew.ts";
import { crewLineage, HELPER_SCALE } from "./generation.ts";
import { createHelperWalk, type HelperWalk } from "./helperWalk.ts";
import { parentIsWaiting, SIGN_AFTER_MS, type SubagentPhase, stillFrame } from "./lifecycle.ts";
import {
  crewGeometries,
  crewMaterial,
  onTopOfScene,
  pillMaterial,
  placeDot,
  placeMarker,
  placePill,
} from "./resources.ts";
import {
  asideOfSessions,
  CrewFormation,
  drawnAside,
  groundSpot,
  reachOf,
  standsBy,
} from "./spots.ts";
import { type CrewSignal, crewSignal, SIGNAL_HEX } from "./tint.ts";
import {
  type CrewFamily,
  type CrewMember,
  type CrewTracker,
  createCrewTracker,
} from "./tracker.ts";

export interface SubagentCrewProps {
  store?: DataStore;
  anchors?: AnchorSource;
  /** Where one city shows several projects: the project of each helper, for its colour. */
  projectOf?: ((agentId: string) => string | undefined) | undefined;
  /** Freeze the walking: bots jump between the door and their spot, and vanish without fading. */
  reducedMotion?: boolean;
}

/** Where the bot of this step is drawn; read before the next one. */
const drawn = { x: 0, z: 0 };
const turned = { x: 0, z: 0 };

/**
 * The subagents of every parent in the store, mounted inside the scene's `<Canvas>`: small bots
 * that walk out of the parent's door, return with a result cube and fade (ARCHITECTURE 2.9),
 * a "+N crew" marker when there are more than three, a count when they nest too deep, and a
 * "..." over the parent while it waits for them.
 */
export function SubagentCrew({
  store = dataStore,
  anchors = worldAnchors,
  projectOf,
  reducedMotion = false,
}: SubagentCrewProps) {
  const agents = useData((s) => s.agents, store);
  const attention = useData((s) => s.attention, store);
  const state = useData((s) => s.state, store);
  const byId = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  // Only observed work is acted out, as for the sessions (`buildModels`).
  const work = useMemo(() => {
    const areas = new Map<string, WorkArea>();
    if (state === null) return areas;
    const { activity, sessions, toolCalls } = state;
    const index = presenceIndex({
      agents: Object.fromEntries(byId),
      activity,
      sessions,
      toolCalls,
    });
    for (const id of byId.keys()) {
      const area = recordedWork(activity[id]);
      if (area !== undefined && index.presence(id) === "working") areas.set(id, area);
    }
    return areas;
  }, [state, byId]);
  const lineages = useMemo(
    () => new Map(agents.map((a) => [a.id, crewLineage(a, byId)])),
    [agents, byId],
  );
  // Hidden members carry the urgency of their whole subtree, including counted descendants.
  const subtreeSignals = useMemo(() => {
    const result = new Map<string, CrewSignal>();
    for (const agent of agents) {
      if (agent.finishedAt !== undefined) continue;
      const signal = crewSignal(agent, attention);
      if (signal === undefined) continue;
      for (const id of [agent.id, ...(lineages.get(agent.id) ?? [])]) {
        if (result.get(id) !== "needs_you") result.set(id, signal);
      }
    }
    return result;
  }, [agents, attention, lineages]);
  // A helper with an open request stops where it is until the request is answered.
  const asking = useMemo(
    () => new Set(attention.filter((a) => a.level === "needs_you").map((a) => a.agentId)),
    [attention],
  );
  const sessions = useMemo(
    () => agents.filter((a) => a.parentAgentId === undefined).map((a) => a.id),
    [agents],
  );
  const tracker = useRef<CrewTracker | null>(null);
  tracker.current ??= createCrewTracker();
  const crew = tracker.current;
  const [lifecycleVersion, setLifecycleVersion] = useState(0);
  const onSettled = useCallback(() => setLifecycleVersion((value) => value + 1), []);
  // Where each bot stands in the world, for the families that walk out of a bot.
  const places = useRef(new Map<string, Place>());
  // Observing is idempotent: a repeated render never restarts a subagent's walk.
  // biome-ignore lint/correctness/useExhaustiveDependencies: lifecycleVersion reaps elapsed visits without another store event.
  const families = useMemo(
    () => crew.sync(agents, store.now(), asking),
    [crew, agents, asking, store, lifecycleVersion],
  );
  return (
    <>
      {families.map((family) => (
        <CrewFamilyView
          key={family.parentId}
          family={family}
          tracker={crew}
          places={places.current}
          store={store}
          anchors={anchors}
          projectOf={projectOf}
          reducedMotion={reducedMotion}
          onSettled={onSettled}
          byId={byId}
          subtreeSignals={subtreeSignals}
          work={work}
          sessions={sessions}
          asking={asking}
        />
      ))}
      {attention
        .filter((a) => a.level === "needs_you")
        .map((a) => (
          <NeedsYouDot
            key={a.agentId}
            lineage={lineages.get(a.agentId)}
            places={places.current}
            anchors={anchors}
          />
        ))}
    </>
  );
}

interface Place {
  x: number;
  z: number;
  /** Behind a "+N crew" marker: the bots that walked out of it are out of sight too. */
  hidden?: boolean;
  /** The actually visible marker representing this hidden branch. */
  representative?: Object3D | null;
}

interface BotHandle {
  root: Group;
  robot: Robot;
  torso: Mesh;
  head: Mesh;
  cube: Mesh;
  suitHex: string;
  input: RobotInput;
  /** The look last put on, so a frame with the same one assigns nothing. */
  fade: number;
  trouble: boolean;
  footing: { x: number; z: number; detouring: boolean } | undefined;
  /** Where it is drawn between the places planned for it. */
  walk: HelperWalk;
  /** Its way out of its parent's request's way. */
  aside: Aside;
}

interface CrewFamilyViewProps {
  family: CrewFamily;
  tracker: CrewTracker;
  places: Map<string, Place>;
  store: DataStore;
  anchors: AnchorSource;
  projectOf: SubagentCrewProps["projectOf"];
  reducedMotion: boolean;
  onSettled: () => void;
  byId: ReadonlyMap<string, Agent>;
  subtreeSignals: ReadonlyMap<string, CrewSignal>;
  /** What each subagent at work is doing, for its pose. */
  work: ReadonlyMap<string, WorkArea>;
  /** The agents nobody started, whose ground the helpers of others leave them. */
  sessions: readonly string[];
  /** Who has an open request. */
  asking: ReadonlySet<string>;
}

function CrewFamilyView({
  family,
  tracker,
  places,
  store,
  anchors,
  projectOf,
  reducedMotion,
  onSettled,
  byId,
  subtreeSignals,
  work,
  sessions,
  asking,
}: CrewFamilyViewProps) {
  const attention = useData((s) => s.attention, store);
  const projectId = useData((s) => s.projectId, store);
  const signals = useMemo(
    () => new Map(family.members.map((m) => [m.id, crewSignal(m, attention)])),
    [family.members, attention],
  );
  const signalsRef = useRef<ReadonlyMap<string, CrewSignal | undefined>>(signals);
  signalsRef.current = signals;
  const workRef = useRef(work);
  workRef.current = work;
  const reach = reachOf(family.parentGeneration);
  const ancestorIds = useMemo(() => {
    const parent = byId.get(family.parentId);
    return [family.parentId, ...(parent === undefined ? [] : (crewLineage(parent, byId) ?? []))];
  }, [family.parentId, byId]);
  const deepSignal = family.deepIds.reduce<CrewSignal | undefined>(
    (signal, id) => (signal === "needs_you" ? signal : (crewSignal({ id }, attention) ?? signal)),
    undefined,
  );
  const parentScale = family.parentGeneration === 0 ? 1 : HELPER_SCALE;
  const root = useRef<Group>(null);
  const waiting = useRef<Sprite>(null);
  /** Since when nothing else says that the crew works, by the page's own clock. */
  const unsaidAt = useRef<number | undefined>(undefined);
  const marker = useRef<Sprite>(null);
  const deeper = useRef<Sprite>(null);
  const bots = useRef(new Map<string, BotHandle>());
  const fannedAtMs = useRef<number | undefined>(undefined);
  const markerCount = useRef(0);
  const markerSignal = useRef<CrewSignal | undefined>(undefined);
  const live = useRef<string[]>([]);
  const phases = useRef<SubagentPhase[]>([]);
  const slots = useRef(new Map<string, number>());
  const formation = useMemo(() => new CrewFormation(), []);
  // Where this family's door last was while its parent was in sight.
  const lastDoor = useRef<Place | undefined>(undefined);
  const anchorPoint = useRef<[number, number, number]>([0, 0, 0]);
  const settled = useRef(false);
  const markerPosition = useMemo(() => new Vector3(), []);

  // Private presentation metadata, read by InteractionLayer without changing actual agent IDs.
  const representHidden = (id: string, object: Object3D, representative: Object3D | null) => {
    for (let object = representative; object !== null; object = object.parent) {
      if (!object.visible) {
        representative = null;
        break;
      }
    }
    if (representative?.parent === null) representative = null;
    // The tracker retains finished bots through return/fade, including their marker fallback.
    object.userData.crewRepresentative = representative;
    drawnHelpers(anchors).set(id, null);
    if (representative === null) anchors.removeAnchor(agentAnchorId(id));
    else {
      representative.getWorldPosition(markerPosition);
      const point = anchorPoint.current;
      point[0] = markerPosition.x;
      point[1] = markerPosition.y;
      point[2] = markerPosition.z;
      anchors.setAnchor(agentAnchorId(id), point);
    }
    return representative;
  };

  const register = useCallback(
    (id: string, handle: BotHandle | null) => {
      if (handle === null) {
        const bot = bots.current.get(id);
        if (bot !== undefined) bot.root.userData.crewRepresentative = null;
        bots.current.delete(id);
        anchors.removeAnchor(agentAnchorId(id));
        drawnHelpers(anchors).delete(id);
        walkingHelpers(anchors).delete(id);
      } else bots.current.set(id, handle);
    },
    [anchors],
  );
  // The ids are the family's, so the places are dropped with the bots. A store update that keeps a
  // member keeps its place (and its hidden flag): its crew must not reappear behind the marker.
  const placed = useRef<string[]>([]);
  useEffect(() => {
    settled.current = false;
    const ids = [...family.members.map((m) => m.id), ...family.deepIds];
    const kept = new Set(ids);
    for (const id of placed.current) {
      if (!kept.has(id)) {
        places.delete(id);
        anchors.removeAnchor(agentAnchorId(id));
        drawnHelpers(anchors).delete(id);
        walkingHelpers(anchors).delete(id);
      }
    }
    placed.current = ids;
  }, [family.members, family.deepIds, places, anchors]);
  useEffect(
    () => () => {
      for (const id of placed.current) {
        places.delete(id);
        anchors.removeAnchor(agentAnchorId(id));
        drawnHelpers(anchors).delete(id);
        walkingHelpers(anchors).delete(id);
      }
    },
    [places, anchors],
  );

  const onMarkerClick = useCallback(
    (event: ThreeEvent<MouseEvent>) => {
      // Where two pills overlap, the one on top gets the click.
      event.stopPropagation();
      fannedAtMs.current = store.now();
    },
    [store],
  );

  // Out of sight. One that is still asking, or has not yet caught up since it asked, keeps its
  // place and the way its parent goes on from it, and comes back there.
  function putAway(id: string, bot: BotHandle, nowMs: number) {
    bot.root.visible = false;
    const door = lastDoor.current;
    const holds = tracker.holds(id);
    if ((holds || bot.walk.owes) && bot.footing !== undefined && door !== undefined) {
      bot.walk.step({
        x: bot.input.x,
        z: bot.input.z,
        parentX: door.x,
        parentZ: door.z,
        heading: bot.input.heading,
        // Waiting there, not walking: nobody sees it move.
        asking: true,
        still: reducedMotion,
        nowMs,
      });
      if (!holds) tracker.lag(id, false, nowMs);
      return;
    }
    bot.footing = undefined;
    bot.walk.reset();
    tracker.lag(id, false, nowMs);
  }

  useFrame(({ camera }) => {
    const g = root.current;
    if (g === null) return;
    const viewer = viewerOf(camera);
    const nowMs = store.now();
    live.current.length = 0;
    phases.current.length = 0;
    // Whether the waiting sign says something that no card does (M11.19).
    let unsaid = family.deepIds.some((id) => !carded.ids.has(id));
    // Its parent is on its way: a helper that is one, or a session.
    const parentWalks =
      walkingHelpers(anchors).has(family.parentId) || movingSessions(anchors).has(family.parentId);
    for (const member of family.members) {
      const frame = tracker.frame(member.id, nowMs);
      // With it on the whole way, or after it along that way once its own request is answered. Not
      // on the way back with a result, and not while its own request holds it: those are short, or
      // no walk at all.
      const out = frame?.phase === "walking_out" || frame?.phase === "working";
      const after = bots.current.get(member.id)?.walk.trailing === true;
      // Behind the crew's marker nobody is seen to walk, and a trail is only kept.
      const drawn = (drawnHelpers(anchors).get(member.id) ?? null) !== null;
      if (!reducedMotion && drawn && out && !tracker.holds(member.id) && (parentWalks || after))
        walkingHelpers(anchors).add(member.id);
      else walkingHelpers(anchors).delete(member.id);
      if (frame === undefined) continue;
      if (frame.phase === "gone" && !settled.current) {
        settled.current = true;
        onSettled();
      }
      phases.current.push(frame.phase);
      if (parentIsWaiting([frame.phase]) && !carded.ids.has(member.id)) unsaid = true;
      if (frame.phase !== "absent" && frame.phase !== "gone") live.current.push(member.id);
    }
    // A family of a top-level parent follows the parent's anchor; one of a subagent follows that
    // bot. When the parent is out of sight (finished and faded, left the city, behind the
    // marker) the family stays where it last stood: a running subagent never disappears.
    const parentPlace = places.get(family.parentId);
    if (parentPlace?.hidden === true) {
      // The parent bot is behind a "+N crew" marker: its crew goes out of sight with it, all the
      // way down.
      g.visible = false;
      for (const [id, bot] of bots.current) {
        putAway(id, bot, nowMs);
        const frame = tracker.frame(id, nowMs);
        const representative = representHidden(
          id,
          bot.root,
          frame === undefined || frame.phase === "gone" || frame.phase === "absent"
            ? null
            : (parentPlace.representative ?? null),
        );
        const place = places.get(id);
        if (place !== undefined) {
          place.hidden = true;
          place.representative = representative;
        } else places.set(id, { x: 0, z: 0, hidden: true, representative });
      }
      if (deeper.current !== null) {
        for (const id of family.deepIds) {
          representHidden(id, deeper.current, parentPlace.representative ?? null);
        }
      }
      return;
    }
    const anchor =
      family.parentGeneration === 0 ? anchors.getAnchor(agentAnchorId(family.parentId)) : undefined;
    const liveX = anchor === undefined ? parentPlace?.x : anchor[0];
    const liveZ = anchor === undefined ? parentPlace?.z : anchor[2];
    if (liveX !== undefined && liveZ !== undefined) {
      if (lastDoor.current === undefined) lastDoor.current = { x: liveX, z: liveZ };
      else {
        lastDoor.current.x = liveX;
        lastDoor.current.z = liveZ;
      }
    }
    const stood = lastDoor.current;
    if (stood === undefined) {
      // A reload may miss a finished parent's place. Use the nearest drawn ancestor, then plaza.
      for (const id of ancestorIds) {
        const place = places.get(id);
        const point =
          id === ancestorIds[ancestorIds.length - 1]
            ? anchors.getAnchor(agentAnchorId(id))
            : undefined;
        if (place !== undefined && !place.hidden) {
          lastDoor.current = { x: place.x, z: place.z };
          break;
        }
        if (point !== undefined) {
          lastDoor.current = { x: point[0], z: point[2] };
          break;
        }
      }
      lastDoor.current ??= { x: CITY_LAYOUT.plaza.cx, z: CITY_LAYOUT.plaza.cz };
    }
    g.visible = true;
    const parentAnchor = lastDoor.current as Place;
    const { x: doorX, z: doorZ } = parentAnchor;
    g.position.set(doorX, 0, doorZ);
    if (waiting.current !== null) placePill(waiting.current, "left", parentScale, viewer);
    if (deeper.current !== null) {
      placePill(deeper.current, "right", parentScale, viewer);
      for (const id of family.deepIds) representHidden(id, deeper.current, deeper.current);
    }

    // One that asks itself comes first, then one whose own crew does.
    const view = collapseCrew(
      live.current,
      {
        nowMs,
        ...(fannedAtMs.current === undefined ? {} : { fannedAtMs: fannedAtMs.current }),
      },
      (id) => (asking.has(id) ? 2 : subtreeSignals.get(id) === "needs_you" ? 1 : 0),
    );
    slots.current.clear();
    view.individual.forEach((id, i) => {
      slots.current.set(id, i);
    });
    const courierId =
      family.parentGeneration > 0 && ancestorIds.length > 1 ? ancestorIds.at(-1) : undefined;
    const courier =
      courierId === undefined ? undefined : anchors.getAnchor(agentAnchorId(courierId));
    const workSpots = formation.at(
      parentAnchor,
      reach,
      view.individual.length,
      reducedMotion ? undefined : nowMs,
      courier === undefined ? undefined : { x: courier[0], z: courier[2] },
      view.individual,
    );
    if (marker.current !== null) {
      marker.current.visible = (view.marker?.count ?? 0) > 0;
      if (marker.current.visible) {
        placeMarker(marker.current, parentScale, viewer, workSpots);
      }
    }

    // Sessions standing by, and where each of the helpers out is, or is to be.
    const beside: { x: number; z: number; asking: boolean }[] = [];
    for (const id of sessions) {
      const at = id === family.parentId ? undefined : anchors.getAnchor(agentAnchorId(id));
      if (at === undefined) continue;
      const point = { x: at[0], z: at[2], asking: asking.has(id) };
      if (standsBy(point, point.asking)) beside.push(point);
    }
    const around = workSpots.map((spot) => groundSpot(spot, reach, 1));
    // A parent that asks where it stands: its helpers leave its head and raised hand in view.
    const stands = restingSessions(anchors);
    const calls =
      asking.has(family.parentId) &&
      (family.parentGeneration > 0 || stands.has(family.parentId)) &&
      anchors.getAnchor(agentAnchorId(family.parentId)) !== undefined;
    const parentSize = family.parentGeneration > 0 ? HELPER_SCALE : 1;
    /** Who else has a say in where the helper at `index` steps to. */
    const othersThan = (index: number) => (): Drawn[] => [
      ...sessions.flatMap((id) => {
        const there = id !== family.parentId && (asking.has(id) || stands.has(id));
        const at = there ? anchors.getAnchor(agentAnchorId(id)) : undefined;
        return at === undefined ? [] : [{ x: at[0], z: at[2], size: 1 }];
      }),
      ...around.flatMap((spot, other) => {
        if (other === index) return [];
        // One that asks itself stands where it asked, not where it is planned.
        const sibling = view.individual[other] as string;
        const stood = tracker.holds(sibling) ? drawnHelpers(anchors).get(sibling) : undefined;
        const x = stood?.x ?? doorX + spot.x;
        const z = stood?.z ?? doorZ + spot.z;
        return [{ x, z, size: HELPER_SCALE }];
      }),
      ...[...drawnHelpers(anchors)].flatMap(([id, at]) =>
        at === null || id === family.parentId || bots.current.has(id)
          ? []
          : [{ ...at, size: HELPER_SCALE }],
      ),
    ];
    // With no walking, those that finish together all arrive at the door at once.
    const home: { x: number; z: number }[] = [];

    for (const [id, bot] of bots.current) {
      const found = tracker.frame(id, nowMs);
      const index = slots.current.get(id);
      if (found === undefined || index === undefined) {
        putAway(id, bot, nowMs);
        const gone = found === undefined || !live.current.includes(id);
        const representative = representHidden(id, bot.root, gone ? null : marker.current);
        // Gone: its running crew stays where it last stood. Behind the marker: its crew goes with it.
        if (gone) places.delete(id);
        else {
          const hiddenPlace = places.get(id);
          if (hiddenPlace === undefined)
            places.set(id, { x: doorX, z: doorZ, hidden: true, representative });
          else {
            hiddenPlace.hidden = true;
            hiddenPlace.representative = representative;
          }
        }
        continue;
      }
      const f = reducedMotion ? stillFrame(found) : found;
      const spot = workSpots[index];
      const homeward =
        f.phase === "returning" || f.phase === "handing_over" || f.phase === "fading";
      bot.root.visible = f.opacity > 0;
      // Its ring on the ground fades with it.
      bot.root.userData.fade = f.opacity;
      bot.root.userData.crewRepresentative = bot.root.visible ? bot.root : null;
      const desired = groundSpot(spot, reach, f.outward, spot.handAngle);
      const prior = bot.footing;
      // One coming back along its parent's way has no use for a way planned on foot from where
      // it was, which a building between them can end short of the door.
      const planned =
        !reducedMotion && prior && !bot.walk.trailing && (f.outward < 1 || prior.detouring)
          ? formation.doorStep(parentAnchor, desired, prior, reach)
          : desired;
      bot.footing ??= { x: 0, z: 0, detouring: false };
      bot.footing.x = doorX + planned.x;
      bot.footing.z = doorZ + planned.z;
      bot.footing.detouring = Math.hypot(planned.x - desired.x, planned.z - desired.z) > 1e-8;
      const apart = drawnAside(planned, desired, family.parentGeneration, spot, drawn);
      const { x, z } = asideOfSessions(
        apart,
        parentAnchor,
        beside,
        around.filter((_, other) => other !== index),
        homeward && !reducedMotion,
        turned,
        reducedMotion && homeward ? home : [],
      );
      // One that asks itself stays where it asked.
      if (!tracker.holds(id)) {
        walkAside(
          bot.aside,
          nowMs,
          reducedMotion,
          { x: bot.input.x - doorX - x, z: bot.input.z - doorZ - z },
          // With reduced motion it stands at its spot before its walk out is over.
          calls && (f.phase === "working" || (reducedMotion && f.phase === "walking_out"))
            ? {
                parent: { x: doorX, z: doorZ, size: parentSize },
                planned: { x: doorX + x, z: doorZ + z },
                others: othersThan(index),
              }
            : undefined,
        );
      }
      around[index] = { x: x + bot.aside.toX, z: z + bot.aside.toZ, angle: spot.angle };
      if (homeward) home.push({ x, z });
      const signal = signalsRef.current.get(id);
      // The parent can walk on while it takes the result: the helper turns to it, and backs off
      // when the parent comes after it.
      const faces = f.phase === "handing_over" ? Math.atan2(-x, -z) : undefined;
      const asking = signal === "needs_you";
      const at = bot.walk.step({
        x: doorX + x + bot.aside.x,
        z: doorZ + z + bot.aside.z,
        parentX: doorX,
        parentZ: doorZ,
        heading: bot.input.heading,
        asking: tracker.holds(id),
        still: reducedMotion,
        backing: faces !== undefined,
        nowMs,
      });
      tracker.lag(id, at.behind, nowMs);
      // `input` still holds the place it was last drawn at.
      const goneX = prior === undefined ? 0 : at.x - bot.input.x;
      const goneZ = prior === undefined ? 0 : at.z - bot.input.z;
      const step = Math.hypot(goneX, goneZ);
      bot.root.position.set(at.x - doorX, 0, at.z - doorZ);
      if (bot.root.visible) {
        const point = anchorPoint.current;
        point[0] = at.x;
        point[1] = LABEL_HEIGHT * HELPER_SCALE;
        point[2] = at.z;
        anchors.setAnchor(agentAnchorId(id), point);
        drawnHelpers(anchors).set(id, { x: at.x, z: at.z });
      } else {
        anchors.removeAnchor(agentAnchorId(id));
        drawnHelpers(anchors).set(id, null);
      }
      const place = places.get(id);
      if (place === undefined) places.set(id, { x: at.x, z: at.z });
      else {
        place.x = at.x;
        place.z = at.z;
        place.hidden = false;
        place.representative = null;
      }
      const backs = faces !== undefined && goneX * x + goneZ * z > 0;
      // On the way it faces where it goes, so that the standing foot does not slide. Stopped by
      // a request, it keeps the way it faced.
      bot.root.rotation.y =
        at.turn !== undefined
          ? at.turn
          : tracker.holds(id) && prior !== undefined
            ? bot.input.heading
            : !reducedMotion && step > STEP_EPSILON && step < MAX_STEP
              ? Math.atan2(goneX, goneZ) + (backs ? Math.PI : 0)
              : homeward
                ? desired.angle + Math.PI
                : desired.angle;
      const input = bot.input;
      input.x = at.x;
      input.z = at.z;
      input.heading = bot.root.rotation.y;
      input.work = f.phase === "working" ? workRef.current.get(id) : undefined;
      input.asking = asking;
      input.carrying = f.carrying;
      input.faces = faces;
      input.viewer = viewer;
      input.seconds = nowMs / 1000;
      input.still = reducedMotion;
      // On its way home, and in the turn before it sets off, it faces where it goes.
      input.front = !homeward && at.turn === undefined;
      bot.robot.update(input);
      bot.robot.follow("body", bot.torso);
      bot.robot.follow("head", bot.head);
      if (f.carrying) bot.robot.follow("grip", bot.cube);
      const fade = Math.round(f.opacity * FADE_STEPS);
      const trouble = signal === "trouble";
      if (fade !== bot.fade || trouble !== bot.trouble) {
        bot.fade = fade;
        bot.trouble = trouble;
        bot.robot.setMaterials(robotMaterials({ suit: bot.suitHex, trouble, opacity: f.opacity }));
        bot.cube.material = crewMaterial(bot.suitHex, f.opacity);
      }
      // The hands are up while it asks: nothing holds the cube.
      bot.cube.visible = f.carrying && !input.asking;
    }

    const count = view.marker?.count ?? 0;
    if (marker.current !== null) {
      marker.current.visible = count > 0;
      // A hidden bot that needs you must still show: the marker takes the most urgent signal.
      let urgent: CrewSignal | undefined;
      for (const id of view.marker?.hiddenIds ?? []) {
        const signal = subtreeSignals.get(id);
        if (urgent !== "needs_you" && signal !== undefined) urgent = signal;
      }
      if (count > 0 && (count !== markerCount.current || urgent !== markerSignal.current)) {
        marker.current.material = pillMaterial(
          crewMarkerLabel(count),
          urgent === undefined ? undefined : SIGNAL_HEX[urgent],
        );
      }
      markerCount.current = count;
      markerSignal.current = urgent;
    }
    // A city that was just built, as at each jump in a recording, has its cards a moment later.
    const page = performance.now();
    unsaidAt.current = unsaid ? (unsaidAt.current ?? page) : undefined;
    if (waiting.current !== null) {
      waiting.current.visible =
        anchors.getAnchor(agentAnchorId(family.parentId)) !== undefined &&
        page - (unsaidAt.current ?? page) >= SIGN_AFTER_MS &&
        (parentIsWaiting(phases.current) || family.deepCount > 0);
    }
  });

  return (
    <group ref={root} visible={false}>
      {family.members.map((member) => (
        <CrewBot
          key={member.id}
          member={member}
          projectId={projectOf?.(member.id) ?? projectId}
          record={attention.find((a) => a.agentId === member.id)}
          reducedMotion={reducedMotion}
          now={store.now}
          register={register}
        />
      ))}
      <sprite ref={waiting} visible={false} material={pillMaterial("... crew")} renderOrder={10} />
      {family.deepCount > 0 && (
        <sprite
          ref={deeper}
          userData={{ crewAgentIds: family.deepIds }}
          material={pillMaterial(
            `${family.deepCount} deeper`,
            deepSignal === undefined ? undefined : SIGNAL_HEX[deepSignal],
          )}
          renderOrder={10}
        />
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a three.js sprite, not a DOM element; the accessible agent list mirrors the scene (ARCHITECTURE 2.8) */}
      <sprite
        ref={marker}
        visible={false}
        renderOrder={10}
        raycast={onTopOfScene}
        onClick={onMarkerClick}
        userData={{ crewControl: true }}
      />
    </group>
  );
}

/** Each request points at its nearest currently drawn ancestor, including after fan-out. */
function NeedsYouDot({
  lineage,
  places,
  anchors,
}: {
  lineage: readonly string[] | undefined;
  places: ReadonlyMap<string, Place>;
  anchors: AnchorSource;
}) {
  const dot = useRef<Mesh>(null);
  useFrame(({ camera }) => {
    const mesh = dot.current;
    if (mesh === null) return;
    const viewer = viewerOf(camera);
    mesh.visible = false;
    if (lineage === undefined) return;
    for (const id of lineage) {
      const place = places.get(id);
      const anchor =
        id === lineage[lineage.length - 1] ? anchors.getAnchor(agentAnchorId(id)) : undefined;
      if (place !== undefined && !place.hidden)
        placeDot(mesh, place.x, place.z, HELPER_SCALE, viewer);
      else if (anchor !== undefined) placeDot(mesh, anchor[0], anchor[2], 1, viewer);
      else continue;
      mesh.userData.needsYouDot = id;
      mesh.visible = true;
      break;
    }
  });
  return (
    <mesh
      ref={dot}
      visible={false}
      geometry={crewGeometries().dot}
      material={colorMaterial(SIGNAL_HEX.needs_you)}
    />
  );
}

interface CrewBotProps {
  member: CrewMember;
  projectId: string | null;
  record: Attention | undefined;
  reducedMotion: boolean;
  now: () => number;
  register: (id: string, handle: BotHandle | null) => void;
}

/** One subagent: the same Pip as in `AgentBlock`, in its project's suit, and a result cube. */
function CrewBot({ member, projectId, record, reducedMotion, now, register }: CrewBotProps) {
  const geo = sharedGeometries("pip");
  // Its parent's project, so its parent's suit.
  const suit = projectId === null ? NO_PROJECT : projectColor(projectId);
  const robot = useMemo(() => createRobot("pip"), []);
  useEffect(() => () => robot.dispose(), [robot]);
  const root = useRef<Group>(null);
  const torso = useRef<Mesh>(null);
  const head = useRef<Mesh>(null);
  const cube = useRef<Mesh>(null);

  // A waiting subagent waits for its parent, not for you, so it gets no emote.
  const view = useMemo((): AgentView => {
    if (record === undefined || record.level === "waiting") return member.view;
    const sinceMs = Date.parse(record.since);
    return {
      ...member.view,
      attention: {
        level: record.level,
        kind: record.kind,
        ...(Number.isNaN(sinceMs) ? {} : { sinceMs }),
      },
    };
  }, [member.view, record]);
  const latest = useRef(view);
  latest.current = view;
  useAttentionMarks(root, latest, suit, reducedMotion, now);

  useLayoutEffect(() => {
    if (root.current === null || torso.current === null || head.current === null) return;
    if (cube.current === null) return;
    register(member.id, {
      root: root.current,
      robot,
      torso: torso.current,
      head: head.current,
      cube: cube.current,
      suitHex: suit,
      input: {
        x: 0,
        z: 0,
        heading: 0,
        work: undefined,
        asking: false,
        carrying: false,
        seconds: 0,
        still: false,
      },
      fade: -1,
      trouble: false,
      footing: undefined,
      walk: createHelperWalk(),
      aside: createAside(),
    });
    return () => register(member.id, null);
  }, [register, member.id, robot, suit]);

  return (
    <group ref={root} visible={false} scale={HELPER_SCALE} userData={{ agentId: member.id }}>
      <primitive object={robot.root} dispose={null} />
      <mesh ref={torso} geometry={geo.torso} material={pointerMaterial()} />
      <mesh ref={head} geometry={geo.head} material={pointerMaterial()} />
      <mesh
        ref={cube}
        geometry={crewGeometries().cube}
        material={colorMaterial(suit)}
        visible={false}
      />
    </group>
  );
}
