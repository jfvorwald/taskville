import type { AgentView } from "./types.ts";

// Stable colors from identity (ARCHITECTURE 2.1, 2.9). Nothing here reads state that changes
// during a run (activity, attention, display name for non-teammates), so a bot never changes
// color while it works. The hash is FNV-1a: tiny, fast, and the same in every browser.

export interface AgentColors {
  /** Body color, `#rrggbb`. */
  readonly body: string;
  /** Trim (scarf, cap band) color, `#rrggbb`. */
  readonly trim: string;
}

/** The text an agent's colors are derived from. */
export function identityKey(v: AgentView): string {
  if (v.kind === "teammate" && v.displayName !== undefined && v.teamId !== undefined) {
    return `team:${v.teamId}:${v.displayName}`;
  }
  if (v.sourceId !== undefined && v.sourceAgentId !== undefined) {
    return `${v.sourceId}:${v.sourceAgentId}`;
  }
  return `id:${v.id}`;
}

export function agentColors(v: AgentView): AgentColors {
  if (v.kind === "subagent") {
    // One bot per run: body by agent_type, trim by parent, so a family is easy to spot.
    const type = v.agentType ?? identityKey(v);
    return {
      body: colorFrom(`type:${type}`),
      trim:
        v.parentIdentity === undefined ? colorFrom(`trim:${type}`) : colorFrom(v.parentIdentity),
    };
  }
  const body = colorFrom(identityKey(v));
  if ((v.kind === "teammate" || v.kind === "lead") && v.teamId !== undefined) {
    return { body, trim: colorFrom(`scarf:${v.teamId}`) };
  }
  return { body, trim: colorFrom(`trim:${identityKey(v)}`) };
}

// One colour for one project (M11.18): its people's chest marks, and every card, line, filter and
// list that says whose something is. Hues far apart, none of them the red of trouble or the amber
// of a request.
export const PROJECT_HUES = ["#12b5a5", "#9b6cf7", "#e0559a", "#6aa827", "#2f86f0"] as const;

/**
 * The colours after the projects in view change from `before` to `now`. A project that was there
 * keeps its colour. One that joins has its remembered colour if that is no more used than any,
 * else the least used one, so that two share only when there are more projects than colours.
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
    if (index === undefined || used[index] !== least) {
      const from = fnv1a(id);
      index = used.map((_, i) => (from + i) % used.length).find((i) => used[i] === least) ?? 0;
    }
    next.set(id, index);
    count(index);
  }
  return next;
}

const COLOURS_KEY = "taskville.projectColours";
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

const HUE_MIN = 55;
const HUE_SPAN = 285;

function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

function colorFrom(text: string): string {
  const h = fnv1a(text);
  // Hue gets the high bits; saturation and lightness stay in a band that reads on every theme.
  // Red and amber mean "needs you" and "trouble" (ARCHITECTURE 2.2), so identity hues skip
  // [345, 50] and keep a margin inside the band for rounding to hex.
  const hue = HUE_MIN + ((h >>> 8) % HUE_SPAN);
  const sat = 55 + ((h >>> 4) & 0xf);
  const light = 48 + (h & 0xf) / 2;
  return hslToHex(hue, sat, light);
}

function hslToHex(h: number, s: number, l: number): string {
  const sf = s / 100;
  const lf = l / 100;
  const a = sf * Math.min(lf, 1 - lf);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = lf - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}
