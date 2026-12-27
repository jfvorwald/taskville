import { useSyncExternalStore } from "react";
import type { ViewerContext } from "../../data/capabilities.ts";
import type { DataStore } from "../../data/store.ts";
import { Anchored, AnchorLayer, InteractiveRegion } from "../../overlays/host/index.ts";
import type { OverlayDefinition, OverlayProps } from "../../overlays/host/types.ts";
import { WaitingCount } from "../../overlays/miniature/counts.tsx";
import { isDesktop, Miniature } from "../../overlays/miniature/Miniature.tsx";
import { occupied } from "../../overlays/miniature/occupied.ts";
import { getSettingsStore } from "../../overlays/settings/store.ts";
import type { ProjectsSource } from "../../wiring/agentWords.ts";
import { breakNote } from "../agents/label.ts";
import { FileScreen } from "../crew/file-screen/FileScreen.tsx";
import { fileScreenStore } from "../crew/file-screen/fileScreenStore.ts";
import { agentAnchorId } from "./anchorId.ts";
import styles from "./labels.module.css";
import { movementLabels } from "./labels.ts";
import { type LineCountStore, movementLineCounts } from "./lineCounts.ts";

export { agentAnchorId };

export interface AgentLabelsProps extends OverlayProps {
  /** The store the city draws, and the projects its words are read from. For the desktop cards. */
  store?: DataStore | undefined;
  projects?: ProjectsSource | undefined;
  connectionOf?: ((projectId: string) => ViewerContext["connection"]) | undefined;
  /** Who the waiting lines leave to their counts. */
  lineCounts?: LineCountStore | undefined;
}

/**
 * Agent name tags in the world-labels slot: cards beside the city at desktop size (M11.18), small
 * tags above the heads below it. The status is the recorded state, shown at once even while the
 * bot is still walking; a walking bot adds a small "on the way" mark.
 */
export function AgentLabels(props: AgentLabelsProps) {
  const { anchors, lineCounts = movementLineCounts } = props;
  const counts = useSyncExternalStore(
    lineCounts.subscribe,
    lineCounts.getSnapshot,
    lineCounts.getSnapshot,
  );
  const desktop = useSyncExternalStore(anchors.subscribe, () => isDesktop(anchors.getViewport()));
  const rows = useSyncExternalStore(
    movementLabels.subscribe,
    movementLabels.getSnapshot,
    movementLabels.getSnapshot,
  );
  const settings = getSettingsStore();
  const { breakTime } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  const screen = useSyncExternalStore(
    fileScreenStore.subscribe,
    fileScreenStore.getSnapshot,
    fileScreenStore.getSnapshot,
  );
  const taken = useSyncExternalStore(
    occupied.subscribe,
    occupied.getSnapshot,
    occupied.getSnapshot,
  );
  if (desktop) {
    return (
      <>
        <Miniature {...props} />
        {/* The screen is left out before it lies over a card. */}
        <AnchorLayer source={anchors} gap={4} margin={48} avoid={taken}>
          <FileScreen agentId={screen.agentId} path={screen.path} surface={props.surface} />
        </AnchorLayer>
      </>
    );
  }
  const counted = new Set(counts.flatMap((line) => line.ids));
  return (
    <>
      <InteractiveRegion className={styles.waiting}>
        <WaitingCount counts={counts} />
      </InteractiveRegion>
      <AnchorLayer source={anchors} gap={4} margin={48}>
        {rows
          .filter((r) => r.kind === undefined && !counted.has(r.id))
          .map((r) => {
            const note = breakTime ? breakNote(r.status, r.onBreak === true) : null;
            return (
              <Anchored
                key={r.id}
                id={r.id}
                anchorId={agentAnchorId(r.id)}
                priority={r.urgent ? 9 : 0}
              >
                <div
                  className={styles.label}
                  data-testid="agent-label"
                  data-agent-id={r.id}
                  data-state={r.state}
                  data-urgent={r.urgent ? "true" : undefined}
                >
                  <span className={styles.name}>{r.name}</span>
                  <span className={styles.status}>{r.status}</span>
                  {r.stopped !== undefined && (
                    <span className={styles.stopped} data-testid="agent-label-stopped">
                      {r.stopped}
                    </span>
                  )}
                  {note !== null && (
                    <span className={styles.onTheWay} data-testid="agent-label-on-break">
                      {note}
                    </span>
                  )}
                  {r.onTheWay && <span className={styles.onTheWay}>on the way</span>}
                </div>
              </Anchored>
            );
          })}
        <FileScreen agentId={screen.agentId} path={screen.path} surface={props.surface} />
      </AnchorLayer>
    </>
  );
}

export const agentLabelsOverlay: OverlayDefinition = {
  id: "agent-labels",
  slot: "world-labels",
  modes: ["live", "history"],
  Component: AgentLabels,
};
