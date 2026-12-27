import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import { BoxGeometry, type Group } from "three";
import { type Surface, withholds } from "../../../data/capabilities.ts";
import { useData } from "../../../data/react.ts";
import type { DataStore } from "../../../data/store.ts";
import { usePrivacy } from "../../../overlays/settings/privacy.ts";
import { NO_PROJECT, projectColor } from "../../agents/identity.ts";
import { LabelSprite } from "../../agents/LabelSprite.tsx";
import { colorMaterial } from "../../agents/resources.ts";
import type { AgentView } from "../../agents/types.ts";
import { BADGE_ASIDE, EMOTE_Y } from "../../attention/marks.ts";
import { CITY_LAYOUT } from "../../layout/index.ts";
import { TeamAttribution } from "../attention/TeamAttribution.tsx";
import { teamAccessories } from "./accessories.ts";
import { teammateIdle } from "./idle.ts";
import { QUEUE_PAGE_SIZE as PAGE_SIZE, type Paged, useQueuePage } from "./pages.ts";
import { dispatchQueue, taskTitle, teamProgress, teamTitle } from "./queue.ts";

const STATUS_COLOR = {
  pending: "#9aa7ad",
  claimed: "#5aa9c9",
  completed: "#6eb58b",
  unknown: "#aaa2b8",
};

function AgentDecoration({
  view,
  hat,
  store,
  geometry,
}: {
  view: AgentView;
  hat: boolean;
  store: DataStore;
  geometry: BoxGeometry;
}) {
  const root = useRef<Group>(null);
  const sleeping = useRef<Group>(null);
  const guessed = useRef<Group>(null);
  const state = useData((s) => s.state, store);
  const idleInput = useMemo(() => {
    const agent = state?.agents[view.id];
    return {
      activity: view.activity,
      openToolCalls: Object.values(state?.toolCalls ?? {}).filter(
        (t) => t.agentId === view.id && t.phase === "running",
      ).length,
      claimedTasks: Object.values(state?.tasks ?? {}).filter(
        (t) =>
          t.assignedAgentIds.includes(view.id) &&
          (t.status === "assigned" || t.status === "running"),
      ).length,
      ...(agent === undefined ? {} : { lastEventAtMs: Date.parse(agent.lastSeenAt) }),
    };
  }, [state, view.id, view.activity]);
  useFrame(() => {
    if (root.current === null) return;
    const p = view.placement;
    root.current.position.set(p.x, p.y, p.z);
    root.current.rotation.y = p.heading;
    const idle = teammateIdle(idleInput, store.now());
    const show = view.kind === "teammate" && view.attention === undefined;
    if (sleeping.current) sleeping.current.visible = show && idle.idle && !idle.heuristic;
    if (guessed.current) guessed.current.visible = show && idle.idle && idle.heuristic;
  });
  return (
    <group ref={root}>
      {hat && (
        <group position={[0, 3.34, 0]} scale={3.6} userData={{ hardHat: true }}>
          <mesh
            geometry={geometry}
            material={colorMaterial("#e4bd60")}
            scale={[0.38, 0.04, 0.34]}
          />
          <mesh
            geometry={geometry}
            material={colorMaterial("#e4bd60")}
            position={[0, 0.07, 0]}
            scale={[0.28, 0.12, 0.27]}
          />
        </group>
      )}
      {/* Where an emote would be: these show only without one. */}
      <group ref={sleeping} visible={false}>
        <LabelSprite name="zzz" status="Idle" y={EMOTE_Y} aside={BADGE_ASIDE} inverseScale={1} />
      </group>
      <group ref={guessed} visible={false}>
        <LabelSprite
          name="zzz"
          status="Quiet (heuristic)"
          y={EMOTE_Y}
          aside={BADGE_ASIDE}
          inverseScale={1}
        />
      </group>
    </group>
  );
}

/** Decorations share the navigator's live placements; they never draw another agent body. */
export function TeamDecorations({
  views,
  store,
  surface,
  projectOf,
}: {
  views: readonly AgentView[];
  store: DataStore;
  surface: Surface;
  /** Where one city shows several projects: the project of each agent. */
  projectOf?: ((agentId: string) => string | undefined) | undefined;
}) {
  const state = useData((s) => s.state, store);
  const storeProject = useData((s) => s.projectId, store);
  const privacy = usePrivacy();
  const geometry = useMemo(() => new BoxGeometry(1, 1, 1), []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const accessories = teamAccessories(views);
  const dispatch = CITY_LAYOUT.areas.find((a) => a.id === "dispatch");
  if (state === null || dispatch === undefined) return null;
  return (
    <>
      <TeamAttribution views={views} store={store} surface={surface} />
      {accessories.map((a) => {
        const view = views.find((v) => v.id === a.agentId);
        return view === undefined ? null : (
          <AgentDecoration
            key={a.agentId}
            view={view}
            hat={a.hardHat}
            store={store}
            geometry={geometry}
          />
        );
      })}
      {Object.values(state.teams)
        .filter((t) => t.endedAt === undefined && ((store as Paged).queued?.(t.id) ?? true))
        .map((team, i) => {
          const queue = dispatchQueue(state, team.id);
          const progress = teamProgress(state, team.id);
          const mates = views.filter((v) => v.teamId === team.id && v.kind === "teammate");
          // The team's project is its lead's, whether or not anybody stands by the queue.
          const project = projectOf?.(team.leadAgentId) ?? storeProject;
          return (
            <TeamQueue
              key={team.id}
              teamId={team.id}
              store={store}
              surface={surface}
              name={teamTitle(team.name, privacy)}
              color={project === null ? NO_PROJECT : projectColor(project)}
              queue={queue}
              progress={progress}
              mates={mates}
              geometry={geometry}
              position={[
                dispatch.footprint.cx + i * 1.6,
                dispatch.height + 0.6,
                dispatch.footprint.cz,
              ]}
              rowZ={dispatch.footprint.halfZ + 0.15}
            />
          );
        })}
    </>
  );
}

function TeamQueue({
  store,
  teamId,
  name,
  color,
  queue,
  progress,
  mates,
  geometry,
  position,
  rowZ,
  surface,
}: {
  store: DataStore;
  surface: Surface;
  teamId: string;
  name: string;
  /** The project's, which its people wear. */
  color: string;
  queue: ReturnType<typeof dispatchQueue>;
  progress: ReturnType<typeof teamProgress>;
  mates: readonly AgentView[];
  geometry: BoxGeometry;
  position: [number, number, number];
  rowZ: number;
}) {
  const { page, move } = useQueuePage(store, teamId);
  const privacy = usePrivacy();
  const lastPage = Math.max(0, Math.ceil(queue.length / PAGE_SIZE) - 1);
  return (
    <group position={position}>
      <LabelSprite
        name={name}
        status={`${progress.completed}/${progress.total} completed`}
        y={0.5}
        inverseScale={1}
      />
      {mates.map((mate, n) => {
        const tasks = queue.filter((t) =>
          t.state === "completed"
            ? t.completedByAgentId === mate.id
            : t.claimedBy.includes(mate.id),
        );
        const status = tasks.some((t) => t.state === "claimed")
          ? "claimed"
          : tasks.some((t) => t.state === "completed")
            ? "completed"
            : "unknown";
        return (
          <mesh
            key={mate.id}
            geometry={geometry}
            material={colorMaterial(STATUS_COLOR[status])}
            scale={[0.12, 0.12, 0.12]}
            position={[n * 0.22, 0, 0]}
            userData={{ teamId, teammateId: mate.id, state: status }}
          />
        );
      })}
      {queue.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map((task, n) => (
        <group
          key={task.taskId}
          position={[0, 0.9 + n * 0.4, rowZ]}
          userData={{ teamId, taskId: task.taskId, state: task.state }}
        >
          <mesh geometry={geometry} material={colorMaterial(color)} scale={[0.12, 0.12, 0.12]} />
          <LabelSprite
            name={taskTitle(task, withholds(surface, privacy))}
            status={task.state}
            y={0.12}
            inverseScale={1}
          />
        </group>
      ))}
      {(["previous", "next"] as const).map((direction) => {
        const next = direction === "next";
        if (next ? page === lastPage : page === 0) return null;
        return (
          // biome-ignore lint/a11y/noStaticElementInteractions: R3F scene group receives raycast clicks, not DOM events.
          <group
            key={direction}
            position={[next ? 0.65 : -0.65, 0.25, rowZ]}
            userData={{ teamId, queuePageDirection: direction }}
            onClick={(event) => {
              event.stopPropagation();
              move(next ? 1 : -1);
            }}
          >
            <mesh
              geometry={geometry}
              material={colorMaterial("#46535e")}
              scale={[1.15, 0.38, 0.16]}
            />
            <LabelSprite name={next ? "Next" : "Previous"} status="" y={0} inverseScale={1} />
          </group>
        );
      })}
    </group>
  );
}
