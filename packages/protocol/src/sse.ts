import { z } from "zod";
import { storedEnvelopeSchema } from "./envelope.ts";
import {
  idSchema,
  nonNegativeIntSchema,
  positiveIntSchema,
  timestampSchema,
} from "./primitives.ts";

// SSE frames of `GET /v1/projects/:id/events` (contracts/http-api.md). A frame is described here
// after its `data` line has been JSON-parsed and its `id` line read as a number.

export const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
/** Frames queued per subscriber before it is cut off with `resnapshot` / `slow_consumer`. */
export const SSE_SUBSCRIBER_QUEUE_LIMIT = 1000;

export const RESNAPSHOT_REASONS = [
  "cursor_ahead_of_head",
  "slow_consumer",
  "reducer_rebuilt",
] as const;
export type ResnapshotReason = (typeof RESNAPSHOT_REASONS)[number];

/** `event: event`; `id` is the envelope's ingest sequence, so clients resume from it. */
export const sseEventFrameSchema = z
  .strictObject({ event: z.literal("event"), id: positiveIntSchema, data: storedEnvelopeSchema })
  .superRefine((frame, ctx) => {
    if (frame.id !== frame.data.ingestSequence) {
      ctx.addIssue({ code: "custom", path: ["id"], message: "id must equal data.ingestSequence" });
    }
  });

/** `event: heartbeat`, every 15 s, no id. */
export const sseHeartbeatFrameSchema = z.strictObject({
  event: z.literal("heartbeat"),
  data: z.strictObject({ head: nonNegativeIntSchema }),
});

/** `event: resnapshot`; the server closes the stream after it. */
export const sseResnapshotFrameSchema = z.strictObject({
  event: z.literal("resnapshot"),
  data: z.strictObject({ reason: z.enum(RESNAPSHOT_REASONS) }),
});

export const sseFrameSchema = z.discriminatedUnion("event", [
  sseEventFrameSchema,
  sseHeartbeatFrameSchema,
  sseResnapshotFrameSchema,
]);
export type SseFrame = z.output<typeof sseFrameSchema>;
export type SseEventName = SseFrame["event"];

// SSE frames of `GET /v1/attention/events?view=city` (contracts/http-api.md): every project on one
// connection. None carries an `id`, because each project has its own sequence.

/** A project as the city stream names it: `head` is where its events continue from. */
export const cityProjectSchema = z.strictObject({
  id: idSchema,
  name: z.string(),
  builtin: z.boolean(),
  head: nonNegativeIntSchema,
});
export type CityProject = z.output<typeof cityProjectSchema>;

/** `event: registry`, always first: every project, sorted by ID. */
export const cityRegistryFrameSchema = z.strictObject({
  event: z.literal("registry"),
  data: z.strictObject({ projects: z.array(cityProjectSchema), computedAt: timestampSchema }),
});

/** `event: event`: one committed event of any project. */
export const cityEventFrameSchema = z.strictObject({
  event: z.literal("event"),
  data: storedEnvelopeSchema,
});

/** `event: project`: a project created after the registry, before any of its events. */
export const cityProjectFrameSchema = z.strictObject({
  event: z.literal("project"),
  data: cityProjectSchema,
});

/**
 * `event: resnapshot`. `gap`: one project skipped ahead to `head` and the stream goes on.
 * `slow_consumer`: the stream ends.
 */
export const cityResnapshotFrameSchema = z.strictObject({
  event: z.literal("resnapshot"),
  data: z.discriminatedUnion("reason", [
    z.strictObject({ reason: z.literal("gap"), projectId: idSchema, head: nonNegativeIntSchema }),
    z.strictObject({ reason: z.literal("slow_consumer") }),
  ]),
});

/** `event: heartbeat`, every 15 s: every project's head in storage. */
export const cityHeartbeatFrameSchema = z.strictObject({
  event: z.literal("heartbeat"),
  data: z.strictObject({ heads: z.record(idSchema, nonNegativeIntSchema) }),
});

export const cityFrameSchema = z.discriminatedUnion("event", [
  cityRegistryFrameSchema,
  cityEventFrameSchema,
  cityProjectFrameSchema,
  cityResnapshotFrameSchema,
  cityHeartbeatFrameSchema,
]);
export type CityFrame = z.output<typeof cityFrameSchema>;
