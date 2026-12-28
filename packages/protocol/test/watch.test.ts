import { describe, expect, it } from "vitest";
import {
  ACTIVITIES,
  encodeWatchState,
  WATCH_MAX_AGENTS,
  WATCH_MAX_BYTES,
  WATCH_MAX_PROJECTS,
  WATCH_WORK,
  watchNameSchema,
  watchStateSchema,
  watchViewSchema,
} from "../src/index.ts";

const id = (n: number) => n.toString(16).padStart(16, "0");

const state = () => ({
  sessionName: "Brindlefin",
  projects: [
    {
      id: id(1),
      name: "Kite Fen",
      more: true,
      agents: [
        {
          id: id(2),
          kind: "session",
          activity: "needs_you",
          start: "2026-01-15T11:52Z",
          needsSince: "2026-01-15T12:00:24Z",
          possibly: true,
        },
        { id: id(3), kind: "helper", activity: "working", parent: id(2) },
      ],
    },
  ],
  more: true,
});

const view = () => ({
  rigs: [
    { name: "Paper Tern", online: true, state: state() },
    { name: "Copper Snipe", online: false, lastHeard: "2026-01-15T11:57:00Z" },
    { name: "Spool Heron", online: false },
  ],
});

/** Every object inside `value`, itself included. */
function objects(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(objects);
  if (typeof value !== "object" || value === null) return [];
  return [value as Record<string, unknown>, ...Object.values(value).flatMap(objects)];
}

const agent = (fields: Record<string, unknown>) => ({
  sessionName: "Session",
  projects: [{ id: id(1), name: "Project 1", agents: [{ id: id(2), ...fields }] }],
});
const accepts = (value: unknown) => watchStateSchema.safeParse(value).success;

describe("an unknown field is an error", () => {
  it("accepts the full shape as it is", () => {
    expect(watchStateSchema.parse(state())).toEqual(state());
    expect(watchViewSchema.parse(view())).toEqual(view());
  });

  it.each([
    ["a state", watchStateSchema, state],
    ["a view", watchViewSchema, view],
  ])("at every depth of %s", (_, schema, make) => {
    const count = objects(make()).length;
    expect(count).toBeGreaterThan(3);
    for (let at = 0; at < count; at++) {
      for (const key of ["title", "__proto__", "constructor"]) {
        const value = make();
        const target = objects(value)[at] as Record<string, unknown>;
        Object.defineProperty(target, key, { value: "x", enumerable: true });
        expect(schema.safeParse(value).success, `${key} in object ${at}`).toBe(false);
      }
    }
  });

  it("is not encoded", () => {
    expect(() => encodeWatchState({ ...state(), host: "x" } as never)).toThrow();
    expect(JSON.parse(encodeWatchState(watchStateSchema.parse(state())))).toEqual(state());
  });

  it("keeps a rig's own name out of its state", () => {
    expect(accepts({ ...state(), name: "Paper Tern" })).toBe(false);
  });

  it("keeps the state of a silent rig off the page", () => {
    const rigs = [{ name: "Copper Snipe", online: false, state: state() }];
    expect(watchViewSchema.safeParse({ rigs }).success).toBe(false);
  });
});

describe("names", () => {
  // Each of these is one cluster: what a reader sees as one character.
  const accented = "e\u0301";
  const astral = "\u{1F989}";

  it.each([
    "Kite Fen",
    "a",
    "x".repeat(24),
    accented.repeat(24),
    astral.repeat(24),
    "\u05e9\u05dc\u05d5\u05dd",
    "#1 (old)",
    "...",
    // The Burmese for "wash": five marks in a row, of which three take room of their own.
    "\u101c\u103b\u103e\u1031\u102c\u103a",
    // Four marks in a row, the most that is taken.
    `e${"\u0301".repeat(4)}`,
    // A Burmese name, written with four.
    "\u1000\u103b\u1031\u102c\u103a",
  ])("accepts %j", (name) => {
    expect(watchNameSchema.safeParse(name).success).toBe(true);
  });

  it.each([
    ["nothing", ""],
    ["a space", " "],
    ["25 letters", "x".repeat(25)],
    ["25 accented letters", accented.repeat(25)],
    ["marks piled on one letter", `e${"\u0301".repeat(95)}`],
    ["five marks in a row", `Kite e${"\u0301".repeat(5)}`],
    ["five enclosing marks", `a${"\u20dd".repeat(5)}`],
    ["a leading space", " Kite"],
    ["a trailing space", "Kite "],
    ["a tab", "Kite\tFen"],
    ["a line break", "Kite\nFen"],
    ["a line separator", "Kite\u2028Fen"],
    ["a no-break space", "Kite\u00a0Fen"],
    ["an ideographic space", "Kite\u3000Fen"],
    ["a NUL", "Kite\u0000"],
    ["an escape", "\u001b[31mKite"],
    ["a right-to-left override", "Kite\u202eneF"],
    ["a right-to-left mark", "Kite\u200f"],
    ["an Arabic letter mark", "Kite\u061c"],
    ["an isolate", "\u2066Kite\u2069"],
    ["a zero-width space", "Kite\u200bFen"],
    ["a zero-width joiner", "Kite\u200dFen"],
    ["a soft hyphen", "Ki\u00adte"],
    ["a byte order mark", "\ufeffKite"],
    ["a tag character", "Kite\u{e0041}"],
    ["a private use character", "Kite\ue000"],
    ["half a surrogate pair", "Kite\ud800"],
    ["a Hangul filler", "\u3164"],
    ["a half-width Hangul filler", "\uffa0"],
    ["a blank Braille cell", "\u2800"],
    ["a blank note head", "\u{1d159}"],
    ["only a combining mark", "\u0301"],
    ["only a joiner of graphemes", "\u034f"],
  ])("refuses %s", (_, name) => {
    expect(watchNameSchema.safeParse(name).success).toBe(false);
  });

  it("are checked wherever one is shown", () => {
    const bad = "a\u202eb";
    expect(accepts({ ...state(), sessionName: bad })).toBe(false);
    const named = state();
    (named.projects[0] as { name: string }).name = bad;
    expect(accepts(named)).toBe(false);
    const rigs = [{ name: bad, online: false }];
    expect(watchViewSchema.safeParse({ rigs }).success).toBe(false);
  });
});

describe("values", () => {
  it.each([
    "Kite Fen",
    "0123456789abcde",
    "0123456789abcdef0",
    "0123456789ABCDEF",
    "kite-fen:session",
  ])("refuses the ID %j", (bad) => {
    expect(accepts(agent({ id: bad, kind: "session", activity: "idle" }))).toBe(false);
  });

  it.each([
    "implementing",
    "testing",
    "reviewing",
    "researching",
    "documenting",
    "dispatching",
    "handing_off",
    "working",
    "waiting",
    "idle",
    "failed",
    "unknown",
  ])("takes the activity %j", (activity) => {
    expect(accepts(agent({ kind: "session", activity }))).toBe(true);
  });

  // A new activity is not sent until somebody decides here that it may be.
  it("sends every kind of work there is, less the three that presence says itself", () => {
    expect([...WATCH_WORK, "idle", "waiting", "unknown"].sort()).toEqual([...ACTIVITIES].sort());
  });

  it.each(["closed", "Testing", "coding", "Bash"])("refuses the activity %j", (activity) => {
    expect(accepts(agent({ kind: "session", activity }))).toBe(false);
  });

  it("takes a start to the minute only, and a wait to the second, both in UTC", () => {
    const start = (value: string) =>
      accepts(agent({ kind: "session", activity: "idle", start: value }));
    expect(start("2026-01-15T11:52Z")).toBe(true);
    expect(start("2026-01-15T11:52:00Z")).toBe(false);
    expect(start("2026-01-15T11:52+01:00")).toBe(false);
    const since = (needsSince: string) =>
      accepts(agent({ kind: "session", activity: "needs_you", needsSince }));
    expect(since("2026-01-15T12:00:24Z")).toBe(true);
    expect(since("2026-01-15T12:00:24.001Z")).toBe(false);
    expect(since("2026-01-15T12:00:24+01:00")).toBe(false);
  });

  it("says since when only where somebody needs you", () => {
    const needsSince = "2026-01-15T12:00:24Z";
    const base = { kind: "session" };
    // A rig that cannot write the time still says who needs you.
    expect(accepts(agent({ ...base, activity: "needs_you" }))).toBe(true);
    expect(accepts(agent({ ...base, activity: "needs_you", possibly: true }))).toBe(true);
    expect(accepts(agent({ ...base, activity: "working", needsSince }))).toBe(false);
    expect(accepts(agent({ ...base, activity: "working", possibly: true }))).toBe(false);
  });

  it("takes a kind that is not known as that", () => {
    expect(accepts(agent({ kind: "unknown", activity: "idle" }))).toBe(true);
    expect(accepts(agent({ kind: "lead", activity: "idle" }))).toBe(false);
  });

  it("gives only a helper a parent, and a helper no start", () => {
    const parent = id(9);
    expect(accepts(agent({ kind: "session", activity: "idle", parent }))).toBe(false);
    expect(accepts(agent({ kind: "unknown", activity: "idle", parent }))).toBe(false);
    const start = "2026-01-15T11:52Z";
    expect(accepts(agent({ kind: "helper", activity: "idle", start }))).toBe(false);
    expect(accepts(agent({ kind: "unknown", activity: "idle", start }))).toBe(true);
  });
});

describe("bounds", () => {
  const agents = (count: number) =>
    Array.from({ length: count }, (_, n) => ({
      id: id(n),
      kind: "session",
      activity: "needs_you",
      start: "2026-01-15T11:52Z",
      needsSince: "2026-01-15T12:00:24Z",
      possibly: true,
    }));
  const project = (n: number, count: number, name = "Kite Fen") => ({
    id: id(n),
    name,
    agents: agents(count),
    more: true,
  });
  const many = (projects: number, each: (n: number) => ReturnType<typeof project>) => ({
    sessionName: "Session",
    projects: Array.from({ length: projects }, (_, n) => each(n)),
  });

  it("takes 64 projects and 200 agents in all, and no more", () => {
    expect([WATCH_MAX_PROJECTS, WATCH_MAX_AGENTS]).toEqual([64, 200]);
    expect(accepts(many(64, (n) => project(n, 0)))).toBe(true);
    expect(accepts(many(65, (n) => project(n, 0)))).toBe(false);
    expect(accepts(many(2, (n) => project(n, 100)))).toBe(true);
    expect(accepts(many(2, (n) => project(n, n === 0 ? 101 : 100)))).toBe(false);
  });

  it("stays under 64 KiB with everything at its longest", () => {
    // The most bytes a name can take: 24 clusters of four characters of four bytes each.
    const name = `\u{1d538}${"\u{1d167}".repeat(3)}`.repeat(24);
    const largest = {
      ...many(64, (n) => project(n, n === 0 ? 200 : 0, name)),
      sessionName: name,
      more: true,
    };
    const bytes = Buffer.byteLength(encodeWatchState(watchStateSchema.parse(largest)), "utf8");
    expect(WATCH_MAX_BYTES).toBe(64 * 1024);
    expect(bytes).toBeGreaterThan(50_000);
    expect(bytes).toBeLessThan(WATCH_MAX_BYTES);
  });
});
