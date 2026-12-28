import { createHmac } from "node:crypto";
import { mapClaudeCodeHook } from "@taskville/adapters/claude-code";
import { projectWatch } from "@taskville/domain/watch";
import {
  parseInputEvent,
  storedEnvelopeSchema,
  type WatchProject,
  watchViewSchema,
} from "@taskville/protocol";
import { describe, expect, it } from "vitest";
import {
  EVERYDAY_SCORE_MS,
  loadMoment,
  watchEverydayAt,
} from "../../../../fixtures/moments/index.ts";
import { WATCH_PROJECT, watchSources } from "../../../../fixtures/moments/sources.ts";
import { initialState, type ProjectState, reduce } from "../../src/reducer/index.ts";

// The three rigs of the approved study. `watchEverydayAt` is the written record of what it shows.

const hash = (message: string) =>
  createHmac("sha256", "invented-id-secret").update(message).digest();

/** Spool Heron's one project, which the fixture does not hand out as a state. */
function remoteState(atMs: number): ProjectState {
  let state = initialState(WATCH_PROJECT.id);
  let sequence = 0;
  for (const source of watchSources()) {
    if (source.atMs > atMs || source.kind !== "claude-code") continue;
    const receivedAt = new Date(Date.parse("2026-01-15T12:00:00.000Z") + source.atMs).toISOString();
    const mapped = mapClaudeCodeHook(source.payload, {
      projectId: source.projectId,
      ownerName: "Velvetrush",
      sourceEventId: source.sourceEventId,
      receivedAt,
      late: false,
    });
    for (const event of mapped.events) {
      const parsed = parseInputEvent(event);
      if (!parsed.ok) throw new Error(parsed.error.message);
      sequence += 1;
      state = reduce(
        state,
        storedEnvelopeSchema.parse({
          ...parsed.event,
          eventId: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
          receivedAt,
          ingestSequence: sequence,
        }),
      );
    }
  }
  return state;
}

const moment = loadMoment("everyday");
const states = moment.stateAt(EVERYDAY_SCORE_MS);
const local = moment.projects.map(({ id }) => states[id] as ProjectState);
const remote = [remoteState(EVERYDAY_SCORE_MS)];
const aliases = (session: string) => ({
  session,
  projects: Object.fromEntries(
    [...moment.projects, WATCH_PROJECT].map(({ id, name }) => [id, name]),
  ),
});
const sentPaper = projectWatch({ projects: local, names: aliases("Brindlefin"), hash });
// The order of the projects sent is that of their IDs, so the page's order is by name here.
const paper = {
  ...sentPaper,
  projects: [...sentPaper.projects].sort((a, b) => (a.name < b.name ? -1 : 1)),
};
const spool = projectWatch({ projects: remote, names: aliases("Velvetrush"), hash });

/** What the page can say of each agent, in the order of their starts, a helper last. */
const told = (project: WatchProject | undefined) =>
  [...(project?.agents ?? [])]
    .sort((a, b) => ((a.start ?? "9") < (b.start ?? "9") ? -1 : 1))
    .map(({ id: _, parent, ...agent }) => ({
      ...agent,
      ...(parent === undefined
        ? {}
        : { helperOf: project?.agents.find((a) => a.id === parent)?.start }),
    }));

describe("the three rigs of the study", () => {
  it("shows each agent of Paper Tern", () => {
    expect(paper.sessionName).toBe("Brindlefin");
    expect(paper.projects.map((p) => p.name)).toEqual(["Kite Fen", "Lantern Shoal"]);
    expect(told(paper.projects[0])).toEqual([
      {
        kind: "session",
        activity: "needs_you",
        start: "2026-01-15T11:52Z",
        needsSince: "2026-01-15T12:00:24Z",
      },
      { kind: "session", activity: "implementing", start: "2026-01-15T11:53Z" },
      { kind: "session", activity: "implementing", start: "2026-01-15T11:55Z" },
      { kind: "helper", activity: "researching", helperOf: "2026-01-15T11:52Z" },
    ]);
    expect(told(paper.projects[1])).toEqual([
      // A test run that is only guessed: it says that work goes on, not what for.
      { kind: "session", activity: "working", start: "2026-01-15T11:51Z" },
      {
        kind: "session",
        activity: "needs_you",
        start: "2026-01-15T11:54Z",
        needsSince: "2026-01-15T12:00:26Z",
      },
    ]);
  });

  it("shows the one session of Spool Heron", () => {
    expect(spool.sessionName).toBe("Velvetrush");
    expect(spool.projects.map((p) => p.name)).toEqual(["Glimmer Inlet"]);
    expect(told(spool.projects[0])).toEqual([
      { kind: "session", activity: "researching", start: "2026-01-15T11:58Z" },
    ]);
  });

  // The fixture says "unknown" for whoever asks, and for a test run that is only guessed.
  it("agrees with the fixture's example, but where somebody asks or the kind is guessed", () => {
    const [tern, heron] = watchEverydayAt(EVERYDAY_SCORE_MS);
    const minute = (at: string) => `${at.slice(0, 16)}Z`;
    for (const [sent, shown] of [
      [paper, tern],
      [spool, heron],
    ] as const) {
      expect(sent.projects.map((p) => p.name)).toEqual(shown?.projects.map((p) => p.name));
      sent.projects.forEach((project, at) => {
        const expected = shown?.projects[at]?.agents ?? [];
        const order = (a: (typeof expected)[number]) => (a.kind === "helper" ? "9" : a.since);
        const word = (a: (typeof expected)[number]) => {
          if (a.needsSince !== undefined) return "needs_you";
          // Lantern Shoal's Codex session, which a running tool shows to be at work.
          return a.since.startsWith("2026-01-15T11:51") ? "working" : a.activity;
        };
        expect(told(project).map((a) => [a.kind, a.activity, a.start, a.needsSince])).toEqual(
          [...expected]
            .sort((a, b) => (order(a) < order(b) ? -1 : 1))
            .map((a) => [
              a.kind,
              word(a),
              // The fixture puts a helper's first sight here, which is not a start.
              a.kind === "helper" ? undefined : minute(a.since),
              a.needsSince && `${a.needsSince.slice(0, 19)}Z`,
            ]),
        );
      });
    }
  });

  it("is a page of three rigs, the silent one empty", () => {
    const rigs = [
      { name: "Paper Tern", online: true, state: paper },
      { name: "Spool Heron", online: true, state: spool },
      { name: "Copper Snipe", online: false, lastHeard: "2026-01-15T11:57:00Z" },
    ];
    expect(watchViewSchema.parse({ rigs })).toEqual({ rigs });
  });

  it("shows nothing of the real names where none is chosen", () => {
    const bare = JSON.stringify(projectWatch({ projects: local, names: { projects: {} }, hash }));
    expect(bare).toContain("Project 2");
    for (const real of ["Brindlefin", "Kite", "kite", "Lantern", "lantern", "scout", "canopy"]) {
      expect(bare).not.toContain(real);
    }
  });
});
