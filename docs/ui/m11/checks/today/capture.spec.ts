import {
  EVERYDAY_SCORE_MS,
  EVERYDAY_WALK_FRAMES_MS,
  loadMoment,
} from "../../../../../fixtures/moments/index.ts";
import { expect, test } from "../../../../../tests/e2e/web/playwright.ts";
import { capture, makeBlur, replayPlan, verifyPngs } from "./replay.ts";

test("the playback plan keeps the raw hold and isolates the scored prefix", () => {
  const moment = loadMoment("everyday");
  const plan = replayPlan(moment);
  const hold = plan.find(({ atMs }) => atMs === 24_000);
  expect(hold?.bridge?.payload.tool_input.command).toBe("pnpm test -- canopy");
  expect(hold?.events.length).toBe(0);
  expect(plan.filter(({ atMs }) => atMs <= EVERYDAY_SCORE_MS).at(-1)?.atMs).toBe(29_000);
  expect(plan.find(({ atMs }) => atMs > EVERYDAY_SCORE_MS)?.atMs).toBe(35_000);
  expect(plan.flatMap(({ events }) => events).length).toBe(moment.events.length - 1);
});

const desktop = { width: 1440, height: 900 };
const scenes = [
  { name: "everyday", moment: "everyday", viewport: desktop },
  { name: "quiet", moment: "quiet", viewport: desktop },
  { name: "busy", moment: "busy", viewport: desktop },
  { name: "night", moment: "everyday", viewport: desktop, night: true },
  { name: "selected", moment: "everyday", viewport: desktop, selected: true },
  { name: "empty", moment: "empty", viewport: desktop },
  { name: "walk", moment: "everyday", viewport: desktop, walk: EVERYDAY_WALK_FRAMES_MS },
  { name: "monitor", moment: "everyday", viewport: { width: 2560, height: 1440 } },
  { name: "phone", moment: "everyday", viewport: { width: 390, height: 844 } },
  { name: "compact", moment: "everyday", viewport: { width: 480, height: 360 } },
] as const;

for (const scene of scenes) {
  test(scene.name, async ({ browser }) => {
    await capture(browser, scene);
  });
}

test("derive blur and decode every distinct capture", async ({ browser }) => {
  await makeBlur(browser);
  await verifyPngs(
    browser,
    scenes
      .flatMap(({ name, viewport }) =>
        name === "walk"
          ? EVERYDAY_WALK_FRAMES_MS.map((_, index) => ({ name: `walk-${index + 1}`, viewport }))
          : [{ name, viewport }],
      )
      .concat({ name: "blur", viewport: desktop }),
  );
});
