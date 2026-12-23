import * as T from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { City } from "../checks/B/src/city.js";
import { Person } from "../checks/B/src/people.js";
import { Robot } from "./model.js";

const $ = (s) => document.querySelector(s);
const byId = (id) => $("#" + id);
const views = ["pair", "three", "town"],
  poses = ["stand", "walk", "read", "ask", "helper"];
const families = ["original", "courier", "pip"];
const crews = [...families, "mixed"];
const looks = [
  { mark: "kite", color: "#c3b4ff", deep: "#665ca3" },
  { mark: "lantern", color: "#92ecc4", deep: "#3f7f74" },
];
const reduce = matchMedia("(prefers-reduced-motion: reduce)");
const params = new URLSearchParams(location.search);
const choice = (key, options, fallback = options[0]) =>
  options.includes(params.get(key)) ? params.get(key) : fallback;
const state = {
  view: choice("view", views),
  pose: choice("pose", poses),
  family: choice("family", crews, "mixed"),
  night: params.has("night"),
  team: 0,
  angle: -24,
  paused: params.has("paused") || reduce.matches,
};
const canvas = $("canvas");
if (!canvas.getContext("webgl2", { antialias: true, alpha: true })) {
  $("main").hidden = true;
  byId("error").hidden = false;
  throw new Error("WebGL 2 unavailable");
}
// A street figure holds a fixed pose in this viewer. Join its surfaces once.
// Keep the articulated version only for the large, moving pair.
const streetKits = new Map();
function freezePose(robot, key) {
  const groups = new Map();
  const base = robot.root;
  if (streetKits.has(key)) {
    base.clear();
    base.add(streetKits.get(key).clone());
    return;
  }
  base.updateWorldMatrix(true, true);
  const inv = new T.Matrix4().copy(base.matrixWorld).invert();
  base.traverseVisible((o) => {
    if (!o.isMesh) return;
    const geometry = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    geometry.deleteAttribute("uv");
    geometry.clearGroups();
    geometry.applyMatrix4(new T.Matrix4().multiplyMatrices(inv, o.matrixWorld));
    if (!groups.has(o.material)) groups.set(o.material, []);
    groups.get(o.material).push(geometry);
  });
  const pose = new T.Group();
  for (const [material, surfaces] of groups) {
    const m = new T.Mesh(mergeGeometries(surfaces), material);
    m.castShadow = m.receiveShadow = !material.isMeshBasicMaterial;
    pose.add(m);
  }
  base.clear();
  base.add(pose);
  streetKits.set(key, pose);
}
const town = new City(canvas, { looks, watch: false });
const render = town.renderer;
const actual = new Map(TOWN.map((a) => [a.id, a.spot]));
const helpers = new Set(TOWN.filter((a) => a.helper).map((a) => a.id));
const motion = {
  at(id) {
    return actual.get(id);
  },
};
town.setPeople(TOWN, (a) => looks[a.home]);
for (const a of TOWN) {
  const p = town.people.get(a.id);
  p.studies = {};
  for (const family of families.slice(1)) {
    const r = new Robot(family, p.look);
    p.studies[family] = r;
    p.root.add(r.root);
    r.root.scale.setScalar(a.helper ? 0.66 : 1);
    r.root.rotation.y = a.mood === "needs" ? Math.PI / 4 - 0.13 : a.spot.turn;
    const pose = a.mood === "needs" ? "ask" : a.tool === "Read" ? "read" : "stand";
    r.pose(pose, 0);
    freezePose(r, [family, a.home, pose].join());
  }
}

function drawTown() {
  const { width, height } = byId("town").getBoundingClientRect();
  const { family, night } = state;
  const classic = family === "original";
  for (const [id, p] of town.people) {
    p.figure.visible = classic;
    const selected = family === "mixed" ? (helpers.has(id) ? "pip" : "courier") : family;
    for (const [name, r] of Object.entries(p.studies)) r.root.visible = selected === name;
    const marks = town.marks.get(id);
    for (const mark of [marks.alarm, marks.halo, marks.beam])
      mark.material.color.set(classic ? "#ff6a55" : "#ffad46");
  }
  render.setScissorTest(false);
  render.toneMappingExposure = 1;
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  const a = byId("town").getBoundingClientRect(),
    r = canvas.getBoundingClientRect();
  town.frame(
    { width: w, height: h },
    { x: a.x - r.x, y: a.y - r.y, width, height },
    width > 900 ? { px: Math.min(77, width / 12.8, (height - 12) / 9.1) } : { zoom: 0.98 },
  );
  render.setViewport(0, 0, w, h);
  town.setNight(night);
  town.draw({ agents: TOWN, t: 30000 }, motion, { clock: 0, dt: 1, calm: true });
}

const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.01, 50);
const white = 0xe8f4ff;
function sceneKit(small) {
  const scene = new T.Scene();
  scene.environment = town.scene.environment;
  const sky = new T.HemisphereLight(white, 0x556285, 1.22);
  const key = new T.DirectionalLight(0xfff1db, 3.15);
  key.position.set(-2.2, 7.8, 4.25);
  key.castShadow = !small;
  key.shadow.mapSize.set(1536, 1536);
  Object.assign(key.shadow.camera, { left: -3, right: 3, top: 2, bottom: -2, near: 0.1, far: 16 });
  key.shadow.normalBias = 0.004;
  key.shadow.bias = -0.0001;
  key.shadow.radius = 4;
  const rim = new T.DirectionalLight(0xa6deff, 3);
  rim.position.set(3, 3, -4);
  const fill = new T.DirectionalLight(0xcfdeff, 0.56);
  fill.position.set(3.5, 2, 1.5);
  scene.add(sky, key, key.target, fill, rim);
  if (!small) {
    const ground = new T.Mesh(
      new T.PlaneGeometry(15, 15),
      new T.ShadowMaterial({
        color: 0x04081a,
        opacity: 0.24,
        transparent: true,
        depthWrite: false,
      }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
  }
  function light(night) {
    scene.environmentIntensity = night ? 0.16 : 0.34;
    sky.intensity = night ? 0.56 : 0.93;
    sky.color.set(night ? 0x97b4f7 : white);
    key.intensity = night ? 1.1 : 2.86;
    key.color.set(night ? 0x87a9ff : 0xffeeda);
    fill.intensity = night ? 0.27 : 0.37;
    rim.intensity = night ? 3.5 : 2.8;
    rim.color.set(night ? 0x63dbff : 0x92ceff);
  }
  return { scene, light };
}
const large = sceneKit(false),
  street = sceneKit(true);
function footprint(root) {
  const g = new T.Group();
  root.add(g);
  for (const [x, w, d, alpha] of [
    [0, 1.14, 0.79, 0.53],
    [-0.09, 0.31, 0.38, 0.94],
    [0.09, 0.31, 0.38, 0.94],
  ]) {
    const shadow = new T.Mesh(
      new T.PlaneGeometry(w, d),
      new T.MeshBasicMaterial({
        map: town.disc,
        transparent: true,
        depthWrite: false,
        color: 0x010510,
        opacity: alpha,
      }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(x, 0.001, 0);
    g.add(shadow);
  }
  const ring = new T.Mesh(
    new T.RingGeometry(0.35, 0.373, 72),
    new T.MeshBasicMaterial({
      color: "#ffb44b",
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      toneMapped: false,
    }),
  );
  ring.position.y = 0.002;
  ring.rotation.x = -Math.PI / 2;
  root.add(ring);
  return ring;
}
const models = new Map();
function model(scene, name, role, team) {
  const id = [name, role, team].join();
  if (models.has(id)) return models.get(id);
  const root = new T.Group();
  const ring = footprint(root);
  const classic = name === "original";
  let frozen = false;
  const robot = classic ? new Person({ id }, looks[team], 0) : new Robot(name, looks[team]);
  scene.add(root);
  root.add(robot.root);
  const m = {
    root,
    place(x, pose, angle, time) {
      root.visible = true;
      root.position.x = x;
      root.scale.setScalar(pose === "helper" ? 0.66 : 1);
      ring.visible = pose === "ask";
      ring.material.color.set(classic ? "#ff6a55" : "#ffb44b");
      if (classic) {
        const agent = {
          mood: pose === "ask" ? "needs" : pose === "read" || pose === "helper" ? "works" : "still",
          tool: "Read",
        };
        robot.pose(
          agent,
          { x: 0, z: 0, turn: angle, walking: pose === "walk", done: (time * 2 * Math.PI) / 7.2 },
          time,
          { calm: true },
        );
        robot.root.position.y = 0;
        robot.figure.rotation.y = angle;
      } else {
        robot.root.rotation.y = angle;
        if (!frozen) {
          robot.pose(pose, time);
          if (role !== "large") {
            freezePose(robot, [name, team, pose].join());
            frozen = true;
          }
        }
      }
    },
  };
  models.set(id, m);
  return m;
}
let frameCount = 0,
  diag = {};
function pane(el, kit, pixels, elev, center, kind) {
  const area = el.getBoundingClientRect(),
    base = canvas.getBoundingClientRect();
  const { width: w, height: h } = area;
  const x = area.x - base.x,
    y = base.bottom - area.bottom;
  render.setViewport(x, y, w, h);
  render.setScissor(x, y, w, h);
  render.setScissorTest(true);
  camera.position.set(0, center + Math.sin(elev) * 9, Math.cos(elev) * 9);
  camera.lookAt(0, center, 0);
  camera.left = -w / (2 * pixels);
  camera.right = -camera.left;
  camera.top = h / (2 * pixels);
  camera.bottom = -camera.top;
  camera.updateProjectionMatrix();
  kit.light(state.night);
  render.render(kit.scene, camera);
  diag[kind] = town.info();
}

let time = Number(params.get("phase") || 0.12);
function draw() {
  diag = {};
  if (state.view === "town") {
    drawTown();
    diag.town = town.info();
  } else {
    render.toneMappingExposure = 0.91;
    const head = byId("models"),
      strip = byId("strip");
    for (const m of models.values()) m.root.visible = false;
    const cast = state.view === "three" ? families : families.slice(1);
    const cell = head.clientWidth / cast.length;
    const big = Math.min(cell * 0.92, head.clientHeight * 0.79);
    const angle = (state.angle * Math.PI) / 180;
    const small = cell < 166;
    byId("scaleTitle").textContent = small
      ? "Street size · Needs you"
      : "Street size · Walking, asking, reading helper";
    for (let i = 0; i < cast.length; i++) {
      const name = cast[i],
        dx = cell * (i - (cast.length - 1) * 0.5);
      const p = model(large.scene, name, "large", state.team);
      p.place(dx / big, state.pose, angle, time);
      const sub = strip.clientHeight === 0 ? [] : small ? ["ask"] : ["walk", "ask", "helper"];
      for (let j = 0; j < sub.length; j++) {
        const action = sub[j],
          off = (j - (sub.length - 1) * 0.5) * Math.min(98, cell * 0.3);
        const mini = model(street.scene, name, action, state.team);
        mini.place((dx + off) / 77, action, action === "walk" ? 0.67 : -0.18, 0.04);
      }
    }
    render.setScissorTest(false);
    render.setViewport(0, 0, canvas.clientWidth, canvas.clientHeight);
    render.clear();
    pane(head, large, big, 0.237, state.pose === "helper" ? 0.412 : 0.549, "models");
    if (strip.clientHeight) pane(strip, street, 77, (33 * Math.PI) / 180, 0.51, "street");
  }
  frameCount++;
  document.documentElement.dataset.ready = "yes";
}

const icon = (p) =>
  `<svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
function controls() {
  const { night, paused, team, view, angle, pose } = state;
  document.body.dataset.view = view;
  document.body.dataset.night = night;
  byId("old").hidden = view !== "three";
  byId("clock").textContent =
    state.family === "mixed"
      ? "Everyday at 00:30 · Courier sessions and a Pip helper"
      : "Everyday at 00:30 · Six agents";
  for (const key of ["view", "pose", "family"]) {
    for (const el of document.querySelectorAll("button[data-" + key + "]"))
      el.setAttribute("aria-pressed", el.dataset[key] === state[key]);
  }
  byId("turn").value = String(angle);
  byId("night").innerHTML = night
    ? icon(
        '<circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/>',
      ) + "Day"
    : icon('<path d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z"/>') + "Night";
  byId("night").setAttribute("aria-label", night ? "Day" : "Night");
  byId("time").setAttribute("aria-label", paused ? "Play" : "Pause");
  byId("time").hidden = pose !== "walk";
  byId("time").innerHTML = paused
    ? icon('<path d="m7 4 12 8-12 8Z"/>') + "Play"
    : icon('<path d="M8 5v14M16 5v14"/>') + "Pause";
  byId("team").innerHTML = team
    ? icon(
        '<ellipse cx="12" cy="12" rx="8" ry="6" fill="#92ecc4" stroke="none"/><path stroke="#92ecc4" d="M8 3h8M8 21h8"/>',
      ) + "Lantern Shoal"
    : icon('<path d="M12 1 21 10 12 23 3 10Z" fill="#c3b4ff" stroke="none"/>') + "Kite Fen";
  byId("team").title = "Switch project";
  canvas.setAttribute(
    "aria-label",
    view === "town"
      ? "Logbook city, " + state.family + " at 00:30"
      : (view === "three" ? "Logbook, " : "") + "Courier and Pip, " + pose,
  );
}
function resize() {
  render.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  render.setSize(canvas.clientWidth, canvas.clientHeight, false);
  draw();
}
let handle, last;
function tick(now) {
  if (last) time += Math.min(0.08, (now - last) / 1000);
  last = now;
  draw();
  handle = requestAnimationFrame(tick);
}
function refresh() {
  cancelAnimationFrame(handle);
  controls();
  resize();
  last = undefined;
  if (!state.paused && state.pose === "walk" && state.view !== "town" && !document.hidden)
    handle = requestAnimationFrame(tick);
}
for (const key of ["view", "pose", "family"]) {
  for (const el of document.querySelectorAll("button[data-" + key + "]"))
    el.onclick = () => {
      state[key] = el.dataset[key];
      if (key === "pose") time = 0.04;
      refresh();
    };
}
byId("night").onclick = () => {
  state.night = !state.night;
  refresh();
};
byId("time").onclick = () => {
  state.paused = !state.paused;
  refresh();
};
byId("team").onclick = () => {
  state.team = 1 - state.team;
  refresh();
};
function turn(angle) {
  state.angle = Math.round(
    angle >= -180 && angle <= 180 ? angle : (((angle % 360) + 540) % 360) - 180,
  );
  byId("turn").value = String(state.angle);
  draw();
}
byId("turn").oninput = (e) => turn(+e.target.value);
byId("reset").onclick = () => turn(-24);
const stage = byId("models");
let drag;
stage.onpointerdown = (e) => {
  if (e.button !== 0) return;
  drag = { start: e.clientX, angle: state.angle, id: e.pointerId };
  stage.setPointerCapture(e.pointerId);
};
stage.onpointermove = (e) => {
  if (drag?.id === e.pointerId) turn(drag.angle + (e.clientX - drag.start) * 0.6);
};
stage.onlostpointercapture =
  stage.onpointercancel =
  stage.onpointerup =
    () => {
      drag = undefined;
    };
window.onblur = () => {
  drag = undefined;
};
reduce.onchange = () => {
  state.paused = reduce.matches;
  refresh();
};
document.onvisibilitychange = refresh;
window.onresize = refresh;
new ResizeObserver(resize).observe(canvas);
window.robotStudy = {
  info: () => ({
    state: { ...state },
    frames: frameCount,
    diag,
    agents: TOWN.length,
    requests: TOWN.filter((a) => a.mood === "needs").length,
    cast: [...town.people.values()].map((p) =>
      p.figure.visible ? "original" : Object.keys(p.studies).find((k) => p.studies[k].root.visible),
    ),
  }),
};
document.fonts.ready.then(refresh);
