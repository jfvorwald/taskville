// What the page itself saw, and when, all on its own clock: each frame of the city's stream as the
// client read it, the first painted frame that showed each awaited text, and where each drawn
// figure stood with what its card said.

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
  /** What the person's cards say, as read. */
  said: string;
  state: string;
  /** Where the card's line ends on the figure; absent where the card has no line. */
  x?: number;
  y?: number;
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
  const reads = (wait: Awaited_) =>
    [...document.querySelectorAll<HTMLElement>(wait.selector)].some(
      (element) =>
        // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
        wait.words.every((word) => element.innerText.includes(word)) && onScreen(element),
    );

  const last = new Map<string, string>();
  const sample = (now: number) => {
    const people = new Map<string, { said: string[]; state: string }>();
    for (const card of document.querySelectorAll<HTMLElement>('[data-testid="agent-label"]')) {
      const agent = card.dataset.agentId ?? "";
      const person = people.get(agent) ?? { said: [], state: card.dataset.state ?? "" };
      // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
      person.said.push(card.innerText.replace(/\s+/g, " "));
      people.set(agent, person);
    }
    for (const [agent, { said, state }] of people) {
      const line = document.querySelector<SVGElement>(
        `[data-testid="miniature-line"][data-for="${CSS.escape(agent)}"]`,
      );
      const { x, y } = line?.dataset ?? {};
      const words = said.join(" | ");
      // Ages tick on their own; a change of only those is not news.
      const key = `${words.replace(/\b\d+[smh]\b/g, "")}·${state}·${x}·${y}`;
      if (last.get(agent) === key) continue;
      last.set(agent, key);
      samples.push({
        t: now,
        agent,
        said: words,
        state,
        ...(x === undefined || y === undefined ? {} : { x: Number(x), y: Number(y) }),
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

  Object.assign(window, {
    tvWait(next: Awaited_[]) {
      for (const wait of next) seen[wait.id] = { frame: wait.frame };
      waits = [...waits, ...next];
      requestAnimationFrame(tick);
    },
    tvProbe: (): Probe => ({
      seen: Object.fromEntries(
        Object.entries(seen).map(([id, { received, shown }]) => [id, { received, shown }]),
      ),
      samples,
    }),
  });
}

/**
 * Whether `agent` was walking at `t`: the city had it on a walk then, and where its line ends on
 * the figure changed in the second around `t`.
 */
export function walking(samples: readonly Sample[], agent: string, t: number): boolean {
  const own = samples.filter((s) => s.agent === agent);
  if (own.filter((s) => s.t <= t).at(-1)?.state !== "walking") return false;
  const from = own.filter((s) => s.t <= t - 500 && s.x !== undefined).at(-1);
  const near = own.filter((s) => s.t > t - 500 && s.t <= t + 500 && s.x !== undefined);
  const points = from === undefined ? near : [from, ...near];
  const [first] = points;
  return points.some(
    (s) => Math.hypot(Number(s.x) - Number(first?.x), Number(s.y) - Number(first?.y)) > 2,
  );
}

/** A line starts inside its figure's outline and moves there with the card: up to about this. */
const LINE_SHIFT_PX = 40;

/**
 * The moments at which a figure was plainly on the move: every quarter second where the end of its
 * line went further in the three seconds around it than a card moving can take it.
 */
export function movements(samples: readonly Sample[]): { agent: string; t: number }[] {
  const found: { agent: string; t: number }[] = [];
  const last = Math.max(...samples.map((s) => s.t));
  for (const agent of new Set(samples.map((s) => s.agent))) {
    const own = samples.filter((s) => s.agent === agent && s.x !== undefined);
    const at = (t: number) => own.filter((s) => s.t <= t).at(-1);
    for (let t = (own[0]?.t ?? last) + 1500; t <= last; t += 250) {
      const from = at(t - 1500);
      const to = at(t + 1500);
      if (from === undefined || to === undefined) continue;
      if (
        Math.hypot(Number(to.x) - Number(from.x), Number(to.y) - Number(from.y)) > LINE_SHIFT_PX
      ) {
        found.push({ agent, t });
      }
    }
  }
  return found;
}
