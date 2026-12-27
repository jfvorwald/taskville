import { agentLabel, type Words, withWords } from "../agents/label.ts";
import { buildLabelEntries } from "../agents/labelEntries.ts";
import type { AgentLabelEntry, AgentView } from "../agents/types.ts";
import { type AreaId, CITY_LAYOUT } from "../layout/index.ts";
import type { PresentationState } from "./navigator.ts";

// What the agent-labels overlay draws. The text is the recorded state (M3.05 `agentLabel`), so it
// is right the moment an event arrives; navigation adds the "on the way" mark and, during a walk,
// the place it is walking to.

export interface MovementLabel {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly onTheWay: boolean;
  readonly state: PresentationState;
  /** Needs you: wins label collisions. */
  readonly urgent: boolean;
  /** "Was heading to Test Lab": where the walk a request stopped was going. A line of its own. */
  readonly stopped?: string;
  /** "Helper of Ada 11:52", from the described words. */
  readonly parent?: string;
  /**
   * Set on a subagent the crew layer draws: it is listed (agent list) but has no block agent to
   * tag in the world, so the world labels leave it out. Absent for every other agent.
   */
  readonly kind?: "subagent";
  /**
   * M9.04: the break plan says this agent is on a break. Only a Waiting status ever shows the
   * "on break" note, and only with the Break time setting on. Absent when not on break.
   */
  readonly onBreak?: boolean;
}

export interface Presentation {
  readonly state: PresentationState;
  readonly onTheWay: boolean;
  /** The area of the walk under way; null or absent when standing. */
  readonly toward?: AreaId | null;
  /** The area of the walk a request stopped. */
  readonly stoppedToward?: AreaId | null;
  /** The destination of either was inferred. */
  readonly guessed?: boolean;
}

const areaName = (id: AreaId) => CITY_LAYOUT.areas.find((a) => a.id === id)?.name ?? id;

export function labelRows(
  entries: readonly AgentLabelEntry[],
  presentationFor: (id: string) => Presentation | undefined,
  urgent: ReadonlySet<string> = new Set(),
  crew: ReadonlySet<string> = new Set(),
  onBreak: ReadonlySet<string> = new Set(),
  words?: Words,
  walking: ReadonlySet<string> = new Set(),
): MovementLabel[] {
  return entries.map((e) => {
    const p = presentationFor(e.id);
    // The crew layer draws a subagent where its parent is, so navigation says nothing about it.
    const to = crew.has(e.id) ? undefined : (p?.toward ?? undefined);
    const stop = crew.has(e.id) ? undefined : (p?.stoppedToward ?? undefined);
    const guessed = p?.guessed === true;
    const { name, status } = withWords(e, e.id, words);
    const parent = words?.of(e.id)?.parent;
    return {
      id: e.id,
      name,
      // "Toward Archives · Researching": only the area's own name joins the recorded status.
      status:
        to === undefined
          ? status
          : `${guessed ? "Possibly toward" : "Toward"} ${areaName(to)} · ${status}`,
      // "Toward" already says it is on the way. A helper's own route is drawn by nobody: the crew
      // layer knows whether it walks (M11.36).
      onTheWay: crew.has(e.id) ? walking.has(e.id) : to === undefined && (p?.onTheWay ?? false),
      state: p?.state ?? "idle",
      urgent: urgent.has(e.id),
      ...(stop === undefined
        ? {}
        : { stopped: `Was ${guessed ? "possibly " : ""}heading to ${areaName(stop)}` }),
      ...(crew.has(e.id) ? { kind: "subagent" as const } : {}),
      ...(parent === undefined ? {} : { parent }),
      ...(onBreak.has(e.id) ? { onBreak: true } : {}),
    };
  });
}

/**
 * Label entries for the subagents the crew layer draws. The status leads with what the subagent
 * is doing and adds the attention text after it, so the list still says both.
 */
export function crewLabelEntries(views: readonly AgentView[]): AgentLabelEntry[] {
  return buildLabelEntries(views).map((entry, i) => {
    const view = views[i] as AgentView;
    if (view.attention === undefined) return entry;
    const { attention: _attention, ...doing } = view;
    return { ...entry, status: `${agentLabel(doing).status}; ${entry.status}` };
  });
}

export interface LabelStore {
  /** Keeps the current snapshot (and notifies nobody) when `rows` are equal to it. */
  set(rows: readonly MovementLabel[]): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): readonly MovementLabel[];
}

const sameRow = (a: MovementLabel, b: MovementLabel) =>
  a.id === b.id &&
  a.name === b.name &&
  a.status === b.status &&
  a.onTheWay === b.onTheWay &&
  a.state === b.state &&
  a.urgent === b.urgent &&
  a.stopped === b.stopped &&
  a.parent === b.parent &&
  a.kind === b.kind &&
  (a.onBreak ?? false) === (b.onBreak ?? false);

export function createLabelStore(): LabelStore {
  let rows: readonly MovementLabel[] = [];
  const listeners = new Set<() => void>();
  return {
    set(next) {
      if (next.length === rows.length && next.every((r, i) => sameRow(r, rows[i] as MovementLabel)))
        return;
      rows = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => rows,
  };
}

/** The app-wide label store: the city writes it, the agent-labels overlay reads it. */
export const movementLabels: LabelStore = createLabelStore();

/**
 * Everyone's rows, each as the city says it where the city draws that one: walking, or on a break,
 * is known only there. One row each, in `everyone`'s order; who is only drawn, as one walking out,
 * follows.
 */
export function withDrawn(everyone: LabelStore, drawn: LabelStore): LabelStore {
  let from: readonly [readonly MovementLabel[], readonly MovementLabel[]] | undefined;
  let rows: readonly MovementLabel[] = [];
  return {
    set: everyone.set,
    subscribe(listener) {
      const offEveryone = everyone.subscribe(listener);
      const offDrawn = drawn.subscribe(listener);
      return () => {
        offEveryone();
        offDrawn();
      };
    },
    getSnapshot() {
      const all = everyone.getSnapshot();
      const live = drawn.getSnapshot();
      if (from?.[0] !== all || from[1] !== live) {
        from = [all, live];
        const own = new Map(live.map((row) => [row.id, row]));
        const listed = new Set(all.map((row) => row.id));
        rows = [
          ...all.map((row) => own.get(row.id) ?? row),
          ...live.filter((row) => !listed.has(row.id)),
        ];
      }
      return rows;
    },
  };
}
