// The page: one clock, one story, one scene, one book. Everything on screen is a function of the
// frame, so a paused capture and a running page show the same second the same way.
import * as THREE from "three";
import { City } from "./city.js";
import { HOMES, PLACES } from "./layout.js";
import { createStory, headline } from "./story.js";
import { lead, settle } from "./tags.js";
import { createWatchStory } from "./watch.js";
import { plain } from "./words.js";

const $ = (id) => document.getElementById(id);
const data = JSON.parse($("fixture").textContent);
const root = document.documentElement;

const LOOKS = [
  { mark: "kite", color: "#c3b4ff", deep: "#665ca3" },
  { mark: "lantern", color: "#92ecc4", deep: "#3f7f74" },
  { mark: "wave", color: "#f3d98b", deep: "#8d794c" },
];
const MARKS = {
  kite: '<path d="M6 .4 10.3 5 6 11.6 1.7 5Z"/>',
  lantern:
    '<path stroke="none" d="M3.6.3h4.8v1.5H3.6ZM6 2.4c3 0 4.9 1.5 4.9 3.7S9 9.8 6 9.8 1.1 8.3 1.1 6.1 3 2.4 6 2.4ZM3.9 10.3h4.2v1.4H3.9Z"/>',
  wave: '<path d="M.8 3.4q2.6-2.6 5.2 0t5.2 0M.8 6.6q2.6-2.6 5.2 0t5.2 0M.8 9.8q2.6-2.6 5.2 0t5.2 0" fill="none" stroke-width="1.5"/>',
};

// --- What the address bar asks for. ---
const asked = () => {
  const q = new URLSearchParams(location.search);
  for (const [k, v] of new URLSearchParams(location.hash.slice(1))) q.set(k, v);
  return q;
};
const on = (v) => v !== null && v !== "0" && v !== "false";

const state = {
  moment: "everyday",
  t: 0,
  playing: true,
  frozen: false,
  studios: false,
  light: "day",
  privacy: false,
  calm: matchMedia("(prefers-reduced-motion: reduce)").matches,
  sound: false,
  selected: undefined,
  leaf: undefined, // "agent" | "agents" | "settings"
  held: undefined, // a clicked project stays lit
  hover: undefined, // { agents, projects, places, key }
  past: undefined, // history position in ms
  pin: 0,
  hideAgents: false,
  answers: new Map(),
};

let story;
let city;
let frame;
let clock = 0;

const lookOf = (projectId) => LOOKS[story.projects.find((p) => p.id === projectId)?.home ?? 0];
const markOf = (projectId) => {
  const look = lookOf(projectId);
  return `<svg class="mark" viewBox="0 0 12 12" aria-hidden="true" style="--tone:${look.color}">${MARKS[look.mark]}</svg>`;
};
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const agentOf = (id) => frame.agents.find((a) => a.id === id);

/** Segments to HTML. Everything an agent or a tool wrote is escaped text, never markup. */
function rich(say, projectId) {
  let marked = false; // the project mark opens a sentence once
  const open = () => {
    if (marked) return "";
    marked = true;
    return markOf(projectId);
  };
  return say
    .map((s) => {
      if (typeof s === "string") return esc(s);
      if (s.agent !== undefined || s.project !== undefined) {
        return `<span class="who">${open()}${esc(s.text)}</span>`;
      }
      if (s.file) return `<span class="file">${esc(s.text)}</span>`;
      if (s.place !== undefined) return `<span class="spot">${esc(s.text)}</span>`;
      if (s.code) return `<code>${esc(s.text)}</code>`;
      if (s.aside) return `<span class="aside">${esc(s.text)}</span>`;
      return esc(s.text);
    })
    .join("");
}
const nameLine = (a) =>
  a.helper
    ? `<b>${esc(a.name)}</b>, helping ${esc(a.parentTag ?? "a session")}`
    : `<b>${esc(a.tag)}</b> ${esc(a.name)}`;

// --- Loading a moment. ---
/** "empty" is not a recording: it is the everyday projects with nothing recorded in them yet. */
const recording = (moment) =>
  moment === "empty" ? { ...data.moments.everyday, events: [], held: {} } : data.moments[moment];
function open(moment, studios) {
  state.moment = moment;
  state.studios = studios;
  story = studios ? createWatchStory(data.watch) : createStory(recording(moment));
  city?.renderer.dispose();
  const old = $("city");
  const canvas = old.cloneNode(false);
  old.replaceWith(canvas);
  city = new City(canvas, { looks: story.projects.map((p) => LOOKS[p.home]), watch: studios });
  city.night = state.light === "night" ? 1 : 0;
  for (const id of ["labels", "signs", "log", "pins", "leads"]) $(id).replaceChildren();
  tags.clear();
  entries.clear();
  drawn.clear();
  state.answers.clear();
  state.pin = 0;
  hands(canvas);
  signs();
  layout();
}

const mini = () => innerWidth <= 760 && innerHeight <= 520;
const phone = () => innerWidth <= 760 && !mini();
let area;
function layout() {
  const rem = Number.parseFloat(getComputedStyle(root).fontSize);
  const town = $("city").getBoundingClientRect();
  const size = { width: town.width, height: town.height };
  if (mini()) {
    // Close enough that nobody is under 48 px, looking at the square and the front of town.
    area = { x: 0, y: 0, width: size.width, height: size.height };
    city.frame(size, area, { px: Math.max(55.2, size.height / 4.1), x: 1.0, y: -1.58 });
  } else if (phone()) {
    area = { x: 0, y: 40, width: size.width, height: size.height - (state.studios ? 104 : 40) };
    city.frame(size, area, state.studios ? {} : { zoom: 1.04, x: -0.25 });
  } else {
    const book = 26.5 * rem;
    area = {
      x: 1.25 * rem,
      y: 3.5 * rem,
      width: size.width - book - 2.75 * rem,
      height: size.height - 6.25 * rem,
    };
    city.frame(size, area, { y: 0 });
  }
  $("leads").setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
  placeSigns();
  dirty = true;
}

// --- Names painted on the buildings, in the plane of the wall they hang on. ---
const WALLS = { x: "matrix(.843,-.459,0,1,", z: "matrix(.843,.459,0,1," };
const SIGNS = {
  workshop: ["x", 1.92, 1.08, 4.1],
  archives: ["z", 4.1, 0.6, 1.95],
  test_lab: ["z", 6.7, 0.93, 1.93],
  review: ["x", 1.82, 0.93, 1.12],
  security: ["x", 1.8, 1.13, 6.68],
  dispatch: ["z", 6.7, 0.72, 7.22],
};
const signList = [];
function signs() {
  signList.length = 0;
  const add = (id, wall, x, y, z, html, home) => {
    const el = document.createElement("div");
    el.className = home ? "sign home" : "sign";
    el.innerHTML = html;
    if (home) el.style.setProperty("--tone", home);
    $("signs").append(el);
    signList.push({ id, el, wall, x, y, z });
  };
  for (const [id, [wall, x, y, z]] of Object.entries(SIGNS))
    add(id, wall, x, y, z, esc(PLACES[id].name));
  for (const p of story.projects) {
    const [x0, z0, x1, z1] = HOMES[p.home].house;
    const front = p.home < 2;
    add(
      `home${p.home}`,
      front ? "z" : "x",
      front ? (x0 + x1) / 2 + 0.35 : 10.16,
      -0.16,
      front ? 10.16 : (z0 + z1) / 2 + 0.5,
      `${markOf(p.id)}${esc(p.name)}`,
      LOOKS[p.home].color,
    );
  }
  if (state.studios) {
    for (const [i, at] of [
      [1.0, 10.2],
      [10.2, 2.4],
      [10.2, 6.6],
    ].entries()) {
      const el = document.createElement("div");
      el.className = "rig";
      $("signs").append(el);
      signList.push({ rig: i, el, x: at[0], y: -0.5, z: at[1] });
    }
  }
}
const TALL = {
  review: 3.5,
  archives: 2.5,
  test_lab: 2.2,
  workshop: 1.7,
  security: 2.0,
  dispatch: 1.1,
};
let solids = [];
function placeSigns() {
  const px = city.scale * city.zoom;
  solids = [
    ...Object.entries(PLACES).map(([id, p]) => [p.lot, TALL[id]]),
    ...story.projects.map((p) => [HOMES[p.home].house, 1.1]),
  ].map(([[x0, z0, x1, z1], h]) => {
    const l = city.project(x0, 0, z1).x;
    const r = city.project(x1, 0, z0).x;
    const top = city.project(x0, h, z0).y;
    const low = city.project(x1, 0, z1).y;
    const inset = (r - l) * 0.12;
    return { x: l + inset, y: top, w: r - l - inset * 2, h: (low - top) * 0.88, weight: 70 };
  });
  // The lit pool is the middle of the town: keep it in sight.
  const pool = [
    city.project(3.4, 0, 4.85),
    city.project(4.85, 0, 3.4),
    city.project(3.6, 0.6, 3.6),
    city.project(4.85, 0, 4.85),
  ];
  solids.push({
    x: pool[0].x,
    y: pool[2].y,
    w: pool[1].x - pool[0].x,
    h: pool[3].y - pool[2].y,
    weight: 95,
  });
  const small = mini() || phone();
  for (const s of signList) {
    const p = city.project(s.x, s.y, s.z);
    if (s.rig !== undefined) {
      s.el.hidden = mini();
      const { width, height } = s.el.getBoundingClientRect();
      // On a phone the rigs stand in a row under the town, each with its projects' marks.
      const x = phone()
        ? 16 + [0, 0.3, 0.57][s.rig] * (area.width - 32)
        : Math.max(8, Math.min(s.rig === 0 ? p.x - width : p.x, area.x + area.width - width));
      const y = phone() ? area.y + area.height + 6 : p.y + 10;
      s.box = { x, y, w: width, h: height, weight: 4e5 };
      s.el.style.transform = `translate(${x}px,${y}px)`;
      continue;
    }
    s.el.hidden = mini() || (small && (state.studios || !s.id.startsWith("home")));
    s.el.style.fontSize = `${Math.max(14, px * (s.id.startsWith("home") ? 0.235 : 0.2))}px`;
    const w = s.el.offsetWidth;
    const h = s.el.offsetHeight;
    const m = WALLS[s.wall];
    s.box = {
      x: p.x - w * 0.42,
      y: p.y - h / 2 - w * 0.2,
      w: w * 0.843,
      h: h + w * 0.4,
      weight: s.id.startsWith("home") ? 160 : 260,
    };
    s.el.style.transformOrigin = "0 0";
    const b = s.wall === "x" ? -0.459 : 0.459;
    s.el.style.transform = `${m}${p.x - (w / 2) * 0.843},${p.y - h / 2 - (w / 2) * b})`;
  }
}

// --- Labels beside the agents. ---
const tags = new Map();
function label(agent) {
  let tag = tags.get(agent.id);
  if (tag === undefined) {
    const el = document.createElement("button");
    el.type = "button";
    el.dataset.agent = agent.id;
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    $("labels").append(el);
    $("leads").append(line);
    tag = { el, line };
    tags.set(agent.id, tag);
  }
  return tag;
}

let spots = new Map();
let spotsKey = "";
let spotsWhere = "";
let spotsAt = 0;
function labels(focus, jump) {
  const items = [];
  const brief = phone() || mini();
  for (const agent of frame.agents) {
    const spot = story.motion.at(agent.id, frame.t);
    if (spot === undefined) continue;
    const tag = label(agent);
    const lit = focus?.agents.has(agent.id) || agent.id === state.selected;
    const html = brief
      ? `<span class="name">${markOf(agent.projectId)} <b>${esc(agent.tag ?? agent.name)}</b>${agent.mood === "needs" ? " needs you" : ""}</span>`
      : `<span class="name">${markOf(agent.projectId)} ${nameLine(agent)}</span><span class="doing">${rich(agent.doing, agent.projectId)}</span>`;
    const skip =
      state.hideAgents || (brief && !lit && agent.mood !== "needs" && (mini() || agent.helper));
    const cls = `tag ${agent.mood}${lit ? " lit" : focus && agent.mood !== "needs" ? " off" : ""}${agent.id === state.selected ? " chosen" : ""}`;
    if (tag.html !== html) {
      tag.el.innerHTML = html;
      tag.html = html;
      tag.size = undefined;
      tag.el.setAttribute("aria-label", `${agent.who}. ${plain(agent.doing)}`);
    }
    if (tag.cls !== cls) {
      tag.el.className = cls;
      tag.cls = cls;
      tag.size = undefined;
    }
    tag.el.hidden = skip;
    tag.line.style.display = skip ? "none" : "";
    const s = city.people.get(agent.id)?.scale ?? 1;
    const px = city.scale * city.zoom;
    const foot = city.project(spot.x, 0.06, spot.z);
    const tall = 1.08 * s * px * 0.84;
    const body = {
      x: foot.x - 0.3 * s * px,
      y: foot.y - tall - 4,
      w: 0.6 * s * px,
      h: tall + 0.14 * px,
    };
    tag.body = body;
    if (skip) continue;
    tag.size ??= { w: tag.el.offsetWidth, h: tag.el.offsetHeight };
    tag.box = {
      id: agent.id,
      mood: agent.mood,
      ...tag.size,
      body,
      last: jump ? undefined : tag.at,
    };
    items.push(tag.box);
  }
  for (const [id, tag] of tags) {
    if (frame.agents.some((a) => a.id === id)) continue;
    tag.el.remove();
    tag.line.remove();
    tags.delete(id);
  }
  const town = $("city").getBoundingClientRect();
  const top = $("top").getBoundingClientRect();
  const blocks = signList.filter((s) => s.box && !s.el.hidden).map((s) => s.box);
  if (!mini())
    blocks.push({ x: top.x - 6, y: top.y, w: top.width + 12, h: top.height + 4, weight: 1e6 });
  // Roofs and walls are for looking at; words go beside them when there is room.
  if (!brief) blocks.push(...solids);
  const foot = brief ? 0 : 62;
  const right =
    innerWidth > 760 ? 26.5 * Number.parseFloat(getComputedStyle(root).fontSize) - 4 : 0;
  // Finding places costs a few milliseconds, so while people walk it runs a few times a second and
  // the labels glide; the leads below follow every frame.
  const now = performance.now();
  const key = items.map((i) => `${i.id} ${i.w} ${i.h} ${i.mood}`).join();
  const where = items.map((i) => `${i.body.x.toFixed()} ${i.body.y.toFixed()}`).join();
  if (jump || key !== spotsKey || (where !== spotsWhere && now - spotsAt > 220)) {
    spots = settle(
      items,
      blocks,
      { x: 6, y: 6, w: town.width - right - 12, h: town.height - foot - 10 },
      Math.max(1, city.scale / 77),
    );
    spotsKey = key;
    spotsWhere = where;
    spotsAt = now;
  }
  for (const [id, spot] of spots) {
    const tag = tags.get(id);
    tag.at = { x: spot.x, y: spot.y };
    tag.crowded = spot.crowded;
    const from = tag.shown ?? tag.at;
    const f = jump || state.calm || tag.shown === undefined ? 1 : 0.22;
    tag.shown = { x: from.x + (spot.x - from.x) * f, y: from.y + (spot.y - from.y) * f };
    if (Math.hypot(tag.shown.x - spot.x, tag.shown.y - spot.y) > 0.4) moving = true;
    tag.el.style.transform = `translate(${tag.shown.x.toFixed(1)}px,${tag.shown.y.toFixed(1)}px)`;
    const { line } = tag;
    const wire = lead(tag.body, { ...tag.shown, w: spot.w, h: spot.h });
    if (wire === undefined) line.style.display = "none";
    else {
      line.style.display = "";
      for (const [k, v] of Object.entries(wire)) line.setAttribute(k, v.toFixed(1));
      const agent = agentOf(id);
      line.setAttribute(
        "class",
        agent.mood === "needs" ? "needs" : focus && !focus.agents.has(id) ? "off" : "",
      );
    }
  }
}

// --- Pointing at a sentence lights its agent and place, or its project when no agent is known. ---
function focusNow() {
  const want =
    state.hover ??
    state.held ??
    (state.selected && !mini() ? { agents: [state.selected] } : undefined);
  if (want === undefined) return null;
  const agents = new Set(want.agents ?? []);
  const places = new Set((want.places ?? []).filter((p) => p in PLACES));
  if (want.agents?.length > 0 && want.places === undefined) {
    const a = agentOf(want.agents[0]);
    if (a?.place in PLACES) places.add(a.place);
  }
  for (const projectId of want.projects ?? []) {
    places.add(`home${story.projects.find((p) => p.id === projectId).home}`);
    for (const a of frame.agents) if (a.projectId === projectId) agents.add(a.id);
  }
  // Selecting alone marks the agent; pointing also dims the rest of the town.
  return {
    agents,
    places,
    soft: state.hover === undefined && state.held === undefined,
    key: want.key,
  };
}
const point = (next) => {
  state.hover = next;
  dirty = true;
};
const lightOf = (entry) =>
  entry.agentId === undefined
    ? { projects: [entry.projectId], key: entry.key }
    : {
        agents: [entry.agentId, entry.alsoId].filter(Boolean),
        places: [entry.place],
        key: entry.key,
      };

// --- The book. ---
const entries = new Map();
const drawn = new Map(); // element id -> last html, so unchanged parts are left alone
const put = (el, html) => {
  if (drawn.get(el.id) === html) return false;
  drawn.set(el.id, html);
  el.innerHTML = html;
  return true;
};

const ACTS = { allow: "Allow once", deny: "Deny", open: "Open session" };
const SAID = {
  allow: "You chose Allow once. This is a mockup, so nothing was sent.",
  deny: "You chose Deny. This is a mockup, so nothing was sent.",
  open: "Taskville would open this session in your terminal. The mockup stops here.",
};

function pinHtml(need, { full = false, pager } = {}) {
  const project = frame.projects.find((p) => p.id === need.projectId);
  const where = need.stoppedAt
    ? `<span class="why">Stopped on the way to ${PLACES[need.stoppedAt].say}, possibly to run tests.</span>`
    : "";
  const acts = state.past === undefined ? need.actions : [];
  const answer = state.answers.get(need.id);
  const more = [];
  if (full && need.tool) {
    more.push(
      `<p class="where">Tool: ${esc(need.tool)}. In the agent's words: ${need.words ? `“${esc(need.words)}”` : "nothing recorded"}.</p>`,
    );
  }
  if (need.hidden)
    more.push(
      '<p class="where keep">The command is hidden by privacy mode. Turn it off to answer here.</p>',
    );
  if (need.actions.length === 0)
    more.push(`<p class="where keep">This view only watches. Answer it on ${esc(need.rig)}.</p>`);
  if (state.past !== undefined)
    more.push('<p class="where keep">This is the past. Go back to live to answer.</p>');
  return `<button type="button" class="ask" data-ask="${esc(need.agentId)}"><span class="what">${rich(need.say, need.projectId)}</span><span class="wait">${esc(need.waited)}</span></button>
${need.command === undefined ? "" : `<pre tabindex="0" aria-label="Exact command">${esc(need.command)}</pre>`}
${more.join("")}
${answer ? `<p class="note where keep">${SAID[answer]}</p>` : ""}
<div class="foot${need.command === undefined ? " tight" : ""}"><p class="where">${esc(project.name)}. ${where}</p>${acts.length + (pager ? 1 : 0) === 0 ? "" : `<div class="acts">${acts.map((a, i) => `<button type="button" class="act${i === 0 ? " first" : ""}" data-act="${a}" data-need="${esc(need.id)}">${ACTS[a]}</button>`).join("")}${pager ?? ""}</div>`}</div>`;
}

function pins(focus) {
  let list = frame.needs;
  if (state.leaf === "agent") list = list.filter((n) => n.agentId === state.selected);
  else if (state.leaf) list = [];
  if (mini() && list.length > 0) {
    state.pin %= list.length;
    const pager =
      list.length > 1
        ? `<button type="button" class="act next" data-next aria-label="Next request">${state.pin + 1} of ${list.length}</button>`
        : undefined;
    list = [{ ...list[state.pin], pager }];
  }
  const html = list
    .map(
      (n) =>
        `<article class="pin${focus?.agents.has(n.agentId) ? " lit" : ""}" data-agent="${esc(n.agentId)}">${pinHtml(n, { full: state.leaf === "agent", pager: n.pager })}</article>`,
    )
    .join("");
  const active = document.activeElement?.closest("#pins") ? document.activeElement : undefined;
  const again =
    active &&
    ["data-act", "data-ask", "data-next"]
      .map((k) => [k, active.getAttribute(k), active.dataset.need])
      .find((x) => x[1] !== null);
  if (put($("pins"), html) && again) {
    const [k, v, need] = again;
    [...$("pins").querySelectorAll(`[${k}]`)]
      .find((el) => el.getAttribute(k) === v && el.dataset.need === need)
      ?.focus();
  }
  $("book").classList.toggle("asks", mini() && list.length > 0 && state.leaf === undefined);
}

function log(focus) {
  const ol = $("log");
  ol.hidden = state.leaf !== undefined;
  $("none").hidden = true;
  if (ol.hidden) return;
  const seen = new Set();
  let at = ol.firstElementChild;
  for (const entry of frame.log) {
    seen.add(entry.key);
    let e = entries.get(entry.key);
    if (e === undefined) {
      const el = document.createElement("li");
      el.innerHTML = '<span class="when"></span><span class="line"></span>';
      el.tabIndex = -1;
      el.dataset.key = entry.key;
      e = { el, when: el.firstChild, line: el.lastChild, fresh: started };
      entries.set(entry.key, e);
    }
    e.entry = entry;
    const html = rich(entry.say, entry.projectId);
    if (e.html !== html) {
      e.line.innerHTML = html;
      if (e.html !== undefined) e.fresh = started;
      e.html = html;
    }
    if (e.ago !== entry.ago) {
      e.when.textContent = entry.ago;
      e.ago = entry.ago;
    }
    const lit =
      focus?.key === entry.key ||
      (state.hover?.from === "city" &&
        entry.agentId !== undefined &&
        focus?.agents.has(entry.agentId));
    const cls = `entry${e.fresh ? " fresh" : ""}${lit ? " lit" : ""}${frame.t - entry.atMs > 60000 ? " old" : ""}`;
    if (e.cls !== cls) {
      e.el.className = cls;
      e.cls = cls;
    }
    if (at === e.el) at = at.nextElementSibling;
    else ol.insertBefore(e.el, at);
  }
  for (const [key, e] of entries) {
    if (seen.has(key)) continue;
    e.el.remove();
    entries.delete(key);
  }
  $("none").hidden = frame.log.length > 0;
  if (ol.querySelector('[tabindex="0"]') === null && ol.firstElementChild)
    ol.firstElementChild.tabIndex = 0;
}

const row = (a) =>
  `<li><button type="button" class="row ${a.mood}" data-agent="${esc(a.id)}"><span>${markOf(a.projectId)} ${nameLine(a)}</span><span class="since">${esc(a.since)}</span><span class="doing">${rich(a.doing, a.projectId)}</span></button></li>`;
const opts = (name, list, current) =>
  `<div class="opts">${list.map(([v, text, off]) => `<button type="button" class="opt" data-set="${name}" data-value="${v}" aria-pressed="${v === String(current)}"${off ? " disabled" : ""}>${text}</button>`).join("")}</div>`;

function leaf() {
  const el = $("leaf");
  el.hidden = state.leaf === undefined;
  if (el.hidden) {
    drawn.delete("leaf");
    return;
  }
  const head = (title) =>
    `<div class="leafhead"><h2>${title}</h2><button type="button" class="close" data-close>Back to the log</button></div>`;
  let html = "";
  if (state.leaf === "agents") {
    html = head("Agents");
    for (const p of frame.projects) {
      const own = frame.agents.filter((a) => a.projectId === p.id);
      const order = (a) => (a.mood === "needs" ? 0 : 1);
      own.sort((a, b) => order(a) - order(b));
      html += `<h3>${markOf(p.id)}${esc(p.name)}${p.rig ? ` on ${esc(p.rig)}` : ""}</h3><ul class="rows">${own.map(row).join("")}</ul>`;
    }
    // The small window has room for one button, so settings are reached from here.
    if (mini())
      html += '<button type="button" class="close more" data-tool="settings">Settings</button>';
  } else if (state.leaf === "settings") {
    html = `${head("Settings")}<div class="set">
<fieldset><legend>Theme</legend>${opts(
      "theme",
      [
        ["cyberpunk", "Cyberpunk"],
        ["steampunk", "Steampunk", true],
        ["solarpunk", "Solarpunk", true],
        ["aero", "Frutiger Aero", true],
      ],
      "cyberpunk",
    )}<p>The mockup is drawn in one theme.</p></fieldset>
<fieldset><legend>Light</legend>${opts(
      "light",
      [
        ["local", "Follow the clock"],
        ["day", "Day"],
        ["night", "Night"],
      ],
      state.light,
    )}</fieldset>
<fieldset><legend>Privacy mode</legend>${opts(
      "privacy",
      [
        ["true", "On"],
        ["false", "Off"],
      ],
      state.privacy,
    )}<p>Hides file names, commands and anything an agent wrote.</p></fieldset>
<fieldset><legend>Motion</legend>${opts(
      "calm",
      [
        ["false", "Full"],
        ["true", "Reduced"],
      ],
      state.calm,
    )}</fieldset>
<fieldset><legend>Sound</legend>${opts(
      "sound",
      [
        ["true", "One chime when someone needs you"],
        ["false", "Off"],
      ],
      state.sound,
    )}</fieldset></div>`;
  } else {
    const a = agentOf(state.selected);
    if (a === undefined)
      html = `${head("Gone")}<p class="none">This helper went back to its session.</p>`;
    else {
      const project = frame.projects.find((p) => p.id === a.projectId);
      const parent = agentOf(a.parentId);
      const crew = frame.agents.filter((x) => x.parentId === a.id);
      const link = (x) =>
        `<button type="button" data-agent="${esc(x.id)}">${esc(x.helper ? x.name : `${x.tag} ${x.name}`)}</button>`;
      const facts = [
        ["Project", `${esc(project.name)}${project.rig ? ` on ${esc(project.rig)}` : ""}`],
        ["Started", `${esc(a.startedAt.slice(11, 16))}, ${esc(a.since)} ago`],
        a.source && ["Session", a.helper ? `Helper in ${esc(a.source)}` : esc(a.source)],
        a.folder && ["Folder", `<code>${esc(a.folder)}</code>`],
        a.path && ["File", `<code>${esc(a.path)}</code>`],
        parent && ["Helps", link(parent)],
        crew.length > 0 && ["Helpers", crew.map(link).join(", ")],
      ].filter(Boolean);
      const own = frame.log.filter((e) => e.agentId === a.id || e.alsoId === a.id);
      html = `${head(`${markOf(a.projectId)}${esc(a.helper ? a.name : `${a.tag} ${a.name}`)}`)}
${a.mood === "needs" ? "" : `<p class="now">${rich(a.doing, a.projectId)}</p>`}
<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
<h3>What it did</h3><ol class="rows">${own.map((e) => `<li class="entry"><span class="when">${esc(e.ago)}</span><span class="line">${rich(e.say, e.projectId)}</span></li>`).join("")}</ol>`;
    }
  }
  const focused = document.activeElement?.closest("#leaf") ? document.activeElement : undefined;
  const key =
    focused &&
    [
      focused.dataset.agent,
      focused.dataset.set,
      focused.dataset.value,
      focused.dataset.close,
    ].join();
  if (put(el, html) && focused) {
    [...el.querySelectorAll("button")]
      .find(
        (b) => [b.dataset.agent, b.dataset.set, b.dataset.value, b.dataset.close].join() === key,
      )
      ?.focus();
  }
}

function chrome() {
  const { lead, rest } = headline(frame.counts);
  $("lead").textContent = lead;
  $("lead").className = frame.counts.needs > 0 ? "needs" : "";
  $("lead").disabled = frame.counts.needs === 0;
  $("rest").textContent = rest;
  document.title = frame.counts.needs > 0 ? `(${frame.counts.needs}) Taskville` : "Taskville";
  put(
    $("tools"),
    [
      ["agents", "Agents", state.leaf === "agents", " list"],
      ...(state.studios ? [] : [["history", "History", state.past !== undefined, ""]]),
      ["sound", state.sound ? "Sound on" : "Sound off", state.sound, ""],
      ["settings", "Settings", state.leaf === "settings", ""],
    ]
      .map(
        ([k, text, pressed, extra]) =>
          `<button type="button" class="tool${extra}" data-tool="${k}" aria-pressed="${pressed}">${text}</button>`,
      )
      .join(""),
  );
  const b = (k, v, text, pressed) =>
    `<button type="button" data-mock="${k}" data-value="${v}"${pressed === undefined ? "" : ` aria-pressed="${pressed}"`}>${text}</button>`;
  put(
    $("mock"),
    `<span>Mockup</span><span class="gap"></span>${["empty", "quiet", "everyday", "busy"].map((m) => b("moment", m, m[0].toUpperCase() + m.slice(1), !state.studios && state.moment === m)).join("")}${b("studios", "1", "JAQ Studios", state.studios)}<span class="gap"></span><span class="clock">0:${String(
      Math.min(60, Math.floor(state.t / 1000)),
    )
      .padStart(2, "0")
      .replace(
        "60",
        "60",
      )}</span>${b("play", "", state.t >= story.durationMs ? "Play again" : state.playing ? "Pause" : "Play")}${b("seek", "30", "Go to 0:30")}`,
  );
  const past = $("history");
  past.hidden = state.past === undefined;
  if (!past.hidden) {
    if (past.childElementCount === 0) {
      past.innerHTML = `<div><div class="ticks"></div><input type="range" min="0" max="60" step="0.5" aria-label="Moment in the last minute"></div><button type="button" class="back" data-tool="history"></button>`;
      past.querySelector("input").addEventListener("input", (e) => {
        state.past = Math.min(state.t, Number(e.target.value) * 1000);
        jumped = true;
      });
    }
    const ticks = past.querySelector(".ticks");
    ticks.innerHTML = story.changes
      .filter((ms) => ms <= state.t)
      .map(
        (ms) =>
          `<i class="${story.requests.some((r) => r.atMs === ms) ? "needs" : ""}" style="left:${((ms / story.durationMs) * 100).toFixed(2)}%"></i>`,
      )
      .join("");
    const input = past.querySelector("input");
    if (document.activeElement !== input) input.value = String(state.past / 1000);
    const live = story.at(state.t, { privacy: state.privacy }).counts.needs;
    const back = past.querySelector(".back");
    back.textContent =
      live > 0 ? `Back to live, ${live} need${live === 1 ? "s" : ""} you` : "Back to live";
    back.classList.toggle("needs", live > 0);
  }
  root.toggleAttribute("data-past", state.past !== undefined);
  root.toggleAttribute("data-calm", state.calm);
  root.dataset.light = lightNow();
  $("book").classList.toggle("open", state.leaf !== undefined);
  if (state.studios) {
    for (const s of signList) {
      if (s.rig === undefined) continue;
      const r = frame.rigs[s.rig];
      const marks = phone()
        ? frame.projects
            .filter((p) => p.rig === r.name)
            .map((p) => markOf(p.id))
            .join(" ")
        : "";
      const html = `<b>${esc(r.name)}</b>${marks} ${r.status === "online" ? "Online" : `Offline, last seen ${esc(r.seen)}`}`;
      if (s.html !== html) {
        s.el.innerHTML = html;
        s.html = html;
        placeSigns();
      }
    }
  }
}
function lightNow() {
  if (state.light !== "local") return state.light;
  const h = new Date().getHours();
  return h >= 7 && h < 19 ? "day" : "night";
}

// --- Doing things. ---
function select(id) {
  state.selected = id;
  state.leaf = id === undefined ? undefined : "agent";
  state.held = undefined;
  state.hover = undefined;
  drawn.delete("leaf");
  $("leaf").scrollTop = 0;
  if (mini()) layout();
  dirty = true;
}
function closeLeaf() {
  if (state.leaf === undefined && state.held === undefined && state.selected === undefined)
    return false;
  const back = state.selected;
  state.leaf = undefined;
  state.selected = undefined;
  state.held = undefined;
  if (mini()) layout();
  dirty = true;
  render(0);
  tags.get(back)?.el.focus({ preventScroll: true });
  return true;
}
/** In the small window, asking for the next request also brings its agent into the picture. */
function look(id) {
  const body = tags.get(id)?.body;
  if (body === undefined || !mini()) return;
  const into = (from, to, max) => (from < 6 ? 6 - from : to > max - 6 ? max - 6 - to : 0);
  const dx = into(body.x, body.x + body.w, area.width);
  const dy = into(body.y, body.y + body.h, area.height);
  if (dx === 0 && dy === 0) return;
  city.move(dx, dy);
  placeSigns();
  jumped = true;
}
function nextNeed() {
  const { needs } = frame;
  if (needs.length === 0) return;
  const i = needs.findIndex((n) => n.agentId === state.selected);
  const next = needs[(i + 1) % needs.length];
  if (mini()) {
    state.leaf = undefined;
    state.selected = undefined;
    state.pin = i === -1 && state.asked ? state.pin + 1 : 0;
    state.asked = true;
    layout();
  } else select(next.agentId);
  render(0);
  $("pins").querySelector(".act, .ask")?.focus();
}
function act(kind, needId) {
  state.answers.set(needId, kind);
  $("say").textContent = SAID[kind];
  dirty = true;
}
let ear;
function chime() {
  if (!state.sound) return;
  ear ??= new AudioContext();
  for (const [i, f] of [587, 784].entries()) {
    const o = ear.createOscillator();
    const g = ear.createGain();
    o.frequency.value = f;
    const at = ear.currentTime + i * 0.16;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(0.09, at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
    o.connect(g).connect(ear.destination);
    o.start(at);
    o.stop(at + 0.75);
  }
}
function tool(name) {
  if (name === "agents" || name === "settings") {
    state.leaf = state.leaf === name ? undefined : name;
    state.selected = undefined;
    drawn.delete("leaf");
    if (mini()) layout();
    render(0);
    if (state.leaf) $("leaf").querySelector(".row, .opt")?.focus();
  } else if (name === "history" && !state.studios) {
    state.past = state.past === undefined ? state.t : undefined;
    jumped = true;
  } else if (name === "sound") {
    state.sound = !state.sound;
    chime();
  }
  dirty = true;
}
function seek(ms) {
  state.t = Math.min(story.durationMs, Math.max(0, ms));
  clock = state.t / 1000;
  state.past = undefined;
  jumped = true;
}

function hands(canvas) {
  let drag;
  canvas.addEventListener("pointerdown", (e) => {
    drag = { x: e.clientX, y: e.clientY, far: 0 };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (drag) {
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.far += Math.hypot(dx, dy);
      if (drag.far > 5) {
        city.move(dx, dy);
        placeSigns();
        jumped = true;
      }
      drag.x = e.clientX;
      drag.y = e.clientY;
      return;
    }
    const id = city.pick(e.offsetX, e.offsetY);
    canvas.style.cursor = id ? "pointer" : "";
    if (id !== state.hover?.agents?.[0]) point(id ? { agents: [id], from: "city" } : undefined);
  });
  const drop = (e) => {
    if (drag && drag.far <= 5 && e.type === "pointerup") {
      const id = city.pick(e.offsetX, e.offsetY);
      if (id) select(id);
      else closeLeaf();
    }
    drag = undefined;
  };
  canvas.addEventListener("pointerup", drop);
  canvas.addEventListener("pointercancel", drop);
  canvas.addEventListener("lostpointercapture", () => {
    drag = undefined;
  });
  canvas.addEventListener("pointerleave", () => state.hover?.from === "city" && point(undefined));
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      city.zoomAt(Math.exp(-e.deltaY * 0.0016), e.offsetX, e.offsetY);
      placeSigns();
      jumped = true;
    },
    { passive: false },
  );
}

document.addEventListener("click", (e) => {
  const hit = (attr) => e.target.closest(`[data-${attr}]`)?.dataset[attr];
  const b = e.target.closest("button, .entry");
  if (b === null) return;
  if (b.dataset.act) return act(b.dataset.act, b.dataset.need);
  if ("next" in b.dataset) {
    state.pin += 1;
    render(0);
    return look(frame.needs[state.pin % frame.needs.length].agentId);
  }
  if (b.dataset.ask) return select(b.dataset.ask);
  if ("close" in b.dataset) return void closeLeaf();
  if (b.dataset.tool) return tool(b.dataset.tool);
  if (b.id === "lead") return nextNeed();
  if (b.dataset.set) {
    const v = b.dataset.value;
    if (b.dataset.set === "light") state.light = v;
    else if (b.dataset.set !== "theme") state[b.dataset.set] = v === "true";
    if (b.dataset.set === "sound") chime();
    dirty = true;
    return;
  }
  if (b.dataset.mock) {
    const v = b.dataset.value;
    if (b.dataset.mock === "moment") {
      select(undefined);
      open(v, false);
      seek(0);
      state.playing = true;
    } else if (b.dataset.mock === "studios") {
      select(undefined);
      open("everyday", !state.studios);
      jumped = true;
    } else if (b.dataset.mock === "seek") {
      seek(30000);
      state.playing = false;
    } else if (state.t >= story.durationMs) {
      seek(0);
      state.playing = true;
    } else state.playing = !state.playing;
    dirty = true;
    return;
  }
  if (b.classList.contains("entry") && b.dataset.key) {
    const { entry } = entries.get(b.dataset.key);
    if (entry.agentId !== undefined && agentOf(entry.agentId)) select(entry.agentId);
    else if (entry.agentId === undefined)
      state.held = state.held?.key === entry.key ? undefined : lightOf(entry);
    dirty = true;
    return;
  }
  const agent = hit("agent");
  if (agent !== undefined && b.tagName === "BUTTON") {
    select(agent);
    render(0);
    $("leaf").querySelector(".close")?.focus({ preventScroll: true });
  }
});

const lightFrom = (el) => {
  const entry = el?.closest?.("#log .entry");
  if (entry) return lightOf(entries.get(entry.dataset.key).entry);
  const agent = el?.closest?.("[data-agent]");
  if (agent)
    return { agents: [agent.dataset.agent], from: el.closest("#labels") ? "city" : "book" };
  return undefined;
};
const same = (a, b) => a?.key === b?.key && a?.agents?.[0] === b?.agents?.[0];
document.addEventListener("pointerover", (e) => {
  if (e.pointerType === "touch" || e.target.id === "city") return;
  const next = lightFrom(e.target);
  if (!same(next, state.hover)) point(next);
});
document.addEventListener("focusin", (e) => {
  if (!e.target.matches(":focus-visible")) return;
  point(lightFrom(e.target));
});
document.addEventListener("focusout", () => point(undefined));

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.target.matches("input")) {
    if (e.key === "Escape") e.target.blur();
    return;
  }
  const entry = e.target.closest?.("#log .entry");
  if (entry && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
    const all = [...$("log").children];
    const i = all.indexOf(entry);
    const to = { ArrowDown: all[i + 1], ArrowUp: all[i - 1], Home: all[0], End: all.at(-1) }[e.key];
    if (to) {
      entry.tabIndex = -1;
      to.tabIndex = 0;
      to.focus();
    }
    e.preventDefault();
    return;
  }
  if (entry && (e.key === "Enter" || e.key === " ")) {
    entry.click();
    e.preventDefault();
    return;
  }
  const key = e.key.toLowerCase();
  if (key === "n") nextNeed();
  else if (key === "a") tool("agents");
  else if (key === "h") tool("history");
  else if (key === "s") tool("settings");
  else if (key === "m") tool("sound");
  else if (key === "l") {
    closeLeaf();
    render(0);
    $("log").querySelector('[tabindex="0"]')?.focus();
  } else if (key === "escape") {
    if (!closeLeaf() && state.past !== undefined) tool("history");
  } else if (key === "0" || key === "+" || key === "=" || key === "-") {
    if (key === "0") city.reset();
    else city.zoomAt(key === "-" ? 1 / 1.2 : 1.2, city.anchor.x, city.anchor.y);
    placeSigns();
    jumped = true;
  } else return;
  e.preventDefault();
});

// --- The clock. ---
let dirty = true;
let jumped = true;
let moving = false;
let started = false;
let last;
let lastDraw = 0;
let known = 0;

function render(dt) {
  const t = state.past ?? state.t;
  frame = story.at(t, { privacy: state.privacy });
  moving = false;
  city.setPeople(frame.agents, (a) => lookOf(a.projectId));
  city.setNight(lightNow() === "night");
  const focus = focusNow();
  city.setFocus(focus?.soft ? null : focus);
  const jump = jumped || dt >= 1;
  chrome();
  labels(focus, jump);
  pins(focus);
  log(focus);
  leaf();
  for (const s of signList)
    if (s.id) s.el.classList.toggle("lit", focus?.places.has(s.id) ?? false);
  city.draw(frame, story.motion, {
    clock,
    dt: jump ? 1 : dt,
    selected: state.selected,
    calm: state.calm,
    hideAgents: state.hideAgents,
  });
  if (frame.agents.some((a) => story.motion.at(a.id, t)?.walking)) moving = true;
  if (state.past === undefined && frame.needs.length > known && started) {
    chime();
    $("say").textContent = plain(frame.needs.at(-1).say);
  }
  known = frame.needs.length;
  jumped = false;
  dirty = false;
}

function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.1, (now - (last ?? now)) / 1000);
  last = now;
  if (document.hidden) return;
  if (state.playing) state.t = Math.min(story.durationMs, state.t + dt * 1000);
  if (!state.frozen) clock += dt;
  const easing =
    Math.abs(city.dim - (city.focus ? 1 : 0)) > 0.01 ||
    Math.abs(city.night - (city.nightWanted ? 1 : 0)) > 0.004;
  // 60 frames a second while something moves, 20 while everyone stands at work.
  const gap = moving || easing || dirty || jumped ? 0 : 47;
  if (now - lastDraw < gap) return;
  if (state.frozen && !dirty && !jumped && !easing) return;
  const step = Math.min(0.1, (now - lastDraw) / 1000);
  lastDraw = now;
  render(step);
}

/** Capture API. Every value can also come from the query or the hash. */
function apply(q) {
  const moment = q.get("moment");
  const studios = on(q.get("studios"));
  if (q.has("night")) state.light = on(q.get("night")) ? "night" : "day";
  if (q.has("light")) state.light = q.get("light");
  if (q.has("privacy")) state.privacy = on(q.get("privacy"));
  if (q.has("motion")) state.calm = q.get("motion") === "reduce";
  state.hideAgents = q.has("agents") && !on(q.get("agents"));
  $("mock").hidden = q.has("mock") && !on(q.get("mock"));
  if (
    story === undefined ||
    studios !== state.studios ||
    (moment ?? state.moment) !== state.moment
  ) {
    open(moment === "empty" || moment in data.moments ? moment : state.moment, studios);
  }
  if (q.has("t")) seek(Number(q.get("t")) * 1000);
  state.frozen = on(q.get("paused"));
  state.playing = !state.frozen;
  render(1);
  const pick = q.get("selected");
  if (on(pick)) {
    const agent =
      pick === "1" || pick === "true"
        ? frame.needs[0]?.agentId
        : frame.agents.find((a) => a.id === pick || a.tag === pick || a.name === pick)?.id;
    if (agent !== undefined) select(agent);
  } else if (q.has("selected")) select(undefined);
  if (q.has("panel")) {
    state.leaf = q.get("panel") || undefined;
    if (mini()) layout();
  }
  if (on(q.get("history"))) state.past = state.t;
  const line = q.get("hover");
  if (line !== null) {
    const entry =
      line === "commit" ? frame.log.find((e) => e.kind === "commit") : frame.log[Number(line) - 1];
    state.hover = entry === undefined ? undefined : lightOf(entry);
  }
  jumped = true;
  render(1);
}

await document.fonts.ready;
apply(asked());
addEventListener("resize", () => {
  layout();
  jumped = true;
});
addEventListener("hashchange", () => apply(asked()));
window.taskville = {
  set: (params) => apply(new URLSearchParams(params)),
  seek: (seconds) => {
    seek(seconds * 1000);
    render(1);
  },
  frame: () => frame,
  stateAt: (moment, ms) => createStory(recording(moment)).statesAt(ms),
  /** Agent boxes and label boxes in CSS pixels, for the size and overlap checks. */
  boxes: () =>
    [...tags].map(([id, tag]) => {
      const r = tag.el.getBoundingClientRect();
      return {
        id,
        mood: agentOf(id)?.mood,
        helper: agentOf(id)?.helper,
        body: tag.body,
        /** Feet to the top of the head, as drawn. */
        figure:
          1.04 *
          (agentOf(id)?.helper ? 0.66 : 1) *
          city.scale *
          city.zoom *
          Math.cos((33 * Math.PI) / 180),
        label: tag.el.hidden ? undefined : { x: r.x, y: r.y, w: r.width, h: r.height },
      };
    }),
  render: () => ({ ...city.info(), three: THREE.REVISION }),
};
started = true;
root.dataset.ready = "1";
requestAnimationFrame(tick);
