import { useFrame } from "@react-three/fiber";
import { type RefObject, useEffect, useRef } from "react";
import type { Group, Object3D, Scene } from "three";
import type { AgentView, AttentionLevelView } from "../agents/types.ts";
import type { BreakActivity } from "../breaks/types.ts";
import { attentionEmote, type Emote } from "./emote.ts";
import { type AttentionMarks, createAttentionMarks } from "./marks.ts";
import { attentionPulse, type PulseInput, type PulseState } from "./pulse.ts";
import { addGroundRing, type GroundRing } from "./rings.ts";

/** The request ring at the trough of its pulse; at the peak it is full. */
const RING_TROUGH = 0.55;

/** The scene a body stands in, once it is in one. */
function sceneOf(body: Object3D): Scene | null {
  let top = body;
  while (top.parent !== null) top = top.parent;
  return (top as Scene).isScene === true ? (top as Scene) : null;
}

/**
 * Draws one agent's ground ring and attention marks each frame: the quiet ring in the suit's
 * color, the amber one in its place pulsing with the time since a request began, and the emote
 * beside the head. `now` is the clock the attention selector used (the data store's `now`). A
 * record whose start does not parse gets a steady ring, not a pulse. Nothing is allocated per
 * frame.
 */
export function useAttentionMarks(
  root: RefObject<Group | null>,
  view: RefObject<AgentView>,
  color: string,
  reducedMotion: boolean,
  now: () => number = Date.now,
): void {
  const marks = useRef<AttentionMarks | null>(null);
  const ring = useRef<{ mark: GroundRing; remove: () => void } | null>(null);
  const state = useRef<PulseState>({ intensity: 0, ring: false, frequencyHz: 0 });
  const input = useRef<PulseInput>({ elapsedMs: 0, reducedMotion });
  // The emote follows the level and kind, which change rarely, so it is looked up on a change.
  const shown = useRef<{
    level: AttentionLevelView | null;
    kind: string;
    breakActivity: BreakActivity | null;
    emote: Emote | null;
  }>({
    level: null,
    kind: "",
    breakActivity: null,
    emote: null,
  });

  useEffect(
    () => () => {
      marks.current?.dispose();
      marks.current = null;
      ring.current?.remove();
      ring.current = null;
    },
    [],
  );

  useFrame(() => {
    const g = root.current;
    if (g === null) return;
    if (ring.current === null) {
      const scene = sceneOf(g);
      if (scene !== null) {
        const mark: GroundRing = { root: g, color, request: null };
        ring.current = { mark, remove: addGroundRing(scene, mark) };
      }
    }
    const mark = ring.current?.mark;
    if (mark !== undefined) mark.color = color;
    const a = view.current.attention;
    if (a === undefined) {
      // Nothing needs showing, and no marks were ever made for an agent that never needed them.
      if (mark !== undefined) mark.request = null;
      marks.current?.update(null);
      return;
    }
    input.current.elapsedMs = a.sinceMs === undefined ? 0 : now() - a.sinceMs;
    // Without a start there is no phase to follow; a frozen trough would look like no ring.
    input.current.reducedMotion = reducedMotion || a.sinceMs === undefined;
    const pulse = attentionPulse(a.level, input.current, state.current);
    if (mark !== undefined)
      mark.request = pulse.ring ? RING_TROUGH + (1 - RING_TROUGH) * pulse.intensity : null;
    const kind = a.kind ?? "";
    const was = shown.current;
    const onBreak = a.breakActivity ?? null;
    if (was.level !== a.level || was.kind !== kind || was.breakActivity !== onBreak) {
      was.level = a.level;
      was.kind = kind;
      was.breakActivity = onBreak;
      was.emote = attentionEmote({ level: a.level, kind }, onBreak);
    }
    const emote = was.emote;
    if (marks.current === null) {
      if (emote === null) return;
      marks.current = createAttentionMarks(g);
    }
    marks.current.update(emote);
  });
}
