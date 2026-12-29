import { act, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { WatchAgent, WatchView } from "../../../../packages/protocol/src/index.ts";
import { clickRow } from "../../test/clickRow.ts";
import { changed, everydayView } from "../../test/data/watch-source.ts";
import { fakeRelay, type Stream } from "../../test/watch/relay-stream.ts";
import { selectionStore } from "../city/interaction/selection.ts";
import { movementLabels } from "../city/movement/labels.ts";
import { movementLineCounts } from "../city/movement/lineCounts.ts";
import { DEFAULT_PROJECT_ID, filterProject, selectProject } from "../data/project.ts";
import { dataStore } from "../data/store.ts";
import { drawer } from "../overlays/agent-list/drawer.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import "../styles/tokens.css";
import { type ViewSourceOptions, viewSource } from "./source.ts";
import { WatchApp } from "./WatchApp.tsx";

vi.mock(
  "../../../engine/src/sources/git/watcher.ts",
  async () => (await import("../wiring/livingMiniature.mocks.tsx")).watcher,
);

/** The engine's mark of what is shared, which asks its `/health`: counted where it is mounted. */
const sharedMark = vi.hoisted(() => vi.fn(() => null));
vi.mock("../overlays/header/SharedMark.tsx", () => ({ SharedMark: sharedMark }));

// M12.06: the watch page, drawn whole and fed by a relay in memory. All data is invented.

const WAIT = { timeout: 30_000 };

let view: Awaited<ReturnType<typeof render>> | undefined;
let relay: ReturnType<typeof fakeRelay>;
let stream: Stream;
/** Every way the page asked for something, the view stream among them. */
const asked: string[] = [];
const viewport = { width: window.innerWidth, height: window.innerHeight };

function watchEverything(): void {
  asked.length = 0;
  const refuse = (kind: string) =>
    function refused(url: unknown) {
      asked.push(`${kind} ${String(url)}`);
      throw new Error(`${kind} on a watch`);
    };
  vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${String(url)}`);
    if (String(url) === "/v1/view") return relay.fetch(url, init);
    return Promise.reject(new Error("refused"));
  });
  vi.stubGlobal("EventSource", refuse("EventSource"));
  vi.stubGlobal("WebSocket", refuse("WebSocket"));
  vi.stubGlobal("XMLHttpRequest", refuse("XMLHttpRequest"));
  vi.stubGlobal("open", refuse("window.open"));
  vi.spyOn(navigator, "sendBeacon").mockImplementation((url) => {
    asked.push(`sendBeacon ${String(url)}`);
    return false;
  });
}

interface Mounting {
  readonly name?: string;
  readonly signIn?: () => void;
  readonly options?: ViewSourceOptions;
  /** What the first stream shows; `null` for one that shows nothing yet. */
  readonly first?: WatchView | { rigs: unknown[] } | null;
}

async function mount({ name, signIn, options, first }: Mounting = {}): Promise<void> {
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  const source = viewSource(options);
  view = await render(
    <StrictMode>
      <WatchApp
        source={source}
        {...(name === undefined ? {} : { name })}
        {...(signIn === undefined ? {} : { signIn })}
      />
    </StrictMode>,
    { container },
  );
  await expect.poll(() => relay.asked.length, WAIT).toBeGreaterThan(0);
  if (first === null) return;
  await answer(first ?? everydayView());
}

/** Answers the waiting request with a stream that shows `shown`. */
async function answer(shown: WatchView | { rigs: unknown[] }): Promise<void> {
  await act(async () => {
    stream = relay.last().stream();
    stream.view(shown);
  });
}
const show = (shown: WatchView | { rigs: unknown[] }) => act(async () => stream.view(shown));

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
beforeEach(async () => {
  window.localStorage.clear();
  filterProject(null);
  selectProject(DEFAULT_PROJECT_ID);
  selectionStore.select(null);
  drawer.set(false);
  attentionStore.setState({ ready: false, feed: {} });
  dataStore.getState().reset(DEFAULT_PROJECT_ID);
  vi.stubEnv("VITE_TV_TEST_HOOKS", "1");
  await page.viewport(1440, 900);
  relay = fakeRelay();
  watchEverything();
});
afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  // The other files of a run share this storage: leave them no colours and no sound setting.
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await page.viewport(viewport.width, viewport.height);
});

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const cards = () => all('[data-testid="agent-label"]');
const asking = () => cards().filter((card) => card.dataset.request !== undefined);
const header = () => document.querySelector('[data-slot="header"]')?.textContent ?? "";
const rigs = () => all('[data-testid="watch-rigs"] li');
const rigNames = () => rigs().map((rig) => rig.textContent ?? "");
const foot = () => document.querySelector('[data-testid="watch-foot"]')?.textContent ?? "";
const trouble = () => document.querySelector("[data-trouble]")?.textContent ?? "";
const rows = () => all('[data-testid="agent-list"] [role="row"]');
const openList = () => page.getByRole("button", { name: /^Agents \d+$/ }).click(WAIT);
const panel = () => document.querySelector<HTMLElement>('[data-testid="watch-panel"]');
/** Everything a reader or a screen reader could be told. */
const told = () =>
  [
    document.body.textContent,
    ...all("[title], [aria-label]").flatMap((e) => [e.title, e.getAttribute("aria-label")]),
    document.title,
  ].join("\n");

const peopleOf = (shown: WatchView) =>
  shown.rigs.flatMap((rig) => (rig.online ? rig.state.projects.flatMap((p) => p.agents) : []));

/** What must never be said of a page that only watches. */
const NEVER = [
  /Recent activity unavailable/i,
  /Engine offline/i,
  /paired/i,
  /Open session/i,
  /Review here/i,
  /terminal/i,
  /Answer needed/i,
  /Permission needed/i,
  /Using a tool/i,
  /unavailable/i,
  /taskville (demo|init)/i,
  /approve|permission/i,
];

describe("the header", () => {
  it("lists the rigs where the projects stand, and when a silent one was last heard", async () => {
    const shown = everydayView();
    await mount({ first: shown });
    await expect.poll(rigNames, WAIT).toHaveLength(3);
    expect(rigNames()[0]).toBe("Paper Tern · online");
    expect(rigNames()[1]).toBe("Spool Heron · online");
    expect(rigNames()[2]).toMatch(/^Copper Snipe · offline.*last heard \d\d:\d\d/);
    expect(rigs()[2]?.title).toMatch(/last heard \d\d:\d\d/i);
    expect(header()).toContain("Taskville");
    expect(
      page.getByRole("button", { name: /^(All projects|Kite Fen|Lantern Shoal)$/i }).elements(),
    ).toEqual([]);
  });

  it("says never heard where no time was sent, and takes its wordmark as told", async () => {
    await mount({
      name: "Lantern Works",
      first: { rigs: [{ name: "Copper Snipe", online: false }] },
    });
    await expect.poll(rigNames, WAIT).toHaveLength(1);
    expect(rigNames()[0]).toMatch(/never heard/);
    await expect.poll(header, WAIT).toContain("Lantern Works");
    expect(header()).not.toContain("Taskville");
  });

  it("says that there are no rigs yet", async () => {
    await mount({ first: { rigs: [] } });
    await expect.poll(header, WAIT).toContain("No rigs yet");
    expect(foot()).toBe("Watch only");
    expect(cards()).toHaveLength(0);
  });

  it("counts many rigs in one line, which opens their list", async () => {
    const many = Array.from({ length: 16 }, (_, at) => ({
      name: `Rig ${at + 1}`,
      online: at % 4 !== 0,
      ...(at % 4 !== 0 ? { state: { sessionName: "Tern", projects: [] } } : {}),
    }));
    await mount({ first: { rigs: many } });
    const all16 = page.getByRole("button", { name: /16 rigs, 4 offline/ });
    await all16.click(WAIT);
    await expect.poll(rigs, WAIT).toHaveLength(16);
    expect(foot()).toBe("Watch only · 16 rigs");
  });

  it("collapses the rigs on a narrow page", async () => {
    await page.viewport(390, 844);
    await mount();
    await expect
      .element(page.getByRole("button", { name: /3 rigs, 1 offline/ }), WAIT)
      .toBeVisible();
  });

  it.each([
    [320, 640],
    [390, 844],
    [480, 360],
  ])("is one row at %i by %i", async (width, height) => {
    await page.viewport(width, height);
    await mount();
    const summary = page.getByRole("button", { name: /3 rigs, 1 offline/ });
    await expect.element(summary, WAIT).toBeVisible();
    const middle = (element: Element) => {
      const box = element.getBoundingClientRect();
      return (box.top + box.bottom) / 2;
    };
    const row = middle(summary.element());
    for (const name of [/need you|needs you/, /^Agents \d+$/, /^Settings$/]) {
      const button = page.getByRole("button", { name });
      await expect.element(button, WAIT).toBeVisible();
      expect(Math.abs(middle(button.element()) - row)).toBeLessThan(8);
      expect(button.element().getBoundingClientRect().right).toBeLessThanOrEqual(width);
    }
  });

  it("shows one rig that cannot be read by its place, and keeps the others", async () => {
    const shown = everydayView();
    const [first, second, third] = shown.rigs;
    await mount({ first: { rigs: [first, { name: "Spool Heron", online: true }, third] } });
    await expect.poll(() => rigNames()[1], WAIT).toBe("Spool Heron · not readable");
    await show({ rigs: [first, { online: true }, third, second] });
    await expect.poll(() => rigNames()[1], WAIT).toBe("Rig 2 · not readable");
    await expect.poll(() => cards().length, WAIT).toBeGreaterThan(0);
  });
});

describe("the cards", () => {
  it("say the name, the start, the project, the word and the rig", async () => {
    const shown = everydayView();
    await mount({ first: shown });
    await expect.poll(() => cards().length, WAIT).toBe(peopleOf(shown).length);
    await expect
      .poll(() => cards().filter((c) => /(Tern|Heron)$/.test(c.textContent ?? "")), WAIT)
      .toHaveLength(peopleOf(shown).length);
    const sessions = cards().filter((c) => !(c.textContent ?? "").startsWith("Helper"));
    for (const card of sessions) expect(card.textContent).toMatch(/\d\d:\d\d/);
    expect(cards().some((c) => (c.textContent ?? "").startsWith("Helper"))).toBe(true);
    await expect.poll(asking, WAIT).toHaveLength(2);
    for (const card of asking()) {
      await expect.poll(() => card.textContent, WAIT).toContain("Needs you");
      expect(card.textContent).toMatch(/\d+s|\d+m/);
    }
    for (const never of NEVER) expect(told()).not.toMatch(never);
    expect(foot()).toBe("Watch only · 3 rigs");
  });

  it("keeps the words for what is not known", async () => {
    const [asker, worker, stranger] = peopleOf(everydayView()).filter((a) => a.kind === "session");
    const shown = changed(everydayView(), (a): Partial<WatchAgent> => {
      if (a.id === asker?.id) {
        return { activity: "needs_you", possibly: true, needsSince: undefined };
      }
      if (a.id === worker?.id) return { activity: "working", needsSince: undefined };
      if (a.id === stranger?.id) {
        return { kind: "unknown", activity: "unknown", start: undefined, needsSince: undefined };
      }
      return { activity: "testing", needsSince: undefined };
    });
    await mount({ first: shown });
    await expect.poll(asking, WAIT).toHaveLength(1);
    const card = asking()[0] as HTMLElement;
    await expect.poll(() => card.textContent, WAIT).toContain("Possibly needs you");
    // No time was told: no wait is counted, in the city or in the list.
    expect(card.textContent).not.toMatch(/\d+s\b|\d+m\b/);
    await openList();
    await expect.poll(rows, WAIT).toHaveLength(peopleOf(shown).length);
    const listed = rows().map((r) => r.textContent ?? "");
    expect(listed.filter((t) => t.includes("Working"))).toHaveLength(1);
    expect(listed.filter((t) => t.includes("Unknown"))).not.toHaveLength(0);
    expect(
      listed.filter((t) => t.includes("Paper Tern") || t.includes("Spool Heron")),
    ).toHaveLength(listed.length);
    for (const never of NEVER) expect(told()).not.toMatch(never);
  });

  it("say the same in the compact size", async () => {
    await page.viewport(480, 360);
    await mount();
    await expect.poll(asking, WAIT).toHaveLength(2);
    for (const card of asking()) {
      await expect.poll(() => card.textContent, WAIT).toContain("Needs you");
      // The rig is read, not only held.
      const rig = card.querySelector<HTMLElement>("[data-rig]");
      expect(rig?.textContent).toMatch(/Tern|Heron/);
      expect(rig?.getBoundingClientRect().height).toBeGreaterThan(0);
      expect(rig?.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        card.getBoundingClientRect().bottom,
      );
    }
    for (const never of NEVER) expect(told()).not.toMatch(never);
  });

  it("say that there is more than the rig sent", async () => {
    const shown = everydayView();
    const [rig] = shown.rigs;
    if (!rig?.online) throw new Error("fixture");
    await mount({
      first: { rigs: [{ ...rig, state: { ...rig.state, more: true } }] },
    });
    await openList();
    await expect.poll(() => document.body.textContent, WAIT).toContain("and more");
  });
});

describe("an agent's panel", () => {
  it("says what was sent and nothing else", async () => {
    await mount();
    await expect.poll(asking, WAIT).toHaveLength(2);
    await act(async () => (asking()[0] as HTMLElement).click());
    await expect.poll(panel, WAIT).not.toBeNull();
    const text = panel()?.textContent ?? "";
    expect(text).toContain("Needs you");
    expect(text).toMatch(/Paper Tern|Spool Heron/);
    expect(text).toMatch(/Started \d\d:\d\d/);
    expect(document.querySelector('[data-testid="action-card"]')).toBeNull();
    // Its close control stands in its own corner.
    const sheet = (panel() as HTMLElement).closest("div")?.getBoundingClientRect() as DOMRect;
    const close = page.getByRole("button", { name: "Close" }).element().getBoundingClientRect();
    expect(close.left).toBeGreaterThan(sheet.left);
    expect(close.right).toBeLessThanOrEqual(sheet.right);
    expect(panel()?.querySelectorAll('[role="tab"], input, textarea, pre, a')).toHaveLength(0);
    for (const never of NEVER) expect(text).not.toMatch(never);
    await userEvent.keyboard("{Escape}");
    await expect.poll(panel, WAIT).toBeNull();
  });

  it("names the one a helper helps", async () => {
    await mount();
    await expect.poll(() => cards().length, WAIT).toBeGreaterThan(0);
    const helper = () => cards().find((c) => (c.textContent ?? "").startsWith("Helper"));
    await expect.poll(helper, WAIT).toBeDefined();
    await act(async () => (helper() as HTMLElement).click());
    await expect.poll(() => panel()?.textContent ?? "", WAIT).toContain("Helper of");
  });
});

describe("watch only", () => {
  /** Presses everything, opens everybody and tries every key. */
  async function tryEverything(): Promise<void> {
    await openList();
    await expect.poll(rows, WAIT).not.toHaveLength(0);
    for (const row of rows()) await act(async () => row.click());
    drawer.set(false);
    for (const card of cards()) await act(async () => card.click());
    const settings = page.getByRole("button", { name: "Settings" });
    await settings.click(WAIT);
    for (const input of all("#settings-panel-body input")) await act(async () => input.click());
    for (const button of all("#settings-panel-body button")) await act(async () => button.click());
    await settings.click(WAIT);
    for (const button of all("button")) await act(async () => button.click());
    for (const key of "123456789nlhf[]amqrstx?/") {
      await userEvent.keyboard(key === "[" ? "[[" : key);
    }
    await userEvent.keyboard("{Alt>}{Shift>}n{/Shift}{/Alt}{Escape}{Escape}{Enter}{Tab}{Enter}");
  }

  it("asks for the view stream and nothing else, whatever is done", async () => {
    await mount();
    await expect.poll(asking, WAIT).toHaveLength(2);
    await tryEverything();
    expect(new Set(asked)).toEqual(new Set(["GET /v1/view"]));
    // The mark that asks the engine whether this computer is shared is not on the page at all.
    expect(sharedMark).not.toHaveBeenCalled();
    expect(all("a[href]")).toHaveLength(0);
    // No History, by button, by key or in the list of keys.
    expect(page.getByRole("button", { name: /^History$/ }).elements()).toEqual([]);
  });

  it("offers no key and no setting that means nothing here", async () => {
    await mount();
    await page.getByRole("button", { name: "Settings" }).click(WAIT);
    const body = () => document.querySelector("#settings-panel-body")?.textContent ?? "";
    await expect.poll(body, WAIT).toContain("Single-key shortcuts");
    for (const gone of [
      /History/,
      /Live tab/,
      /Hide code/,
      /teammate/i,
      /session files/i,
      /Chime only/,
    ]) {
      expect(body()).not.toMatch(gone);
    }
  });

  it("shows nothing that is not on the safe list, and says nothing of it", async () => {
    const written: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...parts) => {
        written.push(parts.map((part) => String((part as Error)?.stack ?? part)).join(" "));
      });
    }
    const shown = everydayView();
    const [one, two] = shown.rigs;
    if (!one?.online || !two?.online) throw new Error("fixture");
    const spiked = {
      ...one,
      state: {
        ...one.state,
        projects: one.state.projects.map((p) => ({
          ...p,
          agents: p.agents.map((a) => ({ ...a, prompt: "CANARY-agent" })),
        })),
      },
    };
    await mount({ first: { rigs: [spiked, { ...two, path: "CANARY-rig" }] } });
    await expect
      .poll(() => rigNames().filter((r) => r.includes("not readable")), WAIT)
      .toHaveLength(2);
    await show({ rigs: [{ ...one, secret: "CANARY-offline", online: false }] });
    await act(async () => stream.write("event: view\ndata: CANARY-not-json\n\n"));
    await show({ rigs: [], note: "CANARY-outside" } as { rigs: unknown[] });
    await new Promise((done) => setTimeout(done, 500));
    expect(document.documentElement.outerHTML).not.toContain("CANARY");
    expect(written.join("\n")).not.toContain("CANARY");
    expect(location.href).not.toContain("CANARY");
  });
});

describe("the test version", () => {
  afterEach(() => {
    delete document.documentElement.dataset.stage;
    delete document.documentElement.dataset.release;
  });
  /** What the Worker writes on the page of a test version. */
  const marked = (release?: string) => {
    document.documentElement.dataset.stage = "test";
    if (release !== undefined) document.documentElement.dataset.release = release;
  };
  const mark = () => document.querySelector('[data-testid="watch-stage"]');

  it("says Test and its release at the foot, at every size", async () => {
    marked("0123456789abcdef");
    await mount();
    await expect.poll(() => mark()?.textContent, WAIT).toBe("Test 0123456789abcdef");
    expect(foot()).toContain("Watch only");
    for (const [width, height] of [
      [390, 844],
      [480, 360],
    ] as const) {
      await page.viewport(width, height);
      await expect.poll(() => mark()?.getBoundingClientRect().width, WAIT).toBeGreaterThan(0);
      const box = (mark() as Element).getBoundingClientRect();
      expect(box.right).toBeLessThanOrEqual(width);
    }
  });

  it("says Test alone where no release is told", async () => {
    marked();
    await mount();
    await expect.poll(() => mark()?.textContent, WAIT).toBe("Test");
  });

  it("says neither on a live page", async () => {
    await mount();
    await expect.poll(foot, WAIT).toContain("Watch only");
    expect(mark()).toBeNull();
    expect(document.body.textContent).not.toMatch(/\bTest\b/);
  });
});

describe("the connection", () => {
  it("opens a new stream at the end of one, and nobody leaves or moves", async () => {
    const shown = everydayView();
    await mount({ first: shown });
    await expect.poll(asking, WAIT).toHaveLength(2);
    await expect
      .poll(() => cards().filter((c) => c.textContent?.includes("on the way")), WAIT)
      .toHaveLength(0);
    const places = () =>
      cards()
        .map((c) => `${c.dataset.card} ${c.style.transform}`)
        .sort();
    // The city has come to rest: a card in a poor place may move after two seconds, and rests for
    // three once it has.
    let before = places();
    let since = performance.now();
    await expect
      .poll(() => {
        if (places().join() !== before.join()) {
          before = places();
          since = performance.now();
        }
        return performance.now() - since;
      }, WAIT)
      .toBeGreaterThan(5_000);
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      if (/offline\.|No connection|Connecting/.test(trouble())) seen.push(trouble());
      if (cards().length !== before.length) seen.push(`${cards().length} cards`);
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    const count = relay.asked.length;
    await act(async () => stream.end());
    await expect.poll(() => relay.asked.length, WAIT).toBe(count + 1);
    await answer(shown);
    await new Promise((done) => setTimeout(done, 1_000));
    observer.disconnect();
    expect(seen).toEqual([]);
    expect(places()).toEqual(before);
  });

  it("says that the sign-in is gone, empties the city and offers to sign in again", async () => {
    const signIn = vi.fn();
    await mount({ signIn });
    await expect.poll(asking, WAIT).toHaveLength(2);
    await act(async () => stream.end());
    await expect.poll(() => relay.asked.length, WAIT).toBeGreaterThan(1);
    await act(async () => relay.last().answer(401));
    await expect.poll(trouble, WAIT).toContain("Your sign-in has ended.");
    await expect.poll(cards, WAIT).toHaveLength(0);
    await page.getByRole("button", { name: "Sign in again" }).click(WAIT);
    expect(signIn).toHaveBeenCalledOnce();
    for (const never of NEVER) expect(told()).not.toMatch(never);
  });

  it("leaves no name in what a screen reader was told once the sign-in is gone", async () => {
    const aloud = () =>
      all('[data-live-announcer] [role="log"]')
        .map((log) => log.textContent)
        .join("");
    await mount();
    await expect.poll(asking, WAIT).toHaveLength(2);
    await openList();
    await expect.poll(rows, WAIT).not.toHaveLength(0);
    await clickRow(() => rows()[0]);
    await userEvent.keyboard("{ArrowDown}{Space}");
    await expect.poll(aloud, WAIT).toMatch(/Tern|Heron|Brindlefin|Kite/);
    await act(async () => stream.end());
    await expect.poll(() => relay.asked.length, WAIT).toBeGreaterThan(1);
    await act(async () => relay.last().answer(401));
    await expect.poll(trouble, WAIT).toContain("Your sign-in has ended.");
    // The announcer keeps what it said for 7 s.
    await new Promise((done) => setTimeout(done, 1_500));
    expect(aloud()).toBe("");
  });

  it("says that there are too many viewers", async () => {
    await mount({ first: null });
    await act(async () => relay.last().answer(429, { "retry-after": "15" }));
    await expect.poll(trouble, WAIT).toContain("Too many viewers. Trying again later.");
  });

  it("says that there is no connection, and since when", async () => {
    await mount({ first: null });
    await act(async () => relay.last().refuse());
    await expect.poll(trouble, WAIT).toMatch(/No connection since \d\d:\d\d\./);
    for (const never of NEVER) expect(told()).not.toMatch(never);
  });

  it("calls no rig online while there is none, and does again when the view is back", async () => {
    const shown = everydayView();
    await mount({ first: shown });
    await expect.poll(() => rigNames()[0], WAIT).toBe("Paper Tern · online");
    const offline = rigNames()[2];
    await act(async () => stream.end());
    await expect.poll(() => relay.asked.length, WAIT).toBeGreaterThan(1);
    await act(async () => relay.last().refuse());
    await expect.poll(trouble, WAIT).toContain("No connection");
    // What the page last heard of a rig that was on is not said as though it still held.
    await expect.poll(rigNames, WAIT).toEqual(["Paper Tern", "Spool Heron", offline]);
    expect(header()).not.toContain("online");
    const dimmed = rigs().map((rig) => getComputedStyle(rig).opacity);
    expect(dimmed[0]).toBe(dimmed[2]);
    // The short form counts them and says no more.
    await page.viewport(390, 844);
    await expect.element(page.getByRole("button", { name: "3 rigs" }), WAIT).toBeVisible();
    expect(header()).not.toContain("offline");
    const count = relay.asked.length;
    await act(async () => window.dispatchEvent(new Event("online")));
    await expect.poll(() => relay.asked.length, WAIT).toBeGreaterThan(count);
    await answer(shown);
    await expect
      .element(page.getByRole("button", { name: "3 rigs, 1 offline" }), WAIT)
      .toBeVisible();
    await page.viewport(1440, 900);
    await expect.poll(() => rigNames()[0], WAIT).toBe("Paper Tern · online");
  });

  it("asks again when the tab is shown again", async () => {
    await mount({ first: null });
    await act(async () => relay.last().refuse());
    await expect.poll(trouble, WAIT).toContain("No connection");
    const count = relay.asked.length;
    await act(async () => window.dispatchEvent(new Event("online")));
    await expect.poll(() => relay.asked.length, WAIT).toBeGreaterThan(count);
    await answer(everydayView());
    await expect.poll(trouble, WAIT).toBe("");
  });
});

describe("what rigs send", () => {
  const one = (name: string, agents: unknown[], project = "Kite Fen") => ({
    name,
    online: true,
    state: {
      sessionName: "Tern",
      projects: [{ id: "a".repeat(16), name: project, agents }],
    },
  });
  const agent = (n: number, more: Record<string, unknown> = {}) => ({
    id: n.toString(16).padStart(16, "0"),
    kind: "session",
    activity: "testing",
    ...more,
  });
  const helper = (n: number, of: number) => agent(n, { kind: "helper", parent: agent(of).id });

  it("is drawn as text in its own direction, never in an address or a class", async () => {
    const rtl = "שלום עולם";
    const longest = "W".repeat(24);
    const markup = "<img src=x onerror=1>";
    await mount({ first: { rigs: [one(rtl, [agent(1)], longest), one(markup, [agent(2)])] } });
    await expect.poll(() => cards().length, WAIT).toBe(2);
    await expect.poll(rigNames, WAIT).toHaveLength(2);
    for (const name of [rtl, longest, markup]) {
      await expect.poll(() => all("bdi").some((b) => b.textContent === name), WAIT).toBe(true);
    }
    expect(all("img")).toHaveLength(0);
    const marked = all("[class], [href], [src], [data-project], [data-agent-id]")
      .flatMap((e) => [...e.attributes].filter((a) => /^(class|href|src|data-)/.test(a.name)))
      .map((a) => a.value)
      .join(" ");
    for (const name of [rtl, longest, markup]) expect(marked).not.toContain(name);
    expect(location.href).not.toContain(longest);
    for (const card of cards()) {
      expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1);
    }
  });

  it("stands the first and the last years, and an empty rig", async () => {
    await mount({
      first: {
        rigs: [
          one("Paper Tern", [
            agent(1, { start: "0000-01-01T00:00Z" }),
            agent(2, { activity: "needs_you", needsSince: "9999-12-31T23:59:58Z" }),
            agent(3, { activity: "needs_you", needsSince: "0000-01-01T00:00:00Z" }),
          ]),
          one("Spool Heron", []),
          { name: "Copper Snipe", online: false, lastHeard: "0000-01-01T00:00:00Z" },
        ],
      },
    });
    await expect.poll(() => cards().length, WAIT).toBe(3);
    await expect.poll(asking, WAIT).toHaveLength(2);
    expect(told()).not.toMatch(/Invalid|NaN|undefined/);
    expect(rigNames()[1]).toBe("Spool Heron · online");
  });

  describe("a name that reads like a time", () => {
    const NAME = "Build 12:34";
    const START = "2026-12-28T08:05Z";
    const began = new Date(START).toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const named = (...agents: unknown[]) => {
      const rig = one("Paper Tern", agents);
      return { rigs: [{ ...rig, state: { ...rig.state, sessionName: NAME } }] };
    };
    /** What stands in a card's heading between its mark or number and its project. */
    const headings = () =>
      cards()
        .map((card) =>
          [...(card.firstElementChild?.children ?? [])].slice(1, -1).map((e) => e.textContent),
        )
        .sort();
    const sheet = () => panel()?.querySelector("h2")?.textContent ?? "";
    const openPanel = async () => {
      await act(async () => (cards()[0] as HTMLElement).click());
      await expect.poll(panel, WAIT).not.toBeNull();
    };

    it("is the whole name, with no start where none was sent", async () => {
      await mount({ first: named(agent(1)) });
      await expect.poll(headings, WAIT).toEqual([[NAME]]);
      await openList();
      await expect.poll(rows, WAIT).toHaveLength(1);
      expect(rows()[0]?.querySelector("bdi")?.textContent).toBe(NAME);
      await openPanel();
      expect(sheet()).toBe(NAME);
      expect(panel()?.textContent).not.toContain("Started");
    });

    it("has the start that was sent beside it", async () => {
      await mount({ first: named(agent(1, { start: START })) });
      await expect.poll(headings, WAIT).toEqual([[NAME, began]]);
      await openPanel();
      expect(sheet()).toBe(NAME);
      expect(panel()?.textContent).toContain(`Started ${began}`);
    });

    it("keeps what tells namesakes apart out of the name", async () => {
      await mount({ first: named(agent(1), agent(2)) });
      await expect.poll(headings, WAIT).toEqual([
        [NAME, expect.stringMatching(/^#/)],
        [NAME, expect.stringMatching(/^#/)],
      ]);
      expect(new Set(headings().map((heading) => heading[1])).size).toBe(2);
      await openPanel();
      expect(panel()?.querySelector("h2 bdi")?.textContent).toBe(NAME);
      expect(sheet()).toMatch(/^Build 12:34 ?#/);
      expect(panel()?.textContent).not.toContain("Started");
    });
  });

  describe("a request", () => {
    const open = async () => {
      await expect.poll(asking, WAIT).toHaveLength(1);
      await act(async () => (asking()[0] as HTMLElement).click());
      await expect.poll(panel, WAIT).not.toBeNull();
    };

    // The latest time there is, which the city also sorts by where none was sent.
    it.each([
      ["9999-12-31T23:59:59Z", /Waiting \d/],
      [undefined, /Waiting, time not known/],
    ])("has a known wait just where `needsSince` was sent: %s", async (needsSince, said) => {
      const asker = agent(1, { activity: "needs_you", ...(needsSince ? { needsSince } : {}) });
      await mount({ first: { rigs: [one("Paper Tern", [asker])] } });
      await open();
      expect(panel()?.textContent).toMatch(said);
    });

    it("of a helper still says whom it helps, on the card and in the panel", async () => {
      const stuck = { ...helper(2, 1), activity: "needs_you" };
      await mount({ first: { rigs: [one("Paper Tern", [agent(1), stuck])] } });
      await expect.poll(asking, WAIT).toHaveLength(1);
      await expect.poll(() => asking()[0]?.textContent, WAIT).toContain("Helper of Tern");
      await open();
      expect(panel()?.textContent).toContain("Helper of Tern");
    });
  });

  describe("desktop notifications", () => {
    const told: { title: string; body: string }[] = [];
    beforeEach(() => {
      told.length = 0;
      class Notice {
        static permission = "granted";
        onclick = null;
        onclose = null;
        constructor(title: string, { body = "" }: NotificationOptions = {}) {
          told.push({ title, body });
        }
        close() {}
      }
      vi.stubGlobal("Notification", Notice);
      // Somebody is at another window.
      vi.spyOn(document, "hasFocus").mockReturnValue(false);
      getSettingsStore().set("desktopNotifications", true);
    });
    afterEach(() => getSettingsStore().set("desktopNotifications", false));

    const needs = (n: number, more: Record<string, unknown> = {}) =>
      agent(n, { activity: "needs_you", needsSince: "2026-12-28T08:00:00Z", ...more });
    const rig = (...agents: unknown[]) => ({ rigs: [one("Paper Tern", agents)] });
    const many = (count: number, of: (n: number) => unknown) =>
      Array.from({ length: count }, (_, at) => of(at + 1));
    /** Long enough for a view to have told what it brings. */
    const rest = () => new Promise((done) => setTimeout(done, 1_000));

    it("names the rig, and calls nobody of an unknown kind a session", async () => {
      const stranger = { kind: "unknown" };
      await mount({ first: rig(agent(1, stranger), agent(2)) });
      await expect.poll(() => cards().length, WAIT).toBe(2);
      await show(rig(needs(1, stranger), agent(2)));
      await expect.poll(() => told.length, WAIT).toBe(1);
      expect(told[0]).toEqual({
        title: "Kite Fen needs you",
        body: "Unknown is waiting for you on Paper Tern",
      });
      await show(rig(needs(1, stranger), needs(2)));
      await expect.poll(() => told.length, WAIT).toBe(2);
      expect(told[1]?.body).toMatch(/^Session[^ ]*( #\w+)? is waiting for you on Paper Tern$/);
    });

    it("says how many in one where more than a handful ask at once", async () => {
      await mount({ first: rig(...many(9, (n) => agent(n))) });
      await expect.poll(() => cards().length, WAIT).toBeGreaterThan(0);
      await show(rig(...many(9, (n) => needs(n))));
      await rest();
      expect(told).toEqual([{ title: "9 agents need you", body: "On Paper Tern" }]);
    });

    it.each([
      [9, "9 agents possibly need you"],
      [2, "9 agents need you, 2 of them possibly"],
    ])("counts no guess as a fact: %s of nine", async (guessed, title) => {
      await mount({ first: rig(...many(9, (n) => agent(n))) });
      await expect.poll(() => cards().length, WAIT).toBeGreaterThan(0);
      await show(rig(...many(9, (n) => needs(n, n <= guessed ? { possibly: true } : {}))));
      await rest();
      expect(told).toEqual([{ title, body: "On Paper Tern" }]);
    });

    it("tells each of a handful", async () => {
      await mount({ first: rig(...many(5, (n) => agent(n))) });
      await expect.poll(() => movementLabels.getSnapshot().length, WAIT).toBe(5);
      await show(rig(...many(5, (n) => needs(n))));
      await rest();
      expect(told).toHaveLength(5);
    });

    it("tells of one agent once in a minute", async () => {
      await mount({ first: rig(agent(1), agent(2)) });
      await expect.poll(() => cards().length, WAIT).toBe(2);
      const again = async (minute: string) => {
        await show(rig(agent(1), agent(2)));
        await rest();
        await show(rig(needs(1, { needsSince: `2026-12-28T08:${minute}:00Z` }), agent(2)));
        await rest();
      };
      await again("01");
      await again("02");
      expect(told).toHaveLength(1);
      const later = Date.now() + 61_000;
      vi.spyOn(Date, "now").mockReturnValue(later);
      await again("03");
      expect(told).toHaveLength(2);
    });
  });

  describe("a city that empties", () => {
    const crowd = (size: number) => ({
      rigs: [
        one(
          "Paper Tern",
          Array.from({ length: size }, (_, at) => agent(at + 1)),
        ),
      ],
    });
    const counted = () => [
      movementLineCounts.getSnapshot().length,
      all('[data-testid="line-count"]').length,
    ];
    /** Long enough for a great many frames. */
    const frames = () => new Promise((done) => setTimeout(done, 1_500));

    it("takes its waiting line's count with it, and no later frame counts it again", async () => {
      await mount({ first: crowd(40) });
      await expect.poll(() => counted()[0], WAIT).toBe(1);
      await show({ rigs: [{ name: "Paper Tern", online: false }] });
      await expect.poll(cards, WAIT).toHaveLength(0);
      await frames();
      expect(counted()).toEqual([0, 0]);
      expect(movementLabels.getSnapshot()).toEqual([]);
    });

    it("brings back nobody who left while the sign-in was gone", async () => {
      await mount({ first: crowd(40) });
      await expect.poll(() => counted()[0], WAIT).toBe(1);
      await act(async () => stream.end());
      await expect.poll(() => relay.asked.length, WAIT).toBeGreaterThan(1);
      await act(async () => relay.last().answer(401));
      await expect.poll(trouble, WAIT).toContain("Your sign-in has ended.");
      await frames();
      expect(counted()).toEqual([0, 0]);
      const count = relay.asked.length;
      await act(async () => window.dispatchEvent(new Event("online")));
      await expect.poll(() => relay.asked.length, WAIT).toBeGreaterThan(count);
      // The first of them was cancelled meanwhile.
      const without = crowd(40).rigs[0];
      without?.state.projects[0]?.agents.shift();
      await answer({ rigs: [without] });
      await expect.poll(() => movementLabels.getSnapshot().length, WAIT).toBe(39);
      await frames();
      const listed = movementLabels.getSnapshot();
      expect(listed).toHaveLength(39);
      expect(listed.filter((row) => row.status.startsWith("Unknown"))).toEqual([]);
    });
  });

  it("numbers a new request from one, whatever projects came and went before it", async () => {
    const asker = (project: number) => ({
      rigs: [
        {
          name: "Paper Tern",
          online: true,
          state: {
            sessionName: "Tern",
            projects: [
              {
                id: project.toString(16).padStart(16, "0"),
                name: "Kite Fen",
                agents: [agent(project, { activity: "needs_you" })],
              },
            ],
          },
        },
      ],
    });
    // The number the card shows: its key shortcut goes where those are switched off.
    const numbers = () =>
      asking().map((card) => card.firstElementChild?.firstElementChild?.textContent);
    await mount({ first: asker(1) });
    await expect.poll(numbers, WAIT).toEqual(["1"]);
    for (const next of [2, 3]) {
      await show(asker(next));
      await expect
        .poll(() => asking().map((c) => c.dataset.project), WAIT)
        .toEqual([`r1:${next.toString(16).padStart(16, "0")}`]);
      await expect.poll(numbers, WAIT).toEqual(["1"]);
    }
  });

  it("stands 200 agents, with a circle, a missing parent and an ID twice", async () => {
    const many = Array.from({ length: 196 }, (_, at) => agent(at + 10));
    const odd = [helper(1, 2), helper(2, 1), helper(3, 999), agent(3), agent(4)];
    await mount({ first: { rigs: [one("Paper Tern", [...odd, ...many].slice(0, 200))] } });
    await openList();
    await expect.poll(() => movementLabels.getSnapshot().length, WAIT).toBe(199);
  });
});
