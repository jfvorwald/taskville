import { useAttentionReady, useNeedsYouTotal } from "../../overlays/header/attentionSync.ts";
import { useSize } from "../../overlays/header/desktop.ts";
import styles from "./back-to-live.module.css";
import { useHistoryPresentation } from "./HistoryProvider.tsx";

export function BackToLive() {
  const history = useHistoryPresentation();
  const ready = useAttentionReady();
  const total = useNeedsYouTotal();
  const needsYou = ready ? total : 0;
  const [top, setTop] = useState(64);
  const pill = useRef<HTMLButtonElement>(null);
  // Under the desktop size the recording's own row stands under the header, and this under it.
  const small = useSize() !== "desktop";
  // What the recording's row holds, so that the pill is placed again when its time appears.
  const shown = history.time !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shown` is when the row gains its time.
  useLayoutEffect(() => {
    if (history.mode !== "history") return;
    // The header can grow when live project chips wrap; keep both controls visible.
    const header = document.querySelector<HTMLElement>('[data-slot="header"]');
    if (header === null) return;
    const row = small ? document.querySelector<HTMLElement>("[data-history-bar]") : null;
    const place = () => {
      // Under the desktop size it shares the time's row, which keeps this much free for it.
      row?.style.setProperty("--tv-back", `${pill.current?.offsetWidth ?? 0}px`);
      const beside = [
        ...(row?.querySelectorAll<HTMLElement>(
          ':scope > span[title^="HISTORY"], :scope > select',
        ) ?? []),
      ].find((element) => element.offsetHeight > 1);
      setTop(
        beside === undefined
          ? Math.max(64, header.getBoundingClientRect().bottom + 8)
          : beside.getBoundingClientRect().top,
      );
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(header);
    if (row) observer.observe(row);
    if (pill.current) observer.observe(pill.current);
    return () => observer.disconnect();
  }, [history.mode, small, shown]);
  if (history.mode !== "history") return null;
  return (
    <button
      ref={pill}
      type="button"
      className={styles.pill}
      style={{ top }}
      data-needs-you={needsYou > 0}
      onClick={history.exit}
    >
      <span>Back to live</span>
      {needsYou > 0 && (
        <>
          {/* Where the row is narrow the two stand one over the other, with no dot to see. */}
          <span className={styles.dot}> · </span>
          <span>
            {needsYou} {needsYou === 1 ? "needs" : "need"} you
          </span>
        </>
      )}
    </button>
  );
}

import { useLayoutEffect, useRef, useState } from "react";
