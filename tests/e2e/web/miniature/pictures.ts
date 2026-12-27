// M11.20, part 2: the pictures, from the built client, of the fixture's moments played as they
// happen, with the engine's and the page's clocks moved to the fixture's (15 January 2026, from
// 12:00:00 UTC). Not a test. Run it with the CI node and browsers, from the repository root:
//   node tests/e2e/web/miniature/pictures.ts <folder of the study's pictures> [names ...]
// It writes to /var/tmp/m1120-shots, never into the repository.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadMoment, type MomentName } from "../../../../fixtures/moments/index.ts";
import { PROJECTS } from "../../../../fixtures/moments/sources.ts";
import { type Browser, chromium } from "../playwright.ts";
import { shiftClock } from "./clock.ts";
import { sessionOf, startEngine, started } from "./engine.ts";
import { card, SESSION } from "./everyday.ts";
import { LOOKS, wear } from "./measure.ts";
import { type CityPage, type Look, openCity } from "./page.ts";
import { type Beat, hold, ingest, ingested, play, register, watch } from "./replay.ts";

const OUT = "/var/tmp/m1120-shots";
const DESKTOP = { width: 1440, height: 900 };
const [, lantern] = PROJECTS;
/** A screen's text is redrawn once a second: just past the mark it says the mark. */
const AFTER_MS = 300;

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
    /** Sends the moment's events at their times, up to `until`, and holds its request. */
    const run = async (until = Number.POSITIVE_INFINITY) => {
      let late = 0;
      const bridge = moment === null ? undefined : played.sources.find((s) => s.kind === "bridge");
      if (bridge) onStop(await watch(engine, session));
      const later = events.filter((e) => e.atMs >= 0 && e.atMs <= until);
      const beats: Beat[] = [...new Set(later.map((e) => e.atMs))].map((atMs) => ({
        atMs,
        run: () =>
          ingest(
            engine,
            later.filter((e) => e.atMs === atMs),
            epoch,
          ),
      }));
      if (bridge) {
        beats.push({
          atMs: bridge.atMs,
          run: async () => onStop(hold(engine, played).abort),
        });
      }
      await play(beats, real(0), (_, by) => {
        late = Math.max(late, by);
      });
      return late;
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
  mkdirSync(join(OUT, "sheets"), { recursive: true });
  const browser = await chromium.launch({
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const errors: string[] = [];
  type Scene = Awaited<ReturnType<typeof scene>>;
  const snap = async (
    s: Scene,
    view: CityPage,
    name: string,
    moment: string,
    theme = "cyberpunk",
    dayNight = "day",
  ) => {
    const second = Math.round(s.now() / 100) / 10;
    await view.page.screenshot({ path: join(OUT, `${name}.png`) });
    const { width, height } = view.page.viewportSize() as { width: number; height: number };
    frames.push({ name, moment, width, height, theme, dayNight, second });
    console.log(`${name}: ${width} x ${height}, ${theme} ${dayNight}, at ${second} s`);
    for (const error of view.errors) errors.push(`${name}: ${error}`);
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
        const sent = s.run(30_000);
        await s.at(2_000);
        await snap(s, day, "walk-1", "Everyday");
        await s.at(19_000);
        await snap(s, day, "walk-2", "Everyday");
        await s.at(25_000 + AFTER_MS);
        await snap(s, day, "one-request", "Everyday");
        await s.at(29_500);
        await snap(s, day, "walk-3", "Everyday");
        console.log(`beats sent late by at most ${await sent} ms`);
        for (const { theme, dayNight } of LOOKS) {
          await wear(day.page, theme, dayNight);
          await day.page.waitForTimeout(500);
          await snap(s, day, `theme-${theme}-${dayNight}`, "Everyday", theme, dayNight);
        }
        await wear(day.page, "cyberpunk", "day");
        await s.engine.stop();
        await day.page.getByText("Engine offline").first().waitFor({ timeout: 30_000 });
        await snap(s, day, "offline", "Everyday, the engine stopped");
      }),
    selected: () =>
      playing("everyday", async (s) => {
        const view = await s.open();
        const sent = s.run();
        await s.at(27_000);
        await view.page.locator(card(SESSION.walker)).click();
        await view.page.getByTestId("action-card-input").waitFor();
        await s.at(30_000 + AFTER_MS);
        await snap(s, view, "selected", "Everyday, the 11:52 request opened by click");
        await sent;
      }),
    ...Object.fromEntries(
      (
        [
          ["everyday", "everyday", {}, "Everyday"],
          ["night", "everyday", { dayNight: "night" }, "Everyday"],
          ["monitor", "everyday", { viewport: { width: 2560, height: 1440 } }, "Everyday"],
          ["phone", "everyday", { viewport: { width: 390, height: 844 } }, "Everyday"],
          ["compact", "everyday", { viewport: { width: 480, height: 360 } }, "Everyday"],
          ["quiet", "quiet", {}, "Quiet"],
          ["busy", "busy", {}, "Busy"],
          ["empty", null, {}, "no events"],
          [
            "partial",
            "everyday",
            {
              before: (context) =>
                context.route(`**/v1/projects/${lantern.id}/snapshot**`, () => {}),
            },
            "Everyday, Lantern Shoal never read",
          ],
        ] as [string, MomentName | null, Look, string][]
      ).map(([name, moment, look, said]) => [
        name,
        () =>
          playing(moment, async (s) => {
            const view = await s.open(look);
            const sent = s.run();
            await s.at(30_000 + AFTER_MS);
            await snap(s, view, name, said, "cyberpunk", look.dayNight);
            await sent;
          }),
      ]),
    ),
  };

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
}

const [study, ...only] = process.argv.slice(2);
if (study === undefined) throw new Error("say where the study's pictures are");
await main(resolve(study), only);
