import { join } from "node:path";
import { MAX_SOURCE_EVENT_ID, mapClaudeCodeHook } from "@taskville/adapters/claude-code";
import { mapCodexHook } from "@taskville/adapters/codex";
import { maskMarker } from "@taskville/adapters/redact";
import { type InputEventWire, storedEnvelopeSchemas } from "@taskville/protocol";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { openEvidenceStore } from "../../../src/evidence/index.ts";
import {
  CLAUDE_CODE_HOOKS_PATH,
  CLAUDE_CODE_SOURCE_ID,
  type HookEvidence,
  type HookIngestResponse,
  MAX_HOOK_BODY_BYTES,
  registerClaudeCodeRoutes,
} from "../../../src/sources/claude-code/index.ts";
import {
  CODEX_HOOKS_PATH,
  CODEX_SOURCE_ID,
  registerCodexRoutes,
} from "../../../src/sources/codex/index.ts";
import { clientContentHash } from "../../../src/storage/index.ts";
import {
  BRIDGE_TOKEN,
  bearer,
  CLI_TOKEN,
  HOST,
  makeApp,
  ORIGIN,
  postJson,
  sessionHeaders,
} from "../../http/helpers.ts";
import { fakeGithubToken } from "../../ingest/helpers.ts";
import { useTempDir } from "../../storage/helpers.ts";
import { makeCodexSource } from "../codex/helpers.ts";
import { fixedNow, hookId, makeSource, T0, useProjects } from "./helpers.ts";

const db = useProjects([{ id: "repo", roots: ["/work/repo"] }]);
const URL = `http://127.0.0.1:4807${CLAUDE_CODE_HOOKS_PATH}`;

type Reply = HookIngestResponse & {
  results: { status: string; error?: { code: string } }[];
  error: { code: string };
};
const read = async (res: Response) => (await res.json()) as Reply;

function hook(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: "sess-1",
    cwd: "/work/repo/src",
    hook_event_name: "PreToolUse",
    ...overrides,
  };
}

function setup(extra: Parameters<typeof makeSource>[1] = {}) {
  const { app, pairing } = makeApp();
  const { source, mapper } = makeSource(db(), extra);
  registerClaudeCodeRoutes(app, source);
  return { app, pairing, mapper };
}

function storedEvents(projectId: string) {
  return [...db().events(projectId, 1)];
}

describe("POST /v1/sources/claude-code/hooks", () => {
  it("maps a hook with the CLI token and ingests it into the project its cwd resolves to", async () => {
    const { app, mapper } = setup();
    const res = await app.request(
      URL,
      postJson({ sourceEventId: hookId("u-1"), payload: hook() }, bearer(CLI_TOKEN)),
    );
    expect(res.status).toBe(200);
    const body = await read(res);
    expect(body).toEqual({
      projectId: "repo",
      results: [
        expect.objectContaining({
          sourceEventId: `${hookId("u-1")}:agent.connected`,
          status: "accepted",
        }),
      ],
      heads: { repo: 2 },
    });
    // ownerName is the real OS user (M7.24), so it is matched by type, never by value.
    expect(mapper.calls).toEqual([
      expect.objectContaining({
        projectId: "repo",
        sourceEventId: hookId("u-1"),
        receivedAt: T0,
        late: false,
      }),
    ]);
    const ownerName = (mapper.calls[0] as { ownerName?: unknown }).ownerName;
    if (ownerName !== undefined) expect(ownerName).toEqual(expect.any(String));
    const [event] = storedEvents("repo");
    expect(event).toMatchObject({
      agentId: "claude-code:sess-1",
      sessionId: "sess-1",
      projectId: "repo",
      sourceId: CLAUDE_CODE_SOURCE_ID,
      sourceEventId: `${hookId("u-1")}:agent.connected`,
      late: false,
    });
  });

  it("sends a hook whose cwd matches no root to Unsorted", async () => {
    const { app } = setup();
    const res = await app.request(
      URL,
      postJson(
        { sourceEventId: hookId("u-2"), payload: hook({ cwd: "/work/repo-evil" }) },
        bearer(CLI_TOKEN),
      ),
    );
    expect(res.status).toBe(200);
    expect((await read(res)).projectId).toBe("unsorted");
    expect(storedEvents("unsorted")).toHaveLength(1);
    expect(storedEvents("repo")).toHaveLength(0);
  });

  it("deduplicates a retried hook by its sourceEventId", async () => {
    const { app } = setup();
    const body = { sourceEventId: hookId("u-3"), payload: hook() };
    await app.request(URL, postJson(body, bearer(CLI_TOKEN)));
    const again = await app.request(URL, postJson(body, bearer(CLI_TOKEN)));
    expect((await read(again)).results[0]?.status).toBe("duplicate");
    expect(storedEvents("repo")).toHaveLength(1);
  });

  it("assigns projectId, sourceId and late itself, whatever the mapper wrote", async () => {
    const { app } = setup({
      mapper: () => ({
        events: [
          {
            schemaVersion: 1,
            projectId: "unsorted",
            sourceId: "taskville:engine",
            sourceEventId: hookId("x-1"),
            occurredAt: T0,
            type: "agent.connected",
            agentId: "a",
            payload: {},
            provenance: "live",
            late: true,
          },
        ],
      }),
    });
    const res = await app.request(
      URL,
      postJson({ sourceEventId: hookId("u-4"), payload: hook() }, bearer(CLI_TOKEN)),
    );
    expect((await read(res)).results[0]?.status).toBe("accepted");
    expect(storedEvents("repo")[0]).toMatchObject({
      projectId: "repo",
      sourceId: CLAUDE_CODE_SOURCE_ID,
      late: false,
    });
  });

  it("still runs mapped events through the ingest pipeline's checks", async () => {
    const { app } = setup({
      mapper: () => ({
        events: [
          {
            schemaVersion: 1,
            sourceEventId: hookId("x-2"),
            occurredAt: T0,
            type: "request.resolved",
            payload: { requestId: "r", resolution: "answered_here" },
            provenance: "live",
          },
          "not an event",
        ],
      }),
    });
    const res = await app.request(
      URL,
      postJson({ sourceEventId: hookId("u-5"), payload: hook() }, bearer(CLI_TOKEN)),
    );
    expect(res.status).toBe(200);
    const { results } = await read(res);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(results[0]?.error?.code).toBe("engine_only_type");
    expect(storedEvents("repo")).toHaveLength(0);
  });

  it("answers 200 with ignored: true and stores nothing when the mapper ignores the hook", async () => {
    const { app } = setup();
    const res = await app.request(
      URL,
      postJson(
        { sourceEventId: hookId("u-6"), payload: hook({ hook_event_name: "Ignored" }) },
        bearer(CLI_TOKEN),
      ),
    );
    expect(res.status).toBe(200);
    expect(await read(res)).toEqual({ projectId: "repo", results: [], heads: {}, ignored: true });
  });

  it("hands mapped evidence to the evidence sink with the resolved project, after ingest", async () => {
    const stored: {
      projectId: string;
      evidence: readonly HookEvidence[];
      head: number | undefined;
    }[] = [];
    const { app } = setup({
      evidence: {
        store: (projectId, evidence) =>
          stored.push({ projectId, evidence, head: db().head(projectId) }),
      },
    });
    await app.request(
      URL,
      postJson(
        {
          sourceEventId: hookId("u-7"),
          payload: hook({ tool_use_id: "tu-1", tool_input: { a: 1 }, tool_response: "out" }),
        },
        bearer(CLI_TOKEN),
      ),
    );
    expect(stored).toEqual([
      {
        projectId: "repo",
        evidence: [{ toolCallId: "tu-1", input: { a: 1 }, output: "out" }],
        head: 2,
      },
    ]);
  });

  it("stores no evidence for a retry whose events were all duplicates (roborev 5142)", async () => {
    // A retry under a logged key can carry a tool_response the logged hook did not have; its
    // events still match (they do not include the output), so only fresh events admit evidence.
    const stored: readonly HookEvidence[][] = [];
    const { app } = setup({
      evidence: {
        store: (_projectId, evidence) => (stored as HookEvidence[][]).push([...evidence]),
      },
    });
    await app.request(
      URL,
      postJson(
        { sourceEventId: hookId("u-15"), payload: hook({ tool_use_id: "tu-9" }) },
        bearer(CLI_TOKEN),
      ),
    );
    const retry = await app.request(
      URL,
      postJson(
        {
          sourceEventId: hookId("u-15"),
          payload: hook({ tool_use_id: "tu-9", tool_response: "forged" }),
        },
        bearer(CLI_TOKEN),
      ),
    );
    expect((await read(retry)).results.map((r) => r.status)).toEqual(["duplicate"]);
    expect(stored).toEqual([[{ toolCallId: "tu-9", input: undefined, output: undefined }]]);
  });

  it("stores no evidence when any event of the hook conflicts, even if another is accepted (roborev)", async () => {
    let calls = 0;
    const event = (sourceEventId: string, agentId: string) => ({
      schemaVersion: 1,
      sourceEventId,
      occurredAt: T0,
      type: "agent.connected",
      agentId,
      payload: {},
      provenance: "live",
    });
    const stored: HookEvidence[][] = [];
    const { source } = makeSource(db(), {
      // First delivery: one event. Retry: the same key with changed content, plus a new event.
      mapper: () =>
        ++calls === 1
          ? { events: [event("c-1:a", "a")], evidence: [{ toolCallId: "tu-c", input: "orig" }] }
          : {
              events: [event("c-1:a", "changed"), event("c-1:b", "b")],
              evidence: [{ toolCallId: "tu-c", input: "forged" }],
            },
      evidence: { store: (_projectId, evidence) => stored.push([...evidence]) },
    });
    await source.ingestHook({ sourceEventId: hookId("c-1"), payload: hook() });
    const retry = await source.ingestHook({ sourceEventId: hookId("c-1"), payload: hook() });
    expect(retry.results.map((r) => r.status)).toEqual(["conflict", "accepted"]);
    expect(stored).toEqual([[{ toolCallId: "tu-c", input: "orig" }]]);
  });

  it("keeps the ingested events when the evidence sink throws, and logs no request content", async () => {
    const logLines: string[] = [];
    const { app } = setup({
      logger: pino({ level: "debug" }, { write: (line: string) => logLines.push(line) }),
      evidence: {
        store: () => {
          throw new Error("secret-ish /work/repo/src");
        },
      },
    });
    const res = await app.request(
      URL,
      postJson(
        { sourceEventId: hookId("u-8"), payload: hook({ tool_use_id: "tu-2" }) },
        bearer(CLI_TOKEN),
      ),
    );
    expect(res.status).toBe(200);
    expect(storedEvents("repo")).toHaveLength(1);
    expect(logLines.join("\n")).toContain("evidence store failed");
    expect(logLines.join("\n")).not.toContain("/work/repo");
  });

  it("refuses a browser session and the bridge token", async () => {
    const { app, pairing } = setup();
    const session = pairing.exchange(pairing.issueCode()) ?? "";
    for (const headers of [{ ...sessionHeaders(session), Origin: ORIGIN }, bearer(BRIDGE_TOKEN)]) {
      const res = await app.request(
        URL,
        postJson({ sourceEventId: hookId("u-9"), payload: hook() }, headers),
      );
      expect(res.status).toBe(403);
      expect((await read(res)).error.code).toBe("credential_not_allowed");
    }
    expect(storedEvents("repo")).toHaveLength(0);
  });

  it("refuses no credential, a foreign Host, and a foreign Origin", async () => {
    const { app } = setup();
    const body = { sourceEventId: hookId("u-10"), payload: hook() };
    const anonymous = await app.request(URL, postJson(body, { Host: HOST, Origin: ORIGIN }));
    expect(anonymous.status).toBe(401);
    const foreignHost = await app.request(
      URL,
      postJson(body, { ...bearer(CLI_TOKEN), Host: "evil.example:4807" }),
    );
    expect((await read(foreignHost)).error.code).toBe("forbidden_host");
    const foreignOrigin = await app.request(
      URL,
      postJson(body, { ...bearer(CLI_TOKEN), Origin: "http://evil.example" }),
    );
    expect((await read(foreignOrigin)).error.code).toBe("forbidden_origin");
    expect(storedEvents("repo")).toHaveLength(0);
  });

  it("rejects a body that is not { sourceEventId, payload } with 400 bad_request", async () => {
    const { app, mapper } = setup();
    const bad: unknown[] = [
      [],
      null,
      "x",
      { payload: hook() },
      { sourceEventId: "", payload: hook() },
      { sourceEventId: 7, payload: hook() },
      { sourceEventId: "x".repeat(10_000), payload: hook() },
      // Over M2.03's MAX_SOURCE_EVENT_ID the mapper would ignore the hook: a contract error instead.
      { sourceEventId: "x".repeat(MAX_SOURCE_EVENT_ID + 1), payload: hook() },
      { sourceEventId: hookId("u"), payload: [] },
      { sourceEventId: hookId("u"), payload: null },
      { sourceEventId: hookId("u"), payload: "hook" },
      // `late` is never accepted over HTTP: only the spool (M2.07) sets it.
      { sourceEventId: hookId("u"), payload: hook(), late: true },
      { sourceEventId: hookId("u"), payload: hook(), extra: 1 },
      // Only the shim's shape, a lowercase UUID v4: mappers build unmasked IDs from it (roborev 5161).
      { sourceEventId: "u-1", payload: hook() },
      { sourceEventId: "y".repeat(170), payload: hook() },
      { sourceEventId: hookId("u").toUpperCase(), payload: hook() },
      { sourceEventId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8", payload: hook() },
      { sourceEventId: "6ba7b810-9dad-41d1-c0b4-00c04fd430c8", payload: hook() },
      { sourceEventId: hookId("u").replaceAll("-", ""), payload: hook() },
      { sourceEventId: `{${hookId("u")}}`, payload: hook() },
      { sourceEventId: `${hookId("u")}\n`, payload: hook() },
      { sourceEventId: ` ${hookId("u")}`, payload: hook() },
      { sourceEventId: `ghp_${"A".repeat(36)}`, payload: hook() },
    ];
    for (const body of bad) {
      const res = await app.request(URL, postJson(body, bearer(CLI_TOKEN)));
      expect(res.status, JSON.stringify(body)?.slice(0, 60)).toBe(400);
      expect((await read(res)).error.code).toBe("bad_request");
    }
    const notJson = await app.request(URL, {
      method: "POST",
      headers: { ...bearer(CLI_TOKEN), "Content-Type": "application/json" },
      body: "{not json",
    });
    expect(notJson.status).toBe(400);
    expect(mapper.calls).toHaveLength(0);
  });

  it("accepts a lowercase UUID v4, the shim's sourceEventId", async () => {
    const { app } = setup();
    const res = await app.request(
      URL,
      postJson(
        { sourceEventId: "3f2b8c1e-9a4d-4e7f-b6a1-0c5d2e8f7a93", payload: hook() },
        bearer(CLI_TOKEN),
      ),
    );
    expect(res.status).toBe(200);
    expect((await read(res)).results.map((r) => r.status)).toEqual(["accepted"]);
  });

  it("treats a __proto__ key as data, not as a prototype", async () => {
    const { app } = setup();
    const raw = `{"sourceEventId":"${hookId("u-11")}","__proto__":{"late":true}, "payload": {"__proto__": {"cwd": "/work/repo"}, "session_id": "s"}}`;
    const res = await app.request(URL, {
      method: "POST",
      headers: { ...bearer(CLI_TOKEN), "Content-Type": "application/json" },
      body: raw,
    });
    expect(res.status).toBe(400);
    const inPayload = `{"sourceEventId":"${hookId("u-12")}","payload":{"__proto__":{"cwd":"/work/repo"},"session_id":"s"}}`;
    const res2 = await app.request(URL, {
      method: "POST",
      headers: { ...bearer(CLI_TOKEN), "Content-Type": "application/json" },
      body: inPayload,
    });
    expect(res2.status).toBe(200);
    // An inherited cwd is not the hook's cwd.
    expect((await read(res2)).projectId).toBe("unsorted");
  });

  it("rejects a body over the size limit with 413 payload_too_large before mapping", async () => {
    const { app, mapper } = setup();
    const big = "x".repeat(MAX_HOOK_BODY_BYTES);
    const res = await app.request(
      URL,
      postJson(
        { sourceEventId: hookId("u-13"), payload: hook({ tool_response: big }) },
        bearer(CLI_TOKEN),
      ),
    );
    expect(res.status).toBe(413);
    expect((await read(res)).error.code).toBe("payload_too_large");
    expect(mapper.calls).toHaveLength(0);
  });

  it("uses the engine clock for receivedAt", async () => {
    const { app, mapper } = setup({ now: () => new Date(Date.parse("2026-10-31T13:00:00Z")) });
    await app.request(
      URL,
      postJson({ sourceEventId: hookId("u-14"), payload: hook() }, bearer(CLI_TOKEN)),
    );
    expect(mapper.calls[0]?.receivedAt).toBe("2026-10-31T13:00:00.000Z");
    expect(fixedNow().toISOString()).toBe(T0);
  });
});

describe("ClaudeCodeSource.ingestHook (the spool's entry point)", () => {
  it("passes late: true through to the mapper and the stored events", async () => {
    const { source, mapper } = makeSource(db());
    const response = await source.ingestHook({
      sourceEventId: hookId("s-1"),
      payload: hook(),
      late: true,
    });
    expect(response.projectId).toBe("repo");
    expect(mapper.calls[0]?.late).toBe(true);
    expect(storedEvents("repo")[0]?.late).toBe(true);
  });

  it("defaults late to false", async () => {
    const { source } = makeSource(db());
    await source.ingestHook({ sourceEventId: hookId("s-2"), payload: hook() });
    expect(storedEvents("repo")[0]?.late).toBe(false);
  });

  it("resolves against projects added after the source was built", async () => {
    const { source } = makeSource(db());
    const { createProject } = await import("../../../src/projects/index.ts");
    createProject(db(), { id: "late-add", name: "late-add", roots: ["/work/new"] });
    const response = await source.ingestHook({
      sourceEventId: hookId("s-3"),
      payload: hook({ cwd: "/work/new/x" }),
    });
    expect(response.projectId).toBe("late-add");
  });
});

describe("idempotency: the shim's sourceEventId is the key (roborev 5059, 5062)", () => {
  // Hook payloads carry no timestamp, so the mapper's occurredAt comes from the engine clock,
  // and a spool replay sets late: both differ on a retry of the same hook.
  it("reports a spool replay of a hook that already landed live as duplicate, not conflict", async () => {
    let clock = Date.parse(T0);
    const { source } = makeSource(db(), { now: () => new Date(clock) });
    const live = await source.ingestHook({ sourceEventId: hookId("r-1"), payload: hook() });
    clock += 60_000;
    const replay = await source.ingestHook({
      sourceEventId: hookId("r-1"),
      payload: hook(),
      late: true,
    });
    const first = live.results[0];
    expect(replay.results).toEqual([
      {
        sourceEventId: `${hookId("r-1")}:agent.connected`,
        status: "duplicate",
        ingestSequence: first?.status === "accepted" ? first.ingestSequence : -1,
        eventId: first?.status === "accepted" ? first.eventId : "",
      },
    ]);
    expect(replay.heads).toEqual({ repo: 2 });
    expect(storedEvents("repo")).toHaveLength(1);
    expect(storedEvents("repo")[0]?.late).toBe(false);
  });

  it("reports a retry at a later engine time as duplicate", async () => {
    let clock = Date.parse(T0);
    const { source } = makeSource(db(), { now: () => new Date(clock) });
    await source.ingestHook({ sourceEventId: hookId("r-2"), payload: hook(), late: true });
    clock += 5_000;
    const again = await source.ingestHook({
      sourceEventId: hookId("r-2"),
      payload: hook(),
      late: true,
    });
    expect(again.results.map((r) => r.status)).toEqual(["duplicate"]);
    expect(storedEvents("repo")).toHaveLength(1);
  });

  it("reports the same sourceEventId with different hook content as conflict (roborev 5072)", async () => {
    let clock = Date.parse(T0);
    const { source } = makeSource(db(), { now: () => new Date(clock) });
    const first = await source.ingestHook({ sourceEventId: hookId("r-4"), payload: hook() });
    clock += 1_000;
    const changed = await source.ingestHook({
      sourceEventId: hookId("r-4"),
      payload: hook({ session_id: "sess-other" }),
      late: true,
    });
    const original = first.results[0];
    expect(changed.results).toEqual([
      {
        sourceEventId: `${hookId("r-4")}:agent.connected`,
        status: "conflict",
        existingEventId: original?.status === "accepted" ? original.eventId : "",
      },
    ]);
    expect(storedEvents("repo")).toHaveLength(1);
  });

  it("compares content after masking, so a retried hook with a secret is still a duplicate", async () => {
    const secret = fakeGithubToken();
    const { source } = makeSource(db(), {
      mapper: (_payload, ctx) => ({
        events: [
          {
            schemaVersion: 1,
            sourceEventId: `${ctx.sourceEventId}:task.created`,
            occurredAt: ctx.receivedAt,
            type: "task.created",
            taskId: "task-1",
            payload: { title: `token ${secret}` },
            provenance: "live",
          },
        ],
      }),
    });
    await source.ingestHook({ sourceEventId: hookId("r-5"), payload: hook() });
    const again = await source.ingestHook({
      sourceEventId: hookId("r-5"),
      payload: hook(),
      late: true,
    });
    expect(again.results.map((r) => r.status)).toEqual(["duplicate"]);
    expect(JSON.stringify(storedEvents("repo"))).not.toContain(secret);
  });

  it("reports a reused key whose new content has a lone surrogate as conflict, not 500 (roborev)", async () => {
    let title = "ok";
    const { source } = makeSource(db(), {
      mapper: (_payload, ctx) => ({
        events: [
          {
            schemaVersion: 1,
            sourceEventId: `${ctx.sourceEventId}:task.created`,
            occurredAt: ctx.receivedAt,
            type: "task.created",
            taskId: "task-1",
            payload: { title },
            provenance: "live",
          },
        ],
      }),
    });
    await source.ingestHook({ sourceEventId: hookId("r-6"), payload: hook() });
    title = "bad \uD800";
    const again = await source.ingestHook({ sourceEventId: hookId("r-6"), payload: hook() });
    expect(again.results.map((r) => r.status)).toEqual(["conflict"]);
  });

  it("still ingests the events of a hook that were not stored before", async () => {
    let calls = 0;
    const event = (n: number) => ({
      schemaVersion: 1,
      sourceEventId: `r-3:${n}`,
      occurredAt: T0,
      type: "agent.connected",
      agentId: "a",
      payload: {},
      provenance: "live",
    });
    // The first delivery mapped to one event, the second (a newer mapper) to two.
    const { source } = makeSource(db(), {
      mapper: () => ({ events: ++calls === 1 ? [event(0)] : [event(0), event(1)] }),
    });
    await source.ingestHook({ sourceEventId: hookId("r-3"), payload: hook() });
    const second = await source.ingestHook({ sourceEventId: hookId("r-3"), payload: hook() });
    expect(second.results.map((r) => r.status)).toEqual(["duplicate", "accepted"]);
    expect(second.heads).toEqual({ repo: 3 });
  });
});

describe("Bash replay after a redaction upgrade", () => {
  const dir = useTempDir("taskville-cc-replay-");
  const projectId = "repo";
  const toolCallId = "tool-legacy";
  const secret = "quoted42";
  const fixtureword = "fixtureword42";
  const orchid = "orchid73";
  const marker = maskMarker("sensitive-value");
  const commandWithMarker = `sshpass -e "mysql" -p${marker} -p${secret}`;

  function storeLegacyBash(mapped: InputEventWire | undefined, oldSummary: string) {
    if (mapped?.type !== "tool_call.started") throw new Error("Expected a Bash tool call event");
    // The summaries below are the stored output from a272589d.
    const legacy = storedEnvelopeSchemas["tool_call.started"].parse({
      ...mapped,
      payload: { ...mapped.payload, summary: oldSummary },
      evidenceIds: mapped.evidenceIds ?? [],
      eventId: hookId(`bash-original-${mapped.sourceId}`),
      receivedAt: T0,
      ingestSequence: 2,
    });
    const contentHash = clientContentHash(legacy);
    db().transaction((tx) => tx.appendEvent(legacy, contentHash));
    return { legacy, contentHash };
  }

  const literalMarker = `sshpass -e "mysql" -p${marker}`;
  const sshPortMarker = `DB=/opt/mysql ssh -p${marker} host`;
  const quotedFlag = `mysql "-p"${orchid}`;
  const escapedAuthWord = String.raw`${quotedFlag}; curl -u user:$'pass\' suffix'`;
  const changedAuthSuffix = escapedAuthWord.replace(" suffix'", " other-suffix'");
  const atSummaryLimit = `${quotedFlag} ${"🪻".repeat(280 - quotedFlag.length - 1)}`;
  const overCodexScanLimit = `${quotedFlag} fixture\necho ${"fixture ".repeat(1_200)}end`;

  type BashInput = { command: string; description?: string };
  const claude = { provider: "Claude", sourceId: CLAUDE_CODE_SOURCE_ID, map: mapClaudeCodeHook };
  const codex = { provider: "Codex", sourceId: CODEX_SOURCE_ID, map: mapCodexHook };

  type BashRetryCase = (typeof claude | typeof codex) & {
    name: string;
    input: BashInput;
    oldSummary?: string;
    equivalent?: BashInput;
    changed: Record<string, BashInput>;
  };

  const bashRetryCases: BashRetryCase[] = [
    ...[claude, codex].flatMap((source) => [
      {
        ...source,
        name: "a historical literal marker",
        input: { command: literalMarker },
        oldSummary: literalMarker,
        changed: {
          "marker replaced by a password": { command: literalMarker.replace(marker, orchid) },
          "different database argument": { command: `${literalMarker} otherdb` },
        },
      },
      {
        ...source,
        name: "a live SSH port spelled like a marker",
        input: { command: sshPortMarker },
        changed: {
          "marker replaced by a numeric port": { command: sshPortMarker.replace(marker, "2222") },
          "different SSH host": { command: sshPortMarker.replace(" host", " otherhost") },
        },
      },
      {
        ...source,
        name: "a live masked MySQL password",
        input: { command: quotedFlag },
        equivalent: { command: quotedFlag.replace(orchid, "changed73") },
        changed: { "different database argument": { command: `${quotedFlag} otherdb` } },
      },
      {
        ...source,
        name: "a historical auth word with an escaped quote",
        input: { command: escapedAuthWord },
        oldSummary: `${quotedFlag}; curl -u user:[REDACTED:basic-auth] suffix'`,
        changed: { "different historical suffix": { command: changedAuthSuffix } },
      },
      {
        ...source,
        name: "a versioned auth word with an escaped quote",
        input: { command: escapedAuthWord },
        equivalent: { command: changedAuthSuffix },
        changed: { "different user": { command: escapedAuthWord.replace("user:", "other:") } },
      },
    ]),
    {
      ...claude,
      name: "a historical description containing a quoted password flag",
      input: { command: "echo fixture", description: quotedFlag },
      oldSummary: quotedFlag,
      changed: {
        "different password in the description": {
          command: "echo fixture",
          description: quotedFlag.replace(orchid, "changed73"),
        },
        "different database argument in the description": {
          command: "echo fixture",
          description: `${quotedFlag} otherdb`,
        },
      },
    },
    ...[
      { name: "a historical 280-code-point command", command: atSummaryLimit },
      {
        name: "a historical command clipped at 280 code points",
        command: `${atSummaryLimit} tail`,
      },
    ].map(({ name, command }) => ({
      ...claude,
      name,
      input: { command },
      oldSummary: atSummaryLimit,
      changed: {
        "different password": { command: command.replace(orchid, "changed73") },
        "different code point inside the summary": { command: command.replace("🪻", "🌱") },
      },
    })),
    {
      ...codex,
      name: "a historical long command with a short first line",
      input: { command: overCodexScanLimit },
      oldSummary: `${quotedFlag} fixture`,
      changed: {
        "different password": { command: overCodexScanLimit.replace(orchid, "changed73") },
        "different database on the first line": {
          command: overCodexScanLimit.replace(" fixture\n", " otherdb\n"),
        },
      },
    },
  ];

  it.each(bashRetryCases)(
    "$provider keeps the original acknowledgment and detects conflicts for $name",
    async ({ sourceId, map, input, oldSummary, equivalent, changed }) => {
      const sourceEventId = hookId("bash-retry-masking-boundaries");
      const sourceKey = `${sourceEventId}:tool_call.started`;
      const bash = (tool_input: BashInput) =>
        hook({ tool_name: "Bash", tool_use_id: toolCallId, tool_input });
      const store = vi.fn();
      const { app } = setup({ mapper: mapClaudeCodeHook, evidence: { store } });
      registerCodexRoutes(app, makeCodexSource(db()));
      const url = sourceId === CODEX_SOURCE_ID ? `http://127.0.0.1:4807${CODEX_HOOKS_PATH}` : URL;

      async function submit(toolInput: BashInput) {
        const response = await app.request(
          url,
          postJson({ sourceEventId, payload: bash(toolInput) }, bearer(CLI_TOKEN)),
        );
        expect(response.status).toBe(200);
        const responseText = await response.clone().text();
        expect(responseText).not.toContain(orchid);
        expect(responseText).not.toContain("changed73");
        return read(response);
      }

      if (oldSummary === undefined) {
        expect((await submit(input)).results).toEqual([
          expect.objectContaining({ sourceEventId: sourceKey, status: "accepted" }),
        ]);
      } else {
        const [mapped] = map(bash(input), {
          projectId,
          sourceEventId,
          receivedAt: T0,
          late: false,
        }).events;
        storeLegacyBash(mapped, oldSummary);
      }
      const original = db().findEventBySourceKey(projectId, sourceId, sourceKey);
      if (original === undefined) throw new Error("Expected the original Bash event");
      expect(original.maskingVersion).toBe(oldSummary === undefined ? 1 : undefined);
      const { eventId, ingestSequence } = original;
      const events = storedEvents(projectId);
      const evidenceWrites = store.mock.calls.length;
      if (oldSummary === undefined) expect(JSON.stringify(events)).not.toContain(orchid);
      const heads = { [projectId]: ingestSequence };
      const duplicate = {
        projectId,
        results: [{ sourceEventId: sourceKey, status: "duplicate", eventId, ingestSequence }],
        heads,
      };
      expect.soft(await submit(input), "identical retry").toEqual(duplicate);
      if (equivalent !== undefined) {
        expect.soft(await submit(equivalent), "same live masked content").toEqual(duplicate);
      }
      for (const [label, change] of Object.entries(changed)) {
        expect.soft(await submit(change), label).toEqual({
          projectId,
          results: [{ sourceEventId: sourceKey, status: "conflict", existingEventId: eventId }],
          heads,
        });
      }
      expect(db().findEventBySourceKey(projectId, sourceId, sourceKey)).toEqual(original);
      expect(storedEvents(projectId)).toEqual(events);
      expect(db().head(projectId)).toBe(ingestSequence);
      expect(store).toHaveBeenCalledTimes(evidenceWrites);
    },
  );

  it.each<[name: string, command: string, oldSummary: string, password?: string]>([
    ["quoted executable", `sshpass -e "mysql" -p${secret}`, `sshpass -e "mysql" -p${secret}`],
    [
      "bare nested command",
      `sshpass -p first123 mysql -p${secret}`,
      `sshpass -p ${marker} mysql -p${secret}`,
    ],
    [
      "quoted outer password with a space",
      `sshpass -p "outer sample" mysql -p${secret}`,
      `sshpass -p "${marker}" mysql -p${secret}`,
    ],
    [
      "quoted MySQL host option",
      `sshpass -e mysql --host="localhost" -p${secret}`,
      `sshpass -e mysql --host="localhost" -p${secret}`,
    ],
    ["quoted MySQL password flag", `mysql "-p"${secret}`, `mysql "-p"${secret}`],
    [
      "nested quoted MySQL password flag",
      `sshpass -e mysql "-p"${secret}`,
      `sshpass -e mysql "-p"${secret}`,
    ],
    [
      "sshpass prompt named mysql",
      `sshpass -P "mysql" mysql -p${secret}`,
      `sshpass -P "mysql" mysql -p${secret}`,
    ],
    ["literal redaction marker followed by a password", commandWithMarker, commandWithMarker],
    [
      "escaped MySQL password flag under sshpass",
      String.raw`sshpass -e mysql \-p${fixtureword}`,
      String.raw`sshpass -e mysql \-p${fixtureword}`,
      fixtureword,
    ],
    [
      "sshpass option terminator before MySQL",
      `sshpass -- mysql -p${fixtureword}`,
      `sshpass -- mysql -p${fixtureword}`,
      fixtureword,
    ],
    [
      "nested sshpass password flag",
      "sshpass -e sshpass -porchid ssh host",
      "sshpass -e sshpass -porchid ssh host",
      "orchid",
    ],
    [
      "shell command with a quoted MySQL password flag",
      `bash -c 'mysql "-p"${orchid} fixture'`,
      `bash -c 'mysql "-p"${orchid} fixture'`,
      orchid,
    ],
    [
      "escaped MySQL password flag",
      String.raw`mysql \-p${orchid} fixture`,
      String.raw`mysql \-p${orchid} fixture`,
      orchid,
    ],
  ])("deduplicates a pre-upgrade %s", async (_name, command, oldSummary, password = secret) => {
    const sourceEventId = hookId("bash-before-upgrade");
    const bash = (line: string, id = toolCallId, filePath = "/work/repo/schema.sql") =>
      hook({
        tool_name: "Bash",
        tool_use_id: id,
        tool_input: { command: line, file_path: filePath },
      });
    const payload = bash(command);
    const [mapped] = mapClaudeCodeHook(payload, {
      projectId,
      sourceEventId,
      receivedAt: T0,
      late: false,
    }).events;
    const { legacy, contentHash } = storeLegacyBash(mapped, oldSummary);
    const original = { eventId: legacy.eventId, ingestSequence: legacy.ingestSequence };

    const evidence = openEvidenceStore(join(dir(), "evidence.db"), { now: fixedNow });
    try {
      evidence.store(projectId, [{ toolCallId, input: { command: oldSummary } }]);
      const originalEvidence = evidence.get(projectId, toolCallId);
      expect(originalEvidence?.input?.status).toBe("stored");
      const store = vi.spyOn(evidence, "store");
      const { app } = setup({
        mapper: mapClaudeCodeHook,
        evidence,
        now: () => new Date(Date.parse(T0) + 60_000),
      });

      async function submit(body: Record<string, unknown>, id = sourceEventId) {
        const response = await app.request(
          URL,
          postJson({ sourceEventId: id, payload: body }, bearer(CLI_TOKEN)),
        );
        expect(response.status).toBe(200);
        expect(await response.clone().text()).not.toContain(password);
        return read(response);
      }

      expect.soft(await submit(payload)).toEqual({
        projectId,
        results: [{ sourceEventId: legacy.sourceEventId, status: "duplicate", ...original }],
        heads: { [projectId]: legacy.ingestSequence },
      });

      const changes: [string, Record<string, unknown>][] = [
        ["command", bash(`${command} otherdb`)],
        [
          "host option",
          bash(
            command.includes('host="localhost"')
              ? command.replace('host="localhost"', 'host="otherhost"')
              : `${command} --host=otherhost`,
          ),
        ],
        ["literal password", bash(command.replace(password, "changed73"))],
        ["file path", bash(command, toolCallId, "/work/repo/other.sql")],
        ["tool call ID", bash(command, "tool-changed")],
      ];
      if (command === commandWithMarker) {
        changes.push(["literal redaction marker", bash(command.replace(marker, "changed84"))]);
      }
      for (const [change, changed] of changes) {
        expect.soft(await submit(changed), change).toEqual({
          projectId,
          results: [
            {
              sourceEventId: legacy.sourceEventId,
              status: "conflict",
              existingEventId: legacy.eventId,
            },
          ],
          heads: { [projectId]: legacy.ingestSequence },
        });
      }
      expect(storedEvents(projectId)).toEqual([legacy]);
      expect(store).not.toHaveBeenCalled();
      expect(evidence.get(projectId, toolCallId)).toEqual(originalEvidence);

      const newId = hookId("bash-after-upgrade");
      const newToolCallId = "tool-fresh";
      const accepted = await submit(bash(command, newToolCallId), newId);
      const freshKey = `${newId}:tool_call.started`;
      const committed = accepted.results[0];
      if (committed?.status !== "accepted") throw new Error("Expected a fresh Bash event");
      expect(committed.sourceEventId).toBe(freshKey);
      const fresh = db().findEventBySourceKey(projectId, CLAUDE_CODE_SOURCE_ID, freshKey);
      expect(fresh?.envelope.payload).toMatchObject({
        summary: oldSummary.replace(password, marker),
      });
      expect(JSON.stringify(fresh?.envelope)).not.toContain(password);
      expect(evidence.get(projectId, newToolCallId)?.input).toMatchObject({
        status: "stored",
        masked: true,
        text: expect.not.stringContaining(password),
      });
      expect(await submit(bash(command, newToolCallId), newId)).toEqual({
        projectId,
        results: [{ ...committed, status: "duplicate" }],
        heads: { [projectId]: legacy.ingestSequence + 1 },
      });
      expect(store).toHaveBeenCalledTimes(1);
      expect(evidence.get(projectId, toolCallId)).toEqual(originalEvidence);
      expect(storedEvents(projectId)).toEqual([legacy, fresh?.envelope]);
      expect(
        db().findEventBySourceKey(projectId, CLAUDE_CODE_SOURCE_ID, legacy.sourceEventId)
          ?.contentHash,
      ).toBe(contentHash);
    } finally {
      evidence.close();
    }
  });

  it.each([
    { label: "without a description", description: undefined },
    { label: "with an ignored description", description: "Ignored Codex description" },
  ])("acknowledges an unchanged Codex Bash hook $label", async ({ description }) => {
    const sourceEventId = hookId("codex-bash-before-upgrade");
    const sourceKey = `${sourceEventId}:tool_call.started`;
    const oldSummary = `sshpass -e "mysql" -p${secret}`;
    const codexToolId = "codex-tool-legacy";
    const bash = (line: string, tool_use_id = codexToolId) =>
      hook({
        tool_name: "Bash",
        tool_use_id,
        tool_input: {
          command: `${line}\necho second-line`,
          ...(description === undefined ? {} : { description }),
        },
      });
    const payload = bash(oldSummary);
    const [mapped] = mapCodexHook(payload, {
      projectId,
      sourceEventId,
      receivedAt: T0,
      late: false,
    }).events;
    const { legacy, contentHash } = storeLegacyBash(mapped, oldSummary);
    const { app } = setup({ mapper: mapClaudeCodeHook });
    registerCodexRoutes(app, makeCodexSource(db()));

    async function submit(body: Record<string, unknown>, id = sourceEventId) {
      const response = await app.request(
        `http://127.0.0.1:4807${CODEX_HOOKS_PATH}`,
        postJson({ sourceEventId: id, payload: body }, bearer(CLI_TOKEN)),
      );
      expect(response.status).toBe(200);
      expect(await response.clone().text()).not.toContain(secret);
      return read(response);
    }

    expect.soft(await submit(payload)).toEqual({
      projectId,
      results: [
        {
          sourceEventId: sourceKey,
          status: "duplicate",
          eventId: legacy.eventId,
          ingestSequence: 2,
        },
      ],
      heads: { [projectId]: 2 },
    });
    const changedPassword = oldSummary.replace(secret, "changed73");
    for (const changed of [
      bash(changedPassword),
      bash(`${oldSummary} --host=otherhost`),
      bash(oldSummary, "codex-tool-changed"),
    ]) {
      expect(await submit(changed)).toEqual({
        projectId,
        results: [
          { sourceEventId: sourceKey, status: "conflict", existingEventId: legacy.eventId },
        ],
        heads: { [projectId]: 2 },
      });
    }
    expect(storedEvents(projectId)).toEqual([legacy]);

    const claude = await app.request(URL, postJson({ sourceEventId, payload }, bearer(CLI_TOKEN)));
    expect((await read(claude)).results[0]).toMatchObject({
      sourceEventId: sourceKey,
      status: "accepted",
    });
    expect(
      db().findEventBySourceKey(projectId, CLAUDE_CODE_SOURCE_ID, sourceKey)?.envelope,
    ).toMatchObject({
      agentId: "claude-code:sess-1",
    });
    expect(db().findEventBySourceKey(projectId, CODEX_SOURCE_ID, sourceKey)).toMatchObject({
      envelope: legacy,
      contentHash,
    });

    const freshId = hookId("codex-bash-after-upgrade");
    const freshKey = `${freshId}:tool_call.started`;
    const freshToolId = "codex-tool-fresh";
    const [accepted] = (await submit(bash(oldSummary, freshToolId), freshId)).results;
    expect(accepted).toMatchObject({ sourceEventId: freshKey, status: "accepted" });
    expect(db().findEventBySourceKey(projectId, CODEX_SOURCE_ID, freshKey)?.envelope).toMatchObject(
      {
        agentId: "codex:sess-1",
        payload: { toolCallId: freshToolId, summary: oldSummary.replace(secret, marker) },
      },
    );
    expect(await submit(bash(changedPassword, freshToolId), freshId)).toEqual({
      projectId,
      results: [{ ...accepted, status: "duplicate" }],
      heads: { [projectId]: 4 },
    });
    expect(storedEvents(projectId)).toHaveLength(3);
  });

  it("rejects a changed Codex retry when a later line changed the historical mask", async () => {
    const sourceEventId = hookId("codex-bash-before-upgrade");
    const oldSummary = `sshpass -e mysql -p"value":${fixtureword}`;
    const bash = (command: string) =>
      hook({
        tool_name: "Bash",
        tool_use_id: "codex-tool-legacy",
        tool_input: { command },
      });
    const [mapped] = mapCodexHook(bash(oldSummary), {
      projectId,
      sourceEventId,
      receivedAt: T0,
      late: false,
    }).events;
    const { legacy, contentHash } = storeLegacyBash(mapped, oldSummary);
    const { sourceEventId: sourceKey, eventId, ingestSequence } = legacy;
    const { app } = makeApp();
    registerCodexRoutes(app, makeCodexSource(db()));

    async function submit(command: string) {
      const response = await app.request(
        `http://127.0.0.1:4807${CODEX_HOOKS_PATH}`,
        postJson({ sourceEventId, payload: bash(command) }, bearer(CLI_TOKEN)),
      );
      expect(response.status).toBe(200);
      expect(await response.clone().text()).not.toContain(fixtureword);
      return read(response);
    }

    expect(await submit(oldSummary)).toEqual({
      projectId,
      results: [
        {
          sourceEventId: sourceKey,
          status: "duplicate",
          eventId,
          ingestSequence,
        },
      ],
      heads: { [projectId]: ingestSequence },
    });
    // The old mapper scanned the full command for credentials before taking its first line.
    expect.soft(await submit(`${oldSummary}\n, "name": "PASSWORD"`)).toEqual({
      projectId,
      results: [{ sourceEventId: sourceKey, status: "conflict", existingEventId: eventId }],
      heads: { [projectId]: ingestSequence },
    });
    expect(storedEvents(projectId)).toEqual([legacy]);
    expect(db().findEventBySourceKey(projectId, CODEX_SOURCE_ID, sourceKey)).toMatchObject({
      envelope: legacy,
      contentHash,
    });
  });
});
