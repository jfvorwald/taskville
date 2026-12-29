import { memo } from "react";
import {
  applyRegistration,
  initialEntities,
} from "../../../../../packages/domain/src/reducer/index.ts";
import type { StoredEnvelope } from "../../data/domain.ts";
import { CLOCK } from "./clock.ts";
import styles from "./crew-bars.module.css";

export interface CrewRun {
  agentId: string;
  parentId: string;
  name: string;
  startSequence: number;
  startedAt: number;
  finishedSequence?: number;
  finishedAt?: number;
  /** The finish preceded the first registration, so the start is clamped and the duration unknown. */
  clamped?: true;
  /** Always absent: a heuristic registration never forms or changes a run. */
  heuristic?: never;
}

const ROW = 12;
const MIN_WIDTH = 2;

/**
 * Subagent runs from recorded events. Links, names and kinds come from the domain's own
 * registration rule (`applyRegistration`), so a heuristic registration never creates, moves or
 * renames a run. A run opens at the agent's first recorded registration and closes at its first
 * `agent.finished`, which may arrive before any registration. Times come from `clock`: received
 * time for the live recording, occurred time for an archive.
 */
export function crewRuns(
  events: readonly StoredEnvelope[],
  clock: (event: StoredEnvelope) => number = (event) => Date.parse(event.receivedAt),
): CrewRun[] {
  // Each agent's record depends only on its own registrations, so every agent folds its own
  // state: one shared state would copy the whole agents map on every write.
  const entities = new Map<string, ReturnType<typeof initialEntities>>();
  const opened = new Map<string, { sequence: number; at: number }>();
  const closed = new Map<string, { sequence: number; at: number }>();
  for (const event of events) {
    const agentId = event.agentId;
    if (!agentId) continue;
    const mark = { sequence: event.ingestSequence, at: clock(event) };
    if (event.type === "agent.registered") {
      const next = applyRegistration(entities.get(agentId) ?? initialEntities(), event, agentId);
      entities.set(agentId, next);
      const seq = next.agents[agentId]?.registeredSeq;
      if (seq === event.ingestSequence && !opened.has(agentId)) opened.set(agentId, mark);
    } else if (event.type === "agent.finished" && !closed.has(agentId)) {
      closed.set(agentId, mark);
    }
  }
  const runs: CrewRun[] = [];
  for (const [agentId, open] of opened) {
    const agent = entities.get(agentId)?.agents[agentId];
    if (agent?.kind !== "subagent" || agent.parentAgentId === undefined) continue;
    const close = closed.get(agentId);
    // A finish recorded before the first registration also bounds the start.
    const clamped = close !== undefined && close.sequence < open.sequence;
    const start = clamped ? close : open;
    runs.push({
      agentId,
      parentId: agent.parentAgentId,
      name: agent.displayName ?? "",
      startSequence: start.sequence,
      startedAt: start.at,
      ...(close ? { finishedSequence: close.sequence, finishedAt: close.at } : {}),
      ...(clamped ? { clamped: true as const } : {}),
    });
  }
  return runs;
}

interface CrewBarsProps {
  runs: readonly CrewRun[];
  parentId: string;
  range: { first: number; last: number };
}

/**
 * The bars for one parent. A plain function that hands off to a memoized body, so a playhead
 * tick that leaves runs, parent and range unchanged never reaches the bars' markup.
 */
export function CrewBars(props: CrewBarsProps) {
  return <Bars {...props} />;
}

const Bars = memo(function Bars({ runs, parentId, range }: CrewBarsProps) {
  const own = runs.filter((run) => run.parentId === parentId);
  if (!own.length) return null;
  const span = Math.max(1, range.last - range.first);
  const place = (sequence: number) =>
    Math.min(100, Math.max(0, ((sequence - range.first) / span) * 100));
  return (
    // biome-ignore lint/a11y/useSemanticElements: the test pins role="group"; a fieldset would bring form semantics to a non-form.
    <div
      className={styles.crew}
      role="group"
      aria-label="Subagent runs"
      style={{ height: own.length * ROW }}
    >
      {own.map((run, row) => {
        const left = place(run.startSequence);
        const right = run.finishedSequence === undefined ? 100 : place(run.finishedSequence);
        const when = Number.isFinite(run.startedAt)
          ? new Date(run.startedAt).toLocaleString(undefined, CLOCK)
          : "start time unknown";
        const took = (run.finishedAt ?? Number.NaN) - run.startedAt;
        const tail =
          run.finishedAt === undefined
            ? "running"
            : !run.clamped && Number.isFinite(took) && took >= 0
              ? `ran ${Math.round(took / 1000)}s`
              : "duration unknown";
        return (
          <div
            key={run.agentId}
            className={styles.bar}
            role="img"
            data-state={run.finishedSequence === undefined ? "running" : "finished"}
            aria-label={`${run.name} · ${when} · ${tail}`}
            style={{
              left: `min(${left}%, calc(100% - ${MIN_WIDTH}px))`,
              width: `max(${MIN_WIDTH}px, ${right - left}%)`,
              top: row * ROW,
            }}
          />
        );
      })}
    </div>
  );
});
