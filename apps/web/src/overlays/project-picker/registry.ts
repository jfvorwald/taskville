import type { DescribedProject, ProjectsSource } from "../../wiring/agentWords.ts";

// M11.18: the project names the picker read from `GET /v1/projects`, for the cards of a view
// whose store holds one project's state and not its name.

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
