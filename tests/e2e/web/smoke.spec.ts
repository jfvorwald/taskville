import {
  CITY_CAMERA,
  CITY_LAYOUT,
  fitZoom,
  projectToScreen,
} from "../../../apps/web/src/city/layout/index.ts";
import { type BrowserContext, expect, type Locator, type Page, test } from "./playwright.ts";
import { CORE, PORT, runDemo, webCodes } from "./support.ts";

// M3.16 smoke: the demo city renders, selection works, and a theme switch keeps the city's state.
// It is mostly a regression suite over the integrated M3 work. One paired page is shared (the
// pairing code is single use), after the seeded demo has put its six agents in the engine.
//
// Needs the test-hook build, for one read-only URL hook: where each robot stands, by which the
// city is clicked. Run it with the commands in README.md.

test.describe.configure({ mode: "serial" });

let context: BrowserContext;
let page: Page;
let controls: Locator;
let list: Locator;
let items: Locator;
const pageErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const { web, home } = webCodes();
  context = await browser.newContext({ baseURL: `http://127.0.0.1:${PORT}` });
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(`/?debug=movement#pair=${web}`);
  await expect(page.getByTestId("scene-root")).toBeVisible({ timeout: 20_000 });

  // Thirty simulated minutes at 120x (about 15 s): six demo agents exist in the engine.
  const demo = await runDemo(home);
  expect(demo.code, demo.output).toBe(0);

  // The agent list is a drawer at desktop size (M11.18), closed at the start.
  await page.getByRole("button", { name: /^Agents \d+$/ }).click();
  controls = page.getByTestId("camera-controls");
  list = page
    .getByRole("grid", { name: "Agents" })
    .or(page.getByRole("listbox", { name: "Agents" }));
  items = list.getByRole("row").or(list.getByRole("option"));
});

test.afterAll(async () => {
  await context?.close();
});

/** Elements of `scope` that show exactly `name` (hasText would also match "Eli" in "Delivering"). */
const named = (scope: Locator, name: string) =>
  scope.filter({ has: page.getByText(name, { exact: true }) });

/** Clears the city selection with Escape. A focused list row would swallow the key, so blur first.
 *  Escape closes what is on top first (M11.18): an open list, which is opened again afterwards. */
const clearSelection = async () => {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const agents = page.getByRole("button", { name: /^Agents \d+$/ });
  const open = (await agents.getAttribute("aria-expanded")) === "true";
  if (open) await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(controls).toHaveAttribute("data-selected-id", "");
  if (open) await agents.click();
};

/** The ids, in the scene's own label order, of the agents the city shows. */
const sceneAgentIds = () =>
  page
    .getByTestId("agent-label")
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.agentId ?? "").sort());

test("the demo city renders with its six agents", async () => {
  const canvas = page.locator("canvas");
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(200);
  expect(box?.height ?? 0).toBeGreaterThan(200);
  await expect(page.getByTestId("overlay-root")).toContainText("paired");

  // Each demo agent has exactly one world label and one row in the agent list.
  const labels = page.getByTestId("agent-label");
  for (const name of CORE) {
    await expect(named(labels, name)).toHaveCount(1, { timeout: 30_000 });
    await expect(named(items, name)).toHaveCount(1);
  }
  expect((await sceneAgentIds()).length).toBeGreaterThanOrEqual(CORE.length);
  expect(pageErrors).toEqual([]);
});

test("the list selection reaches the city controls", async () => {
  // The 3D scene's selection marker (a ring on the ground) has no DOM or attribute outside the
  // test-hook build, and the one hook this suite uses does not give it, so the observable city side
  // is the camera controls' selection and the label of the same agent.
  await expect(controls).toHaveAttribute("data-selected-id", "");
  for (const name of ["Cyd", "Fay"]) {
    const row = named(items, name);
    const id = await row.getAttribute("data-agent-id");
    expect(id, `an id on the ${name} row`).toBeTruthy();
    await row.click();
    await expect(controls).toHaveAttribute("data-selected-id", id ?? "");
    // It is the same agent the scene labels.
    await expect(page.locator(`[data-testid=agent-label][data-agent-id="${id}"]`)).toContainText(
      name,
    );
  }
});

/** Half the list drawer's width: how far the city stands to the right while it is open
 *  (`ASIDE` in `CityCamera.tsx`). */
const ASIDE = 160;

/**
 * Where `id`'s robot stands on the screen, once it has stopped: its feet, from its place in the
 * world seen through the city's camera, and how large it is drawn beside a 1440 by 900 window.
 */
const robotFeet = async (id: string) => {
  const read = () =>
    page.evaluate((id) => {
      const hook = window as unknown as {
        __taskvilleMovement(): { id: string; x: number; z: number }[];
      };
      const at = hook.__taskvilleMovement().find((a) => a.id === id);
      const city = (document.querySelector("canvas") as HTMLCanvasElement).getBoundingClientRect();
      return at === undefined
        ? undefined
        : {
            x: at.x,
            z: at.z,
            view: { left: city.left, top: city.top, width: city.width, height: city.height },
          };
    }, id);
  let at = await read();
  await expect(async () => {
    const before = at;
    await page.waitForTimeout(250);
    at = await read();
    expect(at).toEqual(before);
  }).toPass({ timeout: 10_000 });
  if (at === undefined) throw new Error(`the city has no robot for ${id}`);
  const zoom = fitZoom(at.view, CITY_CAMERA, CITY_LAYOUT);
  const feet = projectToScreen({ x: at.x, y: 0, z: at.z }, zoom, at.view, CITY_CAMERA);
  return {
    x: at.view.left + feet.x + ASIDE,
    y: at.view.top + feet.y,
    scale: zoom / fitZoom({ width: 1440, height: 900 }, CITY_CAMERA, CITY_LAYOUT),
  };
};

test("clicking an agent in the city selects it, and the list follows", async () => {
  // A card need not have a line to its figure (none when it stands beside it), so the robot is
  // found by where the movement hook says it stands. Wait until the agent is not travelling (stuck
  // is a standing state). Under 1190 by 705 the city carries no names (M11.18).
  await clearSelection();
  const stillStates = /^(working|waiting|idle|stuck)$/;
  // Ada and Brook stand in the open; Dee and Eli sit behind buildings in the default view.
  for (const name of ["Ada", "Brook"]) {
    const label = named(page.getByTestId("agent-label"), name);
    await expect(label).toHaveAttribute("data-state", stillStates, { timeout: 30_000 });
    const id = (await label.getAttribute("data-agent-id")) ?? "";
    expect(id, `an id on the ${name} label`).not.toBe("");

    // Try a few points of the robot's body until one hits it.
    let hit = false;
    for (const up of [35, 55, 20]) {
      const feet = await robotFeet(id);
      const [x, y] = [feet.x, feet.y - up * feet.scale];
      // Only where the city itself is on top: a click on a card selects its agent as well.
      const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [
        x,
        y,
      ] as const);
      if (top !== "CANVAS") continue;
      await page.mouse.click(x, y);
      if ((await controls.getAttribute("data-selected-id")) === id) {
        hit = true;
        break;
      }
      // Another figure stands close by: close what it opened before the next point.
      if ((await controls.getAttribute("data-selected-id")) !== "") await clearSelection();
    }
    expect(hit, `a click on ${name}'s figure selects ${name}`).toBe(true);
    await expect(named(items, name)).toHaveAttribute("aria-selected", "true");
    await clearSelection();
  }
});

test("a theme switch changes the theme and keeps agents, selection and camera", async () => {
  // A known state to preserve: Cyd selected, the camera turned and zoomed.
  const cyd = named(items, "Cyd");
  const cydId = (await cyd.getAttribute("data-agent-id")) ?? "";
  await cyd.click();
  await expect(controls).toHaveAttribute("data-selected-id", cydId);
  await page.getByRole("button", { name: "Turn right" }).click();
  await page.getByRole("button", { name: "Turn right" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(controls).toHaveAttribute("data-azimuth-offset", "30");
  const zoom = await controls.getAttribute("data-zoom");
  expect(Number(zoom)).toBeGreaterThan(1);

  const html = page.locator("html");
  const before = {
    theme: await html.getAttribute("data-theme"),
    background: await html.evaluate((el) => el.style.getPropertyValue("--tv-scene-bg")),
    agents: await sceneAgentIds(),
  };
  expect(before.theme).toBe("cyberpunk");
  expect(before.agents.length).toBeGreaterThanOrEqual(CORE.length);

  // Settings panel: open it and pick another theme.
  const toggle = page.getByRole("button", { name: "Settings" });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await page.getByText("Steampunk", { exact: true }).click();

  await expect(html).toHaveAttribute("data-theme", "steampunk");
  const background = await html.evaluate((el) => el.style.getPropertyValue("--tv-scene-bg"));
  expect(background).not.toBe("");
  expect(background).not.toBe(before.background);
  await expect(page.locator("canvas")).toBeVisible();

  // Nothing but the look changed.
  expect(await sceneAgentIds()).toEqual(before.agents);
  await expect(controls).toHaveAttribute("data-selected-id", cydId);
  await expect(controls).toHaveAttribute("data-azimuth-offset", "30");
  await expect(controls).toHaveAttribute("data-zoom", zoom ?? "");
  expect(pageErrors).toEqual([]);
});
