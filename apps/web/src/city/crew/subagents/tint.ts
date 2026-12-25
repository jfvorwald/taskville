import type { Attention } from "../../../data/domain.ts";
import { TROUBLE } from "../../agents/robot/materials.ts";
import { REQUEST } from "../../attention/resources.ts";

// A subagent is drawn only as a crew bot, so the bot carries the attention signal a block agent
// would get: the raised palm and ring when it needs you, the outline when it is in trouble,
// nothing for waiting. Bots out of sight pass theirs on to the pill that stands for them.

export type CrewSignal = "needs_you" | "trouble";

/** The colors of the two signals, the same as on a session's robot. */
export const SIGNAL_HEX: Record<CrewSignal, string> = { needs_you: REQUEST, trouble: TROUBLE };

/** The signal for one subagent from the store's attention records (most urgent first). */
export function crewSignal(
  agent: { id: string },
  attention: readonly Attention[],
): CrewSignal | undefined {
  const level = attention.find((a) => a.agentId === agent.id)?.level;
  return level === "waiting" ? undefined : level;
}
