import { describe, expect, it } from "vitest";
import type { ProjectSummary } from "../../../src/data/project.ts";
import { filtered, leftOut } from "../../../src/overlays/project-picker/filtered.ts";

const project = (id: string, over: Partial<ProjectSummary> = {}): ProjectSummary => ({
  id,
  name: id,
  roots: [],
  builtin: false,
  head: 5,
  lastEventAt: null,
  ...over,
});
const ids = (projects: readonly ProjectSummary[]) => projects.map((p) => p.id);
/** The built-in project as the engine makes it: created, and nothing since. */
const unused = project("unsorted", { builtin: true, head: 1 });

describe("project filters", () => {
  it("leaves out the built-in project while only its creation is recorded", () => {
    const projects = [project("kite"), unused];
    expect(ids(filtered(projects, "kite", new Map()))).toEqual(["kite"]);
    expect(ids(filtered(projects, "unsorted", new Map()))).toEqual(["kite", "unsorted"]);
    expect(ids(filtered(projects, "kite", new Map([["unsorted", 1]])))).toEqual([
      "kite",
      "unsorted",
    ]);
    const used = [project("kite"), { ...unused, head: 2 }];
    expect(ids(filtered(used, "kite", new Map()))).toEqual(["kite", "unsorted"]);
  });

  it("keeps the current one and those waiting, then the latest active, in the listed order", () => {
    const at = (day: number) => ({ lastEventAt: `2026-12-0${day}T00:00:00.000Z` });
    const projects = [
      project("a", at(1)),
      project("b", at(2)),
      project("c", at(3)),
      project("d", at(4)),
      project("e", at(5)),
      project("f", at(6)),
    ];
    expect(ids(filtered(projects, "a", new Map([["b", 1]])))).toEqual(["a", "b", "e", "f"]);
  });

  it("offers the list only for a project that has something and got no filter", () => {
    expect(leftOut([project("kite"), unused], [project("kite")])).toBe(false);
    expect(leftOut([project("kite"), project("other")], [project("kite")])).toBe(true);
  });
});
