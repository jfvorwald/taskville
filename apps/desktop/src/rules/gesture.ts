// The page may send a link to the system, or write to the clipboard, only when a person has just
// clicked or pressed a key: one press, one opening.

const PRESSES: ReadonlySet<string> = new Set(["mouseDown", "keyDown", "rawKeyDown", "gestureTap"]);
/** How long after a press its opening may still come. */
const RECENT_MS = 2000;

export function createGesture(now: () => number = Date.now) {
  let pressed: number | undefined;
  let used = false;
  const recent = () => pressed !== undefined && now() - pressed <= RECENT_MS;
  return {
    /** One input event of the window, by Electron's names for it and its modifiers. */
    input(type: string, modifiers: readonly string[] = []): void {
      // A key held down is one press.
      if (!PRESSES.has(type) || modifiers.some((name) => name.toLowerCase() === "isautorepeat"))
        return;
      pressed = now();
      used = false;
    },
    /** Whether a press was a moment ago; it stays good for an opening. */
    recent,
    /** Whether an opening is allowed now; uses the press up. */
    take(): boolean {
      const fresh = !used && recent();
      used = true;
      return fresh;
    },
  };
}
