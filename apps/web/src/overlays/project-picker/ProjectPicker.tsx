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
import { useWide } from "../header/desktop.ts";
import styles from "../header/header.module.css";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import { FEW_FILTERS, filtered, leftOut } from "./filtered.ts";
import { projectTint, publishProjectNames, useProjectLabel } from "./registry.ts";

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

export interface ProjectPickerProps {
  /**
   * Draw the projects as filters in a row, those with someone waiting marked; without it, one list
   * to choose from.
   */
  readonly filters?: readonly OtherProjectNeedsYou[] | undefined;
  /** The city shows every project at once, so that no filter is the one shown. */
  readonly everyProject?: boolean | undefined;
  /** Nothing to choose between is shown; the remembered project is chosen all the same. */
  readonly silent?: boolean | undefined;
  /** The row has more to say, as in History: where it is narrow, one filter less. */
  readonly crowded?: boolean | undefined;
}

/** The header's project switcher. Renders nothing until the app is paired. */
export function ProjectPicker(props: ProjectPickerProps = {}) {
  const secret = useOptionalSession();
  if (secret === null) return null;
  return <PairedProjectPicker {...props} secret={secret} />;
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

function PairedProjectPicker(props: ProjectPickerProps & { secret: string }) {
  const { secret, filters, everyProject = false, crowded = false, silent = false } = props;
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const currentProjectId = useCurrentProjectId();
  const called = useProjectLabel();
  const wide = useWide();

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
          {called(p.id, p.name)}
        </option>
      ))}
    </select>
  );

  if (silent) return null;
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
  const room = wide ? undefined : FEW_FILTERS - (crowded ? 1 : 0);
  const chips = filtered(all, currentProjectId, needs, room);
  return (
    <InteractiveRegion className={styles.filters} role="group" aria-label="Projects">
      {chips.map((p) => {
        const waiting = needs.get(p.id);
        const name = called(p.id, p.name);
        return (
          <button
            type="button"
            key={p.id}
            className={styles.filter}
            style={{ "--tv-project": projectTint(p.id) } as CSSProperties}
            aria-pressed={everyProject ? undefined : p.id === currentProjectId}
            title={name}
            aria-label={
              waiting === undefined
                ? undefined
                : `${name}: ${waiting} need${waiting === 1 ? "s" : ""} you`
            }
            onFocus={refresh}
            onClick={() => selectProject(p.id)}
          >
            <span className={styles.dot} aria-hidden="true" />
            <bdi>{name}</bdi>
            {waiting !== undefined && <span className={styles.waiting}>{waiting}</span>}
          </button>
        );
      })}
      {leftOut(projects, chips) && list("Project")}
    </InteractiveRegion>
  );
}
