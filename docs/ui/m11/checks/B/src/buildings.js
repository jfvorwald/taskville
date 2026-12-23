// Every workplace is the thing it is for: a sawtooth shop with a hoist, a shelf of books, a flask,
// a reading glass, a padlock and a paper plane. Nothing is imported; the shapes are all made here.
import * as THREE from "three";
import { Kit, place } from "./kit.js";
import { CIVIC, HOMES, PLACES } from "./layout.js";

export const TINT = {
  wall: "#434a70",
  wallCool: "#3a4768",
  wallPlum: "#474468",
  wallDeep: "#30375a",
  roof: "#4d5580",
  trim: "#6d78a8",
  dark: "#141a33",
  ground: "#3e445c",
  street: "#30364b",
  lot: "#474f69",
  line: "#6573a8",
  cyan: "#4fe2f8",
  amber: "#ffc48a",
  mint: "#79f0c4",
  leaf: "#2b6a5d",
  leafDark: "#245a52",
  paper: "#e6ebff",
};
const T = TINT;

/** Lit panes on a wall: `face` is the visible side, "x" or "z". */
function pane(k, face, plane, a, y, w, h, { color = T.cyan, surface = "glow", frame = true } = {}) {
  const box = (ww, hh, out, c, s) =>
    face === "x"
      ? k.box(out * 2, hh, ww, plane, y + (h - hh) / 2, a, c, { r: 0, surface: s })
      : k.box(ww, hh, out * 2, a, y + (h - hh) / 2, plane, c, { r: 0, surface: s });
  if (frame) box(w + 0.07, h + 0.07, 0.014, T.dark, "matte");
  box(w, h, 0.02, color, surface);
}

function workshop() {
  const k = new Kit();
  const [x0, z0, , z1] = PLACES.workshop.lot;
  const cz = (z0 + z1) / 2;
  const x1 = 1.85;
  const w = x1 - x0;
  k.box(w, 1.12, 1.9, x0 + w / 2, 0.06, cz, T.wall);
  // Sawtooth roof: glazed upright faces toward us, slopes away.
  for (let i = 0; i < 3; i += 1) {
    const z = z0 + 0.05 + i * 0.635;
    const tooth = new THREE.BufferGeometry();
    const zf = z + 0.6;
    const [a, b, y, h] = [x0 + 0.03, x1 - 0.03, 1.18, 0.52];
    const v = [
      [a, y, z],
      [b, y, z],
      [b, y, zf],
      [a, y, zf],
      [a, y + h, zf],
      [b, y + h, zf],
    ];
    const f = [0, 4, 5, 0, 5, 1, 3, 2, 5, 3, 5, 4, 1, 5, 2, 0, 3, 4];
    tooth.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(
        f.flatMap((n) => v[n]),
        3,
      ),
    );
    tooth.computeVertexNormals();
    k.add(tooth, T.roof);
    for (let p = 0; p < 4; p += 1) {
      const px = a + 0.21 + p * 0.37;
      k.box(0.29, 0.34, 0.02, px, y + 0.1, zf + 0.006, (i * 3 + p) % 5 === 1 ? T.cyan : "#23607a", {
        r: 0,
        surface: "glow",
      });
    }
    k.box(b - a + 0.06, 0.05, 0.07, (a + b) / 2, y + h - 0.02, zf - 0.01, T.trim, { r: 0.02 });
  }
  // The open bay, a shutter rolled most of the way up, a bench and a vice inside.
  k.box(0.05, 0.86, 1.2, x1 - 0.005, 0.06, cz, T.dark, { r: 0 });
  k.box(0.02, 0.78, 1.08, x1 + 0.022, 0.06, cz, "#a96f4e", { r: 0, surface: "lamp" });
  for (let i = 0; i < 4; i += 1) {
    k.box(0.05, 0.05, 1.12, x1 + 0.03, 0.66 + i * 0.06, cz, i % 2 ? T.trim : T.roof, { r: 0.015 });
  }
  k.box(0.02, 0.26, 0.66, x1 + 0.04, 0.06, cz + 0.05, T.dark, { r: 0 });
  k.box(0.03, 0.05, 0.8, x1 + 0.045, 0.31, cz + 0.05, T.dark, { r: 0 });
  k.box(0.02, 0.16, 0.12, x1 + 0.045, 0.36, cz - 0.14, T.dark, { r: 0 });
  // Hoist: a rail out of the gable, a trolley, a hook.
  k.box(1.5, 0.09, 0.1, x1 - 0.02, 1.62, cz - 0.03, T.trim, { r: 0.02 });
  k.box(0.16, 0.14, 0.18, x1 + 0.5, 1.5, cz - 0.03, "#ffb35c", { r: 0.03 });
  k.post(0.012, 0.36, x1 + 0.5, 1.16, cz - 0.03, T.dark);
  k.add(
    new THREE.TorusGeometry(0.07, 0.022, 8, 16, Math.PI * 1.5),
    T.trim,
    "matte",
    place(x1 + 0.5, 1.1, cz - 0.03, { turn: Math.PI / 4, lean: Math.PI }),
  );
  k.box(0.26, 1.05, 0.26, x0 + 0.26, 1.18, z0 + 0.24, T.wallDeep);
  k.box(0.32, 0.07, 0.32, x0 + 0.26, 2.2, z0 + 0.24, T.trim);
  pane(k, "z", z1 - 0.05, x0 + 0.5, 0.42, 0.42, 0.34);
  pane(k, "z", z1 - 0.05, x0 + 1.12, 0.42, 0.42, 0.34);
  return k;
}

function archives() {
  const k = new Kit();
  const z1 = 1.85;
  const cx = 4.1;
  k.box(2.0, 0.5, 1.6, cx, 0.06, 1.05, T.wallCool);
  k.box(2.08, 0.07, 1.68, cx, 0.55, 1.05, T.trim, { r: 0.02 });
  k.box(1.1, 0.07, 0.3, cx, 0.06, z1 + 0.1, T.trim, { r: 0.02 });
  pane(k, "z", z1, cx, 0.1, 0.5, 0.38, { color: T.amber, surface: "lamp" });
  k.box(0.03, 0.38, 0.03, cx, 0.1, z1 + 0.02, T.dark, { r: 0 });
  pane(k, "z", z1, cx - 0.66, 0.2, 0.3, 0.2);
  pane(k, "z", z1, cx + 0.66, 0.2, 0.3, 0.2);
  // The shelf: spines toward us, rounded, banded, one leaning on its neighbour.
  const books = [
    [0.36, 1.72, T.wallPlum, T.cyan],
    [0.27, 1.42, "#2f6275", T.paper],
    [0.4, 1.92, T.wall, T.amber],
    [0.3, 1.56, "#50507c", T.paper],
    [0.24, 1.3, "#2c566f", T.cyan],
  ];
  let x = cx - 0.95;
  for (const [w, h, tint, band] of books) {
    const mid = x + w / 2;
    k.box(w - 0.03, h, 1.3, mid, 0.62, 1.0, tint, { r: 0.05 });
    const spine = new THREE.CylinderGeometry(
      w / 2 - 0.015,
      w / 2 - 0.015,
      h,
      18,
      1,
      false,
      -Math.PI / 2,
      Math.PI,
    );
    k.add(spine, tint, "matte", place(mid, 0.62 + h / 2, 1.62));
    k.box(w - 0.09, h - 0.08, 0.02, mid, 0.66, 0.36, T.paper, { r: 0 });
    for (const [at, thick] of [
      [0.2, 0.05],
      [h - 0.34, 0.05],
      [h - 0.24, 0.025],
    ]) {
      const ring = new THREE.CylinderGeometry(
        w / 2 - 0.005,
        w / 2 - 0.005,
        thick,
        18,
        1,
        true,
        -Math.PI / 2,
        Math.PI,
      );
      k.add(ring, band, band === T.paper ? "matte" : "glow", place(mid, 0.62 + at, 1.62));
    }
    k.box(w * 0.4, h * 0.26, 0.02, mid, 0.62 + h * 0.42, 1.62 + w / 2 - 0.012, T.paper, { r: 0 });
    x += w;
  }
  k.box(0.22, 1.35, 1.2, x + 0.2, 0.63, 1.0, "#43547f", { r: 0.05, lean: 0.17 });
  k.box(0.08, 0.3, 0.02, x + 0.22, 1.1, 1.61, T.paper, { r: 0, lean: 0.17 });
  return k;
}

function testLab() {
  const k = new Kit();
  const cx = 6.7;
  const z1 = 1.85;
  k.box(1.4, 0.86, 1.5, cx, 0.06, 1.1, T.wallCool);
  k.box(1.48, 0.07, 1.58, cx, 0.9, 1.1, T.trim, { r: 0.02 });
  // Three tubes on the front, filled to different heights, and a sliding door.
  for (let i = 0; i < 3; i += 1) {
    const x = cx - 0.5 + i * 0.22;
    k.box(0.17, 0.62, 0.03, x, 0.18, z1, T.dark, { r: 0.012 });
    k.box(0.1, 0.18 + ((i * 7) % 3) * 0.13, 0.03, x, 0.22, z1 + 0.012, T.mint, {
      r: 0,
      surface: "glow",
    });
  }
  pane(k, "z", z1, cx + 0.38, 0.08, 0.4, 0.56, { color: T.cyan });
  k.box(0.025, 0.56, 0.03, cx + 0.38, 0.08, z1 + 0.015, T.dark, { r: 0 });
  pane(k, "x", cx + 0.7, 1.35, 0.4, 0.34, 0.26);
  pane(k, "x", cx + 0.7, 0.8, 0.4, 0.34, 0.26);
  // The flask.
  const at = place(cx - 0.05, 0.97, 1.05);
  const wall = [
    [0, 0],
    [0.5, 0],
    [0.56, 0.05],
    [0.55, 0.12],
    [0.2, 0.86],
    [0.18, 0.92],
    [0.18, 1.2],
    [0.23, 1.24],
    [0.23, 1.28],
    [0.18, 1.28],
  ];
  k.add(
    new THREE.LatheGeometry(
      wall.map(([a, b]) => new THREE.Vector2(a, b)),
      40,
    ),
    "#bfe9ff",
    "glass",
    at,
  );
  const wet = [
    [0, 0.03],
    [0.47, 0.03],
    [0.51, 0.08],
    [0.5, 0.13],
    [0.33, 0.5],
    [0, 0.5],
  ];
  k.add(
    new THREE.LatheGeometry(
      wet.map(([a, b]) => new THREE.Vector2(a, b)),
      40,
    ),
    T.mint,
    "glow",
    at,
  );
  k.add(
    new THREE.TorusGeometry(0.21, 0.035, 10, 28),
    T.trim,
    "matte",
    at.clone().multiply(place(0, 1.27, 0, { tilt: Math.PI / 2 })),
  );
  k.add(
    new THREE.TorusGeometry(0.565, 0.04, 8, 36),
    T.trim,
    "matte",
    at.clone().multiply(place(0, 0.03, 0, { tilt: Math.PI / 2 })),
  );
  for (const y of [0.3, 0.5, 0.7]) {
    k.box(0.16, 0.02, 0.02, cx + 0.3 - y * 0.3, 0.97 + y, 1.05 + 0.42 - y * 0.3, T.paper, {
      r: 0,
      turn: Math.PI / 4,
    });
  }
  k.box(0.2, 0.42, 0.2, cx + 0.52, 0.97, 0.62, T.wallDeep);
  return k;
}

function review() {
  const k = new Kit();
  const c = 1.12;
  k.box(1.6, 0.3, 1.6, c, 0.06, c, T.wallDeep);
  k.box(1.3, 1.95, 1.3, c, 0.34, c, T.wallPlum, { r: 0.05 });
  k.box(1.4, 0.08, 1.4, c, 2.27, c, T.trim, { r: 0.02 });
  // Before and after, side by side: two lit pages of lines on each face.
  const lines = [0.34, 0.24, 0.3, 0.18, 0.28];
  for (const face of ["x", "z"]) {
    for (const side of [-1, 1]) {
      const plane = c + 0.65;
      k.box(
        ...(face === "x" ? [0.03, 1.02, 0.5] : [0.5, 1.02, 0.03]),
        face === "x" ? plane : c + side * 0.29,
        1.02,
        face === "x" ? c + side * 0.29 : plane,
        T.dark,
        { r: 0.012 },
      );
      for (const [i, w] of lines.entries()) {
        const width = side === 1 && i === 2 ? 0.14 : w;
        const a = c + side * 0.29 + (face === "x" ? 1 : -1) * (0.19 - width / 2);
        const y = 1.86 - i * 0.18;
        const tint = side === 1 && i === 1 ? T.mint : T.cyan;
        if (face === "x")
          k.box(0.03, 0.05, width, plane + 0.012, y, a, tint, { r: 0, surface: "glow" });
        else k.box(width, 0.05, 0.03, a, y, plane + 0.012, tint, { r: 0, surface: "glow" });
      }
    }
  }
  pane(k, "x", c + 0.65, c, 0.36, 0.4, 0.48, { color: T.amber, surface: "lamp" });
  // The reading glass, set square to the viewer.
  const eye = place(c, 3.0, c, { turn: Math.PI / 4 });
  k.add(new THREE.TorusGeometry(0.5, 0.075, 14, 48), T.trim, "matte", eye);
  k.add(
    new THREE.CylinderGeometry(0.46, 0.46, 0.05, 40),
    "#9fe9ff",
    "glass",
    eye.clone().multiply(place(0, 0, 0, { tilt: Math.PI / 2 })),
  );
  k.add(
    new THREE.CapsuleGeometry(0.085, 0.42, 6, 14),
    "#ffb35c",
    "matte",
    eye.clone().multiply(place(0.56, -0.56, 0, { lean: Math.PI / 4 })),
  );
  k.add(
    new THREE.TorusGeometry(0.36, 0.022, 8, 24, 0.9),
    T.paper,
    "glow",
    eye.clone().multiply(place(0, 0, 0.04, { lean: 1.8 })),
  );
  k.post(0.07, 0.24, c, 2.33, c, T.trim);
  return k;
}

function security() {
  const k = new Kit();
  const x = 1.08;
  const z = 6.68;
  k.box(1.6, 0.14, 1.5, x, 0.06, z, T.wallDeep);
  k.box(1.3, 1.14, 1.24, x, 0.2, z, "#46527f", { r: 0.14 });
  k.box(1.36, 0.08, 1.3, x, 0.4, z, T.trim, { r: 0.03 });
  k.box(1.36, 0.08, 1.3, x, 1.06, z, T.trim, { r: 0.03 });
  const bow = new THREE.CatmullRomCurve3(
    [
      [-0.4, 0],
      [-0.4, 0.42],
      [-0.29, 0.72],
      [0, 0.85],
      [0.29, 0.72],
      [0.4, 0.42],
      [0.4, 0],
    ].map(([a, b]) => new THREE.Vector3(a, b, 0)),
  );
  k.add(
    new THREE.TubeGeometry(bow, 40, 0.115, 14),
    T.trim,
    "matte",
    place(x, 1.28, z, { turn: Math.PI / 2 }),
  );
  // Keyhole door.
  const hole = (surface, grow, out, tint) => {
    k.add(
      new THREE.CylinderGeometry(0.15 + grow, 0.15 + grow, 0.04, 28),
      tint,
      surface,
      place(x + 0.655 + out, 0.86, z, { lean: Math.PI / 2 }),
    );
    k.box(0.04, 0.42 + grow, 0.17 + grow, x + 0.655 + out, 0.4 - grow, z, tint, { r: 0, surface });
  };
  hole("matte", 0.06, 0, T.dark);
  hole("glow", 0, 0.012, T.cyan);
  for (const dz of [-0.62, 0.62]) {
    k.post(0.05, 0.34, 1.95, 0.06, z + dz, T.trim);
    k.post(0.055, 0.05, 1.95, 0.4, z + dz, T.cyan, { surface: "glow" });
  }
  return k;
}

function dispatch() {
  const k = new Kit();
  const cx = 6.7;
  k.at.setPosition(0, 0, 2.38);
  k.box(1.45, 0.62, 0.95, cx, 0.06, 4.1, T.wall);
  k.box(1.62, 0.08, 1.2, cx, 0.68, 4.2, T.roof, { r: 0.03 });
  k.box(1.62, 0.03, 0.03, cx, 0.7, 4.81, T.cyan, { r: 0, surface: "glow" });
  k.post(0.03, 0.62, cx - 0.72, 0.06, 4.72, T.trim);
  k.post(0.03, 0.62, cx + 0.72, 0.06, 4.72, T.trim);
  // Hatches, parcels waiting on the dock, and the board of departures on the roof.
  for (const dx of [-0.46, 0, 0.46]) {
    pane(k, "z", 4.585, cx + dx, 0.24, 0.34, 0.28, { color: T.amber, surface: "lamp" });
  }
  k.box(0.24, 0.2, 0.22, cx + 0.5, 0.06, 4.7, "#b98a5e");
  k.box(0.2, 0.16, 0.18, cx + 0.5, 0.26, 4.7, "#c89a6c", { turn: 0.3 });
  k.box(0.02, 0.205, 0.225, cx + 0.5, 0.06, 4.7, T.paper, { r: 0 });
  k.box(0.2, 0.16, 0.2, cx + 0.22, 0.06, 4.72, "#a87c55", { turn: -0.2 });
  k.box(1.1, 0.52, 0.08, cx - 0.1, 0.8, 3.95, T.dark, { r: 0.02 });
  for (let i = 0; i < 3; i += 1) {
    const w = [0.62, 0.44, 0.54][i];
    k.box(w, 0.05, 0.02, cx - 0.55 + w / 2, 1.16 - i * 0.13, 3.995, T.cyan, {
      r: 0,
      surface: "glow",
    });
    k.box(0.12, 0.05, 0.02, cx + 0.32, 1.16 - i * 0.13, 3.995, T.amber, { r: 0, surface: "glow" });
  }
  // The paper plane, climbing away from the roof.
  k.post(0.025, 0.78, cx + 0.35, 0.76, 4.2, T.trim);
  const wing = (pts, tint) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute(
      "position",
      new THREE.Float32BufferAttribute([...pts.flat(), ...[...pts].reverse().flat()], 3),
    );
    g.computeVertexNormals();
    k.add(g, tint, "matte", place(cx + 0.35, 1.62, 4.2, { turn: 2.5, tilt: -0.32, scale: 1.25 }));
  };
  const nose = [0, 0.02, 0.62];
  wing([nose, [-0.44, 0.1, -0.36], [-0.07, 0.03, -0.3]], "#f2f5ff");
  wing([nose, [0.07, 0.03, -0.3], [0.44, 0.1, -0.36]], "#d7deff");
  wing([nose, [-0.07, 0.03, -0.3], [0, -0.2, -0.32]], "#97a4e0");
  wing([nose, [0, -0.2, -0.32], [0.07, 0.03, -0.3]], "#b5bff0");
  return k;
}

/** A project's home. The mark on its roof is the mark on its agents' chests and in the logbook. */
function home(index, look) {
  const k = new Kit();
  const [x0, z0, x1, z1] = HOMES[index].house;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const w = x1 - x0;
  const d = z1 - z0;
  const wide = HOMES[index].sign === "z";
  k.box(w, 0.6, d, cx, 0.06, cz, T.wallPlum);
  const roof = [
    [-d / 2 - 0.09, 0],
    [d / 2 + 0.09, 0],
    [0, 0.42],
  ];
  if (wide) {
    k.extrude(
      [
        [-w / 2 - 0.09, 0],
        [w / 2 + 0.09, 0],
        [0, 0.42],
      ],
      d + 0.1,
      place(cx, 0.65, z0 - 0.05),
      look.deep,
    );
  } else {
    k.extrude(roof, w + 0.1, place(x0 - 0.05, 0.65, cz, { turn: Math.PI / 2 }), look.deep);
  }
  if (wide) {
    pane(k, "z", z1, cx - 0.22, 0.08, 0.26, 0.42, { color: T.amber, surface: "lamp" });
    pane(k, "z", z1, cx + 0.24, 0.24, 0.24, 0.22, { color: T.amber, surface: "lamp" });
    pane(k, "x", x1, cz, 0.24, 0.4, 0.22, { color: T.amber, surface: "lamp" });
  } else {
    pane(k, "x", x1, cz + 0.22, 0.08, 0.26, 0.42, { color: T.amber, surface: "lamp" });
    pane(k, "x", x1, cz - 0.24, 0.24, 0.24, 0.22, { color: T.amber, surface: "lamp" });
    pane(k, "z", z1, cx - 0.26, 0.24, 0.24, 0.22, { color: T.amber, surface: "lamp" });
    pane(k, "z", z1, cx + 0.22, 0.24, 0.24, 0.22, { color: T.amber, surface: "lamp" });
  }
  mark(k, look.mark, place(cx, 1.62, cz, { turn: Math.PI / 4, scale: 0.42 }), look.color);
  k.post(0.022, 0.5, cx, 0.92, cz, T.trim);
  return k;
}

/** The project marks, about one unit tall, facing +z. */
export function mark(k, name, matrix, color, surface = "glow") {
  const at = (x, y, z, o) => matrix.clone().multiply(place(x, y, z, o));
  if (name === "kite") {
    k.extrude(
      [
        [0, 0.62],
        [0.44, 0.14],
        [0, -0.62],
        [-0.44, 0.14],
      ],
      0.1,
      at(0, 0, -0.05),
      color,
      { surface },
    );
  } else if (name === "lantern") {
    const body = new THREE.SphereGeometry(0.45, 24, 14);
    body.scale(1, 0.78, surface !== "glow" ? 0.12 : 0.8);
    k.add(body, color, surface, at(0, 0, 0));
    for (const y of [0.42, -0.42]) {
      k.add(
        new THREE.BoxGeometry(0.44, 0.11, surface !== "glow" ? 0.08 : 0.4),
        color,
        surface,
        at(0, y, 0),
      );
    }
  } else {
    for (const y of [0.26, 0, -0.26]) {
      const wave = [];
      for (let i = 0; i <= 12; i += 1)
        wave.push(new THREE.Vector3(-0.5 + i / 12, y + Math.sin((i / 12) * Math.PI * 2) * 0.09, 0));
      k.add(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(wave), 24, 0.06, 8),
        color,
        surface,
        at(0, 0, 0),
      );
    }
  }
}

export function buildings(looks) {
  const map = { workshop, archives, test_lab: testLab, review, security, dispatch };
  const out = {};
  for (const [id, make] of Object.entries(map)) out[id] = make();
  looks.forEach((look, i) => {
    out[`home${i}`] = home(i, look);
  });
  return out;
}

function tree(k, x, z, s = 1) {
  k.box(0.09 * s, 0.22 * s, 0.09 * s, x, 0.05, z, "#5a4a63", { r: 0.02 });
  k.box(0.42 * s, 0.4 * s, 0.42 * s, x, 0.24 * s, z, T.leaf, { r: 0.07 });
  k.box(0.28 * s, 0.22 * s, 0.28 * s, x + 0.02, 0.58 * s, z - 0.02, T.leafDark, { r: 0.05 });
}

export const LAMPS = [
  [2.32, 2.32],
  [5.74, 4.2],
  [3.2, 5.05],
  [5.05, 5.85],
  [2.3, 5.75],
  [5.72, 5.72],
  [3.3, 7.5],
  [2.15, 8.35],
  [5.7, 8.35],
  [7.45, 8.3],
];

function lampPost(k, x, z) {
  k.post(0.05, 0.05, x, 0.03, z, T.dark);
  k.post(0.022, 0.78, x, 0.05, z, "#1d2442");
  k.box(0.13, 0.13, 0.13, x, 0.82, z, "#c9f6ff", { r: 0.02, surface: "lamp" });
  k.box(0.17, 0.03, 0.17, x, 0.95, z, T.dark, { r: 0.01 });
}

/** Slab, streets, crossings, planting, lamps and the pool in the square. */
export function ground(quays) {
  const k = new Kit({ ground: false });
  const slab = (x0, z0, x1, z1, thick, top = T.street, edge = "#20263a") => {
    k.box(x1 - x0, thick, z1 - z0, (x0 + x1) / 2, -thick, (z0 + z1) / 2, top, { r: 0.07 });
    k.box(
      x1 - x0 - 0.16,
      thick * 0.5,
      z1 - z0 - 0.16,
      (x0 + x1) / 2,
      -thick * 1.45,
      (z0 + z1) / 2,
      edge,
      { r: 0.05 },
    );
  };
  slab(0, 0, CIVIC, CIVIC, 0.5);
  for (const [i, [x0, z0, x1, z1]] of quays.entries()) {
    // The third rig is offline: its quay stays dark.
    if (i === 2) slab(x0, z0, x1, z1, 0.32, "#171d33", "#0f1427");
    else slab(x0, z0, x1, z1, 0.32);
  }
  const lot = (x0, z0, x1, z1, tint = T.ground) => {
    k.box(x1 - x0 + 0.05, 0.035, z1 - z0 + 0.05, (x0 + x1) / 2, -0.005, (z0 + z1) / 2, T.line, {
      r: 0.015,
    });
    k.box(x1 - x0, 0.06, z1 - z0, (x0 + x1) / 2, 0, (z0 + z1) / 2, tint, { r: 0.02 });
    // Paving seams, so open ground reads as ground.
    for (let x = x0 + 0.52; x < x1 - 0.2; x += 0.52)
      k.box(0.012, 0.004, z1 - z0 - 0.1, x, 0.059, (z0 + z1) / 2, T.street, { r: 0 });
    for (let z = z0 + 0.52; z < z1 - 0.2; z += 0.52)
      k.box(x1 - x0 - 0.1, 0.004, 0.012, (x0 + x1) / 2, 0.059, z, T.street, { r: 0 });
  };
  lot(0.15, 0.15, 2.25, 2.25);
  lot(0.15, 2.95, 2.25, 5.25);
  lot(0.15, 5.8, 2.25, 7.55);
  lot(2.98, 0.15, 5.2, 2.25);
  lot(5.8, 0.15, 7.55, 2.25);
  lot(5.8, 3.3, 7.55, 5.05, "#2b4454");
  lot(3.35, 3.35, 4.9, 4.9, T.lot);
  lot(3.3, 5.85, 4.95, 7.55, T.lot);
  lot(5.8, 5.8, 7.55, 7.25);
  // Centre lines and crossings.
  const dash = (x, z, w, d) => k.box(w, 0.008, d, x, 0, z, "#7280b8", { r: 0 });
  for (let i = 0; i < 19; i += 1) {
    const a = 0.3 + i * 0.4;
    const clear = (v) => Math.abs(v - 2.62) > 0.45 && Math.abs(v - 5.45) > 0.45;
    if (clear(a)) {
      dash(2.62, a, 0.025, 0.18);
      dash(5.45, a, 0.025, 0.18);
      if (a > 2.3) dash(a, 2.72, 0.18, 0.025);
      if (a > 2.3 && a < 5.6) dash(a, 5.5, 0.18, 0.025);
    }
  }
  for (const [x, z, along] of [
    [2.62, 3.15, "x"],
    [5.45, 3.15, "x"],
    [3.15, 2.72, "z"],
    [2.62, 5.02, "x"],
    [5.05, 5.5, "z"],
    [5.45, 6.0, "x"],
    [3.15, 5.5, "z"],
  ]) {
    for (let i = 0; i < 5; i += 1) {
      const o = (i - 2) * 0.12;
      if (along === "x") k.box(0.065, 0.012, 0.24, x + o, 0, z, "#a3aedb", { r: 0 });
      else k.box(0.24, 0.012, 0.065, x, 0, z + o, "#a3aedb", { r: 0 });
    }
  }
  // Bridges to the quays.
  const bridge = (x0, z0, x1, z1) => {
    k.box(x1 - x0, 0.14, z1 - z0, (x0 + x1) / 2, -0.13, (z0 + z1) / 2, T.lot, { r: 0.02 });
    const across = z1 - z0 < x1 - x0 ? "x" : "z";
    for (const s of [0, 1]) {
      if (across === "x" && x1 - x0 < 0.7)
        k.box(x1 - x0, 0.07, 0.05, (x0 + x1) / 2, 0.01, s ? z1 : z0, T.trim, { r: 0.02 });
      else k.box(0.05, 0.07, z1 - z0, s ? x1 : x0, 0.01, (z0 + z1) / 2, T.trim, { r: 0.02 });
    }
  };
  bridge(2.45, 7.6, 3.2, 8.2);
  bridge(5.0, 7.6, 5.75, 8.2);
  if (quays.length > 1) bridge(7.6, 2.5, 8.2, 3.2);
  // The square: a stepped pool with a lit block in it.
  k.box(1.2, 0.09, 1.2, 4.12, 0.06, 4.12, T.trim, { r: 0.03 });
  k.box(1.0, 0.03, 1.0, 4.12, 0.125, 4.12, "#3aa9cf", { r: 0.02, surface: "glow" });
  k.box(0.5, 0.14, 0.5, 4.12, 0.12, 4.12, T.wallDeep, { r: 0.03 });
  k.box(0.36, 0.34, 0.36, 4.12, 0.27, 4.12, T.wall, { r: 0.03 });
  k.box(0.3, 0.05, 0.3, 4.12, 0.6, 4.12, T.cyan, { r: 0.02, surface: "glow" });
  for (const [dx, dz] of [
    [0.181, 0],
    [0, 0.181],
  ])
    k.box(dx ? 0.01 : 0.05, 0.3, dz ? 0.01 : 0.05, 4.12 + dx, 0.29, 4.12 + dz, T.cyan, {
      r: 0,
      surface: "glow",
    });
  // The break corner: one long bench, a low table, a warm lamp.
  k.box(1.5, 0.05, 0.34, 4.2, 0.27, 6.2, "#80675f", { r: 0.02 });
  k.box(1.5, 0.26, 0.05, 4.2, 0.34, 6.02, "#6d5856", { r: 0.02 });
  for (const x of [3.55, 4.85]) k.box(0.06, 0.22, 0.28, x, 0.05, 6.2, T.dark, { r: 0.01 });
  k.post(0.2, 0.03, 4.2, 0.3, 6.98, "#80675f", { sides: 24 });
  k.post(0.03, 0.26, 4.2, 0.05, 6.98, T.dark);
  k.post(0.04, 0.07, 4.27, 0.33, 6.94, T.paper);
  for (const [x, z, s] of [
    [6.25, 4.5, 0.85],
    [7.1, 4.1, 1.0],
    [6.95, 4.75, 0.7],
    [3.5, 7.3, 0.8],
  ]) {
    tree(k, x, z, s);
  }
  k.box(0.7, 0.05, 0.2, 6.45, 0.2, 3.75, "#6d5856", { r: 0.02, turn: Math.PI / 2 });
  for (const [x, z] of LAMPS) lampPost(k, x, z);
  for (const [q, [x0, z0, x1, z1]] of quays.entries()) {
    const post = q === 2 ? "#28304f" : T.trim;
    const long = z1 - z0 < x1 - x0;
    const n = 6;
    for (let i = 0; i < n; i += 1) {
      const f = (i + 0.5) / n;
      if (long) k.post(0.045, 0.13, x0 + (x1 - x0) * f, 0, z1 - 0.09, post);
      else k.post(0.045, 0.13, x1 - 0.09, 0, z0 + (z1 - z0) * f, post);
    }
  }
  return k;
}
