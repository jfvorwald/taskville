import { mkdirSync, symlinkSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { mapCoreHook } from "@taskville/adapters/claude-code";
import { projectStateHash, replay } from "@taskville/domain/reducer";
import { INPUT_PREVIEW_MAX_CHARS } from "@taskville/protocol";
import pino from "pino";
import { afterEach, describe, expect, it } from "vitest";
import { PairingStore } from "../../src/auth/pairing.ts";
import { MAX_TRACKED_REQUESTS } from "../../src/bridge/index.ts";
import { wirePermissionBridge } from "../../src/bridge/wire.ts";
import { createApp } from "../../src/http/app.ts";
import { type RunningServer, startServer } from "../../src/http/server.ts";
import { createProject } from "../../src/projects/index.ts";
import {
  CLAUDE_CODE_HOOKS_PATH,
  ClaudeCodeSource,
  mapClaudeCodeHook,
  type ResolveOptions,
  registerClaudeCodeRoutes,
} from "../../src/sources/claude-code/index.ts";
import { bootEngine, type Engine } from "../../src/stream/index.ts";
import { failAppend } from "../commands/helpers.ts";
import { bearer, CLI_TOKEN, ORIGIN, postJson, sessionHeaders } from "../http/helpers.ts";
import { bootInProcess, input } from "../stream/helpers.ts";
import {
  AGENT,
  ALLOW_BODY,
  BASE,
  BRIDGE_PERMISSION_PATH,
  BRIDGE_TOKEN,
  type BridgeHarness,
  bootBridge,
  eventsOf,
  eventually,
  HOLD_MS,
  heldRequestId,
  ManualScheduler,
  PROJECT,
  permissionHook,
  postPermission,
  postToolUseHook,
  projectState,
  requestsOf,
  SESSION,
  T0,
  useDbPath,
  wireBridge,
  within,
} from "./helpers.ts";

/** Two unheld waits share one mark only while their previews are the same (M11.28). */
const SAME_START = "x".repeat(INPUT_PREVIEW_MAX_CHARS);

const dbPath = useDbPath();
let harness: BridgeHarness | undefined;
let server: RunningServer | undefined;
afterEach(async () => {
  harness?.bridge.close();
  harness?.engine.close();
  await server?.close();
  harness = undefined;
  server = undefined;
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      srv.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

/** A real socket: only a real connection can be closed by the client. */
async function bootOnSocket(): Promise<number> {
  const port = await freePort();
  const pairing = new PairingStore();
  const app = createApp({
    port,
    cliToken: CLI_TOKEN,
    bridgeToken: BRIDGE_TOKEN,
    pairing,
    logger: pino({ level: "silent" }),
  });
  const engine = bootEngine({ app, dbPath: dbPath(), pairing, heartbeatMs: 60_000 });
  harness = wireBridge(app, engine);
  server = await startServer({ app, port });
  harness.connectViewer();
  return port;
}

function resolvedEvents(engine: Engine) {
  return eventsOf(engine, "request.resolved");
}

describe("the hook connection closes before any city answer (decision #116 D2)", () => {
  it("records a terminal deny: answered_elsewhere with decision deny", async () => {
    const port = await bootOnSocket();
    const { engine } = harness as BridgeHarness;
    const abort = new AbortController();
    const sent = fetch(`http://127.0.0.1:${port}${BRIDGE_PERMISSION_PATH}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(permissionHook()),
      signal: abort.signal,
    }).catch(() => undefined);
    const requestId = await heldRequestId(engine);

    // Claude Code closes the connection when the user answers No in the terminal (S-1 exp7).
    abort.abort();
    await sent;

    const [resolved] = await eventually(() => {
      const events = resolvedEvents(engine);
      expect(events).toHaveLength(1);
      return events;
    });
    expect(resolved).toMatchObject({
      sessionId: SESSION,
      agentId: AGENT,
      payload: { requestId, resolution: "answered_elsewhere", decision: "deny" },
    });
    expect(resolved?.sourceId).toMatch(/^taskville:/);
    expect(projectState(engine).requests[requestId]?.state).toBe("answered_elsewhere");
    // The hold timer is cancelled, and a late city decision reaches nothing.
    expect((harness as BridgeHarness).scheduler.pending).toBe(0);
    expect((harness as BridgeHarness).bridge.decide(requestId, { behavior: "allow" })).toBe(false);
  });
});

describe("a response the city already answered (decision #116 D2)", () => {
  it("records no terminal outcome when the client closes the connection after the answer", async () => {
    const port = await bootOnSocket();
    const { engine, bridge } = harness as BridgeHarness;

    const abort = new AbortController();
    const sent = fetch(`http://127.0.0.1:${port}${BRIDGE_PERMISSION_PATH}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${BRIDGE_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(permissionHook()),
      signal: abort.signal,
    }).catch(() => undefined);
    const requestId = await heldRequestId(engine);

    expect(bridge.decide(requestId, { behavior: "allow" })).toBe(true);
    // Claude Code closes the connection as it reads the answer (or just after). Not a terminal No.
    abort.abort();
    await sent;
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(resolvedEvents(engine)).toEqual([]);
    expect(eventsOf(engine, "request.expired")).toEqual([]);
    expect(projectState(engine).requests[requestId]?.state).toBe("open");
  });
});

describe("a matching PostToolUse after a terminal Yes (decision #116 D3)", () => {
  it("records a terminal allow and releases the hook with an empty 2xx", async () => {
    harness = bootBridge(dbPath());
    const { app, engine, bridge, connectViewer, scheduler } = harness;
    connectViewer();

    const pending = postPermission(app, permissionHook());
    const requestId = await heldRequestId(engine);

    bridge.observeHook(postToolUseHook());

    const [resolved] = await eventually(() => {
      const events = resolvedEvents(engine);
      expect(events).toHaveLength(1);
      return events;
    });
    expect(resolved).toMatchObject({
      payload: { requestId, resolution: "answered_elsewhere", decision: "allow" },
    });
    expect(resolved?.sourceId).toMatch(/^taskville:/);
    expect(projectState(engine).requests[requestId]?.state).toBe("answered_elsewhere");

    // The engine answers its side of the hook before Claude Code's own timeout: empty 2xx.
    const res = await pending;
    expect(res.status).toBeGreaterThanOrEqual(200);
    expect(res.status).toBeLessThan(300);
    expect(await res.text()).toBe("");
    expect(scheduler.pending).toBe(0);
    expect(bridge.decide(requestId, { behavior: "allow" })).toBe(false);

    // The same PostToolUse again closes nothing new.
    bridge.observeHook(postToolUseHook());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(resolvedEvents(engine)).toHaveLength(1);
  });

  it("leaves the request open on unrelated same-session events and on a Notification", async () => {
    harness = bootBridge(dbPath());
    const { app, engine, bridge, connectViewer, scheduler } = harness;
    connectViewer();

    const pending = postPermission(app, permissionHook());
    const requestId = await heldRequestId(engine);
    const headBefore = engine.storage.head("demo");

    // Unrelated telemetry from the same session, through the normal ingest path.
    engine.pipeline.ingest([
      input("u1", {
        type: "tool_call.finished",
        agentId: AGENT,
        sessionId: SESSION,
        sourceId: "claude-code",
        payload: { toolCallId: "toolu_other", phase: "succeeded" },
      }),
      input("u2", {
        type: "session.turn_ended",
        agentId: AGENT,
        sessionId: SESSION,
        sourceId: "claude-code",
        payload: {},
      }),
      input("u3", {
        type: "session.prompt_submitted",
        agentId: AGENT,
        sessionId: SESSION,
        sourceId: "claude-code",
        payload: {},
      }),
    ]);
    // Raw hooks the bridge is told about: none of them matches the held request.
    bridge.observeHook(postToolUseHook({ tool_name: "Edit" }));
    bridge.observeHook(
      postToolUseHook({ tool_input: { command: "touch other.txt", description: "other" } }),
    );
    bridge.observeHook(postToolUseHook({ session_id: "another-session-0000-0000-000000000000" }));
    bridge.observeHook({
      session_id: SESSION,
      cwd: "/tmp/spike-s1/proj",
      prompt_id: "03dc4896-8835-47f5-a515-94a1ad4c675c",
      hook_event_name: "Notification",
      message: "Claude needs your permission",
      notification_type: "permission_prompt",
    });
    bridge.observeHook(postToolUseHook({ hook_event_name: "PreToolUse" }));
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(engine.storage.head("demo")).toBeGreaterThan(headBefore ?? 0);
    expect(projectState(engine).requests[requestId]).toMatchObject({
      state: "open",
      answerable: true,
    });
    expect(resolvedEvents(engine)).toEqual([]);
    // Still held, and still answerable from the city.
    expect(scheduler.pending).toBe(1);
    expect(bridge.decide(requestId, { behavior: "allow" })).toBe(true);
    expect((await pending).status).toBe(200);
  });

  it("does not guess when two held requests match the same PostToolUse", async () => {
    harness = bootBridge(dbPath());
    const { app, engine, bridge, connectViewer } = harness;
    connectViewer();

    const first = postPermission(app, permissionHook());
    await heldRequestId(engine);
    const second = postPermission(app, permissionHook());
    await eventually(() => {
      expect(requestsOf(engine).filter((r) => r.answerable && r.state === "open")).toHaveLength(2);
    });

    bridge.observeHook(postToolUseHook());
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(resolvedEvents(engine)).toEqual([]);
    expect(requestsOf(engine).filter((r) => r.answerable && r.state === "open")).toHaveLength(2);

    // Release both held responses so the test can end.
    bridge.close();
    await Promise.all([first, second]);
  });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function answerableOpen(engine: Engine) {
  return requestsOf(engine).filter((r) => r.answerable && r.state === "open");
}

describe("a request the projection merged into another (roborev 5763)", () => {
  it("is never resolved by its own PostToolUse: that would close the held request it merged into", async () => {
    harness = bootBridge(dbPath());
    const { engine, bridge, connectViewer } = harness;

    // A has no viewer, so it is recorded but unheld; B then arrives held, with the same session
    // and tool but a different input, and the projection folds A into B's record.
    const first = await bridge.handle(permissionHook(), new AbortController().signal);
    expect(first?.status).toBe(200);
    connectViewer();
    const other = { command: "touch other.txt", description: "Create other.txt" };
    const pending = bridge.handle(
      permissionHook({ tool_input: other }),
      new AbortController().signal,
    );
    const heldId = await heldRequestId(engine);
    expect(requestsOf(engine)).toHaveLength(1);
    expect(requestsOf(engine)[0]?.mergedRequestIds).toHaveLength(1);

    // The terminal Yes for A's own call: it matches A (and only A).
    bridge.observeHook(postToolUseHook());
    await sleep(30);

    expect(resolvedEvents(engine)).toEqual([]);
    expect(projectState(engine).requests[heldId]).toMatchObject({
      state: "open",
      answerable: true,
    });
    expect(bridge.lookup(heldId)).toBeDefined();
    expect(bridge.decide(heldId, { behavior: "allow" })).toBe(true);
    expect((await pending)?.status).toBe(200);
  });
});

describe("PostToolUse through the Claude telemetry route for a folded permission wait", () => {
  it.each([
    { scenario: "missing tool use ID", outcome: "alias", withSibling: true },
    { scenario: "empty tool use ID", toolUseId: "", outcome: "alias", withSibling: true },
    { scenario: "valid tool use ID", toolUseId: "toolu_message", outcome: "alias" },
    { scenario: "unrelated input", match: "unrelated", outcome: "pending" },
    {
      scenario: "valid tool use ID with unrelated input",
      toolUseId: "toolu_unrelated_message",
      match: "unrelated",
      outcome: "pending",
    },
    { scenario: "two matching inputs", match: "ambiguous", outcome: "pending" },
    { scenario: "ignored Bash without a tool use ID", toolName: "Bash", outcome: "ignored" },
  ] as const)(
    "closes a folded wait only with scoped completion evidence ($scenario)",
    async ({ toolUseId, match, toolName = "SendMessage", outcome, withSibling }) => {
      let time = Date.parse(T0);
      const now = () => new Date(time);
      harness = bootBridge(dbPath(), { now });
      const { app, engine, bridge, connectViewer, scheduler } = harness;
      const observations: string[][] = [];
      const source = new ClaudeCodeSource({
        storage: engine.storage,
        pipeline: engine.pipeline,
        mapper: mapClaudeCodeHook,
        now,
      });
      registerClaudeCodeRoutes(app, source, {
        observeHook: (payload, projectId) => {
          observations.push(
            eventsOf(engine)
              .filter(({ type }) => type === "team.message" || type === "tool_call.finished")
              .map(({ type }) => type)
              .sort(),
          );
          bridge.observeHook(payload, projectId);
        },
      });
      const toolInput = (label: string) =>
        toolName === "Bash"
          ? { command: `echo ${label}` }
          : { to: "teammate", message: `${SAME_START}${label}`, summary: label };
      const firstInput = toolInput("first message");
      const heldInput = match === "ambiguous" ? firstInput : toolInput("held message");
      const first = await postPermission(
        app,
        permissionHook({ tool_name: toolName, tool_input: firstInput }),
      );
      expect(first.status).toBe(200);
      expect(await first.text()).toBe("");
      const [unheld] = requestsOf(engine);
      expect(unheld).toMatchObject({ state: "open", answerable: false });
      if (unheld === undefined) throw new Error("Expected the unheld request");
      const aliasId = unheld.id;
      let siblingId: string | undefined;
      if (withSibling) {
        const sibling = await postPermission(
          app,
          permissionHook({ tool_name: toolName, tool_input: toolInput("other unheld message") }),
        );
        expect(sibling.status).toBe(200);
        [siblingId] = projectState(engine).requests[aliasId]?.mergedRequestIds ?? [];
        expect(siblingId).toBeDefined();
      }

      time += 100;
      connectViewer();
      const pending = postPermission(
        app,
        permissionHook({ tool_name: toolName, tool_input: heldInput }),
      );
      const heldId = await heldRequestId(engine);
      const before = projectState(engine);
      const held = before.requests[heldId];
      expect(requestsOf(engine)).toEqual([held]);
      expect(held).toMatchObject({
        state: "open",
        answerable: true,
        mergedRequestIds: siblingId === undefined ? [aliasId] : [siblingId, aliasId],
      });
      const alias = before.bridgeAliases?.[aliasId];
      expect(alias).toMatchObject({ projectId: PROJECT, sessionId: SESSION, agentId: AGENT });
      expect(alias?.closedAt).toBeUndefined();
      const body = {
        sourceEventId: "00000000-0000-4000-8000-000000000001",
        payload: postToolUseHook({
          tool_name: toolName,
          tool_input: match === "unrelated" ? toolInput("unrelated message") : firstInput,
          tool_response: { success: true },
          tool_use_id: toolUseId,
        }),
      };
      const post = () =>
        app.request(`${BASE}${CLAUDE_CODE_HOOKS_PATH}`, postJson(body, bearer(CLI_TOKEN)));
      time += 100;
      const response = await post();
      const after = projectState(engine);
      const atAckEvents = eventsOf(engine);
      const outcomesAtAck = resolvedEvents(engine);
      expect(response.status).toBe(200);
      const result = await response.json();
      if (outcome === "ignored") {
        expect(result).toMatchObject({ ignored: true, results: [] });
        expect(observations).toEqual([]);
        expect(atAckEvents).toHaveLength(before.head);
      } else {
        const expectedTypes = toolUseId ? ["team.message", "tool_call.finished"] : ["team.message"];
        expect(result).toMatchObject({
          projectId: PROJECT,
          results: expectedTypes.map(() => ({ status: "accepted" })),
        });
        expect(observations).toEqual([expectedTypes]);
        expect(eventsOf(engine, "team.message")).toMatchObject([
          { sessionId: SESSION, agentId: AGENT, payload: { to: "teammate" } },
        ]);
      }
      expect(eventsOf(engine, "tool_call.finished")).toMatchObject(
        toolUseId
          ? [
              {
                sessionId: SESSION,
                agentId: AGENT,
                payload: { toolCallId: toolUseId, phase: "succeeded" },
              },
            ]
          : [],
      );
      expect.soft(outcomesAtAck).toMatchObject(
        outcome === "alias"
          ? [
              {
                projectId: PROJECT,
                sourceId: "taskville:bridge",
                sessionId: SESSION,
                agentId: AGENT,
                payload: {
                  requestId: aliasId,
                  resolution: "answered_elsewhere",
                  decision: "allow",
                },
              },
            ]
          : [],
      );
      if (outcome === "pending") expect.soft(after.bridgeAliases?.[aliasId]).toEqual(alias);
      expect
        .soft(after.bridgeAliases?.[aliasId]?.closedAt)
        .toBe(outcome === "alias" ? now().toISOString() : undefined);
      if (siblingId !== undefined) {
        const sibling = before.bridgeAliases?.[siblingId];
        expect(sibling).toBeDefined();
        expect(sibling?.closedAt).toBeUndefined();
        expect(after.bridgeAliases?.[siblingId]).toEqual(sibling);
      }
      expect(after.requests[heldId]).toEqual(held);
      expect(bridge.lookup(heldId)).toMatchObject({ toolName, toolInput: heldInput });
      expect(scheduler.pending).toBe(1);
      expect(projectStateHash(after)).toBe(projectStateHash(replay(PROJECT, atAckEvents)));

      const repeated = await post();
      expect(repeated.status).toBe(200);
      expect(projectState(engine)).toEqual(after);
      expect(eventsOf(engine)).toEqual(atAckEvents);
      expect(observations).toHaveLength(outcome === "ignored" ? 0 : 1);
      expect(bridge.decide(heldId, { behavior: "allow" })).toBe(true);
      expect(await (await pending).json()).toEqual(ALLOW_BODY);
    },
  );
});

describe("the registered Claude route scopes terminal outcomes to the ingested project", () => {
  const otherProject = "other";
  const message = { to: "teammate", message: "first message", summary: "first message" };
  const siblingInput = { ...message, message: "sibling message" };
  /** Two waits that share one mark: they differ only after the end of their preview (M11.28). */
  const alike = [
    { ...message, message: `${SAME_START}sibling message` },
    { ...message, message: `${SAME_START}first message` },
  ] as const;
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  function bootProjects(
    wallClockTickMs = 100,
    pauseAfterIngest?: (payload: Record<string, unknown>) => Promise<void>,
    resolveOptions: ResolveOptions = {},
  ) {
    const database = dbPath();
    const scratch = dirname(database);
    const root = join(scratch, "home-project");
    const otherRoot = join(scratch, "other-project");
    const linkedRoot = join(scratch, "linked-cwd");
    mkdirSync(root);
    mkdirSync(otherRoot);
    symlinkSync(root, linkedRoot, "dir");
    let time = Date.parse(T0);
    const now = () => new Date(time);
    const { app, engine, pairing } = bootInProcess(database, { now });
    cleanup = () => engine.close();
    createProject(engine.storage, { id: PROJECT, name: PROJECT, roots: [root] }, { now });
    createProject(
      engine.storage,
      { id: otherProject, name: otherProject, roots: [otherRoot] },
      { now },
    );
    const scheduler = new ManualScheduler();
    const wired = wirePermissionBridge({
      app,
      engine,
      config: { bridge: { holdWindowSeconds: 90, hookTimeoutSeconds: 95 }, sessionOpener: null },
      now,
      schedule: scheduler.schedule,
    });
    cleanup = () => {
      wired.close();
      engine.close();
    };
    const source = new ClaudeCodeSource({
      ...resolveOptions,
      storage: engine.storage,
      pipeline: engine.pipeline,
      mapper: mapClaudeCodeHook,
      now,
    });
    registerClaudeCodeRoutes(
      app,
      pauseAfterIngest === undefined
        ? source
        : {
            async ingestHook(input) {
              const response = await source.ingestHook(input);
              await pauseAfterIngest(input.payload);
              return response;
            },
          },
      { observeHook: wired.observeHook },
    );
    let sequence = 0;
    const postHook = (payload: Record<string, unknown>, rawId?: string) => {
      sequence += 1;
      const sourceEventId =
        rawId ?? `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
      return Promise.resolve(
        app.request(
          `${BASE}${CLAUDE_CODE_HOOKS_PATH}`,
          postJson({ sourceEventId, payload }, bearer(CLI_TOKEN)),
        ),
      );
    };
    return {
      app,
      engine,
      pairing,
      postHook,
      bridge: wired.bridge,
      scheduler,
      root,
      otherRoot,
      linkedRoot,
      connectViewer: () => engine.hub.addViewer({ view: "project", projectId: PROJECT }),
      open(
        toolInput: Record<string, unknown> = message,
        toolName = "SendMessage",
        overrides: Record<string, unknown> = {},
      ) {
        time += wallClockTickMs;
        return postPermission(
          app,
          permissionHook({ cwd: root, tool_name: toolName, tool_input: toolInput, ...overrides }),
        );
      },
      complete(cwd: string, overrides: Record<string, unknown> = {}, rawId?: string) {
        time += wallClockTickMs;
        const payload = postToolUseHook({
          cwd,
          tool_name: "SendMessage",
          tool_input: message,
          tool_response: { success: true },
          tool_use_id: undefined,
          ...overrides,
        });
        return postHook(payload, rawId);
      },
      shiftWallClock(ms: number) {
        time += ms;
      },
      restart() {
        cleanup?.();
        cleanup = undefined;
        const { engine } = bootInProcess(database, { now });
        cleanup = () => engine.close();
        return engine;
      },
    };
  }

  function pauseRealpath(shouldPause: (path: string) => boolean) {
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    return {
      started: started.promise,
      resume: () => resume.resolve(),
      async realpath(path: string) {
        if (shouldPause(path)) {
          started.resolve();
          await resume.promise;
        }
        return realpath(path);
      },
    };
  }

  async function foldWait(h: ReturnType<typeof bootProjects>) {
    const first = await h.open();
    expect(first.status).toBe(200);
    expect(await first.text()).toBe("");
    const [unheld] = requestsOf(h.engine);
    expect(unheld).toMatchObject({ state: "open", answerable: false });
    if (unheld === undefined) throw new Error("Expected an unheld permission");
    h.connectViewer();
    const pending = h.open(siblingInput);
    const heldId = await heldRequestId(h.engine);
    const before = projectState(h.engine);
    const held = before.requests[heldId];
    expect(held).toMatchObject({
      state: "open",
      answerable: true,
      mergedRequestIds: [unheld.id],
    });
    expect(before.bridgeAliases?.[unheld.id]).toMatchObject({
      projectId: PROJECT,
      agentId: AGENT,
      sessionId: SESSION,
    });
    expect(before.bridgeAliases?.[unheld.id]?.closedAt).toBeUndefined();
    return { aliasId: unheld.id, heldId, held, pending };
  }

  async function openStandaloneWait(h: ReturnType<typeof bootProjects>) {
    const response = await h.open();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("");
    const [unheld] = requestsOf(h.engine);
    if (unheld === undefined) throw new Error("Expected an unheld permission");
    h.connectViewer();
    const pending = h.open(siblingInput, "SendMessage", {
      prompt_id: "03dc4896-8835-47f5-a515-94a1ad4c675d",
    });
    const heldId = await heldRequestId(h.engine);
    const before = projectState(h.engine);
    expect(before.requests[unheld.id]).toMatchObject({ state: "open", answerable: false });
    expect(before.bridgeAliases?.[unheld.id]).toBeUndefined();
    return { requestId: unheld.id, heldId, held: before.requests[heldId], pending };
  }

  it.each([
    { prior: false, elapsed: 100 },
    { prior: false, elapsed: 0 },
    { prior: true, elapsed: 100 },
    { prior: true, elapsed: 0 },
  ])(
    "keeps an identical hold opened during completion project lookup (prior=$prior, elapsed=$elapsed ms)",
    async ({ prior, elapsed }) => {
      const lookup = pauseRealpath((path): boolean => path === h.linkedRoot);
      const h = bootProjects(0, undefined, lookup);
      const toolInput = { command: "echo repeated" };
      if (prior) {
        const unheld = await within(h.open(toolInput, "Bash"));
        expect(unheld.status).toBe(200);
        expect(await unheld.text()).toBe("");
      }
      const [first] = requestsOf(h.engine);
      if (prior) expect(first).toMatchObject({ state: "open", answerable: false });

      const finish = h.complete(h.linkedRoot, {
        tool_name: "Bash",
        tool_input: toolInput,
        tool_use_id: "toolu_bash_before_lookup",
        tool_response: { stdout: "repeated\n", stderr: "", interrupted: false },
      });
      try {
        await within(lookup.started);
        expect(eventsOf(h.engine, "tool_call.finished")).toEqual([]);
        h.shiftWallClock(elapsed);
        h.connectViewer();
        const pending = h.open(toolInput, "Bash");
        const laterId = await heldRequestId(h.engine);
        const opened = eventsOf(h.engine, "request.opened").at(-1);
        lookup.resume();

        const ack = await within(finish);
        expect(ack.status).toBe(200);
        const [finished] = eventsOf(h.engine, "tool_call.finished");
        expect(finished).toMatchObject({
          occurredAt: T0,
          receivedAt: opened?.occurredAt,
          payload: { toolCallId: "toolu_bash_before_lookup", phase: "succeeded" },
        });
        expect(finished?.ingestSequence).toBeGreaterThan(opened?.ingestSequence ?? 0);
        expect(await ack.json()).toMatchObject({
          projectId: PROJECT,
          results: [{ status: "accepted", ingestSequence: finished?.ingestSequence }],
        });
        const outcomes = resolvedEvents(h.engine).map(({ payload }) => payload);
        expect
          .soft(outcomes)
          .toEqual(
            prior
              ? [{ requestId: first?.id, resolution: "answered_elsewhere", decision: "allow" }]
              : [],
          );
        const after = projectState(h.engine);
        expect.soft(after.requests[laterId]).toMatchObject({ state: "open", answerable: true });
        expect.soft(h.bridge.lookup(laterId)).toMatchObject({ toolName: "Bash", toolInput });
        expect.soft(h.scheduler.pending).toBe(1);
        expect(projectStateHash(replay(PROJECT, eventsOf(h.engine)))).toBe(projectStateHash(after));
        h.bridge.close();
        expect(await (await within(pending)).text()).toBe("");
      } finally {
        lookup.resume();
        await within(finish);
      }
    },
  );

  it.each([
    { wait: "lead Edit", noticeMs: 6900, remainsOpen: true },
    { wait: "lead Edit", noticeMs: 7000, remainsOpen: false },
    { wait: "lead Edit", noticeMs: 7100, remainsOpen: false },
    { wait: "teammate Edit", noticeMs: 6900, remainsOpen: true },
    { wait: "teammate Edit", noticeMs: 7100, remainsOpen: false },
    { wait: "folded SendMessage", noticeMs: 6900, remainsOpen: true },
    { wait: "folded SendMessage", noticeMs: 7100, remainsOpen: false },
    { wait: "folded SendMessage across Stop", noticeMs: 7100, remainsOpen: false, stop: true },
  ])(
    "reconciles the $noticeMs ms notice after paired Allow and a delayed $wait outcome",
    async ({ wait, noticeMs, remainsOpen, stop = false }) => {
      const completionMs = 7000;
      const boundaryMs = 7050;
      const openingMs = 100;
      const toolUseId = "toolu_competing_wait";
      const ingested = Promise.withResolvers<void>();
      const resumeObserver = Promise.withResolvers<void>();
      const lookup = pauseRealpath((path): boolean => path === h.linkedRoot);
      const h = bootProjects(
        0,
        (payload) => {
          if (payload.tool_use_id !== toolUseId) return Promise.resolve();
          ingested.resolve();
          return resumeObserver.promise;
        },
        lookup,
      );
      const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
      const promptId = "03dc4896-8835-47f5-a515-94a1ad4c675c";
      const attribution =
        wait === "teammate Edit" ? { agent_id: "reviewer", agent_type: "reviewer" } : {};
      const agentId = wait === "teammate Edit" ? `${AGENT}:reviewer` : AGENT;
      const folded = wait.startsWith("folded SendMessage");
      const tool = folded ? "SendMessage" : "Edit";
      const edit = { file_path: join(h.root, "example.txt"), old_string: "old", new_string: "new" };
      const toolInput = folded ? alike[1] : edit;
      if (folded) expect(await (await within(h.open(alike[0]))).text()).toBe("");
      h.shiftWallClock(openingMs);
      const opening = await within(
        h.open(toolInput, tool, { ...attribution, prompt_id: promptId }),
      );
      expect(opening.status).toBe(200);
      expect(await opening.text()).toBe("");
      const [displayed] = requestsOf(h.engine);
      if (displayed === undefined) throw new Error("Expected an unheld permission");
      expect(displayed).toMatchObject({
        agentId,
        toolName: tool,
        state: "open",
        answerable: false,
      });
      const competingId = folded ? displayed.mergedRequestIds[0] : displayed.id;
      if (competingId === undefined) throw new Error("Expected a folded SendMessage wait");
      if (folded) {
        const sibling = await within(h.complete(h.root, { tool_input: alike[0] }));
        expect(sibling.status).toBe(200);
        expect(resolvedEvents(h.engine)).toMatchObject([{ payload: { requestId: displayed.id } }]);
        expect(projectState(h.engine).requests[displayed.id]?.state).toBe("answered_elsewhere");
        expect(projectState(h.engine).bridgeAliases?.[competingId]).toMatchObject({
          openedAt: at(openingMs),
        });
        expect(projectState(h.engine).bridgeAliases?.[competingId]?.closedAt).toBeUndefined();
      }

      h.connectViewer();
      const bashInput = { command: "echo example" };
      const bash = h.open(bashInput, "Bash", { prompt_id: promptId });
      const bashId = await heldRequestId(h.engine);
      const postNotice = (cwd: string) =>
        h.postHook({
          cwd,
          session_id: SESSION,
          prompt_id: promptId,
          hook_event_name: "Notification",
          notification_type: "permission_prompt",
        });
      const outcomesBefore = resolvedEvents(h.engine);
      let noticeHook: Promise<Response> | undefined;
      let completion: Promise<Response> | undefined;
      try {
        if (noticeMs < completionMs) {
          // Let the notice keep its earlier time while the completion commits first.
          h.shiftWallClock(noticeMs - openingMs);
          noticeHook = postNotice(h.linkedRoot);
          await within(lookup.started);
        }
        h.shiftWallClock(completionMs - (noticeMs < completionMs ? noticeMs : openingMs));
        completion = h.complete(h.root, {
          ...attribution,
          prompt_id: promptId,
          tool_name: tool,
          tool_input: toolInput,
          tool_use_id: toolUseId,
          tool_response: { success: true },
        });
        await within(ingested.promise);
        const [finished] = eventsOf(h.engine, "tool_call.finished");
        expect(finished).toMatchObject({
          occurredAt: at(completionMs),
          agentId,
          payload: { toolCallId: toolUseId, phase: "succeeded" },
        });
        if (stop) {
          h.shiftWallClock(boundaryMs - completionMs);
          const boundary = await h.postHook({
            cwd: h.root,
            session_id: SESSION,
            hook_event_name: "Stop",
          });
          expect(boundary.status).toBe(200);
          expect(eventsOf(h.engine, "session.turn_ended")).toMatchObject([
            { occurredAt: at(boundaryMs) },
          ]);
          expect(projectState(h.engine).bridgeAliases?.[competingId]?.closedAt).toBe(
            at(boundaryMs),
          );
        }
        h.shiftWallClock(Math.max(completionMs, noticeMs) - (stop ? boundaryMs : completionMs));
        lookup.resume();
        const noticeAck = await within(noticeHook ?? postNotice(h.root));
        expect(noticeAck.status).toBe(200);
        const notice = eventsOf(h.engine, "request.opened").at(-1);
        if (notice?.type !== "request.opened")
          throw new Error("Expected a mapped permission notice");
        expect(notice).toMatchObject({ sourceId: "claude-code", occurredAt: at(noticeMs) });
        expect(notice.payload.toolName).toBeUndefined();
        const noticeId = notice.payload.requestId;
        expect(resolvedEvents(h.engine)).toEqual(outcomesBefore);
        expect(h.bridge.lookup(bashId)).toMatchObject({ toolName: "Bash", toolInput: bashInput });
        expect(h.bridge.lookup(noticeId)).toBeUndefined();
        if (!stop) {
          expect(projectState(h.engine).requests[noticeId]).toMatchObject({
            state: "open",
            answerable: false,
          });
        }

        h.shiftWallClock(200);
        const secret = h.pairing.exchange(h.pairing.issueCode());
        if (secret === null) throw new Error("Expected a paired browser session");
        const allowed = await h.app.request(
          `${BASE}/v1/commands`,
          postJson(
            {
              type: "permission.decide",
              projectId: PROJECT,
              requestId: bashId,
              idempotencyKey: "allow-bash-before-observer",
              decision: { behavior: "allow" },
            },
            { ...sessionHeaders(secret), Origin: ORIGIN },
          ),
        );
        expect(allowed.status).toBe(200);
        expect(await allowed.json()).toMatchObject({
          command: { requestId: bashId, status: "delivered" },
        });
        expect(await (await within(bash)).json()).toEqual(ALLOW_BODY);
        expect(h.bridge.lookup(bashId)).toBeUndefined();
        const answer = {
          sourceId: "taskville:engine",
          payload: { requestId: bashId, resolution: "answered_here", decision: "allow" },
        };
        expect(resolvedEvents(h.engine).slice(outcomesBefore.length)).toMatchObject([answer]);

        h.shiftWallClock(100);
        resumeObserver.resolve();
        const ack = await within(completion);
        expect(ack.status).toBe(200);
        expect(await ack.json()).toMatchObject({
          projectId: PROJECT,
          results: folded
            ? [{ status: "accepted" }, { status: "accepted" }]
            : [{ status: "accepted" }],
        });
        const outcomes = resolvedEvents(h.engine).slice(outcomesBefore.length);
        expect(outcomes).toMatchObject(
          stop
            ? [answer]
            : [
                answer,
                {
                  sourceId: "taskville:bridge",
                  projectId: PROJECT,
                  sessionId: SESSION,
                  agentId,
                  occurredAt: at(completionMs),
                  payload: {
                    requestId: competingId,
                    resolution: "answered_elsewhere",
                    decision: "allow",
                  },
                },
              ],
        );
        if (folded)
          expect(projectState(h.engine).bridgeAliases?.[competingId]?.closedAt).toBe(
            at(stop ? boundaryMs : completionMs),
          );

        const after = projectState(h.engine);
        expect(after.requests[bashId]?.state).toBe("answered_here");
        const events = eventsOf(h.engine);
        expect(projectStateHash(replay(PROJECT, events))).toBe(projectStateHash(after));
        const open = requestsOf(h.engine)
          .filter(({ state }) => state === "open")
          .map(({ id, answerable }) => ({ id, answerable }));
        expect.soft(open).toEqual(remainsOpen ? [{ id: noticeId, answerable: false }] : []);

        const restarted = h.restart();
        expect
          .soft(restarted.expired)
          .toEqual(remainsOpen ? [{ projectId: PROJECT, requestId: noticeId }] : []);
        expect(eventsOf(restarted).slice(0, events.length)).toEqual(events);
        expect(projectStateHash(replay(PROJECT, eventsOf(restarted)))).toBe(
          projectStateHash(projectState(restarted)),
        );
      } finally {
        lookup.resume();
        resumeObserver.resolve();
        await within(Promise.allSettled([noticeHook, completion]));
      }
    },
  );

  it.each([
    { outcome: "clears", timing: "after", noticeMs: 7100, remainsOpen: false },
    { outcome: "preserves", timing: "before", noticeMs: 6900, remainsOpen: true },
  ])(
    "$outcome the notice at Bash Allow when it occurred $timing Edit completion",
    async ({ noticeMs, remainsOpen }) => {
      const completionCommitted = Promise.withResolvers<void>();
      const resumeObserver = Promise.withResolvers<void>();
      const noticeLookupStarted = Promise.withResolvers<void>();
      const resumeNoticeLookup = Promise.withResolvers<void>();
      const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
      const h = bootProjects(
        0,
        async (payload) => {
          if (payload.hook_event_name !== "PostToolUse") return;
          completionCommitted.resolve();
          await resumeObserver.promise;
        },
        {
          async realpath(path) {
            if (path === h.linkedRoot) {
              noticeLookupStarted.resolve();
              await resumeNoticeLookup.promise;
            }
            return realpath(path);
          },
        },
      );
      const promptId = "03dc4896-8835-47f5-a515-94a1ad4c675c";
      const editInput = {
        file_path: join(h.root, "example.txt"),
        old_string: "old",
        new_string: "new",
      };
      const bashInput = { command: "echo example" };
      const opened = await h.open(editInput, "Edit", { prompt_id: promptId });
      expect(opened.status).toBe(200);
      expect(await opened.text()).toBe("");
      const [edit] = requestsOf(h.engine);
      if (edit === undefined) throw new Error("Expected an unheld Edit request");
      expect(edit).toMatchObject({
        state: "open",
        answerable: false,
        toolName: "Edit",
        unheldBridge: true,
      });
      h.connectViewer();
      const bashHook = h.open(bashInput, "Bash", { prompt_id: promptId });
      const bashId = await heldRequestId(h.engine);
      const postNotice = (cwd: string) =>
        h.postHook({
          cwd,
          session_id: SESSION,
          prompt_id: promptId,
          hook_event_name: "Notification",
          notification_type: "permission_prompt",
        });
      let completion: Response | Promise<Response> | undefined;
      let earlyNotice: Response | Promise<Response> | undefined;
      const toolUseId = "toolu_exact_edit";
      try {
        if (noticeMs < 7000) {
          // Preserve the earlier occurrence while allowing the completion to commit first.
          h.shiftWallClock(noticeMs);
          earlyNotice = postNotice(h.linkedRoot);
          await within(noticeLookupStarted.promise);
        }
        h.shiftWallClock(7000 - (earlyNotice === undefined ? 0 : noticeMs));
        completion = h.complete(h.root, {
          prompt_id: promptId,
          tool_name: "Edit",
          tool_input: editInput,
          tool_use_id: toolUseId,
          tool_response: { filePath: editInput.file_path, success: true },
        });
        await within(completionCommitted.promise);
        const [finished] = eventsOf(h.engine, "tool_call.finished");
        if (finished === undefined) throw new Error("Expected a stored Edit completion");
        expect(finished).toMatchObject({
          sourceId: "claude-code",
          projectId: PROJECT,
          agentId: AGENT,
          sessionId: SESSION,
          occurredAt: at(7000),
          receivedAt: at(7000),
          payload: { toolCallId: toolUseId, phase: "succeeded" },
        });

        h.shiftWallClock(100);
        resumeNoticeLookup.resolve();
        const noticeAck = await within(Promise.resolve(earlyNotice ?? postNotice(h.root)));
        expect(noticeAck.status).toBe(200);
        const notice = eventsOf(h.engine, "request.opened").at(-1);
        if (notice?.type !== "request.opened") throw new Error("Expected a stored Claude notice");
        expect(notice).toMatchObject({
          sourceId: "claude-code",
          projectId: PROJECT,
          sessionId: SESSION,
          agentId: AGENT,
          correlationId: promptId,
          occurredAt: at(noticeMs),
          receivedAt: at(7100),
          payload: { kind: "permission" },
        });
        expect(notice.payload.toolName).toBeUndefined();
        expect(notice.ingestSequence).toBeGreaterThan(finished.ingestSequence);
        expect(await noticeAck.json()).toMatchObject({
          projectId: PROJECT,
          results: [{ status: "accepted", ingestSequence: notice.ingestSequence }],
        });

        h.shiftWallClock(100);
        resumeObserver.resolve();
        const completionAck = await within(Promise.resolve(completion));
        expect(completionAck.status).toBe(200);
        expect(await completionAck.json()).toMatchObject({
          projectId: PROJECT,
          results: [{ status: "accepted", ingestSequence: finished.ingestSequence }],
        });
        const outcomes = resolvedEvents(h.engine);
        expect(outcomes).toMatchObject([
          {
            sourceId: "taskville:bridge",
            projectId: PROJECT,
            sessionId: SESSION,
            agentId: AGENT,
            payload: { requestId: edit.id, resolution: "answered_elsewhere", decision: "allow" },
          },
        ]);
        const beforeAllow = projectState(h.engine);
        expect(beforeAllow.requests[edit.id]).toMatchObject({ state: "answered_elsewhere" });
        expect(beforeAllow.requests[bashId]).toMatchObject({ state: "open", answerable: true });
        expect(h.bridge.lookup(bashId)).toMatchObject({ toolInput: bashInput });
        expect(Object.keys(beforeAllow.commands)).toEqual([]);

        const secret = h.pairing.exchange(h.pairing.issueCode());
        if (secret === null) throw new Error("Expected a paired browser session");
        const allowed = await h.app.request(
          `${BASE}/v1/commands`,
          postJson(
            {
              type: "permission.decide",
              projectId: PROJECT,
              requestId: bashId,
              idempotencyKey: "allow-bash",
              decision: { behavior: "allow" },
            },
            { ...sessionHeaders(secret), Origin: ORIGIN },
          ),
        );
        expect(allowed.status).toBe(200);
        expect(await allowed.json()).toMatchObject({
          command: { requestId: bashId, status: "delivered" },
        });
        expect(await (await within(bashHook)).json()).toEqual(ALLOW_BODY);
        expect(h.bridge.lookup(bashId)).toBeUndefined();
        expect(resolvedEvents(h.engine)).toMatchObject([
          outcomes[0],
          {
            sourceId: "taskville:engine",
            payload: { requestId: bashId, resolution: "answered_here", decision: "allow" },
          },
        ]);
        const events = eventsOf(h.engine);
        expect(events.filter(({ type }) => type.startsWith("command."))).toMatchObject([
          {
            type: "command.requested",
            payload: { requestId: bashId, commandType: "permission.decide" },
          },
          { type: "command.delivered" },
        ]);
        const afterAllow = projectState(h.engine);
        expect(afterAllow.requests[bashId]?.state).toBe("answered_here");
        expect(afterAllow.requests[edit.id]).toEqual(beforeAllow.requests[edit.id]);
        const replayed = replay(PROJECT, events);
        expect(projectStateHash(replayed)).toBe(projectStateHash(afterAllow));
        const open = Object.values(replayed.requests).filter(({ state }) => state === "open");
        if (remainsOpen) {
          expect(open).toMatchObject([{ id: notice.payload.requestId, answerable: false }]);
        } else {
          expect.soft(outcomes[0]?.occurredAt).toBe(at(7000));
          expect(open.map(({ id }) => id)).toEqual([]);
        }
      } finally {
        resumeNoticeLookup.resolve();
        resumeObserver.resolve();
        await within(Promise.allSettled([earlyNotice, completion]));
      }
    },
  );

  describe.each([
    { wait: "a standalone unheld Bash request", folded: false },
    { wait: "a folded unheld Bash request", folded: true },
  ])("completion ordering for $wait", ({ folded }) => {
    it.each([
      { order: "commits before the request opens", openedFirst: false, tickMs: 100 },
      { order: "commits before the request opens at the same time", openedFirst: false, tickMs: 0 },
      { order: "commits after the request opens", openedFirst: true, tickMs: 100 },
      { order: "commits after the request opens at the same time", openedFirst: true, tickMs: 0 },
    ])("uses ingest order when Bash PostToolUse $order", async ({ openedFirst, tickMs }) => {
      const ingested = Promise.withResolvers<void>();
      const resumeRoute = Promise.withResolvers<void>();
      const h = bootProjects(tickMs, () => {
        ingested.resolve();
        return resumeRoute.promise;
      });
      const toolInput = { command: "echo repeated" };
      const heldInput = { command: "echo held" };
      const disconnect = h.connectViewer();
      const pending = h.open(
        heldInput,
        "Bash",
        folded ? {} : { prompt_id: "03dc4896-8835-47f5-a515-94a1ad4c675d" },
      );
      const heldId = await heldRequestId(h.engine);
      disconnect();
      const head = projectState(h.engine).head;
      const openMatching = async () => {
        const response = await within(h.open(toolInput, "Bash"));
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("");
        const opened = eventsOf(h.engine).at(-1);
        if (opened?.type !== "request.opened") throw new Error("Missing Bash request opening");
        expect(opened).toMatchObject({
          sourceId: "taskville:bridge-unheld",
          sessionId: SESSION,
          agentId: AGENT,
          payload: { toolName: "Bash", inputPreview: JSON.stringify(toolInput) },
        });
        expect(opened.payload.requestId).not.toBe(heldId);
        return opened;
      };

      const alreadyOpened = openedFirst ? await openMatching() : undefined;
      const toolUseId = "toolu_bash_ordering";
      const completion = h.complete(h.root, {
        tool_name: "Bash",
        tool_input: toolInput,
        tool_use_id: toolUseId,
        tool_response: { stdout: "repeated\n", stderr: "", interrupted: false },
      });

      let response: Response;
      let opened: Awaited<ReturnType<typeof openMatching>>;
      let beforeObservation: ReturnType<typeof projectState>;
      try {
        // The real source has committed. Keep the route's observer waiting while the
        // permission route records the new request, even when both clocks read T0.
        await within(ingested.promise);
        expect(
          eventsOf(h.engine)
            .slice(head)
            .map(({ type }) => type),
        ).toEqual(openedFirst ? ["request.opened", "tool_call.finished"] : ["tool_call.finished"]);
        opened = alreadyOpened ?? (await openMatching());
        beforeObservation = projectState(h.engine);
      } finally {
        resumeRoute.resolve();
        response = await within(Promise.resolve(completion));
      }

      const requestId = opened.payload.requestId;
      const alias = beforeObservation.bridgeAliases?.[requestId];
      if (folded) {
        expect(beforeObservation.requests[requestId]).toBeUndefined();
        expect(beforeObservation.requests[heldId]?.mergedRequestIds).toEqual([requestId]);
        expect(alias).toMatchObject({ projectId: PROJECT, sessionId: SESSION, agentId: AGENT });
        expect(alias?.closedAt).toBeUndefined();
      } else {
        expect(beforeObservation.requests[requestId]).toMatchObject({
          state: "open",
          answerable: false,
          unheldBridge: true,
        });
        expect(alias).toBeUndefined();
      }

      const atAck = projectState(h.engine);
      const atAckEvents = eventsOf(h.engine);
      const finishedSequence = head + (openedFirst ? 2 : 1);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        projectId: PROJECT,
        results: [{ status: "accepted", ingestSequence: finishedSequence }],
      });
      const finished = atAckEvents[finishedSequence - 1];
      expect(finished).toMatchObject({
        type: "tool_call.finished",
        ingestSequence: finishedSequence,
        agentId: AGENT,
        sessionId: SESSION,
        payload: { toolCallId: toolUseId, phase: "succeeded" },
      });
      expect(opened.ingestSequence).toBe(head + (openedFirst ? 1 : 2));
      if (tickMs === 0) {
        expect(finished).toMatchObject({ occurredAt: T0, receivedAt: T0 });
        expect(opened).toMatchObject({ occurredAt: T0, receivedAt: T0 });
      }
      expect.soft(atAckEvents.slice(head)).toMatchObject(
        openedFirst
          ? [
              opened,
              finished,
              {
                type: "request.resolved",
                ingestSequence: head + 3,
                sourceId: "taskville:bridge",
                payload: { requestId, resolution: "answered_elsewhere", decision: "allow" },
              },
            ]
          : [finished, opened],
      );
      if (folded) {
        const expectedAlias = openedFirst
          ? tickMs === 0
            ? undefined
            : { ...alias, closedAt: finished?.occurredAt }
          : alias;
        expect.soft(atAck.bridgeAliases?.[requestId]).toEqual(expectedAlias);
      } else {
        expect
          .soft(atAck.requests[requestId]?.state)
          .toBe(openedFirst ? "answered_elsewhere" : "open");
      }
      expect(atAck.requests[heldId]).toEqual(beforeObservation.requests[heldId]);
      expect(h.bridge.lookup(requestId)).toBeUndefined();
      expect(h.bridge.lookup(heldId)).toMatchObject({ toolName: "Bash", toolInput: heldInput });
      expect(h.scheduler.pending).toBe(1);
      expect(projectStateHash(replay(PROJECT, atAckEvents))).toBe(projectStateHash(atAck));
      expect(h.bridge.decide(heldId, { behavior: "allow" })).toBe(true);
      expect(await (await within(pending)).json()).toEqual(ALLOW_BODY);
    });
  });

  describe.each([
    { wait: "held", held: true, folded: false },
    { wait: "unheld, folded into the first request", held: false, folded: false },
    { wait: "unheld, folded into a separate hold", held: false, folded: true },
  ])("identical Bash requests with equal timestamps ($wait)", ({ held, folded }) => {
    it.each([
      { order: "resolve only the first across the completion commit", bothBefore: false },
      { order: "stay unresolved when both precede the completion commit", bothBefore: true },
    ])("$order", async ({ bothBefore }) => {
      const ingested = Promise.withResolvers<void>();
      const resumeRoute = Promise.withResolvers<void>();
      const h = bootProjects(0, () => {
        ingested.resolve();
        return resumeRoute.promise;
      });
      const toolInput = { command: "echo repeated" };
      let parentId: string | undefined;
      if (folded) {
        const disconnect = h.connectViewer();
        void h.open({ command: "echo parent" }, "Bash");
        parentId = await heldRequestId(h.engine);
        disconnect();
      } else if (held) {
        h.connectViewer();
      }

      const openMatching = async () => {
        const nextSequence = projectState(h.engine).head + 1;
        const pending = h.open(toolInput, "Bash");
        if (!held) expect(await (await within(pending)).text()).toBe("");
        return eventually(() => {
          const opened = eventsOf(h.engine).at(-1);
          if (opened?.type !== "request.opened" || opened.ingestSequence !== nextSequence) {
            throw new Error("Expected the new Bash request opening");
          }
          return opened;
        });
      };

      const first = await openMatching();
      const alreadyOpened = bothBefore ? await openMatching() : undefined;
      const completion = h.complete(h.root, {
        tool_name: "Bash",
        tool_input: toolInput,
        tool_use_id: "toolu_bash_repeated",
        tool_response: { stdout: "repeated\n", stderr: "", interrupted: false },
      });
      let response: Response;
      let second: typeof first;
      let finishedSequence: number;
      let before: ReturnType<typeof projectState>;
      try {
        await within(ingested.promise);
        const finished = eventsOf(h.engine).at(-1);
        if (finished?.type !== "tool_call.finished") throw new Error("Expected a committed finish");
        finishedSequence = finished.ingestSequence;
        expect(finished.payload).toMatchObject({
          toolCallId: "toolu_bash_repeated",
          phase: "succeeded",
        });
        // Keep the observer paused while recording the second identical request.
        second = alreadyOpened ?? (await openMatching());
        expect([first.occurredAt, finished.occurredAt, second.occurredAt]).toEqual([T0, T0, T0]);
        expect(first.ingestSequence).toBeLessThan(finishedSequence);
        expect(second.ingestSequence < finishedSequence).toBe(bothBefore);
        before = projectState(h.engine);
        const firstId = first.payload.requestId;
        const secondId = second.payload.requestId;
        if (parentId === undefined) {
          expect(before.requests[firstId]).toMatchObject({ state: "open", answerable: held });
        }
        if (held) {
          expect(before.requests[secondId]).toMatchObject({ state: "open", answerable: true });
        } else {
          // Without a separate hold, the second unheld call folds into the first.
          for (const requestId of folded ? [firstId, secondId] : [secondId]) {
            expect(before.bridgeAliases?.[requestId]).toBeDefined();
            expect(before.bridgeAliases?.[requestId]?.closedAt).toBeUndefined();
            expect(before.requests[parentId ?? firstId]?.mergedRequestIds).toContain(requestId);
          }
        }
      } finally {
        resumeRoute.resolve();
        response = await within(Promise.resolve(completion));
      }

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        projectId: PROJECT,
        results: [{ status: "accepted", ingestSequence: finishedSequence }],
      });
      const firstId = first.payload.requestId;
      const secondId = second.payload.requestId;
      expect
        .soft(resolvedEvents(h.engine).map(({ payload }) => payload))
        .toMatchObject(
          bothBefore
            ? []
            : [{ requestId: firstId, resolution: "answered_elsewhere", decision: "allow" }],
        );
      const atAck = projectState(h.engine);
      if (folded) {
        expect
          .soft(atAck.bridgeAliases?.[firstId])
          .toEqual(bothBefore ? before.bridgeAliases?.[firstId] : undefined);
      } else {
        expect
          .soft(atAck.requests[firstId]?.state)
          .toBe(bothBefore ? "open" : "answered_elsewhere");
      }
      if (held) {
        expect(atAck.requests[secondId]?.state).toBe("open");
      } else {
        expect(atAck.bridgeAliases?.[secondId]).toEqual(before.bridgeAliases?.[secondId]);
      }
      expect.soft(h.scheduler.pending).toBe(held ? (bothBefore ? 2 : 1) : folded ? 1 : 0);
    });
  });

  it("closes the alias before acknowledging an accepted SendMessage from a symlinked cwd", async () => {
    const h = bootProjects();
    const { aliasId, heldId, held, pending } = await foldWait(h);
    const response = await h.complete(h.linkedRoot);
    const atAck = projectState(h.engine);
    const outcomesAtAck = resolvedEvents(h.engine);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      projectId: PROJECT,
      results: [{ status: "accepted" }],
    });
    expect(eventsOf(h.engine, "team.message")).toHaveLength(1);
    expect(eventsOf(h.engine, "tool_call.finished")).toEqual([]);
    expect(atAck.requests[heldId]).toEqual(held);
    expect
      .soft(outcomesAtAck)
      .toMatchObject([
        { payload: { requestId: aliasId, resolution: "answered_elsewhere", decision: "allow" } },
      ]);
    expect.soft(atAck.bridgeAliases?.[aliasId]?.closedAt).toBeDefined();

    const sameInput = h.open();
    const nextId = await eventually(() => {
      const next = answerableOpen(h.engine).find(({ id }) => id !== heldId);
      expect(next).toBeDefined();
      return next?.id ?? "";
    });
    expect(h.bridge.lookup(nextId)).toMatchObject({ toolInput: message });
    const repeated = await h.complete(h.root);
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ results: [{ status: "accepted" }] });
    expect(resolvedEvents(h.engine)).toEqual(outcomesAtAck);
    expect(h.bridge.lookup(heldId)).toMatchObject({ toolInput: siblingInput });
    expect(h.bridge.decide(nextId, { behavior: "allow" })).toBe(true);
    expect(h.bridge.decide(heldId, { behavior: "allow" })).toBe(true);
    expect(await (await sameInput).json()).toEqual(ALLOW_BODY);
    expect(await (await pending).json()).toEqual(ALLOW_BODY);
  });

  it("keeps alias tracking after another project's completion for a later matching SendMessage", async () => {
    const h = bootProjects();
    const { aliasId, heldId, held, pending } = await foldWait(h);
    const before = projectState(h.engine);
    const other = await h.complete(h.otherRoot, { tool_use_id: "toolu_other_project" });
    expect(other.status).toBe(200);
    expect(await other.json()).toMatchObject({
      projectId: otherProject,
      results: [{ status: "accepted" }, { status: "accepted" }],
    });
    expect(
      [...h.engine.storage.events(otherProject)].find(({ type }) => type === "tool_call.finished"),
    ).toMatchObject({
      sessionId: SESSION,
      agentId: AGENT,
      payload: { toolCallId: "toolu_other_project" },
    });
    expect(projectState(h.engine)).toEqual(before);
    expect(resolvedEvents(h.engine)).toEqual([]);

    const matching = await h.complete(h.root);
    expect(matching.status).toBe(200);
    expect(await matching.json()).toMatchObject({
      projectId: PROJECT,
      results: [{ status: "accepted" }],
    });
    const after = projectState(h.engine);
    expect
      .soft(resolvedEvents(h.engine))
      .toMatchObject([
        { payload: { requestId: aliasId, resolution: "answered_elsewhere", decision: "allow" } },
      ]);
    expect.soft(after.bridgeAliases?.[aliasId]?.closedAt).toBeDefined();
    expect(after.requests[heldId]).toEqual(held);
    expect(h.bridge.lookup(heldId)).toMatchObject({ toolInput: siblingInput });
    expect(h.bridge.decide(heldId, { behavior: "allow" })).toBe(true);
    expect(await (await pending).json()).toEqual(ALLOW_BODY);
  });

  it.each([
    { scenario: "an unrelated third Bash input", file: "unrelated.txt" },
    { scenario: "the second Bash input", file: "second.txt" },
  ])("keeps two unheld Bash waits after a failure for $scenario", async ({ file }) => {
    const h = bootProjects();
    const heldInput = { command: "echo held" };
    const secondInput = { command: "cat second.txt" };
    for (const toolInput of [{ command: "echo first wait" }, secondInput]) {
      const response = await h.open(toolInput, "Bash");
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("");
    }
    const [first, second] = eventsOf(h.engine).filter((event) => event.type === "request.opened");
    if (first === undefined || second === undefined) throw new Error("Expected two unheld waits");
    const firstId = first.payload.requestId;
    const secondId = second.payload.requestId;

    h.connectViewer();
    const pending = h.open(heldInput, "Bash", {
      prompt_id: "03dc4896-8835-47f5-a515-94a1ad4c675d",
    });
    const heldId = await heldRequestId(h.engine);
    const requestId = "ordinary-telemetry";
    const telemetry = h.engine.pipeline.ingest([
      input("ordinary-telemetry", {
        type: "request.opened",
        agentId: AGENT,
        sessionId: SESSION,
        payload: { requestId, kind: "permission" },
      }),
    ]);
    expect(telemetry.results).toMatchObject([{ status: "accepted" }]);

    const before = projectState(h.engine);
    for (const id of [firstId, secondId]) {
      expect(before.requests[id]).toMatchObject({
        state: "open",
        answerable: false,
        mergedRequestIds: [],
      });
    }
    expect(before.requests[heldId]).toMatchObject({ state: "open", answerable: true });
    expect(before.requests[requestId]).toMatchObject({ state: "open", answerable: false });
    const failure = {
      hook_event_name: "PostToolUseFailure",
      tool_name: "Bash",
      tool_input: { command: `cat ${file}` },
      tool_response: undefined,
      tool_use_id: "toolu_failed_bash",
      error: `Exit code 1\ncat: ${file}: No such file or directory`,
      is_interrupt: false,
    };

    const other = await h.complete(h.otherRoot, {
      ...failure,
      tool_input: secondInput,
      tool_use_id: "toolu_failed_other_project",
      error: "Exit code 1\ncat: second.txt: No such file or directory",
    });
    expect(other.status).toBe(200);
    expect(await other.json()).toMatchObject({
      projectId: otherProject,
      results: [{ status: "accepted" }],
    });
    expect(projectState(h.engine)).toEqual(before);

    const failed = await h.complete(h.root, failure);
    expect(failed.status).toBe(200);
    expect(await failed.json()).toMatchObject({
      projectId: PROJECT,
      results: [{ status: "accepted" }],
    });
    expect(eventsOf(h.engine, "tool_call.finished")).toMatchObject([
      {
        sessionId: SESSION,
        agentId: AGENT,
        payload: { toolCallId: "toolu_failed_bash", phase: "failed" },
      },
    ]);
    const after = projectState(h.engine);
    expect(after.requests[requestId]?.state).toBe("answered_elsewhere");
    expect.soft(after.requests[firstId]).toEqual(before.requests[firstId]);
    expect.soft(after.requests[secondId]).toEqual(before.requests[secondId]);
    expect(after.requests[heldId]).toEqual(before.requests[heldId]);
    expect(resolvedEvents(h.engine)).toEqual([]);
    expect(h.bridge.lookup(heldId)).toMatchObject({ toolInput: heldInput });
    expect(h.scheduler.pending).toBe(1);
    expect(projectStateHash(replay(PROJECT, eventsOf(h.engine)))).toBe(projectStateHash(after));

    const restarted = h.restart();
    expect(await (await within(pending)).text()).toBe("");
    expect
      .soft(restarted.expired.map((expired) => expired.requestId).sort())
      .toEqual([firstId, secondId, heldId].sort());
    expect(resolvedEvents(restarted)).toEqual([]);
    const restartedEvents = eventsOf(restarted);
    expect(projectStateHash(replay(PROJECT, restartedEvents))).toBe(
      projectStateHash(projectState(restarted)),
    );
    const restartedAgain = h.restart();
    expect(restartedAgain.expired).toEqual([]);
    expect(eventsOf(restartedAgain)).toEqual(restartedEvents);
  });

  it("recovers a folded wait after a transient terminal resolution write failure", async () => {
    const h = bootProjects();
    const { aliasId, heldId, held, pending } = await foldWait(h);
    const completion = { tool_use_id: "toolu_retry_message" };
    const retryId = "00000000-0000-4000-8000-000000000020";
    const restore = failAppend(h.engine.storage, "request.resolved");
    try {
      const first = await h.complete(h.root, completion);
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({
        projectId: PROJECT,
        results: [{ status: "accepted" }, { status: "accepted" }],
      });
      const firstOutcomes = resolvedEvents(h.engine);
      expect(firstOutcomes.length).toBeLessThanOrEqual(1);
      const atFirstAck = projectState(h.engine);
      expect(atFirstAck.requests[heldId]).toEqual(held);

      const retry = await h.complete(h.root, completion, retryId);
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({
        projectId: PROJECT,
        results: [{ status: "accepted" }, { status: "accepted" }],
      });

      const outcomes = resolvedEvents(h.engine);
      expect
        .soft(
          outcomes,
          `first 2xx had ${firstOutcomes.length} outcomes and alias closedAt=${atFirstAck.bridgeAliases?.[aliasId]?.closedAt}`,
        )
        .toMatchObject([
          {
            sourceId: "taskville:bridge",
            sessionId: SESSION,
            agentId: AGENT,
            payload: { requestId: aliasId, resolution: "answered_elsewhere", decision: "allow" },
          },
        ]);
      expect.soft(projectState(h.engine).bridgeAliases?.[aliasId]?.closedAt).toBeDefined();

      const duplicate = await h.complete(h.root, completion, retryId);
      expect(duplicate.status).toBe(200);
      expect(await duplicate.json()).toMatchObject({
        results: [{ status: "duplicate" }, { status: "duplicate" }],
      });
      expect(resolvedEvents(h.engine)).toEqual(outcomes);
      expect(projectState(h.engine).requests[heldId]).toEqual(held);
      expect(h.bridge.lookup(heldId)).toMatchObject({ toolInput: siblingInput });
      expect(h.scheduler.pending).toBe(1);
      expect(projectStateHash(replay(PROJECT, eventsOf(h.engine)))).toBe(
        projectStateHash(projectState(h.engine)),
      );
    } finally {
      restore();
    }

    const restarted = h.restart();
    expect(await (await within(pending)).text()).toBe("");
    expect.soft(restarted.expired).toEqual([{ projectId: PROJECT, requestId: heldId }]);
  });

  it.each([
    { wait: "folded", delivery: "same UUID", folded: true, freshId: false },
    { wait: "standalone unheld", delivery: "same UUID", folded: false, freshId: false },
    { wait: "standalone unheld", delivery: "fresh UUID", folded: false, freshId: true },
  ])(
    "recovers a $wait wait after a terminal write failure with $delivery",
    async ({ folded, freshId }) => {
      const h = bootProjects();
      const wait = folded ? await foldWait(h) : await openStandaloneWait(h);
      const requestId = "aliasId" in wait ? wait.aliasId : wait.requestId;
      const { heldId, held, pending } = wait;
      const completion = { tool_use_id: "toolu_retry_message" };
      const rawId = "00000000-0000-4000-8000-000000000040";
      // The fresh-ID case keeps storage unavailable for the first observation, including retries.
      const restore = failAppend(h.engine.storage, "request.resolved", {
        times: freshId ? Number.POSITIVE_INFINITY : 1,
      });
      try {
        const first = await h.complete(h.root, completion, rawId);
        expect(first.status).toBe(200);
        expect(await first.json()).toMatchObject({
          projectId: PROJECT,
          results: [{ status: "accepted" }, { status: "accepted" }],
        });
      } finally {
        restore();
      }

      const expectedOutcome = [
        {
          sourceId: "taskville:bridge",
          sessionId: SESSION,
          agentId: AGENT,
          payload: { requestId, resolution: "answered_elsewhere", decision: "allow" },
        },
      ];
      // Only the accepted observation may supply the outcome, even when the hook is redelivered.
      expect.soft(resolvedEvents(h.engine)).toMatchObject(freshId ? [] : expectedOutcome);
      const beforeDuplicate = eventsOf(h.engine);
      const duplicate = await h.complete(h.root, completion, rawId);
      expect(duplicate.status).toBe(200);
      expect(await duplicate.json()).toMatchObject({
        results: [{ status: "duplicate" }, { status: "duplicate" }],
      });
      expect(eventsOf(h.engine)).toEqual(beforeDuplicate);

      if (freshId) {
        const retry = await h.complete(h.root, completion);
        expect(retry.status).toBe(200);
        expect(await retry.json()).toMatchObject({
          projectId: PROJECT,
          results: [{ status: "accepted" }, { status: "accepted" }],
        });
        expect.soft(resolvedEvents(h.engine)).toMatchObject(expectedOutcome);
      }

      const after = projectState(h.engine);
      if (folded) {
        expect.soft(after.bridgeAliases?.[requestId]?.closedAt).toBeDefined();
      } else {
        expect.soft(after.requests[requestId]?.state).toBe("answered_elsewhere");
      }
      expect(after.requests[heldId]).toEqual(held);
      expect(h.bridge.lookup(heldId)).toMatchObject({ toolInput: siblingInput });
      expect(h.scheduler.pending).toBe(1);
      expect(projectStateHash(replay(PROJECT, eventsOf(h.engine)))).toBe(projectStateHash(after));

      const restarted = h.restart();
      expect(await (await within(pending)).text()).toBe("");
      expect.soft(restarted.expired).toEqual([{ projectId: PROJECT, requestId: heldId }]);
    },
  );

  it("keeps a folded wait when a partial PostToolUse has a conflicting completion", async () => {
    const h = bootProjects();
    const rawId = "00000000-0000-4000-8000-000000000030";
    // A historical core-only result left this source key without a crew message.
    const earlier = mapCoreHook(
      postToolUseHook({
        cwd: h.root,
        tool_name: "SendMessage",
        tool_input: siblingInput,
        tool_response: { success: true },
        tool_use_id: "toolu_historical_message",
      }),
      { projectId: PROJECT, sourceEventId: rawId, receivedAt: T0, late: false },
    );
    expect(h.engine.pipeline.ingest(earlier.events).results).toMatchObject([
      { status: "accepted" },
    ]);
    expect(eventsOf(h.engine, "team.message")).toEqual([]);
    const { aliasId, heldId, held, pending } = await foldWait(h);
    const alias = projectState(h.engine).bridgeAliases?.[aliasId];
    expect(alias).toBeDefined();
    expect(alias?.closedAt).toBeUndefined();

    const conflicting = await h.complete(h.root, { tool_use_id: "toolu_matching_message" }, rawId);
    expect(conflicting.status).toBe(200);
    expect(await conflicting.json()).toMatchObject({
      projectId: PROJECT,
      results: [{ status: "conflict" }, { status: "accepted" }],
    });
    expect(eventsOf(h.engine, "tool_call.finished")).toMatchObject([
      { payload: { toolCallId: "toolu_historical_message", phase: "succeeded" } },
    ]);
    expect(eventsOf(h.engine, "team.message")).toHaveLength(1);
    expect.soft(resolvedEvents(h.engine)).toEqual([]);
    const after = projectState(h.engine);
    expect.soft(after.bridgeAliases?.[aliasId]).toEqual(alias);
    expect(after.requests[heldId]).toEqual(held);
    expect(h.bridge.lookup(heldId)).toMatchObject({ toolInput: siblingInput });
    expect(h.scheduler.pending).toBe(1);
    expect(projectStateHash(replay(PROJECT, eventsOf(h.engine)))).toBe(projectStateHash(after));

    expect(h.bridge.decide(heldId, { behavior: "allow" })).toBe(true);
    expect(await (await pending).json()).toEqual(ALLOW_BODY);
  });

  it.each([
    {
      wait: "an unrelated unheld Bash",
      tool: "Bash",
      toolInput: { command: "echo sibling" },
      matches: true,
    },
    {
      wait: "an unrelated unheld SendMessage",
      tool: "SendMessage",
      toolInput: { ...message, message: "unheld sibling message" },
      matches: true,
    },
    {
      wait: "a second matching folded SendMessage",
      tool: "SendMessage",
      toolInput: message,
      matches: false,
    },
  ])("correlates a valid-ID SendMessage alongside $wait", async ({ tool, toolInput, matches }) => {
    const h = bootProjects();
    for (const response of [await h.open(), await h.open(toolInput, tool)]) {
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("");
    }
    const [first, second] = eventsOf(h.engine).filter((event) => event.type === "request.opened");
    if (first === undefined || second === undefined) throw new Error("Expected two unheld waits");
    const aliasId = first.payload.requestId;
    const otherId = second.payload.requestId;

    h.connectViewer();
    const pending = h.open(siblingInput);
    const heldId = await heldRequestId(h.engine);
    const before = projectState(h.engine);
    const alias = before.bridgeAliases?.[aliasId];
    expect(alias).toBeDefined();
    expect(alias?.closedAt).toBeUndefined();
    if (matches) {
      expect(before.requests[otherId]).toMatchObject({ state: "open", answerable: false });
    } else {
      expect(before.bridgeAliases?.[otherId]).toBeDefined();
      expect(before.bridgeAliases?.[otherId]?.closedAt).toBeUndefined();
    }

    const response = await h.complete(h.root, { tool_use_id: "toolu_sibling_waits" });
    const atAck = projectState(h.engine);
    const outcomesAtAck = resolvedEvents(h.engine);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      projectId: PROJECT,
      results: [{ status: "accepted" }, { status: "accepted" }],
    });
    expect(eventsOf(h.engine, "tool_call.finished")).toMatchObject([
      { sessionId: SESSION, agentId: AGENT, payload: { toolCallId: "toolu_sibling_waits" } },
    ]);
    expect(eventsOf(h.engine, "team.message")).toMatchObject([
      { sessionId: SESSION, agentId: AGENT, payload: { to: "teammate" } },
    ]);
    if (matches) {
      expect.soft(outcomesAtAck).toMatchObject([
        {
          projectId: PROJECT,
          sourceId: "taskville:bridge",
          sessionId: SESSION,
          agentId: AGENT,
          payload: { requestId: aliasId, resolution: "answered_elsewhere", decision: "allow" },
        },
      ]);
      expect.soft(atAck.bridgeAliases?.[aliasId]?.closedAt).toBeDefined();
    } else {
      expect.soft(atAck.bridgeAliases?.[aliasId]).toEqual(alias);
      expect.soft(outcomesAtAck).toEqual([]);
    }
    if (matches) {
      expect.soft(atAck.requests[otherId]).toEqual(before.requests[otherId]);
    } else {
      expect.soft(atAck.bridgeAliases?.[otherId]).toEqual(before.bridgeAliases?.[otherId]);
    }
    expect(atAck.requests[heldId]).toEqual(before.requests[heldId]);
    expect(h.bridge.lookup(heldId)).toMatchObject({ toolInput: siblingInput });
    expect(projectStateHash(replay(PROJECT, eventsOf(h.engine)))).toBe(projectStateHash(atAck));
    expect(h.bridge.decide(heldId, { behavior: "allow" })).toBe(true);
    expect(await (await pending).json()).toEqual(ALLOW_BODY);
  });

  it.each([
    { input: "unrelated", toolInput: siblingInput, matches: false },
    { input: "uniquely matching", toolInput: message, matches: true },
  ])(
    "correlates a valid-ID completion for a standalone unheld wait ($input)",
    async ({ toolInput, matches }) => {
      const h = bootProjects();
      const opened = await h.open();
      expect(opened.status).toBe(200);
      expect(await opened.text()).toBe("");
      const requests = requestsOf(h.engine);
      expect(requests).toHaveLength(1);
      const [request] = requests;
      expect(request).toMatchObject({ state: "open", answerable: false, unheldBridge: true });
      if (request === undefined) throw new Error("Expected a standalone unheld wait");

      const toolUseId = "toolu_standalone_wait";
      const response = await h.complete(h.root, { tool_use_id: toolUseId, tool_input: toolInput });
      const atAck = projectState(h.engine);
      const atAckEvents = eventsOf(h.engine);
      const outcomesAtAck = resolvedEvents(h.engine);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        projectId: PROJECT,
        results: [{ status: "accepted" }, { status: "accepted" }],
      });
      expect(eventsOf(h.engine, "team.message")).toMatchObject([
        { sessionId: SESSION, agentId: AGENT, payload: { to: "teammate" } },
      ]);
      expect(eventsOf(h.engine, "tool_call.finished")).toMatchObject([
        { sessionId: SESSION, agentId: AGENT, payload: { toolCallId: toolUseId } },
      ]);
      if (matches) {
        expect(outcomesAtAck).toMatchObject([
          {
            projectId: PROJECT,
            sourceId: "taskville:bridge",
            sessionId: SESSION,
            agentId: AGENT,
            payload: { requestId: request.id, resolution: "answered_elsewhere", decision: "allow" },
          },
        ]);
        expect(atAck.requests[request.id]).toMatchObject({ state: "answered_elsewhere" });
      } else {
        expect(outcomesAtAck).toEqual([]);
        expect(atAck.requests[request.id]).toEqual(request);
      }
      expect(projectStateHash(replay(PROJECT, atAckEvents))).toBe(projectStateHash(atAck));
    },
  );

  it.each([
    {
      scenario: "after the wall clock moves back",
      tickMs: 100,
      shiftMs: -3_600_000,
      openedAt: "2026-10-30T12:00:00.100Z",
      observedAt: "2026-10-30T11:00:00.300Z",
    },
    {
      scenario: "at the same instant as opening",
      tickMs: 0,
      shiftMs: 0,
      openedAt: T0,
      observedAt: T0,
    },
  ])("retires a matched alias before HTTP acknowledgment $scenario", async (clock) => {
    const h = bootProjects(clock.tickMs);
    const { aliasId, heldId, held, pending } = await foldWait(h);
    expect(projectState(h.engine).bridgeAliases?.[aliasId]?.openedAt).toBe(clock.openedAt);
    h.shiftWallClock(clock.shiftMs);

    const response = await h.complete(h.root);
    const atAck = projectState(h.engine);
    const outcomesAtAck = resolvedEvents(h.engine);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      projectId: PROJECT,
      results: [{ status: "accepted" }],
    });
    const [sent] = eventsOf(h.engine, "team.message");
    expect(sent?.occurredAt).toBe(clock.observedAt);
    expect(eventsOf(h.engine, "tool_call.finished")).toEqual([]);
    expect(outcomesAtAck).toMatchObject([
      {
        sourceId: "taskville:bridge",
        occurredAt: clock.observedAt,
        sessionId: SESSION,
        agentId: AGENT,
        payload: { requestId: aliasId, resolution: "answered_elsewhere", decision: "allow" },
      },
    ]);
    expect.soft(atAck.bridgeAliases?.[aliasId]).toBeUndefined();
    expect.soft(atAck.closedBridgeAliases ?? []).toEqual([]);
    expect(atAck.requests[heldId]).toEqual(held);
    expect(h.bridge.lookup(heldId)).toMatchObject({ toolInput: siblingInput });
    const atAckEvents = eventsOf(h.engine);
    expect(projectStateHash(replay(PROJECT, atAckEvents))).toBe(projectStateHash(atAck));

    const restarted = h.restart();
    expect(await (await within(pending)).text()).toBe("");
    expect.soft(restarted.expired).toEqual([{ projectId: PROJECT, requestId: heldId }]);
    expect(projectState(restarted).requests[heldId]).toMatchObject({
      state: "open",
      answerable: false,
    });
    const restartedEvents = eventsOf(restarted);
    expect(restartedEvents.slice(0, atAckEvents.length)).toEqual(atAckEvents);
    expect
      .soft(restartedEvents.slice(atAckEvents.length))
      .toMatchObject([
        { type: "request.expired", payload: { requestId: heldId, stillWaits: "possibly" } },
      ]);
    expect(projectStateHash(replay(PROJECT, restartedEvents))).toBe(
      projectStateHash(projectState(restarted)),
    );

    const restartedAgain = h.restart();
    expect(restartedAgain.expired).toEqual([]);
    expect(eventsOf(restartedAgain)).toEqual(restartedEvents);
  });

  it.each([
    { scope: "another project", sameProject: false, matches: false },
    { scope: "a different agent", sameProject: true, agent: "another-agent", matches: false },
    { scope: "the same project and agent", sameProject: true, matches: true },
  ] as const)(
    "applies a valid-ID completion to an actual hold only in scope ($scope)",
    async ({ sameProject, agent, matches }) => {
      const h = bootProjects();
      h.connectViewer();
      const pending = h.open();
      const heldId = await heldRequestId(h.engine);
      const before = projectState(h.engine).requests[heldId];
      const response = await h.complete(sameProject ? h.root : h.otherRoot, {
        tool_use_id: "toolu_scoped_completion",
        agent_id: agent,
      });
      expect(response.status).toBe(200);
      const projectId = sameProject ? PROJECT : otherProject;
      const accepted = { status: "accepted" };
      expect(await response.json()).toMatchObject({
        projectId,
        results: agent === undefined ? [accepted, accepted] : [accepted],
      });
      expect(
        [...h.engine.storage.events(projectId)].find(({ type }) => type === "tool_call.finished"),
      ).toMatchObject({ sessionId: SESSION, payload: { toolCallId: "toolu_scoped_completion" } });
      if (matches) {
        expect(resolvedEvents(h.engine)).toMatchObject([
          { payload: { requestId: heldId, resolution: "answered_elsewhere", decision: "allow" } },
        ]);
        expect(projectState(h.engine).requests[heldId]?.state).toBe("answered_elsewhere");
        expect(h.bridge.lookup(heldId)).toBeUndefined();
        expect(h.scheduler.pending).toBe(0);
        expect(await (await within(pending)).text()).toBe("");
      } else {
        expect.soft(resolvedEvents(h.engine)).toEqual([]);
        expect.soft(projectState(h.engine).requests[heldId]).toEqual(before);
        expect.soft(h.bridge.lookup(heldId)).toMatchObject({ toolInput: message });
        expect.soft(h.scheduler.pending).toBe(1);
        expect(h.bridge.decide(heldId, { behavior: "allow" })).toBe(true);
        expect(await (await pending).json()).toEqual(ALLOW_BODY);
      }
    },
  );
});

// 1000 requests, each written to the database before the next: 6 s on Linux, and up to 50 s on
// GitHub's Windows machine and Intel Macs beside the rest of the suite. The two that are held
// meanwhile are held as long: the usual 90 s can run out there.
const LIMIT = 150_000;

describe("forgetting a tracked request (roborev 5763)", { timeout: LIMIT }, () => {
  it("does not let eviction hide a duplicate: a PostToolUse in that session closes nothing", async () => {
    harness = bootBridge(dbPath(), { holdWindowMs: LIMIT });
    const { engine, bridge, connectViewer } = harness;
    const disconnect = connectViewer();

    // Two held requests with identical correlation fields: ambiguous for any PostToolUse.
    const one = bridge.handle(permissionHook(), new AbortController().signal);
    await heldRequestId(engine);
    const two = bridge.handle(permissionHook(), new AbortController().signal);
    await eventually(() => expect(answerableOpen(engine)).toHaveLength(2));
    const heldIds = answerableOpen(engine).map((r) => r.id);

    // Enough other requests that the bridge forgets the oldest of the pair. No viewer is
    // connected, so they are recorded but not held and return at once.
    disconnect();
    for (let i = 0; i < MAX_TRACKED_REQUESTS - 1; i++) {
      const res = await bridge.handle(
        permissionHook({ tool_input: { command: `echo ${i}` } }),
        new AbortController().signal,
      );
      expect(res?.status).toBe(200);
    }

    bridge.observeHook(postToolUseHook());
    await sleep(30);

    // One tracked request is left with that key, but it was one of two: no guess.
    expect(resolvedEvents(engine)).toEqual([]);
    expect(
      answerableOpen(engine)
        .map((r) => r.id)
        .sort(),
    ).toEqual([...heldIds].sort());
    for (const id of heldIds) expect(bridge.lookup(id)).toBeDefined();

    bridge.close();
    await Promise.all([one, two]);
  });
});

describe("a hook connection that closes late (roborev 5774, 5775)", () => {
  /** A controllable monotonic clock and wall clock, both injected into the bridge. */
  function clocks() {
    const state = { mono: 5_000, wall: Date.parse(T0) };
    return {
      state,
      options: {
        monotonicNowMs: () => state.mono,
        now: () => new Date(state.wall),
      },
    };
  }

  /** Opens a held request straight on the bridge, with an abort the test controls. */
  async function holdRequest(h: BridgeHarness) {
    h.connectViewer();
    const abort = new AbortController();
    const pending = h.bridge.handle(permissionHook(), abort.signal);
    const requestId = await heldRequestId(h.engine);
    return { abort, pending, requestId };
  }

  it("records a terminal deny when the close comes while still inside the hold window", async () => {
    const c = clocks();
    harness = bootBridge(dbPath(), c.options);
    const { engine } = harness;
    const { abort, pending, requestId } = await holdRequest(harness);

    c.state.mono += HOLD_MS - 1;
    abort.abort();

    const res = await pending;
    expect(res?.status).toBe(200);
    expect(await res?.text()).toBe("");
    const [resolved] = await eventually(() => {
      const events = resolvedEvents(engine);
      expect(events).toHaveLength(1);
      return events;
    });
    expect(resolved?.payload).toMatchObject({
      requestId,
      resolution: "answered_elsewhere",
      decision: "deny",
    });
  });

  it("records nothing when the close comes after the hold window although the timer has not fired", async () => {
    const c = clocks();
    harness = bootBridge(dbPath(), c.options);
    const { engine, bridge, scheduler } = harness;
    const { abort, pending, requestId } = await holdRequest(harness);

    // The window has run out on the clock, but a stalled event loop has not run the timer yet.
    c.state.mono += HOLD_MS;
    abort.abort();

    const res = await pending;
    expect(res?.status).toBe(200);
    expect(await res?.text()).toBe("");
    await sleep(30);
    expect(resolvedEvents(engine)).toEqual([]);
    // Left open for the next engine start to expire; nothing can answer it now.
    expect(projectState(engine).requests[requestId]?.state).toBe("open");
    expect(scheduler.pending).toBe(0);
    expect(bridge.lookup(requestId)).toBeUndefined();
    expect(bridge.decide(requestId, { behavior: "allow" })).toBe(false);
  });

  it("records nothing for a close after the timer already released the hold", async () => {
    const c = clocks();
    harness = bootBridge(dbPath(), c.options);
    const { engine, scheduler } = harness;
    const { abort, pending, requestId } = await holdRequest(harness);

    c.state.mono += HOLD_MS;
    scheduler.advance(HOLD_MS);
    expect((await pending)?.status).toBe(200);
    abort.abort();
    await sleep(30);

    expect(resolvedEvents(engine)).toEqual([]);
    expect(projectState(engine).requests[requestId]?.state).toBe("open");
  });

  it("times the hold on a monotonic clock: a wall-clock jump forward does not turn a deny into a timeout", async () => {
    const c = clocks();
    harness = bootBridge(dbPath(), c.options);
    const { engine } = harness;
    const { abort, pending, requestId } = await holdRequest(harness);

    // An hour passes on the wall clock (clock step, resume from sleep); the monotonic clock does not.
    c.state.wall += 3_600_000;
    c.state.mono += 1_000;
    abort.abort();
    await pending;

    const [resolved] = await eventually(() => {
      const events = resolvedEvents(engine);
      expect(events).toHaveLength(1);
      return events;
    });
    expect(resolved?.payload).toMatchObject({ requestId, decision: "deny" });
  });

  it("times the hold on a monotonic clock: a wall-clock jump back does not extend the hold", async () => {
    const c = clocks();
    harness = bootBridge(dbPath(), c.options);
    const { engine } = harness;
    const { abort, pending } = await holdRequest(harness);

    c.state.wall -= 3_600_000;
    c.state.mono += HOLD_MS + 1_000;
    abort.abort();
    await pending;
    await sleep(30);

    expect(resolvedEvents(engine)).toEqual([]);
  });
});
