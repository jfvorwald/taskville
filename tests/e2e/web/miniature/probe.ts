// What the page itself saw, and when, all on its own clock: each frame of the city's stream as the
// client read it, the first painted frame that showed each awaited text, and where each drawn
// robot stood with what its card said.

export interface Awaited_ {
  id: string;
  /** Strings the received stream frame holds: which event this is. */
  frame: readonly string[];
  /** Where it shows, and the words that must be read there. */
  selector: string;
  words: readonly string[];
}

export interface Sample {
  t: number;
  agent: string;
  /** What the person's cards say, of those that can be seen; empty when none can. */
  said: string;
  state: string;
  /** Where the card's line ends on the figure; absent where the card has no line. */
  x?: number;
  y?: number;
  /**
   * Where the robot stands in the world, in metres, by the movement test hook. It follows a
   * session's robot; a crew helper's is the crew layer's to draw, and its place here stands still.
   */
  place?: { x: number; z: number };
}

export interface Seen {
  /** When the page read the frame. */
  received?: number | undefined;
  /** When a frame showing the words had been painted. */
  shown?: number | undefined;
}

export interface Probe {
  seen: Record<string, Seen>;
  samples: Sample[];
}

/** Runs in the page before the client does. */
export function installProbe(): void {
  const seen: Record<string, Seen & { frame: readonly string[]; pending?: boolean }> = {};
  let waits: Awaited_[] = [];
  const samples: Sample[] = [];
  const at = (id: string) => {
    const found = seen[id];
    if (found === undefined) throw new Error(`nothing waits for ${id}`);
    return found;
  };

  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const response = await original(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes("view=city") || response.body === null) return response;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    // Read only when the client reads, so the time is the client's receipt.
    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const { done, value } = await reader.read();
          if (done) return controller.close();
          const now = performance.now();
          text += decoder.decode(value, { stream: true });
          const frames = text.split("\n\n");
          text = frames.pop() ?? "";
          for (const frame of frames) {
            for (const wait of waits) {
              const mine = at(wait.id);
              if (mine.received === undefined && wait.frame.every((part) => frame.includes(part))) {
                mine.received = now;
              }
            }
          }
          controller.enqueue(value);
        },
        cancel: (reason) => reader.cancel(reason),
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { status: response.status, headers: response.headers });
  };

  /** Seen by a person: drawn, inside the window, and nothing else over its middle. */
  const onScreen = (element: Element): boolean => {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const { left, right, top, bottom, width } = element.getBoundingClientRect();
    if (width === 0 || left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) {
      return false;
    }
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    // The recent line takes no pointer, so what is under it answers for it.
    return (
      hit !== null && (element.contains(hit) || getComputedStyle(element).pointerEvents === "none")
    );
  };
  /** How much room an ellipsis takes in `box`'s letters. */
  const ellipsis = (box: Element): number => {
    const pen = new OffscreenCanvas(1, 1).getContext("2d") as OffscreenCanvasRenderingContext2D;
    // The `font` shorthand reads as empty here, which would leave the canvas its own 10 px.
    const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(box);
    pen.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
    return pen.measureText("…").width;
  };
  /** Whether the letters in `rect` are inside the window and all that cuts around `from`. */
  const inside = (rect: DOMRect, from: Element): boolean => {
    const middle = (rect.top + rect.bottom) / 2;
    if (rect.left < 0 || rect.right > innerWidth + 1 || middle < 0 || middle > innerHeight) {
      return false;
    }
    for (let box: Element | null = from; box; box = box.parentElement) {
      if (box === document.body) break;
      const style = getComputedStyle(box);
      const across = style.overflowX !== "visible";
      const down = style.overflowY !== "visible";
      if (!across && !down) continue;
      const { left, right, top, bottom } = box.getBoundingClientRect();
      if (down && (middle < top || middle > bottom)) return false;
      // The ellipsis takes the room at the end of a cut line, and the letters there go with it.
      // It is drawn for any part of a pixel over, which scrollWidth's whole numbers do not say.
      const edge = right - Number.parseFloat(style.paddingRight);
      const words = document.createRange();
      words.selectNodeContents(box);
      const oneLine =
        style.textOverflow === "ellipsis" && words.getBoundingClientRect().right > edge + 0.01;
      const clamped =
        style.getPropertyValue("-webkit-line-clamp") !== "none" &&
        box.scrollHeight > box.clientHeight + 1 &&
        bottom - rect.bottom < rect.height / 2;
      const end = oneLine || clamped ? edge - ellipsis(box) : right;
      if (across && (rect.left < left - 1 || rect.right > end + 1)) return false;
    }
    return true;
  };
  /** How much of `element` the opacities around it leave to be seen. */
  const opacity = (element: Element): number => {
    let left = 1;
    for (let box: Element | null = element; box; box = box.parentElement) {
      left *= Number(getComputedStyle(box).opacity);
    }
    return left;
  };
  /**
   * Whether every letter of `words` is inside what `element` shows: a clamp or an ellipsis hides
   * words that its text still gives.
   */
  const whole = (element: Element, words: string): boolean => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes: { node: Text; start: number }[] = [];
    let text = "";
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      nodes.push({ node: node as Text, start: text.length });
      text += (node as Text).data;
    }
    /** The letters of one node from `from` to `to` of the whole text: what cuts it cuts them. */
    const kept = ({ node, start }: (typeof nodes)[number], from: number, to: number) => {
      const range = document.createRange();
      const first = Math.max(0, from - start);
      const last = Math.min(node.length, to - start);
      range.setStart(node, first);
      range.setEnd(node, last);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      const holder = node.parentElement as Element;
      // Only the space between words may have nothing drawn: a copy with no box, or one that is
      // not to be seen, is not there. A fade on its way is seen; only next to nothing is not.
      const space = node.data.slice(first, last).trim() === "";
      const unseen = () =>
        rects.length === 0 ||
        getComputedStyle(holder).visibility !== "visible" ||
        opacity(holder) < 0.05;
      if (!space && unseen()) return false;
      return rects.every((rect) => inside(rect, holder));
    };
    for (let from = text.indexOf(words); from >= 0; from = text.indexOf(words, from + 1)) {
      const to = from + words.length;
      const holding = nodes.filter((n) => n.start < to && n.start + n.node.length > from);
      if (holding.every((n) => kept(n, from, to))) return true;
    }
    return false;
  };
  const reads = (wait: Awaited_) =>
    [...document.querySelectorAll<HTMLElement>(wait.selector)].some(
      (element) =>
        wait.words.every(
          // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
          (word) => element.innerText.includes(word) && whole(element, word),
        ) && onScreen(element),
    );

  const last = new Map<string, string>();
  const sample = (now: number) => {
    const hook = window as unknown as {
      __taskvilleMovement?: () => { id: string; x: number; z: number }[];
    };
    const places = new Map(
      hook.__taskvilleMovement?.().map(({ id, x, z }) => [id, { x, z }] as const),
    );
    const people = new Map<string, { said: string[]; state: string }>();
    for (const card of document.querySelectorAll<HTMLElement>('[data-testid="agent-label"]')) {
      const agent = card.dataset.agentId ?? "";
      const person = people.get(agent) ?? { said: [], state: card.dataset.state ?? "" };
      // A card nobody can see says nothing, and where its robot stands is still recorded.
      if (card.checkVisibility({ visibilityProperty: true }) && opacity(card) >= 0.05) {
        // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
        person.said.push(card.innerText.replace(/\s+/g, " "));
      }
      people.set(agent, person);
    }
    for (const [agent, { said, state }] of people) {
      const line = document.querySelector<SVGElement>(
        `[data-testid="miniature-line"][data-for="${CSS.escape(agent)}"]`,
      );
      const { x, y } = line?.dataset ?? {};
      const words = said.join(" | ");
      const place = places.get(agent);
      // Ages tick on their own; a change of only those is not news.
      const at = place && `${place.x.toFixed(2)},${place.z.toFixed(2)}`;
      const key = `${words.replace(/\b\d+[smh]\b/g, "")}·${state}·${x}·${y}·${at}`;
      if (last.get(agent) === key) continue;
      last.set(agent, key);
      samples.push({
        t: now,
        agent,
        said: words,
        state,
        ...(x === undefined || y === undefined ? {} : { x: Number(x), y: Number(y) }),
        ...(place === undefined ? {} : { place }),
      });
    }
  };

  const tick = () => {
    const now = performance.now();
    for (const wait of waits) {
      const mine = at(wait.id);
      if (mine.shown !== undefined) continue;
      const there = reads(wait);
      // Found in the frame before this one, which has been painted since.
      if (mine.pending && there) mine.shown = now;
      else mine.pending = there;
    }
    sample(now);
    requestAnimationFrame(tick);
  };
  // One loop to a page: a second one would take its own look in the same frame as the first, and
  // count words as painted that are only about to be.
  let ticking = false;

  Object.assign(window, {
    tvWait(next: Awaited_[]) {
      for (const wait of next) seen[wait.id] = { frame: wait.frame };
      waits = [...waits, ...next];
      if (!ticking) requestAnimationFrame(tick);
      ticking = true;
    },
    tvProbe: (): Probe => ({
      seen: Object.fromEntries(
        Object.entries(seen).map(([id, { received, shown }]) => [id, { received, shown }]),
      ),
      samples,
    }),
  });
}

/** A robot that stands keeps its place to the millimetre: farther than this, it has walked. */
export const WALKED_M = 0.05;

/**
 * Whether `agent`, a session, was walking at `t`: the city had it on a walk then, and its robot's
 * place changed in the second around `t`.
 */
export function walking(samples: readonly Sample[], agent: string, t: number): boolean {
  const own = samples.filter((s) => s.agent === agent);
  if (own.filter((s) => s.t <= t).at(-1)?.state !== "walking") return false;
  const from = own.filter((s) => s.t <= t - 500 && s.place !== undefined).at(-1);
  const near = own.filter((s) => s.t > t - 500 && s.t <= t + 500 && s.place !== undefined);
  const places = (from === undefined ? near : [from, ...near]).flatMap((s) => s.place ?? []);
  const [first] = places;
  return places.some((at) => Math.hypot(at.x - (first?.x ?? 0), at.z - (first?.z ?? 0)) > WALKED_M);
}

/**
 * A line starts anywhere on its figure's outline, 22 by 42 px at the desktop size (`layout.ts`),
 * wherever its card takes it: a card that moves can carry the start this far, and no farther.
 */
const LINE_SHIFT_PX = 49;

/**
 * The moments at which a figure was plainly on the move: every quarter second where it went
 * somewhere in the three seconds around it. A session is read from its robot's place. A helper
 * the crew layer draws (`drawnByCrew`) has no place to read, so it is read from the end of its
 * line, where only more than a card moving can take it counts.
 */
export function movements(
  samples: readonly Sample[],
  drawnByCrew: (agent: string) => boolean,
): { agent: string; t: number }[] {
  const found: { agent: string; t: number }[] = [];
  const last = Math.max(...samples.map((s) => s.t));
  for (const agent of new Set(samples.map((s) => s.agent))) {
    const crew = drawnByCrew(agent);
    // Pixels on the screen for a line, metres in the world for a place.
    const own = samples.flatMap((s) => {
      if (s.agent !== agent) return [];
      const [one, two] = crew ? [s.x, s.y] : [s.place?.x, s.place?.z];
      return one === undefined || two === undefined ? [] : [{ t: s.t, one, two }];
    });
    const at = (t: number) => own.filter((s) => s.t <= t).at(-1);
    for (let t = (own[0]?.t ?? last) + 1500; t <= last; t += 250) {
      const from = at(t - 1500);
      const to = at(t + 1500);
      if (from === undefined || to === undefined) continue;
      if (Math.hypot(to.one - from.one, to.two - from.two) > (crew ? LINE_SHIFT_PX : WALKED_M)) {
        found.push({ agent, t });
      }
    }
  }
  return found;
}

/**
 * How far `agent`, a session, got from where its robot stood at `since`, at any time after it, in
 * metres. Not a number when there is no place to read at that moment.
 */
export function wentOn(samples: readonly Sample[], agent: string, since: number): number {
  const own = samples.flatMap((s) =>
    s.agent === agent && s.place ? [{ t: s.t, ...s.place }] : [],
  );
  const stood = own.filter((s) => s.t <= since).at(-1);
  if (stood === undefined) return Number.NaN;
  const later = own.filter((s) => s.t > since);
  return Math.max(0, ...later.map(({ x, z }) => Math.hypot(x - stood.x, z - stood.z)));
}
