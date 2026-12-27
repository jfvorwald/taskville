import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Engine, postHook, readRecording, startEngine, TEAM_FIXTURE } from "./harness.ts";
import { expect, type Page, test } from "./playwright.ts";

// M5.04 (#63) clip: the recorded in-process team (fixtures/claude-code/team/in-process.jsonl) is
// replayed untouched through the telemetry route with video on, and a paper envelope must appear
// for a teammate message. No model, no live `claude`, nothing under ~/.claude.
//
// The envelope is a 3D object with no DOM of its own, so the spec finds it the way a user does:
// it sweeps the pointer over the canvas and waits for the hover tooltip ("who to whom"). The sweep
// runs inside the page as synthetic pointermoves on the canvas. The envelope is only in flight for
// about two seconds, so the page's clock stands still while the pointer sweeps: how long a sweep
// takes on a busy machine does not matter (#614).

const OUT = process.env.ENVELOPES_OUT ?? join(import.meta.dirname, "test-results", "envelopes");
const FIRST_MESSAGE_SEQ = 40; // pip's SendMessage to bo; the crew mapper emits team.message on its PostToolUse
const STEP_PX = 6;

let engine: Engine;

/** Stops the page's clock a little ahead of now; further ahead where the page was too slow. */
async function pauseClock(page: Page) {
  for (let ahead = 1_000; ; ahead *= 2) {
    try {
      return await page.clock.pauseAt((await page.evaluate(() => Date.now())) + ahead);
    } catch (error) {
      if (ahead > 8_000) throw error;
    }
  }
}

test.afterAll(async () => {
  test.setTimeout(30_000);
  await engine?.stop();
});

test("a teammate message flies as an envelope that says who wrote to whom", async ({ browser }) => {
  mkdirSync(OUT, { recursive: true });
  engine = await startEngine();
  const context = await browser.newContext({
    baseURL: engine.url,
    // Desktop size: under it the city is short, and the envelope too small to sweep for.
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir: OUT, size: { width: 800, height: 512 } },
  });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(`/#pair=${engine.pairingCode}`);
  await expect(page.getByTestId("scene-root")).toBeVisible({ timeout: 20_000 });

  const recording = readRecording(TEAM_FIXTURE);
  for (const h of recording.filter((r) => r.seq < FIRST_MESSAGE_SEQ)) await postHook(engine, h);
  // The list is a drawer that "Agents" opens.
  await page.getByRole("button", { name: /^Agents \d+/ }).click();
  await expect(
    page.getByTestId("agent-list").locator('[data-agent-id$=":apip-5cb5e9bb3f2f1097"]'),
  ).toBeVisible({
    timeout: 15_000,
  });
  // Let the bots settle at their places so the envelope has anchors to fly between.
  await page.waitForTimeout(2_500);

  const sweep = () =>
    page.evaluate((step) => {
      const canvas = document.querySelector("canvas");
      if (canvas === null) return null;
      const rect = canvas.getBoundingClientRect();
      for (let y = rect.top + 2; y < rect.bottom; y += step) {
        for (let x = rect.left + 2; x < rect.right; x += step) {
          canvas.dispatchEvent(
            new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }),
          );
          const tip = document.querySelector('[role="tooltip"]');
          if (tip?.textContent) return tip.textContent;
        }
      }
      return null;
    }, STEP_PX);

  const sent = recording.find((r) => r.seq === FIRST_MESSAGE_SEQ);
  if (sent === undefined) throw new Error("recording has no seq 40");
  await pauseClock(page);
  await postHook(engine, sent);
  let label: string | null = null;
  const until = Date.now() + 60_000;
  while (label === null && Date.now() < until) {
    await page.clock.runFor(150);
    label = await sweep();
  }
  expect(label, "an envelope tooltip appears for the message").toMatch(/\bto\b/);
  console.log(`envelope tooltip: ${label}`);

  await page.clock.resume();
  await page.waitForTimeout(2_500); // let the clip show the envelope land
  const video = page.video();
  await context.close();
  await video?.saveAs(join(OUT, "envelopes-e2e.webm"));
});
