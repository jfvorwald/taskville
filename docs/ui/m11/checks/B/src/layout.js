// The shared town: six workplaces, one home per project, and the streets between them. Units are
// agent heights, more or less. The camera looks from +x +y +z, so +x and +z faces are the ones seen.

export const CIVIC = 7.7;
export const WALK_SPEED = 0.6;

export const PLACES = {
  dispatch: { name: "Dispatch", say: "Dispatch", at: "at Dispatch", lot: [5.95, 5.95, 7.45, 7.1] },
  workshop: {
    name: "Workshop",
    say: "the Workshop",
    at: "in the Workshop",
    lot: [0.25, 3.1, 2.05, 5.1],
  },
  test_lab: {
    name: "Test Lab",
    say: "the Test Lab",
    at: "at the Test Lab",
    lot: [5.95, 0.25, 7.45, 2.0],
  },
  review: { name: "Review", say: "Review", at: "at Review", lot: [0.3, 0.3, 1.95, 1.95] },
  security: { name: "Security", say: "Security", at: "at Security", lot: [0.3, 5.9, 1.95, 7.45] },
  archives: {
    name: "Archives",
    say: "the Archives",
    at: "in the Archives",
    lot: [3.1, 0.25, 5.1, 2.0],
  },
};

const face = { x: 0.95, z: 0.62 }; // facing angles: mostly out of the +x or +z door, toward us
const slot = (x, z, turn) => ({ x, z, turn });

export const SLOTS = {
  workshop: [
    slot(2.45, 4.75, face.x),
    slot(2.45, 3.4, face.x),
    slot(2.4, 4.1, face.x),
    slot(2.5, 5.45, face.x),
  ],
  archives: [
    slot(3.6, 2.45, face.z),
    slot(4.4, 2.45, face.z),
    slot(5.2, 2.45, face.z),
    slot(5.7, 2.55, face.z),
  ],
  test_lab: [slot(7.25, 2.45, face.z), slot(6.4, 2.45, face.z), slot(7.4, 3.0, face.z)],
  review: [slot(2.5, 1.9, face.x), slot(2.5, 1.1, face.x)],
  security: [slot(2.45, 6.7, face.x), slot(2.45, 7.3, face.x)],
  dispatch: [slot(6.3, 7.42, face.z), slot(7.15, 7.42, face.z), slot(5.6, 6.5, face.x)],
  break: [slot(3.75, 6.45, face.z), slot(4.65, 6.45, face.z), slot(4.2, 7.2, face.z)],
};

// Homes stand on quays. The local rig's quay is along the front; the watch view adds two more.
export const HOMES = [
  {
    house: [0.45, 8.35, 1.75, 9.45],
    sign: "x",
    slots: [
      slot(2.45, 9.55, face.x),
      slot(3.35, 9.0, face.x),
      slot(3.35, 9.8, face.x),
      slot(1.55, 9.85, face.z),
      slot(0.7, 9.85, face.z),
    ],
    gate: [2.85, 9.2],
  },
  {
    house: [3.95, 8.35, 5.1, 9.45],
    sign: "x",
    slots: [
      slot(5.95, 9.5, face.x),
      slot(6.95, 8.9, face.x),
      slot(7.2, 9.75, face.x),
      slot(5.0, 9.9, face.z),
      slot(4.2, 9.9, face.z),
    ],
    gate: [5.35, 9.2],
  },
  {
    house: [8.55, 0.5, 9.7, 1.75],
    sign: "z",
    slots: [slot(9.35, 2.35, face.z), slot(8.7, 2.9, face.z), slot(9.7, 3.0, face.z)],
    gate: [9.0, 2.85],
  },
];
export const QUAYS = {
  local: [0, 8.1, 7.7, 10.15],
  spool: [8.1, 0, 10.15, 3.55],
  copper: [8.1, 4.05, 10.15, 7.7],
};

const NODES = {
  R: [2.85, 1.2],
  I1: [2.85, 2.85],
  W: [2.85, 4.1],
  I3: [2.85, 5.35],
  S: [2.85, 6.7],
  B1: [2.85, 7.9],
  K: [2.85, 9.2],
  A: [4.1, 2.85],
  I2: [5.35, 2.85],
  T: [6.7, 2.85],
  P: [5.35, 4.1],
  I4: [5.35, 5.35],
  E: [5.35, 7.35],
  B2: [5.35, 7.9],
  L: [5.35, 9.2],
  C: [4.1, 5.35],
  D: [6.4, 7.4],
  X1: [7.9, 2.85],
  G: [9.0, 2.85],
};
const EDGES =
  "R-I1 I1-W W-I3 I3-S S-B1 B1-K I1-A A-I2 I2-T I2-P P-I4 I4-E E-B2 B2-L I3-C C-I4 E-D T-X1 X1-G";

const LINKS = new Map(Object.keys(NODES).map((k) => [k, []]));
for (const edge of EDGES.split(" ")) {
  const [a, b] = edge.split("-");
  const d = Math.hypot(NODES[a][0] - NODES[b][0], NODES[a][1] - NODES[b][1]);
  LINKS.get(a).push([b, d]);
  LINKS.get(b).push([a, d]);
}

/** Every solid footprint, for the "nobody walks through a wall" check. */
export function footprints() {
  return [...Object.values(PLACES).map((p) => p.lot), ...HOMES.map((h) => h.house)];
}

function crosses(a, b) {
  for (let i = 0; i <= 12; i += 1) {
    const x = a[0] + ((b[0] - a[0]) * i) / 12;
    const z = a[1] + ((b[1] - a[1]) * i) / 12;
    for (const [x0, z0, x1, z1] of footprints()) {
      if (x > x0 && x < x1 && z > z0 && z < z1) return true;
    }
  }
  return false;
}

function doors(p) {
  const near = Object.entries(NODES)
    .map(([k, n]) => [k, Math.hypot(n[0] - p[0], n[1] - p[1])])
    .sort((a, b) => a[1] - b[1])
    .filter(([k]) => !crosses(p, NODES[k]));
  return near.slice(0, 3);
}

/** Shortest walk along the streets from one point to another, as a list of [x, z]. */
export function route(from, to) {
  const direct = Math.hypot(from[0] - to[0], from[1] - to[1]);
  if (direct < 1.3 && !crosses(from, to)) return [from, to];
  const dist = new Map(doors(from));
  const prev = new Map();
  const open = new Set(dist.keys());
  while (open.size > 0) {
    let at;
    for (const k of open) if (at === undefined || dist.get(k) < dist.get(at)) at = k;
    open.delete(at);
    for (const [next, d] of LINKS.get(at)) {
      const total = dist.get(at) + d;
      if (total < (dist.get(next) ?? Infinity) - 1e-9) {
        dist.set(next, total);
        prev.set(next, at);
        open.add(next);
      }
    }
  }
  let best;
  for (const [k, d] of doors(to)) {
    const total = (dist.get(k) ?? Infinity) + d;
    if (best === undefined || total < best[1]) best = [k, total];
  }
  const path = [to];
  for (let k = best[0]; k !== undefined; k = prev.get(k)) path.unshift(NODES[k]);
  path.unshift(from);
  return path;
}

export function pathLength(path) {
  let sum = 0;
  for (let i = 1; i < path.length; i += 1) {
    sum += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  }
  return sum;
}

/** Point and heading `distance` along a path. */
export function along(path, distance) {
  let left = distance;
  for (let i = 1; i < path.length; i += 1) {
    const [x0, z0] = path[i - 1];
    const [x1, z1] = path[i];
    const d = Math.hypot(x1 - x0, z1 - z0);
    if (left <= d || i === path.length - 1) {
      const f = d === 0 ? 1 : Math.min(1, left / d);
      return { x: x0 + (x1 - x0) * f, z: z0 + (z1 - z0) * f, turn: Math.atan2(x1 - x0, z1 - z0) };
    }
    left -= d;
  }
  return { x: path[0][0], z: path[0][1], turn: 0 };
}
