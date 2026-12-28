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
const WORKSHOP_PASS_Z = WORKSHOP_STREET - 1.1;
const WORKSHOP_ACCESS_X = [-STREET_STEP, -1.3, 1.05, 3, STREET_STEP];
// Of those, the ones on the Workshop's own street that a workstation joins at.
const WORKSHOP_BAY_X = [1.05, 3];
const WORKSHOP_WALK_Z = -2.2;
const REVIEW_MERGE_X = CELL - 1;
const TEST_LAB_EAST_ACCESS_OFFSET = 2.7;
const HALF_GROUND = 17;
const PLAZA_HALF = 3.85;
const BAR_SPOT_SPACING = 1.2;
// The usual line: two arms, one either side of the anchor and just north of it.
const QUEUE_SIDE_X = 2.6;
const QUEUE_RANK_X = 0.8;
const QUEUE_BACK_Z = 0.8;
// A one-way line packs tighter, to fit twelve places beside its neighbors and on the ground.
const ONE_WAY_RANK_X = 0.72;

type Offset = readonly [x: number, z: number];

interface AreaSpec {
  id: AreaId;
  name: string;
  col: -1 | 0 | 1;
  row: -1 | 0 | 1;
  halfX: number;
  halfZ: number;
  height: number;
  /**
   * A queue anchor other than the default, relative to the building center. `from` is the street
   * node that feeds a new anchor; without it the anchor is an existing street node.
   */
  overflow?: { anchor: Offset; from?: Offset };
  /**
   * A line other than the usual two arms: where each arm starts, relative to the building center,
   * and its step east. No other line, stop or prop may use the places it covers.
   */
  queue?: readonly { at: Offset; step: number }[];
  // The workstations, in the order they are taken: along and across the sidewalk, measured from
  // the cell center. The latter is the distance from the facade line's parallel street, positive
  // away from the building. They keep the drawn robots clear of each other on screen (M11.16),
  // the ones taken first most of all. `from` names the street node for a place that does not
  // join at the usual one, as its offset from the cell center.
  standing: readonly (readonly [
    side: "south" | "east",
    along: number,
    offset: number,
    from?: Offset,
  ])[];
  // The way each of them is drawn to stand there, in the same order, in degrees: 0 is south, 90
  // east. All but one show the default view their front, three quarters or better, and the mix
  // keeps tools and raised palms clear of the neighbors and of the buildings.
  turned: readonly number[];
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
    // One way, west along its own front, leaving the east side to Workshop's line.
    overflow: { anchor: [2.8, 5.2], from: [STREET_STEP, STREET_STEP] },
    queue: [{ at: [1.84, 4.4], step: -ONE_WAY_RANK_X }],
    standing: [
      ["east", -0.9, -2.1],
      ["south", 0.5, -1.45],
      ["south", -3.8, -2.2],
      // Taken when the others are full: nearest the Workshop's first place on screen.
      ["east", 3.5, -1.4, [STREET_STEP, 3.9]],
    ],
    // The first desk is side on: turned further this way, the building hides part of it.
    turned: [-45, 67.5, 90, 22.5],
  },
  {
    id: "workshop",
    name: "Workshop",
    col: 0,
    row: -1,
    halfX: 3.2,
    halfZ: 2.3,
    height: 3.9,
    // One way, east along its own front from the corner junction, so nobody waits at Dispatch's
    // door. The first place stays clear of the street that turns north there.
    overflow: { anchor: [-STREET_STEP, STREET_STEP] },
    queue: [{ at: [-3.9, 4.15], step: ONE_WAY_RANK_X }],
    // Three on the two sidewalks of its street, then around its east corner: one across the next
    // street and one along its own side wall (M11.24).
    standing: [
      ["south", -2.2, 0.4, [-STREET_STEP, STREET_STEP]],
      ["south", 3.8, 0.2, [3, STREET_STEP]],
      ["south", 1.8, 2, [1.05, STREET_STEP]],
      ["south", 6.3, -0.2, [STREET_STEP, STREET_STEP]],
      ["east", -0.3, -1.1],
    ],
    turned: [90, 90, 90, 45, 45],
  },
  {
    id: "test_lab",
    name: "Test Lab",
    col: -1,
    row: 1,
    halfX: 2.15,
    halfZ: 2.05,
    height: 2.05,
    // The place beside the Archives street comes second: its worker stands over someone who
    // stops there (M11.24).
    standing: [
      ["east", 3, -1.2, [STREET_STEP, TEST_LAB_EAST_ACCESS_OFFSET]],
      ["east", -1.6, -1.2, [STREET_STEP, -STREET_STEP]],
      ["south", 1.2, -1.6],
      ["south", -2.8, -1.8, [0, STREET_STEP]],
    ],
    turned: [45, 22.5, 90, 90],
  },
  {
    id: "review",
    name: "Review",
    col: 1,
    row: -1,
    halfX: 2.25,
    halfZ: 2.05,
    height: 3.7,
    // One way, east along its own front, leaving the west side to Workshop's line.
    overflow: { anchor: [-2.7, 3.25], from: [-2.5, 5.15] },
    queue: [{ at: [-2.1, 2.45], step: QUEUE_RANK_X }],
    standing: [
      ["east", 0.8, -1.4],
      ["south", 3.8, 0.05],
      ["east", -3.6, -1.4],
      ["south", 0.2, -0.3],
    ],
    turned: [45, 90, 22.5, 90],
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
      ["south", -3.4, -2, [0, STREET_STEP]],
      ["south", 0.8, -1.6],
      ["south", 3.8, -1.6],
      ["east", -3.6, -1.6],
    ],
    turned: [90, 45, 22.5, 0],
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
      ["east", 2.4, -1.2],
      ["south", 1.4, -1.4],
      ["east", -2, -1.2, [STREET_STEP, -2.2]],
      ["south", -2.6, -1.6, [0, STREET_STEP]],
    ],
    turned: [22.5, 90, 22.5, 90],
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
      if ((x === 0 || x === STREET_STEP) && z === WORKSHOP_STREET) continue;
      if (!onLine(x) && !onLine(z)) continue;
      addNode({ id: streetId(x, z), x, z, kind: onLine(x) && onLine(z) ? "junction" : "street" });
    }
  }
  const westPass = streetId(-STREET_STEP, WORKSHOP_PASS_Z);
  addNode({ id: westPass, x: -STREET_STEP, z: WORKSHOP_PASS_Z, kind: "street" });
  const westWalk = streetId(-STREET_STEP, WORKSHOP_WALK_Z);
  addNode({ id: westWalk, x: -STREET_STEP, z: WORKSHOP_WALK_Z, kind: "street" });
  const testLabAccessZ = CELL + TEST_LAB_EAST_ACCESS_OFFSET;
  const testLabEastAccess = streetId(-STREET_STEP, testLabAccessZ);
  addNode({ id: testLabEastAccess, x: -STREET_STEP, z: testLabAccessZ, kind: "street" });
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
        if (x === -STREET_STEP && z === WORKSHOP_STREET) {
          addEdge(streetId(x, z), westWalk);
          addEdge(westWalk, neighbor);
        } else if (x === -STREET_STEP && z === CELL) {
          addEdge(streetId(x, z), testLabEastAccess);
          addEdge(testLabEastAccess, neighbor);
        } else if (nodeIndex.has(neighbor)) {
          addEdge(streetId(x, z), neighbor);
        }
      }
      const routedFrontages = z === WORKSHOP_STREET && x >= -STREET_STEP && x <= CELL;
      if (!routedFrontages && onLine(z) && nodeIndex.has(streetId(x + STREET_STEP, z)))
        addEdge(streetId(x, z), streetId(x + STREET_STEP, z));
    }
  }

  // Keep through traffic parallel to the queue, with door access on the plaza side.
  addEdge(streetId(-STREET_STEP, WORKSHOP_STREET), westPass);
  const queuePassZ = WORKSHOP_PASS_Z - 0.9;
  let queuePass = westPass;
  for (const x of [-4.2, 0, STREET_STEP, WORKSHOP_TURN_X]) {
    const id = streetId(x, queuePassZ);
    addNode({ id, x, z: queuePassZ, kind: "street" });
    addEdge(queuePass, id);
    queuePass = id;
  }
  // Keep the north frontage spur off the through route.
  const northFrontage = streetId(0, WORKSHOP_PASS_Z);
  addNode({ id: northFrontage, x: 0, z: WORKSHOP_PASS_Z, kind: "street" });
  addEdge(streetId(0, queuePassZ), northFrontage);
  const frontageEnd = streetId(STREET_STEP, WORKSHOP_PASS_Z);
  addNode({ id: frontageEnd, x: STREET_STEP, z: WORKSHOP_PASS_Z, kind: "street" });
  addEdge(northFrontage, frontageEnd);
  addEdge(streetId(STREET_STEP, WORKSHOP_STREET - STREET_STEP), streetId(STREET_STEP, queuePassZ));
  // Leave the east junction for door access. The plaza route passes between the two bays.
  const eastBendZ = WORKSHOP_STREET + 1.7;
  const eastBend = streetId(EAST_PLAZA_LANE_X, eastBendZ);
  addNode({ id: eastBend, x: EAST_PLAZA_LANE_X, z: eastBendZ, kind: "street" });
  // Approach the northeast bay from the south, clear of both the Workshop
  // bays and anyone standing at the plaza's east entrance.
  const northeastApproach = streetId(4, -2.75);
  addNode({ id: northeastApproach, x: 4, z: -2.75, kind: "street" });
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
  // Clear the last Workshop bay before bending around Review's first workstation.
  let reviewEntry = rejoin;
  for (const [x, z] of [
    [7, rejoinZ],
    [7.5, -4.85],
  ]) {
    const id = streetId(x, z);
    addNode({ id, x, z, kind: "street" });
    addEdge(reviewEntry, id);
    reviewEntry = id;
  }
  addEdge(reviewEntry, merge);
  addEdge(merge, streetId(CELL, WORKSHOP_STREET));
  const eastTurn = streetId(7.25, eastBendZ);
  addNode({ id: eastTurn, x: 7.25, z: eastBendZ, kind: "street" });
  addEdge(merge, eastTurn);
  addEdge(eastTurn, eastBend);
  const farAccess = streetId(STREET_STEP, WORKSHOP_STREET);
  addNode({ id: farAccess, x: STREET_STEP, z: WORKSHOP_STREET, kind: "street" });
  // Straight to the corner and on up that street: a way round would pass through the place
  // across it.
  addEdge(eastBend, farAccess);
  addEdge(farAccess, frontageEnd);
  addEdge(frontageEnd, streetId(STREET_STEP, queuePassZ));
  addEdge(eastBend, streetId(STREET_STEP, 0));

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
  // Off the exact middle, so the raised hand of one who asks here lies on no Workshop desk.
  addNode({ id: plazaNodeId, x: 0.3, z: 0.65, kind: "plaza" });
  addEdge(plazaNodeId, northeastApproach);
  // Serve the Workshop bays from the plaza side without crossing the queue
  // or sending visitors through an occupied plaza door.
  let previousWalk = westWalk;
  for (const x of WORKSHOP_ACCESS_X.slice(1, -1)) {
    const walk = streetId(x, WORKSHOP_WALK_Z);
    addNode({ id: walk, x, z: WORKSHOP_WALK_Z, kind: "street" });
    if (WORKSHOP_BAY_X.includes(x)) {
      const access = streetId(x, WORKSHOP_STREET);
      addNode({ id: access, x, z: WORKSHOP_STREET, kind: "street" });
      addEdge(access, walk);
    }
    addEdge(previousWalk, walk);
    previousWalk = walk;
  }
  const westTurn = streetId(WORKSHOP_ACCESS_X[1], WORKSHOP_WALK_Z);
  const middleTurn = streetId(WORKSHOP_ACCESS_X[2], WORKSHOP_WALK_Z);
  addEdge(westTurn, plazaNodeId);
  addEdge(middleTurn, plazaNodeId);
  addEdge(previousWalk, northeastApproach);
  // Connect both sides of the Workshop walk to the street outside the plaza doors.
  const westPlazaTurn = streetId(-4.8, -1);
  addNode({ id: westPlazaTurn, x: -4.8, z: -1, kind: "street" });
  addEdge(streetId(-STREET_STEP, 0), westPlazaTurn);
  addEdge(westPlazaTurn, westTurn);
  const eastPlazaTurn = streetId(4.65, -1.2);
  addNode({ id: eastPlazaTurn, x: 4.65, z: -1.2, kind: "street" });
  addEdge(streetId(STREET_STEP, 0), eastPlazaTurn);
  addEdge(eastPlazaTurn, previousWalk);
  // The western bay can reach the southeast break bay without crossing the plaza.
  const southwestCrossing = streetId(-4.55, 3.4);
  addNode({ id: southwestCrossing, x: -4.55, z: 3.4, kind: "street" });
  addEdge(streetId(-STREET_STEP, 0), southwestCrossing);
  addEdge(southwestCrossing, streetId(0, STREET_STEP));

  const doors: Array<[string, number, number, number, number]> = [
    ["n", 0, -PLAZA_HALF + 0.5, 0, -STREET_STEP],
    ["s", 0, PLAZA_HALF, 0, STREET_STEP],
    ["w", -PLAZA_HALF, 0, -STREET_STEP, 0],
    ["e", PLAZA_HALF, 0, STREET_STEP, 0],
  ];
  for (const [name, x, z, sx, sz] of doors) {
    addNode({ id: `plaza:${name}`, x, z, kind: "plaza" });
    // Break walks start across the plaza from the bar and the smoke corner. These doors are
    // leaves, so the walk goes around the plaza, not through whoever stands here.
    if (name === "n") {
      addEdge(`plaza:${name}`, plazaNodeId);
      addEdge(`plaza:${name}`, westTurn);
      addEdge(`plaza:${name}`, middleTurn);
    } else {
      addEdge(`plaza:${name}`, streetId(sx, sz));
    }
  }

  // Sidewalk bays take overflow from the plaza's four entrances. Each is a leaf, so a
  // standing person never occupies a junction or blocks the route through the plaza.
  const bays: Array<[string, number, number, number, number]> = [
    ["nw", -PLAZA_HALF, -PLAZA_HALF + 0.3, -5, -5],
    ["se", 3.85, 8.6, 5, 10],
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
    let anchorId = streetId(cx, front);
    if (spec.overflow) {
      const { anchor, from } = spec.overflow;
      const x = cx + anchor[0];
      const z = cz + anchor[1];
      anchorId = streetId(x, z);
      if (from) {
        // A leaf spur keeps the queue approach off the through route.
        addNode({ id: anchorId, x, z, kind: "street" });
        addEdge(streetId(cx + from[0], cz + from[1]), anchorId);
      }
    }
    const { x: ax, z: az } = nodeIndex.get(anchorId) as NavNode;
    const queue = spec.queue
      ? spec.queue.map(({ at, step }) => ({ x: cx + at[0], z: cz + at[1], step }))
      : [1, -1].map((side) => ({
          x: ax + side * QUEUE_SIDE_X,
          z: az - QUEUE_BACK_Z,
          step: side * QUEUE_RANK_X,
        }));
    const slotIds: string[] = [];
    for (const [i, [side, along, offset, from]] of spec.standing.entries()) {
      const east = side === "east";
      const across = STREET_STEP + offset;
      const x = cx + (east ? across : along);
      const z = cz + (east ? along : across);
      const corner = Math.abs(along) > STREET_STEP / 2 ? Math.sign(along) * STREET_STEP : 0;
      const access = from
        ? streetId(cx + from[0], cz + from[1])
        : streetId(cx + (east ? STREET_STEP : corner), cz + (east ? corner : STREET_STEP));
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
        turned: ((spec.turned[i] ?? 45) * Math.PI) / 180,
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
      queue,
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
      // Far enough in front of them that, from the camera, it covers none of their feet or ring.
      { kind: "bench", x: 0, z: CELL - 0.4, halfX: 1.4, halfZ: 0.3 },
      // Its post too: nearer, it crossed two of their rings.
      { kind: "lamp", x: 2.8, z: CELL + 1, halfX: 0.15, halfZ: 0.15 },
    ],
  );

  // Lamps mark the outside pavement and the ends of the crossings.
  const lamps: Lamp[] = [
    { x: -13.5, z: -6.6 },
    { x: -13.5, z: 9.5 },
    { x: -7.4, z: 13.5 },
    { x: 3.25, z: 13.5 },
    { x: 13.5, z: 12.8 },
    { x: 13.5, z: -2.9 },
    { x: 6.6, z: -13.5 },
    { x: -3.25, z: -3.25 },
    // Toward the plaza's left corner: at the front one it stood over whoever is in the middle, and
    // right in the left corner it was in the way of a walk.
    { x: -2.75, z: 2.75 },
  ];
  const trees: Tree[] = [
    { x: -13.5, z: -3.5, scale: 0.9 },
    { x: -13.5, z: 3, scale: 1 },
    { x: -7, z: 12.45, scale: 0.9 },
    { x: -3.25, z: 12.8, scale: 0.95 },
    { x: 13.5, z: 3.4, scale: 0.88 },
    { x: 13.5, z: -1.7, scale: 0.95 },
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

/** The workstation at this spot of the ground, if there is one. */
export function slotAt(x: number, z: number): WorkstationSlot | undefined {
  for (const slot of CITY_LAYOUT.slots) {
    if (Math.abs(slot.x - x) < 1e-3 && Math.abs(slot.z - z) < 1e-3) return slot;
  }
  return undefined;
}
