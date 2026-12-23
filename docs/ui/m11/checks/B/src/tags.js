// Where each agent's line of text sits: near its owner, never over another label, a request or a
// face, with a lead that crosses nobody else. Pure, so the rule can be checked without a browser.

const hit = (a, b, pad = 0) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + pad;
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + pad;
  return w > 0 && h > 0 ? w * h : 0;
};
const RANK = { needs: 0, failed: 1, walks: 2, works: 3, back: 4, rest: 5, still: 6 };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const headOf = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h * 0.2 });
const nearest = (r, p, inset = 0) => ({
  x: clamp(p.x, r.x + inset, r.x + r.w - inset),
  y: clamp(p.y, r.y + inset, r.y + r.h - inset),
});

/** Does the segment p-q pass through the rect? (Liang-Barsky) */
export function crosses(p, q, r) {
  let t0 = 0;
  let t1 = 1;
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  for (const [d, from] of [
    [-dx, p.x - r.x],
    [dx, r.x + r.w - p.x],
    [-dy, p.y - r.y],
    [dy, r.y + r.h - p.y],
  ]) {
    if (d === 0) {
      if (from < 0) return false;
      continue;
    }
    const t = from / d;
    if (d < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/** The line from a label back to its owner, or undefined when they already touch. */
export function lead(body, rect) {
  const head = headOf(body);
  const end = nearest(rect, head, 4);
  const gap = Math.hypot(end.x - head.x, end.y - head.y);
  const from = body.w * 0.5;
  if (gap <= from + 10) return undefined;
  return {
    x1: head.x + ((end.x - head.x) * from) / gap,
    y1: head.y + ((end.y - head.y) * from) / gap,
    x2: end.x,
    y2: end.y,
  };
}

/**
 * `items`: { id, mood, w, h, body: {x, y, w, h}, last? }. `blocks`: rects to keep clear, each with
 * a weight; under 100 it scales with how much is covered. `area`: the rect labels must stay in.
 * `unit` is the size of the town, 1 on a 1440 px screen. Returns id -> { x, y, w, h, crowded }.
 */
export function settle(items, blocks, area, unit = 1) {
  const order = [...items].sort((a, b) => RANK[a.mood] - RANK[b.mood] || a.body.x - b.body.x);
  const placed = new Map();
  const reach = ({ body, w, h }, x, y) => {
    const head = headOf(body);
    const end = nearest({ x, y, w, h }, head);
    return Math.hypot(end.x - head.x, end.y - head.y) * (0.75 / unit);
  };
  const candidates = (item) => {
    const { body: b, w, h, last } = item;
    const mid = b.y + b.h * 0.3 - h / 2;
    const list = [
      [b.x + b.w + 8, mid],
      [b.x - 8 - w, mid],
    ];
    for (let y = b.y - 250 * unit; y <= b.y + b.h + 130 * unit; y += 19 * unit) {
      for (let x = b.x - w - 130 * unit; x <= b.x + b.w + 130 * unit; x += 23 * unit)
        list.push([x, y]);
    }
    if (last !== undefined) list.push([last.x, last.y]);
    // Nearest first, so the search can stop once distance alone costs more than the best spot.
    return list.map(([x, y]) => [x, y, reach(item, x, y)]).sort((p, q) => p[2] - q[2]);
  };
  const cost = (item, x, y, best) => {
    const r = { x, y, w: item.w, h: item.h };
    if (x < area.x || y < area.y || x + r.w > area.x + area.w || y + r.h > area.y + area.h)
      return 1e7;
    const head = headOf(item.body);
    const end = nearest(r, head);
    let c = reach(item, x, y);
    if (item.last !== undefined)
      c += Math.min(50, Math.hypot(x - item.last.x, y - item.last.y) * 0.5);
    for (const other of items) {
      if (hit(r, other.body, 6) > 0) c += other.mood === "needs" ? 9e5 : other === item ? 5e3 : 900;
      else if (other !== item && crosses(head, end, other.body)) c += 260;
    }
    if (c >= best) return c;
    for (const [id, p] of placed) {
      if (id === item.id) continue;
      if (hit(r, p, 6) > 0) c += 1e6 + hit(r, p, 6);
      else if (crosses(head, end, p)) c += 500;
      const theirs = items.find((i) => i.id === id);
      const from = headOf(theirs.body);
      if (crosses(from, nearest(p, from), r)) c += 500;
    }
    if (c >= best) return c;
    for (const b of blocks) {
      const over = hit(r, b);
      if (over > 0) c += b.weight * (b.weight < 100 ? Math.min(1, over / (r.w * r.h * 0.6)) : 1);
    }
    return c;
  };
  const choose = (item, start) => {
    let best = start;
    for (const [x, y, far] of near.get(item.id)) {
      if (best !== undefined && far >= best.c) break;
      const c = cost(item, x, y, best?.c ?? Infinity);
      if (best === undefined || c < best.c) best = { x, y, w: item.w, h: item.h, c };
    }
    return best;
  };
  const near = new Map(order.map((item) => [item.id, candidates(item)]));
  for (const item of order) placed.set(item.id, choose(item));
  for (let pass = 0; pass < 2; pass += 1) {
    for (const item of order) {
      const now = placed.get(item.id);
      const next = choose(item, { ...now, c: cost(item, now.x, now.y, Infinity) });
      placed.set(item.id, next);
    }
  }
  // Still squeezed: let a neighbour's label step aside if both end up better off.
  const full = (item, p) => cost(item, p.x, p.y, Infinity);
  for (const item of order) {
    if (full(item, placed.get(item.id)) < 300) continue;
    for (const other of order) {
      if (other === item) continue;
      const mine = placed.get(item.id);
      const theirs = placed.get(other.id);
      const before = full(item, mine) + full(other, theirs);
      placed.delete(other.id);
      placed.set(item.id, choose(item));
      placed.set(other.id, choose(other));
      const after = full(item, placed.get(item.id)) + full(other, placed.get(other.id));
      if (after > before - 40) {
        placed.set(item.id, mine);
        placed.set(other.id, theirs);
      }
    }
  }
  for (const item of items) placed.get(item.id).c = full(item, placed.get(item.id));
  for (const p of placed.values()) p.crowded = p.c >= 9e5;
  return placed;
}
