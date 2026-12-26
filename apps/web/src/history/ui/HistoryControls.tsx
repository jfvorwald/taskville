import { useEffect } from "react";
import { OWN_ESCAPE_SELECTOR } from "../../city/interaction/escape.ts";
import archiveStyles from "../archives/archives.module.css";
import { TimelinePicker } from "../archives/TimelinePicker.tsx";
import type { ReplayRate } from "../state/store.ts";
import { BackToLive } from "./back-to-live.tsx";
import { useHistoryPresentation } from "./HistoryProvider.tsx";
import { HistoryTimeline } from "./HistoryTimeline.tsx";
import styles from "./history.module.css";

function editing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('textarea, select, [role="textbox"]')) return true;
  return (
    target instanceof HTMLInputElement &&
    !["range", "button", "checkbox", "radio", "submit", "reset"].includes(target.type)
  );
}

export function HistoryControls() {
  const history = useHistoryPresentation();
  const range = history.range;
  const chipText =
    history.time === null
      ? ""
      : `HISTORY · ${new Date(history.time).toLocaleString()}${
          history.timeline?.kind === "archive" ? ` · ${history.timeline.label}` : ""
        }`;
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        editing(event.target)
      )
        return;
      const key = event.key.toLowerCase();
      // A list open over the city closes first (M11.18).
      if (key === "escape" && document.querySelector("[data-escape-first]") !== null) return;
      // A dialog keeps its own Escape.
      if (
        key === "escape" &&
        event.target instanceof HTMLElement &&
        event.target.closest(OWN_ESCAPE_SELECTOR) !== null
      )
        return;
      if (key === "h" && history.mode === "live") {
        event.preventDefault();
        history.enter();
      } else if (
        (key === "escape" || key === "l") &&
        (history.mode === "history" || history.pending)
      ) {
        event.preventDefault();
        // Escape only returns to live: stop it before the panel and city listeners clear the selection.
        if (key === "escape") event.stopPropagation();
        history.exit();
      }
    }
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [history]);
  return (
    <>
      <BackToLive />
      <div className={styles.header}>
        <button
          type="button"
          onClick={history.enter}
          disabled={history.pending || history.mode === "history"}
          aria-label="History"
        >
          {/* A clock turned back: the same mark at every size, drawn as the header draws its own. */}
          <svg className={styles.mark} viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 12a8 8 0 1 0 2.4-5.7 M4 3.5v4.3h4.3 M12 7.8V12l3.2 1.9" />
          </svg>
          History
        </button>
        {history.mode === "history" && history.time !== null ? (
          <span className={archiveStyles.chip} title={chipText}>
            {chipText}
          </span>
        ) : null}
        <TimelinePicker />
        {history.error ? <span role="status">{history.error}</span> : null}
      </div>
      {history.mode === "history" && range && history.time !== null ? (
        <div className={styles.timeline}>
          <label htmlFor="history-time">Timeline time</label>
          <input
            id="history-time"
            type="range"
            min={range.first}
            max={range.last}
            step={1}
            value={history.sequence ?? range.first}
            aria-valuetext={new Date(history.time).toLocaleString()}
            onChange={(event) => history.seek(Number(event.currentTarget.value))}
          />
          <HistoryTimeline />
          <button type="button" onClick={history.playing ? history.pause : history.play}>
            {history.playing ? "Pause" : "Play"}
          </button>
          <label htmlFor="history-speed">Playback speed</label>
          <select
            id="history-speed"
            value={history.rate}
            onChange={(event) => history.setRate(Number(event.currentTarget.value) as ReplayRate)}
          >
            {[1, 10, 60, 600].map((rate) => (
              <option key={rate} value={rate}>
                {rate}x
              </option>
            ))}
          </select>
          <button type="button" onClick={history.exit}>
            Return live
          </button>
        </div>
      ) : null}
    </>
  );
}
