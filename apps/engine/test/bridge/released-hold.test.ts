import { afterEach, describe, expect, it } from "vitest";
import { ClaudeCodeSource, mapClaudeCodeHook } from "../../src/sources/claude-code/index.ts";
import {
  type BridgeHarness,
  bootBridge,
  CWD,
  HOLD_MS,
  heldRequestId,
  permissionHook,
  postPermission,
  projectState,
  SESSION,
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

const stopHook = (overrides: Record<string, unknown> = {}) => ({
  session_id: SESSION,
  cwd: CWD,
  hook_event_name: "Stop",
  ...overrides,
});

/** The Claude Code telemetry source, reporting to the bridge as `serve` composes it. */
function claudeSource(h: BridgeHarness): ClaudeCodeSource {
  return new ClaudeCodeSource({
    pipeline: h.engine.pipeline,
    storage: h.engine.storage,
    mapper: mapClaudeCodeHook,
    onReceipt: () => h.bridge.hookReceived(),
  });
}

const view = (h: BridgeHarness, requestId: string) => {
  const request = projectState(h.engine).requests[requestId];
  return { open: request?.state === "open", decision: decisionOf(h, requestId) };
};

const decisionOf = (h: BridgeHarness, requestId: string) =>
  [...h.engine.storage.events("demo")]
    .filter((event) => event.type === "request.resolved")
    .map((event) => event.payload as { requestId: string; decision?: string })
    .find((payload) => payload.requestId === requestId)?.decision;

describe("a released hold and the turn boundary after it", () => {
  it("stays open after the timeout and closes on a later Stop, with no decision", async () => {
    const h = (harness = bootBridge(dbPath()));
    h.connectViewer();
    const source = claudeSource(h);
    const pending = postPermission(h.app, permissionHook());
    const requestId = await heldRequestId(h.engine);

    // The window runs out, and the user says No in the terminal, which no hook reports.
    h.scheduler.advance(HOLD_MS);
    await pending;
    const afterTimeout = view(h, requestId);
    await source.ingestHook({ sourceEventId: hookId(), payload: stopHook() });
    const afterStop = view(h, requestId);

    expect([afterTimeout.open, afterStop.open, afterStop.decision]).toEqual([
      true,
      false,
      undefined,
    ]);
  });
});
