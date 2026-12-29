import { _roots } from "@react-three/fiber";
import { act } from "react";
import { Vector3 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { BRIDGE_SOURCE_ID } from "../../../../packages/domain/src/reducer/attention/index.ts";
import { eventLog } from "../../test/data/fake-city-engine.ts";
import { CITY_LAYOUT } from "../city/layout/index.ts";
import { getSettingsStore } from "../overlays/settings/store.ts";
import "../styles/tokens.css";
import { appEngine, crew, livingPage, mount, WAIT } from "./livingMiniature.fixture.tsx";

// M13.17: the desktop app's small window. Nobody asks for anything most of the time, and the room
// that is kept for two requests is the city's until somebody does.
vi.mock(
  "../audio/backend.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).audioBackend,
);
vi.mock("../audio/loops.ts", async () => (await import("./livingMiniature.mocks.tsx")).audioLoops);
vi.mock(
  "../../../engine/src/sources/git/watcher.ts",
  async () => (await import("./livingMiniature.mocks.tsx")).watcher,
);
vi.mock(
  "../pairing/PairingNotice.tsx",
  async () => (await import("./livingMiniature.mocks.tsx")).pairingNotice,
);
vi.mock("../pairing/session.tsx", async (original) =>
  (await import("./livingMiniature.mocks.tsx")).pairingSession(await original()),
);

livingPage();
afterEach(() => getSettingsStore().set("dayNight", "auto"));

const canvas = () => document.querySelector("canvas") as HTMLCanvasElement;

/** Where the buildings stand in the window, from the lowest corner to the highest roof. */
function buildings() {
  const state = _roots.get(canvas())?.store.getState();
  if (state === undefined) throw new Error("no city");
  const { camera } = state;
  camera.updateMatrixWorld();
  const box = canvas().getBoundingClientRect();
  const heights = CITY_LAYOUT.areas.flatMap(({ footprint: { cx, cz, halfX, halfZ }, height }) =>
    [cx - halfX, cx + halfX].flatMap((x) =>
      [cz - halfZ, cz + halfZ].flatMap((z) =>
        [0, height].map((y) => {
          const point = new Vector3(x, y, z).project(camera);
          return box.top + ((1 - point.y) / 2) * box.height;
        }),
      ),
    ),
  );
  return { top: Math.min(...heights), bottom: Math.max(...heights) };
}
const covered = () => (buildings().bottom - buildings().top) / window.innerHeight;

const height = () => Math.round(canvas().getBoundingClientRect().height);
const asked = () =>
  document.querySelectorAll('[data-testid="compact-slots"] [data-request]').length;

/** Three projects with two people each at work. */
function six() {
  const harness = appEngine();
  for (const project of ["alpha", "beta", "gamma"]) harness.engine.add(project, crew(project));
  return harness;
}

/** What two requests, the line at the foot and the header leave of 360 pixels. */
const BESIDE_REQUESTS = 124;
/** The same without the requests, less the line that says that nobody asks. */
const WHOLE = 238;

describe.each(["night", "day"] as const)("the small window, by %s", (mode) => {
  it.each([
    ["nobody", () => appEngine(), 0],
    ["six people", six, 6],
  ] as const)("is filled by a city with %s in it", async (_, engine, people) => {
    await page.viewport(480, 360);
    act(() => getSettingsStore().set("dayNight", mode));
    await mount(engine(), { list: false });
    const count = page.getByRole("button", { name: `Agents ${people}`, exact: true });
    await expect.element(count, WAIT).toBeVisible();
    await expect.poll(() => document.documentElement.dataset.mode, WAIT).toBe(mode);
    await expect.poll(height, WAIT).toBe(WHOLE);
    await expect.poll(covered, WAIT).toBeGreaterThan(0.5);

    const { top, bottom } = buildings();
    const city = canvas().getBoundingClientRect();
    expect(top).toBeGreaterThanOrEqual(city.top);
    expect(bottom).toBeLessThanOrEqual(city.bottom);
    // The line that says so is under the city, whole, and nothing has to scroll.
    const said = page.getByText("Nothing needs you", { exact: true }).element();
    const line = said.getBoundingClientRect();
    expect(line.top).toBeGreaterThanOrEqual(city.bottom);
    expect(line.bottom).toBeLessThanOrEqual(window.innerHeight - 44);
    const slots = document.querySelector('[data-testid="compact-slots"]') as HTMLElement;
    expect(slots.scrollHeight).toBeLessThanOrEqual(slots.clientHeight);
  });
});

it("gives a request its room as soon as somebody asks, and takes it back after", async () => {
  await page.viewport(480, 360);
  const harness = appEngine();
  const emit = eventLog("alpha");
  harness.engine.add("alpha", crew("alpha", emit));
  await mount(harness, { list: false });
  await expect.poll(height, WAIT).toBe(WHOLE);

  const request = { agentId: "lead", sourceId: BRIDGE_SOURCE_ID };
  const opened = { requestId: "r1", kind: "permission", toolName: "Bash" };
  act(() => harness.engine.publish(emit("request.opened", opened, request)));
  await expect.poll(asked, WAIT).toBe(1);
  await expect.poll(height, WAIT).toBe(BESIDE_REQUESTS);
  // The city in the smaller room is still all there.
  const city = canvas().getBoundingClientRect();
  await expect.poll(() => buildings().bottom, WAIT).toBeLessThanOrEqual(city.bottom);

  const closed = { requestId: "r1", resolution: "answered_elsewhere" };
  act(() => harness.engine.publish(emit("request.resolved", closed, request)));
  await expect.poll(asked, WAIT).toBe(0);
  await expect.poll(height, WAIT).toBe(WHOLE);
});

it("leaves the recording's controls their room", async () => {
  await page.viewport(480, 360);
  await mount(six(), { list: false });
  await expect.poll(height, WAIT).toBe(WHOLE);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect.poll(height, WAIT).toBe(64);
});

it.each([
  [390, 844, 262],
  [1440, 900, 900],
  [1920, 1080, 1080],
])("changes nothing at %i by %i, and leaves nothing behind", async (width, tall, city) => {
  await page.viewport(480, 360);
  await mount(appEngine(), { list: false });
  await expect.poll(height, WAIT).toBe(WHOLE);
  await page.viewport(width, tall);
  await expect.poll(height, WAIT).toBe(city);
});
