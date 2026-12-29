import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent, utils } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { Attention } from "../../data/domain.ts";
import { createDataStore, type DataStore } from "../../data/store.ts";
import { SessionProvider } from "../../pairing/session.tsx";
import { THEMES, themeController } from "../../themes/core/index.ts";
import { createAnchorSource } from "../host/anchors.ts";
import type { OverlayMode, OverlayProps } from "../host/types.ts";
import { publishProjectNames } from "../project-picker/registry.ts";
import { getSettingsStore } from "../settings/store.ts";
import { ActionCard, type ActionCardProps } from "./ActionCard.tsx";
import "../../styles/tokens.css";

// M11.30 (#621): the review card in the approved order. Its rules are held by the card's other
// tests; these hold where each thing stands, what it is called and that it can be read and reached.
// Synthetic data only.

const SINCE = new Date(Date.now() - 6000).toISOString();
const SETTLE = { timeout: 10_000 };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Over {
  [key: string]: unknown;
}

const requestOf = (over: Over = {}) => ({
  id: "req-1",
  agentId: "a1",
  sessionId: "sess-1",
  kind: "permission",
  toolName: "Bash",
  inputPreview: JSON.stringify({ command: "pnpm test -- canopy" }),
  answerable: true,
  openedAt: SINCE,
  state: "open",
  late: false,
  mergedRequestIds: [],
  ...over,
});

const needsYou: Attention = {
  agentId: "a1",
  level: "needs_you",
  kind: "permission",
  since: SINCE,
  requestId: "req-1",
  heuristic: false,
};

const worldOf = (request: Over, displayName = "Brindlefin") =>
  ({
    projectId: "kite-fen",
    agents: { a1: { id: "a1", kind: "session", displayName } },
    requests: { "req-1": requestOf(request) },
    sessions: {
      "sess-1": {
        id: "sess-1",
        sourceId: "claude-code",
        workingDirectory: "/synthetic/kite-fen",
        startedAt: "2026-12-26T11:52:00.000Z",
      },
    },
  }) as never;

function makeStore(request: Over = {}, name?: string): DataStore {
  const store = createDataStore();
  store.setState({
    projectId: "kite-fen",
    connection: "live",
    attention: [{ ...needsYou, heuristic: request.heuristic === true }],
    state: worldOf(request, name),
  });
  return store;
}

const held = (over: Over = {}) => ({
  requestId: "req-1",
  projectId: "kite-fen",
  sessionId: "sess-1",
  toolName: "Bash",
  toolInput: { command: "pnpm test -- canopy" },
  cwd: "/synthetic/kite-fen",
  ...over,
});

interface Options {
  request?: Over;
  name?: string;
  input?: () => Response | Promise<Response>;
  mode?: OverlayMode;
  surface?: ActionCardProps["surface"];
  frame?: { width: number; height: number };
}

async function mount(options: Options = {}) {
  const { mode = "live", surface, frame = { width: 360, height: 800 } } = options;
  const store = makeStore(options.request, options.name);
  const toolName = (options.request?.toolName as string | undefined) ?? "Bash";
  const input = options.input ?? (() => json(200, held({ toolName })));
  const fetch = (async (_url: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "POST"
      ? json(200, { command: { id: "c", requestId: "req-1", status: "delivered" } })
      : input()) as typeof globalThis.fetch;
  const props: OverlayProps = {
    mode,
    surface: "browser",
    selectors: {
      counts: { subscribe: () => () => {}, getSnapshot: () => ({ active: 0, needsYou: 0 }) },
    },
    selection: { selectedId: "a1", select: () => {} },
    anchors: createAnchorSource(),
    intents: { available: true, run: () => {} },
    settings: { get: (_k, f) => f, set: () => {} },
  };
  await render(
    <SessionProvider value="secret-1">
      <div style={{ position: "relative", ...frame }}>
        <ActionCard
          {...props}
          store={store}
          fetch={fetch}
          {...(surface === undefined ? {} : { surface })}
        />
      </div>
    </SessionProvider>,
  );
  await vi.waitFor(() => expect(card()).not.toBeNull());
  return { store };
}

const card = () =>
  document.querySelector<HTMLElement>('[data-testid="action-card"]') as HTMLElement;
const part = (testid: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${testid}"]`) as HTMLElement;
const spoken = () => utils.aria.renderAriaTree(utils.aria.generateAriaTree(document.body));
const button = (name: string) =>
  page.getByRole("button", { name, exact: true }).elements()[0] as HTMLButtonElement | undefined;
const reviewable = () =>
  vi.waitFor(() => expect(button("Allow once")?.disabled).toBe(false), SETTLE);

/** Each of `fragments` is heard, each after the one before it. */
function expectInOrder(...fragments: string[]) {
  const said = spoken().replaceAll("\\", "");
  let from = 0;
  for (const fragment of fragments) {
    const at = said.indexOf(fragment, from);
    expect(at, `"${fragment}" after "${said.slice(Math.max(0, from - 40), from)}"`).toBeGreaterThan(
      -1,
    );
    from = at + fragment.length;
  }
}

const RUN = "Run “pnpm test -- canopy”";

beforeEach(() => {
  getSettingsStore().set("privacyMode", false);
  publishProjectNames([{ id: "kite-fen", name: "Kite Fen" }]);
});
afterEach(() => {
  getSettingsStore().set("privacyMode", false);
  publishProjectNames([]);
});

describe("the review card's order", () => {
  it("reads who, where from, what, how long, the exact input, the answer and last the ID", async () => {
    await mount();
    await reviewable();
    expectInOrder(
      "Brindlefin",
      "Kite Fen · Claude Code · Session",
      RUN,
      "Needs you for",
      "Bash · Exact input",
      "Working directory: /synthetic/kite-fen",
      "pnpm test -- canopy",
      "Note for the agent (optional, sent with Deny)",
      "Allow once",
      "Deny",
      "Open session",
      "Started",
      "sess-1",
    );
  });

  it("names the project, never its ID, and the ID of the session comes last", async () => {
    await mount();
    await reviewable();
    expect(part("action-card-from").textContent).toBe("Kite Fen · Claude Code · Session");
    expect(part("action-card-action").textContent).toBe(RUN);
    expect(card().lastElementChild?.textContent).toContain("sess-1");
    expect(getComputedStyle(card().lastElementChild as Element).userSelect).not.toBe("none");
  });

  it.each(["__proto__", "constructor", "toString"])(
    "names no tool for a session whose source is %s",
    async (sourceId) => {
      const { store } = await mount();
      store.setState({
        state: {
          ...(worldOf({}) as object),
          sessions: { "sess-1": { id: "sess-1", sourceId, workingDirectory: "/synthetic/x" } },
        } as never,
      });
      await vi.waitFor(() =>
        expect(part("action-card-from").textContent).toBe("Kite Fen · Session"),
      );
    },
  );

  it.each([
    ["Bash", "Permission needed · Bash"],
    [undefined, "Permission needed · Input unknown"],
  ])("says in the presenter's words what is known of a %s request", async (toolName, says) => {
    await mount({
      request: { toolName, inputPreview: undefined },
      input: () => new Promise<Response>(() => {}),
    });
    expect(part("action-card-action").textContent).toBe(says);
  });

  it.each([
    ["", false],
    ["Possibly needs you · ", true],
  ])("no longer calls the input unknown once it shows it (%s)", async (guess, heuristic) => {
    // The recorded preview is cut, so nothing can be read from it.
    const command = `echo ${"kite ".repeat(500)}`;
    await mount({
      request: { heuristic, inputPreview: JSON.stringify({ command }).slice(0, 2000) },
      input: () => json(200, held({ toolInput: { command } })),
    });
    await vi.waitFor(() => expect(card().textContent).toContain("Exact input"), SETTLE);
    expect(part("action-card-action").textContent).toBe(`${guess}Permission needed`);
  });

  it("says it once, not again with the reason it cannot be answered", async () => {
    await mount({ request: { answerable: false, toolName: undefined, inputPreview: undefined } });
    await vi.waitFor(() => expect(card().textContent).toContain("not held by Taskville"));
    expect(card().textContent?.match(/Input unknown/gu)).toHaveLength(1);
  });

  it.each([
    ["a command with no preview", { inputPreview: undefined }],
    ["a question", { toolName: "AskUserQuestion", kind: "question", inputPreview: "{}" }],
  ])("asks for nothing once %s has ended", async (_, request) => {
    const { store } = await mount({ request });
    expect(part("action-card-action")).not.toBeNull();
    store.setState({
      attention: [],
      state: worldOf({ ...request, state: "answered_elsewhere" }),
    });
    await vi.waitFor(() => expect(card().textContent).toContain("Answered in the terminal"));
    expect(part("action-card-action")).toBeNull();
    expect(card().textContent).not.toMatch(/needed|Needs you/u);
  });

  it("keeps a guess possible, in what is asked and in how long", async () => {
    await mount({ request: { heuristic: true } });
    expect(part("action-card-action").textContent).toBe(
      `Possibly needs you · Permission needed · ${RUN}`,
    );
    expect(part("action-card-waited").textContent).toMatch(/^Possibly needs you for \d+s$/u);
    expect(card().textContent).not.toMatch(/(?<!Possibly n)eeds you for|Needs you/u);
  });

  it("is in the same order when only the session can be opened", async () => {
    await mount({ request: { toolName: "AskUserQuestion", kind: "question", inputPreview: "{}" } });
    expectInOrder(
      "Brindlefin",
      "Kite Fen · Claude Code · Session",
      "Answer needed",
      "Needs you for",
      "Recorded preview",
      "Answer in the originating session.",
      "Open session",
      "Started",
      "sess-1",
    );
  });

  it("says which file a Codex patch is about (M11.34)", async () => {
    const command = "*** Begin Patch\n*** Delete File: /synthetic/kite-fen/quay.ts\n*** End Patch";
    await mount({
      request: { toolName: "apply_patch", inputPreview: JSON.stringify({ command }) },
    });
    expect(part("action-card-action").textContent).toBe("Delete quay.ts");
  });

  // The bridge records both tools as requests for permission.
  it.each([
    [
      "Answer needed",
      "Which lantern first?",
      {
        toolName: "AskUserQuestion",
        inputPreview: '{"questions":[{"question":"Which lantern first?"}]}',
      },
    ],
    [
      "Plan review",
      "Hang the lanterns",
      { toolName: "ExitPlanMode", inputPreview: '{"plan":"Hang the lanterns"}' },
    ],
  ])("says %s for a tool answered in the session", async (asked, recorded, request) => {
    await mount({ request: { ...request, kind: "permission" } });
    expect(part("action-card-action").textContent).toBe(asked);
    expect(card().textContent).toContain(recorded);
    expect(card().textContent).not.toMatch(/Input unknown|Permission needed/u);
    expect(button("Allow once")).toBeUndefined();
    expect(button("Open session")).toBeDefined();
  });

  it("puts Open session and the preview first in a short window, which shows that much", async () => {
    const before = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(480, 360);
    try {
      await mount({
        request: { toolName: "AskUserQuestion", kind: "question", inputPreview: "{}" },
      });
      expectInOrder("Brindlefin", "Open session", "Recorded preview", "Kite Fen", "Started");
    } finally {
      await page.viewport(before.width, before.height);
    }
  });

  it("keeps Open session in a short window beside a name of any length", async () => {
    const before = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(480, 360);
    try {
      await mount({
        name: "Brindlefin counts the lanterns along the whole of the north quay",
        request: { toolName: "AskUserQuestion", kind: "question", inputPreview: "{}" },
      });
      const open = (button("Open session") as HTMLElement).getBoundingClientRect();
      const inside = card().getBoundingClientRect();
      expect(open.width).toBeGreaterThanOrEqual(44);
      expect(open.right).toBeLessThanOrEqual(inside.left + card().clientWidth);
      expect(card().scrollWidth).toBe(card().clientWidth);
    } finally {
      await page.viewport(before.width, before.height);
    }
  });

  it.each([
    ["not held by Taskville", { request: { answerable: false } }, "not held by Taskville"],
    [
      "refused",
      { input: () => json(404, { error: { code: "unknown_request", message: "no" } }) },
      "The engine no longer has this request",
    ],
    ["loading", { input: () => new Promise<Response>(() => {}) }, "Loading the exact input"],
  ])("is in the same order when it is %s", async (_, options: Options, says) => {
    await mount(options);
    await vi.waitFor(() => expect(card().textContent).toContain(says));
    expectInOrder(
      "Brindlefin",
      "Kite Fen · Claude Code · Session",
      RUN,
      "Needs you for",
      "Bash",
      says,
      "Open session",
      "Started",
      "sess-1",
    );
  });

  it("is in the same order once sent", async () => {
    await mount();
    await reviewable();
    button("Allow once")?.click();
    await vi.waitFor(() => expect(card().textContent).toContain("Sent, unconfirmed"));
    expectInOrder(
      "Brindlefin",
      "Kite Fen · Claude Code · Session",
      RUN,
      "Waited",
      "Sent, unconfirmed",
      "Bash",
      "Open session",
      "Started",
      "sess-1",
    );
  });

  it("no longer says it needs you once the request has ended", async () => {
    const { store } = await mount();
    await reviewable();
    store.setState({ attention: [], state: worldOf({ state: "answered_elsewhere" }) });
    await vi.waitFor(() => expect(card().textContent).toContain("Answered in the terminal"));
    expect(card().textContent).not.toContain("Needs you");
    expectInOrder("Brindlefin", RUN, "Waiting", "Answered in the terminal", "Started", "sess-1");
  });

  it.each([false, true])(
    "keeps that the agent was guessed, not that it needs you, once it has ended (privacy %s)",
    async (privacy) => {
      const { store } = await mount({ request: { heuristic: true } });
      getSettingsStore().set("privacyMode", privacy);
      store.setState({
        attention: [],
        state: worldOf({ heuristic: true, state: "answered_elsewhere" }),
      });
      await vi.waitFor(() => expect(card().textContent).toContain("Answered in the terminal"));
      expect(card().textContent).not.toMatch(/needs you/iu);
      expect(card().textContent).toContain("guessed which agent this request belongs to");
    },
  );

  it.each([
    ["a watch", { surface: "watch" }, false, "permission", "Permission request"],
    ["privacy mode", {}, true, "permission", "Permission request"],
    ["a watch", { surface: "watch" }, false, "question", "Question"],
  ] as const)("asks %s for nothing once it has ended", async (_, options, privacy, kind, says) => {
    const { store } = await mount({ ...options, request: { kind } });
    getSettingsStore().set("privacyMode", privacy);
    await vi.waitFor(() => expect(card().textContent).toMatch(/(Permission|Answer) needed/u));
    store.setState({ attention: [], state: worldOf({ kind, state: "answered_elsewhere" }) });
    await vi.waitFor(() => expect(card().textContent).toContain("Answered in the terminal"));
    expect(card().textContent).not.toMatch(/needed|needs you/iu);
    expect(card().textContent).toContain(says);
  });

  it("is in the same order, with no answer, in History", async () => {
    await mount({ mode: "history" });
    expectInOrder(
      "Brindlefin",
      "Kite Fen · Claude Code · Session",
      RUN,
      "Needs you for",
      "Bash",
      "Recorded preview",
      "Started",
      "sess-1",
    );
    expect(card().querySelectorAll("button, textarea")).toHaveLength(0);
  });

  it("tells a watch who, the project, the kind and how long, and nothing more", async () => {
    await mount({ surface: "watch" });
    await vi.waitFor(() => expect(card().textContent).toContain("this device"));
    expectInOrder("Brindlefin", "Kite Fen", "Permission needed", "Needs you for");
    expect(part("action-card-from").textContent).toBe("Kite Fen");
    for (const never of ["Claude Code", "canopy", "Bash", "sess-1", "Started", "synthetic"]) {
      expect(card().outerHTML).not.toContain(never);
    }
  });

  it("says under privacy how long, and nothing that names the request", async () => {
    getSettingsStore().set("privacyMode", true);
    await mount();
    expectInOrder("Permission needed", "Needs you for", "Privacy mode is on");
    for (const never of ["Brindlefin", "Kite Fen", "canopy", "Bash", "sess-1", "Claude Code"]) {
      expect(card().outerHTML).not.toContain(never);
    }
  });
});

describe("reaching the review card", () => {
  it("goes by Tab through the folder, the input and the note, then Allow, Deny, Open", async () => {
    await mount();
    await reviewable();
    const stops: string[] = [];
    for (let i = 0; i < 6; i++) {
      await userEvent.tab();
      const at = document.activeElement as HTMLElement;
      stops.push(
        at.dataset.testid ?? (at.tagName === "TEXTAREA" ? "note" : (at.textContent ?? "")),
      );
    }
    expect(stops).toEqual([
      "action-card-cwd",
      "action-card-input",
      "note",
      "Allow once",
      "Deny",
      "Open session",
    ]);
  });

  it("has Allow once, Deny and Open session on one row in the desktop panel", async () => {
    await mount();
    await reviewable();
    const tops = ["Allow once", "Deny", "Open session"].map(
      (name) => (button(name) as HTMLButtonElement).getBoundingClientRect().top,
    );
    expect(new Set(tops).size, String(tops)).toBe(1);
  });

  it("gives the note one line that grows", async () => {
    await mount();
    await reviewable();
    const note = card().querySelector("textarea") as HTMLTextAreaElement;
    const one = note.getBoundingClientRect().height;
    expect(one).toBeLessThan(44);
    await userEvent.fill(note, "first\nsecond\nthird");
    expect(note.getBoundingClientRect().height).toBeGreaterThan(one + 20);
  });

  it.each([
    ["1 line", `echo ${"long-word-".repeat(400)}`],
    ["80 lines", Array.from({ length: 80 }, (_, i) => `echo ${i}`).join("\n")],
  ])("counts an input that is to be scrolled as %s", async (count, command) => {
    await mount({ input: () => json(200, held({ toolInput: { command } })) });
    await vi.waitFor(() => expect(card().textContent).toContain("Scroll to the end"), SETTLE);
    expect(card().textContent).toContain(`Input: ${count}. Scroll to the end`);
  });

  it.each([
    [1440, 900, 360, 820],
    [1024, 768, 360, 688],
    [390, 844, 390, 480],
    [480, 360, 448, 127],
  ])(
    "at %i x %i holds a long input, uncut, with Allow off until its end was shown",
    async (width, height, slotWidth, slotHeight) => {
      const before = { width: window.innerWidth, height: window.innerHeight };
      await page.viewport(width, height);
      try {
        const long = Array.from({ length: 80 }, (_, i) => `echo ${"long-word-".repeat(8)}${i}`);
        await mount({
          input: () => json(200, held({ toolInput: { command: long.join("\n") } })),
          frame: { width: slotWidth, height: slotHeight },
        });
        await vi.waitFor(() => expect(part("action-card-input")).not.toBeNull());
        await new Promise((done) => setTimeout(done, 900));
        expect(button("Allow once")?.disabled).toBe(true);
        expect(card().scrollWidth).toBeLessThanOrEqual(card().clientWidth);
        // The end counts while it is in sight. On a slow computer the box can still take its size
        // after the first scroll, so each look scrolls again.
        await vi.waitFor(() => {
          const box = part("action-card-input");
          box.scrollTop = box.scrollHeight;
          expect(button("Allow once")?.disabled).toBe(false);
        }, SETTLE);
        for (const name of ["Allow once", "Deny", "Open session"]) {
          const each = button(name) as HTMLButtonElement;
          each.scrollIntoView({ block: "nearest" });
          const outer = card().getBoundingClientRect();
          const inner = each.getBoundingClientRect();
          expect(inner.top, name).toBeGreaterThanOrEqual(outer.top - 1);
          expect(inner.bottom, name).toBeLessThanOrEqual(outer.bottom + 1);
          expect(inner.left, name).toBeGreaterThanOrEqual(outer.left);
          expect(inner.right, name).toBeLessThanOrEqual(outer.right);
          expect(Math.min(inner.width, inner.height), name).toBeGreaterThanOrEqual(44);
        }
      } finally {
        await page.viewport(before.width, before.height);
      }
    },
  );
});

type Rgb = [number, number, number];
const paint = document.createElement("canvas").getContext("2d", { willReadFrequently: true });

/** A computed color as it lands on `under`. */
function seen(color: string, under: Rgb = [0, 0, 0]): Rgb {
  if (paint === null) throw new Error("no 2d canvas");
  paint.clearRect(0, 0, 1, 1);
  paint.fillStyle = `rgb(${under.join(" ")})`;
  paint.fillRect(0, 0, 1, 1);
  paint.fillStyle = color;
  paint.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = paint.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

function contrast(a: Rgb, b: Rgb): number {
  const light = (rgb: Rgb) => {
    const [r, g, blue] = rgb.map((c) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as Rgb;
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const [x, y] = [light(a), light(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

it("is readable and its buttons stand out, in every theme by day and by night", async () => {
  const before = themeController.theme().id;
  const detach = themeController.attach(document.documentElement);
  try {
    await mount();
    await reviewable();
    const faint: string[] = [];
    for (const { id } of THEMES) {
      for (const mode of ["day", "night"] as const) {
        themeController.setTheme(id);
        themeController.setMode(mode);
        await new Promise((done) => requestAnimationFrame(done));
        const at = `${id} ${mode}`;
        const surface = seen(getComputedStyle(card()).backgroundColor);
        const behind = (element: Element) => {
          const chain: Element[] = [];
          for (let e: Element | null = element; e !== card() && e !== null; e = e.parentElement)
            chain.unshift(e);
          return chain.reduce<Rgb>(
            (under, e) => seen(getComputedStyle(e).backgroundColor, under),
            surface,
          );
        };
        for (const element of card().querySelectorAll("*")) {
          const own = [...element.childNodes].some(
            (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "",
          );
          if (!own || element.closest(":disabled") !== null) continue;
          const back = behind(element);
          const ratio = contrast(seen(getComputedStyle(element).color, back), back);
          if (ratio < 4.5)
            faint.push(`${at} ${element.textContent?.slice(0, 30)}: ${ratio.toFixed(2)}`);
        }
        for (const name of ["Allow once", "Deny", "Open session"]) {
          const each = button(name) as HTMLButtonElement;
          const edge = seen(getComputedStyle(each).borderTopColor, surface);
          const ratio = contrast(edge, surface);
          if (ratio < 3) faint.push(`${at} edge of ${name}: ${ratio.toFixed(2)}`);
        }
        const allow = button("Allow once") as HTMLButtonElement;
        const [r, g, b] = seen(getComputedStyle(allow).backgroundColor, surface);
        // Amber, with dark ink on it.
        expect(r, at).toBeGreaterThan(220);
        expect(g, at).toBeGreaterThan(140);
        expect(b, at).toBeLessThan(150);
        expect(contrast(seen(getComputedStyle(allow).color), [r, g, b]), at).toBeGreaterThan(4.5);
      }
    }
    expect([...new Set(faint)]).toEqual([]);
  } finally {
    detach();
    themeController.setTheme(before);
    themeController.setMode("day");
  }
});
