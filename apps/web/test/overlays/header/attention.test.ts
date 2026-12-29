import { describe, expect, it } from "vitest";
import {
  type AttentionFeed,
  applyAttentionFrame,
  createProjectMarks,
  createRequestNews,
  decideDesktopNotifications,
  EMPTY_ATTENTION_FEED,
  formatTabTitle,
  isDesktopNotificationsEnabled,
  needingYou,
  selectAttentionHeader,
} from "../../../src/overlays/header/attention.ts";

// M4.01 web logic, all pure. The feed state is the latest `{ projectId, name, attention }` per
// project that has a needs_you or trouble record, keyed by projectId. It is built from the
// engine's `GET /v1/attention/events` frames (see apps/engine/test/stream/attention.test.ts).

const T = "2026-10-30T11:00:00.000Z";

const needsYou = (agentId: string, requestId: string) => ({
  agentId,
  level: "needs_you" as const,
  kind: "permission" as const,
  since: T,
  requestId,
  heuristic: false,
});

const trouble = (agentId: string) => ({
  agentId,
  level: "trouble" as const,
  kind: "stop_failure" as const,
  since: T,
  heuristic: false,
});

type Attention = ReturnType<typeof needsYou> | ReturnType<typeof trouble>;

const project = (projectId: string, attention: Attention[], name = projectId) => ({
  projectId,
  name,
  attention,
});

const feedOf = (...projects: ReturnType<typeof project>[]): AttentionFeed =>
  Object.fromEntries(projects.map((p) => [p.projectId, p]));

/** A record whose request has been known under other IDs too. */
const merged = (agentId: string, requestId: string, ...ids: string[]) => ({
  ...needsYou(agentId, requestId),
  mergedRequestIds: ids,
});
const guess = (agentId: string, requestId: string) => ({
  ...needsYou(agentId, requestId),
  heuristic: true,
});

describe("applyAttentionFrame", () => {
  it("replaces the whole feed with a snapshot frame", () => {
    const before = feedOf(project("gamma", [needsYou("a", "r0")]));
    const after = applyAttentionFrame(before, {
      event: "snapshot",
      data: { projects: [project("beta", [needsYou("a", "r1")])], computedAt: T },
    });
    expect(after).toEqual(feedOf(project("beta", [needsYou("a", "r1")])));
  });

  it("sets one project from an attention frame and leaves the others alone", () => {
    const before = feedOf(project("alpha", [trouble("a")]));
    const after = applyAttentionFrame(before, {
      event: "attention",
      data: { ...project("beta", [needsYou("b", "r1")], "Beta"), computedAt: T },
    });
    expect(after).toEqual(
      feedOf(project("alpha", [trouble("a")]), project("beta", [needsYou("b", "r1")], "Beta")),
    );
  });

  it("drops a project whose attention frame is empty", () => {
    const before = feedOf(project("alpha", [trouble("a")]), project("beta", [needsYou("b", "r1")]));
    const after = applyAttentionFrame(before, {
      event: "attention",
      data: { ...project("beta", []), computedAt: T },
    });
    expect(after).toEqual(feedOf(project("alpha", [trouble("a")])));
  });

  it("returns the same object for a heartbeat or an unknown frame, and never mutates its input", () => {
    const before = Object.freeze(feedOf(project("alpha", [trouble("a")])));
    expect(applyAttentionFrame(before, { event: "heartbeat", data: {} })).toBe(before);
    expect(applyAttentionFrame(before, { event: "mystery", data: { x: 1 } })).toBe(before);
    expect(
      applyAttentionFrame(before, {
        event: "attention",
        data: { ...project("beta", [needsYou("b", "r1")]), computedAt: T },
      }),
    ).not.toBe(before);
    expect(Object.keys(before)).toEqual(["alpha"]);
  });

  it("starts empty", () => {
    expect(EMPTY_ATTENTION_FEED).toEqual({});
  });
});

describe("selectAttentionHeader", () => {
  it("is empty for an empty feed", () => {
    expect(selectAttentionHeader(EMPTY_ATTENTION_FEED, "alpha", false)).toEqual({
      needsYouTotal: 0,
      otherProjects: [],
    });
  });

  it("totals needs-you across every project, the current one included", () => {
    const feed = feedOf(
      project("alpha", [needsYou("a1", "r1")]),
      project("beta", [needsYou("b1", "r2"), needsYou("b2", "r3")], "Beta"),
    );
    expect(selectAttentionHeader(feed, "alpha", false)).toEqual({
      needsYouTotal: 3,
      otherProjects: [{ projectId: "beta", name: "Beta", needsYou: 2 }],
    });
  });

  it("counts open decisions, one for each card, though one agent has them all", () => {
    const feed = feedOf(project("beta", [needsYou("b1", "r1"), needsYou("b1", "r2")]));
    expect(selectAttentionHeader(feed, "alpha", false)).toEqual({
      needsYouTotal: 2,
      otherProjects: [{ projectId: "beta", name: "beta", needsYou: 2 }],
    });
  });

  it("lists only other projects that need you; trouble alone is not a chip and not a count", () => {
    const feed = feedOf(
      project("alpha", [needsYou("a1", "r1")]),
      project("beta", [trouble("b1")]),
      project("gamma", [trouble("g1"), needsYou("g2", "r2")]),
    );
    expect(selectAttentionHeader(feed, "alpha", false)).toEqual({
      needsYouTotal: 2,
      otherProjects: [{ projectId: "gamma", name: "gamma", needsYou: 1 }],
    });
  });

  it("sorts chips by most needs-you first, then by name", () => {
    const feed = feedOf(
      project("p1", [needsYou("a", "r1")], "Zed"),
      project("p2", [needsYou("b", "r2"), needsYou("c", "r3")], "Mid"),
      project("p3", [needsYou("d", "r4")], "Amy"),
    );
    expect(selectAttentionHeader(feed, "other", false).otherProjects.map((p) => p.name)).toEqual([
      "Mid",
      "Amy",
      "Zed",
    ]);
  });

  it("treats every project as another one when none is current", () => {
    const feed = feedOf(project("alpha", [needsYou("a1", "r1")]));
    expect(selectAttentionHeader(feed, null, false).otherProjects).toEqual([
      { projectId: "alpha", name: "alpha", needsYou: 1 },
    ]);
  });
});

describe("formatTabTitle", () => {
  it("shows the count in parentheses before the name", () => {
    expect(formatTabTitle(1)).toBe("(1) Taskville");
    expect(formatTabTitle(12)).toBe("(12) Taskville");
  });

  it("is just the name when nothing needs you", () => {
    expect(formatTabTitle(0)).toBe("Taskville");
  });

  it("treats junk counts as zero or whole numbers", () => {
    expect(formatTabTitle(-3)).toBe("Taskville");
    expect(formatTabTitle(Number.NaN)).toBe("Taskville");
    expect(formatTabTitle(2.9)).toBe("(2) Taskville");
  });

  it("gives no count where the engine is not heard from, and says so", () => {
    expect(formatTabTitle(2, undefined, true)).toBe("Taskville - not connected");
    expect(formatTabTitle(0, "Watch", true)).toBe("Watch - not connected");
  });
});

describe("isDesktopNotificationsEnabled", () => {
  const settings = (stored: Record<string, unknown>) => ({
    get: <T>(key: string, fallback: T): T => (key in stored ? (stored[key] as T) : fallback),
    set: () => {},
  });

  it("is off by default", () => {
    expect(isDesktopNotificationsEnabled(settings({}))).toBe(false);
  });

  it("is on only when the viewer stored true under desktopNotifications", () => {
    expect(isDesktopNotificationsEnabled(settings({ desktopNotifications: true }))).toBe(true);
    expect(isDesktopNotificationsEnabled(settings({ desktopNotifications: false }))).toBe(false);
    expect(isDesktopNotificationsEnabled(settings({ desktopNotifications: "yes" }))).toBe(false);
    expect(isDesktopNotificationsEnabled(settings({ somethingElse: true }))).toBe(false);
  });
});

describe("createRequestNews (M11.19)", () => {
  /** Follows the feeds in order and says which requests each one brought. */
  function follow() {
    const news = createRequestNews();
    return (feed: AttentionFeed, { ready = true, strict = false } = {}) =>
      news({ feed, ready }, strict).map((n) => [n.projectId, n.requestId]);
  }

  // Breaks if what was waiting when the page opened is called new.
  it("calls nothing new in the first trusted feed, and a later request new once", () => {
    const next = follow();
    expect(next(feedOf(project("alpha", [needsYou("a1", "r1")])))).toEqual([]);
    const two = feedOf(project("alpha", [needsYou("a1", "r1"), needsYou("a2", "r2")]));
    expect(next(two)).toEqual([["alpha", "r2"]]);
    expect(next(two)).toEqual([]);
  });

  // Breaks if a request is told apart by its agent: the second one would be silent.
  it("calls a second request from an agent that already needs you new", () => {
    const next = follow();
    next(feedOf(project("alpha", [needsYou("a1", "r1")])));
    const two = feedOf(project("alpha", [needsYou("a1", "r1"), needsYou("a1", "r5")]));
    expect(next(two)).toEqual([["alpha", "r5"]]);
  });

  // Breaks if the identity leaves the project out, or joins the two with a separator.
  it("tells two projects apart that repeat each other's IDs", () => {
    const next = follow();
    next(feedOf(project("alpha", [needsYou("a1", "r1")])));
    const both = feedOf(
      project("alpha", [needsYou("a1", "r1")]),
      project("beta", [needsYou("a1", "r1")]),
    );
    expect(next(both)).toEqual([["beta", "r1"]]);
    const joined = follow();
    joined(feedOf(project("a:b", [needsYou("x", "c")])));
    const other = feedOf(
      project("a:b", [needsYou("x", "c")]),
      project("a", [needsYou("x", "b:c")]),
    );
    expect(joined(other)).toEqual([["a", "b:c"]]);
  });

  // Breaks if only the ID shown now is remembered: the bridge's request replaces the notice's.
  it("calls a request seen through two paths one, whichever ID it goes by", () => {
    const next = follow();
    next(feedOf());
    expect(next(feedOf(project("alpha", [needsYou("a1", "notice")])))).toEqual([
      ["alpha", "notice"],
    ]);
    expect(next(feedOf(project("alpha", [merged("a1", "bridge", "notice")])))).toEqual([]);
    // A notice split off again is still the request that was heard.
    expect(next(feedOf(project("alpha", [needsYou("a1", "notice")])))).toEqual([]);
  });

  // Breaks if a reload that is not live news is compared with what was there before it.
  it("calls nothing new that was there to be read after a gap, or that was heard before it", () => {
    const next = follow();
    next(feedOf(project("alpha", [needsYou("a1", "r1")])));
    next(feedOf(), { ready: false });
    const after = feedOf(project("alpha", [needsYou("a2", "r2")]));
    expect(next(after)).toEqual([]);
    expect(next(feedOf(project("alpha", [needsYou("a1", "r1")])))).toEqual([]);
    expect(next(feedOf(project("alpha", [needsYou("a3", "r3")])))).toEqual([["alpha", "r3"]]);
  });

  // Breaks if strict attribution is left out, or if the setting's change is taken for news.
  it("follows strict attribution as the count does", () => {
    const next = follow();
    const strict = { strict: true };
    next(feedOf(), strict);
    const guessed = feedOf(project("alpha", [guess("a1", "r1")]));
    expect(next(guessed, strict)).toEqual([]);
    // Confirmed: it asks for the first time.
    expect(next(feedOf(project("alpha", [needsYou("a1", "r1")])), strict)).toEqual([
      ["alpha", "r1"],
    ]);
    // Without strict attribution a guess asks, and confirming it says nothing again.
    const loose = follow();
    loose(feedOf());
    expect(loose(guessed)).toEqual([["alpha", "r1"]]);
    expect(loose(feedOf(project("alpha", [needsYou("a1", "r1")])))).toEqual([]);
    // Turning the setting off brings no new request, only the old one into the count.
    const toggled = follow();
    toggled(feedOf(), strict);
    toggled(guessed, strict);
    expect(toggled(guessed)).toEqual([]);
  });
});

// M11.31 (decision #622): what opened while the page was away is announced.
describe("createRequestNews over what the page missed (M11.31)", () => {
  function follow(strict = false) {
    const news = createRequestNews();
    return (...projects: (ReturnType<typeof project> & Record<string, unknown>)[]) =>
      news({ feed: feedOf(...projects), ready: true }, strict).map((n) => [
        n.requestId,
        n.reconnect,
      ]);
  }
  const alpha = (...records: Attention[]) => project("alpha", records);

  it("never announces what was there to be read, also when it is confirmed later", () => {
    const next = follow(true);
    next();
    const read = { ...alpha(needsYou("a1", "r1"), guess("a2", "r2")), unannounced: true as const };
    expect(next(read)).toEqual([]);
    expect(next(alpha(needsYou("a1", "r1"), needsYou("a2", "r2")))).toEqual([]);
    const later = alpha(needsYou("a1", "r1"), needsYou("a3", "r3"));
    expect(next(later)).toEqual([["r3", undefined]]);
  });

  // Breaks if a half-read project is announced: what closed in the gap would sound.
  it("says nothing of a project still catching up, and what is still open once it has", () => {
    const next = follow();
    next(alpha(needsYou("a1", "r1")));
    const half = alpha(needsYou("a1", "r1"), needsYou("a2", "r2"), needsYou("a3", "r3"));
    expect(next({ ...half, catching: true })).toEqual([]);
    const caughtUp = alpha(needsYou("a1", "r1"), needsYou("a3", "r3"));
    expect(next({ ...caughtUp, reconnect: 4 })).toEqual([["r3", 4]]);
    expect(next(caughtUp)).toEqual([]);
  });

  it("calls a guess that was missed news once it is confirmed", () => {
    const next = follow(true);
    next();
    expect(next({ ...alpha(guess("a1", "r1")), catching: true })).toEqual([]);
    expect(next({ ...alpha(guess("a1", "r1")), reconnect: 2 })).toEqual([]);
    expect(next(alpha(needsYou("a1", "r1")))).toEqual([["r1", undefined]]);
  });

  // Breaks if a subscriber that comes while a project catches up calls what it holds news later.
  it("reads all there is at its first look, also of a project still catching up", () => {
    const next = follow();
    expect(next({ ...alpha(needsYou("a1", "r1")), catching: true })).toEqual([]);
    expect(next(alpha(needsYou("a1", "r1")))).toEqual([]);
  });
});

describe("createProjectMarks (M11.31)", () => {
  const read = (projectId: string, more: Record<string, unknown> = {}) => ({
    projectId,
    read: true,
    ...more,
  });
  const marks = () => {
    const mark = createProjectMarks();
    return (projects: Parameters<typeof mark>[0], live?: string) =>
      Object.fromEntries(mark(projects, live));
  };

  it("reads a project's first state, and its catching up, as there to be read", () => {
    const mark = marks();
    expect(mark([{ projectId: "a", read: false, catchingUp: 1 }])).toEqual({});
    expect(mark([read("a", { catchingUp: 1 })])).toEqual({ a: { unannounced: true } });
    expect(mark([read("a")])).toEqual({ a: { unannounced: true } });
    expect(mark([read("a")])).toEqual({});
  });

  // Breaks if a live change while the first read goes on is silenced, as it is not today.
  it("takes a live change as news also while the first read goes on", () => {
    const mark = marks();
    mark([read("a", { catchingUp: 1 })]);
    expect(mark([read("a", { catchingUp: 1 })], "a")).toEqual({});
  });

  it("holds a project back while it catches up, then says which reconnect brought it", () => {
    const mark = marks();
    mark([read("a"), read("b")]);
    expect(mark([read("a", { catchingUp: 3 }), read("b")])).toEqual({ a: { catching: true } });
    // Another project's live change leaves it held back.
    expect(mark([read("a", { catchingUp: 3 }), read("b")], "b")).toEqual({
      a: { catching: true },
    });
    expect(mark([read("a"), read("b")])).toEqual({ a: { reconnect: 3 } });
    expect(mark([read("a"), read("b")])).toEqual({});
    // No new stream found this one behind: it is told as a live request is.
    mark([read("a", { catchingUp: 0 }), read("b")]);
    expect(mark([read("a"), read("b")])).toEqual({});
  });

  // Breaks if a gone project's reconnect is handed to one made later under its ID (review 501).
  it.each([
    ["had been read whole", true],
    ["was never caught up", false],
  ])("keeps no reconnect of a project that left the list and %s", (_, whole) => {
    const mark = marks();
    if (whole) mark([read("a"), read("b")]);
    mark([read("a", { catchingUp: 3 }), read("b")]);
    mark([read("b")]);
    expect(mark([read("a", { born: true, catchingUp: 0 }), read("b")])).toEqual({
      a: { catching: true },
    });
    expect(mark([read("a", { born: true }), read("b")])).toEqual({});
  });

  it("reads another log as there to be read, and a new project as all new", () => {
    const mark = marks();
    mark([read("a", { log: 0 })]);
    expect(mark([read("a", { log: 1, catchingUp: 2 })])).toEqual({ a: { unannounced: true } });
    mark([read("a", { log: 1 })]);
    expect(mark([read("a", { log: 1 }), read("b", { born: true, catchingUp: 4 })])).toEqual({
      b: { catching: true },
    });
    expect(mark([read("a", { log: 1 }), read("b", { born: true })])).toEqual({
      b: { reconnect: 4 },
    });
    // Gone and listed again, it is read as any project is.
    mark([read("a", { log: 1 })]);
    expect(mark([read("a", { log: 1 }), read("b")])).toEqual({ b: { unannounced: true } });
  });
});

describe("decideDesktopNotifications", () => {
  /** What the app decides for a change from `previous`, which is undefined before the first feed. */
  function decide({
    previous,
    next,
    ...rest
  }: Omit<Parameters<typeof decideDesktopNotifications>[0], "news"> & {
    previous: AttentionFeed | undefined;
    next: AttentionFeed;
  }) {
    const news = createRequestNews();
    if (previous !== undefined) news({ feed: previous, ready: true }, false);
    return decideDesktopNotifications({ ...rest, news: news({ feed: next, ready: true }, false) });
  }

  const before = feedOf(project("alpha", [needsYou("a1", "r1")], "Alpha"));
  const after = feedOf(
    project("alpha", [needsYou("a1", "r1")], "Alpha"),
    project("beta", [needsYou("b1", "r2")], "Beta"),
  );
  const hidden = { visible: false, focused: false };

  const base = {
    previous: before,
    next: after,
    enabled: true,
    permission: "granted" as const,
    view: hidden,
  };

  it("raises one notification for a new needs-you, naming the project and agent", () => {
    expect(decide(base)).toEqual([
      {
        key: expect.any(String),
        projectId: "beta",
        projectName: "Beta",
        agentId: "b1",
        requestId: "r2",
      },
    ]);
  });

  it("uses a key that is stable for the agent's entry, so a caller can dedupe", () => {
    const [first] = decide(base);
    const [second] = decide({
      ...base,
      view: { visible: true, focused: false },
    });
    expect(first?.key).toBe(second?.key);
    const other = feedOf(project("beta", [needsYou("b2", "r9")], "Beta"));
    const [third] = decide({
      ...base,
      previous: EMPTY_ATTENTION_FEED,
      next: other,
    });
    expect(third?.key).not.toBe(first?.key);
  });

  it("does not fire again when the same needs-you shows up in a later frame (a pulse)", () => {
    expect(decide({ ...base, previous: after, next: after })).toEqual([]);
    // A new frame object with equal content, as every attention frame produces.
    const copy = feedOf(
      project("alpha", [needsYou("a1", "r1")], "Alpha"),
      project("beta", [needsYou("b1", "r2")], "Beta"),
    );
    expect(decide({ ...base, previous: after, next: copy })).toEqual([]);
  });

  it("does not fire for trouble, or for a needs-you that went away", () => {
    const withTrouble = feedOf(
      project("alpha", [needsYou("a1", "r1")]),
      project("beta", [trouble("b1")]),
    );
    expect(decide({ ...base, previous: before, next: withTrouble })).toEqual([]);
    expect(decide({ ...base, previous: after, next: before })).toEqual([]);
  });

  it("fires once for each agent that enters needs-you when several arrive together", () => {
    const next = feedOf(
      project("alpha", [needsYou("a1", "r1"), needsYou("a2", "r3")], "Alpha"),
      project("beta", [needsYou("b1", "r2")], "Beta"),
    );
    const fired = decide({ ...base, previous: before, next });
    expect(fired.map((n) => n.requestId).sort()).toEqual(["r2", "r3"]);
  });

  it("fires once per request, also for an agent that already needs you", () => {
    const next = feedOf(project("alpha", [needsYou("a1", "r1"), needsYou("a1", "r5")], "Alpha"));
    expect(decide({ ...base, previous: before, next }).map((n) => n.requestId)).toEqual(["r5"]);
  });

  it("does not notify again when the bridge takes a prompt under a new requestId", () => {
    // Telemetry opened the prompt, then the bridge took it: same prompt, new requestId, so the
    // reducer replaces the record (ARCHITECTURE 2.2: one prompt, one red state).
    const telemetry = feedOf(project("alpha", [needsYou("a1", "tel-1")], "Alpha"));
    const bridge = feedOf(project("alpha", [merged("a1", "bridge-1", "tel-1")], "Alpha"));
    expect(decide({ ...base, previous: telemetry, next: bridge })).toEqual([]);
  });

  it("notifies again when an agent leaves needs-you and later re-enters it", () => {
    const needing = feedOf(project("alpha", [needsYou("a1", "r1")], "Alpha"));
    const cleared = EMPTY_ATTENTION_FEED;
    const reentered = feedOf(project("alpha", [needsYou("a1", "r2")], "Alpha"));
    expect(decide({ ...base, previous: needing, next: cleared })).toEqual([]);
    expect(decide({ ...base, previous: cleared, next: reentered }).map((n) => n.agentId)).toEqual([
      "a1",
    ]);
    // Trouble in between counts as having left needs-you.
    const troubled = feedOf(project("alpha", [trouble("a1")], "Alpha"));
    expect(decide({ ...base, previous: troubled, next: reentered })).toHaveLength(1);
  });

  it("notifies once for each of two different agents that enter needs-you together", () => {
    const next = feedOf(
      project("alpha", [needsYou("a1", "r1")], "Alpha"),
      project("beta", [needsYou("b1", "r2"), needsYou("b2", "r3")], "Beta"),
    );
    const fired = decide({ ...base, previous: before, next });
    expect(fired.map((n) => n.agentId).sort()).toEqual(["b1", "b2"]);
  });

  it("tells agents apart per project: the same agent ID entering in another project notifies", () => {
    const next = feedOf(
      project("alpha", [needsYou("a1", "r1")], "Alpha"),
      project("beta", [needsYou("a1", "r7")], "Beta"),
    );
    const fired = decide({ ...base, previous: before, next });
    expect(fired.map((n) => n.projectId)).toEqual(["beta"]);
  });

  it("does nothing for the first snapshot, whose needs-you were already there when the page opened", () => {
    expect(decide({ ...base, previous: undefined })).toEqual([]);
  });

  it("does nothing while the setting is off, and the setting alone is not enough", () => {
    expect(decide({ ...base, enabled: false })).toEqual([]);
  });

  it("does nothing unless the browser granted permission", () => {
    expect(decide({ ...base, permission: "default" })).toEqual([]);
    expect(decide({ ...base, permission: "denied" })).toEqual([]);
  });

  // ARCHITECTURE 2.8: notifications are for a tab nobody is using.
  it("stays quiet while the tab is visible and focused, whichever project is read", () => {
    const view = { visible: true, focused: true };
    expect(decide({ ...base, view })).toEqual([]);
    const both = feedOf(project("alpha", [needsYou("a2", "r9")], "Alpha"));
    expect(decide({ ...base, previous: EMPTY_ATTENTION_FEED, next: both, view })).toEqual([]);
  });

  it("fires when the tab is visible but not focused, or hidden", () => {
    expect(decide({ ...base, view: { visible: true, focused: false } })).toHaveLength(1);
    expect(decide({ ...base, view: { visible: false, focused: false } })).toHaveLength(1);
  });
});

// M11.58: an uncertain wait asks under either setting, and is never told as a certain one.
describe("an uncertain wait", () => {
  it.each([false, true])("is news as a possible one (strict %s)", (strict) => {
    const news = createRequestNews();
    news({ feed: EMPTY_ATTENTION_FEED, ready: true }, strict);
    const kept = { ...needsYou("a1", "r1"), waitUncertain: true as const };
    const feed = feedOf(project("alpha", [kept]));
    expect(news({ feed, ready: true }, strict)).toMatchObject([
      { requestId: "r1", heuristic: true },
    ]);
  });
});

// M11.19: under strict attribution a guess asks for nobody, wherever the number is used.
describe("strict attribution", () => {
  const guess = { ...needsYou("g", "r9"), heuristic: true };
  const feed = feedOf(
    project("alpha", [needsYou("a", "r1")]),
    project("beta", [guess], "Beta"),
    project("gamma", [needsYou("c", "r2"), { ...guess, agentId: "c" }]),
  );

  it("leaves guessed requests out of the total and the projects", () => {
    expect(selectAttentionHeader(feed, null, false).needsYouTotal).toBe(4);
    expect(selectAttentionHeader(feed, null, true)).toEqual({
      needsYouTotal: 2,
      otherProjects: [
        { projectId: "alpha", name: "alpha", needsYou: 1 },
        { projectId: "gamma", name: "gamma", needsYou: 1 },
      ],
    });
  });

  it("counts the requests of the records it keeps", () => {
    const records = [needsYou("a", "r1"), needsYou("a", "r2"), guess, trouble("t")];
    expect(needingYou(records, false)).toBe(3);
    expect(needingYou(records, true)).toBe(2);
  });
});
