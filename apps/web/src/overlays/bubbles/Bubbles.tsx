import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { BreakPlan } from "../../city/breaks/types.ts";
import { useBreakPlan } from "../../city/breaks/usePlan.ts";
import { agentAnchorId } from "../../city/movement/index.ts";
import { SILENT_THRESHOLD_MS } from "../../data/domain.ts";
import { useData } from "../../data/react.ts";
import { type DataStore, dataStore } from "../../data/store.ts";
import { quipElapsedMs } from "../../quips/schedule.ts";
import { useTheme } from "../../themes/core/react.ts";
import { useReducedMotion } from "../../wiring/index.ts";
import { Anchored, AnchorLayer } from "../host/index.ts";
import type { AnchorSource, OverlayDefinition, OverlayProps } from "../host/types.ts";
import { crowd, occupied } from "../miniature/occupied.ts";
import { getSettingsStore } from "../settings/store.ts";
import styles from "./bubbles.module.css";
import { bubbleCandidates } from "./candidates.ts";
import { type BreakBubble, selectBubblesWithBreaks } from "./chatter.ts";
import { type Bubble, ownIds, type SeedOf } from "./select.ts";

/** How often the open quip windows are re-checked. Bubbles last 4 s, so this is coarse enough. */
const TICK_MS = 500;

/** How long after the anchors change before the visible set is re-checked (not per frame). */
const ANCHOR_SETTLE_MS = 100;

/** The same margin the layer uses, so "visible" here is what the layer would show. */
const ANCHOR_MARGIN = 48;

/** Paused activity bubbles sit this far into the 4 s fade (past the fade-in, in the hold). */
const ACTIVITY_PAUSED_MS = 1000;

/** A bubble and the key that restarts its fade: the agent plus the event behind the line. */
interface Shown {
  key: string;
  bubble: Bubble | BreakBubble;
  elapsedMs: number | undefined;
}

const NONE: readonly Shown[] = [];
const NOBODY: ReturnType<typeof crowd.getSnapshot> = [];
const nobody = () => NOBODY;

const same = (a: readonly Shown[], b: readonly Shown[]) =>
  a.length === b.length &&
  a.every(
    (x, i) =>
      x.key === b[i].key &&
      x.bubble.line === b[i].bubble.line &&
      x.bubble.fact === b[i].bubble.fact &&
      x.elapsedMs === b[i].elapsedMs,
  );

/**
 * The bubbles to show now. Recomputed when attention changes and on a coarse timer while anything
 * needs attention; React re-renders only when the visible set actually changes.
 */
function useBubbles(
  anchors: AnchorSource,
  selectedAgentId: string | null,
  theme: string,
  store: DataStore,
  history: boolean,
  plan: BreakPlan,
  breakTime: boolean,
  seedOf: SeedOf,
): readonly Shown[] {
  const records = useData((s) => s.attention, store);
  const requests = useData((s) => s.state?.requests, store);
  const [bubbles, setBubbles] = useState(NONE);
  useEffect(() => {
    const update = () => {
      const now = store.now();
      // Agents the layer would hide must not use up one of the three bubbles.
      const candidates = bubbleCandidates(
        records,
        requests ?? {},
        now,
        selectedAgentId,
        seedOf,
      ).filter(
        (c) =>
          anchors.project(agentAnchorId(c.agentId), { margin: ANCHOR_MARGIN })?.visible === true,
      );
      const eventIds = new Map(candidates.map((c) => [c.agentId, c.eventId]));
      const isVisible = (agentId: string) =>
        anchors.project(agentAnchorId(agentId), { margin: ANCHOR_MARGIN })?.visible === true;
      const picked = selectBubblesWithBreaks(
        candidates,
        {
          conversations: plan.conversations,
          agents: plan.agents,
          chatterEnabled: breakTime,
          isVisible,
        },
        { selectedAgentId, now, theme, seedOf },
      );
      const next = picked.map((bubble) => {
        const candidate = candidates.find((item) => item.agentId === bubble.agentId);
        const record = records.find(
          (item) =>
            item.agentId === bubble.agentId &&
            (item.requestId ?? `${item.kind}@${item.since}`) === candidate?.eventId,
        );
        const sinceMs =
          (candidate?.sinceMs ?? now) + (record?.kind === "silent" ? SILENT_THRESHOLD_MS : 0);
        // Chatter pauses at the time since its turn began; an activity bubble pauses at the
        // start of its hold (the frame at 0 is still faded out), so it is visible like live.
        const breakStart =
          bubble.level === "chatter"
            ? plan.conversations.find((c) => c.a === bubble.agentId || c.b === bubble.agentId)
                ?.turnStartedAt
            : undefined;
        return {
          key:
            bubble.level === "chatter" || bubble.level === "activity"
              ? `${bubble.agentId}:${bubble.level}:${bubble.line}`
              : `${bubble.agentId}:${eventIds.get(bubble.agentId)}`,
          bubble,
          elapsedMs: !history
            ? undefined
            : bubble.level === "activity"
              ? ACTIVITY_PAUSED_MS
              : breakStart !== undefined
                ? Math.max(0, now - breakStart)
                : candidate
                  ? (quipElapsedMs(
                      { ...seedOf(candidate.agentId, candidate.eventId), sinceMs },
                      now,
                    ) ?? 0)
                  : undefined,
        };
      });
      setBubbles((prev) => (same(prev, next) ? prev : next));
    };
    update();
    if (records.length === 0 && plan.agents.size === 0) return;
    const timer = setInterval(update, TICK_MS);
    // The camera writes the anchors every frame; settle them into one re-check instead.
    let settle: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = anchors.subscribe(() => {
      settle ??= setTimeout(() => {
        settle = undefined;
        update();
      }, ANCHOR_SETTLE_MS);
    });
    return () => {
      clearInterval(timer);
      clearTimeout(settle);
      unsubscribe();
    };
  }, [anchors, records, requests, selectedAgentId, theme, store, history, plan, breakTime, seedOf]);
  return bubbles;
}

/**
 * Speech bubbles over agents that are stuck: a themed one-liner, plus the tool name for a
 * permission wait. Text is always a React text child.
 */
export function Bubbles({
  mode,
  anchors,
  selection,
  store = dataStore,
  seedOf = ownIds,
  unasked = false,
}: OverlayProps & {
  store?: DataStore;
  seedOf?: SeedOf;
  /** The page was not told what anybody asks: nothing is said for those who do (M12.06). */
  unasked?: boolean;
}) {
  const theme = useTheme((s) => s.themeId);
  const reducedMotion = useReducedMotion();
  const plan = useBreakPlan({ store });
  const settings = getSettingsStore();
  const { breakTime } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  const bubbles = useBubbles(
    anchors,
    selection.selectedId,
    theme,
    store,
    mode === "history",
    plan,
    breakTime,
    seedOf,
  );
  // Cards, signs, requests and people come first: a bubble over one of them is dropped.
  const taken = useSyncExternalStore(
    occupied.subscribe,
    occupied.getSnapshot,
    occupied.getSnapshot,
  );
  // People walk all the time: only a bubble that is up has to know where they are.
  const walkers = bubbles.length === 0 ? nobody : crowd.getSnapshot;
  const people = useSyncExternalStore(crowd.subscribe, walkers, walkers);
  const avoid = useMemo(() => [...taken, ...people], [taken, people]);
  return (
    <AnchorLayer source={anchors} gap={4} margin={ANCHOR_MARGIN} avoid={avoid}>
      {(unasked ? bubbles.filter((b) => b.bubble.level !== "needs_you") : bubbles).map(
        ({ key, bubble: b, elapsedMs }) => (
          <Anchored
            key={key}
            id={`bubble:${key}`}
            anchorId={agentAnchorId(b.agentId)}
            priority={b.level === "needs_you" ? 8 : 4}
          >
            <div
              className={styles.bubble}
              style={
                elapsedMs !== undefined
                  ? { animationPlayState: "paused", animationDelay: `-${elapsedMs}ms` }
                  : undefined
              }
              data-testid="quip-bubble"
              data-agent-id={b.agentId}
              data-level={b.level}
              data-reduced-motion={reducedMotion ? "true" : undefined}
            >
              <span className={styles.line}>{b.line}</span>
              {b.fact !== null && <span className={styles.fact}>{b.fact}</span>}
            </div>
          </Anchored>
        ),
      )}
    </AnchorLayer>
  );
}

export const bubblesOverlay: OverlayDefinition = {
  id: "bubbles",
  slot: "bubbles",
  modes: ["live", "history"],
  Component: Bubbles,
};
