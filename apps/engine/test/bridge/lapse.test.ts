import { afterEach, describe, expect, it } from "vitest";
import { failAppend } from "../commands/helpers.ts";
import { CODEX_HOLD_MS, codexPermissionHook, registerCodexAgent } from "./codex-helpers.ts";
import {
  type BridgeHarness,
  bootBridge,
  eventsOf,
  eventually,
  HOLD_MS,
  heldRequestId,
  manualSignal,
  permissionHook,
  postToolUseHook,
  projectState,
  useDbPath,
} from "./helpers.ts";

// M11.58 (#789): a hold that is given up without an answer is written down, so that nothing goes on
// offering an answer the bridge can no longer deliver.

const dbPath = useDbPath();
let harness: BridgeHarness | undefined;
afterEach(() => {
  harness?.bridge.close();
  harness?.engine.close();
  harness = undefined;
});

function boot(options: Parameters<typeof bootBridge>[1] = {}): BridgeHarness {
  harness = bootBridge(dbPath(), options);
  registerCodexAgent(harness.engine);
  harness.connectViewer();
  return harness;
}

const expiries = (h: BridgeHarness) => eventsOf(h.engine, "request.expired");
const lapsed = (h: BridgeHarness, requestId: string) => {
  expect(expiries(h)).toMatchObject([
    {
      sourceId: "taskville:bridge",
      sourceEventId: `request.expired:${requestId}`,
      payload: { requestId, stillWaits: "yes" },
    },
  ]);
  expect(projectState(h.engine).requests[requestId]).toMatchObject({
    state: "open",
    answerable: false,
  });
};

const runtimes = [
  [
    "Claude Code",
    HOLD_MS,
    (h: BridgeHarness, s: AbortSignal) => h.bridge.handle(permissionHook(), s),
  ],
  [
    "Codex",
    CODEX_HOLD_MS,
    (h: BridgeHarness, s: AbortSignal) => h.bridge.handleCodex(codexPermissionHook(), s),
  ],
] as const;

describe("a hold that is given up without an answer", () => {
  it.each(runtimes)("is written once when the %s hold runs out", async (_, holdMs, ask) => {
    const h = boot();
    const pending = ask(h, new AbortController().signal);
    const requestId = await heldRequestId(h.engine);
    expect(expiries(h)).toEqual([]);
    h.scheduler.advance(holdMs);
    await pending;
    lapsed(h, requestId);
  });

  it("is written all the same where the first write fails", async () => {
    const h = boot();
    const pending = h.bridge.handle(permissionHook(), new AbortController().signal);
    const requestId = await heldRequestId(h.engine);
    const restore = failAppend(h.engine.storage, "request.expired");
    h.scheduler.advance(HOLD_MS);
    await pending;
    restore();
    lapsed(h, requestId);
    expect(h.scheduler.pending).toBe(0);
  });

  it("is written once the store takes it again, and holds the terminal up for nothing", async () => {
    const h = boot();
    const pending = h.bridge.handle(permissionHook(), new AbortController().signal);
    const requestId = await heldRequestId(h.engine);
    const restore = failAppend(h.engine.storage, "request.expired", { times: 1000 });
    h.scheduler.advance(HOLD_MS);
    await pending;
    h.scheduler.advance(60_000);
    expect(expiries(h)).toEqual([]);
    restore();
    h.scheduler.advance(60_000);
    lapsed(h, requestId);
    expect(h.scheduler.pending).toBe(0);
  });

  it("is not written late for a request that was closed meanwhile, nor after a shutdown", async () => {
    const h = boot();
    const restore = failAppend(h.engine.storage, "request.expired", { times: 1000 });
    const first = h.bridge.handle(permissionHook(), new AbortController().signal);
    await heldRequestId(h.engine);
    h.scheduler.advance(HOLD_MS);
    await first;
    h.bridge.observeHook(postToolUseHook());
    await eventually(() => expect(eventsOf(h.engine, "request.resolved")).toHaveLength(1));
    restore();
    h.scheduler.advance(60_000);
    expect(expiries(h)).toEqual([]);

    const again = failAppend(h.engine.storage, "request.expired", { times: 1000 });
    const second = h.bridge.handle(
      permissionHook({ tool_input: { command: "ls" } }),
      new AbortController().signal,
    );
    await eventually(() => expect(h.bridge.stats().held).toBe(1));
    h.scheduler.advance(HOLD_MS);
    await second;
    expect(h.scheduler.pending).toBe(1);
    h.bridge.close();
    expect(h.scheduler.pending).toBe(0);
    again();
    h.scheduler.advance(60_000);
    expect(expiries(h)).toEqual([]);
  });

  it("is written when Codex closes the connection", async () => {
    const h = boot();
    const { signal, abort } = manualSignal();
    const pending = h.bridge.handleCodex(codexPermissionHook(), signal);
    const requestId = await heldRequestId(h.engine);
    abort();
    await pending;
    lapsed(h, requestId);
  });

  it("is written when Claude Code closes after the window, before the timer fired", async () => {
    let mono = 0;
    const h = boot({ monotonicNowMs: () => mono });
    const { signal, abort } = manualSignal();
    const pending = h.bridge.handle(permissionHook(), signal);
    const requestId = await heldRequestId(h.engine);
    mono += HOLD_MS;
    abort();
    await pending;
    lapsed(h, requestId);
  });

  it("is not written for an answer: from the city, or a close within the window", async () => {
    const h = boot();
    const first = h.bridge.handle(permissionHook(), new AbortController().signal);
    const answered = await heldRequestId(h.engine);
    expect(h.bridge.decide(answered, { behavior: "allow" })).toBe(true);
    await first;

    const { signal, abort } = manualSignal();
    const second = h.bridge.handle(permissionHook({ tool_input: { command: "ls" } }), signal);
    await eventually(() => expect(h.bridge.stats().held).toBe(1));
    abort();
    await second;
    h.scheduler.advance(HOLD_MS);
    expect(expiries(h)).toEqual([]);
  });

  it("is not written when the engine shuts down", async () => {
    const h = boot();
    const pending = h.bridge.handle(permissionHook(), new AbortController().signal);
    await heldRequestId(h.engine);
    h.bridge.close();
    await pending;
    expect(expiries(h)).toEqual([]);
  });
});
