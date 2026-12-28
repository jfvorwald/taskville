import type { ProjectSummary } from "../../data/project.ts";

/** How many projects get a filter of their own; the rest are in a list beside them. */
export const FILTERS = 4;
/** Where the header is narrow. */
export const FEW_FILTERS = 3;

/** The built-in project holds nothing while the only event it has is its own creation. */
const unused = (p: ProjectSummary) => p.builtin && p.head <= 1;

const latest = (p: ProjectSummary) => (p.lastEventAt ? Date.parse(p.lastEventAt) : p.head);

/**
 * Which projects get a filter: the one shown, any with someone waiting, then the latest active.
 * The built-in project is left out while it holds nothing. In the listed order, so that none jumps
 * about.
 */
export function filtered(
  projects: readonly ProjectSummary[],
  current: string,
  needs: ReadonlyMap<string, number>,
  room = FILTERS,
): ProjectSummary[] {
  const wanted = (p: ProjectSummary) => (p.id === current ? 2 : needs.has(p.id) ? 1 : 0);
  const chosen = new Set(
    projects
      .filter((p) => wanted(p) > 0 || !unused(p))
      .sort((a, b) => wanted(b) - wanted(a) || latest(b) - latest(a))
      .slice(0, room),
  );
  return projects.filter((p) => chosen.has(p));
}

/** Whether a project with something in it got no filter, so that the list is needed too. */
export function leftOut(
  projects: readonly ProjectSummary[],
  chips: readonly ProjectSummary[],
): boolean {
  const shown = new Set(chips.map((p) => p.id));
  return projects.some((p) => !shown.has(p.id) && !unused(p));
}
