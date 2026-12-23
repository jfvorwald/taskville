// The block people. Pale bodies so they never sink into the ground, a project mark on the chest,
// and one of four crests so two sessions with one name still have two silhouettes.
import * as THREE from "three";
import { mark } from "./buildings.js";
import { Kit, place } from "./kit.js";

export const NEEDS = "#ff6a55";
const VISOR = "#141b38";

// Everyone carries a thin dark outline, so a pale body reads against a lit window as well as
// against the street. Pointed at or selected, the outline turns white and thicker.
const hull = (color, width) => {
  const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `vec3 transformed = position + normal * ${width};`,
    );
  };
  m.customProgramCacheKey = () => `hull ${width}`;
  return m;
};
const QUIET = hull("#121a3c", 0.015);
const LIT = hull("#ffffff", 0.036);

const eyeGlow = new THREE.MeshBasicMaterial({ vertexColors: true });
const propMatte = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.7,
  side: THREE.DoubleSide,
});

const geo = (build) => {
  const k = new Kit({ ground: false });
  build(k);
  const out = {};
  for (const mesh of k.build({ matte: propMatte, glow: eyeGlow, lamp: eyeGlow, glass: propMatte })
    .children) {
    out[mesh.name] = mesh.geometry;
  }
  return out;
};

const W = "#ffffff";
const CRESTS = [
  (k) => k.post(0.014, 0.13, 0, 1.06, 0, W).post(0.036, 0.06, 0, 1.17, 0, W), // antenna
  (k) => k.box(0.07, 0.11, 0.3, 0, 1.05, -0.01, W, { r: 0.03 }), // fin
  (k) =>
    k
      .box(0.08, 0.13, 0.08, -0.13, 1.05, 0, W, { r: 0.02 })
      .box(0.08, 0.13, 0.08, 0.13, 1.05, 0, W, { r: 0.02 }), // ears
  (k) =>
    k
      .box(0.42, 0.055, 0.38, 0, 1.05, 0.03, W, { r: 0.02 })
      .box(0.28, 0.07, 0.26, 0, 1.09, 0, W, { r: 0.03 }), // cap
];

const bodies = new Map();
function bodyGeometry(crest, markName) {
  const key = `${crest} ${markName}`;
  if (!bodies.has(key)) {
    bodies.set(
      key,
      geo((k) => {
        k.box(0.42, 0.4, 0.27, 0, 0.33, 0, W, { r: 0.05 });
        k.box(0.36, 0.05, 0.24, 0, 0.29, 0, "#b9bfe0", { r: 0.02 });
        k.box(0.4, 0.31, 0.34, 0, 0.75, 0, W, { r: 0.06 });
        k.box(0.31, 0.155, 0.03, 0, 0.83, 0.163, VISOR, { r: 0.012, surface: "glass" });
        k.box(0.055, 0.07, 0.02, -0.075, 0.872, 0.176, "#dffaff", { r: 0, surface: "glow" });
        k.box(0.055, 0.07, 0.02, 0.075, 0.872, 0.176, "#dffaff", { r: 0, surface: "glow" });
        k.box(0.24, 0.24, 0.05, 0, 0.43, -0.15, "#c3c8ea", { r: 0.03 });
        mark(k, markName, place(0, 0.535, 0.142, { scale: 0.15 }), VISOR, "glass");
        CRESTS[crest](k);
      }),
    );
  }
  return bodies.get(key);
}
const leg = geo((k) =>
  k
    .box(0.155, 0.32, 0.18, 0, -0.32, 0, W, { r: 0.035 })
    .box(0.165, 0.07, 0.24, 0, -0.33, 0.025, "#aab1d8", { r: 0.025 }),
).matte;
const arm = geo((k) =>
  k
    .box(0.115, 0.34, 0.14, 0, -0.31, 0, W, { r: 0.04 })
    .box(0.125, 0.09, 0.15, 0, -0.35, 0, "#aab1d8", { r: 0.03 }),
).matte;

// What a pair of hands is busy with. Each prop is a shape you can tell apart at arm's length.
const PROPS = {
  read: geo((k) => {
    for (const s of [-1, 1]) {
      k.box(0.24, 0.025, 0.3, s * 0.115, 0.44, 0.36, "#5fb9d8", {
        r: 0.008,
        lean: s * 0.22,
        tilt: 0.5,
      });
      k.box(0.21, 0.025, 0.27, s * 0.11, 0.465, 0.355, "#f4f6ff", {
        r: 0.005,
        lean: s * 0.22,
        tilt: 0.5,
      });
    }
  }),
  edit: geo((k) => {
    k.box(0.5, 0.05, 0.3, 0, 0.27, 0.46, "#b0835f", { r: 0.015 });
    for (const s of [-1, 1]) k.box(0.05, 0.28, 0.22, s * 0.19, 0, 0.46, "#7d5d49", { r: 0.01 });
    k.box(0.24, 0.09, 0.16, 0.02, 0.32, 0.46, "#f4f6ff", { r: 0.012 });
    k.box(0.18, 0.012, 0.03, 0.0, 0.41, 0.46, "#ffb35c", { r: 0, surface: "glow" });
  }),
  write: geo((k) => {
    for (const s of [-1, 1])
      k.box(0.035, 0.6, 0.035, s * 0.17, 0, 0.56, "#7d5d49", { r: 0.008, lean: s * -0.12 });
    k.box(0.46, 0.5, 0.03, 0.02, 0.3, 0.55, "#f4f6ff", { r: 0.01, tilt: 0.12 });
    k.box(0.5, 0.035, 0.07, 0.02, 0.27, 0.54, "#b0835f", { r: 0.01 });
  }),
  test: geo((k) => {
    k.add(
      new THREE.LatheGeometry(
        [
          [0, 0],
          [0.11, 0],
          [0.12, 0.03],
          [0.04, 0.18],
          [0.04, 0.26],
          [0.055, 0.27],
        ].map(([a, b]) => new THREE.Vector2(a, b)),
        18,
      ),
      "#79f0c4",
      "glow",
      place(0.2, 0.42, 0.34),
    );
  }),
  search: geo((k) => {
    k.add(new THREE.TorusGeometry(0.12, 0.025, 8, 24), "#f4f6ff", "matte", place(0.2, 0.72, 0.32));
    k.box(0.04, 0.18, 0.04, 0.2, 0.41, 0.32, "#ffb35c", { r: 0.01 });
  }),
  send: geo((k) => {
    k.post(0.014, 0.42, 0.27, 0.42, 0.2, "#f4f6ff");
    k.box(0.22, 0.15, 0.015, 0.385, 0.68, 0.2, "#5fe6f7", { r: 0, surface: "glow" });
  }),
  run: geo((k) => {
    k.box(0.38, 0.26, 0.03, 0, 0.44, 0.34, "#1c2444", { r: 0.012, tilt: -0.35 });
    for (const [i, w] of [0.2, 0.12, 0.16].entries())
      k.box(w, 0.025, 0.02, -0.13 + w / 2, 0.6 - i * 0.055, 0.35 - i * 0.014, "#79f0c4", {
        r: 0,
        surface: "glow",
      });
  }),
  mug: geo((k) => k.post(0.05, 0.09, 0.17, 0.43, 0.26, "#ffc48a")),
};
const TOOL_PROP = {
  Read: "read",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "write",
  Grep: "search",
  Glob: "search",
  Agent: "send",
  Task: "send",
  spawn_agent: "send",
  Bash: "run",
};
const WORD_PROP = {
  Implementing: "edit",
  Researching: "read",
  Testing: "test",
  Dispatching: "send",
  Documenting: "write",
  Reviewing: "search",
};

export function propFor(agent) {
  if (agent.mood === "rest") return agent.place === "break" ? "mug" : undefined;
  if (agent.mood !== "works") return undefined;
  if (agent.guess) return "test";
  return TOOL_PROP[agent.tool] ?? WORD_PROP[agent.doing[0]];
}

export class Person {
  constructor(agent, look, crest) {
    this.id = agent.id;
    this.look = look;
    this.root = new THREE.Group();
    this.figure = new THREE.Group();
    this.root.add(this.figure);
    this.scale = agent.helper ? 0.66 : 1;
    this.figure.scale.setScalar(this.scale);
    this.skin = new THREE.MeshStandardMaterial({
      vertexColors: true,
      color: look.color,
      roughness: 0.55,
      emissive: look.color,
      emissiveIntensity: 0.2,
      transparent: true,
    });
    this.hulls = [];
    const part = (geometry, parent, x = 0, y = 0) => {
      const mesh = new THREE.Mesh(geometry, this.skin);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.position.set(x, y, 0);
      parent.add(mesh);
      const shell = new THREE.Mesh(geometry, QUIET);
      mesh.add(shell);
      this.hulls.push(shell);
      return mesh;
    };
    const body = bodyGeometry(crest, look.mark);
    this.torso = new THREE.Group();
    this.figure.add(this.torso);
    part(body.matte, this.torso);
    // Visor and chest mark sit on the body and need no outline of their own.
    this.torso.add(new THREE.Mesh(body.glass, propMatte), new THREE.Mesh(body.glow, eyeGlow));
    this.legs = [part(leg, this.figure, -0.105, 0.33), part(leg, this.figure, 0.105, 0.33)];
    this.arms = [part(arm, this.torso, -0.275, 0.7), part(arm, this.torso, 0.275, 0.7)];
    this.props = {};
    this.color = new THREE.Color(look.color);
    this.hot = new THREE.Color(NEEDS);
    this.root.traverse((o) => {
      o.userData.agent = agent.id;
    });
  }

  prop(name) {
    if (this.held === name) return;
    if (this.held !== undefined) this.props[this.held].visible = false;
    this.held = name;
    if (name === undefined) return;
    if (this.props[name] === undefined) {
      const g = new THREE.Group();
      const parts = PROPS[name];
      if (parts.matte) {
        const m = new THREE.Mesh(parts.matte, propMatte);
        m.castShadow = true;
        g.add(m);
      }
      if (parts.glow) g.add(new THREE.Mesh(parts.glow, eyeGlow));
      this.figure.add(g);
      this.props[name] = g;
    }
    this.props[name].visible = true;
  }

  /** `clock` drives the idle loops in seconds, `spot` says where and which way. */
  pose(agent, spot, clock, { outline, calm }) {
    const { figure, torso, legs, arms, skin } = this;
    this.root.position.set(spot.x, 0.06, spot.z);
    let turn = spot.turn;
    if (agent.mood === "needs") turn = Math.PI / 4;
    figure.rotation.y = turn;
    const needs = agent.mood === "needs";
    skin.color.copy(needs ? this.hot : this.color);
    skin.emissive.copy(skin.color);
    skin.opacity = spot.fade ?? 1;
    const s = calm ? 0 : clock;
    torso.position.y = 0;
    torso.rotation.set(0, 0, 0);
    figure.position.y = 0;
    for (const l of legs) l.rotation.x = 0;
    arms[0].rotation.set(0, 0, -0.06);
    arms[1].rotation.set(0, 0, 0.06);
    const prop = spot.walking ? undefined : propFor(agent);
    this.prop(prop);
    if (spot.walking) {
      const step = spot.done * 7.2;
      const swing = Math.sin(step) * 0.62;
      legs[0].rotation.x = swing;
      legs[1].rotation.x = -swing;
      arms[0].rotation.x = -swing * 0.8;
      arms[1].rotation.x = swing * 0.8;
      figure.position.y = Math.abs(Math.cos(step)) * 0.03;
      torso.rotation.x = 0.05;
    } else if (needs) {
      arms[1].rotation.set(0, 0, 2.72 + Math.sin(s * 2.6) * 0.16);
      torso.rotation.z = 0.03;
    } else if (prop === "mug") {
      figure.position.y = -0.02;
      for (const l of legs) l.rotation.x = -1.45;
      arms[1].rotation.x = -1.0 - Math.max(0, Math.sin(s * 0.5)) * 0.3;
    } else if (prop === "edit") {
      const hit = Math.max(0, Math.sin(s * 4.2));
      arms[1].rotation.x = -1.9 + hit * 0.95;
      arms[0].rotation.x = -0.75;
      torso.rotation.x = 0.1 + hit * 0.04;
    } else if (prop === "write") {
      arms[1].rotation.set(-1.55 + Math.sin(s * 3.1) * 0.14, Math.sin(s * 1.9) * 0.22, 0);
      arms[0].rotation.x = -0.2;
    } else if (prop === "read") {
      arms[0].rotation.set(-0.95, 0, 0.18);
      arms[1].rotation.set(-0.95 - (Math.sin(s * 0.9) > 0.94 ? 0.2 : 0), 0, -0.18);
      torso.rotation.x = 0.07;
    } else if (prop === "test" || prop === "search" || prop === "send") {
      arms[1].rotation.x = -1.15 + Math.sin(s * 1.7) * 0.1;
    } else if (prop === "run") {
      arms[0].rotation.x = -0.95 + Math.sin(s * 7) * 0.05;
      arms[1].rotation.x = -0.95 - Math.sin(s * 7) * 0.05;
    } else if (agent.mood === "failed") {
      torso.rotation.x = 0.26;
      arms[0].rotation.x = -0.26;
      arms[1].rotation.x = -0.26;
    } else {
      torso.position.y = Math.sin(s * 1.3 + this.root.position.x) * 0.006;
    }
    for (const shell of this.hulls) shell.material = outline ? LIT : QUIET;
  }
}
