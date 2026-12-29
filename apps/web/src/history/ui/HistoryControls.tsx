import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { type Surface, withholds } from "../../data/capabilities.ts";
import { drawer } from "../../overlays/agent-list/drawer.ts";
import { useSize } from "../../overlays/header/desktop.ts";
import { singleKey, typing } from "../../overlays/header/keys.ts";
import { useHeaderSlot } from "../../overlays/header/slots.ts";
import { usePrivacy } from "../../overlays/settings/privacy.ts";
import { getSettingsStore } from "../../overlays/settings/store.ts";
import { choiceName } from "../archives/archive-timelines.ts";
import archiveStyles from "../archives/archives.module.css";
import { TimelinePicker } from "../archives/TimelinePicker.tsx";
import type { ReplayRate } from "../state/store.ts";
import { BackToLive } from "./back-to-live.tsx";
import { CLOCK } from "./clock.ts";
import { useHistoryOffered, useHistoryPresentation } from "./HistoryProvider.tsx";
import { HistoryTimeline } from "./HistoryTimeline.tsx";
import styles from "./history.module.css";

/** What Escape closes before it leaves a recording. */
const ON_TOP =
  '[data-testid="action-card"], [data-testid="agent-panel"], [data-escape-first], #settings-panel-body';

export function HistoryControls({ surface }: { surface: Surface }) {
  const slot = useHeaderSlot("history");
  const history = useHistoryPresentation();
  // A page fed by another source than the engine has no recordings to offer (M12.02).
  const offered = useHistoryOffered();
  const range = history.range;
  const privacy = usePrivacy();
  // Which recording, where it is not the live one.
  const archive =
    history.timeline?.kind === "archive"
      ? ` · ${choiceName(history.timeline, history.timelines, withholds(surface, privacy))}`
      : "";
  const chipText =
    history.time === null
      ? ""
      : `HISTORY · ${new Date(history.time).toLocaleString(undefined, CLOCK)}${archive}`;
  // Under the desktop size the row shares its width with the way back: a moment of today is said
  // by its time of day alone. Another day keeps its date.
  const small = useSize() !== "desktop";
  const today =
    history.time !== null && new Date(history.time).toDateString() === new Date().toDateString();
  const chipShown =
    small && today && history.time !== null
      ? `HISTORY · ${new Date(history.time).toLocaleTimeString(undefined, CLOCK)}${archive}`
      : chipText;
  // The list under the city ends where the recording's controls begin.
  const controls = useRef<HTMLDivElement>(null);
  const controlled = history.mode === "history" && range !== null && history.time !== null;
  useLayoutEffect(() => {
    const panel = controls.current;
    const root = panel?.parentElement;
    if (!controlled || !panel || !root) return;
    const place = () =>
      root.style.setProperty("--tv-past", `${root.clientHeight - panel.offsetTop + 4}px`);
    place();
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(root);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--tv-past");
    };
  }, [controlled]);
  const settings = getSettingsStore();
  const { singleKeys } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  useEffect(() => {
    // With no History there is nothing for H to open, so the key is the page's (M12.02).
    if (!offered) return;
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (event.defaultPrevented || event.repeat || typing(event.target)) return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (history.mode !== "history" && !history.pending) return;
        // What stands on top closes first (M11.18): a list, the settings, a sheet that is open.
        // Somebody selected who has no sheet in this moment leaves nothing to close.
        if (drawer.getSnapshot() || document.querySelector(ON_TOP) !== null) return;
        event.preventDefault();
        // Escape only returns to live: nothing under the recording is to take it too.
        event.stopPropagation();
        history.exit();
      } else if (singleKey(event) === "h" && history.mode === "live") {
        event.preventDefault();
        history.enter();
      }
    }
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [history, offered]);
  if (!offered) return null;
  // In the header's place in the page, so that the keyboard takes it with the header.
  const bar = (
    <div className={styles.header} data-history-bar="">
      <button
        type="button"
        onClick={history.enter}
        disabled={(history.pending && !history.choosing) || history.mode === "history"}
        aria-label="History"
        aria-keyshortcuts={singleKeys ? "H" : undefined}
      >
        {/* A clock turned back: the same mark at every size, drawn as the header draws its own. */}
        <svg className={styles.mark} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 12a8 8 0 1 0 2.4-5.7 M4 3.5v4.3h4.3 M12 7.8V12l3.2 1.9" />
        </svg>
        History
      </button>
      {history.mode === "history" && history.time !== null ? (
        <span className={archiveStyles.chip} title={chipText}>
          {chipShown}
        </span>
      ) : null}
      <TimelinePicker surface={surface} />
      {history.error ? <span role="status">{history.error}</span> : null}
      {history.retry ? (
        <button type="button" data-history-retry="" onClick={history.retry}>
          Try again
        </button>
      ) : null}
    </div>
  );
  return (
    <>
      <BackToLive />
      {slot === null ? bar : createPortal(bar, slot)}
      {history.mode === "history" && range && history.time !== null ? (
        <div className={styles.timeline} ref={controls}>
          {/* A recording answers nothing, so no prompt is held for this window (M11.58). */}
          <p className={styles.answers}>
            While History is open, requests are answered in the terminal.
          </p>
          <label htmlFor="history-time">Timeline time</label>
          <input
            id="history-time"
            type="range"
            min={range.first}
            max={range.last}
            step={1}
            value={history.sequence ?? range.first}
            aria-valuetext={new Date(history.time).toLocaleString(undefined, CLOCK)}
            onChange={(event) => history.seek(Number(event.currentTarget.value))}
          />
          {/* The slider says this itself; shown where the choice of recording takes its room above. */}
          {history.timelines.some((choice) => choice.kind === "archive") ? (
            <span className={styles.now} data-history-now="" aria-hidden="true">
              {new Date(history.time).toLocaleString(undefined, CLOCK)}
            </span>
          ) : null}
          <HistoryTimeline surface={surface} />
          <button type="button" onClick={history.playing ? history.pause : history.play}>
            {history.playing ? "Pause" : "Play"}
          </button>
          {/* The name stays with its list: the two take a new line together. */}
          <span className={styles.speed}>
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
          </span>
        </div>
      ) : null}
    </>
  );
}
