import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import { SECRET } from "../../test/data/fake-city-engine.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import { SESSION_KEY } from "../pairing/pair.ts";
import "../styles/tokens.css";
import {
  cardsAsking,
  fakeNotifications,
  livingPage,
  mount,
  neighbours,
  openHistory,
  recording,
  WAIT,
} from "./livingMiniature.fixture.tsx";

// M11.19: the page's pairing ends when the engine no longer knows it (review 477). The pairing
// itself is the real one here. The engine is scripted; all data is synthetic.
vi.mock(
  "../audio/backend.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).audioBackend,
);
vi.mock("../audio/loops.ts", async () => (await import("./livingMiniature.mocks.tsx")).audioLoops);
vi.mock(
  "../../../engine/src/sources/git/watcher.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).watcher,
);

livingPage();

const settle = () => new Promise((resolve) => setTimeout(resolve, 500));
const cityStream = (url: string) => url.includes("view=city");
const notPaired = () => page.getByRole("heading", { name: "Not paired" });

afterEach(() => {
  window.localStorage.removeItem(SESSION_KEY);
  window.localStorage.removeItem("taskville.filter");
  getSettingsStore().set("desktopNotifications", false);
  vi.restoreAllMocks();
});

/**
 * Two projects, a stored session the engine still knows, History of alpha chosen, and no live
 * snapshot of alpha: its recording is read all the same.
 */
async function pairedPage() {
  const harness = neighbours();
  harness.engine.fail(
    (url) => url.includes("/projects/alpha/snapshot"),
    () => new Response("{}", { status: 500 }),
    1_000,
  );
  window.localStorage.setItem(SESSION_KEY, SECRET);
  window.localStorage.setItem("taskville.filter", "alpha");
  const fetcher: typeof fetch = (input, init) =>
    new URL(String(input), location.origin).pathname === "/health"
      ? Promise.resolve(new Response("{}"))
      : harness.fetch(input, init);
  const shown = fakeNotifications();
  getSettingsStore().set("desktopNotifications", true);
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  await mount({ fetch: fetcher }, { list: false });
  await expect.poll(() => cardsAsking(true).length, WAIT).toBeGreaterThan(0);
  act(() =>
    harness.engine.publish(
      harness.beta(
        "request.opened",
        { requestId: "r2", kind: "permission", toolName: "Bash" },
        { agentId: "asker", sessionId: "s1", sourceId: BRIDGE_SOURCE_ID },
      ),
    ),
  );
  await expect.poll(() => shown.length, WAIT).toBe(1);
  return { harness, shown };
}

describe("a session the engine no longer knows", () => {
  // Breaks if a recording outlives the pairing it was read with, whatever the stores hold.
  it.each(["is open", "is still loading"])(
    "returns to pairing from a recording that %s",
    async (when) => {
      const { harness, shown } = await pairedPage();
      const events =
        when === "is still loading"
          ? harness.engine.hold((url) => url.includes("live%3Aalpha/events"))
          : undefined;
      await openHistory();
      if (events === undefined) await expect.poll(recording, WAIT).toBe(true);
      else await expect.poll(() => events.held(), WAIT).toBeGreaterThan(0);

      harness.engine.revoked = true;
      act(() => harness.engine.end());
      await expect.element(notPaired(), WAIT).toBeVisible();
      expect(window.localStorage.getItem(SESSION_KEY)).toBeNull();
      events?.release();
      await settle();
      expect(recording()).toBe(false);
      expect(
        document.querySelectorAll('[data-testid="agent-label"], [data-testid="action-card"]'),
      ).toHaveLength(0);
      expect(shown[0]?.closed).toBe(true);
      expect(document.title).toBe("Taskville");
    },
  );

  // Breaks if losing contact is taken for losing the pairing.
  it.each([
    [
      "a network error",
      () => {
        throw new TypeError("network error");
      },
    ],
    ["a 503", () => new Response("{}", { status: 503 })],
  ] as const)("keeps the pairing through %s on the city stream", async (_, answer) => {
    const { harness } = await pairedPage();
    await openHistory();
    await expect.poll(recording, WAIT).toBe(true);
    const streams = () => harness.engine.cityUrls.filter(cityStream).length;
    // History's own stream is up, so what fails next is the reconnect.
    await settle();
    await expect.poll(() => harness.engine.openStreams, WAIT).toBe(1);
    const before = streams();

    harness.engine.fail(cityStream, answer, 2);
    act(() => harness.engine.drop());
    await expect.poll(streams, WAIT).toBeGreaterThan(before + 2);
    await settle();
    expect(window.localStorage.getItem(SESSION_KEY)).toBe(SECRET);
    expect(notPaired().elements()).toEqual([]);
    expect(recording()).toBe(true);
  });
});
