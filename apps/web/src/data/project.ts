import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

/** The project the city shows until the viewer picks another: the engine's built-in one. */
export const DEFAULT_PROJECT_ID = "unsorted";

export interface ProjectSelection {
  projectId: string;
  select(projectId: string): void;
}

/**
 * The project that project-scoped reads are of: the open panel's, History's and the completion
 * sounds'. The city itself shows every project; what limits it is `projectFilter`.
 */
export const projectSelection = createStore<ProjectSelection>()((set) => ({
  projectId: DEFAULT_PROJECT_ID,
  select: (projectId) => set((s) => (s.projectId === projectId ? s : { projectId })),
}));

/** One row of `GET /v1/projects`. */
export interface ProjectSummary {
  id: string;
  name: string;
  roots: string[];
  builtin: boolean;
  head: number;
  /** When the project's last event was stored (ISO 8601); null or absent when it has no events. */
  lastEventAt?: string | null;
}

const activityTime = (p: Pick<ProjectSummary, "lastEventAt">): number =>
  p.lastEventAt ? Date.parse(p.lastEventAt) : Number.NEGATIVE_INFINITY;

/** Whether `a` was active more recently than `b`: later lastEventAt, then higher head. */
export function moreRecent(
  a: Pick<ProjectSummary, "lastEventAt" | "head">,
  b: Pick<ProjectSummary, "lastEventAt" | "head">,
): boolean {
  const at = activityTime(a);
  const bt = activityTime(b);
  return at !== bt ? at > bt : a.head > b.head;
}

/** When each project last did anything, as the engine's list last said (M11.19). */
const listedTimes = new Map<string, string | null>();

export function noteListed(projects: readonly ProjectSummary[]): void {
  for (const project of projects) listedTimes.set(project.id, project.lastEventAt ?? null);
}

export const listedLastEventAt = (projectId: string): string | null =>
  listedTimes.get(projectId) ?? null;

/**
 * The project the city opens on: the viewer's remembered choice while it still exists, else the
 * user project with the most recent last event (ties and projects with no events fall back to
 * head), else Unsorted.
 */
export function pickDefaultProject(projects: ProjectSummary[], remembered: string | null): string {
  if (remembered !== null && projects.some((p) => p.id === remembered)) return remembered;
  let best: ProjectSummary | undefined;
  for (const p of projects) {
    if (!p.builtin && (best === undefined || moreRecent(p, best))) best = p;
  }
  return best?.id ?? DEFAULT_PROJECT_ID;
}

export function useCurrentProjectId(): string {
  return useStore(projectSelection, (s) => s.projectId);
}

export function selectProject(projectId: string): void {
  projectSelection.getState().select(projectId);
}

const FILTER_KEY = "taskville.filter";

/**
 * The header's filter (M11.19): the one project ordinary work is limited to, and the `selected`
 * project the engine is told about (#589 D1); null while all of them are shown.
 */
export const projectFilter = createStore<{ readonly projectId: string | null }>()(() => ({
  projectId: null,
}));

/** Chooses the filter and remembers it; null is all projects. */
export function filterProject(projectId: string | null): void {
  if (projectFilter.getState().projectId !== projectId) projectFilter.setState({ projectId });
  try {
    if (projectId === null) globalThis.localStorage.removeItem(FILTER_KEY);
    else globalThis.localStorage.setItem(FILTER_KEY, projectId);
  } catch {
    // Private mode or a full quota: the choice just is not remembered.
  }
}

/** Brings the remembered filter back; all projects where there is none to read. */
export function restoreFilter(): void {
  let projectId: string | null = null;
  try {
    projectId = globalThis.localStorage.getItem(FILTER_KEY);
  } catch {
    // Unreadable storage: all projects.
  }
  projectFilter.setState({ projectId });
}

export function useProjectFilter(): string | null {
  return useStore(projectFilter, (s) => s.projectId);
}

/**
 * Which project History opens (M11.19). The live city says, knowing the filter, who is open and
 * what changed last; without it History opens the project being read.
 */
export const recordingOf: {
  /** `signal` ends a choice that has to ask the engine first. */
  choose?: ((signal: AbortSignal) => string | undefined | Promise<string | undefined>) | undefined;
} = {};
