import { act } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { isSnapshot } from "../../test/data/fake-city-engine.ts";
import { projectSelection } from "../data/project.ts";
import "../styles/tokens.css";
import {
  asks,
  BETAS,
  card,
  closeList,
  filterButton,
  listed,
  livingPage,
  mount,
  neighbours,
  openHistory,
  openList,
  recording,
  row,
  rows,
  twins,
  WAIT,
} from "./livingMiniature.fixture.tsx";
import { pairing } from "./livingMiniature.mocks.tsx";

// M11.19: what is open belongs to its own project, also where every ID repeats.
// The engine is scripted; all data is synthetic.
vi.mock(
  "../audio/backend.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).audioBackend,
);
vi.mock("../audio/loops.ts", async () => (await import("./livingMiniature.mocks.tsx")).audioLoops);
vi.mock(
  "../../../engine/src/sources/git/watcher.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).watcher,
);
vi.mock(
  "../pairing/PairingNotice.tsx",
  async () => (await import("./livingMiniature.mocks.tsx")).pairingNotice,
);
vi.mock("../pairing/session.tsx", async (original) =>
  (await import("./livingMiniature.mocks.tsx")).pairingSession(await original()),
);

livingPage();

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

  // Breaks if Live or Files goes on reading, or keeps what it read, of a project that is behind:
  // or if another project's trouble costs this one its view (review 477).
  it.each(["Live", "Files"])(
    "drops what the %s tab read while its project is behind, and reads it again",
    async (name) => {
      const harness = neighbours();
      const file = "/synthetic/beta/kite-notes.ts";
      const edit = { file_path: file, old_string: "OLD", new_string: "NEW" };
      harness.told("lead", "f1", "Edit", file, edit);
      await mount(harness);
      await expect.poll(() => rows().length, WAIT).toBe(5);
      await row(/^beta lead,/).click();
      await tab(name);
      const shown = () =>
        document.querySelector('[data-testid="agent-panel-tab-slot"]')?.textContent ?? "";
      await expect.poll(() => harness.listening(), WAIT).toEqual(["beta"]);
      await expect.poll(shown, WAIT).toContain("kite-notes.ts");

      const feeds = harness.panelFeeds.length;
      const alpha = harness.engine.hold((url) => url.includes("/projects/alpha/snapshot"));
      act(() => harness.engine.gap("alpha"));
      await expect.poll(() => alpha.held(), WAIT).toBe(1);
      expect(harness.panelFeeds).toHaveLength(feeds);
      expect(shown()).toContain("kite-notes.ts");
      alpha.release();

      const beta = harness.engine.hold((url) => url.includes("/projects/beta/snapshot"));
      act(() => harness.engine.gap("beta"));
      // A gap being filled: the connection may be fine, so it is not said to be lost.
      await expect.poll(shown, WAIT).toBe("Not up to date.");
      expect(harness.listening()).toEqual([]);
      await expect
        .element(page.getByRole("tab", { name }))
        .toHaveAttribute("aria-selected", "true");
      beta.release();
      await expect.poll(() => harness.listening(), WAIT).toEqual(["beta"]);
      await expect.poll(shown, WAIT).toContain("kite-notes.ts");
    },
  );

  const partial = () => page.getByRole("img", { name: "Totals are partial" }).elements().length;

  // Breaks if a reconnect the page itself asks for, as on a change of filter, is taken for lost
  // contact: the tab would drop what it read and lose its place, and the header would flash.
  it("keeps an open Live tab, its place and whole totals over a change of filter", async () => {
    const harness = neighbours();
    for (let n = 1; n <= 30; n += 1) {
      const file = `/synthetic/beta/kite-notes-${n}.ts`;
      harness.told("lead", `f${n}`, "Edit", file, {
        file_path: file,
        old_string: "OLD",
        new_string: "NEW",
      });
    }
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await row(/^beta lead,/).click();
    await tab("Live");
    const thread = () => document.querySelector<HTMLElement>('[data-testid="logbook-thread"]');
    const scroller = () => {
      for (let at = thread()?.parentElement; at; at = at.parentElement) {
        const scrolls = /auto|scroll/.test(getComputedStyle(at).overflowY);
        if (scrolls && at.scrollHeight > at.clientHeight + 100) return at;
      }
      return undefined;
    };
    await expect.poll(scroller, WAIT).toBeDefined();
    await expect.poll(() => scroller()?.scrollTop ?? 0, WAIT).toBeGreaterThan(0);
    const before = thread();
    const view = scroller() as HTMLElement;
    view.scrollTop = 40;
    await expect.element(page.getByRole("button", { name: "Jump to latest" })).toBeVisible();

    let flashed = false;
    const watch = new MutationObserver(() => {
      flashed ||= partial() > 0;
    });
    watch.observe(document.body, { childList: true, subtree: true });
    onTestFinished(() => watch.disconnect());
    const feeds = harness.panelFeeds.length;
    const asked = harness.engine.cityUrls.length;
    await filterButton("beta").click(WAIT);
    await expect.poll(() => harness.engine.cityUrls.length, WAIT).toBe(asked + 1);
    await expect.poll(() => harness.engine.openStreams, WAIT).toBeGreaterThan(0);
    // Past the time such a reconnect is given.
    await new Promise((resolve) => setTimeout(resolve, 1500));

    expect(flashed).toBe(false);
    expect(harness.panelFeeds).toHaveLength(feeds);
    expect(thread()).toBe(before);
    expect(view.scrollTop).toBe(40);
  });

  // Breaks if a reconnect that does not come back goes on reading as if it were in touch.
  it("says the engine is offline once such a reconnect has hung for 1 s", async () => {
    const harness = neighbours();
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(5);
    await expect.poll(partial, WAIT).toBe(0);
    const stream = harness.engine.hold((url) => url.includes("view=city"));
    const offline = () => page.getByText(/^Engine offline\./).elements().length;
    await filterButton("beta").click(WAIT);
    await expect.poll(() => stream.held(), WAIT).toBe(1);
    expect(offline()).toBe(0);
    await expect.poll(offline, WAIT).toBe(1);
    expect(partial()).toBe(0);
    stream.release();
    await expect.poll(offline, WAIT).toBe(0);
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
