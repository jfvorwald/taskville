import { readFileSync } from "node:fs";
import { projectStateHash, replay } from "@taskville/domain/reducer";
import { INPUT_PREVIEW_MAX_CHARS } from "@taskville/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createProject } from "../../src/projects/index.ts";
import {
  CODEX_HOOKS_PATH,
  CodexSource,
  registerCodexRoutes,
} from "../../src/sources/codex/index.ts";
import { CLI_TOKEN } from "../http/helpers.ts";
import {
  codexInterrupt,
  codexPermissionHook,
  codexPostToolUse,
  codexPreToolUse,
  postCodexPermission,
  registerCodexAgent,
} from "./codex-helpers.ts";
import {
  BASE,
  type BridgeHarness,
  bearer,
  bootBridge,
  bootFailingBridge,
  CWD,
  eventsOf,
  PROJECT,
  projectState,
  requestsOf,
  T0,
  useDbPath,
} from "./helpers.ts";

// M11.27 (#618): a Codex request Taskville does not hold stays open when another call finishes.
// Its own finish closes it at once, and a turn boundary closes whatever is left.

const dbPath = useDbPath();
let harness: BridgeHarness | undefined;
afterEach(() => {
  harness?.bridge.close();
  harness?.engine.close();
  harness = undefined;
});

let hooks = 0;

/** No viewer is connected, so nothing is held. Hooks go the way the telemetry route sends them. */
function boot<H extends BridgeHarness>(h: H, now: () => Date = () => new Date()) {
  harness = h;
  registerCodexAgent(h.engine);
  const source = new CodexSource({
    pipeline: h.engine.pipeline,
    storage: h.engine.storage,
    now,
    onReceipt: () => h.bridge.hookReceived(),
  });
  registerCodexRoutes(h.app, source, {
    observeHook: (raw, accepted) => h.bridge.observeCodexHook(raw, accepted),
  });
  const send = async (payload: Record<string, unknown>) => {
    const sourceEventId = `00000000-0000-4000-8000-${String(++hooks).padStart(12, "0")}`;
    const res = await h.app.request(`${BASE}${CODEX_HOOKS_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...bearer(CLI_TOKEN) },
      body: JSON.stringify({ sourceEventId, payload }),
    });
    expect(res.status).toBe(200);
  };
  return { h, send, ask: (overrides = {}) => ask(h, codexPermissionHook(overrides)) };
}

async function ask(h: BridgeHarness, hook: Record<string, unknown>): Promise<void> {
  const res = await postCodexPermission(h.app, hook);
  expect(await res.text()).toBe("");
}

const states = (h: BridgeHarness) => requestsOf(h.engine).map((request) => request.state);
const other = { tool_input: { command: "sleep 1" } };

describe("an unheld Codex request while its agent runs two calls", () => {
  it("stays open when the other call finishes, and closes on its own finish", async () => {
    const { h, send, ask } = boot(bootBridge(dbPath()));
    await send(codexPreToolUse("call-other", other));
    await send(codexPreToolUse("call-asked"));
    await ask();

    await send(codexPostToolUse("call-other", other));
    expect(states(h)).toEqual(["open"]);

    await send(codexPostToolUse("call-asked"));
    expect(states(h)).toEqual(["answered_elsewhere"]);
    expect(eventsOf(h.engine, "request.resolved")).toHaveLength(1);
  });

  it.each([
    ["Stop", { ...codexInterrupt(), hook_event_name: "Stop" }],
    ["Interrupt", codexInterrupt()],
    ["UserPromptSubmit", { ...codexInterrupt(), hook_event_name: "UserPromptSubmit" }],
    ["SessionEnd", { ...codexInterrupt(), hook_event_name: "SessionEnd" }],
  ])("closes on %s when no finish could be matched", async (_name, boundary) => {
    const { h, send, ask } = boot(bootBridge(dbPath()));
    await send(codexPreToolUse("call-1"));
    await send(codexPreToolUse("call-2"));
    await ask();
    // Two calls with the same command: neither finish says which one the request was for.
    await send(codexPostToolUse("call-1"));
    expect(states(h)).toEqual(["open"]);
    await send(boundary);
    expect(states(h)).toEqual(["answered_elsewhere"]);
  });

  // M11.28: a real Codex 0.179.0 session opened both within a millisecond.
  it("keeps the second of two requests open when the first one's command finishes", async () => {
    const { h, send, ask } = boot(bootBridge(dbPath()));
    await send(codexPreToolUse("call-1"));
    await send(codexPreToolUse("call-2", other));
    await ask();
    await ask(other);
    expect(states(h)).toEqual(["open", "open"]);

    await send(codexPostToolUse("call-1"));
    expect(states(h).sort()).toEqual(["answered_elsewhere", "open"]);
    const left = requestsOf(h.engine).find((request) => request.state === "open");
    expect(left?.inputPreview).toContain("sleep 1");

    await send(codexPostToolUse("call-2", other));
    expect(states(h)).toEqual(["answered_elsewhere", "answered_elsewhere"]);
  });

  it("records the finish of a command whose request shares another one's mark", async () => {
    // Their previews are the same: they differ only after it ends.
    const start = `echo ${"x".repeat(INPUT_PREVIEW_MAX_CHARS)}`;
    const asked = { tool_input: { command: `${start}1` } };
    const other = { tool_input: { command: `${start}2` } };
    let nowMs = Date.parse(T0);
    const now = () => new Date(++nowMs);
    const { h, send, ask } = boot(bootBridge(dbPath(), { now }), now);
    await send(codexPreToolUse("call-asked", asked));
    await ask(asked);
    await send(codexPreToolUse("call-other", other));
    await ask(other);
    const [first, second] = eventsOf(h.engine, "request.opened").map(
      (event) => (event.payload as { requestId: string }).requestId,
    ) as [string, string];
    expect(projectState(h.engine).requests[first]?.mergedRequestIds).toEqual([second]);

    await send(codexPostToolUse("call-other", other));
    expect(states(h)).toEqual(["open"]);
    expect(eventsOf(h.engine, "request.resolved")).toMatchObject([
      { payload: { requestId: second, resolution: "answered_elsewhere", decision: "allow" } },
    ]);
    expect(projectState(h.engine).bridgeAliases?.[second]?.closedAt).toBeDefined();
  });

  it.each(["PreToolUse", "PostToolUse"])(
    "is not answered by a %s that another project's telemetry accepted",
    async (elsewhere) => {
      const { h, send, ask } = boot(bootBridge(dbPath()));
      const root = "/tmp/spike-s1/other";
      const project = { id: "other", name: "other", roots: [root] };
      createProject(h.engine.storage, project, { now: () => new Date(T0) });
      const from = (hook: string) => (hook === elsewhere ? { cwd: root } : {});
      await send(codexPreToolUse("call-asked", from("PreToolUse")));
      await ask();
      await send(codexPostToolUse("call-asked", from("PostToolUse")));
      expect(states(h)).toEqual(["open"]);
      expect(eventsOf(h.engine, "request.resolved")).toEqual([]);
    },
  );

  it("tries again at once when the first write of a finish rolls back", async () => {
    const { h, send, ask } = boot(bootFailingBridge(dbPath()));
    await send(codexPreToolUse("call-asked"));
    await ask();
    let failures = 1;
    Object.defineProperty(h.state, "fail", { get: () => failures-- > 0 });
    await send(codexPostToolUse("call-asked"));
    expect(states(h)).toEqual(["answered_elsewhere"]);
    expect(eventsOf(h.engine, "request.resolved")).toHaveLength(1);
  });
});

describe("the recorded Codex sessions", () => {
  it.each([
    { file: "tui-hooks", closedBy: ["PostToolUse", "Interrupt"] },
    { file: "tui-hold-hooks", closedBy: ["PostToolUse"] },
  ])("$file: every request closes on its own finish or its interrupt", async (fixture) => {
    const { h, send } = boot(bootBridge(dbPath()));
    const recorded = readFileSync(
      new URL(`../../../../fixtures/codex/${fixture.file}.jsonl`, import.meta.url),
      "utf8",
    );
    const closedBy: string[] = [];
    for (const line of recorded.split("\n").filter((text) => text !== "")) {
      const { payload } = JSON.parse(line) as { payload: Record<string, unknown> };
      const hook = { ...payload, cwd: CWD };
      const open = states(h).filter((state) => state === "open").length;
      if (payload.hook_event_name === "PermissionRequest") await ask(h, hook);
      await send(hook);
      const left = states(h).filter((state) => state === "open").length;
      if (left < open) closedBy.push(String(payload.hook_event_name));
    }
    expect(closedBy).toEqual(fixture.closedBy);
    const live = projectState(h.engine);
    const events = [...h.engine.storage.events(PROJECT, 0)];
    expect(projectStateHash(replay(PROJECT, events))).toBe(projectStateHash(live));
  });
});
