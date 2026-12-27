import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assignColours,
  forgetProjectColours,
  PROJECT_HUES,
  presentProjects,
  projectColor,
} from "../../../src/city/agents/identity.ts";
import {
  projectTint,
  publishProjectNames,
  TINTS,
} from "../../../src/overlays/project-picker/registry.ts";

// M11.18: one colour for one project, wherever it is shown. All data is synthetic.

const none: ReadonlyMap<string, number> = new Map();
const many = ["harbour", "kite", "lantern", "meadow", "orchard"];
const listed = (ids: string[]) => ids.map((id) => ({ id, name: id }));

afterEach(() => {
  forgetProjectColours();
  vi.unstubAllGlobals();
});

describe("assignColours", () => {
  it("shares no colour while there are colours enough", () => {
    expect(new Set(assignColours(none, [], many).values()).size).toBe(PROJECT_HUES.length);
    const six = assignColours(none, [], [...many, "quartz"]);
    expect(new Set(six.values()).size).toBe(PROJECT_HUES.length);
  });

  it("never changes a project's colour when another joins, also one that sorts before it", () => {
    const first = assignColours(none, [], ["kite", "lantern"]);
    const then = assignColours(first, ["kite", "lantern"], ["aaa", "kite", "lantern"]);
    expect(then.get("kite")).toBe(first.get("kite"));
    expect(then.get("lantern")).toBe(first.get("lantern"));
  });

  it("never changes a project's colour when another leaves, and uses what that one freed", () => {
    const all = assignColours(none, [], many);
    const fewer = many.slice(1);
    const without = assignColours(all, many, fewer);
    for (const id of fewer) expect(without.get(id)).toBe(all.get(id));
    const joined = assignColours(without, fewer, [...fewer, "quartz"]);
    expect(joined.get("quartz")).toBe(all.get("harbour"));
    // The one that left comes back: it, not a project that stayed, takes what is free.
    const present = [...fewer, "quartz"];
    const swapped = assignColours(joined, present, ["harbour", "quartz", ...fewer.slice(1)]);
    for (const id of ["quartz", ...fewer.slice(1)]) expect(swapped.get(id)).toBe(joined.get(id));
    expect(
      new Set(["harbour", "quartz", ...fewer.slice(1)].map((id) => swapped.get(id))).size,
    ).toBe(PROJECT_HUES.length);
  });
});

describe("one colour everywhere", () => {
  it("is the chest mark's colour and the hue of the card's tint", () => {
    publishProjectNames(listed(many));
    for (const id of many) {
      expect(TINTS).toContain(projectColor(id));
      expect(projectTint(id)).toContain(projectColor(id));
    }
    expect(new Set(many.map(projectColor)).size).toBe(many.length);
  });

  it("does not move when the list is read, or a project is shown before it is", () => {
    const early = projectColor("kite");
    publishProjectNames(listed(["aaa", "kite", "lantern"]));
    expect(projectColor("kite")).toBe(early);
    presentProjects(["kite", "lantern"]);
    expect(projectColor("kite")).toBe(early);
  });

  it("is remembered by the page's next load", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
    });
    publishProjectNames(listed(["kite", "lantern"]));
    const told = ["kite", "lantern"].map(projectColor);
    forgetProjectColours();
    publishProjectNames(listed(["aaa", "lantern", "kite"]));
    expect(["kite", "lantern"].map(projectColor)).toEqual(told);
  });

  // M11.30: a number remembered before the hues were put in their order means another hue now.
  it("starts at the first hue, whatever was remembered of the hues before these", () => {
    const old = JSON.stringify([["kite", 4]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key === "taskville.projectColours" ? old : null),
      setItem: () => {},
    });
    publishProjectNames(listed(["kite"]));
    expect(projectColor("kite")).toBe(PROJECT_HUES[0]);
  });
});
