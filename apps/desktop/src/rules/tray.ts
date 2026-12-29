// What the tray shows and when a person is told (M13.06). All of it comes from the city's title.

/** `formatTabTitle` of the web client, read back: a test holds the two together. */
export function titleSays(title: string): Count {
  if (title.endsWith(" - not connected")) return "lost";
  return Number(/^\((\d+)\) /.exec(title)?.[1] ?? 0);
}

/** How many need the person, or that the engine is not heard from. */
export type Count = number | "lost";

/** The icon's file name, without its ending: above nine one picture says so. */
export const iconName = (count: Count): string =>
  count === "lost" || count === 0 ? "tray" : count > 9 ? "tray-more" : `tray-${count}`;

export const LOST = "The engine does not answer";

export const words = (count: Count): string => {
  if (count === "lost") return `Taskville: ${LOST}`;
  if (count === 0) return "Taskville";
  return `${count} ${count === 1 ? "needs" : "need"} you in Taskville`;
};

/** The notification's one line: no name, no command, nothing an agent wrote. */
export const notice = (count: number): string =>
  count === 1 ? "Somebody needs you in Taskville" : `${count} need you in Taskville`;

/** A page that has just loaded says nothing for a moment before it says its number. */
const SETTLE_MS = 1000;

/**
 * Tells of a number that grew while the window was not in front. A lost connection is no drop, and
 * a plain title is one only once it has lasted: what comes back the same is not told again.
 */
export function createNews(tell: (count: number) => void) {
  let last = 0;
  let fall: NodeJS.Timeout | undefined;
  return (count: Count, inFront: boolean): void => {
    clearTimeout(fall);
    if (count === "lost") return;
    if (count === 0) {
      fall = setTimeout(() => {
        last = 0;
      }, SETTLE_MS);
      return;
    }
    if (count > last && !inFront) tell(count);
    last = count;
  };
}
