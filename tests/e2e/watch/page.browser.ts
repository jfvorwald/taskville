// M12.07: the built watch page (#688) in a real browser, through the front and under its content
// security policy. `pnpm rehearse:watch --browser --page <folder> [--pictures <folder>]`; it needs
// Playwright's Chromium and about two minutes, so it is no part of `--check`.
//
// One page is opened and lived through: a rig falls silent, the relay restarts, the sign-in ends.
// The tests run in the order written and each takes the page as the one before left it.

import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFront } from "./front.ts";
import { type Browser, launchChromium, type Page } from "./lib/browser.ts";
import { playMinute } from "./lib/play.ts";
import { until } from "./lib/proc.ts";
import { RIG, SIM_A, SIM_B, type Stage, stage } from "./lib/stage.ts";
import { APPROVED } from "./lib/world.ts";

const FOLDER = process.env.REHEARSAL_PAGE as string;
const PICTURES = process.env.REHEARSAL_PICTURES;
/** The moment of the approved picture, and how long after the silence its playing starts. */
const AT_MS = 30_000;
const PLAY_AFTER_MS = 27_000;

/** Notes what the policy blocks. A string: it runs in the page, before the page's own scripts. */
const WATCH_POLICY = `
  window.blocked = [];
  document.addEventListener("securitypolicyviolation", (e) =>
    window.blocked.push(e.effectiveDirective + " " + e.blockedURI));
`;
/** Night, whatever the clock says, as the approved picture has it. */
const NIGHT = `localStorage.setItem("taskville.watch.settings", JSON.stringify({
  "taskville.overlay.settings-panel.dayNight": JSON.stringify("night") }));`;

let s: Stage;
let browser: Browser;
let page: Page;
let front = "";
/** When the viewer's sign-in ends, in seconds since 1970; an hour from now where not set. */
let signInEnds: number | undefined;
let silence = () => {};
const errors: string[] = [];
const asked: string[] = [];

async function open(viewport: { width: number; height: number }): Promise<Page> {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(WATCH_POLICY);
  await context.addInitScript(NIGHT);
  return context.newPage();
}

beforeAll(async () => {
  s = await stage({
    names: APPROVED,
    dated: true,
    through: async (relay, signing) => {
      const started = await startFront({
        relayPort: () => relay.port,
        signIn: () => signing.token(signInEnds === undefined ? {} : { exp: signInEnds }),
        page: FOLDER,
      });
      front = started.url;
      return started;
    },
  });
  browser = await launchChromium(s.dir);
  s.stack.add(() => browser.close());
  const others = await s.others(() => front);
  silence = () => others.b.silence();
  await s.on();
  page = await open({ width: 1440, height: 900 });
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("request", (request) => asked.push(request.url()));
  await page.goto(`${front}/`);
}, 120_000);

afterAll(async () => {
  await s?.close();
});

/** What can be read on the page: not what is only in its markup. */
// biome-ignore lint/performance/useDomNodeTextContent: what is shown is what is asked
const body = (of: Page = page) => of.locator("body").innerText();
/** The header's rigs as they are told, whether or not there is room to show all of it. */
const rigs = () =>
  page
    .locator('[data-testid="watch-rigs"] li')
    .evaluateAll((items) => items.map((item) => item.textContent ?? ""));
const shows = (what: string, check: () => Promise<boolean>, timeoutMs = 45_000) =>
  until(`the page: ${what}`, check, timeoutMs, 200);
const taken = async (of: Page, name: string) => {
  if (PICTURES === undefined) return;
  mkdirSync(PICTURES, { recursive: true });
  await of.screenshot({ path: join(PICTURES, name) });
};

describe("the watch page through the front", () => {
  it("shows all three rigs while all three send", async () => {
    await shows("three rigs online", async () => {
      const told = await rigs();
      return told.length === 3 && told.every((rig) => rig.includes("online"));
    });
  });

  it("says that Copper Snipe is offline and when it was last heard", async () => {
    silence();
    // Paper Tern plays the minute up to the approved picture's moment meanwhile, started so late
    // that the moment comes about when the silent rig's figures have left.
    const playing = sleep(PLAY_AFTER_MS).then(() => playMinute(s, "", { upTo: AT_MS }));
    await shows(
      `${SIM_B} offline`,
      async () => (await rigs()).some((rig) => rig.startsWith(`${SIM_B} · offline`)),
      75_000,
    );
    await playing;
    const told = await rigs();
    expect(told.find((rig) => rig.startsWith(SIM_B))).toMatch(/offline, last heard \d\d:\d\d$/);
  }, 120_000);

  it("stands with two rigs online and who needs somebody", async () => {
    // The silent rig's figures walk out; who is left is the approved picture's seven.
    await shows("seven agents", async () => {
      const text = await body();
      return !/^Snipe$/m.test(text) && /Agents\s+7\b/.test(text);
    });
    await shows("two who need somebody", async () => /\b2\s*need you/.test(await body()));
    const told = await rigs();
    expect(told.map((rig) => rig.split(",")[0])).toEqual([
      `${RIG} · online`,
      `${SIM_A} · online`,
      `${SIM_B} · offline`,
    ]);
    const text = await body();
    for (const word of ["Needs you", APPROVED.session, ...APPROVED.projects, "Watch only"]) {
      expect(text).toContain(word);
    }
    // The figures have walked to where they are going.
    await sleep(3_000);
    await taken(page, "desk-night.png");
    const phone = await open({ width: 390, height: 844 });
    await phone.goto(`${front}/`);
    await shows("the phone's page", async () => /need you|Needs you/.test(await body(phone)));
    await sleep(3_000);
    await taken(phone, "phone.png");
    await phone.context().close();
  }, 120_000);

  it("has had nothing blocked by the policy", async () => {
    expect([...new Set(await page.evaluate<string[]>("window.blocked"))]).toEqual([]);
  });

  it("has had no error in the console", () => {
    expect(errors).toEqual([]);
  });

  it("has asked for files of its own and the view alone", () => {
    const paths = asked
      // What is written into the page itself is asked of nobody.
      .filter((url) => !url.startsWith("data:") && !url.startsWith("blob:"))
      .map((url) => {
        expect(new URL(url).origin).toBe(front);
        return new URL(url).pathname;
      });
    expect(paths).toContain("/v1/view");
    const others = paths.filter((path) => {
      if (path === "/" || path === "/v1/view") return false;
      const file = join(FOLDER, path);
      return !(existsSync(file) && statSync(file).isFile());
    });
    expect(others).toEqual([]);
  });

  it("is back by itself after the relay restarts", async () => {
    errors.length = 0;
    await s.relay.stop();
    await shows("no connection", async () => (await body()).includes("No connection since"));
    // Without a connection a rig that was on is not said to be on still; a silent one stays so.
    expect((await rigs()).map((rig) => rig.split(",")[0])).toEqual([
      RIG,
      SIM_A,
      `${SIM_B} · offline`,
    ]);
    await s.relay.start();
    await shows("the rigs again", async () => {
      const text = await body();
      const told = await rigs();
      return (
        !text.includes("No connection") && told.filter((r) => r.includes("online")).length === 2
      );
    });
    // The browser notes each answer that was none, and nothing else.
    for (const error of errors) expect(error).toMatch(/^Failed to load resource/);
  }, 120_000);

  it("shows nobody once the sign-in ends", async () => {
    errors.length = 0;
    await s.relay.stop();
    await shows("no connection", async () => (await body()).includes("No connection since"));
    // A sign-in with some seconds left, for the page to come back with.
    signInEnds = Math.floor(Date.now() / 1000) + 45;
    await s.relay.start();
    // Somebody who was not there before the restart: what shows him came from the new relay.
    await s.engine.hook("claude-code", {
      session_id: "late-comer",
      cwd: s.show.projects[0]?.root,
      hook_event_name: "SessionStart",
      source: "startup",
    });
    await shows("eight agents", async () => /Agents\s+8\b/.test(await body()));
    expect(await rigs()).toHaveLength(3);
    expect(Date.now() / 1000).toBeLessThan(signInEnds);
    await shows(
      "the sign-in ended",
      async () => (await body()).includes("Your sign-in has ended."),
      75_000,
    );
    // The relay ended the view when the sign-in's time was over, and not before.
    expect(Date.now() / 1000).toBeGreaterThanOrEqual(signInEnds);
    expect(await rigs()).toEqual([]);
    await shows("nobody left", async () => /Agents\s+0\b/.test(await body()));
    const text = await body();
    for (const word of [RIG, SIM_A, SIM_B, ...APPROVED.projects, APPROVED.session, "Needs you"]) {
      expect(text).not.toContain(word);
    }
    // Nor in what only a screen reader is told, which is in the markup and not to be seen.
    const markup = await page
      .locator("body")
      .evaluateAll((items) => items.map((item) => item.textContent ?? "").join(""));
    for (const word of [RIG, SIM_A, SIM_B, ...APPROVED.projects, APPROVED.session, "waiting"]) {
      expect(markup).not.toContain(word);
    }
    expect(text).toMatch(/\b0 need you/);
    expect(text).toContain("Sign in again");
    for (const error of errors) expect(error).toMatch(/^Failed to load resource/);
    await taken(page, "signed-out.png");
  }, 150_000);
});
