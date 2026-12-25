import { useFrame } from "@react-three/fiber";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Group, type Mesh, type Object3D, type Sprite, Vector3 } from "three";
import { type Agent, type Attention, presenceIndex } from "../../../data/domain.ts";
import { useData } from "../../../data/react.ts";
import { type DataStore, dataStore } from "../../../data/store.ts";
import { type AnchorSource, worldAnchors } from "../../../overlays/host/index.ts";
import { agentColors, projectColor } from "../../agents/identity.ts";
import { LABEL_HEIGHT } from "../../agents/labelEntries.ts";
import { colorMaterial, sharedGeometries } from "../../agents/resources.ts";
import {
  FADE_STEPS,
  pointerMaterial,
  robotMaterials,
  suitColor,
} from "../../agents/robot/materials.ts";
import {
  BODY_SCALE,
  createRobot,
  MAX_STEP,
  type Robot,
  type RobotInput,
  STEP_EPSILON,
  viewerOf,
} from "../../agents/robot/robot.ts";
import type { AgentView } from "../../agents/types.ts";
import { areaFor, type WorkArea } from "../../agents/workLoop.ts";
import { useAttentionMarks } from "../../attention/useAttentionMarks.ts";
import { CITY_LAYOUT } from "../../layout/index.ts";
import { agentAnchorId } from "../../movement/AgentLabels.tsx";
import { collapseCrew, crewMarkerLabel } from "./crew.ts";
import { crewLineage, HELPER_SCALE } from "./generation.ts";
import { parentIsWaiting, type SubagentPhase, stillFrame } from "./lifecycle.ts";
import { crewGeometries, crewMaterial, PILL_SIZE, pillMaterial, placePill } from "./resources.ts";
import { CrewFormation, groundSpot, markerSpot, reachOf } from "./spots.ts";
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
  /** Freeze the walking: bots jump between the door and their spot, and vanish without fading. */
  reducedMotion?: boolean;
}

const MARKER_Y = 0.8;
/** Beside the helmet of a session, on the viewer's right. */
const DOT_ASIDE = 0.6;
const DOT_Y = 3.35;

/**
 * The subagents of every parent in the store, mounted inside the scene's `<Canvas>`: small bots
 * that walk out of the parent's door, return with a result cube and fade (ARCHITECTURE 2.9),
 * a "+N crew" marker when there are more than three, a count when they nest too deep, and a
 * "..." over the parent while it waits for them.
 */
export function SubagentCrew({
  store = dataStore,
  anchors = worldAnchors,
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
      const area = areaFor(activity[id]?.activity ?? "unknown");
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
    () => crew.sync(agents, store.now()),
    [crew, agents, store, lifecycleVersion],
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
          reducedMotion={reducedMotion}
          onSettled={onSettled}
          byId={byId}
          subtreeSignals={subtreeSignals}
          work={work}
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
  scarf: Mesh;
  cube: Mesh;
  suitHex: string;
  markHex: string;
  trimHex: string;
  input: RobotInput;
  /** The look last put on, so a frame with the same one assigns nothing. */
  fade: number;
  trouble: boolean;
  footing: { x: number; z: number; detouring: boolean } | undefined;
}

interface CrewFamilyViewProps {
  family: CrewFamily;
  tracker: CrewTracker;
  places: Map<string, Place>;
  store: DataStore;
  anchors: AnchorSource;
  reducedMotion: boolean;
  onSettled: () => void;
  byId: ReadonlyMap<string, Agent>;
  subtreeSignals: ReadonlyMap<string, CrewSignal>;
  /** What each subagent at work is doing, for its pose. */
  work: ReadonlyMap<string, WorkArea>;
}

function CrewFamilyView({
  family,
  tracker,
  places,
  store,
  anchors,
  reducedMotion,
  onSettled,
  byId,
  subtreeSignals,
  work,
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
  const marked = markerSpot(reach);
  const parentScale = family.parentGeneration === 0 ? 1 : HELPER_SCALE;
  const root = useRef<Group>(null);
  const waiting = useRef<Sprite>(null);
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
      }
    }
    placed.current = ids;
  }, [family.members, family.deepIds, places, anchors]);
  useEffect(
    () => () => {
      for (const id of placed.current) {
        places.delete(id);
        anchors.removeAnchor(agentAnchorId(id));
      }
    },
    [places, anchors],
  );

  const onMarkerClick = useCallback(() => {
    fannedAtMs.current = store.now();
  }, [store]);

  useFrame(({ camera }) => {
    const g = root.current;
    if (g === null) return;
    const viewer = viewerOf(camera);
    const nowMs = store.now();
    live.current.length = 0;
    phases.current.length = 0;
    for (const member of family.members) {
      const frame = tracker.frame(member.id, nowMs);
      if (frame === undefined) continue;
      if (frame.phase === "gone" && !settled.current) {
        settled.current = true;
        onSettled();
      }
      phases.current.push(frame.phase);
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
        bot.root.visible = false;
        bot.footing = undefined;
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
    if (deeper.current !== null) {
      for (const id of family.deepIds) representHidden(id, deeper.current, deeper.current);
    }

    const view = collapseCrew(live.current, {
      nowMs,
      ...(fannedAtMs.current === undefined ? {} : { fannedAtMs: fannedAtMs.current }),
    });
    slots.current.clear();
    live.current.forEach((id, i) => {
      slots.current.set(id, i);
    });
    const shown = new Set(view.individual);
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
    if (marker.current !== null) marker.current.visible = (view.marker?.count ?? 0) > 0;

    for (const [id, bot] of bots.current) {
      const found = tracker.frame(id, nowMs);
      const index = slots.current.get(id);
      if (found === undefined || index === undefined || !shown.has(id)) {
        bot.root.visible = false;
        bot.footing = undefined;
        const representative = representHidden(
          id,
          bot.root,
          found === undefined || index === undefined ? null : marker.current,
        );
        // Gone: its running crew stays where it last stood. Behind the marker: its crew goes with it.
        if (found === undefined || index === undefined) places.delete(id);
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
      bot.root.userData.crewRepresentative = bot.root.visible ? bot.root : null;
      const desired = groundSpot(spot, reach, f.outward);
      const prior = bot.footing;
      const { x, z } =
        !reducedMotion && prior && (f.outward < 1 || prior.detouring)
          ? formation.doorStep(parentAnchor, desired, prior, reach)
          : desired;
      const goneX = prior === undefined ? 0 : doorX + x - prior.x;
      const goneZ = prior === undefined ? 0 : doorZ + z - prior.z;
      const step = Math.hypot(goneX, goneZ);
      bot.footing ??= { x: 0, z: 0, detouring: false };
      bot.footing.x = doorX + x;
      bot.footing.z = doorZ + z;
      bot.footing.detouring = Math.hypot(x - desired.x, z - desired.z) > 1e-8;
      bot.root.position.set(x, 0, z);
      if (bot.root.visible) {
        const point = anchorPoint.current;
        point[0] = doorX + x;
        point[1] = LABEL_HEIGHT * HELPER_SCALE;
        point[2] = doorZ + z;
        anchors.setAnchor(agentAnchorId(id), point);
      } else anchors.removeAnchor(agentAnchorId(id));
      const place = places.get(id);
      if (place === undefined) places.set(id, { x: doorX + x, z: doorZ + z });
      else {
        place.x = doorX + x;
        place.z = doorZ + z;
        place.hidden = false;
        place.representative = null;
      }
      // On the way it faces where it goes, so that the standing foot does not slide.
      bot.root.rotation.y =
        !reducedMotion && step > STEP_EPSILON && step < MAX_STEP
          ? Math.atan2(goneX, goneZ)
          : homeward
            ? desired.angle + Math.PI
            : desired.angle;
      const signal = signalsRef.current.get(id);
      const input = bot.input;
      input.x = doorX + x;
      input.z = doorZ + z;
      input.heading = bot.root.rotation.y;
      input.work = f.phase === "working" ? workRef.current.get(id) : undefined;
      input.asking = signal === "needs_you";
      input.carrying = f.carrying;
      input.viewer = viewer;
      input.seconds = nowMs / 1000;
      input.still = reducedMotion;
      bot.robot.update(input);
      bot.robot.follow("body", bot.torso);
      bot.robot.follow("body", bot.scarf);
      bot.robot.follow("head", bot.head);
      if (f.carrying) bot.robot.follow("grip", bot.cube);
      const fade = Math.round(f.opacity * FADE_STEPS);
      const trouble = signal === "trouble";
      if (fade !== bot.fade || trouble !== bot.trouble) {
        bot.fade = fade;
        bot.trouble = trouble;
        bot.robot.setMaterials(
          robotMaterials({ suit: bot.suitHex, mark: bot.markHex, trouble, opacity: f.opacity }),
        );
        const trim = crewMaterial(bot.trimHex, f.opacity);
        bot.scarf.material = trim;
        bot.cube.material = trim;
      }
      bot.cube.visible = f.carrying;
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
    if (waiting.current !== null) {
      waiting.current.visible =
        anchors.getAnchor(agentAnchorId(family.parentId)) !== undefined &&
        (parentIsWaiting(phases.current) || family.deepCount > 0);
    }
  });

  return (
    <group ref={root} visible={false}>
      {family.members.map((member) => (
        <CrewBot
          key={member.id}
          member={member}
          projectId={projectId}
          record={attention.find((a) => a.agentId === member.id)}
          reducedMotion={reducedMotion}
          now={store.now}
          register={register}
        />
      ))}
      <sprite
        ref={waiting}
        visible={false}
        material={pillMaterial("... crew")}
        onUpdate={(sprite) => placePill(sprite, "left", parentScale)}
        renderOrder={10}
      />
      {family.deepCount > 0 && (
        <sprite
          ref={deeper}
          userData={{ crewAgentIds: family.deepIds }}
          material={pillMaterial(
            `${family.deepCount} deeper`,
            deepSignal === undefined ? undefined : SIGNAL_HEX[deepSignal],
          )}
          onUpdate={(sprite) => placePill(sprite, "right", parentScale)}
          renderOrder={10}
        />
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a three.js sprite, not a DOM element; the accessible agent list mirrors the scene (ARCHITECTURE 2.8) */}
      <sprite
        ref={marker}
        visible={false}
        position={[
          Math.sin(marked.angle) * marked.radius,
          MARKER_Y * reach,
          Math.cos(marked.angle) * marked.radius,
        ]}
        scale={[PILL_SIZE[0], PILL_SIZE[1], 1]}
        renderOrder={10}
        onClick={onMarkerClick}
        userData={{ crewControl: true }}
      />
    </group>
  );
}

/** Beside the helmet, along the picture's own horizontal, whatever way the robot faces. */
function placeDot(dot: Mesh, x: number, z: number, scale: number): void {
  dot.position.set(x + DOT_ASIDE * scale, DOT_Y * scale, z - DOT_ASIDE * scale);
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
  useFrame(() => {
    const mesh = dot.current;
    if (mesh === null) return;
    mesh.visible = false;
    if (lineage === undefined) return;
    for (const id of lineage) {
      const place = places.get(id);
      const anchor =
        id === lineage[lineage.length - 1] ? anchors.getAnchor(agentAnchorId(id)) : undefined;
      if (place !== undefined && !place.hidden) placeDot(mesh, place.x, place.z, HELPER_SCALE);
      else if (anchor !== undefined) placeDot(mesh, anchor[0], anchor[2], 1);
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

/** One subagent: the same Pip as in `AgentBlock`, its collar in the parent's color, and a result cube. */
function CrewBot({ member, projectId, record, reducedMotion, now, register }: CrewBotProps) {
  const geo = sharedGeometries("pip");
  const { body: suit, trim } = agentColors(member.view);
  const mark = projectId === null ? suit : projectColor(projectId);
  // The parent wears this color as its suit.
  const collar = suitColor(trim);
  const robot = useMemo(() => createRobot("pip"), []);
  useEffect(() => () => robot.dispose(), [robot]);
  const root = useRef<Group>(null);
  const torso = useRef<Mesh>(null);
  const head = useRef<Mesh>(null);
  const scarf = useRef<Mesh>(null);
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
  useAttentionMarks(root, latest, reducedMotion, now);

  useLayoutEffect(() => {
    if (root.current === null || torso.current === null || head.current === null) return;
    if (scarf.current === null || cube.current === null) return;
    register(member.id, {
      root: root.current,
      robot,
      torso: torso.current,
      head: head.current,
      scarf: scarf.current,
      cube: cube.current,
      suitHex: suit,
      markHex: mark,
      trimHex: collar,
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
    });
    return () => register(member.id, null);
  }, [register, member.id, robot, suit, mark, collar]);

  return (
    <group ref={root} visible={false} scale={HELPER_SCALE} userData={{ agentId: member.id }}>
      <primitive object={robot.root} dispose={null} />
      <mesh ref={torso} geometry={geo.torso} material={pointerMaterial()} />
      <mesh ref={head} geometry={geo.head} material={pointerMaterial()} />
      <mesh
        geometry={geo.legs}
        material={pointerMaterial()}
        scale={BODY_SCALE}
        userData={{ isHull: true }}
      />
      <mesh ref={scarf} geometry={geo.scarf} material={colorMaterial(collar)} />
      <mesh
        ref={cube}
        geometry={crewGeometries().cube}
        material={colorMaterial(collar)}
        visible={false}
      />
    </group>
  );
}
