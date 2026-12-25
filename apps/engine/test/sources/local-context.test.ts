import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { mapClaudeCodeHook } from "@taskville/adapters/claude-code";
import { mapCodexHook } from "@taskville/adapters/codex";
import type { ProjectState } from "@taskville/domain/reducer";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IngestPipeline } from "../../src/ingest/index.ts";
import { createProject } from "../../src/projects/index.ts";
import {
  type ClaudeCodeMapper,
  ClaudeCodeSource,
  type HookInput,
  replaySpool,
} from "../../src/sources/claude-code/index.ts";
import { CodexSource, replayCodexSpool } from "../../src/sources/codex/index.ts";
import { ensureUnsortedProject, openStorage, type Storage } from "../../src/storage/index.ts";
import { fixedNow, hookId, T0 } from "./claude-code/helpers.ts";

// M11.10 (#578): local context through the hook routes and the spool replay. All text is
// synthetic, and so are the secrets planted in it.

/** Each appears once in what is sent in, and must never be found in a file or a log. */
const SECOND_LINE = ["synthetic", "second", "line", "marker"].join("-");
const PASSWORD = ["synthetic", "planted", "hunter2"].join("-");
const TOKEN = ["sk", "-ant-", "synthetic-planted-token-0000".repeat(4)].join("");
const PLANTED = [SECOND_LINE, PASSWORD, TOKEN];
const SPOOLED_AT = "2026-10-31T11:00:00.000Z";

let dir = "";
let storage: Storage;
let logs: string[] = [];
const logger = () =>
  pino(
    { level: "trace" },
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        logs.push(chunk.toString("utf8"));
        done();
      },
    }),
  );
const spoolDir = () => join(dir, "spool");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "taskville-local-"));
  mkdirSync(spoolDir(), { mode: 0o700 });
  logs = [];
  storage = openStorage(join(dir, "taskville.db"));
  ensureUnsortedProject(storage, { now: fixedNow });
  createProject(storage, { id: "proj", name: "proj", roots: ["/work/repo"] }, { now: fixedNow });
});
afterEach(() => {
  storage.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Every file the engine could have written, and every log line, as one string. */
function everythingWritten(): string {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"));
  return [...files, ...logs].join("\n");
}
const expectNothingPlanted = () => {
  const written = everythingWritten();
  for (const planted of PLANTED) expect(written).not.toContain(planted);
};

const pipeline = () => new IngestPipeline({ storage, now: fixedNow, logger: logger() });

const claude = (mapper: ClaudeCodeMapper = mapClaudeCodeHook) =>
  new ClaudeCodeSource({
    pipeline: pipeline(),
    storage,
    mapper,
    now: fixedNow,
    logger: logger(),
  });
const codex = () =>
  new CodexSource({ pipeline: pipeline(), storage, now: fixedNow, logger: logger() });

/** The engine before this change, on the same database: it read neither field. */
const before =
  (mapper: ClaudeCodeMapper): ClaudeCodeMapper =>
  (payload, ctx) => {
    const mapped = mapper(payload, ctx);
    return {
      ...mapped,
      events: mapped.events.map((event) => {
        const { type, payload: body } = event as { type: string; payload: object };
        if (type === "session.prompt_submitted") return { ...(event as object), payload: {} };
        if (type !== "session.started") return event;
        const { title: _title, ...kept } = body as { title?: string };
        return { ...(event as object), payload: kept };
      }),
    };
  };
const oldSource = (name: "claude-code" | "codex") =>
  new ClaudeCodeSource({
    pipeline: pipeline(),
    storage,
    mapper: before(name === "codex" ? (mapCodexHook as ClaudeCodeMapper) : mapClaudeCodeHook),
    sourceId: name,
    now: fixedNow,
  });

const hook = (name: string, extra: Record<string, unknown>) => ({
  hook_event_name: name,
  session_id: "s1",
  cwd: "/work/repo",
  ...extra,
});
const start = (extra: Record<string, unknown>) =>
  hook("SessionStart", { source: "startup", ...extra });
const prompt = (extra: Record<string, unknown>) => hook("UserPromptSubmit", extra);

const state = () => storage.projection<ProjectState>("proj")?.state;
const events = () => [...storage.events("proj")].slice(1);

const SOURCES = [
  ["claude-code", claude, replaySpool, "claude-code"],
  ["codex", codex, replayCodexSpool, "codex"],
] as const;

describe.each(SOURCES)("%s hooks", (name, make, replay, prefix) => {
  const send = (input: HookInput) => make().ingestHook(input);
  const post = (label: string, payload: Record<string, unknown>) =>
    send({ sourceEventId: hookId(label), payload });
  const statuses = async (response: ReturnType<typeof post>) =>
    (await response).results.map((result) => result.status);

  const spool = (lines: { label: string; payload: unknown; spooledAt?: string }[]) =>
    writeFileSync(
      join(spoolDir(), `${prefix}.jsonl`),
      lines
        .map(
          ({ label, payload, spooledAt = SPOOLED_AT }) =>
            `{"payload":${JSON.stringify(payload)},"sourceEventId":"${hookId(label)}","spooledAt":"${spooledAt}"}\n`,
        )
        .join(""),
      { mode: 0o600 },
    );

  it("stores one masked first line and writes nothing else", async () => {
    await post("start", start({ title: `Inspect ${TOKEN}\n${SECOND_LINE}` }));
    await post("prompt", prompt({ promptLine: `Fix the form\r${SECOND_LINE}` }));
    expect(state()?.sessions.s1).toMatchObject({
      title: "Inspect [REDACTED:anthropic-key]",
      promptLine: "Fix the form",
    });
    await post("blank", prompt({ promptLine: `\n${SECOND_LINE}` }));
    await post("secret", start({ title: `password is ${PASSWORD}` }));
    expect(state()?.sessions.s1).not.toHaveProperty("promptLine");
    expect(state()?.sessions.s1).not.toHaveProperty("title");
    expectNothingPlanted();
  });

  it("takes no text from a raw hook of an older installation", async () => {
    await post("start", start({ session_title: PASSWORD, title: PASSWORD, transcript_path: "/t" }));
    await post(
      "prompt",
      prompt({ prompt: `Raw ${SECOND_LINE}`, promptLine: SECOND_LINE, transcript_path: "/t" }),
    );
    expect(events().map((event) => event.payload)).toContainEqual({});
    expect(state()?.sessions.s1).not.toHaveProperty("promptLine");
    expectNothingPlanted();
  });

  it("leaves the session's words alone while parallel and nested helpers run", async () => {
    await post("start", start({ title: "Login work" }));
    await post("prompt", prompt({ promptLine: "Fix the form" }));
    const helpers = ["helper-1", "helper-2", "helper-nested"];
    for (const agent_id of helpers) {
      const who = { agent_id, agent_type: "general-purpose" };
      await post(`begin-${agent_id}`, hook("SubagentStart", who));
      await post(`prompt-${agent_id}`, prompt({ ...who, promptLine: SECOND_LINE }));
      await post(`restart-${agent_id}`, start({ ...who, title: SECOND_LINE }));
      // The raw form of an older installation, which names the helper too.
      await post(`raw-${agent_id}`, prompt({ ...who, prompt: SECOND_LINE, transcript_path: "/t" }));
    }
    for (const agent_id of [...helpers].reverse())
      await post(`end-${agent_id}`, hook("SubagentStop", { agent_id }));

    expect(Object.keys(state()?.agents ?? {}).length).toBeGreaterThan(helpers.length);
    expect(state()?.sessions.s1).toMatchObject({ title: "Login work", promptLine: "Fix the form" });
    expectNothingPlanted();
  });

  it("records no line, and drops the old one, once the owner opts out", async () => {
    await post("start", start({}));
    await post("in", prompt({ promptLine: "Fix the form" }));
    await post("out", prompt({}));
    expect(events().at(-1)).toMatchObject({ type: "session.prompt_submitted", payload: {} });
    expect(state()?.sessions.s1).not.toHaveProperty("promptLine");
  });

  it("answers duplicate to a repost, and conflict to other words under the same ID", async () => {
    const first = prompt({ promptLine: "Fix the form" });
    expect(await statuses(post("p", first))).toEqual(["accepted"]);
    expect(await statuses(post("p", first))).toEqual(["duplicate"]);
    expect(await statuses(post("p", prompt({ promptLine: "Other words" })))).toEqual(["conflict"]);
    expect(await statuses(post("p", prompt({})))).toEqual(["conflict"]);
    expect(state()?.sessions.s1?.promptLine).toBe("Fix the form");
  });

  it.each([
    ["a start with a title", start({ title: "Login work" }), 2],
    ["a filtered prompt", prompt({ promptLine: "Fix the form" }), 1],
    [
      "a raw helper notification",
      prompt({ prompt: "<task-notification>x</task-notification>", transcript_path: "/t" }),
      1,
    ],
  ])("keeps the identity of %s recorded before the upgrade", async (_name, payload, count) => {
    const sourceEventId = hookId("old");
    const old = await oldSource(name).ingestHook({ sourceEventId, payload });
    expect(old.results.map((r) => r.status)).toEqual(Array(count).fill("accepted"));
    const log = events();

    const again = await send({ sourceEventId, payload });
    expect(again.results.map((r) => r.status)).toEqual(Array(count).fill("duplicate"));
    expect(again.results).toEqual(
      log.map((event) => expect.objectContaining({ eventId: event.eventId })),
    );
    // From the spool too, after the reply to the first post was lost.
    spool([{ label: "old", payload }]);
    expect(await replay({ spoolDir: spoolDir(), source: make() as never })).toMatchObject({
      duplicate: count,
      conflict: 0,
      accepted: 0,
    });
    expect(events()).toEqual(log);
    for (const field of ["title", "promptLine"])
      expect(state()?.sessions.s1).not.toHaveProperty(field);
  });

  it("replays spooled lines masked, without overwriting a newer live prompt", async () => {
    await post("live", prompt({ promptLine: "Newest words" }));
    spool([
      { label: "older", payload: prompt({ promptLine: `Older words\n${SECOND_LINE}` }) },
      { label: "oldest", payload: prompt({ promptLine: `password is ${PASSWORD}` }) },
    ]);
    expect(await replay({ spoolDir: spoolDir(), source: make() as never })).toMatchObject({
      accepted: 2,
      conflict: 0,
    });
    expect(state()?.sessions.s1).toMatchObject({ promptLine: "Newest words", promptAt: T0 });
    expect(
      events()
        .filter((event) => event.late)
        .map((event) => event.payload),
    ).toEqual(expect.arrayContaining([{ promptLine: "Older words" }, {}]));
    expectNothingPlanted();
  });

  it("replays a spooled prompt as the current line when nothing is newer", async () => {
    spool([{ label: "p", payload: prompt({ promptLine: "Spooled words" }) }]);
    await replay({ spoolDir: spoolDir(), source: make() as never });
    expect(state()?.sessions.s1?.promptLine).toBe("Spooled words");
  });

  it("quarantines only the masked first line of a hook that cannot be ingested", async () => {
    spool([
      { label: "start", payload: start({ title: `Login work\n${SECOND_LINE}` }) },
      { label: "prompt", payload: prompt({ promptLine: `password is ${PASSWORD}` }) },
    ]);
    const failing = {
      ingestHook: () => Promise.reject(new TypeError(`choked on ${PASSWORD}`)),
    };
    for (let run = 0; run < 6; run++) {
      await replay({ spoolDir: spoolDir(), source: failing as never, logger: logger() });
    }
    const poisoned = readFileSync(join(spoolDir(), `${prefix}.poison.jsonl`), "utf8")
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { payload: Record<string, unknown> }).payload);
    expect(poisoned).toEqual([start({ title: "Login work" }), prompt({})]);
    expectNothingPlanted();
  });
});
