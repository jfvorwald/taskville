import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPermissionBridge, registerBridgeRoutes } from "../../src/bridge/index.ts";
import { type EvidenceStore, openEvidenceStore } from "../../src/evidence/index.ts";
import { registerFeedRoutes } from "../../src/feed/index.ts";
import { createProject } from "../../src/projects/index.ts";
import { bearer, CLI_TOKEN, sessionHeaders } from "../http/helpers.ts";
import { bootInProcess, type Engine, ingest, input, useDbPath } from "../stream/helpers.ts";
import {
  CODEX_HOLD_MS,
  codexPermissionHook,
  postCodexPermission,
  registerCodexAgent,
} from "./codex-helpers.ts";
import {
  AGENT,
  BASE,
  CWD,
  eventually,
  HOLD_MS,
  ManualScheduler,
  PROJECT,
  permissionHook,
  postPermission,
  wireBridge,
} from "./helpers.ts";

// M11.11 (#579, decision #589 D1): who can hold a request. Only a stream opened by a paired
// browser session is a viewer. A project stream views its project for both runtimes. A city stream
// views every project for Claude Code, and for Codex only the selected one, or the only one. The
// built-in project is none while it holds nothing, as in the project buttons (M11.60, #791).

const dbPath = useDbPath();
let engine: Engine | undefined;
let evidence: EvidenceStore | undefined;
const open: Response[] = [];
afterEach(async () => {
  for (const res of open.splice(0)) await res.body?.cancel().catch(() => {});
  engine?.close();
  evidence?.close();
  engine = undefined;
  evidence = undefined;
});

type Runtime = "claude-code" | "codex";
const RUNTIMES: Runtime[] = ["claude-code", "codex"];

/** Projects `demo` (rooted at the hooks' cwd) and Unsorted, with a session agent for each runtime. */
function boot(options: Parameters<typeof bootInProcess>[1] = {}) {
  const booted = bootInProcess(dbPath(), options);
  engine = booted.engine;
  const harness = { ...wireBridge(booted.app, booted.engine), pairing: booted.pairing };
  registerCodexAgent(booted.engine);
  evidence = openEvidenceStore(join(dbPath(), "..", "evidence.db"));
  registerFeedRoutes(booted.app, {
    storage: booted.engine.storage,
    hub: booted.engine.hub,
    pairing: booted.pairing,
    evidence,
  });
  return harness;
}

/** Unsorted alone: the one case in which a city window views its project without selecting it. */
function bootSoleProject() {
  const booted = bootInProcess(dbPath());
  engine = booted.engine;
  const scheduler = new ManualScheduler();
  const bridge = createPermissionBridge({
    storage: booted.engine.storage,
    hub: booted.engine.hub,
    schedule: scheduler.schedule,
  });
  registerBridgeRoutes(booted.app, bridge);
  return { ...booted, bridge, scheduler };
}

type Harness = Pick<ReturnType<typeof boot>, "app" | "engine" | "scheduler" | "pairing">;

const browser = (h: Harness) => sessionHeaders(h.pairing.exchange(h.pairing.issueCode()) ?? "");
const cli = () => bearer(CLI_TOKEN);

async function stream(h: Harness, path: string, headers: Record<string, string>) {
  const res = await h.app.request(`${BASE}${path}`, { headers });
  expect(res.status).toBe(200);
  open.push(res);
  return res;
}

const projectPath = (projectId = PROJECT) => `/v1/projects/${projectId}/events`;
const cityPath = (selected?: string) =>
  `/v1/attention/events?view=city${selected === undefined ? "" : `&selected=${selected}`}`;
const feedPath = `/v1/agents/${encodeURIComponent(AGENT)}/feed`;

/** Sends the runtime's permission hook and says where it went, leaving nothing held. */
async function arrive(
  h: Harness,
  runtime: Runtime,
  overrides: Record<string, unknown> = {},
): Promise<"held" | "terminal"> {
  const before = h.scheduler.delays.length;
  const response =
    runtime === "claude-code"
      ? postPermission(h.app, permissionHook(overrides))
      : postCodexPermission(h.app, codexPermissionHook(overrides));
  let answered = false;
  void response.then(() => {
    answered = true;
  });
  await eventually(() => {
    if (!answered && h.scheduler.delays.length === before) throw new Error("still arriving");
  });
  const held = h.scheduler.delays.length > before;
  if (held) {
    expect(h.scheduler.delays.at(-1)).toBe(runtime === "codex" ? CODEX_HOLD_MS : HOLD_MS);
    h.scheduler.advance(HOLD_MS);
  }
  expect((await response).status).toBe(200);
  return held ? "held" : "terminal";
}

/** Whether each of the project's recorded requests was held: `arrive` runs a hold out. */
function answerable(h: Harness, projectId = PROJECT): boolean[] {
  const state = h.engine.storage.projection<{
    requests: Record<string, { answerable: boolean; holdEndedAt?: string }>;
  }>(projectId)?.state;
  return Object.values(state?.requests ?? {}).map(
    (request) => request.answerable || request.holdEndedAt !== undefined,
  );
}

describe.each(RUNTIMES)("readers never hold a %s request", (runtime) => {
  it.each([
    ["a project stream opened with the CLI token", projectPath(), "cli"],
    ["a city stream opened with the CLI token", cityPath(PROJECT), "cli"],
    ["an agent feed opened with the CLI token", feedPath, "cli"],
    ["an agent feed opened by a browser session", feedPath, "session"],
    ["the plain attention feed of a browser session", "/v1/attention/events", "session"],
    [
      "a project stream of a browser session on another project",
      projectPath("unsorted"),
      "session",
    ],
  ])("%s", async (_name, path, credential) => {
    const h = boot();
    await stream(h, path, credential === "cli" ? cli() : browser(h));
    expect(await arrive(h, runtime)).toBe("terminal");
    expect(answerable(h)).toEqual([false]);
  });
});

describe.each(RUNTIMES)("a paired window and a %s request", (runtime) => {
  it("holds on a project stream of the requesting project", async () => {
    const h = boot();
    await stream(h, projectPath(), browser(h));
    expect(await arrive(h, runtime)).toBe("held");
    expect(answerable(h)).toEqual([true]);
  });

  it("holds on a city stream that selected the requesting project", async () => {
    const h = boot();
    await stream(h, cityPath(PROJECT), browser(h));
    expect(await arrive(h, runtime)).toBe("held");
    expect(answerable(h)).toEqual([true]);
  });

  it("holds when a second window is already on the requesting project", async () => {
    const h = boot();
    await stream(h, cityPath("unsorted"), browser(h));
    await stream(h, projectPath(), browser(h));
    expect(await arrive(h, runtime)).toBe("held");
  });

  it("holds on a city stream in the only project, with none selected", async () => {
    const h = bootSoleProject();
    await stream(h, cityPath(), browser(h));
    expect(await arrive(h, runtime)).toBe("held");
    expect(answerable(h, "unsorted")).toEqual([true]);
  });

  it("goes to the terminal when only the CLI watches the only project", async () => {
    const h = bootSoleProject();
    await stream(h, cityPath(), cli());
    expect(await arrive(h, runtime)).toBe("terminal");
  });

  it.each([
    ["project", projectPath()],
    ["city", cityPath(PROJECT)],
  ])("stops holding once the %s window has disconnected", async (_name, path) => {
    const h = boot();
    const res = await stream(h, path, browser(h));
    await res.body?.cancel();
    expect(await arrive(h, runtime)).toBe("terminal");
  });

  it("goes to the terminal when the only window is replaying history", async () => {
    const h = boot();
    await stream(h, `${projectPath()}?observer=true`, browser(h));
    await stream(h, `${cityPath(PROJECT)}&observer=true`, browser(h));
    expect(await arrive(h, runtime)).toBe("terminal");
    expect(answerable(h)).toEqual([false]);
    await stream(h, projectPath(), browser(h));
    expect(await arrive(h, runtime, { tool_use_id: "toolu_second" })).toBe("held");
  });

  it("holds nothing for a HEAD request, which reads no events", async () => {
    const h = boot();
    for (const path of [projectPath(), cityPath(PROJECT)]) {
      const res = await h.app.request(`${BASE}${path}`, { method: "HEAD", headers: browser(h) });
      expect(res.status).toBe(200);
    }
    expect(h.engine.hub.openStreams()).toBe(0);
    expect(await arrive(h, runtime)).toBe("terminal");
  });

  it("stops holding once the window is unpaired", async () => {
    const h = boot();
    await stream(h, cityPath(PROJECT), browser(h));
    h.pairing.unpairAll();
    expect(await arrive(h, runtime)).toBe("terminal");
  });

  it("stops counting a window that was cut off for not reading", async () => {
    const h = boot({ queueLimit: 1 });
    await stream(h, cityPath(PROJECT), browser(h));
    await ingest(
      h.app,
      Array.from({ length: 5 }, (_, i) => input(`more-${i}`)),
    );
    expect(await arrive(h, runtime)).toBe("terminal");
  });

  it("counts only the windows there when the hook arrived", async () => {
    const h = boot();
    const signal = new AbortController().signal;
    const handle = (raw: unknown) =>
      runtime === "claude-code" ? h.bridge.handle(raw, signal) : h.bridge.handleCodex(raw, signal);
    const hook = runtime === "claude-code" ? permissionHook() : codexPermissionHook();

    const response = handle(hook);
    const leave = h.engine.hub.addViewer({ view: "project", projectId: PROJECT });
    expect((await response)?.status).toBe(200);
    expect(h.scheduler.delays).toEqual([]);
    leave();

    const gone = h.engine.hub.addViewer({ view: "project", projectId: PROJECT });
    const second = handle(hook);
    gone();
    expect((await second)?.status).toBe(200);
    expect(h.scheduler.delays).toEqual([]);
  });
});

describe("the city window's filter", () => {
  it("holds Claude Code in every project it shows, and Codex in none without a selection", async () => {
    const h = boot();
    createProject(h.engine.storage, { id: "other", name: "Other", roots: [`${CWD}-other`] });
    await stream(h, cityPath(), browser(h));
    expect(await arrive(h, "claude-code")).toBe("held");
    expect(await arrive(h, "claude-code", { cwd: `${CWD}-other`, prompt_id: "other-prompt" })).toBe(
      "held",
    );
    expect(await arrive(h, "codex", { turn_id: "turn-demo" })).toBe("terminal");
    expect(await arrive(h, "codex", { cwd: `${CWD}-other`, turn_id: "turn-other" })).toBe(
      "terminal",
    );
  });

  it("holds Codex in the selected project only, while Claude Code is held wherever it is", async () => {
    const h = boot();
    await stream(h, cityPath("unsorted"), browser(h));
    expect(await arrive(h, "codex")).toBe("terminal");
    expect(await arrive(h, "claude-code")).toBe("held");
  });

  describe("and the only project of one's own", () => {
    const elsewhere = { cwd: "/somewhere/else" };

    it("holds Codex in it, with none selected, while the built-in one is empty", async () => {
      const h = boot();
      await stream(h, cityPath(), browser(h));
      expect(await arrive(h, "codex")).toBe("held");
      expect(answerable(h)).toEqual([true]);
    });

    it("goes to the terminal when something was recorded in the built-in one", async () => {
      const h = boot();
      await stream(h, cityPath(), browser(h));
      await ingest(h.app, [{ ...input("in-unsorted"), projectId: "unsorted" }]);
      expect(await arrive(h, "codex")).toBe("terminal");
    });

    it("sends a request of the empty built-in one to the terminal, and then its own too", async () => {
      const h = boot();
      await stream(h, cityPath(), browser(h));
      expect(await arrive(h, "codex", elsewhere)).toBe("terminal");
      expect(answerable(h, "unsorted")).toEqual([false]);
      expect(await arrive(h, "codex")).toBe("terminal");
    });

    it("goes to the terminal when the window has the empty built-in one selected", async () => {
      const h = boot();
      await stream(h, cityPath("unsorted"), browser(h));
      expect(await arrive(h, "codex")).toBe("terminal");
      expect(await arrive(h, "codex", elsewhere)).toBe("held");
    });
  });

  it("does not start a hold when the project is selected after the request arrived", async () => {
    const h = boot();
    createProject(h.engine.storage, { id: "other", name: "Other", roots: [`${CWD}-other`] });
    const first = await stream(h, cityPath(), browser(h));
    expect(await arrive(h, "codex")).toBe("terminal");
    await first.body?.cancel();
    await stream(h, cityPath(PROJECT), browser(h));
    expect(h.scheduler.delays).toEqual([]);
    expect(answerable(h)).toEqual([false]);
  });

  it("does not take a held request back when another project is selected", async () => {
    const h = boot();
    const first = await stream(h, cityPath(PROJECT), browser(h));
    const response = postCodexPermission(h.app, codexPermissionHook());
    await eventually(() => expect(h.scheduler.pending).toBe(1));
    await first.body?.cancel();
    await stream(h, cityPath("unsorted"), browser(h));
    expect(h.scheduler.pending).toBe(1);
    const [requestId] = Object.keys(
      h.engine.storage.projection<{ requests: Record<string, unknown> }>(PROJECT)?.state.requests ??
        {},
    );
    expect(h.bridge.decide(requestId ?? "", { behavior: "allow" })).toBe(true);
    expect((await response).status).toBe(200);
  });
});
