import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { OneProjectFeeds } from "../../../test/wiring/one-project-feeds.tsx";
import { selectionStore } from "../../city/interaction/selection.ts";
import { initialState } from "../../data/domain.ts";
import { DEFAULT_PROJECT_ID, selectProject } from "../../data/project.ts";
import { dataStore } from "../../data/store.ts";
import { SessionProvider } from "../../pairing/session.tsx";
import { drawer } from "../agent-list/drawer.ts";
import { stopWriting } from "../header/keys.ts";
import { OverlayRoot } from "../index.tsx";

// M4.07, lesson L-127 (a prop default that falls back hides missing wiring): the card works with
// injected props in ActionCard.browser.test.tsx; this mounts the real OverlayRoot and checks the
// pieces are connected. Selecting a needs-you agent must put the action card in the single
// sidebar slot (ahead of the settings panel) and ask the engine for the exact input with the
// paired session; selecting nobody must leave the card out.
//
// The sync loops are parked on requests that never answer (as in OverlayRoot.wiring), and the
// store is seeded after they have started because starting a loop resets the store.

const SINCE = new Date(Date.now() - 30_000).toISOString();

let calls: { url: string; init: RequestInit | undefined }[] = [];

beforeEach(() => {
  calls = [];
  selectProject(DEFAULT_PROJECT_ID);
  selectionStore.select(null);
  vi.stubGlobal("fetch", (input: unknown, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith("/v1/requests/")) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            requestId: "req-1",
            projectId: DEFAULT_PROJECT_ID,
            sessionId: "sess-1",
            toolName: "Bash",
            toolInput: { command: "npm test" },
            cwd: "/work/app",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      );
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  selectProject(DEFAULT_PROJECT_ID);
  selectionStore.select(null);
  dataStore.getState().reset(DEFAULT_PROJECT_ID);
});

const card = () => document.querySelector('[data-testid="action-card"]');

async function mountSeeded() {
  await render(
    <SessionProvider value="test-session">
      <OverlayRoot surface="browser" />
      <OneProjectFeeds />
    </SessionProvider>,
  );
  await vi.waitFor(() =>
    expect(calls.map((c) => c.url)).toContain("/v1/projects/unsorted/snapshot"),
  );
  // The sync loop is parked, so the connection it would report is set here: the card looks
  // nothing up until the store is live (M11.17).
  dataStore.setState({
    connection: "live",
    attention: [
      {
        agentId: "a1",
        level: "needs_you",
        kind: "permission",
        since: SINCE,
        requestId: "req-1",
        heuristic: false,
      },
    ],
    // Whole, as the engine gives it: under the desktop size the list reads it too.
    state: {
      ...initialState(DEFAULT_PROJECT_ID),
      agents: {
        a1: {
          id: "a1",
          displayName: "Ada",
          kind: "session",
          registeredAt: SINCE,
          lastSeenAt: SINCE,
          consecutiveToolFailures: 0,
        },
      },
      requests: {
        "req-1": {
          id: "req-1",
          agentId: "a1",
          sessionId: "sess-1",
          kind: "permission",
          toolName: "Bash",
          answerable: true,
          openedAt: SINCE,
          state: "open",
          late: false,
          mergedRequestIds: [],
        },
      },
    } as never,
  });
}

describe("OverlayRoot wiring: action card", () => {
  it("is left out while no agent is selected", async () => {
    await mountSeeded();
    await new Promise((r) => setTimeout(r, 100));
    expect(card()).toBeNull();
  });

  it("opens in the sidebar when a needs-you agent is selected, and loads its exact input with the paired session", async () => {
    await mountSeeded();
    selectionStore.select("a1");
    await vi.waitFor(() => expect(card()).not.toBeNull());
    expect(card()?.closest('[data-slot="sidebar"]')).not.toBeNull();
    await vi.waitFor(() =>
      expect(calls.some((c) => c.url === "/v1/requests/req-1/input?projectId=unsorted")).toBe(true),
    );
    const call = calls.find((c) => c.url.startsWith("/v1/requests/req-1/input"));
    expect(new Headers(call?.init?.headers).get("X-Taskville-Session")).toBe("test-session");
  });

  // Code review 6: the card and the settings panel share the one sidebar. The panel holds it
  // whenever the card is not up, and gets it back once the selection is cleared.
  it("keeps the settings panel in the sidebar while nothing is selected, and returns it after the card closes", async () => {
    const sidebar = () => document.querySelector('[data-slot="sidebar"]');
    await mountSeeded();
    await vi.waitFor(() => expect(sidebar()?.textContent).toContain("Settings"));
    expect(card()).toBeNull();

    selectionStore.select("a1");
    await vi.waitFor(() => expect(card()).not.toBeNull());
    expect(sidebar()?.textContent).not.toContain("Settings");

    selectionStore.select(null);
    await vi.waitFor(() => expect(card()).toBeNull());
    await vi.waitFor(() => expect(sidebar()?.textContent).toContain("Settings"));
  });

  it("gives the sidebar back when the selection is cleared", async () => {
    await mountSeeded();
    selectionStore.select("a1");
    await vi.waitFor(() => expect(card()).not.toBeNull());
    selectionStore.select(null);
    await vi.waitFor(() => expect(card()).toBeNull());
  });
});

// M11.59 (#790): the card does not move from under a note.
describe("OverlayRoot wiring: a note being written", () => {
  const field = () =>
    document.querySelector<HTMLTextAreaElement>('[data-testid="action-card"] textarea');

  afterEach(() => {
    stopWriting();
    drawer.set(false);
  });

  async function writing() {
    await mountSeeded();
    selectionStore.select("a1");
    await vi.waitFor(() => expect(field()).not.toBeNull());
    // The app's store keeps a note over a reset, from one test to the next too.
    await userEvent.clear(field() as HTMLTextAreaElement);
    await userEvent.click(field() as HTMLTextAreaElement);
    await userEvent.keyboard("wait");
  }

  /** The first request ends and the same agent asks again. */
  function nextRequest() {
    const { state, attention } = dataStore.getState();
    const first = state?.requests["req-1"] as object;
    dataStore.setState({
      attention: attention.map((record) => ({ ...record, requestId: "req-2" })),
      state: {
        ...(state as NonNullable<typeof state>),
        requests: {
          "req-1": { ...first, state: "answered_elsewhere" },
          "req-2": { ...first, id: "req-2" },
        } as never,
      },
    });
  }

  it("stays on its request while the next one arrives, which gets no note of it", async () => {
    await writing();
    nextRequest();
    await vi.waitFor(() => expect(card()?.textContent).toContain("Your note was not sent."));
    expect(field()?.value).toBe("wait");
    selectionStore.select("a1", "req-2");
    await vi.waitFor(() => expect(card()?.getAttribute("data-state")).toBe("open"));
    await vi.waitFor(() => expect(field()?.value ?? "").toBe(""));
    expect(card()?.textContent).not.toContain("not sent.");
  });

  it("stays up when its agent is let go without the viewer doing it", async () => {
    await writing();
    selectionStore.select(null);
    await new Promise((done) => setTimeout(done, 100));
    expect(field()?.value).toBe("wait");
    await userEvent.keyboard("l");
    expect(drawer.getSnapshot()).toBe(false);
    // The viewer's own way out still closes it, and gives the keys back.
    await userEvent.click(document.body);
    selectionStore.select(null);
    await vi.waitFor(() => expect(card()).toBeNull());
    await userEvent.keyboard("l");
    await vi.waitFor(() => expect(drawer.getSnapshot()).toBe(true));
  });
});
