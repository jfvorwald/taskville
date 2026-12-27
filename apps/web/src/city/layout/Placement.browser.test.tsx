import { Canvas, flushSync, type RootState } from "@react-three/fiber";
import type { ReactNode } from "react";
import {
  Box3,
  Color,
  DirectionalLight,
  Light,
  type Material,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  OrthographicCamera,
  Raycaster,
  Vector3,
  WebGLRenderTarget,
} from "three";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { EVERYDAY_SCORE_MS, loadMoment } from "../../../../../fixtures/moments/index.ts";
import { type Agent, attention } from "../../data/domain.ts";
import { createDataStore } from "../../data/store.ts";
import { createAnchorSource } from "../../overlays/host/index.ts";
import {
  cityPaletteFromTokens,
  createThemeController,
  resolveTokens,
  THEMES,
  ThemedCity,
  themeController,
} from "../../themes/core/index.ts";
import { ROLES } from "../agents/robot/geometry.ts";
import { materialsOf } from "../agents/robot/testRobot.ts";
import { CityScene } from "../buildings/CityScene.tsx";
import { setSharedEmissiveLevel } from "../buildings/materials.ts";
import { type BuildingPart, buildingParts, windowSites } from "../buildings/parts.ts";
import {
  FADE_MS,
  HAND_OVER_MS,
  RETURN_MS,
  type SubagentPhase,
} from "../crew/subagents/lifecycle.ts";
import { SubagentCrew } from "../crew/subagents/SubagentCrew.tsx";
import { handoverRadius, reachOf, workSpot } from "../crew/subagents/spots.ts";
import {
  isShown,
  LEAD,
  mount as mountCrew,
  partsOf,
  stateOf,
  sub,
  T,
  WORKING_MS,
} from "../crew/subagents/testScene.tsx";
import { createCrewTracker } from "../crew/subagents/tracker.ts";
import { CameraControls } from "../interaction/CameraControls.tsx";
import { CameraDriver } from "../interaction/CameraDriver.tsx";
import { cameraRig, createCameraRig } from "../interaction/cameraRig.ts";
import { createBuildingFader } from "../interaction/fade.ts";
import { createLightingController, type LightingController } from "../lighting/controller.ts";
import { DayNightLighting } from "../lighting/DayNightLighting.tsx";
import { DAY_EMISSIVE } from "../lighting/emissive.ts";
import { agentAnchorId } from "../movement/AgentLabels.tsx";
import { DEFAULT_ACTIVITY_AREAS } from "../movement/areas.ts";
import { CityAgents } from "../movement/CityAgents.tsx";
import { buildModels } from "../movement/models.ts";
import { createNavigator, type NavAgent, type NavIntent } from "../movement/navigator.ts";
import {
  buildCityLayout,
  CITY_CAMERA,
  type CityLayout,
  fitZoom,
  nodeById,
  projectToScreen,
} from "./index.ts";

// Busy imports the Git watcher only to name one synthetic source. Keep the same ID without
// loading the watcher's Node-only file and process APIs into Chromium.
vi.mock("../../../../../apps/engine/src/sources/git/watcher.ts", async () => {
  const { sha256Hex } = await import("../../../../../packages/domain/src/hash/index.ts");
  return { shortHash: (path: string) => sha256Hex(path).slice(0, 16) };
});

const WIDTH = 1440;
const HEIGHT = 900;
const busy = loadMoment("busy");
type ProjectPoint = (x: number, y: number, z: number) => { x: number; y: number };

type Person = Pick<NavAgent, "x" | "z"> & {
  id: string;
  name: string;
  helper: boolean;
  held: boolean;
  stationary: boolean;
  crew?: { parentId: string; phase: SubagentPhase; bot: Object3D };
};

const scopeAgent = (projectId: string, agentId: string) => JSON.stringify([projectId, agentId]);
const helperStops = busy.events.flatMap(({ atMs, stored }) =>
  stored.type === "agent.finished" && stored.agentId !== undefined
    ? [{ atMs, id: scopeAgent(stored.projectId, stored.agentId) }]
    : [],
);
const crewHome = RETURN_MS + HAND_OVER_MS;
const crewGone = crewHome + FADE_MS;
const returnChecks = helperStops.flatMap(({ atMs, id }) =>
  (
    [
      [0, "returning"],
      [RETURN_MS / 2, "returning"],
      [RETURN_MS, "handing_over"],
      [crewHome, "fading"],
      [crewHome + FADE_MS / 2, "fading"],
      [crewGone - 1, "fading"],
      [crewGone, "gone"],
    ] as const
  ).map(([after, phase]) => ({ id, atMs: atMs + after, after, phase })),
);

/** How long after its parent stops a helper may still be walking up to it. */
const HELPER_CATCH_UP_MS = 500;

function* busyFrames(
  layout: CityLayout,
  scene: RootState,
  store: ReturnType<typeof createDataStore>,
  anchors: ReturnType<typeof createAnchorSource>,
  clock: { now: number },
) {
  const navigator = createNavigator({ layout });
  const tracker = createCrewTracker();
  const startsAt = Date.parse(busy.startsAt);
  const beats = new Set(busy.events.map(({ atMs }) => atMs));
  const samples = new Set([
    0,
    ...beats,
    EVERYDAY_SCORE_MS,
    busy.durationMs,
    ...returnChecks.map(({ atMs }) => atMs),
  ]);
  for (let atMs = 100; atMs < busy.durationMs; atMs += 100) samples.add(atMs);
  const frames = new Set(samples);
  for (let atMs = 20; atMs < busy.durationMs; atMs += 20) frames.add(atMs);

  let roster = new Map<string, Pick<Person, "name" | "helper" | "held">>();
  let displayedByNavigator: string[] = [];
  let families: ReturnType<typeof tracker.sync> = [];
  let decisions = 0;
  // Where each helper was drawn a frame ago, and since when each parent has stood.
  const helperWas = new Map<string, { x: number; z: number }>();
  const stoodSince = new Map<string, number>();
  for (const atMs of [...frames].sort((a, b) => a - b)) {
    clock.now = startsAt + atMs;
    if (atMs >= 0) navigator.tick(atMs);
    if (atMs === 0 || beats.has(atMs)) {
      roster = new Map();
      displayedByNavigator = [];
      const crewAgents: Agent[] = [];
      const crewAttention: ReturnType<typeof attention>[number][] = [];
      decisions = 0;
      const intents: NavIntent[] = [];
      for (const [projectId, state] of Object.entries(busy.stateAt(atMs))) {
        const scope = (id: string) => scopeAgent(projectId, id);
        const agents = Object.values(state.agents);
        const records = attention(state, startsAt + atMs);
        crewAttention.push(
          ...records.map((record) => ({ ...record, agentId: scope(record.agentId) })),
        );
        decisions += records.filter(({ level }) => level === "needs_you").length;
        const held = new Set(
          records.filter(({ level }) => level === "needs_you").map(({ agentId }) => agentId),
        );
        for (const agent of agents) {
          const id = scope(agent.id);
          roster.set(id, {
            name: `${agent.displayName ?? "Unknown"} ${agent.firstSeenAt.slice(11, 19)}`,
            helper: agent.kind === "subagent",
            held: held.has(agent.id),
          });
          // Include finished agents. The crew tracker keeps their visible return and fade.
          crewAgents.push({
            ...agent,
            id,
            ...(agent.parentAgentId === undefined
              ? {}
              : { parentAgentId: scope(agent.parentAgentId) }),
          });
        }
        const models = buildModels(
          { agents, activity: state.activity, attention: records, teams: state.teams },
          DEFAULT_ACTIVITY_AREAS,
          () => ({ x: 0, y: 0, z: 0, heading: 0 }),
        );
        displayedByNavigator.push(...models.views.map(({ id }) => scope(id)));
        for (const intent of models.intents) {
          intents.push({
            ...intent,
            id: scope(intent.id),
            ...(intent.parentId === undefined ? {} : { parentId: scope(intent.parentId) }),
          });
        }
      }
      if (atMs >= 0) navigator.sync(intents, { place: atMs === 0 });
      // Replay pre-roll roster changes before the first visible frame so the opening helpers
      // have already been observed. The tracker here supplies phase/parent metadata only.
      families = tracker.sync(crewAgents, clock.now);
      flushSync(() => store.setState({ agents: crewAgents, attention: crewAttention }));
    }
    if (atMs < 0) continue;
    const people = new Map<string, Person>();
    for (const id of displayedByNavigator) {
      const person = roster.get(id);
      const agent = navigator.get(id);
      if (!person || !agent || agent.gone)
        throw new Error(`No placement for observed person ${id}`);
      anchors.setAnchor(agentAnchorId(id), [agent.x, 0, agent.z]);
      people.set(id, {
        ...person,
        id,
        x: agent.x,
        z: agent.z,
        stationary: agent.state !== "walking" && agent.state !== "arriving",
      });
    }
    // Keep one mounted crew through the entire minute. Advance it at 20 ms steps between
    // placement samples so the production formation can retain its footing through turns.
    scene.advance(atMs / 1000, false);
    const drawn = new Map<string, Object3D>();
    scene.scene.traverse((object) => {
      const id = object.userData.agentId;
      if (typeof id === "string" && isShown(object)) drawn.set(id, object);
    });
    for (const family of families) {
      const parent = people.get(family.parentId);
      if (!parent) throw new Error(`No placement for Busy crew parent ${family.parentId}`);
      if (!parent.stationary) stoodSince.delete(parent.id);
      else if (!stoodSince.has(parent.id)) stoodSince.set(parent.id, atMs);
      for (const { id } of family.members) {
        const bot = drawn.get(id);
        if (!bot) continue;
        const frame = tracker.frame(id, clock.now);
        const person = roster.get(id);
        if (!frame || !person) throw new Error(`No crew frame for ${id}`);
        const { x, z } = bot.getWorldPosition(new Vector3());
        // Still walking up to a parent that has only just stopped: that is its walk, not a stand.
        const was = helperWas.get(id);
        helperWas.set(id, { x, z });
        const since = stoodSince.get(parent.id);
        const catchingUp =
          since !== undefined &&
          atMs - since < HELPER_CATCH_UP_MS &&
          was !== undefined &&
          Math.hypot(x - was.x, z - was.z) > 1e-3;
        people.set(id, {
          ...person,
          id,
          x,
          z,
          stationary:
            parent.stationary &&
            !catchingUp &&
            frame.phase !== "walking_out" &&
            frame.phase !== "returning",
          crew: { parentId: parent.id, phase: frame.phase, bot },
        });
      }
    }
    yield { atMs, people: [...people.values()], decisions, drawn, sample: samples.has(atMs) };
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

function projectedCorners({ position, size }: BuildingPart, project: ProjectPoint) {
  return [-0.5, 0.5].flatMap((dx) =>
    [-0.5, 0.5].flatMap((dy) =>
      [-0.5, 0.5].map((dz) =>
        project(position.x + dx * size.x, position.y + dy * size.y, position.z + dz * size.z),
      ),
    ),
  );
}

function boxAround(points: ReadonlyArray<{ x: number; y: number }>): DOMRect {
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  return new DOMRect(
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
  );
}

function projectedPart(part: BuildingPart, project: ProjectPoint): DOMRect {
  return boxAround(projectedCorners(part, project));
}

/**
 * Whether a box reaches a part's outline on screen: the hull of its corners. The box around that
 * hull has four empty wedges, and someone beside the building can stand in one (M11.24).
 */
function reaches(box: DOMRect, part: BuildingPart, project: ProjectPoint): boolean {
  const points = projectedCorners(part, project).sort((a, b) => a.x - b.x || a.y - b.y);
  type Point = (typeof points)[number];
  const turn = (a: Point, b: Point, c: { x: number; y: number }) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const half = (from: Point[]) => {
    const chain: Point[] = [];
    for (const point of from) {
      while (chain.length > 1 && turn(chain.at(-2) as Point, chain.at(-1) as Point, point) <= 0)
        chain.pop();
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  const hull = [...half(points), ...half([...points].reverse())];
  const corners = [box.left, box.right].flatMap((x) =>
    [box.top, box.bottom].map((y) => ({ x, y })),
  );
  return (
    overlaps(box, boxAround(points)) &&
    hull.every((a, i) => {
      const b = hull[(i + 1) % hull.length] as Point;
      return corners.some((corner) => turn(a, b, corner) > 0);
    })
  );
}

function landmarkReserves(layout: CityLayout, project: ProjectPoint) {
  return layout.areas.map((area) => {
    const parts = buildingParts(area).filter(({ role }) => role === "roof" || role === "feature");
    const roof = parts.map((part) => projectedPart(part, project));
    return { id: area.id, parts, roof };
  });
}

function paintedSigns(layout: CityLayout, canvas: HTMLCanvasElement) {
  const viewport = canvas.getBoundingClientRect();
  return layout.areas.flatMap(({ name }) =>
    page
      .getByText(name, { exact: true })
      .elements()
      .flatMap((element) => {
        if (!(element instanceof HTMLElement) || element.hidden) return [];
        const { left, top, width, height } = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        if (width <= 0 || height <= 0 || style.visibility !== "visible") return [];
        return [
          {
            name,
            box: new DOMRect(left - viewport.left, top - viewport.top, width, height),
            fontSize: Number.parseFloat(style.fontSize),
          },
        ];
      }),
  );
}

async function afterSignPaint() {
  await document.fonts.ready;
  // Let ResizeObserver deliver the measured border boxes and the city paint their positions.
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

function signCollisions(signs: ReturnType<typeof paintedSigns>) {
  return signs.flatMap((sign, index) =>
    signs
      .slice(index + 1)
      .filter(({ box }) => overlaps(sign.box, box))
      .map(({ name, box }) => {
        const width = Math.min(sign.box.right, box.right) - Math.max(sign.box.left, box.left);
        const height = Math.min(sign.box.bottom, box.bottom) - Math.max(sign.box.top, box.top);
        return `${sign.name} / ${name} (${width.toFixed(1)} × ${height.toFixed(1)} px)`;
      }),
  );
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

function facadeProbe({ x, y, z }: BuildingPart["position"], halfPatch: number) {
  const camera = new OrthographicCamera(-halfPatch, halfPatch, halfPatch, -halfPatch, 0.1, 2);
  camera.position.set(x, y, z + 1);
  camera.lookAt(x, y, z);
  return camera;
}

function renderedBrightness(
  { gl, scene }: RootState,
  camera: OrthographicCamera,
  target: WebGLRenderTarget,
) {
  const pixels = new Uint8Array(target.width * target.height * 4);
  const previousTarget = gl.getRenderTarget();
  try {
    gl.setRenderTarget(target);
    gl.render(scene, camera);
    gl.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);
  } finally {
    gl.setRenderTarget(previousTarget);
  }
  const rgb = pixels.reduce((sum, value, index) => sum + (index % 4 === 3 ? 0 : value), 0);
  return rgb / (target.width * target.height * 3);
}

function checkDaylightDoorSpill(
  state: RootState,
  layout: CityLayout,
  lighting: LightingController,
) {
  const workshop = layout.areas.find(({ id }) => id === "workshop");
  const door = workshop && buildingParts(workshop).find(({ role }) => role === "door");
  if (!door) throw new Error("Missing Workshop door face");
  // Sample the face one quarter of its width from the center, away from the luminous strip.
  const panel = facadeProbe(
    { ...door.position, x: door.position.x + door.size.x / 4 },
    door.size.x / 10,
  );
  const center = facadeProbe(door.position, door.size.x / 40);
  const target = new WebGLRenderTarget(4, 4);
  const setting = lighting.getSetting();
  try {
    const day = renderedBrightness(state, panel, target);
    const dayCenter = renderedBrightness(state, center, target);
    flushSync(() => setSharedEmissiveLevel(0));
    const dark = renderedBrightness(state, panel, target);
    const darkCenter = renderedBrightness(state, center, target);
    expect
      .soft(
        day,
        `Workshop door face under the day rig: ${dark.toFixed(1)} → ${day.toFixed(1)} (door center +${(dayCenter - darkCenter).toFixed(1)})`,
      )
      .toBeGreaterThan(dark);

    // Calibrate after observing the rig, so an unpublished day level cannot pass at full glow.
    flushSync(() => setSharedEmissiveLevel(DAY_EMISSIVE));
    const calibrated = renderedBrightness(state, panel, target);
    expect.soft(day, "day rig matches the calibrated daylight level").toBeCloseTo(calibrated, 0);
  } finally {
    // Return control of the shared level to the real lighting publisher.
    flushSync(() => lighting.setSetting("always-night"));
    flushSync(() => lighting.setSetting(setting));
    target.dispose();
  }
}

function checkPlazaFooting({ scene }: RootState, layout: CityLayout) {
  const ground = scene.getObjectByName("ground");
  const center = nodeById(layout, layout.plazaNodeId);
  const edge = layout.graph.edges.find(
    ({ from, to }) => from === layout.plazaNodeId || to === layout.plazaNodeId,
  );
  const approach = edge && nodeById(layout, edge.from === layout.plazaNodeId ? edge.to : edge.from);
  if (!ground || !center || !approach) throw new Error("Missing drawn plaza or its crossing");
  const heightAt = (along: number) => {
    const x = center.x + (approach.x - center.x) * along;
    const z = center.z + (approach.z - center.z) * along;
    const ray = new Raycaster(new Vector3(x, 2, z), new Vector3(0, -1, 0));
    const hit = ray.intersectObject(ground, true)[0];
    if (!hit) throw new Error("Missing rendered plaza surface");
    return hit.point.y;
  };
  const paving = heightAt(0.5);
  const raised = Math.max(heightAt(0), heightAt(0.125)) - paving;
  expect
    .soft(raised, `plaza safe stop and crossing rise ${raised.toFixed(3)} m above their pavement`)
    .toBeLessThanOrEqual(0.02);
}

it.each(["day", "night"] as const)(
  "reserves Busy placement at 1440 × 900 by %s",
  async (mode) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const previousMode = themeController.store.getState().mode;
    const theme = themeController.theme();
    const palette = cityPaletteFromTokens(resolveTokens(theme, mode));
    const layout = buildCityLayout();
    const lighting = createLightingController({
      theme: themeController,
      now: () => Date.parse(busy.startsAt) + EVERYDAY_SCORE_MS,
      timeZone: "UTC",
      initialSetting: mode === "day" ? "always-day" : "always-night",
    });
    let sceneState: (() => RootState) | undefined;
    let crewScene: RootState | undefined;
    const clock = { now: Date.parse(busy.startsAt) };
    const store = createDataStore({ now: () => clock.now });
    const anchors = createAnchorSource();
    let firstFrame = 0;
    let firstLampDraw: { frame: number; color: Color } | undefined;
    const scene = (silhouettes?: ReactNode) => (
      <div style={{ position: "fixed", inset: 0 }}>
        <Canvas
          dpr={1}
          frameloop="demand"
          onCreated={({ get, gl, scene }) => {
            sceneState = get;
            if (mode !== "day") return;
            const lamp = scene
              .getObjectByName("scenery")
              ?.children.find(
                (object) => object instanceof Mesh && object.material instanceof MeshBasicMaterial,
              );
            if (!lamp) throw new Error("Missing the rendered street lamp heads");
            // Capture the color used by the first real draw before any later calibration.
            firstFrame = gl.info.render.frame + 1;
            const onAfterRender = lamp.onAfterRender;
            lamp.onAfterRender = (...args) => {
              const [renderer, , , , material] = args;
              if (material instanceof MeshBasicMaterial) {
                firstLampDraw = {
                  frame: renderer.info.render.frame,
                  color: material.color.clone(),
                };
              }
              lamp.onAfterRender = onAfterRender;
              onAfterRender.apply(lamp, args);
            };
          }}
        >
          <CityScene layout={layout} palette={palette} />
          <DayNightLighting controller={lighting} start={false} />
        </Canvas>
        {/* Advance the mounted crew independently of the city paint used by the sign checks. */}
        <div aria-hidden="true" style={{ position: "absolute", width: 1, height: 1, opacity: 0 }}>
          <Canvas
            frameloop="never"
            onCreated={(state) => {
              crewScene = state;
            }}
          >
            <SubagentCrew store={store} anchors={anchors} />
          </Canvas>
        </div>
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
            expect(crewScene).toBeDefined();
            expect(state?.scene.background).toEqual(
              new Color(resolveTokens(theme, mode)["--tv-scene-bg"]),
            );
            const sun = state?.scene.children.find((part) => part instanceof DirectionalLight);
            expect(sun?.intensity).toBeCloseTo(lighting.state().sunIntensity);
          },
          { timeout: 10_000 },
        );
        const state = sceneState?.();
        if (!state) throw new Error("Default city camera is missing");
        if (!crewScene) throw new Error("Busy crew scene is missing");
        const lights: Light[] = [];
        state.scene.traverse((object) => {
          if (object instanceof Light) lights.push(object);
        });
        expect
          .soft(
            lights.map(({ type }) => type).sort(),
            `${mode} light budget (${lights.map(({ name }) => name).join(", ")})`,
          )
          .toEqual(["DirectionalLight", "HemisphereLight"]);
        if (mode === "day") {
          expect
            .soft(firstLampDraw?.frame, "street lamps draw on the first frame")
            .toBe(firstFrame);
          expect
            .soft(firstLampDraw?.color, "street lamp color on the first daylight draw")
            .toEqual(new Color(palette.lampGlow).multiplyScalar(DAY_EMISSIVE));
          checkDaylightDoorSpill(state, layout, lighting);
          checkPlazaFooting(state, layout);
        }

        const { camera } = state;
        camera.updateMatrixWorld();
        const project: ProjectPoint = (x, y, z) => {
          const point = new Vector3(x, y, z).project(camera);
          return { x: ((point.x + 1) * WIDTH) / 2, y: ((1 - point.y) * HEIGHT) / 2 };
        };

        await afterSignPaint();
        const signs = paintedSigns(layout, state.gl.domElement);
        expect(signs.map(({ name }) => name)).toEqual(layout.areas.map(({ name }) => name));
        for (const { name, box } of signs) expect(inViewport(box), name).toBe(true);
        expect(signCollisions(signs), "desktop place signs have separate space").toEqual([]);

        const roofs = landmarkReserves(layout, project);
        const workshop = roofs.find(({ id }) => id === "workshop");
        if (!workshop) throw new Error("No Workshop landmark");
        expect(roofs).toHaveLength(6);
        const roofReserves = roofs
          .filter(({ id }) => id === "workshop" || id === "test_lab" || id === "review")
          .flatMap(({ roof }) => roof);
        const workSignConflicts = layout.slots.flatMap((slot) => {
          const [body, hand] = silhouette({ ...slot, helper: false, held: true }, project);
          return signs.flatMap(({ name, box }) => [
            ...(overlaps(body, box) ? [`${slot.id} body / ${name}`] : []),
            ...(overlaps(hand, box) ? [`${slot.id} raised hand / ${name}`] : []),
          ]);
        });
        const workshopSlots = layout.slots.filter(({ areaId }) => areaId === "workshop");
        expect(workshopSlots.length).toBeGreaterThan(0);
        const roofConflicts = workshopSlots
          .filter((slot) =>
            silhouette({ ...slot, helper: false, held: true }, project).some((box) =>
              workshop.parts.some((part) => reaches(box, part, project)),
            ),
          )
          .map(({ id }) => id);

        let personConflict: string | undefined;
        let signConflict: string | undefined;
        let clippedPerson: string | undefined;
        let cardConflict: string | undefined;
        const helperConflicts = new Map<string, string>();
        let movementOverlaps = 0;
        let firstMovementOverlap: string | undefined;
        let returnContacts = 0;
        const door = handoverRadius(0);
        const returnStart = new Map<string, number>();
        const doorDistances = new Map<string, { atMs: number; distance: number }>();
        expect(helperStops.map(({ atMs }) => atMs)).toEqual([42_000, 46_000]);
        for (const { atMs, people, decisions, drawn, sample } of busyFrames(
          layout,
          crewScene,
          store,
          anchors,
          clock,
        )) {
          for (const helper of people) {
            const phase = helper.crew?.phase;
            if (phase !== "handing_over" && phase !== "fading") continue;
            const parent = people.find(({ id }) => id === helper.crew?.parentId);
            if (!parent) throw new Error(`Missing parent for ${helper.name}`);
            const distance = Math.hypot(helper.x - parent.x, helper.z - parent.z);
            const key = `${helper.name} ${phase}`;
            const previous = doorDistances.get(key);
            if (!previous || Math.abs(distance - door) > Math.abs(previous.distance - door)) {
              doorDistances.set(key, { atMs, distance });
            }
          }
          if (!sample) continue;
          const outlines = people.map((person) => ({
            ...person,
            boxes: silhouette(person, project),
          }));
          if (atMs === EVERYDAY_SCORE_MS) {
            expect(people).toHaveLength(12);
            const helpers = people.filter(({ helper }) => helper);
            expect(helpers).toHaveLength(2);
            const parentIds = new Set(helpers.map(({ crew }) => crew?.parentId));
            expect(parentIds.size).toBe(2);
            for (const helper of helpers) {
              const parent = people.find(({ id }) => id === helper.crew?.parentId);
              expect(helper.crew?.phase, helper.name).toBe("working");
              if (!parent || !helper.crew) throw new Error(`Missing parent for ${helper.name}`);
              expect(
                Math.hypot(helper.x - parent.x, helper.z - parent.z),
                helper.name,
              ).toBeGreaterThan(door);
              const labelAnchor = anchors.getAnchor(agentAnchorId(helper.id));
              expect(labelAnchor?.[0], `${helper.name} label x`).toBeCloseTo(helper.x);
              expect(labelAnchor?.[2], `${helper.name} label z`).toBeCloseTo(helper.z);
            }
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

          for (const check of returnChecks.filter((check) => check.atMs === atMs)) {
            const helper = people.find(({ id }) => id === check.id);
            if (check.phase === "gone") {
              expect(drawn.get(check.id), `${check.id} after the fade`).toBeUndefined();
              continue;
            }
            expect(helper?.crew?.phase, `${atMs} ms: ${check.id}`).toBe(check.phase);
            const parent = people.find(({ id }) => id === helper?.crew?.parentId);
            if (!helper?.crew || !parent) throw new Error(`No return placement for ${check.id}`);
            const label = `${atMs} ms: ${helper.name} ${check.phase}`;
            const distance = Math.hypot(helper.x - parent.x, helper.z - parent.z);
            const bot = helper.crew.bot;
            const { collar, cube } = partsOf(bot);
            expect(cube.visible, `${label} result cube`).toBe(check.phase !== "fading");
            if (check.phase === "returning") {
              const startDistance = returnStart.get(helper.id);
              if (startDistance === undefined) {
                returnStart.set(helper.id, distance);
                expect.soft(distance, `${label} starts away from the door`).toBeGreaterThan(door);
              } else {
                expect.soft(distance, `${label} approaches the parent`).toBeLessThan(startDistance);
              }
            }
            if (check.phase === "fading") {
              const expectedOpacity = 1 - (check.after - crewHome) / FADE_MS;
              const shell = materialsOf(bot)[ROLES.indexOf("shell")];
              for (const material of [shell, collar.material as Material]) {
                expect
                  .soft(material?.opacity, `${label} body opacity`)
                  .toBeCloseTo(expectedOpacity, 1);
              }
            }
          }

          for (const [index, person] of outlines.entries()) {
            for (const other of outlines.slice(index + 1)) {
              if (!person.boxes.some((a) => other.boxes.some((b) => overlaps(a, b)))) continue;
              const parentPair =
                person.crew?.parentId === other.id
                  ? person
                  : other.crew?.parentId === person.id
                    ? other
                    : undefined;
              const collision = `${atMs} ms: ${person.name} / ${other.name}`;
              const phase = parentPair?.crew?.phase;
              // The return brings the helper to its own parent's door for intentional contact.
              if (phase === "returning" || phase === "handing_over" || phase === "fading") {
                returnContacts++;
                continue;
              }
              if (!person.stationary || !other.stationary) {
                movementOverlaps++;
                firstMovementOverlap ??= collision;
                continue;
              }
              if (parentPair === undefined) {
                personConflict ??= collision;
              } else if (
                parentPair.crew?.phase === "working" &&
                !helperConflicts.has(parentPair.id)
              ) {
                helperConflicts.set(parentPair.id, collision);
              }
            }
            if (!person.stationary) continue;
            for (const sign of signs) {
              if (person.boxes.some((box) => overlaps(box, sign.box))) {
                signConflict ??= `${atMs} ms: ${person.name} / ${sign.name}`;
              }
            }
          }
          for (const person of outlines) {
            if (!person.boxes.every(inViewport)) clippedPerson ??= `${atMs} ms: ${person.name}`;
          }
          const occupied = [
            ...signs.map(({ box }) => box),
            ...roofReserves,
            ...outlines.flatMap(({ boxes }) => boxes),
          ];
          const clearCards = cardSpace.filter(
            (box) => !occupied.some((other) => overlaps(box, other)),
          );
          const lowerCards = clearCards.filter(({ top }) => top >= HEIGHT / 2).length;
          const needed = decisions + people.filter(({ held }) => !held).length;
          if (lowerCards < decisions || clearCards.length < needed) {
            cardConflict ??= `${atMs} ms: ${clearCards.length}/${needed} cards, ${lowerCards}/${decisions} lower decision spaces`;
          }
        }
        console.info(
          `Busy ${mode} sampled ${movementOverlaps} overlaps involving movement (${firstMovementOverlap ?? "none"}) and ${returnContacts} intentional parent contacts.`,
        );
        expect(doorDistances.size, "both helpers hand over and fade").toBe(4);
        for (const [phase, { atMs, distance }] of doorDistances) {
          const measurement = `${atMs} ms: ${phase} ${distance.toFixed(3)} m from its parent`;
          console.info(`Busy ${mode} largest door deviation for ${measurement}.`);
          expect.soft(Math.abs(distance - door), measurement).toBeLessThanOrEqual(0.1);
        }
        expect
          .soft(roofConflicts, "Workshop slots clear the Workshop roof with raised hands")
          .toEqual([]);
        expect
          .soft(workSignConflicts, "every work slot clears the painted signs with a raised hand")
          .toEqual([]);
        expect
          .soft(personConflict, "stationary silhouettes and hands have separate space")
          .toBeUndefined();
        expect
          .soft([...helperConflicts.values()], "working helpers clear their own parents")
          .toEqual([]);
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

it.each([540, 640, 768])(
  "keeps visible compact place signs readable and separate at %i × 900",
  async (width) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const layout = buildCityLayout();
    let sceneState: (() => RootState) | undefined;
    await page.viewport(width, HEIGHT);
    try {
      const view = await render(
        <div style={{ position: "fixed", inset: 0 }}>
          <Canvas
            dpr={1}
            frameloop="demand"
            onCreated={({ get }) => {
              sceneState = get;
            }}
          >
            <CityScene layout={layout} />
          </Canvas>
        </div>,
      );
      try {
        await vi.waitFor(
          () => {
            const state = sceneState?.();
            expect(state?.camera).toBeInstanceOf(OrthographicCamera);
            expect(state?.size.width).toBe(width);
            expect(state?.size.height).toBe(HEIGHT);
            expect(state?.gl.info.render.frame ?? 0).toBeGreaterThan(0);
          },
          { timeout: 10_000 },
        );
        const canvas = sceneState?.().gl.domElement;
        if (!canvas) throw new Error("Missing compact city canvas");
        await afterSignPaint();
        const signs = paintedSigns(layout, canvas);
        expect(
          signs.map(({ name }) => name),
          `painted landmark names at ${width} × ${HEIGHT}`,
        ).toEqual(layout.areas.map(({ name }) => name));
        for (const { name, box, fontSize } of signs) {
          expect(fontSize, name).toBeGreaterThanOrEqual(14);
          expect(box.left, name).toBeGreaterThanOrEqual(0);
          expect(box.right, name).toBeLessThanOrEqual(width);
          expect(box.top, name).toBeGreaterThanOrEqual(0);
          expect(box.bottom, name).toBeLessThanOrEqual(HEIGHT);
        }
        expect(signCollisions(signs)).toEqual([]);
      } finally {
        await view.unmount();
      }
    } finally {
      await page.viewport(viewport.width, viewport.height);
    }
  },
  20_000,
);

it("keeps fully framed landmark signs visible after four keyboard turns in either direction", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const layout = buildCityLayout();
  let sceneState: (() => RootState) | undefined;
  cameraRig.reset();
  await page.viewport(WIDTH, HEIGHT);
  try {
    const view = await render(
      <div style={{ position: "fixed", inset: 0 }}>
        <Canvas
          dpr={1}
          frameloop="never"
          onCreated={({ get }) => {
            sceneState = get;
          }}
        >
          <CityScene layout={layout} />
          <CameraDriver />
        </Canvas>
        <CameraControls
          surface="browser"
          mode="live"
          selectors={{
            counts: { subscribe: () => () => {}, getSnapshot: () => ({ active: 0, needsYou: 0 }) },
          }}
          selection={{ selectedId: null, select: () => {} }}
          anchors={createAnchorSource()}
          intents={{ available: true, run: () => {} }}
          settings={{ get: (_key, fallback) => fallback, set: () => {} }}
        />
      </div>,
    );
    try {
      await vi.waitFor(
        () => {
          expect(sceneState?.().camera).toBeInstanceOf(OrthographicCamera);
          expect(sceneState?.().size).toMatchObject({ width: WIDTH, height: HEIGHT });
        },
        { timeout: 10_000 },
      );
      const state = sceneState?.();
      if (!state) throw new Error("Missing empty city scene");
      await afterSignPaint();
      let time = 0;
      const draw = () => state.advance(++time / 60);
      const pressEnter = async (name: string) => {
        const button = page.getByRole("button", { name, exact: true }).element();
        if (!(button instanceof HTMLButtonElement)) throw new Error(`Missing ${name} button`);
        button.focus();
        await userEvent.keyboard("{Enter}");
        draw();
      };
      const signs = () => paintedSigns(layout, state.gl.domElement);
      draw();
      expect(signs().map(({ name }) => name)).toEqual(layout.areas.map(({ name }) => name));
      for (const [button, azimuth, id] of [
        ["Turn left", -60, "archives"],
        ["Turn right", 60, "workshop"],
      ] as const) {
        for (let turn = 0; turn < 4; turn++) await pressEnter(button);
        expect(cameraRig.getSnapshot().azimuthOffset).toBe(azimuth);
        const area = layout.areas.find((area) => area.id === id);
        if (!area) throw new Error(`Missing ${id} landmark`);
        const { name } = area;
        const landmark = state.scene.getObjectByName(`building-${id}`);
        if (!landmark) throw new Error(`Missing ${name} geometry`);
        const world = new Box3().setFromObject(landmark, true);
        expect(world.isEmpty(), name).toBe(false);
        const clip = new Box3();
        for (const x of [world.min.x, world.max.x]) {
          for (const y of [world.min.y, world.max.y]) {
            for (const z of [world.min.z, world.max.z]) {
              clip.expandByPoint(new Vector3(x, y, z).project(state.camera));
            }
          }
        }
        const frustum = new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1));
        expect(frustum.containsBox(clip), `${name} geometry is fully in frame`).toBe(true);
        const sign = signs().find((sign) => sign.name === name);
        expect.soft(sign, `${name} sign is painted after ${button} × 4`).toBeDefined();
        if (sign) expect.soft(inViewport(sign.box), `${name} sign fits on screen`).toBe(true);
        if (azimuth < 0) {
          await pressEnter("Reset view");
          expect(cameraRig.isDefault()).toBe(true);
          expect(signs().map(({ name }) => name)).toEqual(layout.areas.map(({ name }) => name));
        }
      }
    } finally {
      await view.unmount();
    }
  } finally {
    cameraRig.reset();
    await page.viewport(viewport.width, viewport.height);
  }
}, 20_000);

it("updates place signs inside the viewport on the first frame of a pan", async () => {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const layout = buildCityLayout();
  const rig = createCameraRig();
  let sceneState: (() => RootState) | undefined;
  await page.viewport(WIDTH, HEIGHT);
  try {
    const view = await render(
      <div style={{ position: "fixed", inset: 0 }}>
        <Canvas
          dpr={1}
          frameloop="never"
          onCreated={({ get }) => {
            sceneState = get;
          }}
        >
          {/* CityRoot mounts the city's signs before the interaction layer's camera driver. */}
          <CityScene layout={layout} />
          <CameraDriver rig={rig} />
        </Canvas>
      </div>,
    );
    try {
      await vi.waitFor(() => expect(sceneState?.().camera).toBeInstanceOf(OrthographicCamera), {
        timeout: 10_000,
      });
      const state = sceneState?.();
      const camera = state?.camera;
      if (!state || !(camera instanceof OrthographicCamera)) throw new Error("Missing city camera");
      await afterSignPaint();
      state.advance(1);
      const signs = await Promise.all(
        layout.areas.map(async ({ name }) => {
          const locator = page.getByText(name, { exact: true });
          await expect.element(locator).toBeVisible();
          const sign = locator.element();
          if (!(sign instanceof HTMLElement)) throw new Error(`Missing HTML sign for ${name}`);
          return sign;
        }),
      );
      const review = signs.find((sign) => sign.textContent === "Review");
      if (!review) throw new Error("Missing Review sign");
      const viewportBox = state.gl.domElement.getBoundingClientRect();
      const before = review.getBoundingClientRect();
      // Put the unadjusted anchor just inside the right edge, leaving less than half a sign.
      const target = viewportBox.right - before.width / 4;
      const offset = (before.left + before.width / 2 - target) / camera.zoom;
      const pan = new Vector3(offset, 0, 0).applyQuaternion(camera.quaternion);
      const destination = camera.position.clone().add(pan);
      const beforePan = state.gl.info.render.frame;
      rig.panBy(pan.x, pan.z);
      state.advance(1 + 1 / 60);
      expect(state.gl.info.render.frame).toBe(beforePan + 1);
      expect(camera.position.distanceTo(destination)).toBeLessThan(1e-6);
      const after = review.getBoundingClientRect();
      expect
        .soft(
          review.hidden || Math.abs(after.left - before.left) > 1,
          `Review follows the pan in one frame (left ${before.left.toFixed(1)} → ${after.left.toFixed(1)} px)`,
        )
        .toBe(true);
      for (const sign of signs) {
        if (sign.hidden) continue;
        const box = sign.getBoundingClientRect();
        expect.soft(box.left, sign.textContent).toBeGreaterThanOrEqual(viewportBox.left);
        expect.soft(box.right, sign.textContent).toBeLessThanOrEqual(viewportBox.right);
        expect.soft(box.top, sign.textContent).toBeGreaterThanOrEqual(viewportBox.top);
        expect.soft(box.bottom, sign.textContent).toBeLessThanOrEqual(viewportBox.bottom);
      }
    } finally {
      await view.unmount();
    }
  } finally {
    await page.viewport(viewport.width, viewport.height);
  }
}, 20_000);

it.each([
  { name: "Review", neighbors: ["Dispatch", "Workshop"] },
  // The dome is narrower at the top than its projected box.
  { name: "Test Lab", neighbors: ["Archives"] },
])(
  "hides the $name sign on the first frame its landmark leaves the viewport",
  async ({ name: placeName, neighbors }) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const layout = buildCityLayout();
    const rig = createCameraRig();
    let sceneState: (() => RootState) | undefined;
    await page.viewport(WIDTH, HEIGHT);
    try {
      const view = await render(
        <div style={{ position: "fixed", inset: 0 }}>
          <Canvas
            dpr={1}
            frameloop="never"
            onCreated={({ get }) => {
              sceneState = get;
            }}
          >
            <CityScene layout={layout} />
            <CameraDriver rig={rig} />
          </Canvas>
        </div>,
      );
      try {
        await vi.waitFor(
          () => {
            expect(sceneState?.().camera).toBeInstanceOf(OrthographicCamera);
            expect(sceneState?.().size).toMatchObject({ width: WIDTH, height: HEIGHT });
          },
          { timeout: 10_000 },
        );
        const state = sceneState?.();
        const camera = state?.camera;
        const place = layout.areas.find(({ name }) => name === placeName);
        if (!state || !(camera instanceof OrthographicCamera) || !place) {
          throw new Error(`Missing ${placeName} landmark or city camera`);
        }
        await afterSignPaint();
        const fittedZoom = camera.zoom;
        rig.zoomBy(3);
        state.advance(1);
        expect(camera.zoom).toBeCloseTo(3 * fittedZoom);

        const project: ProjectPoint = (x, y, z) => {
          const point = new Vector3(x, y, z).project(camera);
          return { x: ((1 + point.x) * WIDTH) / 2, y: ((1 - point.y) * HEIGHT) / 2 };
        };
        const mesh = state.scene.getObjectByName(`building-${place.id}`)?.children[0];
        if (!(mesh instanceof Mesh)) throw new Error(`Missing ${placeName} mesh`);
        const vertices = mesh.geometry.getAttribute("position");
        const renderedTop = () => {
          let top = Infinity;
          for (let i = 0; i < vertices.count; i++)
            top = Math.min(top, project(vertices.getX(i), vertices.getY(i), vertices.getZ(i)).y);
          return top;
        };
        const signFor = (name: string) =>
          paintedSigns(layout, state.gl.domElement).find((sign) => sign.name === name);

        // Camera pans stay on the ground, so scale by the screen-up vector's horizontal component.
        const right = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
        const up = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
        up.y = 0;
        const pan = (left: number, down: number) => {
          const offset = right
            .clone()
            .multiplyScalar(left / camera.zoom)
            .addScaledVector(up, down / (camera.zoom * up.lengthSq()));
          rig.panBy(offset.x, offset.z);
        };
        const { cx, cz } = place.footprint;
        pan(project(cx, 0, cz).x - WIDTH * 0.8, HEIGHT - 2 - renderedTop());
        state.advance(1 + 1 / 60);
        expect(renderedTop()).toBeCloseTo(HEIGHT - 2);
        const before = signFor(placeName);
        expect(
          before && inViewport(before.box),
          `${placeName} sign fits before its landmark leaves`,
        ).toBe(true);

        const beforePan = state.gl.info.render.frame;
        pan(0, 4);
        state.advance(1 + 2 / 60);
        expect(state.gl.info.render.frame).toBe(beforePan + 1);
        expect(renderedTop(), `every part of ${placeName} is below the viewport`).toBeCloseTo(
          HEIGHT + 2,
        );

        const frame = new DOMRect(0, 0, WIDTH, HEIGHT);
        for (const name of neighbors) {
          const area = layout.areas.find((area) => area.name === name);
          if (!area) throw new Error(`Missing ${name} landmark`);
          expect(
            buildingParts(area).some((part) => overlaps(projectedPart(part, project), frame)),
            `${name} still intersects the viewport`,
          ).toBe(true);
          const sign = signFor(name);
          expect(sign && inViewport(sign.box), `${name} sign still fits`).toBe(true);
        }
        expect(
          signFor(placeName)?.box.toJSON(),
          `${placeName} sign is hidden on the first fully offscreen frame`,
        ).toBeUndefined();
      } finally {
        await view.unmount();
      }
    } finally {
      await page.viewport(viewport.width, viewport.height);
    }
  },
  20_000,
);

it("keeps the rendered doorway glow responsive while the facade fades and after it returns", async () => {
  const layout = buildCityLayout();
  const area = layout.areas.find(({ id }) => id === "workshop");
  const accent = area && buildingParts(area).find(({ role, glow }) => role === "trim" && glow > 0);
  if (!area || !accent) throw new Error("Missing Workshop doorway accent");
  // Sample a patch inside the actual luminous trim from close range with nearby lights out of view.
  const probe = facadeProbe(accent.position, Math.min(accent.size.x, accent.size.y) / 4);
  let sceneState: (() => RootState) | undefined;
  const view = await render(
    <div style={{ width: 320, height: 240 }}>
      <Canvas
        dpr={1}
        frameloop="demand"
        onCreated={({ get }) => {
          sceneState = get;
        }}
      >
        <CityScene layout={layout} />
      </Canvas>
    </div>,
  );
  const fader = createBuildingFader({ sites: windowSites(layout) });
  const target = new WebGLRenderTarget(4, 4);
  try {
    await vi.waitFor(
      () => expect(sceneState?.().scene.getObjectByName("buildings")).toBeDefined(),
      { timeout: 10_000 },
    );
    const state = sceneState?.();
    const buildings = state?.scene.getObjectByName("buildings");
    if (!state || !buildings) throw new Error("Missing rendered city buildings");
    fader.bind(buildings);
    const brightnessAt = (level: number) => {
      flushSync(() => setSharedEmissiveLevel(level));
      return renderedBrightness(state, probe, target);
    };
    const glowResponse = () => {
      const dark = brightnessAt(0);
      return brightnessAt(1) - dark;
    };

    const solid = glowResponse();
    expect(solid, "solid Workshop responds to the real glow level").toBeGreaterThan(4);
    fader.update(1, (id) => id === area.id);
    expect(fader.opacityOf(area.id)).toBeGreaterThan(0);
    expect(fader.opacityOf(area.id)).toBeLessThan(1);
    const faded = glowResponse();
    expect
      .soft(
        faded,
        `faded Workshop still responds to the real glow level (solid response: ${solid.toFixed(1)})`,
      )
      .toBeGreaterThan(4);
    expect.soft(faded, "the translucent facade dims the visible glow").toBeLessThan(solid);
    fader.update(1, () => false);
    expect(fader.opacityOf(area.id)).toBe(1);
    expect(glowResponse(), "restored Workshop recovers the original glow").toBeCloseTo(solid);
  } finally {
    fader.dispose();
    target.dispose();
    await view.unmount();
    setSharedEmissiveLevel(1);
  }
}, 20_000);

it("keeps each Workshop skylight bright enough to read in default daylight", async () => {
  const layout = buildCityLayout();
  const workshop = layout.areas.find(({ id }) => id === "workshop");
  if (!workshop) throw new Error("Missing Workshop");
  const bays = buildingParts(workshop).filter(({ shape }) => shape === "sawtooth");
  expect(bays).toHaveLength(3);
  const theme = createThemeController({ themes: THEMES });
  const lighting = createLightingController({
    theme,
    now: () => Date.UTC(2026, 11, 23, 12),
    timeZone: "UTC",
  });
  let sceneState: (() => RootState) | undefined;
  const view = await render(
    <div style={{ width: WIDTH, height: HEIGHT }}>
      <Canvas
        dpr={1}
        frameloop="demand"
        onCreated={({ get }) => {
          sceneState = get;
        }}
      >
        <ThemedCity controller={theme} />
        <DayNightLighting controller={lighting} start={false} />
      </Canvas>
    </div>,
  );
  try {
    await vi.waitFor(() => expect(sceneState?.().gl.info.render.frame ?? 0).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    const state = sceneState?.();
    if (!state) throw new Error("Missing rendered city");
    const { gl, scene, camera } = state;
    // Read the onscreen framebuffer so the samples include the renderer's tone mapping and sRGB.
    gl.render(scene, camera);
    const context = gl.getContext();
    const pixels = new Uint8Array(WIDTH * HEIGHT * 4);
    context.readPixels(0, 0, WIDTH, HEIGHT, context.RGBA, context.UNSIGNED_BYTE, pixels);
    for (const [index, { position, size }] of bays.entries()) {
      // The east face is the glazing beneath the sloping overhang. Sample its interior so that
      // the overhang, narrow mullions and antialiasing along the edges cannot dominate the result.
      const brightness = [-0.18, 0, 0.18].flatMap((rise) =>
        [-0.3, -0.16, -0.04, 0.08, 0.21, 0.32].map((along) => {
          const point = new Vector3(
            position.x + size.x / 2,
            position.y + rise * size.y,
            position.z + along * size.z,
          ).project(camera);
          const x = Math.floor(((point.x + 1) * WIDTH) / 2);
          const y = Math.floor(((point.y + 1) * HEIGHT) / 2);
          const offset = (y * WIDTH + x) * 4;
          return (
            0.2126 * pixels[offset] + 0.7152 * pixels[offset + 1] + 0.0722 * pixels[offset + 2]
          );
        }),
      );
      brightness.sort((a, b) => a - b);
      const upperQuartile = brightness[Math.floor(brightness.length * 0.75)];
      // The study's bright pane interiors are around 220 on this display-space scale.
      expect
        .soft(upperQuartile, `Workshop skylight ${index + 1} daylight brightness`)
        .toBeGreaterThanOrEqual(175);
    }
  } finally {
    await view.unmount();
    setSharedEmissiveLevel(1);
  }
}, 20_000);

it("lights the solid doorway jambs at Dispatch and Review", async () => {
  const layout = buildCityLayout();
  const probes = ["dispatch", "review"].map((id) => {
    const area = layout.areas.find((area) => area.id === id);
    if (!area) throw new Error(`Missing ${id} building`);
    const parts = buildingParts(area);
    const door = parts.find(({ role }) => role === "door");
    if (!door) throw new Error(`Missing ${area.name} door`);
    const frame = parts.find(
      ({ role, position, size }) =>
        role === "trim" &&
        position.x === door.position.x &&
        Math.abs(position.z - door.position.z) < door.size.z &&
        size.x > door.size.x &&
        size.y >= door.size.y,
    );
    if (!frame) throw new Error(`Missing ${area.name} door surround`);
    // Look straight at the jamb, halfway between the panel edge and the outside of the frame.
    // The patch is at door mid-height, above the horizontal spill and clear of both glass strips.
    const halfJamb = (frame.size.x - door.size.x) / 4;
    const position = {
      ...door.position,
      x: door.position.x + door.size.x / 2 + halfJamb,
      z: frame.position.z + frame.size.z / 2,
    };
    return { name: area.name, probe: facadeProbe(position, halfJamb / 2) };
  });
  const previousMode = themeController.store.getState().mode;
  const palette = cityPaletteFromTokens(resolveTokens(themeController.theme(), "day"));
  const lighting = createLightingController({
    theme: themeController,
    initialSetting: "always-day",
  });
  let sceneState: (() => RootState) | undefined;
  const view = await render(
    <div style={{ width: 320, height: 240 }}>
      <Canvas
        dpr={1}
        frameloop="demand"
        onCreated={({ get }) => {
          sceneState = get;
        }}
      >
        <CityScene layout={layout} palette={palette} />
        <DayNightLighting controller={lighting} start={false} />
      </Canvas>
    </div>,
  );
  const target = new WebGLRenderTarget(4, 4);
  try {
    await vi.waitFor(() => expect(sceneState?.().gl.info.render.frame ?? 0).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    const state = sceneState?.();
    if (!state) throw new Error("Missing rendered city");
    const lit = probes.map((sample) => ({
      ...sample,
      on: renderedBrightness(state, sample.probe, target),
    }));
    flushSync(() => setSharedEmissiveLevel(0));
    for (const { name, probe, on } of lit) {
      const off = renderedBrightness(state, probe, target);
      expect
        .soft(on, `${name} solid jamb brightness ${off.toFixed(2)} → ${on.toFixed(2)}`)
        .toBeGreaterThan(off);
    }
  } finally {
    target.dispose();
    await view.unmount();
    themeController.setMode(previousMode);
    setSharedEmissiveLevel(1);
  }
}, 20_000);

it("casts doorway light onto the wall on both sides at Dispatch and Review", async () => {
  const layout = buildCityLayout();
  const probes = ["dispatch", "review"].flatMap((id) => {
    const area = layout.areas.find((area) => area.id === id);
    if (!area) throw new Error(`Missing ${id} building`);
    const parts = buildingParts(area);
    const door = parts.find(({ role }) => role === "door");
    const wall = parts.find(({ role }) => role === "body");
    if (!door || !wall) throw new Error(`Missing ${area.name} door or wall`);
    const frame = parts.find(({ shape }) => shape === "door-frame") ?? door;
    const wallFront = wall.position.z + wall.size.z / 2;
    return ([-1, 1] as const).map((side) => {
      const name = `${area.name} ${side < 0 ? "west" : "east"} wall beside the door`;
      const outerJamb = side * (frame.position.x - door.position.x) + frame.size.x / 2;
      const wallEdge = side * (wall.position.x - door.position.x) + wall.size.x / 2;
      if (wallEdge <= outerJamb) throw new Error(`Missing exposed ${name}`);
      const halfPatch = Math.min(0.04, (wallEdge - outerJamb) / 4);
      // Review's east jamb sits close to the building corner. Fit the patch on solid wall.
      const distance = Math.max(
        outerJamb + 2 * halfPatch,
        Math.min(0.75, wallEdge - 2 * halfPatch),
      );
      const probe = facadeProbe(
        { ...door.position, x: door.position.x + side * distance, z: wallFront },
        halfPatch,
      );
      return { id, name, wallFront, probe };
    });
  });
  const previousMode = themeController.store.getState().mode;
  const palette = cityPaletteFromTokens(resolveTokens(themeController.theme(), "day"));
  const lighting = createLightingController({
    theme: themeController,
    initialSetting: "always-day",
  });
  let sceneState: (() => RootState) | undefined;
  const view = await render(
    <div style={{ width: 320, height: 240 }}>
      <Canvas
        dpr={1}
        frameloop="demand"
        onCreated={({ get }) => {
          sceneState = get;
        }}
      >
        <CityScene layout={layout} palette={palette} />
        <DayNightLighting controller={lighting} start={false} />
      </Canvas>
    </div>,
  );
  const target = new WebGLRenderTarget(4, 4);
  try {
    await vi.waitFor(() => expect(sceneState?.().gl.info.render.frame ?? 0).toBeGreaterThan(0), {
      timeout: 10_000,
    });
    const state = sceneState?.();
    if (!state) throw new Error("Missing rendered city");
    const lit = probes.map(({ id, name, probe, wallFront }) => {
      const ray = new Raycaster(probe.position, new Vector3(0, 0, -1));
      const [hit] = ray.intersectObject(state.scene, true);
      expect(hit?.object.parent?.name, name).toBe(`building-${id}`);
      expect(hit?.point.z, `${name} is exposed at the wall depth`).toBeCloseTo(wallFront, 1);
      return { name, probe, on: renderedBrightness(state, probe, target) };
    });
    flushSync(() => setSharedEmissiveLevel(0));
    for (const { name, probe, on } of lit) {
      const off = renderedBrightness(state, probe, target);
      expect
        .soft(on, `${name} brightness ${off.toFixed(2)} → ${on.toFixed(2)}`)
        .toBeGreaterThan(off);
    }
  } finally {
    target.dispose();
    await view.unmount();
    themeController.setMode(previousMode);
    setSharedEmissiveLevel(1);
  }
}, 20_000);

it("gives a Workshop parent and its first three helpers distinct projected space", async () => {
  const previousViewport = { width: window.innerWidth, height: window.innerHeight };
  const layout = buildCityLayout();
  const parent = layout.slots.find(({ areaId }) => areaId === "workshop");
  if (!parent) throw new Error("Missing Workshop workstation");
  const helpers = ["first-helper", "second-helper", "third-helper"];
  const ids = [LEAD.id, ...helpers];
  const snapshot = stateOf([LEAD, ...helpers.map((id) => sub(id, LEAD.id))]);
  let now = 0;
  const store = createDataStore({ now: () => now });
  store.getState().reset(snapshot.projectId);
  store.getState().applySnapshotState({
    ...snapshot,
    activity: {
      [LEAD.id]: {
        agentId: LEAD.id,
        activity: "implementing",
        since: T,
        heuristic: false,
        openSessionCount: 1,
      },
    },
  });
  const anchors = createAnchorSource();
  let sceneState: (() => RootState) | undefined;
  const drawnPeople = () => {
    const people = new Map<string, Object3D>();
    sceneState?.().scene.traverse((object) => {
      const id = object.userData.agentId;
      if (ids.includes(id)) people.set(id, object);
    });
    return people;
  };
  await page.viewport(WIDTH, HEIGHT);
  try {
    const view = await render(
      <div style={{ position: "fixed", inset: 0 }}>
        <Canvas
          dpr={1}
          frameloop="never"
          onCreated={({ get }) => {
            sceneState = get;
          }}
        >
          <CityScene layout={layout} />
          <CityAgents surface="browser" store={store} anchors={anchors} reducedMotion />
          <SubagentCrew store={store} anchors={anchors} />
        </Canvas>
      </div>,
    );
    try {
      await vi.waitFor(
        () => {
          expect(sceneState?.().camera).toBeInstanceOf(OrthographicCamera);
          expect(sceneState?.().size).toMatchObject({ width: WIDTH, height: HEIGHT });
          expect(drawnPeople().size).toBe(4);
        },
        { timeout: 10_000 },
      );
      const state = sceneState?.();
      if (!state) throw new Error("Missing crew scene");
      now = WORKING_MS;
      state.advance(1);
      state.camera.updateMatrixWorld();
      const people = drawnPeople();
      const bodies = ids.map((id) => {
        const bot = people.get(id);
        if (!bot || !isShown(bot)) throw new Error(`Missing drawn person ${id}`);
        const { x, y, z } = bot.getWorldPosition(new Vector3());
        const helper = id !== LEAD.id;
        if (!helper) {
          expect(x).toBeCloseTo(parent.x);
          expect(z).toBeCloseTo(parent.z);
        }
        const [body] = silhouette({ x, z, helper, held: false }, (px, _py, pz) => {
          const point = new Vector3(px, y, pz).project(state.camera);
          return { x: ((point.x + 1) * WIDTH) / 2, y: ((1 - point.y) * HEIGHT) / 2 };
        });
        return { name: helper ? id : "parent", body };
      });

      const collisions = bodies.flatMap(({ name, body }, index) =>
        bodies.slice(index + 1).flatMap(({ name: other, body: b }) => {
          if (!overlaps(body, b)) return [];
          const dx = b.left + b.width / 2 - (body.left + body.width / 2);
          const dy = b.bottom - body.bottom;
          return [`${name} / ${other}: feet offset (${dx.toFixed(1)}, ${dy.toFixed(1)}) px`];
        }),
      );
      expect(collisions).toEqual([]);
    } finally {
      await view.unmount();
    }
  } finally {
    await page.viewport(previousViewport.width, previousViewport.height);
  }
}, 20_000);

it("keeps the mounted crew on the ground at Review's outer workstation", async () => {
  const { bounds, slots } = buildCityLayout();
  const parent = slots.find(({ id }) => id === "review:3");
  if (!parent) throw new Error("Missing Review's outer workstation");
  const helpers = ["first-helper", "second-helper", "third-helper"];
  const crew = await mountCrew([LEAD, ...helpers.map((id) => sub(id, LEAD.id))], {
    anchor: [parent.x, 0, parent.z],
  });
  try {
    await crew.frames(1);
    crew.clock.now = WORKING_MS;
    await crew.frames(1);
    for (const [index, id] of helpers.entries()) {
      const bot = crew.bot(id);
      if (!bot || !isShown(bot)) throw new Error(`Missing drawn ${id}`);
      const position = crew.at(bot);
      const { angle, radius } = workSpot(index, reachOf(0), parent);
      expect
        .soft(position.x, `${id} uses the Review parent anchor`)
        .toBeCloseTo(parent.x + Math.sin(angle) * radius, 6);
      expect
        .soft(position.z, `${id} uses the Review parent anchor`)
        .toBeCloseTo(parent.z + Math.cos(angle) * radius, 6);
      const { boots } = partsOf(bot);
      expect(boots).toHaveLength(2);
      const body = new Box3();
      for (const boot of boots) body.expandByObject(boot, true);
      const edge = Math.min(
        body.min.x - bounds.minX,
        bounds.maxX - body.max.x,
        body.min.z - bounds.minZ,
        bounds.maxZ - body.max.z,
      );
      expect.soft(edge, `${id} boots clearance from the ground edge`).toBeGreaterThanOrEqual(0);
    }
  } finally {
    await crew.unmount();
  }
}, 20_000);

it("moves the rendered Dispatch ground shadow as the daylight key turns", async () => {
  const layout = buildCityLayout();
  const footprint = layout.areas.find(({ id }) => id === "dispatch")?.footprint;
  if (!footprint) throw new Error("Missing Dispatch footprint");
  const at = (hour: number) => Date.UTC(2026, 0, 15, hour);
  const previousMode = themeController.store.getState().mode;
  const lighting = createLightingController({
    theme: themeController,
    now: () => at(8),
    timeZone: "UTC",
  });
  let sceneState: (() => RootState) | undefined;
  const view = await render(
    <div style={{ width: 320, height: 240 }}>
      <Canvas
        dpr={1}
        frameloop="never"
        onCreated={({ get }) => {
          sceneState = get;
        }}
      >
        <CityScene layout={layout} />
        <DayNightLighting controller={lighting} start={false} />
      </Canvas>
    </div>,
  );
  const target = new WebGLRenderTarget(4, 4);
  try {
    await vi.waitFor(
      () => {
        const state = sceneState?.();
        expect(state?.scene.getObjectByName("ground-light")).toBeDefined();
        expect(state?.scene.children.some((object) => object instanceof DirectionalLight)).toBe(
          true,
        );
      },
      { timeout: 10_000 },
    );
    const state = sceneState?.();
    const groundLight = state?.scene.getObjectByName("ground-light");
    const dispatch = state?.scene.getObjectByName("building-dispatch");
    const sun = state?.scene.children.find((object) => object instanceof DirectionalLight);
    if (!state || !groundLight || !dispatch || !sun) throw new Error("Missing drawn daylight city");

    // Compare three patches on the paving behind the beacon, away from the door spill.
    const { cx, cz, halfX, halfZ } = footprint;
    const z = cz - halfZ - 1;
    const points = {
      west: new Vector3(cx - halfX - 0.85, 0.1, z),
      east: new Vector3(cx + halfX + 0.85, 0.1, z),
      north: new Vector3(cx, 0.1, z),
    };
    const readShadow = (point: Vector3) => {
      const probe = new OrthographicCamera(-0.12, 0.12, 0.12, -0.12, 0.1, 2);
      probe.up.set(0, 0, -1);
      probe.position.set(point.x, 1, point.z);
      probe.lookAt(point.x, 0, point.z);
      const shaded = renderedBrightness(state, probe, target);
      groundLight.visible = false;
      try {
        const bare = renderedBrightness(state, probe, target);
        expect(bare, "probe sees the paving").toBeGreaterThan(0);
        return (bare - shaded) / bare;
      } finally {
        groundLight.visible = true;
      }
    };
    for (const [hour, shadedSide, clearSide] of [
      [8, "east", "west"],
      [12, "north", "east"],
      [16, "west", "east"],
    ] as const) {
      flushSync(() => lighting.setTime(at(hour)));
      state.advance(hour);
      const towardSun = sun.position.clone().sub(sun.target.position).normalize();
      for (const [side, inShadow] of [
        [shadedSide, true],
        [clearSide, false],
      ] as const) {
        const ray = new Raycaster(points[side], towardSun);
        expect(
          ray.intersectObject(dispatch, true).length > 0,
          `${hour}:00 key ray from ${side}`,
        ).toBe(inShadow);
      }
      const shaded = readShadow(points[shadedSide]);
      const clear = readShadow(points[clearSide]);
      expect
        .soft(
          shaded,
          `${hour}:00 ${shadedSide} attenuation ${shaded.toFixed(3)} vs ${clearSide} ${clear.toFixed(3)}`,
        )
        .toBeGreaterThan(clear);
    }
  } finally {
    target.dispose();
    await view.unmount();
    themeController.setMode(previousMode);
    setSharedEmissiveLevel(1);
  }
}, 20_000);

it("preserves the supplied city layout fit through driver zoom, reset and resize", async () => {
  const previousViewport = { width: window.innerWidth, height: window.innerHeight };
  const layout = buildCityLayout();
  const enlargedLayout = (scale: number): CityLayout => {
    const { minX, maxX, minZ, maxZ } = layout.bounds;
    return {
      ...layout,
      bounds: { minX: minX * scale, maxX: maxX * scale, minZ: minZ * scale, maxZ: maxZ * scale },
    };
  };
  const wide = enlargedLayout(2);
  const smaller = enlargedLayout(1.5);
  const rig = createCameraRig();
  let sceneState: (() => RootState) | undefined;
  const stage = (supplied: CityLayout) => (
    <div style={{ position: "fixed", inset: 0 }}>
      <Canvas
        dpr={1}
        frameloop="never"
        onCreated={({ get }) => {
          sceneState = get;
        }}
      >
        <CityScene layout={supplied} />
        <CameraDriver rig={rig} />
      </Canvas>
    </div>
  );
  await page.viewport(WIDTH, HEIGHT);
  try {
    const view = await render(stage(wide));
    try {
      await vi.waitFor(() => expect(sceneState?.().camera).toBeInstanceOf(OrthographicCamera), {
        timeout: 10_000,
      });
      const state = sceneState?.();
      if (!state) throw new Error("Missing custom city camera");
      let time = 0;
      const checkFit = (supplied: CityLayout, multiplier: number, label: string) => {
        state.advance(++time);
        const { camera, size } = sceneState?.() ?? state;
        camera.updateMatrixWorld();
        const corner = new Vector3(supplied.bounds.maxX, 0, supplied.bounds.minZ);
        const expectedZoom = fitZoom(size, CITY_CAMERA, supplied) * multiplier;
        const expectedX = projectToScreen(corner, expectedZoom, size, CITY_CAMERA).x;
        const actualX = ((corner.project(camera).x + 1) * size.width) / 2;
        expect.soft(actualX, label).toBeCloseTo(expectedX, 2);
      };

      checkFit(wide, 1, "initial custom layout right corner");
      rig.zoomBy(1.25);
      checkFit(wide, 1.25, "right corner after user zoom");
      rig.reset();
      checkFit(wide, 1, "right corner after reset");
      await view.rerender(stage(smaller));
      checkFit(smaller, 1, "right corner after a same-size layout change");
      await page.viewport(1200, 800);
      await vi.waitFor(() =>
        expect(sceneState?.().size).toMatchObject({ width: 1200, height: 800 }),
      );
      checkFit(smaller, 1, "right corner after viewport resize");
    } finally {
      await view.unmount();
    }
  } finally {
    await page.viewport(previousViewport.width, previousViewport.height);
  }
}, 20_000);
