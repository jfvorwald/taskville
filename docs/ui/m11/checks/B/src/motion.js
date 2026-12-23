// Where everybody stands or walks at any millisecond. A pure function of the recorded stops, so a
// paused capture and a running page agree. Walking is presentation, never a recorded fact.
import { along, HOMES, pathLength, route, SLOTS, WALK_SPEED } from "./layout.js";

const RETURN_LIMIT_MS = 7000;

/**
 * `cast` items: { id, home, stops: [{ atMs, place }], halts: [{ from, to }], bornAt, parentId?,
 * leavesAt? }. A place is a work area, "break" or "home".
 */
export function choreograph(cast) {
  const seats = new Map(); // "place:index" -> agent id
  const mine = new Map(); // agent id -> seat key
  const legs = new Map(cast.map((a) => [a.id, []]));
  const byId = new Map(cast.map((a) => [a.id, a]));

  const take = (agent, place) => {
    const old = mine.get(agent.id);
    if (old !== undefined) seats.delete(old);
    const list = place === "home" ? HOMES[agent.home].slots : SLOTS[place];
    const room = place === "home" ? `home${agent.home}` : place;
    let i = 0;
    while (i < list.length - 1 && seats.has(`${room}:${i}`)) i += 1;
    seats.set(`${room}:${i}`, agent.id);
    mine.set(agent.id, `${room}:${i}`);
    return list[i];
  };

  const place = (id, atMs) => {
    const list = legs.get(id);
    let leg;
    for (const l of list) if (l.from <= atMs) leg = l;
    if (leg === undefined) return undefined;
    const gone = ((atMs - leg.from) / 1000) * WALK_SPEED;
    if (leg.stopsAt !== undefined || gone < leg.length) {
      const reach = Math.min(gone, leg.stopsAt ?? leg.length);
      const spot = along(leg.path, reach);
      return { ...spot, walking: gone < (leg.stopsAt ?? leg.length), leg, gone: reach };
    }
    return { x: leg.seat.x, z: leg.seat.z, turn: leg.seat.turn, walking: false, leg, gone };
  };

  const go = (agent, atMs, seat, to) => {
    const here = place(agent.id, atMs);
    const from = here === undefined ? [seat.x, seat.z] : [here.x, here.z];
    const path = here === undefined ? [from, from] : route(from, [seat.x, seat.z]);
    legs.get(agent.id).push({ from: atMs, path, length: pathLength(path), seat, to });
  };

  const beats = [];
  for (const agent of cast) {
    beats.push({ atMs: agent.bornAt, kind: "born", agent });
    for (const s of agent.stops) beats.push({ atMs: s.atMs, kind: "stop", agent, place: s.place });
    for (const h of agent.halts) {
      beats.push({ atMs: h.from, kind: "halt", agent });
      if (Number.isFinite(h.to)) beats.push({ atMs: h.to, kind: "resume", agent });
    }
    if (agent.leavesAt !== undefined) beats.push({ atMs: agent.leavesAt, kind: "leave", agent });
  }
  beats.sort((a, b) => a.atMs - b.atMs);

  const halted = new Set();
  const pending = new Map();
  for (const beat of beats) {
    const { agent, atMs } = beat;
    const here = place(agent.id, atMs);
    if (beat.kind === "born") {
      const parent = agent.parentId === undefined ? undefined : place(agent.parentId, atMs);
      const parentAt = byId
        .get(agent.parentId)
        ?.stops.filter((s) => s.atMs <= atMs)
        .at(-1)?.place;
      const where = agent.stops[0]?.atMs === atMs ? agent.stops[0].place : (parentAt ?? "home");
      const seat = take(agent, where);
      if (parent === undefined) go(agent, atMs, seat, where);
      else {
        const path = route([parent.x, parent.z], [seat.x, seat.z]);
        legs.get(agent.id).push({ from: atMs, path, length: pathLength(path), seat, to: where });
      }
    } else if (beat.kind === "stop") {
      if (here?.leg.to === beat.place) continue;
      if (halted.has(agent.id)) pending.set(agent.id, beat.place);
      else go(agent, atMs, take(agent, beat.place), beat.place);
    } else if (beat.kind === "halt") {
      halted.add(agent.id);
      if (here?.walking) here.leg.stopsAt = here.gone;
    } else if (beat.kind === "resume") {
      halted.delete(agent.id);
      const to = pending.get(agent.id) ?? here?.leg.to;
      if (here !== undefined && (here.leg.stopsAt !== undefined || to !== here.leg.to)) {
        go(agent, atMs, take(agent, to), to);
      }
      pending.delete(agent.id);
    } else if (here !== undefined) {
      const parent = place(agent.parentId, atMs);
      const seat = parent ?? { x: here.x, z: here.z, turn: here.turn };
      const path = route([here.x, here.z], [seat.x, seat.z]);
      const full = pathLength(path);
      const length = Math.max(0, full - 0.45); // stops just short of the parent
      legs.get(agent.id).push({ from: atMs, path, length, seat, stopsAt: length, to: "parent" });
      agent.goneAt = atMs + Math.min(RETURN_LIMIT_MS, (length / WALK_SPEED) * 1000 + 900);
      seats.delete(mine.get(agent.id));
    }
  }

  return {
    /** Undefined before an agent appears and after a helper has gone. */
    at(id, atMs) {
      const agent = byId.get(id);
      if (agent === undefined || atMs < agent.bornAt) return undefined;
      if (agent.goneAt !== undefined && atMs >= agent.goneAt) return undefined;
      const p = place(id, atMs);
      if (p === undefined) return undefined;
      const { leg } = p;
      const cut = leg.to !== "parent" && leg.stopsAt !== undefined;
      return {
        x: p.x,
        z: p.z,
        turn: p.turn,
        walking: p.walking,
        to: leg.to,
        path: leg.path,
        done: p.gone,
        /** A request stopped this walk before it arrived. */
        stopped: cut && !p.walking,
        fade:
          agent.goneAt === undefined ? 1 : Math.min(1, Math.max(0, (agent.goneAt - atMs) / 700)),
      };
    },
    seatOf: (id) => mine.get(id),
  };
}
