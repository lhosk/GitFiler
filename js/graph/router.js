/* GitFiler - orthogonal edge router used after the user drags or resizes boxes.
 * ELK routes everything on layout; when a node moves we re-route only the edges touching it:
 *   - ports on the sides that face the other end, spread out when several edges share a side
 *   - A* over a sparse orthogonal grid built from obstacle borders, with a bend penalty
 *   - overlapping parallel segments are nudged apart
 * A cheap "Z" route is used while the mouse is still moving. */
(function (root) {
  'use strict';
  const GF = root.GF;

  const R = GF.router = {};
  const MARGIN = 12;
  const STUB = 14;
  const BEND = 28;

  function center(r) { return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; }

  /** Which sides an edge should use (directional preference: follow the layout direction when possible). */
  function chooseSides(a, b, dir) {
    const ca = center(a), cb = center(b);
    const horiz = dir === 'RIGHT' || dir === 'LEFT';
    if (horiz) {
      if (b.x >= a.x + a.w + 8) return ['E', 'W'];
      if (b.x + b.w <= a.x - 8) return ['W', 'E'];
      return cb.y >= ca.y ? ['S', 'N'] : ['N', 'S'];
    }
    if (b.y >= a.y + a.h + 8) return ['S', 'N'];
    if (b.y + b.h <= a.y - 8) return ['N', 'S'];
    return cb.x >= ca.x ? ['E', 'W'] : ['W', 'E'];
  }
  function sidePoint(r, side, t) { // t in 0..1 along the side
    switch (side) {
      case 'E': return { x: r.x + r.w, y: r.y + r.h * t };
      case 'W': return { x: r.x, y: r.y + r.h * t };
      case 'N': return { x: r.x + r.w * t, y: r.y };
      default: return { x: r.x + r.w * t, y: r.y + r.h };
    }
  }
  function stubOf(p, side, len) {
    switch (side) {
      case 'E': return { x: p.x + len, y: p.y };
      case 'W': return { x: p.x - len, y: p.y };
      case 'N': return { x: p.x, y: p.y - len };
      default: return { x: p.x, y: p.y + len };
    }
  }
  const DIRV = { E: [1, 0], W: [-1, 0], N: [0, -1], S: [0, 1] };

  /** Assign port positions: edges sharing a node side are spread out, ordered by where the other end is. */
  function assignPorts(jobs) {
    const bySide = new Map();
    const add = (key, job, end, other) => { let a = bySide.get(key); if (!a) bySide.set(key, (a = [])); a.push({ job, end, other }); };
    for (const j of jobs) {
      add(j.fromId + '|' + j.sides[0], j, 0, center(j.b));
      add(j.toId + '|' + j.sides[1], j, 1, center(j.a));
    }
    for (const [key, arr] of bySide) {
      const side = key.slice(key.lastIndexOf('|') + 1);
      const horizSide = side === 'N' || side === 'S';
      arr.sort((p, q) => (horizSide ? p.other.x - q.other.x : p.other.y - q.other.y));
      const n = arr.length;
      arr.forEach((p, i) => {
        const t = n === 1 ? 0.5 : 0.2 + (0.6 * i) / (n - 1);
        if (p.end === 0) p.job.t0 = t; else p.job.t1 = t;
      });
    }
  }

  /** Quick 3-segment route (used while dragging). */
  R.quick = function (a, b, dir) {
    const [s0, s1] = chooseSides(a, b, dir);
    const p0 = sidePoint(a, s0, 0.5), p1 = sidePoint(b, s1, 0.5);
    if (s0 === 'E' || s0 === 'W') {
      if (s1 === 'E' || s1 === 'W') { const mx = (p0.x + p1.x) / 2; return [p0, { x: mx, y: p0.y }, { x: mx, y: p1.y }, p1]; }
      return [p0, { x: p1.x, y: p0.y }, p1];
    }
    if (s1 === 'N' || s1 === 'S') { const my = (p0.y + p1.y) / 2; return [p0, { x: p0.x, y: my }, { x: p1.x, y: my }, p1]; }
    return [p0, { x: p0.x, y: p1.y }, p1];
  };

  // ---------------- A* on a sparse orthogonal grid ----------------
  function buildGrid(obstacles, pts, box) {
    const xsSet = new Set(), ysSet = new Set();
    for (const o of obstacles) {
      xsSet.add(o.x - MARGIN); xsSet.add(o.x + o.w + MARGIN);
      ysSet.add(o.y - MARGIN); ysSet.add(o.y + o.h + MARGIN);
    }
    for (const p of pts) { xsSet.add(p.x); ysSet.add(p.y); }
    xsSet.add(box.x0); xsSet.add(box.x1); ysSet.add(box.y0); ysSet.add(box.y1);
    let xs = [...xsSet].filter((x) => x >= box.x0 && x <= box.x1).sort((p, q) => p - q);
    let ys = [...ysSet].filter((y) => y >= box.y0 && y <= box.y1).sort((p, q) => p - q);
    // channel midpoints: routes prefer the middle of gaps
    const mid = (arr) => { const out = []; for (let i = 0; i < arr.length; i++) { out.push(arr[i]); if (i + 1 < arr.length && arr[i + 1] - arr[i] > 3 * MARGIN) out.push((arr[i] + arr[i + 1]) / 2); } return out; };
    xs = mid(xs); ys = mid(ys);
    return { xs, ys };
  }
  function blockedH(y, xa, xb, obs) { // horizontal segment y, x in [xa, xb]
    const lo = Math.min(xa, xb), hi = Math.max(xa, xb);
    for (const o of obs) if (y > o.y - MARGIN + 0.5 && y < o.y + o.h + MARGIN - 0.5 && hi > o.x - MARGIN + 0.5 && lo < o.x + o.w + MARGIN - 0.5) return true;
    return false;
  }
  function blockedV(x, ya, yb, obs) {
    const lo = Math.min(ya, yb), hi = Math.max(ya, yb);
    for (const o of obs) if (x > o.x - MARGIN + 0.5 && x < o.x + o.w + MARGIN - 0.5 && hi > o.y - MARGIN + 0.5 && lo < o.y + o.h + MARGIN - 0.5) return true;
    return false;
  }

  class Heap {
    constructor() { this.a = []; }
    push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p].f <= a[i].f) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
    pop() {
      const a = this.a; const top = a[0]; const last = a.pop();
      if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l].f < a[m].f) m = l; if (r < a.length && a[r].f < a[m].f) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
      return top;
    }
    get size() { return this.a.length; }
  }

  function astar(start, startDir, goal, goalDir, grid, obs) {
    const { xs, ys } = grid;
    const xi = new Map(xs.map((x, i) => [x, i])), yi = new Map(ys.map((y, i) => [y, i]));
    const sx = xi.get(start.x), sy = yi.get(start.y), gx = xi.get(goal.x), gy = yi.get(goal.y);
    if (sx == null || sy == null || gx == null || gy == null) return null;
    const DIRS = ['E', 'W', 'N', 'S'];
    const key = (x, y, d) => (x * ys.length + y) * 4 + d;
    const best = new Map();
    const heap = new Heap();
    const h = (x, y) => Math.abs(xs[x] - goal.x) + Math.abs(ys[y] - goal.y);
    const sd = DIRS.indexOf(startDir);
    const startNode = { x: sx, y: sy, d: sd, g: 0, f: h(sx, sy), prev: null };
    heap.push(startNode);
    best.set(key(sx, sy, sd), 0);
    const gdIdx = DIRS.indexOf(goalDir);
    let iter = 0;
    while (heap.size && iter++ < 60000) {
      const cur = heap.pop();
      if (cur.x === gx && cur.y === gy) {
        const pts = [];
        for (let n = cur; n; n = n.prev) pts.push({ x: xs[n.x], y: ys[n.y] });
        return pts.reverse();
      }
      if (best.get(key(cur.x, cur.y, cur.d)) < cur.g) continue;
      for (let d = 0; d < 4; d++) {
        // no U-turns
        if ((cur.d === 0 && d === 1) || (cur.d === 1 && d === 0) || (cur.d === 2 && d === 3) || (cur.d === 3 && d === 2)) continue;
        const [dx, dy] = DIRV[DIRS[d]];
        const nx = cur.x + dx, ny = cur.y + dy;
        if (nx < 0 || ny < 0 || nx >= xs.length || ny >= ys.length) continue;
        const blocked = dy === 0 ? blockedH(ys[cur.y], xs[cur.x], xs[nx], obs) : blockedV(xs[cur.x], ys[cur.y], ys[ny], obs);
        if (blocked) continue;
        let g = cur.g + Math.abs(xs[nx] - xs[cur.x]) + Math.abs(ys[ny] - ys[cur.y]) + (d !== cur.d ? BEND : 0);
        if (nx === gx && ny === gy && d !== gdIdx) g += BEND; // arrive pointing into the target
        const k = key(nx, ny, d);
        if (best.has(k) && best.get(k) <= g) continue;
        best.set(k, g);
        heap.push({ x: nx, y: ny, d, g, f: g + h(nx, ny), prev: cur });
      }
    }
    return null;
  }

  function simplify(pts) {
    const out = [];
    for (const p of pts) {
      if (out.length && Math.abs(out[out.length - 1].x - p.x) < 0.01 && Math.abs(out[out.length - 1].y - p.y) < 0.01) continue;
      out.push({ x: p.x, y: p.y });
      while (out.length >= 3) {
        const a = out[out.length - 3], b = out[out.length - 2], c = out[out.length - 1];
        if ((Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01) || (Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01)) out.splice(out.length - 2, 1);
        else break;
      }
    }
    return out;
  }

  /**
   * Route a set of edges.
   * @param jobs  [{id, fromId, toId, a:rect, b:rect}]
   * @param obstacles [{id, x, y, w, h}] leaf boxes to avoid
   * @param dir layout direction
   * @returns Map(id -> points)
   */
  R.route = function (jobs, obstacles, dir) {
    const out = new Map();
    for (const j of jobs) j.sides = chooseSides(j.a, j.b, dir);
    assignPorts(jobs);
    for (const j of jobs) {
      const p0 = sidePoint(j.a, j.sides[0], j.t0 == null ? 0.5 : j.t0);
      const p1 = sidePoint(j.b, j.sides[1], j.t1 == null ? 0.5 : j.t1);
      const s0 = stubOf(p0, j.sides[0], STUB), s1 = stubOf(p1, j.sides[1], STUB);
      const pad = 260;
      const box = {
        x0: Math.min(s0.x, s1.x, j.a.x, j.b.x) - pad, x1: Math.max(s0.x, s1.x, j.a.x + j.a.w, j.b.x + j.b.w) + pad,
        y0: Math.min(s0.y, s1.y, j.a.y, j.b.y) - pad, y1: Math.max(s0.y, s1.y, j.a.y + j.a.h, j.b.y + j.b.h) + pad,
      };
      const obs = obstacles.filter((o) => o.id !== j.fromId && o.id !== j.toId && o.x < box.x1 && o.x + o.w > box.x0 && o.y < box.y1 && o.y + o.h > box.y0);
      // stubs inside other obstacles (nodes overlapping) -> quick route
      let path = null;
      const inside = (p) => obs.some((o) => p.x > o.x - MARGIN && p.x < o.x + o.w + MARGIN && p.y > o.y - MARGIN && p.y < o.y + o.h + MARGIN);
      if (!inside(s0) && !inside(s1)) {
        const grid = buildGrid(obs, [s0, s1], box);
        const inward = { E: 'W', W: 'E', N: 'S', S: 'N' }[j.sides[1]];
        const mid = astar(s0, j.sides[0], s1, inward, grid, obs);
        if (mid) path = simplify([p0].concat(mid, [p1]));
      }
      out.set(j.id, path || R.quick(j.a, j.b, dir));
    }
    nudge(out);
    return out;
  };

  /** Spread apart collinear overlapping segments of different edges. */
  function nudge(routes) {
    const segs = [];
    for (const [id, pts] of routes) {
      for (let i = 1; i < pts.length - 2; i++) { // never move the first/last segment (attached to ports)
        const a = pts[i], b = pts[i + 1];
        if (Math.abs(a.x - b.x) < 0.01) segs.push({ id, i, vert: true, c: a.x, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y), pts });
        else if (Math.abs(a.y - b.y) < 0.01) segs.push({ id, i, vert: false, c: a.y, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x), pts });
      }
    }
    const groups = new Map();
    for (const s of segs) {
      const k = (s.vert ? 'v' : 'h') + Math.round(s.c);
      let a = groups.get(k); if (!a) groups.set(k, (a = [])); a.push(s);
    }
    for (const arr of groups.values()) {
      if (arr.length < 2) continue;
      arr.sort((p, q) => p.lo - q.lo);
      // cluster overlapping segments
      let cluster = [arr[0]], hi = arr[0].hi;
      const flush = () => {
        const ids = new Set(cluster.map((s) => s.id));
        if (ids.size > 1) {
          const n = cluster.length;
          cluster.forEach((s, k) => {
            const off = (k - (n - 1) / 2) * 6;
            const a = s.pts[s.i], b = s.pts[s.i + 1];
            if (s.vert) { a.x += off; b.x += off; } else { a.y += off; b.y += off; }
          });
        }
      };
      for (let k = 1; k < arr.length; k++) {
        if (arr[k].lo < hi - 1) { cluster.push(arr[k]); hi = Math.max(hi, arr[k].hi); } else { flush(); cluster = [arr[k]]; hi = arr[k].hi; }
      }
      flush();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
