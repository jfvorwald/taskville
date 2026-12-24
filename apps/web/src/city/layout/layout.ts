import type {
  AreaId,
  BreakProp,
  BreakSite,
  BreakSpot,
  CityLayout,
  Footprint,
  Lamp,
  NavEdge,
  NavNode,
  StreetLine,
  Tree,
  WorkAreaLayout,
  WorkstationSlot,
} from "./types.ts";

// Ten-meter cells meet at the street lattice. The bar and smoke corner occupy the two
// cells flanking the front gate, and every destination connects back to the center plaza.
const CELL = 10;
const STREET_WIDTH = 2;
const STREET_LINES = [-1.5, -0.5, 0.5, 1.5].map((n) => n * CELL);
const STREET_STEP = CELL / 2;
const WORKSHOP_STREET = -STREET_STEP;
const WORKSHOP_TURN_X = STREET_STEP + 0.6;
const EAST_PLAZA_LANE_X = STREET_STEP + 0.125;
const WORKSHOP_PASS_X = [-STREET_STEP, 0, STREET_STEP, EAST_PLAZA_LANE_X, WORKSHOP_TURN_X];
const WORKSHOP_PASS_Z = WORKSHOP_STREET - 1.1;
const REVIEW_MERGE_X = CELL - 1;
const HALF_GROUND = 17;
const PLAZA_HALF = 3.85;
const BAR_SPOT_SPACING = 1.2;

interface AreaSpec {
  id: AreaId;
  name: string;
  col: -1 | 0 | 1;
  row: -1 | 0 | 1;
  halfX: number;
  halfZ: number;
  height: number;
  // Along and across the sidewalk, measured from the cell center. The latter is
  // the distance from the facade line's parallel street, positive away from the building.
  standing: readonly (readonly [side: "south" | "east", along: number, offset: number])[];
}

const AREA_SPECS: AreaSpec[] = [
  {
    id: "dispatch",
    name: "Dispatch",
    col: -1,
    row: -1,
    halfX: 2.1,
    halfZ: 2,
    height: 7.2,
    standing: [
      ["east", -2.3, -1.45],
      ["east", 1.7, -1.4],
      ["south", -1.4, -1.1],
      ["south", 1.1, -1.1],
    ],
  },
  {
    id: "workshop",
    name: "Workshop",
    col: 0,
    row: -1,
    halfX: 3.2,
    halfZ: 2.3,
    height: 3.9,
    // The last two places continue along the adjoining corner, clear of the sawtooth bays.
    standing: [
      ["south", -2.7, 0.6],
      ["south", -0.2, 0.8],
      ["south", 1.9, 0.25],
      ["south", 4.1, 0.3],
      ["south", 6.15, 0.2],
    ],
  },
  {
    id: "test_lab",
    name: "Test Lab",
    col: -1,
    row: 1,
    halfX: 2.15,
    halfZ: 2.05,
    height: 2.05,
    standing: [
      ["east", 1.4, -1],
      ["east", 3.8, -1],
      ["south", 1.7, -1.55],
      ["south", -0.8, -1.55],
    ],
  },
  {
    id: "review",
    name: "Review",
    col: 1,
    row: -1,
    halfX: 2.25,
    halfZ: 2.05,
    height: 3.7,
    standing: [
      ["south", -1.85, -1.4],
      ["south", 0.6, -0.45],
      ["south", 3, -0.25],
      ["east", 0.5, -1.45],
    ],
  },
  {
    id: "security",
    name: "Security",
    col: 1,
    row: 1,
    halfX: 2.55,
    halfZ: 1.7,
    height: 2.65,
    standing: [
      ["south", -2.8, -1.1],
      ["south", -0.5, -1.1],
      ["south", 1.8, -1.1],
      ["south", 4.1, -1.1],
    ],
  },
  {
    id: "archives",
    name: "Archives",
    col: -1,
    row: 0,
    halfX: 2.8,
    halfZ: 2.15,
    height: 4,
    standing: [
      ["east", 1.9, -1.1],
      ["east", -0.5, -1.1],
      ["east", -2.9, -1.1],
      ["south", 1.5, -1.3],
    ],
  },
];

const streetId = (x: number, z: number) => `st:${x}:${z}`;
const onLine = (v: number) => STREET_LINES.includes(v);

function streetCoords(): number[] {
  const out: number[] = [];
  const max = STREET_LINES[STREET_LINES.length - 1] ?? 0;
  for (let v = -max; v <= max; v += STREET_STEP) out.push(v);
  return out;
}

function buildStreets(): StreetLine[] {
  const max = STREET_LINES[STREET_LINES.length - 1] ?? 0;
  const lines: StreetLine[] = [];
  for (const at of STREET_LINES) {
    lines.push({ axis: "x", at, from: -max, to: max, width: STREET_WIDTH });
    lines.push({
      axis: "z",
      at,
      from: -max,
      to: max,
      width: at === WORKSHOP_STREET ? 2.8 : STREET_WIDTH,
    });
  }
  return lines;
}

function dist(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** Builds the city layout. Pure and deterministic; `CITY_LAYOUT` is the one instance to use. */
export function buildCityLayout(): CityLayout {
  const nodes: NavNode[] = [];
  const edges: NavEdge[] = [];
  const nodeIndex = new Map<string, NavNode>();
  const addNode = (node: NavNode) => {
    nodes.push(node);
    nodeIndex.set(node.id, node);
  };
  const addEdge = (from: string, to: string) => {
    const a = nodeIndex.get(from);
    const b = nodeIndex.get(to);
    if (!a || !b) throw new Error(`edge references a missing node: ${from} - ${to}`);
    edges.push({ from, to, length: dist(a, b) });
  };

  // Street lattice: nodes every STREET_STEP along every street line, edges between neighbors.
  const coords = streetCoords();
  for (const x of coords) {
    for (const z of coords) {
      if (!onLine(x) && !onLine(z)) continue;
      addNode({ id: streetId(x, z), x, z, kind: onLine(x) && onLine(z) ? "junction" : "street" });
    }
  }
  for (const x of WORKSHOP_PASS_X) {
    addNode({ id: streetId(x, WORKSHOP_PASS_Z), x, z: WORKSHOP_PASS_Z, kind: "street" });
  }
  addNode({
    id: streetId(REVIEW_MERGE_X, WORKSHOP_STREET),
    x: REVIEW_MERGE_X,
    z: WORKSHOP_STREET,
    kind: "street",
  });
  for (const x of coords) {
    for (const z of coords) {
      if (!nodeIndex.has(streetId(x, z))) continue;
      if (onLine(x)) {
        const south = z + STREET_STEP;
        const pass = streetId(x, WORKSHOP_PASS_Z);
        const neighbor =
          south === WORKSHOP_STREET && nodeIndex.has(pass) ? pass : streetId(x, south);
        const routedPlaza = x === STREET_STEP && z === WORKSHOP_STREET;
        if (!routedPlaza && nodeIndex.has(neighbor)) addEdge(streetId(x, z), neighbor);
      }
      const routedFrontages = z === WORKSHOP_STREET && x >= -STREET_STEP && x <= CELL;
      if (!routedFrontages && onLine(z) && nodeIndex.has(streetId(x + STREET_STEP, z)))
        addEdge(streetId(x, z), streetId(x + STREET_STEP, z));
    }
  }

  // Cross the Workshop frontage on the north side of the pavement. The original
  // junctions still serve the door bays and streets that enter from the sides.
  let lastPass: string | undefined;
  for (const x of WORKSHOP_PASS_X) {
    const id = streetId(x, WORKSHOP_PASS_Z);
    if (lastPass !== undefined && x !== 0) addEdge(lastPass, id);
    if (x <= STREET_STEP) addEdge(streetId(x, WORKSHOP_STREET), id);
    lastPass = id;
  }
  // Keep through traffic parallel to the queue across the Workshop frontage.
  // The lower lane still serves the doors and north plaza entrance.
  const queuePassZ = WORKSHOP_PASS_Z - 0.9;
  let queuePass = streetId(-STREET_STEP, WORKSHOP_PASS_Z);
  for (const x of [-4.2, WORKSHOP_TURN_X]) {
    const id = streetId(x, queuePassZ);
    addNode({ id, x, z: queuePassZ, kind: "street" });
    addEdge(queuePass, id);
    queuePass = id;
  }
  // Leave the east junction for door access. The plaza route passes between the two bays.
  const eastBendZ = WORKSHOP_STREET + 1.4;
  const eastBend = streetId(EAST_PLAZA_LANE_X, eastBendZ);
  addNode({ id: eastBend, x: EAST_PLAZA_LANE_X, z: eastBendZ, kind: "street" });
  addEdge(streetId(EAST_PLAZA_LANE_X, WORKSHOP_PASS_Z), eastBend);
  addEdge(eastBend, streetId(STREET_STEP, 0));
  // Approach the northeast bay from the south, clear of both the Workshop
  // bays and anyone standing at the plaza's east entrance.
  const northeastApproach = streetId(4, -3.2);
  addNode({ id: northeastApproach, x: 4, z: -3.2, kind: "street" });
  addEdge(eastBend, northeastApproach);

  // Turn back toward the street center between the last Workshop bay and Review's first stop.
  const merge = streetId(REVIEW_MERGE_X, WORKSHOP_STREET);
  const rejoinX = WORKSHOP_TURN_X + 0.5;
  const rejoinZ =
    WORKSHOP_PASS_Z +
    ((rejoinX - WORKSHOP_TURN_X) / (REVIEW_MERGE_X - WORKSHOP_TURN_X)) *
      (WORKSHOP_STREET - WORKSHOP_PASS_Z);
  const rejoin = streetId(rejoinX, rejoinZ);
  addNode({ id: rejoin, x: rejoinX, z: rejoinZ, kind: "street" });
  addEdge(queuePass, rejoin);
  addEdge(streetId(WORKSHOP_TURN_X, WORKSHOP_PASS_Z), rejoin);
  addEdge(rejoin, merge);
  addEdge(merge, streetId(CELL, WORKSHOP_STREET));

  // The through route continues on the open side of Review's standing bays.
  const reviewPassZ = WORKSHOP_STREET + 1.05;
  let reviewApproach = merge;
  for (const x of [CELL + 0.4, CELL + 3.9]) {
    const id = streetId(x, reviewPassZ);
    addNode({ id, x, z: reviewPassZ, kind: "street" });
    addEdge(reviewApproach, id);
    reviewApproach = id;
  }
  addEdge(reviewApproach, streetId(CELL + STREET_STEP, WORKSHOP_STREET));

  // Plaza: a center node and four doors, each joined to the street midpoint beside it.
  const plazaNodeId = "plaza:center";
  addNode({ id: plazaNodeId, x: 0, z: 0, kind: "plaza" });
  addEdge(plazaNodeId, northeastApproach);
  const doors: Array<[string, number, number, number, number]> = [
    ["n", 0, -PLAZA_HALF + 0.5, 0, -STREET_STEP],
    ["s", 0, PLAZA_HALF, 0, STREET_STEP],
    ["w", -PLAZA_HALF, 0, -STREET_STEP, 0],
    ["e", PLAZA_HALF, 0, STREET_STEP, 0],
  ];
  for (const [name, x, z, sx, sz] of doors) {
    addNode({ id: `plaza:${name}`, x, z, kind: "plaza" });
    addEdge(`plaza:${name}`, plazaNodeId);
    if (name === "n") {
      // Bend the north entrance around the Workshop door bays before joining the bypass.
      const id = streetId(1.5, z);
      addNode({ id, x: 1.5, z, kind: "street" });
      addEdge(`plaza:${name}`, id);
      addEdge(id, streetId(sx, WORKSHOP_PASS_Z));
    } else {
      addEdge(`plaza:${name}`, streetId(sx, sz));
    }
  }

  // Sidewalk bays take overflow from the plaza's four entrances. Each is a leaf, so a
  // standing person never occupies a junction or blocks the route through the plaza.
  const bays: Array<[string, number, number, number, number]> = [
    ["nw", -PLAZA_HALF, -PLAZA_HALF, -5, -5],
    ["se", 4.1, 8.6, 5, 10],
    ["ne", 4, -4, 5, -5],
    ["sw", -2.5, 6.4, -5, 5],
  ];
  for (const [name, x, z, sx, sz] of bays) {
    const id = `plaza:${name}`;
    addNode({ id, x, z, kind: "plaza" });
    addEdge(id, name === "ne" ? northeastApproach : streetId(sx, sz));
  }

  // Work areas and their slots.
  const areas: WorkAreaLayout[] = [];
  const slots: WorkstationSlot[] = [];
  for (const spec of AREA_SPECS) {
    const footprint: Footprint = {
      cx: spec.col * CELL,
      cz: spec.row * CELL,
      halfX: spec.halfX,
      halfZ: spec.halfZ,
    };
    const { cx, cz } = footprint;
    const front = cz + STREET_STEP;
    const anchorId = streetId(spec.id === "workshop" ? cx - STREET_STEP : cx, front);
    const slotIds: string[] = [];
    for (const [i, [side, along, offset]] of spec.standing.entries()) {
      const east = side === "east";
      const across = STREET_STEP + offset;
      const x = cx + (east ? across : along);
      const z = cz + (east ? along : across);
      const corner = Math.abs(along) > STREET_STEP / 2 ? Math.sign(along) * STREET_STEP : 0;
      const access = streetId(
        cx + (east ? STREET_STEP : corner),
        cz + (east ? corner : STREET_STEP),
      );
      const id = `${spec.id}:${i}`;
      const nodeId = `slot:${id}`;
      addNode({ id: nodeId, x, z, kind: "slot" });
      addEdge(nodeId, access);
      slots.push({
        id,
        areaId: spec.id,
        index: i,
        x,
        z,
        facing: Math.atan2(footprint.cx - x, footprint.cz - z),
        nodeId,
        anchorId: access,
      });
      slotIds.push(id);
    }
    areas.push({
      id: spec.id,
      name: spec.name,
      footprint,
      height: spec.height,
      anchorId,
      slotIds,
    });
  }

  // Break spots are leaves, reached from the street on the plaza side of each cell.
  const breakSites: BreakSite[] = [];
  const addBreakSite = (
    id: BreakSite["id"],
    cx: number,
    cz: number,
    accessId: string,
    positions: ReadonlyArray<readonly [number, number]>,
    facing: number,
    props: BreakProp[],
  ) => {
    const spots: BreakSpot[] = positions.map(([x, z], index) => {
      const nodeId = `break:${id}:${index}`;
      addNode({ id: nodeId, x, z, kind: "break" });
      addEdge(nodeId, accessId);
      return { id: `${id}:${index}`, siteId: id, index, x, z, facing, nodeId };
    });
    breakSites.push({
      id,
      cell: { cx, cz, halfX: CELL / 2, halfZ: CELL / 2 },
      spots,
      props,
    });
  };
  const barZs = [-1.5, -0.5, 0.5, 1.5].map((n) => n * BAR_SPOT_SPACING);
  addBreakSite(
    "bar",
    CELL,
    0,
    streetId(STREET_STEP, 0),
    barZs.map((z) => [CELL, z]),
    Math.PI / 2,
    [
      { kind: "counter", x: CELL + 2, z: 0, halfX: 0.4, halfZ: 2.4 },
      ...barZs.map(
        (z): BreakProp => ({
          kind: "stool",
          x: CELL + 0.9,
          z,
          halfX: 0.25,
          halfZ: 0.25,
        }),
      ),
    ],
  );
  addBreakSite(
    "smoke",
    0,
    CELL,
    streetId(0, STREET_STEP),
    [-1.2, 0, 1.2].map((x) => [x, CELL - 3.2]),
    0,
    [
      { kind: "bench", x: 0, z: CELL - 1.8, halfX: 1.4, halfZ: 0.3 },
      { kind: "lamp", x: 2.8, z: CELL - 0.6, halfX: 0.15, halfZ: 0.15 },
    ],
  );

  // Lamps mark the outside pavement and the ends of the crossings.
  const lamps: Lamp[] = [
    { x: -13.5, z: -6.6 },
    { x: -13.5, z: 6.6 },
    { x: -7.4, z: 13.5 },
    { x: 3.25, z: 13.5 },
    { x: 13.5, z: 12.8 },
    { x: 13.5, z: -6.6 },
    { x: 6.6, z: -13.5 },
    { x: -3.25, z: -3.25 },
    { x: 3.25, z: 3.25 },
  ];
  const trees: Tree[] = [
    { x: -13.5, z: -3.5, scale: 0.9 },
    { x: -13.5, z: 3.5, scale: 1 },
    { x: -6.6, z: 13.5, scale: 0.9 },
    { x: -3.25, z: 12.8, scale: 0.95 },
    { x: 13.5, z: 3.4, scale: 0.88 },
    { x: 13.5, z: -3.5, scale: 0.95 },
  ];

  const half = HALF_GROUND;
  return {
    bounds: { minX: -half, maxX: half, minZ: -half, maxZ: half },
    plaza: { cx: 0, cz: 0, half: PLAZA_HALF },
    plazaNodeId,
    areas,
    streets: buildStreets(),
    graph: { nodes, edges },
    slots,
    props: { lamps, trees },
    breakSites,
  };
}

export const CITY_LAYOUT: CityLayout = buildCityLayout();
