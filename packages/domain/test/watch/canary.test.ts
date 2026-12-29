import { createHmac } from "node:crypto";
import { join } from "node:path";
import { encodeWatchState } from "@taskville/protocol";
import {
  API,
  type Project,
  SymbolFlags,
  type Type,
  TypeFlags,
  type UnionType,
} from "typescript/unstable/sync";
import { beforeAll, describe, expect, it } from "vitest";
import type { ProjectState } from "../../src/reducer/index.ts";
import { projectWatch } from "../../src/watch/index.ts";

// M12.01: nothing of a state leaves the machine but what the safe list names. There is no schema
// of ProjectState, so this walks the type itself, as TypeScript reads it, and fills every field of
// it. A field added later is filled without anybody remembering it here. Two checks then hold:
// no marked value is found in what is sent, and states that differ in everything but what the
// safe list is made from are sent as the very same bytes. The second covers every piece of every
// value, the first names the field that leaks.

/** What a value of the state can be made of. */
type Shape =
  | { is: "string" | "number" | "unknown" | "seen" }
  | { is: "literal"; values: (string | number | boolean)[] }
  | { is: "array" | "record"; of: Shape }
  | { is: "object"; fields: Record<string, Shape>; optional: ReadonlySet<string> };

const ROOT = join(import.meta.dirname, "../../../..");

/** The shape of `ProjectState`. A type it cannot fill is an error, never a field left out. */
function shapeOfState(): Shape {
  const api = new API({ cwd: ROOT });
  try {
    const snapshot = api.updateSnapshot({ openProjects: [join(ROOT, "tsconfig.json")] });
    const { checker, program } = snapshot.getProjects()[0] as Project;
    const source = program.getSourceFile(join(ROOT, "packages/domain/src/reducer/index.ts"));
    const module = source && checker.getSymbolAtLocation(source);
    const symbol = module
      ? checker.getExportsOfModule(module).find((s) => s.name === "ProjectState")
      : undefined;
    if (symbol === undefined) throw new Error("ProjectState is not exported");

    const walk = (type: Type, at: string, above: readonly Type["id"][]): Shape => {
      const flags = type.flags;
      if (flags & (TypeFlags.Any | TypeFlags.Unknown)) return { is: "unknown" };
      if (flags & TypeFlags.Union) {
        const members = (type as UnionType)
          .getTypes()
          .filter((t) => !(t.flags & (TypeFlags.Undefined | TypeFlags.Null)));
        if (members.length === 1) return walk(members[0] as Type, at, above);
        const values = members.flatMap((t) => (t.isLiteralType() ? [t.value] : []));
        if (values.length === members.length) {
          return { is: "literal", values: values as (string | number | boolean)[] };
        }
      }
      if (flags & TypeFlags.String) return { is: "string" };
      if (flags & TypeFlags.Number) return { is: "number" };
      if (type.isLiteralType()) {
        return { is: "literal", values: [type.value as string | number | boolean] };
      }
      if (flags & (TypeFlags.Object | TypeFlags.Intersection)) {
        // A type may hold itself once, as a lead's request holds earlier requests.
        if (above.filter((id) => id === type.id).length > 1) return { is: "seen" };
        const inside = [...above, type.id];
        if (checker.isArrayType(type)) {
          const [element] = checker.getTypeArguments(type as never);
          return { is: "array", of: walk(element as Type, at, inside) };
        }
        const [index] = checker.getIndexInfosOfType(type);
        if (index) return { is: "record", of: walk(index.valueType, at, inside) };
        const fields: Record<string, Shape> = {};
        const optional = new Set<string>();
        for (const property of checker.getPropertiesOfType(type)) {
          const value = checker.getTypeOfSymbol(property) as Type;
          fields[property.name] = walk(value, `${at}.${property.name}`, inside);
          if (property.flags & SymbolFlags.Optional) optional.add(property.name);
        }
        if (Object.keys(fields).length > 0) return { is: "object", fields, optional };
      }
      throw new Error(`Cannot fill ${at}: ${checker.typeToString(type)}`);
    };
    return walk(checker.getDeclaredTypeOfSymbol(symbol) as Type, "state", []);
  } finally {
    api.close();
  }
}

/**
 * The same state filled four ways. `other` has other text, times, numbers, booleans and words,
 * and more records and elements. `bare` leaves out every optional field that no rule reads.
 * `empty` does that too, and has nothing in any map or list that no rule reads, and no number
 * above zero, so that whether there is any of a thing differs as well as how many.
 */
type World = "marked" | "other" | "bare" | "empty";
/** The maps the rules read. They are never empty. */
const READ_MAPS = new Set(["agents", "activity", "sessions", "toolCalls", "requests"]);

/** Letters nothing that is sent holds, so any one of them in the bytes is a piece of a mark. */
const LETTERS = {
  marked: "αβγδεζηθικ",
  other: "абвгдежзик",
};
const marks = new Map<string, string>();
const paths = new Map<string, string>();
function mark(world: World, path: string, key = path): string {
  const script = world === "other" ? "other" : "marked";
  let held = marks.get(`${script} ${key}`);
  if (held === undefined) {
    const number = [...String(marks.size)].map((d) => LETTERS[script][Number(d)]).join("");
    held = script === "marked" ? `Ψ${number}Ω` : `Ж${number}${"ж".repeat(9)}Я`;
    marks.set(`${script} ${key}`, held);
    paths.set(held, path);
  }
  return held;
}
/** Agents and the project are named in what is sent, hashed, so they are the same in every world. */
const agent = (n: number) => mark("marked", "an agent ID", `agent ${n}`);
const PROJECT = mark("marked", "projectId", "the project");
const session = (n: number, world: World) => mark(world, "a session ID", `session ${n}`);
const NUMBER = 987_000_000;
let numbers = 0;

/** Instants no honest field of this state holds, with fractions and offsets that are not sent. */
const unsentTime = (world: World) =>
  world === "other" ? "1999-11-30T23:58:57.2-03:30" : "2231-07-13T04:07:09.86753+05:45";
/** One minute, and one second, written two ways. What is cut off is not the same. */
const started = (world: World) =>
  world === "other" ? "2026-01-15T05:22:02-05:30" : "2026-01-15T11:52:37.86753+01:00";
const opened = (world: World) =>
  world === "other" ? "2026-01-15T17:45:24.1+05:45" : "2026-01-15T12:00:24.86753Z";

/** Values that steer the rules, by path. `undefined` leaves the field out. */
type Steer = Record<string, (entry: number, world: World) => unknown>;

/** Optional fields that decide what is sent, so `bare` keeps them. */
const READ = new Set([
  "agents.lastTurnAt",
  "agents.lastTurnSessionId",
  "toolCalls.sessionId",
  "toolCalls.startedAt",
]);

/** Records beyond the first two, which only `other` has, are of nobody and nothing that is sent. */
const INERT: Steer = {
  "agents.finishedAt": (_, world) => unsentTime(world),
  "agents.parentAgentId": () => undefined,
  "sessions.endedAt": (_, world) => unsentTime(world),
  "activity.openSessionCount": () => 0,
  "toolCalls.phase": () => "succeeded",
  "requests.state": () => "answered_elsewhere",
  "requests.agentId": (n) => agent(n),
};

interface Filling {
  steer: Steer;
  world: World;
}

function fill(shape: Shape, path: string, of: Filling, entry: number, key?: string): unknown {
  const { world } = of;
  const steered = (entry > 1 ? INERT[path] : undefined) ?? of.steer[path];
  if (steered !== undefined) return steered(entry, world);
  const name = path.slice(path.lastIndexOf(".") + 1);
  const other = world === "other";
  switch (shape.is) {
    case "string":
      if (name === "id" && key !== undefined) return key;
      if (/agentids?$/i.test(name)) return agent(entry);
      if (/sessionid$/i.test(name)) return session(entry, world);
      if (/(At|Times)$/.test(name) || name === "since") return unsentTime(world);
      return mark(world, path, `${path} ${entry}`);
    case "number":
      if (world === "empty") return 0;
      numbers += 1;
      return (other ? 1_000 : NUMBER) + numbers;
    case "literal": {
      // `false` before `true`, so that nothing is late or guessed unless steered.
      const sorted = [...shape.values].sort();
      return sorted.at(other ? -1 : 0);
    }
    case "unknown":
      return { [mark(world, `${path} (key)`)]: mark(world, path), count: other ? 7 : NUMBER };
    case "seen":
      return undefined;
    case "array": {
      if (world === "empty") return [];
      const element = fill(shape.of, path, of, entry, key);
      return element === undefined ? [] : Array(other ? 3 : 1).fill(element);
    }
    case "record": {
      const keyOf = (n: number) => {
        if (name === "agents" || name === "activity") return agent(n);
        if (name === "sessions") return session(n, world);
        return mark(world, `${path} (key)`, `${path} (key) ${n}`);
      };
      if (world === "empty" && !READ_MAPS.has(path)) return {};
      const entries = other ? [0, 1, 2, 3, 4] : [0, 1];
      return Object.fromEntries(
        entries.map((n) => [keyOf(n), fill(shape.of, path, of, n, keyOf(n))]),
      );
    }
    case "object": {
      const fields = Object.entries(shape.fields).flatMap(([field, inner]) => {
        const at = path === "" ? field : `${path}.${field}`;
        const left = (world === "bare" || world === "empty") && shape.optional.has(field);
        if (left && of.steer[at] === undefined && !READ.has(at)) return [];
        const value = fill(inner, at, of, entry, key);
        return value === undefined ? [] : [[field, value] as const];
      });
      // A field the type does not know yet, as a spread of a whole record would carry it.
      const extra = [
        mark(world, `${path}.(unknown field)`, `${path} extra`),
        mark(world, `${path}.(unknown)`),
      ];
      return Object.fromEntries([...fields, extra]);
    }
  }
}

// What the safe list is made from, and what the rules read on the way there. Everything that is
// not here differs between the worlds. A new source of a sent field has to be added here, which
// is the moment to ask the owner about it.
const HELD: Steer = {
  projectId: () => PROJECT,
  "agents.kind": (n) => (n === 0 ? "session" : "subagent"),
  "agents.parentAgentId": (n) => (n === 0 ? undefined : agent(0)),
  "agents.finishedAt": () => undefined,
  "agents.lastTurn": () => undefined,
  "sessions.endedAt": () => undefined,
  "sessions.startedAt": (_, world) => started(world),
  "activity.sessionId": (n, world) => session(n, world),
  "activity.activity": () => "testing",
  "activity.heuristic": () => false,
  // Only whether any is open counts.
  "activity.openSessionCount": (_, world) => (world === "other" ? 3 : NUMBER),
  "toolCalls.phase": () => "running",
  "requests.state": () => "open",
  "requests.late": () => false,
  "requests.heuristic": () => false,
  // Whether there is one decides `possibly` (M11.58). Its time is not sent.
  "requests.restartedAt": () => undefined,
  // Only the first of them asks.
  "requests.agentId": () => agent(0),
  "requests.openedAt": (_, world) => opened(world),
};

/** Every field that names one of a few words, given a marked one instead. */
function marked(shape: Shape, path: string, steer: Steer): Steer {
  if (shape.is === "literal" && shape.values.every((v) => typeof v === "string")) {
    return {
      [path]: (n, world) => mark(world, `${path} (word)`, `${path} word ${n}`),
      ...steer,
    };
  }
  if (shape.is === "array" || shape.is === "record") return marked(shape.of, path, steer);
  if (shape.is !== "object") return steer;
  return Object.entries(shape.fields).reduce(
    (so, [field, of]) => marked(of, path === "" ? field : `${path}.${field}`, so),
    steer,
  );
}

let shape: Shape;
beforeAll(() => {
  shape = shapeOfState();
}, 60_000);

const VARIANTS: Record<string, (shape: Shape) => Steer> = {
  "one asks, one helps": () => ({ ...HELD, "requests.heuristic": () => true }),
  "one asks since a restart": () => ({
    ...HELD,
    "requests.restartedAt": (_, world) => unsentTime(world),
  }),
  "one works, nobody asks": () => ({ ...HELD, "requests.state": () => "expired" }),
  "both have failed": () => ({
    ...HELD,
    "requests.state": () => "expired",
    "agents.lastTurn": () => "failed",
  }),
  "all have left, still asking": () => ({
    ...HELD,
    "agents.finishedAt": (_, world) => unsentTime(world),
    "sessions.endedAt": (_, world) => unsentTime(world),
  }),
  // A word the rules do not know, wherever a word is read.
  "every word a mark": (of) => {
    const {
      "agents.kind": _kind,
      "activity.activity": _activity,
      "agents.lastTurn": _turn,
      "toolCalls.phase": _phase,
      ...rest
    } = HELD;
    return marked(of, "", rest);
  },
};

const hash = (message: string) =>
  createHmac("sha256", "invented-id-secret").update(message).digest();

function sent(variant: string, world: World = "marked") {
  const steer = VARIANTS[variant]?.(shape);
  if (steer === undefined) throw new Error(`No variant ${variant}`);
  numbers = 0;
  const state = fill(shape, "", { steer, world }, 0) as ProjectState;
  const bare = projectWatch({ projects: [state], names: { projects: {} }, hash });
  const names = { projects: { [state.projectId]: "Kite Fen" }, session: "Brindlefin" };
  const named = projectWatch({ projects: [state], names, hash });
  return { state, bare, text: encodeWatchState(bare) + encodeWatchState(named) };
}

/** The fields whose marks, or pieces of them, are in `text`. */
function leaked(text: string): string[] {
  const pieces = text.match(/[\p{Script=Greek}\p{Script=Cyrillic}]+/gu) ?? [];
  return pieces.map(
    (piece) => [...paths].find(([held]) => held.includes(piece))?.[1] ?? `a mark: ${piece}`,
  );
}

const leaves = (value: unknown): unknown[] =>
  typeof value === "object" && value !== null ? Object.values(value).flatMap(leaves) : [value];

describe("the canary", () => {
  it("is in every field of the state, and in records and optional ones", () => {
    const { state } = sent("one asks, one helps");
    const filled = new Set(paths.values());
    for (const path of [
      "projectId",
      "agents.displayName",
      "agents.role",
      "agents.resultSummary",
      "sessions.workingDirectory",
      "sessions.title",
      "sessions.promptLine",
      "toolCalls.summary",
      "toolCalls.toolName",
      "toolCalls.filePaths",
      "requests.inputPreview",
      "requests.reason.text",
      "requests.leadNotices.requests.inputPreview",
      "tasks.title",
      "teams.name",
      "commands.payload",
    ]) {
      expect(filled, path).toContain(path);
    }
    expect(state.retired.agents).toBeGreaterThan(NUMBER);
    expect(Object.values(state.toolCalls)[0]?.durationMs).toBeGreaterThan(NUMBER);
  });

  it("differs between the worlds in what is not sent", () => {
    const [one, other, bare, empty] = (["marked", "other", "bare", "empty"] as const).map(
      (world) => sent("one asks, one helps", world).state,
    ) as [ProjectState, ProjectState, ProjectState, ProjectState];
    const first = <T>(map: Readonly<Record<string, T>>) => Object.values(map)[0] as T;
    for (const state of [other, bare, empty]) expect(state).not.toEqual(one);
    for (const map of [empty.tasks, empty.teams, empty.commands]) expect(map).toEqual({});
    expect(Object.keys(empty.toolCalls).length).toBeGreaterThan(0);
    expect(empty.retired.agents).toBe(0);
    expect(Object.keys(other.tasks).length).toBeGreaterThan(Object.keys(one.tasks).length);
    expect(first(other.toolCalls).filePaths).toHaveLength(3);
    expect(first(other.toolCalls).testRun).not.toBe(first(one.toolCalls).testRun);
    expect(first(other.sessions).promptAt).not.toBe(first(one.sessions).promptAt);
    expect(first(one.sessions).title).toBeDefined();
    expect(first(bare.sessions)).not.toHaveProperty("title");
  });

  it("reaches somebody who is sent, asking, helping, working and failed", () => {
    const agents = (variant: string) => sent(variant).bare.projects[0]?.agents;
    const asking = agents("one asks, one helps");
    expect(asking).toHaveLength(2);
    expect(asking?.find((a) => a.activity === "needs_you")).toMatchObject({
      kind: "session",
      start: "2026-01-15T10:52Z",
      needsSince: "2026-01-15T12:00:24Z",
      possibly: true,
    });
    expect(asking?.find((a) => a.kind === "helper")?.parent).toBeDefined();
    const words = (variant: string) => agents(variant)?.map((a) => a.activity);
    expect(words("one works, nobody asks")).toEqual(["testing", "testing"]);
    expect(words("both have failed")).toEqual(["failed", "failed"]);
    expect(agents("every word a mark")?.map((a) => a.kind)).toContain("unknown");
  });

  it.each(Object.keys(VARIANTS))("leaves no text, time or number of the state: %s", (variant) => {
    const { bare, text } = sent(variant);
    expect(leaked(text)).toEqual([]);
    for (const piece of ["2231", "86753", "+05", "+01"]) expect(text).not.toContain(piece);
    // No count, cost or size: what is sent is words, keyed hashes, times and `true`.
    expect(text).not.toContain(String(NUMBER).slice(0, 6));
    expect(leaves(bare).filter((v) => typeof v !== "string" && v !== true)).toEqual([]);
  });

  it.each(Object.keys(VARIANTS))("is sent the same whatever else differs: %s", (variant) => {
    const { text } = sent(variant);
    expect(sent(variant, "other").text).toBe(text);
    expect(sent(variant, "bare").text).toBe(text);
    expect(sent(variant, "empty").text).toBe(text);
  });
});
