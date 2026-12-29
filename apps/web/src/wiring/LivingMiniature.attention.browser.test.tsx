import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page } from "vitest/browser";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import { eventLog, isSnapshot } from "../../test/data/fake-city-engine.ts";
import { getSoundscape } from "../audio/index.ts";
import { selectionStore } from "../city/interaction/selection.ts";
import { filterProject } from "../data/project.ts";
import { attentionStore } from "../overlays/header/attentionSync.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import "../styles/tokens.css";
import {
  appEngine,
  asks,
  card,
  fakeNotifications,
  livingPage,
  member,
  mount,
  panelName,
  row,
  rows,
  twins,
  WAIT,
} from "./livingMiniature.fixture.tsx";
import { audio } from "./livingMiniature.mocks.tsx";

// M11.19: sound, the page title, notifications and effects.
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

/**
 * Makes a change that tells the engine by a new stream, such as a filter or History, does
 * `meanwhile` while no stream is open, and waits until the new one is.
 */
async function restreamed(
  harness: ReturnType<typeof appEngine>,
  change: () => unknown,
  meanwhile = () => {},
) {
  const stream = harness.engine.hold((url) => url.includes("view=city"));
  await change();
  await expect.poll(() => stream.held(), WAIT).toBe(1);
  await expect.poll(() => harness.engine.openStreams, WAIT).toBe(0);
  act(meanwhile);
  stream.release();
  await expect.poll(() => harness.engine.openStreams, WAIT).toBe(1);
}
describe("sound, title and notifications", () => {
  afterEach(() => {
    getSettingsStore().set("desktopNotifications", false);
    getSettingsStore().set("privacyMode", false);
    getSettingsStore().set("strictAttribution", false);
    vi.restoreAllMocks();
  });

  /** Sound and notifications on, in a tab the viewer is not looking at. */
  async function listening(harness: ReturnType<typeof appEngine>, count: number) {
    const shown = fakeNotifications();
    getSettingsStore().set("desktopNotifications", true);
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(count);
    await getSoundscape().enable();
    return shown;
  }
  const lost = () =>
    page
      .getByText(/^Engine offline|^Not up to date\. This|^Taskville cannot be reached/)
      .elements();
  /**
   * Drops the city's stream, does `meanwhile` while the page is away, and waits until another
   * stream has listed the projects. What they missed may still be being read.
   */
  async function reconnected(harness: ReturnType<typeof appEngine>, meanwhile = () => {}) {
    await expect.poll(() => harness.engine.openStreams, WAIT).toBe(1);
    const registry = harness.engine.hold((url) => url.includes("view=city"));
    act(() => harness.engine.drop());
    await expect.poll(() => registry.held(), WAIT).toBe(1);
    await expect.poll(lost, WAIT).not.toEqual([]);
    act(meanwhile);
    registry.release();
    // The registry is taken in at once: with nothing missed, every project is live with it.
    await expect.poll(lost, WAIT).toEqual([]);
  }
  const bridged = (
    emit: ReturnType<typeof eventLog>,
    agentId: string,
    sessionId: string,
    requestId: string,
  ) =>
    emit(
      "request.opened",
      { requestId, kind: "permission", toolName: "Bash" },
      { agentId, sessionId, sourceId: BRIDGE_SOURCE_ID },
    );

  // Breaks if a request is told apart by its agent or without its project, or if anything but a
  // new request is taken for one.
  it("makes one chime and one notification for each new request, and none for anything else", async () => {
    const harness = twins();
    const { alpha, beta } = harness.projects;
    const shown = await listening(harness, 2);
    // Open already when the page loaded: neither sound nor notification.
    expect(audio.cues).toEqual([]);
    expect(shown).toHaveLength(0);

    // A second request from an agent that already needs you, then the same IDs in beta.
    act(() => harness.engine.publish(bridged(alpha.emit, "lead", "s1", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(1);
    act(() => harness.engine.publish(bridged(beta.emit, "lead", "s1", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(2);
    expect(audio.cues).toEqual(["chime", "chime"]);
    expect(new Set(shown.map((n) => n.tag)).size).toBe(2);
    expect(shown.map((n) => n.title)).toEqual([
      "Project alpha needs you",
      "Project beta needs you",
    ]);
    // Two requests in each project: every open one is counted (M11.59).
    expect(document.title).toBe("(4) Taskville");

    const nothingNew = () => {
      expect(audio.cues).toEqual(["chime", "chime"]);
      expect(shown).toHaveLength(2);
    };
    // Privacy, the filter, History and back, a card, and a stream that starts over.
    act(() => getSettingsStore().set("privacyMode", true));
    act(() => getSettingsStore().set("privacyMode", false));
    act(() => filterProject("beta"));
    act(() => filterProject(null));
    nothingNew();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.getByRole("button", { name: /^Back to live/ }).click(WAIT);
    await row(/beta lead/).click();
    nothingNew();
    await reconnected(harness);
    expect(document.title).toBe("(4) Taskville");
    nothingNew();

    // In History a new live request still chimes, once.
    await restreamed(harness, () =>
      page.getByRole("button", { name: "History", exact: true }).click(),
    );
    act(() => harness.engine.publish(...asks(beta.emit, "third", "r3")));
    await expect.poll(() => shown.length, WAIT).toBe(3);
    expect(audio.cues).toEqual(["chime", "chime", "chime"]);
    expect(harness.commands).toEqual([]);
  });

  // Breaks if the title, which is all the desktop app reads, keeps a count no longer heard.
  it("says in its title that it is not connected, not an old count, then counts again", async () => {
    const harness = twins();
    await mount(harness);
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
    await reconnected(harness, () => expect(document.title).toBe("Taskville - not connected"));
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");
  });

  // Breaks if the bridge's request is taken for a second one beside the notice it replaces.
  it("makes one of each for one request seen through two paths", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    harness.hold("alpha", "hold", "echo asked-by-both", "s2");
    vi.spyOn(window, "focus").mockImplementation(() => {});
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(member(alpha.emit, "mate", "Mate")));
    await expect.poll(() => rows().length, WAIT).toBe(3);

    const ids = { agentId: "mate", sessionId: "s2" };
    act(() =>
      harness.engine.publish(
        alpha.emit(
          "request.opened",
          { requestId: "notice", kind: "permission", toolName: "Bash" },
          { ...ids, sourceId: "claude-code" },
        ),
      ),
    );
    await expect.poll(() => shown.length, WAIT).toBe(1);
    act(() => harness.engine.publish(bridged(alpha.emit, "mate", "s2", "hold")));
    const mates = () =>
      attentionStore.getState().feed.alpha?.attention.filter((r) => r.agentId === "mate");
    await expect.poll(() => mates()?.map((r) => r.requestId), WAIT).toEqual(["hold"]);
    expect(audio.cues).toEqual(["chime"]);
    expect(shown).toHaveLength(1);
    // The one raised for the notice stays, and opens the request as it is now.
    expect(shown[0]?.closed).toBe(false);
    act(() => shown[0]?.click());
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo asked-by-both");
    expect(harness.commands).toEqual([]);
  });

  // Breaks if the chime or the notification counts a guess that the count and the title leave out.
  it("announces no guess under strict attribution", async () => {
    getSettingsStore().set("strictAttribution", true);
    const harness = twins();
    const { alpha } = harness.projects;
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(member(alpha.emit, "mate", "Mate")));
    await expect.poll(() => rows().length, WAIT).toBe(3);
    act(() =>
      harness.engine.publish(
        alpha.emit(
          "request.opened",
          { requestId: "guess", kind: "permission", toolName: "Bash", heuristic: true },
          { agentId: "mate", sessionId: "s2", sourceId: "claude-code" },
        ),
      ),
    );
    await expect.poll(() => attentionStore.getState().feed.alpha?.attention.length, WAIT).toBe(2);
    expect(audio.cues).toEqual([]);
    expect(shown).toHaveLength(0);
    expect(document.title).toBe("(2) Taskville");
  });

  const closedBy = (
    emit: ReturnType<typeof eventLog>,
    agentId: string,
    requestId: string,
    sessionId?: string,
  ) =>
    emit(
      "request.resolved",
      { requestId, resolution: "answered_elsewhere" },
      { agentId, sourceId: BRIDGE_SOURCE_ID, ...(sessionId === undefined ? {} : { sessionId }) },
    );
  const notice = () => page.getByRole("status").filter({ hasText: "already closed" });

  // Breaks if the click only focuses the window, stays in History, or answers anything.
  it("opens the review card of the request's own project on a click, also from History", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    harness.hold("alpha", "r2", "echo asked-later");
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const shown = await listening(harness, 2);
    act(() =>
      harness.engine.publish(
        member(alpha.emit, "second", "second"),
        bridged(alpha.emit, "second", "s1", "r2"),
      ),
    );
    await expect.poll(() => shown.length, WAIT).toBe(1);
    // A main session is said by its tool, which for a made-up source is just "Session"; never by
    // its recorded name, and never by an ID.
    expect(shown[0]?.body).toBe("Session is waiting for your answer");
    act(() => filterProject("beta"));
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect.element(page.getByRole("slider", { name: "Timeline time" }), WAIT).toBeVisible();

    act(() => shown[0]?.click());
    await expect
      .element(page.getByRole("button", { name: "History", exact: true }), WAIT)
      .toBeVisible();
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo asked-later");
    expect(card()?.querySelector("h2")?.textContent).toContain("second");
    expect(focus).toHaveBeenCalledTimes(1);
    expect(shown[0]?.closed).toBe(true);
    expect(notice().elements()).toEqual([]);
    expect(harness.commands).toEqual([]);
  });

  // Breaks if a closed request is left showing, or a click on it opens some other request unsaid.
  it("closes a notification with its request, and says so if it is clicked after all", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    vi.spyOn(window, "focus").mockImplementation(() => {});
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => document.title, WAIT).toBe("(3) Taskville");
    expect(shown.map((n) => n.closed)).toEqual([false]);

    act(() => harness.engine.publish(closedBy(alpha.emit, "second", "r2")));
    await expect.poll(() => shown[0]?.closed, WAIT).toBe(true);
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");

    act(() => shown[0]?.click());
    await expect.element(notice(), WAIT).toHaveTextContent("That request is already closed.");
    await expect.poll(panelName, WAIT).toBe("second");
    expect(harness.commands).toEqual([]);
    // It goes with what was opened.
    act(() => selectionStore.select(null));
    await expect.poll(() => notice().elements(), WAIT).toEqual([]);
  });

  // A telemetry notice that may mean either of two requests stands alone, and is folded into the
  // held one only when the other, answered in the terminal, has closed. Breaks if its
  // notification then stays with nothing, or opens anything but the held request.
  it("follows a notice that is only later folded into the held request", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    vi.spyOn(window, "focus").mockImplementation(() => {});
    harness.hold("alpha", "bridge:request:one", "echo held-one", "s9");
    const shown = await listening(harness, 2);
    const asker = { agentId: "claude-code:s9", sessionId: "s9" };
    const ofPrompt = <T extends object>(event: T) => ({ ...event, correlationId: "p1" });
    const asked = (
      requestId: string,
      sourceId: string,
      at: number,
      toolName = "Bash",
      command = "echo held-one",
    ) =>
      ofPrompt(
        alpha.emit(
          "request.opened",
          {
            requestId,
            kind: "permission",
            toolName,
            inputPreview: JSON.stringify({ command }),
          },
          { ...asker, sourceId, at },
        ),
      );
    act(() =>
      harness.engine.publish(
        member(alpha.emit, asker.agentId, "asker"),
        asked("bridge:request:one", BRIDGE_SOURCE_ID, 1),
      ),
    );
    await expect.poll(() => shown.length, WAIT).toBe(1);
    act(() =>
      harness.engine.publish(
        asked("unheld", "taskville:bridge-unheld", 2, "Edit", "echo in-terminal"),
      ),
    );
    await expect.poll(() => shown.length, WAIT).toBe(2);
    const late = ofPrompt(
      alpha.emit(
        "request.opened",
        { requestId: "claude-code:request:n1", kind: "permission" },
        { ...asker, sourceId: "claude-code", at: 8 },
      ),
    );
    act(() => harness.engine.publish({ ...late, sourceEventId: "n1:request.opened" }));
    await expect.poll(() => shown.length, WAIT).toBe(3);
    const ids = () =>
      attentionStore.getState().feed.alpha?.attention.flatMap((r) => r.requestId ?? []);
    expect(ids()).toContain("claude-code:request:n1");

    act(() =>
      harness.engine.publish(
        alpha.emit(
          "request.resolved",
          { requestId: "unheld", resolution: "answered_elsewhere", decision: "allow" },
          // Told now, of something that was over before the notice was made.
          { ...asker, sourceId: BRIDGE_SOURCE_ID, at: 9, occurred: 7 },
        ),
      ),
    );
    await expect.poll(ids, WAIT).not.toContain("claude-code:request:n1");
    // The unheld one is over, and the notice is the held request: one is left for it.
    await expect.poll(() => shown.map((n) => n.closed), WAIT).toEqual([false, true, true]);
    act(() => shown[0]?.click());
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo held-one");
    expect(card()?.querySelector("h2")?.textContent).toContain("asker");
    expect(harness.commands).toEqual([]);
    // The request itself closes: what still stands for it goes.
    act(() =>
      harness.engine.publish(
        alpha.emit(
          "request.resolved",
          { requestId: "bridge:request:one", resolution: "answered_elsewhere" },
          { ...asker, sourceId: BRIDGE_SOURCE_ID, at: 10 },
        ),
      ),
    );
    await expect.poll(() => shown.map((n) => n.closed), WAIT).toEqual([true, true, true]);
  });

  // Breaks if a click on a closed request picks another open one of that person for the viewer.
  it("chooses no other request of that person when the one clicked is closed", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    vi.spyOn(window, "focus").mockImplementation(() => {});
    harness.hold("alpha", "r3", "echo still-waiting");
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(1);
    act(() => harness.engine.publish(bridged(alpha.emit, "second", "s1", "r3")));
    await expect.poll(() => shown.length, WAIT).toBe(2);
    act(() => harness.engine.publish(closedBy(alpha.emit, "second", "r2")));
    await expect.poll(() => shown[0]?.closed, WAIT).toBe(true);
    const other = () =>
      document.querySelector<HTMLElement>('[data-testid="agent-label"][data-request="r3"]');

    act(() => shown[0]?.click());
    await expect.element(notice(), WAIT).toHaveTextContent("That request is already closed.");
    await expect.poll(panelName, WAIT).toBe("second");
    expect(card()).toBeNull();
    expect(selectionStore.getRequest()).toBeUndefined();
    // It is still asked, on its own card in the city, and only the viewer chooses it.
    expect(other()).not.toBeNull();
    act(() => other()?.click());
    await expect.poll(() => card()?.textContent, WAIT).toContain("echo still-waiting");
    await expect.poll(() => notice().elements(), WAIT).toEqual([]);
    expect(harness.commands).toEqual([]);
  });

  // Breaks if the line is not in the panel it belongs to, or a screen reader hears it twice.
  it.each([
    ["a short phone", 390, 560],
    ["a phone on its side", 640, 360],
    ["a desk", 1440, 900],
  ])("says a request is closed where it can be seen on %s", async (_name, width, height) => {
    await page.viewport(width, height);
    const harness = twins();
    const { alpha } = harness.projects;
    vi.spyOn(window, "focus").mockImplementation(() => {});
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(1);
    act(() => harness.engine.publish(closedBy(alpha.emit, "second", "r2")));
    await expect.poll(() => shown[0]?.closed, WAIT).toBe(true);
    act(() => shown[0]?.click());
    await expect.poll(panelName, WAIT).toBe("second");

    const spoken = () =>
      [...document.querySelectorAll('[role="status"], [aria-live]')].filter((one) =>
        one.textContent?.includes("already closed"),
      );
    const seen = () =>
      [...document.querySelectorAll<HTMLElement>("p")].filter((one) => {
        if (one.textContent !== "That request is already closed.") return false;
        const at = one.getBoundingClientRect();
        if (at.width < 100 || at.height < 10) return false;
        if (one.closest('[data-testid="agent-panel"]') === null) return false;
        // The pointer passes through bare words, so they are asked for their turn to be hit.
        const before = one.style.pointerEvents;
        one.style.pointerEvents = "auto";
        const top = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
        one.style.pointerEvents = before;
        return top !== null && one.contains(top);
      });
    await expect.poll(() => seen().length, WAIT).toBe(1);
    expect(spoken()).toHaveLength(1);
    // It takes nothing from the way out.
    const close = document.querySelector<HTMLElement>('button[aria-label^="Close"]');
    if (close !== null) {
      const a = close.getBoundingClientRect();
      const b = (seen()[0] as HTMLElement).getBoundingClientRect();
      expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(
        true,
      );
    }
    expect(harness.commands).toEqual([]);
  });

  // Breaks if a project that cannot be read silences, closes or drops the counts of the others.
  it("keeps the other projects' notifications and count while one is offline", async () => {
    const harness = twins();
    const { alpha, beta } = harness.projects;
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(1);
    harness.engine.fail(
      (url) => isSnapshot(url) && url.includes("/alpha/"),
      () => new Response("{}", { status: 503 }),
      1_000,
    );
    act(() => harness.engine.gap("alpha"));
    act(() => harness.engine.publish(...asks(beta.emit, "third", "r3")));
    await expect.poll(() => shown.length, WAIT).toBe(2);
    expect(audio.cues).toEqual(["chime", "chime"]);
    expect(shown.map((n) => n.closed)).toEqual([false, false]);
    await expect.poll(() => document.title, WAIT).toBe("(4) Taskville");
  });

  // Breaks if a notification already on the desktop keeps a name after privacy is turned on.
  it("closes notifications that carry names when privacy is turned on", async () => {
    const harness = twins();
    const { alpha, beta } = harness.projects;
    const shown = await listening(harness, 2);
    act(() => harness.engine.publish(...asks(alpha.emit, "second", "r2")));
    await expect.poll(() => shown.length, WAIT).toBe(1);

    act(() => getSettingsStore().set("privacyMode", true));
    expect(shown.map((n) => n.closed)).toEqual([true]);

    // One raised under privacy says no name, so it stays.
    act(() => harness.engine.publish(...asks(beta.emit, "third", "r3")));
    await expect.poll(() => shown.length, WAIT).toBe(2);
    expect(`${shown[1]?.title} ${shown[1]?.body}`).not.toMatch(/alpha|beta|third|lead/u);
    act(() => getSettingsStore().set("privacyMode", false));
    act(() => getSettingsStore().set("privacyMode", true));
    expect(shown.map((n) => n.closed)).toEqual([true, false]);
    expect(audio.cues).toEqual(["chime", "chime"]);
  });

  // M11.31 (decision #622): a request that opened while the page was away is announced.
  describe("after the page was disconnected", () => {
    type Harness = ReturnType<typeof twins>;
    /** What was notified, as each request's project and ID. */
    const told = (shown: ReturnType<typeof fakeNotifications>) =>
      shown.map((n) => JSON.parse(n.tag) as string[]);
    /** Events no stream tells of: what happens while the page is away. */
    const missed =
      (harness: Harness, ...events: Parameters<Harness["engine"]["append"]>) =>
      () =>
        harness.engine.append(...events);
    /** A live request in alpha, waited for: what was to be told before it has been by then. */
    async function after(
      harness: Harness,
      shown: ReturnType<typeof fakeNotifications>,
      requestId = "now",
    ) {
      const { emit } = harness.projects.alpha;
      act(() => harness.engine.publish(...asks(emit, `asks-${requestId}`, requestId)));
      await expect.poll(() => told(shown), WAIT).toContainEqual(["alpha", requestId]);
    }
    /** Holds what beta is asked of its log, so it alone stays behind. */
    const slowBeta = (harness: Harness) =>
      harness.engine.hold((url) => url.includes("/v1/timelines/live%3Abeta/"));

    // Breaks if what is read to catch up stays silent, or is announced again by the next one.
    it("announces what is still open once, and nothing more after a second reconnect", async () => {
      const harness = twins();
      const { alpha } = harness.projects;
      const shown = await listening(harness, 2);
      await reconnected(harness, missed(harness, ...asks(alpha.emit, "third", "r3")));
      await expect.poll(() => told(shown), WAIT).toEqual([["alpha", "r3"]]);
      expect(audio.cues).toEqual(["chime"]);

      await reconnected(harness);
      await after(harness, shown);
      expect(told(shown)).toEqual([
        ["alpha", "r3"],
        ["alpha", "now"],
      ]);
      expect(audio.cues).toEqual(["chime", "chime"]);
    });

    // Breaks if a half-read project is announced, or a known request counts as new.
    it("says nothing of what closed in the gap, or of what was known before it", async () => {
      const harness = twins();
      const { alpha, beta } = harness.projects;
      const shown = await listening(harness, 2);
      const events = [
        ...asks(alpha.emit, "third", "r3"),
        closedBy(alpha.emit, "third", "r3"),
        closedBy(beta.emit, "lead", "r1", "s1"),
        ...asks(alpha.emit, "fourth", "r4"),
      ];
      await reconnected(harness, missed(harness, ...events));
      await expect.poll(() => told(shown), WAIT).toEqual([["alpha", "r4"]]);
      await after(harness, shown);
      expect(told(shown)).toHaveLength(2);
      expect(audio.cues).toEqual(["chime", "chime"]);
    });

    // Breaks if a first read is announced, also one that had to be asked again.
    it("says nothing of what was open at the first load, also when a read of it failed", async () => {
      const harness = twins();
      harness.engine.fail(
        (url) => url.includes("/projects/beta/snapshot"),
        () => new Response(null, { status: 503 }),
      );
      const shown = await listening(harness, 2);
      await after(harness, shown);
      expect(told(shown)).toEqual([["alpha", "now"]]);
      expect(audio.cues).toEqual(["chime"]);
    });

    it("says nothing of a project the page never read before it was disconnected", async () => {
      const harness = twins();
      const { alpha } = harness.projects;
      const slow = harness.engine.hold((url) => url.includes("/projects/beta/snapshot"));
      const shown = await listening(harness, 1);
      await reconnected(harness, missed(harness, ...asks(alpha.emit, "third", "r3")));
      await expect.poll(() => told(shown), WAIT).toEqual([["alpha", "r3"]]);
      slow.release();
      await expect.poll(() => document.title, WAIT).toBe("(3) Taskville");
      await after(harness, shown);
      expect(told(shown)).toHaveLength(2);
    });

    // Breaks if what is news is measured against whichever snapshot comes first (review 501).
    it("tells a new project read before any of those the first list had", async () => {
      const harness = twins();
      const slow = harness.engine.hold((url) => /\/projects\/(alpha|beta)\/snapshot/.test(url));
      const shown = await listening(harness, 0);
      await expect.poll(() => slow.held(), WAIT).toBe(2);
      // Nothing is read yet, so the page draws no line about its connection to wait for.
      await restreamed(
        harness,
        () => act(() => harness.engine.drop()),
        () => appears(harness, "gamma", "g1"),
      );
      await expect.poll(() => rows().length, WAIT).toBe(1);
      await expect.poll(() => told(shown), WAIT).toEqual([["gamma", "g1"]]);
      expect(audio.cues).toEqual(["chime"]);
      slow.release();
      await expect.poll(() => rows().length, WAIT).toBe(3);
      await after(harness, shown);
      expect(told(shown)).toEqual([
        ["gamma", "g1"],
        ["alpha", "now"],
      ]);
      expect(audio.cues).toEqual(["chime", "chime"]);
    });

    // Breaks if each project that catches up chimes by itself.
    it("chimes once for projects that catch up one after the other, and tells each request", async () => {
      const harness = twins();
      const { alpha, beta } = harness.projects;
      const shown = await listening(harness, 2);
      const slow = slowBeta(harness);
      const events = [...asks(alpha.emit, "third", "r3"), ...asks(beta.emit, "other", "r5")];
      await reconnected(harness, missed(harness, ...events));
      await expect.poll(() => told(shown), WAIT).toEqual([["alpha", "r3"]]);
      expect(audio.cues).toEqual(["chime"]);
      slow.release();
      await expect.poll(() => told(shown), WAIT).toHaveLength(2);
      expect(told(shown)[1]).toEqual(["beta", "r5"]);
      expect(audio.cues).toEqual(["chime"]);
    });

    // Breaks if one project behind holds back the others, or is told before it has caught up.
    it("tells the live projects while one is still behind, and it once it has caught up", async () => {
      const harness = twins();
      const { beta } = harness.projects;
      const shown = await listening(harness, 2);
      const slow = slowBeta(harness);
      await reconnected(harness, missed(harness, ...asks(beta.emit, "other", "r5")));
      await after(harness, shown);
      expect(told(shown)).toEqual([["alpha", "now"]]);
      expect(audio.cues).toEqual(["chime"]);
      slow.release();
      await expect.poll(() => told(shown), WAIT).toHaveLength(2);
      expect(told(shown)[1]).toEqual(["beta", "r5"]);
      expect(audio.cues).toEqual(["chime", "chime"]);
    });

    // Breaks if only a lost stream counts: a heartbeat can show what a live one never told.
    it("tells what a heartbeat shows was missed, each time", async () => {
      const harness = twins();
      const { alpha } = harness.projects;
      const shown = await listening(harness, 2);
      for (const [agent, requestId, count] of [
        ["third", "r3", 1],
        ["fourth", "r4", 2],
      ] as const) {
        harness.engine.append(...asks(alpha.emit, agent, requestId));
        act(() => harness.engine.heartbeat());
        await expect.poll(() => told(shown), WAIT).toHaveLength(count);
        expect(audio.cues).toHaveLength(count);
      }
    });

    // A computer that slept: the stream said nothing while events went by, then ends.
    it.each([
      ["the connection has failed", (harness: Harness) => harness.engine.drop()],
      ["the engine cut it off as too slow", (harness: Harness) => harness.engine.slowConsumer()],
    ])("tells what was missed after a silent stream where %s", async (_, end) => {
      const harness = twins();
      const { alpha } = harness.projects;
      const shown = await listening(harness, 2);
      harness.engine.append(...asks(alpha.emit, "third", "r3"));
      expect(shown).toHaveLength(0);
      act(() => end(harness));
      await expect.poll(() => told(shown), WAIT).toEqual([["alpha", "r3"]]);
      expect(audio.cues).toEqual(["chime"]);
    });

    /** A project's log, started over and shorter than the page had read. */
    const startedOver = (harness: Harness, projectId: string) => {
      const emit = eventLog(projectId);
      const events = asks(emit, "anew", "n1");
      const project = harness.engine.projects.get(projectId);
      if (project) project.log = events;
      return emit;
    };
    /** A project of one request, made while nobody listens. */
    const appears = (harness: Harness, projectId: string, requestId: string) =>
      harness.engine.add(projectId, asks(eventLog(projectId), "anew", requestId));

    // Breaks if another log's requests are taken for ones opened since.
    it("says nothing of a log that was started over", async () => {
      const harness = twins();
      const { alpha } = harness.projects;
      const shown = await listening(harness, 2);
      let beta = eventLog("beta");
      await reconnected(harness, () => {
        beta = startedOver(harness, "beta");
        harness.engine.append(...asks(alpha.emit, "third", "r3"));
      });
      await expect.poll(() => told(shown), WAIT).toEqual([["alpha", "r3"]]);
      await expect.poll(() => rows().length, WAIT).toBe(3);
      await after(harness, shown);
      expect(told(shown)).toHaveLength(2);
      // What the new log says from now on is told.
      act(() => harness.engine.publish(...asks(beta, "later", "r6")));
      await expect.poll(() => told(shown), WAIT).toContainEqual(["beta", "r6"]);
    });

    // Breaks if a project made since the last whole list is read as one always there.
    it("tells what a project holds that was made while the page was away, or since", async () => {
      const harness = twins();
      const shown = await listening(harness, 2);
      await reconnected(harness, () => appears(harness, "gamma", "g1"));
      await expect.poll(() => told(shown), WAIT).toEqual([["gamma", "g1"]]);
      expect(audio.cues).toEqual(["chime"]);
      act(() => harness.engine.create("delta", asks(eventLog("delta"), "anew", "d1")));
      await expect.poll(() => told(shown), WAIT).toContainEqual(["delta", "d1"]);
      expect(audio.cues).toEqual(["chime", "chime"]);
    });

    // Breaks if a new project is believed although another's log was started over.
    it("says nothing of a new project where the page cannot tell the engine is the same", async () => {
      const harness = twins();
      const shown = await listening(harness, 2);
      await reconnected(harness, () => {
        startedOver(harness, "beta");
        appears(harness, "gamma", "g1");
      });
      await expect.poll(() => rows().length, WAIT).toBe(3);
      await after(harness, shown);
      expect(told(shown)).toEqual([["alpha", "now"]]);
      expect(audio.cues).toEqual(["chime"]);
    });

    const teammate = async (harness: Harness) => {
      act(() => harness.engine.publish(member(harness.projects.alpha.emit, "mate", "Mate")));
      await expect.poll(() => rows().length, WAIT).toBe(3);
    };
    /** What the teammate's session asks, as `sourceId` tells it. */
    const mateAsks = (
      harness: Harness,
      requestId: string,
      more: Record<string, unknown> = {},
      sourceId = "claude-code",
    ) =>
      harness.projects.alpha.emit(
        "request.opened",
        { requestId, kind: "permission", ...more },
        { agentId: "mate", sessionId: "s2", sourceId },
      );
    const mates = () =>
      attentionStore.getState().feed.alpha?.attention.filter((r) => r.agentId === "mate");

    // Breaks if only the ID it goes by after the gap is looked for.
    it("says nothing of a known request that comes back merged into another", async () => {
      const harness = twins();
      const { alpha } = harness.projects;
      const shown = await listening(harness, 2);
      await teammate(harness);
      act(() => harness.engine.publish(mateAsks(harness, "notice", { toolName: "Bash" })));
      await expect.poll(() => shown.length, WAIT).toBe(1);
      await reconnected(harness, missed(harness, bridged(alpha.emit, "mate", "s2", "hold")));
      await expect.poll(() => mates()?.map((r) => r.requestId), WAIT).toEqual(["hold"]);
      await after(harness, shown);
      expect(told(shown)).toEqual([
        ["alpha", "notice"],
        ["alpha", "now"],
      ]);
      expect(audio.cues).toEqual(["chime", "chime"]);
    });

    // Breaks if a missed guess is announced, or counts as heard once it is confirmed.
    it("says nothing of a missed guess under strict attribution, until it is confirmed", async () => {
      getSettingsStore().set("strictAttribution", true);
      const harness = twins();
      const shown = await listening(harness, 2);
      await teammate(harness);
      // Without a tool name, so the request that confirms it merges into it.
      await reconnected(harness, missed(harness, mateAsks(harness, "notice", { heuristic: true })));
      await expect.poll(() => mates()?.map((r) => r.requestId), WAIT).toEqual(["notice"]);
      await after(harness, shown);
      expect(told(shown)).toEqual([["alpha", "now"]]);
      expect(audio.cues).toEqual(["chime"]);
      act(() => harness.engine.publish(mateAsks(harness, "hold", {}, BRIDGE_SOURCE_ID)));
      await expect.poll(() => told(shown), WAIT).toContainEqual(["alpha", "hold"]);
      expect(mates()).toMatchObject([{ requestId: "hold", mergedRequestIds: ["notice"] }]);
      expect(audio.cues).toEqual(["chime", "chime"]);
    });

    // Breaks if a reconnect the page asked for is told apart from the others either way.
    it("says nothing known over a filter, History and privacy, and tells what opened in them", async () => {
      const harness = twins();
      const { alpha } = harness.projects;
      const shown = await listening(harness, 2);
      const history = () => page.getByRole("button", { name: "History", exact: true }).click();
      const live = () => page.getByRole("button", { name: /^Back to live/ }).click(WAIT);
      await restreamed(harness, () => act(() => filterProject("beta")));
      await restreamed(harness, history);
      await restreamed(harness, live);
      act(() => getSettingsStore().set("privacyMode", true));
      act(() => getSettingsStore().set("privacyMode", false));
      await restreamed(harness, () => act(() => filterProject(null)));
      expect(shown).toHaveLength(0);
      expect(audio.cues).toEqual([]);

      await restreamed(
        harness,
        () => act(() => filterProject("beta")),
        missed(harness, ...asks(alpha.emit, "third", "r3")),
      );
      await expect.poll(() => told(shown), WAIT).toEqual([["alpha", "r3"]]);
      expect(audio.cues).toEqual(["chime"]);
      await restreamed(harness, history, missed(harness, ...asks(alpha.emit, "fourth", "r4")));
      await expect.poll(() => told(shown), WAIT).toContainEqual(["alpha", "r4"]);
      expect(audio.cues).toEqual(["chime", "chime"]);
    });

    // Breaks if "opened after" is judged by the time a source gave.
    it.each([-3600, 3600])(
      "goes by the engine's order with a source clock %i s off",
      async (off) => {
        const harness = twins();
        const { alpha } = harness.projects;
        const shown = await listening(harness, 2);
        const skewed = (agentId: string, requestId: string, seconds: number) => [
          member(alpha.emit, agentId, agentId),
          alpha.emit(
            "request.opened",
            { requestId, kind: "permission", toolName: "Bash" },
            { agentId, sourceId: BRIDGE_SOURCE_ID, at: 40, occurred: 40 + seconds },
          ),
        ];
        act(() => harness.engine.publish(...skewed("third", "r3", -off)));
        await expect.poll(() => shown.length, WAIT).toBe(1);
        await reconnected(harness, missed(harness, ...skewed("fourth", "r4", off)));
        await expect.poll(() => told(shown), WAIT).toContainEqual(["alpha", "r4"]);
        await reconnected(harness);
        await after(harness, shown);
        expect(told(shown)).toEqual([
          ["alpha", "r3"],
          ["alpha", "r4"],
          ["alpha", "now"],
        ]);
        expect(audio.cues).toEqual(["chime", "chime", "chime"]);
      },
    );
  });
});
describe("effects", () => {
  const played = () =>
    (window as unknown as { __taskvilleCelebrations?: () => { kind: string }[] })
      .__taskvilleCelebrations?.()
      .map((entry) => entry.kind) ?? [];
  const merge = (emit: ReturnType<typeof eventLog>) =>
    emit("git.merge", {
      repo: "synthetic",
      sha: "a".repeat(40),
      parents: ["b".repeat(40), "c".repeat(40)],
    });
  /** Past the city's one-burst-per-two-seconds, so that a second one would show. */
  const rested = () => new Promise((resolve) => setTimeout(resolve, 2_200));

  beforeEach(() => {
    const url = new URL(location.href);
    url.searchParams.set("debug", "celebrations");
    window.history.replaceState(null, "", url);
  });
  afterEach(() => {
    const url = new URL(location.href);
    url.searchParams.delete("debug");
    window.history.replaceState(null, "", url);
  });

  // Breaks if a test run that a filter keeps from the screen is kept from the memory of which
  // runs were red too.
  it("shows recovery by every live test result, also one the filter leaves out", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    harness.engine.add("alpha", [member(alpha, "lead", "alpha lead")]);
    harness.engine.add("beta", [member(beta, "lead", "beta lead")]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await expect.poll(() => "__taskvilleCelebrations" in window, WAIT).toBe(true);
    const chosen = (projectId: string | null) =>
      restreamed(harness, () => act(() => filterProject(projectId)));
    const tested = (failed: number) =>
      act(() =>
        harness.engine.publish(
          alpha("test.result", { passed: 1, failed, skipped: 0 }, { agentId: "lead" }),
        ),
      );

    // Red while another project alone is shown, green while all are.
    await chosen("beta");
    tested(1);
    await rested();
    await chosen(null);
    expect(played()).toEqual([]);
    tested(0);
    await expect.poll(played, WAIT).toEqual(["shimmer"]);

    // Red in sight and green out of it: nothing is shown then, and nothing is owed afterwards.
    await rested();
    tested(1);
    await chosen("beta");
    tested(0);
    await rested();
    await chosen(null);
    tested(0);
    await rested();
    expect(played()).toEqual(["shimmer"]);
  });

  // Breaks if an effect plays for what is read to catch up, twice for one event, or for a
  // project the filter leaves out.
  it("plays one effect for one live event, none on catch-up, and follows the filter", async () => {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    const beta = eventLog("beta");
    harness.engine.add("alpha", [member(alpha, "lead", "alpha lead")]);
    harness.engine.add("beta", [member(beta, "lead", "beta lead")]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(2);
    await expect.poll(() => "__taskvilleCelebrations" in window, WAIT).toBe(true);

    const first = merge(alpha);
    act(() => harness.engine.publish(first));
    await expect.poll(played, WAIT).toEqual(["merge-burst"]);
    await rested();
    act(() => harness.engine.publish(first));
    expect(played()).toEqual(["merge-burst"]);

    // Missed while disconnected: read from the timeline, so not acted out.
    act(() => {
      harness.engine.drop();
      harness.engine.append(merge(alpha), member(alpha, "late", "late"));
    });
    await expect.poll(() => rows().length, WAIT).toBe(3);
    await expect.poll(() => harness.open(), WAIT).toBe(1);
    act(() => filterProject("beta"));
    act(() => harness.engine.publish(merge(alpha)));
    await rested();
    expect(played()).toEqual(["merge-burst"]);
    act(() => harness.engine.publish(merge(beta)));
    await expect.poll(played, WAIT).toEqual(["merge-burst", "merge-burst"]);
    act(() => filterProject(null));
    expect(played()).toEqual(["merge-burst", "merge-burst"]);
  });
});

describe("the sidebar under strict attribution", () => {
  afterEach(() => {
    getSettingsStore().set("strictAttribution", false);
  });
  const strict = (on: boolean) => act(() => getSettingsStore().set("strictAttribution", on));

  /** Somebody whose only open request was attributed to them by a guess. */
  async function guessing() {
    const harness = appEngine();
    const alpha = eventLog("alpha");
    harness.engine.add("alpha", [
      member(alpha, "lead", "alpha lead"),
      alpha(
        "request.opened",
        { requestId: "g1", kind: "permission", toolName: "Bash", heuristic: true },
        { agentId: "lead" },
      ),
    ]);
    await mount(harness);
    await expect.poll(() => rows().length, WAIT).toBe(1);
  }

  // Breaks if the sidebar takes a guessed request that the city, the header and the list set
  // aside, the one it already shows included (review 477).
  it("opens the panel of somebody who only may be asking, and keeps no card of theirs", async () => {
    await guessing();
    await row(/^alpha lead,/).click();
    await expect.poll(card, WAIT).not.toBeNull();
    strict(true);
    await expect.poll(panelName, WAIT).toBe("alpha lead");
    expect(card()).toBeNull();
    // Nor does the panel's own heading or its Live tab call them asking (review 483).
    const panel = () => document.querySelector('[data-testid="agent-panel"]');
    await expect.poll(() => panel()?.textContent, WAIT).not.toMatch(/needs you/i);
    expect(panel()?.querySelector("[data-urgent]")).toBeNull();
    strict(false);
    await expect.poll(card, WAIT).not.toBeNull();
  });

  it("opens the panel at once where strict attribution is on already", async () => {
    getSettingsStore().set("strictAttribution", true);
    await guessing();
    await row(/^alpha lead,/).click();
    await expect.poll(panelName, WAIT).toBe("alpha lead");
    expect(card()).toBeNull();
  });
});

// M11.43: the veil says "this is what was last known" of the live city. A recording is not that.
it("dims the live city while the engine is offline, and no recording", async () => {
  const harness = appEngine();
  harness.engine.add("alpha", [member(eventLog("alpha"), "lead", "lead")]);
  await mount(harness);
  await expect.poll(() => rows().length, WAIT).toBe(1);
  const veiled = () => {
    const under = document.querySelector("canvas")?.parentElement;
    return under ? getComputedStyle(under, "::before").content !== "none" : undefined;
  };
  const offline = () => page.getByText(/^Engine offline/u).elements().length;
  const stream = harness.engine.hold((url) => url.includes("view=city"));
  act(() => harness.engine.drop());
  await expect.poll(veiled, WAIT).toBe(true);
  const told = document.querySelector('[data-trouble] [role="status"]') as Element;
  expect(told.textContent).toBe("Engine offline.");
  let again = 0;
  const watched = new MutationObserver((records) => {
    again += records.length;
  });
  watched.observe(told, { subtree: true, childList: true, characterData: true });
  await page.getByRole("button", { name: "History", exact: true }).click(WAIT);
  await expect.element(page.getByRole("slider", { name: "Timeline time" }), WAIT).toBeVisible();
  await expect.poll(veiled, WAIT).toBe(false);
  expect(offline()).toBe(1);
  // Said once for the outage, and nothing about the recording's age.
  expect(document.querySelector("[data-trouble]")?.textContent).toBe("Engine offline.");
  expect(told.isConnected).toBe(true);
  expect(again).toBe(0);
  watched.disconnect();
  await page.getByRole("button", { name: /^Back to live/u }).click(WAIT);
  stream.release();
  await expect.poll(offline, WAIT).toBe(0);
  expect(veiled()).toBe(false);
});

// The recording's row takes what else stands under a short window's header, never the sentence.
it("keeps the offline sentence over a recording in a short window", async () => {
  const { innerWidth: width, innerHeight: height } = window;
  onTestFinished(() => page.viewport(width, height));
  await page.viewport(480, 360);
  const harness = appEngine();
  harness.engine.add("alpha", [member(eventLog("alpha"), "lead", "lead")]);
  await mount(harness);
  harness.engine.hold((url) => url.includes("view=city"));
  act(() => harness.engine.drop());
  const sentence = () => page.getByText(/^Engine offline\./u).first();
  await expect.element(sentence(), WAIT).toBeVisible();
  await page.getByRole("button", { name: "History", exact: true }).click(WAIT);
  await expect.element(page.getByRole("slider", { name: "Timeline time" }), WAIT).toBeVisible();
  expect(document.querySelector("[data-header-under][data-recorded]")).not.toBeNull();
  await expect.element(sentence()).toBeVisible();
});
