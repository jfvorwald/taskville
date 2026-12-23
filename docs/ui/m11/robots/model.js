// Both silhouettes face +Z. Positions are in units of one Logbook figure.
import * as T from "../../../../apps/web/node_modules/three/build/three.module.js";
import { RoundedBoxGeometry } from "../../../../apps/web/node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js";

const PI = Math.PI;
const vec = (x, y, z) => new T.Vector3(x, y, z);
const up = vec(0, 1, 0);
const shared = new Map();
function cached(key, create) {
  if (!shared.has(key)) shared.set(key, create());
  return shared.get(key);
}
function paint(color, roughness = 0.4, metalness = 0.05, emission = 0.02) {
  return cached(
    ["paint", color, roughness, metalness, emission].join(),
    () =>
      new T.MeshStandardMaterial({
        color,
        roughness,
        metalness,
        emissive: color,
        emissiveIntensity: emission,
      }),
  );
}
function light(color) {
  return cached("light" + color, () => new T.MeshBasicMaterial({ color, toneMapped: false }));
}
const enamel = paint("#e1effe", 0.34, 0.1, 0.12);
const pearl = paint("#fff3dc", 0.39, 0.06, 0.1);
const edge = paint("#95a8c2", 0.41, 0.28, 0.04);
const ink = paint("#19273b", 0.48, 0.2);
const sole = paint("#223651", 0.75);
const rubber = paint("#101c30", 0.72);
const nickel = paint("#7393ae", 0.29, 0.6);
const steel = paint("#647b9c", 0.35, 0.32, 0.15);
const screen = paint("#07182e", 0.19, 0.4, 0.25);
const optic = light("#bcfaff");
const amber = light("#ffbe50");
const warm = paint("#ff9b26", 0.32, 0.06, 0.38);
const leaf = paint("#eaf6ff", 0.7, 0.02, 0.18);

function group(parent, name = "", x = 0, y = 0, z = 0) {
  const g = new T.Group();
  g.name = name;
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
function part(p, geo, mat, x = 0, y = 0, z = 0, name = "") {
  const m = new T.Mesh(geo, mat);
  m.name = name;
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = !mat.isMeshBasicMaterial;
  p.add(m);
  return m;
}
function block(p, mat, x, y, z, w, h, d, r, rotation = 0) {
  const geo = cached(
    ["block", w, h, d, r].join(),
    () => new RoundedBoxGeometry(w, h, d, r > 0.022 ? 3 : 2, r),
  );
  const b = part(p, geo, mat, x, y, z);
  b.rotation.z = rotation;
  return b;
}
function axis(p, mat, x, y, z, r, h, side = false) {
  const geo = cached(["axis", r, h].join(), () => new T.CylinderGeometry(r, r, h, 24));
  const m = part(p, geo, mat, x, y, z);
  if (side) m.rotation.z = PI / 2;
  return m;
}
function button(p, mat, x, y, z, r, h) {
  const m = axis(p, mat, x, y, z, r, h);
  m.rotation.x = PI / 2;
  return m;
}
function ball(p, mat, x, y, z, r) {
  return part(
    p,
    cached("ball" + r, () => new T.SphereGeometry(r, 18, 12)),
    mat,
    x,
    y,
    z,
  );
}

// Successive superellipse sections give the helmet a rolled lip, the lens a crown
// and the chest a genuine taper. Width and height are full spans of each section.
function shell(p, mat, rings, n = 3.5, segments = 40) {
  const geom = cached(["shell", rings, n, segments].join(), () => {
    const positions = [],
      indices = [];
    const power = (a) => Math.sign(a) * Math.abs(a) ** (2 / n);
    for (const [z, w, h, y = 0] of rings) {
      const off = positions.length / 3;
      for (let i = 0; i < segments; i++) {
        const angle = (2 * PI * i) / segments;
        positions.push(w * 0.5 * power(Math.cos(angle)), y + h * 0.5 * power(Math.sin(angle)), z);
        if (off) {
          const a = off + i,
            b = off + ((i + 1) % segments);
          indices.push(a - segments, b - segments, b, a - segments, b, a);
        }
      }
    }
    const last = positions.length / 3 - segments;
    for (let i = 1; i < segments - 1; i++) indices.push(0, i + 1, i, last, last + i, last + i + 1);
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(positions, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    return g;
  });
  return part(p, geom, mat);
}
function standing(p, mat, rings, n = 3.2) {
  const m = shell(p, mat, rings, n, 28);
  m.rotation.x = -PI / 2;
  return m;
}
function teamKit(look) {
  const mint = look.mark === "lantern";
  return {
    mark: look.mark,
    ink: paint(mint ? "#239e91" : "#6256cc", 0.42, 0.1, 0.11),
    fabric: paint(mint ? "#35b79c" : "#7667e1", 0.65, 0.0, 0.08),
    color: paint(mint ? "#6addbe" : "#a59aff", 0.33, 0.05, 0.16),
    bright: light(mint ? "#8affda" : "#c6bfff"),
  };
}
function insignia(p, team, x, y, z, mat) {
  const g = group(p, "project mark", x, y, z);
  if (team.mark === "kite") {
    block(g, mat, 0, 0, 0, 0.055, 0.055, 0.012, 0.005, PI / 4);
  } else {
    button(g, mat, 0, 0, 0, 0.03, 0.012).scale.z = 0.78;
    for (let s of [-1, 1]) block(g, mat, 0, s * 0.032, 0, 0.035, 0.008, 0.01, 0.003);
  }
  return g;
}

function helmet(head, team, pip) {
  if (pip) {
    shell(
      head,
      pearl,
      [
        [-0.177, 0.22, 0.13],
        [-0.169, 0.327, 0.222],
        [-0.142, 0.418, 0.307],
        [-0.091, 0.485, 0.358],
        [-0.025, 0.51, 0.379],
        [0.074, 0.504, 0.374],
        [0.117, 0.488, 0.359],
        [0.15, 0.454, 0.336],
        [0.167, 0.412, 0.301],
        [0.169, 0.35, 0.257],
      ],
      3.2,
      52,
    );
    shell(
      head,
      team.ink,
      [
        [0.135, 0.411, 0.297],
        [0.165, 0.433, 0.317],
        [0.177, 0.421, 0.302],
        [0.178, 0.38, 0.267],
      ],
      3.1,
    );
    shell(
      head,
      screen,
      [
        [0.164, 0.403, 0.281],
        [0.175, 0.416, 0.296],
        [0.195, 0.389, 0.27],
        [0.209, 0.331, 0.233],
        [0.219, 0.223, 0.155],
        [0.223, 0.092, 0.073],
      ],
      3.25,
      52,
    );
    for (const s of [-1, 1]) {
      axis(head, ink, s * 0.242, -0.006, -0.029, 0.092, 0.039, true);
      axis(head, team.color, s * 0.261, -0.006, -0.029, 0.079, 0.031, true);
      axis(head, team.ink, s * 0.277, -0.006, -0.029, 0.048, 0.009, true);
      axis(head, team.bright, s * 0.283, -0.006, -0.029, 0.024, 0.006, true);
    }
    const pin = group(head, "receiver", 0.114, 0.164, -0.058);
    pin.rotation.z = -0.31;
    pin.rotation.x = -0.2;
    axis(pin, team.ink, 0, 0.014, 0, 0.034, 0.045);
    axis(pin, nickel, 0, 0.07, 0, 0.011, 0.092);
    ball(pin, team.color, 0, 0.124, 0, 0.036);
    ball(pin, team.bright, 0.011, 0.138, 0.018, 0.013);
  } else {
    shell(
      head,
      enamel,
      [
        [-0.18, 0.2, 0.13, 0.012],
        [-0.161, 0.298, 0.208, 0.014],
        [-0.103, 0.379, 0.27, 0.015],
        [-0.05, 0.4, 0.287, 0.01],
        [0.067, 0.402, 0.291],
        [0.128, 0.383, 0.269],
        [0.163, 0.325, 0.232],
        [0.169, 0.27, 0.174],
      ],
      4.2,
      48,
    );
    shell(
      head,
      ink,
      [
        [0.075, 0.365, 0.15],
        [0.103, 0.394, 0.189],
        [0.126, 0.398, 0.185],
        [0.15, 0.361, 0.176],
        [0.164, 0.324, 0.163],
      ],
      3.55,
    );
    shell(
      head,
      screen,
      [
        [0.112, 0.382, 0.151],
        [0.133, 0.395, 0.172],
        [0.162, 0.37, 0.16],
        [0.181, 0.308, 0.139],
        [0.189, 0.2, 0.111],
        [0.192, 0.06, 0.06],
      ],
      4.3,
    );
    // The short swept vane is on one side only, like the tail of a dispatch envelope.
    for (const s of [-1, 1]) {
      axis(head, ink, s * 0.197, -0.004, -0.022, 0.077, 0.031, true);
      axis(head, team.ink, s * 0.211, -0.004, -0.022, 0.066, 0.025, true);
      axis(head, team.color, s * 0.225, -0.004, -0.022, 0.05, 0.012, true);
      axis(head, team.bright, s * 0.232, -0.004, -0.022, 0.02, 0.004, true);
    }
    const fin = group(head, "ear vane", 0.205, 0.015, -0.055);
    fin.rotation.x = -0.79;
    const b = standing(
      fin,
      team.color,
      [
        [0, 0.032, 0.05],
        [0.07, 0.046, 0.075],
        [0.208, 0.029, 0.033],
        [0.22, 0.016, 0.012],
      ],
      3.4,
    );
    b.rotation.y = 0.11;
    for (let i = -1; i <= 1; i++)
      block(head, ink, i * 0.028, -0.018, -0.178, 0.012, 0.062, 0.011, 0.005);
  }
  const eyes = group(head, "eyes", 0, pip ? 0.001 : -0.001, pip ? 0.219 : 0.1885);
  for (const s of [-1, 1]) {
    const w = pip ? 0.047 : 0.035,
      h = pip ? 0.097 : 0.067;
    const eye = shell(
      eyes,
      optic,
      [
        [-0.006, w, h],
        [0.008, w, h],
        [0.009, w * 0.92, h * 0.94],
      ],
      pip ? 2.42 : 3.6,
      24,
    );
    eye.position.x = s * (pip ? 0.077 : 0.068);
    eye.rotation.y = s * 0.102;
  }
  return eyes;
}

function torso(g, team, pip) {
  const shellMat = pip ? team.color : enamel;
  const w = pip ? 0.292 : 0.272;
  standing(g, rubber, [
    [-0.063, 0.152, 0.12],
    [-0.043, 0.205, 0.15],
    [-0.006, 0.216, 0.156],
    [0.028, 0.201, 0.142],
    [0.082, 0.156, 0.127],
  ]);
  standing(g, team.ink, [
    [-0.008, 0.176, 0.13],
    [0.012, 0.217, 0.168],
    [0.035, 0.237, 0.18],
    [0.048, 0.202, 0.146],
  ]);
  standing(
    g,
    shellMat,
    pip
      ? [
          [0.012, 0.16, 0.135],
          [0.023, 0.208, 0.176],
          [0.063, 0.274, 0.218],
          [0.14, 0.292, 0.222],
          [0.193, 0.274, 0.201],
          [0.222, 0.206, 0.18],
          [0.228, 0.157, 0.144],
        ]
      : [
          [0.027, 0.158, 0.132],
          [0.038, 0.187, 0.145],
          [0.082, 0.224, 0.169],
          [0.168, w, 0.19],
          [0.203, 0.267, 0.18],
          [0.239, 0.201, 0.142],
          [0.247, 0.137, 0.12],
        ],
    pip ? 2.9 : 3.55,
  );
  const y = pip ? 0.215 : 0.24;
  axis(g, ink, 0, y + 0.027, 0, 0.072, 0.108);
  if (pip) {
    axis(g, team.ink, 0, y - 0.003, 0, 0.109, 0.035);
    axis(g, pearl, 0, y + 0.015, 0, 0.106, 0.031);
  } else {
    block(g, team.ink, 0, y + 0.001, 0, 0.22, 0.045, 0.178, 0.022);
    block(g, team.color, 0, y + 0.019, 0, 0.231, 0.042, 0.184, 0.021);
  }
  if (!pip) {
    // A diagonal courier strap disappears behind the clasp.
    block(g, team.fabric, 0, 0.135, 0.094, 0.035, 0.274, 0.014, 0.007, -0.767);
    const clasp = block(g, ink, 0.006, 0.138, 0.103, 0.082, 0.082, 0.018, 0.012, PI / 4);
    clasp.scale.x = 0.9;
    insignia(g, team, 0.006, 0.138, 0.113, team.bright).scale.setScalar(0.83);
    block(g, team.fabric, -0.097, 0.02, 0.043, 0.081, 0.079, 0.105, 0.015);
    block(g, team.color, -0.097, 0.04, 0.097, 0.086, 0.033, 0.019, 0.009);
  } else {
    insignia(g, team, 0, 0.13, 0.113, ink);
  }
  const pack = group(g, "backpack", 0, 0.135, pip ? -0.119 : -0.1);
  block(pack, ink, 0, 0, 0, w * 0.74, 0.169, 0.079, 0.034);
  block(pack, pip ? pearl : team.color, 0, 0.005, -0.039, w * 0.65, 0.145, 0.066, 0.032);
  block(pack, team.ink, 0, 0.01, -0.071, 0.094, 0.023, 0.012, 0.006);
}

function makeBook(parent, team) {
  const book = group(parent, "book");
  for (const s of [-1, 1]) {
    const side = group(book);
    side.rotation.z = s * 0.24;
    block(side, team.ink, s * 0.094, 0, 0, 0.19, 0.019, 0.2, 0.008);
    block(side, leaf, s * 0.091, 0.018, 0, 0.175, 0.021, 0.181, 0.008);
    for (let k = 0; k < 3; k++)
      block(side, edge, s * 0.092, 0.029, -0.042 + k * 0.031, 0.099, 0.002, 0.007, 0.001);
  }
  block(book, ink, 0, 0.005, 0, 0.024, 0.032, 0.205, 0.009);
  return book;
}

export function footPath(f) {
  const phase = f - Math.floor(f);
  if (phase <= 0.5) return { y: 0, z: 0.15 - 0.6 * phase };
  const q = 2 * phase - 1;
  return {
    y: 0.078 * Math.sin(PI * q) ** 2,
    z: -0.15 + 0.3 * q - (0.6 * Math.sin(2 * PI * q)) / (2 * PI),
  };
}

function makeLeg(p, s, team, pip) {
  const side = s === 1 ? "left" : "right";
  const upper = group(p, side + " thigh");
  standing(
    upper,
    steel,
    [
      [-0.015, 0.05, 0.05],
      [0.056, 0.072, 0.071],
      [0.73, 0.084, 0.084],
      [0.865, 0.079, 0.082],
      [0.92, 0.054, 0.067],
    ],
    3.1,
  );
  const shin = group(p, side + " shin");
  block(shin, rubber, 0, 0.5, 0, 0.062, 1, 0.069, 0.029);
  const shield = standing(
    shin,
    pip ? team.color : enamel,
    [
      [0.11, 0.062, 0.066],
      [0.22, 0.083, 0.09],
      [0.64, 0.095, 0.099],
      [0.79, 0.085, 0.097],
      [0.84, 0.067, 0.084],
    ],
    3.2,
  );
  shield.position.z = 0.006;
  const knee = ball(p, sole, 0, 0, 0, 0.043);
  const foot = group(p, side + " boot");
  const w = pip ? 0.127 : 0.114;
  block(foot, sole, 0, 0.019, 0.026, w, 0.038, 0.186, 0.018);
  block(foot, pip ? pearl : enamel, 0, 0.054, 0.027, w + 0.002, 0.063, 0.181, 0.031);
  block(foot, team.ink, 0, 0.079, -0.005, w * 0.86, 0.057, 0.111, 0.027);
  block(foot, team.color, 0, 0.072, 0.046, w * 0.86, 0.031, 0.036, 0.014);
  return { s, upper, shin, foot, knee };
}

function makeArm(p, s, team, pip) {
  const side = s === 1 ? "left" : "right";
  const upper = group(p, side + " upper arm");
  block(upper, rubber, 0, 0.48, 0, 0.059, 1, 0.067, 0.029);
  const sleeve = standing(upper, pip ? pearl : team.color, [
    [0.18, 0.064, 0.072],
    [0.24, 0.082, 0.087],
    [0.68, 0.095, 0.1],
    [0.94, 0.084, 0.089],
    [1.09, 0.051, 0.06],
    [1.13, 0.023, 0.022],
  ]);
  sleeve.position.x = s * 0.006;
  const lower = group(p, side + " forearm");
  block(lower, ink, 0, 0.47, 0, 0.061, 1, 0.065, 0.03);
  standing(lower, pip ? team.color : enamel, [
    [0.11, 0.058, 0.054],
    [0.18, 0.078, 0.075],
    [0.34, 0.089, 0.092],
    [0.79, 0.083, 0.081],
    [0.86, 0.065, 0.071],
  ]);
  const elbow = ball(p, sole, 0, 0, 0, 0.037);
  const hand = group(p, side + " glove");
  block(hand, ink, 0, 0.011, 0, 0.073, 0.076, 0.072, 0.028);
  block(hand, team.ink, 0, 0.052, 0, 0.082, 0.024, 0.078, 0.012);
  const fingers = group(hand, "mitten");
  block(fingers, pip ? pearl : edge, 0, -0.016, 0.002, 0.082, 0.085, 0.079, 0.033);
  block(
    fingers,
    pip ? pearl : edge,
    -s * 0.032,
    0.002,
    0.03,
    0.035,
    0.054,
    0.035,
    0.017,
    -s * 0.32,
  );
  // One open, illuminated palm, readable even if the project colour is hidden.
  const pad = group(hand, s === 1 ? "palm-light" : "palm-back");
  block(pad, warm, 0, -0.008, 0.006, 0.103, 0.11, 0.063, 0.029);
  for (const i of [-1, 0, 1]) {
    block(
      pad,
      warm,
      i * 0.034,
      i === 0 ? -0.073 : -0.064,
      0.005,
      0.033,
      0.082,
      0.043,
      0.016,
      -i * 0.11,
    );
  }
  block(pad, warm, 0.058, -0.011, 0.007, 0.042, 0.079, 0.052, 0.021, 0.54);
  button(pad, amber, 0, -0.01, 0.039, 0.046, 0.011);
  block(pad, ink, 0, -0.022, 0.046, 0.014, 0.036, 0.006, 0.003);
  button(pad, ink, 0, 0.011, 0.046, 0.008, 0.006);
  return { s, upper, lower, hand, elbow, pad, fingers };
}

function link(segment, a, b) {
  const span = b.clone().sub(a);
  segment.position.copy(a);
  segment.scale.y = span.length();
  segment.quaternion.setFromUnitVectors(up, span.normalize());
}

// The target is the centre of the glove. The pole picks which way the elbow
// folds so that a side view never looks like a telescoping sleeve.
function bendArm(shoulder, palm, pole, pip) {
  const upper = pip ? 0.19 : 0.205,
    reach = pip ? 0.225 : 0.238;
  const direction = palm.clone().sub(shoulder);
  const distance = direction.length();
  direction.normalize();
  const along = (distance * distance + upper * upper - reach * reach) / (2 * distance);
  const bend = Math.sqrt(Math.max(0, upper * upper - along * along));
  pole.addScaledVector(direction, -direction.dot(pole)).normalize();
  return shoulder.clone().addScaledVector(direction, along).addScaledVector(pole, bend);
}

export class Robot {
  constructor(name, look) {
    const pip = name === "pip";
    this.pip = pip;
    this.root = new T.Group();
    this.root.name = name;
    const team = teamKit(look);
    this.hip = pip ? 0.333 : 0.414;
    this.h = pip ? 0.474 : 0.453;
    this.body = group(this.root, "spine");
    torso(this.body, team, pip);
    this.head = group(this.body, "helmet", 0, this.h, 0);
    this.eyes = helmet(this.head, team, pip);
    this.legs = [-1, 1].map((s) => makeLeg(this.root, s, team, pip));
    this.arms = [-1, 1].map((s) => makeArm(this.body, s, team, pip));
    this.book = makeBook(this.body, team);
    this.pose("stand", 0);
  }

  pose(action, t) {
    const { pip, hip, body, head, arms, legs } = this;
    const asks = action === "ask",
      moving = action === "walk",
      reads = action === "read" || action === "helper";
    const cycle = t * 2 * PI;
    const sway = moving ? Math.sin(cycle) : 0;
    const tilt = moving ? Math.cos(cycle) : 0;
    const rise = moving ? -0.018 * Math.cos(cycle * 2) : 0;
    body.position.set(0.012 * sway, hip + rise, 0);
    body.rotation.set(
      moving ? 0.105 : reads ? 0.044 : 0,
      -0.102 * tilt,
      asks ? 0.045 : -sway * 0.038,
    );
    head.rotation.set(
      asks ? -0.21 : reads ? 0.241 : moving ? -0.148 : -0.16,
      asks ? 0.07 : tilt * 0.084,
      asks ? 0.09 : moving ? sway * 0.024 : pip ? 0.039 : -0.046,
    );
    head.position.z = reads ? 0.043 : 0;
    this.eyes.position.y = reads ? (pip ? -0.018 : -0.009) : asks ? 0.008 : 0;
    this.book.visible = reads;
    this.book.position.set(0, 0.08, 0.278);
    this.book.rotation.x = 0.45;
    for (const l of legs) {
      const { s } = l;
      const dx = pip ? 0.071 : 0.069;
      const f = moving ? footPath(t + (s === 1 ? 0.5 : 0)) : { y: 0, z: 0.018 * s };
      const x = s * (dx + 0.023);
      const ankle = vec(x, 0.089 + f.y, f.z);
      const socket = vec(s * dx + 0.012 * sway, body.position.y - 0.015, 0);
      const knee = ankle.clone().add(socket).multiplyScalar(0.5);
      const length = (hip - 0.101) / 2 + 0.011;
      const bend = Math.sqrt(Math.max(0, length ** 2 - socket.distanceToSquared(ankle) / 4));
      knee.addScaledVector(
        vec(s * 0.08, (ankle.z - socket.z) / (socket.y - ankle.y), 1).normalize(),
        bend,
      );
      l.knee.position.copy(knee);
      link(l.upper, knee, socket);
      link(l.shin, ankle, knee);
      l.foot.position.set(x, f.y, f.z);
      l.foot.rotation.y = s * (moving ? 0.047 : 0.135);
      l.foot.rotation.x = moving ? f.y * 2.2 : 0;
    }
    for (const a of arms) {
      const { s, hand } = a;
      const raised = s === 1 && asks;
      const shoulder = vec(s * (pip ? 0.17 : 0.161), pip ? 0.189 : 0.192, 0.003);
      const pole = vec(s * 0.12, 0, -1);
      const palm = vec(s * 0.209, pip ? -0.124 : -0.166, 0.08);
      hand.rotation.set(-0.23, s * 0.55, s * 0.1);
      if (raised) {
        pole.set(s * 0.9, -0.47, -0.24);
        palm.set(pip ? 0.461 : 0.478, pip ? 0.475 : 0.479, -0.016);
        hand.rotation.set(-0.29, 0.26, PI - 0.13);
      } else if (reads) {
        pole.set(s * 0.45, -1, 0);
        palm.set(s * 0.168, 0.078, 0.234);
        hand.rotation.set(-1.68, -s * 0.4, 0);
      } else if (moving) {
        palm.set(s * 0.19, -0.105 + 0.061 * tilt * s, 0.051 + 0.218 * tilt * s);
        hand.rotation.x = -0.4 - 0.57 * tilt * s;
      }
      hand.position.copy(palm);
      a.fingers.visible = !raised;
      hand.scale.setScalar(raised ? 1.08 : 1);
      a.pad.visible = raised;
      const elbow = bendArm(shoulder, palm, pole, pip);
      if (!raised) {
        const dir = elbow.clone().sub(palm).normalize();
        hand.quaternion.slerp(new T.Quaternion().setFromUnitVectors(up, dir), reads ? 0.48 : 0.68);
      }
      a.elbow.position.copy(elbow);
      const wrist = palm.clone().lerp(elbow, 0.224);
      link(a.upper, elbow, shoulder);
      link(a.lower, wrist, elbow);
    }
  }
}
