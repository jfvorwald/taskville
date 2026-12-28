import { createHmac } from "node:crypto";
import { join } from "node:path";
import { encodeWatchState } from "@taskville/protocol";
import { API, type Project, type Type, TypeFlags, type UnionType } from "typescript/unstable/sync";
import { beforeAll, describe, expect, it } from "vitest";
import type { ProjectState } from "../../src/reducer/index.ts";
import { projectWatch } from "../../src/watch/index.ts";

// M12.01: nothing of a state leaves the machine but what the safe list names. There is no schema
// of ProjectState, so this walks the type itself, as TypeScript reads it, and fills every field of
// it with a marked value. A field added later is filled without anybody remembering it here.

/** What a value of the state can be made of. */
type Shape =
  | { is: "string" | "number" | "unknown" | "seen" }
  | { is: "literal"; values: (string | number | boolean)[] }
  | { is: "array" | "record"; of: Shape }
  | { is: "object"; fields: Record<string, Shape> };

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
        for (const property of checker.getPropertiesOfType(type)) {
          const value = checker.getTypeOfSymbol(property) as Type;
          fields[property.name] = walk(value, `${at}.${property.name}`, inside);
        }
        if (Object.keys(fields).length > 0) return { is: "object", fields };
      }
      throw new Error(`Cannot fill ${at}: ${checker.typeToString(type)}`);
    };
    return walk(checker.getDeclaredTypeOfSymbol(symbol) as Type, "state", []);
  } finally {
    api.close();
  }
}

/** Letters nothing that is sent holds, so any one of them in the bytes is a piece of a mark. */
const GREEK = "αβγδεζηθικ";
const marks = new Map<string, string>();
const paths = new Map<string, string>();
function mark(path: string, key = path): string {
  let held = marks.get(key);
  if (held === undefined) {
    held = `Ψ${[...String(marks.size)].map((d) => GREEK[Number(d)]).join("")}Ω`;
    marks.set(key, held);
    paths.set(held, path);
  }
  return held;
}
const agent = (n: number) => mark("an agent ID", `agent ${n}`);
const session = (n: number) => mark("a session ID", `session ${n}`);
const NUMBER = 987_000_000;
let numbers = 0;

/** Instants no honest field of this state holds, with fractions and offsets that are not sent. */
const UNSENT_TIME = "2231-07-13T04:07:09.86753+05:45";
const STARTED = "2026-01-15T11:52:37.86753+01:00";
const OPENED = "2026-01-15T12:00:24.86753Z";

/** Values that steer the rules, by path. `undefined` leaves the field out. */
type Steer = Record<string, (entry: number) => unknown>;

function fill(shape: Shape, path: string, steer: Steer, entry: number, key?: string): unknown {
  const steered = steer[path];
  if (steered !== undefined) return steered(entry);
  const name = path.slice(path.lastIndexOf(".") + 1);
  switch (shape.is) {
    case "string":
      if (name === "id" && key !== undefined) return key;
      if (/agentids?$/i.test(name)) return agent(entry);
      if (/sessionid$/i.test(name)) return session(entry);
      if (/(At|Times)$/.test(name) || name === "since") return UNSENT_TIME;
      return mark(path, `${path} ${entry}`);
    case "number":
      numbers += 1;
      return NUMBER + numbers;
    case "literal":
      // `false` before `true`, so that nothing is late or guessed unless steered.
      return [...shape.values].sort()[0];
    case "unknown":
      return { [mark(`${path} (key)`)]: mark(path), count: NUMBER };
    case "seen":
      return undefined;
    case "array": {
      const element = fill(shape.of, path, steer, entry, key);
      return element === undefined ? [] : [element];
    }
    case "record": {
      const keyOf = (n: number) => {
        if (name === "agents" || name === "activity") return agent(n);
        return name === "sessions" ? session(n) : mark(`${path} (key)`, `${path} (key) ${n}`);
      };
      return Object.fromEntries(
        [0, 1].map((n) => [keyOf(n), fill(shape.of, path, steer, n, keyOf(n))]),
      );
    }
    case "object": {
      const fields = Object.entries(shape.fields).flatMap(([field, of]) => {
        const at = path === "" ? field : `${path}.${field}`;
        const value = fill(of, at, steer, entry, key);
        return value === undefined ? [] : [[field, value] as const];
      });
      // A field the type does not know yet, as a spread of a whole record would carry it.
      const extra = [mark(`${path}.(unknown field)`, `${path} extra`), mark(`${path}.(unknown)`)];
      return Object.fromEntries([...fields, extra]);
    }
  }
}

const alive: Steer = {
  "agents.finishedAt": () => undefined,
  "sessions.endedAt": () => undefined,
  "agents.kind": (n) => (n === 0 ? "session" : "subagent"),
  "agents.parentAgentId": (n) => (n === 0 ? undefined : agent(0)),
  "activity.sessionId": (n) => session(n),
  "sessions.startedAt": () => STARTED,
  "requests.openedAt": () => OPENED,
  "requests.state": () => "open",
  "requests.late": () => false,
  // Only the first of them asks.
  "requests.agentId": () => agent(0),
};

/** Every field that names one of a few words, given a marked one instead. */
function marked(shape: Shape, path: string, steer: Steer): Steer {
  if (shape.is === "literal" && shape.values.every((v) => typeof v === "string")) {
    return { [path]: (n) => mark(`${path} (word)`, `${path} word ${n}`), ...steer };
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
  "one asks, one helps": () => ({ ...alive, "requests.heuristic": () => true }),
  "one works, nobody asks": () => ({
    ...alive,
    "requests.state": () => "expired",
    "agents.lastTurn": () => undefined,
    "toolCalls.phase": () => "running",
    "activity.activity": () => "testing",
  }),
  // Finished, with their sessions ended, and each with a request still open.
  "all have left, still asking": () => ({
    "requests.state": () => "open",
    "requests.late": () => false,
    "requests.openedAt": () => OPENED,
    "sessions.startedAt": () => STARTED,
  }),
  "every word a mark": (of) => marked(of, "", alive),
};

const hash = (message: string) =>
  createHmac("sha256", "invented-id-secret").update(message).digest();

function sent(steer: Steer) {
  const state = fill(shape, "", steer, 0) as ProjectState;
  const bare = projectWatch({ projects: [state], names: { projects: {} }, hash });
  const names = { projects: { [state.projectId]: "Kite Fen" }, session: "Brindlefin" };
  const named = projectWatch({ projects: [state], names, hash });
  return { state, bare, text: encodeWatchState(bare) + encodeWatchState(named) };
}

/** The fields whose marks, or pieces of them, are in `text`. */
function leaked(text: string): string[] {
  const pieces = text.match(/\p{Script=Greek}+/gu) ?? [];
  return pieces.map(
    (piece) => [...paths].find(([held]) => held.includes(piece))?.[1] ?? `a mark: ${piece}`,
  );
}

const leaves = (value: unknown): unknown[] =>
  typeof value === "object" && value !== null ? Object.values(value).flatMap(leaves) : [value];

describe("the canary", () => {
  it("is in every field of the state, and in records and optional ones", () => {
    const { state } = sent(VARIANTS["one asks, one helps"]?.(shape) ?? {});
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

  it("reaches somebody who is sent, asking, helping and working", () => {
    const asking = sent(VARIANTS["one asks, one helps"]?.(shape) ?? {}).bare.projects[0]?.agents;
    expect(asking).toHaveLength(2);
    expect(asking?.find((a) => a.activity === "needs_you")).toMatchObject({
      kind: "session",
      start: "2026-01-15T10:52Z",
      needsSince: "2026-01-15T12:00:24Z",
      possibly: true,
    });
    expect(asking?.find((a) => a.kind === "helper")?.parent).toBeDefined();
    const working = sent(VARIANTS["one works, nobody asks"]?.(shape) ?? {}).bare.projects[0];
    expect(working?.agents.map((a) => a.activity)).toEqual(["working", "working"]);
  });

  it.each(Object.keys(VARIANTS))("leaves no text, time or number of the state: %s", (variant) => {
    const { bare, text } = sent(VARIANTS[variant]?.(shape) ?? {});
    expect(leaked(text)).toEqual([]);
    for (const piece of ["2231", "86753", "+05", "+01"]) expect(text).not.toContain(piece);
    // No count, cost or size: what is sent is words, keyed hashes, times and `true`.
    expect(text).not.toContain(String(NUMBER).slice(0, 6));
    expect(leaves(bare).filter((v) => typeof v !== "string" && v !== true)).toEqual([]);
  });
});
