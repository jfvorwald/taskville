import type { AgentKindView } from "./types.ts";

/** Helpers are 46 px tall where sessions are 70 (M11.15), whatever their generation. */
const HELPER_SCALE = 2 / 3;

/** Size of a bot. Sessions, leads and teammates are full size; every subagent is one size smaller. */
export function agentScale(kind: AgentKindView): number {
  return kind === "subagent" ? HELPER_SCALE : 1;
}
