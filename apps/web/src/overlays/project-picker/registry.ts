import { useSyncExternalStore } from "react";
import { PROJECT_HUES, presentProjects, projectColor } from "../../city/agents/identity.ts";
import { projectNumber } from "../../data/identity.ts";
import type { DescribedProject, ProjectsSource } from "../../wiring/agentWords.ts";
import { getSettingsStore } from "../settings/store.ts";

// M11.18: what the overlays know of each project: the names the picker read from
// `GET /v1/projects`, and the colour its cards, lines and filter carry.

let names: ReadonlyMap<string, string> = new Map();

export function publishProjectNames(projects: readonly { id: string; name: string }[]): void {
  names = new Map(projects.map((project) => [project.id, project.name]));
  presentProjects(projects.map((project) => project.id));
}

/** The name the engine's list gave the project, where it has been read. */
export const projectNameOf = (projectId: string): string | undefined => names.get(projectId);

/** What a project may be called: under privacy its number, never its name. */
export function projectLabel(projectId: string, name: string, privacy: boolean): string {
  return privacy ? `Project ${projectNumber(projectId)}` : name;
}

/** `projectLabel` as things are now, rendering again when privacy changes. */
export function useProjectLabel(): (projectId: string, name: string) => string {
  const settings = getSettingsStore();
  const privacy = useSyncExternalStore(
    settings.subscribe,
    () => settings.getSnapshot().privacyMode,
  );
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

/** The hues a project may have: the city's own, which its chest marks carry. */
export const TINTS = PROJECT_HUES;

/** Half the hue and half the theme's text, which reads on every theme's surface. */
const SHARE = 0.5;

/** What `color-mix` in sRGB gives for a tint over the theme's text colour. */
export const mixed = (tint: readonly number[], text: readonly number[]): number[] =>
  tint.map((channel, i) => SHARE * channel + (1 - SHARE) * (text[i] ?? 0));

/** The project's colour as the overlays draw it, for text and marks alike. */
export function projectTint(projectId: string): string {
  return `color-mix(in srgb, ${projectColor(projectId)} ${SHARE * 100}%, var(--tv-text))`;
}
