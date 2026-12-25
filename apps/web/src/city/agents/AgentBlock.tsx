import { useFrame } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { Group, Mesh } from "three";
import { useAttentionMarks } from "../attention/useAttentionMarks.ts";
import { agentColors, projectColor } from "./identity.ts";
import { LabelSprite } from "./LabelSprite.tsx";
import { agentLabel } from "./label.ts";
import { LABEL_HEIGHT } from "./labelEntries.ts";
import { colorMaterial, sharedGeometries } from "./resources.ts";
import { pointerMaterial, robotMaterials, suitColor } from "./robot/materials.ts";
import { BODY_SCALE, createRobot, type RobotInput, viewerOf } from "./robot/robot.ts";
import { agentScale } from "./scale.ts";
import type { AgentView } from "./types.ts";
import { workAreaOf } from "./workLoop.ts";

export interface AgentBlockProps {
  agent: AgentView;
  /** The project the agent works in: its color is on the chest. */
  projectId?: string | null;
  /** Stand still: no walking, no work loops (reduced motion). */
  reducedMotion?: boolean;
  /** Draw the name and status as a local sprite label. False when the world-labels slot draws them. */
  localLabel?: boolean;
  /** The clock the attention marks pulse on; the data store's `now`. Default `Date.now`. */
  now?: () => number;
}

/**
 * One robot: Courier for a session, Pip for a helper. The position comes from `agent.placement`
 * (navigation owns it); the frame loop only writes transforms.
 */
export function AgentBlock({
  agent,
  projectId = null,
  reducedMotion = false,
  localLabel = true,
  now,
}: AgentBlockProps) {
  const kind = agent.kind === "subagent" ? "pip" : "courier";
  const geo = sharedGeometries(kind);
  const colors = agentColors(agent);
  // The collar shows the team or the parent. A session on its own has neither.
  const collar = suitColor(
    agent.kind === "subagent" || agent.teamId !== undefined ? colors.trim : colors.body,
  );
  const scale = agentScale(agent.kind);
  const trouble = agent.attention?.level === "trouble";

  const robot = useMemo(() => createRobot(kind), [kind]);
  useEffect(() => () => robot.dispose(), [robot]);
  const materials = robotMaterials({
    suit: colors.body,
    trouble,
    ...(projectId === null ? {} : { mark: projectColor(projectId) }),
  });
  // Only on a change: Crew view fades a bot by swapping its materials for copies (`setDim`).
  useLayoutEffect(() => robot.setMaterials(materials), [robot, materials]);

  const root = useRef<Group>(null);
  const torso = useRef<Mesh>(null);
  const head = useRef<Mesh>(null);
  const scarf = useRef<Mesh>(null);
  const input = useRef<RobotInput>({
    x: 0,
    z: 0,
    heading: 0,
    work: undefined,
    asking: false,
    seconds: 0,
    still: false,
  });

  // `agent` is a new object on every store update, but the view's `placement` is stable, so the
  // frame loop reads the latest props through a ref instead of re-subscribing.
  const latest = useRef(agent);
  latest.current = agent;

  useAttentionMarks(root, latest, reducedMotion, now);

  useFrame((state) => {
    const g = root.current;
    if (g === null) return;
    const v = latest.current;
    const p = v.placement;
    g.position.set(p.x, p.y, p.z);
    g.rotation.y = p.heading;
    const next = input.current;
    next.x = p.x;
    next.z = p.z;
    next.heading = p.heading;
    next.work = workAreaOf(v);
    next.asking = v.attention?.level === "needs_you";
    next.viewer = viewerOf(state.camera);
    next.seconds = state.clock.elapsedTime;
    next.still = reducedMotion;
    robot.update(next);
    if (torso.current !== null) robot.follow("body", torso.current);
    if (scarf.current !== null) robot.follow("body", scarf.current);
    if (head.current !== null) robot.follow("head", head.current);
  });

  // Strings, not the label object: the sprite redraws only when the text really changes.
  const { name, status } = agentLabel(agent);

  return (
    <group ref={root} scale={scale} userData={{ agentId: agent.id }}>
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
      {localLabel && (
        <LabelSprite name={name} status={status} y={LABEL_HEIGHT + 0.1} inverseScale={1 / scale} />
      )}
    </group>
  );
}
