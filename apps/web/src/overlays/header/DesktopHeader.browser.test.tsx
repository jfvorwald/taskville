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
const OFFLINE = "Engine offline. This is what was last known.";
const BEHIND = "Not up to date. This is what was last known.";

/** Two projects with one person each, and the city over both. */
async function city() {
  const engine = new FakeCityEngine();
  for (const project of ["p", "q"]) {
    const emit = eventLog(project);
    engine.add(project, [register(emit, `${project}-person`)]);
  }
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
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
  await vi.waitFor(() => expect(engine.openStreams).toBe(1), WAIT);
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
