import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { replay } from "../../../../../packages/domain/src/reducer/index.ts";
import { eventLog } from "../../../test/data/fake-city-engine.ts";
import { createDataStore } from "../../data/store.ts";
import { SessionProvider } from "../../pairing/session.tsx";
import type { DescribedProject } from "../../wiring/agentWords.ts";
import { getSettingsStore } from "../settings/store.ts";
import { HOLD_MS } from "./pace.ts";
import { RecentLine } from "./RecentLine.tsx";

// M11.18: the sentence at the foot (design "Recent activity"). An ordinary page reads the latest of
// its project's recorded events once; an empty record and one that cannot be read say so apart.

const WAIT = { timeout: 10_000 };
const emit = eventLog("alpha");
const ids = { agentId: "lead", sessionId: "s1" };
const events = [
  emit(
    "agent.registered",
    { sourceAgentId: "lead", displayName: "Ada", role: "dev", kind: "session" },
    ids,
  ),
  emit("session.started", { title: "Tidy the harbour" }, ids),
];
const state = replay("alpha", events);
const line = () => document.querySelector('[data-testid="recent-line"]')?.textContent ?? null;

function storeWith(held: typeof state) {
  const store = createDataStore();
  store.getState().reset("alpha");
  store.getState().applySnapshotState(held);
  return store;
}

const size = { width: window.innerWidth, height: window.innerHeight };
beforeEach(() => page.viewport(1440, 900));
afterEach(async () => {
  vi.unstubAllGlobals();
  getSettingsStore().set("privacyMode", false);
  await page.viewport(size.width, size.height);
});

const paired = (node: React.ReactNode) => <SessionProvider value="secret">{node}</SessionProvider>;

describe("RecentLine", () => {
  it("shows the latest recorded change right after the page opens", async () => {
    const asked = vi.fn(async (_input: RequestInfo | URL) => Response.json({ events }));
    vi.stubGlobal("fetch", asked);
    await render(paired(<RecentLine store={storeWith(state)} />));
    await expect.poll(line, WAIT).toContain("Session started");
    expect(asked).toHaveBeenCalledOnce();
    expect(String(asked.mock.calls[0]?.[0])).toBe(
      "/v1/timelines/live%3Aalpha/events?from=1&to=2&limit=200",
    );
  });

  it("says that nothing has happened where the record is empty", async () => {
    const asked = vi.fn();
    vi.stubGlobal("fetch", asked);
    await render(paired(<RecentLine store={storeWith(replay("alpha", []))} />));
    await expect.poll(line, WAIT).toBe("No recent changes");
    expect(asked).not.toHaveBeenCalled();
  });

  it("says so where the record cannot be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );
    await render(paired(<RecentLine store={storeWith(state)} />));
    await expect.poll(line, WAIT).toBe("Recent activity unavailable");
  });

  it("reads nothing of the live record for a recording", async () => {
    const asked = vi.fn();
    vi.stubGlobal("fetch", asked);
    await render(paired(<RecentLine store={storeWith(state)} replay />));
    await new Promise((done) => setTimeout(done, 100));
    expect(asked).not.toHaveBeenCalled();
    expect(line()).toBeNull();
  });

  it("changes when the held sentence is due, not at the tick after", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
    });
    try {
      let shown: readonly (typeof events)[number][] = [];
      let tell = () => {};
      const projects = Object.assign(
        (): readonly DescribedProject[] => [
          { projectId: "alpha", state, attention: [], events: shown },
        ],
        {
          subscribe: (listener: () => void) => {
            tell = listener;
            return () => {};
          },
        },
      );
      await render(paired(<RecentLine store={createDataStore()} projects={projects} />));
      const after = async (ms: number, next?: typeof shown) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
          if (next !== undefined) {
            shown = next;
            tell();
          }
        });
      };
      // Painted off the beat of the tick, so that its due time falls between two.
      await after(100, events);
      await after(100, [...events, emit("session.turn_ended", {}, ids)]);
      expect(line()).toContain("Session started");
      // Up to just before it is due, in one step of its own: a step renders as it ends.
      await after(HOLD_MS - 100 - 1);
      expect(line()).toContain("Session started");
      await after(2);
      expect(line()).toContain("Turn ended");
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the project whose record is missing beside another's change", async () => {
    getSettingsStore().set("privacyMode", true);
    const projects = (): readonly DescribedProject[] => [
      { projectId: "alpha", name: "Secret Alpha", state, attention: [], events, recent: "read" },
      {
        projectId: "beta",
        name: "Secret Beta",
        state: replay("beta", []),
        attention: [],
        events: [],
        recent: "unavailable",
      },
    ];
    await render(paired(<RecentLine store={createDataStore()} projects={projects} />));
    await expect.poll(line, WAIT).toContain("Session started");
    expect(line()).toMatch(/Recent activity unavailable for Project \d+$/);
    expect(line()).not.toContain("Secret");
  });
});
