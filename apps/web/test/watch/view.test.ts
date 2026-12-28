// M12.06: what the watch page takes from the relay's view. All data is invented.
import { describe, expect, it } from "vitest";
import type { WatchAgent } from "../../../../packages/protocol/src/index.ts";
import { readView } from "../../src/watch/view.ts";

const id = (n: number): string => n.toString(16).padStart(16, "0");
const agent = (n: number, more: Partial<WatchAgent> = {}): WatchAgent => ({
  id: id(n),
  kind: "session",
  activity: "testing",
  ...more,
});
const helper = (n: number, parent?: number): WatchAgent =>
  agent(n, { kind: "helper", ...(parent === undefined ? {} : { parent: id(parent) }) });

const project = (n: number, agents: unknown[], name = "Kite Fen") => ({ id: id(n), name, agents });
const online = (name: string, projects: unknown[] = [project(100, [agent(1)])]) => ({
  name,
  online: true,
  state: { sessionName: "Tern", projects },
});
const read = (...rigs: unknown[]) => {
  const view = readView(JSON.stringify({ rigs }));
  if (view === undefined) throw new Error("The view was refused");
  return view;
};
const agentsOf = (...agents: unknown[]) =>
  read(online("Paper Tern", [project(100, agents)]))[0]?.projects[0]?.agents ?? [];

describe("the outside of a view", () => {
  it("is refused where it is not JSON, not the shape, or holds a field nothing names", () => {
    for (const data of [
      "",
      "{",
      "null",
      "[]",
      '{"rigs":{}}',
      '{"rigs":[],"token":"canary"}',
      JSON.stringify({ rigs: Array.from({ length: 17 }, (_, at) => online(`Rig ${at}`)) }),
    ]) {
      expect(readView(data), data.slice(0, 40)).toBeUndefined();
    }
  });

  it("may hold no rigs, one, three or sixteen, and a rig with nothing in it", () => {
    for (const count of [0, 1, 3, 16]) {
      expect(read(...Array.from({ length: count }, (_, at) => online(`Rig ${at}`)))).toHaveLength(
        count,
      );
    }
    expect(read(online("Paper Tern", []))[0]).toMatchObject({ state: "online", projects: [] });
  });
});

describe("each rig alone", () => {
  it("keeps the others where one is not readable, and shows it by its name and place", () => {
    const bad = online("Spool Heron");
    const rigs = read(
      online("Paper Tern"),
      { ...bad, state: { ...bad.state, host: "canary-host" } },
      { name: "Copper Snipe", online: false, lastHeard: "2026-12-28T10:00:00Z" },
    );
    expect(rigs.map((rig) => [rig.place, rig.name, rig.state])).toEqual([
      [1, "Paper Tern", "online"],
      [2, "Spool Heron", "unreadable"],
      [3, "Copper Snipe", "offline"],
    ]);
    expect(rigs[2]?.lastHeard).toBe("2026-12-28T10:00:00Z");
    expect(JSON.stringify(rigs)).not.toContain("canary");
  });

  it("goes without the name where the name fails too", () => {
    for (const rig of [
      online("Paper\u202eTern"),
      online("x".repeat(25)),
      { online: true },
      null,
      "canary",
      { name: { canary: true }, online: false },
    ]) {
      const [read1] = read(rig);
      expect(read1, JSON.stringify(rig)?.slice(0, 40)).toEqual({
        place: 1,
        name: undefined,
        state: "unreadable",
        projects: [],
        more: false,
      });
    }
  });

  it("takes a right-to-left name, the longest name and the years 0000 and 9999", () => {
    const longest = "é".repeat(24);
    const rigs = read(
      online("מגדל"),
      online(longest, [
        project(
          100,
          [
            agent(1, { start: "0000-01-01T00:00Z" }),
            agent(2, { activity: "needs_you", needsSince: "9999-12-31T23:59:58Z" }),
          ],
          longest,
        ),
      ]),
      { name: "Copper Snipe", online: false, lastHeard: "0000-01-01T00:00:00Z" },
    );
    expect(rigs.map((rig) => rig.state)).toEqual(["online", "online", "offline"]);
    expect(rigs[1]?.projects[0]?.agents[0]?.start).toBe("0000-01-01T00:00Z");
  });
});

describe("IDs within a rig", () => {
  it("keeps the first of two equal ones, projects and agents alike", () => {
    const [rig] = read(
      online("Paper Tern", [
        project(100, [agent(1, { activity: "testing" }), agent(1, { activity: "idle" })]),
        project(100, [agent(2)], "Second"),
        project(101, [agent(1, { activity: "idle" }), agent(3)], "Third"),
      ]),
    );
    expect(rig?.projects.map((p) => [p.name, p.agents.map((a) => [a.id, a.activity])])).toEqual([
      ["Kite Fen", [[id(1), "testing"]]],
      ["Third", [[id(3), "testing"]]],
    ]);
  });

  it("leaves two rigs that use the same IDs apart", () => {
    const rigs = read(online("Paper Tern"), online("Spool Heron"));
    expect(rigs.map((rig) => rig.projects[0]?.agents[0]?.id)).toEqual([id(1), id(1)]);
  });

  it("takes a parent that is not there, or part of a circle, for no parent", () => {
    const parents = (agents: readonly WatchAgent[]) =>
      agents.map((a) => (a.parent === undefined ? 0 : Number.parseInt(a.parent, 16)));
    expect(parents(agentsOf(agent(1), helper(2, 1), helper(3, 9)))).toEqual([0, 1, 0]);
    expect(parents(agentsOf(helper(2, 2)))).toEqual([0]);
    expect(parents(agentsOf(helper(2, 3), helper(3, 4), helper(4, 2), helper(5, 2)))).toEqual([
      0, 0, 0, 2,
    ]);
    // A parent in another project is not there.
    const [rig] = read(
      online("Paper Tern", [project(100, [agent(1)]), project(101, [helper(2, 1)], "Second")]),
    );
    expect(rig?.projects[1]?.agents[0]?.parent).toBeUndefined();
  });

  it("says where a bound cut the list", () => {
    const cut = { ...project(100, [agent(1)]), more: true };
    const whole = online("Paper Tern");
    expect(read(online("Paper Tern", [cut]))[0]?.more).toBe(true);
    expect(read({ ...whole, state: { ...whole.state, more: true } })[0]?.more).toBe(true);
    expect(read(whole)[0]?.more).toBe(false);
  });
});
