import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import {
  eventLog,
  FakeCityEngine,
  isSnapshot,
  isStream,
  register,
  SECRET,
  sse,
} from "../../../test/data/fake-city-engine.ts";
import { App } from "../../App.tsx";
import { DEFAULT_PROJECT_ID, selectProject } from "../../data/project.ts";
import { appEngine } from "../../wiring/livingMiniature.fixture.tsx";
import { getSettingsStore } from "../settings/store.ts";
import "../../styles/tokens.css";

// M11.36: what the header says when the city may be behind. All data is synthetic.

vi.mock("../../audio/backend.ts", () => ({
  createWebAudioBackend: () => ({
    async start() {},
    setVolume() {},
    playCue() {},
    startLoop() {},
    stopLoop() {},
    silence() {},
  }),
}));
vi.mock("../../audio/loops.ts", () => ({ loadAmbientLoop: async () => new ArrayBuffer(0) }));
// The fixtures name their Git events with the watcher's hash, and the watcher runs git.
vi.mock("../../../../engine/src/sources/git/watcher.ts", () => ({
  shortHash: (text: string) => `${text.length}`,
}));
vi.mock("../../pairing/session.tsx", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../pairing/session.tsx")>()),
  usePairing: () => ({
    state: { status: "paired", secret: SECRET },
    retry: () => {},
    end: () => {},
  }),
}));
vi.mock("../../pairing/PairingNotice.tsx", () => ({ PairingNotice: () => null }));

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const WAIT = { timeout: 60_000 };
// Offline, with how old the picture is, in the age format of the cards.
const OFFLINE = /^Engine offline\. Last known (?:(\d+)m )?(\d+)s ago\.$/u;
const BEHIND = "Not up to date. This is what was last known.";

/** Two projects with one person each, and the city over both. */
async function city(
  before?: (engine: FakeCityEngine) => void,
  { streamed = true, recordings = false } = {},
) {
  const engine = new FakeCityEngine();
  const { fetch: whole } = appEngine(engine);
  for (const project of ["p", "q"]) {
    const emit = eventLog(project);
    engine.add(project, [register(emit, `${project}-person`)]);
  }
  before?.(engine);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (recordings) return whole(input, init);
    const url = new URL(String(input), location.origin);
    if (url.pathname !== "/v1/attention/events" || url.searchParams.has("view")) {
      return engine.fetch(input, init);
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const first = sse("snapshot", { projects: [], computedAt: new Date().toISOString() });
        controller.enqueue(new TextEncoder().encode(first));
        init?.signal?.addEventListener("abort", () => {
          controller.error(new DOMException("aborted", "AbortError"));
        });
      },
    });
    return new Response(body);
  });
  selectProject("p");
  const container = document.body.appendChild(document.createElement("div"));
  container.id = "root";
  view = await render(
    <StrictMode>
      <App />
    </StrictMode>,
    { container },
  );
  if (streamed) await vi.waitFor(() => expect(engine.openStreams).toBe(1), WAIT);
  await expect.element(page.getByRole("button", { name: /^Agents/u }), WAIT).toBeVisible();
  return engine;
}

const viewport = { width: window.innerWidth, height: window.innerHeight };
let view: Awaited<ReturnType<typeof render>> | undefined;

afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  selectProject(DEFAULT_PROJECT_ID);
  await page.viewport(viewport.width, viewport.height);
});

it.each([
  ["at desktop size", 1440, 900],
  ["on a phone", 390, 844],
])("says the engine is offline when it is, %s", async (_name, width, height) => {
  await page.viewport(width, height);
  const engine = await city();
  engine.fail(isStream, () => new Response("{}", { status: 503 }), 1_000);
  engine.drop();
  await expect.element(page.getByText(OFFLINE), WAIT).toBeVisible();
  expect(page.getByText(/Connection lost/u).elements()).toEqual([]);
});

it.each([
  ["is not answered", () => new Response("{}", { status: 503 })],
  ["is answered with something else", () => Response.json({ not: "a snapshot" })],
])("does not call the engine offline for one project whose reading %s", async (_name, answer) => {
  await page.viewport(1440, 900);
  const engine = await city();
  engine.fail((url) => isSnapshot(url) && url.includes("/p/"), answer, 1_000);
  engine.gap("p");
  await expect.element(page.getByText(BEHIND), WAIT).toBeVisible();
  // It is behind at once, and given up for good a moment later.
  await new Promise((done) => setTimeout(done, 1_500));
  await expect.element(page.getByText(BEHIND)).toBeVisible();
  expect(page.getByText(/Engine offline|cannot be reached/u).elements()).toEqual([]);
});

it("says the engine is offline, also after one project could not be read", async () => {
  await page.viewport(1440, 900);
  const engine = await city();
  engine.fail(
    (url) => isSnapshot(url) && url.includes("/p/"),
    () => Response.json({ not: "a snapshot" }),
    1_000,
  );
  engine.gap("p");
  await expect.element(page.getByText(BEHIND), WAIT).toBeVisible();
  await new Promise((done) => setTimeout(done, 1_500));
  engine.fail(isStream, () => new Response("{}", { status: 503 }), 1_000);
  engine.drop();
  await expect.element(page.getByText(OFFLINE), WAIT).toBeVisible();
});

// M11.39: a project that was not read has nobody who needs anything, and must not look like that.
const snapshotOfQ = (url: string) => isSnapshot(url) && url.includes("/q/");
const gone = () => new Response("{}", { status: 503 });
// An answer that is no snapshot: the project is given up, where a 503 would be asked again.
const garbled = () => Response.json({ not: "a snapshot" });
const partialSign = () => page.getByRole("img", { name: "Totals are partial" });
const tab = (name: string) => page.getByRole("button", { name, exact: true });

it("says on its tab that a project was not loaded", async () => {
  await page.viewport(1440, 900);
  await city((engine) => engine.fail(snapshotOfQ, garbled, 1_000));
  await expect.element(tab("Project q: not loaded"), WAIT).toBeVisible();
  expect(tab("Project q: not loaded").element().textContent).toContain("not loaded");
  // The one that was read is called by its name, and the totals still say they are short.
  await expect.element(tab("Project p")).toBeVisible();
  await expect.element(partialSign()).toBeVisible();
});

it("says on its tab that a project is still being read, and no longer once it is", async () => {
  await page.viewport(1440, 900);
  let release = () => {};
  await city((engine) => {
    release = engine.hold(snapshotOfQ).release;
  });
  await expect.element(tab("Project q: loading"), WAIT).toBeVisible();
  release();
  await expect.element(tab("Project q"), WAIT).toBeVisible();
  expect(tab("Project q").element().textContent).not.toContain("loading");
});

it("says so in the list of projects on a small window", async () => {
  await page.viewport(390, 844);
  await city((engine) => engine.fail(snapshotOfQ, garbled, 1_000));
  await expect
    .element(page.getByRole("option", { name: "Project q (not loaded)" }), WAIT)
    .toBeInTheDocument();
  await expect.element(page.getByRole("option", { name: "Project p" })).toBeInTheDocument();
});

it.each([
  ["at desktop size", 1440, 900],
  ["on a phone", 390, 844],
])(
  "does not call the totals partial while the engine is offline, %s",
  async (_n, width, height) => {
    await page.viewport(width, height);
    const engine = await city();
    engine.fail(isStream, gone, 1_000);
    engine.drop();
    await expect.element(page.getByText(OFFLINE), WAIT).toBeVisible();
    expect(partialSign().elements()).toEqual([]);
  },
);

it("does not say a project is being read while the engine is offline", async () => {
  await page.viewport(1440, 900);
  const engine = await city((made) => {
    made.hold(snapshotOfQ);
  });
  await expect.element(tab("Project q: loading"), WAIT).toBeVisible();
  engine.fail(isStream, gone, 1_000);
  engine.drop();
  await expect.element(tab("Project q: not loaded"), WAIT).toBeVisible();
});

/** What a CSS colour paints, whichever way the browser spells it. */
function painted(colour: string): number[] {
  const context = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
  context.fillStyle = colour;
  context.fillRect(0, 0, 1, 1);
  return [...context.getImageData(0, 0, 1, 1).data];
}
/** Close to the request colour, #ffb657. */
const amber = (colour: string): boolean => {
  const [r = 0, g = 0, b = 0, alpha = 0] = painted(colour);
  return alpha > 200 && Math.hypot(r - 255, g - 182, b - 87) < 100;
};

it("shows who needs you in the request colour, in every theme by day and by night", async () => {
  await page.viewport(1440, 900);
  await city((engine) => {
    const emit = eventLog("p");
    const person = register(emit, "p-person");
    const asks = emit(
      "request.opened",
      { requestId: "r1", kind: "input" },
      { agentId: "p-person" },
    );
    engine.add("p", [person, asks]);
  });
  // The header's own button: its whole name is the count.
  const button = page.getByRole("button", { name: "1 needs you", exact: true });
  await expect.element(button, WAIT).toBeVisible();
  const root = document.documentElement;
  const before = { theme: root.dataset.theme, mode: root.dataset.mode };
  const unlike: string[] = [];
  for (const theme of ["cyberpunk", "aero", "solarpunk", "steampunk"]) {
    for (const mode of ["day", "night"]) {
      Object.assign(root.dataset, { theme, mode });
      const style = getComputedStyle(button.element());
      // Filled with it, or written in it. Its dark ink is checked where it is the fill.
      const filled = amber(style.backgroundColor) && painted(style.color)[0] === 12;
      if (!filled && !amber(style.color)) unlike.push(`${theme} ${mode}: ${style.color}`);
    }
  }
  Object.assign(root.dataset, before);
  expect(unlike).toEqual([]);
});

it.each([
  [1440, 900],
  [2560, 1440],
])("sets History in the type and spacing of the rest of the bar, %i x %i", async (w, h) => {
  await page.viewport(w, h);
  await city();
  const history = page.getByRole("button", { name: "History", exact: true });
  await expect.element(history, WAIT).toBeVisible();
  await document.fonts.ready;
  const agents = page.getByRole("button", { name: /^Agents/u }).element();
  const type = (element: Element) => {
    const s = getComputedStyle(element);
    return [s.fontFamily, s.fontSize, s.fontWeight, s.paddingLeft, s.paddingRight, s.columnGap];
  };
  expect(type(history.element())).toEqual(type(agents));
  // Room on both sides of the rule that sets sound and settings apart.
  const sound = page.getByRole("button", { name: "Sound", exact: true }).element();
  const gap = sound.getBoundingClientRect().left - history.element().getBoundingClientRect().right;
  expect(gap).toBeGreaterThanOrEqual(12);
});

// The list of projects can be answered before the city's stream has named any.
const cityStream = (url: string) => url.includes("view=city");

it("says a project only the engine's list names is being read, before the stream does", async () => {
  await page.viewport(1440, 900);
  let release = () => {};
  await city(
    (engine) => {
      release = engine.hold(cityStream).release;
    },
    { streamed: false },
  );
  await expect.element(tab("Project q: loading"), WAIT).toBeVisible();
  release();
  await expect.element(tab("Project q"), WAIT).toBeVisible();
});

it("says such a project is not loaded while the engine is offline", async () => {
  await page.viewport(1440, 900);
  const engine = await city();
  engine.fail(isStream, gone, 1_000);
  engine.drop();
  await expect.element(page.getByText(OFFLINE), WAIT).toBeVisible();
  engine.add("r", [register(eventLog("r"), "r-person")]);
  // The list is read again when a project's tab is reached.
  (tab("Project p").element() as HTMLElement).focus();
  await expect.element(tab("Project r: not loaded"), WAIT).toBeVisible();
});

// M11.43: offline looks offline, and says how old the picture is.

/** The flat veil over the canvas, or undefined where there is none. */
function veil(): CSSStyleDeclaration | undefined {
  const under = document.querySelector("canvas")?.parentElement;
  if (!under) throw new Error("no canvas");
  const style = getComputedStyle(under, "::before");
  return style.content === "none" ? undefined : style;
}

/** The age the header's sentence gives, in seconds, or undefined while it gives none. */
function aged(): number | undefined {
  const [said] = page.getByText(OFFLINE).elements();
  const [, minutes = 0, seconds] = OFFLINE.exec(said?.textContent ?? "") ?? [];
  return seconds === undefined ? undefined : Number(minutes) * 60 + Number(seconds);
}

it.each([
  ["at desktop size", 1440, 900],
  ["on a phone", 390, 844],
])("dims the city and says how old the picture is, %s", async (_name, width, height) => {
  await page.viewport(width, height);
  const engine = await city();
  expect(veil()).toBeUndefined();
  const stream = engine.hold(isStream);
  engine.drop();
  await expect.element(page.getByText(OFFLINE), WAIT).toBeVisible();

  // Flat and strong, over the whole canvas, with no filter on it.
  const style = veil() as CSSStyleDeclaration;
  expect(style.position).toBe("absolute");
  const under = document.querySelector("canvas")?.parentElement as HTMLElement;
  expect(Number.parseFloat(style.width)).toBeCloseTo(under.clientWidth, 0);
  expect(Number.parseFloat(style.height)).toBeCloseTo(under.clientHeight, 0);
  expect(style.backgroundImage).toBe("none");
  const [, , , alpha = 255] = painted(style.backgroundColor);
  expect(alpha / 255).toBeGreaterThanOrEqual(0.55);
  expect(alpha / 255).toBeLessThan(0.8);
  expect(getComputedStyle(under).filter).toBe("none");
  expect(getComputedStyle(document.querySelector("canvas") as Element).filter).toBe("none");

  // A screen reader is told once: what it listens to does not change as the age does.
  const told = [...document.querySelectorAll('[role="status"]')].filter((said) =>
    said.textContent?.startsWith("Engine offline"),
  );
  expect(told.map((said) => said.textContent)).toEqual(["Engine offline."]);
  let changes = 0;
  const watched = new MutationObserver((records) => {
    changes += records.length;
  });
  watched.observe(told[0] as Element, { subtree: true, childList: true, characterData: true });
  const before = aged() as number;
  await expect.poll(aged, WAIT).toBeGreaterThan(before + 1);
  watched.disconnect();
  expect(changes).toBe(0);
  expect((told[0] as Element).isConnected).toBe(true);

  stream.release();
  await expect.poll(veil, WAIT).toBeUndefined();
  expect(aged()).toBeUndefined();
});

// M11.43: "partial" and "loading" qualify the count beside them, and are set like it.

const type = (element: Element) => {
  const { fontSize, fontStyle } = getComputedStyle(element);
  return { fontSize, fontStyle };
};

/** The boxes of the header's row that meet one another or leave the window. */
function crowding(): string[] {
  const boxes = [
    ...document.querySelectorAll(
      '[data-whole] :is(button, select, [role="img"], [data-trouble], [data-testid="recorded-needs"])',
    ),
  ].flatMap((element) => {
    const box = element.getBoundingClientRect();
    return box.width === 0 ? [] : [{ name: element.textContent || element.ariaLabel, box }];
  });
  return boxes.flatMap(({ name, box }, at) => [
    ...(box.right > window.innerWidth + 0.5 || box.left < -0.5 ? [`${name} leaves`] : []),
    ...(box.top > 44 ? [`${name} is on a second row`] : []),
    ...boxes
      .slice(at + 1)
      .filter(
        ({ box: other }) =>
          Math.min(box.right, other.right) - Math.max(box.left, other.left) > 0.5 &&
          Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 0.5,
      )
      .map((other) => `${name} covers ${other.name}`),
  ]);
}

it.each([
  [1440, 900],
  [1190, 705],
  [1280, 720],
  [2560, 1440],
])("sets partial and loading like the counts beside them, %i x %i", async (width, height) => {
  await page.viewport(width, height);
  await city((engine) => {
    // Four projects: one asks, one is being read, one was not read.
    const emit = eventLog("p");
    const person = register(emit, "p-person");
    const asks = emit(
      "request.opened",
      { requestId: "r1", kind: "input" },
      { agentId: "p-person" },
    );
    engine.add("p", [person, asks]);
    for (const project of ["r", "s"]) {
      engine.add(project, [register(eventLog(project), `${project}-person`)]);
    }
    engine.hold(snapshotOfQ);
    engine.fail((url) => isSnapshot(url) && url.includes("/r/"), garbled, 1_000);
  });
  await expect.element(tab("Project q: loading"), WAIT).toBeVisible();
  await expect.element(tab("Project p: 1 needs you"), WAIT).toBeVisible();
  // At the narrowest there is room for two, and the third is in the list.
  const third = page.getByRole("option", { name: "Project r (not loaded)" });
  if (width < 1280) await expect.element(third, WAIT).toBeInTheDocument();
  else await expect.element(tab("Project r: not loaded"), WAIT).toBeVisible();
  await document.fonts.ready;

  const badge = tab("Project p: 1 needs you").element().lastElementChild as Element;
  for (const [name, mark] of [
    ["Project q: loading", "loading"],
    ["Project r: not loaded", "not loaded"],
  ] as const) {
    const said = tab(name).query()?.lastElementChild;
    if (!said && mark === "not loaded" && width < 1280) continue;
    if (!said) throw new Error(`${name} is not in the row`);
    expect(said.textContent).toBe(mark);
    expect(type(said)).toEqual(type(badge));
  }
  const agents = page.getByRole("button", { name: /^Agents/u }).element();
  expect(partialSign().element().textContent).toBe("So far:");
  expect(type(partialSign().element())).toEqual(type(agents));
  expect(crowding()).toEqual([]);
});

// M11.45: the word stands in front of the counts and reads on into them, one word space away.
it.each([
  ["somebody asks", true, undefined],
  ["somebody asks, in a light theme by day", true, "solarpunk" as const],
  ["nobody asks", false, undefined],
])("says so far, one word space before the counts, where %s", async (_name, asked, day) => {
  await page.viewport(1440, 900);
  await city((engine) => {
    if (asked) {
      const emit = eventLog("p");
      engine.add("p", [
        register(emit, "p-person"),
        emit("request.opened", { requestId: "r1", kind: "input" }, { agentId: "p-person" }),
      ]);
    }
    engine.hold(snapshotOfQ);
  });
  await expect.element(partialSign(), WAIT).toBeVisible();
  // Chosen as a viewer does: what is only written on the page is written over at the next apply.
  const settings = getSettingsStore();
  const before = settings.getSnapshot();
  if (day !== undefined) {
    settings.set("theme", day);
    settings.set("dayNight", "day");
    await expect.poll(() => document.documentElement.dataset.theme, WAIT).toBe(day);
  }
  try {
    await document.fonts.ready;
    const sign = partialSign().element();
    expect(sign.textContent).toBe("So far:");
    const words = document.createRange();
    words.selectNodeContents(sign);
    const next = asked
      ? page.getByRole("button", { name: "1 needs you", exact: true }).element()
      : page.getByRole("button", { name: /^Agents/u }).element();
    // What is seen of the button: its own paint where it has one, else its icon.
    const painted = getComputedStyle(next).backgroundColor !== "rgba(0, 0, 0, 0)";
    expect(painted).toBe(day !== undefined);
    const seen = painted ? next : (next.querySelector("svg") as Element);
    const gap = seen.getBoundingClientRect().left - words.getBoundingClientRect().right;
    const size = Number.parseFloat(getComputedStyle(sign).fontSize);
    expect(gap).toBeGreaterThan(size * 0.22);
    expect(gap).toBeLessThan(size * 0.4);
    expect(crowding()).toEqual([]);
    // Under the pointer it is painted, and the paint stands clear of the words; nothing moves.
    const places = () =>
      [sign, next, seen].map((element) => JSON.stringify(element.getBoundingClientRect()));
    const atRest = places();
    await page.elementLocator(next).hover();
    expect(next.matches(":hover")).toBe(true);
    expect(getComputedStyle(next).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(places()).toEqual(atRest);
    const clear = next.getBoundingClientRect().left - words.getBoundingClientRect().right;
    expect(clear).toBeGreaterThanOrEqual(2);
  } finally {
    settings.set("theme", before.theme);
    settings.set("dayNight", before.dayNight);
  }
});

// Five projects still being read, each name as wide as a name of its length gets.
it.each([
  [1190, 705],
  [1280, 720],
  [1440, 900],
])("covers nothing with five wide names still loading, %i x %i", async (width, height) => {
  await page.viewport(width, height);
  await city((engine) => {
    for (const project of ["r", "s", "t"]) {
      engine.add(project, [register(eventLog(project), `${project}-person`)]);
    }
    let count = 0;
    for (const project of engine.projects.values()) project.name = `WWWWWWWWW${++count}`;
    engine.hold(isSnapshot);
  });
  const chips = () => page.getByRole("button", { name: /^WWWWWWWWW\d: loading$/u }).elements();
  await expect.poll(() => chips().length, WAIT).toBeGreaterThanOrEqual(1);
  await expect.element(partialSign()).toBeVisible();
  await document.fonts.ready;
  expect(crowding()).toEqual([]);
  // Who is not in the row is in the list.
  const others = page.getByRole("option", { name: /^WWWWWWWWW\d \(loading\)$/u });
  expect(others.elements()).toHaveLength(5);
  // A filter that gave way ends its name with an ellipsis: nothing spills, and each still has some.
  for (const chip of chips()) {
    expect(chip.scrollWidth).toBeLessThanOrEqual(chip.clientWidth + 1);
    expect((chip.querySelector("bdi") as Element).clientWidth).toBeGreaterThan(24);
  }
});

// A status region that arrives already filled can go unheard: it is there, empty, beforehand.
it.each([
  ["at desktop size", 1440, 900],
  ["on a phone", 390, 844],
])("writes each trouble into a status that was there before it, %s", async (_n, width, height) => {
  await page.viewport(width, height);
  const engine = await city();
  const empty = [...document.querySelectorAll('[data-slot="header"] [role="status"]')].filter(
    (said) => said.textContent === "",
  );
  expect(empty).toHaveLength(1);
  const region = empty[0] as Element;
  const said = () => (region.isConnected ? region.textContent : "gone");
  // Empty, it takes no room: no box, no row, and the camera stands where it did.
  const quiet = () => {
    const box = (region.parentElement as Element).getBoundingClientRect();
    expect([box.width, box.height]).toEqual([0, 0]);
    expect(document.querySelector("[data-header-under]")).toBeNull();
    if (width >= 1190) return;
    const camera = page.getByRole("group", { name: "Camera" }).element();
    const head = document.querySelector("[data-whole]") as Element;
    expect(camera.getBoundingClientRect().top).toBeCloseTo(head.getBoundingClientRect().bottom, 0);
  };
  quiet();

  const answers = engine.hold((url) => isSnapshot(url) && url.includes("/p/"));
  engine.gap("p");
  await expect.poll(said, WAIT).toBe(BEHIND);
  expect(document.querySelector("[data-header-under]")).not.toBeNull();
  answers.release();
  await expect.poll(said, WAIT).toBe("");
  quiet();

  const stream = engine.hold(isStream);
  engine.drop();
  await expect.poll(said, WAIT).toBe("Engine offline.");
  expect(region.parentElement?.textContent).toMatch(OFFLINE);
  stream.release();
  await expect.poll(said, WAIT).toBe("");
  quiet();
});

// The same with names that give way unevenly, and the longest words beside them.
it.each([
  [1190, 705],
  [1280, 720],
  [1440, 900],
])(
  "keeps each filter's words in it where no project was loaded, %i x %i",
  async (width, height) => {
    await page.viewport(width, height);
    await city((engine) => {
      const names = [
        "A project with a rather long name",
        "WWWWWWWWW1",
        "WWWWWWWWW2",
        "WWWWWWWWW3",
        "Q",
      ];
      for (const project of ["r", "s", "t"]) {
        engine.add(project, [register(eventLog(project), `${project}-person`)]);
      }
      for (const project of engine.projects.values()) project.name = names.shift() ?? "";
      engine.fail(isSnapshot, garbled, 1_000);
    });
    const chips = () => page.getByRole("button", { name: /: not loaded$/u }).elements();
    await expect.poll(() => chips().length, WAIT).toBeGreaterThanOrEqual(1);
    await expect.element(partialSign()).toBeVisible();
    await document.fonts.ready;
    expect(crowding()).toEqual([]);
    for (const chip of chips()) {
      expect(chip.scrollWidth, `${chip.textContent}`).toBeLessThanOrEqual(chip.clientWidth + 1);
      const name = chip.querySelector("bdi") as Element;
      expect(name.clientWidth, `${name.textContent}`).toBeGreaterThan(
        name.textContent === "Q" ? 8 : 20,
      );
    }
  },
);

it("keeps all four who ask in the row where others were not loaded and there is room", async () => {
  await page.viewport(1600, 900);
  await city((engine) => {
    for (const project of ["a", "b", "c", "d"]) {
      const emit = eventLog(project);
      const agentId = `${project}-person`;
      engine.add(project, [
        register(emit, agentId),
        emit("request.opened", { requestId: `${project}1`, kind: "input" }, { agentId }),
      ]);
    }
    engine.add("e", [register(eventLog("e"), "e-person")]);
    engine.fail((url) => isSnapshot(url) && /\/[pqe]\//u.test(url), garbled, 1_000);
  });
  const chips = (said: RegExp) => page.getByRole("button", { name: said }).elements();
  await expect.poll(() => chips(/: 1 needs you$/u).length, WAIT).toBe(4);
  await expect
    .element(page.getByRole("option", { name: "Project e (not loaded)" }), WAIT)
    .toBeInTheDocument();
  expect(chips(/: 1 needs you$/u)).toHaveLength(4);
  expect(crowding()).toEqual([]);
});

// Whatever stands in the row, and however long its words: nothing lies over anything.
it.each(
  [1190, 1280, 1365, 1440, 1600].flatMap((width) =>
    [0, 1, 2, 3, 4].map((failed) => [failed, width] as const),
  ),
)(
  "covers nothing with %i of six projects not loaded, any of them chosen, %i wide",
  async (failed, width) => {
    await page.viewport(width, width === 1190 ? 705 : 900);
    await city((engine) => {
      for (const project of ["a", "b"]) {
        const emit = eventLog(project);
        const agentId = `${project}-person`;
        engine.add(project, [
          register(emit, agentId),
          emit("request.opened", { requestId: `${project}1`, kind: "input" }, { agentId }),
        ]);
      }
      for (const project of ["e", "f"]) {
        engine.add(project, [register(eventLog(project), `${project}-person`)]);
      }
      const lost = ["p", "e", "q", "f"].slice(0, failed);
      engine.fail(
        (url) => isSnapshot(url) && lost.some((id) => url.includes(`/${id}/`)),
        garbled,
        1e3,
      );
    });
    await expect
      .poll(() => document.querySelectorAll('[aria-label="Projects"] button').length, WAIT)
      .toBeGreaterThan(1);
    // All of them read by now, or known not to be.
    const list = page.getByRole("combobox", { name: "Project" });
    const unread = () => list.element().textContent?.match(/\((?:not )?load(?:ed|ing)\)/gu) ?? [];
    await expect.poll(unread, WAIT).toEqual(Array(failed).fill("(not loaded)"));
    if (failed > 0) await expect.element(partialSign(), WAIT).toBeVisible();
    await document.fonts.ready;
    const whole = () => {
      expect(crowding()).toEqual([]);
      const row = document.querySelector('[aria-label="Projects"]') as Element;
      for (const chip of row.querySelectorAll("button")) {
        expect(chip.scrollWidth, `${chip.textContent}`).toBeLessThanOrEqual(chip.clientWidth + 1);
      }
    };
    whole();
    for (const project of ["p", "b", "f"]) {
      await list.selectOptions(project);
      // The one chosen is always in the row, and so is the way back to all of them.
      const chosen = () => document.querySelector('[aria-label="Projects"] [aria-pressed="true"]');
      await expect.poll(() => chosen()?.textContent, WAIT).toContain(`Project ${project}`);
      const back = page.getByRole("button", { name: "All projects" }).elements();
      expect(back.length + list.elements().length).toBeGreaterThan(0);
      whole();
    }
  },
);

it("shows the filters again that have room once the window grows or the projects are read", async () => {
  await page.viewport(1190, 705);
  let release = () => {};
  await city((engine) => {
    for (const project of ["r", "s"]) {
      engine.add(project, [register(eventLog(project), `${project}-person`)]);
    }
    for (const project of engine.projects.values()) project.name = `WWWWWWWWW ${project.name}`;
    release = engine.hold(isSnapshot).release;
  });
  const chips = () => document.querySelectorAll('[aria-label="Projects"] [aria-pressed]').length;
  await expect.element(partialSign(), WAIT).toBeVisible();
  const few = chips();
  expect(few).toBeLessThan(3);
  await page.viewport(1520, 900);
  await expect.poll(chips, WAIT).toBe(4);
  // Taller alone, the type is larger, and the row no wider.
  await page.viewport(1520, 1400);
  await expect.poll(chips, WAIT).toBe(3);
  expect(crowding()).toEqual([]);
  await page.viewport(1520, 900);
  await expect.poll(chips, WAIT).toBe(4);
  await page.viewport(1190, 705);
  await expect.poll(chips, WAIT).toBe(few);
  release();
  await expect.poll(chips, WAIT).toBeGreaterThan(few);
  expect(crowding()).toEqual([]);
});

/** Four projects of which not all fit into the row at 1440, so that there is a list. */
async function fourProjects() {
  await page.viewport(1440, 900);
  await city((engine) => {
    for (const project of ["r", "s"]) {
      engine.add(project, [register(eventLog(project), `${project}-person`)]);
    }
    for (const [id, project] of engine.projects) project.name = `WWWWWWWWW${id}`;
    // Two not loaded: with one the fourth filter came within a few pixels of fitting.
    engine.fail((url) => isSnapshot(url) && /\/[qr]\//u.test(url), garbled, 1_000);
  });
  await expect.element(partialSign(), WAIT).toBeVisible();
  await expect.element(page.getByRole("combobox", { name: "Project" }), WAIT).toBeVisible();
}
const inRow = () => document.querySelectorAll('[aria-label="Projects"] [aria-pressed]').length;

it("keeps the keyboard on the list of projects while the row is measured again", async () => {
  await fourProjects();
  const list = page.getByRole("combobox", { name: "Project" });
  (list.element() as HTMLElement).focus();
  await list.selectOptions("s");
  await expect.element(tab("WWWWWWWWWs"), WAIT).toHaveAttribute("aria-pressed", "true");
  // The page has been painted since: what is not drawn has lost the focus by then.
  await new Promise((done) => setTimeout(done, 300));
  await expect.element(list).toBeVisible();
  expect(document.activeElement).toBe(list.element());
  // With room for all of them it stays for as long as it has the focus, and goes with it.
  await page.viewport(2000, 900);
  await expect.poll(inRow, WAIT).toBe(4);
  expect(document.activeElement).toBe(list.element());
  await expect.element(list).toBeVisible();
  expect(crowding()).toEqual([]);
  (document.activeElement as HTMLElement).blur();
  await expect.element(list).not.toBeInTheDocument();
});

it("fits the filters again when another theme's font is narrower or wider", async () => {
  await fourProjects();
  const few = inRow();
  expect(few).toBeLessThan(4);
  // Not where the theme sets it: that is written again whenever a theme is applied.
  const root = document.getElementById("root") as HTMLElement;
  root.style.fontFamily = "monospace";
  await expect.poll(inRow, WAIT).toBe(4);
  expect(crowding()).toEqual([]);
  root.style.fontFamily = "";
  await expect.poll(inRow, WAIT).toBe(few);
  expect(crowding()).toEqual([]);
});

// A browser can be told to begin at another size than 16 px. With all there can be in the row.
it.each(
  [1190, 1440].flatMap((width) =>
    [16, 20, 24, 32, 64].flatMap((size) =>
      ["live", "in a recording"].map((where) => [where, width, size] as const),
    ),
  ),
)("covers nothing %s, %i wide, with text that begins at %i px", async (where, width, size) => {
  await page.viewport(width, width === 1190 ? 705 : 900);
  document.documentElement.style.fontSize = `${size}px`;
  try {
    const engine = await city(
      (fake) => {
        for (const project of ["p", "r", "s", "t", "u"]) {
          const emit = eventLog(project);
          const agentId = `${project}-person`;
          const events = [register(emit, agentId)];
          if (project === "p" || project === "r") {
            events.push(
              emit("request.opened", { requestId: `${project}1`, kind: "input" }, { agentId }),
            );
          }
          fake.add(project, events);
        }
        fake.fail((url) => isSnapshot(url) && url.includes("/s/"), garbled, 1e3);
      },
      { recordings: true },
    );
    const list = page.getByRole("combobox", { name: "Project" });
    await expect
      .poll(() => list.element().textContent?.match(/\((?:not )?load(?:ed|ing)\)/gu), WAIT)
      .toEqual(["(not loaded)"]);
    const whole = () => {
      expect(crowding()).toEqual([]);
      const cut = document.querySelectorAll("[data-trouble], [aria-label='Projects'] button");
      for (const said of cut) {
        expect(said.scrollWidth, `${said.textContent}`).toBeLessThanOrEqual(said.clientWidth + 1);
      }
    };
    whole();
    await list.selectOptions("p");
    whole();
    if (where !== "live") {
      await page.getByRole("button", { name: "History", exact: true }).click();
      await expect.element(page.getByTestId("recorded-needs"), WAIT).toBeVisible();
      whole();
    }
    engine.fail(isStream, gone, 1_000);
    engine.drop();
    await expect.element(page.getByText(/^Engine offline\./u).first(), WAIT).toBeVisible();
    whole();
  } finally {
    document.documentElement.style.fontSize = "";
  }
});

// The filters are fitted beside the sentence at its least width, and not again as it ages.
it("keeps the least width of the sentence, however long the engine is offline", async () => {
  await page.viewport(1190, 705);
  const engine = await city();
  // The clock stands still, and each age may be five minutes more: a slow machine started late.
  const start = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  engine.fail(isStream, gone, 1_000);
  engine.drop();
  await expect.element(page.getByText(OFFLINE), WAIT).toBeVisible();
  const said = document.querySelector("[data-trouble]") as HTMLElement;
  const least = () => {
    said.style.width = "min-content";
    const { width } = said.getBoundingClientRect();
    said.style.width = "";
    return width;
  };
  const first = least();
  const [late, hour] = [300_000, 3_600_000];
  for (const [age, text] of [
    [hour - late, /known 5\dm \d+s ago\.$/u],
    [100 * hour - late, /known 99h 5\dm ago\.$/u],
    [101 * hour - late, /known 100h 5\dm ago\.$/u],
    [1500 * hour - late, /known 1499h 5\dm ago\.$/u],
  ] as const) {
    clock.mockReturnValue(start + age);
    await expect.poll(() => said.textContent, WAIT).toMatch(text);
    expect(least(), `${said.textContent}`).toBe(first);
  }
});

it.each([
  [1190, 705],
  [1280, 720],
])("leaves a filter with a name of one narrow letter 44 px to press, %i wide", async (...size) => {
  await page.viewport(...size);
  await city((engine) => {
    for (const project of engine.projects.values()) project.name = "I";
  });
  const chips = page.getByRole("button", { name: "I", exact: true });
  await expect.poll(() => chips.elements().length, WAIT).toBe(2);
  for (const chip of chips.elements()) {
    const { width, height } = chip.getBoundingClientRect();
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  }
});

it("keeps the sides of a filter even, with and without a word after its name", async () => {
  await page.viewport(1440, 900);
  await city((engine) => engine.fail(snapshotOfQ, garbled, 1_000));
  await expect.element(tab("Project q: not loaded"), WAIT).toBeVisible();
  for (const chip of [tab("Project p").element(), tab("Project q: not loaded").element()]) {
    const box = chip.getBoundingClientRect();
    const first = (chip.firstElementChild as Element).getBoundingClientRect();
    const last = (chip.lastElementChild as Element).getBoundingClientRect();
    // The mark is a square of 8 px, turned: measured from its middle.
    const left = (first.left + first.right) / 2 - 4 - box.left;
    expect(left, `${chip.textContent}`).toBeCloseTo(box.right - last.right, 0);
  }
});
