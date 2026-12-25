import type { DescribedProject, ProjectsSource } from "../../wiring/agentWords.ts";

// M11.18: what the overlays know of each project: the names the picker read from
// `GET /v1/projects`, and the colour its cards, lines and filter carry.

let names: ReadonlyMap<string, string> = new Map();

export function publishProjectNames(projects: readonly { id: string; name: string }[]): void {
  names = new Map(projects.map((project) => [project.id, project.name]));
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
