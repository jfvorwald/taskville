import {
  type CSSProperties,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { selectionStore } from "../../city/interaction/selection.ts";
import {
  filterProject,
  noteListed,
  type ProjectSummary,
  pickDefaultProject,
  projectFilter,
  projectSelection,
  selectProject,
  useCurrentProjectId,
  useProjectFilter,
} from "../../data/project.ts";
import { useHistoryPresentation } from "../../history/ui/HistoryProvider.tsx";
import { SESSION_HEADER } from "../../pairing/pair.ts";
import { useOptionalSession } from "../../pairing/session.tsx";
import { ListSource } from "../agent-list/source.ts";
import type { OtherProjectNeedsYou } from "../header/attention.ts";
import { useNarrow, useWide } from "../header/desktop.ts";
import styles from "../header/header.module.css";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import { FittedRow } from "./FittedRow.tsx";
import { FEW_FILTERS, FILTERS, filtered, leftOut } from "./filtered.ts";
import { projectTint, publishProjectNames, useProjectLabel } from "./registry.ts";

const REMEMBERED_KEY = "taskville.project";
/** A name over this many characters may be shortened where the row is short of room. */
const LONG_NAME = 10;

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
  /**
   * The city shows every project at once: choosing limits it to one, choosing that again shows
   * all. Without it, as in a recording, choosing changes which project is shown.
   */
  readonly everyProject?: boolean | undefined;
  /** The row has more to say (History, or the way back): where it is narrow, one filter less. */
  readonly crowded?: boolean | undefined;
  /** What stands beside the filters: when it changes, they are fitted into the row again. */
  readonly beside?: string | undefined;
  /** The engine is not reached, so nothing is being read. */
  readonly offline?: boolean | undefined;
}

/** The way back from a filter, there for as long as one is on. */
export function AllProjects() {
  return (
    <InteractiveRegion>
      <button type="button" className={styles.chip} onClick={() => filterProject(null)}>
        All projects
      </button>
    </InteractiveRegion>
  );
}

const unfollowed = () => () => {};

/**
 * The pairing each city has had its default project for. A picker is mounted again when the page
 * crosses the desktop width, and must not move what is read or recorded then.
 */
const defaulted = new WeakMap<object, string>();

/** The city's own projects, as one string so that only a change of them renders. */
function useListed(): string {
  const listed = useContext(ListSource)?.listed;
  return useSyncExternalStore(listed?.subscribe ?? unfollowed, () =>
    JSON.stringify(
      (listed?.() ?? []).map((p) => [
        p.projectId,
        p.name ?? p.projectId,
        p.builtin ?? false,
        // Only whether anything was ever said matters here, so ordinary events render nothing.
        Math.min(p.state.head, 2),
      ]),
    ),
  );
}

/**
 * Of the projects offered, those the city has not read, each with what to say of it: one not read
 * has nobody who needs anything, and must not look like that. A page of one project has none.
 */
function useUnread(ids: readonly string[], offline: boolean): ReadonlyMap<string, string> {
  const listed = useContext(ListSource)?.listed;
  const unread = useSyncExternalStore(listed?.subscribe ?? unfollowed, () => {
    if (listed === undefined) return "[]";
    const read = new Set(listed().map((p) => p.projectId));
    return JSON.stringify(
      ids
        .filter((id) => !read.has(id))
        .map((id) => [id, !offline && listed.reading?.(id) ? "loading" : "not loaded"]),
    );
  });
  return new Map(JSON.parse(unread) as [string, string][]);
}

/** What was read, and whatever else the city holds: that can be chosen with no second read. */
function choices(read: ProjectSummary[], held: string): ProjectSummary[] {
  const heard = JSON.parse(held) as [string, string, boolean, number][];
  const heads = new Map(heard.map(([id, , , head]) => [id, head]));
  // The city may have heard of an event since the list was read: the higher head counts.
  const listed = read.map((p) => {
    const head = heads.get(p.id) ?? 0;
    return head > p.head ? { ...p, head } : p;
  });
  const known = new Set(read.map((p) => p.id));
  const added = heard
    .filter(([id]) => !known.has(id))
    .map(([id, name, builtin, head]) => ({ id, name, roots: [], builtin, head }));
  return [...listed, ...added];
}

/** The header's project filter. Renders nothing until the app is paired. */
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
  noteListed(projects);
  return projects;
}

function PairedProjectPicker(props: ProjectPickerProps & { secret: string }) {
  const { secret, filters, everyProject = false, crowded = false, offline = false } = props;
  const { beside = "" } = props;
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const currentProjectId = useCurrentProjectId();
  const filter = useProjectFilter();
  /** What looks chosen: the filter, or the one project that is shown. */
  const chosen = everyProject ? filter : currentProjectId;
  const called = useProjectLabel();
  const wide = useWide();
  const narrow = useNarrow();
  const listed = useListed();
  const city = useContext(ListSource)?.listed;
  // In a recording the choice is whose recording it is; the live filter stays as it was.
  const { openProject, mode, pending } = useHistoryPresentation();
  /** A recording asked for is the viewer's own choice of the project it is of. */
  const recording = useRef(false);
  recording.current = mode === "history" || pending;
  const offered = choices(projects, listed);
  const unread = useUnread(
    offered.map((p) => p.id),
    offline,
  );
  /** Projects the city holds that the list read from the engine does not: it is read again. */
  const missing = offered
    .slice(projects.length)
    .map((p) => p.id)
    .join("\n");

  useEffect(() => {
    const controller = new AbortController();
    // Every change of the project read from here on is remembered, including changes made while
    // the list is still loading. The fetched default applies only when nothing else chose one.
    let viewerChose = false;
    let applyingDefault = false;
    const unsubscribe = projectSelection.subscribe((state, previous) => {
      if (state.projectId === previous.projectId || applyingDefault) return;
      viewerChose = true;
      if (city !== undefined) defaulted.set(city, secret);
      remember(state.projectId);
    });
    void (async () => {
      try {
        const list = await fetchProjects(secret, controller.signal);
        if (list === null || controller.signal.aborted) return;
        setProjects(list);
        const open = selectionStore.getSnapshot() !== null;
        const applied = city !== undefined && defaulted.get(city) === secret;
        if (city !== undefined) defaulted.set(city, secret);
        const unchosen = !viewerChose && !open && !recording.current;
        if (!applied && unchosen && projectFilter.getState().projectId === null) {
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
  }, [secret, city]);

  // Projects added with the CLI while the page is open show up the next time the picker is used.
  const refresh = () => {
    void fetchProjects(secret)
      .then((list) => {
        if (list !== null) setProjects(list);
      })
      .catch(() => {});
  };

  // A project made while the page is open can be chosen at once, also where there was no picker.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` reads only the session.
  useEffect(() => {
    if (missing !== "") refresh();
  }, [missing]);

  const choose = (projectId: string) => {
    if (!everyProject) openProject(projectId);
    else filterProject(projectId === "" || projectId === filter ? null : projectId);
  };

  const list = (label: string, spare = false) => (
    <select
      className={styles.picker}
      data-spare={spare || undefined}
      aria-label={label}
      value={chosen ?? ""}
      onFocus={refresh}
      onChange={(event) => choose(event.target.value)}
    >
      {/* Said short where the row has no room for it whole. */}
      {everyProject && <option value="">{narrow ? "All" : "All projects"}</option>}
      {offered.map((p) => (
        <option key={p.id} value={p.id}>
          {called(p.id, p.name)}
          {unread.has(p.id) && ` (${unread.get(p.id)})`}
        </option>
      ))}
    </select>
  );

  if (filters === undefined) {
    return offered.length === 0 ? null : <InteractiveRegion>{list("Project")}</InteractiveRegion>;
  }
  const needs = new Map(filters.map((other) => [other.projectId, other.needsYou]));
  // Someone may wait in a project added since the list was read, or before it was.
  const known = new Set(offered.map((p) => p.id));
  const all = [
    ...offered,
    ...filters
      .filter((other) => !known.has(other.projectId))
      .map(({ projectId, name }) => ({ id: projectId, name, roots: [], builtin: false, head: 1 })),
  ];
  const most = wide ? FILTERS : FEW_FILTERS - (crowded ? 1 : 0);
  const chips = (room: number) => filtered(all, chosen ?? "", needs, Math.max(1, room));
  const words = chips(most).map((p) => [called(p.id, p.name), unread.get(p.id), needs.get(p.id)]);
  return (
    <FittedRow
      className={styles.filters}
      role="group"
      aria-label="Projects"
      most={most}
      // One filter beside Taskville's name, then without it, then with its own name cut.
      least={-1}
      watch={JSON.stringify([beside, chosen, words])}
    >
      {(room) => (
        <>
          {chips(room).map((p) => {
            const note = unread.get(p.id);
            // Of a project that was not read, no count is shown: it could only be short.
            const waiting = note === undefined ? needs.get(p.id) : undefined;
            const said =
              waiting === undefined ? note : `${waiting} need${waiting === 1 ? "s" : ""} you`;
            const name = called(p.id, p.name);
            return (
              <button
                type="button"
                key={p.id}
                className={styles.filter}
                style={{ "--tv-project": projectTint(p.id) } as CSSProperties}
                aria-pressed={p.id === chosen}
                title={name}
                data-long={name.length > LONG_NAME || undefined}
                data-tight={room < 1 || undefined}
                data-last={room < 0 || undefined}
                aria-label={said === undefined ? undefined : `${name}: ${said}`}
                onFocus={refresh}
                onClick={() => choose(p.id)}
              >
                <span className={styles.dot} aria-hidden="true" />
                <bdi>{name}</bdi>
                {/* A real space: a flex box draws none, but what is read as the chip's text has one. */}
                {said !== undefined && " "}
                {note !== undefined && <span className={styles.unread}>{note}</span>}
                {waiting !== undefined && <span className={styles.waiting}>{waiting}</span>}
              </button>
            );
          })}
          {/* Always in the page, and drawn while it has the focus: it would lose it otherwise, also
              when it is only gone while the row is measured. */}
          {list("Project", !leftOut(offered, chips(room)))}
          {/* The first choice of the list is the same way back, where the row has no room for both. */}
          {everyProject && filter !== null && (room >= 0 || !leftOut(offered, chips(room))) && (
            <AllProjects />
          )}
        </>
      )}
    </FittedRow>
  );
}
