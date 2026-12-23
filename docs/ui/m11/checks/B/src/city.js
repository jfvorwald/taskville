// The scene: one fixed isometric camera, one sun, one fill, no post-processing. It draws what a
// frame of the story says and owns nothing the story does not.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { buildings, ground, LAMPS, TINT } from "./buildings.js";
import { along, CIVIC, HOMES, PLACES, QUAYS } from "./layout.js";
import { NEEDS, Person } from "./people.js";

const ELEVATION = (33 * Math.PI) / 180;
const VIEW = new THREE.Vector3(
  Math.cos(ELEVATION) * Math.SQRT1_2,
  Math.sin(ELEVATION),
  Math.cos(ELEVATION) * Math.SQRT1_2,
);
const RIGHT = new THREE.Vector3(Math.SQRT1_2, 0, -Math.SQRT1_2);
const UP = new THREE.Vector3().crossVectors(VIEW, RIGHT);

const LIGHT = {
  day: {
    sun: 3.1,
    sunColor: "#fff1dc",
    sky: 1.25,
    skyColor: "#a7b4e8",
    floor: "#262c4a",
    fill: 0.55,
    env: 0.3,
    glow: 0.92,
    lamp: 0.72,
    pool: 0.3,
    spill: 0.42,
  },
  night: {
    sun: 0.62,
    sunColor: "#90a6ff",
    sky: 0.5,
    skyColor: "#5a6cc4",
    floor: "#141a38",
    fill: 0.3,
    env: 0.12,
    glow: 1.12,
    lamp: 1.15,
    pool: 0.62,
    spill: 0.75,
  },
};

function softDisc(inner = 0) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const r = g.createRadialGradient(64, 64, inner * 64, 64, 64, 64);
  for (let i = 0; i <= 10; i += 1) {
    const f = i / 10;
    r.addColorStop(f, `rgba(255,255,255,${((1 - f) ** 2.2).toFixed(4)})`);
  }
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
function beamTexture() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 128;
  const g = c.getContext("2d");
  const image = g.createImageData(64, 128);
  for (let y = 0; y < 128; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const side = Math.cos(((x - 31.5) / 32) * (Math.PI / 2)) ** 2;
      const a = side * (y / 127) ** 1.4;
      image.data.set([255, 255, 255, Math.round(a * 255)], (y * 64 + x) * 4);
    }
  }
  g.putImageData(image, 0, 0);
  return new THREE.CanvasTexture(c);
}

export class City {
  constructor(canvas, { looks, watch }) {
    this.canvas = canvas;
    this.watch = watch;
    this.looks = looks;
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    this.renderer = renderer;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.setClearColor(0x000000, 0);
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 80);
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.night = 0;
    this.people = new Map();
    this.places = new Map();
    this.focus = null;
    this.dim = 0;
    this.quays = watch ? [QUAYS.local, QUAYS.spool, QUAYS.copper] : [QUAYS.local];

    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.sky = new THREE.HemisphereLight("#fff", "#000", 1);
    this.sun = new THREE.DirectionalLight("#fff", 1);
    this.sun.position.set(-3.5, 10.5, 9.5);
    this.sun.target.position.set(4.2, 0, 4.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    Object.assign(this.sun.shadow.camera, {
      left: -9,
      right: 9,
      top: 9,
      bottom: -9,
      near: 1,
      far: 30,
    });
    this.sun.shadow.radius = 5;
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.025;
    this.fill = new THREE.DirectionalLight("#8fd0ff", 1);
    this.fill.position.set(12, 5, 1);
    this.scene.add(this.sky, this.sun, this.sun.target, this.fill);

    this.#build();
    this.tint();
  }

  #surfaces() {
    const matte = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.74,
      metalness: 0.02,
      side: THREE.DoubleSide,
      emissive: "#5fe6f7",
      emissiveIntensity: 0,
    });
    const glow = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    const lamp = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    const glass = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.3,
      roughness: 0.08,
      metalness: 0,
      clearcoat: 1,
      envMapIntensity: 5,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    return { matte, glow, lamp, glass };
  }

  #build() {
    const base = this.#surfaces();
    this.scene.add(ground(this.quays).build(base));
    this.places.set("ground", { surfaces: base, lit: 0 });
    for (const [id, kit] of Object.entries(buildings(this.looks))) {
      const surfaces = this.#surfaces();
      // A lit home glows in its own project's colour, a lit workplace in the town's cyan.
      if (id.startsWith("home")) surfaces.matte.emissive.set(this.looks[Number(id.slice(4))].color);
      const group = kit.build(surfaces);
      this.scene.add(group);
      this.places.set(id, { surfaces, lit: 0, group });
    }
    const disc = softDisc();
    this.disc = disc;
    const decal = (x, z, w, d, color, opacity, key, y = 0.07) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(w, d),
        new THREE.MeshBasicMaterial({
          map: disc,
          color,
          transparent: true,
          opacity,
          depthWrite: false,
          toneMapped: false,
          blending: key === "shade" ? THREE.NormalBlending : THREE.AdditiveBlending,
        }),
      );
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, y, z);
      m.renderOrder = key === "shade" ? 1 : 2;
      m.userData = { key, base: opacity };
      this.scene.add(m);
      this.decals.push(m);
      return m;
    };
    this.decals = [];
    // Contact shade under every building, then light: lamps, open doors, the pool, project homes.
    for (const p of [
      ...Object.values(PLACES).map((q) => q.lot),
      ...this.looks.map((_, i) => HOMES[i].house),
    ]) {
      const [x0, z0, x1, z1] = p;
      decal(
        (x0 + x1) / 2 + 0.1,
        (z0 + z1) / 2 + 0.1,
        (x1 - x0) * 1.75,
        (z1 - z0) * 1.75,
        "#050a1e",
        0.75,
        "shade",
        0.066,
      );
    }
    for (const [x, z] of LAMPS) decal(x, z, 2.3, 2.3, "#8fdcff", 1, "pool");
    const spill = [
      [2.35, 4.1, 1.5, 1.7, TINT.amber],
      [4.1, 2.3, 1.8, 1.1, TINT.amber],
      [6.9, 2.25, 1.9, 1.0, TINT.mint],
      [2.25, 1.15, 1.1, 1.3, TINT.cyan],
      [2.2, 6.68, 1.1, 1.2, TINT.cyan],
      [6.7, 7.2, 2.0, 0.9, TINT.amber],
      [4.12, 4.12, 3.6, 3.6, TINT.cyan],
      [4.12, 4.12, 1.9, 1.9, TINT.cyan],
    ];
    for (const [x, z, w, d, c] of spill) decal(x, z, w, d, c, 0.6, "spill");
    this.homeDecals = this.looks.map((look, i) => {
      const [x0, z0, x1, z1] = HOMES[i].house;
      return decal((x0 + x1) / 2 + 0.3, (z0 + z1) / 2 + 0.1, 3.0, 2.6, look.color, 0.35, "spill");
    });

    this.beamTexture = beamTexture();
    this.marks = new Map();
    const dot = new THREE.CircleGeometry(0.055, 14);
    dot.rotateX(-Math.PI / 2);
    this.trail = new THREE.InstancedMesh(
      dot,
      new THREE.MeshBasicMaterial({
        toneMapped: false,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      }),
      400,
    );
    this.trail.frustumCulled = false;
    this.trail.renderOrder = 4;
    this.trail.count = 0;
    this.scene.add(this.trail);
    this.target = [];

    // A pale sheet of light under the slab so the town sits on something without a hard floor.
    const under = new THREE.Mesh(
      new THREE.PlaneGeometry(26, 26),
      new THREE.MeshBasicMaterial({
        map: disc,
        color: "#4f6fd6",
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    under.rotation.x = -Math.PI / 2;
    under.position.set(4, -1.4, 5);
    under.renderOrder = -2;
    this.under = under;
    this.scene.add(under);
  }

  setPeople(agents, lookOf) {
    let i = 0;
    for (const agent of agents) {
      if (!this.people.has(agent.id)) {
        const n = [...this.people.values()].filter((p) => p.crestGroup === agent.projectId).length;
        const person = new Person(agent, lookOf(agent), n % 4);
        person.crestGroup = agent.projectId;
        this.people.set(agent.id, person);
        this.scene.add(person.root);
        this.marks.set(agent.id, this.#marks(person));
      }
      i += 1;
    }
    return i;
  }

  #marks(person) {
    const flat = (geometry, color, order, additive) => {
      const m = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          depthWrite: false,
          toneMapped: false,
          blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        }),
      );
      m.rotation.x = -Math.PI / 2;
      m.renderOrder = order;
      m.visible = false;
      this.scene.add(m);
      return m;
    };
    const s = person.scale;
    const ring = flat(new THREE.RingGeometry(0.3 * s, 0.345 * s, 48), person.look.color, 4);
    const alarm = flat(new THREE.RingGeometry(0.43 * s, 0.53 * s, 56), NEEDS, 4);
    const halo = flat(new THREE.PlaneGeometry(2.7, 2.7), NEEDS, 3, true);
    halo.material.map = this.disc;
    const beam = new THREE.Mesh(
      new THREE.PlaneGeometry(0.95, 2.1),
      new THREE.MeshBasicMaterial({
        map: this.beamTexture,
        color: NEEDS,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    beam.rotation.y = Math.PI / 4;
    beam.renderOrder = 5;
    beam.visible = false;
    this.scene.add(beam);
    return { ring, alarm, halo, beam };
  }

  /** What to light: { agents: Set, places: Set, homes: Set } or null for the whole town. */
  setFocus(focus) {
    this.focus = focus;
  }

  setNight(night) {
    this.nightWanted = night;
  }

  tint() {
    const mix = (a, b) => a + (b - a) * this.night;
    const { day, night } = LIGHT;
    const dim = 1 - this.dim * 0.5;
    const tone = (key) => new THREE.Color(day[key]).lerp(new THREE.Color(night[key]), this.night);
    this.sun.intensity = mix(day.sun, night.sun) * dim;
    this.sun.color = tone("sunColor");
    this.sky.intensity = mix(day.sky, night.sky) * dim;
    this.sky.color = tone("skyColor");
    this.sky.groundColor = tone("floor");
    this.fill.intensity = mix(day.fill, night.fill) * dim;
    this.scene.environmentIntensity = mix(day.env, night.env) * dim;
    const glow = mix(day.glow, night.glow);
    const lamp = mix(day.lamp, night.lamp);
    for (const p of this.places.values()) {
      const near = Math.max(p.lit, 1 - this.dim * 0.62);
      p.surfaces.glow.color.setScalar(glow * near);
      p.surfaces.lamp.color.setScalar(lamp * near);
      p.surfaces.matte.emissiveIntensity = p.lit * 0.34;
    }
    for (const d of this.decals) {
      const { key, base } = d.userData;
      if (key === "shade") continue;
      d.material.opacity = base * mix(day[key], night[key]) * (1 - this.dim * 0.6);
    }
    this.under.material.opacity = mix(0.26, 0.1);
  }

  /** Fits the town into a rectangle of CSS pixels and returns nothing: the camera never drifts. */
  frame(size, area, fit = {}) {
    this.size = size;
    const { renderer, camera } = this;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(size.width, size.height, false);
    const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
    const p = new THREE.Vector3();
    const grow = (x, y, z) => {
      p.set(x, y, z);
      const a = p.dot(RIGHT);
      const b = p.dot(UP);
      box.x0 = Math.min(box.x0, a);
      box.x1 = Math.max(box.x1, a);
      box.y0 = Math.min(box.y0, b);
      box.y1 = Math.max(box.y1, b);
    };
    for (const [x0, z0, x1, z1] of [[0, 0, CIVIC, CIVIC], ...this.quays]) {
      for (const [x, z] of [
        [x0, z0],
        [x1, z0],
        [x0, z1],
        [x1, z1],
      ])
        grow(x, -0.6, z);
    }
    grow(1.1, 3.6, 1.1);
    const w = box.x1 - box.x0;
    const h = box.y1 - box.y0;
    this.scale = fit.px ?? Math.min(area.width / w, area.height / h) * (fit.zoom ?? 1);
    const cx = (box.x0 + box.x1) / 2 + (fit.x ?? 0);
    const cy = (box.y0 + box.y1) / 2 + (fit.y ?? 0);
    this.center = { x: cx, y: cy };
    this.anchor = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
    camera.position
      .copy(VIEW)
      .multiplyScalar(30)
      .add(new THREE.Vector3(4, 0, 4));
    camera.up.set(0, 1, 0);
    camera.lookAt(4, 0, 4);
    camera.updateMatrixWorld();
    this.#lens();
  }

  #lens() {
    const { camera, size } = this;
    const s = this.scale * this.zoom;
    const origin = new THREE.Vector3(4, 0, 4);
    const ox = origin.dot(RIGHT);
    const oy = origin.dot(UP);
    // The world point `center` lands on the pixel `anchor`, plus whatever the viewer panned.
    const left = this.center.x - ox - (this.anchor.x + this.pan.x) / s;
    const top = this.center.y - oy + (this.anchor.y + this.pan.y) / s;
    camera.left = left;
    camera.right = left + size.width / s;
    camera.top = top;
    camera.bottom = top - size.height / s;
    camera.updateProjectionMatrix();
  }

  move(dx, dy) {
    this.pan.x += dx;
    this.pan.y += dy;
    this.#lens();
  }

  zoomAt(factor, x, y) {
    const next = Math.min(3, Math.max(0.7, this.zoom * factor));
    const f = next / this.zoom;
    this.pan.x = x - this.anchor.x - (x - this.anchor.x - this.pan.x) * f;
    this.pan.y = y - this.anchor.y - (y - this.anchor.y - this.pan.y) * f;
    this.zoom = next;
    this.#lens();
  }

  reset() {
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.#lens();
  }

  /** World to CSS pixels. */
  project(x, y, z) {
    const s = this.scale * this.zoom;
    const a = x * RIGHT.x + z * RIGHT.z;
    const b = x * UP.x + y * UP.y + z * UP.z;
    return {
      x: this.anchor.x + this.pan.x + (a - this.center.x) * s,
      y: this.anchor.y + this.pan.y - (b - this.center.y) * s,
    };
  }

  /** The person under a pixel, if any. */
  pick(x, y) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(
      new THREE.Vector2((x / this.size.width) * 2 - 1, 1 - (y / this.size.height) * 2),
      this.camera,
    );
    const roots = [...this.people.values()].filter((q) => q.root.visible).map((q) => q.root);
    return ray.intersectObjects(roots, true)[0]?.object.userData.agent;
  }

  draw(frame, motion, { clock, dt, selected, calm, hideAgents }) {
    const ease = (from, to) => (dt >= 1 ? to : from + (to - from) * Math.min(1, dt * 9));
    this.night = ease(this.night, this.nightWanted ? 1 : 0);
    if (Math.abs(this.night - (this.nightWanted ? 1 : 0)) < 0.004)
      this.night = this.nightWanted ? 1 : 0;
    this.dim = ease(this.dim, this.focus ? 1 : 0);
    for (const [id, p] of this.places) {
      const on = this.focus?.places.has(id) ?? false;
      p.lit = ease(p.lit, on ? 1 : 0);
    }
    this.tint();

    const here = new Set();
    let dots = 0;
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    for (const agent of frame.agents) {
      const spot = motion.at(agent.id, frame.t);
      if (spot === undefined || hideAgents) continue;
      here.add(agent.id);
      const person = this.people.get(agent.id);
      const lit = this.focus?.agents.has(agent.id) ?? false;
      const isSelected = agent.id === selected;
      person.root.visible = true;
      person.pose(agent, spot, clock, { outline: lit || isSelected, calm });
      const faint = this.focus && !lit && agent.mood !== "needs";
      person.skin.emissiveIntensity =
        (agent.mood === "needs" ? 0.42 : 0.22 + this.night * 0.14) * (faint ? 0.35 : 1);
      if (faint) person.skin.color.multiplyScalar(0.75);
      const marks = this.marks.get(agent.id);
      const sitting = agent.place === "break" && !spot.walking;
      marks.ring.visible = !sitting;
      marks.ring.position.set(spot.x, 0.075, spot.z);
      marks.ring.material.opacity = agent.mood === "needs" ? 0 : lit || isSelected ? 1 : 0.55;
      const needs = agent.mood === "needs";
      const beat = calm ? 0.75 : 0.5 + 0.5 * Math.sin(clock * Math.PI * 2 * 0.8);
      marks.alarm.visible = needs;
      marks.halo.visible = needs;
      marks.beam.visible = needs;
      if (needs) {
        marks.alarm.position.set(spot.x, 0.08, spot.z);
        marks.alarm.scale.setScalar(1 + beat * 0.14);
        marks.alarm.material.opacity = 0.95 - beat * 0.35;
        marks.halo.position.set(spot.x, 0.078, spot.z);
        marks.halo.material.opacity = 0.62 + beat * 0.2;
        marks.beam.position.set(spot.x, 1.12, spot.z);
        marks.beam.material.opacity = 0.34 + beat * 0.08;
      }
      // The way ahead, as dots to the door it is heading for.
      if ((spot.walking || spot.stopped) && spot.to !== "parent") {
        const step = 0.3;
        let total = 0;
        for (let i = 1; i < spot.path.length; i += 1)
          total += Math.hypot(
            spot.path[i][0] - spot.path[i - 1][0],
            spot.path[i][1] - spot.path[i - 1][1],
          );
        for (
          let d = (Math.floor(spot.done / step) + 2) * step;
          d < total && dots < 400;
          d += step
        ) {
          const q = along(spot.path, d);
          m.makeTranslation(q.x, 0.08, q.z);
          this.trail.setMatrixAt(dots, m);
          c.set(person.look.color).multiplyScalar(spot.walking ? 1 : 0.6);
          this.trail.setColorAt(dots, c);
          dots += 1;
        }
      }
    }
    for (const [id, person] of this.people) {
      if (here.has(id)) continue;
      person.root.visible = false;
      for (const mark of Object.values(this.marks.get(id))) mark.visible = false;
    }
    this.trail.count = dots;
    this.trail.instanceMatrix.needsUpdate = true;
    if (this.trail.instanceColor) this.trail.instanceColor.needsUpdate = true;
    this.renderer.render(this.scene, this.camera);
  }

  info() {
    const { render, memory } = this.renderer.info;
    return {
      calls: render.calls,
      triangles: render.triangles,
      geometries: memory.geometries,
      textures: memory.textures,
    };
  }
}
