import type { AttentionLevelView } from "../agents/types.ts";

// The request ring's pulse as a pure function of the time since the record began (ARCHITECTURE.md
// 2.2, blink safety). It is a smooth sine, never above 1 Hz, so it cannot reach 3 flashes per
// second. After 10 minutes unhandled it slows down but the ring stays. The phase is accumulated
// across the slowdown, so intensity never steps. Reduced motion turns the pulse into a steady
// ring. Trouble has no ring: its outline on the robot is steady (`agents/robot`).

export interface PulseState {
  /** 0..1; how strongly the ring is drawn. */
  intensity: number;
  /** Whether the agent gets a ring at all. */
  ring: boolean;
  /** Current pulse rate in Hz; 0 when steady or when there is no pulse. */
  frequencyHz: number;
}

export interface PulseInput {
  /** Milliseconds since the attention record's `since`, from the attention selector's clock. */
  elapsedMs: number;
  reducedMotion: boolean;
}

const SLOW_AFTER_MS = 10 * 60_000;
const PULSE_HZ = 1;
const SLOW_HZ = 0.5;
/** Intensity of the steady ring under reduced motion. */
const STEADY_INTENSITY = 0.8;

/**
 * Pulse state for one agent. Pass `out` from a frame loop to reuse one object per agent; without
 * it a new object is returned.
 */
export function attentionPulse(
  level: AttentionLevelView,
  input: PulseInput,
  out: PulseState = { intensity: 0, ring: false, frequencyHz: 0 },
): PulseState {
  if (level !== "needs_you") return set(out, 0, false, 0);
  if (input.reducedMotion) return set(out, STEADY_INTENSITY, true, 0);

  const ms = Number.isFinite(input.elapsedMs) ? Math.max(0, input.elapsedMs) : 0;
  const slow = ms > SLOW_AFTER_MS;
  const cycles =
    (Math.min(ms, SLOW_AFTER_MS) / 1000) * PULSE_HZ +
    (Math.max(0, ms - SLOW_AFTER_MS) / 1000) * SLOW_HZ;
  const intensity = 0.5 - 0.5 * Math.cos(2 * Math.PI * cycles);
  return set(out, Math.min(1, Math.max(0, intensity)), true, slow ? SLOW_HZ : PULSE_HZ);
}

function set(out: PulseState, intensity: number, ring: boolean, frequencyHz: number): PulseState {
  out.intensity = intensity;
  out.ring = ring;
  out.frequencyHz = frequencyHz;
  return out;
}
