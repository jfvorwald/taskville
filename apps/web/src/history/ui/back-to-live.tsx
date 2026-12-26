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
  useLayoutEffect(() => {
    if (history.mode !== "history") return;
    // The header can grow when live project chips wrap; keep both controls visible.
    const header = document.querySelector<HTMLElement>('[data-slot="header"]');
    if (header === null) return;
    const row = small ? document.querySelector<HTMLElement>("[data-history-bar]") : null;
    const place = () => {
      // A short window's row keeps this much free beside the time and the choice.
      row?.style.setProperty("--tv-back", `${pill.current?.offsetWidth ?? 0}px`);
      setTop(
        Math.max(
          64,
          header.getBoundingClientRect().bottom + 8,
          (row?.getBoundingClientRect().bottom ?? 0) + 4,
        ),
      );
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(header);
    if (row) observer.observe(row);
    if (pill.current) observer.observe(pill.current);
    return () => observer.disconnect();
  }, [history.mode, small]);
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
      Back to live{needsYou > 0 ? ` · ${needsYou} needs you` : ""}
    </button>
  );
}

import { useLayoutEffect, useRef, useState } from "react";
