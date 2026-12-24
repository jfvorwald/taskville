import { Canvas, type RootState } from "@react-three/fiber";
import type { ReactNode } from "react";
import { Color, DirectionalLight, OrthographicCamera, Vector3 } from "three";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { EVERYDAY_SCORE_MS, loadMoment } from "../../../../../fixtures/moments/index.ts";
import { attention } from "../../data/domain.ts";
import { cityPaletteFromTokens, resolveTokens, themeController } from "../../themes/core/index.ts";
import { CityScene } from "../buildings/CityScene.tsx";
import { type BuildingPart, buildingParts } from "../buildings/parts.ts";
import { createLightingController } from "../lighting/controller.ts";
import { DayNightLighting } from "../lighting/DayNightLighting.tsx";
import { DEFAULT_ACTIVITY_AREAS } from "../movement/areas.ts";
import { buildModels } from "../movement/models.ts";
import { createNavigator, type NavAgent, type NavIntent } from "../movement/navigator.ts";
import { buildCityLayout, type CityLayout } from "./index.ts";

// Busy imports the Git watcher only to name one synthetic source. Keep the same ID without
// loading the watcher's Node-only file and process APIs into Chromium.
vi.mock("../../../../../apps/engine/src/sources/git/watcher.ts", async () => {
  const { sha256Hex } = await import("../../../../../packages/domain/src/hash/index.ts");
  return { shortHash: (path: string) => sha256Hex(path).slice(0, 16) };
});

const WIDTH = 1440;
const HEIGHT = 900;
const SIGN_FONT = "16px system-ui";
const busy = loadMoment("busy");
type ProjectPoint = (x: number, y: number, z: number) => { x: number; y: number };

type Person = Pick<NavAgent, "x" | "z" | "state"> & {
  id: string;
  name: string;
  helper: boolean;
  held: boolean;
};

function* busyFrames(layout: CityLayout) {
  const navigator = createNavigator({ layout });
  const startsAt = Date.parse(busy.startsAt);
  const beats = new Set(busy.events.map(({ atMs }) => atMs).filter((atMs) => atMs >= 0));
  const samples = new Set([0, ...beats, EVERYDAY_SCORE_MS, busy.durationMs]);
  for (let atMs = 100; atMs < busy.durationMs; atMs += 100) samples.add(atMs);

  let roster = new Map<string, Pick<Person, "name" | "helper" | "held">>();
  let decisions = 0;
  for (const atMs of [...samples].sort((a, b) => a - b)) {
    navigator.tick(atMs);
    if (atMs === 0 || beats.has(atMs)) {
      roster = new Map();
      decisions = 0;
      const intents: NavIntent[] = [];
      for (const [projectId, state] of Object.entries(busy.stateAt(atMs))) {
        const scope = (id: string) => JSON.stringify([projectId, id]);
        const agents = Object.values(state.agents);
        const records = attention(state, startsAt + atMs);
        decisions += records.filter(({ level }) => level === "needs_you").length;
        const models = buildModels(
          { agents, activity: state.activity, attention: records, teams: state.teams },
          DEFAULT_ACTIVITY_AREAS,
          () => ({ x: 0, y: 0, z: 0, heading: 0 }),
        );
        for (const intent of models.intents) {
          const agent = state.agents[intent.id];
          const id = scope(agent.id);
          roster.set(id, {
            name: `${agent.displayName ?? "Unknown"} ${agent.firstSeenAt.slice(11, 19)}`,
            helper: agent.kind === "subagent",
            held: intent.hold === true,
          });
          intents.push({
            ...intent,
            id,
            ...(intent.parentId === undefined ? {} : { parentId: scope(intent.parentId) }),
          });
        }
      }
      navigator.sync(intents, { place: atMs === 0 });
    }
    const people: Person[] = [];
    for (const [id, person] of roster) {
      const agent = navigator.get(id);
      if (!agent || agent.gone) throw new Error(`No placement for observed person ${person.name}`);
      people.push({ ...person, id, x: agent.x, z: agent.z, state: agent.state });
    }
    yield { atMs, people, decisions };
  }
}

function silhouette(
  person: Pick<Person, "x" | "z" | "helper" | "held">,
  project: ProjectPoint,
): DOMRect[] {
  const feet = project(person.x, 0, person.z);
  const height = person.helper ? 46 : 70;
  const width = person.helper ? 24 : 36;
  const body = new DOMRect(feet.x - width / 2, feet.y - height, width, height);
  // A raised hand needs its own room above the shoulder, as in Study A.
  return person.held ? [body, new DOMRect(body.right, body.top - 8, 16, 16)] : [body];
}

function projectedPart({ position, size }: BuildingPart, project: ProjectPoint): DOMRect {
  const points = [-0.5, 0.5].flatMap((dx) =>
    [-0.5, 0.5].flatMap((dy) =>
      [-0.5, 0.5].map((dz) =>
        project(position.x + dx * size.x, position.y + dy * size.y, position.z + dz * size.z),
      ),
    ),
  );
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  return new DOMRect(
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
  );
}

function landmarks(layout: CityLayout, project: ProjectPoint) {
  const text = document.createElement("canvas").getContext("2d");
  if (!text) throw new Error("No canvas for measuring landmark signs");
  text.font = SIGN_FONT;
  return layout.areas.map((area) => {
    const roof = buildingParts(area)
      .filter(({ role }) => role === "roof" || role === "feature")
      .map((part) => projectedPart(part, project));
    const { cx, cz } = area.footprint;
    const { x } = project(cx, 0, cz);
    const width = Math.ceil(text.measureText(area.name).width) + 16;
    const sign = new DOMRect(
      x - width / 2,
      Math.min(...roof.map(({ top }) => top)) - 28,
      width,
      24,
    );
    return { id: area.id, name: area.name, sign, roof };
  });
}

function overlaps(a: DOMRect, b: DOMRect) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function inViewport(box: DOMRect) {
  return box.left >= 0 && box.top >= 0 && box.right <= WIDTH && box.bottom <= HEIGHT;
}

// A sufficient fallback reservation, based on the larger Busy card in Study A. Every box can
// hold an ordinary label or a decision. The lower corners are available for priority cards.
// This checks space for the text; its final placement and leaders belong to the overlay work.
const cardSpace = [24, WIDTH - 24 - 328].flatMap((x) =>
  Array.from({ length: 8 }, (_, row) => new DOMRect(x, 78 + 94 * row, 328, 86)),
);

it.each(["day", "night"] as const)(
  "reserves Busy placement at 1440 × 900 by %s",
  async (mode) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const previousMode = themeController.store.getState().mode;
    const theme = themeController.theme();
    const layout = buildCityLayout();
    const lighting = createLightingController({
      theme: themeController,
      now: () => Date.parse(busy.startsAt) + EVERYDAY_SCORE_MS,
      timeZone: "UTC",
      initialSetting: mode === "day" ? "always-day" : "always-night",
    });
    let sceneState: (() => RootState) | undefined;
    const scene = (silhouettes?: ReactNode) => (
      <div style={{ position: "fixed", inset: 0 }}>
        <Canvas
          dpr={1}
          frameloop="demand"
          onCreated={({ get }) => {
            sceneState = get;
          }}
        >
          <CityScene layout={layout} palette={cityPaletteFromTokens(resolveTokens(theme, mode))} />
          <DayNightLighting controller={lighting} start={false} />
        </Canvas>
        {silhouettes}
      </div>
    );
    await page.viewport(WIDTH, HEIGHT);
    try {
      const view = await render(scene());
      try {
        await vi.waitFor(
          () => {
            const state = sceneState?.();
            expect(state?.camera).toBeInstanceOf(OrthographicCamera);
            expect(state?.size.width).toBe(WIDTH);
            expect(state?.size.height).toBe(HEIGHT);
            expect(state?.gl.info.render.frame ?? 0).toBeGreaterThan(0);
            expect(state?.scene.background).toEqual(
              new Color(resolveTokens(theme, mode)["--tv-scene-bg"]),
            );
            const sun = state?.scene.children.find((part) => part instanceof DirectionalLight);
            expect(sun?.intensity).toBeCloseTo(lighting.state().sunIntensity);
          },
          { timeout: 10_000 },
        );
        const camera = sceneState?.().camera;
        if (!camera) throw new Error("Default city camera is missing");
        camera.updateMatrixWorld();
        const project: ProjectPoint = (x, y, z) => {
          const point = new Vector3(x, y, z).project(camera);
          return { x: ((point.x + 1) * WIDTH) / 2, y: ((1 - point.y) * HEIGHT) / 2 };
        };

        const places = landmarks(layout, project);
        const workshop = places.find(({ id }) => id === "workshop");
        if (!workshop) throw new Error("No Workshop landmark");
        expect(places).toHaveLength(6);
        for (const place of places) {
          expect(inViewport(place.sign), place.name).toBe(true);
          expect(
            places.some((other) => other !== place && overlaps(place.sign, other.sign)),
            `${place.name} sign has its own space`,
          ).toBe(false);
        }
        const roofReserves = places
          .filter(({ id }) => id === "workshop" || id === "test_lab" || id === "review")
          .flatMap(({ roof }) => roof);
        const signs = places.map(({ sign }) => sign);
        const workshopSlots = layout.slots.filter(({ areaId }) => areaId === "workshop");
        expect(workshopSlots.length).toBeGreaterThan(0);
        const roofConflicts = workshopSlots
          .filter((slot) =>
            silhouette({ ...slot, helper: false, held: true }, project).some((box) =>
              workshop.roof.some((roof) => overlaps(box, roof)),
            ),
          )
          .map(({ id }) => id);

        let personConflict: string | undefined;
        let signConflict: string | undefined;
        let clippedPerson: string | undefined;
        let cardConflict: string | undefined;
        for (const { atMs, people, decisions } of busyFrames(layout)) {
          const outlines = people.map((person) => ({
            ...person,
            boxes: silhouette(person, project),
          }));
          if (atMs === EVERYDAY_SCORE_MS) {
            expect(people).toHaveLength(12);
            expect(people.filter(({ helper }) => helper)).toHaveLength(2);
            expect(decisions).toBe(3);
            expect(people.filter(({ held }) => held)).toHaveLength(3);
            await view.rerender(
              scene(
                outlines.flatMap(({ id, boxes }) =>
                  boxes.map(({ left, top, width, height }, index) => {
                    const kind = index === 0 ? "body" : "hand";
                    return (
                      <div
                        aria-hidden="true"
                        key={`${id}/${kind}`}
                        data-testid={`placement-${kind}`}
                        style={{
                          position: "absolute",
                          left,
                          top,
                          width,
                          height,
                          background: kind === "body" ? "#c2e8ff" : "#ffb657",
                        }}
                      />
                    );
                  }),
                ),
              ),
            );
            const bodies = page.getByTestId("placement-body").elements();
            const hands = page.getByTestId("placement-hand").elements();
            expect(bodies.map((body) => body.getBoundingClientRect().height).sort()).toEqual([
              46, 46, 70, 70, 70, 70, 70, 70, 70, 70, 70, 70,
            ]);
            expect(hands).toHaveLength(3);
          }
          if (atMs === busy.durationMs) expect(people).toHaveLength(10);

          const stationary = outlines.filter(
            ({ state }) => state !== "walking" && state !== "arriving",
          );
          for (const [index, person] of stationary.entries()) {
            for (const other of stationary.slice(index + 1)) {
              if (person.boxes.some((a) => other.boxes.some((b) => overlaps(a, b)))) {
                personConflict ??= `${atMs} ms: ${person.name} / ${other.name}`;
              }
            }
            for (const place of places) {
              if (person.boxes.some((box) => overlaps(box, place.sign))) {
                signConflict ??= `${atMs} ms: ${person.name} / ${place.name}`;
              }
            }
          }
          for (const person of outlines) {
            if (!person.boxes.every(inViewport)) clippedPerson ??= `${atMs} ms: ${person.name}`;
          }
          const occupied = [...signs, ...roofReserves, ...outlines.flatMap(({ boxes }) => boxes)];
          const clearCards = cardSpace.filter(
            (box) => !occupied.some((other) => overlaps(box, other)),
          );
          const lowerCards = clearCards.filter(({ top }) => top >= HEIGHT / 2).length;
          const needed = decisions + people.filter(({ held }) => !held).length;
          if (lowerCards < decisions || clearCards.length < needed) {
            cardConflict ??= `${atMs} ms: ${clearCards.length}/${needed} cards, ${lowerCards}/${decisions} lower decision spaces`;
          }
        }
        expect
          .soft(roofConflicts, "Workshop slots clear the Workshop roof with raised hands")
          .toEqual([]);
        expect
          .soft(personConflict, "stationary silhouettes and hands have separate space")
          .toBeUndefined();
        expect
          .soft(signConflict, "stationary silhouettes and hands clear the landmark signs")
          .toBeUndefined();
        expect.soft(clippedPerson, "every observed person fits the viewport").toBeUndefined();
        expect.soft(cardConflict, "room for all decisions and ordinary text").toBeUndefined();
      } finally {
        await view.unmount();
      }
    } finally {
      themeController.setMode(previousMode);
      await page.viewport(viewport.width, viewport.height);
    }
  },
  20_000,
);
