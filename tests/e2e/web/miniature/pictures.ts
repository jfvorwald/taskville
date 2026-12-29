// M11.20, part 2: the pictures, from the built client, of the fixture's moments played as they
// happen, with the engine's and the page's clocks moved to the fixture's (15 January 2026, from
// 12:00:00 UTC). Not a test. Run it with the CI node and browsers, from the repository root:
//   node tests/e2e/web/miniature/pictures.ts <folder of the study's pictures> [names ...]
// It writes into a new folder of the run's own under TMPDIR, which only its user can read, and
// prints its path: never into the repository. A picture that misses its moment is not saved, and
// the run then ends with an error.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadMoment, type MomentName } from "../../../../fixtures/moments/index.ts";
import { PROJECTS } from "../../../../fixtures/moments/sources.ts";
import { type Browser, chromium } from "../playwright.ts";
import { shiftClock } from "./clock.ts";
import { sessionOf, startEngine, started } from "./engine.ts";
import { card, SESSION } from "./everyday.ts";
import { LOOKS, wear } from "./measure.ts";
import { type CityPage, type Look, openCity } from "./page.ts";
import { type Beat, hold, ingest, ingested, play, register, watch } from "./replay.ts";
import { type Due, missing, type Need, take, within } from "./take.ts";

const DESKTOP = { width: 1440, height: 900 };
const [, lantern] = PROJECTS;

// What each picture must show, and when. A screen's text is redrawn once a second: just past a
// mark it says the mark. Nothing changes between the commit at 00:29 and 00:35.
const WALKER = card(SESSION.walker);
const asked = (count: number): Need => ({ selector: "[data-request]", count });
const committed: Need = { selector: '[data-testid="recent-line"]', text: /windward color samples/ };
const people = (count: number): Need => ({ selector: '[data-testid="agent-label"]', count });
const SCORE: Due = { from: 30.3, late: 31.8, until: 35 };
/** After the events have stopped the screen keeps, so there is time; but not for ever. */
const HELD: Due = { from: 30.3, late: 150, until: 180 };
/** One window of Everyday, the events stopped at 00:30, then one thing opened by hand. */
const OPENED: Record<
  string,
  { said: string; open: (page: CityPage["page"]) => Promise<unknown>; needs: Need[] }
> = {
  history: {
    said: "History, at a recorded request",
    open: async (page) => {
      await page.getByRole("button", { name: "History", exact: true }).click();
      await page.locator('button[data-marker][aria-label^="Needs you"]').click();
    },
    needs: [
      { selector: "#history-time", count: 1 },
      { selector: "body", text: /HISTORY · .*12:00:24/ },
      { selector: "button", text: /Back to live · 2 need you/ },
      asked(1),
    ],
  },
  settings: {
    said: "Settings open",
    open: (page) => page.locator("[data-settings-toggle]").click(),
    needs: [{ selector: "#settings-panel-body", count: 1, text: /Hide code in the city/ }],
  },
  panel: {
    said: "the panel of a working agent",
    open: (page) => page.locator(card(SESSION.layer)).click(),
    needs: [{ selector: '[data-testid="agent-panel"]', count: 1, text: /Running Edit/ }],
  },
  agents: {
    said: "the list of agents",
    open: (page) => page.keyboard.press("l"),
    needs: [{ selector: '[data-testid="agent-list"] [data-agent-id]', count: 6 }],
  },
};
const WALK: Record<string, { due: Due; needs: Need[] }> = {
  "walk-1": {
    due: { from: 2, late: 3, until: 12 },
    needs: [{ selector: WALKER, text: /Toward Archives · Reading canopy-index\.md/ }, asked(0)],
  },
  "walk-2": {
    due: { from: 19, late: 19.7, until: 23 },
    needs: [
      { selector: WALKER, text: /Reading canopy-index\.md/, none: /toward|on the way/i },
      asked(0),
    ],
  },
  "one-request": {
    due: { from: 25.3, late: 25.8, until: 28 },
    needs: [asked(1), { selector: WALKER, text: /pnpm test -- canopy/ }],
  },
  "walk-3": { due: { ...SCORE, from: 29.5, late: 30.2 }, needs: [asked(2), committed] },
};
/** An engine and its pages whose clocks read the fixture's, 20 s before the moment opens. */
async function scene(browser: Browser, moment: MomentName | null) {
  const played = loadMoment(moment ?? "quiet");
  const epoch = Date.parse(played.startsAt);
  const shift = Math.round(epoch - 20_000 - Date.now());
  /** This machine's time at which the fixture's clock reads `atMs` after the opening. */
  const real = (atMs: number) => epoch + atMs - shift;
  return started(async (onStop) => {
    const engine = await startEngine("miniature", shift);
    onStop(engine.stop);
    await register(engine, played.projects);
    const events = moment === null ? [] : ingested(played);
    await ingest(
      engine,
      events.filter((e) => e.atMs < 0),
      epoch,
    );
    const session = await sessionOf(engine);
    const open = async (look: Look = {}) => {
      const page = await openCity(browser, engine, {
        viewport: DESKTOP,
        dayNight: "day",
        ...look,
        session,
        before: async (context) => {
          await context.addInitScript(shiftClock, shift);
          await look.before?.(context);
        },
      });
      onStop(() => page.close().catch(() => {}));
      return page;
    };
    const at = (atMs: number) =>
      new Promise((done) => setTimeout(done, Math.max(0, real(atMs) - Date.now())));
    /**
     * Sends the moment's events at their times, up to `until`, and holds its request. Each waits
     * for `before` too: a picture is not overtaken by what happens after its moment, and the
     * events keep their recorded times however late they are sent.
     */
    const replay = async (
      until = Number.POSITIVE_INFINITY,
      before: (atMs: number) => Promise<unknown> = async () => {},
    ) => {
      let late = 0;
      const bridge = moment === null ? undefined : played.sources.find((s) => s.kind === "bridge");
      if (bridge) onStop(await watch(engine, session));
      const later = events.filter((e) => e.atMs >= 0 && e.atMs <= until);
      const beats: Beat[] = [...new Set(later.map((e) => e.atMs))].map((atMs) => ({
        atMs,
        run: async () => {
          await before(atMs);
          await ingest(
            engine,
            later.filter((e) => e.atMs === atMs),
            epoch,
          );
        },
      }));
      if (bridge) {
        beats.push({
          atMs: bridge.atMs,
          run: async () => {
            await before(bridge.atMs);
            onStop(hold(engine, played).abort);
          },
        });
      }
      await play(beats, real(0), (_, by) => {
        late = Math.max(late, by);
      });
      return late;
    };
    /** Read when the pictures are done: a failure before that must not end the process here. */
    const run = (...how: Parameters<typeof replay>) => {
      const sent = replay(...how);
      sent.catch(() => {});
      return sent;
    };
    return {
      engine,
      open,
      at,
      run,
      now: () => Date.now() + shift - epoch,
    };
  });
}

interface Frame {
  name: string;
  moment: string;
  width: number;
  height: number;
  theme: string;
  dayNight: string;
  /** Where the fixture's clock stood as the picture was begun, in seconds from the opening. */
  second: number;
}

const frames: Frame[] = [];

async function main(study: string, only: string[]) {
  const checkout = realpathSync(fileURLToPath(new URL("../../../..", import.meta.url)));
  if (within(checkout, realpathSync(tmpdir()))) {
    throw new Error(`TMPDIR is inside the checkout: ${tmpdir()}`);
  }
  const errors: string[] = [];
  const refused: string[] = [];
  type Scene = Awaited<ReturnType<typeof scene>>;
  const snap = async (
    s: Scene,
    view: CityPage,
    name: string,
    moment: string,
    due: Due,
    needs: readonly Need[],
    theme = "cyberpunk",
    dayNight = "day",
  ) => {
    let second = 0;
    try {
      const picture = await take(
        () => {
          second = Math.round(s.now() / 100) / 10;
          return view.page.screenshot();
        },
        () => missing(view.page, needs),
        () => s.now() / 1000,
        due,
      );
      writeFileSync(join(OUT, `${name}.png`), picture);
    } catch (error) {
      refused.push(`${name}: ${(error as Error).message}`);
      console.log(`refused ${refused.at(-1)}`);
      return;
    } finally {
      // Read once the attempt is over, kept or refused.
      for (const error of view.errors) errors.push(`${name}: ${error}`);
    }
    const { width, height } = view.page.viewportSize() as { width: number; height: number };
    frames.push({ name, moment, width, height, theme, dayNight, second });
    console.log(`${name}: ${width} x ${height}, ${theme} ${dayNight}, at ${second} s`);
  };
  /** One replay, with its engine and pages stopped whatever happens. */
  const playing = async (moment: MomentName | null, work: (s: Scene) => Promise<void>) => {
    const s = await scene(browser, moment);
    try {
      await work(s);
    } finally {
      await s.stop();
    }
  };
  const wanted = (name: string) => only.length === 0 || only.includes(name);

  const replays: Record<string, () => Promise<void>> = {
    // The walk on one page, then what hangs on its last moment: the themes and offline.
    walk: () =>
      playing("everyday", async (s) => {
        const day = await s.open();
        const pictures = Object.entries(WALK).map(([name, picture]) => {
          let done = () => {};
          const taken = new Promise<void>((resolve) => {
            done = resolve;
          });
          return { name, ...picture, taken, done };
        });
        const sent = s.run(30_000, (atMs) =>
          Promise.all(pictures.filter((p) => atMs > p.due.from * 1000).map((p) => p.taken)),
        );
        for (const { name, due, needs, done } of pictures) {
          await snap(s, day, name, "Everyday", due, needs);
          done();
        }
        console.log(`beats sent late by at most ${await sent} ms`);
        for (const { theme, dayNight } of LOOKS) {
          await wear(day.page, theme, dayNight);
          const worn = `:root[data-theme="${theme}"][data-mode="${dayNight}"]`;
          await snap(
            s,
            day,
            `theme-${theme}-${dayNight}`,
            "Everyday",
            HELD,
            [{ selector: worn, count: 1 }, asked(2)],
            theme,
            dayNight,
          );
        }
        await wear(day.page, "cyberpunk", "day");
        await s.engine.stop();
        const offline: Need[] = [{ selector: "body", text: /Engine offline/ }, asked(2)];
        await snap(s, day, "offline", "Everyday, the engine stopped", HELD, offline);
      }),
    ...Object.fromEntries(
      Object.entries(OPENED).map(([name, { said, open, needs }]) => [
        name,
        () =>
          playing("everyday", async (s) => {
            const view = await s.open();
            await s.run(30_000);
            await s.at(30_000);
            await open(view.page);
            await snap(s, view, name, `Everyday, ${said}`, HELD, needs);
          }),
      ]),
    ),
    selected: () =>
      playing("everyday", async (s) => {
        const view = await s.open();
        const sent = s.run();
        await s.at(27_000);
        await view.page.locator(card(SESSION.walker)).click();
        await snap(s, view, "selected", "Everyday, the 11:52 request opened by click", SCORE, [
          { selector: '[data-testid="action-card-input"]', count: 1 },
          asked(2),
        ]);
        await sent;
      }),
    ...Object.fromEntries(
      (
        [
          ["everyday", "everyday", {}, "Everyday", [asked(2), committed, people(6)]],
          [
            "night",
            "everyday",
            { dayNight: "night" },
            "Everyday",
            [{ selector: ':root[data-mode="night"]', count: 1 }, asked(2), committed, people(6)],
          ],
          [
            "monitor",
            "everyday",
            { viewport: { width: 2560, height: 1440 } },
            "Everyday",
            [asked(2), committed, people(6)],
          ],
          [
            "phone",
            "everyday",
            { viewport: { width: 390, height: 844 } },
            "Everyday",
            [asked(2), committed],
          ],
          [
            "compact",
            "everyday",
            { viewport: { width: 480, height: 360 } },
            "Everyday",
            [asked(2), committed],
          ],
          [
            "quiet",
            "quiet",
            {},
            "Quiet",
            [asked(0), { selector: '[data-testid="agent-label"]', text: /Waiting/ }],
          ],
          ["busy", "busy", {}, "Busy", [asked(3), committed]],
          [
            "empty",
            null,
            {},
            "no events",
            [people(0), { selector: "button", text: /^Agents ?0$/ }],
          ],
          [
            "partial",
            "everyday",
            {
              before: (context) =>
                context.route(`**/v1/projects/${lantern.id}/snapshot**`, () => {}),
            },
            "Everyday, Lantern Shoal never read",
            [asked(1), committed, { selector: "body", text: /So far:/ }],
          ],
        ] as [string, MomentName | null, Look, string, Need[]][]
      ).map(([name, moment, look, said, needs]) => [
        name,
        () =>
          playing(moment, async (s) => {
            const view = await s.open(look);
            const sent = s.run();
            await snap(s, view, name, said, SCORE, needs, "cyberpunk", look.dayNight);
            await sent;
          }),
      ]),
    ),
  };

  // A name no replay has is a picture nobody takes: said before anything is started.
  const unknown = only.filter((name) => !Object.hasOwn(replays, name));
  if (unknown.length > 0) {
    throw new Error(
      `no such picture: ${unknown.join(", ")}; the replays are ${Object.keys(replays).join(", ")}`,
    );
  }
  // New and the user's alone: nothing in it can have been laid there by another.
  const OUT = mkdtempSync(join(tmpdir(), "taskville-shots-"));
  console.log(`pictures into ${OUT}`);
  mkdirSync(join(OUT, "sheets"));
  const browser = await chromium.launch({
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    for (const [name, replay] of Object.entries(replays)) if (wanted(name)) await replay();

    const data = (path: string) => `data:image/png;base64,${readFileSync(path).toString("base64")}`;
    const context = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1 });
    const page = await context.newPage();
    // As the study blurred its own.
    if (frames.some((f) => f.name === "everyday")) {
      await page.setContent(
        `<style>body{margin:0;overflow:hidden}img{filter:blur(14px)}</style>` +
          `<img src="${data(join(OUT, "everyday.png"))}">`,
      );
      await page.evaluate(() => document.images[0]?.decode());
      await page.screenshot({ path: join(OUT, "blur.png") });
      const scored = frames.find((f) => f.name === "everyday") as Frame;
      frames.push({ ...scored, name: "blur", moment: "everyday.png blurred by 14 px" });
    }
    // The study's picture on the left, ours on the right, each at its own size.
    for (const { name, width, height } of frames) {
      const theirs = join(study, `${name}.png`);
      if (!existsSync(theirs)) continue;
      await page.setViewportSize({ width: width * 2 + 8, height });
      await page.setContent(
        `<style>body{margin:0;background:#f0f;display:flex;gap:8px}img{display:block}</style>` +
          `<img src="${data(theirs)}"><img src="${data(join(OUT, `${name}.png`))}">`,
      );
      await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
      await page.screenshot({ path: join(OUT, "sheets", `${name}.png`) });
    }
    await context.close();
  } finally {
    await browser.close();
  }
  if (only.length === 0) writeFileSync(join(OUT, "frames.json"), JSON.stringify(frames, null, 2));
  for (const error of errors) console.log(`page error: ${error}`);
  console.log(`${frames.length} pictures in ${OUT}`);
  if (refused.length > 0) {
    console.log(`refused:\n${refused.join("\n")}`);
    process.exitCode = 1;
  }
}

const [study, ...only] = process.argv.slice(2);
if (study === undefined) throw new Error("say where the study's pictures are");
await main(resolve(study), only);
