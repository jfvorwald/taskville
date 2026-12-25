// The one place the web app reaches into the shared packages.
//
// `apps/web/package.json` does not yet declare `@taskville/domain` or `@taskville/protocol`
// (shared files are off limits to M3.02), so these re-exports use relative paths. When the
// dependencies are added, replace each path with its package export (`@taskville/domain/reducer`,
// `@taskville/domain/selectors`, `@taskville/protocol`) here; nothing else changes.

export {
  type Agent,
  type AgentActivity,
  compareTimestamps,
  initialState,
  type PendingRequest,
  type ProjectState,
  projectStateHash,
  REDUCER_VERSION,
  reduce,
  type Session,
  type ToolCall,
} from "../../../../packages/domain/src/reducer/index.ts";
export {
  type AttentionCounts,
  attention,
  attentionCounts,
  presenceIndex,
  SILENT_THRESHOLD_MS,
} from "../../../../packages/domain/src/selectors/index.ts";
export { isOpenRequest } from "../../../../packages/domain/src/selectors/presence.ts";
export {
  type Attention,
  attentionSchema,
  type CityFrame,
  type CityProject,
  cityFrameSchema,
  type SnapshotResponse,
  type SseFrame,
  type StoredEnvelope,
  type StoredEnvelopeOf,
  type StoredPayload,
  snapshotResponseSchema,
  sseFrameSchema,
  storedEnvelopeSchema,
  timestampSchema,
} from "../../../../packages/protocol/src/index.ts";
