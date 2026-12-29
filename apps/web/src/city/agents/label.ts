import { activityWords, type Description } from "../../data/describe.ts";
import { shownName } from "../../data/privacy.ts";
import type { AgentView, AttentionView } from "./types.ts";

// Name and status text for the world-labels slot. Status updates the instant state changes, so
// this is a pure function of the view. Agent-supplied names are cleaned here and still rendered
// as text, never as markup (ARCHITECTURE 2.3).

export interface AgentLabel {
  readonly name: string;
  readonly status: string;
}

/** The described words for the agents in view (M11.13), looked up by label id. */
export interface Words {
  /** Stands even for an id `of` does not know: a recorded name is then not shown. */
  readonly privacy: boolean;
  of(id: string): Pick<Description, "name" | "line" | "context" | "parent"> | undefined;
}

export function agentLabel(v: AgentView): AgentLabel {
  return { name: labelName(v), status: labelStatus(v) };
}

/** `recorded` in the described words, when they are handed in. */
export function withWords(recorded: AgentLabel, id: string, words?: Words): AgentLabel {
  const said = words?.of(id);
  if (said === undefined) return words?.privacy ? { ...recorded, name: "An agent" } : recorded;
  const { name, line, context } = said;
  return { name, status: context === undefined ? line : `${line} · ${context}` };
}

/**
 * The secondary note for an agent the break plan has on a break (M9.04). Only a label that reads
 * exactly "Waiting" or "Idle" (a normal Stop) gets one; the status itself never changes (ARCHITECTURE 2.2).
 */
export function breakNote(status: string, onBreak: boolean): string | null {
  return onBreak && (status === "Waiting" || status === "Idle") ? "on break" : null;
}

function labelName(v: AgentView): string {
  // Never the ID: it can be a path or somebody's name.
  return shownName(v.displayName) ?? "Unknown";
}

function labelStatus(v: AgentView): string {
  const a = v.attention;
  if (a === undefined) return activityWords(v.activity, v.activityHeuristic === true);
  if (a.level === "needs_you")
    return a.heuristic === true || a.waitUncertain === true ? "Possibly needs you" : "Needs you";
  if (a.level === "waiting") return "Waiting";
  if (a.kind === "silent") return quietWords(a);
  const detail = shownName(a.detail, 200);
  const word = a.heuristic === true ? "Possible trouble" : "Trouble";
  return detail === undefined ? word : `${word}: ${detail}`;
}

/** Silence is a guess; its minutes are the selector's ("quiet for 12 min"). */
function quietWords(a: AttentionView): string {
  const minutes = /\d+ min/.exec(a.detail ?? "")?.[0];
  return minutes === undefined ? "Possibly gone quiet" : `Possibly gone quiet · ${minutes}`;
}
