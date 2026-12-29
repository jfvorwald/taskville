// Counts which components React draws, by name, for tests that count work (M11.49). It listens
// where React's developer tools would. Install it before React draws anything: in `vi.hoisted`.

interface Fiber {
  readonly type: unknown;
  readonly tag: number;
  readonly flags: number;
  readonly alternate: Fiber | null;
  readonly child: Fiber | null;
  readonly sibling: Fiber | null;
}

/** React's flag for a component whose own function ran in this commit. */
const PERFORMED = 1;
/** The tags of what has a function of its own to run: function, forwardRef and simple memo. */
const DRAWN = new Set([0, 11, 15]);

const counts = new Map<string, number>();

function nameOf({ type }: Fiber): string {
  const named = type as { displayName?: string; name?: string; render?: { name?: string } };
  return named.displayName || named.name || named.render?.name || "anonymous";
}

function walk(fiber: Fiber): void {
  const drawn = fiber.alternate === null || (fiber.flags & PERFORMED) !== 0;
  if (DRAWN.has(fiber.tag) && drawn) {
    const name = nameOf(fiber);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  // Children that were not copied were not looked at, and their flags are of an earlier commit.
  if (fiber.alternate !== null && fiber.child === fiber.alternate.child) return;
  for (let child = fiber.child; child !== null; child = child.sibling) walk(child);
}

interface Hook {
  onCommitFiberRoot?: (...args: unknown[]) => void;
}

export function installRenderCounter() {
  const global = window as unknown as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: Hook };
  global.__REACT_DEVTOOLS_GLOBAL_HOOK__ ??= {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onScheduleFiberRoot() {},
    checkDCE() {},
  } as Hook;
  const hook = global.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  const before = hook.onCommitFiberRoot;
  hook.onCommitFiberRoot = (...args) => {
    walk((args[1] as { current: Fiber }).current);
    before?.apply(hook, args);
  };
  return {
    /** How often a component of that name has been drawn since the last reset. */
    of: (name: string): number => counts.get(name) ?? 0,
    reset: (): void => counts.clear(),
    all: (): Record<string, number> => Object.fromEntries(counts),
  };
}
