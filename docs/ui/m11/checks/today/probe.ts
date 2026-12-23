type Sample = {
  ms: number;
  fonts: Record<string, string[]>;
  overlaps: Record<string, number>;
  clipped: string[];
};

type Probe = {
  samples: Sample[];
  walking: { ms: number; label: string; state: string; x: number; y: number }[];
  renderer: string;
};

declare global {
  interface Window {
    m11ReadOnlyProbe?: () => Probe;
  }
}

/** Runs in Chromium. Reads presented DOM boxes without changing page styles or input. */
export function installProbe({
  walker,
  start,
  sampleBusy,
}: {
  walker: string;
  start: number;
  sampleBusy: boolean;
}) {
  const now = () => Math.round(performance.now() - start);
  const samples: Sample[] = [];
  const walking: Probe["walking"] = [];
  const gl = document.querySelector("canvas")?.getContext("webgl2");
  const debug = gl?.getExtension("WEBGL_debug_renderer_info");
  const renderer = debug ? String(gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : "unavailable";

  const label = '[data-testid="agent-label"]';
  const bubble = '[data-testid="quip-bubble"]';
  const header = '[data-slot="header"]';
  const controls = '[data-testid="camera-controls"] button';
  const settings = "[data-settings-toggle]";
  function boxes(selector: string, kind: string) {
    return Array.from(document.querySelectorAll(selector)).flatMap((element) => {
      if (
        !(element instanceof HTMLElement) ||
        !element.checkVisibility({
          visibilityProperty: true,
          opacityProperty: true,
        })
      )
        return [];
      const bounds = element.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return [];
      const urgent = element.dataset.urgent === "true" || element.dataset.level === "needs_you";
      return [{ element, bounds, kind: urgent ? `urgent ${kind}` : kind }];
    });
  }
  function snapshot() {
    const visible = [
      ...boxes(label, "label"),
      ...boxes(bubble, "quip"),
      ...boxes(`${header} p[role=status], ${header} select, ${header} button`, "header"),
      ...boxes(controls, "camera control"),
      ...boxes(settings, "settings"),
      ...boxes('button[aria-label="History"]', "history"),
    ];
    const overlaps: Record<string, number> = {};
    const clipped = new Set<string>();
    const fonts = new Map<string, Set<string>>();
    for (const [i, a] of visible.entries()) {
      const { left, right, top, bottom } = a.bounds;
      if (left < 0 || right > innerWidth || top < 0 || bottom > innerHeight) clipped.add(a.kind);
      const spans = [...a.element.querySelectorAll("span")].filter((span) => span.textContent);
      const text = spans.length ? spans : [a.element];
      const sizes = fonts.get(a.kind) ?? new Set<string>();
      for (const part of text) sizes.add(getComputedStyle(part).fontSize);
      fonts.set(a.kind, sizes);
      for (const b of visible.slice(i + 1)) {
        if (
          a.element === b.element ||
          a.element.contains(b.element) ||
          b.element.contains(a.element)
        )
          continue;
        const width = Math.min(right, b.bounds.right) - Math.max(left, b.bounds.left);
        const height = Math.min(bottom, b.bounds.bottom) - Math.max(top, b.bounds.top);
        if (width > 0 && height > 0) {
          const pair = [a.kind, b.kind].sort().join(" / ");
          overlaps[pair] = Math.max(overlaps[pair] ?? 0, Math.round(width * height));
        }
      }
    }
    samples.push({
      ms: now(),
      fonts: Object.fromEntries([...fonts].map(([kind, sizes]) => [kind, [...sizes].sort()])),
      clipped: [...clipped],
      overlaps,
    });
  }

  const walkerSelector = `${label}[data-agent-id="${CSS.escape(walker)}"]`;
  let previous = "";
  const walkerObserver = new MutationObserver(() => {
    const current = document.querySelector<HTMLElement>(walkerSelector);
    if (!current?.checkVisibility({ visibilityProperty: true })) return;
    const text = [...current.children]
      .map((part) => part.textContent)
      .slice(1)
      .join(" / ");
    const state = current.dataset.state ?? "";
    const value = `${state}:${text}`;
    if (value === previous) return;
    previous = value;
    const { x, y } = current.getBoundingClientRect();
    walking.push({ ms: now(), state, label: text, x: Math.round(x), y: Math.round(y) });
  });
  if (walker) {
    const world = document.querySelector('[data-slot="world-labels"]');
    if (!world) throw new Error("Missing world labels for the walking probe");
    walkerObserver.observe(world, { attributes: true, childList: true, subtree: true });
  }
  const timer = setInterval(snapshot, sampleBusy ? 250 : 1000);
  window.m11ReadOnlyProbe = () => {
    clearInterval(timer);
    walkerObserver.disconnect();
    snapshot();
    return { samples, walking, renderer };
  };
}

export function readProbe() {
  if (!window.m11ReadOnlyProbe) throw new Error("Missing capture probe");
  return window.m11ReadOnlyProbe();
}
