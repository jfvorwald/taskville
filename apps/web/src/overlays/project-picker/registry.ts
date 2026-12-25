import { useSyncExternalStore } from "react";
import type { DescribedProject, ProjectsSource } from "../../wiring/agentWords.ts";
import { getSettingsStore } from "../settings/store.ts";

// M11.18: what the overlays know of each project: the names the picker read from
// `GET /v1/projects`, and the colour its cards, lines and filter carry.

let names: ReadonlyMap<string, string> = new Map();

export function publishProjectNames(projects: readonly { id: string; name: string }[]): void {
  names = new Map(projects.map((project) => [project.id, project.name]));
}

let numbers: ReadonlyMap<string, number> = new Map();
const listeners = new Set<() => void>();

/** The numbers the cards give projects, which is all a project is called under privacy. */
export function publishProjectNumbers(
  identities: Iterable<{ readonly projectId: string; readonly projectNumber: number }>,
): void {
  const next = new Map(numbers);
  for (const { projectId, projectNumber } of identities) next.set(projectId, projectNumber);
  if (next.size === numbers.size && [...next].every(([id, n]) => numbers.get(id) === n)) return;
  numbers = next;
  for (const listener of [...listeners]) listener();
}

/** A project's number: the cards', or, for one with nobody in it, one after all of theirs. */
function numberOf(projectId: string): number {
  const own = numbers.get(projectId);
  if (own !== undefined) return own;
  const rest = [...names.keys()].filter((id) => !numbers.has(id));
  const at = rest.indexOf(projectId);
  return Math.max(0, ...numbers.values()) + 1 + (at < 0 ? rest.length : at);
}

/** What a project may be called: under privacy its number, never its name. */
export function projectLabel(projectId: string, name: string, privacy: boolean): string {
  return privacy ? `Project ${numberOf(projectId)}` : name;
}

const subscribeNumbers = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** `projectLabel` as things are now, rendering again when privacy or a number changes. */
export function useProjectLabel(): (projectId: string, name: string) => string {
  const settings = getSettingsStore();
  const privacy = useSyncExternalStore(
    settings.subscribe,
    () => settings.getSnapshot().privacyMode,
  );
  useSyncExternalStore(subscribeNumbers, () => numbers);
  return (projectId, name) => projectLabel(projectId, name, privacy);
}

/** `source` with each unnamed project named; the same objects while nothing in them changed. */
export function named(source: ProjectsSource): ProjectsSource {
  const made = new WeakMap<DescribedProject, DescribedProject>();
  return () =>
    source().map((project) => {
      const name = names.get(project.projectId);
      if (project.name !== undefined || name === undefined) return project;
      let held = made.get(project);
      if (held === undefined || held.name !== name) {
        held = { ...project, name };
        made.set(project, held);
      }
      return held;
    });
}

/**
 * Hues far apart, none of them the red of trouble or the amber of a request. The city's own marks
 * come from the project's ID and two of them can all but match, so the overlays have their own.
 */
export const TINTS = ["#12b5a5", "#9b6cf7", "#e0559a", "#6aa827", "#2f86f0"] as const;

/** Half the hue and half the theme's text, which reads on every theme's surface. */
const SHARE = 0.5;

/** What `color-mix` in sRGB gives for a tint over the theme's text colour. */
export const mixed = (tint: readonly number[], text: readonly number[]): number[] =>
  tint.map((channel, i) => SHARE * channel + (1 - SHARE) * (text[i] ?? 0));

/** Known projects take the tints in the order of their IDs, so that no two neighbours share one. */
export function projectTint(projectId: string): string {
  const known = [...names.keys()].sort().indexOf(projectId);
  const index =
    known >= 0 ? known : [...projectId].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  const tint = TINTS[index % TINTS.length] as string;
  return `color-mix(in srgb, ${tint} ${SHARE * 100}%, var(--tv-text))`;
}
