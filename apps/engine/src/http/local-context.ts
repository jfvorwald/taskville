import { type ProjectState, projectStateHash, type Session } from "@taskville/domain/reducer";
import type { StoredEnvelope } from "@taskville/protocol";
import type { Context } from "hono";
import { LOCAL_CONTEXT_FIELDS } from "../ingest/normalize.ts";
import type { AppEnv } from "./app.ts";

// Local context (M11.10): a session's `title` and `promptLine` are shown to a paired browser
// session and to no other reader. Every route that answers with events or state asks here. Only
// what is sent changes: stored events, projections, hashes and IDs stay as they are.

/** Whether this request's answer may carry local context. Anything but a paired session may not. */
export const readsLocalContext = (c: Context<AppEnv>): boolean => c.get("credential") === "session";

/** The event as this reader gets it. */
export function eventFor(event: StoredEnvelope, localContext: boolean): StoredEnvelope {
  const field = localContext ? undefined : LOCAL_CONTEXT_FIELDS[event.type];
  if (field === undefined || !Object.hasOwn(event.payload, field)) return event;
  const { [field]: _local, ...payload } = event.payload as Record<string, unknown>;
  return { ...event, payload } as StoredEnvelope;
}

function withoutLocalContext(state: ProjectState): ProjectState {
  let changed = false;
  const sessions = Object.entries(state.sessions).map(([id, session]): [string, Session] => {
    if (session.title === undefined && session.promptLine === undefined) return [id, session];
    changed = true;
    const { title: _title, promptLine: _promptLine, ...rest } = session;
    return [id, rest];
  });
  return changed ? { ...state, sessions: Object.fromEntries(sessions) } : state;
}

/**
 * The state this reader gets, and the hash of exactly that. `storedHash` is the hash of `state`
 * as it is, if already known.
 */
export function stateFor(
  state: ProjectState,
  localContext: boolean,
  storedHash?: string,
): { state: ProjectState; stateHash: string } {
  const sent = localContext ? state : withoutLocalContext(state);
  const stateHash =
    sent === state && storedHash !== undefined ? storedHash : projectStateHash(sent);
  return { state: sent, stateHash };
}
