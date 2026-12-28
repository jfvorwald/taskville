import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { getSoundscape } from "../../audio/index.ts";
import { getSoundSettingsStore } from "../../audio/settings.ts";
import { movementLabels } from "../../city/movement/labels.ts";
import { useProjectFilter } from "../../data/project.ts";
import { useData } from "../../data/react.ts";
import { type ReleaseIdentity, shortReleaseId } from "../../release/identity.ts";
import { ReleaseBanner } from "../../release/ReleaseBadge.tsx";
import { formatWaiting } from "../action-card/format.ts";
import { AGENTS_BUTTON, drawer } from "../agent-list/drawer.ts";
import { ListSource } from "../agent-list/source.ts";
import { InteractiveRegion } from "../host/InteractiveRegion.tsx";
import type { AgentCounts } from "../host/types.ts";
import { Page } from "../page.ts";
import { ProjectPicker } from "../project-picker/ProjectPicker.tsx";
import { soundChanged, useSoundEnabled } from "../settings/soundState.ts";
import { getSettingsStore } from "../settings/store.ts";
import type { OtherProjectNeedsYou } from "./attention.ts";
import { describeCounts, formatCounts } from "./counts.ts";
import styles from "./header.module.css";
import { REQUESTS_BUTTON } from "./keys.ts";
import { SharedMark } from "./SharedMark.tsx";
import { HEADER_SLOTS } from "./slots.ts";

export interface DesktopHeaderProps {
  readonly counts: AgentCounts;
  readonly otherProjects: readonly OtherProjectNeedsYou[];
  readonly release: ReleaseIdentity | null;
  /** Opens the request that has waited longest, in whichever project it is. */
  readonly onOldest?: (() => void) | undefined;
  /** While a recording is shown: how many need you now. `counts` are then the recording's. */
  readonly liveNeedsYou?: number | undefined;
  /** The city shows every project at once. */
  readonly everyProject?: boolean | undefined;
  /** A project the counts include is behind or not read yet. */
  readonly partial?: boolean | undefined;
  /** When the engine was last heard, where the picture shown is the live one. */
  readonly contactAt?: number | undefined;
  /** Under the desktop size: the same counts as marks, each named for a screen reader. */
  readonly small?: boolean | undefined;
  /** Under the desktop size, one project at a time: the others that wait on you. */
  readonly others?: ReactNode;
}

/** What to say when the city may be behind, and where a line may end. Nothing while it is live. */
const TROUBLE: Readonly<Record<string, string>> = {
  connecting: "Connecting to|Taskville...",
  // Followed by how old the picture is, outside of what is read aloud.
  stale: "Engine offline.",
  // The engine answers, and this project has not been read up to date, or cannot be.
  behind: "Not up to date.|This is what|was last known.",
  failed: "Taskville cannot be|reached. This is what|was last known.",
};

/**
 * How the city's own stream to the engine stands (M11.36). One project's view can be behind while
 * it is live, and the engine is not offline then. Undefined where there is no city.
 */
export const EngineStream = createContext<string | undefined>(undefined);

/** How old the picture is, where that is known, by the page's own clock and counted on every second. */
/** A sentence whose parts, between the bars, each stay on one line: the widest is its least width. */
function InParts({ children }: { children: string }) {
  return children.split("|").map((part, at) => (
    <Fragment key={part}>
      {at > 0 && " "}
      <span className={styles.part}>{part}</span>
    </Fragment>
  ));
}

function LastKnown({ at }: { at: number | undefined }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  // From 100 hours on a line may end within the age too: the sentence never needs more room.
  const age = formatWaiting(now - (at ?? now)).replace(/(?<=\d{3}h) /u, "|");
  const said = at === undefined ? "This is what|was last known." : `Last known|${age} ago.`;
  return (
    <>
      {" "}
      <InParts>{said}</InParts>
    </>
  );
}

/**
 * Sound, on or off, from the header. The same soundscape and setting as the settings panel: the
 * first press starts audio from the click, later ones mute it.
 */
function SoundButton() {
  const soundscape = getSoundscape();
  const settings = getSoundSettingsStore();
  const { muted } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  const on = useSoundEnabled(soundscape) && !muted;
  const press = async () => {
    if (soundscape.enabled) {
      settings.set("muted", !settings.getSnapshot().muted);
      return;
    }
    try {
      await soundscape.enable();
    } catch {
      return;
    }
    settings.set("muted", false);
    soundChanged();
  };
  return (
    <InteractiveRegion className={styles.sound}>
      <button
        type="button"
        className={styles.action}
        aria-label="Sound"
        aria-pressed={on}
        onClick={press}
      >
        <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9h4l5-4v14l-5-4H4z" />
          {on ? (
            <path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" />
          ) : (
            <path d="M16 9l5 6M21 9l-5 6" />
          )}
        </svg>
      </button>
    </InteractiveRegion>
  );
}

const LIVE_GROUP = { role: "group", "aria-label": "Live" } as const;

const unfollowed = () => () => {};
const untroubled = () => false;

/**
 * The header at desktop size: the mark and name, the projects, who needs you and how many agents
 * there are. History, sound and settings follow at the right.
 */
export function DesktopHeader(props: DesktopHeaderProps) {
  const { counts, otherProjects, release, onOldest, liveNeedsYou, everyProject, small } = props;
  const { others } = props;
  const connection = useData((s) => s.connection);
  // Everyone the list holds, also those a filter leaves out of the city.
  const everyone = useContext(ListSource)?.labels ?? movementLabels;
  const agents = useSyncExternalStore(
    everyone.subscribe,
    everyone.getSnapshot,
    everyone.getSnapshot,
  ).length;
  const limited = useProjectFilter() !== null && everyProject === true;
  const open = useSyncExternalStore(drawer.subscribe, drawer.getSnapshot);
  const settings = getSettingsStore();
  const { singleKeys } = useSyncExternalStore(
    settings.subscribe,
    settings.getSnapshot,
    settings.getSnapshot,
  );
  const stream = useContext(EngineStream);
  // The engine's own trouble comes first: one project can have been given up before it.
  const troubled = connection === "stale" || connection === "failed";
  // A page fed by another source says its own trouble, in its own words.
  const page = useContext(Page);
  const fedTrouble = useSyncExternalStore(
    page?.troubled.subscribe ?? unfollowed,
    page?.troubled.getSnapshot ?? untroubled,
  );
  const trouble =
    page === undefined
      ? TROUBLE[stream === "stale" ? stream : troubled && stream === "live" ? "behind" : connection]
      : undefined;
  const offline = trouble === TROUBLE.stale || trouble === TROUBLE.failed || fedTrouble;
  const { needsYou } = counts;
  const recorded = liveNeedsYou !== undefined;
  const waiting = liveNeedsYou ?? needsYou;
  return (
    <div
      className={small ? `${styles.bar} ${styles.small}` : styles.bar}
      data-whole=""
      data-fed={page === undefined ? undefined : ""}
    >
      <ReleaseBanner release={release} />
      <div className={styles.brand}>
        <svg className={styles.mark} viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10" />
        </svg>
        <span>{page === undefined ? "Taskville" : <bdi>{page.name}</bdi>}</span>
        {/* What this computer shares is the engine's page's to say, and its to ask. */}
        {page === undefined && <SharedMark />}
      </div>
      {page !== undefined && <page.Sources small={small === true} />}
      {page === undefined && !small && (
        <ProjectPicker
          filters={otherProjects}
          everyProject={everyProject}
          crowded={recorded || limited}
          beside={[trouble, props.partial, waiting, agents, recorded && needsYou].join()}
          offline={offline}
        />
      )}
      {/* Under the desktop size the filter is a list, whose first choice is the way back. */}
      {page === undefined && small && (
        <ProjectPicker everyProject={everyProject} offline={offline} />
      )}
      {/* Under the row where it is short; in it at desktop size. */}
      {/* Marked only while it holds something to see, which makes room under the header. */}
      <div
        className={styles.under}
        data-header-under={
          trouble !== undefined || fedTrouble || (small && others) ? "" : undefined
        }
        data-recorded={recorded || undefined}
      >
        {/* The status stays, empty, so that what is written into it is heard: the age is not. */}
        {page === undefined ? (
          <p className={trouble === undefined ? styles.quiet : styles.trouble} data-trouble="">
            <span role="status">{trouble !== undefined && <InParts>{trouble}</InParts>}</span>
            {/* Of the live city only: a recording is not what was last known. */}
            {trouble === TROUBLE.stale && !recorded && <LastKnown at={props.contactAt} />}
          </p>
        ) : (
          <page.Trouble />
        )}
        {small && others}
      </div>
      <div className={styles.actions}>
        {/* The whole count, said when it changes; the button beside it shows what matters. */}
        <p
          className={styles.unseen}
          role="status"
          aria-label={`${recorded ? "Recorded: " : ""}${describeCounts(counts)}`}
          data-needs-you={needsYou > 0 ? "true" : undefined}
        >
          {formatCounts(counts)}
        </p>
        {recorded && needsYou > 0 && !small && (
          <p className={styles.recorded} data-testid="recorded-needs" aria-hidden="true">
            Recorded: <strong>{needsYou}</strong> {needsYou === 1 ? "needs you" : "need you"}
          </p>
        )}
        {/* Offline, everything is as last known, and the sentence above says so. */}
        {props.partial && !offline && (
          <span
            className={styles.partial}
            role="img"
            aria-label="Totals are partial"
            title="Totals are partial: not every project is up to date"
          >
            {/* A sign where the row has no room for the word. */}
            {small ? "≈" : "So far:"}
          </span>
        )}
        <InteractiveRegion className={styles.group}>
          {waiting > 0 && (
            <span className={styles.live} {...(recorded ? LIVE_GROUP : {})}>
              <button
                type="button"
                className={`${styles.action} ${styles.need}`}
                aria-label={
                  small
                    ? `${recorded ? "Live: " : ""}${waiting} ${waiting === 1 ? "needs you" : "need you"}`
                    : undefined
                }
                {...{ [REQUESTS_BUTTON]: "" }}
                onClick={onOldest}
                aria-keyshortcuts={singleKeys ? "N Alt+Shift+N" : "Alt+Shift+N"}
              >
                <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z M10 21h4" />
                </svg>
                {recorded && !small && "Live: "}
                <strong>{waiting}</strong>
                {!small && ` ${waiting === 1 ? "needs you" : "need you"}`}
              </button>
            </span>
          )}
          <button
            type="button"
            className={styles.action}
            aria-expanded={open}
            aria-keyshortcuts={singleKeys ? "L" : undefined}
            aria-label={small ? `Agents ${agents}` : undefined}
            {...{ [AGENTS_BUTTON]: "" }}
            onClick={drawer.toggle}
          >
            <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M2 21a7 7 0 0 1 14 0 M16 4a4 4 0 0 1 0 7 M18 14a6 6 0 0 1 4 7" />
            </svg>
            {!small && "Agents "}
            <span className={styles.number}>{agents}</span>
          </button>
        </InteractiveRegion>
      </div>
      {/* Where there is little room, sound is in settings. */}
      {!small && <SoundButton />}
      {/* History and the Settings button, drawn by their owners, are taken after the header's own. */}
      <span className={styles.slot} ref={HEADER_SLOTS.history} />
      <span className={styles.slot} ref={HEADER_SLOTS.settings} />
      {release !== null && (
        // The build is named for tests and screen readers; the header stays quiet.
        <span className={styles.unseen} data-environment={release.environment}>
          {release.environment} · {shortReleaseId(release.id)}
        </span>
      )}
    </div>
  );
}
