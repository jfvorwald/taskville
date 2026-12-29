import {
  Fragment,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { selectionStore } from "../../city/interaction/selection.ts";
import { type ViewerContext, viewerCapabilities } from "../../data/capabilities.ts";
import { UNTIMED } from "../../data/citySource.ts";
import { describeAgent, GUESSED_NEED, MASKED } from "../../data/describe.ts";
import {
  type Agent,
  compareTimestamps,
  type ProjectState,
  type Session,
} from "../../data/domain.ts";
import { RUNTIMES } from "../../data/naming.ts";
import { useData } from "../../data/react.ts";
import { type DataStore, dataStore } from "../../data/store.ts";
import { useOptionalSession } from "../../pairing/session.tsx";
import { headingName, useCardNames } from "../../wiring/agentWords.ts";
import { ListSource } from "../agent-list/source.ts";
import { isWriting, NOTE_FIELD, startWriting } from "../header/keys.ts";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import type { OverlayDefinition, OverlayMode, OverlayProps } from "../host/types.ts";
import { knownUntil } from "../miniature/list.ts";
import { projectNameOf } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
import styles from "./action-card.module.css";
import {
  buildDecideBody,
  buildOpenBody,
  type CommandBody,
  type CommandRecord,
  commandErrorMessage,
  fetchExactInput,
  type HeldRequest,
  sendCommand,
} from "./api.ts";
import { copyOnlyText, formatWaiting, visibleControls } from "./format.ts";
import { inputText } from "./input.ts";
import { keyedOpenings, takeKeyedOpening } from "./keyedOpening.ts";
import { type Ledger, ledgerFor } from "./ledger.ts";
import { inputMaskSpans, type MaskSpan, markControls } from "./mask.ts";
import { isSessionOnlyTool, recordedSessionLine } from "./sessionPreview.ts";
import {
  type CardTarget,
  heldRefusal,
  type LiveTarget,
  recordOf,
  useCardTarget,
} from "./target.ts";

export const ACTION_CARD_ID = "action-card";

/** How often the waiting time is recomputed from the store clock. */
const TICK_MS = 1000;

const GUESSED_TEXT = "the source guessed which agent this request belongs to.";
const RESTARTED_TEXT = "Taskville restarted and cannot tell whether this was answered.";

/** How long Allow stays off after an exact input renders, so a click made as it appears is not taken. */
const SETTLE_MS = 500;

/** How often a shown hold is asked about again: the engine announces no release. */
const RECHECK_MS = 3000;

/** How long an engine call may take before the card stops waiting for it. */
const INPUT_TIMEOUT_MS = 10_000;
const COMMAND_TIMEOUT_MS = 10_000;

/** The engine's limit for a deny note (MAX_DENY_MESSAGE_CHARS). */
const NOTE_MAX_CHARS = 1000;

export type ActionCardProps = OverlayProps & {
  /** The data store to read. Default: the app store. */
  store?: DataStore;
  /** The fetch used for engine calls. Default: the global fetch. */
  fetch?: Fetch;
  /**
   * The request the recording shows, consulted only in history mode: `undefined` keeps the live
   * path, `null` shows no card, a target shows that request read-only.
   */
  recordedTarget?: CardTarget | null | undefined;
  /**
   * The live target when the caller keeps it (so it survives a recording being shown). Default:
   * the card reads and keeps its own from `store`.
   */
  liveTarget?: CardTarget | null | undefined;
};

type Fetch = typeof fetch;

const defaultFetch: Fetch = (input, init) => globalThis.fetch(input, init);

type CardState = "open" | "sent" | "answered_elsewhere" | "expired" | "closed";

/** Why a looked-up input is not shown and cannot be answered. */
type Refusal =
  | "failed"
  | "released"
  | "gone"
  | "mismatch"
  | "empty"
  | "malformed"
  | "clipped"
  | "imprecise"
  | "changed";

type Lookup =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "ok"; input: HeldRequest }
  | { kind: "refused"; why: Refusal };

/** What has been looked up and reviewed. All of it is dropped when its `binding` changes. */
interface Review {
  binding: string;
  /** New with every change of `binding`, a change back included: what was asked before is over. */
  token: object;
  lookup: Lookup;
  revealed: ReadonlySet<number>;
  settled: boolean;
  box: { drawn: boolean; overflow: boolean; atEnd: boolean; folderCut: boolean };
  /** What opening the session came to. It can name the session and folder. */
  notice: string | null;
}

const HOLD_ENDED: Lookup = { kind: "refused", why: "released" };

const freshReview = (binding: string, wanted: boolean, ledger: Ledger | null): Review => ({
  binding,
  token: {},
  lookup: !wanted ? { kind: "none" } : ledger?.holdEnded ? HOLD_ENDED : { kind: "loading" },
  revealed: new Set(),
  settled: false,
  box: { drawn: false, overflow: false, atEnd: false, folderCut: false },
  notice: null,
});

/** A key for one click. A retry of the same click reuses it, so the engine can tell it is a replay. */
function newKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function recordedState(requestState: string): CardState {
  if (requestState === "open") return "open";
  if (requestState === "answered_elsewhere" || requestState === "expired") return requestState;
  return "closed";
}

const STATUS_TEXT: Record<Exclude<CardState, "open">, string> = {
  sent: "Sent, unconfirmed. Waiting for the agent to report back.",
  // Also what a turn that ended without a recorded answer leaves (#590).
  answered_elsewhere: "Answered in the terminal, or its turn ended.",
  // The record does not say why: a late report, the computer restarted, or a start of an earlier
  // engine. So no session is said to be waiting (M11.58).
  expired: "This request is no longer open.",
  closed: "This request is no longer open.",
};

/** What a recording can name the call of this input by: what the agent said it is for, or does. */
function namesOf(inputPreview: string | undefined): unknown[] {
  try {
    const { description, command, file_path, notebook_path } = JSON.parse(inputPreview ?? "");
    return [description, command, file_path, notebook_path];
  } catch {
    // None, or cut off.
    return [];
  }
}

/**
 * The call that a request asks about: the one of its tool and its input that ran when it was asked
 * and still waits. A request does not name its call, and the start of a call can come late, so one
 * that is only of the same tool is not taken for it. Looked up with the first answer, as a
 * recording keeps one finished call for each agent, the last. Null where several could be it, or
 * none is recorded.
 */
function callAsked(state: ProjectState | null | undefined, requestId: string): string | null {
  const request = recordOf(state?.requests, requestId);
  if (request === undefined) return null;
  const names = namesOf(request.inputPreview);
  const waiting = Object.values(state?.toolCalls ?? {}).filter(
    (call) =>
      call.phase === "running" &&
      call.agentId === request.agentId &&
      call.sessionId === request.sessionId &&
      call.toolName === request.toolName &&
      call.summary !== undefined &&
      // Two that differ only in what is masked read the same.
      !call.summary.includes(MASKED) &&
      names.includes(call.summary) &&
      call.startedAt !== undefined &&
      compareTimestamps(call.startedAt, request.openedAt) <= 0,
  );
  return waiting.length === 1 ? (waiting[0]?.id ?? null) : null;
}

/**
 * What the recording holds of an answer sent from here. It never says that the answer did it: the
 * terminal can answer the same request, so only what happened since is told (M11.59).
 */
function sinceSent(
  state: ProjectState | null | undefined,
  requestId: string,
  askedCall: string | null | undefined,
): string {
  const request = recordOf(state?.requests, requestId);
  const at = request?.resolvedAt;
  if (request === undefined || at === undefined) return STATUS_TEXT.sent;
  const after = (time: string | undefined) => time !== undefined && compareTimestamps(time, at) > 0;
  const asked = recordOf(state?.toolCalls, askedCall ?? "");
  const phase = after(asked?.finishedAt) ? asked?.phase : undefined;
  if (phase === "succeeded" || phase === "failed") {
    const what = request.toolName === "Bash" ? "command" : "call";
    return `Sent. The ${what} has ${phase === "failed" ? "failed" : "finished"} since.`;
  }
  const session = recordOf(state?.sessions, request.sessionId ?? "");
  if (after(session?.endedAt)) return "Sent. The session has ended since.";
  if (after(session?.lastTurnEventAt)) return "Sent. The turn has ended since.";
  return STATUS_TEXT.sent;
}

const NOT_HELD_TEXT = "The hold ended. Answer in the terminal, or open the session.";

const UNKNOWN_END_TEXT =
  "Taskville restarted while this waited, and its agent has gone on since. How it was answered is not known.";

const REFUSAL_TEXT: Record<Refusal, string> = {
  failed: "Could not load the exact input, so this cannot be answered here.",
  released: NOT_HELD_TEXT,
  gone: "The engine no longer has this request. Answer it in the terminal.",
  mismatch: "The engine's input does not match this request, so it cannot be answered here.",
  empty: "The exact input is empty, so this cannot be answered here.",
  malformed: "The exact input cannot be read, so this cannot be answered here.",
  clipped: "The exact input is cut off, so this cannot be answered here.",
  imprecise:
    "The exact input holds a number too large to show exactly, so this cannot be answered here.",
  changed: "The held input changed, so this cannot be answered here.",
};

const UNKNOWN_TEXT =
  "The tool or session of this request is unknown, so it cannot be answered here. Answer it in the terminal.";

const PRIVACY_TEXT = "Privacy mode is on. Turn it off to review this request.";

/** Why the viewer's ceiling allows no answer. */
function ceilingText(surface: string, paired: boolean, connection: string): string {
  if (surface !== "browser" && surface !== "desktop") {
    return "Requests cannot be answered or opened on this device.";
  }
  if (!paired) return "This window is not paired with Taskville. Pair it again to answer.";
  return connection === "connecting"
    ? "Connecting to Taskville. Nothing can be answered until it is connected."
    : "Not connected to Taskville. Answer in the terminal, or wait for the connection.";
}

const holdEnded = (answer: Lookup) => answer.kind === "refused" && answer.why === "released";

/** One engine lookup, judged against the request the card shows. */
async function lookUp(
  args: { fetch: Fetch; secret: string; live: LiveTarget },
  signal: AbortSignal,
): Promise<Lookup> {
  const { fetch, secret, live } = args;
  const { projectId, requestId } = live;
  const result = await fetchExactInput({ fetch, secret, projectId, requestId, signal });
  if (result.kind !== "ok") {
    const why = { expired: "released", unknown: "gone", failed: "failed" } as const;
    return { kind: "refused", why: why[result.kind] };
  }
  const why = heldRefusal(result.input, live);
  return why === null ? { kind: "ok", input: result.input } : { kind: "refused", why };
}

const sameInput = (a: HeldRequest, b: HeldRequest) =>
  JSON.stringify([a.toolInput, a.cwd]) === JSON.stringify([b.toolInput, b.cwd]);

const nonBlank = (value: string | undefined) =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

/** The input with each masked span replaced by a reveal button until it is revealed. */
/** A line break, and a run of spaces long enough to push what follows onto another line. */
const BREAKS = /(\n|[ \t]{4,})/;

/**
 * The text with its real line breaks marked and its long runs of spaces shown as spaces, so that
 * neither can pass for the other (M11.59). The characters are all there, in their order: what is
 * copied is what was asked.
 */
function spaced(text: string): ReactNode[] {
  // Split on a captured group: the odd parts are the breaks and the runs.
  return text.split(BREAKS).map((part, index) => {
    const key = `${index}:${part.length}`;
    if (index % 2 === 0) return <Fragment key={key}>{part}</Fragment>;
    return part === "\n" ? (
      <span key={key} className={styles.eol} data-eol="">
        {part}
      </span>
    ) : (
      <span key={key} className={styles.gap} data-spaces={part.length}>
        {part}
      </span>
    );
  });
}

function inputNodes(
  text: string,
  spans: readonly MaskSpan[],
  revealed: ReadonlySet<number>,
  reveal: (index: number) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  spans.forEach((span, index) => {
    nodes.push(<Fragment key={`t${cursor}`}>{spaced(text.slice(cursor, span.start))}</Fragment>);
    nodes.push(
      revealed.has(index) ? (
        <span key={span.start} className={styles.revealed} data-revealed={index} tabIndex={-1}>
          {spaced(text.slice(span.start, span.end))}
        </span>
      ) : (
        <button
          key={span.start}
          type="button"
          className={styles.reveal}
          data-mask={index}
          onClick={() => reveal(index)}
        >
          {`Reveal masked ${span.kind}`}
        </button>
      ),
    );
    cursor = span.end;
  });
  nodes.push(<Fragment key={`t${cursor}`}>{spaced(text.slice(cursor))}</Fragment>);
  return nodes;
}

/**
 * The request in the presenter's words, as the amber label over the city says it, and when its
 * session started. It is a summary: the exact input below is what counts.
 */
function describeRequest(
  target: CardTarget,
  known: {
    projectId: string;
    agent: Agent | undefined;
    session: Session | undefined;
    projectName: string | undefined;
    knownPaths: readonly string[];
    now: number;
    surface: ViewerContext["surface"];
  },
) {
  const { agentId, requestId, sessionId, toolName, inputPreview, heuristic } = target;
  const { projectId, agent, session, projectName, knownPaths, now, surface } = known;
  const openedAt = new Date(now).toISOString();
  const request = {
    id: requestId,
    agentId,
    sessionId,
    kind: target.requestKind ?? "permission",
    toolName,
    inputPreview,
    heuristic,
    openedAt,
  };
  const description = describeAgent(
    {
      key: JSON.stringify([projectId, agentId]),
      projectId,
      agentId,
      agent: agent ?? ({ id: agentId, kind: "session" } as Agent),
      ...(session === undefined ? {} : { session }),
      tools: [],
      requests: [request as Parameters<typeof describeAgent>[0]["requests"][number]],
    },
    {
      now,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      privacy: false,
      surface,
      knownPaths,
      ...(projectName === undefined ? {} : { projectName }),
    },
  );
  return description;
}

/** A window too short for the whole of a card, as the style sheet has it too. */
const SHORT_WINDOW = "(max-height: 540px)";
const shortWindow = {
  subscribe(changed: () => void) {
    const query = window.matchMedia(SHORT_WINDOW);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  },
  matches: () => window.matchMedia(SHORT_WINDOW).matches,
};

/** A scroll area must be reachable by keyboard, or its overflow cannot be read without a mouse. */
const FOCUSABLE = { tabIndex: 0 };

/** The exact input in a monospace scroll area; focusable so a keyboard can scroll it. */
function InputBox({
  boxRef,
  onScroll,
  children,
}: {
  boxRef: RefObject<HTMLPreElement | null>;
  onScroll?: () => void;
  children: ReactNode;
}) {
  return (
    <pre
      ref={boxRef}
      className={styles.input}
      data-testid="action-card-input"
      {...FOCUSABLE}
      onScroll={onScroll}
    >
      {children}
    </pre>
  );
}

function SessionOnlyPreview({ line }: { line: string | undefined }) {
  return line === undefined ? (
    <p className={styles.hint}>Recorded preview unavailable.</p>
  ) : (
    <>
      <p className={styles.hint}>Recorded preview (first line)</p>
      <p className={`${styles.input} ${styles.sessionExcerpt}`}>{line}</p>
    </>
  );
}

/**
 * The action card (ARCHITECTURE.md 2.4): for the selected agent that needs you, who is asking,
 * for what, the exact input, and Allow once, Deny or Open session. Every string from the agent or
 * the engine is a React text child, with invisible and reordering characters made visible.
 * Sending a decision ends as "Sent, unconfirmed": the engine has relayed it, only the agent's own
 * event confirms it.
 */
export function ActionCard({
  mode,
  selection,
  store = dataStore,
  fetch = defaultFetch,
  recordedTarget,
  liveTarget,
  surface,
}: ActionCardProps) {
  const secret = useOptionalSession() ?? "";
  const projectId = useData((s) => s.projectId, store);
  // Whether the keyboard was on a card that has just gone: the one drawn in its place in the same
  // step takes it, and nobody after that. A card's effects run before its parent's.
  const held = useRef(false);
  useLayoutEffect(() => {
    held.current = false;
  });
  // A recorded card never feeds the live kept target, and a live one never shows in its place.
  const recorded = mode === "history" && recordedTarget !== undefined;
  const kept = liveTarget !== undefined;
  const own = useCardTarget(store, recorded || kept ? null : selection.selectedId);
  const target = recorded ? recordedTarget : kept ? liveTarget : own;
  if (target === null) return null;
  return (
    <CardBody
      key={JSON.stringify([mode, idOf(store), projectId, target.agentId, target.requestId])}
      target={target}
      mode={mode}
      store={store}
      fetch={fetch}
      secret={secret}
      surface={surface}
      held={held}
    />
  );
}

let nextId = 0;
const ids = new WeakMap<object, number>();

/** A store's or fetch's identity as a key part, so what was read through another starts afresh. */
function idOf(value: object): number {
  let id = ids.get(value);
  if (id === undefined) {
    id = nextId;
    nextId += 1;
    ids.set(value, id);
  }
  return id;
}

function CardBody({
  target,
  mode,
  store,
  fetch,
  secret,
  surface,
  held,
}: {
  target: CardTarget;
  mode: OverlayMode;
  store: DataStore;
  fetch: Fetch;
  secret: string;
  surface: ViewerContext["surface"];
  held: RefObject<boolean>;
}) {
  const readOnly = mode === "history";
  const short = useSyncExternalStore(shortWindow.subscribe, shortWindow.matches);
  const projectId = useData((s) => s.projectId, store);
  const projectState = useData((s) => s.state, store);
  const resetGeneration = useData((s) => s.resetGeneration, store);
  const connection = useData((s) => s.connection, store);
  const knownAt = useData((s) => s.knownAt, store);
  const session = useData(
    (s) =>
      target.sessionId === undefined ? undefined : recordOf(s.state?.sessions, target.sessionId),
    store,
  );
  const { agentId, requestId, sessionId, toolName } = target;
  const sessionOnly = isSessionOnlyTool(toolName);
  const settings = getSettingsStore();
  const { privacyMode } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  const paired = secret !== "";
  /** A watch shows nothing of what was recorded, and no path (the spec's "Never"). */
  const fullSurface = surface === "browser" || surface === "desktop";
  // A watch is told the project's name: as the paired city knows it, else as the list gave it.
  const listed = useContext(ListSource)?.listed;
  const nameOfProject = (id: string) => listed?.nameOf?.(id) || projectNameOf(id);
  /** The ceiling as it is this instant: a click can land before the card has redrawn. */
  const ceiling = () =>
    viewerCapabilities({
      surface,
      mode,
      paired,
      connection: store.getState().connection,
      privacy: settings.getSnapshot().privacyMode,
    });
  const caps = viewerCapabilities({ surface, mode, paired, connection, privacy: privacyMode });

  // A recorded card never reads or writes this: only the live card has sent anything.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a store reset starts the ledger over
  const ledger = useMemo(
    () => (readOnly ? null : ledgerFor(store, projectId, requestId)),
    [readOnly, store, projectId, requestId, resetGeneration],
  );
  useSyncExternalStore(ledger?.subscribe ?? noChanges, ledger?.version ?? noVersion);
  const noteFor = JSON.stringify([sessionId ?? null, toolName ?? null]);
  const note = ledger?.noteFor === noteFor ? ledger.note : "";
  /** The field has had the keyboard: it stays, so that the keyboard has somewhere to be. */
  const noted = useRef(false);
  // A card that holds a note goes when the viewer closes it, and not because its agent left.
  const holding = note !== "";
  useEffect(() => {
    const chosen = selectionStore.getSnapshot();
    if (!holding || chosen === null) return;
    return selectionStore.subscribe(() => {
      if (selectionStore.getSnapshot() === null && isWriting()) {
        selectionStore.restate(chosen, requestId);
      }
    });
  }, [holding, requestId]);

  const recorded = recordedState(target.requestState);
  let state: CardState = ledger?.sent ? "sent" : ledger?.closed ? "closed" : recorded;
  // A card that only remembers its request offers no decision on it.
  if (state === "open" && target.stale === true) state = "closed";

  const live = useMemo<LiveTarget | null>(
    () =>
      projectId === null || sessionId === undefined || toolName === undefined
        ? null
        : { projectId, requestId, agentId, sessionId, toolName },
    [projectId, requestId, agentId, sessionId, toolName],
  );
  const lookupTarget =
    !readOnly &&
    !sessionOnly &&
    target.answerable &&
    state === "open" &&
    ledger?.released !== true &&
    caps.readCode &&
    caps.answerRequests
      ? live
      : null;
  const wanted = lookupTarget !== null;

  const [attempt, setAttempt] = useState(0);
  const binding = JSON.stringify([
    wanted,
    agentId,
    sessionId,
    toolName,
    privacyMode,
    secret,
    caps.openSessions,
    idOf(fetch),
    attempt,
  ]);
  // Kept outside React's state. A state update it has queued is replayed from before a reset made
  // while rendering, which would bring a dropped review back, revealed values and all.
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const kept = useRef<Review | null>(null);
  // Dropped while rendering, so nothing of another binding reaches the screen for one paint.
  if (kept.current?.binding !== binding) kept.current = freshReview(binding, wanted, ledger);
  const review = kept.current;
  const setReview = useCallback((update: (r: Review) => Review) => {
    const before = kept.current as Review;
    const next = update(before);
    if (next === before) return;
    kept.current = next;
    redraw();
  }, []);
  const { lookup, revealed, settled } = review;
  const shownInput = lookup.kind === "ok" ? lookup.input : null;
  /** The token on screen, for what finishes later. */
  const latest = useRef(review.token);
  useLayoutEffect(() => {
    latest.current = review.token;
  });

  /** Counts the lookups. An answer to any but the latest is dropped. */
  const generation = useRef(0);
  const mounted = useRef(true);
  const boxRef = useRef<HTMLPreElement>(null);
  const cwdRef = useRef<HTMLParagraphElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusAfterReveal = useRef<number | null>(null);
  const noteId = useId();
  const [now, setNow] = useState(() => store.now());
  const storeState = useData((s) => s.state, store);
  // The title reads what the city's card calls them.
  useCardNames();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(store.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [store]);

  // A seek replaces the replayed state or the recorded target; Waiting follows at once, not on
  // the next interval tick. `storeState` and `target` are the triggers, not values read here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read the clock on those changes
  useEffect(() => {
    setNow(store.now());
  }, [store, storeState, target]);

  // The lookup, once for each binding that wants one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `binding` stands for the rest
  useEffect(() => {
    if (lookupTarget === null || ledger?.holdEnded === true) return;
    generation.current += 1;
    const mine = generation.current;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), INPUT_TIMEOUT_MS);
    void lookUp({ fetch, secret, live: lookupTarget }, controller.signal).then((answer) => {
      clearTimeout(timer);
      if (mine !== generation.current) return;
      if (holdEnded(answer)) ledger?.change({ holdEnded: true });
      setReview((r) => ({ ...r, lookup: answer }));
    });
    return () => {
      generation.current += 1;
      clearTimeout(timer);
      controller.abort();
    };
  }, [binding]);

  // While an input is shown, ask again whether it is still the one held.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `binding` stands for the rest
  useEffect(() => {
    if (lookupTarget === null || ledger === null || shownInput === null) return;
    const mine = generation.current;
    let pending: AbortController | null = null;
    const interval = setInterval(async () => {
      if (pending !== null) return;
      const controller = new AbortController();
      pending = controller;
      const decisions = ledger.decisions;
      const timer = setTimeout(() => controller.abort(), INPUT_TIMEOUT_MS);
      const answer = await lookUp({ fetch, secret, live: lookupTarget }, controller.signal);
      clearTimeout(timer);
      pending = null;
      // A decision takes the hold, so what is said meanwhile is left to the command's answer.
      // Opening a session does not: a release learned during it counts.
      if (mine !== generation.current || ledger.deciding || ledger.decisions !== decisions) return;
      if (answer.kind === "ok" && sameInput(answer.input, shownInput)) return;
      if (holdEnded(answer)) ledger.change({ holdEnded: true });
      const dropped: Lookup = answer.kind === "ok" ? { kind: "refused", why: "changed" } : answer;
      setReview((r) => ({
        ...freshReview(r.binding, false, null),
        token: r.token,
        notice: r.notice,
        lookup: dropped,
      }));
    }, RECHECK_MS);
    return () => {
      clearInterval(interval);
      pending?.abort();
    };
  }, [binding, shownInput, ledger]);

  // Allow stays off for a moment after the input appears.
  useEffect(() => {
    if (shownInput === null) return;
    const timer = setTimeout(() => setReview((r) => ({ ...r, settled: true })), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [shownInput, setReview]);

  const shown = useMemo(() => {
    if (shownInput === null) return null;
    const raw = inputText(shownInput.toolInput);
    return markControls(raw, inputMaskSpans(shownInput.toolInput, raw));
  }, [shownInput]);
  const text = shown?.text ?? null;
  const spans = shown?.spans ?? [];
  const unrevealed = spans.filter((_, index) => !revealed.has(index)).length;
  const lineCount = text === null ? 0 : text.split("\n").length;

  // Is the input box drawn, does it overflow, and has it been scrolled to the end? The folder is
  // part of the review, so a long one must be read to its end too.
  const measure = useCallback(() => {
    const box = boxRef.current;
    if (box === null) return;
    const drawn = box.clientHeight > 0;
    const overflow = box.scrollHeight > box.clientHeight + 1;
    const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 2;
    const cwd = cwdRef.current;
    const folderCut = cwd !== null && cwd.scrollTop + cwd.clientHeight < cwd.scrollHeight - 2;
    setReview((r) =>
      r.box.drawn === drawn &&
      r.box.overflow === overflow &&
      r.box.atEnd === atEnd &&
      r.box.folderCut === folderCut
        ? r
        : { ...r, box: { drawn, overflow, atEnd, folderCut } },
    );
  }, [setReview]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the box changes size when its text or reveals change
  useLayoutEffect(measure, [measure, text, revealed]);
  const hasBox = text !== null;
  useEffect(() => {
    const box = boxRef.current;
    if (!hasBox || box === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    if (cwdRef.current !== null) observer.observe(cwdRef.current);
    return () => observer.disconnect();
  }, [hasBox, measure]);

  // After a reveal the clicked button is gone: move focus on, to the next reveal or the text.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each reveal
  useLayoutEffect(() => {
    const index = focusAfterReveal.current;
    const box = boxRef.current;
    focusAfterReveal.current = null;
    if (index === null || box === null) return;
    const buttons = Array.from(box.querySelectorAll<HTMLElement>("button[data-mask]"));
    const next = buttons.find((b) => Number(b.dataset.mask) > index) ?? buttons[0];
    (next ?? box.querySelector<HTMLElement>(`[data-revealed="${index}"]`))?.focus();
  }, [revealed]);

  // Asked for by key, the keyboard goes to the heading, from where Tab reaches the card's own
  // controls: never to an answer (M11.36). Once for each time a key asks, also of an open card.
  const keyed = useSyncExternalStore(keyedOpenings.subscribe, keyedOpenings.getSnapshot);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `keyed` says that a key has asked
  useEffect(() => {
    if (takeKeyedOpening()) headingRef.current?.focus();
  }, [keyed]);

  // A notice becomes the bridge's request, or one request gives way to the next, on a card of its
  // own: the keyboard that was on the old one is not dropped on the page (M11.36).
  useLayoutEffect(() => {
    if (held.current) headingRef.current?.focus();
    return () => {
      const card = headingRef.current?.closest('[data-testid="action-card"]');
      held.current = card?.contains(document.activeElement) ?? false;
    };
  }, [held]);

  // After a send the status line takes focus, so a screen reader reads the result.
  useEffect(() => {
    if (state === "sent") statusRef.current?.focus();
  }, [state]);

  // The held directory is where the input would run; the session's is only where it has been.
  const heldCwd = nonBlank(shownInput?.cwd);
  const sessionCwd = nonBlank(session?.workingDirectory);
  // Sent, the held input is let go of, and the card still says where it was.
  const sentCwd = state === "sent" && !privacyMode ? nonBlank(ledger?.sentCwd) : undefined;
  const shownCwd = heldCwd ?? sentCwd;
  const cwd = shownCwd ?? sessionCwd;
  const busy = ledger?.busy === true;
  const locked = state !== "open" || busy;
  const canAllow =
    !locked &&
    shownInput !== null &&
    unrevealed === 0 &&
    settled &&
    review.box.drawn &&
    !review.box.folderCut &&
    (!review.box.overflow || review.box.atEnd);

  /** Whether the store still holds this very request, open, in this project. */
  const stillShown = () => {
    const now = store.getState();
    const request = recordOf(now.state?.requests, requestId);
    return (
      now.projectId === projectId &&
      request?.state === "open" &&
      request.sessionId === sessionId &&
      request.toolName === toolName
    );
  };

  const fail = (code: string) => {
    if (code === "request_expired") ledger?.change({ released: true });
    else if (code === "request_not_open") ledger?.change({ closed: true });
    else ledger?.change({ error: code, ...(code === "not_answerable" ? { released: true } : {}) });
  };

  const submit = async (
    make: (idempotencyKey: string) => CommandBody,
    done: (command: CommandRecord) => Promise<void> | void,
    /** The note that goes with it. */
    sentNote: string | null = null,
  ) => {
    if (ledger === null || ledger.busy || state !== "open" || !stillShown()) return;
    // A retry of the same command after a lost answer reuses its key; anything else gets a new one.
    const body = make("");
    const signature = JSON.stringify(body);
    const deciding = body.type === "permission.decide";
    const key = ledger.retry?.signature === signature ? ledger.retry.key : newKey();
    const decisions = ledger.decisions + (deciding ? 1 : 0);
    const doubt = ledger.noteDoubt;
    ledger.change({
      busy: true,
      deciding,
      decisions,
      error: null,
      ...(deciding && ledger.askedCall === undefined
        ? { askedCall: callAsked(projectState, requestId) }
        : {}),
      // The recording can end the request before the engine's answer is here.
      ...(sentNote === null ? {} : { noteDoubt: sentNote }),
    });
    const controller = new AbortController();
    let timedOut = false;
    // It outlives the card: the request stays locked until the command ends.
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, COMMAND_TIMEOUT_MS);
    const result = await sendCommand({ fetch, secret, body: make(key), signal: controller.signal });
    clearTimeout(timer);
    const code = result.ok ? null : timedOut ? "timeout" : result.code;
    // The first command may still be running (or have run), so its retry must stay a replay.
    const unreadableSuccess =
      !result.ok && code === "unknown" && result.status >= 200 && result.status < 300;
    const unresolved =
      code === "network" || code === "timeout" || code === "command_in_flight" || unreadableSuccess;
    // What the engine answered is kept even when this card has been replaced meanwhile.
    ledger.change({
      busy: false,
      deciding: false,
      retry: unresolved ? { signature, key } : null,
      ...(sentNote === null ? {} : { noteDoubt: unresolved ? sentNote : doubt }),
    });
    if (!result.ok) return fail(code ?? "unknown");
    const answered = result.command.requestId;
    if (answered !== undefined && answered !== requestId) return fail("unknown");
    await done(result.command);
  };

  const decide = (behavior: "allow" | "deny") => {
    if (shownInput === null || live === null || !ceiling().answerRequests) return;
    const goes = behavior === "deny" && note.trim() !== "" ? note : null;
    void submit(
      (idempotencyKey) =>
        buildDecideBody({
          projectId: live.projectId,
          requestId,
          idempotencyKey,
          mode,
          behavior,
          note,
        }),
      ({ status }) => {
        if (status !== "delivered") return void ledger?.change({ error: "unknown" });
        ledger?.change({
          sent: true,
          sentAt: knownUntil(store.getState().knownAt, store.now()),
          sentCwd: shownInput.cwd,
          noteSent: goes,
        });
      },
      goes,
    );
  };

  const open = () => {
    if (projectId === null || sessionId === undefined || !ceiling().openSessions) return;
    // What comes back is for the view it was asked from: after privacy, unpairing, a lost
    // connection or another target it is dropped, a clipboard write included.
    const view = review.token;
    const note = (notice: string) => setReview((r) => (r.token === view ? { ...r, notice } : r));
    void submit(
      (idempotencyKey) => buildOpenBody({ projectId, requestId, sessionId, idempotencyKey, mode }),
      async ({ result }) => {
        if (result?.outcome === "opened") note("Session opened.");
        else if (result?.outcome !== "copy-only") note("Session open requested.");
        else {
          const id = result.sessionId ?? sessionId;
          const where = result.cwd ?? cwd;
          // Privacy, pairing or the connection may have gone without a redraw yet.
          // An answer in the terminal changes no view, but ends what this was for.
          if (!mounted.current || latest.current !== view || !ceiling().openSessions) return;
          if (!stillShown()) return;
          try {
            await navigator.clipboard.writeText(copyOnlyText({ sessionId: id, cwd: where }));
            note("Copied the session id and working directory.");
          } catch {
            const detail = where === undefined ? id : `${id} in ${where}`;
            note(
              sessionOnly
                ? "Could not copy the session details."
                : `Could not copy. Session ${visibleControls(detail)}`,
            );
          }
        }
      },
    );
  };

  const reveal = (index: number) => {
    focusAfterReveal.current = index;
    setReview((r) => ({ ...r, revealed: new Set(r.revealed).add(index) }));
  };

  const asksPermission = target.requestKind === undefined || target.requestKind === "permission";

  // Why an open request cannot be answered here, or null when it can.
  let blocked: string | null = null;
  if (!readOnly && state === "open") {
    if (privacyMode) blocked = PRIVACY_TEXT;
    else if (!caps.answerRequests) blocked = ceilingText(surface, paired, connection);
    else if (sessionOnly) blocked = "Answer in the originating session.";
    else if (target.holdEnded === true) blocked = NOT_HELD_TEXT;
    else if (!target.answerable) {
      const said =
        target.reason === undefined
          ? ""
          : `The agent said: \u201c${visibleControls(target.reason)}\u201d. `;
      blocked = `${said}This prompt is not held by Taskville. Answer it in the terminal.`;
    } else if (live === null) blocked = UNKNOWN_TEXT;
    else if (ledger?.released === true) blocked = NOT_HELD_TEXT;
    else if (lookup.kind === "refused") blocked = REFUSAL_TEXT[lookup.why];
  }
  const variant = !sessionOnly && target.answerable && blocked === null ? "decision" : "open-only";
  const sendable = variant === "decision" && state === "open";
  const noteFate = ((): string | null => {
    if (note.trim() === "") return null;
    if (note === ledger?.noteSent) return "Your note was sent with Deny.";
    if (sendable) return null;
    if (note === ledger?.noteDoubt) return "Your note may not have been sent.";
    if (state === "sent") return "Your note was not sent: a note goes only with Deny.";
    const ended = state !== "open" || ledger?.released === true || ledger?.holdEnded === true;
    return ended ? "Your note was not sent." : "Your note has not been sent.";
  })();
  const noteField = !readOnly && (sendable || note !== "" || noted.current) && (
    <>
      <label className={styles.note} htmlFor={noteId}>
        {sendable ? "Note for the agent (optional, sent with Deny)" : "Your note"}
      </label>
      <textarea
        id={noteId}
        className={styles.noteBox}
        {...{ [NOTE_FIELD]: "" }}
        rows={1}
        maxLength={NOTE_MAX_CHARS}
        value={note}
        // Never disabled: that drops the keyboard, and what is in it could not be copied.
        readOnly={locked || !sendable}
        onFocus={() => {
          noted.current = true;
          startWriting();
        }}
        onChange={(event) => {
          startWriting();
          // The card stays on this request while its note is written.
          const chosen = selectionStore.getSnapshot();
          if (chosen !== null && selectionStore.getRequest() === undefined) {
            selectionStore.restate(chosen, requestId);
          }
          ledger?.change({ note: event.target.value, noteFor });
        }}
      />
      {noteFate !== null && <p className={styles.reason}>{noteFate}</p>}
    </>
  );
  const retryable =
    blocked !== null &&
    lookup.kind === "refused" &&
    lookup.why !== "released" &&
    lookup.why !== "gone";

  // A notice can name the session and folder, so privacy never shows one.
  const notice = privacyMode ? "" : (review.notice ?? "");
  const ended =
    state === "answered_elsewhere" && target.answerUnknown === true ? UNKNOWN_END_TEXT : undefined;
  const statusText =
    state === "open"
      ? notice
      : state === "sent"
        ? sinceSent(projectState, requestId, ledger?.askedCall)
        : (ended ?? STATUS_TEXT[state]);
  // Which namesake, as their card says it.
  const title = (
    <h2 ref={headingRef} className={styles.title} tabIndex={-1}>
      {visibleControls(headingName(projectState, target.agentId, false, target.agentName, surface))}
    </h2>
  );
  /** All that names a request under privacy and to a watch. Ended, it asks for nothing. */
  const category =
    toolName === "AskUserQuestion"
      ? "Session question"
      : toolName === "ExitPlanMode"
        ? "Plan review"
        : state === "open"
          ? asksPermission
            ? "Permission needed"
            : "Answer needed"
          : asksPermission
            ? "Permission request"
            : "Question";
  // Ended, it needs nobody any more, but whose it was is still a guess.
  const restarted = target.restarted === true && state === "open";
  const possibly = target.heuristic === true || restarted;
  const doubt = target.heuristic === true ? GUESSED_TEXT : RESTARTED_TEXT;
  const guess = possibly && (
    <p className={styles.hint}>
      {state === "open" ? `${GUESSED_NEED}: ${doubt}` : `Note: ${doubt}`}
    </p>
  );
  // Only what is available now is shown; an answered or ended request keeps Open session, off.
  const actions = !readOnly && (
    <div className={styles.actions}>
      {variant === "decision" && state === "open" && (
        <>
          <button
            type="button"
            className={styles.allow}
            disabled={!canAllow}
            onClick={() => decide("allow")}
          >
            Allow once
          </button>
          <button
            type="button"
            className={styles.deny}
            disabled={locked || shownInput === null}
            onClick={() => decide("deny")}
          >
            Deny
          </button>
        </>
      )}
      {retryable && (
        <button type="button" className={styles.open} onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      )}
      {caps.openSessions && sessionId !== undefined && (
        <button type="button" className={styles.open} disabled={locked} onClick={open}>
          Open session
        </button>
      )}
    </div>
  );
  // The same number as on the card in the city (M11.45). A recording's runs with its own clock.
  // An answer sent from here ends the wait.
  const sentAt = state === "sent" ? (ledger?.sentAt ?? null) : null;
  const since = formatWaiting((sentAt ?? knownUntil(knownAt, now)) - target.sinceMs);
  const need = possibly ? "Possibly needs you" : "Needs you";
  // A source that was not told since when says no wait, open or ended (M12.02).
  const timed = target.sinceMs !== Date.parse(UNTIMED);
  const waited = (timed || state === "open") && (
    <p className={styles.waited} data-testid="action-card-waited">
      {state !== "open"
        ? `${sentAt === null ? "Waiting" : "Waited"} ${since}`
        : timed
          ? `${need} for ${since}`
          : need}
    </p>
  );
  const status = (
    <p ref={statusRef} className={styles.status} role="status" tabIndex={-1}>
      {statusText}
    </p>
  );
  const region = {
    "data-testid": "action-card",
    "data-state": state,
    "data-variant": variant,
    "data-readonly": readOnly ? "true" : undefined,
  };

  // Privacy keeps the numbers, time and category: no name, id, path, request text or action.
  if (privacyMode) {
    return (
      <InteractiveRegion className={styles.card} {...region}>
        <h2 ref={headingRef} className={styles.title} tabIndex={-1}>
          {headingName(projectState, target.agentId, true, "", surface)} · {category}
        </h2>
        {waited}
        {guess}
        {status}
        <p className={styles.reason}>{PRIVACY_TEXT}</p>
      </InteractiveRegion>
    );
  }

  const agent = recordOf(projectState?.agents, agentId);
  const project =
    projectId === null
      ? undefined
      : nameOfProject(projectId) || (fullSurface ? projectId : "Unknown");
  // A watch is told the project and nothing of the tool, the session or what was recorded.
  const runtime = fullSurface && session !== undefined ? RUNTIMES.get(session.sourceId) : undefined;
  const role =
    !fullSurface || agent === undefined
      ? undefined
      : agent.kind === "subagent"
        ? "Helper"
        : agent.kind === "unknown"
          ? "Agent"
          : "Session";
  const from = [project === undefined ? undefined : visibleControls(project), runtime, role]
    .filter((part) => part !== undefined)
    .join(" \u00b7 ");
  const described =
    fullSurface && projectId !== null
      ? describeRequest(target, {
          projectId,
          agent,
          session,
          projectName: project,
          knownPaths: Object.values(projectState?.toolCalls ?? {}).flatMap(
            (call) => call.filePaths,
          ),
          now,
          surface,
        })
      : undefined;
  // A short window shows little more than the top of the card: for a request that can only be
  // opened, the name, Open session and the recorded line come first there (M11.08).
  const actionsFirst = short && sessionOnly && !readOnly;
  const preview = sessionOnly && (readOnly || state === "open") && (
    <SessionOnlyPreview
      line={fullSurface ? recordedSessionLine(toolName, target.inputPreview) : undefined}
    />
  );
  /**
   * What is asked. An answer request has no input to know of. Once a request has ended nothing is
   * needed any more, so only an operation that was recorded is still said. A watch is told the kind.
   */
  let action: string | undefined = category;
  if (described !== undefined) {
    if (state !== "open") action = described.input;
    else if (asksPermission && !sessionOnly) {
      action = described.input ?? described.line;
      // The exact input stands below it by then, though the recorded one named no operation.
      if (shownInput !== null && described.unread !== undefined)
        action = action.slice(0, -described.unread.length);
    } else {
      // The bridge records a question and a plan as requests for permission too.
      action = toolName === "ExitPlanMode" ? "Plan review" : "Answer needed";
      if (possibly) action = `${GUESSED_NEED} \u00b7 ${action}`;
    }
  }
  return (
    <InteractiveRegion
      className={sessionOnly ? `${styles.card} ${styles.sessionOnly}` : styles.card}
      {...region}
    >
      {actionsFirst ? (
        <div className={styles.sessionHeader}>
          {title}
          {actions}
        </div>
      ) : (
        title
      )}
      {short && preview}
      <p className={styles.from} data-testid="action-card-from">
        {from}
      </p>
      {action !== undefined && (
        <p className={styles.action} data-testid="action-card-action">
          {visibleControls(action)}
        </p>
      )}
      {waited}
      {guess}

      {status}

      {fullSurface && toolName !== undefined && (
        <p className={styles.tool}>
          {visibleControls(toolName)}
          {shownInput === null ? "" : " \u00b7 Exact input"}
        </p>
      )}
      {!short && preview}

      {readOnly ? (
        !sessionOnly &&
        (fullSurface ? (
          <>
            <p className={styles.hint}>Recorded preview</p>
            <InputBox boxRef={boxRef}>
              {spaced(visibleControls(target.inputPreview ?? "No input recorded."))}
            </InputBox>
          </>
        ) : (
          <p className={styles.hint}>Recorded preview unavailable.</p>
        ))
      ) : (
        <>
          {fullSurface && lookup.kind !== "loading" && (
            <p
              ref={cwdRef}
              className={styles.cwd}
              data-testid="action-card-cwd"
              {...FOCUSABLE}
              onScroll={measure}
            >
              {`Working directory: ${shownCwd === undefined ? "unknown" : visibleControls(shownCwd)}`}
              {shownCwd === undefined && sessionCwd !== undefined && (
                <span className={styles.sessionCwd}>
                  {`Session directory (not from the held request): ${visibleControls(sessionCwd)}`}
                </span>
              )}
            </p>
          )}
          {text !== null && (
            <InputBox boxRef={boxRef} onScroll={measure}>
              {inputNodes(text, spans, revealed, reveal)}
            </InputBox>
          )}
          {review.box.overflow && text !== null && (
            <p className={styles.hint}>
              {`Input: ${lineCount} ${lineCount === 1 ? "line" : "lines"}. Scroll to the end to enable Allow once.`}
            </p>
          )}
          {review.box.folderCut && text !== null && (
            <p className={styles.hint}>
              Scroll the working directory to its end to enable Allow once.
            </p>
          )}
          {lookup.kind === "loading" && <p className={styles.hint}>Loading the exact input...</p>}
          {unrevealed > 0 && (
            <p className={styles.hint}>Reveal every masked value to read it before you allow.</p>
          )}
          {blocked !== null && <p className={styles.reason}>{blocked}</p>}
          {noteField}
        </>
      )}

      {!readOnly && ledger?.error != null && (
        <p className={styles.error} role="alert">
          {commandErrorMessage(ledger.error)}
        </p>
      )}

      {!actionsFirst && actions}

      {fullSurface && (described?.started !== undefined || sessionId !== undefined) && (
        <dl className={styles.last}>
          {described?.started !== undefined && (
            <>
              <dt>Started</dt>
              <dd>{described.started}</dd>
            </>
          )}
          {sessionId !== undefined && (
            <>
              <dt>Session</dt>
              <dd>{visibleControls(sessionId)}</dd>
            </>
          )}
        </dl>
      )}
    </InteractiveRegion>
  );
}

const noChanges = () => () => {};
const noVersion = () => 0;

export const actionCardOverlay: OverlayDefinition = {
  id: ACTION_CARD_ID,
  slot: "sidebar",
  modes: ["live", "history"],
  Component: ActionCard,
};
