import { useContext, useEffect, useSyncExternalStore } from "react";
import { DEFAULT_PROJECT_ID, selectProject, useCurrentProjectId } from "../../data/project.ts";
import { useData } from "../../data/react.ts";
import { type DataStore, dataStore } from "../../data/store.ts";
import { useRelease } from "../../release/identity.ts";
import { ReleaseBadge, ReleaseBanner } from "../../release/ReleaseBadge.tsx";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import type { OverlayDefinition, OverlayProps } from "../host/types.ts";
import { heardLast } from "../miniature/list.ts";
import { ProjectPicker } from "../project-picker/ProjectPicker.tsx";
import { needingYou, selectAttentionHeader } from "./attention.ts";
import { AttentionChips } from "./attentionChips.tsx";
import { useAttentionFeed, useAttentionReady, useStrictAttribution } from "./attentionSync.ts";
import { describeCounts, formatCounts } from "./counts.ts";
import { DesktopHeader, EngineStream } from "./DesktopHeader.tsx";
import { useDesktop } from "./desktop.ts";
import styles from "./header.module.css";

/**
 * The counts line at the top of the screen, `3 active · 1 needs you`, and one chip for each other
 * project that has an agent waiting on you (`Beta: 2 need you`); a chip opens that project.
 */
export function CountsHeader({
  selectors,
  mode,
  onOldest,
  partial,
  contactAt,
  liveStore = dataStore,
  everyProject,
  city = false,
  small = false,
}: OverlayProps & {
  /** The app's city of every project, live or in a recording: the header's list moves about it. */
  city?: boolean | undefined;
  /** The app asks for the header of marks where the window is under the desktop size. */
  small?: boolean | undefined;
  /** The city shows every project at once. */
  everyProject?: boolean | undefined;
  onOldest?: (() => void) | undefined;
  /** A project the counts include is behind or not read yet. */
  partial?: boolean | undefined;
  /** When the engine was last heard, where the picture shown is the live one. */
  contactAt?: number | undefined;
  /** What is live while the header's own counts are a recording's. */
  liveStore?: DataStore | undefined;
}) {
  const desktop = useDesktop();
  // The requests' waits stop where the sentence about the engine counts from (M11.45).
  const offline = useContext(EngineStream) === "stale";
  useEffect(() => {
    heardLast(offline ? contactAt : undefined);
    return () => heardLast(undefined);
  }, [offline, contactAt]);
  const { counts } = selectors;
  const value = useSyncExternalStore(counts.subscribe, counts.getSnapshot, counts.getSnapshot);
  const feed = useAttentionFeed();
  const currentProjectId = useCurrentProjectId();
  const ready = useAttentionReady();
  const strict = useStrictAttribution();
  // Over every project at once, each with someone waiting is marked, the chosen one too.
  const shownAlone = everyProject ? null : currentProjectId;
  const { needsYouTotal, otherProjects } = selectAttentionHeader(feed, shownAlone, strict);
  const stored = useData(
    (s) => (strict ? needingYou(s.attention, true) : s.counts.needsYou),
    liveStore,
  );
  // Live needs-you totals span every project once the feed is ready. History keeps its
  // recorded count as text; the way to a request stays a matter of what is live.
  const needsYou = mode === "live" && ready ? needsYouTotal : value.needsYou;
  const shown = { ...value, needsYou };
  const away = currentProjectId !== DEFAULT_PROJECT_ID;
  const release = useRelease();
  const others =
    otherProjects.length > 0 || away ? (
      <InteractiveRegion
        className={styles.chips}
        {...(mode === "history" ? { role: "group", "aria-label": "Live" } : {})}
      >
        <AttentionChips otherProjects={otherProjects} onSwitch={selectProject} />
        {away ? (
          // Kept alongside the picker: one click home, and the only way back when unpaired.
          <button
            type="button"
            className={styles.chip}
            onClick={() => selectProject(DEFAULT_PROJECT_ID)}
          >
            Back to Unsorted
          </button>
        ) : null}
      </InteractiveRegion>
    ) : null;
  if (desktop || small) {
    return (
      <DesktopHeader
        small={!desktop}
        others={city ? null : others}
        counts={shown}
        otherProjects={otherProjects}
        release={release}
        onOldest={onOldest}
        everyProject={everyProject}
        partial={partial}
        contactAt={contactAt}
        liveNeedsYou={mode === "history" ? (ready ? needsYouTotal : stored) : undefined}
      />
    );
  }
  return (
    <div className={styles.row}>
      <ReleaseBanner release={release} />
      <p
        className={styles.counts}
        role="status"
        aria-label={describeCounts(shown)}
        data-needs-you={needsYou > 0 ? "true" : undefined}
      >
        {formatCounts(shown)}
      </p>
      <ProjectPicker />
      {others}
      <ReleaseBadge release={release} />
    </div>
  );
}

export const countsHeaderOverlay: OverlayDefinition = {
  id: "counts-header",
  slot: "header",
  modes: ["live", "history"],
  Component: CountsHeader,
};
