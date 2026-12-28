import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { eventLog, FakeCityEngine, register, SECRET } from "../../../test/data/fake-city-engine.ts";
import { App } from "../../App.tsx";
import { DEFAULT_PROJECT_ID, selectProject } from "../../data/project.ts";
import { appEngine } from "../../wiring/livingMiniature.fixture.tsx";
import "../../styles/tokens.css";

// M12.05: the header says "Shared" while this computer is shared with others, and at no other
// time, without moving a request or a count. All data is synthetic.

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
vi.mock("../../pairing/session.tsx", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../pairing/session.tsx")>();
  return {
    ...real,
    useOptionalSession: () => SECRET,
    usePairing: () => ({
      state: { status: "paired", secret: SECRET },
      retry: () => {},
      end: () => {},
    }),
  };
});
vi.mock("../../pairing/PairingNotice.tsx", () => ({ PairingNotice: () => null }));

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
const WAIT = { timeout: 60_000 };
const SINCE = "2026-01-15T12:00:05.000Z";
const SAID = /^What your agents do is shown on the watch page, since 15 Jan(,| at) \d\d:\d\d$/u;

/** What the engine's `/health` says of sharing just now; "down" for no answer at all. */
let health: "shared" | "not shared" | "down" = "not shared";

/** Two projects with one person each, both asking, and the city over both. */
async function city() {
  const engine = new FakeCityEngine();
  const { fetch: whole } = appEngine(engine);
  for (const project of ["p", "q"]) {
    const emit = eventLog(project);
    const agentId = `${project}-person`;
    engine.add(project, [
      register(emit, agentId),
      emit("request.opened", { requestId: `${project}1`, kind: "input" }, { agentId }),
    ]);
  }
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(input), location.origin).pathname !== "/health") return whole(input, init);
    if (health === "down") throw new TypeError("synthetic: no answer");
    expect(new Headers(init?.headers).get("X-Taskville-Session")).toBe(SECRET);
    return Response.json({
      status: "ok",
      ...(health === "shared" ? { sharing: { since: SINCE } } : {}),
    });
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
  await expect.element(page.getByRole("button", { name: /^Agents/u }), WAIT).toBeVisible();
  await expect.poll(() => document.querySelector("[data-requests-button]"), WAIT).not.toBeNull();
}

const viewport = { width: window.innerWidth, height: window.innerHeight };
let view: Awaited<ReturnType<typeof render>> | undefined;

afterEach(async () => {
  health = "not shared";
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  selectProject(DEFAULT_PROJECT_ID);
  await page.viewport(viewport.width, viewport.height);
});

const mark = () => page.getByRole("img", { name: "Shared", exact: true });
const shown = () => expect.element(mark(), WAIT).toBeVisible();
const gone = () => expect.poll(() => mark().elements().length, WAIT).toBe(0);

it("says Shared and since when while the engine says so, and at no other time", async () => {
  await page.viewport(1440, 900);
  await city();
  expect(mark().elements()).toEqual([]);
  health = "shared";
  await shown();
  await expect.element(mark()).toHaveTextContent("Shared");
  await expect.element(mark()).toHaveAccessibleDescription(SAID);
  const element = mark().element();
  expect(element.closest("button")).toBeNull();
  expect(element.querySelector("button, a")).toBeNull();
  health = "not shared";
  await gone();
});

it("stays while the engine cannot be asked: it may still be shared", async () => {
  await page.viewport(1440, 900);
  health = "shared";
  await city();
  await shown();
  health = "down";
  await new Promise((done) => setTimeout(done, 12_000));
  await shown();
});

const SIZES = [
  [1440, 900],
  [1280, 800],
  [1190, 705],
  [800, 900],
  [390, 844],
  [320, 568],
  [480, 360],
] as const;

const frames = () => new Promise((done) => setTimeout(done, 800));
const box = (element: Element) => {
  const { x, y, width, height } = element.getBoundingClientRect();
  return [x, y, width, height].map(Math.round) as [number, number, number, number];
};
const bar = () => document.querySelector("[data-whole]") as Element;
/** Every control of the header by what it says, History and Settings among them. */
const controls = () =>
  [...document.querySelectorAll("button, select")]
    .filter((e) => box(e)[1] < bar().getBoundingClientRect().bottom && box(e)[2] > 1)
    .map((e) => ({
      is: `${e.tagName} ${e.getAttribute("aria-label") ?? e.textContent}`,
      box: box(e),
      list: e.tagName === "SELECT",
    }));
const meet = (a: number[], b: number[]): boolean => {
  const [ax = 0, ay = 0, aw = 0, ah = 0] = a;
  const [bx = 0, by = 0, bw = 0, bh = 0] = b;
  return ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah;
};

it("is there at every size, over nothing, and moves no request and no count", async () => {
  await page.viewport(...SIZES[0]);
  await city();
  const without = new Map<string, { controls: ReturnType<typeof controls>; bar: number[] }>();
  for (const [width, height] of SIZES) {
    await page.viewport(width, height);
    await frames();
    without.set(`${width}x${height}`, { controls: controls(), bar: box(bar()) });
  }
  health = "shared";
  await page.viewport(...SIZES[0]);
  await shown();
  const wrong: string[] = [];
  for (const [width, height] of SIZES) {
    await page.viewport(width, height);
    await frames();
    await shown();
    const size = `${width}x${height}`;
    const before = without.get(size) as NonNullable<ReturnType<typeof without.get>>;
    const after = controls();
    const at = box(mark().element());
    if (at[0] < 0 || at[1] < 0 || at[0] + at[2] > width || at[1] + at[3] > height) {
      wrong.push(`${size}: outside the window ${at}`);
    }
    for (const one of after) if (meet(at, one.box)) wrong.push(`${size}: over ${one.is}`);
    if (`${box(bar())}` !== `${before.bar}`) wrong.push(`${size}: the header moved ${box(bar())}`);
    if (after.length !== before.controls.length) wrong.push(`${size}: controls came or went`);
    for (const [index, one] of after.entries()) {
      const was = before.controls[index];
      if (was === undefined) continue;
      // The list of projects gives up some of its width in a narrow window, and no more.
      if (one.list && width < 1190) {
        if (one.box[2] < 44 || one.box[1] !== was.box[1]) wrong.push(`${size}: list ${one.box}`);
      } else if (`${one.box}` !== `${was.box}`) {
        wrong.push(`${size}: ${one.is} moved from ${was.box} to ${one.box}`);
      }
    }
  }
  expect(wrong).toEqual([]);
});
