// Run in a Taskville checkout with Chromium available. No server or connection to the engine.
import { chromium } from "../../../../apps/web/node_modules/playwright/index.mjs";
import { strict as assert } from "node:assert";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
const here = dirname(fileURLToPath(import.meta.url)),
  out = resolve(here, "shots");
const index = resolve(here, "index.html");
const pass = process.argv[2] || "form";
mkdirSync(out, { recursive: true });
const steps = [
  "stand",
  "ask",
  "three",
  "read",
  "walk-1",
  "walk-2",
  "walk-3",
  "night",
  "town",
  "town-courier",
  "town-pip",
  "phone",
  "phone-ask",
  "phone-three",
  "phone-helper",
  "phone-town",
  "compact",
];
const report = {
  pass,
  digest: createHash("sha256").update(readFileSync(index)).digest("hex"),
  steps,
  views: {},
  errors: [],
};
const browser = await chromium.launch({
  args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
});
report.chromium = browser.version();
try {
  const p = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    offline: true,
    reducedMotion: "no-preference",
  });
  p.setDefaultTimeout(45000);
  p.on("pageerror", (e) => report.errors.push(e.message));
  p.on("console", (m) => {
    if (m.type() === "error") report.errors.push(m.text());
  });
  p.on("request", (r) => {
    if (/^https?:/.test(r.url())) report.errors.push("external request");
  });
  const click = (s) => p.locator(s).click();
  const fire = async (s) => {
    await p.locator(s).focus();
    await p.keyboard.press("Enter");
  };
  const info = () => p.evaluate(() => window.robotStudy.info());
  async function shot(id) {
    await p.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    );
    const record = await info();
    const layout = await p.evaluate(() => {
      const controls = Array.from(document.querySelectorAll("button,input")).filter(
        (b) => b.offsetWidth,
      );
      const boxes = controls.map((b) => b.getBoundingClientRect());
      const overlap = (a, b) =>
        a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top;
      return {
        viewport: [innerWidth, innerHeight],
        content: [document.body.scrollWidth, document.body.scrollHeight],
        small: controls
          .filter((b) => b.offsetHeight < 44 || b.offsetWidth < 44)
          .map((b) => b.outerHTML.slice(0, 60)),
        overlaps: boxes.flatMap((a, i) =>
          boxes
            .slice(i + 1)
            .flatMap((b, j) =>
              overlap(a, b) ? [[controls[i].innerText, controls[i + 1 + j].innerText]] : [],
            ),
        ),
      };
    });
    report.views[id] = { ...record, layout };
    await p.screenshot({ path: resolve(out, id + ".png") });
    console.log(id, layout.viewport, layout.content, layout.overlaps, layout.small);
  }
  await p.goto(pathToFileURL(index).href);
  await p.waitForSelector("html[data-ready=yes]");
  await shot("stand");
  await fire("button[data-pose=ask]");
  assert.equal((await info()).state.pose, "ask");
  await shot("ask");
  await click("button[data-view=three]");
  await shot("three");
  await click("button[data-view=pair]");
  await click("button[data-pose=read]");
  await shot("read");
  await click("button[data-pose=walk]");
  let f = (await info()).frames;
  for (let i = 1; i <= 3; i++) {
    await p.waitForFunction((n) => window.robotStudy.info().frames > n, f);
    await shot("walk-" + i);
    f = (await info()).frames;
  }
  await click("#time");
  assert.equal((await info()).state.paused, true);
  await click("button[data-pose=stand]");
  await click("#night");
  await click("#team");
  await shot("night");
  await click("#night");
  await click("#team");
  await click("button[data-view=town]");
  await shot("town");
  assert.equal((await info()).agents, 6);
  assert.equal((await info()).requests, 2);
  assert.deepEqual((await info()).cast.sort(), [
    "courier",
    "courier",
    "courier",
    "courier",
    "courier",
    "pip",
  ]);
  await click("button[data-family=courier]");
  await shot("town-courier");
  await click("button[data-family=pip]");
  await click("#night");
  await shot("town-pip");
  await click("button[data-family=original]");
  assert.equal((await info()).state.family, "original");
  await click("button[data-view=pair]");
  await click("#night");
  await p.locator("input").focus();
  await p.keyboard.press("ArrowRight");
  assert.equal((await info()).state.angle, -23);
  await click("#reset");
  assert.equal((await info()).state.angle, -24);
  await p.setViewportSize({ width: 390, height: 844 });
  await shot("phone");
  await click("button[data-pose=ask]");
  await shot("phone-ask");
  await p.emulateMedia({ reducedMotion: "reduce" });
  await click("button[data-pose=walk]");
  assert.equal((await info()).state.paused, true);
  await click("button[data-view=three]");
  await shot("phone-three");
  await click("button[data-view=pair]");
  await click("button[data-pose=helper]");
  await shot("phone-helper");
  assert.equal((await info()).state.pose, "helper");
  await click("button[data-view=town]");
  await click("button[data-family=mixed]");
  await shot("phone-town");
  await p.setViewportSize({ width: 480, height: 360 });
  await click("button[data-view=pair]");
  await click("button[data-pose=stand]");
  await shot("compact");
  assert.deepEqual(Object.keys(report.views), steps);
  for (const [id, { layout }] of Object.entries(report.views)) {
    assert.deepEqual(layout.content, layout.viewport, id + " must fit the viewport");
    assert.deepEqual(layout.small, [], id + " needs 44 px targets");
    assert.deepEqual(layout.overlaps, [], id + " controls must stay separate");
  }
  assert.deepEqual(report.errors, []);
} finally {
  writeFileSync(resolve(out, "observations.json"), JSON.stringify(report, null, 2) + "\n");
  await browser.close();
  console.log(report.errors);
}
