import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Button, Dialog, DialogTrigger, Popover } from "react-aria-components";
import headerStyles from "../overlays/header/header.module.css";
import { InteractiveRegion } from "../overlays/host/InteractiveRegion.tsx";
import { FittedRow } from "../overlays/project-picker/FittedRow.tsx";
import type { RigLine } from "./feed.ts";
import type { ViewSource, WatchStatus } from "./source.ts";
import styles from "./watch.module.css";
import { when } from "./when.ts";

// M12.06: what the watch page says where the engine's page says other things: the rigs, what is
// wrong with the connection, the foot and the end of the list.

/** What feeds the page, and what to do where its sign-in is gone. */
export const Feeding = createContext<
  { readonly source: ViewSource; readonly signIn: () => void } | undefined
>(undefined);

function useFeeding() {
  const feeding = useContext(Feeding);
  if (feeding === undefined) throw new Error("A watch's part outside its page");
  return feeding;
}

function useStatus(): WatchStatus {
  const { status } = useFeeding().source;
  return useSyncExternalStore(status.subscribe, status.getSnapshot);
}

/** The time now, moved on once a minute: a day can change under a page left open. */
function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(now, Date.now());
}

const STATE = { online: "online", offline: "offline", unreadable: "not readable" } as const;

const rigCount = (n: number): string => `${n} ${n === 1 ? "rig" : "rigs"}`;

/**
 * `3 rigs, 1 offline`: what stands for the list where it has no room. With no connection, how
 * many there are and no more.
 */
function summary(rigs: readonly RigLine[], live: boolean): string {
  if (!live) return rigCount(rigs.length);
  const of = (state: RigLine["state"]) => rigs.filter((rig) => rig.state === state).length;
  return [
    rigCount(rigs.length),
    of("offline") > 0 ? `${of("offline")} offline` : "",
    of("unreadable") > 0 ? `${of("unreadable")} not readable` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

interface RigProps {
  readonly rig: RigLine;
  readonly times: boolean;
  readonly now: number;
  readonly live: boolean;
}

/**
 * One rig: its name, how it stands and, for a silent one, since when. That one was on is not said
 * while the page itself has no connection: nothing says it still is.
 */
function Rig({ rig, times, now, live }: RigProps) {
  const state = !live && rig.state === "online" ? "unknown" : rig.state;
  const heard =
    rig.state !== "offline"
      ? undefined
      : rig.lastHeard === undefined
        ? "never heard"
        : `last heard ${when(rig.lastHeard, now)}`;
  return (
    <li
      className={styles.rig}
      data-rig-state={state}
      title={heard === undefined ? undefined : `${rig.name ?? `Rig ${rig.place}`}: ${heard}`}
    >
      <bdi className={styles.rigName}>{rig.name ?? `Rig ${rig.place}`}</bdi>
      {state !== "unknown" && ` · ${STATE[state]}`}
      {/* In the open where there is room; told either way. */}
      {heard !== undefined && (
        <span className={times ? styles.heard : styles.unseen}>, {heard}</span>
      )}
    </li>
  );
}

/** Over this many rigs the header counts them instead of naming them. */
const MOST_NAMED = 4;

/** The rigs in place of the projects, fitted into the room there is. */
export function Rigs({ small }: { small: boolean }) {
  const { rigs, link } = useStatus();
  const now = useNow();
  const live = link.state === "live";
  if (rigs.length === 0) return live ? <p className={styles.none}>No rigs yet</p> : null;
  const list = (times: boolean, many: boolean) => (
    <ul className={many ? styles.rigList : styles.rigs} aria-label="Rigs">
      {rigs.map((rig) => (
        <Rig key={rig.key} rig={rig} times={times} now={now} live={live} />
      ))}
    </ul>
  );
  // Three steps: the times in the open, names and states, one count.
  const most = small || rigs.length > MOST_NAMED ? 0 : 2;
  return (
    <FittedRow
      className={headerStyles.filters}
      data-testid="watch-rigs"
      most={most}
      least={0}
      watch={`${live} ${rigs.map((rig) => `${rig.name} ${rig.state} ${rig.lastHeard}`).join()}`}
    >
      {(room) =>
        room > 0 ? (
          list(room > 1, false)
        ) : (
          <DialogTrigger>
            <Button className={headerStyles.action}>{summary(rigs, live)}</Button>
            <Popover placement="bottom start" className={styles.popover}>
              <Dialog aria-label="Rigs" data-testid="watch-rigs">
                {list(true, true)}
              </Dialog>
            </Popover>
          </DialogTrigger>
        )
      }
    </FittedRow>
  );
}

/** What is wrong with the connection, in one sentence; nothing while it is live. */
export function Trouble() {
  const { signIn } = useFeeding();
  const { link } = useStatus();
  const now = useNow();
  const said =
    link.state === "live"
      ? undefined
      : link.state === "connecting"
        ? "Connecting..."
        : link.why === "signed_out"
          ? "Your sign-in has ended."
          : link.why === "busy"
            ? "Too many viewers. Trying again later."
            : `No connection since ${when(link.since, now)}.`;
  return (
    <>
      {/* The status stays, empty, so that what is written into it is heard. */}
      <p className={said === undefined ? headerStyles.quiet : headerStyles.trouble} data-trouble="">
        <span role="status">{said}</span>
      </p>
      {link.state === "lost" && link.why === "signed_out" && (
        <InteractiveRegion>
          <button type="button" className={headerStyles.chip} onClick={signIn}>
            Sign in again
          </button>
        </InteractiveRegion>
      )}
    </>
  );
}

export function Foot() {
  const { rigs } = useStatus();
  // Written on the page by the Worker of a test version (M12.09). A live one writes nothing.
  const { stage, release } = document.documentElement.dataset;
  return (
    <p className={headerStyles.recent} data-testid="watch-foot">
      <svg className={headerStyles.icon} viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      </svg>
      <span>{rigs.length === 0 ? "Watch only" : `Watch only · ${rigCount(rigs.length)}`}</span>
      {stage === "test" && (
        <span className={styles.stage} data-testid="watch-stage">
          {release === undefined ? "Test" : `Test ${release}`}
        </span>
      )}
    </p>
  );
}

export function More() {
  const { rigs } = useStatus();
  return rigs.some((rig) => rig.more) ? <p className={styles.more}>and more</p> : null;
}
