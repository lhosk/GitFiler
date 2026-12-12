/* GitFiler - layout.
 * ELK (layered, orthogonal edges, nested boxes) running in a Blob Web Worker (works from file://),
 * with a main-thread fallback. The view graph gets absolute x/y/w/h for every node and a polyline
 * for every edge. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;

  const LY = GF.layout = {};
  const ALGOS = ['layered', 'stress', 'mrtree', 'radial', 'force', 'disco', 'sporeOverlap', 'sporeCompaction', 'rectpacking'];

  // ------------------------------------------------------------------------------------------
  // ELK runner
  // ------------------------------------------------------------------------------------------
  let engine = null; // {post(msg), kind}
  let seq = 0;
  const pending = new Map();

  function onMessage(ev) {
    const d = ev.data || {};
    const p = pending.get(d.id);
    if (!p) return;
    pending.delete(d.id);
    if (d.error) p.reject(d.error instanceof Error ? d.error : new Error(String(d.error && d.error.message ? d.error.message : JSON.stringify(d.error))));
    else p.resolve(d.data);
  }

  function startMainThread() {
    const m = { exports: {} };
    root.GF_ELK_WORKER_FN(m, m.exports);
    const fake = new m.exports.Worker();
    fake.onmessage = onMessage;
    engine = { kind: 'main', post: (msg) => fake.postMessage(msg), terminate() {} };
    return registerAlgos();
  }

  function startWorker() {
    const src = '(' + root.GF_ELK_WORKER_FN.toString() + ')();';
    const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
    const w = new Worker(url);
    w.onmessage = onMessage;
    engine = { kind: 'worker', post: (msg) => w.postMessage(msg), terminate: () => w.terminate(), worker: w };
    return new Promise((resolve, reject) => {
      let settled = false;
      w.onerror = (e) => {
        if (!settled) { settled = true; reject(new Error('worker failed: ' + (e && e.message))); }
      };
      registerAlgos().then((v) => { settled = true; resolve(v); }, (e) => { settled = true; reject(e); });
      setTimeout(() => { if (!settled) { settled = true; reject(new Error('worker timeout')); } }, 15000);
    });
  }

  function send(msg) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      engine.post(Object.assign({ id }, msg));
    });
  }
  function registerAlgos() { return send({ cmd: 'register', algorithms: ALGOS }); }

  let ready = null;
  function ensureEngine() {
    if (ready) return ready;
    ready = (async () => {
      if (!root.GF_ELK_WORKER_FN) throw new Error('ELK is missing (vendor/elk-worker-fn.js did not load)');
      if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && !LY.forceMainThread) {
        try { await startWorker(); return engine.kind; } catch (e) {
          if (engine && engine.terminate) engine.terminate();
          for (const [, p] of pending) p.reject(e);
          pending.clear();
          console.warn('[GitFiler] ELK worker unavailable, running layout on the main thread:', e.message);
        }
      }
      await startMainThread();
      return engine.kind;
    })();
    return ready;
  }
  LY.engineKind = () => (engine ? engine.kind : 'none');

  /** Raw ELK call. Restarts the worker if a layout is cancelled. */
  LY.elk = async function (graph, signal) {
    await ensureEngine();
    if (signal && signal.aborted) throw abortErr();
    const p = send({ cmd: 'layout', graph, layoutOptions: {}, options: {} });
    if (!signal) return p;
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        // a running ELK job cannot be interrupted: kill the worker and start a fresh one next time
        if (engine && engine.kind === 'worker') { engine.terminate(); engine = null; ready = null; for (const [, q] of pending) q.reject(abortErr()); pending.clear(); }
        reject(abortErr());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      p.then((v) => { signal.removeEventListener('abort', onAbort); resolve(v); }, (e) => { signal.removeEventListener('abort', onAbort); reject(e); });
    });
  };
  function abortErr() { const e = new Error('Cancelled'); e.name = 'AbortError'; return e; }

  // ------------------------------------------------------------------------------------------
  // View graph -> ELK graph
  // ------------------------------------------------------------------------------------------
  LY.defaults = function () {
    return {
      direction: 'RIGHT', // RIGHT | DOWN | LEFT | UP
      edgeRouting: 'ORTHOGONAL', // ORTHOGONAL | SPLINES | POLYLINE
      spacing: 1, // multiplier
      layerSpacing: 1, // multiplier for the gap between columns/rows
      thoroughness: 10,
      mergeEdges: false,
      nodePlacement: 'BRANDES_KOEPF', // BRANDES_KOEPF | NETWORK_SIMPLEX | LINEAR_SEGMENTS | SIMPLE
      compactComponents: true,
      modelOrder: true,
      bundle: true, // boxed views: re-route edges as cables between boxes (js/graph/bundler.js)
    };
  };

  /**
   * Boxed views whose lines are drawn by our bundler: every box lays out only its own children, so a box
   * holding many unrelated items becomes a compact grid instead of one tall column. The links are lifted
   * to "proxy" links between the two boxes that sit side by side, so related boxes still end up next to
   * each other. ELK draws no lines here: js/graph/bundler.js routes them all afterwards.
   */
  function buildElkBoxes(vg, o) {
    const s = o.spacing || 1, ls = o.layerSpacing || 1;
    const dir = o.direction || 'RIGHT';
    const horiz = dir === 'RIGHT' || dir === 'LEFT';
    const common = {
      'elk.algorithm': 'layered',
      'elk.direction': dir,
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.hierarchyHandling': 'SEPARATE_CHILDREN',
      'elk.layered.thoroughness': String(o.thoroughness || 10),
      'elk.layered.nodePlacement.strategy': o.nodePlacement || 'BRANDES_KOEPF',
      'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.layered.mergeEdges': 'true',
      'elk.layered.feedbackEdges': 'true',
      'elk.separateConnectedComponents': 'true',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.layered.considerModelOrder.components': 'MODEL_ORDER',
    };
    // lift every link to the pair of boxes side by side under the link's lowest common box
    const parent = (id) => { const n = vg.nodes.get(id); return n ? n.parent || null : null; };
    const chain = (id) => { const out = []; for (let c = id; c; c = parent(c)) out.unshift(c); return out; };
    const lifted = new Map(); // container id ('' = top level) -> Map('A>B' -> {a, b, n})
    for (const e of vg.edges) {
      if (!vg.nodes.has(e.from) || !vg.nodes.has(e.to)) continue;
      const ca = chain(e.from), cb = chain(e.to);
      let i = 0;
      while (i < ca.length && i < cb.length && ca[i] === cb[i]) i++;
      if (i >= ca.length || i >= cb.length) continue; // a box linked to something inside itself
      const lca = i ? ca[i - 1] : '';
      let m = lifted.get(lca);
      if (!m) lifted.set(lca, (m = new Map()));
      const k = ca[i] + '>' + cb[i];
      const cur = m.get(k);
      if (cur) cur.n += e.weight || 1; else m.set(k, { a: ca[i], b: cb[i], n: e.weight || 1 });
    }
    let pid = 0;
    const proxies = (cid) => {
      const m = lifted.get(cid);
      if (!m) return [];
      const out = [];
      for (const v of m.values()) {
        const back = m.get(v.b + '>' + v.a);
        if (back && (back.n > v.n || (back.n === v.n && v.b < v.a))) continue; // two-way: keep the heavier direction
        const ed = { id: '__p' + ++pid, sources: [v.a], targets: [v.b] };
        if (v.n > 1) { const w = String(Math.min(30, Math.round(v.n))); ed.layoutOptions = { 'elk.layered.priority.shortness': w, 'elk.layered.priority.direction': w }; }
        out.push(ed);
      }
      return out;
    };
    // Long columns are wrapped: at most `perLayer` items per column (per row when the flow goes down).
    // Items without links between them are packed in rows by ELK; `aspect` sets that row width.
    const MAXCOL = 700 * s, MAXROW = 1300 * s;
    const packing = (kids, gapNode, gapComp) => {
      const n = kids.length;
      if (n < 4) return null;
      let w = 0, h = 0, area = 0;
      for (const k of kids) { const kw = k._w || k.userW || k.w || 160, kh = k.userH || k.h || 40; w = Math.max(w, kw); h += kh; area += kw * kh; }
      h /= n;
      const across = (horiz ? h : w) + gapNode;
      const perLayer = Math.max(3, Math.floor(((horiz ? MAXCOL : MAXROW) + gapNode) / across));
      // rows of k free items: about perLayer tall (horiz) or perLayer wide (down)
      const k = horiz ? Math.max(1, Math.ceil(n / Math.max(1, Math.floor((MAXCOL + gapComp) / (h + gapComp))))) : Math.min(n, perLayer);
      const rowW = k * w + (k - 1) * gapComp + gapComp / 2;
      return { bound: n > perLayer ? perLayer : 0, aspect: Math.max(0.2, rowW / Math.sqrt(area)), perLayer, w, h };
    };
    /** Size of the tallest layer ELK is likely to build (network simplex, one component at a time):
     *  longest path to a sink, sinks pulled next to their nearest caller. */
    const tallestLayer = (ids, links) => {
      const idx = new Map(ids.map((id, i) => [id, i]));
      const n = ids.length;
      const out = Array.from({ length: n }, () => []), inc = Array.from({ length: n }, () => []);
      const comp = new Int32Array(n).map((_, i) => i);
      const find = (x) => { while (comp[x] !== x) { comp[x] = comp[comp[x]]; x = comp[x]; } return x; };
      for (const l of links) {
        const a = idx.get(l.sources[0]), b = idx.get(l.targets[0]);
        if (a == null || b == null || a === b) continue;
        out[a].push(b); inc[b].push(a);
        comp[find(a)] = find(b);
      }
      const L = new Int32Array(n).fill(-1), state = new Uint8Array(n);
      for (let s0 = 0; s0 < n; s0++) {
        if (state[s0]) continue;
        const stack = [[s0, 0]];
        state[s0] = 1;
        while (stack.length) {
          const top = stack[stack.length - 1], v = top[0];
          if (top[1] < out[v].length) { const w = out[v][top[1]++]; if (!state[w]) { state[w] = 1; stack.push([w, 0]); } continue; }
          let d = 0;
          for (const w of out[v]) if (L[w] >= 0) d = Math.max(d, L[w] + 1); // a back edge (cycle) has no length yet: ignored
          L[v] = d; state[v] = 2; stack.pop();
        }
      }
      for (let v = 0; v < n; v++) if (!out[v].length && inc[v].length) { let m = Infinity; for (const u of inc[v]) m = Math.min(m, L[u]); L[v] = Math.max(0, m - 1); }
      const count = new Map();
      let best = 0;
      for (let v = 0; v < n; v++) {
        if (!out[v].length && !inc[v].length) continue; // a lone item is its own component
        const k = find(v) * 4096 + L[v];
        const c = (count.get(k) || 0) + 1;
        count.set(k, c);
        if (c > best) best = c;
      }
      return best;
    };
    /** A very tall layer (a helper used by hundreds of tests) is split into side-by-side sub-columns by
     *  ELK's layer unzipping - far cheaper than a bounded layering, and without long detour edges.
     *  Returns the number of sub-columns (0 = leave the layers alone). */
    const unzipSplit = (ids, links, pk, gapNode, gapLayer) => {
      if (!pk || ids.length < 24) return 0;
      const c = tallestLayer(ids, links);
      if (c < Math.max(16, pk.perLayer * 1.5)) return 0;
      const A = 1.5;
      const s2 = horiz ? (A * c * (pk.h + gapNode)) / (pk.w + gapLayer) : (c * (pk.w + gapNode)) / (A * (pk.h + gapLayer));
      return Math.max(2, Math.min(40, Math.ceil(c / 3), Math.round(Math.sqrt(s2))));
    };
    const mk = (id) => {
      const n = vg.nodes.get(id);
      const e = { id };
      if (!(n.isGroup && n.children.length)) {
        e.width = n._w || n.userW || n.w;
        e.height = n.userH || n.h;
        return e;
      }
      const kids = n.children.map((c) => vg.nodes.get(c)).filter(Boolean);
      const leaves = kids.filter((k) => !(k.isGroup && k.children.length));
      const leafy = leaves.length === kids.length;
      // one width per box of items: columns line up like a table
      if (leaves.length > 1 && o.evenWidths !== false) {
        const W = Math.max(...leaves.map((k) => k.w || 0));
        for (const k of leaves) if (!k.userW && k.w && W - k.w < 260 * s) k._w = W;
      }
      const inner = n.type === 'file' || n.classBox;
      const hp = Math.round((n.headerH || 30) + 8 * s);
      const gp = Math.round(12 * s);
      if (n._pack) { // too wide in columns (see LY.compact): rows instead, the lines are drawn later anyway
        e.layoutOptions = {
          'elk.algorithm': 'rectpacking',
          'elk.aspectRatio': String(LY.PACK.aspect),
          'elk.rectpacking.widthApproximation.optimizationGoal': 'MAX_SCALE_DRIVEN',
          'elk.spacing.nodeNode': String(Math.round((leafy ? 40 : 60) * s)),
          'elk.padding': '[top=' + hp + ',left=' + gp + ',bottom=' + gp + ',right=' + gp + ']',
          'elk.nodeSize.constraints': 'MINIMUM_SIZE',
          'elk.nodeSize.minimum': '(' + Math.max(80, n.minW || 80) + ',' + (hp + 30) + ')',
        };
        e.children = n.children.map(mk);
        e.edges = [];
        return e;
      }
      const gapNode = Math.round((inner ? 14 : 18) * s);
      const gapLayer = Math.round((leafy ? 48 : 60) * s * ls);
      const gapComp = Math.round((inner ? 16 : 20) * s);
      e.layoutOptions = Object.assign({}, common, {
        'elk.padding': '[top=' + hp + ',left=' + gp + ',bottom=' + gp + ',right=' + gp + ']',
        'elk.nodeSize.constraints': 'MINIMUM_SIZE',
        'elk.nodeSize.minimum': '(' + Math.max(80, n.minW || 80) + ',' + (hp + 30) + ')',
        'elk.spacing.nodeNode': String(gapNode),
        'elk.layered.spacing.nodeNodeBetweenLayers': String(gapLayer),
        'elk.spacing.componentComponent': String(gapComp),
        'elk.aspectRatio': '1.4',
      });
      // a box holding hundreds of items, or a dense web of links: keeping the source order costs ELK 5-12x
      // the time (5 s for 750 items, 2 s for 55 items with 200 links), and fewer crossing sweeps suffice
      const links = proxies(id);
      if (kids.length > 150 || kids.length * links.length > 4000) {
        e.layoutOptions['elk.layered.considerModelOrder.strategy'] = 'NONE';
        e.layoutOptions['elk.layered.considerModelOrder.components'] = 'NONE';
        e.layoutOptions['elk.layered.thoroughness'] = String(Math.min(o.thoroughness || 10, 3));
      }
      const pk = leafy ? packing(kids, gapNode, gapComp) : null;
      const split = unzipSplit(n.children, links, pk || packing(leaves, gapNode, gapComp), gapNode, gapLayer);
      if (pk) {
        e.layoutOptions['elk.aspectRatio'] = String(+pk.aspect.toFixed(3));
        if (pk.bound && !split) {
          e.layoutOptions['elk.layered.layering.strategy'] = 'COFFMAN_GRAHAM';
          e.layoutOptions['elk.layered.layering.coffmanGraham.layerBound'] = String(pk.bound);
        }
      }
      e.children = n.children.map(mk);
      e.edges = links;
      if (split) unzip(e, split);
      return e;
    };
    const unzip = (e, split) => {
      e.layoutOptions['elk.layered.layerUnzipping.strategy'] = 'ALTERNATING';
      for (const c of e.children) c.layoutOptions = Object.assign({}, c.layoutOptions || {}, { 'elk.layered.layerUnzipping.layerSplit': String(split) });
    };
    const rootKids = vg.roots.map((r) => vg.nodes.get(r)).filter(Boolean);
    const rootOpts = Object.assign({}, common, {
      'elk.json.edgeCoords': 'ROOT',
      'elk.json.shapeCoords': 'ROOT',
      'elk.spacing.nodeNode': String(Math.round(36 * s)),
      'elk.layered.spacing.nodeNodeBetweenLayers': String(Math.round(76 * s * ls)),
      'elk.spacing.componentComponent': String(Math.round(56 * s)),
      'elk.aspectRatio': '1.6',
      'elk.padding': '[top=20,left=20,bottom=20,right=20]',
    });
    const children = vg.roots.map(mk);
    const rootLinks = proxies('');
    let rootSplit = 0;
    if (rootKids.every((k) => !(k.isGroup && k.children.length))) {
      // a flat graph (no boxes): wrap long columns, spread with room for the lines
      rootOpts['elk.spacing.nodeNode'] = String(Math.round(26 * s));
      rootOpts['elk.layered.spacing.nodeNodeBetweenLayers'] = String(Math.round(90 * s * ls));
      rootOpts['elk.spacing.componentComponent'] = String(Math.round(40 * s));
      const pk = packing(rootKids, 26 * s, 40 * s);
      rootSplit = unzipSplit(vg.roots, rootLinks, pk, 26 * s, 90 * s * ls);
      if (pk) {
        rootOpts['elk.aspectRatio'] = String(+Math.max(pk.aspect, 1).toFixed(3));
        if (pk.bound && !rootSplit) {
          rootOpts['elk.layered.layering.strategy'] = 'COFFMAN_GRAHAM';
          rootOpts['elk.layered.layering.coffmanGraham.layerBound'] = String(Math.max(pk.bound, Math.round(Math.sqrt(rootKids.length) * 1.3)));
        }
      }
    }
    if (rootKids.length > 150 || rootKids.length * rootLinks.length > 4000) {
      rootOpts['elk.layered.considerModelOrder.strategy'] = 'NONE';
      rootOpts['elk.layered.considerModelOrder.components'] = 'NONE';
      rootOpts['elk.layered.thoroughness'] = String(Math.min(o.thoroughness || 10, 3));
    }
    const root = { id: '__root', layoutOptions: rootOpts, children, edges: rootLinks, _boxes: true };
    if (rootSplit) unzip(root, rootSplit);
    return root;
  }

  function buildElk(vg, o) {
    // boxed views keep the compact box layout whatever the line style: cables (right angles) or direct lines (straight / curved)
    const routing = o.edgeRouting || 'ORTHOGONAL';
    const direct = routing === 'POLYLINE' || routing === 'SPLINES';
    if (o.compactBoxes !== false && GF.bundler && GF.bundler.applies(vg) && (direct || routing === 'ORTHOGONAL' && o.bundle !== false)) return buildElkBoxes(vg, o);
    const s = o.spacing || 1;
    const ls = o.layerSpacing || 1;
    const big = vg.nodes.size > 1200;
    const pad = Math.round(14 * s);
    const bundling = o.bundle !== false && GF.bundler && GF.bundler.applies(vg);
    const rootOpts = {
      'elk.algorithm': 'layered',
      'elk.direction': o.direction || 'RIGHT',
      'elk.edgeRouting': o.edgeRouting || 'ORTHOGONAL',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.json.edgeCoords': 'ROOT',
      'elk.json.shapeCoords': 'ROOT',
      'elk.spacing.nodeNode': String(Math.round(22 * s)),
      'elk.layered.spacing.nodeNodeBetweenLayers': String(Math.round(64 * s * ls)),
      'elk.spacing.edgeEdge': String(Math.round(9 * s)),
      'elk.spacing.edgeNode': String(Math.round(16 * s)),
      'elk.layered.spacing.edgeEdgeBetweenLayers': String(Math.round(9 * s)),
      'elk.layered.spacing.edgeNodeBetweenLayers': String(Math.round(18 * s)),
      'elk.spacing.componentComponent': String(Math.round(48 * s)),
      'elk.layered.thoroughness': String(big ? 2 : (o.thoroughness || 10)),
      'elk.layered.nodePlacement.strategy': o.nodePlacement || 'BRANDES_KOEPF',
      'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.layered.mergeEdges': o.mergeEdges || bundling ? 'true' : 'false',
      'elk.layered.feedbackEdges': 'true',
      'elk.separateConnectedComponents': 'true',
      'elk.layered.compaction.connectedComponents': o.compactComponents ? 'true' : 'false',
      'elk.layered.compaction.postCompaction.strategy': 'EDGE_LENGTH',
      'elk.layered.unnecessaryBendpoints': 'false',
      'elk.layered.edgeRouting.selfLoopDistribution': 'EQUALLY',
      'elk.padding': '[top=' + pad + ',left=' + pad + ',bottom=' + pad + ',right=' + pad + ']',
    };
    if (o.modelOrder) rootOpts['elk.layered.considerModelOrder.strategy'] = 'NODES_AND_EDGES';
    if (bundling) {
      // our own router draws the lines: leave wider channels between top-level boxes for the cables
      rootOpts['elk.spacing.nodeNode'] = String(Math.round(34 * s));
      rootOpts['elk.layered.spacing.nodeNodeBetweenLayers'] = String(Math.round(72 * s * ls));
    }
    if (vg.kind === 'layers') {
      rootOpts['elk.layered.layering.strategy'] = 'INTERACTIVE';
      rootOpts['elk.separateConnectedComponents'] = 'false';
      rootOpts['elk.layered.spacing.nodeNodeBetweenLayers'] = String(Math.round(90 * s * ls));
      rootOpts['elk.spacing.nodeNode'] = String(Math.round(16 * s));
    }
    const minIn = vg.kind === 'layers' && vg.layers ? -Math.max(0, ...vg.columns.map((c) => -c.depth)) : 0;
    const mk = (id) => {
      const n = vg.nodes.get(id);
      const e = { id };
      if (n.isGroup && n.children.length) {
        const hp = Math.round((n.headerH || 30) + 8 * s);
        const gp = Math.round(12 * s);
        e.layoutOptions = {
          'elk.padding': '[top=' + hp + ',left=' + gp + ',bottom=' + gp + ',right=' + gp + ']',
          'elk.nodeSize.constraints': 'MINIMUM_SIZE',
          'elk.nodeSize.minimum': '(' + Math.max(80, n.minW || 80) + ',' + (hp + 30) + ')',
          'elk.spacing.nodeNode': String(Math.round((n.type === 'file' || n.classBox ? 12 : 18) * s)),
        };
        e.children = n.children.map(mk);
      } else {
        e.width = n.userW || n.w;
        e.height = n.userH || n.h;
        if (vg.kind === 'layers' && n.layer != null) {
          const col = n.layer - minIn;
          e.x = col * 400; e.y = 0;
          e.layoutOptions = { 'elk.layered.layering.layerChoiceConstraint': String(col) };
        }
      }
      return e;
    };
    return {
      id: '__root',
      layoutOptions: rootOpts,
      children: vg.roots.map(mk),
      edges: vg.edges.map((e) => ({ id: e.id, sources: [e.from], targets: [e.to] })),
    };
  }

  /** Lay out a view graph (mutates it: n.x/y/w/h, e.points). */
  LY.run = async function (vg, opts, signal) {
    const o = Object.assign(LY.defaults(), opts || {});
    if (!vg.nodes.size) { vg.bounds = { x: 0, y: 0, w: 0, h: 0 }; return vg; }
    const t0 = Date.now();
    const graph = buildElk(vg, o);
    const boxes = !!graph._boxes;
    delete graph._boxes;
    let res = await LY.elk(graph, signal);
    const walk = (n) => {
      const v = vg.nodes.get(n.id);
      if (v) { v.x = n.x || 0; v.y = n.y || 0; v.w = n.width; v.h = n.height; delete v._w; }
      for (const c of n.children || []) walk(c);
    };
    for (const c of res.children || []) walk(c);
    // tidy order, box layout: ELK lays out each box without seeing the lines that leave it, so it keeps its
    // contents in name order. Put every box's contents in the order of where their lines go in this first
    // picture and lay it out once more (skipped when the first pass alone was slow); keep the better of the two
    const tidy = boxes && (o.order || 'tidy') === 'tidy';
    vg.passes = 1;
    vg.slotMoves = 0;
    if (tidy) {
      const again = Date.now() - t0 < 1500 && LY.orderByLinks(vg, o); // measured on the raw first picture
      vg.slotMoves = LY.refineSlots(vg, o);
      const c1 = again ? LY.crossings(vg, 3000) : -1;
      const keep = c1 >= 0 ? [...vg.nodes.values()].map((n) => [n, n.x, n.y, n.w, n.h]) : null;
      if (again) {
        const g2 = buildElk(vg, o);
        delete g2._boxes;
        res = await LY.elk(g2, signal);
        for (const c of res.children || []) walk(c);
        vg.passes = 2;
        vg.slotMoves = LY.refineSlots(vg, o);
        // the second picture is nearly always better; when it is not, keep the first
        if (keep && LY.crossings(vg, 3000) > c1) { for (const [n, x, y, w, h] of keep) { n.x = x; n.y = y; n.w = w; n.h = h; } vg.passes = 1; }
      }
    }
    vg.packed = false;
    vg.packedBoxes = [];
    if (boxes && vg.kind !== 'layers' && o.compact !== false) {
      const c = await LY.compact(vg, o, signal);
      vg.packed = c.packed;
      vg.packedBoxes = c.boxes;
    }
    const byId = new Map(vg.edges.map((e) => [e.id, e]));
    const allEdges = [];
    (function collect(n) { for (const e of n.edges || []) allEdges.push(e); for (const c of n.children || []) collect(c); })(res);
    for (const re of allEdges) {
      const e = byId.get(re.id);
      if (!e) continue;
      const pts = [];
      for (const sec of re.sections || []) {
        if (!pts.length || pts[pts.length - 1].x !== sec.startPoint.x || pts[pts.length - 1].y !== sec.startPoint.y) pts.push({ x: sec.startPoint.x, y: sec.startPoint.y });
        for (const b of sec.bendPoints || []) pts.push({ x: b.x, y: b.y });
        pts.push({ x: sec.endPoint.x, y: sec.endPoint.y });
      }
      e.points = pts;
      e.elkPoints = pts.map((p) => ({ x: p.x, y: p.y }));
    }
    vg.layoutMs = Date.now() - t0;
    vg.layoutOpts = o;
    vg.bundles = null;
    vg.boxesLayout = boxes;
    vg.directLines = false;
    const direct = o.edgeRouting === 'POLYLINE' || o.edgeRouting === 'SPLINES';
    const grouped = vg.kind === 'layers' && LY.groupColumns(vg, o);
    if (direct && (boxes || grouped)) {
      LY.directRoutes(vg, o.direction, o.edgeRouting === 'SPLINES');
      vg.directLines = true;
    } else if (grouped) {
      LY.simpleRoutes(vg, o.direction);
    } else if (o.bundle !== false && GF.bundler && GF.bundler.applies(vg)) {
      let ok = false;
      try { ok = GF.bundler.route(vg, { direction: o.direction }) !== false; } catch (err) {
        console.warn('[GitFiler] bundling failed, falling back to simple routes:', err);
      }
      if (!ok) {
        vg.bundles = null;
        if (boxes || vg.edges.some((e) => !e.points || !e.points.length)) LY.simpleRoutes(vg, o.direction);
      }
    }
    LY.computeBounds(vg);
    return vg;
  };

  /**
   * Big pictures made compact. In columns a big codebase comes out as a long strip (calls chain through dozens of
   * files, every step one more column) that fits the screen only at a few percent zoom. Two remedies, tried where the
   * picture or a box in it is far off the screen's shape:
   *  - rows inside: a box whose items chain through many columns lays them out in rows instead (one more layout run);
   *  - rows on top: the top-level boxes packed into rows in reading order (the columns left to right, each top to
   *    bottom), every box keeping its own inside. Loose items of about one size (folded file boxes) become a table,
   *    each moved to the cell nearest the boxes it links to.
   * The best picture wins (size on screen against crossing lines); it must be clearly bigger on screen than the plain
   * one, without many more crossings. Returns { packed: top level packed, boxes: boxes packed inside }.
   */
  // aspect: the screen's shape (between a full screen and one with both side panels open); wide / wideFlat: how
  // much wider than that (or taller) a picture of boxes / of loose items may be before packing is tried; gain: how
  // much bigger on screen it must get (gainInside: rows inside boxes only, the top keeps its columns); crossings: how
  // many more crossing lines are fine per doubling of that size
  // readable: a picture that a 1200 x 900 stage already shows at this zoom keeps its columns
  LY.PACK = { aspect: 1.35, wide: 2.2, wideFlat: 2.0, gain: 1.3, gainInside: 1.15, crossings: 0.3, readable: 0.45 };
  LY.compact = async function (vg, o, signal) {
    const P = LY.PACK, N = vg.nodes;
    const horiz = (o.direction || 'RIGHT') === 'RIGHT' || (o.direction || 'RIGHT') === 'LEFT';
    const isBox = (n) => n && n.isGroup && n.children.length;
    const roots = () => vg.roots.map((id) => N.get(id)).filter((n) => n && n.x != null);
    const bbox = (list) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const n of list) { if (!n || n.x == null) continue; x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h); }
      return isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
    };
    const fit = (b) => Math.min(P.aspect / b.w, 1 / b.h);
    const measure = () => ({ fit: fit(bbox(roots())), cross: LY.crossings(vg, 3000) });
    const snap = () => [...N.values()].map((n) => [n, n.x, n.y, n.w, n.h]);
    const restore = (sn) => { for (const [n, x, y, w, h] of sn) { n.x = x; n.y = y; n.w = w; n.h = h; } };
    const offShape = (b, lim) => { const r = b.w / b.h / P.aspect, l = lim / P.aspect; return r > l || r < 1 / l; };
    const out = { packed: false, boxes: [] };
    const b0 = bbox(roots());
    if (!b0 || !b0.w || !b0.h || Math.min(1200 / b0.w, 900 / b0.h) >= P.readable) return out;
    const s0 = snap(), m0 = measure();
    // size on screen against crossings, weighed like the bar below: about 2.3 doublings of size per doubling of crossings
    const score = (m) => Math.log2(m.fit) - (m0.cross > 0 ? 2.3 * Math.log2(Math.max(1, m.cross) / m0.cross) : 0);
    const ok = (m, gain) => m.fit >= m0.fit * gain && (m0.cross < 0 || m.cross <= m0.cross * (1 + P.crossings * Math.log2(m.fit / m0.fit)) + 20);
    let best = null;
    const consider = (gain, packed, boxes) => {
      const m = measure();
      if (LY.debugPack) LY.debugPack({ try: (boxes.length ? 'inside ' + boxes.length : '') + (packed ? ' top' : ''), gain: +(m.fit / m0.fit).toFixed(2), c0: m0.cross, c1: m.cross, ok: ok(m, gain) });
      if (ok(m, gain) && (!best || score(m) > best.score)) best = { score: score(m), snap: snap(), packed, boxes };
    };
    // the top level in rows, on the plain picture
    if (await LY.packRoot(vg, o, signal, offShape)) consider(P.gain, true, []);
    restore(s0);
    // rows inside the boxes far wider than the screen (then the top level in rows on top of that)
    const wide = [];
    for (const n of N.values()) {
      if (!isBox(n) || n.children.length < 6 || n.x == null) continue;
      const kids = n.children.map((c) => N.get(c));
      const b = bbox(kids);
      if (!b) continue;
      const leafy = kids.every((k) => !isBox(k));
      const r = horiz ? b.w / Math.max(1, b.h) : b.h / Math.max(1, b.w);
      if (r > (leafy ? P.wideFlat : P.wide) && (horiz ? b.w : b.h) > 1400) wide.push(n.id);
    }
    if (wide.length) {
      for (const id of wide) N.get(id)._pack = true;
      let res = null;
      try {
        const g = buildElk(vg, o);
        delete g._boxes;
        res = await LY.elk(g, signal);
      } catch (e) {
        if (e.name === 'AbortError') { for (const id of wide) delete N.get(id)._pack; throw e; }
      }
      for (const id of wide) delete N.get(id)._pack;
      if (res) {
        const walk = (n) => { const v = N.get(n.id); if (v) { v.x = n.x || 0; v.y = n.y || 0; v.w = n.width; v.h = n.height; delete v._w; } for (const c of n.children || []) walk(c); };
        for (const c of res.children || []) walk(c);
        for (const id of wide) LY.tableCellsIn(vg, id);
        consider(P.gainInside, false, wide);
        if (await LY.packRoot(vg, o, signal, offShape)) {
          for (const id of wide) LY.tableCellsIn(vg, id); // the boxes moved: their items follow where their lines go now
          consider(P.gain, true, wide);
        }
      }
    }
    restore(best ? best.snap : s0);
    if (best) { out.packed = best.packed; out.boxes = best.boxes; }
    return out;
  };
  /** The top-level boxes in rows (see LY.compact), when the top level is off the screen's shape. Returns whether it did. */
  LY.packRoot = async function (vg, o, signal, offShape) {
    const P = LY.PACK;
    const roots = vg.roots.map((id) => vg.nodes.get(id)).filter((n) => n && n.x != null);
    if (roots.length < 4) return false;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of roots) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h); }
    const flat = roots.every((n) => !(n.isGroup && n.children.length));
    if (!(x1 > x0 && y1 > y0) || !offShape({ w: x1 - x0, h: y1 - y0 }, flat ? P.wideFlat : P.wide)) return false;
    const horiz = (o.direction || 'RIGHT') === 'RIGHT' || (o.direction || 'RIGHT') === 'LEFT';
    const col = (n) => Math.round((horiz ? n.x : n.y) / 40);
    const order = roots.slice().sort((a, c) => col(a) - col(c) || (horiz ? a.y - c.y : a.x - c.x));
    const s = o.spacing || 1;
    // loose items of about one size (folded file boxes, functions) become a table: one width for all
    let table = false, W = 0;
    if (flat) {
      let w0 = Infinity, h0 = Infinity, h1 = 0;
      for (const n of roots) { W = Math.max(W, n.w); w0 = Math.min(w0, n.w); h0 = Math.min(h0, n.h); h1 = Math.max(h1, n.h); }
      table = W - w0 < 260 * s && h1 - h0 < 10;
    }
    const sizes = roots.map((n) => ({ id: n.id, width: table ? W : n.w, height: n.h }));
    const graph = {
      id: '__pack',
      layoutOptions: {
        'elk.algorithm': 'rectpacking',
        'elk.aspectRatio': String(P.aspect),
        'elk.rectpacking.widthApproximation.optimizationGoal': 'MAX_SCALE_DRIVEN',
        'elk.spacing.nodeNode': String(Math.round((flat ? 50 : 70) * s)),
        'elk.padding': '[top=20,left=20,bottom=20,right=20]',
      },
      children: order.map((n) => sizes[roots.indexOf(n)]),
      edges: [],
    };
    let res;
    try { res = await LY.elk(graph, signal); } catch (e) { if (e.name === 'AbortError') throw e; return false; }
    const kids = (n, f) => { f(n); for (const c of n.children || []) { const k = vg.nodes.get(c); if (k) kids(k, f); } };
    const at = new Map((res.children || []).map((c) => [c.id, c]));
    for (const n of roots) {
      const p = at.get(n.id);
      if (!p) continue;
      const dx = (p.x || 0) - n.x, dy = (p.y || 0) - n.y;
      if (dx || dy) kids(n, (k) => { k.x += dx; k.y += dy; });
    }
    if (table) { for (const n of roots) n.w = W; LY.tableCells(vg, roots); } // each to the cell nearest the boxes it links to
    return true;
  };
  /** The items of one size inside a box, as a table (see LY.tableCells); lines that leave the box pull too */
  LY.tableCellsIn = function (vg, boxId) {
    const b = vg.nodes.get(boxId);
    if (!b) return 0;
    const buckets = new Map();
    for (const c of b.children) {
      const k = vg.nodes.get(c);
      if (!k || k.x == null || (k.isGroup && k.children.length)) continue;
      const key = Math.round(k.w) + 'x' + Math.round(k.h);
      let l = buckets.get(key);
      if (!l) buckets.set(key, (l = []));
      l.push(k);
    }
    let moved = 0;
    for (const l of buckets.values()) if (l.length >= 4) moved += LY.tableCells(vg, l);
    return moved;
  };
  /** Boxes of one size laid out as a table: move each to the cell nearest the middle of the boxes it links to,
   *  a few rounds (every round one best assignment of boxes to cells); keeps the round with the shortest lines.
   *  Returns how many boxes changed cell. */
  LY.tableCells = function (vg, nodes) {
    const n = nodes.length;
    const idx = new Map(nodes.map((m, i) => [m.id, i]));
    const nb = Array.from({ length: n }, () => []);
    // lines to boxes outside the set: their far end stays where it is
    const fixed = Array.from({ length: n }, () => []); // x, y, w, ...
    const contains = (o, m) => o.x <= m.x + 0.5 && o.y <= m.y + 0.5 && o.x + o.w >= m.x + m.w - 0.5 && o.y + o.h >= m.y + m.h - 0.5;
    for (const e of vg.edges) {
      const a = idx.get(e.from), b = idx.get(e.to);
      if (a === b) continue;
      const w = 1 + Math.log2(e.n || 1);
      if (a != null && b != null) { nb[a].push(b, w); nb[b].push(a, w); continue; }
      const i = a != null ? a : b;
      if (i == null) continue;
      const far = vg.nodes.get(a != null ? e.to : e.from);
      if (!far || far.x == null || contains(far, nodes[i])) continue;
      fixed[i].push(far.x + far.w / 2, far.y + far.h / 2, w);
    }
    const cell = nodes.map((m) => ({ x: m.x, y: m.y })); // cell j = where box j sits now
    let at = nodes.map((_, i) => i); // box i -> cell
    const cx = (i, A) => cell[A[i]].x + nodes[i].w / 2, cy = (i, A) => cell[A[i]].y + nodes[i].h / 2;
    const cost = (A) => {
      let t = 0;
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < nb[i].length; j += 2) { const k = nb[i][j]; if (k > i) t += nb[i][j + 1] * Math.hypot(cx(i, A) - cx(k, A), cy(i, A) - cy(k, A)); }
        for (let j = 0; j < fixed[i].length; j += 3) t += fixed[i][j + 2] * Math.hypot(cx(i, A) - fixed[i][j], cy(i, A) - fixed[i][j + 1]);
      }
      return t;
    };
    let best = at.slice(), bestCost = cost(at);
    const big = n > 260;
    for (let round = 0; round < 8; round++) {
      // where each box would like to be: the weighted middle of the boxes it links to (+ a little pull to stay put)
      const wx = new Float64Array(n), wy = new Float64Array(n), ww = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let sx = 0, sy = 0, sw = 0;
        for (let j = 0; j < nb[i].length; j += 2) { const k = nb[i][j], w = nb[i][j + 1]; sx += cx(k, at) * w; sy += cy(k, at) * w; sw += w; }
        for (let j = 0; j < fixed[i].length; j += 3) { const w = fixed[i][j + 2]; sx += fixed[i][j] * w; sy += fixed[i][j + 1] * w; sw += w; }
        const stay = 0.15 * (sw || 1);
        wx[i] = (sx + cx(i, at) * stay) / (sw + stay); wy[i] = (sy + cy(i, at) * stay) / (sw + stay); ww[i] = sw + stay;
      }
      let to;
      if (!big) {
        const c = new Float64Array(n * n);
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
          const dx = cell[j].x + nodes[i].w / 2 - wx[i], dy = cell[j].y + nodes[i].h / 2 - wy[i];
          c[i * n + j] = ww[i] * (dx * dx + dy * dy);
        }
        to = hungarian(c, n);
      } else { // many: the most linked choose first
        const order = nodes.map((_, i) => i).sort((a, b) => ww[b] - ww[a]);
        const taken = new Uint8Array(n);
        to = new Array(n);
        for (const i of order) {
          let bj = -1, bd = Infinity;
          for (let j = 0; j < n; j++) {
            if (taken[j]) continue;
            const dx = cell[j].x + nodes[i].w / 2 - wx[i], dy = cell[j].y + nodes[i].h / 2 - wy[i], d = dx * dx + dy * dy;
            if (d < bd) { bd = d; bj = j; }
          }
          taken[bj] = 1; to[i] = bj;
        }
      }
      const same = to.every((j, i) => j === at[i]);
      at = to;
      const c1 = cost(at);
      if (c1 < bestCost - 1e-6) { bestCost = c1; best = at.slice(); }
      if (same) break;
    }
    let moved = 0;
    nodes.forEach((m, i) => { const c = cell[best[i]]; if (best[i] !== i) moved++; m.x = c.x; m.y = c.y; });
    return moved;
  };

  /**
   * Straight / curved lines: every link is one line from the edge of one box to the edge of the other (a gentle
   * S-curve when curved). Where several lines meet the same side of a box they spread along it in the order of
   * their far ends, so they fan out instead of piling onto one point and do not cross right at the box.
   */
  LY.directRoutes = function (vg, direction, curved) {
    const dir = direction || 'RIGHT';
    const horiz = dir === 'RIGHT' || dir === 'LEFT';
    const inside = (a, b) => a.x <= b.x + 0.5 && a.y <= b.y + 0.5 && a.x + a.w >= b.x + b.w - 0.5 && a.y + a.h >= b.y + b.h - 0.5;
    const ends = new Map(); // 'node id|side' -> [{ rec, end, along, tie }]
    const plan = [];
    const add = (n, side, it) => { const k = n.id + '|' + side; let l = ends.get(k); if (!l) ends.set(k, (l = [])); l.push(it); };
    for (const e of vg.edges) {
      const a = vg.nodes.get(e.from), b = vg.nodes.get(e.to);
      if (!a || !b || a.x == null || b.x == null) { e.points = []; continue; }
      if (a === b) { // calls itself: a small loop off the right side
        const x = a.x + a.w, y = a.y + a.h / 2, r = Math.min(8, a.h / 3);
        e.points = [{ x, y: y - r }, { x: x + 14, y: y - r }, { x: x + 14, y: y + r }, { x, y: y + r }];
        e.selfLoop = true;
        continue;
      }
      if (inside(a, b) || inside(b, a)) { // a box and something inside it: out to the box's own edge
        const inner = inside(a, b) ? b : a, outer = inner === a ? b : a;
        const y = inner.y + inner.h / 2;
        const p = { x: inner.x + inner.w, y }, q = { x: outer.x + outer.w, y };
        e.points = inner === a ? [p, q] : [q, p];
        continue;
      }
      const gx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w)); // > 0: side by side
      const gy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h)); // > 0: one above the other
      const useX = horiz ? (gx > 0 || gy <= 0) : !(gy > 0);
      const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
      let sa, sb;
      if (useX) { sa = cb.x >= ca.x ? 'R' : 'L'; sb = sa === 'R' ? 'L' : 'R'; } else { sa = cb.y >= ca.y ? 'B' : 'T'; sb = sa === 'B' ? 'T' : 'B'; }
      const rec = { e, a, b, sa, sb, p0: null, p1: null };
      plan.push(rec);
      add(a, sa, { rec, end: 0, along: useX ? cb.y : cb.x, tie: useX ? cb.x : cb.y });
      add(b, sb, { rec, end: 1, along: useX ? ca.y : ca.x, tie: useX ? ca.x : ca.y });
    }
    for (const [k, list] of ends) {
      const side = k.slice(k.lastIndexOf('|') + 1);
      const n = list[0].end === 0 ? list[0].rec.a : list[0].rec.b;
      const vert = side === 'L' || side === 'R'; // that side of the box runs up and down
      const lo = vert ? n.y : n.x, len = vert ? n.h : n.w;
      const span = Math.max(0, len - 2 * Math.min(10, len * 0.2));
      list.sort((p, q) => p.along - q.along || p.tie - q.tie);
      const m = list.length;
      const step = m > 1 ? Math.min(span / (m - 1), 9) : 0; // a few lines sit close around the middle, many use the whole side
      const first = lo + len / 2 - (step * (m - 1)) / 2;
      list.forEach((it, i) => {
        const t = first + step * i;
        const pt = vert ? { x: side === 'R' ? n.x + n.w : n.x, y: t } : { x: t, y: side === 'B' ? n.y + n.h : n.y };
        if (it.end === 0) it.rec.p0 = pt; else it.rec.p1 = pt;
      });
    }
    for (const r of plan) {
      const p0 = r.p0, p1 = r.p1;
      if (!curved) { r.e.points = [p0, p1]; continue; }
      if (r.sa === 'L' || r.sa === 'R') {
        const d = Math.max(24, Math.abs(p1.x - p0.x) * 0.5) * (r.sa === 'R' ? 1 : -1);
        r.e.points = [p0, { x: p0.x + d, y: p0.y }, { x: p1.x - d, y: p1.y }, p1];
      } else {
        const d = Math.max(24, Math.abs(p1.y - p0.y) * 0.5) * (r.sa === 'B' ? 1 : -1);
        r.e.points = [p0, { x: p0.x, y: p0.y + d }, { x: p1.x, y: p1.y - d }, p1];
      }
    }
  };

  /**
   * Layers view: inside each column the functions of one file stay together, with a little extra air between
   * files. ELK's order is kept as far as it goes: files line up by where ELK had put their functions on average.
   */
  LY.groupColumns = function (vg, o) {
    if (!vg.columns || !vg.columns.length) return false;
    const s = o.spacing || 1;
    const horiz = !o.direction || o.direction === 'RIGHT' || o.direction === 'LEFT';
    const by = vg.groupBy || 'file', order = vg.order || o.order || 'tidy';
    const gapIn = Math.round(13 * s), gapOut = by === 'none' ? gapIn : Math.round(34 * s);
    const pos = (n) => (horiz ? n.y : n.x), size = (n) => (horiz ? n.h : n.w);
    const keyOf = by === 'none' ? (n) => n.id : by === 'folder' ? (n) => n.colorKey || '' : (n) => (n.type === 'sym' ? n.fileKey || '' : n.colorKey || '');
    // A-Z keys
    const name = (n) => (n.type === 'sym' && n.ref ? n.ref.file + ':' + String(n.ref.line).padStart(7, '0') : (n.ref && n.ref.path) || n.label || '').toLowerCase();
    let changed = false;
    for (const col of vg.columns) {
      const ns = col.ids.map((id) => vg.nodes.get(id)).filter((n) => n && n.x != null && !n.ghost);
      if (ns.length < 2) continue;
      changed = true;
      if (by === 'none' && order === 'tidy') continue; // ELK's own order: the fewest crossings
      const groups = new Map();
      for (const n of ns) { const k = keyOf(n); let g = groups.get(k); if (!g) groups.set(k, (g = [])); g.push(n); }
      const blocks = [...groups.entries()].map(([k, m]) => {
        if (order === 'tidy') m.sort((a, b) => pos(a) - pos(b));
        else m.sort((a, b) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0));
        const len = m.reduce((t, n) => t + size(n), 0) + gapIn * (m.length - 1);
        const mid = m.reduce((t, n) => t + pos(n) + size(n) / 2, 0) / m.length;
        return { k, m, len, wish: mid - len / 2, at: 0 };
      });
      if (order === 'tidy') {
        // stack without overlaps where ELK had them, then shift the column back to where it was on average
        blocks.sort((a, b) => a.wish - b.wish);
        let cur = -Infinity;
        for (const b of blocks) { b.at = Math.max(b.wish, cur); cur = b.at + b.len + gapOut; }
        const shift = blocks.reduce((t, b) => t + (b.at - b.wish) * b.m.length, 0) / ns.length;
        for (const b of blocks) b.at -= shift;
      } else {
        blocks.sort((a, b) => (name(a.m[0]) < name(b.m[0]) ? -1 : 1));
        // one stack, centred where the column was
        const total = blocks.reduce((t, b) => t + b.len, 0) + gapOut * (blocks.length - 1);
        const centre = ns.reduce((t, n) => t + pos(n) + size(n) / 2, 0) / ns.length;
        let cur = centre - total / 2;
        for (const b of blocks) { b.at = cur; cur += b.len + gapOut; }
      }
      for (const b of blocks) {
        let p = b.at;
        for (const n of b.m) { if (horiz) n.y = p; else n.x = p; p += size(n) + gapIn; }
      }
    }
    return changed;
  };

  /**
   * Between the two passes of the tidy box layout: the children of every box (and the top-level boxes) are
   * sorted by where the lines that leave them end, across the flow (y when it runs sideways), measured in the
   * first picture. Boxes without such lines keep their place. Returns whether any order changed.
   */
  LY.orderByLinks = function (vg, o) {
    const N = vg.nodes;
    const horiz = !o.direction || o.direction === 'RIGHT' || o.direction === 'LEFT';
    const mid = (n) => (horiz ? n.y + n.h / 2 : n.x + n.w / 2);
    const chainOf = new Map();
    const chain = (id) => {
      let c = chainOf.get(id);
      if (!c) { const n = N.get(id); c = n.parent && N.has(n.parent) ? chain(n.parent).concat(id) : [id]; chainOf.set(id, c); }
      return c;
    };
    const sum = new Map(); // box -> [sum of far-end positions, count]
    const add = (id, v) => { const s = sum.get(id); if (s) { s[0] += v; s[1]++; } else sum.set(id, [v, 1]); };
    for (const e of vg.edges) {
      const a = N.get(e.from), b = N.get(e.to);
      if (!a || !b || e.from === e.to || a.x == null || b.x == null) continue;
      const ca = chain(e.from), cb = chain(e.to);
      let i = 0;
      while (i < ca.length && i < cb.length && ca[i] === cb[i]) i++;
      if (i >= ca.length || i >= cb.length) continue;
      const pa = mid(a), pb = mid(b);
      for (let k = i; k < ca.length; k++) add(ca[k], pb);
      for (let k = i; k < cb.length; k++) add(cb[k], pa);
    }
    if (!sum.size) return false;
    let changed = false;
    const sortKids = (arr) => {
      if (arr.length < 2) return;
      const key = new Map(), idx = new Map();
      arr.forEach((id, i) => { idx.set(id, i); const s = sum.get(id), n = N.get(id); key.set(id, s ? s[0] / s[1] : n && n.x != null ? mid(n) : 0); });
      const before = arr.slice();
      arr.sort((a, b) => key.get(a) - key.get(b) || idx.get(a) - idx.get(b));
      if (!changed && arr.some((id, i) => id !== before[i])) changed = true;
    };
    sortKids(vg.roots);
    for (const n of N.values()) if (n.children && n.children.length) sortKids(n.children);
    return changed;
  };

  /**
   * After the box layout: inside each box, leaves of the same size that can trade places without changing the
   * picture's structure get the slots nearest to the middle of everything they link to (inside and outside
   * the box) - the ELK layout of a box never sees the lines that leave it, so on its own it keeps them in
   * name order, and lines from one box to the next cross. Two kinds of tradeable leaves:
   *  - free: no links to anything else in the same box. Any same-size slot of the box will do (2D).
   *  - one column of a linked group (same x when the flow runs sideways): they only trade y (1D), the
   *    classic barycenter sweep, so the column structure ELK chose stays.
   * Sweeps until nothing moves (at most 5). Returns the number of moves.
   */
  LY.refineSlots = function (vg, o) {
    const N = vg.nodes;
    const horiz = !o.direction || o.direction === 'RIGHT' || o.direction === 'LEFT';
    const leaf = (n) => n && !(n.isGroup && n.children.length) && n.x != null && !n.ghost;
    const nb = new Map();
    const add = (a, b, w) => { let l = nb.get(a); if (!l) nb.set(a, (l = [])); l.push(b, w); };
    for (const e of vg.edges) {
      if (e.from === e.to || !N.has(e.from) || !N.has(e.to)) continue;
      const w = 1 + Math.log2(e.n || 1);
      add(e.from, e.to, w); add(e.to, e.from, w);
    }
    if (!nb.size) return 0;
    const inside = (id, box) => { for (let x = id; x; x = N.get(x) && N.get(x).parent) if (x === box) return true; return false; };
    const groups = [];
    const boxes = [null].concat([...N.values()].filter((n) => n.isGroup && n.children.length).map((n) => n.id));
    for (const box of boxes) {
      if (box === null) continue; // top level: ELK saw every line there and already ordered it
      const kids = N.get(box).children.map((id) => N.get(id)).filter(leaf);
      if (kids.length < 2) continue;
      const buckets = new Map();
      for (const k of kids) {
        const L = nb.get(k.id) || [];
        let bound = false;
        for (let j = 0; j < L.length && !bound; j += 2) if (L[j] !== k.id && inside(L[j], box)) bound = true;
        const key = Math.round(k.w) + 'x' + Math.round(k.h) + (bound ? '@' + Math.round(horiz ? k.x : k.y) : ':free');
        let b = buckets.get(key);
        if (!b) buckets.set(key, (b = { nodes: [], free: !bound }));
        b.nodes.push(k);
      }
      for (const b of buckets.values()) if (b.nodes.length > 1) groups.push(b);
    }
    if (!groups.length) return 0;
    const cx = (n) => n.x + n.w / 2, cy = (n) => n.y + n.h / 2;
    // where each node would like to be: the weighted middle of its neighbours (or where it is, when it has none)
    const wish = (n) => {
      const L = nb.get(n.id);
      if (!L) return { x: cx(n), y: cy(n), w: 0.001 };
      let sx = 0, sy = 0, ws = 0;
      for (let j = 0; j < L.length; j += 2) { const m = N.get(L[j]); if (!m || m.x == null) continue; const w = L[j + 1]; sx += cx(m) * w; sy += cy(m) * w; ws += w; }
      return ws ? { x: sx / ws, y: sy / ws, w: ws } : { x: cx(n), y: cy(n), w: 0.001 };
    };
    let moves = 0;
    for (let sweep = 0; sweep < 5; sweep++) {
      let moved = 0;
      for (const G of groups) {
        const ns = G.nodes;
        const slots = ns.map((n) => ({ x: n.x, y: n.y }));
        const wants = ns.map(wish);
        let to; // node i -> slot index
        if (!G.free) {
          // one column: sort by where they want to be along it
          const ax = horiz ? 'y' : 'x';
          const order = ns.map((_, i) => i).sort((a, b) => wants[a][ax] - wants[b][ax] || slots[a][ax] - slots[b][ax]);
          const slotOrder = slots.map((_, i) => i).sort((a, b) => slots[a][ax] - slots[b][ax]);
          to = new Array(ns.length);
          order.forEach((i, r) => { to[i] = slotOrder[r]; });
        } else if (ns.length <= 70) {
          const k = ns.length, c = new Float64Array(k * k);
          for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) {
            const dx = slots[j].x + ns[i].w / 2 - wants[i].x, dy = slots[j].y + ns[i].h / 2 - wants[i].y;
            c[i * k + j] = wants[i].w * (dx * dx + dy * dy);
          }
          to = hungarian(c, k);
        } else {
          // many: the most connected pick first
          const order = ns.map((_, i) => i).sort((a, b) => wants[b].w - wants[a].w);
          const taken = new Uint8Array(ns.length);
          to = new Array(ns.length);
          for (const i of order) {
            let best = -1, bd = Infinity;
            for (let j = 0; j < slots.length; j++) {
              if (taken[j]) continue;
              const dx = slots[j].x + ns[i].w / 2 - wants[i].x, dy = slots[j].y + ns[i].h / 2 - wants[i].y;
              const d = dx * dx + dy * dy;
              if (d < bd) { bd = d; best = j; }
            }
            taken[best] = 1; to[i] = best;
          }
        }
        ns.forEach((n, i) => {
          const s = slots[to[i]];
          if (Math.abs(s.x - n.x) > 0.5 || Math.abs(s.y - n.y) > 0.5) moved++;
          n.x = s.x; n.y = s.y;
        });
      }
      moves += moved;
      if (!moved) break;
    }
    return moves;
  };
  /** Crossings of the straight lines between box centres (a quick score for comparing two pictures);
   *  -1 when there are more than `limit` lines. */
  LY.crossings = function (vg, limit) {
    const es = vg.edges.filter((e) => e.from !== e.to && vg.nodes.has(e.from) && vg.nodes.has(e.to));
    if (es.length > limit) return -1;
    const m = es.length;
    const ax = new Float64Array(m), ay = new Float64Array(m), bx = new Float64Array(m), by = new Float64Array(m);
    const fa = new Array(m), fb = new Array(m);
    es.forEach((e, i) => {
      const a = vg.nodes.get(e.from), b = vg.nodes.get(e.to);
      ax[i] = a.x + a.w / 2; ay[i] = a.y + a.h / 2; bx[i] = b.x + b.w / 2; by[i] = b.y + b.h / 2;
      fa[i] = e.from; fb[i] = e.to;
    });
    const side = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
    let n = 0;
    for (let i = 0; i < m; i++) {
      const x0 = Math.min(ax[i], bx[i]), x1 = Math.max(ax[i], bx[i]), y0 = Math.min(ay[i], by[i]), y1 = Math.max(ay[i], by[i]);
      for (let j = i + 1; j < m; j++) {
        if (Math.max(ax[j], bx[j]) < x0 || Math.min(ax[j], bx[j]) > x1 || Math.max(ay[j], by[j]) < y0 || Math.min(ay[j], by[j]) > y1) continue;
        if (fa[i] === fa[j] || fa[i] === fb[j] || fb[i] === fa[j] || fb[i] === fb[j]) continue;
        const d1 = side(ax[j], ay[j], bx[j], by[j], ax[i], ay[i]), d2 = side(ax[j], ay[j], bx[j], by[j], bx[i], by[i]);
        if ((d1 > 0) === (d2 > 0) || d1 === 0 || d2 === 0) continue;
        const d3 = side(ax[i], ay[i], bx[i], by[i], ax[j], ay[j]), d4 = side(ax[i], ay[i], bx[i], by[i], bx[j], by[j]);
        if ((d3 > 0) !== (d4 > 0) && d3 !== 0 && d4 !== 0) n++;
      }
    }
    return n;
  };
  /** Minimum-cost assignment of n rows to n columns (Hungarian method, O(n^3)); cost is row-major. */
  function hungarian(cost, n) {
    const INF = 1e300;
    const u = new Float64Array(n + 1), v = new Float64Array(n + 1), p = new Int32Array(n + 1), way = new Int32Array(n + 1);
    for (let i = 1; i <= n; i++) {
      p[0] = i;
      let j0 = 0;
      const minv = new Float64Array(n + 1).fill(INF), used = new Uint8Array(n + 1);
      do {
        used[j0] = 1;
        const i0 = p[j0];
        let delta = INF, j1 = 0;
        for (let j = 1; j <= n; j++) {
          if (used[j]) continue;
          const cur = cost[(i0 - 1) * n + j - 1] - u[i0] - v[j];
          if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
          if (minv[j] < delta) { delta = minv[j]; j1 = j; }
        }
        for (let j = 0; j <= n; j++) { if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta; }
        j0 = j1;
      } while (p[j0] !== 0);
      do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    }
    const a = new Array(n);
    for (let j = 1; j <= n; j++) if (p[j]) a[p[j] - 1] = j - 1;
    return a;
  }
  LY.hungarian = hungarian;

  /** Route every edge on its own around the leaf boxes (fallback when the bundler cannot run). */
  LY.simpleRoutes = function (vg, direction) {
    const jobs = [], obstacles = [];
    for (const n of vg.nodes.values()) if (!(n.isGroup && n.children.length)) obstacles.push({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h });
    for (const e of vg.edges) {
      const a = vg.nodes.get(e.from), b = vg.nodes.get(e.to);
      if (a && b) jobs.push({ id: e.id, fromId: e.from, toId: e.to, a, b, e });
    }
    const routes = GF.router ? GF.router.route(jobs, obstacles, direction || 'RIGHT') : new Map();
    for (const j of jobs) j.e.points = routes.get(j.id) || [{ x: j.a.x + j.a.w, y: j.a.y + j.a.h / 2 }, { x: j.b.x, y: j.b.y + j.b.h / 2 }];
  };

  LY.computeBounds = function (vg) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of vg.nodes.values()) {
      if (n.x == null) continue;
      x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h);
    }
    for (const e of vg.edges) for (const p of e.points || []) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    vg.bounds = isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 };
    return vg.bounds;
  };

  /** Recompute a container's box from its children (after a drag/resize). Grows only when grow=true. */
  LY.fitGroup = function (vg, id, padTop, pad) {
    const n = vg.nodes.get(id);
    if (!n || !n.isGroup || !n.children.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of n.children) {
      const k = vg.nodes.get(c);
      if (!k || k.x == null) continue;
      x0 = Math.min(x0, k.x); y0 = Math.min(y0, k.y); x1 = Math.max(x1, k.x + k.w); y1 = Math.max(y1, k.y + k.h);
    }
    if (!isFinite(x0)) return;
    const pt = padTop != null ? padTop : (n.headerH || 30) + 8;
    const p = pad != null ? pad : 12;
    n.x = x0 - p; n.y = y0 - pt; n.w = Math.max(x1 - x0 + 2 * p, n.minW || 80); n.h = y1 - y0 + pt + p;
  };
})(typeof window !== 'undefined' ? window : globalThis);
