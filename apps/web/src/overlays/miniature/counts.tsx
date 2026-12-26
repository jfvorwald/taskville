import { useSyncExternalStore } from "react";
import { type LineCount, movementLineCounts } from "../../city/movement/lineCounts.ts";
import { openList } from "../agent-list/drawer.ts";
import { isPointSource } from "../host/anchors.ts";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import type { OverlayProps } from "../host/types.ts";
import styles from "./miniature.module.css";

// M11.18: the waiting lines' counts (M11.24), drawn among the names. Who is behind a number has no
// card: the list names them.

export const countKey = ({ area }: LineCount): string => `count:${area}`;

export const countText = ({ count }: LineCount): string => `+${count} waiting`;

/** Below the desktop size, where nothing is laid out: each count at its own place. */
export function PinnedCounts({
  counts,
  anchors,
}: {
  counts: readonly LineCount[];
  anchors: OverlayProps["anchors"];
}) {
  useSyncExternalStore(anchors.subscribe, anchors.getVersion, anchors.getVersion);
  return counts.map((line) => {
    const at = isPointSource(anchors) ? anchors.projectPoint([line.x, line.y, line.z]) : null;
    if (at === null || !at.visible) return null;
    return (
      <InteractiveRegion
        key={line.area}
        className={styles.pinned}
        style={{ left: at.x, top: at.y }}
      >
        <button type="button" className={styles.count} data-testid="line-count" onClick={openList}>
          {countText(line)}
        </button>
      </InteractiveRegion>
    );
  });
}

/** The counts over the short city, where the reading area stands in place of the names. */
export function CityCounts({ anchors }: { anchors: OverlayProps["anchors"] }) {
  const counts = useSyncExternalStore(
    movementLineCounts.subscribe,
    movementLineCounts.getSnapshot,
    movementLineCounts.getSnapshot,
  );
  return (
    <div className={styles.shortCity}>
      <PinnedCounts counts={counts} anchors={anchors} />
    </div>
  );
}
