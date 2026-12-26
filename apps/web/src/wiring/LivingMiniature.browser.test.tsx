import { Canvas } from "@react-three/fiber";
import { act, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { loadMoment } from "../../../../fixtures/moments/index.ts";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import {
  projectStateHash,
  REDUCER_VERSION,
  replay,
} from "../../../../packages/domain/src/reducer/index.ts";
import { storedEnvelopeSchemas } from "../../../../packages/protocol/src/index.ts";
import {
  at,
  eventLog,
  FakeCityEngine,
  isSnapshot,
  SECRET,
  sse,
} from "../../test/data/fake-city-engine.ts";
import { App } from "../App.tsx";
import { getSoundscape } from "../audio/index.ts";
import type { AgentView } from "../city/agents/types.ts";
import { crewAttribution } from "../city/crew/attention/attribution.ts";
import { envelopeFor } from "../city/crew/envelopes/envelopes.ts";
import { feedFocus } from "../city/crew/envelopes/feedFocus.ts";
import { fileScreenStore } from "../city/crew/file-screen/fileScreenStore.ts";
import { useQueuePage } from "../city/crew/teams/pages.ts";
import { dispatchQueue } from "../city/crew/teams/queue.ts";
import { TeamDecorations } from "../city/crew/teams/TeamDecorations.tsx";
import { selectionStore } from "../city/interaction/selection.ts";
import { movementLabels } from "../city/movement/labels.ts";
import type { StoredEnvelope } from "../data/domain.ts";
import {
  DEFAULT_PROJECT_ID,
  filterProject,
  projectSelection,
  selectProject,
} from "../data/project.ts";
import { type DataStore, dataStore } from "../data/store.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import { pickQuip } from "../quips/index.ts";
import "../styles/tokens.css";
import { createLiveCity } from "./liveCity.ts";

// M11.19: the city of all projects is the live view (first mounted for comparisons in M11.22).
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
  const costs: string[] = [];
  /** What a panel asked an agent's feed, and whether it still listens. */
  const panelFeeds: { project: string | null; signal: AbortSignal }[] = [];
  /** The recorded calls a panel's feed tells, and the bodies behind them. */
  const recorded: { agentId: string }[] = [];
  const bodies = new Map<string, unknown>();
  /** Held commands are answered only when let go. */
  let commandGate: Promise<void> = Promise.resolve();
  /** Held input reads are answered only when let go. */
  let inputGate: Promise<void> = Promise.resolve();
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
      await inputGate;
      const held = inputs.get(`${url.searchParams.get("projectId")} ${id}`);
      return held === undefined ? new Response("{}", { status: 404 }) : json(held);
    }
    // The engine keys cost by agent ID alone.
    if (area === "agents" && leaf === "cost") {
      costs.push(id);
      const tokens = { input: 1000, output: 200, cacheRead: 0, cacheCreation: 0 };
      return json({ tokens, costUsd: 1.5 });
    }
    if (area === "agents" && leaf === "feed") {
      const signal = init?.signal as AbortSignal;
      signal.throwIfAborted();
      panelFeeds.push({ project: url.searchParams.get("projectId"), signal });
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal.addEventListener("abort", () =>
            controller.error(new DOMException("aborted", "AbortError")),
          );
          for (const [at, call] of recorded.entries()) {
            if (call.agentId !== id) continue;
            const frame = `id: ${at + 1}\nevent: toolcall\ndata: ${JSON.stringify(call)}\n\n`;
            controller.enqueue(new TextEncoder().encode(frame));
          }
        },
      });
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    }
    if (area === "evidence") {
      const held = bodies.get(id);
      return held === undefined ? new Response("{}", { status: 404 }) : json(held);
    }
    if (url.pathname === "/v1/commands") {
      commands.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      await commandGate;
      return json({ command: { id: `c${commands.length}`, status: "delivered" } });
    }
    const response = await engine.fetch(input, init);
    peak = Math.max(peak, open());
    return response;
  };
  return {
    engine,
    commands,
    /** Leaves every read of a request's exact input unanswered until the returned call. */
    holdInputs() {
      let release = () => {};
      inputGate = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    holdCommands() {
      let release = () => {};
      commandGate = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    panelFeeds,
    /** A call an agent's feed tells of, with the input recorded for it. */
    told(agentId: string, toolCallId: string, toolName: string, file: string, input: object) {
      const reference = { id: `${toolCallId}:input`, status: "stored" };
      recorded.push({
        agentId,
        ...{ toolCallId, toolName, phase: "succeeded", filePaths: [file] },
        evidence: { input: reference, output: null },
      } as { agentId: string });
      const text = JSON.stringify(input);
      const said = { id: reference.id, toolCallId, part: "input", text, masks: [] };
      bodies.set(reference.id, { ...said, bytes: text.length, truncated: false });
    },
    /** The projects whose agent feeds are still listened to. */
    listening: () => panelFeeds.filter((f) => !f.signal.aborted).map((f) => f.project),
    /** The agent IDs whose cost was asked for. */
    costs,
    /** What the bridge holds for a project's request. */
    hold(projectId: string, requestId: string, command: string, sessionId = "s1") {
      inputs.set(`${projectId} ${requestId}`, {
        requestId,
        projectId,
        sessionId,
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

/** A registered session agent. */
const member = (emit: ReturnType<typeof eventLog>, id: string, displayName: string) =>
  emit(
    "agent.registered",
    { sourceAgentId: id, displayName, role: "dev", kind: "session" },
    { agentId: id },
  );

/** A new agent that asks for permission at once. */
const asks = (emit: ReturnType<typeof eventLog>, agentId: string, requestId: string) => [
  member(emit, agentId, agentId),
  emit(
    "request.opened",
    { requestId, kind: "permission", toolName: "Bash" },
    { agentId, sourceId: BRIDGE_SOURCE_ID },
  ),
];

const panelName = () =>
  document.querySelector('[data-testid="agent-panel-name"]')?.textContent ?? null;
const panelCost = () => document.querySelector('[data-testid="agent-panel-cost"]');
const panelTab = () =>
  document.querySelector('[data-testid="agent-panel-tab-slot"]')?.getAttribute("data-tab");

/** A lead with a subagent, editing a file: the same IDs in every project. */
function crew(name: string, emit = eventLog(name)) {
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

/** Everything that can be pressed along the top of the page. */
const controls = () =>
  [...document.querySelectorAll<HTMLElement>("button, select")].filter((element) => {
    const box = element.getBoundingClientRect();
    return box.height > 0 && box.top < 70;
  });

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
/** The row's own name: a helper's row also names its parent. */
const rowName = (r: HTMLElement) => r.querySelector("span")?.textContent ?? "";
const row = (name: RegExp) => page.getByRole("row", { name });

let view: Awaited<ReturnType<typeof render>> | undefined;
const viewport = { width: window.innerWidth, height: window.innerHeight };

/** A lead with one teammate and `count` tasks of their own, every title naming its project. */
function team(name: string, count: number, emit = eventLog(name)) {
  const teamId = "crew";
  const registered = (id: string, kind: "lead" | "teammate") =>
    emit(
      "agent.registered",
      { sourceAgentId: id, displayName: `${name} ${id}`, role: "dev", kind, teamId },
      { agentId: id },
    );
  const events = [
    registered("lead", "lead"),
    registered("mate", "teammate"),
    emit("team.started", { teamId, leadAgentId: "lead", name: `${name} harbour squad` }),
  ];
  for (let i = 1; i <= count; i++) {
    const taskId = `task-${String(i).padStart(2, "0")}`;
    const title = `${name} secret errand ${i}`;
    events.push(emit("task.created", { title }, { agentId: "lead", taskId, at: i }));
    events.push(emit("task.assigned", { agentIds: ["mate"] }, { agentId: "lead", taskId }));
  }
  return events;
}

/** A team page of the list or of the city, by the store it reads. */
function Pager({ store, id, name }: { store: DataStore; id: string; name: string }) {
  const { page: at, move } = useQueuePage(store, id);
  return (
    <button type="button" onClick={() => move(1)}>
      {name} {at}
    </button>
  );
}

const projectList = () => page.getByRole("combobox", { name: "Project" });

/** What the select would need to show its chosen option whole, against what it has. */
function optionFits(select: HTMLSelectElement): { needs: number; has: number } {
  const probe = select.cloneNode(false) as HTMLSelectElement;
  probe.append(new Option(select.selectedOptions[0]?.textContent ?? ""));
  Object.assign(probe.style, { position: "fixed", width: "auto", maxWidth: "none", flex: "none" });
  select.parentElement?.append(probe);
  const needs = probe.offsetWidth;
  probe.remove();
  return { needs, has: select.offsetWidth };
}

const ARCHIVE = "archive:5f0d0000-0000-4000-8000-000000000001";
const ARCHIVE_LABEL =
  "Everything the harbour restoration team did before the autumn storms of 2025";

/** One archive in every project: a copy of `project`'s record under its own ID. */
function withArchive(served: typeof fetch, project: string, label = ARCHIVE_LABEL): typeof fetch {
  return async (input, init) => {
    const asked = new URL(String(input), location.origin);
    const path = decodeURIComponent(asked.pathname);
    if (/^\/v1\/projects\/[^/]+\/timelines$/u.test(path)) {
      const body = (await (await served(input, init)).json()) as { timelines: object[] };
      const copy = {
        ...body.timelines[0],
        id: ARCHIVE,
        kind: "archive",
        archiveKind: "git",
        label,
      };
      return Response.json({ ...body, timelines: [...body.timelines, copy] });
    }
    if (!path.startsWith(`/v1/timelines/${ARCHIVE}/`)) return served(input, init);
    asked.pathname = asked.pathname.replace(
      encodeURIComponent(ARCHIVE),
      encodeURIComponent(`live:${project}`),
    );
    const body = (await (await served(asked, init)).json()) as object;
    return Response.json("timelineId" in body ? { ...body, timelineId: ARCHIVE } : body);
  };
}

async function mount(
  harness: { fetch: typeof fetch },
  { list = true, surface }: { list?: boolean; surface?: "watch" } = {},
) {
  vi.stubGlobal("fetch", harness.fetch);
  // The page's own root, which the stylesheet gives the whole window.
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <App {...(surface === undefined ? {} : { surface })} />
    </StrictMode>,
    { container },
  );
  // The agent list is a drawer at this size (M11.18), closed until asked for.
  if (list) await page.getByRole("button", { name: /^Agents \d+$/ }).click(WAIT);
}

beforeEach(async () => {
  pairing.set({ status: "paired", secret: SECRET });
  window.localStorage.removeItem("taskville.project");
  window.localStorage.removeItem("taskville.filter");
  filterProject(null);
  selectProject(DEFAULT_PROJECT_ID);
  selectionStore.select(null);
  attentionStore.setState({ ready: false, feed: {} });
  dataStore.getState().reset(DEFAULT_PROJECT_ID);
  audio.cues.length = 0;
  // The crew highlight and the walkers are read through their test hooks.
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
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

describe("the all-project city", () => {
  it("leaves History for a live alert of another project and resolves it before any answer", async () => {
    const harness = appEngine();
    // Both projects call their agent "lead" and their request "r1"; alpha's was answered.
    const alpha = twin("alpha");
    const beta = eventLog("beta");
    harness.engine.add("alpha", [
      ...alpha.events,
      alpha.emit(
        "request.resolved",
        { requestId: "r1", resolution: "answered_elsewhere" },
        { ...alpha.ids, sourceId: BRIDGE_SOURCE_ID },
      ),
    ]);
    harness.engine.add("beta", [
      member(beta, "lead", "beta lead"),
      beta("session.started", {}, { agentId: "lead", sessionId: "s1" }),
    ]);
    harness.hold("alpha", "r1", "echo exact-alpha");
    harness.hold("beta", "r1", "echo exact-beta");
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/alpha lead/).click();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.element(page.getByRole("slider", { name: "Timeline time" }), WAIT).toBeVisible();
    await expect.poll(() => rows().length, WAIT).toBe(1);

    const release = harness.holdInputs();
    act(() =>
      harness.engine.publish(
        beta(
          "request.opened",
          {
            requestId: "r1",
            kind: "permission",
            toolName: "Bash",
            inputPreview: JSON.stringify({ command: "echo beta" }),
          },
          { agentId: "lead", sessionId: "s1", sourceId: BRIDGE_SOURCE_ID },
        ),
      ),
    );
    await page.getByRole("button", { name: "Live: 1 needs you" }).click(WAIT);

    // Out of the recording, on beta's own request, with nothing to answer until its input shows.
    await expect.poll(() => document.querySelector('[title^="HISTORY"]'), WAIT).toBeNull();
    await expect.poll(() => card()?.textContent, WAIT).toContain("beta lead");
    expect(card()?.getAttribute("data-readonly")).not.toBe("true");
    const answers = () =>
      page
        .getByRole("button", { name: /^(Allow once|Deny)$/ })
        .elements()
        .filter((button) => !(button as HTMLButtonElement).disabled);
    expect(answers()).toEqual([]);
    expect(card()?.textContent).not.toContain("alpha");

    release();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(card()?.textContent).not.toContain("alpha");
    await expect.poll(() => answers().length, WAIT).toBeGreaterThan(0);
    expect(harness.commands).toEqual([]);
    // Nothing was chosen in the header, so the engine was told of no project.
    expect(harness.cityUrls().filter((url) => url.includes("selected="))).toEqual([]);
    expect(harness.peak()).toBe(1);
  });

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

  it("says one set of described words on labels, rows and row names, and hides them at once", async () => {
    // A walk shows only for agents who arrive after the first were placed, so one project is late.
    const harness = everydayEngine();
    const late = harness.engine.hold((url) => url.includes("lantern-shoal/snapshot"));
    await mount(harness);
    await expect.poll(() => [rows().length > 0, late.held() > 0], WAIT).toEqual([true, true]);
    late.release();
    const list = () => rows().map((r) => r.getAttribute("aria-label") ?? r.textContent ?? "");
    const text = () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="agent-label"], [data-testid="agent-list"] [role="row"]',
        ),
      ]
        .map((el) => `${el.getAttribute("aria-label") ?? ""} ${el.textContent}`)
        .join("\n");
    await expect.poll(projectsShown, WAIT).toBe(2);
    // Namesakes of both projects are told apart, and a guess stays a guess.
    await expect.poll(text, WAIT).toMatch(/Permission needed · Run “pnpm test -- canopy”/);
    // Start times are shown in the viewer's own time zone.
    expect(text()).toMatch(/Brindlefin \d\d:52/);
    // The fixture's times are long past, so most of them read as gone quiet.
    await expect.poll(text, WAIT).toMatch(/Possibly toward Test Lab · Possibly gone quiet/);
    expect(list()).toHaveLength(6);

    try {
      act(() => getSettingsStore().set("privacyMode", true));
      const panel = () =>
        [...document.querySelectorAll('[data-testid="agent-list"] [data-agent-id]')]
          .map((el) => el.textContent)
          .join("\n") +
        [...document.querySelectorAll('[data-testid="agent-label"]')]
          .map((el) => el.textContent)
          .join("\n");
      expect(panel()).toMatch(/Session \d/);
      expect(panel()).not.toMatch(/Brindlefin|index-scout|canopy|ridge|tidepool|windward|“/);
      await expect.element(row(/Session \d, Permission needed/).first(), WAIT).toBeVisible();
    } finally {
      act(() => getSettingsStore().set("privacyMode", false));
    }
    await expect.poll(text, WAIT).toMatch(/Brindlefin \d\d:52/);
  });

  it("keeps names hidden in History under privacy", async () => {
    await mount(everydayEngine());
    await expect.poll(projectsShown, WAIT).toBe(2);
    try {
      act(() => getSettingsStore().set("privacyMode", true));
      await page.getByRole("button", { name: "History", exact: true }).click();
      await expect.poll(() => rows().length, WAIT).toBeGreaterThan(0);
      const heard = () =>
        rows()
          .map((r) => r.textContent)
          .join("\n");
      await expect.poll(heard, WAIT).toMatch(/Session \d/);
      expect(heard()).not.toMatch(/Brindlefin|index-scout|canopy|ridge|tidepool|windward|“/);
    } finally {
      act(() => getSettingsStore().set("privacyMode", false));
    }
  });

  it("adds a failed turn's reason when the recent events arrive late", async () => {
    const harness = appEngine();
    const emit = eventLog("alpha");
    const ids = { agentId: "lead", sessionId: "s1" };
    const reason = { text: "API error: overloaded", masked: false, truncated: false };
    harness.engine.add("alpha", [
      member(emit, "lead", "alpha lead"),
      emit("session.started", {}, ids),
      emit("session.turn_failed", { reason }, ids),
    ]);
    // The recent events are read after the snapshot, and here they wait.
    const tail = harness.engine.hold((url) => url.includes("/timelines/"));
    await mount(harness);
    const heard = () =>
      rows()
        .map((r) => r.textContent)
        .join("\n");
    await expect.poll(heard, WAIT).toContain("Turn failed");
    await expect.poll(() => tail.held(), WAIT).toBeGreaterThan(0);
    expect(heard()).not.toContain("overloaded");

    tail.release();
    await expect.poll(heard, { timeout: 5_000 }).toContain("Turn failed · “API error: overloaded”");
  });

  it("never puts live words on a recording", async () => {
    const harness = appEngine();
    const logs = ["alpha", "beta"].map((name) => ({ name, emit: eventLog(name) }));
    for (const { name } of logs) harness.engine.add(name, crew(name));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(4);
    const heard = () =>
      rows()
        .map((r) => r.textContent)
        .join("\n");
    await page.getByRole("button", { name: "History", exact: true }).click();
    // The recording is up: the live rows say `notes.md` too.
    await expect.poll(() => document.querySelector('[title^="HISTORY"]'), WAIT).not.toBeNull();
    await expect.poll(heard, WAIT).toMatch(/notes\.md/);

    // Something new happens live, in both projects, while the recording is on screen.
    act(() => {
      for (const { name, emit } of logs) {
        // The log's numbering goes on from the events the engine holds.
        for (const _ of crew(name)) emit("agent.connected", {}, { agentId: "lead" });
        harness.engine.publish(
          emit(
            "tool_call.started",
            { toolCallId: "t2", toolName: "Edit", filePaths: [`/synthetic/${name}/later.ts`] },
            { agentId: "lead", sessionId: "s1" },
          ),
          ...asks(emit, "new", "r9"),
        );
      }
    });
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
    // A privacy change says every label's words again.
    act(() => getSettingsStore().set("privacyMode", true));
    act(() => getSettingsStore().set("privacyMode", false));
    expect(heard()).toMatch(/notes\.md/);
    expect(heard()).not.toMatch(/later\.ts/);
  });

  it("selects and answers by project and ID when every ID repeats", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    expect(new Set(rows().map((r) => r.dataset.agentId)).size).toBe(2);

    await row(/beta lead/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(card()?.textContent).not.toContain("alpha");
    expect(harness.cityUrls().filter((u) => u.includes("selected="))).toEqual([]);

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

  it("says a live wait as its recording would, where projects share the IDs (M11.18)", async () => {
    await page.viewport(1440, 900);
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await page.getByRole("button", { name: "Close the agent list" }).click();
    // The city keeps the plain ID for one project's "lead" and tells the other's apart.
    const scoped = () => rows().find((r) => r.dataset.agentId !== "lead")?.dataset.agentId ?? "";
    const own = scoped().includes("alpha") ? harness.projects.alpha : harness.projects.beta;
    expect(scoped()).not.toBe("");
    // A request ID whose line differs under the city's own ID, so that the two can be told apart.
    const quip = (agentId: string, eventId: string) =>
      pickQuip({ agentId, eventId, level: "needs_you", theme: "cyberpunk" });
    const id = Array.from({ length: 20 }, (_, i) => `fresh${i}`).find(
      (one) => quip("lead", one) !== quip(scoped(), one),
    ) as string;
    // A request that opens now, so that its quip is due.
    const now = (Date.now() - Date.parse(at(0))) / 1000;
    act(() =>
      harness.engine.publish(
        own.emit(
          "request.opened",
          { requestId: id, kind: "permission", toolName: "Bash" },
          { ...own.ids, sourceId: BRIDGE_SOURCE_ID, at: now },
        ),
      ),
    );
    const line = quip("lead", id);
    const said = () => document.querySelector('[data-testid="quip-bubble"]')?.textContent ?? "";
    await expect.poll(said, { timeout: 10_000 }).toContain(line);
  });

  it("chimes once for a new live request, and never for what it reads to catch up", async () => {
    const harness = twins();
    const { alpha, beta } = harness.projects;
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await getSoundscape().enable();
    // Reading what was already open makes no sound.
    await row(/beta lead/).click();
    await expect.poll(() => dataStore.getState().state?.projectId, WAIT).toBe("beta");
    await expect.poll(() => harness.open(), WAIT).toBe(1);
    expect(audio.cues).toEqual([]);

    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => audio.cues, WAIT).toEqual(["chime"]);

    // Missed while disconnected: read from the timeline, so not announced.
    const reads = () => harness.engine.timelineUrls.length;
    const before = reads();
    act(() => {
      harness.engine.drop();
      harness.engine.append(...asks(beta.emit, "third", "r3"));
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
    const scoped = rows().find((r) => r.dataset.agentId !== "lead" && rowName(r).includes("lead"));
    const sceneId = scoped?.dataset.agentId ?? "";
    const name = scoped && rowName(scoped).includes("beta") ? "beta" : "alpha";

    await row(new RegExp(`^${name} lead,`)).click();
    await expect
      .poll(() => fileScreenStore.getSnapshot(), WAIT)
      .toEqual({ agentId: sceneId, path: `/synthetic/${name}/notes.md` });

    await page.getByRole("tab", { name: "Crew" }).click();
    await expect.poll(() => highlight()?.parentId, WAIT).toBe(sceneId);
    expect(highlight()?.familyIds).toHaveLength(2);
    for (const id of highlight()?.familyIds ?? []) expect(id).toContain(name);

    // What a clicked envelope asks for, in the city's IDs.
    act(() => feedFocus.request(sceneId, "envelope-1"));
    await expect.poll(panelTab, WAIT).toBe("live");
  });

  it("moves the crew highlight to the next project's agent of the same ID", async () => {
    const harness = appEngine();
    harness.engine.add("alpha", crew("alpha"));
    harness.engine.add("beta", crew("beta"));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(4);
    const leads = rows().filter((r) => rowName(r).includes("lead"));
    const nameOf = (r: HTMLElement) => (rowName(r).includes("beta") ? "beta" : "alpha");
    // First the one that kept the plain ID.
    leads.sort((r) => (r.dataset.agentId === "lead" ? -1 : 1));
    for (const lead of leads.map((r) => ({ id: r.dataset.agentId, name: nameOf(r) }))) {
      await row(new RegExp(`^${lead.name} lead,`)).click();
      await expect.poll(panelName, WAIT).toBe(`${lead.name} lead`);
      await page.getByRole("tab", { name: "Crew" }).click();
      await expect.poll(() => highlight()?.parentId, WAIT).toBe(lead.id);
      act(() => selectionStore.select(null));
      await expect.poll(panelName, WAIT).toBeNull();
    }
  });

  it("keeps a raw ID that looks like a city ID apart, and names the holder of a request", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    // What the city would call beta's lead, if it did not mind.
    const odd = JSON.stringify(["beta", "lead"]);
    harness.engine.add("alpha", [
      member(alpha, "lead", "alpha lead"),
      member(alpha, odd, "impostor"),
    ]);
    harness.engine.add("beta", twin("beta").events);
    harness.hold("beta", "r1", "echo exact-beta");
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(3);
    expect(new Set(rows().map((r) => r.dataset.agentId)).size).toBe(3);

    await row(/beta lead/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(card()?.textContent).toContain("beta lead");
    expect(card()?.textContent).not.toContain("impostor");
    const allow = page.getByRole("button", { name: "Allow once" });
    await expect.element(allow, WAIT).toBeEnabled();
    await allow.click();
    await expect.poll(() => harness.commands, WAIT).toMatchObject([{ projectId: "beta" }]);

    for (const name of ["impostor", "alpha lead"]) {
      await row(new RegExp(`^${name},`)).click();
      await expect.poll(panelName, WAIT).toBe(name);
      await expect.poll(() => dataStore.getState().projectId, WAIT).toBe("alpha");
    }
  });

  it("keeps a clicked envelope's feed link for its own sender", async () => {
    const harness = appEngine();
    const alpha = twin("alpha");
    harness.engine.add("alpha", alpha.events);
    harness.engine.add("beta", [member(eventLog("beta"), "lead", "beta lead")]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/alpha lead/).click();
    await expect.poll(card, WAIT).not.toBeNull();
    const sender = selectionStore.getSnapshot() ?? "";

    // The card has the sidebar, so no panel is there to take the link yet.
    act(() => feedFocus.request(sender, "envelope-1", "call-1"));
    await row(/beta lead/).click();
    await expect.poll(panelName, WAIT).toBe("beta lead");
    expect(feedFocus.getSnapshot()?.agentId).toBe(sender);

    act(() =>
      harness.engine.publish(
        alpha.emit(
          "request.resolved",
          { requestId: "r1", resolution: "answered_elsewhere" },
          { ...alpha.ids, sourceId: BRIDGE_SOURCE_ID },
        ),
      ),
    );
    await row(/alpha lead/).click();
    await expect.poll(panelName, WAIT).toBe("alpha lead");
    await expect.poll(() => feedFocus.getSnapshot(), WAIT).toBeNull();
    expect(panelTab()).toBe("live");

    // A link made live means nothing to a recording.
    await page.getByRole("button", { name: "Settings" }).click();
    act(() => feedFocus.request(sender, "envelope-2"));
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.element(page.getByRole("slider", { name: "Timeline time" }), WAIT).toBeVisible();
    expect(feedFocus.getSnapshot()).toBeNull();
  });

  it("chimes for a project that is loaded while another is still being read", async () => {
    const harness = twins();
    const slow = harness.engine.hold((url) => url.includes("/projects/beta/snapshot"));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(1);
    await getSoundscape().enable();
    expect(audio.cues).toEqual([]);

    act(() => harness.engine.publish(...asks(harness.projects.alpha.emit, "second", "r2")));
    await expect.poll(() => audio.cues, WAIT).toEqual(["chime"]);

    // What beta was already waiting for is not news.
    act(() => slow.release());
    await expect.poll(() => rows().length, WAIT).toBe(3);
    await expect.poll(() => document.title, WAIT).toBe("(3) Taskville");
    expect(audio.cues).toEqual(["chime"]);
  });

  it("shows a cost only where the agent ID is one project's", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    harness.engine.add("alpha", [member(alpha, "lead", "alpha lead")]);
    harness.engine.add("beta", [member(beta, "other", "beta other")]);
    const slow = harness.engine.hold((url) => url.includes("/projects/beta/snapshot"));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(1);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

    // Until every project is read, the ID may be in two of them.
    await row(/alpha lead/).click();
    await expect.poll(panelName, WAIT).toBe("alpha lead");
    await settle();
    expect(panelCost()).toBeNull();

    act(() => slow.release());
    await expect.poll(panelCost, WAIT).not.toBeNull();

    act(() => harness.engine.publish(member(beta, "lead", "beta lead")));
    await expect.poll(() => rows().length, WAIT).toBe(3);
    await expect.poll(panelCost, WAIT).toBeNull();
    const asked = harness.costs.length;
    await row(/beta lead/).click();
    await expect.poll(panelName, WAIT).toBe("beta lead");
    await settle();
    expect(panelCost()).toBeNull();
    expect(harness.costs).toHaveLength(asked);
    await row(/beta other/).click();
    await expect.poll(panelCost, WAIT).not.toBeNull();
  });

  it("takes a cost away while a new project that may hold the ID is read", async () => {
    const harness = appEngine();
    harness.engine.add("alpha", [member(eventLog("alpha"), "lead", "alpha lead")]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(1);
    await row(/alpha lead/).click();
    await expect.poll(panelCost, WAIT).not.toBeNull();

    const slow = harness.engine.hold((url) => url.includes("/projects/beta/snapshot"));
    act(() => harness.engine.create("beta", [member(eventLog("beta"), "other", "beta other")]));
    await expect.poll(() => slow.held(), WAIT).toBeGreaterThan(0);
    await expect.poll(panelCost, WAIT).toBeNull();
    act(() => slow.release());
    await expect.poll(panelCost, WAIT).not.toBeNull();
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

    await page.getByRole("button", { name: /^Back to live/ }).click();
    await expect.poll(() => harness.cityUrls().at(-1), WAIT).not.toContain("observer=true");
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(harness.peak()).toBe(1);
  });

  it("carries the numbered request into History and back, by its own project (M11.18)", async () => {
    // Alpha is read first and keeps the ID both use, so beta's agent goes by project and ID.
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = twin("beta");
    const second = beta.emit(
      "request.opened",
      {
        requestId: "r2",
        kind: "permission",
        toolName: "Bash",
        inputPreview: JSON.stringify({ command: "echo second" }),
      },
      { ...beta.ids, sourceId: BRIDGE_SOURCE_ID },
    );
    harness.engine.add("alpha", [member(alpha, "lead", "alpha lead")]);
    harness.engine.add("beta", [...beta.events, second]);
    harness.hold("beta", "r1", "echo beta");
    harness.hold("beta", "r2", "echo second");
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    const scoped = JSON.stringify(["beta", "lead"]);
    // What a numbered card's click does: the older of the two.
    act(() => selectionStore.select(scoped, "r1"));
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo beta");

    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(card()?.textContent).toContain("echo beta");
    expect(card()?.textContent).not.toContain("echo second");

    act(() => selectionStore.select(null));
    await page.getByRole("button", { name: "Live: 1 needs you" }).click(WAIT);
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo beta");
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).not.toBe("true");
    expect(selectionStore.getSnapshot()).toBe(scoped);
    expect(selectionStore.getRequest()).toBe("r1");
  });

  it("keeps a closed numbered request's final state through History and back (M11.18)", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = twin("beta");
    const second = beta.emit(
      "request.opened",
      {
        requestId: "r2",
        kind: "permission",
        toolName: "Bash",
        inputPreview: JSON.stringify({ command: "echo second" }),
      },
      { ...beta.ids, sourceId: BRIDGE_SOURCE_ID },
    );
    // Both projects call their agent "lead" and their first request "r1".
    harness.engine.add("alpha", asks(alpha, "lead", "r1"));
    harness.engine.add("beta", [...beta.events, second]);
    harness.hold("beta", "r1", "echo beta");
    harness.hold("beta", "r2", "echo second");
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    const scoped = JSON.stringify(["beta", "lead"]);
    act(() => selectionStore.select(scoped, "r1"));
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo beta");
    const closed = "Answered in the terminal, or its turn ended.";
    act(() =>
      harness.engine.publish(
        beta.emit(
          "request.resolved",
          { requestId: "r1", resolution: "answered_elsewhere" },
          { ...beta.ids, sourceId: BRIDGE_SOURCE_ID },
        ),
      ),
    );
    await expect.poll(() => card()?.textContent, WAIT).toContain(closed);

    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(card()?.textContent).toContain("echo beta");
    await page.getByRole("button", { name: /^Back to live/ }).click(WAIT);

    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).not.toBe("true");
    await expect.poll(() => card()?.textContent, WAIT).toContain(closed);
    expect(card()?.textContent).not.toContain("echo second");
  });

  it("keeps the recorded requests in sight in History at 480 x 360 (M11.18)", async () => {
    await page.viewport(480, 360);
    const harness = appEngine();
    const alpha = eventLog("alpha");
    harness.engine.add("alpha", [...asks(alpha, "lead", "r1"), ...asks(alpha, "mate", "r2")]);
    harness.hold("alpha", "r1", "echo one");
    harness.hold("alpha", "r2", "echo two");
    await mount(harness);
    const slots = () => [
      ...document.querySelectorAll<HTMLElement>('[data-testid="compact-slots"] [data-request]'),
    ];
    await expect.poll(() => slots().length, WAIT).toBe(2);
    await page.getByRole("button", { name: "Close the agent list" }).click();
    await page.getByRole("button", { name: "History", exact: true }).click();
    const back = page.getByRole("button", { name: /^Back to live/ });
    await expect.element(back, WAIT).toBeVisible();
    await expect.poll(() => slots().length, WAIT).toBe(2);
    const region = document.querySelector('[data-testid="compact-slots"]') as HTMLElement;
    const timeline = document.querySelector('input[type="range"]')?.parentElement as HTMLElement;
    const box = region.getBoundingClientRect();
    // Room for a request at a time, the rest by scrolling, and clear of the recording's controls.
    expect(box.height).toBeGreaterThanOrEqual(80);
    expect(box.bottom).toBeLessThanOrEqual(timeline.getBoundingClientRect().top + 1);
    for (const slot of slots()) {
      slot.scrollIntoView({ block: "nearest" });
      const at = slot.getBoundingClientRect();
      const hit = document.elementFromPoint(at.left + at.width / 2, at.top + 20);
      expect(slot.contains(hit), slot.textContent ?? "").toBe(true);
    }
    expect(timeline.getBoundingClientRect().bottom).toBeLessThanOrEqual(360);
  });

  it("reads a number in the recording, leaves it for N, and closes what is on top first (M11.18)", async () => {
    await page.viewport(1440, 900);
    const harness = appEngine();
    // A request its card can open: it names its tool, and the bridge holds it.
    harness.engine.add("alpha", twin("alpha").events);
    harness.hold("alpha", "r1", "echo one");
    await mount(harness);
    await page.getByRole("button", { name: "Close the agent list" }).click();
    const recording = () => document.querySelector('[title^="HISTORY"]');
    const listed = () =>
      document.querySelector('[data-testid="agent-list"]')?.getClientRects().length ?? 0;
    const request = () => document.querySelector('[data-testid="agent-label"][data-request]');
    await expect.poll(request, WAIT).not.toBeNull();

    await userEvent.keyboard("h");
    await expect.poll(recording, WAIT).not.toBeNull();
    await userEvent.keyboard("l");
    await expect.poll(listed, WAIT).toBeGreaterThan(0);
    await userEvent.keyboard("{Escape}");
    await expect.poll(listed, WAIT).toBe(0);
    expect(recording()).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(recording, WAIT).toBeNull();

    await userEvent.keyboard("h");
    await expect.poll(recording, WAIT).not.toBeNull();
    await expect.poll(request, WAIT).not.toBeNull();
    await userEvent.keyboard("1");
    // The recorded card is read where it is: still in the recording, and nothing to answer.
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(recording()).not.toBeNull();

    await userEvent.keyboard("n");
    // Out of the recording, and the request looked up as it is now.
    await expect.poll(recording, WAIT).toBeNull();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo one");
    expect(card()?.getAttribute("data-readonly")).not.toBe("true");
  });

  it.each([
    [1190, 705, false, 1],
    [1190, 705, true, 1],
    [1440, 900, false, 4],
    [1440, 900, true, 4],
  ])(
    "fits five projects and long names in the header at %i x %i, one chosen: %s, long: %i (M11.18)",
    async (width, height, chosen, long) => {
      await page.viewport(width, height);
      const harness = appEngine();
      const names = [
        "Harbour Restoration and Lighthouse Maintenance Cooperative",
        "Kite Fen",
        "Orchard",
        "Quartz Yard",
        "Meadowlark",
      ];
      for (let i = 1; i < long; i++) names[i] = `${names[i]} Reclamation and Survey Works`;
      names.forEach((name, i) => {
        const id = `p${i}`;
        const emit = eventLog(id);
        harness.engine.add(id, asks(emit, "lead", `r${i}`));
        const held = harness.engine.projects.get(id);
        if (held) held.name = name;
      });
      await mount(harness);
      await expect.element(page.getByRole("button", { name: /^5 need you$/ }), WAIT).toBeVisible();
      await expect.poll(() => controls().length, WAIT).toBeGreaterThan(6);
      if (chosen) {
        await page.getByRole("button", { name: /^Harbour / }).click();
        await expect
          .element(page.getByRole("button", { name: "All projects" }), WAIT)
          .toBeVisible();
      }
      const shown = controls();
      for (const name of document.querySelectorAll<HTMLElement>('[data-slot="header"] bdi')) {
        // Only a long name may be shortened, and it says itself in full when pointed at.
        if ((name.textContent ?? "").length <= 10) {
          expect(name.scrollWidth, `${name.textContent} whole`).toBeLessThanOrEqual(
            name.clientWidth,
          );
        } else expect(name.closest("button")?.title).toBe(name.textContent);
      }
      for (const [i, one] of shown.entries()) {
        const a = one.getBoundingClientRect();
        const what = one.getAttribute("aria-label") ?? one.textContent;
        expect(a.left, `${what} inside`).toBeGreaterThanOrEqual(0);
        expect(a.right, `${what} inside`).toBeLessThanOrEqual(width);
        expect(a.width, `${what} wide`).toBeGreaterThanOrEqual(44);
        // A filter's name may be shortened; nothing else is cut.
        if (one.querySelector("bdi") === null) {
          expect(one.scrollWidth, `${what} whole`).toBeLessThanOrEqual(one.clientWidth);
        }
        for (const two of shown.slice(i + 1)) {
          const b = two.getBoundingClientRect();
          const apart =
            a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
          expect(apart, `${what} over ${two.getAttribute("aria-label") ?? two.textContent}`).toBe(
            true,
          );
        }
      }
    },
  );

  it.each([true, false])(
    "overlaps nothing at 1190 px with an open request in History, a long archive: %s (M11.18)",
    async (kept) => {
      await page.viewport(1190, 705);
      const harness = appEngine();
      const names = [
        "Harbour Restoration and Lighthouse Maintenance Cooperative",
        "Kite Fen",
        "Orchard",
        "Quartz Yard",
        "Meadowlark",
      ];
      names.forEach((name, i) => {
        const id = `p${i}`;
        const emit = eventLog(id);
        harness.engine.add(id, asks(emit, "lead", `r${i}`));
        const held = harness.engine.projects.get(id);
        if (held) held.name = name;
      });
      const archived = withArchive(harness.fetch, "p0");
      await mount({ ...harness, fetch: kept ? archived : harness.fetch });
      await expect.element(page.getByRole("button", { name: /^5 need you$/ }), WAIT).toBeVisible();
      await page.getByRole("button", { name: /^5 need you$/ }).click();
      await expect.poll(card, WAIT).not.toBeNull();
      await page.getByRole("button", { name: "History", exact: true }).click();
      const chip = () => document.querySelector<HTMLElement>('span[title^="HISTORY"]');
      if (kept) {
        await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
        await expect.poll(() => chip()?.title, WAIT).toContain(ARCHIVE_LABEL);
      } else await expect.poll(chip, WAIT).not.toBeNull();
      await expect.poll(card, WAIT).not.toBeNull();
      await new Promise((done) => setTimeout(done, 300));

      const shown = [
        ...document.querySelectorAll<HTMLElement>(
          "button, select, label, span[title^='HISTORY'], [data-testid='recorded-needs']",
        ),
        card() as HTMLElement,
      ].filter((element) => {
        const box = element.getBoundingClientRect();
        return box.height > 0 && box.top < 160 && !card()?.contains(element.parentElement);
      });
      const what = (e: HTMLElement) =>
        (e.getAttribute("aria-label") ?? e.getAttribute("title") ?? e.textContent ?? "").slice(
          0,
          40,
        );
      expect(shown.length).toBeGreaterThan(8);
      for (const [i, one] of shown.entries()) {
        const a = one.getBoundingClientRect();
        expect(a.left, `${what(one)} inside`).toBeGreaterThanOrEqual(0);
        expect(a.right, `${what(one)} inside`).toBeLessThanOrEqual(1190);
        for (const two of shown.slice(i + 1)) {
          if (one.contains(two) || two.contains(one)) continue;
          // Its own Close lies on the card, which keeps room for it.
          if (two === card() && what(one) === "Close") continue;
          const b = two.getBoundingClientRect();
          const apart =
            a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
          expect(apart, `${what(one)} over ${what(two)}`).toBe(true);
        }
      }
    },
  );

  it.each([
    ["its number", "beta", "alpha"],
    ["a click on its figure", "alpha", "beta"],
  ])("goes on with N from the recorded request opened by %s (M11.18)", async (way, of, next) => {
    await page.viewport(1440, 900);
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await page.getByRole("button", { name: "Close the agent list" }).click();
    // The filter says whose recording H opens (M11.19).
    act(() => filterProject(of));
    await userEvent.keyboard("h");
    await expect.poll(() => document.querySelector('[title^="HISTORY"]'), WAIT).not.toBeNull();
    // Both projects call their agent "lead" and their request "r1".
    await expect
      .poll(() => document.querySelector('[data-testid="agent-label"][data-request]'), WAIT)
      .not.toBeNull();
    if (way === "its number") await userEvent.keyboard("1");
    // The canvas names the person only, not a request.
    else act(() => selectionStore.select("lead"));
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(card()?.textContent).toContain(`echo ${of}`);

    await userEvent.keyboard("n");
    await expect.poll(() => card()?.textContent, WAIT).toContain(`echo exact-${next}`);
  });

  it.each([
    [480, 360],
    [390, 500],
    [320, 500],
    [900, 500],
  ])("keeps a long archive title clear of Back to live at %i x %i (M11.18)", async (...size) => {
    await page.viewport(...size);
    const harness = appEngine();
    harness.engine.add("alpha", asks(eventLog("alpha"), "lead", "r1"));
    await mount({ ...harness, fetch: withArchive(harness.fetch, "alpha") });
    await page.getByRole("button", { name: "Close the agent list" }).click();
    await page.getByRole("button", { name: "History", exact: true }).click();
    const chip = () => document.querySelector<HTMLElement>('span[title^="HISTORY"]');
    await expect.poll(chip, WAIT).not.toBeNull();
    const choice = page.getByLabelText("Timeline", { exact: true });
    await choice.selectOptions(ARCHIVE);
    await expect.poll(() => chip()?.title, WAIT).toContain(ARCHIVE_LABEL);
    await new Promise((done) => setTimeout(done, 300));
    const back = page.getByRole("button", { name: /^Back to live/ }).element();
    const pill = back.getBoundingClientRect();
    const beside = document.querySelectorAll<HTMLElement>(
      "[data-history-bar] > :not(button, label)",
    );
    for (const other of beside) {
      const box = other.getBoundingClientRect();
      // Given up where it does not fit; the choice says it too.
      if (box.width <= 1) continue;
      const apart =
        box.right <= pill.left ||
        pill.right <= box.left ||
        box.bottom <= pill.top ||
        pill.bottom <= box.top;
      expect(apart, `${other.outerHTML.slice(0, 60)} ${box.right} ${pill.left}`).toBe(true);
      expect(box.left).toBeGreaterThanOrEqual(0);
    }
    expect(choice.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
    // The whole of the moment shown is read in the controls: the row above cuts it short.
    const now = document.querySelector<HTMLElement>("[data-history-now]") as HTMLElement;
    const moment = document.querySelector<HTMLInputElement>("#history-time");
    expect(now.textContent).toBe(moment?.getAttribute("aria-valuetext"));
    expect(now.getBoundingClientRect().width).toBeGreaterThan(100);
    expect(now.scrollWidth).toBeLessThanOrEqual(now.clientWidth);
    const said = now.getBoundingClientRect();
    expect(now.contains(document.elementFromPoint(said.left + 4, said.top + 4))).toBe(true);
    expect(back.contains(document.elementFromPoint(pill.left + 12, pill.top + 12))).toBe(true);
  });

  it("opens Settings over the recording's row at desktop size (M11.18)", async () => {
    await page.viewport(1440, 900);
    const harness = appEngine();
    harness.engine.add("alpha", asks(eventLog("alpha"), "lead", "r1"));
    await mount({ ...harness, fetch: withArchive(harness.fetch, "alpha") });
    await page.getByRole("button", { name: "Close the agent list" }).click();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const panel = () => document.querySelector<HTMLElement>("#settings-panel-body");
    await expect.poll(panel, WAIT).not.toBeNull();
    const box = (panel() as HTMLElement).getBoundingClientRect();
    const under: string[] = [];
    for (let x = box.left + 6; x < box.right - 6; x += 12) {
      for (let y = box.top + 6; y < Math.min(box.bottom, 300); y += 12) {
        const hit = document.elementFromPoint(x, y);
        if (panel()?.contains(hit) !== true) under.push(`${x},${y} ${hit?.outerHTML.slice(0, 60)}`);
      }
    }
    expect(under).toEqual([]);
    // What stands in the header's row beside the open panel is still reached.
    for (const name of [/^Agents \d+$/, /^Settings$/]) {
      const at = page.getByRole("button", { name }).element();
      const { left, top, width, height } = at.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      expect(at.contains(hit), `${name}`).toBe(true);
    }
  });

  it("says so on an engine without the city view, and opens no second viewer", async () => {
    const harness = twins();
    harness.engine.old = true;
    await mount(harness, { list: false });

    await expect.element(page.getByText(/too old to show the city/), WAIT).toBeVisible();
    await expect.poll(() => harness.open(), WAIT).toBe(0);
    const asked = harness.urls();
    expect(asked.filter((u) => u.includes("/events?after="))).toEqual([]);
    expect(asked.filter((u) => u === "/v1/attention/events")).toEqual([]);
    expect(asked.filter((u) => u.includes("/snapshot"))).toEqual([]);
    expect(card()).toBeNull();
    expect(page.getByRole("button", { name: /^(Allow once|Deny)$/ }).elements()).toEqual([]);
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
});

/** Two projects at work, and somebody in beta asking. */
function neighbours() {
  const harness = appEngine();
  const alpha = eventLog("alpha");
  const beta = eventLog("beta");
  harness.engine.add("alpha", crew("alpha", alpha));
  // The asker's request can be answered here: its tool and session are recorded.
  const ids = { agentId: "asker", sessionId: "s1" };
  harness.engine.add("beta", [
    ...crew("beta", beta),
    member(beta, "asker", "asker"),
    beta("session.started", { workingDirectory: "/synthetic/beta" }, ids),
    beta(
      "request.opened",
      { requestId: "r1", kind: "permission", toolName: "Bash" },
      { ...ids, sourceId: BRIDGE_SOURCE_ID },
    ),
  ]);
  harness.hold("beta", "r1", "echo exact-beta");
  return Object.assign(harness, { alpha, beta });
}

const cardsAsking = (asking: boolean) =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="agent-label"]')].filter(
    (one) => (one.dataset.request !== undefined) === asking,
  );
/** Whose ordinary cards are drawn, and whose requests with their numbers. */
const drawnCards = () => ({
  ordinary: [...new Set(cardsAsking(false).map((one) => one.dataset.project))].sort(),
  asking: cardsAsking(true).map(
    (one) => `${one.dataset.project} ${one.querySelector("span span")?.textContent}`,
  ),
});
const EVERYONE = { ordinary: ["alpha", "beta"], asking: ["beta 1"] };
const ALPHA_ONLY = { ordinary: ["alpha"], asking: ["beta 1"] };
const BETA_ONLY = { ordinary: ["beta"], asking: ["beta 1"] };

const filterButton = (name: string) =>
  page
    .getByRole("group", { name: "Projects" })
    .getByRole("button", { name: new RegExp(`^Project ${name}(:|$)`) });
/** The filters that look chosen. */
const chosenFilters = () =>
  [...document.querySelectorAll('[role="group"][aria-label="Projects"] [aria-pressed="true"]')].map(
    (one) => one.querySelector("bdi")?.textContent,
  );
const allProjects = () => page.getByRole("button", { name: "All projects" });
const remembered = () => window.localStorage.getItem("taskville.filter");
/** The project the engine was last told about. */
const told = (harness: { cityUrls(): string[] }) =>
  new URL(harness.cityUrls().at(-1) ?? "", location.origin).searchParams.get("selected");

const footLine = () => document.querySelector('[data-testid="recent-line"]')?.textContent ?? "";
const closeList = () => page.getByRole("button", { name: "Close the agent list" }).click();
const openList = () => page.getByRole("button", { name: /^Agents \d+$/ }).click();

describe("the project filter", () => {
  it("limits ordinary work to one project, and keeps requests, numbers and the list", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    expect(chosenFilters()).toEqual([]);
    expect(allProjects().elements()).toEqual([]);
    // Beta's request is the latest of all, and the foot's line tells it.
    await expect.poll(footLine, WAIT).toContain("Project beta");

    await filterButton("alpha").click();
    await expect.poll(drawnCards, WAIT).toEqual(ALPHA_ONLY);
    expect(chosenFilters()).toEqual(["Project alpha"]);
    await expect.element(allProjects(), WAIT).toBeVisible();
    await expect.poll(() => told(harness), WAIT).toBe("alpha");
    // The foot's line tells what is shown.
    await expect.poll(footLine, WAIT).toContain("Project alpha");
    // The list still holds everyone, and the header counts them all.
    await openList();
    await expect.element(page.getByRole("button", { name: "Agents 5" }), WAIT).toBeVisible();
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();

    // A second click goes back.
    await filterButton("alpha").click();
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    expect(chosenFilters()).toEqual([]);
    expect(allProjects().elements()).toEqual([]);
    await expect.poll(() => told(harness), WAIT).toBeNull();

    // And so does "All projects".
    await filterButton("beta").click();
    await expect.poll(drawnCards, WAIT).toEqual(BETA_ONLY);
    await allProjects().click();
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    expect(chosenFilters()).toEqual([]);
    expect(harness.peak()).toBe(1);
  });

  it("changes only when the header changes it, whoever is chosen", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await row(/^alpha lead,/).click();
    await expect.poll(panelName, WAIT).toBe("alpha lead");
    await row(/^asker,/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");
    expect(harness.cityUrls().filter((u) => u.includes("selected="))).toEqual([]);
    expect(chosenFilters()).toEqual([]);

    await closeList();
    await filterButton("alpha").click();
    await expect.poll(() => told(harness), WAIT).toBe("alpha");
    const streams = harness.cityUrls().length;
    // Another project's person, from the whole list: their own project is read.
    await openList();
    await row(/^beta lead,/).click();
    await expect.poll(panelName, WAIT).toBe("beta lead");
    await expect.poll(() => dataStore.getState().state?.projectId, WAIT).toBe("beta");
    expect(chosenFilters()).toEqual(["Project alpha"]);

    // And another project's request is answered in that project, from here.
    await row(/^asker,/).click();
    const allow = page.getByRole("button", { name: "Allow once" });
    await expect.element(allow, WAIT).toBeEnabled();
    await allow.click();
    await expect.poll(() => harness.commands.length, WAIT).toBe(1);
    expect(harness.commands).toMatchObject([{ projectId: "beta", requestId: "r1" }]);
    expect(harness.cityUrls()).toHaveLength(streams);
    expect(chosenFilters()).toEqual(["Project alpha"]);
  });

  it("brings a remembered filter back, told to the engine from the first stream", async () => {
    window.localStorage.setItem("taskville.filter", "beta");
    const harness = neighbours();
    await mount(harness);
    await closeList();
    await expect.poll(drawnCards, WAIT).toEqual(BETA_ONLY);
    expect(chosenFilters()).toEqual(["Project beta"]);
    expect(harness.cityUrls()[0]).toContain("selected=beta");

    await allProjects().click();
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    expect(remembered()).toBeNull();
    await filterButton("alpha").click();
    await expect.poll(remembered, WAIT).toBe("alpha");
  });

  it("forgets a remembered filter whose project is not there", async () => {
    window.localStorage.setItem("taskville.filter", "gone");
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    expect(chosenFilters()).toEqual([]);
    expect(allProjects().elements()).toEqual([]);
    await expect.poll(remembered, WAIT).toBeNull();
    await expect.poll(() => told(harness), WAIT).toBeNull();
    expect(harness.open()).toBe(1);
  });

  it("lets go of a filter whose project is removed while it is chosen", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await filterButton("beta").click();
    await expect.poll(() => told(harness), WAIT).toBe("beta");
    act(() => {
      harness.engine.projects.delete("beta");
      harness.engine.drop();
    });
    await expect.poll(drawnCards, WAIT).toEqual({ ordinary: ["alpha"], asking: [] });
    expect(allProjects().elements()).toEqual([]);
    expect(remembered()).toBeNull();
  });

  it.each([
    [390, 844],
    [320, 700],
  ])("works the same on a phone, %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const harness = neighbours();
    await mount(harness, { list: false });
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    const list = page.getByRole("combobox", { name: "Project" });
    await expect.element(list, WAIT).toHaveValue("");

    await userEvent.selectOptions(list, "alpha");
    await expect.poll(drawnCards, WAIT).toEqual(ALPHA_ONLY);
    await expect.poll(() => told(harness), WAIT).toBe("alpha");
    // Every list of rows the city writes while it goes back.
    const written: string[][] = [];
    const off = movementLabels.subscribe(() =>
      written.push(movementLabels.getSnapshot().map((row) => row.name)),
    );
    // The list's first choice is the way back.
    await userEvent.selectOptions(list, "");
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    off();
    // The city that was taken away says nothing after the one that replaced it.
    const since = written.findIndex((names) => names.includes("beta scout"));
    expect(since).toBeGreaterThanOrEqual(0);
    const stale = written
      .slice(since)
      .filter((names) => names.length > 0 && !names.includes("beta scout"));
    expect(stale).toEqual([]);
  });

  it("works the same where the city cannot be drawn", async () => {
    const real = HTMLCanvasElement.prototype.getContext;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
      ...args: Parameters<typeof real>
    ) {
      return args[0] === "webgl2" ? null : real.apply(this, args);
    } as typeof real);
    try {
      const harness = neighbours();
      await mount(harness, { list: false });
      await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
      expect(document.querySelector("canvas")).toBeNull();
      await filterButton("alpha").click();
      await expect.poll(drawnCards, WAIT).toEqual(ALPHA_ONLY);
      await expect.element(page.getByRole("button", { name: "Agents 5" }), WAIT).toBeVisible();
      await openList();
      await expect.poll(() => rows().length, WAIT).toBe(5);
      await closeList();
      await allProjects().click();
      await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("review 396 and the small sizes", () => {
  it.each([
    [1440, 900],
    [390, 844],
  ])("offers a project made while the page is open at once, at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const harness = appEngine();
    // Nothing but the unused built-in project: no filter and no list yet.
    harness.engine.add("unsorted", [], true);
    await mount(harness, { list: false });
    await expect.poll(() => harness.open(), WAIT).toBe(1);
    await expect
      .element(page.getByRole("status", { name: /agents? active/ }), WAIT)
      .toBeInTheDocument();
    act(() => harness.engine.create("alpha", [member(eventLog("alpha"), "lead", "alpha lead")]));
    if (width >= 1190) {
      await filterButton("alpha").click(WAIT);
    } else {
      await expect.element(projectList(), WAIT).toBeVisible();
      await userEvent.selectOptions(projectList(), "alpha");
    }
    await expect.poll(() => told(harness), WAIT).toBe("alpha");
  });

  it("gives the city's task queue to the filtered project, one page with the list", async () => {
    const harness = appEngine();
    harness.engine.add("alpha", team("alpha", 8));
    harness.engine.add("beta", team("beta", 8));
    vi.stubGlobal("fetch", harness.fetch);
    const city = createLiveCity("browser");
    const stop = city.start(SECRET, () => {});
    const queues = (store: DataStore) => {
      const state = store.getState().state;
      return Object.keys(state?.teams ?? {}).map(
        (id) => state && dispatchQueue(state, id)[0]?.title,
      );
    };
    try {
      await expect
        .poll(() => queues(city.scene), WAIT)
        .toEqual(["alpha secret errand 1", "beta secret errand 1"]);
      await expect.poll(() => queues(city.drawn), WAIT).toEqual(queues(city.scene));
      filterProject("beta");
      expect(queues(city.drawn)).toEqual(["beta secret errand 1"]);
      expect(queues(city.scene)).toHaveLength(2);

      const id = Object.keys(city.drawn.getState().state?.teams ?? {})[0] ?? "";
      const pagers = await render(
        <>
          <Pager store={city.scene} id={id} name="list" />
          <Pager store={city.drawn} id={id} name="city" />
        </>,
      );
      await page.getByRole("button", { name: "list 0" }).click();
      await expect.element(page.getByRole("button", { name: "city 1" }), WAIT).toBeVisible();
      await pagers.unmount();
    } finally {
      stop();
    }
  });

  it("keeps the live row of whoever a filter still draws, one row each", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await filterButton("alpha").click();
    await expect.poll(drawnCards, WAIT).toEqual(ALPHA_ONLY);
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(5);
    // A walk is told by the drawn city alone.
    // Someone who arrives now walks in: only the drawn city can say so.
    const arrives = [
      member(harness.alpha, "late", "late tester"),
      harness.alpha("activity.started", { activity: "testing" }, { agentId: "late" }),
    ];
    act(() => harness.engine.publish(...arrives));
    const late = () => rows().find((r) => rowName(r) === "late tester")?.textContent ?? "";
    await expect.poll(late, WAIT).toMatch(/Toward Test Lab/);
    const ids = rows().map((r) => r.dataset.agentId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(6);
  });

  it("starts the recent line afresh when the filter changes", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    const tested = (emit: typeof alpha, at = 5) =>
      emit("test.result", { passed: 1, failed: 0, skipped: 0 }, { agentId: "lead", at });
    harness.engine.add("alpha", [member(alpha, "lead", "alpha lead")]);
    harness.engine.add("beta", [member(beta, "lead", "beta lead"), tested(beta)]);
    await mount(harness, { list: false });
    await expect.poll(footLine, WAIT).toContain("Project beta");

    // What was said while the sentence was held must not stand under another filter.
    const said: string[] = [];
    const watch = new MutationObserver(() => said.push(footLine()));
    act(() => harness.engine.publish(tested(alpha, 9)));
    await expect.poll(footLine, WAIT).toContain("Project alpha");
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    await filterButton("beta").click();
    await expect.poll(footLine, WAIT).toContain("Project beta");
    watch.disconnect();
    expect(footLine()).not.toContain("alpha");
    expect(said.filter((text) => text.includes("alpha"))).toEqual([]);
  });

  it("shows no task title or team name in the list's queues under privacy", async () => {
    const harness = appEngine();
    harness.engine.add("alpha", team("alpha", 8));
    await mount(harness);
    const queue = () => page.getByRole("region", { name: /^Team tasks/ });
    await expect.poll(() => queue().element().textContent, WAIT).toContain("alpha secret errand 1");
    act(() => getSettingsStore().set("privacyMode", true));
    try {
      const told = () =>
        [queue().element(), ...queue().element().querySelectorAll("*")]
          .map(
            (el) =>
              `${el.textContent} ${el.getAttribute("aria-label")} ${el.getAttribute("title")}`,
          )
          .join("\n");
      await expect.poll(told, WAIT).not.toContain("secret errand");
      expect(told()).not.toContain("harbour squad");
      expect(told()).not.toContain("task-0");
      // Status, count and paging stay.
      expect(queue().element().textContent).toContain("(claimed)");
      expect(queue().element().textContent).toContain("Page 1 of 2");
      await queue().getByRole("button", { name: "Next" }).click();
      expect(queue().element().textContent).toContain("Page 2 of 2");
      expect(told()).not.toContain("secret errand");
    } finally {
      getSettingsStore().set("privacyMode", false);
    }
  });

  it.each([
    [390, 844],
    [320, 640],
  ])("says the filter in the phone's list alone, %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const harness = neighbours();
    await mount(harness, { list: false });
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
    const camera = () => [...document.querySelectorAll('[aria-label="Camera"] button')];
    await expect.poll(() => camera().length, WAIT).toBeGreaterThan(3);
    const tops = () => Math.min(...camera().map((b) => b.getBoundingClientRect().top));
    const before = tops();
    const list = () => projectList().element() as HTMLSelectElement;
    // The first choice is all of them, readable in full.
    expect(list().options[0]?.textContent).toBe(width >= 390 ? "All projects" : "All");
    const fit = optionFits(list());
    expect(fit.has, "all projects readable").toBeGreaterThanOrEqual(fit.needs);

    await userEvent.selectOptions(projectList(), "alpha");
    await expect.poll(drawnCards, WAIT).toEqual(ALPHA_ONLY);
    await expect.element(projectList(), WAIT).toHaveValue("alpha");
    // No button over the city, and the camera keeps its corners.
    expect(allProjects().elements()).toEqual([]);
    expect(tops()).toBe(before);

    // With the connection lost the header says so, and the camera stands clear of it.
    act(() => {
      harness.engine.down = true;
      harness.engine.drop();
    });
    const banner = page.getByText(/^Connection lost|^Taskville cannot be reached/);
    await expect.element(banner, WAIT).toBeVisible();
    await expect
      .poll(() => tops() - banner.element().getBoundingClientRect().bottom, WAIT)
      .toBeGreaterThanOrEqual(0);

    await userEvent.selectOptions(projectList(), "");
    await expect.poll(drawnCards, WAIT).toEqual(EVERYONE);
  });
});

/** Whether a recording is shown, and who is in the list. */
const recording = () => document.querySelector('[title^="HISTORY"]') !== null;
const listed = () =>
  rows()
    .map((r) => r.querySelector("bdi")?.textContent ?? "")
    .sort();
const ALPHAS = ["alpha lead", "alpha scout"];
const BETAS = ["asker", "beta lead", "beta scout"];
const openHistory = () => page.getByRole("button", { name: "History", exact: true }).click(WAIT);
const backToLive = () => page.getByRole("button", { name: /^Back to live/u });
const box = (element: Element) => element.getBoundingClientRect();
const apart = (one: Element, other: Element) => {
  const a = box(one);
  const b = box(other);
  return a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
};
/** Whether a press in the middle of `element` reaches it. */
const reachable = (element: Element) => {
  const { left, top, width, height } = box(element);
  return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
};

describe("History of one project", () => {
  it("opens the filtered project's recording, whoever is open", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await filterButton("alpha").click();
    await openList();
    await row(/^asker,/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-beta");

    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await expect.poll(listed, WAIT).toEqual(ALPHAS);
    expect(chosenFilters()).toEqual(["Project alpha"]);
  });

  it("opens the recording of whoever is open where no filter is on", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await row(/^beta lead,/).click();
    await expect.poll(panelName, WAIT).toBe("beta lead");
    await openHistory();
    await expect.poll(listed, WAIT).toEqual(BETAS);
    expect(chosenFilters()).toEqual(["Project beta"]);
  });

  it.each(["alpha", "beta"])(
    "opens the project that changed last where nothing is chosen: %s",
    async (last) => {
      const harness = neighbours();
      await mount(harness);
      await expect.poll(() => rows().length, WAIT).toBe(5);
      const emit = last === "alpha" ? harness.alpha : harness.beta;
      act(() =>
        harness.engine.publish(
          emit("test.result", { passed: 1, failed: 0, skipped: 0 }, { agentId: "lead", at: 20 }),
        ),
      );
      await expect.poll(footLine, WAIT).toContain(`Project ${last}`);
      await openHistory();
      await expect.poll(listed, WAIT).toEqual(last === "alpha" ? ALPHAS : BETAS);
    },
  );

  it("changes whose recording it is from the header, and gives the live filter back", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await filterButton("alpha").click();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await openList();
    await expect.poll(listed, WAIT).toEqual(ALPHAS);

    await closeList();
    await filterButton("beta").click();
    await openList();
    await expect.poll(listed, WAIT).toEqual(BETAS);
    expect(recording()).toBe(true);
    expect(chosenFilters()).toEqual(["Project beta"]);
    // The live filter is what it was: the recording's choice is its own.
    expect(remembered()).toBe("alpha");

    await backToLive().click();
    await expect.poll(recording, WAIT).toBe(false);
    await expect.poll(() => chosenFilters(), WAIT).toEqual(["Project alpha"]);
    await expect.poll(() => told(harness), WAIT).toBe("alpha");
    await expect.poll(() => rows().length, WAIT).toBe(5);
    expect(harness.peak()).toBe(1);
  });

  it("has one way back to live, which says how many need you", async () => {
    const harness = neighbours();
    await mount(harness, { list: false });
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await expect.element(backToLive(), WAIT).toHaveTextContent("Back to live · 1 needs you");
    expect(page.getByRole("button", { name: /return live/i }).elements()).toEqual([]);
    act(() => harness.engine.publish(...asks(harness.alpha, "second", "r2")));
    await expect.element(backToLive(), WAIT).toHaveTextContent("Back to live · 2 need you");
  });

  it.each([
    [390, 844],
    [320, 640],
    [480, 360],
    [768, 1024],
  ])("keeps one calm row over the recording at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const harness = neighbours();
    await mount(harness, { list: false });
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await expect.element(backToLive(), WAIT).toBeVisible();
    // No column of chips: the bell counts what other projects need.
    expect(
      page.getByRole("button", { name: /Back to Unsorted|^Project \w+: \d/u }).elements(),
    ).toEqual([]);
    await expect
      .element(page.getByRole("button", { name: "Live: 1 needs you" }), WAIT)
      .toBeVisible();
    // The list says whose recording it is, and offers no view of all of them.
    const list = () => projectList().element() as HTMLSelectElement;
    await expect
      .poll(() => [...list().options].map((o) => o.value), WAIT)
      .toEqual(["alpha", "beta"]);
    // The time and the way back stand on one row, under the header, clear of each other.
    const time = () => document.querySelector('[title^="HISTORY"]') as HTMLElement;
    const back = () => backToLive().element() as HTMLElement;
    await expect
      .poll(
        () => box(back()).top < box(time()).bottom && box(time()).top < box(back()).bottom,
        WAIT,
      )
      .toBe(true);
    expect(box(time()).right).toBeLessThanOrEqual(box(back()).left);
    expect(box(back()).right).toBeLessThanOrEqual(width);
    expect(box(back()).height).toBeGreaterThanOrEqual(44);
    expect(time().scrollWidth, "the time is whole").toBeLessThanOrEqual(time().clientWidth);
    expect(time().scrollHeight, "the time is whole").toBeLessThanOrEqual(time().clientHeight);
    // One line or two, it stands in the middle of its box.
    const words = document.createRange();
    words.selectNodeContents(time());
    const above = words.getBoundingClientRect().top - box(time()).top;
    const below = box(time()).bottom - words.getBoundingClientRect().bottom;
    expect(Math.abs(above - below), "the time is centred").toBeLessThanOrEqual(3);
    // The recording is of another day, which is said with its time.
    expect(time().textContent).toContain(new Date("2026-10-30T10:00:00Z").toLocaleDateString());
    // And nothing stands empty between the list and the recording's controls.
    const under = () => document.querySelector("#history-time")?.parentElement as HTMLElement;
    const reading = () => document.querySelector('[data-testid="reading-list"]');
    if (height >= 540) {
      await expect
        .poll(() => box(under()).top - box(reading() as Element).bottom, WAIT)
        .toBeLessThanOrEqual(8);
      expect(box(under()).top - box(reading() as Element).bottom).toBeGreaterThanOrEqual(0);
    }
  });

  it("says a moment of today by its time of day alone on a phone (M11.19)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-30T18:00:00Z"));
    try {
      await page.viewport(390, 844);
      await mount(neighbours(), { list: false });
      await openHistory();
      const time = () => document.querySelector('[title^="HISTORY"]') as HTMLElement;
      await expect.poll(() => time()?.textContent, WAIT).toMatch(/^HISTORY/);
      const day = new Date("2026-10-30T10:00:00Z").toLocaleDateString();
      expect(time().textContent).not.toContain(day);
      expect(time().title).toContain(day);
    } finally {
      vi.useRealTimers();
    }
  });
});

// Stage B's evidence: what is open belongs to its own project, also where the IDs repeat.
describe("what is open and its project", () => {
  const allow = () => page.getByRole("button", { name: "Allow once" });
  const close = () => page.getByRole("button", { name: "Close", exact: true }).click(WAIT);
  const tab = (name: string) => page.getByRole("tab", { name }).click(WAIT);

  it("reads the open agent's feed from its own project, and closes it with the panel", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);

    await row(/^beta lead,/).click();
    await tab("Live");
    await expect.poll(() => harness.listening(), WAIT).toEqual(["beta"]);
    await tab("Files");
    await expect.poll(() => harness.listening(), WAIT).toEqual(["beta"]);

    // The same agent ID in the other project: the first feed is closed.
    await row(/^alpha lead,/).click();
    await expect.poll(() => harness.listening(), WAIT).toEqual(["alpha"]);
    await close();
    await expect.poll(() => harness.listening(), WAIT).toEqual([]);
    expect(harness.peak()).toBe(1);
  });

  it("asks nothing of another project's feed for the same agent in History", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await filterButton("beta").click();
    await openHistory();
    await expect.poll(() => listed(), WAIT).toEqual(BETAS);
    await openList();
    await row(/^beta lead,/).click();
    await expect.element(page.getByRole("tab", { name: "Live" }), WAIT).toBeVisible();
    await tab("Files");
    await expect
      .element(page.getByText("Files are not available for this history view."), WAIT)
      .toBeVisible();
    expect(harness.listening()).toEqual([]);
  });

  it("drops a recording that arrives after its project was left", async () => {
    await page.viewport(1440, 900);
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await closeList();
    await filterButton("alpha").click();
    const held = harness.engine.hold((url) => url.includes("live%3Aalpha/events"));
    await openHistory();
    await expect.poll(held.held, WAIT).toBe(1);

    await filterButton("beta").click();
    await expect.poll(() => harness.engine.aborted.join(), WAIT).toContain("live%3Aalpha/events");
    held.release();
    await expect.poll(() => projectSelection.getState().projectId, WAIT).toBe("beta");
    // The recording's button asks again, for the project now in view.
    expect(recording()).toBe(false);
    await openHistory();
    await expect.poll(() => listed(), WAIT).toEqual(BETAS);
  });

  it("keeps an answer that lands after another project was opened with its own request", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    const release = harness.holdCommands();
    await row(/beta lead/).click();
    await expect.element(allow(), WAIT).toBeEnabled();
    await allow().click();
    await expect.poll(() => harness.commands.length, WAIT).toBe(1);

    await row(/alpha lead/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-alpha");
    release();
    await expect.element(allow(), WAIT).toBeEnabled();
    expect(card()?.getAttribute("data-state")).toBe("open");

    await row(/beta lead/).click();
    await expect.poll(() => card()?.getAttribute("data-state"), WAIT).toBe("sent");
    expect(harness.commands).toMatchObject([{ projectId: "beta", requestId: "r1" }]);
  });

  it("takes an open card and its answer away on unpair", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/beta lead/).click();
    await expect.element(allow(), WAIT).toBeEnabled();

    act(() => pairing.set({ status: "unpaired" }));
    await expect.element(page.getByText("Not paired")).toBeVisible();
    expect(card()).toBeNull();
    expect(allow().elements()).toEqual([]);
    await userEvent.keyboard("1{Enter}");
    expect(harness.commands).toEqual([]);
    await expect.poll(() => harness.open(), WAIT).toBe(0);
  });

  it("stops one project's actions while it is offline, keeps its scene and says so", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/alpha lead/).click();
    await expect.element(allow(), WAIT).toBeEnabled();

    harness.engine.fail(
      (url) => isSnapshot(url) && url.includes("/alpha/"),
      () => new Response("{}", { status: 503 }),
      1_000,
    );
    act(() => harness.engine.gap("alpha"));
    await expect.poll(() => card()?.textContent, WAIT).toContain("Not connected to Taskville");
    for (const button of allow().elements()) expect(button).toBeDisabled();
    expect(rows()).toHaveLength(2);

    // The other project goes on.
    await row(/beta lead/).click();
    await expect.element(allow(), WAIT).toBeEnabled();
    expect(card()?.textContent).not.toContain("Not connected");
  });

  it("catches up, over one stream, when a hidden tab resumes", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    let visibility = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    try {
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        harness.engine.drop();
        harness.engine.append(...asks(harness.alpha, "second", "r2"));
      });
      visibility = "visible";
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await expect.poll(() => rows().length, WAIT).toBe(6);
      await expect.poll(() => harness.open(), WAIT).toBe(1);
      expect(harness.peak()).toBe(1);
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
  });
});

describe("review of stage B", () => {
  /** Every text drawn on a canvas from now on: the city's words are sprites. */
  function drawnText() {
    const texts: string[] = [];
    const real = CanvasRenderingContext2D.prototype.fillText;
    const spy = vi.spyOn(CanvasRenderingContext2D.prototype, "fillText");
    onTestFinished(() => spy.mockRestore());
    spy.mockImplementation(function (
      this: CanvasRenderingContext2D,
      ...args: Parameters<typeof real>
    ) {
      texts.push(args[0]);
      real.apply(this, args);
    });
    return texts;
  }

  it("keeps the team of whoever a filter draws, and only its project's queues at Dispatch", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const mate = { agentId: "mate", sessionId: "s2" };
    harness.engine.add("alpha", [
      ...team("alpha", 2, alpha),
      alpha("session.started", { workingDirectory: "/synthetic/alpha" }, mate),
      alpha("request.opened", { requestId: "r2", kind: "permission", toolName: "Bash" }, mate),
    ]);
    harness.engine.add("beta", team("beta", 2));
    vi.stubGlobal("fetch", harness.fetch);
    const texts = drawnText();
    filterProject("beta");
    const city = createLiveCity("browser");
    const stop = city.start(SECRET, () => {});
    try {
      const sceneId = (id: string) =>
        Object.keys(city.scene.getState().state?.agents ?? {}).find((key) => {
          const ref = city.ref(key);
          return ref?.projectId === "alpha" && ref.id === id;
        });
      await expect.poll(() => sceneId("lead"), WAIT).toBeDefined();
      const lead = sceneId("lead") as string;
      // The teammate asks, so is drawn; their lead is drawn once opened.
      selectionStore.select(lead);
      const dots = () => {
        const { state, attention } = city.drawn.getState();
        if (state === null) return undefined;
        const { agents, teams } = state;
        return crewAttribution({ agents, teams, attention }).dots[lead];
      };
      await expect.poll(dots, WAIT).toEqual([sceneId("mate")]);

      const views: AgentView[] = Object.values(city.drawn.getState().state?.agents ?? {}).map(
        (agent) => ({
          id: agent.id,
          kind: agent.kind,
          ...(agent.teamId === undefined ? {} : { teamId: agent.teamId }),
          activity: "idle",
          placement: { x: 0, y: 0, z: 0, heading: 0 },
        }),
      );
      const canvas = await render(
        <div style={{ width: 320, height: 240 }}>
          <Canvas frameloop="never">
            <TeamDecorations surface="browser" views={views} store={city.drawn} />
          </Canvas>
        </div>,
      );
      await expect.poll(() => texts, WAIT).toContain("beta secret errand 1");
      expect(texts.filter((text) => /alpha (secret|harbour)/u.test(text))).toEqual([]);
      await canvas.unmount();
    } finally {
      stop();
      vi.restoreAllMocks();
    }
  });

  const choose = async (project: string) => {
    if (window.innerWidth >= 1190) await filterButton(project).click(WAIT);
    else await userEvent.selectOptions(projectList(), project);
  };
  const cannotRead = () => new Response("{}", { status: 503 });
  const failed = () => page.getByText("Could not load this recording.");

  it.each([
    [1440, 900],
    [390, 844],
    [320, 640],
  ])(
    "stays in History when the next project's recording cannot be read, at %i x %i",
    async (width, height) => {
      await page.viewport(width, height);
      const harness = neighbours();
      await mount(harness, { list: false });
      await expect.element(backToLive()).not.toBeInTheDocument();
      await expect.poll(() => harness.open(), WAIT).toBe(1);
      await choose("alpha");
      await openHistory();
      await expect.poll(recording, WAIT).toBe(true);

      harness.engine.fail((url) => url.includes("live%3Abeta/events"), cannotRead, 1);
      await choose("beta");
      await expect.element(failed(), WAIT).toBeVisible();
      // Still in History, with nothing of the last recording under the new name.
      expect(recording()).toBe(false);
      expect(harness.cityUrls().at(-1)).toContain("observer=true");
      await expect.element(backToLive()).toBeVisible();
      expect(document.body.textContent).not.toContain("alpha lead");
      expect(rows()).toEqual([]);
      const again = page.getByRole("button", { name: "Try again" });
      for (const one of [failed().element(), again.element()]) {
        expect(apart(one, backToLive().element()), one.textContent ?? "").toBe(true);
      }
      expect(reachable(again.element())).toBe(true);
      expect(reachable(backToLive().element())).toBe(true);

      await again.click();
      await expect.poll(recording, WAIT).toBe(true);
      await openList();
      await expect.poll(listed, WAIT).toEqual(BETAS);
    },
  );

  it("can choose another recording after one could not be read", async () => {
    const harness = neighbours();
    await mount(harness, { list: false });
    await choose("alpha");
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    harness.engine.fail((url) => url.includes("live%3Abeta/events"), cannotRead, 1);
    await choose("beta");
    await expect.element(failed(), WAIT).toBeVisible();
    await choose("alpha");
    await expect.poll(recording, WAIT).toBe(true);
    await expect.element(failed()).not.toBeInTheDocument();
    await openList();
    await expect.poll(listed, WAIT).toEqual(ALPHAS);
  });

  it("stays live when the first recording cannot be read, also another project's", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await row(/^beta lead,/).click();
    await row(/^beta lead,/).click();
    act(() => selectionStore.select(null));
    act(() =>
      harness.engine.publish(
        harness.alpha("test.result", { passed: 1, failed: 0, skipped: 0 }, { at: 20 }),
      ),
    );
    await closeList();
    harness.engine.fail((url) => url.includes("live%3Aalpha/events"), cannotRead, 1);
    await openHistory();
    await expect.element(page.getByText("Could not load recording."), WAIT).toBeVisible();
    expect(recording()).toBe(false);
    await expect.element(backToLive()).not.toBeInTheDocument();
    await expect.poll(() => harness.cityUrls().at(-1), WAIT).not.toContain("observer=true");
  });

  // A source's clock can be far ahead: only the engine's own times order the projects.
  it.each(["read", "not read"])(
    "opens the project the engine heard last, with its latest events %s",
    async (tail) => {
      const harness = appEngine();
      const alpha = eventLog("alpha");
      const beta = eventLog("beta");
      const joins = { sourceAgentId: "lead", role: "dev", kind: "session" } as const;
      harness.engine.add("alpha", [
        alpha(
          "agent.registered",
          { ...joins, displayName: "alpha lead" },
          { agentId: "lead", at: 5, occurred: 100_000 },
        ),
      ]);
      harness.engine.add("beta", [
        beta(
          "agent.registered",
          { ...joins, displayName: "beta lead" },
          { agentId: "lead", at: 20 },
        ),
      ]);
      const held =
        tail === "not read"
          ? harness.engine.hold((url) => url.includes("/events?") && url.includes("limit="))
          : undefined;
      await mount(harness, { list: false });
      await openList();
      await expect.poll(() => rows().length, WAIT).toBe(2);
      await closeList();
      await openHistory();
      await expect.poll(recording, WAIT).toBe(true);
      await openList();
      await expect.poll(listed, WAIT).toEqual(["beta lead"]);
      held?.release();
    },
  );

  it.each([
    [1440, 900],
    [390, 844],
  ])(
    "offers a project the city holds though the list cannot be read again, at %i x %i",
    async (width, height) => {
      await page.viewport(width, height);
      const harness = appEngine();
      harness.engine.add("unsorted", [], true);
      await mount(harness, { list: false });
      await expect.poll(() => harness.open(), WAIT).toBe(1);
      await expect
        .element(page.getByRole("status", { name: /agents? active/ }), WAIT)
        .toBeInTheDocument();
      harness.engine.fail((url) => url.endsWith("/v1/projects"), cannotRead, 1_000);
      act(() => harness.engine.create("alpha", [member(eventLog("alpha"), "lead", "alpha lead")]));
      if (width < 1190) await expect.element(projectList(), WAIT).toBeVisible();
      await choose("alpha");
      await expect.poll(() => told(harness), WAIT).toBe("alpha");
    },
  );

  it.each([
    [768, 1024],
    [390, 844],
    [360, 740],
    [320, 640],
  ])("keeps the timeline choice and Back to live apart at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const harness = appEngine();
    harness.engine.add("alpha", asks(eventLog("alpha"), "lead", "r1"));
    await mount({ ...harness, fetch: withArchive(harness.fetch, "alpha") }, { list: false });
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    const choice = page.getByLabelText("Timeline", { exact: true });
    await choice.selectOptions(ARCHIVE);
    const chip = () => document.querySelector('span[title^="HISTORY"]') as HTMLElement;
    await expect.poll(() => chip()?.title, WAIT).toContain(ARCHIVE_LABEL);
    const back = () => backToLive().element();
    await expect.poll(() => apart(choice.element(), back()), WAIT).toBe(true);
    expect(apart(chip(), back()), "the time").toBe(true);
    expect(reachable(choice.element()), "the choice").toBe(true);
    expect(reachable(back()), "the way back").toBe(true);
    await choice.click();
    await userEvent.keyboard("{Escape}");
    await expect.poll(recording, WAIT).toBe(true);
    await backToLive().click();
    await expect.poll(recording, WAIT).toBe(false);
  });
});

describe("review of stage C", () => {
  const joins = { role: "dev", kind: "session" } as const;

  it("opens the project whose event the city applied last, its recent events not read", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    harness.engine.add("alpha", [
      alpha(
        "agent.registered",
        { ...joins, sourceAgentId: "lead", displayName: "alpha lead" },
        { agentId: "lead", at: 5 },
      ),
    ]);
    harness.engine.add("beta", [
      beta(
        "agent.registered",
        { ...joins, sourceAgentId: "lead", displayName: "beta lead" },
        { agentId: "lead", at: 20 },
      ),
    ]);
    const held = harness.engine.hold((url) => url.includes("/events?") && url.includes("limit="));
    await mount(harness, { list: false });
    await openList();
    await expect.poll(() => rows().length, WAIT).toBe(2);
    // Heard by the city after the list was read, and after beta's.
    act(() =>
      harness.engine.publish(
        alpha(
          "tool_call.started",
          { toolCallId: "t9", toolName: "Bash", summary: "weigh the kites" },
          { agentId: "lead", sessionId: "s1", at: 40 },
        ),
      ),
    );
    await expect
      .poll(
        () =>
          rows()
            .map((r) => r.textContent)
            .join(),
        WAIT,
      )
      .toContain("kites");
    await closeList();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await openList();
    await expect.poll(listed, WAIT).toEqual(["alpha lead"]);
    held.release();
  });

  it.each([
    [1440, 900, true],
    [1440, 900, false],
  ])(
    "offers an Unsorted that has said something, the list never read (%i x %i, %s)",
    async (width, height, active) => {
      await page.viewport(width, height);
      const harness = appEngine();
      const stray = eventLog("unsorted");
      harness.engine.add(
        "unsorted",
        active
          ? [member(stray, "lead", "stray lead"), stray("agent.connected", {}, { agentId: "lead" })]
          : [],
        true,
      );
      harness.engine.add("alpha", [member(eventLog("alpha"), "lead", "alpha lead")]);
      harness.engine.add("beta", [member(eventLog("beta"), "lead", "beta lead")]);
      harness.engine.fail(
        (url) => url.endsWith("/v1/projects"),
        () => new Response("{}", { status: 503 }),
        1_000,
      );
      await mount(harness, { list: false });
      await expect.element(filterButton("alpha"), WAIT).toBeVisible();
      await expect.element(filterButton("beta"), WAIT).toBeVisible();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(filterButton("unsorted").query() !== null).toBe(active);
    },
  );
});

describe("the pictures of stage B", () => {
  const COMMAND = "pnpm test -- canopy";
  const NAME = "Brindlefin the cartographer";
  /** A lead with a request whose command the city can say. */
  function waiting() {
    const harness = appEngine();
    const emit = eventLog("kite-fen");
    // Namesakes, so that the card says which one by its start time.
    harness.engine.add("kite-fen", [
      // A long name and a namesake: who, where and how long take two lines of the card.
      member(emit, "lead", NAME),
      member(emit, "second", NAME),
      emit(
        "request.opened",
        {
          requestId: "r1",
          kind: "permission",
          toolName: "Bash",
          inputPreview: JSON.stringify({ command: COMMAND }),
        },
        { agentId: "lead", sourceId: BRIDGE_SOURCE_ID },
      ),
    ]);
    return harness;
  }
  const chip = () => document.querySelector('span[title^="HISTORY"]') as HTMLElement;
  async function recorded(harness: ReturnType<typeof appEngine>) {
    await mount(harness, { list: false });
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
  }

  it.each([
    [480, 360],
    [667, 375],
    [320, 480],
  ])("shows a recorded request's words whole at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    await recorded(waiting());
    const slots = () => document.querySelector('[data-testid="compact-slots"]') as HTMLElement;
    const card = () => slots()?.querySelector("[data-card]") as HTMLElement;
    await expect.poll(() => card()?.textContent, WAIT).toContain(COMMAND);
    /** How far what the card says reaches past the card, or the card past its row. */
    const cut = () =>
      Math.max(
        card().scrollHeight - card().clientHeight,
        box(card()).bottom - box(slots()).bottom,
        // A line that is squeezed holds more than it shows. The text for readers alone is 1 px.
        ...[...card().querySelectorAll<HTMLElement>("*")].flatMap((part) => [
          box(part).bottom - box(card()).bottom,
          part.clientHeight > 1 ? part.scrollHeight - part.clientHeight : 0,
        ]),
      );
    // Measured once the recording's controls have taken their room at the foot.
    const foot = () => document.querySelector('input[type="range"]')?.parentElement as HTMLElement;
    await expect.poll(() => box(slots()).bottom <= box(foot()).top, WAIT).toBe(true);
    await expect.poll(() => card().textContent, WAIT).toContain(" #");
    await document.fonts.ready;
    expect(cut()).toBeLessThanOrEqual(1);
    expect(cut()).toBeLessThanOrEqual(1);
  });

  it.each([
    [390, 844],
    [480, 360],
    [768, 1024],
  ])("keeps the recording's time off the edge of its box at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    await recorded(waiting());
    const inset = () => {
      const range = document.createRange();
      range.selectNodeContents(chip());
      return range.getBoundingClientRect().left - box(chip()).left;
    };
    await expect.poll(inset, WAIT).toBeGreaterThanOrEqual(8);
  });

  async function recordedWithArchive(width: number, height: number) {
    await page.viewport(width, height);
    const harness = waiting();
    await recorded({ ...harness, fetch: withArchive(harness.fetch, "kite-fen") });
    await expect.poll(() => document.querySelector("#history-speed"), WAIT).not.toBeNull();
    await document.fonts.ready;
  }

  // Both rows under the header end where "Back to live" does.
  it.each([
    [768, 1024],
    [390, 844],
  ])("ends the recording's choice where the row above ends at %i x %i", async (width, height) => {
    await recordedWithArchive(width, height);
    const choice = () => page.getByLabelText("Timeline", { exact: true }).element();
    const back = () => page.getByRole("button", { name: /^Back to live/u }).element();
    await expect.poll(() => Math.round(box(choice()).right - box(back()).right), WAIT).toBe(0);
  });

  it("keeps playback speed beside its list at every width", async () => {
    await recordedWithArchive(768, 1024);
    const middle = (element: Element) => (box(element).top + box(element).bottom) / 2;
    const list = () => document.querySelector("#history-speed") as Element;
    const label = () => document.querySelector('label[for="history-speed"]') as Element;
    const apart: number[] = [];
    // A row of controls is full at one width or another, whatever stands in it.
    for (let width = 320; width <= 1180; width += 20) {
      await page.viewport(width, 1024);
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
      if (Math.abs(middle(list()) - middle(label())) > 2) apart.push(width);
    }
    expect(apart).toEqual([]);
  });

  it.each([
    [1440, 900],
    [1190, 720],
  ])("keeps the camera and the recording's box apart at %i x %i", async (width, height) => {
    await page.viewport(width, height);
    await recorded(waiting());
    const camera = () => page.getByRole("group", { name: "Camera" }).element();
    const controlsBox = () =>
      document.querySelector('input[type="range"]')?.parentElement as HTMLElement;
    await expect.poll(() => apart(camera(), controlsBox()), WAIT).toBe(true);
    expect(box(camera()).top).toBeGreaterThan(0);
    for (const name of ["Zoom in", "Play"]) {
      const button = page.getByRole("button", { name, exact: true });
      expect(reachable(button.element()), name).toBe(true);
    }
    await page.getByRole("button", { name: "Zoom in" }).click(WAIT);
    await page.getByRole("button", { name: "Play", exact: true }).click(WAIT);
    // The header keeps its parts apart with both counts in it.
    const counts = [
      page.getByTestId("recorded-needs").element(),
      page.getByRole("group", { name: "Live" }).element(),
      ...page.getByRole("group", { name: "Projects" }).element().querySelectorAll("button"),
    ];
    for (const [i, one] of counts.entries()) {
      expect(box(one).right, one.textContent ?? "").toBeLessThanOrEqual(width);
      for (const other of counts.slice(i + 1)) {
        if (one.contains(other) || other.contains(one)) continue;
        expect(apart(one, other), `${one.textContent} over ${other.textContent}`).toBe(true);
      }
    }
    await expect
      .element(page.getByTestId("recorded-needs"))
      .toHaveTextContent("Recorded: 1 needs you");
  });
});

/** A recorded path, every part of which is marked. */
const MARKED_FILE = "/synthetic/MKFOLDER/MKFILE.MKEXT";

/** Every free text and path field holds a word starting "MK", which privacy may not show. */
function marked(emit = eventLog("alpha")) {
  const teamId = "crew";
  const registered = (id: string, kind: string, more: Record<string, unknown> = {}) =>
    emit(
      "agent.registered",
      { sourceAgentId: id, displayName: `MKNAME-${id}`, role: "MKROLE", kind, ...more },
      { agentId: id },
    );
  return [
    registered("lead", "lead", { teamId }),
    registered("mate", "teammate", { teamId }),
    registered("helper", "subagent", { parentAgentId: "lead" }),
    registered("done", "subagent", { parentAgentId: "lead" }),
    emit("project.created", { name: "alpha", roots: ["/synthetic/MKROOT"], builtin: false }),
    emit(
      "tool_call.started",
      { toolCallId: "t0", toolName: "Edit", filePaths: [MARKED_FILE] },
      { agentId: "lead", sessionId: "s1" },
    ),
    emit("tool_call.finished", { toolCallId: "t0", phase: "succeeded" }, { agentId: "lead" }),
    emit(
      "git.ref_moved",
      { repo: "/synthetic/MKCLONE", ref: "MKREF", to: "b".repeat(40) },
      { agentId: "lead" },
    ),
    emit("session.started", {}, { agentId: "mate", sessionId: "s2" }),
    emit("team.started", { teamId, leadAgentId: "lead", name: "MKTEAM" }),
    emit(
      "session.started",
      { workingDirectory: "/synthetic/MKDIR", title: "MKTITLE" },
      { agentId: "lead", sessionId: "s1" },
    ),
    emit(
      "session.prompt_submitted",
      { promptLine: "MKPROMPT" },
      { agentId: "lead", sessionId: "s1" },
    ),
    emit("task.created", { title: "MKTASK" }, { agentId: "lead", taskId: "task-1" }),
    emit("task.assigned", { agentIds: ["mate"] }, { agentId: "lead", taskId: "task-1" }),
    emit("agent.finished", { summary: "MKRESULT", outcome: "MKOUTCOME" }, { agentId: "done" }),
    emit("team.message", { to: "MKTO", kind: "message", summary: "MKMSG" }, { agentId: "lead" }),
    emit(
      "git.commit",
      { repo: "MKREPO", sha: "a".repeat(40), parents: [], subject: "MKSUBJECT" },
      { agentId: "lead" },
    ),
    emit(
      "tool_call.started",
      { toolCallId: "t1", toolName: "Bash", summary: "MKSUMMARY" },
      { agentId: "lead", sessionId: "s1" },
    ),
    emit(
      "request.opened",
      {
        requestId: "r1",
        kind: "permission",
        toolName: "Bash",
        inputPreview: JSON.stringify({ command: "MKCOMMAND", description: "MKWHY" }),
        reason: { text: "MKREASON", masked: false, truncated: false },
      },
      { agentId: "mate", sessionId: "s2", sourceId: BRIDGE_SOURCE_ID },
    ),
  ];
}

/** Where a marker word can be read: text, any attribute, the tab's title. */
function leaks(): string[] {
  const found = new Set<string>();
  const note = (where: string, value: string) => {
    for (const word of value.match(/MK[A-Z]+/gu) ?? []) found.add(`${word} in ${where}`);
  };
  note("the tab's title", document.title);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement as HTMLElement;
    if (parent.closest("style, script") !== null) continue;
    const near = parent.closest("[data-testid]")?.getAttribute("data-testid");
    note(`text of ${parent.tagName} in ${near}`, node.textContent ?? "");
  }
  for (const element of document.querySelectorAll("*")) {
    for (const { name, value } of element.attributes) note(`${element.tagName}[${name}]`, value);
  }
  return [...found].sort();
}

const hide = (on: boolean) => act(() => getSettingsStore().set("privacyMode", on));

describe("privacy, everywhere and at once", () => {
  afterEach(() => getSettingsStore().set("privacyMode", false));

  async function opened(emit = eventLog("alpha")) {
    const harness = appEngine();
    harness.engine.add("alpha", marked(emit));
    harness.hold("alpha", "r1", "MKCOMMAND", "s2");
    const edit = { file_path: MARKED_FILE, old_string: "MKOLD", new_string: "MKNEW" };
    harness.told("lead", "f1", "Edit", MARKED_FILE, edit);
    harness.told("lead", "f2", "Read", "MKBARE.MKEXT", { file_path: "MKBARE.MKEXT" });
    // The list of projects says their roots.
    const served: typeof fetch = async (input, init) => {
      const response = await harness.fetch(input, init);
      if (new URL(String(input), location.origin).pathname !== "/v1/projects") return response;
      const { projects } = (await response.json()) as { projects: object[] };
      return Response.json({
        projects: projects.map((one) => ({ ...one, roots: ["/synthetic/MKROOT"] })),
      });
    };
    await mount(
      { ...harness, fetch: withArchive(served, "alpha", "MKARCHIVE") },
      {
        list: false,
      },
    );
    await expect.poll(() => leaks().join(), WAIT).toContain("MKNAME");
    return harness;
  }
  /** The whole page the moment privacy goes on, and no other moment. */
  async function hidden() {
    await hide(true);
    expect(leaks()).toEqual([]);
  }

  it("leaves no recorded word in the city, its cards or the agent list", async () => {
    const drawn: string[] = [];
    const real = CanvasRenderingContext2D.prototype.fillText;
    const spy = vi.spyOn(CanvasRenderingContext2D.prototype, "fillText");
    onTestFinished(() => spy.mockRestore());
    spy.mockImplementation(function (
      this: CanvasRenderingContext2D,
      ...args: Parameters<typeof real>
    ) {
      drawn.push(args[0]);
      real.apply(this, args);
    });
    const emit = eventLog("alpha");
    const harness = await opened(emit);
    await openList();
    await expect.poll(() => rows().length, WAIT).toBeGreaterThanOrEqual(3);
    await hidden();
    // And what is drawn from then on, with what arrives after.
    drawn.length = 0;
    act(() =>
      harness.engine.publish(
        emit(
          "agent.registered",
          { sourceAgentId: "late", displayName: "MKLATE", role: "MKROLE", kind: "session" },
          { agentId: "late", at: 40 },
        ),
        emit("session.started", {}, { agentId: "late", sessionId: "s9", at: 40 }),
      ),
    );
    await expect.poll(() => rows().length, WAIT).toBeGreaterThanOrEqual(4);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(leaks()).toEqual([]);
    expect(drawn.join(" ")).not.toContain("MK");
  });

  it("leaves none once privacy is chosen in the settings", async () => {
    await opened();
    await openList();
    await row(/^MKNAME-lead,/).click(WAIT);
    await page.getByRole("button", { name: "Settings", exact: true }).click(WAIT);
    await page.getByRole("switch", { name: "Hide code in the city" }).click(WAIT);
    expect(getSettingsStore().getSnapshot().privacyMode).toBe(true);
    expect(leaks()).toEqual([]);
  });

  it("leaves none in the review card", async () => {
    await opened();
    const asking = () =>
      [...document.querySelectorAll<HTMLElement>("[data-card]")].find((one) =>
        one.textContent?.includes("MKCOMMAND"),
      );
    await expect.poll(asking, WAIT).toBeDefined();
    await userEvent.click(asking() as HTMLElement);
    await expect.poll(() => card()?.textContent, WAIT).toContain("MKCOMMAND");
    await hidden();
  });

  it.each(["Live", "Crew", "Files"])("leaves none in the panel's %s tab", async (tab) => {
    await opened();
    await openList();
    await row(/^MKNAME-lead,/).click(WAIT);
    await expect.poll(panelName, WAIT).toBe("MKNAME-lead");
    await page.getByRole("tab", { name: tab, exact: true }).click(WAIT);
    await expect.poll(panelTab, WAIT).toBe(tab.toLowerCase());
    if (tab === "Files") await page.getByTestId("file-row").first().click(WAIT);
    // What there is to hide is on the screen first: the file in Live and Files.
    if (tab !== "Crew") await expect.poll(() => leaks().join(), WAIT).toContain("MKFILE");
    await new Promise((resolve) => setTimeout(resolve, 500));
    await hidden();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(leaks()).toEqual([]);
  });

  it("leaves none in a recording", async () => {
    await opened();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
    await expect.poll(() => leaks().join(), WAIT).toContain("MKARCHIVE");
    await openList();
    await expect.poll(() => rows().length, WAIT).toBeGreaterThan(0);
    await hidden();
  });
});

describe("a watch surface", () => {
  /** Where code, commands and the exact input are read or sent (ARCHITECTURE section 5). */
  const LOCAL_ONLY = /\/v1\/(requests|commands|evidence)\b|\/v1\/agents\/[^/]+\/feed\b/u;

  async function opened(surface?: "watch") {
    const harness = appEngine();
    harness.engine.add("alpha", marked());
    harness.hold("alpha", "r1", "MKCOMMAND", "s2");
    const asked: string[] = [];
    const fetcher: typeof fetch = (input, init) => {
      asked.push(String(input));
      return harness.fetch(input, init);
    };
    await mount({ fetch: fetcher }, { list: false, ...(surface ? { surface } : {}) });
    await expect.poll(() => asking(), WAIT).toBeDefined();
    return { harness, local: () => asked.filter((url) => LOCAL_ONLY.test(url)) };
  }
  const asking = () =>
    [...document.querySelectorAll<HTMLElement>("[data-card]")].find((one) =>
      one.textContent?.includes("MKNAME-mate"),
    );
  const cardsText = () =>
    [...document.querySelectorAll("[data-card]")].map((one) => one.textContent).join(" ");
  const buttonsOf = (element: Element | null) =>
    [...(element?.querySelectorAll("button") ?? [])].map((b) => b.textContent);
  const tabs = () => [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
  const later = () => new Promise((resolve) => setTimeout(resolve, 600));
  async function openAgent(name: string) {
    // The list stays open beside a panel; its button would close it.
    if (!(await row(new RegExp(`^${name},`)).query())?.checkVisibility()) await openList();
    await row(new RegExp(`^${name},`)).click(WAIT);
    await expect.poll(panelName, WAIT).toBe(name);
    await later();
  }

  it("is what the browser's surface offers, for comparison", async () => {
    const { local } = await opened();
    expect(cardsText()).toContain("Review here");
    await userEvent.click(asking() as HTMLElement);
    await expect.poll(() => buttonsOf(card()), WAIT).toContain("Open session");
    expect(buttonsOf(card())).toContain("Allow once");
    await openAgent("MKNAME-lead");
    expect(tabs()).toEqual(["Live", "Files", "Crew"]);
    expect(local().some((url) => url.includes("/v1/requests/"))).toBe(true);
    expect(local().some((url) => url.includes("/feed"))).toBe(true);
  });

  it("creates no input, answer, launcher or local read in the city, card and panel", async () => {
    const { harness, local } = await opened("watch");
    expect(cardsText()).not.toMatch(/Review here|Open session|Answer in terminal/u);
    // An observer is never asked to hold anybody's request.
    expect(harness.cityUrls().at(-1)).toContain("observer=");
    await userEvent.click(asking() as HTMLElement);
    await expect.poll(() => card(), WAIT).not.toBeNull();
    await later();
    expect(card()?.querySelectorAll("pre, textarea, input")).toHaveLength(0);
    expect(card()?.textContent).not.toContain("MKCOMMAND");
    expect(buttonsOf(card()).join()).not.toMatch(/Allow|Deny|Open session|Try again/u);
    // A lead has its crew to show, and no live or file view.
    await openAgent("MKNAME-lead");
    expect(tabs()).toEqual(["Crew"]);
    // Somebody with no crew has no view at all, not an empty one.
    await openAgent("MKNAME-helper");
    expect(tabs()).toEqual([]);
    expect(document.querySelector('[data-testid="agent-panel-tab-slot"]')).toBeNull();
    expect(local()).toEqual([]);
    expect(harness.commands).toEqual([]);
    expect(harness.panelFeeds).toEqual([]);
  });

  /** `marked`, with a file at work, and two of one name in two folders. */
  function told(emit = eventLog("alpha")) {
    const twin = (id: string, folder: string) => [
      emit(
        "agent.registered",
        { sourceAgentId: id, displayName: "MKNAME-twin", role: "MKROLE", kind: "session" },
        { agentId: id },
      ),
      emit(
        "session.started",
        { workingDirectory: `/synthetic/${folder}`, title: "MKTITLE" },
        { agentId: id, sessionId: `s-${id}` },
      ),
    ];
    return [
      ...marked(emit),
      emit(
        "tool_call.started",
        { toolCallId: "t2", toolName: "Read", filePaths: ["/synthetic/MKFOLDER/MKFILE.ts"] },
        { agentId: "helper", sessionId: "s1" },
      ),
      ...twin("west", "MKWEST"),
      ...twin("east", "MKEAST"),
    ];
  }
  /** What is left once names and roles are set aside: nothing else may be read on a watch. */
  const content = () => leaks().filter((found) => !/^(MKNAME|MKROLE|MKTEAM) /u.test(found));
  const rowsText = () =>
    rows()
      .map((one) => one.textContent)
      .join(" ");

  it.each(["browser", "watch"] as const)(
    "%s: a title, a prompt, a command and a path are read or not",
    async (surface) => {
      const drawn: string[] = [];
      const real = CanvasRenderingContext2D.prototype.fillText;
      const spy = vi.spyOn(CanvasRenderingContext2D.prototype, "fillText");
      onTestFinished(() => spy.mockRestore());
      spy.mockImplementation(function (
        this: CanvasRenderingContext2D,
        ...args: Parameters<typeof real>
      ) {
        drawn.push(args[0]);
        real.apply(this, args);
      });
      const harness = appEngine();
      harness.engine.add("alpha", told());
      harness.hold("alpha", "r1", "MKCOMMAND", "s2");
      await mount(
        { fetch: withArchive(harness.fetch, "alpha", "MKARCHIVE") },
        { list: false, ...(surface === "watch" ? { surface } : {}) },
      );
      await expect.poll(() => asking(), WAIT).toBeDefined();
      await openList();
      await expect.poll(() => rows().length, WAIT).toBeGreaterThanOrEqual(5);
      await later();
      if (surface !== "watch") {
        const read = leaks().join();
        for (const word of ["MKCOMMAND", "MKSUMMARY", "MKFILE", "MKWEST"]) {
          expect(read).toContain(word);
        }
        return;
      }
      // Names stay, and each says what kind of thing it does.
      for (const words of ["Permission needed", "Running a command", "Reading a file"]) {
        expect(rowsText()).toContain(words);
      }
      expect(content()).toEqual([]);
      await userEvent.click(asking() as HTMLElement);
      await expect.poll(() => card(), WAIT).not.toBeNull();
      await later();
      expect(content()).toEqual([]);
      for (const name of ["MKNAME-lead", "MKNAME-helper"]) {
        await openAgent(name);
        expect(content()).toEqual([]);
      }
      await openHistory();
      await expect.poll(recording, WAIT).toBe(true);
      await later();
      expect(content()).toEqual([]);
      await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
      await later();
      expect(content()).toEqual([]);
      if (!rows().some((one) => one.checkVisibility())) await openList();
      await expect.poll(() => rows().length, WAIT).toBeGreaterThan(0);
      await later();
      expect(content()).toEqual([]);
      expect(
        drawn
          .join(" ")
          .match(/MK[A-Z]+/gu)
          ?.filter((w) => !/^MK(NAME|ROLE|TEAM)$/u.test(w)) ?? [],
      ).toEqual([]);
    },
  );

  it("creates none in a recording", async () => {
    const { local } = await opened("watch");
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await expect.poll(() => asking(), WAIT).toBeDefined();
    await userEvent.click(asking() as HTMLElement);
    await expect.poll(() => card()?.textContent, WAIT).toContain("Recorded preview unavailable");
    expect(card()?.querySelectorAll("pre, textarea, input")).toHaveLength(0);
    expect(local()).toEqual([]);
  });
});

describe("the same names under privacy", () => {
  afterEach(() => getSettingsStore().set("privacyMode", false));

  const heading = () => card()?.querySelector("h2")?.textContent ?? "";
  /** What each row calls its person, by whom it stands for. */
  const rowNames = () =>
    Object.fromEntries(rows().map((r) => [r.dataset.agentId as string, rowName(r)]));
  const face = (command: string) =>
    [...document.querySelectorAll<HTMLElement>("[data-card]")].find((one) =>
      one.textContent?.includes(command),
    );

  it("gives one person one name on the row, the review card, the panel and afterwards", async () => {
    getSettingsStore().set("privacyMode", true);
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    const before = rowNames();
    // A helper's row says what kind it is after its number.
    for (const name of Object.values(before)) {
      expect(name).toMatch(/^(Session \d+|Helper \d+( subagent)?)$/u);
    }
    expect(new Set(Object.values(before)).size).toBe(5);

    const asker = rows().find((r) => /Permission needed/u.test(r.textContent ?? ""));
    const asked = rowName(asker as HTMLElement);
    await userEvent.click(asker as HTMLElement);
    await expect.poll(heading, WAIT).toMatch(new RegExp(`^Project \\d+ · ${asked} · `, "u"));
    const project = heading().split(" · ")[0];

    const quiet = rows().find((r) => r !== asker && rowName(r).startsWith("Session"));
    const who = rowName(quiet as HTMLElement);
    await userEvent.click(quiet as HTMLElement);
    await expect.poll(panelName, WAIT).toMatch(new RegExp(`^Project \\d+ · ${who}$`, "u"));
    expect(project).toMatch(/^Project \d+$/u);

    await closeList();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await openList();
    await expect.poll(() => rows().length, WAIT).toBeGreaterThan(0);
    // A recording has its project's own IDs, so its people are matched by what they are called.
    for (const name of Object.values(rowNames())) expect(Object.values(before)).toContain(name);
    await closeList();
    await backToLive().click();
    await expect.poll(recording, WAIT).toBe(false);
    await openList();
    await expect.poll(rowNames, WAIT).toEqual(before);
  });

  it("says which namesake in the headings as the cards do", async () => {
    const harness = appEngine();
    const emit = eventLog("alpha");
    harness.engine.add("alpha", [
      member(emit, "one", "Scout"),
      member(emit, "two", "Scout"),
      emit("session.started", {}, { agentId: "one", sessionId: "s1", at: 0 }),
      emit("session.started", {}, { agentId: "two", sessionId: "s2", at: 300 }),
      emit(
        "request.opened",
        {
          requestId: "r1",
          kind: "permission",
          toolName: "Bash",
          inputPreview: JSON.stringify({ command: "pnpm lint" }),
        },
        { agentId: "one", sessionId: "s1", sourceId: BRIDGE_SOURCE_ID },
      ),
    ]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    const names = rows().map(rowName);
    for (const name of names) expect(name).toMatch(/^Scout \d\d:\d\d$/u);
    const byAsking = (asks: boolean) =>
      rows().find((r) => /Permission needed/u.test(r.textContent ?? "") === asks) as HTMLElement;
    const asking = rowName(byAsking(true));
    const other = rowName(byAsking(false));
    await userEvent.click(byAsking(true));
    await expect.poll(heading, WAIT).toBe(asking);
    await userEvent.click(byAsking(false));
    await expect.poll(panelName, WAIT).toBe(other);
    expect(face("pnpm lint")?.textContent).toContain(asking.split(" ")[1]);
  });
});

describe("strict attribution", () => {
  it("is one rule for the count, what it opens, the page title and N", async () => {
    const harness = appEngine();
    const ask = (name: string, at: number, heuristic: boolean) => {
      const emit = eventLog(name);
      return [
        member(emit, "lead", `${name} lead`),
        emit("session.started", {}, { agentId: "lead", sessionId: "s1" }),
        emit(
          "request.opened",
          {
            requestId: "r1",
            kind: "permission",
            toolName: "Bash",
            ...(heuristic ? { heuristic: true } : {}),
          },
          { agentId: "lead", sessionId: "s1", sourceId: BRIDGE_SOURCE_ID, at },
        ),
      ];
    };
    // Beta's is the older one, and only a guess says it is that agent's.
    harness.engine.add("alpha", ask("alpha", 20, false));
    harness.engine.add("beta", ask("beta", 10, true));
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await closeList();
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
    const need = () => page.getByRole("button", { name: /^\d+ needs? you$/ });
    await expect.element(need(), WAIT).toHaveTextContent("2 need you");

    try {
      act(() => getSettingsStore().set("strictAttribution", true));
      await expect.poll(() => document.title, WAIT).toBe("(1) Taskville");
      await expect.element(need(), WAIT).toHaveTextContent("1 needs you");
      await expect
        .element(page.getByRole("status", { name: /, 1 need(s)? you/ }), WAIT)
        .toBeInTheDocument();
      await expect
        .poll(() => filterButton("beta").element().textContent, WAIT)
        .toBe("Project beta");

      await need().click();
      await expect.poll(() => card()?.textContent, WAIT).toContain("alpha lead");
      act(() => selectionStore.select(null));
      for (let press = 0; press < 2; press++) {
        await userEvent.keyboard("n");
        await expect.poll(() => card()?.textContent, WAIT).toContain("alpha lead");
        expect(card()?.textContent).not.toContain("beta lead");
      }
    } finally {
      act(() => getSettingsStore().set("strictAttribution", false));
    }
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
    await expect.element(need(), WAIT).toHaveTextContent("2 need you");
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
    const harness = appEngine();
    harness.engine.add("alpha", [unnamed(alpha), agent(alpha, "friend")]);
    harness.engine.add("beta", [unnamed(beta), agent(beta, "helper")]);
    vi.stubGlobal("fetch", harness.fetch);

    const preview = createLiveCity("browser");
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
      await expect
        .poll(() => heard.map((e) => e.type), WAIT)
        .toEqual(["test.result", "test.result"]);
      const [red, green] = heard;
      expect(red?.agentId).toBeDefined();
      expect(green?.agentId).toBeDefined();
      expect(green?.agentId).not.toBe(red?.agentId);
    } finally {
      stop();
    }
  });

  it("lead a message to the agent its sender's own project calls by that name", async () => {
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    const harness = appEngine();
    harness.engine.add("alpha", [member(alpha, "lead", "lead"), member(alpha, "scout", "scout")]);
    harness.engine.add("beta", [
      member(beta, "lead", "lead"),
      member(beta, "scout", "scout"),
      member(beta, "helper", "helper"),
    ]);
    vi.stubGlobal("fetch", harness.fetch);

    const preview = createLiveCity("browser");
    const agents = () => preview.scene.getState().state?.agents ?? {};
    const sent: unknown[] = [];
    // One broken listener does not starve the others, as the store promises.
    preview.scene.onEvent(() => {
      throw new Error("broken listener");
    });
    // As the envelope layer does it: the agents are read as the event is heard.
    preview.scene.onEvent((event) => {
      const envelope = envelopeFor(event, agents(), 0);
      sent.push({ from: envelope?.fromAgentId, to: envelope?.toAgentId });
    });
    const stop = preview.start(SECRET, () => {});
    const say = (emit: typeof alpha, to: string) =>
      emit("team.message", { to, kind: "message" }, { agentId: "lead" });
    try {
      await expect.poll(() => Object.keys(agents()).length, WAIT).toBe(5);
      harness.engine.publish(say(alpha, "scout"));
      harness.engine.publish(say(beta, "scout"));
      // Alpha has no helper, and beta's is not who it wrote to.
      harness.engine.publish(say(alpha, "helper"));
      const inBeta = (id: string) => JSON.stringify(["beta", id]);
      await expect
        .poll(() => sent, WAIT)
        .toEqual([
          { from: "lead", to: "scout" },
          { from: inBeta("lead"), to: inBeta("scout") },
          { from: "lead", to: null },
        ]);
      expect(Object.keys(agents())).toHaveLength(5);
    } finally {
      stop();
    }
  });

  it("do not call a project that is still catching up quiet", async () => {
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    const connected = (emit: typeof alpha, agentId: string) =>
      emit("agent.connected", {}, { agentId });
    const harness = appEngine();
    harness.engine.add("alpha", [connected(alpha, "a1")]);
    harness.engine.add("beta", [connected(beta, "b1")]);
    vi.stubGlobal("fetch", harness.fetch);

    const preview = createLiveCity("browser");
    const stop = preview.start(SECRET, () => {});
    const silent = () =>
      preview.scene
        .getState()
        .attention.filter((record) => record.kind === "silent")
        .map((record) => record.agentId)
        .sort();
    try {
      await expect.poll(silent, WAIT).toEqual(["a1", "b1"]);
      const slow = harness.engine.hold((url) => url.includes("beta") && !url.includes("view=city"));
      harness.engine.drop();
      harness.engine.append(connected(beta, "b2"));
      await expect.poll(() => slow.held(), WAIT).toBeGreaterThan(0);
      await expect.poll(() => preview.scene.getState().connection, WAIT).toBe("live");
      await expect.poll(silent, WAIT).toEqual(["a1"]);
      expect(preview.scene.getState().counts.trouble).toBe(1);

      slow.release();
      await expect.poll(silent, WAIT).toEqual(["a1", "b1", "b2"]);
      expect(preview.scene.getState().counts.trouble).toBe(3);
    } finally {
      stop();
    }
  });

  it("do not call a project quiet before its first catch-up ends", async () => {
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    const connected = (emit: typeof alpha, agentId: string) =>
      emit("agent.connected", {}, { agentId });
    const harness = appEngine();
    harness.engine.add("alpha", [connected(alpha, "a1")]);
    harness.engine.add("beta", [connected(beta, "b1"), connected(beta, "b2")]);
    harness.engine.snapshotAt.set("beta", 1);
    const slow = harness.engine.hold((url) => url.includes("/timelines/"));
    vi.stubGlobal("fetch", harness.fetch);

    const preview = createLiveCity("browser");
    const stop = preview.start(SECRET, () => {});
    const { getState } = preview.scene;
    const silent = () =>
      getState()
        .attention.filter((record) => record.kind === "silent")
        .map((record) => record.agentId)
        .sort();
    try {
      await expect.poll(() => slow.held(), WAIT).toBeGreaterThan(0);
      await expect.poll(() => Object.keys(getState().state?.agents ?? {}), WAIT).toHaveLength(2);
      await expect.poll(silent, WAIT).toEqual(["a1"]);
      expect(Object.keys(attentionStore.getState().feed)).toEqual(["alpha"]);
      slow.release();
      await expect.poll(silent, WAIT).toEqual(["a1", "b1", "b2"]);
    } finally {
      stop();
    }
  });

  it("leave no feed link behind when the city stops", async () => {
    const harness = twins();
    vi.stubGlobal("fetch", harness.fetch);
    const stop = createLiveCity("browser").start(SECRET, () => {});
    feedFocus.request("lead", "envelope-1");
    stop();
    expect(feedFocus.getSnapshot()).toBeNull();
  });

  it("name the requester of a card from the project that holds the request", async () => {
    const harness = twins();
    vi.stubGlobal("fetch", harness.fetch);
    const preview = createLiveCity("browser");
    const stop = preview.start(SECRET, () => {});
    const inBeta = (id: string) => JSON.stringify(["beta", id]);
    try {
      await expect
        .poll(() => preview.scene.getState().state?.requests[inBeta("r1")]?.state, WAIT)
        .toBe("open");
      const target = preview.plain({
        agentId: inBeta("lead"),
        agentName: "someone else",
        requestId: inBeta("r1"),
        sessionId: inBeta("s1"),
        toolName: "Bash",
        inputPreview: undefined,
        reason: undefined,
        sinceMs: 0,
        answerable: true,
        requestState: "open",
      });
      expect(target).toMatchObject({
        agentId: "lead",
        agentName: "beta lead",
        requestId: "r1",
        sessionId: "s1",
      });
    } finally {
      stop();
    }
  });
});

interface Shown {
  title: string;
  body: string;
  tag: string;
  closed: boolean;
  click(): void;
}

/** The browser's notifications, counted: what was shown, what was closed, and a way to click. */
function fakeNotifications(): Shown[] {
  const shown: Shown[] = [];
  class FakeNotification {
    static permission = "granted";
    onclick: (() => void) | null = null;
    private readonly entry: Shown;
    constructor(title: string, options?: NotificationOptions) {
      this.entry = {
        title,
        body: options?.body ?? "",
        tag: options?.tag ?? "",
        closed: false,
        click: () => this.onclick?.(),
      };
      shown.push(this.entry);
    }
    close() {
      this.entry.closed = true;
    }
  }
  vi.stubGlobal("Notification", FakeNotification);
  return shown;
}

describe("stage D: sound, title and notifications", () => {
  afterEach(() => {
    getSettingsStore().set("desktopNotifications", false);
    getSettingsStore().set("privacyMode", false);
    getSettingsStore().set("strictAttribution", false);
    vi.restoreAllMocks();
  });

  /** Sound and notifications on, in a tab the viewer is not looking at. */
  async function listening(harness: ReturnType<typeof appEngine>, count: number) {
    const shown = fakeNotifications();
    getSettingsStore().set("desktopNotifications", true);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(count);
    await getSoundscape().enable();
    return shown;
  }
  const bridged = (
    emit: ReturnType<typeof eventLog>,
    agentId: string,
    sessionId: string,
    requestId: string,
  ) =>
    emit(
      "request.opened",
      { requestId, kind: "permission", toolName: "Bash" },
      { agentId, sessionId, sourceId: BRIDGE_SOURCE_ID },
    );

  // Breaks if a request is told apart by its agent or without its project, or if anything but a
  // new request is taken for one.
  it("makes one chime and one notification for each new request, and none for anything else", async () => {
    const harness = twins();
    const { alpha, beta } = harness.projects;
    const shown = await listening(harness, 2);
    // Open already when the page loaded: neither sound nor notification.
    expect(audio.cues).toEqual([]);
    expect(shown).toHaveLength(0);

    // A second request from an agent that already needs you, then the same IDs in beta.
    act(() => harness.engine.publish(bridged(alpha.emit, "lead", "s1", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(1);
    act(() => harness.engine.publish(bridged(beta.emit, "lead", "s1", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(2);
    expect(audio.cues).toEqual(["chime", "chime"]);
    expect(new Set(shown.map((n) => n.tag)).size).toBe(2);
    expect(shown.map((n) => n.title)).toEqual([
      "Project alpha needs you",
      "Project beta needs you",
    ]);
    expect(document.title).toBe("(2) Taskville");

    const nothingNew = () => {
      expect(audio.cues).toEqual(["chime", "chime"]);
      expect(shown).toHaveLength(2);
    };
    // Privacy, the filter, History and back, a card, and a stream that starts over.
    act(() => getSettingsStore().set("privacyMode", true));
    act(() => getSettingsStore().set("privacyMode", false));
    act(() => filterProject("beta"));
    act(() => filterProject(null));
    nothingNew();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.getByRole("button", { name: /^Back to live/ }).click(WAIT);
    await row(/beta lead/).click();
    nothingNew();
    const reads = () => harness.engine.requests.filter((r) => r.url.includes("events")).length;
    const before = reads();
    act(() => harness.engine.drop());
    await expect.poll(reads, WAIT).toBeGreaterThan(before);
    await expect.poll(() => attentionStore.getState().ready, WAIT).toBe(true);
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
    nothingNew();

    // In History a new live request still chimes, once.
    await page.getByRole("button", { name: "History", exact: true }).click();
    act(() => harness.engine.publish(...asks(beta.emit, "third", "r3")));
    await expect.poll(() => shown.length, WAIT).toBe(3);
    expect(audio.cues).toEqual(["chime", "chime", "chime"]);
    expect(harness.commands).toEqual([]);
  });

  // Breaks if the bridge's request is taken for a second one beside the notice it replaces.
  it("makes one of each for one request seen through two paths", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    harness.hold("alpha", "hold", "echo asked-by-both", "s2");
    vi.spyOn(window, "focus").mockImplementation(() => {});
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(member(alpha.emit, "mate", "Mate")));
    await expect.poll(() => rows().length, WAIT).toBe(3);

    const ids = { agentId: "mate", sessionId: "s2" };
    act(() =>
      harness.engine.publish(
        alpha.emit(
          "request.opened",
          { requestId: "notice", kind: "permission", toolName: "Bash" },
          { ...ids, sourceId: "claude-code" },
        ),
      ),
    );
    await expect.poll(() => shown.length, WAIT).toBe(1);
    act(() => harness.engine.publish(bridged(alpha.emit, "mate", "s2", "hold")));
    const mates = () =>
      attentionStore.getState().feed.alpha?.attention.filter((r) => r.agentId === "mate");
    await expect.poll(() => mates()?.map((r) => r.requestId), WAIT).toEqual(["hold"]);
    expect(audio.cues).toEqual(["chime"]);
    expect(shown).toHaveLength(1);
    // The one raised for the notice stays, and opens the request as it is now.
    expect(shown[0]?.closed).toBe(false);
    act(() => shown[0]?.click());
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo asked-by-both");
    expect(harness.commands).toEqual([]);
  });

  // Breaks if the chime or the notification counts a guess that the count and the title leave out.
  it("announces no guess under strict attribution", async () => {
    getSettingsStore().set("strictAttribution", true);
    const harness = twins();
    const { alpha } = harness.projects;
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(member(alpha.emit, "mate", "Mate")));
    await expect.poll(() => rows().length, WAIT).toBe(3);
    act(() =>
      harness.engine.publish(
        alpha.emit(
          "request.opened",
          { requestId: "guess", kind: "permission", toolName: "Bash", heuristic: true },
          { agentId: "mate", sessionId: "s2", sourceId: "claude-code" },
        ),
      ),
    );
    await expect.poll(() => attentionStore.getState().feed.alpha?.attention.length, WAIT).toBe(2);
    expect(audio.cues).toEqual([]);
    expect(shown).toHaveLength(0);
    expect(document.title).toBe("(2) Taskville");
  });

  const closedBy = (
    emit: ReturnType<typeof eventLog>,
    agentId: string,
    requestId: string,
    sessionId?: string,
  ) =>
    emit(
      "request.resolved",
      { requestId, resolution: "answered_elsewhere" },
      { agentId, sourceId: BRIDGE_SOURCE_ID, ...(sessionId === undefined ? {} : { sessionId }) },
    );
  const notice = () => page.getByRole("status").filter({ hasText: "already closed" });

  // Breaks if the click only focuses the window, stays in History, or answers anything.
  it("opens the review card of the request's own project on a click, also from History", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    harness.hold("alpha", "r2", "echo asked-later");
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const shown = await listening(harness, 2);
    act(() =>
      harness.engine.publish(
        member(alpha.emit, "second", "second"),
        bridged(alpha.emit, "second", "s1", "r2"),
      ),
    );
    await expect.poll(() => shown.length, WAIT).toBe(1);
    // Said by name, as the card's heading says it, never by an ID.
    expect(shown[0]?.body).toBe("second is waiting for your answer");
    act(() => filterProject("beta"));
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.element(page.getByRole("slider", { name: "Timeline time" }), WAIT).toBeVisible();

    act(() => shown[0]?.click());
    await expect
      .element(page.getByRole("button", { name: "History", exact: true }), WAIT)
      .toBeVisible();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo asked-later");
    expect(card()?.querySelector("h2")?.textContent).toContain("second");
    expect(focus).toHaveBeenCalledTimes(1);
    expect(shown[0]?.closed).toBe(true);
    expect(notice().elements()).toEqual([]);
    expect(harness.commands).toEqual([]);
  });

  // Breaks if a closed request is left showing, or a click on it opens some other request unsaid.
  it("closes a notification with its request, and says so if it is clicked after all", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    vi.spyOn(window, "focus").mockImplementation(() => {});
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => document.title, WAIT).toBe("(3) Taskville");
    expect(shown.map((n) => n.closed)).toEqual([false]);

    act(() => harness.engine.publish(closedBy(alpha.emit, "second", "r2")));
    await expect.poll(() => shown[0]?.closed, WAIT).toBe(true);
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");

    act(() => shown[0]?.click());
    await expect.element(notice(), WAIT).toHaveTextContent("That request is already closed.");
    await expect.poll(panelName, WAIT).toBe("second");
    expect(harness.commands).toEqual([]);
    // It goes with what was opened.
    act(() => selectionStore.select(null));
    await expect.poll(() => notice().elements(), WAIT).toEqual([]);
  });

  // A telemetry notice that may mean either of two requests stands alone, and is folded into the
  // held one only when the other, answered in the terminal, has closed. Breaks if its
  // notification then stays with nothing, or opens anything but the held request.
  it("follows a notice that is only later folded into the held request", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    vi.spyOn(window, "focus").mockImplementation(() => {});
    harness.hold("alpha", "bridge:request:one", "echo held-one", "s9");
    const shown = await listening(harness, 2);
    const asker = { agentId: "claude-code:s9", sessionId: "s9" };
    const ofPrompt = <T extends object>(event: T) => ({ ...event, correlationId: "p1" });
    const asked = (
      requestId: string,
      sourceId: string,
      at: number,
      toolName = "Bash",
      command = "echo held-one",
    ) =>
      ofPrompt(
        alpha.emit(
          "request.opened",
          {
            requestId,
            kind: "permission",
            toolName,
            inputPreview: JSON.stringify({ command }),
          },
          { ...asker, sourceId, at },
        ),
      );
    act(() =>
      harness.engine.publish(
        member(alpha.emit, asker.agentId, "asker"),
        asked("bridge:request:one", BRIDGE_SOURCE_ID, 1),
      ),
    );
    await expect.poll(() => shown.length, WAIT).toBe(1);
    act(() =>
      harness.engine.publish(
        asked("unheld", "taskville:bridge-unheld", 2, "Edit", "echo in-terminal"),
      ),
    );
    await expect.poll(() => shown.length, WAIT).toBe(2);
    const late = ofPrompt(
      alpha.emit(
        "request.opened",
        { requestId: "claude-code:request:n1", kind: "permission" },
        { ...asker, sourceId: "claude-code", at: 8 },
      ),
    );
    act(() => harness.engine.publish({ ...late, sourceEventId: "n1:request.opened" }));
    await expect.poll(() => shown.length, WAIT).toBe(3);
    const ids = () =>
      attentionStore.getState().feed.alpha?.attention.flatMap((r) => r.requestId ?? []);
    expect(ids()).toContain("claude-code:request:n1");

    act(() =>
      harness.engine.publish(
        alpha.emit(
          "request.resolved",
          { requestId: "unheld", resolution: "answered_elsewhere", decision: "allow" },
          // Told now, of something that was over before the notice was made.
          { ...asker, sourceId: BRIDGE_SOURCE_ID, at: 9, occurred: 7 },
        ),
      ),
    );
    await expect.poll(ids, WAIT).not.toContain("claude-code:request:n1");
    await expect.poll(() => shown.map((n) => n.closed), WAIT).toEqual([false, true, false]);
    act(() => shown[2]?.click());
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo held-one");
    expect(card()?.querySelector("h2")?.textContent).toContain("asker");
    expect(harness.commands).toEqual([]);
    // The request itself closes: what still stands for it goes.
    act(() =>
      harness.engine.publish(
        alpha.emit(
          "request.resolved",
          { requestId: "bridge:request:one", resolution: "answered_elsewhere" },
          { ...asker, sourceId: BRIDGE_SOURCE_ID, at: 10 },
        ),
      ),
    );
    await expect.poll(() => shown.map((n) => n.closed), WAIT).toEqual([true, true, true]);
  });

  // Breaks if a click on a closed request picks another open one of that person for the viewer.
  it("chooses no other request of that person when the one clicked is closed", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    vi.spyOn(window, "focus").mockImplementation(() => {});
    harness.hold("alpha", "r3", "echo still-waiting");
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(1);
    act(() => harness.engine.publish(bridged(alpha.emit, "second", "s1", "r3")));
    await expect.poll(() => shown.length, WAIT).toBe(2);
    act(() => harness.engine.publish(closedBy(alpha.emit, "second", "r2")));
    await expect.poll(() => shown[0]?.closed, WAIT).toBe(true);
    const other = () =>
      document.querySelector<HTMLElement>('[data-testid="agent-label"][data-request="r3"]');

    act(() => shown[0]?.click());
    await expect.element(notice(), WAIT).toHaveTextContent("That request is already closed.");
    await expect.poll(panelName, WAIT).toBe("second");
    expect(card()).toBeNull();
    expect(selectionStore.getRequest()).toBeUndefined();
    // It is still asked, on its own card in the city, and only the viewer chooses it.
    expect(other()).not.toBeNull();
    act(() => other()?.click());
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo still-waiting");
    await expect.poll(() => notice().elements(), WAIT).toEqual([]);
    expect(harness.commands).toEqual([]);
  });

  // Breaks if the line is not in the panel it belongs to, or a screen reader hears it twice.
  it.each([
    ["a short phone", 390, 560],
    ["a phone on its side", 640, 360],
    ["a desk", 1440, 900],
  ])("says a request is closed where it can be seen on %s", async (_name, width, height) => {
    await page.viewport(width, height);
    const harness = twins();
    const { alpha } = harness.projects;
    vi.spyOn(window, "focus").mockImplementation(() => {});
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(1);
    act(() => harness.engine.publish(closedBy(alpha.emit, "second", "r2")));
    await expect.poll(() => shown[0]?.closed, WAIT).toBe(true);
    act(() => shown[0]?.click());
    await expect.poll(panelName, WAIT).toBe("second");

    const spoken = () =>
      [...document.querySelectorAll('[role="status"], [aria-live]')].filter((one) =>
        one.textContent?.includes("already closed"),
      );
    const seen = () =>
      [...document.querySelectorAll<HTMLElement>("p")].filter((one) => {
        if (one.textContent !== "That request is already closed.") return false;
        const at = one.getBoundingClientRect();
        if (at.width < 100 || at.height < 10) return false;
        if (one.closest('[data-testid="agent-panel"]') === null) return false;
        // The pointer passes through bare words, so they are asked for their turn to be hit.
        const before = one.style.pointerEvents;
        one.style.pointerEvents = "auto";
        const top = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
        one.style.pointerEvents = before;
        return top !== null && one.contains(top);
      });
    await expect.poll(() => seen().length, WAIT).toBe(1);
    expect(spoken()).toHaveLength(1);
    // It takes nothing from the way out.
    const close = document.querySelector<HTMLElement>('button[aria-label^="Close"]');
    if (close !== null) {
      const a = close.getBoundingClientRect();
      const b = (seen()[0] as HTMLElement).getBoundingClientRect();
      expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(
        true,
      );
    }
    expect(harness.commands).toEqual([]);
  });

  // Breaks if a project that cannot be read silences, closes or drops the counts of the others.
  it("keeps the other projects' notifications and count while one is offline", async () => {
    const harness = twins();
    const { alpha, beta } = harness.projects;
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(1);
    harness.engine.fail(
      (url) => isSnapshot(url) && url.includes("/alpha/"),
      () => new Response("{}", { status: 503 }),
      1_000,
    );
    act(() => harness.engine.gap("alpha"));
    act(() => harness.engine.publish(...asks(beta.emit, "third", "r3")));
    await expect.poll(() => shown.length, WAIT).toBe(2);
    expect(audio.cues).toEqual(["chime", "chime"]);
    expect(shown.map((n) => n.closed)).toEqual([false, false]);
    await expect.poll(() => document.title, WAIT).toBe("(4) Taskville");
  });

  // Breaks if a notification already on the desktop keeps a name after privacy is turned on.
  it("closes notifications that carry names when privacy is turned on", async () => {
    const harness = twins();
    const { alpha, beta } = harness.projects;
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(1);

    act(() => getSettingsStore().set("privacyMode", true));
    expect(shown.map((n) => n.closed)).toEqual([true]);

    // One raised under privacy says no name, so it stays.
    act(() => harness.engine.publish(...asks(beta.emit, "third", "r3")));
    await expect.poll(() => shown.length, WAIT).toBe(2);
    expect(`${shown[1]?.title} ${shown[1]?.body}`).not.toMatch(/alpha|beta|third|lead/u);
    act(() => getSettingsStore().set("privacyMode", false));
    act(() => getSettingsStore().set("privacyMode", true));
    expect(shown.map((n) => n.closed)).toEqual([true, false]);
    expect(audio.cues).toEqual(["chime", "chime"]);
  });
});

describe("stage D: effects", () => {
  const played = () =>
    (window as unknown as { __taskvilleCelebrations?: () => { kind: string }[] })
      .__taskvilleCelebrations?.()
      .map((entry) => entry.kind) ?? [];
  const merge = (emit: ReturnType<typeof eventLog>) =>
    emit("git.merge", {
      repo: "synthetic",
      sha: "a".repeat(40),
      parents: ["b".repeat(40), "c".repeat(40)],
    });
  /** Past the city's one-burst-per-two-seconds, so that a second one would show. */
  const rested = () => new Promise((resolve) => setTimeout(resolve, 2_200));

  beforeEach(() => {
    const url = new URL(location.href);
    url.searchParams.set("debug", "celebrations");
    window.history.replaceState(null, "", url);
  });
  afterEach(() => {
    const url = new URL(location.href);
    url.searchParams.delete("debug");
    window.history.replaceState(null, "", url);
  });

  // Breaks if an effect plays for what is read to catch up, twice for one event, or for a
  // project the filter leaves out.
  it("plays one effect for one live event, none on catch-up, and follows the filter", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    harness.engine.add("alpha", [member(alpha, "lead", "alpha lead")]);
    harness.engine.add("beta", [member(beta, "lead", "beta lead")]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await expect.poll(() => "__taskvilleCelebrations" in window, WAIT).toBe(true);

    const first = merge(alpha);
    act(() => harness.engine.publish(first));
    await expect.poll(played, WAIT).toEqual(["merge-burst"]);
    await rested();
    act(() => harness.engine.publish(first));
    expect(played()).toEqual(["merge-burst"]);

    // Missed while disconnected: read from the timeline, so not acted out.
    act(() => {
      harness.engine.drop();
      harness.engine.append(merge(alpha), member(alpha, "late", "late"));
    });
    await expect.poll(() => rows().length, WAIT).toBe(3);
    await expect.poll(() => harness.open(), WAIT).toBe(1);
    act(() => filterProject("beta"));
    act(() => harness.engine.publish(merge(alpha)));
    await rested();
    expect(played()).toEqual(["merge-burst"]);
    act(() => harness.engine.publish(merge(beta)));
    await expect.poll(played, WAIT).toEqual(["merge-burst", "merge-burst"]);
    act(() => filterProject(null));
    expect(played()).toEqual(["merge-burst", "merge-burst"]);
  });
});

// Stage E: what #587 asks to be checked, where no test above says it whole.

/** An asking card in the city, by its project. */
const cityCard = (project: string) =>
  cardsAsking(true).find((one) => one.dataset.project === project);
const openCity = async (project: string) => {
  await expect.poll(() => cityCard(project), WAIT).toBeDefined();
  await userEvent.click(cityCard(project) as HTMLElement);
};
const decisions = () =>
  page
    .getByRole("button", { name: /^(Allow once|Deny)$/ })
    .elements()
    .filter((button) => !(button as HTMLButtonElement).disabled);
/** Every request whose exact input was asked for, as "project request". */
function watchingInputs(served: typeof fetch) {
  const inputs: string[] = [];
  const fetcher: typeof fetch = (input, init) => {
    const url = new URL(String(input), location.origin);
    const [, , area, id = ""] = url.pathname.split("/").map(decodeURIComponent);
    if (area === "requests") inputs.push(`${url.searchParams.get("projectId")} ${id}`);
    return served(input, init);
  };
  return { inputs, fetch: fetcher };
}

describe("stage E: one run through every state", () => {
  afterEach(() => getSettingsStore().set("privacyMode", false));

  const KITE_REQUEST = "bridge:request:f1100002-0000-4000-8000-000000000001";
  const KITE_ASKER = "f1100000-0000-4000-8000-000000000001";
  const agentIds = () => rows().map((r) => r.dataset.agentId ?? "");
  const inProjects = () =>
    agentIds()
      .map((id) => projectOfAgent.get(id))
      .sort();
  const askers = () =>
    cardsAsking(true)
      .map((one) => one.dataset.project)
      .sort();
  const KITE = Array<string>(4).fill("kite-fen");
  const LANTERN = Array<string>(2).fill("lantern-shoal");
  const ALL = [...KITE, ...LANTERN];
  const BOTH = ["kite-fen", "lantern-shoal"];

  // Breaks if any state loses or invents an agent or a request, offers a decision it must not,
  // or sends anything by itself.
  it("keeps all six agents and both requests, live, recorded, private, offline, resumed, late and unpaired", async () => {
    const harness = everydayEngine();
    harness.hold("kite-fen", KITE_REQUEST, "echo held-in-kite", KITE_ASKER);
    await mount({ fetch: withArchive(harness.fetch, "kite-fen", "Before the storm") });

    // Live.
    await expect.poll(inProjects, WAIT).toEqual(ALL);
    await expect.poll(askers, WAIT).toEqual(BOTH);
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
    await openCity("kite-fen");
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo held-in-kite");
    await expect.poll(() => decisions().length, WAIT).toBe(2);
    await openCity("lantern-shoal");
    await expect.poll(() => card()?.textContent, WAIT).toContain("not held by Taskville");
    expect(decisions()).toEqual([]);

    // Recorded: each project's own, then an archive of one. Nothing can be answered.
    const choose = (name: string) =>
      page
        .getByRole("group", { name: "Projects" })
        .getByRole("button", { name: new RegExp(`^${name}(:|$)`) })
        .click(WAIT);
    for (const [project, name, members] of [
      ["kite-fen", "Kite Fen", KITE],
      ["lantern-shoal", "Lantern Shoal", LANTERN],
    ] as const) {
      await closeList();
      await choose(name);
      await openList();
      await openHistory();
      await expect.poll(recording, WAIT).toBe(true);
      await expect.poll(inProjects, WAIT).toEqual(members);
      await expect.poll(askers, WAIT).toEqual([project]);
      await openCity(project);
      await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
      expect(decisions()).toEqual([]);
      if (project === "kite-fen") {
        await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
        await expect
          .poll(() => document.querySelector('span[title^="HISTORY"]')?.getAttribute("title"), WAIT)
          .toContain("Before the storm");
        await expect.poll(inProjects, WAIT).toEqual(members);
        expect(decisions()).toEqual([]);
      }
      await backToLive().click();
      await expect.poll(recording, WAIT).toBe(false);
    }
    await closeList();
    await allProjects().click();
    await openList();
    await expect.poll(inProjects, WAIT).toEqual(ALL);
    await expect.poll(askers, WAIT).toEqual(BOTH);

    // Private: the same people and requests, by number.
    const words = () => [...rows(), ...cardsAsking(true)].map((one) => one.textContent).join("\n");
    act(() => getSettingsStore().set("privacyMode", true));
    await expect.poll(words, WAIT).toMatch(/Session \d/);
    expect(words()).not.toMatch(/Brindlefin|index-scout|canopy|tidepool|held-in-kite/);
    expect(inProjects()).toEqual(ALL);
    expect(askers()).toEqual(BOTH);
    expect(document.title).toBe("(2) Taskville");
    expect(decisions()).toEqual([]);
    act(() => getSettingsStore().set("privacyMode", false));
    await expect.poll(words, WAIT).toMatch(/Brindlefin/);

    // One project offline: it keeps its people and requests, and only the other can be answered.
    let down = true;
    harness.engine.fail(
      (url) => down && isSnapshot(url) && url.includes("/lantern-shoal/"),
      () => new Response("{}", { status: 503 }),
      1_000,
    );
    act(() => harness.engine.gap("lantern-shoal"));
    await openCity("lantern-shoal");
    await expect.poll(() => card()?.textContent, WAIT).toContain("Not connected to Taskville");
    expect(inProjects()).toEqual(ALL);
    expect(askers()).toEqual(BOTH);
    await openCity("kite-fen");
    await expect.poll(() => decisions().length, WAIT).toBe(2);
    down = false;
    await openCity("lantern-shoal");
    await expect.poll(() => card()?.textContent, WAIT).not.toContain("Not connected");

    // Hidden and resumed: what happened meanwhile arrives, once, over one stream.
    const lantern = eventLog("lantern-shoal");
    for (const _ of harness.engine.log("lantern-shoal")) {
      lantern("agent.connected", {}, { agentId: "unused" });
    }
    const codex = {
      agentId: "codex:f1100000-0000-4000-8000-000000000004",
      sessionId: "f1100000-0000-4000-8000-000000000004",
      sourceId: "codex",
    };
    let visibility = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    onTestFinished(() => {
      Reflect.deleteProperty(document, "visibilityState");
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      harness.engine.drop();
      harness.engine.append(
        lantern(
          "tool_call.started",
          { toolCallId: "meanwhile", toolName: "Edit", filePaths: ["/synthetic/meanwhile.ts"] },
          codex,
        ),
      );
    });
    visibility = "visible";
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(words, WAIT).toMatch(/meanwhile\.ts/);
    expect(inProjects()).toEqual(ALL);
    expect(askers()).toEqual(BOTH);
    await expect.poll(() => harness.open(), WAIT).toBe(1);

    // Late data: a request that arrives after the fact counts as expired, wherever it is said.
    const kite = eventLog("kite-fen");
    for (const _ of harness.engine.log("kite-fen")) kite("agent.connected", {}, { agentId: "no" });
    const second = {
      agentId: "claude-code:f1100000-0000-4000-8000-000000000002",
      sessionId: "f1100000-0000-4000-8000-000000000002",
    };
    act(() =>
      harness.engine.publish(
        kite(
          "request.opened",
          { requestId: "late", kind: "permission", toolName: "Bash" },
          { ...second, sourceId: BRIDGE_SOURCE_ID, late: true },
        ),
        // And something after it, which shows when both have arrived.
        lantern(
          "agent.registered",
          {
            sourceAgentId: codex.sessionId,
            displayName: "Latecomer",
            role: "dev",
            kind: "session",
          },
          codex,
        ),
      ),
    );
    await expect.poll(words, WAIT).toMatch(/Latecomer/);
    expect(inProjects()).toEqual(ALL);
    expect(askers()).toEqual(BOTH);
    expect(document.title).toBe("(2) Taskville");

    // Unpaired: nothing is left, and the whole run sent nothing.
    act(() => pairing.set({ status: "unpaired" }));
    await expect.element(page.getByText("Not paired")).toBeVisible();
    await expect.poll(() => harness.open(), WAIT).toBe(0);
    expect([rows().length, cardsAsking(true).length, card()]).toEqual([0, 0, null]);
    expect(dataStore.getState().state).toBeNull();
    expect(attentionStore.getState().feed).toEqual({});
    expect(document.title).toBe("Taskville");
    expect(harness.commands).toEqual([]);
    expect(harness.peak()).toBe(1);
  });
});

/** Codex asks in lantern, held or not as `codex` says, and Claude Code holds one in harbour. */
function runtimes(codex: string, projects: readonly ("lantern" | "harbour")[]) {
  const harness = appEngine();
  for (const project of projects) {
    const emit = eventLog(project);
    const runtime = project === "lantern" ? "codex" : "claude-code";
    const ids = { agentId: "lead", sessionId: "s1", sourceId: runtime };
    harness.engine.add(project, [
      emit(
        "agent.registered",
        { sourceAgentId: "lead", displayName: `${project} lead`, role: "dev", kind: "session" },
        ids,
      ),
      emit("session.started", { workingDirectory: `/synthetic/${project}` }, ids),
      emit(
        "request.opened",
        { requestId: "r1", kind: "permission", toolName: "Bash" },
        { ...ids, sourceId: project === "lantern" ? codex : BRIDGE_SOURCE_ID },
      ),
    ]);
    harness.hold(project, "r1", `echo exact-${project}`);
  }
  return harness;
}

describe("stage E: #589 D1, whose hold can be answered", () => {
  const UNHELD = "taskville:bridge-unheld";

  // Breaks if opening the request, or choosing its agent or project, makes it answerable here.
  it("never offers a decision on a Codex request that arrived under All projects", async () => {
    const harness = runtimes(UNHELD, ["lantern", "harbour"]);
    const { inputs, fetch } = watchingInputs(harness.fetch);
    await mount({ fetch });
    await expect.poll(() => cityCard("lantern")?.textContent, WAIT).toContain("Answer in terminal");
    expect(cityCard("harbour")?.textContent).toContain("Review here");
    const unanswerable = async () => {
      await expect.poll(() => card()?.textContent, WAIT).toContain("not held by Taskville");
      expect(card()?.textContent).toContain("lantern lead");
      expect(decisions()).toEqual([]);
      expect(cityCard("lantern")?.textContent).toContain("Answer in terminal");
    };

    await openCity("lantern");
    await unanswerable();
    await row(/harbour lead/).click();
    await row(/lantern lead/).click();
    await unanswerable();
    expect(told(harness)).toBeNull();

    await closeList();
    await filterButton("lantern").click();
    await expect.poll(() => told(harness), WAIT).toBe("lantern");
    await openCity("lantern");
    await unanswerable();
    expect(inputs.filter((asked) => asked.startsWith("lantern "))).toEqual([]);
    expect(harness.commands).toEqual([]);
  });

  // Breaks if a filter keeps a Codex hold from being answered, or takes the other project's
  // Claude Code hold out of reach, or sends an answer to the wrong project.
  it("offers a Codex hold in the chosen project and a Claude Code hold in another, at once", async () => {
    const harness = runtimes(BRIDGE_SOURCE_ID, ["lantern", "harbour"]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await closeList();
    await filterButton("lantern").click();
    await expect.poll(() => told(harness), WAIT).toBe("lantern");
    for (const project of ["harbour", "lantern"]) {
      await openCity(project);
      await expect.poll(() => card()?.textContent, WAIT).toContain(`echo exact-${project}`);
      await expect.poll(() => decisions().length, WAIT).toBe(2);
    }
    await page.getByRole("button", { name: "Allow once" }).click();
    await expect.poll(() => harness.commands.length, WAIT).toBe(1);
    expect(harness.commands[0]).toMatchObject({ projectId: "lantern", requestId: "r1" });
  });

  // Breaks if a decision waits for a choice where there is nothing to choose between.
  it("offers a Codex hold in the only project, with none chosen", async () => {
    const harness = runtimes(BRIDGE_SOURCE_ID, ["lantern"]);
    await mount(harness);
    await openCity("lantern");
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-lantern");
    await expect.poll(() => decisions().length, WAIT).toBe(2);
    expect(harness.cityUrls().filter((url) => url.includes("selected="))).toEqual([]);
  });
});

describe("stage E: an archive of another project", () => {
  // Breaks if a recording of one project can act on, or be answered for, the project that was
  // open before it, though every ID is the same in both.
  it("shows that archive alone, answers nothing, and goes back to the live request that calls", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    const { inputs, fetch } = watchingInputs(withArchive(harness.fetch, "beta", "Beta's archive"));
    await mount({ fetch });
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await row(/alpha lead/).click();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo exact-alpha");

    await closeList();
    await filterButton("beta").click();
    await openList();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    await page.getByLabelText("Timeline", { exact: true }).selectOptions(ARCHIVE);
    await expect
      .poll(() => rows().map(rowName), WAIT)
      .toEqual([expect.stringContaining("beta lead")]);
    await row(/beta lead/).click();
    await expect.poll(() => card()?.getAttribute("data-readonly"), WAIT).toBe("true");
    expect(card()?.textContent).not.toContain("alpha");
    expect(decisions()).toEqual([]);
    // Nothing was read for the recorded request.
    expect(inputs).not.toContain("beta r1");

    // Both live requests are answered elsewhere, and a new one comes from alpha.
    const release = harness.holdInputs();
    harness.hold("alpha", "r2", "echo alpha-again", "s2");
    const answered = (of: ReturnType<typeof twin>) =>
      of.emit(
        "request.resolved",
        { requestId: "r1", resolution: "answered_elsewhere" },
        { ...of.ids, sourceId: BRIDGE_SOURCE_ID },
      );
    act(() =>
      harness.engine.publish(
        answered(alpha),
        answered(harness.projects.beta),
        member(alpha.emit, "second", "second"),
        alpha.emit("session.started", {}, { agentId: "second", sessionId: "s2" }),
        alpha.emit(
          "request.opened",
          { requestId: "r2", kind: "permission", toolName: "Bash" },
          { agentId: "second", sessionId: "s2", sourceId: BRIDGE_SOURCE_ID },
        ),
      ),
    );
    await page.getByRole("button", { name: "Live: 1 needs you" }).click(WAIT);
    await expect.poll(recording, WAIT).toBe(false);
    await expect.poll(() => card()?.textContent, WAIT).toContain("second");
    expect(card()?.textContent).not.toContain("beta");
    expect(decisions()).toEqual([]);
    release();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo alpha-again");
    await expect.poll(() => decisions().length, WAIT).toBe(2);
    expect(inputs).not.toContain("beta r1");
    expect(harness.commands).toEqual([]);
  });
});
