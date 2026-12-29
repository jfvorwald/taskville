import { projectStateHash, replay } from "@taskville/domain/reducer";
import { afterEach, describe, expect, it } from "vitest";
import {
  commitEngineEvent,
  MAX_LOSSY_SESSIONS,
  MAX_TRACKED_REQUESTS,
} from "../../src/bridge/index.ts";
import { createProject } from "../../src/projects/index.ts";
import {
  ClaudeCodeSource,
  type HookIngested,
  mapClaudeCodeHook,
} from "../../src/sources/claude-code/index.ts";
import { CodexSource } from "../../src/sources/codex/index.ts";
import {
  CHILD,
  CODEX_AGENT,
  CODEX_HOLD_MS,
  CODEX_SESSION,
  codexPermissionHook,
  OTHER_TURN,
  postCodexPermission,
  registerCodexAgent,
  TURN,
} from "./codex-helpers.ts";
import {
  AGENT,
  type BridgeHarness,
  bootBridge,
  bootFailingBridge,
  CWD,
  eventsOf,
  eventually,
  HOLD_MS,
  heldRequestId,
  manualSignal,
  PROJECT,
  permissionHook,
  postPermission,
  postToolUseHook,
  projectState,
  SESSION,
  T0,
  useDbPath,
} from "./helpers.ts";

// M11.21 (#590): once the bridge has taken a held response away, a later turn boundary from the
// same project, session and agent closes the request, which the terminal answered unseen.

const dbPath = useDbPath();
let harness: BridgeHarness | undefined;
afterEach(() => {
  harness?.bridge.close();
  harness?.engine.close();
  harness = undefined;
});

let hooks = 0;
const hookId = (): string => `00000000-0000-4000-8000-${String(++hooks).padStart(12, "0")}`;

const hookFor =
  (sessionId: string) =>
  (name: string, overrides: Record<string, unknown> = {}) => ({
    session_id: sessionId,
    turn_id: TURN,
    cwd: CWD,
    hook_event_name: name,
    ...overrides,
  });
const claudeHook = hookFor(SESSION);
const codexHook = hookFor(CODEX_SESSION);

type Source = ClaudeCodeSource | CodexSource;

/** The telemetry sources, reporting to the bridge as `serve` composes them. */
const claudeSource = (h: BridgeHarness, now?: () => Date): ClaudeCodeSource =>
  new ClaudeCodeSource({
    pipeline: h.engine.pipeline,
    storage: h.engine.storage,
    mapper: mapClaudeCodeHook,
    ...(now === undefined ? {} : { now }),
    onReceipt: () => h.bridge.hookReceived(),
  });
const codexSource = (h: BridgeHarness, now?: () => Date): CodexSource =>
  new CodexSource({
    pipeline: h.engine.pipeline,
    storage: h.engine.storage,
    ...(now === undefined ? {} : { now }),
    onReceipt: () => h.bridge.hookReceived(),
  });

const send = (source: Source, payload: Record<string, unknown>, sourceEventId = hookId()) =>
  source.ingestHook({ sourceEventId, payload });

const runtimes = [
  {
    name: "Claude Code",
    agentId: AGENT,
    holdMs: HOLD_MS,
    configured: { holdWindowMs: 1_000 },
    source: claudeSource,
    hook: claudeHook,
    failedTurn: "StopFailure",
    post: (h: BridgeHarness, overrides?: Record<string, unknown>) =>
      postPermission(h.app, permissionHook(overrides)),
  },
  {
    name: "Codex",
    agentId: CODEX_AGENT,
    holdMs: CODEX_HOLD_MS,
    configured: { codexHoldWindowMs: 1_000 },
    source: codexSource,
    hook: codexHook,
    failedTurn: "Interrupt",
    post: (h: BridgeHarness, overrides?: Record<string, unknown>) =>
      postCodexPermission(h.app, codexPermissionHook(overrides)),
  },
] as const;
type Runtime = (typeof runtimes)[number];
const claude = runtimes[0];

function boot(options: Parameters<typeof bootBridge>[1] = {}): BridgeHarness {
  harness = bootBridge(dbPath(), options);
  registerCodexAgent(harness.engine);
  return harness;
}

const resolutions = (h: BridgeHarness, requestId: string) =>
  eventsOf(h.engine, "request.resolved").filter(
    (event) => (event.payload as { requestId: string }).requestId === requestId,
  );
const stateOf = (h: BridgeHarness, requestId: string) =>
  projectState(h.engine).requests[requestId]?.state;
const openedIds = (h: BridgeHarness): string[] =>
  eventsOf(h.engine, "request.opened").map(
    (event) => (event.payload as { requestId: string }).requestId,
  );
const view = (h: BridgeHarness, requestId: string) => ({
  open: stateOf(h, requestId) === "open",
  decision: (resolutions(h, requestId)[0]?.payload as { decision?: string } | undefined)?.decision,
});

/** Waits until `count` hook responses are held. */
const holding = (h: BridgeHarness, count: number) =>
  eventually(() => expect(h.bridge.stats().held).toBe(count));

/** A held request whose window has run out: released, and still open. */
async function released(
  h: BridgeHarness,
  runtime: Runtime = claude,
  overrides?: Record<string, unknown>,
): Promise<string> {
  const leave = h.connectViewer();
  const pending = runtime.post(h, overrides);
  await holding(h, 1);
  const requestId = openedIds(h).at(-1) as string;
  h.scheduler.advance(runtime.holdMs);
  await pending;
  leave();
  expect(stateOf(h, requestId)).toBe("open");
  return requestId;
}

/** The request is closed once, by the bridge, as answered elsewhere and with no decision. */
function expectCleared(h: BridgeHarness, requestId: string, agentId: string = AGENT): void {
  expect(stateOf(h, requestId)).toBe("answered_elsewhere");
  expect(resolutions(h, requestId)).toMatchObject([
    {
      sourceId: "taskville:bridge",
      sourceEventId: `request.resolved:${requestId}`,
      agentId,
      payload: { requestId, resolution: "answered_elsewhere" },
    },
  ]);
  expect(resolutions(h, requestId)[0]?.payload).not.toHaveProperty("decision");
}

function expectStillOpen(h: BridgeHarness, requestId: string): void {
  expect(stateOf(h, requestId)).toBe("open");
  expect(resolutions(h, requestId)).toEqual([]);
}

describe("a released hold and the turn boundary after it", () => {
  it("stays open after the timeout and closes on a later Stop, with no decision", async () => {
    const h = boot();
    h.connectViewer();
    const source = claudeSource(h);
    const pending = postPermission(h.app, permissionHook());
    const requestId = await heldRequestId(h.engine);

    // The window runs out, and the user says No in the terminal, which no hook reports.
    h.scheduler.advance(HOLD_MS);
    await pending;
    const afterTimeout = view(h, requestId);
    await send(source, claudeHook("Stop"));
    const afterStop = view(h, requestId);

    expect([afterTimeout.open, afterStop.open, afterStop.decision]).toEqual([
      true,
      false,
      undefined,
    ]);
  });
});

describe.each(runtimes)("$name: the hold window", (runtime) => {
  it.each([
    ["default", {}, runtime.holdMs],
    ["configured", runtime.configured, 1_000],
  ])("closes nothing before the %s window has run out", async (_name, options, windowMs) => {
    const h = boot(options);
    h.connectViewer();
    const source = runtime.source(h);
    const pending = runtime.post(h);
    const requestId = await heldRequestId(h.engine);

    h.scheduler.advance(windowMs - 1);
    await send(source, runtime.hook("Stop"));
    expectStillOpen(h, requestId);
    expect(h.bridge.lookup(requestId)).toBeDefined();

    h.scheduler.advance(1);
    await pending;
    expectStillOpen(h, requestId);
    await send(source, runtime.hook("Stop"));
    expectCleared(h, requestId, runtime.agentId);
  });

  it.each([
    ["UserPromptSubmit", OTHER_TURN],
    [runtime.failedTurn, TURN],
    ["SessionEnd", OTHER_TURN],
  ])("closes on a later %s hook", async (name, turn_id) => {
    const h = boot();
    const requestId = await released(h, runtime);
    await send(runtime.source(h), runtime.hook(name, { turn_id }));
    expectCleared(h, requestId, runtime.agentId);
  });

  it("closes nothing on a tool call, which is no turn boundary", async () => {
    const h = boot();
    const requestId = await released(h, runtime);
    await send(
      runtime.source(h),
      runtime.hook("PreToolUse", { tool_name: "Read", tool_input: {}, tool_use_id: "toolu_1" }),
    );
    expectStillOpen(h, requestId);
  });

  it("records nothing of its own for a request it never held", async () => {
    const h = boot();
    await runtime.post(h);
    const [requestId] = openedIds(h) as [string];
    expect(projectState(h.engine).requests[requestId]?.answerable).toBe(false);
    await send(runtime.source(h), runtime.hook("Stop"));
    // The reducer closes a request nobody held on its own, so there is nothing to record.
    expect(stateOf(h, requestId)).toBe("answered_elsewhere");
    expect(resolutions(h, requestId)).toEqual([]);
  });
});

describe("only the request's own project, session and agent", () => {
  it.each(runtimes)(
    "$name: another session's or project's Stop closes nothing",
    async (runtime) => {
      const h = boot();
      createProject(
        h.engine.storage,
        { id: "other", name: "other", roots: ["/tmp/spike-s1/other"] },
        { now: () => new Date(T0) },
      );
      const requestId = await released(h, runtime);
      const source = runtime.source(h);
      const inOther = { cwd: "/tmp/spike-s1/other" };
      // Take the other project's sequence past this one's, so only the project tells them apart.
      while ((h.engine.storage.head("other") ?? 0) <= (h.engine.storage.head(PROJECT) ?? 0)) {
        await send(source, runtime.hook("Stop", { ...inOther, session_id: "another-session" }));
      }

      await send(source, runtime.hook("Stop", { session_id: "another-session" }));
      await send(source, runtime.hook("Stop", inOther));
      expectStillOpen(h, requestId);
    },
  );

  it("another runtime's Stop with the same session ID closes nothing", async () => {
    const h = boot();
    const requestId = await released(h);
    await send(codexSource(h), claudeHook("Stop"));
    expectStillOpen(h, requestId);
  });

  it.each(runtimes)(
    "$name: a helper's own stop does not close its lead's request",
    async (runtime) => {
      const h = boot();
      const requestId = await released(h, runtime);
      const source = runtime.source(h);
      const inHelper = { agent_id: CHILD };

      await send(source, runtime.hook("Stop", inHelper));
      await send(source, runtime.hook("SubagentStop", inHelper));
      expectStillOpen(h, requestId);
    },
  );

  it.each(runtimes)("$name: the lead's Stop does not close a helper's request", async (runtime) => {
    const h = boot();
    const requestId = await released(h, runtime, { agent_id: CHILD });
    const source = runtime.source(h);

    await send(source, runtime.hook("Stop"));
    await send(source, runtime.hook("SubagentStop", { agent_id: "a-sibling" }));
    expectStillOpen(h, requestId);
  });

  it.each(runtimes)("$name: a helper's own stop closes its request", async (runtime) => {
    const h = boot();
    const helper = { agent_id: CHILD, agent_type: "Explore" };
    const requestId = await released(h, runtime, helper);
    const agentId = projectState(h.engine).requests[requestId]?.agentId as string;
    expect(agentId).not.toBe(runtime.agentId);

    await send(runtime.source(h), runtime.hook("SubagentStop", helper));
    expectCleared(h, requestId, agentId);
  });

  it("a teammate that goes idle closes its request", async () => {
    const h = boot();
    const teammate = { agent_id: CHILD, agent_type: "teammate" };
    const requestId = await released(h, claude, teammate);
    const agentId = projectState(h.engine).requests[requestId]?.agentId as string;
    const idle = { ...teammate, teammate_name: "Pip", team_name: "crew" };

    await send(claudeSource(h), claudeHook("TeammateIdle", idle));
    expectCleared(h, requestId, agentId);
  });

  it("Codex: quitting closes the request of a session whose start was never recorded", async () => {
    const h = bootBridge(dbPath());
    harness = h;
    const requestId = await released(h, runtimes[1]);
    await send(codexSource(h), codexHook("SessionEnd"));
    expectCleared(h, requestId, CODEX_AGENT);
  });

  it("Codex: an end is known by a helper's request, and its repeat is a duplicate", async () => {
    const h = bootBridge(dbPath());
    harness = h;
    const requestId = await released(h, runtimes[1], { agent_id: CHILD });
    const id = hookId();
    const end = () => send(codexSource(h), codexHook("SessionEnd"), id);
    expect((await end()).results.map((r) => r.status)).toEqual(["accepted"]);
    // The lead's end says nothing of its helper's request.
    expectStillOpen(h, requestId);
    await send(codexSource(h), codexHook("SubagentStop", { agent_id: CHILD }));
    expect(stateOf(h, requestId)).toBe("answered_elsewhere");
    expect((await end()).results.map((r) => r.status)).toEqual(["duplicate"]);
  });

  it.each(["Stop", "Interrupt"])(
    "Codex: an earlier turn's late %s closes nothing",
    async (name) => {
      const h = boot();
      const codex = runtimes[1];
      const requestId = await released(h, codex);
      const source = codexSource(h);

      await send(source, codexHook(name, { turn_id: OTHER_TURN }));
      await send(source, codexHook(name, { turn_id: undefined }));
      expectStillOpen(h, requestId);
      await send(source, codexHook(name));
      expectCleared(h, requestId, CODEX_AGENT);
    },
  );
});

describe("only a fresh boundary, newly accepted after the release", () => {
  it("ignores a repeat of a Stop sent while the hook was held", async () => {
    const h = boot();
    h.connectViewer();
    const source = claudeSource(h);
    const pending = postPermission(h.app, permissionHook());
    const requestId = await heldRequestId(h.engine);
    const id = hookId();
    await send(source, claudeHook("Stop"), id);
    h.scheduler.advance(HOLD_MS);
    await pending;

    const response = await send(source, claudeHook("Stop"), id);
    expect(response.results.map((r) => r.status)).toEqual(["duplicate", "duplicate"]);
    expectStillOpen(h, requestId);
  });

  it("ignores a spooled Stop", async () => {
    const h = boot();
    const requestId = await released(h);
    const response = await claudeSource(h).ingestHook({
      sourceEventId: hookId(),
      payload: claudeHook("Stop"),
      late: true,
    });
    expect(response.results.map((r) => r.status)).toEqual(["accepted", "accepted"]);
    expectStillOpen(h, requestId);
  });

  it("ignores a Stop that arrived before the release and committed after it", async () => {
    const h = boot();
    h.connectViewer();
    const pending = postPermission(h.app, permissionHook());
    const requestId = await heldRequestId(h.engine);

    // The source takes its receipt, then yields to find the project; the window runs out there.
    const source = claudeSource(h);
    const id = hookId();
    const stop = send(source, claudeHook("Stop"), id);
    h.scheduler.advance(HOLD_MS);
    const response = await stop;
    await pending;
    expect(response.results.map((r) => r.status)).toEqual(["accepted", "accepted"]);
    expectStillOpen(h, requestId);

    // Its retry arrives after the release, but it is no new boundary.
    await send(source, claudeHook("Stop"), id);
    expectStillOpen(h, requestId);
  });

  it("ignores a boundary committed before the release, however late it is reported", async () => {
    const h = boot();
    h.connectViewer();
    let committed: HookIngested | undefined;
    const source = new ClaudeCodeSource({
      pipeline: h.engine.pipeline,
      storage: h.engine.storage,
      mapper: mapClaudeCodeHook,
      afterIngest: (done) => {
        committed = done;
      },
    });
    const pending = postPermission(h.app, permissionHook());
    const requestId = await heldRequestId(h.engine);
    await send(source, claudeHook("Stop"));
    h.scheduler.advance(HOLD_MS);
    await pending;

    h.bridge.hookReceived()(committed as HookIngested);
    expectStillOpen(h, requestId);
  });

  it("ignores the wall clock: a jump past the deadline releases nothing", async () => {
    let wallMs = Date.parse(T0);
    const now = () => new Date(wallMs);
    const h = boot({ now });
    h.connectViewer();
    const source = claudeSource(h, now);
    const pending = postPermission(h.app, permissionHook());
    const requestId = await heldRequestId(h.engine);

    wallMs += 24 * 60 * 60 * 1000;
    await send(source, claudeHook("Stop"));
    await send(source, claudeHook("UserPromptSubmit"));
    expectStillOpen(h, requestId);
    expect(h.bridge.lookup(requestId)).toBeDefined();

    h.scheduler.advance(HOLD_MS);
    await pending;
    // And a clock that steps back afterwards does not make the later boundary an older one.
    wallMs = Date.parse(T0) - 60_000;
    expectStillOpen(h, requestId);
    await send(source, claudeHook("Stop"));
    expectCleared(h, requestId);
  });
});

describe("requests that look alike", () => {
  it("leaves a second identical request that is still held", async () => {
    const h = boot();
    h.connectViewer();
    const source = claudeSource(h);
    const first = postPermission(h.app, permissionHook());
    await holding(h, 1);
    h.scheduler.advance(HOLD_MS / 2);
    const second = postPermission(h.app, permissionHook());
    await holding(h, 2);
    h.scheduler.advance(HOLD_MS / 2);
    await first;
    const [releasedId, heldId] = openedIds(h) as [string, string];

    await send(source, claudeHook("Stop"));
    expectCleared(h, releasedId);
    expectStillOpen(h, heldId);
    expect(h.bridge.lookup(heldId)).toBeDefined();

    h.scheduler.advance(HOLD_MS / 2);
    await second;
    await send(source, claudeHook("Stop"));
    expectCleared(h, heldId);
  });

  it("closes both released twins, which no PostToolUse can tell apart", async () => {
    const h = boot();
    const first = await released(h);
    const second = await released(h);
    h.bridge.observeHook(postToolUseHook());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectStillOpen(h, first);
    expectStillOpen(h, second);

    await send(claudeSource(h), claudeHook("Stop"));
    expectCleared(h, first);
    expectCleared(h, second);
  });

  it("records nothing for a request folded into a released one", async () => {
    const h = boot();
    const shown = await released(h);
    await postPermission(h.app, permissionHook());
    const folded = openedIds(h).at(-1) as string;
    expect(projectState(h.engine).bridgeAliases?.[folded]).toBeDefined();

    await send(claudeSource(h), claudeHook("Stop"));
    expectCleared(h, shown);
    expect(resolutions(h, folded)).toEqual([]);
  });

  it("records nothing for a released request folded into a held one", async () => {
    const h = boot();
    await postPermission(h.app, permissionHook());
    const [folded] = openedIds(h) as [string];
    h.connectViewer();
    const pending = postPermission(h.app, permissionHook());
    await holding(h, 1);
    const shown = openedIds(h).at(-1) as string;
    expect(projectState(h.engine).bridgeAliases?.[folded]).toBeDefined();
    const source = claudeSource(h);

    await send(source, claudeHook("Stop"));
    expectStillOpen(h, shown);
    expect(resolutions(h, folded)).toEqual([]);

    h.scheduler.advance(HOLD_MS);
    await pending;
    await send(source, claudeHook("Stop"));
    expectCleared(h, shown);
    expect(resolutions(h, folded)).toEqual([]);
  });
});

describe("what was answered, or cannot be told apart, is left alone", () => {
  it("records nothing after a city decision reached the hook", async () => {
    const h = boot();
    h.connectViewer();
    const pending = postPermission(h.app, permissionHook());
    const requestId = await heldRequestId(h.engine);
    expect(h.bridge.decide(requestId, { behavior: "allow" })).toBe(true);
    await pending;
    await send(claudeSource(h), claudeHook("Stop"));
    expect(resolutions(h, requestId)).toEqual([]);
  });

  it("takes a Codex hook that closed early for no release", async () => {
    const h = boot();
    h.connectViewer();
    const hookSignal = manualSignal();
    const pending = h.bridge.handleCodex(codexPermissionHook(), hookSignal.signal);
    const requestId = await heldRequestId(h.engine);
    hookSignal.abort();
    await pending;
    await send(codexSource(h), codexHook("Stop"));
    expectStillOpen(h, requestId);
  });

  /** Requests nobody holds, on storage that only pretends to commit, to reach the caps. */
  async function crowd(
    h: BridgeHarness & { state: { stub: boolean } },
    count: number,
    sessionId: (index: number) => string,
  ): Promise<void> {
    h.state.stub = true;
    for (let i = 0; i < count; i += 1) {
      await h.bridge.handle(
        permissionHook({ session_id: sessionId(i), tool_name: "Read" }),
        new AbortController().signal,
      );
    }
    h.state.stub = false;
  }

  it("closes nothing in a session that lost a request", async () => {
    const failing = bootFailingBridge(dbPath());
    harness = failing;
    await postPermission(failing.app, permissionHook({ tool_name: "Read" }));
    const requestId = await released(failing);
    await crowd(failing, MAX_TRACKED_REQUESTS - 1, () => "filler");
    expect(failing.bridge.stats().lossySessions).toBe(1);

    await send(claudeSource(failing), claudeHook("Stop"));
    expectStillOpen(failing, requestId);
  });

  it("closes nothing once any session may have lost one", async () => {
    const failing = bootFailingBridge(dbPath());
    harness = failing;
    // Each eviction marks another session, one more than the bridge remembers.
    await crowd(failing, MAX_LOSSY_SESSIONS + 1, (i) => `early-${i}`);
    const requestId = await released(failing);
    await crowd(failing, MAX_TRACKED_REQUESTS - 1, (i) => `later-${i}`);
    expect(failing.bridge.stats().lossySessions).toBe(MAX_LOSSY_SESSIONS);

    await send(claudeSource(failing), claudeHook("Stop"));
    expectStillOpen(failing, requestId);
  });
});

describe("reconnect, restart, repeats and failures", () => {
  it("keeps the release across a window that reconnects", async () => {
    const h = boot();
    const requestId = await released(h);
    h.connectViewer()();
    h.connectViewer();
    expectStillOpen(h, requestId);
    await send(claudeSource(h), claudeHook("Stop"));
    expectCleared(h, requestId);
  });

  it("keeps the wait over a restart, until a boundary after it", async () => {
    const first = boot();
    const requestId = await released(first);
    first.bridge.close();
    first.engine.close();

    const h = boot();
    expect(stateOf(h, requestId)).toBe("open");
    await send(claudeSource(h), claudeHook("Stop"));
    // The reducer ends it: the bridge of this start knows nothing of the hold, and records nothing.
    expect(stateOf(h, requestId)).toBe("answered_elsewhere");
    expect(resolutions(h, requestId)).toEqual([]);
  });

  it("changes nothing the second time the resolution is applied", async () => {
    const h = boot();
    const requestId = await released(h);
    const source = claudeSource(h);
    await send(source, claudeHook("Stop"));
    await send(source, claudeHook("Stop"));
    expectCleared(h, requestId);
    const head = h.engine.storage.head(PROJECT);
    const [event] = resolutions(h, requestId) as [ReturnType<typeof resolutions>[number]];

    const again = commitEngineEvent(
      { storage: h.engine.storage, hub: h.engine.hub },
      {
        schemaVersion: 1,
        projectId: PROJECT,
        sourceId: event.sourceId,
        sourceEventId: event.sourceEventId,
        occurredAt: event.occurredAt,
        agentId: AGENT,
        sessionId: SESSION,
        type: "request.resolved",
        payload: event.payload,
        evidenceIds: [],
        provenance: "live",
        late: false,
      },
    );
    expect(again).toBeUndefined();
    expect(h.engine.storage.head(PROJECT)).toBe(head);
    const twice = [...h.engine.storage.events(PROJECT)].flatMap((logged) =>
      logged.eventId === event.eventId ? [logged, logged] : [logged],
    );
    expect(projectStateHash(replay(PROJECT, twice))).toBe(projectStateHash(projectState(h.engine)));
  });

  it("keeps the request open when the resolution cannot be stored, for a later boundary", async () => {
    const failing = bootFailingBridge(dbPath());
    harness = failing;
    const requestId = await released(failing);
    const source = claudeSource(failing);

    failing.state.fail = true;
    const response = await send(source, claudeHook("Stop"));
    expect(response.results.map((r) => r.status)).toEqual(["accepted", "accepted"]);
    expectStillOpen(failing, requestId);

    failing.state.fail = false;
    await send(source, claudeHook("Stop"));
    expectCleared(failing, requestId);
  });

  it("clears a request whose terminal Yes could not be stored, once its hook fell through", async () => {
    const failing = bootFailingBridge(dbPath());
    harness = failing;
    failing.connectViewer();
    const source = claudeSource(failing);
    const pending = postPermission(failing.app, permissionHook());
    const requestId = await heldRequestId(failing.engine);
    const projectHeadAtReceipt = failing.engine.storage.head(PROJECT);
    const [completed] = (await send(source, postToolUseHook())).results;
    if (completed?.status !== "accepted") throw new Error("completion not recorded");

    failing.state.fail = true;
    failing.bridge.observeHook(postToolUseHook(), {
      projectId: PROJECT,
      firstIngestSequence: completed.ingestSequence,
      projectHeadAtReceipt,
    });
    await pending;
    expectStillOpen(failing, requestId);

    failing.state.fail = false;
    await send(source, claudeHook("Stop"));
    expectCleared(failing, requestId);
  });

  it("clears a Codex request whose terminal Yes could not be stored", async () => {
    const failing = bootFailingBridge(dbPath());
    harness = failing;
    registerCodexAgent(failing.engine);
    failing.connectViewer();
    const pending = postCodexPermission(failing.app, codexPermissionHook());
    const requestId = await heldRequestId(failing.engine);
    const { tool_name, tool_input } = codexPermissionHook();
    const call = { tool_name, tool_input, tool_use_id: "call_1" };
    failing.bridge.observeCodexHook(codexHook("PreToolUse", call));

    failing.state.fail = true;
    failing.bridge.observeCodexHook(codexHook("PostToolUse", call));
    await pending;
    expectStillOpen(failing, requestId);

    failing.state.fail = false;
    await send(codexSource(failing), codexHook("Stop"));
    expectCleared(failing, requestId, CODEX_AGENT);
  });

  it("retries once at once when the first write rolls back", async () => {
    const failing = bootFailingBridge(dbPath());
    harness = failing;
    const requestId = await released(failing);
    let failures = 1;
    Object.defineProperty(failing.state, "fail", { get: () => failures-- > 0 });

    await send(claudeSource(failing), claudeHook("Stop"));
    expectCleared(failing, requestId);
  });
});
