export interface Size {
  width: number;
  height: number;
}
export interface Rect extends Size {
  x: number;
  y: number;
}

export const LEAST: Size = { width: 480, height: 360 };
const USUAL: Size = { width: 1280, height: 820 };
/** How much of the title bar has to be on a screen for the window to be moved by hand. */
const GRIP = { width: 100, height: 20 };

function isRect(value: unknown): value is Rect {
  const rect = value as Partial<Rect> | null;
  return (
    typeof rect === "object" &&
    rect !== null &&
    [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
  );
}

const overlap = (a: number, aSize: number, b: number, bSize: number) =>
  Math.max(0, Math.min(a + aSize, b + bSize) - Math.max(a, b));

const covered = (window: Rect, screen: Rect) =>
  overlap(window.x, window.width, screen.x, screen.width) *
  overlap(window.y, window.height, screen.y, screen.height);

const reaches = (window: Rect, screen: Rect) =>
  Math.min(window.x + window.width, screen.x + screen.width) - Math.max(window.x, screen.x) >=
    GRIP.width &&
  window.y >= screen.y &&
  window.y <= screen.y + screen.height - GRIP.height;

const fit = (size: Size, screen: Size): Size => ({
  width: Math.max(LEAST.width, Math.min(size.width, screen.width)),
  height: Math.max(LEAST.height, Math.min(size.height, screen.height)),
});

/**
 * Where to open the window. `screens` are the work areas, the primary one first. Without a place
 * that can be reached, only the size is given and the system places the window.
 */
export function placeWindow(saved: unknown, screens: readonly Rect[]): Rect | Size {
  const primary = screens[0] ?? { x: 0, y: 0, ...USUAL };
  if (!isRect(saved)) return fit(USUAL, primary);
  // Each screen measures the window for itself; of those that reach it, the one showing most.
  let best: Rect | undefined;
  let most = -1;
  for (const screen of screens) {
    const window = { x: saved.x, y: saved.y, ...fit(saved, screen) };
    if (!reaches(window, screen)) continue;
    const shown = covered(window, screen);
    if (shown > most) [best, most] = [window, shown];
  }
  return best ?? fit(saved, primary);
}

/**
 * Where the small window goes: the place it was left, if it can still be reached there, else the
 * lower right corner of the screen `here`. Its size is always the least.
 */
export function placeSmall(saved: unknown, here: Rect, screens: readonly Rect[]): Rect {
  if (isRect(saved)) {
    const kept = { x: saved.x, y: saved.y, ...LEAST };
    if (screens.some((screen) => reaches(kept, screen))) return kept;
  }
  const x = here.x + here.width - LEAST.width;
  return { x, y: here.y + here.height - LEAST.height, ...LEAST };
}
