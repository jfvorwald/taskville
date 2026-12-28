// The page may send a link to the system only when a person has just clicked or pressed a key:
// one press, one opening.

const PRESSES: ReadonlySet<string> = new Set(["mouseDown", "keyDown", "rawKeyDown", "gestureTap"]);
/** How long after a press its opening may still come. */
const RECENT_MS = 2000;

export function createGesture(now: () => number = Date.now) {
  let pressed: number | undefined;
  return {
    /** One input event of the window, by Electron's name for it. */
    input(type: string): void {
      if (PRESSES.has(type)) pressed = now();
    },
    /** Whether an opening is allowed now; uses the press up. */
    take(): boolean {
      const fresh = pressed !== undefined && now() - pressed <= RECENT_MS;
      pressed = undefined;
      return fresh;
    },
  };
}
