import { randomUUID } from "node:crypto";
import type { ProjectState } from "@taskville/domain/reducer";
import { ID_MAX_LENGTH, type StoredEnvelope } from "@taskville/protocol";
import {
  clientContentHash,
  ENGINE_SOURCE_ID,
  type ProjectionReducer,
  type Storage,
} from "../storage/index.ts";

export interface ExpiredRequest {
  projectId: string;
  requestId: string;
}

/**
 * Engine start rule (ARCHITECTURE.md 6, data-model.md): a request or folded
 * bridge alias still waiting lost its hook connection with the old process, so each gets a
 * `request.expired` event from `taskville:engine`. One transaction per project
 * appends the events, applies them, and writes the projection. Run after the
 * stale-projection rebuild and before the server listens, so no subscriber
 * can miss them.
 *
 * The expiry ends the hold. A request says `stillWaits: "possibly"` with it and stays open
 * (M11.58), unless the computer was started since it was asked, and then its need is over too.
 * A request expires once; a later boot writes for it again only to end a need it had kept.
 */
export function expireOpenRequests(
  storage: Storage,
  reducer: ProjectionReducer<ProjectState>,
  options: {
    now?: () => Date;
    newEventId?: () => string;
    /** Whether the computer was started after this time: a request from before waits no more. */
    restartedSince?: (askedAt: string) => boolean;
  } = {},
): ExpiredRequest[] {
  const now = (options.now ?? (() => new Date()))().toISOString();
  const newEventId = options.newEventId ?? randomUUID;
  const restartedSince = options.restartedSince ?? (() => false);
  const expired: ExpiredRequest[] = [];
  for (const project of storage.projects()) {
    storage.transaction((tx) => {
      const head = tx.head(project.id) ?? 0;
      const stored = tx.projection<ProjectState>(project.id);
      let state =
        stored && stored.reducerVersion === reducer.version && stored.head === head
          ? stored.state
          : [...tx.events(project.id)].reduce(reducer.apply, reducer.initial(project.id));
      const openRequests = new Set(
        Object.values(state.requests)
          .filter((request) => request.state === "open")
          .map((request) => request.id),
      );
      const openAliases = Object.entries(state.bridgeAliases ?? {})
        .filter(([, alias]) => alias.projectId === project.id && alias.closedAt === undefined)
        .map(([id]) => id);
      const due: { requestId: string; stillWaits?: "possibly" }[] = [];
      for (const requestId of [...new Set([...openRequests, ...openAliases])].sort()) {
        // An alias has no record of its own: the wait it was folded into says what remains.
        const request = openRequests.has(requestId) ? state.requests[requestId] : undefined;
        if (request === undefined || restartedSince(request.openedAt)) due.push({ requestId });
        else if (request.restartedAt === undefined) due.push({ requestId, stillWaits: "possibly" });
      }
      if (due.length === 0) return;
      let sequence = head;
      for (const payload of due) {
        const { requestId } = payload;
        sequence += 1;
        const key = `request.expired:${requestId}`;
        // Fall back to the ingest sequence for long or reused request IDs.
        const sourceEventId =
          key.length <= ID_MAX_LENGTH &&
          tx.findEventBySourceKey(project.id, ENGINE_SOURCE_ID, key) === undefined
            ? key
            : `request.expired@${sequence}`;
        const event: StoredEnvelope = {
          schemaVersion: 1,
          eventId: newEventId(),
          projectId: project.id,
          sourceId: ENGINE_SOURCE_ID,
          sourceEventId,
          occurredAt: now,
          receivedAt: now,
          ingestSequence: sequence,
          type: "request.expired",
          payload,
          evidenceIds: [],
          provenance: "live",
          late: false,
        };
        tx.appendEvent(event, clientContentHash(event));
        state = reducer.apply(state, event);
        expired.push({ projectId: project.id, requestId });
      }
      tx.writeProjection({
        projectId: project.id,
        reducerVersion: reducer.version,
        head: sequence,
        state,
      });
    });
  }
  return expired;
}
