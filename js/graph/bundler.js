/* GitFiler - edge bundling router for the boxed views (Files, Nested).
 *
 * ELK places the boxes; this re-routes the edges so the picture stays readable:
 *  - all edges between the same two boxes (folders / files) travel together as one "cable": they leave
 *    the source box through one gateway on its border, run as a single trunk through the gaps between
 *    boxes, enter the target box through one gateway and fan out to their files;
 *  - edges between siblings take the shortest orthogonal path inside their box, and edges into the same
 *    box share one port (comb shape);
 *  - every path is orthogonal, avoids boxes and titles, prefers channel centres, avoids crossing other
 *    cables, and cables that share a channel are spread into parallel tracks.
 * Pure geometry, no DOM: runs in the browser and in Node tests. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const B = GF.bundler = {};

  const M_LEAF = 6, M_GROUP = 9; // free margin kept around boxes
  const STUB_LEAF = 10, STUB_GROUP = 13; // straight piece out of a port before the first turn
  const BEND = 26, CROSS = 34, OVER = 16, SHARE = 0.32, TRACK = 6, LANE = 3;
  // the search arrays cost ~13 bytes per grid cell (2 states x (float32 + flags), use counts, flood marks),
  // so 8M cells is ~100 MB
  // past `fast` cells the grid drops its in-between tracks (fewer, longer moves) until it fits
  B.limits = { nodes: 2400, edges: 5000, cells: 8e6, fast: 2.2e6 };
  // time budget (ms since the start of routing): past `soft` searches get short, past `hard` they get tiny
  B.budget = { soft: 4000, hard: 9000 };
  const DIRV = [[1, 0], [-1, 0], [0, -1], [0, 1]]; // E W N S
  const SIDE_DIR = { E: 0, W: 1, N: 2, S: 3 };
  const OPP = [1, 0, 3, 2];

  const isGroup = (n) => !!(n.isGroup && n.children && n.children.length);
  const rnd = (v) => Math.round(v * 2) / 2;
  const rect = (n) => ({ x: n.x, y: n.y, w: n.w, h: n.h });
  const center = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

  B.applies = function (vg) {
    if (!vg || (vg.kind !== 'files' && vg.kind !== 'folders' && vg.kind !== 'nested' && vg.kind !== 'functions')) return false;
    if (vg.nodes.size > B.limits.nodes || vg.edges.length > B.limits.edges || !vg.edges.length) return false;
    if (vg.kind === 'functions') return true; // flat graphs too: lines share target ports and avoid boxes
    for (const n of vg.nodes.values()) if (isGroup(n)) return true;
    return false;
  };

  function chooseSides(a, b, horiz) {
    const ca = center(a), cb = center(b);
    if (horiz) {
      if (b.x >= a.x + a.w + 6) return ['E', 'W'];
      if (b.x + b.w <= a.x - 6) return ['W', 'E'];
      return cb.y >= ca.y ? ['S', 'N'] : ['N', 'S'];
    }
    if (b.y >= a.y + a.h + 6) return ['S', 'N'];
    if (b.y + b.h <= a.y - 6) return ['N', 'S'];
    return cb.x >= ca.x ? ['E', 'W'] : ['W', 'E'];
  }
  function sidePoint(r, side, v) { // v = coordinate along the side
    switch (side) {
      case 'E': return { x: r.x + r.w, y: v };
      case 'W': return { x: r.x, y: v };
      case 'N': return { x: v, y: r.y };
      default: return { x: v, y: r.y + r.h };
    }
  }
  function outward(p, side, len) {
    switch (side) {
      case 'E': return { x: p.x + len, y: p.y };
      case 'W': return { x: p.x - len, y: p.y };
      case 'N': return { x: p.x, y: p.y - len };
      default: return { x: p.x, y: p.y + len };
    }
  }
  const alongVertical = (side) => side === 'E' || side === 'W';

  /** Usable range of a side (group sides skip the title band). */
  function sideRange(n, side) {
    const hh = isGroup(n) ? (n.headerH || 30) : 0;
    if (alongVertical(side)) {
      const lo = n.y + (hh ? hh + 6 : Math.min(6, n.h * 0.2)), hi = n.y + n.h - (hh ? 8 : Math.min(6, n.h * 0.2));
      return lo < hi ? [lo, hi] : [n.y + n.h / 2, n.y + n.h / 2];
    }
    const lo = n.x + (hh ? 14 : Math.min(8, n.w * 0.2)), hi = n.x + n.w - (hh ? 14 : Math.min(8, n.w * 0.2));
    return lo < hi ? [lo, hi] : [n.x + n.w / 2, n.x + n.w / 2];
  }

  /** Place k positions inside [lo, hi] near their wishes, at least gap apart, keeping their order. */
  function packPositions(wishes, lo, hi, gap) {
    const k = wishes.length;
    if (!k) return [];
    if ((k - 1) * gap > hi - lo) { // not enough room: spread evenly
      return wishes.map((_, i) => (k === 1 ? (lo + hi) / 2 : lo + ((hi - lo) * i) / (k - 1)));
    }
    const pos = wishes.map((w) => Math.min(hi, Math.max(lo, w)));
    for (let i = 1; i < k; i++) if (pos[i] < pos[i - 1] + gap) pos[i] = pos[i - 1] + gap;
    if (pos[k - 1] > hi) {
      pos[k - 1] = hi;
      for (let i = k - 2; i >= 0; i--) if (pos[i] > pos[i + 1] - gap) pos[i] = pos[i + 1] - gap;
    }
    return pos;
  }

  // ------------------------------------------------------------------------------------------
  B.route = function (vg, opts) {
    opts = opts || {};
    const t0 = Date.now();
    const dir = opts.direction || (vg.layoutOpts && vg.layoutOpts.direction) || 'RIGHT';
    const horiz = dir === 'RIGHT' || dir === 'LEFT';
    const N = vg.nodes;
    const parentOf = (id) => { const n = N.get(id); return n && n.parent && N.has(n.parent) ? n.parent : null; };
    const chainOf = (id) => { const out = [id]; for (let p = parentOf(id); p; p = parentOf(p)) out.push(p); return out; };

    // ---------------- 1. classify edges ----------------
    // A cable joins two boxes (GA -> GB). When one end is a loose box sitting directly in the shared
    // container (a file in a folder that talks to a sub-folder, a function next to a folder), all such
    // boxes that talk to the same group share one cable that grows as a tree: one gateway on the group,
    // every loose box joins the tree with a clean T. Without this a busy folder would need a separate
    // gateway (and a separate parallel line) for every loose box.
    const bundles = new Map();
    const intra = [];
    const ups = []; // a box linked to its own container (a method creating its class): ends at the title bar
    for (const e of vg.edges) {
      e.bundle = null;
      if (!e.elkPoints && e.points) e.elkPoints = e.points.map((p) => ({ x: p.x, y: p.y }));
      if (e.from === e.to || !N.has(e.from) || !N.has(e.to)) continue;
      const A = chainOf(e.from), Bc = chainOf(e.to);
      const idxB = new Map(Bc.map((x, i) => [x, i]));
      let ia = A.findIndex((x) => idxB.has(x));
      const lca = ia >= 0 ? A[ia] : null;
      if (lca === e.from || lca === e.to) {
        const C = N.get(lca);
        if (isGroup(C)) { ups.push({ e, C, child: lca === e.to ? e.from : e.to, toC: lca === e.to }); e.bundle = 'up:' + lca; }
        continue;
      }
      if (ia < 0) ia = A.length;
      const ib = lca ? idxB.get(lca) : Bc.length;
      const GA = A[ia - 1], GB = Bc[ib - 1];
      if (GA === e.from && GB === e.to) { intra.push({ e, lca, openA: [], openB: [] }); e.bundle = 'in:' + e.to; continue; }
      const looseA = GA === e.from && !isGroup(N.get(GA)), looseB = GB === e.to && !isGroup(N.get(GB));
      const tree = looseA ? 'A' : looseB ? 'B' : null;
      const key = tree === 'A' ? '<' + (lca || '') + '\u0001' + GB : tree === 'B' ? GA + '\u0001>' + (lca || '') : GA + '\u0001' + GB;
      let b = bundles.get(key);
      if (!b) bundles.set(key, (b = { id: 'bd' + bundles.size, GA: tree === 'A' ? null : GA, GB: tree === 'B' ? null : GB, tree, lca, edges: [], openA: A.slice(1, ia), openB: Bc.slice(1, ib) }));
      b.edges.push(e);
      e.bundle = b.id;
      e._A = A.slice(0, ia); e._B = Bc.slice(0, ib);
    }
    if (!bundles.size && !intra.length && !ups.length) return false;

    // ---------------- 2. gateways on box borders ----------------
    const gwBySide = new Map(); // nodeId|side -> [{bundle, end, wish}]
    const addGw = (nodeId, side, item) => { const k = nodeId + '|' + side; let a = gwBySide.get(k); if (!a) gwBySide.set(k, (a = [])); a.push(item); };
    for (const b of bundles.values()) {
      if (b.tree) { // one gateway on the group, on the side most of the loose boxes face
        const isA = b.tree === 'A';
        const gid = isA ? b.GB : b.GA, g = N.get(gid), gr = rect(g);
        const loose = [...new Set(b.edges.map((e) => (isA ? e.from : e.to)))];
        const inner = [...new Set(b.edges.map((e) => (isA ? e.to : e.from)))];
        const votes = new Map();
        for (const id of loose) { const r = rect(N.get(id)); const s = isA ? chooseSides(r, gr, horiz)[1] : chooseSides(gr, r, horiz)[0]; votes.set(s, (votes.get(s) || 0) + 1); }
        let side = null;
        for (const [s, c] of votes) if (!side || c > votes.get(side)) side = s;
        const axisV = alongVertical(side);
        const mean = (ids) => { let s = 0; for (const id of ids) { const c = center(N.get(id)); s += axisV ? c.y : c.x; } return s / ids.length; };
        const mL = mean(loose), mI = mean(inner);
        const wish = ((mL + mI) / 2 + mI) / 2;
        if (isA) { b.sideB = side; b.wishB = wish; addGw(gid, side, { b, end: 'B', wish }); } else { b.sideA = side; b.wishA = wish; addGw(gid, side, { b, end: 'A', wish }); }
        continue;
      }
      const ga = N.get(b.GA), gb = N.get(b.GB);
      const [sa, sb] = chooseSides(rect(ga), rect(gb), horiz);
      b.sideA = sa; b.sideB = sb;
      // an end that is the node itself for every edge uses a port on that node; otherwise a gateway on the box
      b.aIsNode = b.edges.every((e) => e.from === b.GA);
      b.bIsNode = b.edges.every((e) => e.to === b.GB);
      const axisV = alongVertical(sa);
      const mean = (ids) => { let s = 0; for (const id of ids) { const c = center(N.get(id)); s += axisV ? c.y : c.x; } return s / ids.length; };
      const mA = mean([...new Set(b.edges.map((e) => e.from))]), mB = mean([...new Set(b.edges.map((e) => e.to))]);
      const v = (mA + mB) / 2;
      b.wishA = (v + mA) / 2;
      b.wishB = (v + mB) / 2;
      if (!b.aIsNode) addGw(b.GA, sa, { b, end: 'A', wish: b.wishA });
      if (!b.bIsNode) addGw(b.GB, sb, { b, end: 'B', wish: b.wishB });
    }
    // a stub must stay inside the box's own container and stop half way to the next box
    const stubLen = (n, side, p) => {
      let len = isGroup(n) ? STUB_GROUP : STUB_LEAF;
      const par = n.parent && N.get(n.parent);
      if (par && par.x != null) {
        const room = side === 'E' ? par.x + par.w - (n.x + n.w) : side === 'W' ? n.x - par.x : side === 'S' ? par.y + par.h - (n.y + n.h) : n.y - (par.y + (par.headerH || 0));
        len = Math.min(len, room - 2);
      }
      const sibs = par ? par.children : vg.roots;
      for (const id of sibs) {
        const o = N.get(id);
        if (!o || o === n || o.x == null) continue;
        let gap = Infinity;
        if (side === 'E' && o.x >= n.x + n.w - 0.5 && p.y > o.y - 4 && p.y < o.y + o.h + 4) gap = o.x - (n.x + n.w);
        else if (side === 'W' && o.x + o.w <= n.x + 0.5 && p.y > o.y - 4 && p.y < o.y + o.h + 4) gap = n.x - (o.x + o.w);
        else if (side === 'S' && o.y >= n.y + n.h - 0.5 && p.x > o.x - 4 && p.x < o.x + o.w + 4) gap = o.y - (n.y + n.h);
        else if (side === 'N' && o.y + o.h <= n.y + 0.5 && p.x > o.x - 4 && p.x < o.x + o.w + 4) gap = n.y - (o.y + o.h);
        if (gap < Infinity) len = Math.min(len, gap / 2);
      }
      return Math.max(3, len);
    };

    for (const [k, items] of gwBySide) {
      const [nodeId, side] = [k.slice(0, k.lastIndexOf('|')), k.slice(k.lastIndexOf('|') + 1)];
      const n = N.get(nodeId);
      const [lo, hi] = sideRange(n, side);
      items.sort((p, q) => p.wish - q.wish);
      const pos = packPositions(items.map((i) => i.wish), lo, hi, TRACK * 2 + 4);
      items.forEach((it, i) => {
        const p = sidePoint(rect(n), side, pos[i]);
        const st = outward(p, side, stubLen(n, side, p));
        if (it.end === 'A') { it.b.gA = { x: rnd(p.x), y: rnd(p.y) }; it.b.gAout = { x: rnd(st.x), y: rnd(st.y) }; } else { it.b.gB = { x: rnd(p.x), y: rnd(p.y) }; it.b.gBout = { x: rnd(st.x), y: rnd(st.y) }; }
      });
    }

    // ---------------- 3. ports on nodes ----------------
    const portDemands = new Map(); // node|side -> [{key, other}]
    const ports = new Map(); // key -> {node, side, p, stub}
    const demand = (nodeId, side, key, other) => {
      if (ports.has(key)) return;
      ports.set(key, { node: nodeId, side, p: null, stub: null });
      const k = nodeId + '|' + side;
      let a = portDemands.get(k);
      if (!a) portDemands.set(k, (a = []));
      a.push({ key, other });
    };
    const pointRect = (p) => ({ x: p.x - 0.5, y: p.y - 0.5, w: 1, h: 1 });
    for (const b of bundles.values()) {
      for (const e of b.edges) {
        const a = N.get(e.from), t = N.get(e.to);
        // source end (a loose box of a tree cable faces the tree's gateway)
        if (b.tree === 'A') demand(e.from, chooseSides(rect(a), pointRect(b.gB), horiz)[0], 'S|' + e.from + '|' + b.id, b.gB);
        else if (e.from === b.GA) {
          if (!b.gA) demand(e.from, b.sideA, 'S|' + e.from + '|' + b.id, b.gB || center(t));
        } else demand(e.from, chooseSides(rect(a), pointRect(b.gA), horiz)[0], 'S|' + e.from + '|' + b.id, b.gA);
        // target end
        if (b.tree === 'B') demand(e.to, chooseSides(pointRect(b.gA), rect(t), horiz)[1], 'D|' + e.to + '|' + b.id, b.gA);
        else if (e.to === b.GB) {
          if (!b.gB) demand(e.to, b.sideB, 'D|' + e.to + '|' + b.id, b.gA || center(a));
        } else demand(e.to, chooseSides(pointRect(b.gB), rect(t), horiz)[1], 'D|' + e.to + '|' + b.id, b.gB);
      }
    }
    for (const it of intra) {
      const e = it.e;
      const [sa, sb] = chooseSides(rect(N.get(e.from)), rect(N.get(e.to)), horiz);
      it.sa = sa; it.sb = sb;
      demand(e.from, sa, 'I|' + e.id, center(N.get(e.to)));
      demand(e.to, sb, 'T|' + e.to + '|' + sb, center(N.get(e.from)));
    }
    for (const u of ups) demand(u.child, 'N', 'U|' + u.e.id, { x: center(N.get(u.child)).x, y: u.C.y });
    for (const [k, items] of portDemands) {
      const nodeId = k.slice(0, k.lastIndexOf('|')), side = k.slice(k.lastIndexOf('|') + 1);
      const n = N.get(nodeId);
      const axisV = alongVertical(side);
      items.sort((p, q) => (axisV ? p.other.y - q.other.y : p.other.x - q.other.x));
      const [lo, hi] = sideRange(n, side);
      const kk = items.length;
      items.forEach((it, i) => {
        const v = kk === 1 ? (lo + hi) / 2 : lo + ((hi - lo) * (i + 0.5)) / kk;
        const p = sidePoint(rect(n), side, v);
        const st = outward(p, side, stubLen(n, side, p));
        const port = ports.get(it.key);
        port.p = { x: rnd(p.x), y: rnd(p.y) };
        port.stub = { x: rnd(st.x), y: rnd(st.y) };
      });
    }
    for (const u of ups) { const pt = ports.get('U|' + u.e.id); u.T = { x: pt.p.x, y: rnd(u.C.y + (u.C.headerH || 30)) }; }

    // ---------------- 4. global sparse grid ----------------
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const n of N.values()) {
      if (n.x == null) continue;
      bx0 = Math.min(bx0, n.x); by0 = Math.min(by0, n.y); bx1 = Math.max(bx1, n.x + n.w); by1 = Math.max(by1, n.y + n.h);
    }
    const PADB = 70;
    bx0 -= PADB; by0 -= PADB; bx1 += PADB; by1 += PADB;
    /** Grid lines of a level. 0-3 thin out the in-between tracks; from 4 on a leaf's own border is no
     *  track (its margin line is), from 5 on the ports sit on a lattice so neighbours share their tracks,
     *  from 7 on box lines closer than a few px merge (every box keeps a line within that distance of
     *  each side, so a move between two lines still cannot cross a box unseen). */
    const axes = (lv) => {
      // line value -> priority when lines merge: 2 port/gateway (exact), 1 channel (a margin line, free
      // to run along), 0 box border
      const X = new Map(), Y = new Map();
      const put = (M, v, pr) => { v = rnd(v); if (!(M.get(v) >= pr)) M.set(v, pr); };
      const ax = (v, pr) => put(X, v, pr || 0), ay = (v, pr) => put(Y, v, pr || 0);
      const pin = (q) => { put(X, q.x, 2); put(Y, q.y, 2); };
      for (const n of N.values()) {
        if (n.x == null) continue;
        const m = isGroup(n) ? M_GROUP : M_LEAF;
        ax(n.x - m, 1); ax(n.x + n.w + m, 1); ay(n.y - m, 1); ay(n.y + n.h + m, 1);
        if (lv < 4 || isGroup(n)) { ax(n.x); ax(n.x + n.w); ay(n.y); ay(n.y + n.h); }
        if (isGroup(n)) { ax(n.x + m, 1); ax(n.x + n.w - m, 1); ay(n.y + (n.headerH || 30)); ay(n.y + (n.headerH || 30) + m, 1); ay(n.y + n.h - m, 1); }
      }
      pin({ x: bx0, y: by0 }); pin({ x: bx1, y: by1 });
      for (const p of ports.values()) {
        const v = alongVertical(p.side);
        if (lv < 4 || !v) ax(p.p.x);
        if (lv < 4 || v) ay(p.p.y);
        pin(p.stub);
      }
      for (const b of bundles.values()) for (const q of [b.gA, b.gAout, b.gB, b.gBout]) if (q) pin(q);
      for (const u of ups) pin(u.T);
      const d = lv >= 7 ? (lv === 7 ? 4 : 10) : 0;
      return [withMid(d ? mergeNear(X, d) : [...X.keys()], lv), withMid(d ? mergeNear(Y, d) : [...Y.keys()], lv)];
    };
    /** Drop lines within d of a line already kept; pinned lines (ports, gateways) always stay. */
    /** Lines closer than d form a cluster (measured from its first line) that keeps its best line, so
     *  every line has a kept one within d. Exact lines (ports, gateways) all stay. */
    const mergeNear = (M, d) => {
      const arr = [...M.keys()].sort((p, q) => p - q);
      const out = [];
      let anchor = -Infinity, rep = -1; // rep: index in out of the cluster's soft representative
      for (const v of arr) {
        const pr = M.get(v);
        if (v - anchor >= d) { anchor = v; rep = -1; }
        if (pr === 2) { out.push(v); continue; }
        if (rep < 0) {
          // a soft line next to an exact one in the same cluster adds nothing
          if (out.length && v - out[out.length - 1] < d && M.get(out[out.length - 1]) === 2 && out[out.length - 1] >= anchor) continue;
          out.push(v); rep = out.length - 1;
        } else if (pr > M.get(out[rep])) out[rep] = v;
      }
      return out.sort((p, q) => p - q);
    };
    const snapPorts = (q) => {
      for (const pt of ports.values()) {
        const n = N.get(pt.node);
        if (!n || !pt.p) continue;
        const [lo, hi] = sideRange(n, pt.side);
        const v = alongVertical(pt.side);
        let c = Math.round((v ? pt.p.y : pt.p.x) / q) * q;
        if (c < lo) c += q;
        if (c > hi) c -= q;
        if (c < lo || c > hi) continue;
        if (v) { pt.p.y = c; pt.stub.y = c; } else { pt.p.x = c; pt.stub.x = c; }
      }
      for (const u of ups) u.T.x = ports.get('U|' + u.e.id).p.x;
    };
    // tracks between the box coordinates: the middle of every gap (and quarter tracks in wide ones), so
    // lines can run down the middle of a channel. Huge diagrams thin them out level by level.
    const withMid = (arr, lv) => {
      arr.sort((p, q) => p - q);
      const out = [];
      const midGap = lv >= 3 ? Infinity : lv === 2 ? 60 : 16;
      for (let i = 0; i < arr.length; i++) {
        out.push(arr[i]);
        const gap = i + 1 < arr.length ? arr[i + 1] - arr[i] : 0;
        if (gap > midGap) out.push(rnd(arr[i] + gap / 2));
        if (lv === 0 && gap > 90) { out.push(rnd(arr[i] + gap / 4)); out.push(rnd(arr[i] + (3 * gap) / 4)); }
      }
      return [...new Set(out)].sort((p, q) => p - q);
    };
    // many lines: every search costs more, so the grid gets coarser
    const fastCells = B.limits.fast * Math.min(1, 700 / Math.max(1, vg.edges.length));
    let xs, ys, thin = 0;
    for (;; thin++) {
      if (thin >= 5) snapPorts(thin === 5 ? 4 : 8);
      [xs, ys] = axes(thin);
      if (xs.length * ys.length <= fastCells || thin === 8) break;
    }
    const NX = xs.length, NY = ys.length;
    if (NX * NY > B.limits.cells) { vg.routeSkipped = 'grid ' + NX + 'x' + NY; return false; }
    const xi = new Map(xs.map((x, i) => [x, i])), yi = new Map(ys.map((y, i) => [y, i]));
    const lowerIdx = (arr, v) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; } return lo; };

    // ---------------- 5. obstacles (spatial hash) ----------------
    const CELL = 96;
    const hash = new Map();
    const hkey = (cx, cy) => cx * 100003 + cy;
    const insert = (ent, r) => {
      for (let cx = Math.floor(r.x / CELL); cx <= Math.floor((r.x + r.w) / CELL); cx++) {
        for (let cy = Math.floor(r.y / CELL); cy <= Math.floor((r.y + r.h) / CELL); cy++) {
          const k = hkey(cx, cy);
          let a = hash.get(k);
          if (!a) hash.set(k, (a = []));
          a.push(ent);
        }
      }
    };
    for (const n of N.values()) {
      if (n.x == null) continue;
      const m = isGroup(n) ? M_GROUP : M_LEAF;
      const ex = { x: n.x - m, y: n.y - m, w: n.w + 2 * m, h: n.h + 2 * m };
      // `skin`: a box a line starts or ends at (or any box when squeezing) - its border is not a road
      const skin = { x: n.x - 3, y: n.y - 3, w: n.w + 6, h: n.h + 6 };
      insert({ n, parent: parentOf(n.id), ex, skin, header: false }, ex);
      if (isGroup(n)) {
        const hr = { x: n.x, y: n.y, w: n.w, h: n.headerH || 30 };
        insert({ n, header: true, raw: hr }, hr);
      }
    }
    const inside = (r, x, y) => x > r.x + 0.01 && x < r.x + r.w - 0.01 && y > r.y + 0.01 && y < r.y + r.h - 0.01;
    function blockedAt(x, y, ctx) {
      const list = hash.get(hkey(Math.floor(x / CELL), Math.floor(y / CELL)));
      if (!list) return false;
      for (const ent of list) {
        const n = ent.n;
        if (ent.header) {
          if (ctx.open.has(n.id) && !ctx.noHeader.has(n.id) && inside(ent.raw, x, y)) return true;
          continue;
        }
        if (ctx.open.has(n.id)) continue;
        const active = ent.parent ? ctx.open.has(ent.parent) : ctx.rootOpen;
        if (!active) continue;
        if (inside(ctx.relax || ctx.ends.has(n.id) ? ent.skin : ent.ex, x, y)) return true;
      }
      return false;
    }

    // ---------------- 6. A* with crossing / sharing costs ----------------
    const used = new Map(); // grid edge key -> Set(bundle ids)
    const ekey = (ix, iy, vert) => ((iy * NX + ix) << 1) | (vert ? 1 : 0);
    // search state = (cell, axis of the last move): 2 per cell. Per state: best cost so far and one byte of
    // flags - bits 0-1 direction of the move into the state, bit 2 axis of the previous state, bit 3 closed
    // (weighted A* never reopens an expanded state), bit 4 start state. The previous state follows from
    // the move direction, so no back-pointer array is needed.
    const bestG = new Float32Array(NX * NY * 2).fill(Infinity);
    const meta = new Uint8Array(NX * NY * 2);
    const touched = [];
    // min-heap of (f, state, g at push time) on typed arrays, reused by every search
    const heap = {
      f: new Float64Array(1024), s: new Int32Array(1024), g: new Float32Array(1024), size: 0, lastG: 0,
      clear() { this.size = 0; },
      grow() {
        const n = this.f.length * 2;
        const f = new Float64Array(n), s = new Int32Array(n), g = new Float32Array(n);
        f.set(this.f); s.set(this.s); g.set(this.g);
        this.f = f; this.s = s; this.g = g;
      },
      push(fv, sv, gv) {
        if (this.size === this.f.length) this.grow();
        const F = this.f, S = this.s, Gs = this.g;
        let i = this.size++;
        while (i > 0) {
          const p = (i - 1) >> 1;
          if (F[p] <= fv) break;
          F[i] = F[p]; S[i] = S[p]; Gs[i] = Gs[p];
          i = p;
        }
        F[i] = fv; S[i] = sv; Gs[i] = gv;
      },
      pop() {
        const F = this.f, S = this.s, Gs = this.g;
        const top = S[0];
        this.lastG = Gs[0];
        const n = --this.size;
        if (n > 0) {
          const fv = F[n], sv = S[n], gv = Gs[n];
          let i = 0;
          for (;;) {
            const l = 2 * i + 1;
            if (l >= n) break;
            const m = l + 1 < n && F[l + 1] < F[l] ? l + 1 : l;
            if (F[m] >= fv) break;
            F[i] = F[m]; S[i] = S[m]; Gs[i] = Gs[m];
            i = m;
          }
          F[i] = fv; S[i] = sv; Gs[i] = gv;
        }
        return top;
      },
    };
    // how many cables use each grid edge (saturating): lets most moves skip the Map lookups below
    const usedCnt = new Uint8Array(NX * NY * 2);
    // the only cable on a grid edge (as a number), so the common single-use case needs no Map lookup
    const usedOne = new Uint16Array(NX * NY * 2);
    const bidNum = new Map();
    const bnum = (bid) => { let n = bidNum.get(bid); if (n == null) bidNum.set(bid, (n = (bidNum.size % 65535) + 1)); return n; };
    function usedBy(k, bid, me) {
      const c = usedCnt[k];
      if (!c) return 0;
      if (c === 1) return usedOne[k] === me ? 1 : 2;
      const s = used.get(k); if (!s) return 0; if (s.has(bid)) return s.size > 1 ? 3 : 1; return 2; // 1 mine, 2 others, 3 both
    }
    // blocked-ness of a grid edge for the boxes alone (every box with its full margin): searches with the
    // same open boxes share it. Free stays free whatever the end boxes are; blocked is re-checked, since
    // a line may run closer to its own end boxes.
    const blkStamp = new Uint16Array(NX * NY * 2), blkVal = new Uint8Array(NX * NY * 2);
    let blkGen = 0, blkSig = null;
    const NO_ENDS = new Set();
    function blkContext(ctx) {
      const sig = (ctx.rootOpen ? 'R' : '') + (ctx.relax ? 'X' : '') + [...ctx.open].sort().join('\n') + '|' + [...ctx.noHeader].sort().join('\n');
      if (sig !== blkSig) {
        blkSig = sig;
        if (++blkGen > 65000) { blkStamp.fill(0); blkGen = 1; }
      }
      return Object.assign({}, ctx, { ends: NO_ENDS });
    }
    function edgeBlocked(ek, mx, my, ctx, bare) {
      if (blkStamp[ek] === blkGen) return blkVal[ek] ? blockedAt(mx, my, ctx) : false;
      const b = blockedAt(mx, my, bare);
      blkStamp[ek] = blkGen; blkVal[ek] = b ? 1 : 0;
      return b ? blockedAt(mx, my, ctx) : false;
    }
    // big diagrams: a weighted (greedier) heuristic keeps searches short; small ones stay exact
    const HW = NX * NY > 1.5e6 || vg.edges.length > 1200 ? 2.2 : NX * NY > 4e5 || vg.edges.length > 500 ? 1.4 : 1;
    function astar(s, sdir, g, gdir, ctx) {
      const sx = xi.get(s.x), sy = yi.get(s.y), gx = xi.get(g.x), gy = yi.get(g.y);
      // a hurried search leans hard on the heuristic: a route around the boxes, found fast, beats a
      // straight line through them
      const hw = ctx.greedy ? Math.max(HW, 1.4) * (ctx.greedy > 1 ? 4 : 2) : HW;
      if (sx == null || sy == null || gx == null || gy == null) return null;
      const bare = blkContext(ctx), me = bnum(ctx.bid);
      const ix0 = Math.max(0, lowerIdx(xs, ctx.box.x0)), ix1 = Math.min(NX - 1, lowerIdx(xs, ctx.box.x1 + 0.01) - 1);
      const iy0 = Math.max(0, lowerIdx(ys, ctx.box.y0)), iy1 = Math.min(NY - 1, lowerIdx(ys, ctx.box.y1 + 0.01) - 1);
      heap.clear();
      const st0 = ((sy * NX + sx) << 1) | (sdir >> 1);
      bestG[st0] = 0; touched.push(st0); meta[st0] = 16 | sdir;
      heap.push(hw * (Math.abs(xs[sx] - g.x) + Math.abs(ys[sy] - g.y)), st0, 0);
      let iter = 0, found = -1, goal = null;
      const maxIter = ctx.maxIter || 400000;
      const goals = ctx.goals || null;
      let goalSeen = -1;
      const polish = Math.max(Math.min(20000, maxIter >> 1), maxIter >> 4);
      while (heap.size && iter++ < maxIter) {
        if (goalSeen >= 0 && iter - goalSeen > polish) break; // the target is reached; stop polishing the route
        const st = heap.pop();
        const gcur = bestG[st];
        if (heap.lastG > gcur + 1e-3 || (meta[st] & 8)) { iter--; continue; } // stale entry / already expanded
        meta[st] |= 8;
        const ax = st & 1, cell = st >> 1, cx = cell % NX, cy = (cell - cx) / NX;
        const din = meta[st] & 3; // direction of the move that reached this state (start: the start direction)
        if (cx === gx && cy === gy) { found = st; break; }
        if (goals) { // joining a fan tree: only at a clean T (perpendicular to the branch)
          const gl = goals.get(cell);
          if (gl && (gl.vert ? ax === 0 : ax === 1)) { found = st; goal = gl; break; }
        }
        for (let nd = 0; nd < 4; nd++) {
          if (nd === OPP[din]) continue;
          const nx = cx + DIRV[nd][0], ny = cy + DIRV[nd][1];
          if (nx < ix0 || nx > ix1 || ny < iy0 || ny > iy1) continue;
          const nax = nd >> 1, vert = nax === 1;
          const ek = vert ? ekey(nx, Math.min(cy, ny), true) : ekey(Math.min(cx, nx), ny, false);
          if (edgeBlocked(ek, (xs[cx] + xs[nx]) / 2, (ys[cy] + ys[ny]) / 2, ctx, bare)) continue;
          const len = Math.abs(xs[nx] - xs[cx]) + Math.abs(ys[ny] - ys[cy]);
          const u = usedBy(ek, ctx.bid, me);
          let cost = (u === 1 || u === 3) && !goals ? len * SHARE : len; // tree fans join at a T instead of riding along
          if (u === 2) cost += OVER;
          if (nax !== ax) cost += BEND;
          // crossing a perpendicular line of another bundle at the new point
          if (u !== 1 && u !== 3) {
            const k1 = vert ? (nx > 0 ? ekey(nx - 1, ny, false) : -1) : (ny > 0 ? ekey(nx, ny - 1, true) : -1);
            const k2 = vert ? ekey(nx, ny, false) : ekey(nx, ny, true);
            if (k1 >= 0 && usedCnt[k1] && usedCnt[k2]) {
              if (usedCnt[k1] === 1 && usedCnt[k2] === 1) {
                if (usedOne[k1] === usedOne[k2] && usedOne[k1] !== me) cost += CROSS;
              } else {
                const a1 = used.get(k1), a2 = used.get(k2);
                if (a1 && a2 && !(a1.has(ctx.bid) || a2.has(ctx.bid))) { for (const z of a1) if (a2.has(z)) { cost += CROSS; break; } }
              }
            }
          }
          if (nx === gx && ny === gy && nd !== gdir) cost += BEND * 2;
          const ns = ((ny * NX + nx) << 1) | nax;
          const ng = gcur + cost;
          if (ng >= bestG[ns] || (meta[ns] & 8)) continue;
          if (bestG[ns] === Infinity) touched.push(ns);
          if (goalSeen < 0 && nx === gx && ny === gy) goalSeen = iter;
          bestG[ns] = ng;
          meta[ns] = nd | (ax << 2);
          heap.push(ng + hw * (Math.abs(xs[nx] - g.x) + Math.abs(ys[ny] - g.y)), ns, ng);
        }
      }
      if (found < 0) { // out of time but the target was reached: take the best way in we have
        const base = (gy * NX + gx) << 1;
        const b0 = bestG[base], b1 = bestG[base | 1];
        found = b0 === Infinity && b1 === Infinity ? -1 : b0 <= b1 ? base : base | 1;
      }
      if (ctx.stat) { ctx.stat.it += iter; if (found < 0) ctx.stat.fail = (ctx.stat.fail || 0) + 1; }
      if (found < 0 && B.debug) {
        let best = null, bd = Infinity;
        for (const t of touched) { const cell = t >> 1, cx = cell % NX, cy = (cell - cx) / NX; const dd = Math.abs(xs[cx] - g.x) + Math.abs(ys[cy] - g.y); if (dd < bd) { bd = dd; best = { x: xs[cx], y: ys[cy] }; } }
        B.debug({ what: ctx.what, iter, heap: heap.size, touched: touched.length, closest: best, dist: bd, s, g, gx, gy, sx, sy, box: [ix0, ix1, iy0, iy1] });
      }
      let out = null;
      if (found >= 0) {
        out = [];
        for (let st = found, guard = 0; guard < 1e6; guard++) {
          const cell = st >> 1, cx = cell % NX, cy = (cell - cx) / NX;
          out.push({ x: xs[cx], y: ys[cy] });
          const m = meta[st];
          if (m & 16) break;
          const d = m & 3;
          st = (((cy - DIRV[d][1]) * NX + (cx - DIRV[d][0])) << 1) | ((m >> 2) & 1);
        }
        out.reverse();
        if (goal) out.goal = goal;
      }
      for (const t of touched) { bestG[t] = Infinity; meta[t] = 0; }
      touched.length = 0;
      return out;
    }
    function register(pts, bid) {
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1];
        if (Math.abs(a.y - b.y) < 0.01) {
          const y = yi.get(a.y); if (y == null) continue;
          const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
          let i0 = xi.get(lo), i1 = xi.get(hi);
          if (i0 == null) i0 = lowerIdx(xs, lo);
          if (i1 == null) i1 = lowerIdx(xs, hi) - 1;
          for (let k = i0; k < i1; k++) { const key = ekey(k, y, false); let s = used.get(key); if (!s) used.set(key, (s = new Set())); s.add(bid); usedCnt[key] = Math.min(255, s.size); if (s.size === 1) usedOne[key] = bnum(bid); }
        } else if (Math.abs(a.x - b.x) < 0.01) {
          const x = xi.get(a.x); if (x == null) continue;
          const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
          let j0 = yi.get(lo), j1 = yi.get(hi);
          if (j0 == null) j0 = lowerIdx(ys, lo);
          if (j1 == null) j1 = lowerIdx(ys, hi) - 1;
          for (let k = j0; k < j1; k++) { const key = ekey(x, k, true); let s = used.get(key); if (!s) used.set(key, (s = new Set())); s.add(bid); usedCnt[key] = Math.min(255, s.size); if (s.size === 1) usedOne[key] = bnum(bid); }
        }
      }
    }
    const boxOf = (id) => {
      if (!id) return { x0: bx0, y0: by0, x1: bx1, y1: by1 };
      const n = N.get(id);
      return { x0: n.x, y0: n.y, x1: n.x + n.w, y1: n.y + n.h };
    };
    const quick = (p0, s0, s1, p1, vertFirst) => {
      const mid = vertFirst ? [{ x: s0.x, y: (s0.y + s1.y) / 2 }, { x: s1.x, y: (s0.y + s1.y) / 2 }] : [{ x: (s0.x + s1.x) / 2, y: s0.y }, { x: (s0.x + s1.x) / 2, y: s1.y }];
      return [p0, s0].concat(mid, [s1, p1]);
    };
    let failures = 0;
    const failInfo = [];
    /** Route from point s (leaving in direction sd) to point g (arriving in direction gd). */
    const stats = {};
    function leg(pre, s, sd, g, gd, post, ctx) {
      const tl = Date.now();
      const sk = ctx.what.split(' ')[0];
      const st = stats[sk] || (stats[sk] = { n: 0, ms: 0, it: 0 });
      st.n++;
      ctx.stat = st;
      try { return leg0(pre, s, sd, g, gd, post, ctx); } finally { st.ms += Date.now() - tl; }
    }
    /** Is point p sealed into a small pocket (no way out within `budget` cells)? Cheap flood fill that
     *  spares A* from searching the whole box for a target it can never reach. */
    const seenMark = new Uint8Array(NX * NY);
    function sealed(p, other, ctx, budget) {
      const px = xi.get(p.x), py = yi.get(p.y), ox = xi.get(other.x), oy = yi.get(other.y);
      if (px == null || py == null) return false;
      const ix0 = Math.max(0, lowerIdx(xs, ctx.box.x0)), ix1 = Math.min(NX - 1, lowerIdx(xs, ctx.box.x1 + 0.01) - 1);
      const iy0 = Math.max(0, lowerIdx(ys, ctx.box.y0)), iy1 = Math.min(NY - 1, lowerIdx(ys, ctx.box.y1 + 0.01) - 1);
      const q = [py * NX + px];
      seenMark[q[0]] = 1;
      let res = true;
      for (let h = 0; h < q.length; h++) {
        if (q.length > budget) { res = false; break; }
        const c = q[h], cx = c % NX, cy = (c - cx) / NX;
        if ((cx === ox && cy === oy) || (ctx.goals && ctx.goals.has(c))) { res = false; break; }
        for (let nd = 0; nd < 4; nd++) {
          const nx = cx + DIRV[nd][0], ny = cy + DIRV[nd][1];
          if (nx < ix0 || nx > ix1 || ny < iy0 || ny > iy1) continue;
          const k = ny * NX + nx;
          if (seenMark[k]) continue;
          if (blockedAt((xs[cx] + xs[nx]) / 2, (ys[cy] + ys[ny]) / 2, ctx)) continue;
          seenMark[k] = 1;
          q.push(k);
        }
      }
      for (const k of q) seenMark[k] = 0;
      return res;
    }
    /** Cells in the search window of a context. */
    const windowCells = (ctx) => {
      const ix0 = lowerIdx(xs, ctx.box.x0), ix1 = lowerIdx(xs, ctx.box.x1 + 0.01);
      const iy0 = lowerIdx(ys, ctx.box.y0), iy1 = lowerIdx(ys, ctx.box.y1 + 0.01);
      return Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
    };
    // time budget: a huge diagram must never freeze the page - past the soft limit every search gets a
    // small iteration cap, past the hard one a tiny one (a leg that cannot finish gets a plain route)
    const budget = Object.assign({}, B.budget, opts.budget || {});
    let hurried = 0;
    // a target known to be reachable (one search got there) needs no pocket check again
    const openGoal = new Set();
    function leg0(pre, s, sd, g, gd, post, ctx) {
      const el = Date.now() - t0;
      const late = el > budget.hard ? 2 : el > budget.soft ? 1 : 0;
      if (late) { hurried++; ctx = Object.assign({}, ctx, { greedy: late, maxIter: Math.min(ctx.maxIter || 400000, late > 1 ? 8000 : 30000) }); }
      // a target sealed into a small pocket would make the search comb its whole window first: check
      // that cheaply (only worth it for big windows; a sealed start runs dry on its own)
      const gk = g.x + ',' + g.y + '|' + ctx.box.x0 + ',' + ctx.box.y0;
      const pocket = (c) => !openGoal.has(gk) && windowCells(c) > 60000 && sealed(g, s, c, 1500);
      let mid = pocket(ctx) ? null : astar(s, sd, g, gd, ctx);
      if (mid) openGoal.add(gk);
      if (!mid && B.debug) B.debug({ what: ctx.what, sealedG: sealed(g, s, ctx, 400000), sealedS: sealed(s, g, ctx, 400000) });
      if (!mid) {
        // squeeze: ignore the safety margins around boxes and look a little outside the box
        const b = ctx.box;
        const rctx = Object.assign({}, ctx, { relax: true, maxIter: late ? (late > 1 ? 4000 : 15000) : 150000, box: { x0: b.x0 - 40, y0: b.y0 - 40, x1: b.x1 + 40, y1: b.y1 + 40 } });
        mid = pocket(rctx) ? null : astar(s, sd, g, gd, rctx);
      }
      if (!mid) {
        failures++;
        if (failInfo.length < 40) failInfo.push({ what: ctx.what, s, g, sd, gd, box: ctx.box, ends: [...ctx.ends], open: [...ctx.open], blockedS: !!blockedAt(s.x, s.y, ctx), blockedG: !!blockedAt(g.x, g.y, ctx) });
        return simplify(quick(pre || s, s, g, post || g, sd >= 2));
      }
      const pts = simplify((pre ? [pre] : []).concat(mid, mid.goal ? [] : post ? [post] : []));
      if (mid.goal) pts.goal = mid.goal;
      return pts;
    }

    /** Grid cells strictly inside the segments of a fan piece (not its port stub, not its corners): where
     *  later fans of the same cable may join it. */
    function addSpine(goals, piece, stopAt) {
      const pts = piece.pts;
      for (let k = 1; k + 1 < pts.length; k++) {
        const a = pts[k];
        // a tree's root piece ends in the gateway stub: nothing may join between the stub and the border
        const b = stopAt && k + 2 === pts.length ? stopAt : pts[k + 1];
        const vert = Math.abs(a.x - b.x) < 0.01;
        if (vert) {
          const x = xi.get(a.x); let j0 = yi.get(Math.min(a.y, b.y)), j1 = yi.get(Math.max(a.y, b.y));
          if (x == null || j0 == null || j1 == null) continue;
          for (let j = j0 + 1; j < j1; j++) { const c = j * NX + x; if (!goals.has(c)) goals.set(c, { piece, seg: k, vert: true }); }
        } else {
          const y = yi.get(a.y); let i0 = xi.get(Math.min(a.x, b.x)), i1 = xi.get(Math.max(a.x, b.x));
          if (y == null || i0 == null || i1 == null) continue;
          for (let i = i0 + 1; i < i1; i++) { const c = y * NX + i; if (!goals.has(c)) goals.set(c, { piece, seg: k, vert: false }); }
        }
      }
    }
    /** Full path of a fan piece (port ... gateway) through the pieces it joins, after nudging. */
    function assemblePiece(piece) {
      if (piece.full) return piece.full;
      const own = piece.pts.map((p) => ({ x: p.x, y: p.y }));
      if (!piece.parent) return (piece.full = own);
      const par = piece.parent.piece, j = piece.parent.seg;
      const a = par.pts[j], b = par.pts[j + 1];
      const J = own[own.length - 1];
      if (Math.abs(a.x - b.x) < 0.01) J.x = a.x; else J.y = a.y; // the branch may have been moved into a track
      const rest = assemblePiece(par).slice(j + 1);
      piece.full = own.concat(rest);
      return piece.full;
    }

    // ---------------- 7. route: trunks, then fans, then sibling edges ----------------
    const pieces = []; // {pts, bid}
    const bundleList = [...bundles.values()].sort((p, q) => q.edges.length - p.edges.length);
    /** A tree cable: every loose box routes to the group's gateway, farthest first; later ones stop at
     *  the first clean T with the tree. Target-side trees are routed backwards and reversed later. */
    function routeTree(b) {
      const isA = b.tree === 'A';
      const G = isA ? b.GB : b.GA, gate = isA ? b.gB : b.gA, gout = isA ? b.gBout : b.gAout, side = isA ? b.sideB : b.sideA;
      const leaves = [], seen = new Set();
      for (const e of b.edges) {
        const id = isA ? e.from : e.to;
        if (seen.has(id)) continue;
        seen.add(id);
        const pt = ports.get((isA ? 'S|' : 'D|') + id + '|' + b.id);
        if (pt) leaves.push({ id, pt, d: Math.abs(pt.p.x - gate.x) + Math.abs(pt.p.y - gate.y) });
      }
      leaves.sort((p, q) => q.d - p.d || (p.id < q.id ? -1 : 1));
      const goals = new Map();
      b.treeFan = new Map();
      for (const lf of leaves) {
        const ctx = { what: 'tree ' + lf.id + (isA ? ' > ' : ' < ') + G, open: new Set(b.lca ? [b.lca] : []), rootOpen: !b.lca, ends: new Set([lf.id, G]), noHeader: new Set(), box: boxOf(b.lca), bid: b.id, goals };
        const pts = leg(lf.pt.p, lf.pt.stub, SIDE_DIR[lf.pt.side], gout, OPP[SIDE_DIR[side]], gate, ctx);
        const piece = { pts, parent: pts.goal ? { piece: pts.goal.piece, seg: pts.goal.seg } : null };
        register(pts, b.id);
        addSpine(goals, piece, pts.goal ? null : gout);
        b.treeFan.set(lf.id, piece);
        pieces.push({ pts, bid: b.id, what: ctx.what, piece });
      }
    }
    for (const b of bundleList) {
      if (b.tree) { routeTree(b); continue; }
      const ctx = { what: 'trunk ' + b.GA + ' > ' + b.GB, open: new Set(b.lca ? [b.lca] : []), rootOpen: !b.lca, ends: new Set([b.GA, b.GB]), noHeader: new Set(), box: boxOf(b.lca), bid: b.id };
      let s, sd, pre, g, gd, post;
      if (b.gA) { pre = b.gA; s = b.gAout; sd = SIDE_DIR[b.sideA]; } else { const pt = ports.get('S|' + b.GA + '|' + b.id); pre = pt.p; s = pt.stub; sd = SIDE_DIR[pt.side]; }
      if (b.gB) { post = b.gB; g = b.gBout; gd = OPP[SIDE_DIR[b.sideB]]; } else { const pt = ports.get('D|' + b.GB + '|' + b.id); post = pt.p; g = pt.stub; gd = OPP[SIDE_DIR[pt.side]]; }
      b.trunk = leg(pre, s, sd, g, gd, post, ctx);
      register(b.trunk, b.id);
      pieces.push({ pts: b.trunk, bid: b.id });
    }
    // fans: every box inside a cable's end group joins the cable's gateway. The fan grows as a tree:
    // the farthest box routes to the gateway, every later one only has to reach the tree (clean T joins),
    // so the lines inside a busy folder merge into a few spines instead of many parallel runs.
    for (const b of bundleList) {
      b.srcFan = new Map(); b.dstFan = new Map();
      for (const end of ['src', 'dst']) {
        const isSrc = end === 'src';
        const G = isSrc ? b.GA : b.GB, gate = isSrc ? b.gA : b.gB;
        if (!gate) continue;
        const side = isSrc ? b.sideA : b.sideB;
        const leaves = [];
        const seen = new Set();
        for (const e of b.edges) {
          const id = isSrc ? e.from : e.to;
          if (id === G || seen.has(id)) continue;
          seen.add(id);
          const pt = ports.get((isSrc ? 'S|' : 'D|') + id + '|' + b.id);
          if (pt) leaves.push({ id, pt, chain: isSrc ? e._A : e._B, d: Math.abs(pt.p.x - gate.x) + Math.abs(pt.p.y - gate.y) });
        }
        leaves.sort((p, q) => q.d - p.d);
        const goals = new Map();
        for (const lf of leaves) {
          const ctx = { what: (isSrc ? 'srcfan ' : 'dstfan ') + lf.id + ' > ' + G, open: new Set(lf.chain.slice(1)), rootOpen: false, ends: new Set([lf.id]), noHeader: new Set(side === 'N' ? [G] : []), box: boxOf(G), bid: b.id, goals };
          // destination fans are routed backwards (box -> gateway) and reversed when the paths are assembled
          const pts = leg(lf.pt.p, lf.pt.stub, SIDE_DIR[lf.pt.side], gate, SIDE_DIR[side], null, ctx);
          const piece = { pts, parent: pts.goal ? { piece: pts.goal.piece, seg: pts.goal.seg } : null };
          register(pts, b.id);
          addSpine(goals, piece);
          (isSrc ? b.srcFan : b.dstFan).set(lf.id, piece);
          pieces.push({ pts, bid: b.id, what: ctx.what, piece });
        }
      }
    }
    for (const it of intra) {
      const e = it.e;
      const ps = ports.get('I|' + e.id), pt = ports.get('T|' + e.to + '|' + it.sb);
      const ctx = { what: 'intra ' + e.from + ' > ' + e.to, open: new Set(it.lca ? [it.lca] : []), rootOpen: !it.lca, ends: new Set([e.from, e.to]), noHeader: new Set(), box: boxOf(it.lca), bid: e.bundle };
      it.pts = leg(ps.p, ps.stub, SIDE_DIR[ps.side], pt.stub, OPP[SIDE_DIR[pt.side]], pt.p, ctx);
      register(it.pts, e.bundle);
      pieces.push({ pts: it.pts, bid: e.bundle });
    }
    for (const u of ups) { // child -> its container's title bar (routed upwards, reversed for container -> child)
      const pt = ports.get('U|' + u.e.id);
      const chain = chainOf(u.child);
      const ctx = { what: 'up ' + u.child + ' ^ ' + u.C.id, open: new Set(chain.slice(1, chain.indexOf(u.C.id) + 1)), rootOpen: false, ends: new Set([u.child]), noHeader: new Set(), box: boxOf(u.C.id), bid: u.e.bundle };
      u.pts = leg(pt.p, pt.stub, SIDE_DIR.N, u.T, SIDE_DIR.N, null, ctx);
      register(u.pts, u.e.bundle);
      pieces.push({ pts: u.pts, bid: u.e.bundle });
    }

    // ---------------- 8. spread cables that share a channel into tracks ----------------
    // a cable carrying several kinds of links is drawn as a ribbon: one lane per kind
    const PRIO = (GF.analyzer && GF.analyzer.EDGE_TYPE) || {};
    const lanesOf = new Map(); // bundle id -> [types]
    const laneEdges = new Map();
    for (const e of vg.edges) {
      if (!e.bundle) continue;
      let a = laneEdges.get(e.bundle);
      if (!a) laneEdges.set(e.bundle, (a = []));
      a.push(e);
    }
    for (const [bid, list] of laneEdges) {
      const types = [...new Set(list.map((e) => e.type))].sort((p, q) => ((PRIO[q] || {}).prio || 0) - ((PRIO[p] || {}).prio || 0));
      lanesOf.set(bid, types);
    }
    if (B.keepPieces) for (const pc of pieces) pc.raw = pc.pts.map((p) => [p.x, p.y]);
    const room = roomFinder(vg);
    nudge(pieces, (bid) => Math.max(0, ((lanesOf.get(bid) || []).length - 1) * LANE), room);

    // ---------------- 9. assemble edge paths ----------------
    const join = (...parts) => {
      const out = [];
      for (const part of parts) for (const p of part || []) {
        const l = out[out.length - 1];
        if (l && Math.abs(l.x - p.x) < 0.01 && Math.abs(l.y - p.y) < 0.01) continue;
        out.push({ x: p.x, y: p.y });
      }
      return simplify(out);
    };
    vg.bundles = [];
    for (const b of bundleList) {
      for (const e of b.edges) {
        const sp = b.gA && b.srcFan.get(e.from), dp = b.gB && b.dstFan.get(e.to);
        if (b.tree === 'A') { const tp = b.treeFan.get(e.from); e.points = join(tp ? assemblePiece(tp) : null, dp ? assemblePiece(dp).slice().reverse() : null); }
        else if (b.tree === 'B') { const tp = b.treeFan.get(e.to); e.points = join(sp ? assemblePiece(sp) : null, tp ? assemblePiece(tp).slice().reverse() : null); }
        else e.points = join(sp ? assemblePiece(sp) : null, b.trunk, dp ? assemblePiece(dp).slice().reverse() : null);
        e.rerouted = true;
      }
      if (b.edges.length < 2) continue;
      const rec = { id: b.id, from: b.GA, to: b.GB, n: b.edges.length, edges: b.edges.map((e) => e.id) };
      if (b.tree) { // the halo follows every branch of the tree
        rec.paths = [...b.treeFan.values()].map((pc) => assemblePiece(pc).slice(0, pc.pts.length).map((p) => ({ x: p.x, y: p.y })));
        rec.points = rec.paths[0] || [];
      } else rec.points = b.trunk.map((p) => ({ x: p.x, y: p.y }));
      vg.bundles.push(rec);
    }
    for (const it of intra) { it.e.points = it.pts.map((p) => ({ x: p.x, y: p.y })); it.e.rerouted = true; }
    for (const u of ups) { const pts = u.pts.map((p) => ({ x: p.x, y: p.y })); u.e.points = u.toC ? pts : pts.reverse(); u.e.rerouted = true; }
    let cuts = null; // built on first use
    for (const [bid, list] of laneEdges) {
      const types = lanesOf.get(bid);
      if (!types || types.length < 2) continue;
      for (const e of list) {
        const k = types.indexOf(e.type);
        const d = (k - (types.length - 1) / 2) * LANE;
        if (!e.points) continue;
        // a lane must not be pushed into a box the routed line kept clear of: narrower lane, else the line itself
        const hw = ((types.length - 1) / 2) * LANE;
        let np = offsetPath(e.points, d, room, hw);
        if (!cuts) cuts = boxCutter(vg);
        if (cuts(np, e.from, e.to) && !cuts(e.points, e.from, e.to)) {
          np = offsetPath(e.points, d / 2, room, hw / 2);
          if (cuts(np, e.from, e.to)) np = simplify(e.points);
        }
        e.points = np;
      }
    }
    for (const e of vg.edges) { delete e._A; delete e._B; }
    vg.routeMs = Date.now() - t0;
    vg.routeFailures = failures;
    vg.routeFailInfo = failInfo;
    vg.routeHurried = hurried;
    vg.routeStats = Object.assign(stats, { grid: NX + 'x' + NY, hurried, thin });
    if (B.keepPieces) vg._pieces = pieces;
    return true;
  };

  function simplify(pts) {
    const out = [];
    for (const p of pts) {
      const l = out[out.length - 1];
      if (l && Math.abs(l.x - p.x) < 0.01 && Math.abs(l.y - p.y) < 0.01) continue;
      out.push({ x: p.x, y: p.y });
      while (out.length >= 3) {
        const a = out[out.length - 3], b = out[out.length - 2], c = out[out.length - 1];
        if ((Math.abs(a.x - b.x) < 0.01 && Math.abs(b.x - c.x) < 0.01) || (Math.abs(a.y - b.y) < 0.01 && Math.abs(b.y - c.y) < 0.01)) out.splice(out.length - 2, 1);
        else break;
      }
    }
    return out;
  }

  /** Shift a path sideways (left of travel) by d - its lane in a ribbon `hw` wide on each side of the
   *  routed line - keeping the first and last segments on their ports. With `room`, the whole ribbon
   *  keeps 3px off boxes: it slides away from a near wall, and squeezes where the channel is too narrow. */
  function offsetPath(pts, d, room, hw) {
    pts = simplify(pts); // collinear or repeated points would get two different offsets
    const n = pts.length;
    if (n < 4 || (!d && !hw)) return pts;
    hw = Math.max(hw || 0, Math.abs(d));
    const out = pts.map((p) => ({ x: p.x, y: p.y }));
    const fit = (vert, c, lo, hi, off) => {
      if (!room) return c + off;
      const [L, R] = room(vert, c, lo, hi);
      const a = L + 3, b = R - 3;
      if (b - a < 0) return c; // no room for a ribbon: the lanes merge
      if (b - a < 2 * hw) return (a + b) / 2 + (off * (b - a)) / (2 * hw);
      return Math.min(Math.max(c, a + hw), b - hw) + off;
    };
    for (let i = 1; i + 2 < n; i++) {
      const a = pts[i], b = pts[i + 1];
      if (Math.abs(a.y - b.y) < 0.01) {
        const y = fit(false, a.y, Math.min(a.x, b.x), Math.max(a.x, b.x), b.x > a.x ? -d : d);
        out[i].y = y; out[i + 1].y = y;
      } else if (Math.abs(a.x - b.x) < 0.01) {
        const x = fit(true, a.x, Math.min(a.y, b.y), Math.max(a.y, b.y), b.y > a.y ? d : -d);
        out[i].x = x; out[i + 1].x = x;
      }
    }
    // a corner whose two segments landed on different tracks gets a small elbow, never a slant
    const fixed = [out[0]];
    for (let i = 1; i < n; i++) {
      const p = fixed[fixed.length - 1], q = out[i];
      if (Math.abs(p.x - q.x) > 0.01 && Math.abs(p.y - q.y) > 0.01) {
        const prevVert = fixed.length > 1 && Math.abs(fixed[fixed.length - 2].x - p.x) < 0.01;
        fixed.push(prevVert ? { x: p.x, y: q.y } : { x: q.x, y: p.y });
      }
      fixed.push(q);
    }
    return fixed;
  }

  /** Does a polyline cut through a leaf box other than its own two ends? (boxes bucketed in 256 px cells) */
  function boxCutter(vg) {
    const S = 256, cells = new Map();
    for (const n of vg.nodes.values()) {
      if (n.x == null || isGroup(n)) continue;
      for (let cx = Math.floor(n.x / S); cx <= Math.floor((n.x + n.w) / S); cx++) {
        for (let cy = Math.floor(n.y / S); cy <= Math.floor((n.y + n.h) / S); cy++) {
          const k = cx * 100003 + cy;
          let a = cells.get(k);
          if (!a) cells.set(k, (a = []));
          a.push(n);
        }
      }
    }
    return (pts, skipA, skipB) => {
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1];
        const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
        for (let cx = Math.floor(x0 / S); cx <= Math.floor(x1 / S); cx++) {
          for (let cy = Math.floor(y0 / S); cy <= Math.floor(y1 / S); cy++) {
            const list = cells.get(cx * 100003 + cy);
            if (list) for (const n of list) if (n.id !== skipA && n.id !== skipB && x1 > n.x + 1 && x0 < n.x + n.w - 1 && y1 > n.y + 1 && y0 < n.y + n.h - 1) return true;
          }
        }
      }
      return false;
    };
  }

  /** Free space beside a segment: the nearest box sides / group borders / title bands on either side. */
  function roomFinder(vg) {
    const V = [], H = []; // walls: [c, lo, hi]
    for (const n of vg.nodes.values()) {
      if (n.x == null) continue;
      const x0 = n.x, x1 = n.x + n.w, y0 = n.y, y1 = n.y + n.h;
      V.push([x0, y0, y1], [x1, y0, y1]);
      H.push([y0, x0, x1], [y1, x0, x1]);
      if (isGroup(n) && n.headerH) H.push([y0 + n.headerH, x0, x1]);
    }
    return (vert, c, lo, hi) => {
      let L = -Infinity, R = Infinity;
      for (const w of vert ? V : H) {
        if (w[2] <= lo + 0.5 || w[1] >= hi - 0.5) continue;
        if (w[0] < c - 0.5) { if (w[0] > L) L = w[0]; } else if (w[0] > c + 0.5) { if (w[0] < R) R = w[0]; }
      }
      return [L, R];
    };
  }

  /** Spread apart collinear overlapping segments that belong to different bundles (ribbons keep their width),
   *  squeezing the tracks when the channel is narrow so no line is pushed into a box. */
  function nudge(pieces, widthOf, room) {
    const segs = [];
    for (const pc of pieces) {
      const pts = pc.pts;
      for (let i = 1; i < pts.length - 2; i++) { // never the first / last segment (ports, gateways)
        const a = pts[i], b = pts[i + 1];
        const prev = pts[i - 1], next = pts[i + 2];
        if (Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) > 0.01) segs.push({ pc, i, vert: true, c: a.x, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y), key: (prev.x - a.x) + (next.x - b.x) });
        else if (Math.abs(a.y - b.y) < 0.01 && Math.abs(a.x - b.x) > 0.01) segs.push({ pc, i, vert: false, c: a.y, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x), key: (prev.y - a.y) + (next.y - b.y) });
      }
    }
    const groups = new Map();
    for (const s of segs) {
      const k = (s.vert ? 'v' : 'h') + Math.round(s.c * 2);
      let a = groups.get(k);
      if (!a) groups.set(k, (a = []));
      a.push(s);
    }
    const moves = [];
    for (const arr of groups.values()) {
      if (arr.length < 2) continue;
      arr.sort((p, q) => p.lo - q.lo);
      let cluster = [arr[0]], hi = arr[0].hi;
      const flush = () => {
        const byB = new Map();
        for (const s of cluster) { let a = byB.get(s.pc.bid); if (!a) byB.set(s.pc.bid, (a = [])); a.push(s); }
        if (byB.size < 2) return;
        const order = [...byB.entries()].map(([bid, list]) => ({ bid, list, w: widthOf ? widthOf(bid) : 0, key: list.reduce((acc, s) => acc + Math.sign(s.key) * Math.min(1, Math.abs(s.key) / 40), 0) / list.length }));
        order.sort((p, q) => p.key - q.key || (p.bid < q.bid ? -1 : 1));
        let total = order.reduce((a, o) => a + o.w, 0) + (order.length - 1) * TRACK;
        let scale = 1, start = -total / 2;
        if (room) {
          const c0 = cluster[0].c, vert = cluster[0].vert;
          let lo = Infinity, hi2 = -Infinity;
          for (const s of cluster) { lo = Math.min(lo, s.lo); hi2 = Math.max(hi2, s.hi); }
          const [L, R] = room(vert, c0, lo, hi2);
          const lowB = L + 3 - c0, highB = R - 3 - c0; // offsets must stay inside (lowB, highB)
          const avail = highB - lowB;
          if (avail <= 0) return;
          if (total > avail) { scale = avail / total; total = avail; }
          start = Math.min(Math.max(-total / 2, lowB), highB - total);
        }
        let at = start;
        for (const o of order) {
          const w = o.w * scale;
          const off = at + w / 2;
          at += w + TRACK * scale;
          if (Math.abs(off) > 0.01) for (const s of o.list) moves.push([s, off]);
        }
      };
      for (let k = 1; k < arr.length; k++) {
        if (arr[k].lo < hi - 0.5) { cluster.push(arr[k]); hi = Math.max(hi, arr[k].hi); } else { flush(); cluster = [arr[k]]; hi = arr[k].hi; }
      }
      flush();
    }
    for (const [s, off] of moves) {
      const a = s.pc.pts[s.i], b = s.pc.pts[s.i + 1];
      if (s.vert) { a.x += off; b.x += off; } else { a.y += off; b.y += off; }
    }
  }

  B._simplify = simplify;
})(typeof window !== 'undefined' ? window : globalThis);
