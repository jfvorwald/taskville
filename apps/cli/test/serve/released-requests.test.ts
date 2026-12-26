import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BridgeServe,
  CWD,
  permissionRequest,
  postToolUse,
  SESSION,
  type StoredEvent,
  sessionStart,
  startBridgeServe,
} from "./bridge-harness.ts";

// M11.21 (#590) through a real `taskville serve` composition: a held hook whose window runs out,
// then the turn boundary the telemetry routes receive. The window is run on fake timers.

const CODEX_SESSION = "01a1bd20-2aeb-78d2-8cd2-11d3026574a7";

let h: BridgeServe | undefined;
afterEach(async () => {
  vi.useRealTimers();
  if (h !== undefined) {
    expect(await h.stop()).toBe(0);
    h.remove();
  }
  h = undefined;
});

const codexHook = (name: string, overrides: Record<string, unknown> = {}) => ({
  session_id: CODEX_SESSION,
  turn_id: "turn-1",
  cwd: CWD,
  hook_event_name: name,
  ...overrides,
});

const runtimes = [
  {
    name: "Claude Code",
    windowMs: 90_000,
    config: undefined,
    bridgePath: "/v1/bridge/claude-code/permission",
    hooksPath: "/v1/sources/claude-code/hooks",
    started: sessionStart(),
    request: permissionRequest(),
    stop: { session_id: SESSION, cwd: CWD, hook_event_name: "Stop" },
  },
  {
    name: "Claude Code with a configured window",
    windowMs: 2_000,
    config: { bridge: { holdWindowSeconds: 2 } },
    bridgePath: "/v1/bridge/claude-code/permission",
    hooksPath: "/v1/sources/claude-code/hooks",
    started: sessionStart(),
    request: permissionRequest(),
    stop: { session_id: SESSION, cwd: CWD, hook_event_name: "UserPromptSubmit" },
  },
  {
    name: "Codex",
    windowMs: 5_000,
    config: undefined,
    bridgePath: "/v1/bridge/codex/permission",
    hooksPath: "/v1/sources/codex/hooks",
    started: codexHook("SessionStart", { source: "startup" }),
    request: codexHook("PermissionRequest", {
      tool_name: "Bash",
      tool_input: { command: "touch exp1.txt" },
    }),
    stop: codexHook("Stop"),
  },
];

const post = (url: string, token: string, body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

const stateOf = async (serve: BridgeServe, requestId: string) =>
  ((await serve.snapshot()).state.requests as Record<string, { state: string }>)[requestId]?.state;

const resolvedIn = (events: StoredEvent[]) => events.filter((e) => e.type === "request.resolved");

describe("taskville serve: a released hold and the next turn boundary", () => {
  it.each(runtimes)(
    "$name: stays open after the window, then closes with no decision",
    async (rt) => {
      h = await startBridgeServe(rt.config === undefined ? {} : { config: rt.config });
      const serve = h;
      const telemetry = async (payload: unknown) => {
        const res = await post(`${serve.url}${rt.hooksPath}`, serve.cliToken, {
          sourceEventId: randomUUID(),
          payload,
        });
        expect(res.status).toBe(200);
        return (await res.json()) as { results: { status: string }[] };
      };
      await telemetry(rt.started);
      const viewer = await serve.viewer();
      try {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const pending = post(`${serve.url}${rt.bridgePath}`, serve.bridgeToken, rt.request);
        const opened = await viewer.waitFor((e) => e.type === "request.opened");
        const requestId = String(opened.payload.requestId);

        // A boundary while the hook is still held closes nothing.
        await telemetry(rt.stop);
        await vi.advanceTimersByTimeAsync(rt.windowMs);
        vi.useRealTimers();
        expect(await (await pending).text()).toBe("");
        expect(await stateOf(serve, requestId)).toBe("open");

        const response = await telemetry(rt.stop);
        expect(new Set(response.results.map((r) => r.status))).toEqual(new Set(["accepted"]));
        expect(await stateOf(serve, requestId)).toBe("answered_elsewhere");
        expect(resolvedIn(await serve.allEvents()).map((e) => e.payload)).toEqual([
          { requestId, resolution: "answered_elsewhere" },
        ]);
      } finally {
        await viewer.close();
      }
    },
  );

  it("closes nothing for a PostToolUse of another call", async () => {
    h = await startBridgeServe();
    const serve = h;
    await serve.telemetry(sessionStart());
    const viewer = await serve.viewer();
    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const pending = serve.hook();
      const opened = await viewer.waitFor((e) => e.type === "request.opened");
      await vi.advanceTimersByTimeAsync(90_000);
      vi.useRealTimers();
      await pending;
      await serve.telemetry(postToolUse({ tool_input: { command: "ls" } }));
      expect(await stateOf(serve, String(opened.payload.requestId))).toBe("open");
    } finally {
      await viewer.close();
    }
  });
});
