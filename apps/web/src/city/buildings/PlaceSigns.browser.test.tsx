import { Canvas, type RootState } from "@react-three/fiber";
import { type OrthographicCamera, Vector3 } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { EVERY_POSE, pixelsOf } from "../../../test/city/layout/drawnRobot.ts";
import { worldAnchors } from "../../overlays/host/index.ts";
import { drawnHelpers, movingSessions, walkingHelpers } from "../crew/subagents/bodies.ts";
import { HELPER_SCALE } from "../crew/subagents/generation.ts";
import { CrewFormation, groundSpot } from "../crew/subagents/spots.ts";
import { CameraDriver } from "../interaction/CameraDriver.tsx";
import { createCameraRig } from "../interaction/cameraRig.ts";
import { CITY_CAMERA, CITY_LAYOUT, fitZoom } from "../layout/index.ts";
import { agentAnchorId } from "../movement/anchorId.ts";
import { type MovementLabel, movementLabels } from "../movement/labels.ts";
import { CityCamera } from "./CityCamera.tsx";
import { PlaceSigns } from "./PlaceSigns.tsx";

// M11.18: the signs are placed by who waits at Security, which is looked at as anchors move.

const ids = Array.from({ length: 12 }, (_, i) => `a${i}`);

/** Everyone a test has put in the city, to be taken out again. */
const placed = new Set<string>();

/** For the first picture, which a slow computer takes longer than the usual second to draw. */
const FIRST = { timeout: 20_000 };
/** Room for that and for the rest of the test. */
const SLOW = { timeout: 40_000 };

afterEach(() => {
  vi.restoreAllMocks();
  for (const id of [...ids, ...placed]) {
    worldAnchors.removeAnchor(agentAnchorId(id));
    drawnHelpers(worldAnchors).delete(id);
    movingSessions(worldAnchors).delete(id);
    walkingHelpers(worldAnchors).delete(id);
  }
  placed.clear();
  movementLabels.set([]);
});

it("looks at the line once for a frame's moved anchors, not once for each", SLOW, async () => {
  await render(
    <div style={{ width: 800, height: 600 }}>
      <Canvas orthographic>
        <PlaceSigns layout={CITY_LAYOUT} />
      </Canvas>
    </div>,
  );
  await vi.waitFor(() => expect(document.querySelector("[data-place-sign]")).not.toBeNull(), FIRST);
  // The mount's own frames are over before anything is counted.
  await new Promise((done) => setTimeout(done, 300));
  const looked = vi.spyOn(movementLabels, "getSnapshot");
  for (const [i, id] of ids.entries()) worldAnchors.setAnchor(agentAnchorId(id), [i, 4, 1]);
  await new Promise((done) => setTimeout(done, 0));
  expect(looked).toHaveBeenCalledOnce();
});

it("writes a place's name on the city without a box, after a small dot", SLOW, async () => {
  const root = document.documentElement.style;
  root.setProperty("--tv-surface", "#17263b");
  root.setProperty("--tv-text", "#d8e6ff");
  try {
    await render(
      <div style={{ width: 800, height: 600 }}>
        <Canvas orthographic>
          <PlaceSigns layout={CITY_LAYOUT} />
        </Canvas>
      </div>,
    );
    await vi.waitFor(
      () => expect(document.querySelector("[data-place-sign]")).not.toBeNull(),
      FIRST,
    );
    const sign = document.querySelector<HTMLElement>("[data-place-sign]") as HTMLElement;
    const style = getComputedStyle(sign);
    expect(style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(style.borderTopStyle).toBe("none");
    // The words keep a halo of the surface color, so that they read over any part of the city.
    expect(style.textShadow).toContain("rgb(23, 38, 59)");
    const dot = getComputedStyle(sign, "::before");
    expect(dot.content).toBe('""');
    expect(dot.borderRadius).toBe("50%");
    expect(Number.parseFloat(dot.width)).toBeGreaterThanOrEqual(4);
    // Inside the sign's own padding: a sign at the city's left edge keeps its dot, and the words
    // stay where they were.
    const at = Number.parseFloat(dot.left);
    expect(at).toBeGreaterThanOrEqual(0);
    // With air between the dot and the name (M11.30).
    expect(
      Number.parseFloat(style.paddingLeft) - at - Number.parseFloat(dot.width),
    ).toBeGreaterThanOrEqual(6);
  } finally {
    root.removeProperty("--tv-surface");
    root.removeProperty("--tv-text");
  }
});

// M11.40: it went to the side of its roof for a clash of half a pixel, onto a request's place.
it("keeps a name above its roof when its letters are a little wider", SLOW, async () => {
  await render(
    <div style={{ width: 1440, height: 900 }}>
      <Canvas orthographic>
        <CityCamera layout={CITY_LAYOUT} />
        <PlaceSigns layout={CITY_LAYOUT} />
      </Canvas>
    </div>,
  );
  const sign = () => document.querySelector('[data-place-sign="archives"]') as HTMLElement;
  await vi.waitFor(() => expect(sign()?.style.left).toBeTruthy(), FIRST);
  const at = async (width: number) => {
    sign().style.boxSizing = "border-box";
    sign().style.width = `${width}px`;
    // The observer tells the new size, and the next frame places the signs.
    await new Promise((done) => setTimeout(done, 200));
    expect(sign().hidden).toBe(false);
    return sign().getBoundingClientRect();
  };
  const before = await at(80);
  for (const width of [84, 88, 92, 96]) {
    const box = await at(width);
    expect(box.width).toBeCloseTo(width, 0);
    expect(box.bottom, `${width}`).toBeCloseTo(before.bottom, 0);
    expect(Math.abs(box.left - before.left), `${width}`).toBeLessThanOrEqual(24);
  }
});

// M11.48: a name keeps clear of whoever stands, helpers too.

interface Somebody {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly helper?: boolean;
  readonly asking?: boolean;
  /** A helper with no known parent: drawn small, with a label that does not say it is one. */
  readonly orphan?: boolean;
}

/** Puts exactly these people in the city, each at the height its label hangs. */
function put(people: readonly Somebody[]) {
  movementLabels.set(
    people.map(
      ({ id, helper, asking = false }): MovementLabel => ({
        id,
        name: id,
        status: "Working",
        onTheWay: false,
        state: "idle",
        urgent: asking,
        ...(helper ? { kind: "subagent" as const } : {}),
      }),
    ),
  );
  const here = new Set(people.map(({ id }) => id));
  for (const id of placed) if (!here.has(id)) worldAnchors.removeAnchor(agentAnchorId(id));
  for (const { id, x, z, helper, orphan } of people) {
    placed.add(id);
    worldAnchors.setAnchor(agentAnchorId(id), [x, helper || orphan ? 2.9 : 4.4, z]);
  }
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const overlap = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

let helperDrawn: (readonly [number, number])[] | undefined;

/**
 * The pixels a helper covers around its feet in the default view, from the robot itself: standing,
 * working and asking, at eight headings, which the four turns of the camera are among.
 */
function helperPixels() {
  helperDrawn ??= [
    ...new Set(
      Array.from({ length: 8 }, (_, i) => [
        ...pixelsOf((i * Math.PI) / 4, EVERY_POSE, "pip", HELPER_SCALE),
      ]).flat(),
    ),
  ].map((pixel) => pixel.split(",").map(Number) as [number, number]);
  return helperDrawn;
}

/** The city's camera and its names, drawn only when a test says so. */
async function city(width: number, height: number) {
  await page.viewport(width, height);
  const rig = createCameraRig();
  let get: (() => RootState) | undefined;
  await render(
    <div style={{ position: "fixed", left: 0, top: 0, width, height }}>
      <Canvas dpr={1} frameloop="never" onCreated={(state) => (get = state.get)}>
        <CityCamera layout={CITY_LAYOUT} />
        <PlaceSigns layout={CITY_LAYOUT} />
        <CameraDriver rig={rig} />
      </Canvas>
    </div>,
  );
  await vi.waitFor(() => expect(get?.().size).toMatchObject({ width, height }));
  const state = () => (get as () => RootState)();
  let time = 0;
  /** What the city tells in a frame is looked at after it, and drawn in the ones that follow. */
  const frames = async (count = 4) => {
    for (let i = 0; i < count; i++) {
      await new Promise((done) => setTimeout(done, 0));
      state().advance(++time / 60);
    }
  };
  const signs = () =>
    [...document.querySelectorAll<HTMLElement>("[data-place-sign]")].map((element) => ({
      id: element.dataset.placeSign ?? "",
      hidden: element.hidden,
      box: element.getBoundingClientRect(),
    }));
  await vi.waitFor(async () => {
    await frames(1);
    expect(signs().filter(({ hidden }) => !hidden).length).toBeGreaterThan(0);
  });
  /** Where each name stands, or that it is left out. */
  const places = () =>
    signs().map(({ id, hidden, box }) =>
      hidden ? `${id} out` : `${id} ${Math.round(box.left)},${Math.round(box.top)}`,
    );
  const camera = () => state().camera as OrthographicCamera;
  const feet = (x: number, z: number) => {
    const point = new Vector3(x, 0, z).project(camera());
    return { x: ((point.x + 1) * width) / 2, y: ((1 - point.y) * height) / 2 };
  };
  /** The ground that is drawn at this pixel. */
  const ground = (x: number, y: number) => {
    const at = (depth: number) =>
      new Vector3((x / width) * 2 - 1, 1 - (y / height) * 2, depth).unproject(camera());
    const near = at(-1);
    const far = at(1);
    return near.lerp(far, near.y / (near.y - far.y));
  };
  const scale = () =>
    camera().zoom / fitZoom({ width: 1440, height: 900 }, CITY_CAMERA, CITY_LAYOUT);
  /** Whether `box` lies over somebody: a session's body, or any pixel of a helper. */
  const covers = (box: Box, { x, z, helper }: Somebody) => {
    const at = feet(x, z);
    const s = scale();
    if (!helper) {
      const body = { left: -18 * s, top: -70 * s, right: 18 * s, bottom: 0 };
      return overlap(box, {
        left: at.x + body.left,
        top: at.y + body.top,
        right: at.x + body.right,
        bottom: at.y,
      });
    }
    return helperPixels().some(([px, py]) =>
      overlap(box, {
        left: at.x + px * s,
        top: at.y + py * s,
        right: at.x + (px + 1) * s,
        bottom: at.y + (py + 1) * s,
      }),
    );
  };
  /** The names written over one of these. */
  const covering = (people: readonly Somebody[]) =>
    signs()
      .filter(({ hidden }) => !hidden)
      .flatMap((sign) =>
        people.filter((who) => covers(sign.box, who)).map((who) => `${sign.id} over ${who.id}`),
      );
  return { rig, frames, signs, places, covering, ground, scale };
}

/** A session at a working place, and `count` helpers where the crew layer stands them by it. */
function family(slot: (typeof CITY_LAYOUT.slots)[number], count: number): Somebody[] {
  const parent = { x: slot.x, z: slot.z };
  const helpers = new CrewFormation().at(parent, 1, count).map((spot, i) => {
    const off = groundSpot(spot, 1, 1);
    return { id: `helper${i}`, x: parent.x + off.x, z: parent.z + off.z, helper: true };
  });
  return [{ id: "parent", ...parent }, ...helpers];
}

describe("a helper beside each working place", () => {
  const viewport = { width: 0, height: 0 };
  afterEach(async () => {
    if (viewport.width) await page.viewport(viewport.width, viewport.height);
  });

  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [2560, 1440],
  ] as const) {
    it(`has no name over a figure at ${width} x ${height}, in all four turns`, {
      timeout: 180_000,
    }, async () => {
      Object.assign(viewport, { width: window.innerWidth, height: window.innerHeight });
      const view = await city(width, height);
      const found: string[] = [];
      for (let turn = 0; turn < 4; turn++) {
        if (turn) view.rig.orbitBy(90);
        put([]);
        await view.frames();
        const empty = view.signs().filter(({ hidden }) => !hidden).length;
        for (const slot of CITY_LAYOUT.slots) {
          for (const count of [1, 3]) {
            const people = family(slot, count);
            put([]);
            await view.frames(1);
            // Turned there and back, so that no name keeps a place from the family before.
            view.rig.orbitBy(15);
            await view.frames(1);
            view.rig.orbitBy(-15);
            put(people);
            await view.frames();
            const at = `turn ${turn}, ${slot.id}, ${count}:`;
            found.push(...view.covering(people).map((what) => `${at} ${what}`));
            // One family costs at most a name or two, never the city its names.
            expect(view.signs().filter(({ hidden }) => !hidden).length, at).toBeGreaterThanOrEqual(
              empty - 2,
            );
          }
        }
      }
      expect(found).toEqual([]);
    });
  }
});

describe("a name does not wander", () => {
  const viewport = { width: 0, height: 0 };
  afterEach(async () => {
    if (viewport.width) await page.viewport(viewport.width, viewport.height);
  });

  async function scene() {
    Object.assign(viewport, { width: window.innerWidth, height: window.innerHeight });
    const view = await city(1440, 900);
    const sign = view.signs().find(({ id }) => id === "review");
    if (!sign || sign.hidden) throw new Error("no Review name");
    // Somebody whose feet are here stands right behind the name's letters.
    const x = (sign.box.left + sign.box.right) / 2;
    const y = sign.box.bottom + 20;
    const under = view.ground(x, y);
    return { view, x, y, before: view.places(), under: { x: under.x, z: under.z } };
  }

  it("moves no name for somebody who only walks past", async () => {
    const { view, x, y, before } = await scene();
    for (let dx = -90; dx <= 90; dx += 3) {
      const at = view.ground(x + dx, y);
      put([{ id: "walker", x: at.x, z: at.z }]);
      await view.frames(1);
      expect(view.places(), `${dx}`).toEqual(before);
    }
  });

  it("moves no name for one who is on a way and waits a moment, until it stands", async () => {
    const { view, under, before } = await scene();
    for (const [id, helper, walking] of [
      ["walker", false, movingSessions],
      ["helper", true, walkingHelpers],
    ] as const) {
      walking(worldAnchors).add(id);
      if (helper) drawnHelpers(worldAnchors).set(id, under);
      put([{ id, ...under, helper }]);
      await view.frames(6);
      expect(view.places(), id).toEqual(before);
      walking(worldAnchors).delete(id);
      await view.frames(2);
      expect(view.covering([{ id, ...under, helper }]), id).toEqual([]);
      expect(view.places(), id).not.toEqual(before);
      put([]);
      view.rig.orbitBy(15);
      await view.frames(1);
      view.rig.orbitBy(-15);
      await view.frames(2);
      expect(view.places(), id).toEqual(before);
    }
  });

  it("keeps the place a name took, until the camera moves", async () => {
    const { view, under, before } = await scene();
    put([{ id: "helper", ...under, helper: true }]);
    await view.frames();
    const aside = view.places();
    expect(aside).not.toEqual(before);
    // It leaves: the first choice is free again, and the name stays where it stands well.
    put([]);
    await view.frames();
    expect(view.places()).toEqual(aside);
    view.rig.orbitBy(15);
    await view.frames(1);
    view.rig.orbitBy(-15);
    await view.frames(1);
    expect(view.places()).toEqual(before);
  });

  it("looks at nobody in a frame in which nobody moved", async () => {
    const { view, under } = await scene();
    put([{ id: "helper", ...under, helper: true }]);
    await view.frames();
    const looked = vi.spyOn(worldAnchors, "getAnchor");
    const rows = vi.spyOn(movementLabels, "getSnapshot");
    await view.frames(5);
    expect(looked).not.toHaveBeenCalled();
    expect(rows).not.toHaveBeenCalled();
  });

  it("counts a helper the crew took over while it walked by itself", async () => {
    const { view, under, before } = await scene();
    // What the city said of it while it walked by itself is not taken back.
    movingSessions(worldAnchors).add("helper");
    drawnHelpers(worldAnchors).set("helper", under);
    put([{ id: "helper", ...under, helper: true }]);
    await view.frames();
    expect(view.places()).not.toEqual(before);
    expect(view.covering([{ id: "helper", ...under, helper: true }])).toEqual([]);
  });

  it("keeps clear of the whole raised hand, at once, when one who stands starts to ask", async () => {
    const { view, before } = await scene();
    const review = view.signs().find(({ id }) => id === "review")?.box as DOMRect;
    // The name begins 37 px right of the feet, at the height of the hand: past the body.
    const middle = (review.top + review.bottom) / 2;
    const at = view.ground(review.left - 37 * view.scale(), middle + 58 * view.scale());
    const who = { id: "asker", x: at.x, z: at.z };
    put([who]);
    await view.frames();
    expect(view.places()).toEqual(before);
    put([{ ...who, asking: true }]);
    await view.frames(1);
    expect(view.places()).not.toEqual(before);
  });

  it("gives a small robot its small room, also with no known parent", async () => {
    const { view, before } = await scene();
    const review = view.signs().find(({ id }) => id === "review")?.box as DOMRect;
    // The name ends 66 px over the feet: over a helper's head, though not over a session's.
    const middle = (review.left + review.right) / 2;
    const at = view.ground(middle, review.bottom + 66 * view.scale());
    put([{ id: "orphan", x: at.x, z: at.z, orphan: true }]);
    await view.frames();
    expect(view.places()).toEqual(before);
  });

  it("gives a small robot a session's room once it is drawn as one, where it stands", async () => {
    const { view, before } = await scene();
    const review = view.signs().find(({ id }) => id === "review")?.box as DOMRect;
    const middle = (review.left + review.right) / 2;
    const at = view.ground(middle, review.bottom + 66 * view.scale());
    const who = { id: "orphan", x: at.x, z: at.z };
    put([{ ...who, orphan: true }]);
    await view.frames();
    expect(view.places()).toEqual(before);
    put([who]);
    await view.frames();
    expect(view.covering([who])).toEqual([]);
    expect(view.places()).not.toEqual(before);
  });

  it("keeps clear of nobody who has no body: the one behind the crew's marker", async () => {
    const { view, under, before } = await scene();
    drawnHelpers(worldAnchors).set("hidden", null);
    put([{ id: "hidden", ...under, helper: true }]);
    await view.frames();
    expect(view.places()).toEqual(before);
  });
});
