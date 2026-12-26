import type { ActivityView } from "../../agents/types.ts";
import { areaFor, type WorkArea } from "../../agents/workLoop.ts";

// Crowding (ARCHITECTURE 2.9): up to three subagents per parent get their own bot; the rest stand
// behind one "+N crew" marker. Clicking the marker fans them all out for a short while. Whoever
// has or leads to an open request always gets a bot of its own, past three if need be.

export const CREW_INDIVIDUAL_LIMIT = 3;
/** How long a click on the marker keeps every bot out. */
export const FAN_OUT_MS = 4000;

export interface CrewClock {
  readonly nowMs: number;
  /** When the marker was last clicked, on the same clock as `nowMs`. */
  readonly fannedAtMs?: number;
}

export interface CrewMarker {
  readonly count: number;
  readonly hiddenIds: string[];
}

export interface CrewView {
  /** Ids that get their own bot, in input order. */
  readonly individual: string[];
  readonly marker?: CrewMarker;
}

/**
 * The work a helper acts out. A guess has to say "Possibly" (ARCHITECTURE 2.1), and nothing beside
 * a helper does yet, so it stands in its ordinary pose then.
 */
export function recordedWork(
  entry: { readonly activity: ActivityView; readonly heuristic?: boolean | undefined } | undefined,
): WorkArea | undefined {
  return entry === undefined || entry.heuristic === true ? undefined : areaFor(entry.activity);
}

/** `urgency` ranks who gets a bot first, equals in input order; above 0 is never put away. */
export function collapseCrew(
  ids: readonly string[],
  clock: CrewClock,
  urgency: (id: string) => number = () => 0,
): CrewView {
  const { nowMs, fannedAtMs } = clock;
  const fanned = fannedAtMs !== undefined && nowMs >= fannedAtMs && nowMs < fannedAtMs + FAN_OUT_MS;
  if (fanned || ids.length <= CREW_INDIVIDUAL_LIMIT) return { individual: [...ids] };
  const ranked = [...ids].sort((a, b) => urgency(b) - urgency(a));
  const needed = ids.filter((id) => urgency(id) > 0).length;
  const shown = new Set(ranked.slice(0, Math.max(CREW_INDIVIDUAL_LIMIT, needed)));
  const hiddenIds = ids.filter((id) => !shown.has(id));
  if (hiddenIds.length === 0) return { individual: [...ids] };
  return {
    individual: ids.filter((id) => shown.has(id)),
    marker: { count: hiddenIds.length, hiddenIds },
  };
}

export function crewMarkerLabel(count: number): string {
  return `+${count} crew`;
}
