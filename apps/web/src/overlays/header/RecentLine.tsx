import { useEffect, useMemo, useReducer, useRef, useSyncExternalStore } from "react";
import { describeChange } from "../../data/describe.ts";
import type { StoredEnvelope } from "../../data/domain.ts";
import { type Identities, identify } from "../../data/identity.ts";
import { useData } from "../../data/react.ts";
import { type Change, cityChanges } from "../../data/recent.ts";
import type { DataStore } from "../../data/store.ts";
import type { DescribedProject, ProjectsSource } from "../../wiring/agentWords.ts";
import { scopedAgents } from "../miniature/model.ts";
import { named } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
import { useDesktop } from "./desktop.ts";
import styles from "./header.module.css";
import { type PaintedChange, paceChange } from "./pace.ts";

/** How often the age moves on and a held sentence is looked at again. */
const TICK_MS = 250;
/** How many events seen on this page are kept, where the store keeps none. */
const SEEN = 50;

export interface RecentLineProps {
  readonly store: DataStore;
  /** Every project in view with its recent events, where the city keeps them. */
  readonly projects?: ProjectsSource | undefined;
}

/**
 * One recent change at the foot: its project, what happened and how long ago, in the presenter's
 * words. Where no recent events are kept, it tells only what this page has seen happen, and
 * nothing until then.
 */
export function RecentLine(props: RecentLineProps) {
  return useDesktop() ? <Line {...props} /> : null;
}

/** The one project of `store`, with what has happened since the page opened. */
function useOwnProject(store: DataStore): () => readonly DescribedProject[] {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const projectId = useData((s) => s.projectId, store);
  const seen = useRef<{ store: DataStore; projectId: string | null; events: StoredEnvelope[] }>({
    store,
    projectId,
    events: [],
  });
  if (seen.current.store !== store || seen.current.projectId !== projectId) {
    seen.current = { store, projectId, events: [] };
  }
  useEffect(
    () =>
      store.onEvent((event) => {
        seen.current.events = [...seen.current.events, event].slice(-SEEN);
        bump();
      }),
    [store],
  );
  return named(() => {
    const { state, attention } = store.getState();
    if (state === null) return [];
    return [{ projectId: state.projectId, state, attention, events: seen.current.events }];
  });
}

function Line({ store, projects }: RecentLineProps) {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const unsubscribe = projects?.subscribe?.(bump);
    const timer = setInterval(bump, TICK_MS);
    return () => {
      unsubscribe?.();
      clearInterval(timer);
    };
  }, [projects]);
  const settings = getSettingsStore();
  const { privacyMode } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  const own = useOwnProject(store);
  const source = (projects ?? own)();
  const kept = useRef<{
    tails: readonly unknown[];
    latest: Change | undefined;
    identities?: Identities;
  }>({ tails: [], latest: undefined });
  const tails = source.map((project) => project.events);
  if (
    tails.length !== kept.current.tails.length ||
    tails.some((tail, i) => tail !== kept.current.tails[i])
  ) {
    kept.current.tails = tails;
    kept.current.latest = cityChanges(tails.map((tail) => tail ?? [])).at(-1);
  }
  const painted = useRef<PaintedChange<Change> | undefined>(undefined);
  const { latest } = kept.current;
  painted.current =
    latest === undefined ? undefined : paceChange(painted.current, latest, performance.now());
  const change = painted.current?.change;
  const states = source.map((project) => project.state);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // Telling namesakes apart is slow and changes only with the sentence.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the states are read with the change.
  const identities = useMemo(() => {
    kept.current.identities = identify(
      states.flatMap(scopedAgents),
      timeZone,
      kept.current.identities,
    );
    return kept.current.identities;
  }, [change?.eventId, states.length]);
  if (change === undefined) return null;
  const project = source.find((one) => one.projectId === change.projectId);
  const sentence = describeChange(change, {
    now: store.now(),
    timeZone,
    privacy: privacyMode,
    identities,
    ...(project?.name === undefined ? {} : { projectName: project.name }),
  });
  return (
    <p className={styles.recent} data-testid="recent-line">
      <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 12h5M16 12h5" />
        <circle cx="12" cy="12" r="4" />
      </svg>
      <span>{sentence}</span>
    </p>
  );
}
