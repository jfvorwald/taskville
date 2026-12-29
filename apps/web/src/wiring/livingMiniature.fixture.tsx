// What the LivingMiniature tests share: the scripted engine, the synthetic projects and what is
// read off the page. All data is synthetic.
import { act, StrictMode } from "react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { loadMoment } from "../../../../fixtures/moments/index.ts";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import {
  projectStateHash,
  REDUCER_VERSION,
  replay,
} from "../../../../packages/domain/src/reducer/index.ts";
import { clickRow } from "../../test/clickRow.ts";
import { at, eventLog, FakeCityEngine, SECRET, sse } from "../../test/data/fake-city-engine.ts";
import { App } from "../App.tsx";
import { getSoundscape } from "../audio/index.ts";
import { useQueuePage } from "../city/crew/teams/pages.ts";
import { selectionStore } from "../city/interaction/selection.ts";
import { DEFAULT_PROJECT_ID, filterProject, selectProject } from "../data/project.ts";
import { type DataStore, dataStore } from "../data/store.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import "../styles/tokens.css";
import { audio, pairing } from "./livingMiniature.mocks.tsx";

export const WAIT = { timeout: 30_000 };

export const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

/**
 * The scripted city engine plus the routes the whole app also calls, and a count of the streams
 * that are open: the city stream, a project stream or the attention feed.
 */
export function appEngine(engine = new FakeCityEngine()) {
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

export const everyday = loadMoment("everyday");

export const scored = everyday.events
  .filter((event) => event.atMs <= 30_000)
  .map((event) => event.stored);

/** Which project each Everyday agent belongs to. */
export const projectOfAgent = new Map(
  scored.flatMap((e) => (e.agentId === undefined ? [] : [[e.agentId, e.projectId] as const])),
);

/** Both Everyday projects at 00:30. */
export function everydayEngine() {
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
export function twin(name: string) {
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

export function twins() {
  const harness = appEngine();
  const projects = { alpha: twin("alpha"), beta: twin("beta") };
  for (const [name, { events }] of Object.entries(projects)) {
    harness.engine.add(name, events);
    harness.hold(name, "r1", `echo exact-${name}`);
  }
  return { ...harness, projects };
}

/** A registered session agent. */
export const member = (emit: ReturnType<typeof eventLog>, id: string, displayName: string) =>
  emit(
    "agent.registered",
    { sourceAgentId: id, displayName, role: "dev", kind: "session" },
    { agentId: id },
  );

/** A new agent that asks for permission at once. */
export const asks = (emit: ReturnType<typeof eventLog>, agentId: string, requestId: string) => [
  member(emit, agentId, agentId),
  emit(
    "request.opened",
    { requestId, kind: "permission", toolName: "Bash" },
    { agentId, sourceId: BRIDGE_SOURCE_ID },
  ),
];

export const panelName = () =>
  document.querySelector('[data-testid="agent-panel-name"]')?.textContent ?? null;

export const panelCost = () => document.querySelector('[data-testid="agent-panel-cost"]');

export const panelTab = () =>
  document.querySelector('[data-testid="agent-panel-tab-slot"]')?.getAttribute("data-tab");

/** A lead with a subagent, editing a file: the same IDs in every project. */
export function crew(name: string, emit = eventLog(name)) {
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
export const controls = () =>
  [...document.querySelectorAll<HTMLElement>("button, select")].filter((element) => {
    const box = element.getBoundingClientRect();
    return box.height > 0 && box.top < 70;
  });

export const highlight = () =>
  (
    window as unknown as {
      __taskvilleCrewHighlight?: () => { parentId: string; familyIds: string[] } | null;
    }
  ).__taskvilleCrewHighlight?.();

export const rows = () => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="agent-list"] [data-agent-id]'),
];

export const projectsShown = () =>
  new Set(rows().flatMap((row) => projectOfAgent.get(row.dataset.agentId ?? "") ?? [])).size;

export const card = () => document.querySelector('[data-testid="action-card"]');

/** The row's own name: a helper's row also names its parent. */
export const rowName = (r: HTMLElement) => r.querySelector("span")?.textContent ?? "";

export const row = (name: RegExp) => page.getByRole("row", { name });

export let view: Awaited<ReturnType<typeof render>> | undefined;

export const viewport = { width: window.innerWidth, height: window.innerHeight };

/** A lead with one teammate and `count` tasks of their own, every title naming its project. */
export function team(name: string, count: number, emit = eventLog(name)) {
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
export function Pager({ store, id, name }: { store: DataStore; id: string; name: string }) {
  const { page: at, move } = useQueuePage(store, id);
  return (
    <button type="button" onClick={() => move(1)}>
      {name} {at}
    </button>
  );
}

export const projectList = () => page.getByRole("combobox", { name: "Project" });

/** What the select would need to show its chosen option whole, against what it has. */
export function optionFits(select: HTMLSelectElement): { needs: number; has: number } {
  const probe = select.cloneNode(false) as HTMLSelectElement;
  probe.append(new Option(select.selectedOptions[0]?.textContent ?? ""));
  Object.assign(probe.style, { position: "fixed", width: "auto", maxWidth: "none", flex: "none" });
  select.parentElement?.append(probe);
  const needs = probe.offsetWidth;
  probe.remove();
  return { needs, has: select.offsetWidth };
}

export const ARCHIVE = "archive:5f0d0000-0000-4000-8000-000000000001";

export const ARCHIVE_LABEL =
  "Everything the harbour restoration team did before the autumn storms of 2025";

/** One archive in every project: a copy of `project`'s record under its own ID. */
export function withArchive(
  served: typeof fetch,
  project: string,
  label = ARCHIVE_LABEL,
): typeof fetch {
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

export async function mount(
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

/** Two projects at work, and somebody in beta asking. */
export function neighbours() {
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

export const cardsAsking = (asking: boolean) =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="agent-label"]')].filter(
    (one) => (one.dataset.request !== undefined) === asking,
  );

/** Whose ordinary cards are drawn, and whose requests with their numbers. */
export const drawnCards = () => ({
  ordinary: [...new Set(cardsAsking(false).map((one) => one.dataset.project))].sort(),
  asking: cardsAsking(true).map(
    (one) => `${one.dataset.project} ${one.querySelector("span span")?.textContent}`,
  ),
});

export const EVERYONE = { ordinary: ["alpha", "beta"], asking: ["beta 1"] };

export const ALPHA_ONLY = { ordinary: ["alpha"], asking: ["beta 1"] };

export const BETA_ONLY = { ordinary: ["beta"], asking: ["beta 1"] };

export const filterButton = (name: string) =>
  page
    .getByRole("group", { name: "Projects" })
    .getByRole("button", { name: new RegExp(`^Project ${name}(:|$)`) });

/** The filters that look chosen. */
export const chosenFilters = () =>
  [...document.querySelectorAll('[role="group"][aria-label="Projects"] [aria-pressed="true"]')].map(
    (one) => one.querySelector("bdi")?.textContent,
  );

export const allProjects = () => page.getByRole("button", { name: "All projects" });

export const remembered = () => window.localStorage.getItem("taskville.filter");

/** The project the engine was last told about. */
export const told = (harness: { cityUrls(): string[] }) =>
  new URL(harness.cityUrls().at(-1) ?? "", location.origin).searchParams.get("selected");

export const footLine = () =>
  document.querySelector('[data-testid="recent-line"]')?.textContent ?? "";

export const closeList = () => page.getByRole("button", { name: "Close the agent list" }).click();

export const openList = () => page.getByRole("button", { name: /^Agents \d+$/ }).click();

/** Whether a recording is shown, and who is in the list. */
export const recording = () => document.querySelector('[title^="HISTORY"]') !== null;

export const listed = () =>
  rows()
    .map((r) => r.querySelector("bdi")?.textContent ?? "")
    .sort();

export const ALPHAS = ["alpha lead", "alpha scout"];

export const BETAS = ["asker", "beta lead", "beta scout"];

export const openHistory = () =>
  page.getByRole("button", { name: "History", exact: true }).click(WAIT);

export const backToLive = () => page.getByRole("button", { name: /^Back to live/u });

export const box = (element: Element) => element.getBoundingClientRect();

export const apart = (one: Element, other: Element) => {
  const a = box(one);
  const b = box(other);
  return a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
};

/** Whether a press in the middle of `element` reaches it. */
export const reachable = (element: Element) => {
  const { left, top, width, height } = box(element);
  return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
};

/** A recorded path, every part of which is marked. */
export const MARKED_FILE = "/synthetic/MKFOLDER/MKFILE.MKEXT";

/** Every free text and path field holds a word starting "MK", which privacy may not show. */
export function marked(emit = eventLog("alpha")) {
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
export function leaks(): string[] {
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

export const hide = (on: boolean) => act(() => getSettingsStore().set("privacyMode", on));

export interface Shown {
  title: string;
  body: string;
  tag: string;
  closed: boolean;
  click(): void;
}

/** The browser's notifications, counted: what was shown, what was closed, and a way to click. */
export function fakeNotifications(): Shown[] {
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

// The asking cards, the decisions on offer and the exact inputs read.

/** An asking card in the city, by its project. */
export const cityCard = (project: string) =>
  cardsAsking(true).find((one) => one.dataset.project === project);

export const openCity = async (project: string) => {
  await expect.poll(() => cityCard(project), WAIT).toBeDefined();
  await clickRow(() => cityCard(project));
};

export const decisions = () =>
  page
    .getByRole("button", { name: /^(Allow once|Deny)$/ })
    .elements()
    .filter((button) => !(button as HTMLButtonElement).disabled);

/** Every request whose exact input was asked for, as "project request". */
export function watchingInputs(served: typeof fetch) {
  const inputs: string[] = [];
  const fetcher: typeof fetch = (input, init) => {
    const url = new URL(String(input), location.origin);
    const [, , area, id = ""] = url.pathname.split("/").map(decodeURIComponent);
    if (area === "requests") inputs.push(`${url.searchParams.get("projectId")} ${id}`);
    return served(input, init);
  };
  return { inputs, fetch: fetcher };
}

/** Codex asks in lantern, held or not as `codex` says, and Claude Code holds one in harbour. */
export function runtimes(codex: string, projects: readonly ("lantern" | "harbour")[]) {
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

/** What every file of these tests does before and after each one. Call it once, at the top. */
export function livingPage(): void {
  vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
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
}
