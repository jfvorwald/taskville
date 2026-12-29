import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { mapCoreHook } from "../../../../../packages/adapters/src/claude-code/core/map.ts";
import { mapCodexHook } from "../../../../../packages/adapters/src/codex/map.ts";
import { replay } from "../../../../../packages/domain/src/reducer/index.ts";
import {
  type InputEventWire,
  storedEnvelopeSchemas,
} from "../../../../../packages/protocol/src/index.ts";
import { eventLog } from "../../../test/data/fake-city-engine.ts";
import { createDataStore } from "../../data/store.ts";
import { SessionProvider } from "../../pairing/session.tsx";
import type { DescribedProject } from "../../wiring/agentWords.ts";
import { getSettingsStore } from "../settings/store.ts";
import { HOLD_MS } from "./pace.ts";
import { RecentLine } from "./RecentLine.tsx";
import "../../styles/tokens.css";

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
    await render(paired(<RecentLine surface="browser" store={storeWith(state)} />));
    await expect.poll(line, WAIT).toContain("Session started");
    expect(asked).toHaveBeenCalledOnce();
    expect(String(asked.mock.calls[0]?.[0])).toBe(
      "/v1/timelines/live%3Aalpha/events?from=1&to=2&limit=200",
    );
  });

  const FIRST = "No agents yet. Run taskville demo, or taskville init in a project.";

  it("says what to do first in a city with nobody in it, until the first agent", async () => {
    const asked = vi.fn(async () => Response.json({ events }));
    vi.stubGlobal("fetch", asked);
    const store = storeWith(replay("alpha", []));
    await render(paired(<RecentLine surface="browser" store={store} />));
    await expect.poll(line, WAIT).toBe(FIRST);
    expect(asked).not.toHaveBeenCalled();
    act(() => store.getState().applySnapshotState(state));
    await expect.poll(line, WAIT).toContain("Session started");
    expect(line()).not.toContain("No agents yet");
  });

  it("says that nothing has happened where somebody is there and no change is recorded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ events: [] })),
    );
    await render(paired(<RecentLine surface="browser" store={storeWith(state)} />));
    await expect.poll(line, WAIT).toBe("No recent changes");
  });

  it("names no command to a watch", async () => {
    const store = storeWith(replay("alpha", []));
    await render(paired(<RecentLine surface="watch" store={store} />));
    await expect.poll(line, WAIT).toBe("No recent changes");
  });

  it("is read whole in a small window", async () => {
    await page.viewport(480, 360);
    const store = storeWith(replay("alpha", []));
    await render(paired(<RecentLine surface="browser" store={store} everySize />));
    await expect.poll(line, WAIT).toBe(FIRST);
    const words = document.querySelector<HTMLElement>('[data-testid="recent-what"]') as HTMLElement;
    expect(words.scrollWidth).toBeLessThanOrEqual(words.clientWidth + 1);
  });

  it("says so where the record cannot be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );
    await render(paired(<RecentLine surface="browser" store={storeWith(state)} />));
    await expect.poll(line, WAIT).toBe("Recent activity unavailable");
  });

  it("reads nothing of the live record for a recording", async () => {
    const asked = vi.fn();
    vi.stubGlobal("fetch", asked);
    await render(paired(<RecentLine surface="browser" store={storeWith(state)} replay />));
    await new Promise((done) => setTimeout(done, 100));
    expect(asked).not.toHaveBeenCalled();
    expect(line()).toBeNull();
  });

  it.each([0, 3])(
    "changes when the held sentence is due, not at the tick after, timers %s ms early",
    async (early) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
      });
      // A browser may run a timer a little before the clock it is measured by gets there.
      const later = globalThis.setTimeout;
      const hurried = (run: () => void, ms = 0) => later(run, ms > 100 ? ms - early : ms);
      vi.stubGlobal("setTimeout", hurried);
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
        await render(
          paired(<RecentLine surface="browser" store={createDataStore()} projects={projects} />),
        );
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
        // The hurried timer stands on the faked one: put that back first.
        vi.unstubAllGlobals();
        vi.useRealTimers();
      }
    },
  );

  // A turn that ended while the page heard nothing must still keep two calls apart.
  const acrossTurns = () => {
    const log = eventLog("alpha");
    const who = { agentId: "lead", sessionId: "s1" };
    const edit = (id: string, file: string, at: number) => [
      log(
        "tool_call.started",
        { toolCallId: id, toolName: "Edit", filePaths: [file] },
        { ...who, at },
      ),
      log("tool_call.finished", { toolCallId: id, phase: "succeeded" }, { ...who, at }),
    ];
    const before = [
      log(
        "agent.registered",
        { sourceAgentId: "lead", displayName: "Ada", role: "dev", kind: "session" },
        { ...who, at: -60 },
      ),
      log("session.started", {}, { ...who, at: -60 }),
      ...edit("c1", "src/first.ts", 0),
    ];
    const missed = [log("session.turn_ended", {}, { ...who, at: 1 })];
    const after = edit("c2", "src/second.ts", 2);
    return { before, missed, after, all: [...before, ...missed, ...after] };
  };

  /** Answers a tail read with exactly the events asked for. */
  const serving = (record: readonly (typeof events)[number][]) =>
    vi.fn(async (input: RequestInfo | URL) => {
      const asked = new URL(String(input), location.origin).searchParams;
      const [from, to] = [Number(asked.get("from")), Number(asked.get("to"))];
      return Response.json({
        events: record.filter((e) => e.ingestSequence >= from && e.ingestSequence <= to),
      });
    });

  it("counts nothing across events the page did not receive, and reads them", async () => {
    const { before, missed, after, all } = acrossTurns();
    // The second read is held back: what is said meanwhile must already be right.
    let answer = () => {};
    const held = new Promise<void>((done) => {
      answer = done;
    });
    const read = serving(all);
    let reads = 0;
    const asked = vi.fn(async (input: RequestInfo | URL) => {
      reads += 1;
      if (reads > 1) await held;
      return read(input);
    });
    vi.stubGlobal("fetch", asked);
    const store = storeWith(replay("alpha", before));
    await render(paired(<RecentLine surface="browser" store={store} />));
    await expect.poll(line, WAIT).toContain("first.ts");

    // A snapshot jumps past the end of the turn; what follows comes as events again.
    store.getState().applySnapshotState(replay("alpha", [...before, ...missed]));
    for (const event of after) store.getState().applyEvent(event);
    await expect.poll(line, WAIT).toContain("second.ts");
    expect(line()).not.toContain("2 files");
    await expect.poll(() => reads, WAIT).toBe(2);
    expect(String(asked.mock.calls[1]?.[0])).toContain("from=1&to=");
    answer();
    await new Promise((done) => setTimeout(done, 100));
    expect(line()).not.toContain("2 files");
    expect(line()).toContain("second.ts");
  });

  it("reads the record again when a snapshot jumps past it with nothing after", async () => {
    const { before, missed } = acrossTurns();
    const asked = serving([...before, ...missed]);
    vi.stubGlobal("fetch", asked);
    const store = storeWith(replay("alpha", before));
    await render(paired(<RecentLine surface="browser" store={store} />));
    await expect.poll(line, WAIT).toContain("first.ts");
    store.getState().applySnapshotState(replay("alpha", [...before, ...missed]));
    await expect.poll(line, WAIT).toContain("Turn ended");
    expect(asked).toHaveBeenCalledTimes(2);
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
    await render(
      paired(<RecentLine surface="browser" store={createDataStore()} projects={projects} />),
    );
    await expect.poll(line, WAIT).toContain("Session started");
    expect(line()).toMatch(/Recent activity unavailable for Project \d+$/);
    expect(line()).not.toContain("Secret");
  });

  const told = (shown: readonly (typeof events)[number][]) => {
    const projects = (): readonly DescribedProject[] => [
      {
        projectId: "alpha",
        name: "Kite Fen",
        state: replay("alpha", shown),
        attention: [],
        events: shown,
      },
    ];
    return <RecentLine everySize surface="browser" store={createDataStore()} projects={projects} />;
  };

  /** A log in which each of two agents has registered. */
  const twoAgents = () => {
    const log = eventLog("alpha");
    const who = (agentId: string) => ({ agentId, sessionId: `s-${agentId}` });
    const registered = ["ada", "bel"].map((agentId) =>
      log(
        "agent.registered",
        { sourceAgentId: agentId, displayName: agentId, role: "dev", kind: "session" },
        who(agentId),
      ),
    );
    return { log, who, registered };
  };

  /** A log's events as the engine stores them, numbered without a break. */
  const stored = (wire: readonly InputEventWire[]): (typeof events)[number][] =>
    wire.map(
      (event, i) =>
        storedEnvelopeSchemas[event.type].parse({
          ...event,
          eventId: `00000000-0000-4000-9000-${(i + 1).toString(16).padStart(12, "0")}`,
          receivedAt: event.occurredAt,
          ingestSequence: i + 1,
          evidenceIds: [],
        }) as (typeof events)[number],
    );

  const hook = (tool_name: string, call: string, tool_input: object) => ({
    hook_event_name: "PreToolUse",
    session_id: "s1",
    tool_use_id: call,
    tool_name,
    tool_input,
  });
  const context = (sourceEventId: string) => ({
    projectId: "alpha",
    sourceEventId,
    receivedAt: "2026-01-15T12:00:00.000Z",
    late: false,
  });
  const patch = (file: string) => ({
    command: `*** Begin Patch\n*** Update File: notes/${file}\n*** End Patch`,
  });

  it.each([
    [
      "Claude Code",
      "Reading canopy-index.md",
      (id: string, file: string) =>
        mapCoreHook(hook("Read", id, { file_path: `/synthetic/notes/${file}` }), context(id))
          .events,
    ],
    [
      "Codex",
      "Editing canopy-index.md",
      (id: string, file: string) =>
        mapCodexHook(hook("apply_patch", id, patch(file)), context(id)).events,
    ],
  ])("names the file of a marker's own call, as %s tells it", async (_name, words, told_by) => {
    const [ownStart, ownMarker] = told_by("h1", "canopy-index.md");
    const [otherStart] = told_by("h2", "windward.md");
    // A call made beside this one lands between it and its marker.
    const shown = stored([ownStart, otherStart, ownMarker] as InputEventWire[]);
    await render(paired(told(shown)));
    await expect.poll(line, WAIT).toContain(words);
    expect(line()).not.toContain("windward");
  });

  const wire = (
    sourceId: string,
    sourceEventId: string,
    type: "tool_call.started" | "activity.started",
    payload: object,
  ) =>
    ({
      schemaVersion: 1,
      projectId: "alpha",
      sourceId,
      sourceEventId,
      occurredAt: "2026-01-15T12:00:00.000Z",
      agentId: "lead",
      sessionId: "s1",
      type,
      payload,
      provenance: "live",
      late: false,
    }) as InputEventWire;
  const read = { toolCallId: "c1", toolName: "Read", filePaths: ["/synthetic/notes/old.md"] };
  const guess = { activity: "documenting", heuristic: true };

  it.each([
    [
      "a marker that no hook told with the call",
      wire("cli", "run:1", "tool_call.started", read),
      wire("cli", "run:2", "activity.started", guess),
    ],
    [
      "another source's marker of the same name",
      wire("codex", "h1:tool_call.started", "tool_call.started", read),
      wire("claude-code", "h1:activity.started", "activity.started", guess),
    ],
    [
      "another agent's call of the same name",
      { ...wire("import", "h1:tool_call.started", "tool_call.started", read), agentId: "scout" },
      wire("import", "h1:activity.started", "activity.started", guess),
    ],
    [
      "another session's call of the same name",
      { ...wire("import", "h1:tool_call.started", "tool_call.started", read), sessionId: "s0" },
      wire("import", "h1:activity.started", "activity.started", guess),
    ],
    [
      "a call told after the marker",
      wire("import", "h1:activity.started", "activity.started", guess),
      wire("import", "h1:tool_call.started", "tool_call.started", read),
    ],
  ])("keeps the marker's own words, and its doubt, for %s", async (_name, first, second) => {
    await render(paired(told(stored([first, second] as InputEventWire[]))));
    await expect.poll(line, WAIT).toContain("Possibly documenting");
    expect(line()).not.toContain("old.md");
  });

  const sign = () => document.querySelector('[data-testid="recent-line"] svg');

  it("puts the commit sign beside a commit", async () => {
    const { log, registered } = twoAgents();
    const commit = log("git.commit", {
      repo: "kite-fen",
      sha: "a".repeat(40),
      parents: [],
      subject: "Add the windward panel",
    });
    await render(paired(told([...registered, commit])));
    await expect.poll(line, WAIT).toContain("Add the windward panel");
    expect(sign()).not.toBeNull();
  });

  it("puts no commit sign beside anything else", async () => {
    await render(paired(told(events)));
    await expect.poll(line, WAIT).toContain("Session started");
    expect(sign()).toBeNull();
  });

  // M11.45: what happened is the news; who and when stand as before, in the same color and size.
  it.each([
    [1440, 900],
    [960, 640],
    [390, 844],
  ])("gives what happened the weight, and nothing else, %i x %i", async (width, height) => {
    await page.viewport(width, height);
    const { log, who, registered } = twoAgents();
    const turn = log("session.turn_ended", {}, who("ada"));
    await render(paired(<div style={{ width: "100%" }}>{told([...registered, turn])}</div>));
    await expect.poll(line, WAIT).toContain("Turn ended");
    const root = document.querySelector('[data-testid="recent-line"]') as HTMLElement;
    const what = root.querySelector('[data-testid="recent-what"]') as HTMLElement;
    const age = root.querySelector('[data-testid="recent-age"]') as HTMLElement;
    const news = what.querySelector("b") as HTMLElement;
    expect(news?.textContent).toBe("Turn ended");
    // The line reads as it did: project, who, what, how long ago.
    expect(line()).toMatch(/^Kite Fen · ada · Turn ended · \d+[smh] ago$/u);
    const look = (element: Element) => {
      const { fontWeight, fontSize, color } = getComputedStyle(element);
      return { fontWeight, fontSize, color };
    };
    const plain = look(what);
    expect(plain.fontWeight).toBe("400");
    expect(look(age)).toEqual(plain);
    expect(look(news)).toEqual({ ...plain, fontWeight: "700" });
    // Within its room, on one line.
    expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth + 1);
    expect(root.getBoundingClientRect().right).toBeLessThanOrEqual(width);
    expect(root.getBoundingClientRect().height).toBeLessThan(2 * Number.parseFloat(plain.fontSize));
  });

  it("keeps the age on the smallest window and cuts the sentence before it", async () => {
    await page.viewport(480, 360);
    const { log, registered } = twoAgents();
    const commit = log("git.commit", {
      repo: "kite-fen",
      sha: "a".repeat(40),
      parents: [],
      subject: "Redraw every windward panel of the seasonal kites for the woodland transect",
    });
    // The foot of the smallest window: one line that does not wrap.
    await render(
      paired(
        <div data-testid="foot" style={{ width: 300, overflow: "hidden", whiteSpace: "nowrap" }}>
          {told([...registered, commit])}
        </div>,
      ),
    );
    await expect.poll(line, WAIT).toContain("ago");
    const found = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
    const age = found("recent-age");
    const what = found("recent-what");
    expect(age.textContent).toMatch(/^ · \d+[smh] ago$/);
    expect(age.getBoundingClientRect().right).toBeLessThanOrEqual(
      found("foot").getBoundingClientRect().right,
    );
    expect(age.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(what.scrollWidth).toBeGreaterThan(what.clientWidth);
  });
});
