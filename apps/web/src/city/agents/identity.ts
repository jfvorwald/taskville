// One colour for one project (M11.18, M11.30): its people's suits and rings, and every card, line,
// filter and list that says whose something is. Nothing else colours a person.

/**
 * The hues a project may have, in the order they are handed out: teal and violet first, so that two
 * projects are far apart, to colour blind eyes too (`projectHues.test.ts`). None of them is the red
 * of trouble or the amber of a request.
 */
export const PROJECT_HUES = ["#09ae82", "#b394f0", "#b3198a", "#657a29", "#1659f3"] as const;

/** The suit of somebody whose project is not known: nobody's colour. */
export const NO_PROJECT = "#8f9bb0";

/**
 * The colours after the projects in view change from `before` to `now`. A project that was there
 * keeps its colour. One that joins has its remembered colour if that is no more used than any,
 * else the first of the least used, so that two share only when there are more projects than
 * colours.
 */
export function assignColours(
  held: ReadonlyMap<string, number>,
  before: readonly string[],
  now: readonly string[],
): Map<string, number> {
  const next = new Map(held);
  const used = PROJECT_HUES.map(() => 0);
  const count = (index: number) => {
    used[index] = (used[index] ?? 0) + 1;
  };
  const stayed = new Set(before.filter((id) => now.includes(id) && held.has(id)));
  for (const id of stayed) count(held.get(id) as number);
  const joining = [...new Set(now)].filter((id) => !stayed.has(id)).sort();
  // Those with a colour of their own are seen to first, so that a stranger does not take it.
  joining.sort((a, b) => Number(held.has(b)) - Number(held.has(a)));
  for (const id of joining) {
    const least = Math.min(...used);
    let index = held.get(id);
    if (index === undefined || used[index] !== least) index = used.indexOf(least);
    next.set(id, index);
    count(index);
  }
  return next;
}

/** Numbered with `PROJECT_HUES`: what is remembered is a place in them. */
const COLOURS_KEY = "taskville.projectColours.2";
let colours: Map<string, number> | null = null;
/** The projects of the last list read, and those shown that no list has named. */
let listed: readonly string[] = [];
let unlisted: readonly string[] = [];

function remembered(): Map<string, number> {
  try {
    const kept: unknown = JSON.parse(globalThis.localStorage.getItem(COLOURS_KEY) ?? "[]");
    return new Map(
      (kept as [string, number][]).filter(([, index]) => PROJECT_HUES[index] !== undefined),
    );
  } catch {
    return new Map();
  }
}

function recolour(before: readonly string[], now: readonly string[]): Map<string, number> {
  colours = assignColours(colours ?? remembered(), before, now);
  try {
    globalThis.localStorage.setItem(COLOURS_KEY, JSON.stringify([...colours]));
  } catch {
    // Private mode, a full quota or no storage: the colours are not remembered.
  }
  return colours;
}

/** The projects there are now, as a list of them says. */
export function presentProjects(ids: readonly string[]): void {
  const before = [...listed, ...unlisted];
  listed = [...ids];
  unlisted = unlisted.filter((id) => !listed.includes(id));
  recolour(before, [...listed, ...unlisted]);
}

/** Forgets the colours of projects that are not to stay, where projects come and go (M12.06). */
export function forgetColoursOf(stays: (projectId: string) => boolean): void {
  listed = listed.filter(stays);
  unlisted = unlisted.filter(stays);
  if (colours === null) return;
  colours = new Map([...colours].filter(([projectId]) => stays(projectId)));
  try {
    globalThis.localStorage.setItem(COLOURS_KEY, JSON.stringify([...colours]));
  } catch {
    // Private mode, a full quota or no storage: there is nothing to take out.
  }
}

/** The project's colour, the same for everyone in it and in every state. */
export function projectColor(projectId: string): string {
  let index = colours?.get(projectId);
  if (!listed.includes(projectId) && !unlisted.includes(projectId)) {
    const before = [...listed, ...unlisted];
    unlisted = [...unlisted, projectId];
    index = recolour(before, [...before, projectId]).get(projectId);
  }
  return PROJECT_HUES[index ?? 0] as string;
}

/** Forgets what the page holds, as a new load of it does. For tests. */
export function forgetProjectColours(): void {
  colours = null;
  listed = [];
  unlisted = [];
}
