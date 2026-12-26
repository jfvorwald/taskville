import type { LineCount } from "../../city/movement/lineCounts.ts";
import { openList } from "../agent-list/drawer.ts";
import styles from "./miniature.module.css";

// M11.18: the waiting lines' counts (M11.24), drawn among the names. Who is behind a number has no
// card: the list names them.

export const countKey = ({ area }: LineCount): string => `count:${area}`;

export const countText = ({ count }: Pick<LineCount, "count">): string => `+${count} waiting`;

/**
 * Below the desktop size, where nothing is laid out: every line's people in one count, which
 * stands where its parent puts it.
 */
export function WaitingCount({ counts }: { counts: readonly LineCount[] }) {
  const count = counts.reduce((sum, line) => sum + line.count, 0);
  if (count === 0) return null;
  return (
    <button type="button" className={styles.count} data-testid="line-count" onClick={openList}>
      {countText({ count })}
    </button>
  );
}
