import { type CSSProperties, useEffect, useState } from "react";
import {
  type ProjectSummary,
  pickDefaultProject,
  projectSelection,
  selectProject,
  useCurrentProjectId,
} from "../../data/project.ts";
import { SESSION_HEADER } from "../../pairing/pair.ts";
import { useOptionalSession } from "../../pairing/session.tsx";
import type { OtherProjectNeedsYou } from "../header/attention.ts";
import styles from "../header/header.module.css";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import { projectTint, publishProjectNames } from "./registry.ts";

const REMEMBERED_KEY = "taskville.project";

function readRemembered(): string | null {
  try {
    return window.localStorage.getItem(REMEMBERED_KEY);
  } catch {
    return null;
  }
}

function remember(projectId: string): void {
  try {
    window.localStorage.setItem(REMEMBERED_KEY, projectId);
  } catch {
    // Private mode or a full quota: the choice just is not remembered.
  }
}

/** How many projects get a filter of their own; the rest are in a list beside them. */
const FILTERS = 4;

export interface ProjectPickerProps {
  /**
   * Draw the projects as filters in a row, those with someone waiting marked; without it, one list
   * to choose from.
   */
  readonly filters?: readonly OtherProjectNeedsYou[] | undefined;
}

/** The header's project switcher. Renders nothing until the app is paired. */
export function ProjectPicker({ filters }: ProjectPickerProps = {}) {
  const secret = useOptionalSession();
  return secret === null ? null : <PairedProjectPicker secret={secret} filters={filters} />;
}

/**
 * Which projects get a filter: the one shown, any with someone waiting, then the latest active.
 * The built-in project is left out while it holds nothing. In the registry's order, so that none
 * jumps about.
 */
function filtered(
  projects: readonly ProjectSummary[],
  current: string,
  needs: ReadonlyMap<string, number>,
): ProjectSummary[] {
  const wanted = (p: ProjectSummary) => (p.id === current ? 2 : needs.has(p.id) ? 1 : 0);
  const latest = (p: ProjectSummary) => (p.lastEventAt ? Date.parse(p.lastEventAt) : p.head);
  const chosen = new Set(
    projects
      .filter((p) => wanted(p) > 0 || !(p.builtin && p.head === 0))
      .sort((a, b) => wanted(b) - wanted(a) || latest(b) - latest(a))
      .slice(0, FILTERS),
  );
  return projects.filter((p) => chosen.has(p));
}

async function fetchProjects(
  secret: string,
  signal?: AbortSignal,
): Promise<ProjectSummary[] | null> {
  const response = await globalThis.fetch("/v1/projects", {
    headers: { [SESSION_HEADER]: secret },
    signal: signal ?? null,
  });
  if (!response.ok) return null;
  const { projects } = (await response.json()) as { projects: ProjectSummary[] };
  publishProjectNames(projects);
  return projects;
}

function PairedProjectPicker({ secret, filters }: ProjectPickerProps & { secret: string }) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const currentProjectId = useCurrentProjectId();

  useEffect(() => {
    const controller = new AbortController();
    // Every change from here on (picker, chip, Back to Unsorted) is the viewer's and is
    // remembered, including changes made while the list is still loading. The fetched default
    // applies only when the viewer made no choice at all before it arrived.
    let viewerChose = false;
    let applyingDefault = false;
    const unsubscribe = projectSelection.subscribe((state, previous) => {
      if (state.projectId === previous.projectId || applyingDefault) return;
      viewerChose = true;
      remember(state.projectId);
    });
    void (async () => {
      try {
        const list = await fetchProjects(secret, controller.signal);
        if (list === null || controller.signal.aborted) return;
        setProjects(list);
        if (!viewerChose) {
          applyingDefault = true;
          selectProject(pickDefaultProject(list, readRemembered()));
          applyingDefault = false;
        }
      } catch {
        // The city stays on its current project; the picker stays empty.
      }
    })();
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [secret]);

  // Projects added with the CLI while the page is open show up the next time the picker is used.
  const refresh = () => {
    void fetchProjects(secret)
      .then((list) => {
        if (list !== null) setProjects(list);
      })
      .catch(() => {});
  };

  const list = (label: string) => (
    <select
      className={styles.picker}
      aria-label={label}
      value={currentProjectId}
      onFocus={refresh}
      onChange={(event) => selectProject(event.target.value)}
    >
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );

  if (filters === undefined) {
    return projects.length === 0 ? null : <InteractiveRegion>{list("Project")}</InteractiveRegion>;
  }
  const needs = new Map(filters.map((other) => [other.projectId, other.needsYou]));
  // Someone may wait in a project added since the list was read, or before it was.
  const known = new Set(projects.map((p) => p.id));
  const all = [
    ...projects,
    ...filters
      .filter((other) => !known.has(other.projectId))
      .map(({ projectId, name }) => ({ id: projectId, name, roots: [], builtin: false, head: 1 })),
  ];
  const chips = filtered(all, currentProjectId, needs);
  return (
    <InteractiveRegion className={styles.filters} role="group" aria-label="Projects">
      {chips.map((p) => {
        const waiting = needs.get(p.id);
        return (
          <button
            type="button"
            key={p.id}
            className={styles.filter}
            style={{ "--tv-project": projectTint(p.id) } as CSSProperties}
            aria-pressed={p.id === currentProjectId}
            aria-label={
              waiting === undefined
                ? undefined
                : `${p.name}: ${waiting} need${waiting === 1 ? "s" : ""} you`
            }
            onFocus={refresh}
            onClick={() => selectProject(p.id)}
          >
            <span className={styles.dot} aria-hidden="true" />
            <bdi>{p.name}</bdi>
            {waiting !== undefined && <span className={styles.waiting}>{waiting}</span>}
          </button>
        );
      })}
      {projects.length > chips.length && list("Project")}
    </InteractiveRegion>
  );
}
