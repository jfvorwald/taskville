import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { BRIDGE_SOURCE_ID } from "../../../../../packages/domain/src/reducer/attention/index.ts";
import {
  at,
  eventLog,
  FakeCityEngine,
  register,
  SECRET,
  sse,
} from "../../../test/data/fake-city-engine.ts";
import { App } from "../../App.tsx";
import { selectionStore } from "../../city/interaction/selection.ts";
import { DEFAULT_PROJECT_ID, selectProject } from "../../data/project.ts";
import { THEMES, themeController } from "../../themes/core/index.ts";
import { appEngine } from "../../wiring/livingMiniature.fixture.tsx";
import { forgetNumbers } from "./list.ts";
import "../../styles/tokens.css";

// M11.58 (#789): a request says truly whether it still waits, and where it can be answered. All
// data is synthetic.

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

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
const WAIT = { timeout: 60_000 };
const SENTENCE = "While History is open, requests are answered in the terminal.";

/** One agent who asked forty seconds ago, and the city over them. */
async function city(then: "nothing" | "yes" | "possibly" = "nothing") {
  const engine = new FakeCityEngine();
  const { fetch: whole } = appEngine(engine);
  const seconds = (Date.now() - 40_000 - Date.parse(at(0))) / 1000;
  const emit = eventLog("p");
  const who = { agentId: "p-person", sessionId: "p-session" };
  const events = [
    register(emit, who.agentId),
    emit(
      "request.opened",
      { requestId: "p-request", kind: "permission", toolName: "Bash" },
      { ...who, sourceId: BRIDGE_SOURCE_ID, at: seconds },
    ),
  ];
  if (then !== "nothing") {
    const sourceId = then === "yes" ? BRIDGE_SOURCE_ID : "taskville:engine";
    const expiry = { requestId: "p-request", stillWaits: then };
    events.push(emit("request.expired", expiry, { ...who, sourceId, at: seconds + 30 }));
  }
  engine.add("p", events);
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
  await vi.waitFor(() => expect(card()).not.toBeNull(), WAIT);
  return { engine };
}

const card = () => document.querySelector<HTMLElement>('[data-testid="agent-label"][data-request]');
const opened = () => document.querySelector<HTMLElement>('[data-testid="action-card"]');

async function open() {
  card()?.click();
  await vi.waitFor(() => expect(opened()).not.toBeNull(), WAIT);
}

const viewport = { width: window.innerWidth, height: window.innerHeight };
const theme = themeController.theme().id;
let view: Awaited<ReturnType<typeof render>> | undefined;

afterEach(async () => {
  await view?.unmount();
  view = undefined;
  document.getElementById("root")?.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  themeController.setTheme(theme);
  selectionStore.select(null);
  forgetNumbers();
  selectProject(DEFAULT_PROJECT_ID);
  await page.viewport(viewport.width, viewport.height);
});

it("offers no answer for a request whose hold has ended", async () => {
  await page.viewport(1440, 900);
  await city("yes");
  await vi.waitFor(() => expect(card()?.textContent).toContain("Open session"), WAIT);
  expect(card()?.textContent).not.toContain("Review here");
  expect(card()?.textContent).not.toContain("Possibly");
  await open();
  await vi.waitFor(() => expect(opened()?.textContent).toContain("The hold ended."), WAIT);
  expect(opened()?.getAttribute("data-variant")).toBe("open-only");
  expect(opened()?.textContent).toContain("Needs you for");
});

it("says a request kept over a restart possibly needs you, and why", async () => {
  await page.viewport(1440, 900);
  await city("possibly");
  await vi.waitFor(() => expect(card()?.textContent).toContain("Possibly needs you"), WAIT);
  expect(card()?.textContent).not.toContain("Review here");
  await open();
  await vi.waitFor(() => expect(opened()?.textContent).toContain("Possibly needs you for"), WAIT);
  expect(opened()?.textContent).toContain(
    "Possibly needs you: Taskville restarted and cannot tell whether this was answered.",
  );
  expect(opened()?.textContent).not.toContain("guessed which agent");
  expect(opened()?.getAttribute("data-variant")).toBe("open-only");
  // The wait is from the first asking, not from the restart.
  expect(opened()?.textContent).toMatch(/Possibly needs you for (4\d|5\d)s/u);
});

const inside = (element: Element) => {
  const box = element.getBoundingClientRect();
  return (
    box.height > 0 &&
    box.top >= 0 &&
    box.left >= 0 &&
    box.bottom <= window.innerHeight &&
    box.right <= window.innerWidth
  );
};
/** Whether nothing that scrolls hides any of it. */
const shown = (element: Element) => {
  const box = element.getBoundingClientRect();
  const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return inside(element) && top !== null && (element === top || element.contains(top));
};

it.each([
  [1440, 900],
  [390, 844],
  [480, 360],
])("says in History where requests are answered, at %i x %i", async (width, height) => {
  await page.viewport(width, height);
  await city();
  expect(document.body.textContent).not.toContain(SENTENCE);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect.element(page.getByText(SENTENCE), WAIT).toBeVisible();
  expect(THEMES).toHaveLength(4);
  for (const { id } of THEMES) {
    themeController.setTheme(id);
    await vi.waitFor(() => {
      const said = page.getByText(SENTENCE).element();
      expect(shown(said), id).toBe(true);
      // The timeline stays where it can be used.
      expect(shown(page.getByLabelText("Timeline time").element()), id).toBe(true);
    }, WAIT);
    await page.screenshot({
      path: `../../../../../test-results/m1158/pics/history-${width}x${height}-${id}.png`,
    });
  }
  await page.getByRole("button", { name: /Back to live/u }).click();
  await vi.waitFor(() => expect(document.body.textContent).not.toContain(SENTENCE), WAIT);
});
