import { mapClaudeCodeHook } from "@taskville/adapters/claude-code";
import { type ProjectState, projectStateHash, replay } from "@taskville/domain/reducer";
import { describe, expect, it } from "vitest";
import { commitEngineEvent } from "../../../src/bridge/commit.ts";
import { IngestPipeline } from "../../../src/ingest/index.ts";
import {
  CLAUDE_CODE_HOOKS_PATH,
  ClaudeCodeSource,
  registerClaudeCodeRoutes,
} from "../../../src/sources/claude-code/index.ts";
import { StreamHub } from "../../../src/stream/index.ts";
import {
  BRIDGE_TOKEN,
  bearer,
  CLI_TOKEN,
  makeApp,
  postJson,
  sessionHeaders,
} from "../../http/helpers.ts";
import { hookId, makeSource, T0, useProjects } from "./helpers.ts";

// M4.04 (#61): the telemetry route passes every accepted hook to the permission bridge.
//
// Pinned API: registerClaudeCodeRoutes(app, source, { observeHook }) where
//   observeHook: (payload: Record<string, unknown>) => void
// is called with the hook's raw payload, once, after the hook's events were committed and before
// the response is sent, and only when the hook was accepted: a 200 whose results hold at least
// one `accepted` event and no `ignored` flag. A hook the route rejects (bad body, wrong credential)
// or the mapper ignores is never passed. A throwing observer cannot fail the route.

// A folder with no drive is not looked up on Windows, where a hook's folder has one.
const DRIVE = process.platform === "win32" ? "C:" : "";
const db = useProjects([{ id: "repo", roots: [`${DRIVE}/work/repo`] }]);
const URL = `http://127.0.0.1:4807${CLAUDE_CODE_HOOKS_PATH}`;

function postToolUse(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: "sess-1",
    cwd: `${DRIVE}/work/repo/src`,
    prompt_id: "03dc4896-8835-47f5-a515-94a1ad4c675c",
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: "touch exp1.txt" },
    tool_use_id: "toolu_01Vht1XR3ioUBvjrANoTYgWa",
    ...overrides,
  };
}

function setup(observeHook: (payload: Record<string, unknown>) => void) {
  const { app, pairing } = makeApp();
  const { source } = makeSource(db());
  (registerClaudeCodeRoutes as (...args: unknown[]) => void)(app, source, { observeHook });
  return { app, pairing };
}

describe("telemetry route -> bridge.observeHook", () => {
  it("passes an accepted hook's payload to the observer, after its events were committed", async () => {
    const seen: { payload: Record<string, unknown>; stored: number }[] = [];
    const { app } = setup((payload) => {
      seen.push({ payload, stored: [...db().events("repo", 1)].length });
    });
    const payload = postToolUse();
    const res = await app.request(
      URL,
      postJson({ sourceEventId: hookId("o-1"), payload }, bearer(CLI_TOKEN)),
    );
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.payload).toEqual(payload);
    expect(seen[0]?.stored).toBe(1);
  });

  it("does not pass a hook the mapper ignores", async () => {
    const seen: unknown[] = [];
    const { app } = setup((payload) => seen.push(payload));
    const res = await app.request(
      URL,
      postJson(
        { sourceEventId: hookId("o-2"), payload: postToolUse({ hook_event_name: "Ignored" }) },
        bearer(CLI_TOKEN),
      ),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { ignored?: boolean }).ignored).toBe(true);
    expect(seen).toEqual([]);
  });

  it("does not pass a hook with no accepted result: re-posting the same sourceEventId observes once in all", async () => {
    const seen: unknown[] = [];
    const { app } = setup((payload) => seen.push(payload));
    const body = { sourceEventId: hookId("o-6"), payload: postToolUse() };
    const first = await app.request(URL, postJson(body, bearer(CLI_TOKEN)));
    expect(first.status).toBe(200);
    const again = await app.request(URL, postJson(body, bearer(CLI_TOKEN)));
    expect(again.status).toBe(200);
    const result = (await again.json()) as { ignored?: boolean; results: { status: string }[] };
    // The replay is a 200 that is neither ignored nor accepted.
    expect(result.ignored).not.toBe(true);
    expect(result.results.some((r) => r.status === "accepted")).toBe(false);
    expect(seen).toHaveLength(1);
    expect([...db().events("repo", 1)]).toHaveLength(1);
  });

  it("does not pass a hook the route rejects: bad body, bad ID, wrong credential", async () => {
    const seen: unknown[] = [];
    const { app, pairing } = setup((payload) => seen.push(payload));
    const session = pairing.exchange(pairing.issueCode()) ?? "";
    const good = { sourceEventId: hookId("o-3"), payload: postToolUse() };
    const bad = await app.request(URL, postJson({ payload: postToolUse() }, bearer(CLI_TOKEN)));
    const badId = await app.request(
      URL,
      postJson({ sourceEventId: "not-a-uuid", payload: postToolUse() }, bearer(CLI_TOKEN)),
    );
    const extra = await app.request(URL, postJson({ ...good, late: true }, bearer(CLI_TOKEN)));
    const asBridge = await app.request(URL, postJson(good, bearer(BRIDGE_TOKEN)));
    const asBrowser = await app.request(
      URL,
      postJson(good, { ...sessionHeaders(session), Origin: "http://127.0.0.1:4807" }),
    );
    const anonymous = await app.request(
      URL,
      postJson(good, { Host: "127.0.0.1:4807", Origin: "http://127.0.0.1:4807" }),
    );
    expect([bad.status, badId.status, extra.status]).toEqual([400, 400, 400]);
    expect([asBridge.status, asBrowser.status]).toEqual([403, 403]);
    expect(anonymous.status).toBe(401);
    expect(seen).toEqual([]);
  });

  it("a throwing observer cannot fail the route or undo the recorded events", async () => {
    const { app } = setup(() => {
      throw new Error("observer exploded");
    });
    const res = await app.request(
      URL,
      postJson({ sourceEventId: hookId("o-4"), payload: postToolUse() }, bearer(CLI_TOKEN)),
    );
    expect(res.status).toBe(200);
    expect([...db().events("repo", 1)]).toHaveLength(1);
  });

  it("works without an observer (the option is optional)", async () => {
    const { app } = makeApp();
    const { source } = makeSource(db());
    registerClaudeCodeRoutes(app, source);
    const res = await app.request(
      URL,
      postJson({ sourceEventId: hookId("o-5"), payload: postToolUse() }, bearer(CLI_TOKEN)),
    );
    expect(res.status).toBe(200);
  });
});

describe("Claude permission notice receipt during project lookup", () => {
  it.each([
    {
      scenario: "folds a same-prompt live notice received before Allow",
      arrivalMs: 6100,
      routedMs: 6700,
      spooledAtMs: undefined,
      noticeState: undefined,
    },
    {
      scenario: "keeps a same-prompt live notice first received after Allow separate",
      arrivalMs: 6500,
      routedMs: 6500,
      spooledAtMs: undefined,
      noticeState: "open",
    },
    {
      scenario: "retains the supplied spool receipt and late status after Allow",
      arrivalMs: 6500,
      routedMs: 6700,
      spooledAtMs: 6100,
      noticeState: "expired",
    },
  ])("$scenario", async ({ arrivalMs, routedMs, spooledAtMs, noticeState }) => {
    const projectId = "repo";
    const sessionId = "sess-1";
    const promptId = "03dc4896-8835-47f5-a515-94a1ad4c675c";
    const requestId = "bridge:request:original";
    const allowMs = 6400;
    const storage = db();
    const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
    let clockMs = 0;
    const now = () => new Date(at(clockMs));
    const hub = new StreamHub();
    const commit = (fields: Record<string, unknown>) =>
      commitEngineEvent(
        { storage, hub, now },
        {
          schemaVersion: 1,
          projectId,
          sessionId,
          agentId: `claude-code:${sessionId}`,
          occurredAt: now().toISOString(),
          provenance: "live",
          ...fields,
        },
      );
    const opened = commit({
      type: "request.opened",
      sourceId: "taskville:bridge",
      sourceEventId: `request.opened:${requestId}`,
      correlationId: promptId,
      payload: { requestId, kind: "permission", toolName: "Bash" },
    });
    expect(opened).toBeDefined();
    const recordAllow = () => {
      clockMs = allowMs;
      const allowed = commit({
        type: "request.resolved",
        sourceId: "taskville:engine",
        sourceEventId: `request.resolved:${requestId}`,
        payload: { requestId, resolution: "answered_here", decision: "allow" },
      });
      expect(allowed).toBeDefined();
    };

    const cwd = `${DRIVE}/work/repo-link/src`;
    const lookupStarted = Promise.withResolvers<void>();
    const resolvedCwd = Promise.withResolvers<string>();
    const source = new ClaudeCodeSource({
      storage,
      pipeline: new IngestPipeline({ storage, now }),
      mapper: mapClaudeCodeHook,
      now,
      realpath: async (path) => {
        // A configured root comes as it is compared, which on Windows is in small letters.
        if (path.toLowerCase() === `${DRIVE}/work/repo`.toLowerCase()) return path;
        if (path !== cwd) throw new Error(`Unexpected realpath: ${path}`);
        lookupStarted.resolve();
        return resolvedCwd.promise;
      },
    });

    if (arrivalMs > allowMs) recordAllow();
    clockMs = arrivalMs;
    const late = spooledAtMs !== undefined;
    const pending = source.ingestHook({
      sourceEventId: hookId("permission-notice-routed-after-allow"),
      payload: {
        session_id: sessionId,
        cwd,
        prompt_id: promptId,
        hook_event_name: "Notification",
        notification_type: "permission_prompt",
        message: "Claude Code needs your permission",
      },
      ...(late ? { late, receivedAt: at(spooledAtMs) } : {}),
    });
    try {
      const first = await Promise.race([
        lookupStarted.promise.then(() => "lookup started"),
        pending.then(() => "hook ingested"),
      ]);
      expect(first).toBe("lookup started");
      if (arrivalMs < allowMs) recordAllow();
      clockMs = routedMs;
    } finally {
      resolvedCwd.resolve(`${DRIVE}/work/repo/src`);
    }
    expect(await pending).toMatchObject({ projectId, results: [{ status: "accepted" }] });

    const events = [...storage.events(projectId)];
    const notice = events.at(-1);
    if (notice?.type !== "request.opened") throw new Error("Expected a stored permission notice");
    const noticeId = notice.payload.requestId;
    expect(events.slice(-3).map(({ type }) => type)).toEqual([
      "request.opened",
      "request.resolved",
      "request.opened",
    ]);
    expect(notice).toMatchObject({ late, correlationId: promptId, receivedAt: at(routedMs) });
    expect.soft(notice.occurredAt).toBe(at(spooledAtMs ?? arrivalMs));

    const state = replay(projectId, events);
    expect(storage.projection<ProjectState>(projectId)?.stateHash).toBe(projectStateHash(state));
    const openIds = Object.values(state.requests)
      .filter((request) => request.state === "open")
      .map((request) => request.id);
    expect.soft(openIds).toEqual(noticeState === "open" ? [noticeId] : []);
    expect.soft(state.requests[requestId]).toMatchObject({
      state: "answered_here",
      resolvedAt: at(allowMs),
      mergedRequestIds: noticeState === undefined ? [noticeId] : [],
    });
    if (noticeState !== undefined) {
      expect(state.requests[noticeId]).toMatchObject({
        state: noticeState,
        answerable: false,
        late,
      });
    }
  });
});
