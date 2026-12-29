import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { BRIDGE_SOURCE_ID } from "../../../../../packages/domain/src/reducer/attention/index.ts";
import {
  at,
  eventLog,
  FakeCityEngine,
  isSnapshot,
  isStream,
  register,
  SECRET,
  sse,
} from "../../../test/data/fake-city-engine.ts";
import { App } from "../../App.tsx";
import { selectionStore } from "../../city/interaction/selection.ts";
import { DEFAULT_PROJECT_ID, selectProject } from "../../data/project.ts";
import { appEngine } from "../../wiring/livingMiniature.fixture.tsx";
import { forgetNumbers } from "./list.ts";
import styles from "./miniature.module.css";
import "../../styles/tokens.css";

// M11.45: while a project is not live, nobody knows whether its agents still wait, so the wait on
// its cards stops. M11.58 (#789): it stops at what was shown when the loss was noticed, and never
// runs back to the last word of a silent engine. All data is synthetic.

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
const SENTENCE = /Last known (?:(\d+)m )?(\d+)s ago\./u;
const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** How long the requests here have waited when the page opens. */
const ALREADY = 40_000;

/** Two projects, each with somebody who asked forty seconds ago, and the city over both. */
async function city() {
  const engine = new FakeCityEngine();
  const { fetch: whole } = appEngine(engine);
  const opened = Date.now() - ALREADY;
  const seconds = (opened - Date.parse(at(0))) / 1000;
  for (const project of ["p", "q"]) {
    const emit = eventLog(project);
    const agentId = `${project}-person`;
    engine.add(project, [
      register(emit, agentId),
      emit(
        "request.opened",
        { requestId: `${project}-request`, kind: "permission", toolName: "Bash" },
        { agentId, sourceId: BRIDGE_SOURCE_ID, at: seconds },
      ),
    ]);
  }
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.origin);
    if (url.pathname !== "/v1/attention/events" || url.searchParams.has("view")) {
      return whole(input, init);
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
  await vi.waitFor(() => expect(engine.openStreams).toBe(1), WAIT);
  await vi.waitFor(() => {
    expect(card("p")).not.toBeNull();
    expect(card("q")).not.toBeNull();
  }, WAIT);
  return { engine, opened };
}

const card = (project: string) =>
  document.querySelector<HTMLElement>(
    `[data-testid="agent-label"][data-project="${project}"][data-request]`,
  );

const seconds = (text: string): number => {
  const found = /(?:(\d+)m )?(\d+)s/u.exec(text);
  return found === null ? Number.NaN : Number(found[1] ?? 0) * 60 + Number(found[2]);
};

/** The wait a project's request card says, in seconds. */
const waits = (project: string): number =>
  seconds(card(project)?.querySelector(`.${styles.age}`)?.textContent ?? "");

/** How old the header's sentence says the picture is. */
const sentenceAge = (): number => {
  const found = SENTENCE.exec(document.body.textContent ?? "");
  return found === null ? Number.NaN : Number(found[1] ?? 0) * 60 + Number(found[2]);
};

/** The engine is heard, then silent for a while, then gone for as long as `down` says. */
async function lose(engine: FakeCityEngine) {
  const state = { down: true };
  engine.fail(
    (url) => state.down && isStream(url),
    () => new Response("{}", { status: 503 }),
    1_000_000,
  );
  engine.heartbeat();
  // Long enough that the loss and the last contact are clearly two times.
  await later(4_000);
  const shown = waits("p");
  const lost = Date.now();
  engine.drop();
  await vi.waitFor(() => expect(sentenceAge()).not.toBeNaN(), WAIT);
  return { lost, shown, state };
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
  selectionStore.select(null);
  forgetNumbers();
  selectProject(DEFAULT_PROJECT_ID);
  await page.viewport(viewport.width, viewport.height);
});

it.each([
  ["beside the city", 1440, 900],
  ["in the list under it", 390, 844],
])("stops a wait where it was while the engine is offline, %s", async (_n, w, h) => {
  await page.viewport(w, h);
  const { engine, opened } = await city();
  const { lost, shown, state } = await lose(engine);
  const known = Math.floor((lost - opened) / 1000);
  // Not one second of what was shown is taken back.
  expect(waits("p")).toBeGreaterThanOrEqual(shown);
  await vi.waitFor(() => expect(Math.abs(waits("p") - known)).toBeLessThanOrEqual(1), WAIT);
  const stopped = waits("p");
  await later(2_500);
  expect(waits("p")).toBe(stopped);
  expect(waits("q")).toBe(stopped);
  // The name a screen reader is given is what is seen: it says the same number.
  expect(card("p")?.hasAttribute("aria-label")).toBe(false);

  // Back again, and it goes on from the real time.
  state.down = false;
  await vi.waitFor(
    () => expect(waits("p")).toBeGreaterThanOrEqual(Math.floor((Date.now() - opened) / 1000) - 1),
    WAIT,
  );
  const again = waits("p");
  await vi.waitFor(() => expect(waits("p")).toBeGreaterThan(again), WAIT);
});

it("stops a wait in the open request too, at the same number", async () => {
  await page.viewport(1440, 900);
  const { engine } = await city();
  card("p")?.click();
  const inside = () =>
    seconds(document.querySelector('[data-testid="action-card-waited"]')?.textContent ?? "");
  await vi.waitFor(() => expect(inside()).not.toBeNaN(), WAIT);
  await lose(engine);
  await vi.waitFor(() => expect(inside()).toBe(waits("p")), WAIT);
  const stopped = inside();
  await later(2_500);
  expect(inside()).toBe(stopped);
});

it("stops the wait of one project that is behind, and no other", async () => {
  await page.viewport(1440, 900);
  const { engine } = await city();
  engine.fail(
    (url) => isSnapshot(url) && url.includes("/p/"),
    () => new Response("{}", { status: 503 }),
    1_000,
  );
  engine.gap("p");
  // The page has it behind once it says so.
  await expect.element(page.getByText(/^Not up to date\./u), WAIT).toBeVisible();
  await later(1_200);
  const [stopped, other] = [waits("p"), waits("q")];
  await later(2_500);
  expect(waits("p")).toBe(stopped);
  expect(waits("q")).toBeGreaterThan(other);
});

// The review of the branch (job 750): the engine is heard while a recording is shown and no card of
// the live city is, so the time is the city's to keep, not the cards'.
it("stops at the loss when that came while History was shown", async () => {
  await page.viewport(1440, 900);
  const { engine, opened } = await city();
  await page.getByRole("button", { name: "History", exact: true }).click();
  const back = page.getByRole("button", { name: /Back to live/u });
  await expect.element(back, WAIT).toBeVisible();
  await later(5_000);
  const state = { down: true };
  engine.fail(
    (url) => state.down && isStream(url),
    () => new Response("{}", { status: 503 }),
    1_000_000,
  );
  engine.heartbeat();
  await later(4_000);
  const lost = Date.now();
  engine.drop();
  await later(3_000);
  await back.click();
  await vi.waitFor(() => expect(card("p")).not.toBeNull(), WAIT);
  await vi.waitFor(() => expect(sentenceAge()).not.toBeNaN(), WAIT);
  const known = Math.floor((lost - opened) / 1000);
  await vi.waitFor(() => expect(Math.abs(waits("p") - known)).toBeLessThanOrEqual(1), WAIT);
  expect(waits("q")).toBe(waits("p"));
});
