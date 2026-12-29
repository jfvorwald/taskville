import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page, utils } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { Attention } from "../../data/domain.ts";
import { createDataStore, type DataStore } from "../../data/store.ts";
import { SessionProvider } from "../../pairing/session.tsx";
import { ListSource } from "../agent-list/source.ts";
import { createAnchorSource } from "../host/anchors.ts";
import type { OverlayMode, OverlayProps } from "../host/types.ts";
import { publishProjectNames } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
import { ActionCard, type ActionCardProps } from "./ActionCard.tsx";

// M11.17 (#585): a card shows the exact input of the request it would answer, or offers no answer.
// Synthetic data only. Everything goes through the card's store, fetch, session and surface.

const SINCE = new Date(Date.now() - 30_000).toISOString();
/** Longer than the card's settle delay. */
const SETTLE = { timeout: 4000 };
/** Longer than one re-check of the hold. */
const RECHECK = { timeout: 9000 };
const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4).slice(0, 36)}`;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (status: number, code: string) => json(status, { error: { code, message: "no" } });

function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * `vi.waitFor` allows one second, which a loaded machine can use up on a redraw. This stays
 * under one re-check of the hold, so a re-check cannot stand in for what a test is about.
 */
const waitFor = <T,>(check: () => T, options = { timeout: 2500 }) => vi.waitFor(check, options);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Resolves before the browser paints what the last change committed. */
const beforePaint = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

// --- the world --------------------------------------------------------------------------------

interface Over {
  [key: string]: unknown;
}

const requestOf = (over: Over = {}) => ({
  id: "req-1",
  agentId: "a1",
  sessionId: "sess-1",
  kind: "permission",
  toolName: "Bash",
  answerable: true,
  openedAt: SINCE,
  state: "open",
  late: false,
  mergedRequestIds: [],
  ...over,
});

const needsYou = (agentId: string, requestId: string): Attention => ({
  agentId,
  level: "needs_you",
  kind: "permission",
  since: SINCE,
  requestId,
  heuristic: false,
});

function worldOf(request: Over = {}, name = "Ada") {
  return {
    agents: { a1: { id: "a1", displayName: name }, a2: { id: "a2", displayName: "Bo" } },
    requests: {
      "req-1": requestOf(request),
      "req-2": requestOf({ id: "req-2", agentId: "a2", sessionId: "sess-2" }),
    },
    sessions: { "sess-1": { id: "sess-1", sourceId: "claude-code", workingDirectory: "/work/a" } },
  } as never;
}

function makeStore(request: Over = {}, projectId = "proj-1"): DataStore {
  const store = createDataStore();
  store.setState({
    projectId,
    connection: "live",
    attention: [needsYou("a1", "req-1"), needsYou("a2", "req-2")],
    state: worldOf(request),
  });
  return store;
}

const held = (over: Over = {}): Over => ({
  requestId: "req-1",
  projectId: "proj-1",
  sessionId: "sess-1",
  toolName: "Bash",
  toolInput: { command: "echo alpha-input" },
  cwd: "/work/a",
  ...over,
});

interface Call {
  url: string;
  method: string;
  body?: Record<string, unknown>;
}

function createEngine() {
  const calls: Call[] = [];
  const engine = {
    calls,
    input: (_url: string): Response | Promise<Response> => json(200, held()),
    command: (body: Record<string, unknown>): Response | Promise<Response> =>
      body.type === "session.open"
        ? json(200, {
            command: {
              id: "c-open",
              requestId: body.requestId,
              status: "succeeded",
              result: { outcome: "copy-only", sessionId: "sess-1", cwd: "/work/a" },
            },
          })
        : json(200, {
            command: { id: "c-decide", requestId: body.requestId, status: "delivered" },
          }),
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body =
        init?.body === undefined
          ? undefined
          : (JSON.parse(String(init.body)) as Record<string, unknown>);
      calls.push({ url, method: init?.method ?? "GET", ...(body === undefined ? {} : { body }) });
      return init?.method === "POST" ? engine.command(body ?? {}) : engine.input(url);
    }) as typeof fetch,
  };
  return engine;
}

type Engine = ReturnType<typeof createEngine>;
const posts = (engine: Engine) => engine.calls.filter((c) => c.method === "POST");
const gets = (engine: Engine) => engine.calls.filter((c) => c.method === "GET");

// --- mounting and finding ---------------------------------------------------------------------

interface Options {
  store?: DataStore;
  engine?: Engine;
  selectedId?: string;
  mode?: OverlayMode;
  secret?: string | null;
  surface?: ActionCardProps["surface"];
  height?: number;
  /** The projects the paired city knows, where the page has a city. */
  listed?: { projectId: string; name: string }[];
}

function overlayProps(selectedId: string, mode: OverlayMode): OverlayProps {
  return {
    mode,
    surface: "browser",
    selectors: {
      counts: { subscribe: () => () => {}, getSnapshot: () => ({ active: 0, needsYou: 0 }) },
    },
    selection: { selectedId, select: () => {} },
    anchors: createAnchorSource(),
    intents: { available: mode === "live", run: () => {} },
    settings: { get: (_k, f) => f, set: () => {} },
  };
}

function tree(options: Required<Pick<Options, "store" | "engine">> & Options) {
  const { store, engine, selectedId = "a1", mode = "live", secret = "secret-1" } = options;
  const card = (
    <div style={{ position: "relative", width: 360, height: options.height ?? 640 }}>
      <ActionCard
        {...overlayProps(selectedId, mode)}
        store={store}
        fetch={engine.fetch}
        {...(options.surface === undefined ? {} : { surface: options.surface })}
      />
    </div>
  );
  const paired = secret === null ? card : <SessionProvider value={secret}>{card}</SessionProvider>;
  if (options.listed === undefined) return paired;
  const names = new Map(options.listed.map((p) => [p.projectId, p.name]));
  const listed = Object.assign(() => [], { nameOf: (id: string) => names.get(id) });
  return <ListSource.Provider value={{ store, listed }}>{paired}</ListSource.Provider>;
}

async function mount(options: Options = {}) {
  const store = options.store ?? makeStore();
  const engine = options.engine ?? createEngine();
  const view = await render(tree({ ...options, store, engine }));
  return {
    store,
    engine,
    view,
    rerender: (next: Options) => view.rerender(tree({ ...options, store, engine, ...next })),
  };
}

const card = () => document.querySelector<HTMLElement>('[data-testid="action-card"]');
const inputText = () =>
  document.querySelector<HTMLElement>('[data-testid="action-card-input"]')?.textContent ?? null;
const text = () => card()?.textContent ?? "";
const markup = () => document.body.innerHTML;
const spoken = () => utils.aria.renderAriaTree(utils.aria.generateAriaTree(document.body));

const buttons = (name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" }).elements();
const button = (name: string) => buttons(name)[0] as HTMLButtonElement | undefined;
const allow = () => button("Allow once");
const deny = () => button("Deny");
const openSession = () => button("Open session");
const reveal = () => buttons(/reveal/i)[0] as HTMLButtonElement | undefined;

async function reviewable() {
  await waitFor(() => expect(allow()?.disabled).toBe(false), SETTLE);
}

/** Nothing on screen, in the accessibility tree or in the markup holds `fragment`. */
function expectNowhere(fragment: string) {
  expect(text()).not.toContain(fragment);
  expect(spoken()).not.toContain(fragment);
  expect(markup()).not.toContain(fragment);
}

/** No answer can be given: the buttons are gone, and nothing was sent. */
function expectNoDecision(engine: Engine) {
  expect(allow()).toBeUndefined();
  expect(deny()).toBeUndefined();
  expect(posts(engine).filter((c) => c.body?.type === "permission.decide")).toHaveLength(0);
}

function stubClipboard() {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  return writeText;
}

const privacy = (on: boolean) => getSettingsStore().set("privacyMode", on);

beforeEach(() => privacy(false));
afterEach(() => {
  privacy(false);
  Reflect.deleteProperty(navigator, "clipboard");
});

// --- the same request ID in two projects -----------------------------------------------------

describe("the same request ID in another project", () => {
  function twoProjects() {
    const first = deferred();
    const second = deferred();
    const engine = createEngine();
    engine.input = (url) => (url.endsWith("projectId=proj-1") ? first.promise : second.promise);
    const answerFirst = () =>
      first.resolve(json(200, held({ toolInput: { command: "echo first-project-input" } })));
    const answerSecond = () =>
      second.resolve(
        json(200, held({ projectId: "proj-2", toolInput: { command: "echo second-input" } })),
      );
    return { engine, answerFirst, answerSecond };
  }

  /** The store switches to the other project, as choosing one in the header does. */
  function switchTo(store: DataStore, projectId: string) {
    store.setState({ projectId, state: worldOf({}, "Ada") });
  }

  it("drops a first lookup that answers last: not shown, not spoken, nothing sent", async () => {
    const { engine, answerFirst, answerSecond } = twoProjects();
    const { store } = await mount({ engine });
    await waitFor(() => expect(gets(engine)).toHaveLength(1));
    switchTo(store, "proj-2");
    await waitFor(() => expect(gets(engine)).toHaveLength(2));
    answerSecond();
    await waitFor(() => expect(inputText()).toBe("echo second-input"));
    answerFirst();
    await sleep(100);
    expect(inputText()).toBe("echo second-input");
    expectNowhere("first-project-input");
    expect(posts(engine)).toHaveLength(0);
  });

  it("removes the first project's loaded input before the next paint", async () => {
    const { engine, answerFirst } = twoProjects();
    const { store } = await mount({ engine });
    answerFirst();
    await reviewable();
    switchTo(store, "proj-2");
    await beforePaint();
    expectNowhere("first-project-input");
    expect(allow()?.disabled ?? true).toBe(true);
    expect(deny()?.disabled ?? true).toBe(true);
    expect(posts(engine)).toHaveLength(0);
  });

  it("does not carry a typed note to the other project's request", async () => {
    const engine = createEngine();
    engine.input = (url) =>
      json(200, held({ projectId: new URL(url, "http://x").searchParams.get("projectId") }));
    const { store } = await mount({ engine });
    await reviewable();
    await page.getByRole("textbox", { name: /note/i }).fill("note for the first project");
    switchTo(store, "proj-2");
    await beforePaint();
    await reviewable();
    deny()?.click();
    await waitFor(() => expect(posts(engine)).toHaveLength(1));
    expect(posts(engine)[0]?.body).toMatchObject({
      projectId: "proj-2",
      decision: { behavior: "deny" },
    });
    expect(JSON.stringify(posts(engine)[0]?.body)).not.toContain("first project");
  });

  it("does not keep a finished request's card for another project's agent", async () => {
    const { store, engine } = await mount();
    await reviewable();
    store.setState({
      projectId: "proj-2",
      attention: [],
      state: { agents: {}, requests: {}, sessions: {} } as never,
    });
    await beforePaint();
    expect(card()).toBeNull();
    await sleep(100);
    expect(gets(engine).every((c) => c.url.endsWith("projectId=proj-1"))).toBe(true);
  });
});

// --- the lookup must be of this very request --------------------------------------------------

describe("a lookup that does not match the request shown", () => {
  it.each([
    ["project", { projectId: "proj-other" }],
    ["session", { sessionId: "sess-other" }],
    ["request", { requestId: "req-other" }],
    ["tool", { toolName: "Write" }],
  ])("another %s: no input, no answer, a plain reason and Open session", async (_name, over) => {
    const engine = createEngine();
    engine.input = () =>
      json(200, held({ ...over, toolInput: { command: "echo someone-elses-input" } }));
    await mount({ engine });
    await waitFor(() => expect(text()).toMatch(/does not match|could not load/i));
    await sleep(700);
    expect(inputText()).toBeNull();
    expectNowhere("someone-elses-input");
    expectNoDecision(engine);
    expect(openSession()?.disabled).toBe(false);
  });
});

describe("a question or a plan", () => {
  it.each(["AskUserQuestion", "ExitPlanMode"])(
    "%s is never looked up or answered, even when held: Open session only",
    async (toolName) => {
      const engine = createEngine();
      engine.input = () => json(200, held({ toolName }));
      await mount({ store: makeStore({ toolName }), engine });
      await sleep(700);
      expect(gets(engine)).toHaveLength(0);
      expect(inputText()).toBeNull();
      expectNoDecision(engine);
      expect(openSession()?.disabled).toBe(false);
    },
  );
});

describe("an input that is empty, malformed or clipped", () => {
  const cut = JSON.stringify(held({ toolInput: { command: "echo clipped-input" } })).slice(0, -20);
  const cases: Array<[string, () => Response]> = [
    ["no toolInput", () => json(200, held({ toolInput: undefined }))],
    ["a null input", () => json(200, held({ toolInput: null }))],
    ["an empty string", () => json(200, held({ toolInput: "" }))],
    ["only spaces", () => json(200, held({ toolInput: "  \n " }))],
    ["an empty object", () => json(200, held({ toolInput: {} }))],
    ["an empty list", () => json(200, held({ toolInput: [] }))],
    ["a blank command", () => json(200, held({ toolInput: { command: " " } }))],
    [
      "a blank command beside a description",
      () => json(200, held({ toolInput: { command: "", description: "clipped-input" } })),
    ],
    ["a bare number", () => json(200, held({ toolInput: 7 }))],
    ["no tool name", () => json(200, held({ toolName: undefined }))],
    ["no session", () => json(200, held({ sessionId: undefined }))],
    ["no project", () => json(200, held({ projectId: undefined }))],
    ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
    ["a body cut off", () => new Response(cut, { status: 200 })],
    [
      "a body marked truncated",
      () => json(200, held({ truncated: true, toolInput: { command: "echo clipped-input" } })),
    ],
    [
      "a body marked clipped",
      () => json(200, held({ clipped: true, toolInput: { command: "echo clipped-input" } })),
    ],
    ["a server error", () => refusal(500, "internal")],
    ["an unauthorized session", () => refusal(401, "unauthorized")],
  ];

  it.each(cases)("%s: no answer, a reason and Open session", async (_name, respond) => {
    const engine = createEngine();
    engine.input = respond;
    await mount({ engine });
    await waitFor(() => expect(text()).toMatch(/cannot be answered|could not load/i));
    await sleep(700);
    expect(inputText()).toBeNull();
    expectNowhere("clipped-input");
    expectNoDecision(engine);
    expect(openSession()?.disabled).toBe(false);
  });

  it("offers a fresh lookup after a failed one, never an approval", async () => {
    const engine = createEngine();
    engine.input = () => refusal(500, "internal");
    await mount({ engine });
    await waitFor(() => expect(button("Try again")).toBeDefined());
    expect(allow()).toBeUndefined();
    engine.input = () => json(200, held());
    button("Try again")?.click();
    await reviewable();
    expect(inputText()).toBe("echo alpha-input");
    expect(gets(engine)).toHaveLength(2);
  });
});

describe("a request the card cannot identify", () => {
  it("no tool: never looked up, never answered, Open session", async () => {
    const { engine } = await mount({ store: makeStore({ toolName: undefined }) });
    await waitFor(() => expect(text()).toMatch(/cannot be answered/i));
    await sleep(100);
    expect(gets(engine)).toHaveLength(0);
    expectNoDecision(engine);
    expect(openSession()?.disabled).toBe(false);
  });

  it("no session: never looked up, never answered, and no Open session", async () => {
    const { engine } = await mount({ store: makeStore({ sessionId: undefined }) });
    await waitFor(() => expect(text()).toMatch(/cannot be answered/i));
    await sleep(100);
    expect(gets(engine)).toHaveLength(0);
    expectNoDecision(engine);
    expect(openSession()).toBeUndefined();
    expect(text()).toMatch(/terminal/i);
  });

  it("no project: never looked up, never answered", async () => {
    const store = makeStore();
    store.setState({ projectId: null });
    const { engine } = await mount({ store });
    await sleep(100);
    expect(gets(engine)).toHaveLength(0);
    expectNoDecision(engine);
  });

  it("labels an unheld request's reason as the agent's words", async () => {
    const store = makeStore({
      answerable: false,
      reason: { text: "Run the harmless cleanup", masked: false, truncated: false },
    });
    await mount({ store });
    await waitFor(() => expect(text()).toContain("Run the harmless cleanup"));
    expect(text()).toMatch(/the agent said: .?Run the harmless cleanup/i);
    expect(text()).toMatch(/terminal/i);
    expect(inputText()).toBeNull();
  });
});

// --- the hold -------------------------------------------------------------------------------

describe("when the hold ends", () => {
  it("a release learned at lookup: no answer buttons, the request stays", async () => {
    const engine = createEngine();
    engine.input = () => refusal(410, "request_expired");
    await mount({ engine });
    await waitFor(() => expect(text()).toMatch(/hold ended/i));
    expectNoDecision(engine);
    expect(text()).toContain("Ada");
    expect(text()).toMatch(/terminal|open the session/i);
    expect(openSession()?.disabled).toBe(false);
    expect(button("Try again")).toBeUndefined();
  });

  it("a request the engine no longer has is not offered a fresh lookup", async () => {
    const engine = createEngine();
    engine.input = () => refusal(404, "unknown_request");
    await mount({ engine });
    await waitFor(() => expect(text()).toMatch(/no longer has/i));
    expectNoDecision(engine);
    expect(button("Try again")).toBeUndefined();
  });

  it.each([
    ["released", () => refusal(410, "request_expired")],
    ["unknown to the engine", () => refusal(404, "unknown_request")],
    ["now for another session", () => json(200, held({ sessionId: "sess-other" }))],
    ["changed", () => json(200, held({ toolInput: { command: "echo swapped-input" } }))],
    ["unreachable", () => refusal(500, "internal")],
  ])(
    "a shown request found %s loses its buttons and input without a click",
    async (_name, then) => {
      const engine = createEngine();
      await mount({ engine });
      await reviewable();
      engine.input = then;
      await waitFor(() => expect(allow()).toBeUndefined(), RECHECK);
      expectNoDecision(engine);
      expect(inputText()).toBeNull();
      expectNowhere("alpha-input");
      expectNowhere("swapped-input");
      expect(text()).toContain("Ada");
      expect(openSession()?.disabled).toBe(false);
    },
  );

  it("forgets revealed values when the hold is released", async () => {
    const engine = createEngine();
    engine.input = () => json(200, held({ toolInput: { command: `export T=${TOKEN}` } }));
    await mount({ engine });
    await waitFor(() => expect(reveal()).toBeDefined());
    reveal()?.click();
    await waitFor(() => expect(inputText()).toContain(TOKEN));
    engine.input = () => refusal(410, "request_expired");
    await waitFor(() => expect(inputText()).toBeNull(), RECHECK);
    expectNowhere(TOKEN);
  });

  it("keeps the buttons past a clock hint while the engine still holds", async () => {
    const store = makeStore({ expiresAt: new Date(Date.now() - 60_000).toISOString() });
    const { engine } = await mount({ store });
    await reviewable();
    await waitFor(() => expect(gets(engine).length).toBeGreaterThan(1), RECHECK);
    expect(allow()?.disabled).toBe(false);
  });

  it.each(["before", "during"])(
    "leaves the outcome to a decision when a re-check started %s it finds the hold gone",
    async (when) => {
      const recheck = deferred();
      const command = deferred();
      const engine = createEngine();
      engine.command = () => command.promise;
      await mount({ engine });
      await reviewable();
      engine.input = () => recheck.promise;
      if (when === "before") await waitFor(() => expect(gets(engine)).toHaveLength(2), RECHECK);
      allow()?.click();
      if (when === "during") await waitFor(() => expect(gets(engine)).toHaveLength(2), RECHECK);
      // The decision takes the hold, so the engine no longer has it to show.
      recheck.resolve(refusal(410, "request_expired"));
      await sleep(100);
      expect(text()).not.toMatch(/hold ended/i);
      expect(allow()?.disabled).toBe(true);
      command.resolve(json(200, { command: { id: "c", requestId: "req-1", status: "delivered" } }));
      await waitFor(() => expect(text()).toMatch(/sent, unconfirmed/i));
    },
  );

  it("drops a re-check that was asked before a decision that then failed", async () => {
    const stale = deferred();
    const engine = createEngine();
    engine.command = () => refusal(500, "internal");
    await mount({ engine });
    await reviewable();
    engine.input = () => stale.promise;
    await waitFor(() => expect(gets(engine)).toHaveLength(2), RECHECK);
    allow()?.click();
    await waitFor(() => expect(page.getByRole("alert").elements()).toHaveLength(1));
    stale.resolve(refusal(410, "request_expired"));
    await sleep(100);
    expect(inputText()).toBe("echo alpha-input");
    expect(text()).not.toMatch(/hold ended/i);
  });

  it.each(["expired", "answered_elsewhere", "answered_here"])(
    "a request recorded as %s has no answer buttons and no input",
    async (state) => {
      const { store, engine } = await mount();
      await reviewable();
      store.setState({ state: worldOf({ state }) });
      await beforePaint();
      expectNoDecision(engine);
      expect(inputText()).toBeNull();
      expectNowhere("alpha-input");
      expect(text()).toContain("Ada");
    },
  );

  it("sends nothing on a click that lands before the card has redrawn an answered request", async () => {
    const { store, engine } = await mount();
    await reviewable();
    const [allowed, denied] = [allow(), deny()];
    store.setState({ state: worldOf({ state: "answered_elsewhere" }) });
    allowed?.click();
    denied?.click();
    await sleep(100);
    expect(posts(engine)).toHaveLength(0);
  });
});

describe("a click that lands before the card has redrawn", () => {
  it.each([
    ["another session", { sessionId: "sess-other" }, "proj-1"],
    ["another tool", { toolName: "Write" }, "proj-1"],
    ["another project", {}, "proj-2"],
  ])("sends nothing once the store holds %s", async (_name, over, projectId) => {
    const { store, engine } = await mount();
    await reviewable();
    const [allowed, denied, open] = [allow(), deny(), openSession()];
    store.setState({ projectId, state: worldOf(over) });
    allowed?.click();
    denied?.click();
    open?.click();
    await sleep(100);
    expect(posts(engine)).toHaveLength(0);
  });
});

describe("a request that changes under the card", () => {
  const changes: Array<[string, (store: DataStore) => void]> = [
    ["tool", (store) => store.setState({ state: worldOf({ toolName: "Write" }) })],
    ["session", (store) => store.setState({ state: worldOf({ sessionId: "sess-other" }) })],
    [
      "request, the agent's next one",
      (store) =>
        store.setState({
          attention: [needsYou("a1", "req-3")],
          state: {
            agents: { a1: { id: "a1", displayName: "Ada" } },
            requests: { "req-3": requestOf({ id: "req-3" }) },
            sessions: {},
          } as never,
        }),
    ],
  ];

  it.each(changes)("drops the input before the next paint: another %s", async (_name, change) => {
    const { store, engine } = await mount();
    await reviewable();
    engine.input = () => deferred().promise;
    flushSync(() => change(store));
    await beforePaint();
    expect(inputText()).toBeNull();
    expectNowhere("alpha-input");
    await waitFor(() => expect(gets(engine)).toHaveLength(2));
    expect(allow()?.disabled).toBe(true);
    expect(deny()?.disabled).toBe(true);
    expect(posts(engine)).toHaveLength(0);
  });

  it("drops a re-check that answers about the request as it was", async () => {
    const stale = deferred();
    const { store, engine } = await mount();
    await reviewable();
    engine.input = () => stale.promise;
    await waitFor(() => expect(gets(engine)).toHaveLength(2), RECHECK);
    const write = { file_path: "alpha.txt", content: "echo alpha-input" };
    engine.input = () => json(200, held({ toolName: "Write", toolInput: write }));
    flushSync(() => store.setState({ state: worldOf({ toolName: "Write" }) }));
    await reviewable();
    stale.resolve(refusal(410, "request_expired"));
    await sleep(100);
    expect(inputText()).toContain("alpha.txt");
    expect(allow()?.disabled).toBe(false);
  });

  it("drops what was read through another store", async () => {
    const { engine, rerender } = await mount();
    await reviewable();
    engine.input = () => deferred().promise;
    await rerender({ store: makeStore() });
    expect(inputText()).toBeNull();
    expectNowhere("alpha-input");
    await waitFor(() => expect(gets(engine)).toHaveLength(2));
  });

  it.each([
    ["request_expired", 410],
    ["not_answerable", 409],
  ])("clears the input when a decision is refused with %s", async (code, status) => {
    const engine = createEngine();
    engine.command = () => refusal(status, code);
    await mount({ engine });
    await reviewable();
    allow()?.click();
    await waitFor(() => expect(inputText()).toBeNull());
    expectNowhere("alpha-input");
    expect(allow()).toBeUndefined();
    expect(posts(engine)).toHaveLength(1);
  });
});

// --- who may look and answer -----------------------------------------------------------------

describe("the viewer's ceiling", () => {
  const nothingOffered = async (engine: Engine, reason: RegExp) => {
    await waitFor(() => expect(text()).toMatch(reason));
    await sleep(100);
    expect(gets(engine)).toHaveLength(0);
    expect(inputText()).toBeNull();
    expectNoDecision(engine);
    expect(openSession()).toBeUndefined();
  };

  it.each([
    ["a watch", { surface: "watch" as const }, /this device/i],
    ["an unknown surface", { surface: "tv" as never }, /this device/i],
    ["an empty session", { secret: "" }, /not paired/i],
    ["no session", { secret: null }, /not paired/i],
  ])("%s gets no lookup, no answer and no Open session", async (_name, options, reason) => {
    const { engine } = await mount(options);
    await nothingOffered(engine, reason);
  });

  it.each(["connecting", "stale", "failed"] as const)(
    "a %s connection gets no lookup, no answer and no Open session",
    async (connection) => {
      const store = makeStore();
      store.setState({ connection });
      const { engine } = await mount({ store });
      await nothingOffered(engine, /connect/i);
    },
  );

  it("a desktop surface answers like a browser", async () => {
    await mount({ surface: "desktop" });
    await reviewable();
    expect(openSession()?.disabled).toBe(false);
  });

  it("clears input and reveals before the paint when the connection goes stale", async () => {
    const engine = createEngine();
    engine.input = () => json(200, held({ toolInput: { command: `export T=${TOKEN}` } }));
    const { store } = await mount({ engine });
    await waitFor(() => expect(reveal()).toBeDefined());
    reveal()?.click();
    await waitFor(() => expect(inputText()).toContain(TOKEN));
    store.setState({ connection: "stale" });
    await beforePaint();
    expectNowhere(TOKEN);
    expectNowhere("export T=");
    expectNoDecision(engine);
    // Back again: a new lookup, and the value is masked again.
    store.setState({ connection: "live" });
    await waitFor(() => expect(reveal()).toBeDefined());
    expect(gets(engine)).toHaveLength(2);
    expectNowhere(TOKEN);
  });

  // M11.30: a change to what may be shown is drawn before what was still waiting to be drawn, and
  // that must not bring the old review back with it.
  it.each([
    [
      "the connection went stale",
      (store: DataStore) => store.setState({ connection: "stale" }),
      (store: DataStore) => store.setState({ connection: "live" }),
    ],
    ["privacy was on", () => privacy(true), () => privacy(false)],
  ])("never brings a revealed value back after %s", async (_name, leave, comeBack) => {
    const engine = createEngine();
    engine.input = () => json(200, held({ toolInput: { command: `export T=${TOKEN}` } }));
    const { store } = await mount({ engine });
    await waitFor(() => expect(reveal()).toBeDefined());
    reveal()?.click();
    await waitFor(() => expect(inputText()).toContain(TOKEN));
    await new Promise((done) => setTimeout(done, 700));

    // The card watches the box's size; this watches it too, and is told after the card. The card
    // has then just found nothing changed, and said so to React, when the change comes and, before
    // anything else is drawn, goes.
    const drawn = document.querySelector('[data-testid="action-card-input"]') as HTMLElement;
    let told = 0;
    let whileGone = "";
    await new Promise<void>((done) => {
      const observer = new ResizeObserver(() => {
        told += 1;
        // More than once: React only keeps such an update unrendered once it has seen one like it.
        if (told < 4) {
          drawn.style.width = `${drawn.offsetWidth - 1}px`;
          return;
        }
        observer.disconnect();
        flushSync(() => leave(store));
        whileGone = text();
        flushSync(() => comeBack(store));
        done();
      });
      observer.observe(drawn);
    });
    expect(whileGone).not.toContain(TOKEN);
    await waitFor(() => expect(reveal()).toBeDefined());
    // Whatever was waiting has been drawn by now.
    await new Promise((done) => setTimeout(done, 200));
    expectNowhere(TOKEN);
  });

  it("drops what one pairing loaded when the window is paired again", async () => {
    const { engine, rerender } = await mount();
    await reviewable();
    engine.input = () => deferred().promise;
    await rerender({ secret: "secret-2" });
    expect(inputText()).toBeNull();
    expectNowhere("alpha-input");
    await waitFor(() => expect(gets(engine)).toHaveLength(2));
    expect(allow()?.disabled).toBe(true);
  });

  it("drops a lookup that answers after the connection went stale", async () => {
    const pending = deferred();
    const engine = createEngine();
    engine.input = () => pending.promise;
    const { store } = await mount({ engine });
    await waitFor(() => expect(gets(engine)).toHaveLength(1));
    flushSync(() => store.setState({ connection: "stale" }));
    pending.resolve(json(200, held()));
    await sleep(100);
    expect(inputText()).toBeNull();
    expectNowhere("alpha-input");
    expectNoDecision(engine);
  });

  it("drops the answer to a lookup from before a reconnect", async () => {
    const old = deferred();
    const engine = createEngine();
    engine.input = () => old.promise;
    const { store } = await mount({ engine });
    await waitFor(() => expect(gets(engine)).toHaveLength(1));
    flushSync(() => store.setState({ connection: "stale" }));
    engine.input = () => json(200, held({ toolInput: { command: "echo fresh-input" } }));
    store.setState({ connection: "live" });
    await waitFor(() => expect(inputText()).toBe("echo fresh-input"));
    old.resolve(json(200, held({ toolInput: { command: "echo old-input" } })));
    await sleep(100);
    expect(inputText()).toBe("echo fresh-input");
    expectNowhere("old-input");
  });

  it("sends nothing on a click that lands before the card has redrawn a lost connection", async () => {
    const { store, engine } = await mount();
    await reviewable();
    const [allowed, denied, open] = [allow(), deny(), openSession()];
    store.setState({ connection: "stale" });
    allowed?.click();
    denied?.click();
    open?.click();
    await sleep(100);
    expect(posts(engine)).toHaveLength(0);
  });

  it("clears the input before the paint when the mode changes to history", async () => {
    const { rerender, engine } = await mount();
    await reviewable();
    await rerender({ mode: "history" });
    expectNowhere("alpha-input");
    expectNoDecision(engine);
    expect(openSession()).toBeUndefined();
    expect(posts(engine)).toHaveLength(0);
  });

  it("never paints one request's input beside another's name", async () => {
    const engine = createEngine();
    const next = deferred();
    engine.input = (url) =>
      url.includes("req-2") ? next.promise : Promise.resolve(json(200, held()));
    const { rerender } = await mount({ engine });
    await reviewable();
    const frames: string[] = [];
    const observer = new MutationObserver(() => frames.push(text()));
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    await rerender({ selectedId: "a2" });
    await waitFor(() => expect(text()).toContain("Bo"));
    observer.disconnect();
    expect(frames.filter((f) => f.includes("Bo") && f.includes("alpha-input"))).toEqual([]);
    expectNowhere("alpha-input");
  });
});

// --- privacy --------------------------------------------------------------------------------

describe("privacy", () => {
  const hidden = ["Ada", "proj-1", "sess-1", "Bash", "/work/a", "alpha-input"];
  const expectPrivate = () => {
    for (const fragment of hidden) expectNowhere(fragment);
    expect(card()?.querySelectorAll("button, textarea, input")).toHaveLength(0);
    expect(text()).toMatch(/permission needed/i);
    expect(text()).toMatch(/privacy/i);
  };

  it("on from the start: no lookup and nothing that names the request", async () => {
    privacy(true);
    const { engine } = await mount();
    await sleep(100);
    expect(gets(engine)).toHaveLength(0);
    expectPrivate();
  });

  it("turned on during a lookup: the late answer is dropped, and leaving looks again", async () => {
    const pending = deferred();
    const engine = createEngine();
    engine.input = () => pending.promise;
    await mount({ engine });
    await waitFor(() => expect(gets(engine)).toHaveLength(1));
    flushSync(() => privacy(true));
    expectPrivate();
    pending.resolve(json(200, held()));
    await sleep(100);
    expectPrivate();
    engine.input = () => json(200, held({ toolInput: { command: "echo fresh-input" } }));
    privacy(false);
    await waitFor(() => expect(inputText()).toBe("echo fresh-input"));
    expect(gets(engine)).toHaveLength(2);
  });

  it("turned on after a reveal: hidden before the paint, masked again afterwards", async () => {
    const engine = createEngine();
    engine.input = () => json(200, held({ toolInput: { command: `export T=${TOKEN}` } }));
    await mount({ engine });
    await waitFor(() => expect(reveal()).toBeDefined());
    reveal()?.click();
    await waitFor(() => expect(inputText()).toContain(TOKEN));
    await page.getByRole("textbox", { name: /note/i }).fill("typed-note");
    privacy(true);
    await beforePaint();
    expectPrivate();
    expectNowhere(TOKEN);
    expectNowhere("typed-note");
    privacy(false);
    await waitFor(() => expect(reveal()).toBeDefined());
    expectNowhere(TOKEN);
    expect(allow()?.disabled).toBe(true);
  });

  it("sends nothing on a click that lands before the card has redrawn", async () => {
    const { engine } = await mount();
    await reviewable();
    const [allowed, denied, open] = [allow(), deny(), openSession()];
    privacy(true);
    allowed?.click();
    denied?.click();
    open?.click();
    await sleep(100);
    expect(posts(engine)).toHaveLength(0);
  });

  it("copies nothing when privacy came on while the session was opening", async () => {
    const writeText = stubClipboard();
    const pending = deferred();
    const engine = createEngine();
    engine.command = () => pending.promise;
    await mount({ engine });
    await reviewable();
    openSession()?.click();
    await waitFor(() => expect(posts(engine)).toHaveLength(1));
    flushSync(() => privacy(true));
    pending.resolve(
      json(200, {
        command: {
          id: "c-open",
          status: "succeeded",
          result: { outcome: "copy-only", sessionId: "sess-1", cwd: "/work/a" },
        },
      }),
    );
    await sleep(100);
    expect(writeText).not.toHaveBeenCalled();
    expectPrivate();
  });

  it("hides the recorded preview and names in history", async () => {
    privacy(true);
    const store = makeStore({ inputPreview: "echo alpha-input" });
    const { engine } = await mount({ store, mode: "history" });
    await sleep(100);
    expectPrivate();
    expect(gets(engine)).toHaveLength(0);
  });
});

// --- one decision ---------------------------------------------------------------------------

describe("one decision, and the engine's real answer", () => {
  it("two clicks in one tick send one decision", async () => {
    const { engine } = await mount();
    await reviewable();
    const [allowed, denied] = [allow(), deny()];
    allowed?.click();
    allowed?.click();
    denied?.click();
    await sleep(100);
    expect(posts(engine)).toHaveLength(1);
  });

  it("does not send again from a card rebuilt while a decision is on its way", async () => {
    const pending = deferred();
    const engine = createEngine();
    engine.command = () => pending.promise;
    const { rerender } = await mount({ engine });
    await reviewable();
    allow()?.click();
    await rerender({ mode: "history" });
    await rerender({ mode: "live" });
    await waitFor(() => expect(inputText()).toBe("echo alpha-input"));
    await sleep(700);
    expect(allow()?.disabled).toBe(true);
    expect(deny()?.disabled).toBe(true);
    pending.resolve(json(200, { command: { id: "c", requestId: "req-1", status: "delivered" } }));
    // The rebuilt card hears of the answer without any other change.
    await waitFor(() => expect(text()).toMatch(/sent, unconfirmed/i), { timeout: 700 });
    expect(posts(engine)).toHaveLength(1);
  });

  it("unlocks a rebuilt card when a command that never answers runs out of time", async () => {
    const engine = createEngine();
    const fetch = engine.fetch;
    engine.fetch = ((url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "POST") return fetch(url, init);
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("", "AbortError")));
      });
    }) as typeof globalThis.fetch;
    const { rerender } = await mount({ engine });
    await reviewable();
    allow()?.click();
    await rerender({ mode: "history" });
    await rerender({ mode: "live" });
    await waitFor(() => expect(allow()?.disabled).toBe(true));
    await waitFor(() => expect(allow()?.disabled).toBe(false), { timeout: 14_000 });
  }, 20_000);

  it("two windows racing: one POST each, and the loser claims nothing", async () => {
    const engine = createEngine();
    let answered = false;
    engine.command = (body) => {
      if (answered) return refusal(409, "request_not_open");
      answered = true;
      return json(200, {
        command: { id: "c", requestId: body.requestId, status: "delivered" },
      });
    };
    const first = await render(tree({ store: makeStore(), engine }));
    const second = await render(tree({ store: makeStore(), engine }));
    const windows = [first.container, second.container] as HTMLElement[];
    const find = (at: HTMLElement, name: string) =>
      Array.from(at.querySelectorAll("button")).find((b) => b.textContent === name);
    for (const window of windows) {
      await waitFor(() => expect(find(window, "Allow once")?.disabled).toBe(false), SETTLE);
    }
    const [one, two] = windows as [HTMLElement, HTMLElement];
    const allowed = find(one, "Allow once");
    const denied = find(two, "Deny");
    allowed?.click();
    denied?.click();
    await waitFor(() => expect(two.textContent).toMatch(/no longer open/i));
    await waitFor(() => expect(one.textContent).toMatch(/sent, unconfirmed/i));
    expect(two.textContent).not.toMatch(/sent, unconfirmed/i);
    expect(find(two, "Deny")).toBeUndefined();
    expect(two.querySelector('[data-testid="action-card-input"]')).toBeNull();
    expect(posts(engine).map((c) => c.body?.decision)).toEqual([
      { behavior: "allow" },
      { behavior: "deny" },
    ]);
  });

  it.each([
    ["no longer open", 409, "request_not_open", /no longer open/i],
    ["expired", 410, "request_expired", /hold ended/i],
    ["not answerable", 422, "not_answerable", /cannot be answered/i],
    ["rejected as history", 409, "history_context_rejected", /not available/i],
    ["failing", 500, "internal", /something went wrong/i],
  ])(
    "a refusal because the request is %s is shown, never as sent",
    async (_n, status, code, say) => {
      const engine = createEngine();
      engine.command = () => refusal(status, code);
      await mount({ engine });
      await reviewable();
      allow()?.click();
      await waitFor(() => expect(text()).toMatch(say));
      expect(text()).not.toMatch(/sent, unconfirmed/i);
      expect(posts(engine)).toHaveLength(1);
    },
  );

  it("does not call a delivery of another request this one's", async () => {
    const engine = createEngine();
    engine.command = () =>
      json(200, { command: { id: "c", requestId: "req-other", status: "delivered" } });
    await mount({ engine });
    await reviewable();
    allow()?.click();
    await waitFor(() => expect(text()).toMatch(/something went wrong/i));
    expect(text()).not.toMatch(/sent, unconfirmed/i);
  });

  it("still shows a refusal that arrives after the card was rebuilt", async () => {
    const pending = deferred();
    const engine = createEngine();
    engine.command = () => pending.promise;
    await mount({ engine });
    await reviewable();
    allow()?.click();
    flushSync(() => privacy(true));
    flushSync(() => privacy(false));
    pending.resolve(refusal(409, "request_not_open"));
    await waitFor(() => expect(text()).toMatch(/no longer open/i));
    expectNoDecision({ ...engine, calls: [] });
  });
});

// --- full review ----------------------------------------------------------------------------

describe("full review", () => {
  it("offers no answer before the exact input has been looked up", async () => {
    const pending = deferred();
    const engine = createEngine();
    engine.input = () => pending.promise;
    await mount({ engine });
    await waitFor(() => expect(gets(engine)).toHaveLength(1));
    expect(allow()?.disabled).toBe(true);
    expect(deny()?.disabled).toBe(true);
    allow()?.click();
    deny()?.click();
    expect(posts(engine)).toHaveLength(0);
  });

  it("works under StrictMode, which runs every effect twice", async () => {
    const engine = createEngine();
    await render(<StrictMode>{tree({ store: makeStore(), engine })}</StrictMode>);
    await reviewable();
    expect(inputText()).toBe("echo alpha-input");
    allow()?.click();
    await waitFor(() => expect(text()).toMatch(/sent, unconfirmed/i));
  });

  it("does not enable Allow for an input box that is not drawn", async () => {
    const engine = createEngine();
    const { view } = await mount({ engine });
    const hide = document.createElement("style");
    hide.textContent = '[data-testid="action-card-input"] { display: none; }';
    document.head.append(hide);
    try {
      await waitFor(() => expect(inputText()).toBe("echo alpha-input"));
      await sleep(800);
      expect(allow()?.disabled).toBe(true);
      hide.remove();
      await reviewable();
    } finally {
      hide.remove();
      await view.unmount();
    }
  });

  it.each(["ltr", "rtl"])(
    "shows right-to-left letters in the order the command holds them, on a %s page",
    async (dir) => {
      document.documentElement.dir = dir;
      onTestFinished(() => document.documentElement.removeAttribute("dir"));
      const command = "rm a \u05d0\u05d1 \u05d2 1 > b";
      const engine = createEngine();
      engine.input = () => json(200, held({ toolInput: { command } }));
      await mount({ engine });
      await waitFor(() => expect(inputText()).toBe(command));
      const node = document.querySelector('[data-testid="action-card-input"]')?.firstChild as Text;
      const lefts = Array.from({ length: command.length }, (_, i) => {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        return range.getBoundingClientRect().left;
      });
      expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
    },
  );
});

// --- an open or a copy that finishes late ----------------------------------------------------

describe("an open or a copy that finishes after the view has changed", () => {
  type Mounted = Awaited<ReturnType<typeof mount>>;
  const changes: Array<[string, (at: Mounted) => unknown]> = [
    ["privacy came on", () => flushSync(() => privacy(true))],
    [
      "privacy came on and went off",
      () => {
        flushSync(() => privacy(true));
        flushSync(() => privacy(false));
      },
    ],
    ["the window was unpaired", (at) => at.rerender({ secret: "" })],
    ["the window was paired again", (at) => at.rerender({ secret: "secret-2" })],
    [
      "the connection went stale",
      (at) => flushSync(() => at.store.setState({ connection: "stale" })),
    ],
    [
      "the request moved to another session",
      (at) => flushSync(() => at.store.setState({ state: worldOf({ sessionId: "sess-other" }) })),
    ],
    [
      "the request changed tool",
      (at) => flushSync(() => at.store.setState({ state: worldOf({ toolName: "Write" }) })),
    ],
  ];
  const opened = (outcome: string) =>
    json(200, {
      command: {
        id: "c-open",
        status: "succeeded",
        result: { outcome, sessionId: "sess-1", cwd: "/work/a" },
      },
    });
  const DETAIL = /copied|could not copy|session opened|session open requested/i;
  const statusText = () => document.querySelector('[role="status"]')?.textContent ?? "";

  /** A clipboard whose one write is finished by the test. */
  function slowClipboard() {
    let finish!: { resolve: () => void; reject: (why: Error) => void };
    const writeText = vi.fn(
      (_text: string) =>
        new Promise<void>((resolve, reject) => {
          finish = { resolve, reject };
        }),
    );
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    return { writeText, finish: () => finish };
  }

  async function expectNoNotice() {
    await sleep(100);
    expect(statusText()).not.toMatch(DETAIL);
    if (getSettingsStore().getSnapshot().privacyMode) {
      expectNowhere("sess-1");
      expectNowhere("/work/a");
    }
  }

  // An unheld request, so that nothing but the view itself can tell these changes.
  const unheld = () => makeStore({ answerable: false });

  describe.each([
    ["a held", () => makeStore()],
    ["an unheld", unheld],
  ])("%s request", (_kind, store) => {
    it.each(changes)("a copy that fails after %s says nothing", async (_name, change) => {
      const clipboard = slowClipboard();
      const engine = createEngine();
      engine.command = () => opened("copy-only");
      const at = await mount({ store: store(), engine });
      await waitFor(() => expect(openSession()?.disabled).toBe(false));
      openSession()?.click();
      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalled());
      await change(at);
      clipboard.finish().reject(new Error("denied"));
      await expectNoNotice();
    });

    it.each(changes)("a session opened after %s says nothing", async (_name, change) => {
      const pending = deferred();
      const engine = createEngine();
      engine.command = () => pending.promise;
      const at = await mount({ store: store(), engine });
      await waitFor(() => expect(openSession()?.disabled).toBe(false));
      openSession()?.click();
      await waitFor(() => expect(posts(engine)).toHaveLength(1));
      await change(at);
      pending.resolve(opened("opened"));
      await expectNoNotice();
    });

    it.each(changes)("nothing is copied once %s", async (_name, change) => {
      const clipboard = slowClipboard();
      const pending = deferred();
      const engine = createEngine();
      engine.command = () => pending.promise;
      const at = await mount({ store: store(), engine });
      await waitFor(() => expect(openSession()?.disabled).toBe(false));
      openSession()?.click();
      await waitFor(() => expect(posts(engine)).toHaveLength(1));
      await change(at);
      pending.resolve(opened("copy-only"));
      await expectNoNotice();
      expect(clipboard.writeText).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["a held", () => makeStore()],
    ["an unheld", unheld],
  ])("copies nothing once %s request was answered in the terminal", async (_kind, make) => {
    const clipboard = slowClipboard();
    const pending = deferred();
    const engine = createEngine();
    engine.command = () => pending.promise;
    const store = make();
    await mount({ store, engine });
    await waitFor(() => expect(openSession()?.disabled).toBe(false));
    openSession()?.click();
    await waitFor(() => expect(posts(engine)).toHaveLength(1));
    store.setState({ state: worldOf({ state: "answered_elsewhere" }) });
    pending.resolve(opened("copy-only"));
    await expectNoNotice();
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it("still says a copy failed when nothing has changed", async () => {
    const clipboard = slowClipboard();
    const engine = createEngine();
    engine.command = () => opened("copy-only");
    await mount({ engine });
    await reviewable();
    openSession()?.click();
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalled());
    clipboard.finish().reject(new Error("denied"));
    await waitFor(() => expect(statusText()).toMatch(/could not copy. session sess-1 in/i));
  });
});

// --- the hold ends while a session is being opened -------------------------------------------

describe("a release learned while a session is being opened", () => {
  it("takes the answer buttons and input away, and the open still reports", async () => {
    const pending = deferred();
    const engine = createEngine();
    engine.command = () => pending.promise;
    await mount({ engine });
    await reviewable();
    openSession()?.click();
    await waitFor(() => expect(posts(engine)).toHaveLength(1));
    engine.input = () => refusal(410, "request_expired");
    await vi.waitFor(() => expect(text()).toMatch(/hold ended/i), RECHECK);
    expect(allow()).toBeUndefined();
    expect(inputText()).toBeNull();
    pending.resolve(
      json(200, {
        command: { id: "c-open", status: "succeeded", result: { outcome: "opened" } },
      }),
    );
    await waitFor(() => expect(text()).toMatch(/session opened/i));
  });
});

// --- names that every object has -------------------------------------------------------------

describe("an ID or a code that is a name every object has", () => {
  const NAMES = ["__proto__", "constructor", "toString"];

  it.each(NAMES)("a session from a source called %s has no runtime, and renders", async (name) => {
    const store = makeStore();
    store.setState({
      state: {
        ...(worldOf() as object),
        sessions: { "sess-1": { id: "sess-1", sourceId: name, workingDirectory: "/work/a" } },
      } as never,
    });
    await mount({ store });
    await reviewable();
    expect(text()).toContain("Ada");
    expect(text()).not.toContain("Runtime");
  });

  it("never reads a session that state only inherits", async () => {
    const store = makeStore();
    store.setState({
      state: {
        ...(worldOf() as object),
        sessions: Object.create({
          "sess-1": { id: "sess-1", sourceId: "codex", workingDirectory: "/work/inherited" },
        }),
      } as never,
    });
    await mount({ store });
    await reviewable();
    expect(text()).not.toContain("Runtime");
    expectNowhere("/work/inherited");
  });

  it.each(NAMES)("a refusal with the code %s reads as an unknown failure", async (name) => {
    const engine = createEngine();
    engine.command = () => refusal(500, name);
    await mount({ engine });
    await reviewable();
    allow()?.click();
    await waitFor(() => expect(text()).toMatch(/something went wrong/i));
    expect(text()).toContain("Ada");
  });
});

describe("a hold known to have ended", () => {
  it("stays ended after privacy, and is not looked up again", async () => {
    const engine = createEngine();
    engine.input = () => refusal(410, "request_expired");
    await mount({ engine });
    await waitFor(() => expect(text()).toMatch(/the hold ended/i));
    engine.input = () => refusal(500, "internal");
    const before = gets(engine).length;
    privacy(true);
    await waitFor(() => expect(text()).toMatch(/privacy mode is on/i));
    privacy(false);
    await waitFor(() => expect(text()).toMatch(/the hold ended/i));
    await sleep(100);
    expect(gets(engine)).toHaveLength(before);
    expect(button("Try again")).toBeUndefined();
    expect(openSession()?.disabled).toBe(false);
    expectNoDecision(engine);
  });
});

// --- the watch -------------------------------------------------------------------------------

describe("what a watch may see of a recording", () => {
  const plan = JSON.stringify({ plan: "alpha-plan first line" });
  const question = JSON.stringify({ questions: [{ question: "alpha-question?" }] });
  const views: Array<[string, Over, OverlayMode, string]> = [
    ["a recorded command in history", { inputPreview: "echo alpha-recorded" }, "history", "alpha-"],
    [
      "a recorded question in history",
      { toolName: "AskUserQuestion", inputPreview: question },
      "history",
      "alpha-",
    ],
    [
      "a recorded question, live",
      { toolName: "AskUserQuestion", inputPreview: question },
      "live",
      "alpha-",
    ],
    ["a recorded plan, live", { toolName: "ExitPlanMode", inputPreview: plan }, "live", "alpha-"],
  ];

  it.each(views)(
    "%s shows on a browser and never on a watch",
    async (_name, request, mode, fragment) => {
      const { rerender } = await mount({ store: makeStore(request), mode });
      await waitFor(() => expect(text()).toContain(fragment));
      for (const surface of ["watch", "phone" as never] as const) {
        await rerender({ mode, surface });
        expectNowhere(fragment);
        expect(text()).toContain("Ada");
      }
    },
  );

  it("keeps a recorded preview for a local replay that is not connected or paired", async () => {
    const store = makeStore({ inputPreview: "echo alpha-recorded" });
    store.setState({ connection: "connecting" });
    await mount({ store, mode: "history", secret: null });
    await waitFor(() => expect(inputText()).toContain("alpha-recorded"));
  });
});

describe("what a watch may see of a live request", () => {
  it.each([
    ["held", {}],
    ["not held", { answerable: false }],
  ])("shows no folder of a %s one, on screen, in the markup or spoken", async (_name, request) => {
    const { engine } = await mount({ store: makeStore(request), surface: "watch" });
    await waitFor(() => expect(text()).toMatch(/this device/i));
    expectNowhere("/work/a");
    expectNowhere("directory");
    expect(gets(engine)).toHaveLength(0);
  });

  // Breaks if a watch is told an ID, a tool's name or what runs the agent: on a small shared
  // screen a request is its category, who asks, how long and in which project.
  const part = (testid: string) =>
    card()?.querySelector(`[data-testid="action-card-${testid}"]`)?.textContent;
  /** The labelled facts under the answer: the start and the session ID. */
  const facts = () => [...(card()?.querySelectorAll("dt, dd") ?? [])].map((e) => e.textContent);
  const written = ["proj-1", "sess-1", "req-1", "Bash", "Claude Code", "AskUserQuestion"];

  it.each([
    ["a command", {}, "live", "Permission needed"],
    ["a question", { toolName: "AskUserQuestion" }, "live", "Session question"],
    ["a plan", { toolName: "ExitPlanMode" }, "live", "Plan review"],
    ["an answer", { kind: "question", toolName: "kite_tool" }, "live", "Answer needed"],
    ["a recorded command", {}, "history", "Permission needed"],
  ])("says of %s the category, who, how long and the project", async (_, request, mode, says) => {
    publishProjectNames([{ id: "proj-1", name: "Kite Fen" }]);
    await mount({ store: makeStore(request), surface: "watch", mode: mode as OverlayMode });
    await waitFor(() => expect(text()).toContain(says));
    expect(card()?.querySelector("h2")?.textContent).toBe("Ada");
    expect(part("from")).toBe("Kite Fen");
    expect(part("waited")).toMatch(/^Needs you for \d/u);
    expect(facts()).toEqual([]);
    for (const one of [...written, "kite_tool"]) expectNowhere(one);
  });

  it("says Unknown of a project it has no name for, never its ID", async () => {
    publishProjectNames([]);
    await mount({ store: makeStore(), surface: "watch" });
    await waitFor(() => expect(part("from")).toBe("Unknown"));
    expectNowhere("proj-1");
  });

  // The city knows its projects before the picker's list arrives, and after that list fails.
  it.each([
    ["the city alone", [], "Kite Fen"],
    ["the city before the list", [{ id: "proj-1", name: "Old Fen" }], "Kite Fen"],
  ])("takes the project's name from the paired city: %s", async (_, fetched, name) => {
    publishProjectNames(fetched);
    const listed = [{ projectId: "proj-1", name: "Kite Fen" }];
    await mount({ store: makeStore(), surface: "watch", listed });
    await waitFor(() => expect(part("from")).toBe(name));
    expectNowhere("proj-1");
  });

  it("falls back to the fetched list where the city has no name for the project", async () => {
    publishProjectNames([{ id: "proj-1", name: "Kite Fen" }]);
    await mount({ store: makeStore(), surface: "watch", listed: [] });
    await waitFor(() => expect(part("from")).toBe("Kite Fen"));
  });

  it("keeps the project, runtime, session and tool on a browser", async () => {
    publishProjectNames([{ id: "proj-1", name: "Kite Fen" }]);
    await mount();
    await waitFor(() => expect(facts()).toContain("sess-1"));
    expect(part("from")).toBe("Kite Fen · Claude Code · Session");
    expect(facts().slice(-2)).toEqual(["Session", "sess-1"]);
    expect(text()).toContain("Bash");
  });
});

// --- each tool's own field -------------------------------------------------------------------

describe("a tool whose input does not name what it would do", () => {
  it.each([
    ["Bash", { description: "alpha-input" }],
    ["Bash", { command: 7, description: "alpha-input" }],
    ["Write", { content: "alpha-input" }],
    ["Edit", { file_path: " ", new_string: "alpha-input" }],
    ["MultiEdit", { edits: ["alpha-input"] }],
    ["NotebookEdit", { file_path: "alpha-input" }],
  ])("%s with %o cannot be answered", async (toolName, toolInput) => {
    const engine = createEngine();
    engine.input = () => json(200, held({ toolName, toolInput }));
    await mount({ store: makeStore({ toolName }), engine });
    await waitFor(() => expect(text()).toMatch(/cannot be answered/i));
    expect(inputText()).toBeNull();
    expectNowhere("alpha-input");
    expectNoDecision(engine);
  });
});

// --- numbers that cannot be shown exactly ----------------------------------------------------

describe("an input holding a number that cannot be shown exactly", () => {
  /** The body as text: `JSON.stringify` could not write these numbers. */
  const raw = (number: string) =>
    new Response(
      JSON.stringify(held({ toolInput: { command: "echo alpha-input", n: ["#"] } })).replace(
        '"#"',
        number,
      ),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  it.each(["9007199254740993", "-9007199254740993", "1e400"])(
    "%s: no Allow, no Deny, and the reason",
    async (number) => {
      const engine = createEngine();
      engine.input = () => raw(number);
      await mount({ engine });
      await waitFor(() => expect(text()).toMatch(/number too large to show exactly/i));
      expect(inputText()).toBeNull();
      expectNowhere("alpha-input");
      expectNoDecision(engine);
      expect(openSession()?.disabled).toBe(false);
    },
  );

  it("shows the largest number it can show exactly", async () => {
    const engine = createEngine();
    engine.input = () => raw("9007199254740991");
    await mount({ engine });
    await reviewable();
    expect(inputText()).toContain("9007199254740991");
  });
});

// --- the working directory -------------------------------------------------------------------

describe("the working directory beside the exact input", () => {
  const cwd = () => document.querySelector<HTMLElement>('[data-testid="action-card-cwd"]');
  const box = () => document.querySelector<HTMLElement>('[data-testid="action-card-input"]');
  /** `a` comes before `b` for a reader. */
  const precedes = (a: Element | null, b: Element | null | undefined) =>
    a !== null &&
    b != null &&
    (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  const long = Array.from({ length: 80 }, (_, i) => `echo line-${i}`).join("\n");

  function onScreen(element: Element | null) {
    const outer = card()?.getBoundingClientRect();
    const inner = element?.getBoundingClientRect();
    if (outer === undefined || inner === undefined) return false;
    return inner.height > 0 && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
  }

  it("comes with the input, before the decision, in reading and visual order", async () => {
    await mount();
    await reviewable();
    expect(cwd()?.textContent).toBe("Working directory: /work/a");
    expect(precedes(cwd(), box())).toBe(true);
    expect(precedes(cwd(), allow())).toBe(true);
    expect(cwd()?.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      box()?.getBoundingClientRect().top ?? 0,
    );
    expect(spoken().indexOf("Working directory")).toBeLessThan(spoken().indexOf("Allow once"));
  });

  it.each([640, 360, 260])(
    "stays on screen on a sidebar %i tall, also once Allow is scrolled into view",
    async (height) => {
      const engine = createEngine();
      engine.input = () => json(200, held({ toolInput: { command: long } }));
      await mount({ engine, height });
      await waitFor(() => expect(box()).not.toBeNull());
      expect(onScreen(cwd())).toBe(true);
      allow()?.scrollIntoView({ block: "nearest" });
      expect(onScreen(cwd())).toBe(true);
      deny()?.scrollIntoView({ block: "end" });
      card()?.scrollTo(0, card()?.scrollHeight ?? 0);
      expect(onScreen(cwd())).toBe(true);
    },
  );

  async function mountLong(height: number) {
    const engine = createEngine();
    engine.input = () => json(200, held({ toolInput: { command: long } }));
    await mount({ engine, height });
    await waitFor(() => expect(box()).not.toBeNull());
  }

  it("stays at the top once the card is scrolled past its place", async () => {
    await mountLong(180);
    card()?.scrollTo(0, card()?.scrollHeight ?? 0);
    // The input's top is above the card, so whatever sat just before it is too.
    expect(box()?.getBoundingClientRect().top).toBeLessThan(
      card()?.getBoundingClientRect().top ?? 0,
    );
    expect(onScreen(cwd())).toBe(true);
  });

  it.each([360, 260, 180])(
    "never squeezes the input away on a sidebar %i tall: the card scrolls instead",
    async (height) => {
      await mountLong(height);
      const input = box() as HTMLElement;
      const style = getComputedStyle(input);
      const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
      // Two lines of it at the least.
      expect(input.clientHeight - padding).toBeGreaterThanOrEqual(
        2 * Number.parseFloat(style.fontSize),
      );
    },
  );

  it("must be read to its end when it is longer than its box", async () => {
    const engine = createEngine();
    const path = `/work/${"nested-folder/".repeat(40)}last`;
    engine.input = () => json(200, held({ cwd: path }));
    await mount({ engine });
    await waitFor(() => expect(text()).toMatch(/scroll the working directory to its end/i));
    // Longer than the settle delay, which must not be what keeps it off.
    await sleep(900);
    expect(allow()?.disabled).toBe(true);
    cwd()?.scrollTo(0, cwd()?.scrollHeight ?? 0);
    await reviewable();
  });

  it.each([
    ["two spaces from one", "/work/client  data"],
    ["right-to-left names in another order", "/work/\u05d0/\u05d1"],
  ])("tells %s", async (_name, path) => {
    const engine = createEngine();
    engine.input = () => json(200, held({ cwd: path }));
    await mount({ engine });
    await reviewable();
    const element = cwd() as HTMLElement;
    const node = element.firstChild as Text;
    /** Where each character of the path is drawn. */
    const drawn = () =>
      Array.from(path, (_, i) => {
        const range = document.createRange();
        const at = node.data.indexOf(path) + i;
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const { left, top, width } = range.getBoundingClientRect();
        return { left, top, width };
      });
    const places = drawn();
    for (const [i, now] of places.entries()) {
      expect(now.width).toBeGreaterThan(0);
      const before = places[i - 1];
      // In the order it is stored, on this line or on the next one.
      if (before !== undefined && before.top === now.top) {
        expect(now.left).toBeGreaterThan(before.left);
      }
    }
  });

  it("says unknown when the hold has none, and labels the session's", async () => {
    const engine = createEngine();
    engine.input = () => json(200, held({ cwd: undefined }));
    await mount({ engine });
    await reviewable();
    expect(cwd()?.textContent).toContain("Working directory: unknown");
    expect(cwd()?.textContent).toContain("Session directory (not from the held request): /work/a");
    expect(precedes(cwd(), box())).toBe(true);
  });

  it("labels the session's directory on a request that is not held", async () => {
    await mount({ store: makeStore({ answerable: false }) });
    await waitFor(() => expect(cwd()?.textContent).toContain("Session directory (not from"));
    expect(cwd()?.textContent).not.toContain("Working directory: /work/a");
  });
});

// --- an unheld notice ------------------------------------------------------------------------

describe("a notice that is not held", () => {
  it.each([
    ["no tool", { toolName: undefined }, "Input unknown"],
    ["a tool with nothing recorded", {}, "Bash"],
    ["a tool with a clipped preview", { inputPreview: '{"command":"ls' }, "Bash"],
  ])("says what is known of one with %s", async (_name, request, says) => {
    await mount({ store: makeStore({ answerable: false, ...request }) });
    await waitFor(() => expect(text()).toContain(`Permission needed \u00b7 ${says}`));
    expect(text()).toMatch(/answer it in the terminal/i);
  });

  it.each(["elicitation", "input"])(
    "asks for an answer, not a permission, for %s",
    async (kind) => {
      const store = makeStore({ answerable: false, kind, toolName: undefined });
      await mount({ store });
      await waitFor(() => expect(text()).toContain("Answer needed"));
      expect(text()).toMatch(/answer it in the terminal/i);
      expect(text()).not.toMatch(/permission|input unknown/i);
      privacy(true);
      await waitFor(() => expect(text()).toMatch(/privacy mode is on/i));
      expect(text()).toContain("Answer needed");
      expect(text()).not.toMatch(/permission/i);
    },
  );

  it("names an open answer request as one in history, and not once it was answered", async () => {
    const store = makeStore({ answerable: false, kind: "elicitation", toolName: undefined });
    await mount({ store, mode: "history" });
    await waitFor(() => expect(text()).toContain("Answer needed"));
    store.setState({
      state: worldOf({ kind: "elicitation", toolName: undefined, state: "answered_elsewhere" }),
    });
    await waitFor(() => expect(text()).toContain("Answered in the terminal"));
    expect(text()).not.toContain("Answer needed");
  });

  it("does not say so when a command was recorded", async () => {
    await mount({ store: makeStore({ answerable: false, inputPreview: '{"command":"ls"}' }) });
    await waitFor(() => expect(text()).toMatch(/answer it in the terminal/i));
    expect(text()).not.toContain("Input unknown");
  });
});

// --- the opposite decision after an unresolved one -------------------------------------------

describe("a second, opposite decision after one whose answer was lost", () => {
  it("shows the engine's refusal, never 'sent' for the one it did not take", async () => {
    const engine = createEngine();
    let taken: unknown;
    engine.command = (body) => {
      if (taken === undefined) {
        // The engine takes the first decision, and its answer is lost on the way back.
        taken = body.decision;
        throw new TypeError("network");
      }
      return refusal(409, "request_not_open");
    };
    await mount({ engine });
    await reviewable();
    allow()?.click();
    await waitFor(() => expect(text()).toMatch(/may have been sent/i));
    deny()?.click();
    await waitFor(() => expect(text()).toMatch(/no longer open/i));
    expect(text()).not.toMatch(/sent, unconfirmed/i);
    const [first, second] = posts(engine).map((c) => c.body);
    expect(second?.idempotencyKey).not.toBe(first?.idempotencyKey);
    expect(taken).toEqual({ behavior: "allow" });
    expect(allow()).toBeUndefined();
  });
});
