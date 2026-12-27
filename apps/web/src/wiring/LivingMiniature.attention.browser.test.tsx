import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
 * Makes a change that tells the engine by a new stream, such as a filter or History, and waits
 * until it is open: what is told before that is only read, and nothing read is announced.
 */
async function restreamed(harness: ReturnType<typeof appEngine>, change: () => unknown) {
  const stream = harness.engine.hold((url) => url.includes("view=city"));
  await change();
  await expect.poll(() => stream.held(), WAIT).toBe(1);
  await expect.poll(() => harness.engine.openStreams, WAIT).toBe(0);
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
  const lost = () => page.getByText(/^Connection lost|^Taskville cannot be reached/).elements();
  /**
   * Drops the city's stream and waits until another is live, with every project. What is told
   * before its registry is in would be read while catching up, and nothing read so is announced.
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
    expect(document.title).toBe("(2) Taskville");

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
    expect(document.title).toBe("(2) Taskville");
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

  // Pins what is done today; whether it should change is the owner's to decide.
  it("shows and counts what opened while the stream was away, without chime or notification", async () => {
    const harness = twins();
    const { alpha } = harness.projects;
    const shown = await listening(harness, 2);
    await expect.poll(() => document.title, WAIT).toBe("(2) Taskville");

    await reconnected(harness, () => harness.engine.publish(...asks(alpha.emit, "third", "r3")));
    const itsCard = () => document.querySelector('[data-testid="agent-label"][data-request="r3"]');
    await expect.poll(itsCard, WAIT).not.toBeNull();
    await expect.poll(() => document.title, WAIT).toBe("(3) Taskville");
    expect(audio.cues).toEqual([]);
    expect(shown).toHaveLength(0);
    // The page is listening: what is heard live is announced.
    act(() => harness.engine.publish(...asks(alpha.emit, "fourth", "r4")));
    await expect.poll(() => shown.length, WAIT).toBe(1);
    expect(audio.cues).toEqual(["chime"]);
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
