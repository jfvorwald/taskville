import { z } from "zod";
import type { Activity } from "./enums.ts";

// The safe list of the watch-only live view (M12): all that may ever leave the owner's computer.
// Every object is strict, so a field this file does not name is refused wherever it is read.
// Adding one here changes what a rig sends, and the owner decides that (G10).

/** Per state. */
export const WATCH_MAX_PROJECTS = 64;
export const WATCH_MAX_AGENTS = 200;
/** The longest encoded state, in UTF-8 bytes. The bounds above keep a state under it. */
export const WATCH_MAX_BYTES = 64 * 1024;

export const WATCH_NAME_MAX = 24;
/** A character of several code points counts as one, so those are bounded too. */
const NAME_MAX_CODE_POINTS = 4 * WATCH_NAME_MAX;

// Characters that act on the text or draw nothing: controls, direction and other format
// characters, line breaks, halves of a pair, private use, what Unicode says to ignore, and two
// symbols that are blank on screen.
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u{1d159}]/u;
/** Any space but the plain one. */
const ODD_SPACE = /(?! )[\s\p{Zs}]/u;
/** Something to see. Spaces and marks alone would look like no name. */
const SEEN = /[\p{L}\p{N}\p{P}\p{S}]/u;

// Marks stack above and below their character, far enough to paint over other rows, so no more
// than four may follow each other. The cost: a few scripts write more. The Burmese word for
// "wash" has five, and Tibetan stacks for Sanskrit words have more. Such a name is refused.
const PILED = /\p{M}{5}/u;

// A name is counted as its reader counts it, in grapheme clusters: an accented letter is one,
// also when it is typed as a letter and a mark, and so is an emoji of several code points.
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const isName = (name: string): boolean =>
  SEEN.test(name) &&
  name === name.trim() &&
  !HIDDEN.test(name) &&
  !ODD_SPACE.test(name) &&
  !PILED.test(name) &&
  [...name].length <= NAME_MAX_CODE_POINTS &&
  [...graphemes.segment(name)].length <= WATCH_NAME_MAX;

/** A name the owner chose for a rig, a project or a rig's sessions. */
export const watchNameSchema = z
  .string()
  .refine(isName, `Must be 1 to ${WATCH_NAME_MAX} characters that can all be seen`);

/** A keyed hash, made on the rig. It stands for a project or an agent of one rig. */
export const watchIdSchema = z.string().regex(/^[0-9a-f]{16}$/);

/** When a session started: UTC, to the minute. */
const startSchema = z.iso.datetime({ precision: -1 });
/** UTC, to the second. */
const timeSchema = z.iso.datetime({ precision: 0 });

/**
 * The kinds of work that are sent. Written out, so that a new activity stays on the rig until it
 * is added here. `idle`, `waiting` and `unknown` are not kinds of work: presence says those.
 */
export const WATCH_WORK = [
  "implementing",
  "testing",
  "reviewing",
  "researching",
  "documenting",
  "dispatching",
  "handing_off",
] as const satisfies readonly Activity[];

/**
 * A recorded kind of work, or else the word of `presence` (domain `selectors/presence.ts`), less
 * `closed`, which is not sent.
 */
export const WATCH_ACTIVITIES = [
  ...WATCH_WORK,
  "working",
  "needs_you",
  "waiting",
  "idle",
  "failed",
  "unknown",
] as const;
export type WatchActivity = (typeof WATCH_ACTIVITIES)[number];

export const watchAgentSchema = z
  .strictObject({
    id: watchIdSchema,
    /** `unknown` where nothing recorded which it is. */
    kind: z.enum(["session", "helper", "unknown"]),
    activity: z.enum(WATCH_ACTIVITIES),
    /** Whose helper. Absent where the parent is not in the state. */
    parent: watchIdSchema.optional(),
    start: startSchema.optional(),
    /**
     * Since when somebody has been asked, never what. Absent on `needs_you` only where the time
     * cannot be written: the request is shown all the same.
     */
    needsSince: timeSchema.optional(),
    /** The source guessed who is asking. */
    possibly: z.literal(true).optional(),
  })
  .refine((a) => a.needsSince === undefined || a.activity === "needs_you", {
    message: "needsSince goes with needs_you",
  })
  .refine((a) => a.possibly === undefined || a.activity === "needs_you", {
    message: "possibly goes with needs_you",
  })
  .refine((a) => a.parent === undefined || a.kind === "helper", {
    message: "Only a helper has a parent",
  })
  .refine((a) => a.start === undefined || a.kind !== "helper", {
    message: "A helper has no start",
  });
export type WatchAgent = z.output<typeof watchAgentSchema>;

export const watchProjectSchema = z.strictObject({
  id: watchIdSchema,
  name: watchNameSchema,
  agents: z.array(watchAgentSchema).max(WATCH_MAX_AGENTS),
  /** A bound cut some of its agents. */
  more: z.literal(true).optional(),
});
export type WatchProject = z.output<typeof watchProjectSchema>;

/**
 * One rig's state as its publisher sends it. The rig's own name is not in it: that belongs to
 * the rig's key at the relay, so a rig cannot rename itself or take another's name.
 */
export const watchStateSchema = z
  .strictObject({
    /** What every main session of this rig is called. Helpers are "Helper" on the page. */
    sessionName: watchNameSchema,
    projects: z.array(watchProjectSchema).max(WATCH_MAX_PROJECTS),
    /** A bound cut some projects. */
    more: z.literal(true).optional(),
  })
  .refine(
    (s) => s.projects.reduce((sum, p) => sum + p.agents.length, 0) <= WATCH_MAX_AGENTS,
    `At most ${WATCH_MAX_AGENTS} agents`,
  );
export type WatchState = z.output<typeof watchStateSchema>;

/** The bytes a publisher sends. The schema stands in the way of anything it does not name. */
export const encodeWatchState = (state: WatchState): string =>
  JSON.stringify(watchStateSchema.parse(state));

/** A rig as the page gets it from the relay. One that is silent has no state to count. */
export const watchRigSchema = z.discriminatedUnion("online", [
  z.strictObject({ name: watchNameSchema, online: z.literal(true), state: watchStateSchema }),
  z.strictObject({
    name: watchNameSchema,
    online: z.literal(false),
    /** Absent for a rig the relay has never heard. */
    lastHeard: timeSchema.optional(),
  }),
]);
export type WatchRig = z.output<typeof watchRigSchema>;

export const watchViewSchema = z.strictObject({ rigs: z.array(watchRigSchema) });
export type WatchView = z.output<typeof watchViewSchema>;
