import { act, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { loadMoment } from "../../../../fixtures/moments/index.ts";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import {
  projectStateHash,
  REDUCER_VERSION,
  replay,
} from "../../../../packages/domain/src/reducer/index.ts";
import { storedEnvelopeSchemas } from "../../../../packages/protocol/src/index.ts";
import { at, eventLog, FakeCityEngine, SECRET, sse } from "../../test/data/fake-city-engine.ts";
import { App } from "../App.tsx";
import { getSoundscape } from "../audio/index.ts";
import { feedFocus } from "../city/crew/envelopes/feedFocus.ts";
import { fileScreenStore } from "../city/crew/file-screen/fileScreenStore.ts";
import { selectionStore } from "../city/interaction/selection.ts";
import type { StoredEnvelope } from "../data/domain.ts";
import { DEFAULT_PROJECT_ID, selectProject } from "../data/project.ts";
import { dataStore } from "../data/store.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import "../styles/tokens.css";
import { createCityPreview } from "./cityPreview.ts";

// M11.22: the all-project city, mounted in the test-hook build in place of the one-project view.
// The engine is scripted; all data is synthetic.

const audio = vi.hoisted(() => ({ cues: [] as string[] }));
vi.mock("../audio/backend.ts", () => ({
  createWebAudioBackend: () => ({
    async start() {},
    setVolume() {},
    playCue(cue: string) {
      audio.cues.push(cue);
    },
    startLoop() {},
    stopLoop() {},
    silence() {},
  }),
}));
vi.mock("../audio/loops.ts", () => ({ loadAmbientLoop: async () => new ArrayBuffer(0) }));

// The Everyday fixture names its Git events with the watcher's hash, and the watcher runs git.
vi.mock("../../../engine/src/sources/git/watcher.ts", () => ({
  shortHash: (text: string) => `${text.length}`,
}));

const pairing = vi.hoisted(() => {
  let state: { status: string; secret?: string } = { status: "paired", secret: "s3cret" };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next: { status: string; secret?: string }) {
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});
vi.mock("../pairing/session.tsx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../pairing/session.tsx")>();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    usePairing: () => ({
      state: useSyncExternalStore(pairing.subscribe, pairing.get),
      retry: () => {},
    }),
  };
});
vi.mock("../pairing/PairingNotice.tsx", () => ({ PairingNotice: () => <p>Not paired</p> }));

const WAIT = { timeout: 30_000 };
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

/**
 * The scripted city engine plus the routes the whole app also calls, and a count of the streams
 * that are open: the city stream, a project stream or the attention feed.
 */
function appEngine(engine = new FakeCityEngine()) {
  const feeds = new Set<AbortSignal>();
  const commands: Record<string, unknown>[] = [];
  const inputs = new Map<string, unknown>();
  let peak = 0;
  const open = () => engine.openStreams + feeds.size;
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), location.origin);
    const parts = url.pathname.split("/").slice(2).map(decodeURIComponent);
    const [area, id = "", leaf] = parts;
    if (url.pathname === "/v1/attention/events" && !url.searchParams.has("view")) {
      engine.requests.push({ url: String(input), headers: new Headers(init?.headers) });
      const signal = init?.signal as AbortSignal;
      signal.throwIfAborted();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          feeds.add(signal);
          const first = sse("snapshot", { projects: [], computedAt: at(30) });
          controller.enqueue(new TextEncoder().encode(first));
          signal.addEventListener("abort", () => {
            feeds.delete(signal);
            controller.error(new DOMException("aborted", "AbortError"));
          });
        },
      });
      peak = Math.max(peak, open());
      return new Response(body);
    }
    if (area === "projects" && leaf === "timelines") {
      const log = engine.log(id);
      const timeline = {
        id: `live:${id}`,
        kind: "live",
        projectId: id,
        firstSequence: 1,
        lastSequence: log.length,
        firstAt: log[0]?.receivedAt,
        lastAt: log.at(-1)?.receivedAt,
        eventCount: log.length,
      };
      return json({ projectId: id, timelines: [timeline] });
    }
    if (area === "timelines" && leaf === "state") {
      const projectId = id.slice("live:".length);
      const cursor = Number(url.searchParams.get("at"));
      const state = replay(projectId, engine.log(projectId).slice(0, cursor));
      return json({
        timelineId: id,
        at: state.head,
        cursor: state.head,
        reducerVersion: REDUCER_VERSION,
        stateHash: projectStateHash(state),
        state,
        attention: [],
        computedAt: at(30),
      });
    }
    if (area === "requests" && leaf === "input") {
      const held = inputs.get(`${url.searchParams.get("projectId")} ${id}`);
      return held === undefined ? new Response("{}", { status: 404 }) : json(held);
    }
    if (url.pathname === "/v1/commands") {
      commands.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return json({ command: { id: `c${commands.length}`, status: "delivered" } });
    }
    const response = await engine.fetch(input, init);
    peak = Math.max(peak, open());
    return response;
  };
  return {
    engine,
    commands,
    /** What the bridge holds for a project's request. */
    hold(projectId: string, requestId: string, command: string) {
      inputs.set(`${projectId} ${requestId}`, {
        requestId,
        projectId,
        sessionId: "s1",
        toolName: "Bash",
        toolInput: { command },
      });
    },
    fetch: fetcher,
    urls: () => engine.requests.map((r) => r.url),
    cityUrls: () => engine.requests.map((r) => r.url).filter((u) => u.includes("view=city")),
    open,
    peak: () => peak,
  };
}

const everyday = loadMoment("everyday");
const scored = everyday.events.filter((event) => event.atMs <= 30_000).map((event) => event.stored);
/** Which project each Everyday agent belongs to. */
const projectOfAgent = new Map(
  scored.flatMap((e) => (e.agentId === undefined ? [] : [[e.agentId, e.projectId] as const])),
);

/** Both Everyday projects at 00:30. */
function everydayEngine() {
  const engine = new FakeCityEngine();
  for (const project of everyday.projects) {
    engine.add(
      project.id,
      scored.filter((event) => event.projectId === project.id),
    );
    const held = engine.projects.get(project.id);
    if (held) held.name = project.name;
  }
  return appEngine(engine);
}

/** A project whose agent, session and request IDs are the same as every other one's. */
function twin(name: string) {
  const emit = eventLog(name);
  const ids = { agentId: "lead", sessionId: "s1" };
  const events = [
    emit(
      "agent.registered",
      { sourceAgentId: "lead", displayName: `${name} lead`, role: "dev", kind: "session" },
      ids,
    ),
    emit("session.started", { workingDirectory: `/synthetic/${name}` }, ids),
    emit(
      "request.opened",
      {
        requestId: "r1",
        kind: "permission",
        toolName: "Bash",
        inputPreview: JSON.stringify({ command: `echo ${name}` }),
      },
      { ...ids, sourceId: BRIDGE_SOURCE_ID },
    ),
  ];
  return { emit, ids, events };
}

function twins() {
  const harness = appEngine();
  const projects = { alpha: twin("alpha"), beta: twin("beta") };
  for (const [name, { events }] of Object.entries(projects)) {
    harness.engine.add(name, events);
    harness.hold(name, "r1", `echo exact-${name}`);
  }
  return { ...harness, projects };
}

/** A lead with a subagent, editing a file: the same IDs in every project. */
function crew(name: string) {
  const emit = eventLog(name);
  const agent = (id: string, displayName: string, kind: string, parentAgentId?: string) =>
    emit(
      "agent.registered",
      {
        sourceAgentId: id,
        displayName,
        role: "dev",
        kind,
        ...(parentAgentId === undefined ? {} : { parentAgentId }),
      },
      { agentId: id },
    );
  return [
    agent("lead", `${name} lead`, "session"),
    agent("helper", `${name} scout`, "subagent", "lead"),
    emit("session.started", {}, { agentId: "lead", sessionId: "s1" }),
    emit(
      "tool_call.started",
      { toolCallId: "t1", toolName: "Edit", filePaths: [`/synthetic/${name}/notes.md`] },
      { agentId: "lead", sessionId: "s1" },
    ),
  ];
}

const highlight = () =>
  (
    window as unknown as {
      __taskvilleCrewHighlight?: () => { parentId: string; familyIds: string[] } | null;
    }
  ).__taskvilleCrewHighlight?.();

const rows = () => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="agent-list"] [data-agent-id]'),
];
const projectsShown = () =>
  new Set(rows().flatMap((row) => projectOfAgent.get(row.dataset.agentId ?? "") ?? [])).size;
const card = () => document.querySelector('[data-testid="action-card"]');
const row = (name: RegExp) => page.getByRole("row", { name });

let view: Awaited<ReturnType<typeof render>> | undefined;
const viewport = { width: window.innerWidth, height: window.innerHeight };

async function mount(harness: { fetch: typeof fetch }) {
  vi.stubGlobal("fetch", harness.fetch);
  // The page's own root, which the stylesheet gives the whole window.
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <App />
    </StrictMode>,
    { container },
  );
}

beforeEach(async () => {
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
  pairing.set({ status: "paired", secret: SECRET });
  window.localStorage.removeItem("taskville.project");
  selectProject(DEFAULT_PROJECT_ID);
  selectionStore.select(null);
  attentionStore.setState({ ready: false, feed: {} });
  dataStore.getState().reset(DEFAULT_PROJECT_ID);
  audio.cues.length = 0;
  await page.viewport(1440, 900);
});

afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  getSoundscape().disable();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await page.viewport(viewport.width, viewport.height);
});

describe("the all-project city preview", () => {
  it("shows both projects and six agents over one subscription, also after a remount", async () => {
    const harness = everydayEngine();
    await mount(harness);

    await expect
      .poll(() => [projectsShown(), rows().length, harness.open()], WAIT)
      .toEqual([2, 6, 1]);

    expect(harness.peak()).toBe(1);
    expect(harness.urls().filter((u) => u.includes("/events?after="))).toEqual([]);
    expect(harness.urls().filter((u) => u === "/v1/attention/events")).toEqual([]);
    await expect
      .element(page.getByRole("status", { name: /agents? active, 2 need you/ }), WAIT)
      .toBeVisible();
    expect(document.title).toBe("(2) Taskville");
  });

  it("selects and answers by project and ID when every ID repeats", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    expect(new Set(rows().map((r) => r.dataset.agentId)).size).toBe(2);

    await row(/beta lead/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(card()?.textContent).not.toContain("alpha");
    await expect.poll(() => harness.cityUrls().at(-1), WAIT).toContain("selected=beta");

    const allow = page.getByRole("button", { name: "Allow once" });
    await expect.element(allow, WAIT).toBeEnabled();
    await allow.click();
    await expect.poll(() => card()?.getAttribute("data-state"), WAIT).toBe("sent");
    expect(harness.commands).toMatchObject([
      { type: "permission.decide", projectId: "beta", requestId: "r1" },
    ]);

    await row(/alpha lead/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-alpha");
    expect(card()?.getAttribute("data-state")).toBe("open");
    expect(card()?.textContent).not.toContain("beta");

    // What the card was told stays with its project.
    await row(/beta lead/).click();
    await expect.poll(() => card()?.getAttribute("data-state"), WAIT).toBe("sent");
    expect(harness.commands).toHaveLength(1);
    expect(harness.peak()).toBe(1);
    for (const bubble of document.querySelectorAll('[data-testid="quip-bubble"]')) {
      expect(bubble.textContent).not.toContain("echo");
    }
  });

  it("chimes once for a new live request, and never for what it reads to catch up", async () => {
    const harness = twins();
    const { alpha, beta } = harness.projects;
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await getSoundscape().enable();
    const request = (project: typeof alpha, agentId: string, requestId: string) => [
      project.emit(
        "agent.registered",
        { sourceAgentId: agentId, displayName: agentId, role: "dev", kind: "session" },
        { agentId },
      ),
      project.emit(
        "request.opened",
        { requestId, kind: "permission", toolName: "Bash" },
        { agentId, sourceId: BRIDGE_SOURCE_ID },
      ),
    ];

    // Reading what was already open makes no sound.
    await row(/beta lead/).click();
    await expect.poll(() => harness.cityUrls().at(-1), WAIT).toContain("selected=beta");
    await expect.poll(() => harness.open(), WAIT).toBe(1);
    expect(audio.cues).toEqual([]);

    act(() => harness.engine.publish(...request(alpha, "second", "r2")));
    await expect.poll(() => audio.cues, WAIT).toEqual(["chime"]);

    // Missed while disconnected: read from the timeline, so not announced.
    const reads = () => harness.engine.timelineUrls.length;
    const before = reads();
    act(() => {
      harness.engine.drop();
      harness.engine.append(...request(beta, "third", "r3"));
    });
    await expect.poll(() => rows().length, WAIT).toBe(4);
    expect(reads()).toBeGreaterThan(before);
    await expect.poll(() => document.title, WAIT).toBe("(4) Taskville");
    expect(audio.cues).toEqual(["chime"]);

    // The sounds of the project in the header work as today.
    const done = (taskId: string) =>
      storedEnvelopeSchemas["task.status_changed"].parse({
        ...beta.emit("agent.connected", {}, { agentId: "lead" }),
        type: "task.status_changed",
        payload: { status: "completed" },
        taskId,
      }) as StoredEnvelope;
    act(() => harness.engine.publish(done("k1")));
    await expect.poll(() => audio.cues, WAIT).toEqual(["chime", "tick"]);
    const read = reads();
    act(() => {
      harness.engine.drop();
      harness.engine.append(done("k2"));
    });
    await expect.poll(() => reads(), WAIT).toBeGreaterThan(read);
    await expect.poll(() => dataStore.getState().state?.tasks.k2?.status, WAIT).toBe("completed");
    expect(audio.cues).toEqual(["chime", "tick"]);
    expect(harness.peak()).toBe(1);
  });

  it("points the city's highlight, file screen and feed link at the right project", async () => {
    const harness = appEngine();
    harness.engine.add("alpha", crew("alpha"));
    harness.engine.add("beta", crew("beta"));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(4);
    // The project that did not get the plain ID.
    const scoped = rows().find(
      (r) => r.dataset.agentId !== "lead" && r.textContent?.includes("lead"),
    );
    const sceneId = scoped?.dataset.agentId ?? "";
    const name = scoped?.textContent?.includes("beta") ? "beta" : "alpha";

    await row(new RegExp(`${name} lead`)).click();
    await expect
      .poll(() => fileScreenStore.getSnapshot(), WAIT)
      .toEqual({ agentId: sceneId, path: `/synthetic/${name}/notes.md` });

    await page.getByRole("tab", { name: "Crew" }).click();
    await expect.poll(() => highlight()?.parentId, WAIT).toBe(sceneId);
    expect(highlight()?.familyIds).toHaveLength(2);
    for (const id of highlight()?.familyIds ?? []) expect(id).toContain(name);

    // What a clicked envelope asks for, in the city's IDs.
    act(() => feedFocus.request(sceneId, "envelope-1"));
    await expect
      .poll(
        () =>
          document.querySelector('[data-testid="agent-panel-tab-slot"]')?.getAttribute("data-tab"),
        WAIT,
      )
      .toBe("live");
  });

  it("watches History as an observer, with no way to answer", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/beta lead/).click();
    await expect.element(page.getByRole("button", { name: "Allow once" }), WAIT).toBeVisible();

    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.element(page.getByRole("slider", { name: "Timeline time" }), WAIT).toBeVisible();
    await expect.poll(() => harness.cityUrls().at(-1), WAIT).toContain("observer=true");
    await expect.poll(() => harness.open(), WAIT).toBe(1);
    // The recording is the selected agent's project, with its agent still selected.
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(card()?.textContent).toContain("echo beta");
    expect(rows().map((r) => r.dataset.agentId)).toEqual(["lead"]);
    for (const name of ["Allow once", "Deny", "Open session"]) {
      expect(page.getByRole("button", { name }).elements()).toEqual([]);
    }

    await page.getByRole("button", { name: "Return live" }).click();
    await expect.poll(() => harness.cityUrls().at(-1), WAIT).not.toContain("observer=true");
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(harness.peak()).toBe(1);
  });

  it("falls back to the one-project view on an engine without the city view", async () => {
    const harness = twins();
    harness.engine.old = true;
    await mount(harness);

    // Today's two streams: the project shown and the attention feed.
    await expect.poll(() => [rows().length, harness.open()], WAIT).toEqual([1, 2]);
    await expect
      .poll(() => harness.urls().some((u) => u.includes("/events?after=")), WAIT)
      .toBe(true);
    await expect.poll(() => harness.urls(), WAIT).toContain("/v1/attention/events");
    // The city was asked at mount only (twice at most: StrictMode mounts twice).
    const asked = harness.cityUrls().length;
    expect(asked).toBeLessThanOrEqual(2);
    await row(/lead/).click();
    await expect.element(page.getByRole("button", { name: "Allow once" }), WAIT).toBeVisible();
    expect([rows().length, harness.open()]).toEqual([1, 2]);
    expect(harness.cityUrls()).toHaveLength(asked);
  });

  it("closes the stream and empties what it held on unpair", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/beta lead/).click();
    await expect.poll(() => harness.open(), WAIT).toBe(1);

    act(() => pairing.set({ status: "unpaired" }));
    await expect.element(page.getByText("Not paired")).toBeVisible();
    await expect.poll(() => harness.open(), WAIT).toBe(0);
    expect(dataStore.getState().state).toBeNull();
    expect(attentionStore.getState().feed).toEqual({});
    expect(selectionStore.getSnapshot()).toBeNull();
    expect(document.title).toBe("Taskville");
  });

  it("empties what it held when the session is revoked", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/beta lead/).click();
    await expect.poll(() => card(), WAIT).not.toBeNull();

    act(() => {
      harness.engine.revoked = true;
      harness.engine.drop();
    });
    await expect.poll(() => [rows().length, card()], WAIT).toEqual([0, null]);
    expect(attentionStore.getState().feed).toEqual({});
    expect(dataStore.getState().state).toBeNull();
    expect(harness.open()).toBe(0);
  });

  it("changes nothing in an ordinary build", async () => {
    vi.stubEnv("VITE_TV_TEST_HOOKS", "");
    const harness = twins();
    await mount(harness);

    await expect.poll(() => [rows().length, harness.open()], WAIT).toEqual([1, 2]);
    expect(harness.cityUrls()).toEqual([]);
  });
});

describe("the events the city scene hears", () => {
  it("are the live ones, and never let one project act on another's", async () => {
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    // A registered agent has a name; one only seen connecting has none.
    const agent = (emit: typeof alpha, id: string) =>
      emit(
        "agent.registered",
        { sourceAgentId: id, displayName: id, role: "dev", kind: "session" },
        { agentId: id },
      );
    const unnamed = (emit: typeof alpha) => emit("agent.connected", {}, { agentId: "lead" });
    const tests = (emit: typeof alpha, failed: number) =>
      emit("test.result", { passed: 1, failed, skipped: 0 });
    const say = (to: string) => alpha("team.message", { to, kind: "message" }, { agentId: "lead" });
    const harness = appEngine();
    harness.engine.add("alpha", [unnamed(alpha), agent(alpha, "friend")]);
    harness.engine.add("beta", [unnamed(beta), agent(beta, "helper")]);
    vi.stubGlobal("fetch", harness.fetch);

    const preview = createCityPreview();
    const heard: StoredEnvelope[] = [];
    preview.scene.onEvent((event) => heard.push(event));
    const stop = preview.start(SECRET, () => {});
    const agents = () => Object.values(preview.scene.getState().state?.agents ?? {});
    try {
      await expect.poll(() => agents().length, WAIT).toBe(4);
      expect(heard).toEqual([]);
      // Two agents, one ID, no name: the project put in front of the ID is never shown.
      expect(
        agents()
          .filter((a) => a.id.includes("lead"))
          .map((a) => a.displayName ?? "")
          .sort(),
      ).toEqual(["", "lead"]);

      harness.engine.publish(tests(alpha, 1));
      harness.engine.publish(tests(beta, 0));
      // Alpha has no helper; beta's is not who it wrote to.
      harness.engine.publish(say("helper"));
      harness.engine.publish(say("friend"));
      await expect
        .poll(() => heard.map((e) => (e.type === "team.message" ? e.payload.to : e.type)), WAIT)
        .toEqual(["test.result", "test.result", "friend"]);
      const [red, green] = heard;
      expect(red?.agentId).toBeDefined();
      expect(green?.agentId).toBeDefined();
      expect(green?.agentId).not.toBe(red?.agentId);
    } finally {
      stop();
    }
  });
});
