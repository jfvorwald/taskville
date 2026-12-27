import {
  type AreaId,
  CITY_LAYOUT,
  type CityLayout,
  findPath,
  nodeById,
  type QueueArm,
  type WorkAreaLayout,
  type WorkstationSlot,
} from "../layout/index.ts";
import { REBUILD_AFTER_MS } from "../runtime/rebuild.ts";
import { silhouettes } from "./silhouette.ts";
import { turnBetween, turnMs } from "./turn.ts";

// Navigation and presentation state (ARCHITECTURE.md 11). Pure TypeScript: no React, no
// three.js, no clock of its own. The caller feeds it what the recorded state says (`sync`) and
// the time (`tick`); the same inputs at the same times give the same positions. Walking is
// interpolation, never a recorded fact, so nothing here is written back to the store.

/** Derived on the client, never stored. */
export type PresentationState =
  | "arriving"
  | "walking"
  | "working"
  | "waiting"
  | "idle"
  | "departing"
  | "stuck";

/** What an agent shows once it stands still, from the recorded state. */
export type RestState = "working" | "waiting" | "idle";

/** Where an agent on break stands: a spot at a break site (by graph node) or a plaza node. */
export type BreakDestination =
  | { readonly kind: "site"; readonly nodeId: string }
  | { readonly kind: "plaza"; readonly index: number };

/** What the recorded state asks of one agent. */
export interface NavIntent {
  readonly id: string;
  /** Destination area; `null` keeps the current destination (or the plaza for a new agent). */
  readonly area: AreaId | null;
  /** Fallback destination for a new agent only, when `area` is null. */
  readonly initialArea?: AreaId;
  /** Needs you: stop at the nearest safe point on the way (or stay where it stands). */
  readonly hold?: boolean;
  /** The destination was inferred from what it does, not recorded. */
  readonly guessed?: boolean;
  readonly rest?: RestState;
  /** On break: walk here from the workstation (the slot stays reserved); absent ends the break. */
  readonly breakSpot?: BreakDestination;
  /** A subagent's parent: it appears at, and leaves by, the parent's building. */
  readonly parentId?: string;
}

/** One agent's presentation. Live object: updated in place by `sync` and `tick`. */
export interface NavAgent {
  readonly id: string;
  /** World position (meters, ground plane) and heading (yaw, `(sin, cos)` is forward). */
  readonly x: number;
  readonly z: number;
  readonly heading: number;
  readonly state: PresentationState;
  /** Walking toward its work: the label's "on the way" mark. */
  readonly onTheWay: boolean;
  /** On a way it has not finished, walking, turning or waiting there: it faces its heading. */
  readonly facesWay: boolean;
  /** Reserved workstation slot, if any. */
  readonly slotId: string | null;
  /** Waiting in line for a slot in a full area. */
  readonly queued: boolean;
  /** Finished departing; drop it from the scene and call `prune`. */
  readonly gone: boolean;
  /** Walking back from a bar break: 0 at the bar to 1 at the workstation (the wobble); else null. */
  readonly returnProgress: number | null;
  /** The area it is walking to, only while such a trip is under way. */
  readonly toward: AreaId | null;
  /** The area a request stopped it on the way to, while that request is open. */
  readonly stoppedToward: AreaId | null;
  /** The destination of either was inferred. */
  readonly guessed: boolean;
}

export interface NavigatorOptions {
  layout?: CityLayout;
  /** Walking speed, m/s. */
  speed?: number;
  /** Personal space while walking, m. */
  spacing?: number;
  /** Sideways offset from the street centerline while walking, m (keeps two-way traffic apart). */
  lane?: number;
  /** How long a walker waits behind another before walking on anyway, ms. */
  yieldMs?: number;
  /** How long a new destination must last before the trip to it starts, ms. 0: at once. */
  confirmMs?: number;
  reducedMotion?: boolean;
  /** Where the crew layer draws a helper. Null: its own, with no body drawn; undefined: not its. */
  drawnAt?: (id: string) => { readonly x: number; readonly z: number } | null | undefined;
}

export interface SyncOptions {
  /** Put new agents straight at their destination (the first snapshot: they were already there). */
  place?: boolean;
  /**
   * The clock of `tick` at this moment, so that a new destination is timed from its arrival.
   * Without it, from the next tick.
   */
  nowMs?: number;
  /** The helpers the crew layer draws, which `drawnAt` cannot say before its first frame. */
  crew?: ReadonlySet<string>;
}

export interface Navigator {
  /** Applies the recorded state. Agents missing from `intents` depart. */
  sync(intents: readonly NavIntent[], options?: SyncOptions): void;
  /** Advances to `nowMs` (any monotonic clock). The first call only sets the clock. */
  tick(nowMs: number): void;
  /** The points still ahead of a walk, ending at its destination; null when there is none to show. */
  route(id: string): readonly { readonly x: number; readonly z: number }[] | null;
  get(id: string): NavAgent | undefined;
  /** Every agent, departing ones included, in the order they first appeared. */
  list(): readonly NavAgent[];
  /** The waiting lines, each in its order. */
  lines(): readonly (readonly [AreaId, readonly string[]])[];
  /** Forgets agents that have finished departing. */
  prune(): void;
  /** On: every walk snaps to its end on the next tick. */
  setReducedMotion(on: boolean): void;
}

interface Waypoint {
  x: number;
  z: number;
  /** A graph node, or for a free point (a queue spot) the node it is reached from. */
  node: string;
  free?: boolean;
  /** A place where a walk was stopped also leads on to this node, the other end of its street. */
  via?: string;
  /** Where a walk turns in to its workstation, the access node it goes by if that way is taken. */
  door?: Waypoint;
}

type Goal =
  | { kind: "stay" }
  | { kind: "slot"; slot: WorkstationSlot }
  | { kind: "queue"; area: AreaId }
  | { kind: "spot"; node: string }
  /** Walking back to the plaza with no area; `node` is null while no plaza node is free. */
  | { kind: "home"; node: string | null }
  | { kind: "exit"; node: string };

interface Walker {
  view: {
    id: string;
    x: number;
    z: number;
    heading: number;
    state: PresentationState;
    onTheWay: boolean;
    facesWay: boolean;
    slotId: string | null;
    queued: boolean;
    gone: boolean;
    returnProgress: number | null;
    toward: AreaId | null;
    stoppedToward: AreaId | null;
    guessed: boolean;
  };
  /** Length of the walk back from a bar break when it began, or 0 when not walking back from one. */
  returnTotal: number;
  /** Position on the street centerline; `view` adds the lane offset. */
  lx: number;
  lz: number;
  offX: number;
  offZ: number;
  path: Waypoint[];
  last: Waypoint;
  /** The way out of a line it has left, still to walk before the street. */
  wayOut: Waypoint[];
  progressed: number;
  goal: Goal;
  area: AreaId | null;
  hold: boolean;
  /** A request cancelled its trip, and no new one has been taken up since. */
  halted: boolean;
  /** The crew layer had no body for it at the last look. */
  bodiless: boolean;
  /** Where the crew layer last drew it, and whether it was moving then. */
  drawn: { readonly x: number; readonly z: number; readonly moving: boolean } | null;
  /** It stops behind itself: it steps back there facing as it was. */
  backing: boolean;
  /** Where it stood before it stepped aside to be seen: it goes back by there. */
  aside: Waypoint | null;
  /** A destination that has not lasted yet: it holds where it is until then. */
  pending: {
    area: AreaId | null;
    breakNode: string | null;
    guessed: boolean;
    since: number | undefined;
  } | null;
  /** The walk the latest request stopped: where it was going. */
  cut: { area: AreaId; guessed: boolean } | null;
  /** Standing: its next step is the first of a trip. */
  still: boolean;
  /** Time left turning on the spot before it sets off. */
  turnMs: number;
  guessed: boolean;
  /** A helper's parent, from its latest intent. */
  parentId: string | undefined;
  /** The break destination as a graph node, or null when not on break. */
  breakNode: string | null;
  rest: RestState;
  departing: boolean;
  firstTrip: boolean;
  noPath: boolean;
  blockedMs: number;
  exitNode: string;
}

const STEP_MS = 100;
/** The ticks a walk is looked at in ahead of time: a fast screen's, a common one's, slow ones. */
const LOOK_MS = [4, 16, 50, STEP_MS] as const;
/** From how far before a turn a walk is looked at: it is settled in its lane by then, m. */
const LOOK_BEFORE_M = 2;
/** How far apart the points of a walk are that are looked at, m. */
const LOOK_EVERY_M = 0.08;
/** Real frames are uneven, so the body is not quite where any of those has it, m. */
const LOOK_SLACK_M = 0.02;
/** Steps in which a stopping walker looks ahead for a place to stand, m. */
const STOP_STEP_M = 0.1;
/** How far behind or beside itself it looks when nothing ahead will do, m. */
const STOP_ASIDE_M = 1.5;
/** One that asks where it stands looks this far around it, ring by ring, for a clear point. */
const CLEAR_STEP_M = 0.3;
const CLEAR_REACH_M = 6;
const CLEAR_WAYS = 16;
const LANE_FADE_M = 1;
/** The places of a waiting line that a walk which leaves the street early keeps clear of. */
const LINE_PLACES = 12;
const SPAWN_RING = 8;
const SPAWN_RADIUS = 1.75;
/** Closer than this, even the walker with the right of way waits. */
const HARD_RADIUS = 0.55;
/** What the city gives `confirmMs`: faster changes of destination are one. */
export const CONFIRM_MS = 350;

export function createNavigator(options: NavigatorOptions = {}): Navigator {
  const layout = options.layout ?? CITY_LAYOUT;
  const speed = options.speed ?? 1.6;
  const spacing = options.spacing ?? 0.7;
  const lane = options.lane ?? 0.3;
  const yieldMs = options.yieldMs ?? 1500;
  const confirmMs = options.confirmMs ?? 0;
  const covers = silhouettes(layout);
  let reducedMotion = options.reducedMotion ?? false;

  const walkers = new Map<string, Walker>();
  let listCache: NavAgent[] | null = null;
  const slotOwner = new Map<string, string>();
  const queues = new Map<AreaId, string[]>();
  const slotsByArea = new Map<AreaId, WorkstationSlot[]>();
  for (const s of layout.slots) {
    const list = slotsByArea.get(s.areaId) ?? [];
    list.push(s);
    slotsByArea.set(s.areaId, list);
  }
  const areaOf = new Map(layout.areas.map((a) => [a.id, a]));
  const barNodes = new Set(
    layout.breakSites.filter((s) => s.id === "bar").flatMap((s) => s.spots.map((p) => p.nodeId)),
  );
  const plazaNodes = layout.graph.nodes.filter((n) => n.kind === "plaza").map((n) => n.id);
  let lastTick: number | undefined;
  let crew: ReadonlySet<string> = new Set();

  // Where somebody may stand or wait besides a workstation, and the posts.
  const spots = [
    ...layout.breakSites.flatMap((site) => site.spots),
    ...layout.graph.nodes.filter((n) => n.kind === "plaza"),
    ...layout.areas.flatMap(({ queue }) =>
      Array.from({ length: LINE_PLACES }, (_, index) => {
        const arm = queue[index % queue.length] as QueueArm;
        return { x: arm.x + Math.floor(index / queue.length) * arm.step, z: arm.z };
      }),
    ),
    ...layout.props.lamps,
    ...layout.props.trees,
  ];

  const pos = (node: string) => {
    const n = nodeById(layout, node);
    if (!n) throw new Error(`unknown navigation node ${node}`);
    return n;
  };
  const point = (node: string): Waypoint => {
    const n = pos(node);
    return { x: n.x, z: n.z, node };
  };
  const dist = (a: { x: number; z: number }, b: { x: number; z: number }) =>
    Math.hypot(a.x - b.x, a.z - b.z);

  // Slots and queues.

  function queueSpot(area: AreaId, index: number): Waypoint {
    const { anchorId, queue } = areaOf.get(area) as WorkAreaLayout;
    const arm = queue[index % queue.length] as QueueArm;
    const rank = Math.floor(index / queue.length);
    return { x: arm.x + rank * arm.step, z: arm.z, node: anchorId, free: true };
  }

  /**
   * The walk from the anchor to `spot`. `first`: the head of an arm, with nobody between it and
   * the anchor. `leaving`: the walk back out, reversed. The lane is on the other side then, so
   * its centerline moves over and the body crosses the same ground both ways.
   */
  function queueApproach(spot: Waypoint, first: boolean, leaving = false): Waypoint[] {
    const anchor = pos(spot.node);
    const laneWidth = Math.abs(lane);
    const clearance = spacing + laneWidth;
    const aisleZ = Math.max(anchor.z, spot.z + clearance);
    const side = Math.sign(spot.x - anchor.x);
    const turnX = first ? spot.x : spot.x + (leaving ? -side : side) * laneWidth;
    const at = (x: number, z: number): Waypoint => ({ ...spot, x, z });

    // The lane can drift from the centerline at a bend. Check the entire
    // approach against the workstations with room for that drift.
    const clearsSlots = (approach: Waypoint[]) =>
      approach.every((to, i) => {
        const from = i === 0 ? anchor : approach[i - 1];
        const dx = to.x - from.x;
        const dz = to.z - from.z;
        const length = dx * dx + dz * dz;
        if (length === 0) return true;
        return layout.slots.every((slot) => {
          const along = ((slot.x - from.x) * dx + (slot.z - from.z) * dz) / length;
          const t = Math.max(0, Math.min(1, along));
          return Math.hypot(from.x + dx * t - slot.x, from.z + dz * t - slot.z) >= clearance - 1e-8;
        });
      });

    if (first && clearsSlots([spot])) return [spot];

    const alongRow = (z: number) => {
      const passZ = leaving ? z - 2 * side * laneWidth : z;
      const turn = at(turnX, passZ);
      return passZ === anchor.z ? [turn, spot] : [at(anchor.x, passZ), turn, spot];
    };
    const regular = alongRow(aisleZ);
    if (clearsSlots(regular)) return regular;

    const backZ = spot.z - clearance;
    const crossesBuilding = layout.areas.some(
      ({ footprint: { cx, cz, halfX, halfZ } }) =>
        anchor.z + laneWidth > cz - halfZ &&
        backZ - laneWidth < cz + halfZ &&
        Math.max(turnX, anchor.x) + laneWidth > cx - halfX &&
        Math.min(turnX, anchor.x) - laneWidth < cx + halfX,
    );
    const behind = alongRow(backZ);
    return !crossesBuilding && clearsSlots(behind) ? behind : regular;
  }

  /** Between the anchor and a place on the row, on the same side as `spot`. */
  function walkingIn(w: Walker, spot: Waypoint): boolean {
    const { x } = pos(spot.node);
    return (
      w.last.node === spot.node &&
      Boolean(w.last.free || w.path[0]?.free) &&
      Math.sign(w.lx - x) === Math.sign(spot.x - x)
    );
  }

  /** The walk back to the anchor for a walker in line for `spot`, or still on its way in. */
  function wayOutOf(w: Walker, spot: Waypoint): Waypoint[] {
    // From where it stands on the row, which is between two places while the line moves up.
    if (w.last.free && Math.abs(w.lz - spot.z) < 1e-9)
      return queueApproach({ ...spot, x: w.lx }, false, true)
        .slice(0, -1)
        .reverse();
    const anchor = pos(spot.node);
    const side = Math.sign(spot.x - anchor.x);
    const turn = queueApproach(spot, false).at(-2);
    if (!walkingIn(w, spot) || !turn || (w.lx - anchor.x) * side <= Math.abs(lane)) return [];
    // Back along the aisle it came in by, which may be behind the row. The lane is on the other
    // side now. That is clear of the row, but where workstations line the aisle the centerline
    // moves over, so the body crosses the same ground both ways.
    const across = side * Math.abs(lane);
    const beside = layout.slots.some(
      (slot) =>
        (slot.x - anchor.x) * (slot.x - w.lx) < 0 &&
        Math.abs(slot.z - turn.z - across) < spacing - 1e-8,
    );
    const back = { ...turn, x: w.lx };
    if (!beside) return [back, { ...turn, x: anchor.x }];
    const z = turn.z - 2 * across;
    // Three lanes long: shorter, and the centerline is over before the body has changed lanes.
    const drift = Math.min(3 * Math.abs(across), Math.abs(w.lx - anchor.x));
    return [back, { ...turn, x: w.lx - side * drift, z }, { ...turn, x: anchor.x, z }];
  }

  function releaseSlot(w: Walker) {
    const id = w.view.slotId;
    if (id === null) return;
    slotOwner.delete(id);
    w.view.slotId = null;
    const slot = layout.slots.find((s) => s.id === id);
    if (!slot) return;
    const line = queues.get(slot.areaId) ?? [];
    // The head of the line, skipping anyone no longer waiting for this area.
    let q: Walker | undefined;
    while (q === undefined && line.length > 0) {
      const next = walkers.get(line.shift() as string);
      if (next?.view.queued && next.area === slot.areaId) q = next;
      // Dropped from the line, so it is no longer in it (retarget would otherwise wait on it forever).
      else if (next) next.view.queued = false;
    }
    if (q === undefined) return;
    q.view.queued = false;
    reserve(q, slot);
    retarget(q);
    refreshQueue(slot.areaId);
  }

  /** Leaves the line it stands in, which is not `w.area` once `sync` has changed the area. */
  function leaveQueue(w: Walker) {
    if (!w.view.queued) return;
    w.view.queued = false;
    for (const [area, line] of queues) {
      const i = line.indexOf(w.view.id);
      if (i < 0) continue;
      const arms = areaOf.get(area)?.queue.length ?? 0;
      const spot = queueSpot(area, i);
      if (i >= arms) w.wayOut = wayOutOf(w, spot);
      line.splice(i, 1);
      refreshQueue(area);
    }
  }

  /** Queue spots move up when the line shortens. */
  function refreshQueue(area: AreaId) {
    for (const id of queues.get(area) ?? []) {
      const q = walkers.get(id);
      if (q && !q.hold) plan(q);
    }
  }

  function reserve(w: Walker, slot: WorkstationSlot) {
    slotOwner.set(slot.id, w.view.id);
    w.view.slotId = slot.id;
    w.goal = { kind: "slot", slot };
  }

  function claimArea(w: Walker, area: AreaId) {
    const free = (slotsByArea.get(area) ?? []).find((s) => !slotOwner.has(s.id));
    if (free) {
      reserve(w, free);
      return;
    }
    const line = queues.get(area) ?? [];
    line.push(w.view.id);
    queues.set(area, line);
    w.view.queued = true;
    w.goal = { kind: "queue", area };
  }

  // Planning.

  /** Graph nodes the walker can head for from where it stands, with the straight distance. */
  function starts(w: Walker): Array<{ node: string; cost: number }> {
    const here = { x: w.lx, z: w.lz };
    const out: Array<{ node: string; cost: number }> = [];
    const add = (node: string) => {
      if (!out.some((s) => s.node === node)) out.push({ node, cost: dist(here, pos(node)) });
    };
    const next = w.path[0];
    if (next && !next.free) add(next.node);
    add(w.last.node);
    if (w.last.via !== undefined) add(w.last.via);
    if (next?.free) add(next.node);
    return out;
  }

  function cheapest(w: Walker, target: string) {
    let best: { nodeIds: string[]; total: number } | null = null;
    for (const s of starts(w)) {
      const p = findPath(layout, s.node, target);
      if (p === null) continue;
      const total = s.cost + p.length;
      if (best === null || total < best.total - 1e-9) best = { nodeIds: p.nodeIds, total };
    }
    return best;
  }

  function targetOf(w: Walker): { node: string; approach?: Waypoint[] } | null {
    const g = w.goal;
    switch (g.kind) {
      case "stay":
        return null;
      case "slot":
        return { node: g.slot.nodeId };
      case "queue": {
        const index = Math.max(0, (queues.get(g.area) ?? []).indexOf(w.view.id));
        const spot = queueSpot(g.area, index);
        const arms = areaOf.get(g.area)?.queue.length ?? 0;
        return { node: spot.node, approach: queueApproach(spot, index < arms) };
      }
      case "home":
        return g.node === null ? null : { node: g.node };
      case "spot":
      case "exit":
        return { node: g.node };
    }
  }

  /**
   * Moving up in its own line: straight along the row, or nowhere. Still on the walk in, it
   * carries on along the aisle to the new place. Null when it is not in that line yet.
   */
  function moveUp(w: Walker): Waypoint[] | null {
    if (w.goal.kind !== "queue") return null;
    const { area } = w.goal;
    const index = Math.max(0, (queues.get(area) ?? []).indexOf(w.view.id));
    const spot = queueSpot(area, index);
    if (!walkingIn(w, spot)) return null;
    if (w.last.free && Math.abs(w.lz - spot.z) < 1e-9)
      return Math.abs(w.lx - spot.x) < 1e-9 ? [] : [spot];
    const turn = queueApproach(spot, false).at(-2);
    if (!turn) return null;
    const first = index < (areaOf.get(area)?.queue.length ?? 0);
    return [first ? { ...turn, x: spot.x } : turn, spot];
  }

  /** The lane offset `ms` further along (dx, dz): to the right, eased, at most half the pace. */
  function inLane(x: number, z: number, dx: number, dz: number, fade: number, ms: number) {
    const ease = Math.min(1, ms / 200);
    const sx = (dz * lane * fade - x) * ease;
    const sz = (-dx * lane * fade - z) * ease;
    // At a sharp corner the lane swings across: it is walked, at most half as fast again.
    const most = (speed * ms) / 2000;
    const share = Math.min(1, most / (Math.hypot(sx, sz) || 1));
    return { x: x + sx * share, z: z + sz * share };
  }

  /** `w` on `way` as it will be `LOOK_BEFORE_M` before the last turn, or as it is, if it is nearer. */
  function beforeLastTurn(w: Walker, way: readonly Waypoint[]) {
    let next = way.length - 2;
    let back = LOOK_BEFORE_M;
    for (; next >= 0; next--) {
      const to = way[next] as Waypoint;
      const from = way[next - 1] ?? { x: w.lx, z: w.lz };
      const length = dist(from, to);
      if (length > back) {
        const [dx, dz] = [(to.x - from.x) / length, (to.z - from.z) / length];
        const off = { x: dz * lane, z: -dx * lane };
        return { x: to.x - dx * back, z: to.z - dz * back, off, walked: LOOK_BEFORE_M, next };
      }
      back -= length;
    }
    return { x: w.lx, z: w.lz, off: { x: w.offX, z: w.offZ }, walked: w.progressed, next: 0 };
  }

  /**
   * Where the body will be on the last leg of `way`, the turn onto it included, walked in ticks of
   * `ms` as `step` walks it: a point every `LOOK_EVERY_M`.
   */
  function bodyOnLastLeg(w: Walker, way: readonly Waypoint[], ms: number) {
    const bodies: { x: number; z: number }[] = [];
    let { x, z, off, walked, next } = beforeLastTurn(w, way);
    while (next < way.length) {
      const toward = way[next] as Waypoint;
      const length = Math.hypot(toward.x - x, toward.z - z);
      const [dx, dz] = length > 0 ? [(toward.x - x) / length, (toward.z - z) / length] : [0, 0];
      for (let budget = (speed * ms) / 1000; budget > 0 && next < way.length; ) {
        const p = way[next] as Waypoint;
        const d = Math.hypot(p.x - x, p.z - z);
        const gone = Math.min(d, budget);
        if (d <= budget) {
          [x, z] = [p.x, p.z];
          next++;
        } else {
          x += ((p.x - x) / d) * budget;
          z += ((p.z - z) / d) * budget;
        }
        walked += gone;
        budget -= gone;
      }
      let left = 0;
      let from = { x, z };
      for (let i = next; i < way.length; i++) {
        left += dist(from, way[i] as Waypoint);
        from = way[i] as Waypoint;
      }
      const fade = Math.max(0, Math.min(1, Math.min(walked, left) / LANE_FADE_M));
      off = inLane(off.x, off.z, dx, dz, fade, ms);
      // It arrives at its place itself, out of the lane.
      if (next < way.length - 1 || next === way.length) continue;
      const body = { x: x + off.x, z: z + off.z };
      const last = bodies.at(-1);
      if (last === undefined || dist(last, body) >= LOOK_EVERY_M) bodies.push(body);
    }
    return bodies;
  }

  /**
   * May it walk `way`, which ends straight from the street to its workstation? Not through a
   * building or a prop, nor past a place where somebody may stand, rest or wait in line, nor past
   * anyone who stands there now: neither the way itself nor the body beside it in its lane.
   * Its own helpers stand there like anybody else.
   */
  function freeWayIn(w: Walker, way: readonly Waypoint[], slot: WorkstationSlot): boolean {
    const turn = way.at(-2) as Waypoint;
    const near = (to: { x: number; z: number }, at: { x: number; z: number }, slack = 0) =>
      dist(to, at) < spacing + slack - 1e-9;
    const taken = (at: { x: number; z: number }, slack = 0) => {
      if (offLimits(at.x, at.z) || spots.some((p) => near(p, at))) return true;
      if (layout.slots.some((s) => s !== slot && near(s, at))) return true;
      for (const o of walkers.values()) {
        const there = o === w ? undefined : standsAt(o);
        if (there && near(there, at, slack)) return true;
      }
      return false;
    };
    const length = dist(turn, slot);
    for (let left = length; left > -STOP_STEP_M; left -= STOP_STEP_M) {
      const share = Math.max(0, left) / length;
      const at = { x: slot.x + (turn.x - slot.x) * share, z: slot.z + (turn.z - slot.z) * share };
      if (taken(at)) return false;
    }
    return LOOK_MS.every(
      (ms) => !bodyOnLastLeg(w, way, ms).some((body) => taken(body, LOOK_SLACK_M)),
    );
  }

  /**
   * Where the walk to a workstation would pass it and come back from its access node, it turns in
   * from the street abreast of it instead, if the way in from there is free (M11.43). `step` looks
   * again where it turns: whoever is planned around may only have come to stand there since.
   */
  function turnIn(w: Walker, path: Waypoint[], slot: WorkstationSlot) {
    if (!(speed > 0)) return;
    const [door, to] = [path.at(-2), path.at(-1)];
    if (door?.node !== slot.anchorId || door.free || to?.node !== slot.nodeId) return;
    const from = path.at(-3) ?? { x: w.lx, z: w.lz };
    const [dx, dz] = [door.x - from.x, door.z - from.z];
    const along = ((to.x - from.x) * dx + (to.z - from.z) * dz) / (dx * dx + dz * dz);
    if (!(along > 0 && along < 1 - 1e-6)) return;
    // Of the access node, so that one who turns back on the way in goes by there.
    const turn = {
      x: from.x + dx * along,
      z: from.z + dz * along,
      node: door.node,
      free: true,
      door,
    };
    if (freeWayIn(w, [...path.slice(0, -2), turn, to], slot)) path.splice(-2, 1, turn);
  }

  function plan(w: Walker) {
    w.noPath = false;
    w.progressed = 0;
    w.blockedMs = 0;
    const up = moveUp(w);
    if (up !== null) {
      w.path = up;
      return;
    }
    const t = targetOf(w);
    if (t === null) {
      // Stop where it stands: at the waypoint just reached, or the next one when mid-street,
      // unless another agent holds that plaza node; then right where it is.
      // Standing exactly on a plaza node another agent holds is never a place to stop: it carries
      // on to the first point nobody holds (or to the end of its path).
      const here = { x: w.lx, z: w.lz };
      const onHeld = plazaNodes.some((n) => dist(pos(n), here) < 1e-9 && heldByOther(w, n));
      if (onHeld) {
        const clear = w.path.findIndex(
          (p) => dist(p, here) > 1e-9 && (p.free || !heldByOther(w, p.node)),
        );
        if (clear >= 0) w.path = w.path.slice(0, clear + 1);
        return;
      }
      const next = w.path[0];
      const ahead = next && dist(next, here) > 1e-9;
      w.path = next && ahead && (next.free || !heldByOther(w, next.node)) ? [next] : [];
      return;
    }
    const best = cheapest(w, t.node);
    if (best === null) {
      w.path = [];
      w.noPath = true;
      return;
    }
    const path = [...w.wayOut, ...best.nodeIds.map(point)];
    if (t.approach) path.push(...t.approach);
    while (path.length > 0 && dist(path[0] as Waypoint, { x: w.lx, z: w.lz }) < 1e-9) {
      w.last = path.shift() as Waypoint;
    }
    if (w.goal.kind === "slot") turnIn(w, path, w.goal.slot);
    w.path = path;
  }

  // Plaza reservations: the one source of truth for who holds a plaza node. A node is held by the
  // agent heading to it or standing on it for any reason: a plaza break, the walk home of an agent
  // with no area, or an agent told to stay or stopped by a request on it. Claims follow
  // goals, so leaving, a new goal or departing releases them, and a helper with no body holds
  // none. Every chooser asks `heldByOther`, and `reconcile` gives a freed node to an agent that was
  // denied one.

  /** The plaza node `w` holds or is heading to, or null. */
  function plazaClaim(w: Walker): string | null {
    const node = boundFor(w);
    // Asked only of a claim: this runs for everyone at every point a walker might stop.
    return node === null || w.bodiless || bodiless(w) ? null : node;
  }

  /** Whether `o` has no body anywhere, as one of the crew layer's has none before it has drawn. */
  function bodiless(o: Walker): boolean {
    const drawn = options.drawnAt?.(o.view.id);
    if (drawn !== undefined) return drawn === null;
    return crew.has(o.view.id);
  }

  /** The plaza node `w`'s way or stop is at, body or none. */
  function boundFor(w: Walker): string | null {
    if (w.departing || w.view.gone) return null;
    const g = w.goal;
    // A request cancels the destination, so what counts then is where the walker stops.
    const node = !w.halted && (g.kind === "spot" || g.kind === "home") ? g.node : null;
    if (node !== null) return plazaNodes.includes(node) ? node : null;
    if (!w.halted && g.kind !== "stay" && g.kind !== "home") return null;
    // Told to stay: the plaza node it stops at, if it stops on one.
    const end = w.path[w.path.length - 1] ?? w.last;
    if (end.free || !plazaNodes.includes(end.node)) return null;
    if (w.path.length === 0 && dist(end, { x: w.lx, z: w.lz }) > 1e-9) return null;
    return end.node;
  }

  /** Another agent holds this plaza node or is heading to it. False for any other node. */
  function heldByOther(w: Walker, node: string): boolean {
    if (!plazaNodes.includes(node)) return false;
    for (const o of walkers.values()) {
      if (o !== w && plazaClaim(o) === node) return true;
    }
    return false;
  }

  /** Whether one waiting at `at` and anyone standing or bound for the plaza would hide each other. */
  function crowds(w: Walker, at: { x: number; z: number }): boolean {
    for (const o of walkers.values()) {
      if (o === w || o.view.gone) continue;
      const node = plazaClaim(o);
      const there = node !== null ? pos(node) : standsAt(o);
      if (there && covers.clash(at, there)) return true;
    }
    return false;
  }

  /** The plaza node an area-less agent walks back to: its own, held by nobody else. Null when none is free. */
  function homeNode(w: Walker): string | null {
    if (w.goal.kind === "home" && w.goal.node !== null && !heldByOther(w, w.goal.node)) {
      return w.goal.node;
    }
    let best: { node: string; crowded: boolean; total: number } | null = null;
    for (const node of plazaNodes) {
      if (heldByOther(w, node)) continue;
      const p = cheapest(w, node);
      if (p === null) continue;
      const crowded = crowds(w, pos(node));
      const gain = best ? Number(best.crowded) - Number(crowded) || best.total - p.total : 1;
      if (gain > 1e-9) best = { node, crowded, total: p.total };
    }
    return best?.node ?? null;
  }

  const atRest = (w: Walker) => w.path.length === 0;

  /**
   * Can `w` now take a plaza node it was denied? A plaza break that yielded, or an area-less agent
   * with no home, once a node it may take is free.
   */
  function deniedAndFree(w: Walker): boolean {
    if (w.departing || w.hold || w.halted) return false;
    const node = w.breakNode;
    if (
      node !== null &&
      plazaNodes.includes(node) &&
      w.goal.kind !== "spot" &&
      (w.area === null || w.goal.kind === "slot") &&
      !heldByOther(w, node)
    ) {
      return true;
    }
    return (
      w.area === null && w.goal.kind === "home" && w.goal.node === null && homeNode(w) !== null
    );
  }

  /** After claims change: agents denied a plaza node take the ones that freed, in agent order. */
  function reconcile() {
    for (let pass = 0; pass <= walkers.size; pass++) {
      let changed = false;
      for (const w of walkers.values()) {
        if (!deniedAndFree(w)) continue;
        retarget(w);
        changed = true;
      }
      if (!changed) return;
    }
  }

  // Stopping for a request.

  /** A helper the crew layer draws: by its parent, and for as long as it works once that has left. */
  function byCrew(o: Walker): boolean {
    if (o.parentId === undefined) return false;
    return (
      crew.has(o.view.id) || walkers.has(o.parentId) || options.drawnAt?.(o.view.id) !== undefined
    );
  }

  /**
   * Where `o` stands as drawn: a helper where the crew layer has it, anyone else where it has
   * come to rest. Undefined while it walks, once gone, and for a helper drawn nowhere.
   */
  function standsAt(o: Walker): { readonly x: number; readonly z: number } | undefined {
    if (o.view.gone) return undefined;
    if (byCrew(o)) return options.drawnAt?.(o.view.id) ?? undefined;
    return o.path.length === 0 ? o.view : undefined;
  }

  /**
   * Where `o` has a say in the place `w` stops at. Its own helpers have none unless they ask:
   * they are planned around it, and step out of the way of its request.
   */
  function counts(o: Walker, w: Walker): { readonly x: number; readonly z: number } | undefined {
    // A parent chain is short; the bound only ends one that loops.
    let up = o.hold ? undefined : o.parentId;
    for (let n = 0; up !== undefined && n < walkers.size; n++) {
      if (up === w.view.id) return undefined;
      up = walkers.get(up)?.parentId;
    }
    return standsAt(o);
  }

  /** May `w` stand at this point of its street? Its lane offset moves the body with it. */
  function clearToStand(w: Walker, x: number, z: number): boolean {
    const body = { x: x + w.offX, z: z + w.offZ };
    for (const o of walkers.values()) {
      const there = o === w ? undefined : counts(o, w);
      if (there && dist(there, body) < spacing) return false;
    }
    return plazaNodes.every((n) => !heldByOther(w, n) || dist(pos(n), { x, z }) >= spacing);
  }

  /** Would its raised hand or its body lie over someone standing, or theirs over it, on screen? */
  function inTheWay(w: Walker, x: number, z: number): boolean {
    const body = { x: x + w.offX, z: z + w.offZ };
    for (const o of walkers.values()) {
      const there = o === w ? undefined : counts(o, w);
      if (there && covers(body, there, o.hold)) return true;
    }
    return false;
  }

  /** What those standing would hide of it on screen, as drawn. */
  function hiddenAt(w: Walker, x: number, z: number): { head: boolean; area: number } {
    const body = { x: x + w.offX, z: z + w.offZ };
    let head = false;
    let area = 0;
    for (const o of walkers.values()) {
      const there = o === w ? undefined : counts(o, w);
      if (!there) continue;
      const by = covers.hides(body, there, o.hold);
      head ||= by.head;
      area += by.area;
    }
    return { head, area };
  }

  /** Would it lie over a workstation place, free or taken, or one standing there over it? */
  function onPlace(w: Walker, x: number, z: number): boolean {
    const body = { x: x + w.offX, z: z + w.offZ };
    const own = w.goal.kind === "slot" ? w.goal.slot.id : null;
    return layout.slots.some((s) => s.id !== own && covers(body, s, true));
  }

  const offLimits = (x: number, z: number) =>
    layout.areas.some(
      ({ footprint: f }) => Math.abs(x - f.cx) < f.halfX && Math.abs(z - f.cz) < f.halfZ,
    ) ||
    layout.breakSites.some(({ props }) =>
      props.some((p) => Math.abs(x - p.x) < p.halfX && Math.abs(z - p.z) < p.halfZ),
    );

  /** Requests never cover each other: whether `w` here meets another asker, or where one will stop. */
  function meetsAsker(w: Walker, x: number, z: number): boolean {
    const body = { x: x + w.offX, z: z + w.offZ };
    for (const o of walkers.values()) {
      if (o === w || o.view.gone || !o.hold) continue;
      // One that walks to its stop is judged by where that is.
      const end = o.path.at(-1);
      const there = standsAt(o) ?? (end && { x: end.x + o.offX, z: end.z + o.offZ });
      if (there && covers.clash(body, there)) return true;
    }
    return false;
  }

  /**
   * The nearest point ahead on the street it walks, its end included, where it can stand and
   * covers nobody and no workstation place on screen; failing that, such a point a short step
   * behind it or beside it. Failing both it covers a place rather than somebody, ahead rather
   * than aside. With somebody over every one of these, it takes one that shows its head and
   * raised hand, then the one least hidden; with nowhere to stand at all, it stays where it is.
   */
  function safeStop(w: Walker, next: Waypoint): Waypoint {
    const here = { x: w.lx, z: w.lz };
    const length = dist(here, next);
    const dx = (next.x - w.lx) / length;
    const dz = (next.z - w.lz) / length;
    // Between the two ends of its street, or on a waiting line's way in from its anchor.
    const ends = next.free
      ? { node: next.node, via: w.last.node }
      : { node: w.last.node, via: next.node };
    const at = (x: number, z: number): Waypoint => ({ x, z, free: true, ...ends });
    let crowded: { stop: Waypoint; asker: boolean; head: boolean; area: number } | undefined;
    let onAPlace: Waypoint | undefined;
    const good = (stop: Waypoint) => {
      if (!clearToStand(w, stop.x, stop.z)) return false;
      const asker = meetsAsker(w, stop.x, stop.z);
      const { head, area } = hiddenAt(w, stop.x, stop.z);
      if (asker || area > 0 || inTheWay(w, stop.x, stop.z)) {
        const gain = crowded
          ? Number(crowded.asker) - Number(asker) ||
            Number(crowded.head) - Number(head) ||
            crowded.area - area
          : 1;
        if (gain > 0) crowded = { stop, asker, head, area };
        return false;
      }
      if (!onPlace(w, stop.x, stop.z)) return true;
      onAPlace ??= stop;
      return false;
    };
    for (let i = 0; i * STOP_STEP_M < length + STOP_STEP_M; i++) {
      const along = Math.min(length, i * STOP_STEP_M);
      const stop = along === length ? next : at(w.lx + dx * along, w.lz + dz * along);
      if (good(stop)) return stop;
    }
    const back = dist(here, w.last);
    for (let out = STOP_STEP_M; out <= STOP_ASIDE_M; out += STOP_STEP_M) {
      const places = [at(w.lx - dz * out, w.lz + dx * out), at(w.lx + dz * out, w.lz - dx * out)];
      if (out <= back) {
        places.unshift(
          at(w.lx + ((w.last.x - w.lx) / back) * out, w.lz + ((w.last.z - w.lz) / back) * out),
        );
      }
      for (const stop of places) {
        if (!offLimits(stop.x + w.offX, stop.z + w.offZ) && good(stop)) return stop;
      }
    }
    return onAPlace ?? crowded?.stop ?? at(w.lx, w.lz);
  }

  /** Would its head or raised hand be behind somebody here? */
  function headHidden(w: Walker, x: number, z: number): boolean {
    const body = { x: x + w.offX, z: z + w.offZ };
    for (const o of walkers.values()) {
      const there = o === w ? undefined : counts(o, w);
      if (there && covers.inFront(body, there) && covers.hides(body, there, o.hold).head) {
        return true;
      }
    }
    return false;
  }

  /**
   * Standing where it should not: it asks, and covers another who asks or has its head behind
   * somebody; or it only waits on the plaza, in the way of one who asks. The crew layer draws a
   * helper, so where the navigator has one says nothing.
   */
  function needsRoom(w: Walker): boolean {
    if (w.path.length > 0 || w.departing || w.view.gone) return false;
    if (byCrew(w)) return false;
    if (w.hold) return meetsAsker(w, w.lx, w.lz) || headHidden(w, w.lx, w.lz);
    return w.area === null && w.breakNode === null && meetsAsker(w, w.lx, w.lz);
  }

  /** Can it walk straight from where it stands to `to` without meeting a building or a prop? */
  function openWay(w: Walker, x: number, z: number): boolean {
    const [dx, dz] = [x - w.lx, z - w.lz];
    const steps = Math.ceil(Math.hypot(dx, dz) / STOP_STEP_M);
    for (let i = 1; i <= steps; i++) {
      if (offLimits(w.lx + w.offX + (dx * i) / steps, w.lz + w.offZ + (dz * i) / steps)) {
        return false;
      }
    }
    return true;
  }

  /** How much of the straight walk to `to` it would spend over or under one who asks, in points. */
  function crossing(w: Walker, to: { x: number; z: number }): number {
    const [dx, dz] = [to.x - w.lx, to.z - w.lz];
    const steps = Math.ceil(Math.hypot(dx, dz) / STOP_STEP_M);
    let points = 0;
    for (let i = 1; i <= steps; i++) {
      if (meetsAsker(w, w.lx + (dx * i) / steps, w.lz + (dz * i) / steps)) points++;
    }
    return points;
  }

  /**
   * Across the open plaza to a point that shows it and everyone who asks: the one whose walk
   * passes them least, as it may be asked on the way, then the nearest. It stays where there is
   * none.
   */
  function stepToNode(w: Walker) {
    let best: { node: string; crossed: number; total: number } | undefined;
    for (const node of plazaNodes) {
      const { x, z } = pos(node);
      if (heldByOther(w, node) || meetsAsker(w, x, z) || inTheWay(w, x, z)) continue;
      if (w.hold && headHidden(w, x, z)) continue;
      if (!openWay(w, x, z)) continue;
      const crossed = crossing(w, { x, z });
      const total = dist({ x: w.lx, z: w.lz }, { x, z });
      const gain = best ? best.crossed - crossed || best.total - total : 1;
      if (gain > 1e-9) best = { node, crossed, total };
    }
    if (!best) return;
    w.goal = { kind: "spot", node: best.node };
    w.path = [point(best.node)];
    w.still = true;
  }

  /**
   * To the nearest point where it is seen whole and nobody who asks is covered. With none, to the
   * one that shows its head, then the least hidden, if that is better than staying. It keeps its
   * desk or its place in line, and goes back once it is answered.
   */
  function stepClear(w: Walker) {
    if (w.area === null) {
      stepToNode(w);
      return;
    }
    let found: { x: number; z: number } | undefined;
    // Where it stands counts only while it covers no other asker, nor is covered.
    let best: { at?: { x: number; z: number }; head: boolean; area: number } | undefined =
      meetsAsker(w, w.lx, w.lz) ? undefined : hiddenAt(w, w.lx, w.lz);
    for (let ring = 1; !found && ring * CLEAR_STEP_M <= CLEAR_REACH_M; ring++) {
      for (let way = 0; way < CLEAR_WAYS; way++) {
        const angle = (way / CLEAR_WAYS) * 2 * Math.PI;
        const x = w.lx + Math.sin(angle) * ring * CLEAR_STEP_M;
        const z = w.lz + Math.cos(angle) * ring * CLEAR_STEP_M;
        const body = { x: x + w.offX, z: z + w.offZ };
        if (!covers.onGround(body) || !openWay(w, x, z)) continue;
        if (!clearToStand(w, x, z) || meetsAsker(w, x, z)) continue;
        const { head, area } = hiddenAt(w, x, z);
        if (area === 0 && !inTheWay(w, x, z)) {
          if (!found || !onPlace(w, x, z)) found = { x, z };
        } else if (!best || Number(best.head) - Number(head) > 0) {
          best = { at: { x, z }, head, area };
        } else if (head === best.head && area < best.area) {
          best = { at: { x, z }, head, area };
        }
      }
    }
    const to = found ?? best?.at;
    if (!to) return;
    w.aside ??= { ...w.last, x: w.lx, z: w.lz };
    w.path = [{ ...w.last, ...to, free: true }];
    w.still = true;
  }

  /** Whether a helper has come to rest since the last look: the crew layer walks it, not `step`. */
  function helperArrived(w: Walker): boolean {
    const at = byCrew(w) ? (options.drawnAt?.(w.view.id) ?? undefined) : undefined;
    const was = w.drawn;
    const moving = at !== undefined && (was === null || dist(was, at) > 1e-3);
    w.drawn = at === undefined ? null : { x: at.x, z: at.z, moving };
    return was?.moving === true && !moving;
  }

  /**
   * Whether a helper has just lost its body, and with it its plaza point. One whose body comes
   * back has that point again only once nobody else holds it, and counts as without till then.
   */
  function lostBody(w: Walker): boolean {
    const was = w.bodiless;
    const none = bodiless(w);
    const node = was && !none ? boundFor(w) : null;
    w.bodiless = none || (node !== null && heldByOther(w, node));
    return w.bodiless && !was;
  }

  /** Looks who has a body now, before anything else is decided. True if one was lost. */
  function lookAtBodies(): boolean {
    let freed = false;
    for (const w of walkers.values()) if (lostBody(w)) freed = true;
    return freed;
  }

  /** Steps those who need it to where they are seen, or out of the way of one who asks. */
  function makeRoom(atOnce: (w: Walker) => boolean) {
    let moved = false;
    // Newest first: of two, the one that came later moves.
    for (const w of [...walkers.values()].reverse()) {
      if (!needsRoom(w)) continue;
      stepClear(w);
      if (w.path.length === 0) continue;
      moved = true;
      if (atOnce(w)) snap(w);
    }
    // The plaza point it leaves may be the one another was denied.
    if (!moved) return;
    reconcile();
    for (const w of walkers.values()) if (atOnce(w)) snap(w);
  }

  /** Cancels the trip: only the step to a safe place is still walked. */
  function halt(w: Walker) {
    w.halted = true;
    w.pending = null;
    w.turnMs = 0;
    const next = w.path[0];
    w.cut = null;
    if (next === undefined) return;
    const area =
      w.goal.kind === "slot" ? w.goal.slot.areaId : w.goal.kind === "queue" ? w.goal.area : null;
    if (area !== null) w.cut = { area, guessed: w.guessed };
    const stop = safeStop(w, next);
    w.backing = (stop.x - w.lx) * (next.x - w.lx) + (stop.z - w.lz) * (next.z - w.lz) < -1e-9;
    if (dist({ x: w.lx, z: w.lz }, stop) > 1e-9) {
      w.path = [stop];
      // The walk cycle has no side step, so a way beside it is walked like a street corner. A turn
      // on the spot would show it facing the viewer first.
      w.still = false;
      return;
    }
    // It stops in its tracks, and in its lane. On a node it keeps the node, and so its claim.
    if (dist({ x: w.lx, z: w.lz }, w.last) > 1e-9) w.last = stop;
    w.path = [];
  }

  /** Takes up what `w` is to do now. One that stepped aside goes back by where it stood. */
  function retarget(w: Walker) {
    const back = w.hold ? null : w.aside;
    if (back === null) {
      takeUp(w);
      return;
    }
    w.aside = null;
    const { lx, lz, last } = w;
    // The way on is planned from the place it left, as though it were still there.
    w.lx = back.x;
    w.lz = back.z;
    w.last = back;
    w.path = [];
    takeUp(w);
    w.lx = lx;
    w.lz = lz;
    w.last = last;
    // Somebody may have taken that place meanwhile: then it goes straight on, where it can.
    const [next] = w.path;
    const past =
      next !== undefined && !clearToStand(w, back.x, back.z) && openWay(w, next.x, next.z);
    if (!past) w.path = [back, ...w.path];
    w.still = true;
  }

  function takeUp(w: Walker) {
    if (w.departing) {
      leaveQueue(w);
      releaseSlot(w);
      w.goal = { kind: "exit", node: w.exitNode };
      plan(w);
      return;
    }
    if (w.hold) {
      // A slot handed over meanwhile is only recorded.
      if (!w.halted) halt(w);
      return;
    }
    const area = w.area;
    if (area === null) {
      // No workstation to hold: a break goes straight to its spot, and the walk back is to the plaza.
      if (w.breakNode !== null && !heldByOther(w, w.breakNode)) {
        w.goal = { kind: "spot", node: w.breakNode };
      } else if (w.goal.kind === "spot" || w.goal.kind === "home") {
        // Its own free plaza node; with none free it stays where it is until one frees.
        w.goal = { kind: "home", node: homeNode(w) };
      } else {
        w.goal = { kind: "stay" };
      }
      plan(w);
      return;
    }
    const slotId = w.view.slotId;
    const slot = slotId === null ? undefined : layout.slots.find((s) => s.id === slotId);
    if (slot && slot.areaId === area) {
      w.goal = { kind: "slot", slot };
    } else if (w.view.queued && w.goal.kind === "queue" && w.goal.area === area) {
      // Still in line for the same area.
    } else {
      leaveQueue(w);
      releaseSlot(w);
      claimArea(w, area);
    }
    // On break with the workstation reserved: the break spot is where it goes instead.
    // A plaza node held as another agent's safe point is not shared: the break agent yields.
    if (w.breakNode !== null && w.goal.kind === "slot") {
      const node = w.breakNode;
      if (!heldByOther(w, node)) {
        w.goal = { kind: "spot", node };
      }
    }
    plan(w);
  }

  // Spawning.

  function spawnPoint(w: Walker, parentId: string | undefined, asks: boolean): Waypoint {
    const taken = (at: { x: number; z: number }) => {
      for (const o of walkers.values()) {
        if (o !== w && !o.view.gone && !bodiless(o) && dist(o.view, at) < spacing * 1.5)
          return true;
      }
      return false;
    };
    const parent = parentId === undefined ? undefined : walkers.get(parentId);
    const parentSlot = parent?.view.slotId;
    if (parentSlot != null) {
      const s = layout.slots.find((x) => x.id === parentSlot);
      if (s) {
        const anchor = point(s.anchorId);
        // With nowhere to walk, siblings would stay stacked on the anchor: stand beside it instead.
        if (targetOf(w) !== null || !taken(anchor)) return anchor;
        for (let k = 0; k < SPAWN_RING; k++) {
          const a = (k / SPAWN_RING) * 2 * Math.PI;
          const at = {
            x: anchor.x + Math.cos(a) * spacing * 2,
            z: anchor.z + Math.sin(a) * spacing * 2,
          };
          if (!taken(at)) return { ...at, node: s.anchorId, free: true };
        }
        return anchor;
      }
    }
    // The plaza point nearest its destination that nobody is standing on.
    const t = targetOf(w);
    const ranked = plazaNodes
      .map((node, i) => ({
        node,
        i,
        cost: t === null ? i : (findPath(layout, node, t.node)?.length ?? Number.POSITIVE_INFINITY),
      }))
      .sort((a, b) => a.cost - b.cost || a.i - b.i);
    const open = ranked.filter((r) => !heldByOther(w, r.node) && !taken(pos(r.node)));
    // With nowhere to go it waits here and may ask from here; one that asks already stays here.
    const clear = t === null || asks ? open.find((r) => !crowds(w, pos(r.node))) : undefined;
    const free = clear ?? open[0];
    if (free) return point(free.node);
    // Every plaza point is taken: a free spot on a ring inside the plaza, joined to its center.
    const c = pos(layout.plazaNodeId);
    for (let k = 0; k < SPAWN_RING; k++) {
      const a = ((k + 0.5) / SPAWN_RING) * 2 * Math.PI;
      const at = { x: c.x + Math.cos(a) * SPAWN_RADIUS, z: c.z + Math.sin(a) * SPAWN_RADIUS };
      if (!taken(at)) return { ...at, node: layout.plazaNodeId, free: true };
    }
    return point(layout.plazaNodeId);
  }

  function create(intent: NavIntent): Walker {
    const start = point(layout.plazaNodeId);
    const w: Walker = {
      view: {
        id: intent.id,
        x: start.x,
        z: start.z,
        heading: 0,
        state: "idle",
        onTheWay: false,
        facesWay: false,
        slotId: null,
        queued: false,
        gone: false,
        returnProgress: null,
        toward: null,
        stoppedToward: null,
        guessed: false,
      },
      returnTotal: 0,
      lx: start.x,
      lz: start.z,
      offX: 0,
      offZ: 0,
      path: [],
      wayOut: [],
      last: start,
      progressed: 0,
      goal: { kind: "stay" },
      area: intent.area ?? intent.initialArea ?? null,
      hold: false,
      halted: false,
      bodiless: false,
      drawn: null,
      backing: false,
      aside: null,
      pending: null,
      cut: null,
      still: true,
      turnMs: 0,
      guessed: false,
      parentId: intent.parentId,
      breakNode: null,
      rest: intent.rest ?? "working",
      departing: false,
      firstTrip: true,
      noPath: false,
      blockedMs: 0,
      exitNode: layout.plazaNodeId,
    };
    walkers.set(intent.id, w);
    listCache = null;
    return w;
  }

  /** The graph node of a break destination, or null when the layout has no such place. */
  function breakNodeOf(dest: BreakDestination | undefined): string | null {
    if (dest === undefined) return null;
    if (dest.kind === "plaza") return plazaNodes[dest.index] ?? null;
    return nodeById(layout, dest.nodeId) ? dest.nodeId : null;
  }

  function moveTo(w: Walker, at: Waypoint) {
    w.lx = at.x;
    w.lz = at.z;
    w.last = at;
    w.wayOut = at.free ? w.wayOut.filter((p) => p !== at) : [];
    w.view.x = w.lx + w.offX;
    w.view.z = w.lz + w.offZ;
  }

  function snap(w: Walker) {
    // Waiting for its destination to last: it stands where it is.
    if (w.pending !== null) return;
    const end = w.path[w.path.length - 1];
    if (end !== undefined) {
      moveTo(w, end);
      arrived = true;
    }
    w.path = [];
    w.turnMs = 0;
    // One stopped by a request keeps its place in the lane, and its way out of a line.
    if (!w.halted) {
      w.wayOut = [];
      w.offX = 0;
      w.offZ = 0;
    }
    settle(w);
  }

  // Stepping.

  function settle(w: Walker) {
    if (w.path.length > 0) return;
    w.firstTrip = false;
    w.still = true;
    if (w.departing) w.view.gone = true;
    // Only at the workstation itself: a walk stopped by a request does not turn to it.
    if (w.goal.kind === "slot" && dist({ x: w.lx, z: w.lz }, w.goal.slot) < 1e-6) {
      w.view.heading = w.goal.slot.facing;
    }
  }

  function remaining(w: Walker): number {
    let total = 0;
    let from = { x: w.lx, z: w.lz };
    for (const p of w.path) {
      total += dist(from, p);
      from = p;
    }
    return total;
  }

  /** Unit direction toward the next waypoint, or null when standing still. */
  function heading(w: Walker): [number, number] | null {
    const next = w.path[0];
    if (next === undefined) return null;
    const len = Math.hypot(next.x - w.lx, next.z - w.lz);
    return len > 0 ? [(next.x - w.lx) / len, (next.z - w.lz) / len] : null;
  }

  /** Is `other` in the corridor just ahead of `from`, walking along (dx, dz)? */
  function inFront(from: Walker, dx: number, dz: number, other: Walker): boolean {
    const ox = other.view.x - from.view.x;
    const oz = other.view.z - from.view.z;
    const along = ox * dx + oz * dz;
    if (along <= 0.01 || along >= spacing) return false;
    return Math.abs(ox * dz - oz * dx) < spacing * 0.7;
  }

  /**
   * Local spacing. A walker waits for anyone in the corridor just ahead. When two walkers block
   * each other, the one with the smaller id has the right of way (unless they are already very
   * close) and the other backs off along its street to make room.
   */
  function blocked(w: Walker, dx: number, dz: number): "clear" | "wait" | "back" {
    let result: "clear" | "wait" | "back" = "clear";
    for (const o of walkers.values()) {
      if (o === w || o.view.gone || !inFront(w, dx, dz, o)) continue;
      const od = heading(o);
      const mutual = od !== null && inFront(o, od[0], od[1], w);
      if (!mutual) return "wait";
      if (w.view.id > o.view.id) result = "back";
      else if (dist(w.view, o.view) < HARD_RADIUS && result === "clear") result = "wait";
    }
    return result;
  }

  /** Steps back toward the last waypoint (never past it), staying on the planned street. */
  function backOff(w: Walker, meters: number) {
    const d = Math.hypot(w.last.x - w.lx, w.last.z - w.lz);
    if (d < 1e-9) return;
    const m = Math.min(d, meters);
    w.lx += ((w.last.x - w.lx) / d) * m;
    w.lz += ((w.last.z - w.lz) / d) * m;
    w.progressed = Math.max(0, w.progressed - m);
    w.view.x = w.lx + w.offX;
    w.view.z = w.lz + w.offZ;
  }

  function step(w: Walker, ms: number) {
    if (w.path.length === 0 || w.pending !== null) return;
    const dir = heading(w);
    const dx = dir?.[0] ?? 0;
    const dz = dir?.[1] ?? 0;
    const to = dir === null ? w.view.heading : Math.atan2(dx, dz);
    if (w.still) {
      w.still = false;
      w.turnMs = turnMs(turnBetween(w.view.heading, to));
      // At a workstation it is drawn front to the viewer, from where the turn can be longer.
      const desk = layout.slots.find((s) => dist(s, { x: w.lx, z: w.lz }) < 1e-6);
      if (desk) w.turnMs = Math.max(w.turnMs, turnMs(turnBetween(desk.turned, to)));
    }
    if (!(w.halted && w.backing)) w.view.heading = to;
    if (w.turnMs > 0) {
      w.turnMs -= ms;
      return;
    }
    // The last step to a safe place is not held up by others: the place itself is clear.
    const block = dir === null || w.hold ? "clear" : blocked(w, dx, dz);
    if (block !== "clear") {
      w.blockedMs += ms;
      if (w.blockedMs < yieldMs) {
        if (block === "back") backOff(w, (speed * ms) / 2000);
        return;
      }
    } else {
      w.blockedMs = 0;
    }
    let budget = (speed * ms) / 1000;
    while (budget > 0 && w.path.length > 0) {
      const p = w.path[0] as Waypoint;
      const d = Math.hypot(p.x - w.lx, p.z - w.lz);
      if (d <= budget) {
        const slot = p.door && w.path[1] && w.goal.kind === "slot" ? w.goal.slot : null;
        if (p.door && slot && !freeWayIn(w, w.path, slot)) {
          w.path[0] = p.door;
          continue;
        }
        moveTo(w, p);
        w.path.shift();
        budget -= d;
        w.progressed += d;
      } else {
        w.lx += ((p.x - w.lx) / d) * budget;
        w.lz += ((p.z - w.lz) / d) * budget;
        w.progressed += budget;
        budget = 0;
      }
    }
    // Lane offset: to the walker's right, eased in and out near both ends of the walk.
    const fade = Math.max(0, Math.min(1, Math.min(w.progressed, remaining(w)) / LANE_FADE_M));
    // Stopping for a request, it stays on its side of the street.
    if (!w.halted) {
      const off = inLane(w.offX, w.offZ, dx, dz, fade, ms);
      w.offX = off.x;
      w.offZ = off.z;
    }
    if (w.path.length === 0) {
      if (!w.halted) {
        w.offX = 0;
        w.offZ = 0;
      }
      settle(w);
      arrived = true;
    }
    w.view.x = w.lx + w.offX;
    w.view.z = w.lz + w.offZ;
  }

  function present(w: Walker) {
    const v = w.view;
    v.x = w.lx + w.offX;
    v.z = w.lz + w.offZ;
    // Waiting for a new destination to last, it stands, though the walk it paused is still there.
    const moving = w.path.length > 0 && w.pending === null;
    v.onTheWay = moving && !w.departing && !w.hold;
    v.facesWay = w.path.length > 0;
    if (w.returnTotal > 0 && w.path.length > 0 && !w.departing) {
      v.returnProgress = Math.min(1, Math.max(0, 1 - remaining(w) / w.returnTotal));
    } else {
      w.returnTotal = 0;
      v.returnProgress = null;
    }
    if (w.departing) v.state = "departing";
    else if (moving) v.state = w.firstTrip ? "arriving" : "walking";
    else if (w.noPath || w.hold) v.state = "stuck";
    else if (v.queued) v.state = "waiting";
    else v.state = w.rest;
    const goal = underWay(w) ? w.goal : null;
    v.toward = goal?.kind === "slot" ? goal.slot.areaId : goal?.kind === "queue" ? goal.area : null;
    const cut = w.hold && !w.departing ? w.cut : null;
    v.stoppedToward = cut?.area ?? null;
    v.guessed = cut !== null ? cut.guessed : v.toward !== null && w.guessed;
  }

  /** A walk with a destination to show: not cancelled, not leaving, and not about to change. */
  function underWay(w: Walker): boolean {
    return w.path.length > 0 && !w.departing && !w.hold && !w.halted && w.pending === null;
  }

  /** Takes up a new destination. */
  function apply(w: Walker, area: AreaId | null, breakNode: string | null, guessed: boolean) {
    // Leaving the bar on foot starts the wobbly walk back; any other change ends it.
    const atBar =
      w.breakNode !== null && barNodes.has(w.breakNode) && breakNode === null && atRest(w);
    w.returnTotal = 0;
    w.breakNode = breakNode;
    w.area = area;
    w.pending = null;
    w.halted = false;
    w.cut = null;
    w.guessed = guessed;
    retarget(w);
    if (atBar) w.returnTotal = remaining(w);
  }

  /** Takes up the destinations that have lasted. */
  function confirm(nowMs: number) {
    let changed = false;
    for (const w of walkers.values()) {
      const p = w.pending;
      if (p === null) continue;
      p.since ??= nowMs;
      if (nowMs - p.since < confirmMs) continue;
      apply(w, p.area, p.breakNode, p.guessed);
      changed = true;
    }
    if (changed) reconcile();
  }

  /** Walks everyone on by `ms`, in short steps. */
  function walk(ms: number) {
    for (let left = ms; left > 0; left -= STEP_MS) {
      for (const w of walkers.values()) step(w, Math.min(STEP_MS, left));
    }
    for (const w of walkers.values()) settle(w);
  }

  /** Walks everyone on to `nowMs`, `ms` later, and takes up what has lasted by then. */
  function advance(ms: number, nowMs: number) {
    if (reducedMotion) {
      confirm(nowMs);
      for (const w of walkers.values()) snap(w);
    } else {
      walk(ms);
      confirm(nowMs);
    }
  }

  /** Somebody finished a walk since the last look for room. */
  let arrived = false;

  /** The break spot an area change cancelled, per agent, ignored until the intent changes it. */
  const cancelledSpot = new Map<string, string>();

  return {
    sync(intents, syncOptions = {}) {
      crew = syncOptions.crew ?? crew;
      // A point freed is given out below, once it is known who is new and who has left.
      lookAtBodies();
      // The walk up to this moment first, so that what is new takes effect where each one is now.
      // A long gap is a hidden page, which `tick` or the rebuild takes up.
      const { nowMs, place } = syncOptions;
      const ms = nowMs === undefined || lastTick === undefined ? 0 : nowMs - lastTick;
      if (nowMs !== undefined && ms > 0 && ms < REBUILD_AFTER_MS && place !== true) {
        advance(ms, nowMs);
        lastTick = nowMs;
      }
      const seen = new Set<string>();
      const fresh: Walker[] = [];
      for (const intent of intents) {
        seen.add(intent.id);
        let w = walkers.get(intent.id);
        const isNew = w === undefined;
        if (w === undefined) w = create(intent);
        const hold = intent.hold === true;
        const area = intent.area ?? w.pending?.area ?? w.area;
        // Of the destination this sync names, which is not the current one while it is pending.
        const guessed =
          intent.area === null ? (w.pending?.guessed ?? w.guessed) : intent.guessed === true;
        const revived = w.departing;
        w.rest = intent.rest ?? "working";
        w.parentId = intent.parentId;
        // New work somewhere else ends the break.
        const spotKey =
          intent.breakSpot === undefined
            ? undefined
            : intent.breakSpot.kind === "plaza"
              ? `plaza:${intent.breakSpot.index}`
              : `site:${intent.breakSpot.nodeId}`;
        if (spotKey === undefined || cancelledSpot.get(intent.id) !== spotKey) {
          cancelledSpot.delete(intent.id);
        }
        if (spotKey !== undefined && area !== w.area) cancelledSpot.set(intent.id, spotKey);
        const spot = cancelledSpot.has(intent.id) ? undefined : intent.breakSpot;
        const breakNode = area === w.area ? breakNodeOf(spot) : null;
        if (!isNew && !revived && !hold) {
          const changed = area !== w.area || breakNode !== w.breakNode;
          // A change back before it lasted is no change. A cancelled trip is always taken up anew.
          if (!changed && !w.halted) {
            w.pending = null;
            w.guessed = guessed;
          } else if (confirmMs <= 0) {
            w.hold = false;
            apply(w, area, breakNode, guessed);
            continue;
          } else if (
            w.pending === null ||
            w.pending.area !== area ||
            w.pending.breakNode !== breakNode
          ) {
            w.pending = { area, breakNode, guessed, since: syncOptions.nowMs };
            w.still = true;
          } else w.pending.guessed = guessed;
          w.hold = false;
          continue;
        }
        if (!isNew && !revived && hold === w.hold && area === w.area && breakNode === w.breakNode) {
          w.guessed = guessed;
          continue;
        }
        w.returnTotal = 0;
        w.breakNode = breakNode;
        w.hold = hold;
        w.area = area;
        w.pending = null;
        if (revived) {
          w.departing = false;
          w.halted = false;
          w.view.gone = false;
        }
        if (isNew) {
          // So that a first frame drawn before the first `tick` counts as a body come back.
          w.bodiless = bodiless(w);
          w.guessed = guessed;
          w.hold = false;
          retarget(w);
          const spawn = spawnPoint(w, intent.parentId, hold);
          w.exitNode = spawn.node;
          moveTo(w, spawn);
          // Route from the spawn point onto the streets, not along the path planned from the plaza.
          w.path = [];
          plan(w);
          // It appears facing its way, so it needs no turn.
          const way = heading(w);
          if (way !== null) {
            w.view.heading = Math.atan2(way[0], way[1]);
            w.still = false;
          }
          // Placed: a held agent was already at its workstation or in line, and stops there.
          if (hold && syncOptions.place === true) snap(w);
          w.hold = hold;
          if (hold) retarget(w);
          // It never set out, so no walk of its own was interrupted.
          w.cut = null;
          fresh.push(w);
        } else {
          retarget(w);
          // Before the next one is taken up, so that of two the later one moves.
          if (w.hold && needsRoom(w)) stepClear(w);
          // Only now: a request that stops the walk under way reads that walk's own certainty.
          w.guessed = guessed;
        }
      }
      for (const w of walkers.values()) {
        if (seen.has(w.view.id) || w.departing) continue;
        w.departing = true;
        w.hold = false;
        w.halted = false;
        w.pending = null;
        retarget(w);
      }
      reconcile();
      if (syncOptions.place === true) {
        for (const w of fresh) snap(w);
      }
      makeRoom((w) => syncOptions.place === true && fresh.includes(w));
      for (const w of walkers.values()) present(w);
    },

    tick(nowMs) {
      const dt = lastTick === undefined ? 0 : Math.max(0, nowMs - lastTick);
      lastTick = nowMs;
      const freed = lookAtBodies();
      advance(dt, nowMs);
      for (const w of walkers.values()) if (helperArrived(w)) arrived = true;
      if (freed) reconcile();
      // One who has just come to rest may stand over one who asks, and no new intent says so.
      if (arrived) {
        arrived = false;
        makeRoom(() => reducedMotion);
      }
      for (const w of walkers.values()) present(w);
    },

    get: (id) => walkers.get(id)?.view,

    lines: () => [...queues],

    route(id) {
      const w = walkers.get(id);
      return w !== undefined && underWay(w) ? w.path : null;
    },

    list() {
      if (listCache === null) listCache = [...walkers.values()].map((w) => w.view);
      return listCache;
    },

    prune() {
      for (const [id, w] of walkers) {
        if (!w.view.gone) continue;
        walkers.delete(id);
        listCache = null;
      }
    },

    setReducedMotion(on) {
      reducedMotion = on;
    },
  };
}
