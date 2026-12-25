import { PAINT_MS } from "../../data/describe.ts";

// M11.18: the one sentence at the foot (design "Recent activity"). It is held a moment before the
// newest takes its place; a request or a failure does not wait. Pure: the caller keeps the result.

/** How long a sentence is held. */
export const HOLD_MS = Math.max(750, PAINT_MS);

export interface Changed {
  readonly eventId: string;
  readonly kind: string;
  readonly phase?: string;
}

export interface PaintedChange<T extends Changed> {
  readonly change: T;
  /** When the sentence shown was first painted. */
  readonly at: number;
  /** Set while a newer change waits. */
  readonly dueAt?: number;
}

const urgent = ({ kind, phase }: Changed): boolean =>
  kind.startsWith("request.") || kind === "session.turn_failed" || phase === "failed";

export function paceChange<T extends Changed>(
  painted: PaintedChange<T> | undefined,
  latest: T,
  now: number,
): PaintedChange<T> {
  if (painted === undefined) return { change: latest, at: now };
  if (painted.change.eventId === latest.eventId) return { change: latest, at: painted.at };
  if (urgent(latest) || now - painted.at >= HOLD_MS) return { change: latest, at: now };
  return { change: painted.change, at: painted.at, dueAt: painted.at + HOLD_MS };
}
