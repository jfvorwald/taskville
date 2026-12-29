import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { render } from "vitest-browser-react";
import { type Agent, initialState, type ProjectState } from "../../data/domain.ts";
import { localTime } from "../../data/identity.ts";
import { identityIn, identityOnPage } from "../../data/naming.ts";
import { DEFAULT_PROJECT_ID, selectProject } from "../../data/project.ts";
import { getSettingsStore } from "../settings/store.ts";
import type { AttentionFeed } from "./attention.ts";
import {
  type NotificationTarget,
  useAttentionTabTitle,
  useDesktopNotifications,
} from "./attentionEffects.ts";
import { type AttentionStore, createAttentionStore, startAttentionSync } from "./attentionSync.ts";

// M4.01: the two effects that reach outside the page. The tab title shows how many agents need
// you in every project; a desktop notification is raised for a new needs-you in another project,
// but only when the viewer opted in and the browser granted permission.

const T = "2026-10-30T11:00:00.000Z";
const record = (agentId: string, requestId: string) => ({
  agentId,
  level: "needs_you" as const,
  kind: "permission" as const,
  since: T,
  requestId,
  heuristic: false,
});
const project = (projectId: string, name: string, ...agents: string[]) => ({
  projectId,
  name,
  attention: agents.map((a) => record(a, `req-${projectId}-${a}`)),
});
const feedOf = (...projects: ReturnType<typeof project>[]): AttentionFeed =>
  Object.fromEntries(projects.map((p) => [p.projectId, p]));

/** What the app's stores hold of each project, for the words of a notification. */
const states = new Map<string, ProjectState>();
/** A project whose agents are these, by ID and name. */
const holding = (
  projectId: string,
  agents: Record<string, string | undefined>,
  kind: Agent["kind"] = "teammate",
  sourceId = "claude-code",
) =>
  states.set(projectId, {
    ...initialState(projectId),
    agents: Object.fromEntries(
      Object.entries(agents).map(([id, displayName]) => [
        id,
        {
          id,
          sourceId,
          sourceAgentId: id,
          ...(displayName === undefined ? {} : { displayName }),
          kind,
          registered: true,
          connection: "connected",
          firstSeenAt: T,
          lastSeenAt: T,
          toolCallCount: 0,
          consecutiveToolFailures: 0,
        },
      ]),
    ),
  } as ProjectState);
const ABOUT = { stateOf: (id: string) => states.get(id) ?? null, surface: "browser" as const };

function Effects({ store }: { store: AttentionStore }) {
  useAttentionTabTitle(store);
  useDesktopNotifications(store, undefined, ABOUT);
  return null;
}

describe("tab title", () => {
  let store: AttentionStore;
  beforeEach(() => {
    store = createAttentionStore();
  });
  afterEach(() => {
    document.title = "";
  });

  it("shows (N) Taskville from the needs-you count across projects, and Taskville at zero", async () => {
    await render(<Effects store={store} />);
    expect(document.title).toBe("Taskville");

    store.setState({
      feed: feedOf(project("unsorted", "Unsorted", "a"), project("beta", "Beta", "b", "c")),
      ready: true,
    });
    await vi.waitFor(() => expect(document.title).toBe("(3) Taskville"));

    store.setState({ feed: feedOf(project("beta", "Beta", "b")) });
    await vi.waitFor(() => expect(document.title).toBe("(1) Taskville"));

    store.setState({ feed: feedOf() });
    await vi.waitFor(() => expect(document.title).toBe("Taskville"));
  });
});

describe("tab title without the engine", () => {
  it("shows no count while the engine is lost, and the count again after", async () => {
    const store = createAttentionStore();
    await render(<Effects store={store} />);
    store.setState({ feed: feedOf(project("beta", "Beta", "b", "c")), ready: true });
    await vi.waitFor(() => expect(document.title).toBe("(2) Taskville"));
    store.setState({ lost: true });
    await vi.waitFor(() => expect(document.title).toBe("Taskville - not connected"));
    store.setState({ lost: false });
    await vi.waitFor(() => expect(document.title).toBe("(2) Taskville"));
    document.title = "";
  });
});

describe("tab title on unmount", () => {
  afterEach(() => {
    document.title = "";
  });

  it("goes back to plain Taskville when the effect unmounts, instead of keeping the last count (S4)", async () => {
    const store = createAttentionStore();
    const screen = await render(<Effects store={store} />);
    store.setState({ feed: feedOf(project("beta", "Beta", "b", "c")), ready: true });
    await vi.waitFor(() => expect(document.title).toBe("(2) Taskville"));

    await screen.unmount();
    expect(document.title).toBe("Taskville");
  });
});

describe("desktop notifications", () => {
  const calls: { title: string; options: NotificationOptions | undefined }[] = [];
  let store: AttentionStore;

  function stubNotification(permission: NotificationPermission) {
    class FakeNotification {
      static permission = permission;
      onclick: (() => void) | null = null;
      constructor(title: string, options?: NotificationOptions) {
        calls.push({ title, options });
      }
      close() {}
    }
    vi.stubGlobal("Notification", FakeNotification);
  }

  beforeEach(() => {
    calls.length = 0;
    store = createAttentionStore();
    selectProject(DEFAULT_PROJECT_ID);
    getSettingsStore().set("desktopNotifications", false);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    getSettingsStore().set("desktopNotifications", false);
  });

  it("names nobody by what was recorded while privacy is on (M11.19)", async () => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    getSettingsStore().set("privacyMode", true);
    try {
      await render(<Effects store={store} />);
      store.setState({ feed: feedOf(), ready: true });
      store.setState({ feed: feedOf(project("MKPROJ", "MKPROJECTNAME", "MKAGENT")) });
      await vi.waitFor(() => expect(calls).toHaveLength(1));
      const said = `${calls[0]?.title} ${calls[0]?.options?.body}`;
      expect(said).not.toContain("MK");
      expect(calls[0]?.title).toMatch(/^Project \d+ needs you$/u);
      expect(calls[0]?.options?.body).toBe("An agent is waiting for your answer");
    } finally {
      getSettingsStore().set("privacyMode", false);
    }
  });

  it("raises one notification for a new needs-you in another project when opted in and granted", async () => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    await render(<Effects store={store} />);

    // The first snapshot is what was already waiting: nothing to announce.
    store.setState({ feed: feedOf(project("gamma", "Gamma", "g")), ready: true });
    expect(calls).toHaveLength(0);

    store.setState({ feed: feedOf(project("gamma", "Gamma", "g"), project("beta", "Beta", "b")) });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.title).toContain("Beta");
    expect(calls[0]?.options?.tag).toBe(JSON.stringify(["beta", "req-beta-b"]));

    // The same request arriving again (a new frame, same record) is not announced twice.
    store.setState({ feed: feedOf(project("gamma", "Gamma", "g"), project("beta", "Beta", "b")) });
    expect(calls).toHaveLength(1);
  });

  it("never raises a notification while the setting is off, which is the default", async () => {
    stubNotification("granted");
    expect(getSettingsStore().getSnapshot().desktopNotifications).toBe(false);
    await render(<Effects store={store} />);
    store.setState({ feed: feedOf(), ready: true });
    store.setState({ feed: feedOf(project("beta", "Beta", "b")) });
    expect(calls).toHaveLength(0);
  });

  it("never raises a notification without the browser's permission", async () => {
    stubNotification("denied");
    getSettingsStore().set("desktopNotifications", true);
    await render(<Effects store={store} />);
    store.setState({ feed: feedOf(), ready: true });
    store.setState({ feed: feedOf(project("beta", "Beta", "b")) });
    expect(calls).toHaveLength(0);
  });

  // Breaks if a notification says anything a source wrote but the display name: a folder or a
  // title may tell namesakes apart on the paired page, and never outside it.
  it("says a teammate by the given name, and which namesake by start time or short sign (M11.19)", async () => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    const later = "2026-10-30T11:05:00.000Z";
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    holding("twins", {
      "agent-7": "Ada",
      "agent-8": "Ada",
      "agent-20": "Bob",
      "agent-21": "Bob",
      "agent-9": undefined,
      "agent-30": "Solo",
    });
    // Every other field a source wrote carries a marker.
    const started = (agentId: string, startedAt: string, n: number) => {
      const id = `s-${agentId}`;
      const at = { id, agentId, sourceId: "test", startedAt, startSeq: n };
      const words = {
        title: `MKTITLE${n}`,
        promptLine: `MKPROMPT${n}`,
        workingDirectory: `/MKHOME/MKFOLDER${n}`,
      };
      const call = {
        id: `c-${agentId}`,
        agentId,
        sessionId: id,
        toolName: "Bash",
        phase: "running",
        startSeq: n,
        startedAt,
        filePaths: [`/MKHOME/MKPATH${n}.ts`],
        summary: { text: `MKCOMMAND${n}` },
      };
      const held = states.get("twins") as ProjectState;
      states.set("twins", {
        ...held,
        sessions: { ...held.sessions, [id]: { ...at, ...words } },
        activity: { ...held.activity, [agentId]: { sessionId: id, activity: "working" } },
        toolCalls: { ...held.toolCalls, [call.id]: call },
      } as unknown as ProjectState);
    };
    // Ada's two started apart; Bob's two at the same moment; the unnamed one is alone.
    started("agent-7", T, 1);
    started("agent-8", later, 2);
    started("agent-20", T, 3);
    started("agent-21", T, 4);
    started("agent-9", T, 5);
    started("agent-30", T, 6);
    await render(<Effects store={store} />);
    store.setState({ feed: feedOf(), ready: true });
    const ids = ["agent-7", "agent-8", "agent-20", "agent-21", "agent-9", "agent-30", "nobody-10"];
    store.setState({
      feed: feedOf({
        projectId: "twins",
        name: "Twins",
        attention: ids.map((id) => record(id, `r-${id}`)),
      }),
    });
    expect(calls).toHaveLength(ids.length);
    const who = calls.map((c) =>
      (c.options?.body ?? "").replace(" is waiting for your answer", ""),
    );
    expect(who[0]).toBe(`Ada ${localTime(T, zone)}`);
    expect(who[1]).toBe(`Ada ${localTime(later, zone)}`);
    expect(who[2]).toMatch(/^Bob #[0-9a-z]{3,}$/u);
    expect(who[3]).toMatch(/^Bob #[0-9a-z]{3,}$/u);
    expect(who[2]).not.toBe(who[3]);
    expect(who.slice(4)).toEqual(["Unknown", "Solo", "Unknown"]);
    expect(calls.map((c) => `${c.title} ${c.options?.body}`).join(" ")).not.toMatch(
      /MK|agent-|nobody-/u,
    );
  });

  /** Says of each agent ID of `states.get(projectId)` that it asks, and returns who was said. */
  async function announced(projectId: string, ids: readonly string[], heuristic = false) {
    await render(<Effects store={store} />);
    store.setState({ feed: feedOf(), ready: true });
    store.setState({
      feed: feedOf({
        projectId,
        name: "Kite Fen",
        attention: ids.map((id) => ({ ...record(id, `r-${id}`), heuristic })),
      }),
    });
    return calls.map((c) => (c.options?.body ?? "").replace(" is waiting for your answer", ""));
  }
  const session = (agentId: string, startedAt: string) => ({
    id: `s-${agentId}`,
    agentId,
    sourceId: "claude-code",
    startedAt,
    startSeq: 1,
    workingDirectory: `/MKHOME/MKFOLDER-${agentId}`,
  });
  /** Gives each of these a session, so that start times and folders can tell them apart. */
  const startedAt = (projectId: string, at: Record<string, string>) => {
    const held = states.get(projectId) as ProjectState;
    states.set(projectId, {
      ...held,
      sessions: Object.fromEntries(
        Object.entries(at).map(([id, when]) => [`s-${id}`, session(id, when)]),
      ),
      activity: Object.fromEntries(
        Object.keys(at).map((id) => [id, { sessionId: `s-${id}`, activity: "working" }]),
      ),
    } as unknown as ProjectState);
  };

  // Breaks if a main session's recorded name, which is the computer account's and the same for
  // every session, leaves the page.
  it("says a main session by its tool and the sign its card shows, never by its recorded name", async () => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    const later = "2026-10-30T11:05:00.000Z";
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    holding("kites", { m1: "MKUSER", m2: "MKUSER", m3: "MKUSER", m4: "MKUSER" }, "session");
    startedAt("kites", {
      m1: T,
      m2: later,
      m3: "2026-10-30T11:09:00.000Z",
      m4: "2026-10-30T11:09:00.000Z",
    });
    const who = await announced("kites", ["m1", "m2", "m3", "m4"]);
    expect(who[0]).toBe(`Claude Code ${localTime(T, zone)}`);
    expect(who[1]).toBe(`Claude Code ${localTime(later, zone)}`);
    expect(who[2]).toMatch(/^Claude Code #[0-9a-z]{3,}$/u);
    expect(who[3]).toMatch(/^Claude Code #[0-9a-z]{3,}$/u);
    expect(who[2]).not.toBe(who[3]);
    expect(calls.map((c) => `${c.title} ${c.options?.body}`).join(" ")).not.toContain("MK");
  });

  // Breaks if what a source wrote is taken for a generated sign because it reads like one
  // (review 483): a folder or a title may begin with "#" too.
  it.each([
    ["a folder", "hash-folder", { workingDirectory: "/work/#client", startedAt: T }],
    ["a title", "hash-title", { title: "#client" }],
  ] as const)("never says %s that reads like a sign", async (_, projectId, words) => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    holding(projectId, { m1: "MKHASH", m2: "MKHASH" }, "session");
    const held = states.get(projectId) as ProjectState;
    const sessionOf = (agentId: string, more: object) => ({
      id: `s-${agentId}`,
      agentId,
      sourceId: "claude-code",
      startSeq: 1,
      ...more,
    });
    states.set(projectId, {
      ...held,
      sessions: {
        "s-m1": sessionOf("m1", words),
        "s-m2": sessionOf("m2", "startedAt" in words ? { startedAt: T } : {}),
      },
      activity: {
        m1: { sessionId: "s-m1", activity: "working" },
        m2: { sessionId: "s-m2", activity: "working" },
      },
    } as unknown as ProjectState);
    // The card may tell the two apart by it, on the paired page.
    identityIn(states.get(projectId) as ProjectState, "m1");
    expect(identityOnPage(projectId, "m1")?.suffix).toContain("#client");
    const [who] = await announced(projectId, ["m1"]);
    expect(who).toMatch(/^Claude Code #[0-9a-z]{3,}$/u);
    expect(who).not.toContain("client");
  });

  it("says the sign the card was given, also where start times could tell them apart now", async () => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    holding("signed", { m1: "MKSIGNED", m2: "MKSIGNED" }, "session");
    // The cards asked first, with nothing yet to tell the two apart but a sign.
    identityIn(states.get("signed") as ProjectState, "m1");
    const sign = identityOnPage("signed", "m1")?.suffix;
    expect(sign).toMatch(/^#/u);
    startedAt("signed", { m1: T, m2: "2026-10-30T11:05:00.000Z" });
    expect(await announced("signed", ["m1"])).toEqual([`Claude Code ${sign}`]);
  });

  it.each([
    ["codex", "lead", "Codex"],
    ["claude-code", "unknown", "Claude Code"],
    ["elsewhere", "session", "Session"],
  ] as const)(
    "says a lone main session of %s (%s) by its tool alone",
    async (source, kind, tool) => {
      stubNotification("granted");
      getSettingsStore().set("desktopNotifications", true);
      holding(`lone-${source}`, { m1: `MKLONE ${source}` }, kind, source);
      expect(await announced(`lone-${source}`, ["m1"])).toEqual([tool]);
    },
  );

  it("keeps a helper's given name", async () => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    holding("helped", { h1: "Scout" }, "subagent");
    expect(await announced("helped", ["h1"])).toEqual(["Scout"]);
  });

  // Breaks if a request whose agent was guessed is told as a fact (review 477).
  it.each([false, true])(
    "says a guess as a guess, as its card does, and nothing under strict attribution (privacy %s)",
    async (privacy) => {
      stubNotification("granted");
      getSettingsStore().set("desktopNotifications", true);
      getSettingsStore().set("privacyMode", privacy);
      onTestFinished(() => {
        getSettingsStore().set("privacyMode", false);
        getSettingsStore().set("strictAttribution", false);
      });
      const projectId = `guess-${privacy}`;
      holding(projectId, { g1: "Reviewer", g2: "Reviewer two" });
      await announced(projectId, ["g1"], true);
      const who = privacy ? `Session ${identityOnPage(projectId, "g1")?.number}` : "Reviewer";
      expect(calls[0]?.title).not.toContain("needs you");
      expect(calls[0]?.options?.body).toBe(`Possibly needs you · ${who}`);

      getSettingsStore().set("strictAttribution", true);
      store.setState({
        feed: feedOf({
          projectId,
          name: "Kite Fen",
          attention: [{ ...record("g2", "r-g2"), heuristic: true }],
        }),
      });
      expect(calls).toHaveLength(1);
    },
  );

  // Breaks if an agent whose first live event asks has no number yet, or gets another than its
  // card's.
  it("numbers whoever no card has named yet, under privacy, as the card will", async () => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    getSettingsStore().set("privacyMode", true);
    onTestFinished(() => getSettingsStore().set("privacyMode", false));
    holding("fresh", { n1: "MKFRESH" }, "session");
    expect(identityOnPage("fresh", "n1")).toBeUndefined();
    const who = await announced("fresh", ["n1"]);
    const identity = identityOnPage("fresh", "n1");
    expect(who).toEqual([`${identity?.role} ${identity?.number}`]);
  });

  it("shows the project name and agent name cut to 60 characters with control and bidi characters removed (security L2)", async () => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    await render(<Effects store={store} />);
    store.setState({ feed: feedOf(), ready: true });

    // Stripping comes first, so the 60 characters kept are all visible ones.
    const name = `\u0000\u0007x‮y⁦z\u007F${"n".repeat(80)}`;
    holding("evil", { mallory: `‮a\u0001${"b".repeat(80)}⁩` });
    store.setState({
      feed: feedOf({ projectId: "evil", name, attention: [record("mallory", "req-evil")] }),
    });

    expect(calls).toHaveLength(1);
    const forbidden = (text: string) =>
      [...text].some((ch) => {
        const c = ch.codePointAt(0) ?? 0;
        return (
          c <= 0x1f || c === 0x7f || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)
        );
      });
    const title = calls[0]?.title ?? "";
    const body = calls[0]?.options?.body ?? "";
    expect(title).toBe(`xyz${"n".repeat(57)} needs you`);
    expect(forbidden(title)).toBe(false);
    expect(forbidden(body)).toBe(false);
    expect(body).toContain(`a${"b".repeat(59)}`);
    expect(body).not.toContain("b".repeat(60));
  });

  // Breaks if the cut takes the start time or the sign that tells two long names apart.
  it("keeps what tells two equal long names apart through the cut", async () => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    const long = `Longwinded ${"n".repeat(80)}`;
    holding("long", { "agent-1": long, "agent-2": long, "agent-3": long });
    const held = states.get("long") as ProjectState;
    const at = (agentId: string, startedAt: string) => ({
      id: `s-${agentId}`,
      agentId,
      sourceId: "test",
      startedAt,
      startSeq: 1,
    });
    const later = "2026-10-30T11:05:00.000Z";
    states.set("long", {
      ...held,
      // The first two started apart; the third has no session, so only a sign tells it apart.
      sessions: { "s-agent-1": at("agent-1", T), "s-agent-2": at("agent-2", later) },
      activity: {
        "agent-1": { sessionId: "s-agent-1", activity: "working" },
        "agent-2": { sessionId: "s-agent-2", activity: "working" },
      },
    } as unknown as ProjectState);
    await render(<Effects store={store} />);
    store.setState({ feed: feedOf(), ready: true });
    const ids = ["agent-1", "agent-2", "agent-3"];
    store.setState({ feed: feedOf(project("long", "Long", ...ids)) });

    const who = calls.map((c) => c.options?.body?.replace(" is waiting for your answer", "") ?? "");
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(who[0]?.endsWith(` ${localTime(T, zone, false)}`)).toBe(true);
    expect(who[1]?.endsWith(` ${localTime(later, zone, false)}`)).toBe(true);
    expect(who[2]).toMatch(/ #\w+$/u);
    for (const said of who) expect([...said].length).toBeLessThanOrEqual(60);
  });

  it("leaves an ordinary project name and agent name as they are", async () => {
    stubNotification("granted");
    getSettingsStore().set("desktopNotifications", true);
    await render(<Effects store={store} />);
    store.setState({ feed: feedOf(), ready: true });
    holding("beta", { "agent-7": "Seven" });
    store.setState({ feed: feedOf(project("beta", "Beta app", "agent-7")) });
    expect(calls[0]?.title).toBe("Beta app needs you");
    expect(calls[0]?.options?.body).toBe("Seven is waiting for your answer");
  });
});

describe("desktop notifications across a reconnect", () => {
  const tags: string[] = [];
  const encoder = new TextEncoder();

  beforeEach(() => {
    tags.length = 0;
    selectProject(DEFAULT_PROJECT_ID);
    getSettingsStore().set("desktopNotifications", true);
    class FakeNotification {
      static permission = "granted";
      onclick: (() => void) | null = null;
      constructor(_title: string, options?: NotificationOptions) {
        tags.push(options?.tag ?? "");
      }
      close() {}
    }
    vi.stubGlobal("Notification", FakeNotification);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    getSettingsStore().set("desktopNotifications", false);
  });

  const snapshotChunk = (...projects: ReturnType<typeof project>[]) =>
    encoder.encode(`event: snapshot\ndata: ${JSON.stringify({ projects, computedAt: T })}\n\n`);

  it("does not announce a request it already knew, and announces a new one (S5)", async () => {
    // Three connections: the first learns beta's request, the second re-sends the same one, the
    // third adds gamma's. The feed has no resume, so each starts with a snapshot.
    const scripts: ((c: ReadableStreamDefaultController<Uint8Array>) => void)[] = [
      (c) => {
        c.enqueue(snapshotChunk(project("beta", "Beta", "b")));
        c.close();
      },
      (c) => {
        c.enqueue(snapshotChunk(project("beta", "Beta", "b")));
        c.close();
      },
      (c) => {
        c.enqueue(snapshotChunk(project("beta", "Beta", "b"), project("gamma", "Gamma", "g")));
      },
    ];
    let opened = 0;
    const fetchImpl: typeof fetch = async () => {
      const script = scripts[Math.min(opened, scripts.length - 1)];
      opened += 1;
      return new Response(new ReadableStream<Uint8Array>({ start: (c) => script?.(c) }), {
        status: 200,
      });
    };
    const store = createAttentionStore();
    await render(<Effects store={store} />);
    const sync = startAttentionSync({
      store,
      secret: "s",
      fetch: fetchImpl,
      sleep: () => new Promise((r) => setTimeout(r, 5)),
    });

    await vi.waitFor(() => expect("gamma" in store.getState().feed).toBe(true));
    await sync.stop();
    expect(opened).toBe(3);
    // Beta's request was in the first snapshot (nothing to announce) and again in the second (not
    // new). Gamma's arrived on the third: exactly one notification, for it.
    expect(tags).toEqual([JSON.stringify(["gamma", "req-gamma-g"])]);
  });
});

/** The hook alone, telling what each click asked to see. */
function Opening({ store, opened }: { store: AttentionStore; opened: NotificationTarget[] }) {
  useDesktopNotifications(store, (target) => opened.push(target));
  return null;
}

/** The hook on a page that is told that somebody is needed, not for what. */
function Fed({ store }: { store: AttentionStore }) {
  useDesktopNotifications(store, undefined, { stateOf: () => null, untold: true });
  return null;
}

// M11.19: a request goes by more than one ID. A telemetry notice and the request of its bridge are
// merged, and may be told apart again.
describe("desktop notifications of a request that is merged and split", () => {
  type Seen = NotificationOptions & { closed: boolean; click(): void; dismiss(): void };
  const shown: Seen[] = [];
  const opened: NotificationTarget[] = [];
  let store: AttentionStore;

  beforeEach(() => {
    shown.length = 0;
    opened.length = 0;
    store = createAttentionStore();
    selectProject(DEFAULT_PROJECT_ID);
    getSettingsStore().set("desktopNotifications", true);
    vi.spyOn(window, "focus").mockImplementation(() => {});
    class FakeNotification {
      static permission = "granted";
      onclick: (() => void) | null = null;
      onclose: (() => void) | null = null;
      private readonly entry: Seen;
      constructor(_: string, options?: NotificationOptions) {
        this.entry = {
          ...options,
          closed: false,
          click: () => this.onclick?.(),
          dismiss: () => this.onclose?.(),
        };
        shown.push(this.entry);
      }
      close() {
        this.entry.closed = true;
      }
    }
    vi.stubGlobal("Notification", FakeNotification);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    getSettingsStore().set("desktopNotifications", false);
  });

  type Told = ReturnType<typeof record> & { mergedRequestIds?: string[]; waitUncertain?: true };
  const told = (...records: Told[]) =>
    act(() =>
      store.setState({ feed: { beta: { projectId: "beta", name: "Beta", attention: records } } }),
    );
  const notice = record("lead", "notice");
  const bridge = record("lead", "bridge");
  const takenOver = { ...bridge, mergedRequestIds: ["notice"] };

  async function announced() {
    await render(<Opening store={store} opened={opened} />);
    act(() => store.setState({ feed: {}, ready: true }));
    told(notice);
    expect(shown).toHaveLength(1);
  }

  // Breaks if a notification goes on stating as fact what has since become a guess, or names
  // whom the request no longer is (review 483).
  it("says a request that turned into a guess as one, in its place and with no other sound", async () => {
    await announced();
    const guess = {
      ...record("worker", "worker-r"),
      mergedRequestIds: ["notice"],
      heuristic: true,
    };
    told(guess);
    expect(shown).toHaveLength(2);
    expect(shown[1]).toMatchObject({ tag: shown[0]?.tag, silent: true, closed: false });
    expect(shown[1]?.body).toMatch(/^Possibly needs you · /u);
    told(guess);
    expect(shown).toHaveLength(2);
    // And back again, once the source says whose it is.
    told({ ...guess, heuristic: false });
    expect(shown).toHaveLength(3);
    expect(shown[2]).toMatchObject({ tag: shown[0]?.tag, silent: true, closed: false });
    expect(shown[2]?.body).toMatch(/is waiting for your answer$/u);
    act(() => shown[2]?.click());
    expect(opened).toEqual([{ projectId: "beta", agentId: "worker", requestId: "worker-r" }]);
  });

  // M11.58: a restart of the engine leaves the request open, and nothing says whether it was
  // answered meanwhile. That is no guess of who asks, so strict attribution keeps it.
  it.each([false, true])(
    "says a wait that became uncertain as a possible one, silently in its place (strict %s)",
    async (strict) => {
      getSettingsStore().set("strictAttribution", strict);
      onTestFinished(() => getSettingsStore().set("strictAttribution", false));
      await announced();
      // The engine restarts: the feed is lost, and comes back with the request kept.
      act(() => store.setState({ ready: false }));
      act(() => store.setState({ ready: true }));
      const kept = { ...notice, waitUncertain: true as const };
      told(kept);
      expect(shown).toHaveLength(2);
      expect(shown[1]).toMatchObject({ tag: shown[0]?.tag, silent: true, closed: false });
      expect(shown[1]?.body).toMatch(/^Possibly needs you · /u);
      told(kept);
      expect(shown).toHaveLength(2);
    },
  );

  // Where the page is only told that somebody is needed, one notice counts many, as certain ones.
  it.each([{ heuristic: true }, { waitUncertain: true as const }])(
    "closes the notice of many once one it counted as certain is not: %o",
    async (doubt) => {
      await render(<Fed store={store} />);
      act(() => store.setState({ feed: {}, ready: true }));
      const [first, ...rest] = [1, 2, 3, 4, 5, 6].map((n) => record(`a${n}`, `r${n}`)) as Told[];
      const guess = { ...(rest.pop() as Told), heuristic: true };
      told(first as Told, ...rest, guess);
      await expect.poll(() => shown.length).toBe(1);
      // One counted as a guess already changes nothing.
      told(first as Told, ...rest.map((r) => ({ ...r })), guess);
      expect(shown[0]?.closed).toBe(false);
      told({ ...(first as Told), ...doubt }, ...rest, guess);
      expect(shown.map((n) => n.closed)).toEqual([true]);
    },
  );

  it("only closes it where notifications have been turned off meanwhile", async () => {
    await announced();
    getSettingsStore().set("desktopNotifications", false);
    told({ ...record("worker", "worker-r"), mergedRequestIds: ["notice"], heuristic: true });
    expect(shown.map((n) => n.closed)).toEqual([true]);
  });

  // Breaks if a change is told on the desktop to somebody who is looking at the page (review 486).
  it("only closes it while the page is looked at, as it raises none then", async () => {
    await announced();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    told({ ...record("worker", "worker-r"), mergedRequestIds: ["notice"], heuristic: true });
    expect(shown.map((n) => n.closed)).toEqual([true]);
  });

  // Breaks if what the viewer put away comes back when its request changes (review 486).
  it("does not bring back one that was dismissed", async () => {
    await announced();
    shown[0]?.dismiss();
    told({ ...record("worker", "worker-r"), mergedRequestIds: ["notice"], heuristic: true });
    expect(shown).toHaveLength(1);
  });

  // The browser closes the older of two under one tag, and may say so late.
  it("still follows the one that took the place of another", async () => {
    await announced();
    const guess = { ...record("worker", "worker-r"), mergedRequestIds: ["notice"] };
    told({ ...guess, heuristic: true });
    shown[0]?.dismiss();
    told();
    expect(shown.map((n) => n.closed)).toEqual([false, true]);
  });

  it("closes it under strict attribution, saying nothing in its place", async () => {
    getSettingsStore().set("strictAttribution", true);
    onTestFinished(() => getSettingsStore().set("strictAttribution", false));
    await announced();
    told({ ...record("worker", "worker-r"), mergedRequestIds: ["notice"], heuristic: true });
    expect(shown.map((n) => n.closed)).toEqual([true]);
  });

  // Breaks if a request that was announced twice keeps both after the two are known to be one.
  it.each([
    ["the notice was announced first", [notice], [notice, bridge], 0],
    ["the held request was announced first", [bridge], [bridge, notice], 1],
  ])("keeps one notification when two become one: %s", async (_, first, both, ofNotice) => {
    await render(<Opening store={store} opened={opened} />);
    act(() => store.setState({ feed: {}, ready: true }));
    told(...first);
    told(...both);
    expect(shown.map((n) => n.closed)).toEqual([false, false]);
    told(takenOver);
    expect(shown.map((n) => n.closed)).toEqual([0, 1].map((i) => i === ofNotice));
    act(() => shown[1 - ofNotice]?.click());
    expect(opened.map((t) => t.requestId)).toEqual(["bridge"]);
  });

  it("raises no second one when the two are told apart again, and two apart keep two", async () => {
    await announced();
    told(notice, bridge);
    told(record("lead", "other"), notice, bridge);
    expect(shown.map((n) => n.closed)).toEqual([false, false, false]);
    told(record("lead", "other"), takenOver);
    expect(shown.map((n) => n.closed)).toEqual([true, false, false]);
    told(record("lead", "other"), bridge, notice);
    expect(shown.map((n) => n.closed)).toEqual([true, false, false]);
  });

  it("opens what its request is held in now, under whichever ID", async () => {
    await announced();
    told(takenOver);
    expect(shown.map((n) => n.closed)).toEqual([false]);
    act(() => shown[0]?.click());
    expect(opened.map((t) => t.requestId)).toEqual(["bridge"]);
  });

  it("opens the request that stood alone again, not what had taken it over", async () => {
    await announced();
    told(takenOver);
    told(bridge, notice);
    expect(shown.map((n) => n.closed)).toEqual([false]);
    act(() => shown[0]?.click());
    expect(opened.map((t) => t.requestId)).toEqual(["notice"]);
  });

  // Breaks if every ID ever seen with the request is followed: the other then keeps it open.
  it("closes with its own request while what had taken it over still asks", async () => {
    await announced();
    told(takenOver);
    told(bridge, notice);
    told(bridge);
    expect(shown.map((n) => n.closed)).toEqual([true]);
    act(() => shown[0]?.click());
    expect(opened.map((t) => t.requestId)).toEqual([undefined]);
  });
});
