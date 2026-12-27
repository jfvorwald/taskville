import { describe, expect, it } from "vitest";
import type { ScopedAgent } from "../../src/data/cityTypes.ts";
import type { Agent, Session } from "../../src/data/domain.ts";
import { identify, projectNumber } from "../../src/data/identity.ts";

// M11.13: the short discriminator of a name (design "Short discriminator").

interface Make {
  readonly id: string;
  readonly name?: string;
  readonly folder?: string;
  /** "11:52:00" on the fixed day; no start when absent. */
  readonly started?: string;
  readonly title?: string;
  readonly project?: string;
  readonly kind?: Agent["kind"];
}

const stamp = (time: string) => `2026-10-30T${time}.000Z`;

function agent(m: Make): ScopedAgent {
  const projectId = m.project ?? "p";
  const session = {
    id: `s-${m.id}`,
    agentId: m.id,
    firstSeenAt: stamp("08:00:00"),
    startSeq: 1,
    ...(m.started === undefined ? {} : { startedAt: stamp(m.started) }),
    ...(m.folder === undefined ? {} : { workingDirectory: m.folder }),
    ...(m.title === undefined ? {} : { title: m.title }),
  } as unknown as Session;
  return {
    key: JSON.stringify([projectId, m.id]),
    projectId,
    agentId: m.id,
    agent: {
      id: m.id,
      kind: m.kind ?? "session",
      firstSeenAt: stamp("08:00:00"),
      ...(m.name === undefined ? {} : { displayName: m.name }),
    } as Agent,
    ...(m.kind === "subagent" ? {} : { session }),
    tools: [],
    requests: [],
  };
}

const named = (agents: readonly ScopedAgent[], previous?: ReturnType<typeof identify>) => {
  const identities = identify(agents, "UTC", previous);
  return agents.map((a) => {
    const found = identities.get(a.key);
    return found?.suffix === undefined ? found?.name : `${found.name} ${found.suffix}`;
  });
};

const ada = (id: string, over: Partial<Make> = {}) =>
  agent({ id, name: "Ada", folder: "/synthetic/kite", started: "11:52:00", ...over });

describe("identify", () => {
  it("adds nothing to a name only one person has", () => {
    expect(named([ada("1"), agent({ id: "2", name: "Bo" })])).toEqual(["Ada", "Bo"]);
  });

  it("uses the shortest unique folder suffix first", () => {
    const agents = [
      ada("1", { folder: "/a/x/kite" }),
      ada("2", { folder: "/a/y/kite" }),
      ada("3", { folder: "/a/shoal" }),
    ];
    expect(named(agents)).toEqual(["Ada x/kite", "Ada y/kite", "Ada shoal"]);
  });

  it("uses no folder that may not be shown (M11.37)", () => {
    const hidden = `/work/bearer\n${"a1B2c3D4e5".repeat(2)}`;
    const agents = [ada("1", { folder: hidden }), ada("2", { started: "11:53:00" })];
    expect(named(agents)).toEqual(["Ada 11:52", "Ada kite"]);
    expect(named([ada("1", { folder: "/work/a file" }), ada("2")])).toEqual([
      "Ada a file",
      "Ada kite",
    ]);
  });

  it("uses the local start time for the same folder", () => {
    const agents = [ada("1"), ada("2", { started: "11:53:00" })];
    expect(named(agents)).toEqual(["Ada 11:52", "Ada 11:53"]);
    const eastern = identify(agents, "America/New_York");
    expect(eastern.get(agents[0]?.key ?? "")?.suffix).toBe("07:52");
  });

  it("adds the folder where two folders share a minute", () => {
    const agents = [
      ada("1"),
      ada("2", { folder: "/synthetic/shoal" }),
      ada("3", { started: "11:53:00" }),
      ada("4", { folder: "/synthetic/shoal", started: "11:54:00" }),
    ];
    expect(named(agents)).toEqual(["Ada kite 11:52", "Ada shoal 11:52", "Ada 11:53", "Ada 11:54"]);
  });

  it("uses seconds for the same minute, then the title for the same second", () => {
    expect(named([ada("1"), ada("2", { started: "11:52:07" })])).toEqual([
      "Ada 11:52:00",
      "Ada 11:52:07",
    ]);
    expect(named([ada("1", { title: "Kites" }), ada("2", { title: "Sails" })])).toEqual([
      "Ada 11:52:00 · “Kites”",
      "Ada 11:52:00 · “Sails”",
    ]);
  });

  it("settles an exact tie with a stable suffix from the scoped ID", () => {
    const tie = [ada("1"), ada("2")];
    const first = named(tie);
    expect(new Set(first).size).toBe(2);
    for (const name of first) expect(name).toMatch(/^Ada #[0-9a-z]{3,}$/);
    expect(named([tie[1] as ScopedAgent, tie[0] as ScopedAgent])).toEqual([first[1], first[0]]);
  });

  it("never calls the first sight a start", () => {
    const agents = [
      agent({ id: "1", name: "Ada", folder: "/a" }),
      agent({ id: "2", name: "Ada", folder: "/a" }),
    ];
    for (const name of named(agents)) expect(name).not.toContain("08:00");
  });

  it("says Unknown for a missing name, apart from each other", () => {
    expect(named([agent({ id: "1", started: "11:52:00" })])).toEqual(["Unknown"]);
    const two = [agent({ id: "1", started: "11:52:00" }), agent({ id: "2", started: "11:53:00" })];
    expect(named(two)).toEqual(["Unknown 11:52", "Unknown 11:53"]);
  });

  it("tells same-named helpers apart", () => {
    const helpers = [
      agent({ id: "h1", name: "scout", kind: "subagent" }),
      agent({ id: "h2", name: "scout", kind: "subagent" }),
    ];
    expect(new Set(named(helpers)).size).toBe(2);
  });

  it("keeps suffixes through departures and filters, and extends only on collision", () => {
    const first = [ada("1"), ada("2", { started: "11:53:00" })];
    const one = identify(first, "UTC");
    // Its namesake left: the suffix stays.
    expect(named([first[0] as ScopedAgent], one)).toEqual(["Ada 11:52"]);
    // A newcomer that collides takes a longer one and leaves the others alone.
    const joined = [...first, ada("3", { folder: "/synthetic/shoal" })];
    expect(named(joined, one)).toEqual(["Ada 11:52", "Ada 11:53", "Ada shoal"]);
    const twin = named([...first, ada("3")], one);
    expect(twin.slice(0, 2)).toEqual(["Ada 11:52", "Ada 11:53"]);
    expect(twin[2]).toMatch(/^Ada #[0-9a-z]{3,}$/);
    // A person alone under a name gets a suffix once a second one has it.
    const alone = identify([ada("1")], "UTC");
    expect(named([ada("1"), ada("2", { started: "11:53:00" })], alone)).toEqual([
      "Ada 11:52",
      "Ada 11:53",
    ]);
  });

  it("derives suffixes again on a cold start", () => {
    const before = identify([ada("1"), ada("2", { started: "11:53:00" })], "UTC");
    expect(named([ada("1")], before)).toEqual(["Ada 11:52"]);
    expect(named([ada("1")])).toEqual(["Ada"]);
  });

  it("keeps a suffix where a shorter one would now do", () => {
    const before = identify([ada("1"), ada("2", { started: "11:53:00" })], "UTC");
    const newcomer = ada("3", { folder: "/synthetic/shoal" });
    expect(named([ada("1"), newcomer], before)).toEqual(["Ada 11:52", "Ada shoal"]);
  });

  it("gives each project one private number, whoever asks and in whatever order", () => {
    const harbour = ada("1", { project: "one-harbour" });
    const quay = ada("2", { project: "one-quay" });
    const numberIn = (agents: ScopedAgent[], of: ScopedAgent) =>
      identify(agents, "UTC").get(of.key)?.projectNumber;
    const first = numberIn([harbour], harbour);
    const second = numberIn([quay], quay);
    expect(second).not.toBe(first);
    expect([numberIn([quay, harbour], quay), numberIn([quay, harbour], harbour)]).toEqual([
      second,
      first,
    ]);
    expect(projectNumber("one-quay")).toBe(second);
  });

  it("numbers agents and projects in start order, and keeps the numbers", () => {
    const agents = [
      ada("late", { started: "11:55:00", project: "start-later" }),
      ada("early", { started: "11:50:00", project: "start-first" }),
    ];
    const first = identify(agents, "UTC");
    // Projects nobody has asked about yet: the next numbers of the page, in start order.
    const next = first.get((agents[1] as ScopedAgent).key)?.projectNumber as number;
    const numbers = (identities: typeof first, a: ScopedAgent) => [
      identities.get(a.key)?.projectNumber,
      identities.get(a.key)?.number,
    ];
    expect(agents.map((a) => numbers(first, a))).toEqual([
      [next + 1, 2],
      [next, 1],
    ]);
    const more = [ada("new", { started: "11:00:00", project: "start-new" }), ...agents];
    const second = identify(more, "UTC", first);
    expect(more.map((a) => numbers(second, a))).toEqual([
      [next + 2, 3],
      [next + 1, 2],
      [next, 1],
    ]);
    expect(identify([], "UTC", second).size).toBe(3);
  });

  it("masks and bounds what a suffix is made of", () => {
    const token = `ghp_${"a1B2c3D4e5".repeat(4)}`;
    const agents = [
      ada("1", { folder: `/a/${token}` }),
      ada("2", { folder: `/a/${"long".repeat(60)}‮` }),
    ];
    const [first, second] = named(agents) as [string, string];
    expect(first).not.toContain("a1B2c3D4e5");
    expect(second.length).toBeLessThan(80);
    expect(second).not.toMatch(/\p{Cf}/u);
  });
});
