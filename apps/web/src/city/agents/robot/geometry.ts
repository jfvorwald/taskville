import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  Euler,
  Float32BufferAttribute,
  Matrix4,
  Quaternion,
  SphereGeometry,
  Vector3,
} from "three";
import { mergeGeometries, mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { agentScale } from "../scale.ts";

// The two robots chosen at G9, Courier for sessions and Pip for helpers, as one skinned geometry
// each. Every part is rigid: it moves with a single bone. Parts are grouped by what colors them,
// so a robot is one mesh with one shared material per group, however many robots stand in the
// city. Both face +Z. One unit is about one robot; `BODY_SCALE` makes it world meters.

export type RobotKind = "courier" | "pip";

export const BONES = [
  "ground",
  "body",
  "head",
  "book",
  "thighLeft",
  "shinLeft",
  "footLeft",
  "thighRight",
  "shinRight",
  "footRight",
  "upperArmLeft",
  "forearmLeft",
  "handLeft",
  "fingers",
  "palm",
  "upperArmRight",
  "forearmRight",
  "handRight",
  "hammer",
  "beaker",
] as const;
export type BoneName = (typeof BONES)[number];

/** Material slots, in drawing order. */
export const ROLES = ["shadow", "warning", "outline", "shell", "suit", "mark", "light"] as const;
export type Role = (typeof ROLES)[number];

export interface Proportions {
  readonly hip: number;
  /** Neck pivot above the hip. */
  readonly head: number;
  /** Top of the helmet above the neck pivot, without the vane or the antenna. */
  readonly helmetTop: number;
  readonly upperArm: number;
  readonly forearm: number;
  readonly shoulder: readonly [number, number];
  readonly legX: number;
}

export const PROPORTIONS: Record<RobotKind, Proportions> = {
  courier: {
    hip: 0.414,
    head: 0.453,
    helmetTop: 0.146,
    upperArm: 0.205,
    forearm: 0.238,
    shoulder: [0.161, 0.192],
    legX: 0.069,
  },
  pip: {
    hip: 0.333,
    head: 0.474,
    helmetTop: 0.19,
    upperArm: 0.19,
    forearm: 0.225,
    shoulder: [0.17, 0.189],
    legX: 0.071,
  },
};

/** Where the wrist sits on the way from the palm to the elbow. */
export const WRIST = 0.224;
/** World meters per unit of the shared geometry: a session is 70 px tall at 1440 by 900. */
export const BODY_SCALE = 3.37;
/** Length of a thigh and of a shin. */
export const legLength = (hip: number) => (hip - 0.101) / 2 + 0.011;

const PI = Math.PI;
const linear = (hex: string): Shade => new Color(hex).toArray() as unknown as Shade;
type Shade = readonly [number, number, number];

const ENAMEL = linear("#e1effe");
const PEARL = linear("#fff3dc");
const EDGE = linear("#95a8c2");
const INK = linear("#19273b");
const SOLE = linear("#223651");
const RUBBER = linear("#101c30");
const STEEL = linear("#647b9c");
const NICKEL = linear("#7393ae");
const SCREEN = linear("#07182e");
const LEAF = linear("#eaf6ff");
const WOOD = linear("#b07a4a");
const GLASS = linear("#9fe8dc");
const OPTIC = linear("#bcfaff");
const AMBER = linear("#ffb657");
const FINGER = linear("#f79a2c");
const GLYPH = linear("#0c192f");
const BLACK = [0, 0, 0] as const;
// Shades of the suit color, multiplied into it.
const SUIT = [1, 1, 1] as const;
const SUIT_DEEP = [0.32, 0.32, 0.4] as const;
const SUIT_FABRIC = [0.52, 0.52, 0.6] as const;
const SUIT_BRIGHT = [1.5, 1.5, 1.5] as const;

/** Outline widths in units of one robot: about 1.4 and 3 px on a session at 1440 by 900. */
const OUTLINE = 0.016;
/** A helper is two thirds as tall. Its dark outline stays over a pixel wide, so it is wider in its
 * own units, or pale paving by day shows through where a small helmet should end. */
const PIP_OUTLINE = 0.022;
const WARNING = 0.036;

const HELD: ReadonlySet<BoneName> = new Set(["palm", "book", "hammer", "beaker"]);

type Ring = readonly [z: number, width: number, height: number, y?: number];

// Successive superellipse sections give the helmet a rolled lip, the lens a crown and the chest a
// taper. Width and height are the full spans of each section.
function shell(rings: readonly Ring[], power: number, segments: number): BufferGeometry {
  const positions: number[] = [];
  const index: number[] = [];
  const curve = (v: number) => Math.sign(v) * Math.abs(v) ** (2 / power);
  rings.forEach(([z, width, height, y = 0], ring) => {
    const offset = ring * segments;
    for (let i = 0; i < segments; i++) {
      const angle = (2 * PI * i) / segments;
      positions.push(
        width * 0.5 * curve(Math.cos(angle)),
        y + height * 0.5 * curve(Math.sin(angle)),
        z,
      );
      if (ring === 0) continue;
      const a = offset + i;
      const b = offset + ((i + 1) % segments);
      index.push(a - segments, b - segments, b, a - segments, b, a);
    }
  });
  const last = (rings.length - 1) * segments;
  for (let i = 1; i < segments - 1; i++) {
    index.push(0, i + 1, i, last, last + i, last + i + 1);
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(positions, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

interface Place {
  readonly at?: readonly [number, number, number];
  readonly turn?: readonly [number, number, number];
}

const matrix = new Matrix4();
const euler = new Euler();
const quaternion = new Quaternion();
const offset = new Vector3();
const UNIT = new Vector3(1, 1, 1);

function placeMatrix({ at = [0, 0, 0], turn = [0, 0, 0] }: Place): Matrix4 {
  return matrix.compose(offset.set(...at), quaternion.setFromEuler(euler.set(...turn)), UNIT);
}

/** Position and normal only, indexed, placed. */
function normalized(source: BufferGeometry, place: Place): BufferGeometry {
  const bare = new BufferGeometry();
  bare.setAttribute("position", (source.getAttribute("position") as BufferAttribute).clone());
  bare.setAttribute("normal", (source.getAttribute("normal") as BufferAttribute).clone());
  if (source.index !== null) bare.setIndex(source.index.clone());
  const g = source.index === null ? mergeVertices(bare, 1e-4) : bare;
  g.applyMatrix4(placeMatrix(place));
  source.dispose();
  return g;
}

type Parts = Record<Role, BufferGeometry[]>;

class Builder {
  private readonly outline: number;

  constructor(outline: number) {
    this.outline = outline;
  }

  readonly parts: Parts = {
    shadow: [],
    warning: [],
    outline: [],
    shell: [],
    suit: [],
    mark: [],
    light: [],
  };

  /** Adds a part that follows `bone`, drawn in `role`'s material tinted by `shade`. */
  add(role: Role, bone: BoneName, source: BufferGeometry, shade: Shade, place: Place = {}) {
    this.push(role, bone, normalized(source, place), shade);
  }

  /** A main part: it also draws the dark outline around the body, and the warning one. */
  main(role: Role, bone: BoneName, source: BufferGeometry, shade: Shade, place: Place = {}) {
    const g = normalized(source, place);
    this.push("outline", bone, swollen(g, this.outline), BLACK);
    // Nobody in trouble raises a palm or holds anything up.
    if (!HELD.has(bone)) this.push("warning", bone, swollen(g, WARNING), BLACK);
    this.push(role, bone, g, shade);
  }

  private push(role: Role, bone: BoneName, g: BufferGeometry, shade: Shade) {
    const { count } = g.getAttribute("position");
    const colors = new Float32Array(count * 4);
    const bones = new Uint8Array(count * 4);
    const weights = new Uint8Array(count * 4);
    const index = BONES.indexOf(bone);
    for (let i = 0; i < count; i++) {
      colors.set(shade, i * 4);
      colors[i * 4 + 3] = 1;
      bones[i * 4] = index;
      weights[i * 4] = 255;
    }
    if (role === "shadow") {
      // Dark under the feet, gone at the rim.
      const p = g.getAttribute("position");
      for (let i = 0; i < count; i++) {
        colors[i * 4 + 3] = Math.max(0, 1 - Math.hypot(p.getX(i), p.getZ(i)) / SHADOW_RADIUS);
      }
    }
    g.setAttribute("color", new BufferAttribute(colors, 4));
    g.setAttribute("skinIndex", new BufferAttribute(bones, 4));
    g.setAttribute("skinWeight", new BufferAttribute(weights, 4, true));
    this.parts[role].push(g);
  }

  build(): BufferGeometry {
    const merged = ROLES.map((role) => {
      const g = mergeGeometries(this.parts[role]);
      for (const part of this.parts[role]) part.dispose();
      return g;
    });
    const geometry = mergeGeometries(merged, true);
    for (const g of merged) g.dispose();
    return geometry;
  }
}

/** The same shape, `by` larger all around. Corners are welded first, or flat faces would part. */
function swollen(source: BufferGeometry, by: number): BufferGeometry {
  const bare = new BufferGeometry();
  bare.setAttribute("position", (source.getAttribute("position") as BufferAttribute).clone());
  bare.setIndex(source.index === null ? null : source.index.clone());
  const g = mergeVertices(bare, 1e-4);
  g.computeVertexNormals();
  const p = g.getAttribute("position");
  const n = g.getAttribute("normal");
  for (let i = 0; i < p.count; i++) {
    p.setXYZ(i, p.getX(i) + n.getX(i) * by, p.getY(i) + n.getY(i) * by, p.getZ(i) + n.getZ(i) * by);
  }
  return g;
}

/** A block with its edges rolled by `r`. */
const block = (w: number, h: number, d: number, r: number) =>
  shell(
    [
      [-d / 2, w - 1.4 * r, h - 1.4 * r],
      [-d / 2 + r * 0.8, w, h],
      [d / 2 - r * 0.8, w, h],
      [d / 2, w - 1.4 * r, h - 1.4 * r],
    ],
    3.8,
    8,
  );
const box = (w: number, h: number, d: number) => new BoxGeometry(w, h, d);
const rod = (r: number, h: number) => new CylinderGeometry(r, r, h, 8);
const ball = (r: number) => new SphereGeometry(r, 8, 4);
/** Sections stacked upwards instead of towards the viewer. */
const UPRIGHT = [-PI / 2, 0, 0] as const;
const SIDEWAYS = [0, 0, PI / 2] as const;
const FACING = [PI / 2, 0, 0] as const;
const LIMB_SIDES = 8;
const HELMET_SIDES = 16;
const BODY_SIDES = 12;

const COURIER_HELMET: readonly Ring[] = [
  [-0.18, 0.2, 0.13, 0.012],
  [-0.161, 0.298, 0.208, 0.014],
  [-0.103, 0.379, 0.27, 0.015],
  [-0.05, 0.4, 0.287, 0.01],
  [0.067, 0.402, 0.291],
  [0.128, 0.383, 0.269],
  [0.163, 0.325, 0.232],
  [0.169, 0.27, 0.174],
];
const PIP_HELMET: readonly Ring[] = [
  [-0.177, 0.22, 0.13],
  [-0.142, 0.418, 0.307],
  [-0.091, 0.485, 0.358],
  [-0.025, 0.51, 0.379],
  [0.074, 0.504, 0.374],
  [0.15, 0.454, 0.336],
  [0.167, 0.412, 0.301],
  [0.169, 0.35, 0.257],
];
const COURIER_CHEST: readonly Ring[] = [
  [0.027, 0.158, 0.132],
  [0.082, 0.224, 0.169],
  [0.168, 0.272, 0.19],
  [0.203, 0.267, 0.18],
  [0.239, 0.201, 0.142],
  [0.247, 0.137, 0.12],
];
const PIP_CHEST: readonly Ring[] = [
  [0.012, 0.16, 0.135],
  [0.023, 0.208, 0.176],
  [0.063, 0.274, 0.218],
  [0.14, 0.292, 0.222],
  [0.193, 0.274, 0.201],
  [0.228, 0.157, 0.144],
];

const PIP_VISOR: readonly Ring[] = [
  [0.164, 0.403, 0.281],
  [0.175, 0.416, 0.296],
  [0.195, 0.389, 0.27],
  [0.219, 0.223, 0.155],
  [0.223, 0.092, 0.073],
];
const COURIER_VISOR: readonly Ring[] = [
  [0.112, 0.36, 0.151],
  [0.133, 0.37, 0.17],
  [0.162, 0.352, 0.158],
  [0.189, 0.2, 0.111],
  [0.192, 0.06, 0.06],
];
const visorShell = (kind: RobotKind) =>
  kind === "pip" ? shell(PIP_VISOR, 3.25, HELMET_SIDES) : shell(COURIER_VISOR, 4.3, HELMET_SIDES);

/** The dial over an ear: its middle on one side, and its radius. */
const DIAL: Record<RobotKind, readonly [x: number, y: number, z: number, radius: number]> = {
  courier: [0.197, -0.004, -0.022, 0.077],
  pip: [0.242, -0.006, -0.029, 0.092],
};

/** The antenna leans out of the helmet; its parts sit along that line, `h` from its foot. */
function onAntenna(h: number): Place {
  const lean = [-0.2, 0, -0.31] as const;
  const tip = new Vector3(0, h, 0).applyEuler(new Euler(...lean));
  return { at: [0.114 + tip.x, 0.164 + tip.y, -0.058 + tip.z], turn: lean };
}

/** The short swept vane is on one side only, like the tail of a dispatch envelope. */
const VANE: readonly Ring[] = [
  [0, 0.036, 0.05],
  [0.07, 0.05, 0.078],
  [0.208, 0.033, 0.037],
  [0.22, 0.016, 0.012],
];

function vanePlace(): Place {
  const turn = new Euler().setFromQuaternion(
    new Quaternion()
      .setFromEuler(new Euler(-0.79, 0, 0))
      .multiply(new Quaternion().setFromEuler(new Euler(...UPRIGHT))),
  );
  return { at: [0.205, 0.015, -0.055], turn: [turn.x, turn.y, turn.z] };
}

function addHelmet(b: Builder, pip: boolean) {
  if (pip) {
    b.main("shell", "head", shell(PIP_HELMET, 3.2, HELMET_SIDES), PEARL);
    const rim: readonly Ring[] = [
      [0.135, 0.411, 0.297],
      [0.165, 0.433, 0.317],
      [0.178, 0.38, 0.267],
    ];
    b.add("suit", "head", shell(rim, 3.1, HELMET_SIDES), SUIT_DEEP);
    b.add("shell", "head", visorShell("pip"), SCREEN);
  } else {
    b.main("shell", "head", shell(COURIER_HELMET, 4.2, HELMET_SIDES), ENAMEL);
    const rim: readonly Ring[] = [
      [0.075, 0.38, 0.15],
      [0.126, 0.42, 0.193],
      [0.15, 0.4, 0.18],
    ];
    // Pale, or the dark visor would end in a dark street at night.
    b.add("shell", "head", shell(rim, 3.55, HELMET_SIDES), ENAMEL);
    b.add("shell", "head", visorShell("courier"), SCREEN);
  }
  const [x, y, z, r] = DIAL[pip ? "pip" : "courier"];
  for (const s of [-1, 1]) {
    const disc = (radius: number, out: number, depth: number): [BufferGeometry, Place] => [
      rod(radius, depth),
      { at: [s * (x + out), y, z], turn: SIDEWAYS },
    ];
    b.add("shell", "head", ...withShade(disc(r, 0, 0.035), INK));
    b.add("suit", "head", ...withShade(disc(r * 0.86, 0.019, 0.031), SUIT));
    b.add("suit", "head", ...withShade(disc(r * 0.28, 0.037, 0.006), SUIT_BRIGHT));
  }
  if (pip) {
    b.add("suit", "head", rod(0.034, 0.045), SUIT_DEEP, onAntenna(0.014));
    b.add("shell", "head", rod(0.013, 0.092), NICKEL, onAntenna(0.07));
    b.main("suit", "head", ball(0.04), SUIT, onAntenna(0.124));
  } else {
    b.main("suit", "head", shell(VANE, 3.4, 8), SUIT, vanePlace());
  }
  const [w, h, eyeX, eyeZ] = pip ? [0.05, 0.1, 0.077, 0.219] : [0.042, 0.075, 0.068, 0.1885];
  const eye: readonly Ring[] = [
    [-0.006, w, h],
    [0.008, w, h],
    [0.009, w * 0.92, h * 0.94],
  ];
  for (const s of [-1, 1]) {
    b.add("light", "head", shell(eye, pip ? 2.42 : 3.6, 10), OPTIC, {
      at: [s * eyeX, 0, eyeZ],
      turn: [0, s * 0.102, 0],
    });
  }
}

function withShade(
  [g, place]: [BufferGeometry, Place],
  shade: Shade,
): [BufferGeometry, Shade, Place] {
  return [g, shade, place];
}

/** The project mark: a kite on the chest and the back, and the strap of a courier. */
const KITE = [0, 0, PI / 4] as const;

function addTorso(b: Builder, pip: boolean) {
  const upright: Place = { turn: UPRIGHT };
  const pelvis: readonly Ring[] = [
    [-0.063, 0.152, 0.12],
    [-0.043, 0.205, 0.15],
    [0.028, 0.201, 0.142],
    [0.082, 0.156, 0.127],
  ];
  b.main("shell", "body", shell(pelvis, 3.2, BODY_SIDES), RUBBER, upright);
  const belt: readonly Ring[] = [
    [-0.008, 0.176, 0.13],
    [0.012, 0.217, 0.168],
    [0.035, 0.237, 0.18],
    [0.048, 0.202, 0.146],
  ];
  b.add("suit", "body", shell(belt, 3.2, BODY_SIDES), SUIT_DEEP, upright);
  const top = pip ? 0.215 : 0.24;
  if (pip) {
    b.main("suit", "body", shell(PIP_CHEST, 2.9, BODY_SIDES), SUIT, upright);
    b.add("shell", "body", box(0.09, 0.09, 0.012), INK, { at: [0, 0.13, 0.113], turn: KITE });
    b.add("mark", "body", box(0.062, 0.062, 0.012), SUIT, { at: [0, 0.13, 0.118], turn: KITE });
  } else {
    b.main("shell", "body", shell(COURIER_CHEST, 3.55, BODY_SIDES), ENAMEL, upright);
    // A diagonal courier strap disappears behind the clasp.
    b.add("mark", "body", box(0.038, 0.274, 0.016), SUIT, {
      at: [0, 0.135, 0.094],
      turn: [0, 0, -0.767],
    });
    b.add("shell", "body", box(0.088, 0.088, 0.018), INK, {
      at: [0.006, 0.138, 0.103],
      turn: KITE,
    });
    b.add("mark", "body", box(0.058, 0.058, 0.014), SUIT, {
      at: [0.006, 0.138, 0.111],
      turn: KITE,
    });
    b.add("suit", "body", block(0.081, 0.079, 0.105, 0.015), SUIT_FABRIC, {
      at: [-0.097, 0.02, 0.043],
    });
    b.add("suit", "body", box(0.086, 0.033, 0.019), SUIT, { at: [-0.097, 0.04, 0.097] });
  }
  b.add("shell", "body", rod(0.072, 0.108), INK, { at: [0, top + 0.027, 0] });
  const back = pip ? -0.119 : -0.1;
  const width = pip ? 0.292 : 0.272;
  b.main("shell", "body", box(width * 0.7, 0.165, 0.075), INK, { at: [0, 0.135, back] });
  b.add(
    pip ? "shell" : "suit",
    "body",
    block(width * 0.65, 0.145, 0.066, 0.032),
    pip ? PEARL : SUIT,
    {
      at: [0, 0.14, back - 0.039],
    },
  );
  // The project mark once more: most people face their building and show their backs.
  b.add("shell", "body", box(0.09, 0.09, 0.012), INK, { at: [0, 0.14, back - 0.071], turn: KITE });
  b.add("mark", "body", box(0.066, 0.066, 0.012), SUIT, {
    at: [0, 0.14, back - 0.076],
    turn: KITE,
  });
}

function addLegs(b: Builder, pip: boolean) {
  const length = legLength(PROPORTIONS[pip ? "pip" : "courier"].hip);
  const plate: Role = pip ? "suit" : "shell";
  for (const side of ["Left", "Right"] as const) {
    const thigh: readonly Ring[] = [
      [-0.015, 0.05, 0.05],
      [0.056, 0.072, 0.071],
      [0.73, 0.084, 0.084],
      [0.92, 0.054, 0.067],
    ];
    b.main("shell", `thigh${side}`, tall(thigh, length), STEEL);
    const shin: BoneName = `shin${side}`;
    b.add("shell", shin, box(0.05, length, 0.055), RUBBER, { at: [0, length / 2, 0] });
    b.add("shell", shin, ball(0.043), SOLE, { at: [0, length, 0] });
    const guard: readonly Ring[] = [
      [0.11, 0.062, 0.066],
      [0.22, 0.083, 0.09],
      [0.64, 0.095, 0.099],
      [0.84, 0.067, 0.084],
    ];
    b.main(plate, shin, tall(guard, length), pip ? SUIT : ENAMEL, { at: [0, 0, 0.006] });
    const foot: BoneName = `foot${side}`;
    const w = pip ? 0.127 : 0.114;
    b.main("shell", foot, box(w, 0.038, 0.186), SOLE, { at: [0, 0.019, 0.026] });
    b.main("shell", foot, block(w + 0.002, 0.063, 0.181, 0.03), pip ? PEARL : ENAMEL, {
      at: [0, 0.054, 0.027],
    });
    b.add("suit", foot, box(w * 0.82, 0.057, 0.105), SUIT_DEEP, { at: [0, 0.079, -0.005] });
    b.add("suit", foot, box(w * 0.86, 0.031, 0.036), SUIT, { at: [0, 0.074, 0.046] });
  }
}

/** Sections given along a unit limb, stretched to its real length so nothing scales a bone. */
function tall(rings: readonly Ring[], length: number): BufferGeometry {
  const g = shell(
    rings.map(([y, w, d]) => [y * length, w, d] as const),
    3.2,
    LIMB_SIDES,
  );
  return g.rotateX(-PI / 2);
}

function addArms(b: Builder, pip: boolean) {
  const { upperArm, forearm } = PROPORTIONS[pip ? "pip" : "courier"];
  const lower = forearm * (1 - WRIST);
  for (const side of ["Left", "Right"] as const) {
    const s = side === "Left" ? 1 : -1;
    const upper: BoneName = `upperArm${side}`;
    b.add("shell", upper, box(0.05, upperArm, 0.056), RUBBER, { at: [0, upperArm / 2, 0] });
    b.add("shell", upper, ball(0.037), SOLE);
    const sleeve: readonly Ring[] = [
      [0.18, 0.064, 0.072],
      [0.24, 0.082, 0.087],
      [0.68, 0.095, 0.1],
      [0.94, 0.084, 0.089],
      [1.13, 0.023, 0.022],
    ];
    b.main(pip ? "shell" : "suit", upper, tall(sleeve, upperArm), pip ? PEARL : SUIT, {
      at: [s * 0.006, 0, 0],
    });
    const fore: BoneName = `forearm${side}`;
    b.add("shell", fore, box(0.052, lower, 0.055), INK, { at: [0, lower / 2, 0] });
    const cuff: readonly Ring[] = [
      [0.11, 0.058, 0.054],
      [0.18, 0.078, 0.075],
      [0.34, 0.089, 0.092],
      [0.79, 0.083, 0.081],
      [0.86, 0.065, 0.071],
    ];
    b.main(pip ? "suit" : "shell", fore, tall(cuff, lower), pip ? SUIT : ENAMEL);
    const hand: BoneName = `hand${side}`;
    b.add("suit", hand, box(0.08, 0.024, 0.076), SUIT_DEEP, { at: [0, 0.052, 0] });
    const mitten: BoneName = side === "Left" ? "fingers" : hand;
    const glove = pip ? PEARL : EDGE;
    b.main("shell", mitten, block(0.082, 0.085, 0.079, 0.033), glove, { at: [0, -0.016, 0.002] });
    b.add("shell", mitten, box(0.032, 0.05, 0.032), glove, {
      at: [-s * 0.032, 0.002, 0.034],
      turn: [0, 0, -s * 0.32],
    });
  }
}

/** One open, lit palm, readable even if the project color is hidden. */
function addPalm(b: Builder) {
  b.main("light", "palm", block(0.103, 0.11, 0.063, 0.029), FINGER, { at: [0, -0.008, 0.006] });
  for (const i of [-1, 0, 1]) {
    b.main("light", "palm", box(0.031, 0.082, 0.04), FINGER, {
      at: [i * 0.034, i === 0 ? -0.073 : -0.064, 0.005],
      turn: [0, 0, -i * 0.11],
    });
  }
  b.main("light", "palm", box(0.038, 0.075, 0.046), FINGER, {
    at: [0.058, -0.011, 0.007],
    turn: [0, 0, 0.54],
  });
  b.add("light", "palm", new CylinderGeometry(0.047, 0.047, 0.011, 14), AMBER, {
    at: [0, -0.01, 0.039],
    turn: FACING,
  });
  b.add("light", "palm", box(0.014, 0.036, 0.006), GLYPH, { at: [0, -0.022, 0.046] });
  b.add("light", "palm", box(0.014, 0.013, 0.006), GLYPH, { at: [0, 0.012, 0.046] });
}

function addProps(b: Builder) {
  for (const s of [-1, 1]) {
    const lean = [0, 0, s * 0.24] as const;
    const leaf = (x: number, y: number): Place => {
      const p = new Vector3(s * x, y, 0).applyEuler(new Euler(...lean));
      return { at: [p.x, p.y, p.z], turn: lean };
    };
    b.main("suit", "book", box(0.19, 0.019, 0.2), SUIT_DEEP, leaf(0.094, 0));
    b.add("shell", "book", box(0.175, 0.021, 0.181), LEAF, leaf(0.091, 0.018));
    b.add("shell", "book", box(0.1, 0.004, 0.09), EDGE, leaf(0.092, 0.028));
  }
  b.add("shell", "hammer", rod(0.013, 0.26), WOOD, { at: [0, 0, 0.09], turn: FACING });
  b.main("shell", "hammer", box(0.06, 0.13, 0.062), STEEL, { at: [0, 0, 0.21] });
  b.main("shell", "beaker", new CylinderGeometry(0.022, 0.062, 0.12, 10), GLASS, {
    at: [0, 0.1, 0.02],
  });
  b.add("shell", "beaker", rod(0.026, 0.05), GLASS, { at: [0, 0.17, 0.02] });
}

const SHADOW_RADIUS = 0.3;
/** World meters above the street: just over the raised plaza, and under the amber ring. */
const SHADOW_LIFT = 0.09;

function addShadow(b: Builder, pip: boolean) {
  // A fan with its darkest point under the body.
  const p: number[] = [0, 0, 0];
  const index: number[] = [];
  for (let i = 0; i < 20; i++) {
    const angle = (2 * PI * i) / 20;
    p.push(Math.sin(angle) * SHADOW_RADIUS, 0, Math.cos(angle) * SHADOW_RADIUS);
    index.push(0, i + 1, ((i + 1) % 20) + 1);
  }
  const fan = new BufferGeometry();
  fan.setAttribute("position", new Float32BufferAttribute(p, 3));
  fan.setIndex(index);
  fan.computeVertexNormals();
  b.add("shadow", "ground", fan, BLACK, {
    at: [0, SHADOW_LIFT / (BODY_SCALE * agentScale(pip ? "subagent" : "session")), 0],
  });
}

const built = new Map<string, BufferGeometry>();

function pooled(key: string, make: () => BufferGeometry): BufferGeometry {
  let g = built.get(key);
  if (g === undefined) {
    g = make();
    built.set(key, g);
  }
  return g;
}

/** The whole robot: a group per role, in the order of `ROLES`. Shared by every robot of a kind. */
export function robotGeometry(kind: RobotKind): BufferGeometry {
  return pooled(kind, () => {
    const pip = kind === "pip";
    const b = new Builder(pip ? PIP_OUTLINE : OUTLINE);
    addShadow(b, pip);
    addHelmet(b, pip);
    addTorso(b, pip);
    addLegs(b, pip);
    addArms(b, pip);
    addPalm(b);
    addProps(b);
    return b.build();
  });
}

/** Plain copies of the helmet and the chest: what the pointer hits and the hover glow outlines. */
export function helmetGeometry(kind: RobotKind): BufferGeometry {
  return pooled(`helmet:${kind}`, () =>
    shell(kind === "pip" ? PIP_HELMET : COURIER_HELMET, kind === "pip" ? 3.2 : 4.2, 14),
  );
}

export function chestGeometry(kind: RobotKind): BufferGeometry {
  return pooled(`chest:${kind}`, () =>
    normalized(shell(kind === "pip" ? PIP_CHEST : COURIER_CHEST, 3.2, 12), { turn: UPRIGHT }),
  );
}

/** The collar around the neck, on its own: a team or a family shares its color. */
export function collarGeometry(kind: RobotKind): BufferGeometry {
  return pooled(`collar:${kind}`, () =>
    kind === "pip"
      ? normalized(new CylinderGeometry(0.106, 0.109, 0.05, 14), { at: [0, 0.22, 0] })
      : normalized(block(0.231, 0.06, 0.184, 0.021), { at: [0, 0.25, 0] }),
  );
}

/** Around one part of a leg in any pose: for the pointer. */
export function legGeometry(kind: RobotKind, part: "thigh" | "shin" | "foot"): BufferGeometry {
  return pooled(`${part}:${kind}`, () => {
    if (part === "foot") return normalized(box(0.13, 0.1, 0.19), { at: [0, 0.05, 0.026] });
    const length = legLength(PROPORTIONS[kind].hip);
    return normalized(box(0.1, length, 0.1), { at: [0, length / 2, 0] });
  });
}

/** Around an upper arm, or a forearm with its glove, in any pose: for the pointer. */
export function armGeometry(kind: RobotKind, part: "upperArm" | "forearm"): BufferGeometry {
  return pooled(`${part}:${kind}`, () => {
    const length = PROPORTIONS[kind][part];
    // A forearm starts at the wrist, and the glove hangs below that.
    const [from, to] = part === "upperArm" ? [0, length] : [-0.11, length * (1 - WRIST)];
    return normalized(box(0.11, to - from, 0.11), { at: [0, (from + to) / 2, 0] });
  });
}

/** Around the backpack, which stands out of the plain chest. For the pointer. */
export function packGeometry(kind: RobotKind): BufferGeometry {
  return pooled(`pack:${kind}`, () =>
    normalized(box(0.21, 0.18, 0.13), { at: [0, 0.138, kind === "pip" ? -0.142 : -0.123] }),
  );
}

/** What stands out of the plain helmet: vane or antenna, ear dials, visor and eyes. For the pointer. */
export function headReachGeometry(kind: RobotKind): BufferGeometry {
  return pooled(`head:${kind}`, () => {
    const [x, y, z, r] = DIAL[kind];
    const parts = [
      kind === "pip"
        ? normalized(rod(0.045, 0.18), onAntenna(0.08))
        : normalized(
            // A little larger than the thin vane and its outline.
            shell(
              VANE.map(([along, w, h]) => [along * 1.2, w + 0.03, h + 0.03]),
              3.4,
              8,
            ),
            vanePlace(),
          ),
      // One rod through the head, from dial to dial.
      normalized(rod(r + 0.01, 2 * (x + 0.065)), { at: [0, y, z], turn: SIDEWAYS }),
      normalized(visorShell(kind), {}),
      // The eyes, just before it.
      kind === "pip"
        ? normalized(box(0.22, 0.12, 0.05), { at: [0, 0, 0.208] })
        : normalized(box(0.28, 0.18, 0.05), { at: [0, 0, 0.183] }),
    ];
    const whole = mergeGeometries(parts);
    for (const part of parts) part.dispose();
    return whole;
  });
}

/** Around something held, where its bone holds it: for the pointer. */
export function heldGeometry(prop: "book" | "hammer" | "beaker"): BufferGeometry {
  return pooled(`held:${prop}`, () => {
    if (prop === "book") return normalized(box(0.4, 0.11, 0.22), { at: [0, 0.0225, 0] });
    if (prop === "hammer") return normalized(box(0.1, 0.16, 0.31), { at: [0, 0, 0.1075] });
    return normalized(box(0.16, 0.18, 0.17), { at: [0, 0.11, 0.02] });
  });
}

/** Around the open palm, a little larger than it: what the pointer hits while it is raised. */
export function palmGeometry(): BufferGeometry {
  return pooled("palm", () => normalized(box(0.19, 0.2, 0.12), { at: [0.012, -0.035, 0.008] }));
}

export function disposeRobotGeometry(): void {
  for (const g of built.values()) g.dispose();
  built.clear();
}
