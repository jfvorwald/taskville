import {
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { Surface } from "../../data/capabilities.ts";
import { RECENT_LIMIT } from "../../data/city.ts";
import { changeParts, type DescriptionOptions } from "../../data/describe.ts";
import { type StoredEnvelope, storedEnvelopeSchema } from "../../data/domain.ts";
import { identifyOnPage, scopedAgents } from "../../data/naming.ts";
import { useData } from "../../data/react.ts";
import { type Change, cityChanges } from "../../data/recent.ts";
import type { DataStore } from "../../data/store.ts";
import { SESSION_HEADER } from "../../pairing/pair.ts";
import { useOptionalSession } from "../../pairing/session.tsx";
import type { DescribedProject, ProjectsSource } from "../../wiring/agentWords.ts";
import { named, useProjectLabel } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
import { useDesktop } from "./desktop.ts";
import styles from "./header.module.css";
import { type PaintedChange, paceChange } from "./pace.ts";

/** How often the age moves on. A held sentence has its own timer. */
const TICK_MS = 1000;
/** The design's words for a record that holds nothing, and for one that cannot be read. */
const NOTHING = "No recent changes";

/** What to do first where nobody is in the city, with the commands the list of agents names. */
const FIRST = (
  <>
    No agents yet. Run <code>taskville demo</code>, or <code>taskville init</code> in a project.
  </>
);
const UNREAD = "Recent activity unavailable";

export interface RecentLineProps {
  /** Under the desktop size the line stands in the list under the city. */
  readonly everySize?: boolean | undefined;
  readonly store: DataStore;
  /** Every project in view with its recent events, where the city keeps them. */
  readonly projects?: ProjectsSource | undefined;
  /** `store` holds a recording: nothing of the live record is read into it. */
  readonly replay?: boolean | undefined;
  /** The project the header's filter limits the city to: only its changes are told. */
  readonly only?: string | null | undefined;
  /** What the page is: a watch is given no recorded text. */
  readonly surface: Surface;
}

/**
 * One recent change at the foot: its project, what happened and how long ago, in the presenter's
 * words. An ordinary page reads its project's latest recorded events once, then follows what it
 * sees happen.
 */
export function RecentLine(props: RecentLineProps) {
  const desktop = useDesktop();
  return desktop || props.everySize === true ? <Line {...props} /> : null;
}

interface Tail {
  readonly status: NonNullable<DescribedProject["recent"]>;
  readonly events: readonly StoredEnvelope[];
}

const LOADING: Tail = { status: "loading", events: [] };

/**
 * The events that follow one another without a break up to the latest. Nothing is joined across a
 * hole: a turn may have ended in it.
 */
function unbroken(events: readonly StoredEnvelope[]): readonly StoredEnvelope[] {
  let from = events.length - 1;
  while (
    from > 0 &&
    events[from - 1]?.ingestSequence === (events[from] as StoredEnvelope).ingestSequence - 1
  ) {
    from -= 1;
  }
  return from <= 0 ? events : events.slice(from);
}

/**
 * The latest recorded events of the store's project: one bounded read of its live timeline, and
 * another each time `missed` counts events the page did not receive. `reached` takes the sequence
 * the read goes up to.
 */
function useTail(
  store: DataStore,
  wanted: boolean,
  reached: RefObject<number | undefined>,
  missed: number,
): Tail {
  const secret = useOptionalSession();
  const projectId = useData((s) => s.state?.projectId, store);
  const [held, setHeld] = useState<{ of: string; store: DataStore; tail: Tail }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: each miss asks for a new read.
  useEffect(() => {
    const head = store.getState().state?.head;
    if (!wanted || secret === null || projectId === undefined || head === undefined) return;
    const keep = (tail: Tail) => setHeld({ of: projectId, store, tail });
    reached.current = head;
    if (head === 0) {
      keep({ status: "read", events: [] });
      return;
    }
    const from = Math.max(1, head - RECENT_LIMIT + 1);
    const timeline = encodeURIComponent(`live:${projectId}`);
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await globalThis.fetch(
          `/v1/timelines/${timeline}/events?from=${from}&to=${head}&limit=${RECENT_LIMIT}`,
          { headers: { [SESSION_HEADER]: secret }, signal: controller.signal },
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const { events } = (await response.json()) as { events: unknown[] };
        const read = events
          .map((event) => storedEnvelopeSchema.parse(event))
          .filter((event) => event.projectId === projectId && event.ingestSequence <= head);
        keep({ status: "read", events: read });
      } catch {
        if (!controller.signal.aborted) keep({ status: "unavailable", events: [] });
      }
    })();
    return () => controller.abort();
  }, [store, projectId, secret, wanted, reached, missed]);
  return held !== undefined && held.of === projectId && held.store === store ? held.tail : LOADING;
}

const MARKER = ":activity.started";

/**
 * The call an activity marker stands for. The Claude Code and Codex adapters name each event of one
 * hook `<hook>:<type>`, which is the only evidence that a start and a marker belong together. Any
 * other marker names only its kind of work.
 */
function markedCall(events: readonly StoredEnvelope[], change: Change): DescriptionOptions["call"] {
  if (change.kind !== "activity.started") return undefined;
  const marker = events.findLast((event) => event.eventId === change.eventId);
  if (marker === undefined || !marker.sourceEventId.endsWith(MARKER)) return undefined;
  const start = `${marker.sourceEventId.slice(0, -MARKER.length)}:tool_call.started`;
  const call = events.findLast(
    (event) => event.sourceId === marker.sourceId && event.sourceEventId === start,
  );
  if (call?.type !== "tool_call.started" || call.ingestSequence > marker.ingestSequence) {
    return undefined;
  }
  // An import can give any ID: one hook speaks of one agent in one session.
  if (call.agentId !== marker.agentId || call.sessionId !== marker.sessionId) return undefined;
  return { ...call.payload, filePaths: call.payload.filePaths ?? [] };
}

/** The one project of `store`: what was recorded, then what has happened since. */
function useOwnProject(store: DataStore, live: boolean): () => readonly DescribedProject[] {
  const projectId = useData((s) => s.projectId, store);
  const [seen, setSeen] = useState<readonly StoredEnvelope[]>([]);
  /** The latest sequence the page has, by an event or by a read. */
  const reached = useRef<number | undefined>(undefined);
  const [missed, skipped] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    setSeen([]);
    reached.current = undefined;
    return store.onEvent((event) => {
      if (reached.current !== undefined) {
        if (event.ingestSequence > reached.current + 1) skipped();
        reached.current = Math.max(reached.current, event.ingestSequence);
      }
      setSeen((events) => [...events, event].slice(-RECENT_LIMIT));
    });
  }, [store]);
  const tail = useTail(store, live, reached, missed);
  // A snapshot moves the head without telling its events.
  const head = useData((s) => s.state?.head, store);
  useEffect(() => {
    if (head !== undefined && reached.current !== undefined && head > reached.current) skipped();
  }, [head]);
  const events = useMemo(() => {
    const last = tail.events.at(-1)?.ingestSequence ?? 0;
    const since = seen.filter(
      (event) => event.projectId === projectId && event.ingestSequence > last,
    );
    return [...tail.events, ...since];
  }, [tail, seen, projectId]);
  return named(() => {
    const { state, attention } = store.getState();
    if (state === null) return [];
    const recent = live ? tail.status : "read";
    return [{ projectId: state.projectId, state, attention, events, recent }];
  });
}

function Line(props: RecentLineProps) {
  const { store, projects, replay = false, only = null, surface } = props;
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
  const own = useOwnProject(store, projects === undefined && !replay);
  const called = useProjectLabel();
  const everyone = (projects ?? own)();
  // Names are told apart among everyone; what happened is told of what is shown.
  const source = only === null ? everyone : everyone.filter((one) => one.projectId === only);
  const kept = useRef<{
    tails: readonly unknown[];
    latest: Change | undefined;
  }>({ tails: [], latest: undefined });
  const tails = source.map((project) => project.events);
  if (
    tails.length !== kept.current.tails.length ||
    tails.some((tail, i) => tail !== kept.current.tails[i])
  ) {
    kept.current.tails = tails;
    kept.current.latest = cityChanges(tails.map((tail) => unbroken(tail ?? []))).at(-1);
  }
  const painted = useRef<PaintedChange<Change> | undefined>(undefined);
  // Another filter is another line: the sentence held of the last one is let go at once.
  const of = useRef(only);
  if (of.current !== only) {
    of.current = only;
    painted.current = undefined;
  }
  const { latest } = kept.current;
  painted.current =
    latest === undefined ? undefined : paceChange(painted.current, latest, performance.now());
  const change = painted.current?.change;
  // A held sentence gives way when it is due, not at the tick that follows.
  const dueAt = painted.current?.dueAt;
  useEffect(() => {
    if (dueAt === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    // Rounded up, and asked again where the timer still ran before its time.
    const wait = () => {
      timer = setTimeout(
        () => (performance.now() < dueAt ? wait() : bump()),
        Math.ceil(dueAt - performance.now()),
      );
    };
    wait();
    return () => clearTimeout(timer);
  }, [dueAt]);
  const states = everyone.map((project) => project.state);
  const [timeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  // Telling namesakes apart is slow and changes only with the sentence.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the states are read with the change.
  const identities = useMemo(
    () => identifyOnPage(states.flatMap(scopedAgents), timeZone),
    [change?.eventId, states.length],
  );
  const unread = source.filter((one) => one.recent === "unavailable");
  const unreadNames = unread.map((one) => called(one.projectId, one.name ?? "Project")).join(", ");
  const missing =
    unread.length === 0
      ? undefined
      : unread.length === source.length
        ? UNREAD
        : `${UNREAD} for ${unreadNames}`;
  // Nobody yet, anywhere in view, where the page is one a command can be run for.
  const empty =
    !replay &&
    surface !== "watch" &&
    missing === undefined &&
    everyone.length > 0 &&
    everyone.every(({ state }) => state !== null && Object.keys(state.agents).length === 0);
  let sentence: ReactNode;
  /** How long ago the change was: kept apart, so that a short line cuts what stands before it. */
  let age: string | undefined;
  let beside: string | undefined;
  if (empty) {
    sentence = FIRST;
  } else if (change === undefined) {
    // A recording says only what it has shown; a read still going says nothing yet.
    const waiting = source.some((one) => one.recent === "loading");
    if (replay || source.length === 0 || (waiting && missing === undefined)) return null;
    sentence = missing ?? NOTHING;
  } else {
    const project = source.find((one) => one.projectId === change.projectId);
    const { who, what, ...said } = changeParts(change, {
      now: store.now(),
      timeZone,
      privacy: privacyMode,
      surface,
      identities,
      call: markedCall(project?.events ?? [], change),
      ...(project?.name === undefined ? {} : { projectName: project.name }),
    });
    // What happened is the news, and has the weight (M11.45).
    sentence = (
      <>
        {who !== "" && `${who} · `}
        <b className={styles.news}>{what}</b>
      </>
    );
    age = ` · ${said.age}`;
    beside = missing === undefined || source.length === 1 ? undefined : ` · ${missing}`;
  }
  return (
    <p className={styles.recent} data-testid="recent-line">
      {change?.kind === "git.commit" && (
        <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 12h5M16 12h5" />
          <circle cx="12" cy="12" r="4" />
        </svg>
      )}
      <span className={styles.words} data-first={empty || undefined}>
        <span className={styles.what} data-testid="recent-what">
          {sentence}
        </span>
        {age !== undefined && (
          <span className={styles.age} data-testid="recent-age">
            {age}
          </span>
        )}
        {beside !== undefined && <span className={styles.what}>{beside}</span>}
      </span>
    </p>
  );
}
