// M11.14: one clearance property for every parked stop and every arrival at an overflow place.
// Positions and walks come from the real navigator. Body and scenery sizes are read from the
// elements the real AgentBlock and Scenery components return, so no size is copied here.
// Shared roads between places are not covered (M11.16).
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { type BufferGeometry, Color } from "three";
import { describe, expect, it, vi } from "vitest";
import { AgentBlock } from "../../../src/city/agents/AgentBlock.tsx";
import type { AgentView } from "../../../src/city/agents/types.ts";
import type { CityMaterials } from "../../../src/city/buildings/materials.ts";
import { Scenery } from "../../../src/city/buildings/Scenery.tsx";
import {
  AREA_IDS,
  type AreaId,
  buildCityLayout,
  nodeById,
} from "../../../src/city/layout/index.ts";
import {
  createNavigator,
  type NavAgent,
  type NavIntent,
  type Navigator,
} from "../../../src/city/movement/navigator.ts";

// There is no canvas here; only the returned elements are read, never a frame.
vi.mock("@react-three/fiber", () => ({ useFrame: () => {} }));

const MIN_SPACING = 0.7;
// Bodies are about half a meter wide.
const WALKING_PAST = 0.55;
const OVERFLOW_PLACES = 12;
const STEP_MS = 10;
const EPSILON = 1e-9;

const layout = buildCityLayout();
const plazaNodes = layout.graph.nodes.filter(({ kind }) => kind === "plaza");
const areaName = (id: AreaId) => layout.areas.find((area) => area.id === id)?.name ?? id;
const stations = (id: AreaId) => layout.slots.filter(({ areaId }) => areaId === id).length;

/** A box mesh in the space of the component that returned it. */
interface Box {
  x: number;
  y: number;
  z: number;
  halfX: number;
  halfY: number;
  halfZ: number;
}

interface ElementProps {
  children?: ReactNode;
  geometry?: BufferGeometry;
  position?: [number, number, number];
  visible?: boolean;
  items?: ReadonlyArray<{
    x: number;
    y: number;
    z: number;
    scale?: number | { x: number; y: number; z: number };
  }>;
}

/** Every mesh in an element tree, instanced ones included. Hidden props are skipped. */
function boxes(node: ReactNode, offset = [0, 0, 0]): Box[] {
  if (Array.isArray(node)) return node.flatMap((child) => boxes(child, offset));
  if (!isValidElement<ElementProps>(node) || node.props.visible === false) return [];
  const { children, geometry, items, position = [0, 0, 0] } = node.props;
  const at = offset.map((value, i) => value + position[i]);
  const out: Box[] = [];
  if (geometry) {
    geometry.computeBoundingBox();
    const bounds = geometry.boundingBox;
    if (!bounds) throw new Error("Geometry without bounds");
    const half = {
      x: (bounds.max.x - bounds.min.x) / 2,
      y: (bounds.max.y - bounds.min.y) / 2,
      z: (bounds.max.z - bounds.min.z) / 2,
    };
    for (const item of items ?? [{ x: at[0], y: at[1], z: at[2] }]) {
      const given = "scale" in item && item.scale !== undefined ? item.scale : 1;
      const scale = typeof given === "number" ? { x: given, y: given, z: given } : given;
      out.push({
        x: item.x,
        y: item.y,
        z: item.z,
        halfX: half.x * scale.x,
        halfY: half.y * scale.y,
        halfZ: half.z * scale.z,
      });
    }
  }
  return [...out, ...boxes(children, at)];
}

function Probe({ run }: { run: () => void }) {
  run();
  return null;
}

function render(build: () => ReactNode): Box[] {
  let tree: ReactNode;
  const run = () => {
    tree = build();
  };
  renderToString(createElement(Probe, { run }));
  return boxes(tree);
}

const bodyParts = render(() => {
  const agent: AgentView = {
    id: "body",
    kind: "session",
    activity: "idle" as AgentView["activity"],
    placement: { x: 0, y: 0, z: 0, heading: 0 },
  };
  return AgentBlock({ agent, localLabel: false });
});
const body = {
  halfWidth: Math.max(...bodyParts.map((part) => Math.abs(part.x) + part.halfX)),
  halfDepth: Math.max(...bodyParts.map((part) => Math.abs(part.z) + part.halfZ)),
  height: Math.max(...bodyParts.map((part) => part.y + part.halfY)),
};

interface Solid {
  name: string;
  cx: number;
  cz: number;
  halfX: number;
  halfZ: number;
}

// Only the lamp cap color is read from the materials; no size depends on them.
const tinted = { color: new Color() };
const materials = { lambert: { accent: tinted, roof: tinted } } as unknown as CityMaterials;
const sceneryBoxes = render(() => Scenery({ layout, materials }));

/** The widest part, below head height, of the lamp or tree standing at each layout position. */
function standing(kind: string, positions: ReadonlyArray<{ x: number; z: number }>): Solid[] {
  return positions.map(({ x, z }) => {
    const parts = sceneryBoxes.filter(
      (part) => part.x === x && part.z === z && part.y - part.halfY < body.height,
    );
    if (parts.length === 0) throw new Error(`No drawn ${kind} at (${x}, ${z})`);
    return {
      name: `${kind} at (${x}, ${z})`,
      cx: x,
      cz: z,
      halfX: Math.max(...parts.map((part) => part.halfX)),
      halfZ: Math.max(...parts.map((part) => part.halfZ)),
    };
  });
}

// Buildings stand for the walls and the Security gate, as in the walk edge test.
const solids: Solid[] = [
  ...layout.areas.map(({ name, footprint }) => ({ name: `${name} building`, ...footprint })),
  ...standing("lamp", layout.props.lamps),
  ...standing("tree", layout.props.trees),
  ...layout.breakSites.flatMap((site) =>
    site.props.map(({ kind, x, z, halfX, halfZ }) => ({
      name: `${site.id} ${kind} at (${x}, ${z})`,
      cx: x,
      cz: z,
      halfX,
      halfZ,
    })),
  ),
];

/** How far the body, turned to its heading, reaches into a footprint. Negative when apart. */
function overlap(walker: NavAgent, solid: Solid): number {
  const forward = [Math.sin(walker.heading), Math.cos(walker.heading)];
  const right = [forward[1], -forward[0]];
  const reach = (half: number[], axis: number[], u: number[], v: number[]) =>
    half[0] * Math.abs(u[0] * axis[0] + u[1] * axis[1]) +
    half[1] * Math.abs(v[0] * axis[0] + v[1] * axis[1]);
  return Math.min(
    ...[[1, 0], [0, 1], forward, right].map((axis) => {
      const apart = Math.abs((walker.x - solid.cx) * axis[0] + (walker.z - solid.cz) * axis[1]);
      return (
        reach([body.halfWidth, body.halfDepth], axis, right, forward) +
        reach([solid.halfX, solid.halfZ], axis, [1, 0], [0, 1]) -
        apart
      );
    }),
  );
}

function workers(area: AreaId, count: number): NavIntent[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${area} ${index + 1}`,
    area,
    rest: "working",
  }));
}

function person(navigator: Navigator, id: string): NavAgent {
  const found = navigator.get(id);
  if (!found) throw new Error(`Missing ${id}`);
  return found;
}

interface Stop {
  name: string;
  agent: NavAgent;
  x: number;
  z: number;
}

/** Places the crew and names each stop, checking that every one of them is really parked. */
function park(navigator: Navigator, crew: NavIntent[]): Stop[] {
  navigator.sync(crew, { place: true });
  navigator.tick(0);
  const waiting = new Map<AreaId, number>();
  return crew.map(({ id, area, breakSpot }) => {
    const agent = person(navigator, id);
    expect(agent.onTheWay, id).toBe(false);
    let name: string;
    if (area === null) {
      const node = plazaNodes[breakSpot?.kind === "plaza" ? breakSpot.index : -1];
      expect(agent, id).toMatchObject({ x: node.x, z: node.z, queued: false });
      name = `plaza spot ${node.id}`;
    } else if (agent.queued) {
      const place = (waiting.get(area) ?? 0) + 1;
      waiting.set(area, place);
      name = `${areaName(area)} overflow ${place}`;
    } else {
      const slot = layout.slots.find((s) => s.id === agent.slotId);
      expect(slot?.areaId, id).toBe(area);
      expect(agent, id).toMatchObject({ x: slot?.x, z: slot?.z });
      name = `${areaName(area)} workstation ${(slot?.index ?? -1) + 1} (${slot?.id})`;
    }
    return { name, agent, x: agent.x, z: agent.z };
  });
}

const at = ({ x, z }: { x: number; z: number }) => `(${x.toFixed(3)}, ${z.toFixed(3)})`;

describe("parked clearance", () => {
  it("keeps every workstation, overflow place and plaza spot 0.70 m apart at once", () => {
    const crew: NavIntent[] = [
      ...AREA_IDS.flatMap((area) => workers(area, stations(area) + OVERFLOW_PLACES)),
      ...plazaNodes.map(
        (node, index): NavIntent => ({
          id: node.id,
          area: null,
          rest: "idle",
          breakSpot: { kind: "plaza", index },
        }),
      ),
    ];
    const stops = park(createNavigator({ layout }), crew);
    expect(stops).toHaveLength(
      layout.slots.length + AREA_IDS.length * OVERFLOW_PLACES + plazaNodes.length,
    );

    const offenders = stops.flatMap((a, index) =>
      stops.slice(index + 1).flatMap((b) => {
        const distance = Math.hypot(a.x - b.x, a.z - b.z);
        return distance < MIN_SPACING - EPSILON
          ? [`${a.name} ${at(a)} / ${b.name} ${at(b)}: ${distance.toFixed(3)} m`]
          : [];
      }),
    );
    expect(offenders, `${offenders.length} pairs too close:\n${offenders.join("\n")}`).toEqual([]);

    const { minX, maxX, minZ, maxZ } = layout.bounds;
    const reach = Math.max(body.halfWidth, body.halfDepth);
    const offEdge = stops.filter(
      ({ x, z }) => x - reach < minX || x + reach > maxX || z - reach < minZ || z + reach > maxZ,
    );
    expect(offEdge.map((stop) => `${stop.name} ${at(stop)} reaches past the ground`)).toEqual([]);
  });
});

it("keeps every parked body out of the buildings, lamps, trees and break furniture", () => {
  const crew = AREA_IDS.flatMap((area) => workers(area, stations(area) + OVERFLOW_PLACES));
  const inside = park(createNavigator({ layout }), crew).flatMap((stop) =>
    solids
      .filter((solid) => overlap(stop.agent, solid) > EPSILON)
      .map((solid) => `${stop.name} ${at(stop)} in the ${solid.name}`),
  );
  expect(inside).toEqual([]);
});

describe("waiting lines", () => {
  // Distance alone lets a line stand at another building's door, where a viewer reads it as that
  // building's line.
  it.each(AREA_IDS)("keeps the first six people waiting for %s in front of it", (area) => {
    const own = layout.areas.find(({ id }) => id === area)?.footprint;
    if (!own) throw new Error(`Missing ${area}`);
    const gap = (stop: Stop, { cx, cz, halfX, halfZ }: typeof own) =>
      Math.hypot(
        Math.max(0, Math.abs(stop.x - cx) - halfX),
        Math.max(0, Math.abs(stop.z - cz) - halfZ),
      );
    const line = park(createNavigator({ layout }), workers(area, stations(area) + 6)).slice(
      stations(area),
    );
    expect(line).toHaveLength(6);
    const offenders = line.flatMap((stop) => {
      const nearest = layout.areas.reduce((a, b) =>
        gap(stop, b.footprint) < gap(stop, a.footprint) ? b : a,
      );
      // The camera looks from the south and east, so those are the visible sides.
      const inFront = stop.x > own.cx + own.halfX || stop.z > own.cz + own.halfZ;
      return [
        ...(nearest.id === area
          ? []
          : [`${stop.name} ${at(stop)} stands nearer to ${nearest.name}`]),
        ...(inFront ? [] : [`${stop.name} ${at(stop)} stands behind its building`]),
      ];
    });
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("arrival clearance", () => {
  it("reads the agent and every lamp and tree from the drawn components", () => {
    expect(body.halfWidth).toBeGreaterThan(body.halfDepth);
    expect(body.height).toBeGreaterThan(0);
    expect(solids.length).toBeGreaterThan(
      layout.areas.length + layout.props.lamps.length + layout.props.trees.length,
    );
  });

  it.each(
    AREA_IDS.flatMap((area) =>
      Array.from({ length: OVERFLOW_PLACES }, (_, i) => ({
        area,
        name: areaName(area),
        place: i + 1,
      })),
    ),
  )("walks into $name overflow $place clear of people and scenery", ({ area, place }) => {
    const anchorId = layout.areas.find(({ id }) => id === area)?.anchorId ?? "";
    const anchor = nodeById(layout, anchorId);
    if (!anchor) throw new Error(`Missing anchor for ${area}`);
    const crew = [
      ...workers(area, stations(area) + place - 1),
      // Full as in the parked case: every workstation and overflow place of the others.
      ...AREA_IDS.filter((other) => other !== area).flatMap((other) =>
        workers(other, stations(other) + OVERFLOW_PLACES),
      ),
    ];
    const lane = 0.3; // The navigator's default, also used to spot the arrival at the anchor.
    const navigator = createNavigator({ layout });
    const stops = park(navigator, crew);
    const incoming: NavIntent = { id: "incoming", area, rest: "working" };
    navigator.sync([...crew, incoming]);
    const walker = person(navigator, incoming.id);
    expect(walker).toMatchObject({ onTheWay: true, queued: true, slotId: null });

    const samples: NavAgent[] = [{ ...walker }];
    for (let now = STEP_MS; walker.onTheWay && now <= 90_000; now += STEP_MS) {
      navigator.tick(now);
      samples.push({ ...walker });
    }
    expect(walker).toMatchObject({ onTheWay: false, queued: true, state: "waiting" });
    for (const { name, agent, x, z } of stops) expect(agent, name).toMatchObject({ x, z });

    // The centerline passes through the anchor, so the body is then within one lane offset of
    // it, plus what it walks in one sample (under 0.05 m).
    const near = lane + 0.05;
    const gap = (sample: NavAgent) => Math.hypot(sample.x - anchor.x, sample.z - anchor.z);
    const first = samples.findIndex((sample) => gap(sample) <= near);
    expect(first, "the walk reaches the destination anchor").toBeGreaterThanOrEqual(0);
    let entry = first;
    for (let i = first; i < samples.length && gap(samples[i]) <= near; i++) {
      if (gap(samples[i]) < gap(samples[entry])) entry = i;
    }
    const approach = samples.slice(entry);

    const label = `${areaName(area)} overflow ${place}`;
    const offenders: string[] = [];
    for (const stop of stops) {
      let closest = { distance: Infinity, sample: approach[0] };
      for (const sample of approach) {
        const distance = Math.hypot(sample.x - stop.x, sample.z - stop.z);
        if (distance < closest.distance) closest = { distance, sample };
      }
      if (closest.distance < MIN_SPACING - EPSILON)
        offenders.push(
          `${label}: passes ${stop.name} at ${closest.distance.toFixed(3)} m, walker at ${at(closest.sample)}`,
        );
    }
    for (const solid of solids) {
      let worst = { depth: -Infinity, sample: approach[0] };
      for (const sample of approach) {
        const depth = overlap(sample, solid);
        if (depth > worst.depth) worst = { depth, sample };
      }
      if (worst.depth >= 0)
        offenders.push(
          `${label}: body touches ${solid.name}, overlap ${worst.depth.toFixed(3)} m, walker at ${at(worst.sample)}`,
        );
    }
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

// A break crosses the city past the plaza, where anyone may be standing.
it.each(
  layout.breakSites.flatMap(({ id: site, spots }) =>
    plazaNodes.map((held) => ({ site, door: held.id, held, spots })),
  ),
)("walks to the $site clear of someone standing at $door", ({ held, spots }) => {
  const visitor: NavIntent = {
    id: "visitor",
    area: null,
    rest: "idle",
    breakSpot: { kind: "plaza", index: plazaNodes.indexOf(held) },
  };
  const close: string[] = [];
  for (const slot of layout.slots) {
    const crew: NavIntent[] = Array.from({ length: slot.index + 1 }, (_, index) => ({
      id: `${index}`,
      area: slot.areaId,
      rest: "working",
    }));
    const walkerId = `${slot.index}`;
    for (const { id, nodeId } of spots) {
      const navigator = createNavigator({ layout });
      navigator.sync([visitor, ...crew], { place: true });
      navigator.tick(0);
      const standing = navigator.get("visitor");
      const walker = navigator.get(walkerId);
      if (!standing || !walker) throw new Error("Missing agent");
      expect(standing).toMatchObject({ x: held.x, z: held.z });
      expect(walker.slotId).toBe(slot.id);
      navigator.sync([
        visitor,
        ...crew.map((intent) =>
          intent.id === walkerId
            ? { ...intent, rest: "idle" as const, breakSpot: { kind: "site" as const, nodeId } }
            : intent,
        ),
      ]);
      let nearest = Infinity;
      for (let now = 100; walker.onTheWay && now <= 60_000; now += 100) {
        navigator.tick(now);
        nearest = Math.min(nearest, Math.hypot(walker.x - standing.x, walker.z - standing.z));
      }
      expect(walker.onTheWay, `${slot.id} reaches ${id}`).toBe(false);
      if (nearest < MIN_SPACING) close.push(`${slot.id} to ${id}: ${nearest.toFixed(2)} m`);
    }
  }
  expect(close).toEqual([]);
});

// Someone called elsewhere steps out of the line and goes back along its aisle.
it.each(["dispatch", "workshop", "review"] as const)(
  "leaves the %s line without walking through the people ahead",
  (id) => {
    const seats = stations(id);
    const close: string[] = [];
    for (const to of AREA_IDS.filter((other) => other !== id)) {
      for (let place = 1; place < OVERFLOW_PLACES; place++) {
        const everyone: NavIntent[] = Array.from({ length: seats + place + 1 }, (_, index) => ({
          id: `${index}`,
          area: id,
          rest: "working",
        }));
        const navigator = createNavigator({ layout });
        navigator.sync(everyone, { place: true });
        navigator.tick(0);
        const leaver = navigator.get(`${seats + place}`);
        const ahead = everyone
          .slice(seats, seats + place)
          .map((intent) => navigator.get(intent.id));
        if (!leaver) throw new Error("Missing agent");
        navigator.sync(
          everyone.map((intent) => (intent.id === leaver.id ? { ...intent, area: to } : intent)),
        );
        expect(
          ahead.filter((other) => other?.onTheWay),
          "nobody ahead has a reason to move",
        ).toEqual([]);
        let nearest = Infinity;
        for (let now = 50; leaver.onTheWay && now <= 60_000; now += 50) {
          navigator.tick(now);
          for (const other of ahead) {
            if (!other) throw new Error("Missing agent");
            nearest = Math.min(nearest, Math.hypot(leaver.x - other.x, leaver.z - other.z));
          }
        }
        expect(leaver.onTheWay, `${id} place ${place + 1} reaches ${to}`).toBe(false);
        if (nearest < WALKING_PAST) {
          close.push(`place ${place + 1} to ${to}: ${nearest.toFixed(2)} m`);
        }
      }
    }
    expect(close).toEqual([]);
  },
);

// The same while still walking into the line, at any moment between the street and the place.
it.each(AREA_IDS)("turns back on the way into the %s line without meeting anyone", (id) => {
  const anchor = nodeById(layout, layout.areas.find((area) => area.id === id)?.anchorId ?? "");
  if (!anchor) throw new Error(`Missing anchor for ${id}`);
  const to = id === "dispatch" ? "security" : "dispatch";
  const close: string[] = [];
  let turned = 0;
  for (let ahead = 1; ahead <= 7; ahead++) {
    const crew = workers(id, stations(id) + ahead);
    for (let wait = 0; ; wait += 300) {
      const navigator = createNavigator({ layout });
      const stops = park(navigator, crew);
      navigator.sync([...crew, { id: "late", area: id, rest: "working" }]);
      const late = person(navigator, "late");
      const away = () => Math.hypot(late.x - anchor.x, late.z - anchor.z);
      let now = 0;
      const step = () => {
        now += 50;
        navigator.tick(now);
      };
      while (late.onTheWay && away() > 0.35 && now < 90_000) step();
      for (const end = now + wait; late.onTheWay && now < end; ) step();
      if (!late.onTheWay) break;
      const from = at(late);
      navigator.sync([...crew, { id: "late", area: to, rest: "working" }]);
      turned++;
      let nearest = Infinity;
      const touched = new Set<string>();
      for (const end = now + 20_000; away() > 0.6 && now < end; ) {
        step();
        for (const stop of stops)
          nearest = Math.min(nearest, Math.hypot(late.x - stop.x, late.z - stop.z));
        for (const solid of solids) if (overlap(late, solid) > EPSILON) touched.add(solid.name);
      }
      expect(away(), `gets back to the street from ${from}`).toBeLessThanOrEqual(0.6);
      if (nearest < WALKING_PAST || touched.size > 0)
        close.push(`${ahead} ahead, from ${from}: ${nearest.toFixed(2)} m ${[...touched]}`);
    }
  }
  expect(turned).toBeGreaterThan(20);
  expect(close).toEqual([]);
});

// A place frees up ahead while someone is still walking in: they carry on to their new place.
it.each(AREA_IDS)("moves up on the way into the %s line without meeting anyone", (id) => {
  const anchor = nodeById(layout, layout.areas.find((area) => area.id === id)?.anchorId ?? "");
  if (!anchor) throw new Error(`Missing anchor for ${id}`);
  const elsewhere: AreaId = id === "dispatch" ? "security" : "dispatch";
  const close: string[] = [];
  for (const leaver of [0, stations(id)]) {
    for (let ahead = 3; ahead <= 7; ahead++) {
      const crew = workers(id, stations(id) + ahead);
      for (let wait = 0; ; wait += 300) {
        const navigator = createNavigator({ layout });
        const stops = park(navigator, crew);
        const incoming: NavIntent = { id: "late", area: id, rest: "working" };
        navigator.sync([...crew, incoming]);
        const late = person(navigator, "late");
        let now = 0;
        const step = () => {
          now += 50;
          navigator.tick(now);
        };
        while (late.onTheWay && Math.hypot(late.x - anchor.x, late.z - anchor.z) > 0.35) step();
        for (const end = now + wait; late.onTheWay && now < end; ) step();
        if (!late.onTheWay) break;
        const from = at(late);
        navigator.sync([
          ...crew.map((intent, i) => (i === leaver ? { ...intent, area: elsewhere } : intent)),
          incoming,
        ]);
        let nearest = Infinity;
        for (const end = now + 30_000; late.onTheWay && now < end; ) {
          step();
          for (const { agent } of stops)
            if (!agent.onTheWay)
              nearest = Math.min(nearest, Math.hypot(late.x - agent.x, late.z - agent.z));
        }
        expect(late, `from ${from}`).toMatchObject({ onTheWay: false, queued: true });
        if (nearest < WALKING_PAST)
          close.push(`${leaver}, ${ahead} ahead, from ${from}: ${nearest.toFixed(2)} m`);
      }
    }
  }
  expect(close).toEqual([]);
});

it("walks between any two workstations without touching a building, lamp or tree", () => {
  const touched = new Map<string, string>();
  for (const from of layout.slots) {
    for (const to of layout.slots) {
      if (from.areaId === to.areaId) continue;
      const navigator = createNavigator({ layout });
      // The walker is last in its area and first free in the other, so both ends are as named.
      const own = workers(from.areaId, from.index + 1);
      const theirs = workers(to.areaId, to.index);
      navigator.sync([...own, ...theirs], { place: true });
      navigator.tick(0);
      const walker = own[from.index];
      const body = person(navigator, walker.id);
      expect(body.slotId).toBe(from.id);
      navigator.sync([...own.slice(0, -1), ...theirs, { ...walker, area: to.areaId }]);
      expect(body.slotId).toBe(to.id);
      for (let now = 50; body.onTheWay && now <= 90_000; now += 50) {
        navigator.tick(now);
        for (const solid of solids)
          if (!touched.has(solid.name) && overlap(body, solid) > EPSILON)
            touched.set(solid.name, `${from.id} to ${to.id} at ${at(body)}`);
      }
      expect(body.onTheWay, `${from.id} reaches ${to.id}`).toBe(false);
    }
  }
  expect([...touched].map(([name, where]) => `${name}: ${where}`)).toEqual([]);
});

it.each(["dispatch", "workshop", "review"] as const)(
  "moves the %s line up one place when its head leaves",
  (id) => {
    const seats = stations(id);
    const everyone: NavIntent[] = Array.from({ length: seats + 6 }, (_, index) => ({
      id: `${index}`,
      area: id,
      rest: "working",
    }));
    const navigator = createNavigator({ layout });
    navigator.sync(everyone, { place: true });
    navigator.tick(0);
    const line = everyone.slice(seats).map((intent) => {
      const waiting = navigator.get(intent.id);
      if (!waiting) throw new Error("Missing agent");
      return waiting;
    });
    const places = line.map(({ x, z }) => ({ x, z }));
    const elsewhere = id === "dispatch" ? "archives" : "dispatch";
    navigator.sync(
      everyone.map((intent, index) => (index === seats ? { ...intent, area: elsewhere } : intent)),
    );
    let strayed = 0;
    for (let now = 50; now <= 5_000; now += 50) {
      navigator.tick(now);
      for (const [index, { x, z }] of line.entries()) {
        const [ahead, own] = [places[index - 1], places[index]];
        if (!ahead || !own) continue;
        strayed = Math.max(strayed, Math.hypot(x - own.x, z - own.z));
      }
    }
    expect(strayed, "farthest anyone went from their place").toBeLessThan(1);
    expect(line.slice(1).map(({ x, z }) => ({ x, z }))).toEqual(places.slice(0, -1));
  },
);

it("forgets the way out of a line when motion is reduced", () => {
  const seats = stations("dispatch");
  const crew = workers("dispatch", seats + 4);
  const navigator = createNavigator({ layout });
  navigator.sync(crew, { place: true });
  navigator.tick(0);
  const last = crew.at(-1);
  if (!last) throw new Error("Missing agent");
  const others = crew.slice(0, -1);
  const full = workers("review", stations("review"));
  // Straight to the head of Review's line, without walking there.
  navigator.sync([...others, ...full, { ...last, area: "review" }]);
  navigator.setReducedMotion(true);
  navigator.tick(100);
  navigator.setReducedMotion(false);
  const walker = person(navigator, last.id);
  expect(walker.queued).toBe(true);
  const start = { x: walker.x, z: walker.z };
  navigator.sync([...others, ...full, { ...last, area: "security" }]);
  let west = Infinity;
  for (let now = 150; walker.onTheWay && now <= 60_000; now += 50) {
    navigator.tick(now);
    west = Math.min(west, walker.x);
  }
  expect(walker.slotId).toBe("security:0");
  expect(west, `goes from (${start.x}, ${start.z}) without visiting Dispatch`).toBeGreaterThan(0);
});

it.each(["dispatch", "workshop", "review"] as const)(
  "leaves the %s line by the aisle while the line is still moving up",
  (id) => {
    const seats = stations(id);
    const crew = workers(id, seats + 6);
    const elsewhere = id === "dispatch" ? "archives" : "dispatch";
    const navigator = createNavigator({ layout });
    navigator.sync(crew, { place: true });
    navigator.tick(0);
    const send = (gone: number[]) =>
      crew.map((intent, index) =>
        gone.includes(index - seats) ? { ...intent, area: elsewhere } : intent,
      );
    navigator.sync(send([0]) as NavIntent[]);
    navigator.tick(50);
    navigator.tick(250);
    navigator.sync(send([0, 3]) as NavIntent[]);
    const leaver = person(navigator, crew[seats + 3].id);
    const ahead = [1, 2].map((place) => person(navigator, crew[seats + place].id));
    let nearest = Infinity;
    for (let now = 300; leaver.onTheWay && now <= 60_000; now += 50) {
      navigator.tick(now);
      for (const other of ahead) {
        nearest = Math.min(nearest, Math.hypot(leaver.x - other.x, leaver.z - other.z));
      }
    }
    expect(nearest).toBeGreaterThan(WALKING_PAST - 0.05);
  },
);
