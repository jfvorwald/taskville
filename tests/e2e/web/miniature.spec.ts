// M11.20: the built client, a throwaway engine and synthetic data only. Run it with the commands
// in README.md.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CITY_CAMERA,
  CITY_LAYOUT,
  fitZoom,
  projectToScreen,
} from "../../../apps/web/src/city/layout/index.ts";
import { EVERYDAY_SCORE_MS, loadMoment, type TimedEvent } from "../../../fixtures/moments/index.ts";
import { PROJECTS } from "../../../fixtures/moments/sources.ts";
import { pair, startEngine } from "./miniature/engine.ts";
import {
  card,
  HELPER,
  MID_WALK,
  type Minute,
  playEveryday,
  type Read,
  SESSION,
  STARTED,
  updates,
} from "./miniature/everyday.ts";
import { type Stop, tabTo } from "./miniature/keyboard.ts";
import { type Faults, LOOKS, measure, wear, written } from "./miniature/measure.ts";
import { buildingAt } from "./miniature/places.ts";
import {
  type Awaited_,
  installProbe,
  movements,
  type Probe,
  WALKED_M,
  walking,
  wentOn,
} from "./miniature/probe.ts";
import { ingest, ingested } from "./miniature/replay.ts";
import { type City, city, STATES, type State, sideBySide } from "./miniature/states.ts";
import { missing, take, within } from "./miniature/take.ts";
import { cardBoxes, end, sheet, uncovered, WINDOWS } from "./miniature/windows.ts";
import { type BrowserContext, expect, type Page, test } from "./playwright.ts";
import { CODES_FILE } from "./support.ts";

test("the miniature code and the web code both survive the limit of outstanding codes", async () => {
  const shared = readFileSync(CODES_FILE, "utf8");
  // As the root config starts it: E2E_SPEC is `web`.
  const engine = await startEngine("web");
  try {
    // The config's own engine wrote that file, for the specs that use that engine.
    expect(readFileSync(CODES_FILE, "utf8"), "the shared codes file").toBe(shared);
    const { miniature, web, paired } = engine.codes;
    expect(miniature, "a code named `miniature`").toBeTruthy();
    expect(await pair(engine, miniature as string), "pairing with `miniature`").toBe(200);
    expect(await pair(engine, web as string), "pairing with `web`").toBe(200);
    // The limit is real: the engine issues more codes than it keeps, and the first is gone.
    expect(await pair(engine, paired as string), "pairing with the oldest code").toBe(401);
  } finally {
    await engine.stop();
  }
  // Started for no spec of its own, it keeps the five codes it kept before this spec had one.
  const other = await startEngine("");
  try {
    for (const name of ["accessibility", "movement", "breaks", "lighting", "web"]) {
      expect(await pair(other, other.codes[name] as string), `pairing with \`${name}\``).toBe(200);
    }
  } finally {
    await other.stop();
  }
});

test("an engine that cannot start leaves nothing behind", async () => {
  // A temporary folder of this test's own, so that only what it left can be in it.
  const kept = mkdtempSync(join(tmpdir(), "taskville-kept-"));
  const holder = createServer();
  await new Promise<void>((done) => holder.listen(0, "127.0.0.1", done));
  const { port } = holder.address() as { port: number };
  const before = process.env.TMPDIR;
  process.env.TMPDIR = kept;
  try {
    // The engine has made its home by the time it finds its port taken.
    await expect(startEngine("miniature", undefined, port)).rejects.toThrow(/engine exited/);
    expect(readdirSync(kept), "what was left").toEqual([]);
  } finally {
    if (before === undefined) Reflect.deleteProperty(process.env, "TMPDIR");
    else process.env.TMPDIR = before;
    holder.close();
    rmSync(kept, { recursive: true, force: true });
  }
});

test("an engine starts with a temporary folder that is named from here", async () => {
  const kept = mkdtempSync(join(resolve(tmpdir()), "taskville-kept-"));
  const before = process.env.TMPDIR;
  const here = process.cwd();
  // The engine runs in a folder of its own, where the same words name another place.
  process.chdir(kept);
  process.env.TMPDIR = ".";
  try {
    const engine = await startEngine();
    try {
      expect(readdirSync(kept), "its folder").toHaveLength(1);
      expect(await pair(engine, engine.codes.miniature as string)).toBe(200);
    } finally {
      await engine.stop();
    }
    expect(readdirSync(kept), "what was left").toEqual([]);
  } finally {
    process.chdir(here);
    if (before === undefined) Reflect.deleteProperty(process.env, "TMPDIR");
    else process.env.TMPDIR = before;
    rmSync(kept, { recursive: true, force: true });
  }
});

test("pictures are refused a folder of the checkout, and no other", () => {
  for (const [paths, checkout, inside, outside] of [
    [posix, "/work/repo", ["/work/repo", "/work/repo/..tmp/a"], ["/work", "/work/repo-2", "/tmp"]],
    [
      win32,
      "D:\\work\\repo",
      ["D:\\work\\repo", "d:\\work\\repo\\tmp"],
      // Across two drives `relative` gives the whole path of the other one.
      ["D:\\work", "C:\\Temp", "\\\\server\\share\\tmp"],
    ],
  ] as const) {
    for (const folder of inside) expect(within(checkout, folder, paths), folder).toBe(true);
    for (const folder of outside) expect(within(checkout, folder, paths), folder).toBe(false);
  }
});

test("the picture tool refuses a name that no replay has, before it starts anything", () => {
  // Its own temporary folder, so that a folder of pictures made there is seen.
  const kept = mkdtempSync(join(tmpdir(), "taskville-kept-"));
  try {
    // `walk-1` is a picture; the replay that takes it is `walk`.
    const run = spawnSync(
      process.execPath,
      ["tests/e2e/web/miniature/pictures.ts", kept, "walk-1"],
      {
        cwd: fileURLToPath(new URL("../../..", import.meta.url)),
        env: { ...process.env, TMPDIR: kept },
        encoding: "utf8",
        timeout: 20_000,
      },
    );
    expect(run.status, `it ended with ${run.stdout}`).toBe(1);
    expect(run.stderr).toContain("no such picture: walk-1");
    expect(readdirSync(kept).filter((name) => name.startsWith("taskville-shots-"))).toEqual([]);
  } finally {
    rmSync(kept, { recursive: true, force: true });
  }
});

test("a picture is kept only when it is of its moment", async ({ page }) => {
  let second = 0;
  /** A screen which shows `shown` of it, and whose clock moves as it is read and looked at. */
  const picture = (at: number, shown: (string | null)[], taking = 0.2) => {
    second = at;
    return take(
      async () => {
        second += taking;
        return Buffer.from("picture");
      },
      async () => {
        second += 0.1;
        return shown.length > 1 ? (shown.shift() as string | null) : (shown[0] as string | null);
      },
      () => (second += 0.05),
      { from: 25, late: 26, until: 27 },
    );
  };
  expect(String(await picture(25, [null]))).toBe("picture");
  // Not begun before its time, and begun once what it shows is there.
  expect(String(await picture(24.5, ["not yet", "not yet", null]))).toBe("picture");
  expect(second, "taken before its time").toBeGreaterThanOrEqual(25);
  await expect(picture(25, ["one request"])).rejects.toThrow("never showed: one request");
  await expect(picture(26.4, [null])).rejects.toThrow("too late");
  // Begun in time and done after what it shows has gone.
  await expect(picture(25.2, [null], 2)).rejects.toThrow("too late");
  await expect(picture(25, [null, "two requests"])).rejects.toThrow("changed: two requests");

  // What the screen lacks is said from the page itself, of what can be seen.
  // A card counts only whole, inside the window and inside what clips it: not one a scroll
  // container cuts in half, and not one above the window.
  await page.setContent(
    `<p data-request>pnpm test</p><p data-request style="display:none">hidden</p>
     <div style="height:40px;overflow:auto"><p style="height:30px;margin:0">first</p>
     <p data-request style="height:30px;margin:0">scrolled away</p></div>
     <p data-request style="position:fixed;top:-60px">above the window</p>
     <p data-request style="opacity:0">clear</p>
     <div style="opacity:0"><p data-request>clear around</p></div>`,
  );
  const lacks = (needs: Parameters<typeof missing>[1]) => missing(page, needs);
  expect(await lacks([{ selector: "[data-request]", count: 1, text: /pnpm/ }])).toBeNull();
  expect(await lacks([{ selector: "[data-request]", count: 2 }])).toMatch(/1 of .*data-request/);
  expect(await lacks([{ selector: "[data-request]", text: /hidden/ }])).toMatch(/hidden/);
  // A box and words are not enough: what nothing is painted of is not there.
  expect(await lacks([{ selector: "[data-request]", text: /clear/ }])).toMatch(/clear/);
  for (const cut of [/scrolled away/, /above the window/]) {
    expect(await lacks([{ selector: "[data-request]", text: cut }]), `${cut}`).not.toBeNull();
  }
  expect(await lacks([{ selector: "[data-request]", none: /pnpm/ }])).toMatch(/pnpm/);
});

/** A request cancels the trip; the step to a safe place takes this long at most. */
const SETTLE_MS = 4_000;
const ON_THE_WAY = /toward|on the way/iu;

test.describe("the Everyday minute, played as it happens", () => {
  test.describe.configure({ mode: "default" });
  let minute: Minute;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(120_000);
    minute = await playEveryday(browser);
  });
  test.afterAll(async () => {
    await minute?.stop();
  });

  test("a request, a label and a change in the other project show within a second, mid-walk", () => {
    const { probe } = minute;
    const walker = probe.samples.find((s) => s.agent.endsWith(SESSION.walker))?.agent ?? "";
    const measured = updates().map(({ id }) => {
      const { received, shown } = probe.seen[id] ?? {};
      return {
        id,
        ms:
          received === undefined || shown === undefined ? undefined : Math.round(shown - received),
        // The walker's own request ends its walk, so that one is asked about its arrival only.
        midWalk:
          received !== undefined &&
          shown !== undefined &&
          walking(probe.samples, walker, received) &&
          (id === "request at 00:24" || walking(probe.samples, walker, shown)),
      };
    });
    for (const m of measured) {
      const walk = m.midWalk ? "mid-walk" : "walker standing";
      console.log(`receipt to visible: ${m.id}: ${m.ms} ms, ${walk}`);
    }
    console.log(`beats sent late by at most ${Math.max(...minute.late)} ms`);
    expect(
      measured.filter((m) => m.ms === undefined).map((m) => m.id),
      "updates received and shown",
    ).toEqual([]);
    expect(
      measured.filter((m) => (m.ms ?? 0) < 0).map((m) => m.id),
      "painted before the page had received them",
    ).toEqual([]);
    expect(
      MID_WALK.filter((id) => !measured.find((m) => m.id === id)?.midWalk),
      "measured while the walker was still walking",
    ).toEqual([]);
    const maxBrowserReceiptToVisibleMs = Math.max(...measured.map((m) => m.ms as number));
    console.log(`maxBrowserReceiptToVisibleMs = ${maxBrowserReceiptToVisibleMs}`);
    expect(maxBrowserReceiptToVisibleMs).toBeLessThanOrEqual(1000);
  });

  test("the 00:30 answers are read from the screen", () => {
    const score = minute.frames.get(EVERYDAY_SCORE_MS) as Read;
    const clock = (offset: number) =>
      new Date(minute.epoch - offset * 1000).toISOString().slice(11, 16);
    const of = (session: string) => score.cards.find((c) => c.agent.endsWith(session));
    for (const c of score.cards) console.log(`00:30 card: ${c.text}`);
    console.log(`00:30 foot: ${score.recent.replace(/\s+/g, " ")}`);
    const soft = expect.configure({ soft: true });

    soft(score.cards, "six agents").toHaveLength(6);
    soft(score.tree).toContain("2 need you");

    // Kite Fen, the 11:52 session: asks to run the command since 00:24, and was on its way.
    soft(of(SESSION.walker)?.text).toMatch(
      new RegExp(
        `^1 Brindlefin ${clock(STARTED.walker)} Kite Fen [5-7]s Permission needed · ` +
          "Run “pnpm test -- canopy” Review here · Open session Was possibly heading to Test Lab$",
      ),
    );
    // Lantern Shoal, the 11:54 session: asks since 00:26, what for is unknown.
    soft(of(SESSION.asker)?.text).toMatch(
      new RegExp(
        `^2 Brindlefin ${clock(STARTED.asker)} Lantern Shoal [3-5]s ` +
          "Permission needed · Input unknown Open session only$",
      ),
    );
    // The two at Workshop: where each stands, and what it does with which file. The helper reads
    // at Archives in the table of fixtures/moments/README.md, but a helper stands with the one it
    // works for: at 00:30 it is beside the one who asks, so no building is asked of it.
    const figures = bodies({ walkers: score.robots, view: score.view, desktop: true });
    for (const session of [SESSION.layer, SESSION.palette]) {
      const card = of(session);
      const robot = score.robots.find((r) => r.id === card?.agent);
      soft(robot && buildingAt(robot), `the building ${session} stands at`).toBe("Workshop");
      // A card shows whose it is by standing beside its robot, or by a line that starts on it.
      const figure = figures.get(card?.agent ?? "");
      const from = card?.line;
      const at = from ? { left: from.x, top: from.y, right: from.x, bottom: from.y } : card?.box;
      const off = at && figure ? Math.round(gap(at, figure)) : Number.NaN;
      console.log(`00:30 ${session.slice(-3)}: ${from ? "line" : "beside"}, ${off} px off`);
      soft(off, `the card of ${session} is off its robot by`).toBeLessThanOrEqual(
        from ? 0 : BESIDE,
      );
    }
    soft(of(SESSION.layer)?.text).toBe(
      `Brindlefin ${clock(STARTED.layer)} Kite Fen Editing canopy-layer.ts`,
    );
    soft(of(SESSION.palette)?.text).toBe(
      `Brindlefin ${clock(STARTED.palette)} Kite Fen Writing windward-palette.ts`,
    );
    // The helper of the 11:52 session.
    soft(of(HELPER)?.text).toBe(
      `index-scout Kite Fen Reading ridge-notes.md Helper of Brindlefin ${clock(STARTED.walker)}`,
    );
    // Codex: a guess from the command, and no result.
    soft(of(SESSION.codex)?.text).toBe(
      `Brindlefin ${clock(STARTED.codex)} Lantern Shoal Possibly running tests Codex · “pnpm test -- tidepool”`,
    );
    // The commit at 00:29, of no agent.
    soft(score.recent.replace(/\s+/g, " ")).toMatch(
      /^Kite Fen · Commit aa11000 · “Add windward color samples” · [0-3]s ago$/,
    );
    // A screen reader is told the same words of each, as the name of its button.
    const ageless = (text: string) => text.replace(/\b\d+s\b/, "");
    const names = [...score.tree.matchAll(/- button "(.*)"$/gm)].map((m) => ageless(m[1] ?? ""));
    for (const c of score.cards) soft(names).toContain(ageless(c.text));
  });

  test("the last change names the file that is read, not the kind of work", () => {
    const { recent } = minute.frames.get(2_000) as Read;
    expect(recent.replace(/\s+/g, " ")).toContain("Reading canopy-index.md");
  });

  /** The moving moments of the minute at which no card of that figure said it was on the way. */
  function unsaid() {
    const { probe } = minute;
    const stopped = probe.seen["request at 00:24"]?.shown ?? Number.NaN;
    const walker = probe.samples.find((s) => s.agent.endsWith(SESSION.walker))?.agent ?? "";
    const moved = movements(probe.samples, (agent) => agent.includes(HELPER));
    const said = (agent: string, from: number, to: number) => {
      const own = probe.samples.filter((s) => s.agent === agent);
      const held = own.filter((s) => s.t <= from).at(-1);
      return [held, ...own.filter((s) => s.t > from && s.t <= to)].map((s) => s?.said ?? "");
    };
    const silent = moved
      .filter(({ agent, t }) => !said(agent, t - 1500, t + 1500).some((s) => ON_THE_WAY.test(s)))
      // What the one who asks does after its request showed has a test of its own below.
      .filter(({ agent, t }) => !(agent === walker && t > stopped - 1500))
      .map(({ agent, t }) => ({
        agent,
        line: `${agent} at ${Math.round(t)}: ${said(agent, t, t)[0]}`,
      }));
    return { silent, moved, walker, stopped };
  }

  test("whoever is on the way says so, and a request ends the trip", () => {
    const frame = (ms: number) => minute.frames.get(ms) as Read;
    const walkerAt = (ms: number) =>
      frame(ms).cards.find((c) => c.agent.endsWith(SESSION.walker))?.text ?? "";
    const soft = expect.configure({ soft: true });
    // The three walk frames of the fixture.
    soft(walkerAt(2_000)).toContain("Toward Archives · Reading canopy-index.md");
    soft(walkerAt(19_000)).toContain("Reading canopy-index.md");
    soft(walkerAt(19_000)).not.toMatch(ON_THE_WAY);
    soft(walkerAt(29_500)).toContain("Run “pnpm test -- canopy”");
    soft(walkerAt(29_500)).toContain("Was possibly heading to Test Lab");
    soft(walkerAt(29_500)).not.toMatch(ON_THE_WAY);

    // All through the minute: a session that is moving has a card that says it is on the way.
    // The helper has a test of its own below.
    const { silent, moved, walker } = unsaid();
    soft(
      silent.filter((m) => !m.agent.includes(HELPER)).map((m) => m.line),
      "sessions moving with no word of it",
    ).toEqual([]);
    const ownMoves = moved.filter((m) => m.agent === walker);
    soft(ownMoves.length, "moments the walker was seen moving").toBeGreaterThan(20);
  });

  /** A person's card, by their session or helper id. */
  const pick = (who: string) => minute.city.page.locator(card(who));
  const panel = () => minute.city.page.getByTestId("agent-panel");
  const review = () => minute.city.page.getByTestId("action-card");
  const button = (name: string) => review().getByRole("button", { name, exact: true });

  test("selecting a person tells what they do, with which tool and file", async () => {
    const { page } = minute.city;
    const soft = expect.configure({ soft: true });
    const folder = "/synthetic/kite-fen";
    const told: [string, string, RegExp, string][] = [
      [
        SESSION.layer,
        "Implementing",
        /^\/synthetic\/kite-fen\/src\/.+\/canopy-layer\.ts$/m,
        "Edit",
      ],
      [
        SESSION.palette,
        "Implementing",
        /^\/synthetic\/kite-fen\/src\/.+\/windward-palette\.ts$/m,
        "Write",
      ],
      [HELPER, "Researching", new RegExp(`^${folder}/notes/ridge-notes\\.md$`, "m"), "Read"],
      [SESSION.codex, "Possibly testing", /^/, "Bash"],
    ];
    // The whole path is in the line's text. The screen cuts its start, so the folder is asked
    // for in a test of its own below.
    for (const [who, doing, file, tool] of told) {
      await pick(who).click();
      await soft(panel()).toContainText(doing);
      await soft(panel()).toContainText(`Running ${tool}`);
      // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
      soft(await panel().innerText(), `the file of ${who}`).toMatch(file);
      // A guess has no result, and none is shown.
      if (who === SESSION.codex) await soft(panel()).not.toContainText(/succeeded|failed/i);
      await page.keyboard.press("Escape");
      await expect(panel()).toHaveCount(0);
    }
  });

  test("the request and its card are reached from the first Tab, and left, without a mouse", async () => {
    // It walks every stop there and back: 18 to 21 s alone, past the default 30 on a shared machine.
    test.setTimeout(60_000);
    const { page } = minute.city;
    await page.reload();
    await expect(page.getByTestId("agent-label")).toHaveCount(6, { timeout: 30_000 });
    const soft = expect.configure({ soft: true });
    const unfit = (stops: Stop[]) =>
      stops
        .filter((s) => !s.ringed || !s.onScreen || !/"[^"]+/.test(s.name))
        .map((s) => `${s.name} ringed=${s.ringed} onScreen=${s.onScreen}`);
    const first = (request: 1 | 2) => new RegExp(`^button "${request} Brindlefin `);

    const to = await tabTo(page, (s) => first(1).test(s.name));
    soft(unfit(to), "on the way to the request").toEqual([]);
    console.log(`Tab to the request: ${to.map((s) => s.name.slice(0, 40)).join(" | ")}`);
    const cards = to.filter((s) => s.part === "agent-label");
    soft(cards, "no other person before the first request").toHaveLength(1);
    soft((await tabTo(page, () => true)).at(-1)?.name, "the next request").toMatch(first(2));
    await tabTo(page, (s) => first(1).test(s.name), { back: true });

    await page.keyboard.press("Enter");
    await expect(button("Deny")).toBeEnabled();
    // Opened by key, the keyboard starts on the card's heading, so never on an answer.
    await expect(review().getByRole("heading")).toBeFocused();
    const through = await tabTo(page, (s) => s.name === 'button "Open session"');
    soft(unfit(through), "through the card").toEqual([]);
    console.log(`Tab through the card: ${through.map((s) => s.name.slice(0, 40)).join(" | ")}`);
    soft(through.map((s) => s.name.replace(/:.*/, ""))).toEqual([
      "paragraph",
      "text",
      'textbox "Note for the agent (optional, sent with Deny)"',
      'button "Allow once"',
      'button "Deny"',
      'button "Open session"',
    ]);
    // Close comes before the heading, so it is behind: reached by going back.
    const back = await tabTo(page, (s) => s.name.startsWith('button "Close"'), { back: true });
    soft(unfit(back), "back to Close").toEqual([]);
    await tabTo(page, (s) => s.name === 'button "Open session"');

    // Nothing holds the keyboard: on from the last control to the top, and back again.
    const round = await tabTo(page, (s) => first(1).test(s.name));
    soft(unfit(round), "round again").toEqual([]);
    await tabTo(page, (s) => s.name === 'button "Open session"', { back: true });
    await tabTo(page, (s) => first(1).test(s.name), { back: true });

    // From the request's own card, Escape closes and the keyboard stays there.
    await page.keyboard.press("Escape");
    await expect(review()).toHaveCount(0);
    await expect(pick(SESSION.walker), "focus after Escape").toBeFocused();
  });

  test("Allow once stays off until the exact input shows, and Deny answers the held request", async () => {
    const { city, held } = minute;
    const { page, commands } = city;
    let show = () => {};
    const gate = new Promise<void>((open) => {
      show = open;
    });
    await page.route("**/v1/requests/*/input**", async (route) => {
      await gate;
      await route.fallback();
    });
    await pick(SESSION.walker).focus();
    await page.keyboard.press("Enter");
    await expect(review()).toContainText("Loading the exact input");
    await expect(review().getByTestId("action-card-input")).toHaveCount(0);
    await expect(button("Allow once")).toBeDisabled();
    await expect(button("Deny")).toBeDisabled();
    show();
    await expect(review().getByTestId("action-card-input")).toContainText('"pnpm test -- canopy"');
    await expect(review()).toContainText("Bash · Exact input");
    await expect(review().getByTestId("action-card-cwd")).toHaveText(
      "Working directory: /synthetic/kite-fen",
    );
    await expect(button("Allow once")).toBeEnabled();

    expect(held.answered(), "answered before anyone did").toBeUndefined();
    await tabTo(page, (s) => s.name === 'button "Deny"');
    const repliedAt = held.answer.then(
      () => Date.now(),
      () => Number.NaN,
    );
    const pressed = Date.now();
    await page.keyboard.press("Enter");
    await expect.poll(held.answered, { message: "the held request is answered" }).toBeDefined();
    console.log(`Deny to the held request's answer: ${(await repliedAt) - pressed} ms`);
    const answer = await held.answer;
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body)).toMatchObject({
      hookSpecificOutput: { decision: { behavior: "deny" } },
    });
    expect(commands.map((c) => JSON.parse(c))).toMatchObject([
      { type: "permission.decide", decision: { behavior: "deny" } },
    ]);
  });

  test("the request that is not held offers Open session and nothing else", async () => {
    await pick(SESSION.asker).click();
    await expect(review()).toContainText("Lantern Shoal");
    await expect(review()).toContainText("This prompt is not held by Taskville.");
    await expect(button("Open session")).toBeEnabled();
    await expect(button("Allow once")).toHaveCount(0);
    await expect(button("Deny")).toHaveCount(0);
    await minute.city.page.keyboard.press("Escape");
    await expect(review()).toHaveCount(0);
    expect(minute.city.errors, "errors in the page").toEqual([]);
  });

  // One rule each, and last: a test that fails has the minute played again for those after it.
  test("the one who asks stays where its request stopped it", () => {
    const { walker, stopped } = unsaid();
    const metres = wentOn(minute.probe.samples, walker, stopped + SETTLE_MS);
    console.log(`the one who asks went ${metres.toFixed(3)} m on`);
    expect(metres, "metres from where its request stopped it").toBeLessThan(WALKED_M);
  });

  test("a helper that walks with its parent says it is on the way", () => {
    const silent = unsaid().silent.filter((m) => m.agent.includes(HELPER));
    console.log(`quarter seconds the helper moved unsaid: ${silent.length}`);
    expect(silent.length, "quarter seconds the helper moved with no word of it").toBe(0);
  });

  test("selection shows the folder, the project and the runtime", async () => {
    const { page } = minute.city;
    const soft = expect.configure({ soft: true });
    await pick(SESSION.layer).click();
    await expect(panel()).toContainText("Implementing");
    // biome-ignore lint/performance/useDomNodeTextContent: the words a person can see, not the markup's
    const said = await panel().innerText();
    soft(said, "the folder, on a line of its own").toMatch(/^\/synthetic\/kite-fen$/m);
    soft(said, "the project").toContain("Kite Fen");
    soft(said, "the runtime").toContain("Claude Code");
    await page.keyboard.press("Escape");
  });

  test("Escape from inside the review card gives the keyboard back", async () => {
    const { page } = minute.city;
    await pick(SESSION.asker).focus();
    await page.keyboard.press("Enter");
    await expect(review()).toContainText("Lantern Shoal");
    await tabTo(page, (s) => s.name === 'button "Open session"');
    await page.keyboard.press("Escape");
    await expect(review()).toHaveCount(0);
    // The app gives the keyboard back two frames after the card goes.
    await expect(pick(SESSION.asker), "focus after Escape").toBeFocused();
  });
});

/** What one look of one state shows that it should not. */
function told(where: string, faults: Faults): string[] {
  return (["hidden", "cut", "overlapping", "contrast"] as const).flatMap((kind) =>
    faults[kind].map((what) => `${where} | ${kind} | ${what}`),
  );
}

test("another time zone shows the same minutes as its own local times", async ({ browser }) => {
  const stage = await city(browser, "everyday");
  // Nepal is 5 h 45 min ahead: no hour or half hour of UTC can pass for it.
  const timeZone = "Asia/Kathmandu";
  try {
    const { page } = await stage.open({ timeZone });
    const cards = page.getByTestId("agent-label");
    await expect(cards).toHaveCount(6, { timeout: 30_000 });
    const local = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
    });
    const started = (who: keyof typeof STARTED) => local.format(stage.epoch - STARTED[who] * 1000);
    for (const who of Object.keys(STARTED) as (keyof typeof STARTED)[]) {
      await expect(page.locator(card(SESSION[who])), who).toContainText(started(who));
    }
    await expect(page.locator(card(HELPER))).toContainText(
      `Helper of Brindlefin ${started("walker")}`,
    );
    // The review card says when the session started, to the second.
    await page.locator(card(SESSION.walker)).click();
    await expect(page.getByTestId("action-card")).toContainText(
      new Intl.DateTimeFormat("en-GB", { timeZone, timeStyle: "medium" }).format(
        stage.epoch - STARTED.walker * 1000,
      ),
    );
  } finally {
    await stage.stop();
  }
});

test("whether a robot moves is read from its place in the world, not from its card", () => {
  type Point = [number, number] | null;
  /** One figure, walking by its card's state: where its line ends, and where its robot stands. */
  const seen = (...points: [number, Point, Point][]) =>
    points.map(([t, line, place]) => ({
      t,
      agent: "one",
      said: "",
      state: "walking",
      ...(line === null ? {} : { x: line[0], y: line[1] }),
      ...(place === null ? {} : { place: { x: place[0], z: place[1] } }),
    }));
  const session = () => false;

  // The card carries the line's start across the city; the robot stands.
  const carried = seen(
    [0, [100, 100], [2, 3]],
    [3_000, [400, 100], [2, 3]],
    [6_000, [400, 100], [2, 3]],
  );
  expect(movements(carried, session)).toEqual([]);
  expect(walking(carried, "one", 3_000), "walking, its robot still").toBe(false);
  // The robot walks on with no line to its card.
  const lineless = seen([0, null, [2, 3]], [3_000, null, [5, 3]], [6_000, null, [8, 3]]);
  expect(movements(lineless, session)).not.toEqual([]);
  expect(walking(lineless, "one", 3_000), "walking, with no line").toBe(true);

  // From a moment on: a last step before it is not going on, and any step after it is, also one
  // that leads back and one too slow to be seen in any few seconds.
  const stops = seen([0, null, [2, 3]], [3_900, null, [4, 3]], [9_000, null, [4, 3]]);
  expect(wentOn(stops, "one", 4_000), "a last step before").toBe(0);
  const steps = seen([0, null, [2, 3]], [4_100, null, [2, 4]], [4_300, null, [2, 3]]);
  expect(wentOn(steps, "one", 4_000), "a step after, and back").toBe(1);
  const creeps = seen(
    ...Array.from({ length: 20 }, (_, i): [number, Point, Point] => [
      i * 2_000,
      null,
      [2 + i * 0.01, 3],
    ]),
  );
  expect(movements(creeps, session)).toEqual([]);
  expect(wentOn(creeps, "one", 4_000), "a creep").toBeGreaterThan(WALKED_M);
  // With no place at that moment there is nothing to say it stood.
  expect(wentOn(stops, "another", 4_000)).toBeNaN();

  // A helper's robot is drawn by the crew layer, and the hook's place for it stands still: its
  // line is all there is, and only farther than a card can carry it says that it walked.
  const helper = (...points: [number, number, number][]) =>
    movements(
      seen(...points.map(([t, x, y]): [number, Point, Point] => [t, [x, y], [2, 3]])),
      () => true,
    );
  // As seen at a robot that stood: its grown card went from over it to under it.
  expect(helper([0, 494, 380], [3_000, 502, 420], [6_000, 502, 420])).toEqual([]);
  // The farthest a card can take the line's start: across the figure's outline.
  expect(helper([0, 448, 370], [3_000, 470, 413], [6_000, 470, 413])).toEqual([]);
  expect(helper([0, 100, 100], [3_000, 200, 100], [6_000, 200, 100])).not.toEqual([]);
});

test("the probe reads a card's words only while a person can see them", async ({ page }) => {
  await page.setContent(
    `<div id="around"><div data-testid="agent-label" data-agent-id="one" data-state="walking"
      >Toward Archives</div></div>`,
  );
  await page.evaluate(installProbe);
  const said = await page.evaluate(async () => {
    const hook = window as unknown as {
      tvWait(w: Awaited_[]): void;
      tvProbe(): Probe;
      __taskvilleMovement(): { id: string; x: number; z: number }[];
    };
    let x = 0;
    hook.__taskvilleMovement = () => [{ id: "one", x, z: 0 }];
    const frames = async (count: number) => {
      for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
    };
    hook.tvWait([]);
    await frames(3);
    const around = document.getElementById("around") as HTMLElement;
    for (const [name, hidden] of [
      ["opacity", "0"],
      ["visibility", "hidden"],
      ["display", "none"],
    ] as const) {
      around.style.setProperty(name, hidden);
      await frames(3);
      // It walks on unseen, and that is still recorded.
      x += 1;
      await frames(3);
      around.style.removeProperty(name);
      await frames(3);
    }
    return hook.tvProbe().samples.map((s) => `${s.place?.x} ${s.said}`);
  });
  expect(said).toEqual([
    "0 Toward Archives",
    "0 ",
    "1 ",
    "1 Toward Archives",
    "1 ",
    "2 ",
    "2 Toward Archives",
    "2 ",
    "3 ",
    "3 Toward Archives",
  ]);
});

test("the measuring sees a request that is cut, covered or faint", async ({ browser }) => {
  const stage = await city(browser, "everyday");
  try {
    const { page } = await stage.open();
    await expect(page.locator("[data-request]")).toHaveCount(2, { timeout: 30_000 });
    // The page's content policy refuses a style element, so the sheet is made in script.
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`
        [data-request] { width: 60px !important; overflow: hidden !important;
          white-space: nowrap; }
        [data-testid="recent-line"], [data-testid="recent-line"] * {
          color: #888 !important; background: #777 !important; }
        [data-testid="agent-label"] { transform: none !important; left: 400px !important;
          top: 300px !important; }`);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    });
    const faults = await measure(page, 3);
    expect(faults.hidden.join("\n")).toContain("2 of 3 requests are drawn");
    // One too many is as wrong as one too few: a project that is not read shows no request.
    expect((await measure(page, 1)).hidden.join("\n")).toContain("2 of 1 requests are drawn");
    expect((await measure(page, 2)).hidden.join("\n")).not.toContain("requests are drawn");
    expect(faults.hidden.join("\n")).toMatch(/: under /);
    expect(faults.cut).not.toEqual([]);
    expect(faults.overlapping).not.toEqual([]);
    expect(faults.contrast).not.toEqual([]);
  } finally {
    await stage.stop();
  }
});

// Under the desktop size (M11.36), with a city of each window's own.
for (const viewport of WINDOWS) {
  const size = `${viewport.width} by ${viewport.height}`;

  test(`a request opened by key and by click is a sheet over the reading area, ${size}`, async ({
    browser,
  }) => {
    const stage = await city(browser, "everyday");
    try {
      const { page, commands, errors } = await stage.open({ viewport });
      const asking = page.locator(card(SESSION.walker));
      const review = page.getByTestId("action-card");
      const button = (name: string) => review.getByRole("button", { name, exact: true });
      const heading = review.getByRole("heading");
      await expect(page.locator("[data-request]")).toHaveCount(2, { timeout: 30_000 });
      await expect(asking).toContainText("Review here");
      const before = await cardBoxes(page);
      expect(before.length, "cards drawn before it opens").toBeGreaterThanOrEqual(2);

      /** All of the window under the sheet's top is the sheet's, with every card under it. */
      const fills = async (how: string) => {
        await expect(review.getByTestId("action-card-input")).toContainText("canopy");
        const lies = await sheet(page);
        expect([lies.left, lies.right, lies.bottom], `the sheet's edges, ${how}`).toEqual([
          0,
          viewport.width,
          viewport.height,
        ]);
        expect(lies.through, `seen through or over the sheet, ${how}`).toEqual([]);
        const showing = before.filter((c) => c.top < lies.top || c.bottom > lies.bottom);
        expect(showing, `cards the sheet leaves in sight, ${how}`).toEqual([]);
      };

      await tabTo(page, (s) => s.part === "agent-label" && /pnpm test -- canopy/.test(s.name));
      await page.keyboard.press("Enter");
      await expect(heading, "where the keyboard starts, opened by key").toBeFocused();
      await fills("opened by key");
      const passed: Stop[] = [];
      // Where the window cuts the input, Allow once waits until it was scrolled to its end.
      const cut = await review
        .getByTestId("action-card-input")
        .evaluate((e) => e.scrollHeight > e.clientHeight + 2);
      console.log(
        `${size}: the exact input is ${cut ? "cut, and scrolled by key" : "shown whole"}`,
      );
      // The card measures what it shows before it lets anyone allow.
      await page.waitForTimeout(1_000);
      expect(await button("Allow once").isDisabled(), "Allow once off while the input is cut").toBe(
        cut,
      );
      if (cut) {
        passed.push(...(await tabTo(page, (s) => s.name.startsWith("text:"))));
        await page.keyboard.press("End");
      }
      await expect(button("Allow once")).toBeEnabled();
      for (const name of ['button "Allow once"', 'button "Deny"', 'button "Open session"']) {
        passed.push(...(await tabTo(page, (s) => s.name === name)));
        expect(await uncovered(page), `${name} is not under anything`).toBe(true);
      }
      // All the way round: what lies under the sheet is out of reach.
      passed.push(...(await tabTo(page, (s) => s.name.startsWith('button "Close"'))));
      expect(await uncovered(page), "Close is not under anything").toBe(true);
      // Whether the note field is wholly in the window has a test of its own below.
      expect(
        passed
          .filter((s) => !s.ringed || !(s.onScreen || s.name.startsWith("textbox")))
          .map((s) => `${s.name} ringed=${s.ringed} onScreen=${s.onScreen}`),
        "focus that cannot be seen",
      ).toEqual([]);
      expect(
        passed.filter((s) => s.part === "agent-label").map((s) => s.name),
        "cards reached under the sheet",
      ).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(review).toHaveCount(0);
      await expect(asking, "focus after Escape").toBeFocused();

      await asking.click();
      await fills("opened by click");
      // What was pressed is under the sheet now, so the keyboard goes on to the heading.
      await expect(heading, "where the keyboard is, opened by click").toBeFocused();
      // Under the desktop size Close is the sheet's, not the card's.
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await expect(review).toHaveCount(0);
      await expect(asking, "focus after Close").toBeFocused();
      expect(commands, "commands sent").toEqual([]);
      expect(errors, "errors in the page").toEqual([]);
    } finally {
      await stage.stop();
    }
  });

  test(`the note for Deny is wholly in the window when Tab reaches it, ${size}`, async ({
    browser,
  }) => {
    const stage = await city(browser, "everyday");
    try {
      const { page } = await stage.open({ viewport });
      const asking = page.locator(card(SESSION.walker));
      await expect(asking).toContainText("Review here", { timeout: 30_000 });
      await asking.focus();
      await page.keyboard.press("Enter");
      const review = page.getByTestId("action-card");
      await expect(review.getByTestId("action-card-input")).toContainText("canopy");
      await tabTo(page, (s) => s.name.startsWith("textbox"));
      const field = await review.getByRole("textbox").boundingBox();
      expect(
        (field?.y ?? 0) + (field?.height ?? 0),
        "the foot of the focused note field, in the window",
      ).toBeLessThanOrEqual(viewport.height);
    } finally {
      await stage.stop();
    }
  });

  test(`with what opened a card gone, the header's count takes the keyboard, ${size}`, async ({
    browser,
  }) => {
    for (const way of ["key", "click"]) {
      const stage = await city(browser, "everyday");
      try {
        const { page, errors } = await stage.open({ viewport });
        const asking = page.locator(card(SESSION.asker));
        const review = page.getByTestId("action-card");
        await expect(page.locator("[data-request]")).toHaveCount(2, { timeout: 30_000 });
        if (way === "key") {
          await tabTo(page, (s) => s.part === "agent-label" && /Input unknown/.test(s.name));
          await page.keyboard.press("Enter");
        } else {
          await asking.click();
        }
        await expect(review).toContainText("Lantern Shoal");
        await end(stage, SESSION.asker);
        await expect(asking, `the card that was opened by ${way}`).toHaveCount(0);
        const count = page.getByRole("button", { name: /^1 needs? you$/ });
        await expect(count).toBeVisible();
        const close = page.getByRole("button", { name: "Close", exact: true });
        if (await close.isVisible()) await page.keyboard.press("Escape");
        await expect(close).toHaveCount(0);
        await expect(count, `focus, the card opened by ${way}`).toBeFocused();
        expect(errors, "errors in the page").toEqual([]);
      } finally {
        await stage.stop();
      }
    }
  });
}

test("an update that its card cuts off does not count as shown", async ({ browser }) => {
  const stage = await city(browser, "everyday");
  try {
    const { page } = await stage.open({ probe: true });
    await expect(page.locator("[data-request]")).toHaveCount(2, { timeout: 30_000 });
    const asked = `${card(SESSION.walker)}[data-request]`;
    const words = ["pnpm test -- canopy"];
    const shown = (id: string) =>
      page.evaluate(
        (id) => (window as unknown as { tvProbe(): Probe }).tvProbe().seen[id]?.shown !== undefined,
        id,
      );
    // Cuts that leave the words in the card's text: a clamp after its first line; an ellipsis
    // over the end of one line, by two pixels, one and less than one, where the letters it takes
    // are still inside the box; words in two nodes, the second cut by a box of its own; and a
    // cut copy beside one that is not drawn or not seen (hidden, or wholly faded out around it),
    // which is all there in the text.
    const added: Record<string, string> = {
      "second node": "pnpm test -- ninety",
      "display: none copy": "pnpm test -- eighty",
      "visibility: hidden copy": "pnpm test -- sixty",
      "opacity: 0 copy": "pnpm test -- forty",
    };
    for (const cut of [
      "clamp",
      "ellipsis 2",
      "ellipsis 1",
      "ellipsis 0.4",
      ...Object.keys(added),
    ]) {
      const said = [added[cut] ?? (words[0] as string)];
      const hidden = await page.locator(asked).evaluate(
        (button, [cut, said]) => {
          const action = button.children[1] as HTMLElement;
          if (cut === "clamp") {
            action.style.width = "120px";
            action.style.setProperty("-webkit-line-clamp", "1");
            return action.scrollHeight - action.clientHeight;
          }
          if (cut === "second node" || cut.endsWith("copy")) {
            const split = document.createElement("span");
            split.dataset.added = "";
            const tail = document.createElement("span");
            tail.style.cssText =
              "display:inline-block; width:10px; overflow:hidden; white-space:nowrap";
            if (cut === "second node") {
              tail.textContent = "ninety spools";
              split.append("pnpm test -- ", tail);
            } else {
              const copy = document.createElement("span");
              copy.style.cssText = cut.slice(0, cut.indexOf(" copy")).replace(" ", "");
              // In a child of it: what hides the words need not be their own element.
              const words = document.createElement("span");
              words.textContent = said;
              copy.append(words);
              tail.textContent = said;
              split.append(copy, tail);
            }
            button.append(split);
            return tail.scrollWidth - tail.clientWidth;
          }
          action.style.cssText =
            "display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis";
          // As wide as its words first: its own box is wider than they are.
          action.style.width = "max-content";
          const was = action.getBoundingClientRect().width;
          action.style.width = `${was - Number(cut.split(" ")[1])}px`;
          return was - action.getBoundingClientRect().width;
        },
        [cut, said[0] as string] as const,
      );
      expect(hidden, `the ${cut} hides some of it`).toBeGreaterThan(0);
      await expect(page.locator(asked), "the words are still in the card").toContainText(
        said[0] as string,
      );
      await page.evaluate(
        (next) => (window as unknown as { tvWait(w: Awaited_[]): void }).tvWait(next),
        [{ id: cut, frame: ["never"], selector: asked, words: said }],
      );
      await page.waitForTimeout(500);
      expect(await shown(cut), `cut by the ${cut}`).toBe(false);
      await page.locator(asked).evaluate((button) => {
        const action = button.children[1] as HTMLElement;
        action.removeAttribute("style");
        for (const part of button.querySelectorAll("[data-added] > [style]")) {
          part.removeAttribute("style");
        }
      });
      // Whole again, the same wait sees it.
      await expect.poll(() => shown(cut), { message: `whole after the ${cut}` }).toBe(true);
      await page
        .locator(asked)
        .evaluate((button) => button.querySelector("[data-added]")?.remove());
    }
    // A fade on its way in is not a cut: only next to nothing is unseen.
    await page.locator(asked).evaluate((button) => {
      (button.children[1] as HTMLElement).style.opacity = "0.2";
    });
    await page.evaluate(
      (next) => (window as unknown as { tvWait(w: Awaited_[]): void }).tvWait(next),
      [{ id: "fading", frame: ["never"], selector: asked, words }],
    );
    await expect.poll(() => shown("fading"), { message: "shown while it fades" }).toBe(true);
  } finally {
    await stage.stop();
  }
});

test("a word is seen only after a paint of its own, however often the page is asked to wait", async ({
  page,
}) => {
  await page.setContent('<p id="said" hidden>ebb marks</p>');
  await page.evaluate(installProbe);
  const times = await page.evaluate(async () => {
    const hook = window as unknown as { tvWait(w: Awaited_[]): void; tvProbe(): Probe };
    // Asked twice, as the clipping check asks many times over.
    for (const id of ["one", "two"]) {
      hook.tvWait([{ id, frame: ["never"], selector: "#said", words: ["ebb marks"] }]);
    }
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    await frame();
    await frame();
    (document.querySelector("#said") as HTMLElement).hidden = false;
    // The first frame to draw the words: they are not on the screen until it is over.
    await frame();
    const drawing = performance.now();
    await frame();
    await frame();
    return { drawing, shown: hook.tvProbe().seen.one?.shown };
  });
  expect(times.shown, "seen at all").toBeDefined();
  expect(times.shown, "seen before the first frame to draw it was over").toBeGreaterThan(
    times.drawing,
  );
});

/** A session's robot as drawn around its feet in the desktop view (`drawnRobot.ts`). */
const ROBOT = { left: -27, top: -84, right: 27, bottom: 10 };
/** How near its robot a card with no line stands (`BESIDE` in the page's `layout.ts`). */
const BESIDE = 16;

type Area = { left: number; top: number; right: number; bottom: number };

const gap = (a: Area, b: Area) =>
  Math.max(0, b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);

const apart = (a: Area, b: Area) =>
  Math.hypot(a.left + a.right - b.left - b.right, a.top + a.bottom - b.top - b.bottom) / 2;

/** What the robots' places on the screen are worked out from. */
type Standing = {
  walkers: { id: string; x: number; z: number }[];
  view: { left: number; top: number; width: number; height: number };
  desktop: boolean;
};

/** Each robot's body on the screen, from its place in the world. */
function bodies({ walkers, view, desktop }: Standing): Map<string, Area> {
  const framing = desktop ? CITY_CAMERA : { ...CITY_CAMERA, margin: 0.04 };
  const zoom = fitZoom(view, framing, CITY_LAYOUT);
  const scale = zoom / fitZoom({ width: 1440, height: 900 }, CITY_CAMERA, CITY_LAYOUT);
  return new Map(
    walkers.map(({ id, x, z }) => {
      const feet = projectToScreen({ x, y: 0, z }, zoom, view, CITY_CAMERA);
      const left = view.left + feet.x;
      const top = view.top + feet.y;
      const body = {
        left: left + ROBOT.left * scale,
        top: top + ROBOT.top * scale,
        right: left + ROBOT.right * scale,
        bottom: top + ROBOT.bottom * scale,
      };
      return [id, body] as const;
    }),
  );
}

/**
 * Each card that asks whose number is not on its robot: the mark missing or saying another, not
 * whole in the window, with a card over it, or not where its own robot stands. The robot's place
 * is its place in the world, seen through the city's camera: nothing the numbers are placed by.
 */
async function unmarked(page: Page): Promise<string[]> {
  const seen = await page.evaluate(() => {
    const hook = window as unknown as {
      __taskvilleMovement(): { id: string; x: number; z: number }[];
    };
    const asking = [...document.querySelectorAll<HTMLElement>("[data-request]")];
    const boxes = asking
      .concat([...document.querySelectorAll<HTMLElement>('[data-testid="agent-label"]')])
      .filter((c) => c.checkVisibility({ visibilityProperty: true }))
      .map((c) => c.getBoundingClientRect());
    const city = (document.querySelector("canvas") as HTMLCanvasElement).getBoundingClientRect();
    const faults: string[] = [];
    const marked = asking.flatMap((card) => {
      const number = card.firstElementChild?.firstElementChild?.textContent ?? "";
      const agent = card.dataset.agentId ?? "";
      const mark = document.querySelector<HTMLElement>(
        `[data-testid="need-mark"][data-mark="${CSS.escape(agent)}"]`,
      );
      if (!mark?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
        faults.push(`${number}: no mark`);
        return [];
      }
      const { left, top, right, bottom } = mark.getBoundingClientRect();
      if (mark.textContent !== number) faults.push(`${number}: its mark says ${mark.textContent}`);
      if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) {
        faults.push(`${number}: its mark is cut by the window`);
      }
      const under = boxes.some(
        (b) => left < b.right && right > b.left && top < b.bottom && bottom > b.top,
      );
      if (under) faults.push(`${number}: a card is over its mark`);
      return [{ agent, number, at: { left, top, right, bottom } }];
    });
    return {
      faults,
      marked,
      walkers: hook.__taskvilleMovement().map(({ id, x, z }) => ({ id, x, z })),
      view: { left: city.left, top: city.top, width: city.width, height: city.height },
      // As `desktop.ts` has it: under it the camera leaves less around the city (`CityCamera`).
      desktop: matchMedia("(min-width: 1190px) and (min-height: 705px)").matches,
    };
  });
  const robots = bodies(seen);
  return seen.faults.concat(
    seen.marked.flatMap(({ agent, number, at }) => {
      const own = robots.get(agent);
      if (own === undefined) return [`${number}: no robot`];
      // Under its feet, at a side, over its head or moved in from an edge, it touches the robot.
      const away = gap(at, own);
      if (away > 1) return [`${number}: its mark is ${Math.round(away)} px from its robot`];
      return seen.marked.flatMap((other) => {
        const theirs = other.agent === agent ? undefined : robots.get(other.agent);
        return theirs !== undefined && apart(at, theirs) < apart(at, own)
          ? [`${number}: its mark is nearer the robot of ${other.number}`]
          : [];
      });
    }),
  );
}

for (const viewport of [{ width: 1440, height: 900 }, ...WINDOWS]) {
  const size = `${viewport.width}x${viewport.height}`;
  test(`each asking robot carries its card's number, ${size}`, async ({ browser }) => {
    const stage = await city(browser, "everyday");
    try {
      const { page } = await stage.open({ viewport, query: "?debug=movement" });
      await expect(page.locator("[data-request]")).toHaveCount(2, { timeout: 30_000 });
      await expect.poll(() => unmarked(page)).toEqual([]);
    } finally {
      await stage.stop();
    }
  });
}

type Drawn = Area & { card: string; agent: string; chosen: boolean };

/** Every card as drawn, and whether it looks chosen: under the pointer, or lit. */
const drawnCards = (page: Page): Promise<Drawn[]> =>
  page.getByTestId("agent-label").evaluateAll((cards) =>
    (cards as HTMLElement[])
      .filter((c) => c.checkVisibility({ visibilityProperty: true }))
      .map((c) => {
        const { left, top, right, bottom } = c.getBoundingClientRect();
        const chosen = c.matches(":hover") || c.dataset.lit === "true";
        const { card = "", agentId: agent = "" } = c.dataset;
        return { card, agent, chosen, left, top, right, bottom };
      }),
  );

/** The cards once two looks half a second apart find them in the same places. */
async function settled(page: Page): Promise<Drawn[]> {
  let before = "";
  let cards: Drawn[] = [];
  await expect
    .poll(
      async () => {
        cards = await drawnCards(page);
        const now = JSON.stringify(cards);
        const same = now === before;
        before = now;
        return same;
      },
      { intervals: [500], message: "the cards have stopped moving" },
    )
    .toBe(true);
  return cards;
}

// The two faults of M11.40 show only where cards were placed as their sessions arrived: in a city
// loaded all at once no card moves. Each check plays a minute of its own, since either fault
// leaves cards where the other check would find them already moved.
test("a clicked request's card stays where it was, and only it looks chosen", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const minute = await playEveryday(browser);
  try {
    const { page } = minute.city;
    for (const [who, session] of [
      ["the held request", SESSION.walker],
      ["the request that is not held", SESSION.asker],
    ] as const) {
      const key = (await page.locator(card(session)).getAttribute("data-card")) ?? "";
      const own = (cards: Drawn[]) => cards.find((c) => c.card === key) as Drawn;
      const was = own(await settled(page));
      // By the pointer, which then rests where the card was.
      await page.mouse.click((was.left + was.right) / 2, (was.top + was.bottom) / 2);
      await expect(page.getByTestId("action-card"), who).toBeVisible();
      const cards = await settled(page);
      const is = own(cards);
      const moved = Math.round(Math.hypot(is.left - was.left, is.top - was.top));
      expect.soft(moved, `px its card moved, ${who}`).toBeLessThanOrEqual(2);
      const chosen = cards.filter((c) => c.chosen).map((c) => c.card);
      expect.soft(chosen, `cards that look chosen, ${who}`).toEqual([key]);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("action-card"), who).toBeHidden();
    }
  } finally {
    await minute.stop();
  }
});

/** How far each card stands from its own robot's body, by card. */
async function away(page: Page): Promise<Map<string, number>> {
  const cards = await settled(page);
  const robots = bodies(
    await page.evaluate(() => {
      const hook = window as unknown as { __taskvilleMovement(): Standing["walkers"] };
      const city = (document.querySelector("canvas") as HTMLCanvasElement).getBoundingClientRect();
      return {
        walkers: hook.__taskvilleMovement().map(({ id, x, z }) => ({ id, x, z })),
        view: { left: city.left, top: city.top, width: city.width, height: city.height },
        desktop: matchMedia("(min-width: 1190px) and (min-height: 705px)").matches,
      };
    }),
  );
  return new Map(
    cards.flatMap((c) => {
      const own = robots.get(c.agent);
      return own === undefined ? [] : [[c.card, Math.round(gap(c, own))] as const];
    }),
  );
}

test("steampunk, worn and taken off, leaves the cards by their robots", async ({ browser }) => {
  test.setTimeout(120_000);
  const minute = await playEveryday(browser);
  try {
    const { page } = minute.city;
    const was = await away(page);
    expect(was.size, "cards with a robot").toBeGreaterThanOrEqual(4);
    // A request's card that already stands far off cannot be seen to go farther. Beside its robot
    // one stands up to 70 px off, on a short straight line; the faulty places were 140 px and more.
    const far = (cards: Map<string, number>) => {
      const asking = [...cards].filter(([key]) => key.startsWith("request:"));
      return asking.length === 2 ? asking.filter(([, px]) => px > 80) : ["not two requests"];
    };
    expect.soft(far(was), "requests' cards far from their robot, before").toEqual([]);
    await wear(page, "steampunk", "day");
    // A card left behind has two seconds to come back: looked at well after that, still worn.
    await page.waitForTimeout(4_000);
    const worn = await away(page);
    expect.soft(far(worn), "requests' cards far from their robot, under steampunk").toEqual([]);
    await wear(page, "cyberpunk", "day");
    const is = await away(page);
    expect.soft(far(is), "requests' cards far from their robot, after").toEqual([]);
    const further = [...was].flatMap(([key, px]) => {
      const now = is.get(key);
      if (now === undefined) return [`${key}: gone`];
      return now > px + 8 ? [`${key}: ${px} px from its robot, then ${now} px`] : [];
    });
    expect(further, "cards further from their robot").toEqual([]);
  } finally {
    await minute.stop();
  }
});

test("an unread project says loading, then not loaded, and offline nothing says partial", async ({
  browser,
}) => {
  const [, lantern] = PROJECTS;
  const stage = await city(browser, "everyday");
  try {
    const unread = {
      before: (context: BrowserContext) =>
        context.route(`**/v1/projects/${lantern.id}/snapshot**`, () => {}),
    };
    const { page } = await stage.open(unread);
    const small = await stage.open({ ...unread, viewport: { width: 390, height: 844 } });
    const tab = (said: string) =>
      page.getByRole("button", { name: `Lantern Shoal: ${said}`, exact: true });
    const listed = (said: string) =>
      small.page.getByRole("option", { name: `Lantern Shoal (${said})`, exact: true });
    await expect(tab("loading")).toBeVisible();
    await expect(listed("loading")).toHaveCount(1);
    // Read in part: the header says so while the engine is there.
    const partial = page.getByRole("img", { name: "Totals are partial" });
    await expect(partial).toBeVisible();
    await stage.engine.stop();
    await expect(page.locator("body")).toContainText("Engine offline", { timeout: 30_000 });
    await expect(partial).toHaveCount(0);
    await expect(tab("not loaded")).toBeVisible();
    await expect(listed("not loaded")).toHaveCount(1, { timeout: 30_000 });
  } finally {
    await stage.stop();
  }
});

test("offline, the live city is veiled under a sentence of its age, and a recording is not", async ({
  browser,
}) => {
  // Two pages, and an engine that may take 13 s to exit: the default is too near.
  test.setTimeout(90_000);
  const stage = await city(browser, "everyday");
  try {
    const { page } = await stage.open();
    const { page: recording } = await stage.open();
    await recording.getByRole("button", { name: "History", exact: true }).click();
    await expect(recording.getByLabel("Timeline time")).toBeVisible({ timeout: 30_000 });
    /**
     * How much of the middle of the city the veil changes: the share of its pixels that differ
     * with the veil's rule taken away. Its rule can be there and draw nothing.
     */
    const veil = async (where: Page) => {
      const box = await where.locator("canvas").boundingBox();
      if (box === null) throw new Error("no city");
      const clip = {
        x: box.x + box.width / 4,
        y: box.y + box.height / 4,
        width: box.width / 2,
        height: box.height / 2,
      };
      const shot = async () => (await where.screenshot({ clip })).toString("base64");
      const drawn = await shot();
      const sheet = await where.evaluateHandle(() => {
        const made = new CSSStyleSheet();
        made.replaceSync(":has(> canvas)::before { display: none !important; }");
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, made];
        return made;
      });
      const bare = await shot();
      await sheet.evaluate((made) => {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== made);
      });
      return where.evaluate(
        async (shots) => {
          const [one, two] = await Promise.all(
            shots.map(async (png) => {
              const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
              const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
              const pen = new OffscreenCanvas(image.width, image.height).getContext(
                "2d",
              ) as OffscreenCanvasRenderingContext2D;
              pen.drawImage(image, 0, 0);
              return pen.getImageData(0, 0, image.width, image.height).data;
            }),
          );
          let changed = 0;
          for (let at = 0; at < (one?.length ?? 0); at += 4) {
            const by = [0, 1, 2].reduce(
              (sum, c) => sum + Math.abs((one?.[at + c] ?? 0) - (two?.[at + c] ?? 0)),
              0,
            );
            if (by > 6) changed++;
          }
          return changed / ((one?.length ?? 4) / 4);
        },
        [drawn, bare],
      );
    };
    expect(await veil(page), "veiled while the engine is there").toBeLessThan(0.05);
    await stage.engine.stop();
    const sentence = page.locator("[data-trouble]");
    const said = /^Engine offline\. Last known (\d+)s ago\.$/;
    await expect(sentence).toHaveText(said, { timeout: 30_000 });
    // Only its first words are read aloud: the age counts on where no screen reader follows it.
    await expect.soft(sentence.getByRole("status")).toHaveText("Engine offline.");
    const age = async () => Number(said.exec((await sentence.textContent()) ?? "")?.[1]);
    const first = await age();
    await expect.poll(age).toBeGreaterThan(first);
    const offline = await veil(page);
    expect.soft(offline, "veiled while offline").toBeGreaterThan(0.5);
    // A recording is not what was last known: it says the engine is gone, and no more.
    await expect.soft(recording.locator("[data-trouble]")).toHaveText("Engine offline.");
    const past = await veil(recording);
    expect.soft(past, "veiled in a recording").toBeLessThan(0.05);
    console.log(
      `share of the city the veil changes: ${offline.toFixed(2)} live, ${past.toFixed(2)} recorded`,
    );
  } finally {
    await stage.stop();
  }
});

test("the last change is named by its call only where both carry one hook's ID", async ({
  browser,
}) => {
  const moment = loadMoment("everyday");
  const stage = await city(browser, "everyday");
  try {
    const { page } = await stage.open();
    const recent = page.getByTestId("recent-line");
    // Both requests are in: what comes now is the last change.
    await expect(page.locator("[data-request]")).toHaveCount(2, { timeout: 30_000 });
    // The first read again, under new IDs: its start and its activity marker. A marker like the
    // one before it is no change, so the second says another kind of work.
    const run = ingested(moment).filter((e) => e.atMs === 1_000);
    // Dated now: the held request is as young as the page, and these have to be younger.
    const again = (
      file: string,
      [started, marked]: readonly [string, string],
      activity: string,
      toolName: string,
    ) =>
      run.map((event) => {
        const marker = event.input.type === "activity.started";
        const path = `/synthetic/kite-fen/notes/${file}.md`;
        const input = {
          ...event.input,
          sourceEventId: `${marker ? marked : started}:${event.input.type}`,
          payload: marker
            ? { ...event.input.payload, activity }
            : { ...event.input.payload, toolCallId: file, toolName, filePaths: [path] },
        } as TimedEvent["input"];
        return { ...event, atMs: Date.now() - stage.epoch, input };
      });
    // One hook's start and another's marker: only the kind of work can be said.
    const apart = again("eelgrass", ["one", "other"], "researching", "Read");
    await ingest(stage.engine, apart, stage.epoch);
    await expect(recent).toContainText("Researching");
    await expect(recent).not.toContainText("eelgrass");
    const paired = again("samphire", ["both", "both"], "implementing", "Edit");
    await ingest(stage.engine, paired, stage.epoch);
    await expect(recent).toContainText("Editing samphire.md");
  } finally {
    await stage.stop();
  }
});

test("the smallest window cuts the sentence of the last change and keeps its age whole", async ({
  browser,
}) => {
  const stage = await city(browser, "everyday");
  try {
    const { page } = await stage.open({ viewport: { width: 480, height: 360 } });
    await expect(page.locator("[data-request]")).toHaveCount(2, { timeout: 30_000 });
    // The fixture's commit again, after both requests, with a subject too long for the line.
    const subject = "Add windward color samples for every kite of the autumn shelf";
    const commits = ingested(loadMoment("everyday")).filter((e) => e.input.type === "git.commit");
    const sha = "cc33000000000000000000000000000000000001";
    await ingest(
      stage.engine,
      commits.map((event) => {
        const input = {
          ...event.input,
          sourceEventId: `commit:${sha}`,
          payload: { ...event.input.payload, sha, subject },
        } as TimedEvent["input"];
        // Dated now, so that it is the last change.
        return { ...event, atMs: Date.now() - stage.epoch, input };
      }),
      stage.epoch,
    );
    await expect(page.getByTestId("recent-line")).toContainText(subject);
    const age = { selector: '[data-testid="recent-age"]', count: 1, text: /ago$/ };
    await expect.poll(() => missing(page, [age])).toBeNull();
    // Its span being whole says nothing of the letters: they have to fit it, and what clips it.
    const spilt = await page.getByTestId("recent-age").evaluate((span) => {
      const words = document.createRange();
      words.selectNodeContents(span);
      const text = words.getBoundingClientRect();
      const over: string[] = [];
      for (let box: Element | null = span; box; box = box.parentElement) {
        if (box === document.body) break;
        if (box !== span && getComputedStyle(box).overflowX === "visible") continue;
        const { left, right } = box.getBoundingClientRect();
        const by = Math.max(left - text.left, text.right - right);
        if (by > 0.5) over.push(`${box.tagName} by ${by.toFixed(1)} px`);
      }
      return over;
    });
    expect(spilt, "the age's letters are all inside").toEqual([]);
    const over = await page
      .getByTestId("recent-what")
      .first()
      .evaluate((what) => what.scrollWidth - what.clientWidth);
    expect(over, "the sentence is what is cut").toBeGreaterThan(0);
  } finally {
    await stage.stop();
  }
});

/** The six signs, and the words by which each of the two requests is known. */
const PLACES = ["Dispatch", "Workshop", "Test Lab", "Review", "Archives", "Security"];
const ASKED = ["pnpm test -- canopy", "Input unknown"];

test("what is written on the city and on a card that asks has AA contrast in every theme", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const stage = await city(browser, "everyday");
  try {
    const { page } = await stage.open();
    await expect(page.locator("[data-place-sign]:visible")).toHaveCount(6, { timeout: 30_000 });
    await expect(page.locator("[data-request]")).toHaveCount(2);
    // axe cannot judge the signs, the header on the city, or a card's words on its gradient.
    const texts = '[data-place-sign], [data-slot="header"] *, [data-request] *';
    const faint: string[] = [];
    let read: Awaited<ReturnType<typeof written>> = [];
    let closest = { times: Number.POSITIVE_INFINITY, text: "" };
    for (const { theme, dayNight } of LOOKS) {
      await wear(page, theme, dayNight);
      read = await written(page, texts);
      const missed = [
        ...PLACES.filter((place) => !read.some((t) => t.name === place)),
        ...ASKED.filter((words) => !read.some((t) => t.name.includes(words))),
      ];
      expect(missed, `not measured in ${theme} ${dayNight}`).toEqual([]);
      for (const { name, ratio, least } of read) {
        const text = `${theme} ${dayNight} | ${name}: ${ratio.toFixed(2)} of ${least}`;
        if (ratio < least) faint.push(text);
        if (ratio / least < closest.times) closest = { times: ratio / least, text };
      }
    }
    console.log(`texts read from the pixels in each look: ${read.length}`);
    console.log(`closest to its limit: ${closest.text}`);
    expect(read.length, "the six places, the header's words and the cards'").toBeGreaterThan(20);
    for (const line of faint) console.log(`fault: ${line}`);
    expect(faint).toEqual([]);
    // It does see a faint one: a sign in grey on a grey halo.
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`[data-place-sign="workshop"] { color: #8a8a8a !important;
        text-shadow: 0 0 3px #777, 0 0 3px #777, 0 0 6px #777, 0 0 6px #777 !important; }`);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    });
    const workshop = (await written(page, texts)).find((t) => t.name === "Workshop");
    expect(workshop?.ratio).toBeLessThan(4.5);
    // And request words faded to 60 percent: by their opacity alone they fall under 4.5 to 1.
    // (At 68 percent the dark ink on the amber still reads 4.8.)
    await page.evaluate((asked) => {
      for (const e of document.querySelectorAll<HTMLElement>("[data-request] [data-written]")) {
        if (asked.some((words) => e.textContent?.includes(words))) e.style.opacity = "0.6";
      }
    }, ASKED);
    const faded = (await written(page, "[data-request] *")).filter((t) => t.ratio < t.least);
    for (const words of ASKED) expect(faded.map((t) => t.name).join("\n")).toContain(words);
    await page.evaluate(() => {
      for (const e of document.querySelectorAll<HTMLElement>("[data-request] *"))
        e.style.opacity = "";
    });
    // And a gradient too dark for the card's dark ink, which axe never sees: it is taken away
    // before axe looks.
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`[data-request] { background-image:
        linear-gradient(#5c4a24, #5c4a24) !important; }`);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    });
    const unread = (await written(page, "[data-request] *")).filter((t) => t.ratio < t.least);
    expect(unread.map((t) => t.name).join("\n")).toMatch(/pnpm test -- canopy/);
  } finally {
    await stage.stop();
  }
});

/**
 * How the cards that ask are drawn now: each colour, ground, letter and strength in them, with
 * whatever lies over them. Two looks that give the same are one drawing to read.
 */
const drawnAs = (page: Page) =>
  page.locator("[data-request]").evaluateAll((cards) => {
    const ways = cards.flatMap((card) =>
      [card, ...card.querySelectorAll("*")].map((part) => {
        let over = "";
        for (let at: Element | null = part; at; at = at.parentElement) {
          const { opacity, filter } = getComputedStyle(at);
          if (opacity !== "1" || filter !== "none") over += `${opacity} ${filter};`;
        }
        const s = getComputedStyle(part);
        // The letters' own properties, as the `font` shorthand reads as empty here.
        return [
          s.color,
          s.webkitTextFillColor,
          s.webkitTextStroke,
          s.textShadow,
          s.mixBlendMode,
          s.backgroundColor,
          s.backgroundImage,
          s.fontStyle,
          s.fontWeight,
          s.fontSize,
          s.fontFamily,
          over,
        ].join("|");
      }),
    );
    return [...new Set(ways)].sort().join("\n");
  });

// The words of a card that asks, from the pixels, where the state changes the card or its words.
// The live everyday state is above.
const ELSEWHERE = ["History", "privacy", "offline"];

test("a card that asks has AA contrast in History, in privacy and offline", async ({ browser }) => {
  test.setTimeout(150_000);
  const faint: string[] = [];
  for (const state of STATES.filter((s) => ELSEWHERE.includes(s.name))) {
    const stage = await city(browser, state.moment);
    try {
      const view = await stage.open(state.look);
      await state.reach(view, stage);
      const { page } = view;
      const cards = page.locator("[data-request]:visible");
      await expect(cards).toHaveCount(state.requests, { timeout: 30_000 });
      // One look of each way the cards are drawn: a theme that changes them is read too.
      const drawn = new Map<string, (typeof LOOKS)[number]>();
      for (const look of LOOKS) {
        await wear(page, look.theme, look.dayNight);
        const way = await drawnAs(page);
        if (!drawn.has(way)) drawn.set(way, look);
      }
      const read = [...drawn.values()];
      console.log(
        `${state.name}: read in ${read.map((l) => `${l.theme} ${l.dayNight}`).join(", ")}`,
      );
      for (const { theme, dayNight } of read) {
        await wear(page, theme, dayNight);
        const texts = await written(page, "[data-request] *");
        const names = texts.map((t) => t.name);
        // Each card's sentence is among what was measured.
        for (const said of await cards.evaluateAll((all) =>
          all.map((c) => c.children[1]?.textContent?.trim().slice(0, 60) ?? ""),
        )) {
          expect(names, `not measured in ${state.name}, ${theme} ${dayNight}`).toContain(said);
        }
        for (const { name, ratio, least } of texts) {
          if (ratio < least) {
            faint.push(
              `${state.name} | ${theme} ${dayNight} | ${name}: ${ratio.toFixed(2)} of ${least}`,
            );
          }
        }
      }
      // It does see a faint one here: the card's gradient made too dark for its dark ink.
      await page.evaluate(() => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(`[data-request] { background-image:
          linear-gradient(#5c4a24, #5c4a24) !important; }`);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      });
      const unread = (await written(page, "[data-request] *")).filter((t) => t.ratio < t.least);
      expect(unread, `a dark card in ${state.name}`).not.toEqual([]);
    } finally {
      await stage.stop();
    }
  }
  for (const line of faint) console.log(`fault: ${line}`);
  expect(faint).toEqual([]);
});

test("in four themes, day and night, every state shows its requests clear and readable", async ({
  browser,
}) => {
  test.setTimeout(400_000);
  const began = Date.now();
  const cities = new Map<string, Promise<City>>();
  const cityOf = (state: State) => {
    const key = state.alone ? state.name : String(state.moment);
    const stage = cities.get(key) ?? city(browser, state.moment);
    cities.set(key, stage);
    return stage;
  };
  const found: string[] = [];
  const unjudged: string[] = [];
  try {
    await sideBySide(STATES, 3, async (state) => {
      const stage = await cityOf(state);
      const view = await stage.open(state.look);
      await state.reach(view, stage).catch((cause: unknown) => {
        throw new Error(`the state ${state.name} was not reached`, { cause });
      });
      // Those who ask may still step to where they are seen.
      await view.page.waitForTimeout(4_000);
      let most = 0;
      for (const { theme, dayNight } of LOOKS) {
        await wear(view.page, theme, dayNight);
        const where = `${state.name} | ${theme} ${dayNight}`;
        const faults = await measure(view.page, state.requests);
        found.push(...told(where, faults));
        most = Math.max(most, faults.unjudged);
      }
      unjudged.push(`${state.name}: ${most}`);
      for (const error of view.errors) found.push(`${state.name} | page error | ${error}`);
      await view.close();
    });
  } finally {
    // One that failed to start has stopped itself; each of the others is stopped whatever it does.
    await Promise.allSettled([...cities.values()].map(async (stage) => (await stage).stop()));
  }
  console.log(`states measured in ${Math.round((Date.now() - began) / 1000)} s`);
  console.log(`elements axe could not judge, most in one look: ${unjudged.join(", ")}`);
  for (const line of found) console.log(`fault: ${line}`);
  expect(found).toEqual([]);
});
