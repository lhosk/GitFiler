/* GitFiler - view builder.
 * Turns the analyzed Model into the graph that gets laid out and drawn:
 *   files     files inside folder boxes, file -> file edges
 *   functions every function / class as its own node, call graph
 *   nested    functions inside their file boxes (inside folder boxes, classes as sub-boxes)
 *   layers    one focus node in the middle, its dependencies by layer to the right, its users to the left
 * Also: layer BFS (used by the Layers view and by the in-place layer highlight), library matching. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const A = GF.analyzer;

  const V = GF.views = {};

  V.VIEWS = [
    { id: 'files', label: 'Files', key: '1', desc: 'Files and how they connect, grouped by folder' },
    { id: 'functions', label: 'Functions', key: '2', desc: 'Every function and how they call each other' },
    { id: 'nested', label: 'Files + functions', key: '', desc: 'Functions inside their files, inside their folders' },
    { id: 'layers', label: 'Layers', key: '4', desc: 'Pick a function or file and see what it depends on, layer by layer' },
    { id: 'folders', label: 'Folders', key: '', desc: 'Only the folders: folders inside folders, with the links between them' },
  ];
  /** The on/off switches in the top bar. Which of them are on picks the view (V.viewFor). */
  V.SWITCHES = [
    { id: 'folders', label: 'Folders', key: '1', desc: 'Folder boxes, with folders inside folders' },
    { id: 'files', label: 'Files', key: '2', desc: 'A box per file' },
    { id: 'functions', label: 'Functions', key: '3', desc: 'A box per function' },
  ];
  /** switches {folders, files, functions} -> { view, group } */
  V.viewFor = function (s) {
    if (s.functions) {
      if (s.files) return s.folders ? { view: 'nested', group: 'folder' } : { view: 'functions', group: 'file' };
      return { view: 'functions', group: s.folders ? 'folder' : 'none' };
    }
    if (s.files) return { view: 'files', group: s.folders ? 'folder' : 'none' };
    return { view: 'folders', group: 'folder' };
  };
  /** which switches are on for a view grouped some way (the other way round) */
  V.switchesFor = function (view, group) {
    if (view === 'nested') return { folders: group === 'folder', files: true, functions: true };
    if (view === 'functions') return { folders: group === 'folder', files: group === 'file', functions: true };
    if (view === 'files') return { folders: group !== 'none', files: true, functions: false };
    if (view === 'folders') return { folders: true, files: false, functions: false };
    return null;
  };

  /** How each view can put its boxes into bigger boxes: [value, label, tooltip]. The first one is the default. */
  /** more function boxes than this and a codebase's file boxes start folded (Functions / Nested views) */
  V.AUTO_FOLD = 300;
  V.GROUPS = {
    files: [['folder', 'Folders', 'Files inside the folders they live in'], ['none', 'None', 'Every file on its own, no folder boxes']],
    functions: [['file', 'Files', 'Functions inside the file they are written in'], ['folder', 'Folders', 'Functions inside the folder their file is in'], ['none', 'None', 'Every function on its own']],
    nested: [['folder', 'Folders', 'Folder boxes around the file boxes'], ['file', 'Files', 'File boxes only, no folder boxes']],
    folders: [['folder', 'Folders', 'Folders inside folders']],
    layers: [['file', 'Files', 'In each column, things from the same file sit together with a gap between files'], ['folder', 'Folders', 'In each column, things from the same folder sit together'], ['none', 'None', 'No gaps: just the order with the fewest crossing lines']],
  };
  /** Order of the boxes inside each box. */
  V.ORDERS = [
    ['tidy', 'Tidy', 'Boxes that are linked sit next to each other, in the same order as what they link to, so fewer lines cross'],
    ['az', 'A–Z', 'By name; functions in the order they appear in the file'],
  ];
  /** A file's type for the Types tab: its extension ("cpp", "py", "csv"), or its name when it has none ("Makefile"). */
  V.fileType = function (f) {
    const name = f.name || U.basename(f.path);
    const m = /\.([^.]+)$/.exec(name);
    return m && m.index > 0 ? m[1].toLowerCase() : name;
  };
  V.groupFor = function (view, groupBy) {
    const opts = V.GROUPS[view] || [];
    const want = groupBy && groupBy[view];
    return opts.some((o) => o[0] === want) ? want : opts.length ? opts[0][0] : null;
  };

  V.defaultFilters = function () {
    return {
      edgeTypes: { call: true, binding: true, inherit: true, instantiate: true, render: true, ref: true, override: true, inferred: true, import: true, implements: true, reference: true, library: true },
      minConf: 0,
      showTests: true,
      showTypes: true,
      showTopLevel: true,
      showMacros: false,
      showDecls: true,
      nonCode: 'connected', // none | connected | all
      showLibs: false, // library nodes
      hideIsolated: false,
      groupFolders: true, // nested view: folder boxes around file boxes
      funcFolders: true, // functions view: light folder areas around the functions
      groupClasses: true, // nested view: class boxes around methods
      fileLinksInNested: true,
      viaInterfaces: true, // Files view: draw uses of foo.cpp to the foo.hpp the caller includes, bindings to their binding file
      maxNodes: 900,
      hidden: [], // node ids hidden by the user
      collapsed: [], // folder ids collapsed by the user
      expanded: [], // folder ids expanded by the user (override auto-collapse)
      onlyDirs: [], // restrict to these folders (empty = all)
      onlyTypes: [], // only files of these types (V.fileType; empty = all)
    };
  };

  // ------------------------------------------------------------------------------------------
  // Labels + sizes
  // ------------------------------------------------------------------------------------------
  V.symLabel = function (s, ctx) {
    if (s.kind === 'toplevel') return ctx === 'nested' ? '‹top-level code›' : s.name + ' ‹top›';
    if (s.kind === 'test') return s.name;
    if (s.kind === 'module') return s.name + ' (module)';
    const q = s.qname || s.name;
    const sep = q.includes('::') ? '::' : '.';
    const parts = q.split(sep);
    if ((s.kind === 'method' || s.kind === 'constructor' || s.kind === 'destructor' || s.kind === 'property') && parts.length >= 2) {
      return ctx === 'nested-in-class' ? s.name : parts[parts.length - 2] + sep + parts[parts.length - 1];
    }
    return s.name;
  };
  V.kindBadge = function (s) {
    if (s.isTest) return 'test';
    switch (s.kind) {
      case 'function': return 'fn';
      case 'method': return s.isStatic ? 'static' : 'method';
      case 'constructor': return 'ctor';
      case 'destructor': return 'dtor';
      case 'property': return 'prop';
      case 'class': return 'class';
      case 'struct': return 'struct';
      case 'enum': return 'enum';
      case 'interface': return 'iface';
      case 'trait': return 'trait';
      case 'type': return 'type';
      case 'macro': return 'macro';
      case 'module': return 'module';
      case 'toplevel': return 'script';
      case 'component': return 'comp';
      case 'namespace': return 'mod';
      default: return s.kind;
    }
  };

  V.MONO = '"Cascadia Mono", "Cascadia Code", Consolas, "SF Mono", Menlo, monospace';
  function fonts(opts) {
    const fs = (opts && opts.fontSize) || 13;
    const fam = (opts && opts.fontFamily) || '"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif';
    const mono = V.MONO;
    return {
      size: fs,
      label: '600 ' + fs + 'px ' + fam,
      sub: (fs - 2) + 'px ' + mono, // file:line, paths: monospace
      mono: (fs - 2) + 'px ' + mono,
      badge: '500 ' + Math.max(9, fs - 3) + 'px ' + mono,
      header: '600 ' + (fs + 1) + 'px ' + fam,
    };
  }
  V.fonts = fonts;

  /** Preferred size of a leaf node from its text. */
  function sizeLeaf(n, F, scale, opts) {
    const padY = Math.round(7 * scale);
    const maxW = Math.round(((opts && opts.maxLabelWidth) || 300) * scale);
    const badgeW = n.badge ? U.measure(n.badge, F.badge) + 12 : 0;
    const lw = U.measure(n.label, F.label);
    const sw = n.sub ? U.measure(n.sub, F.sub) : 0;
    // must match canvas._nodeEl: text starts at 10*scale+4 (past the colour stripe), the badge sits 10*scale+4 from the
    // right edge, a folder icon takes 20px, the open toggle of a folded file box 16px; +3 slack so rounding never clips the last character
    const inset = (10 * scale + 4) * 2 + (n.type === 'dir' ? 20 : 0) + (n.folded ? 16 : 0);
    let w = Math.ceil(Math.max(lw + badgeW + 2, sw) + inset + 3);
    w = U.clamp(w, Math.round(70 * scale), maxW + inset + 3);
    const lineH = F.size * 1.3;
    const h = Math.round(padY * 2 + lineH + (n.sub ? (F.size - 2) * 1.3 + 2 : 0));
    n.w = Math.round(w);
    n.h = Math.max(h, Math.round(26 * scale));
    n.textMax = n.w - inset - 3;
  }
  function groupHeader(n, F, scale) {
    const lw = U.measure(n.label, F.header) + (n.badge ? U.measure(n.badge, F.badge) + 16 : 0) + (n.sub ? U.measure(n.sub, F.sub) + 12 : 0);
    n.headerH = Math.round(F.size * 1.35 + 14 * scale);
    // + the fold toggle and the language dot the canvas puts in front of a file box's name
    n.minW = Math.round(lw + 28 + (n.fnBox ? 18 : 0) + (n.type === 'file' && n.lang ? 14 : 0));
  }

  // ------------------------------------------------------------------------------------------
  // Graph helpers
  // ------------------------------------------------------------------------------------------
  const adjCache = new WeakMap();
  /** Adjacency of the model graph at file or symbol level, filtered by edge types and confidence. */
  V.adjacency = function (model, level, filters) {
    const key = level + '|' + Object.keys(filters.edgeTypes).filter((k) => filters.edgeTypes[k]).join(',') + '|' + filters.minConf;
    let per = adjCache.get(model);
    if (!per) adjCache.set(model, (per = new Map()));
    if (per.has(key)) return per.get(key);
    const out = new Map(), inc = new Map();
    const edges = level === 'file' ? model.fileEdges : model.symEdges;
    for (const e of edges) {
      if (e.from === e.to) continue;
      if (e.conf < filters.minConf) continue;
      let ok = false;
      for (const t in e.types) if (filters.edgeTypes[t]) { ok = true; break; }
      if (!ok) continue;
      let a = out.get(e.from); if (!a) out.set(e.from, (a = [])); a.push(e);
      let b = inc.get(e.to); if (!b) inc.set(e.to, (b = [])); b.push(e);
    }
    const r = { out, in: inc };
    per.set(key, r);
    return r;
  };

  /**
   * Layers from a focus node. dir: 'out' (what it depends on), 'in' (what depends on it), 'both'.
   * Returns {layer: Map(id -> signed depth), byLayer: Map(depth -> [ids]), parent: Map(id -> [ids one layer closer]), maxOut, maxIn}
   */
  /** A real function / method: not a class, a module or a file's top-level script code (tests only while tests are shown). */
  V.isFunctionLike = function (s, filters) {
    if (!s || !A.FUNCTIONISH.has(s.kind) || s.kind === 'toplevel' || s.kind === 'module') return false;
    if ((s.isTest || s.kind === 'test') && filters && filters.showTests === false) return false;
    return true;
  };
  /** originId: one model id, or several (all files or all symbols): then every layer counts from the nearest of them. */
  V.layersFrom = function (model, originId, opt) {
    const origins = Array.isArray(originId) ? U.uniq(originId) : [originId];
    const level = origins[0].startsWith('f:') ? 'file' : 'sym';
    const adj = V.adjacency(model, level, opt.filters);
    const keep = opt.fnOnly && level === 'sym' ? (id) => V.isFunctionLike(model.symbols.get(id), opt.filters) : null;
    const maxDepth = opt.maxDepth || 12;
    const cap = opt.capPerLayer || 400;
    const layer = new Map(origins.map((id) => [id, 0]));
    const parent = new Map();
    const byLayer = new Map([[0, origins.slice()]]);
    let maxOut = 0, maxIn = 0;
    const run = (sign, getNbrs) => {
      let frontier = origins.slice();
      for (let d = 1; d <= maxDepth && frontier.length; d++) {
        const next = [];
        for (const u of frontier) {
          for (const v of getNbrs(u)) {
            if (keep && !keep(v)) continue;
            if (layer.has(v)) {
              if (layer.get(v) === sign * d) { const p = parent.get(v); if (p && !p.includes(u)) p.push(u); }
              continue;
            }
            if (next.length >= cap) continue;
            layer.set(v, sign * d);
            parent.set(v, [u]);
            next.push(v);
          }
        }
        if (next.length) {
          byLayer.set(sign * d, next);
          if (sign > 0) maxOut = d; else maxIn = d;
        }
        frontier = next;
      }
    };
    if (opt.dir === 'out' || opt.dir === 'both') run(1, (u) => (adj.out.get(u) || []).map((e) => e.to));
    if (opt.dir === 'in' || opt.dir === 'both') run(-1, (u) => (adj.in.get(u) || []).map((e) => e.from));
    return { origin: origins[0], origins, level, layer, byLayer, parent, maxOut, maxIn, adj, fnOnly: !!keep };
  };

  /** Which layers to show from a spec like {mode:'range', from:1, to:3} or {mode:'only', n:3} or {mode:'set', set:[1,3]} */
  V.layerSelected = function (spec, absDepth) {
    if (absDepth === 0) return true;
    if (!spec) return absDepth <= 3;
    if (spec.mode === 'only') return absDepth === spec.n;
    if (spec.mode === 'set') return (spec.set || []).includes(absDepth);
    if (spec.mode === 'all') return true;
    return absDepth >= (spec.from || 1) && absDepth <= (spec.to || 3);
  };
  V.layerMax = function (spec, available) {
    if (!spec || spec.mode === 'all') return available;
    if (spec.mode === 'only') return Math.min(spec.n, available);
    if (spec.mode === 'set') return Math.min(Math.max(0, ...(spec.set || [0])), available);
    return Math.min(spec.to || 3, available);
  };

  /** Files / symbols that use a library (optionally also everything that depends on them). */
  V.libUsers = function (model, libId, transitive, filters) {
    const L = model.libs.get(libId);
    if (!L) return { files: new Set(), syms: new Set(), direct: new Set() };
    const files = new Set(L.files);
    const syms = new Set(L.syms);
    const direct = new Set([...L.files].map((p) => 'f:' + p).concat([...L.syms]));
    if (transitive) {
      const adjS = V.adjacency(model, 'sym', filters);
      const q = [...syms];
      while (q.length) {
        const id = q.pop();
        for (const e of adjS.in.get(id) || []) if (!syms.has(e.from)) { syms.add(e.from); q.push(e.from); }
      }
      for (const id of syms) { const s = model.symbols.get(id); if (s) files.add(s.file); }
      const adjF = V.adjacency(model, 'file', filters);
      const qf = [...files].map((p) => 'f:' + p);
      const seenF = new Set(qf);
      while (qf.length) {
        const id = qf.pop();
        for (const e of adjF.in.get(id) || []) if (!seenF.has(e.from)) { seenF.add(e.from); qf.push(e.from); files.add(e.from.slice(2)); }
      }
    }
    return { files, syms, direct };
  };

  // ------------------------------------------------------------------------------------------
  // Builders
  // ------------------------------------------------------------------------------------------
  function newGraph(kind) {
    return { kind, nodes: new Map(), edges: [], roots: [], notes: [], rep: new Map(), focus: null, layers: null };
  }
  function addNode(g, n) {
    n.children = n.children || [];
    g.nodes.set(n.id, n);
    if (n.parent) { const p = g.nodes.get(n.parent); if (p) p.children.push(n.id); }
    else g.roots.push(n.id);
    return n;
  }
  function typesAllowed(types, filters) {
    const out = Object.create(null);
    let any = false;
    for (const t in types) if (filters.edgeTypes[t]) { out[t] = types[t]; any = true; }
    return any ? out : null;
  }
  function edgeAgg() {
    const m = new Map();
    return {
      add(from, to, e, types) {
        const key = from + '\u0001' + to;
        let x = m.get(key);
        if (!x) { x = { id: '', from, to, types: Object.create(null), n: 0, conf: 0, model: [], lines: [] }; m.set(key, x); }
        for (const t in types) x.types[t] = (x.types[t] || 0) + types[t];
        x.n += e.n || 1;
        if ((e.conf || 1) > x.conf) x.conf = e.conf || 1;
        if (x.model.length < 400) x.model.push(e.id);
        return x;
      },
      list(prefix) {
        let i = 0;
        const out = [];
        for (const x of m.values()) { x.type = A.primaryType(x.types); x.id = prefix + (i++).toString(36); out.push(x); }
        return out;
      },
    };
  }

  function fileVisible(f, filters, hidden, onlyDirs) {
    if (hidden.has(f.id)) return false;
    if (!filters.showTests && f.isTest) return false;
    if (onlyDirs.length && !onlyDirs.some((d) => f.path === d || f.path.startsWith(d + '/'))) return false;
    if (filters.onlyTypes && filters.onlyTypes.length && !filters.onlyTypes.includes(V.fileType(f))) return false;
    for (let d = f.dir; ; d = U.dirname(d)) { if (hidden.has('d:' + d)) return false; if (!d) break; }
    return true;
  }
  function symVisible(s, filters, hidden) {
    if (hidden.has(s.id)) return false;
    if (s.isTest && !filters.showTests) return false;
    if (s.kind === 'toplevel' && !filters.showTopLevel) return false;
    if (s.kind === 'macro' && !filters.showMacros) return false;
    if (A.TYPEISH.has(s.kind) && !filters.showTypes) return false;
    if (s.kind === 'type') return false; // type aliases: no behaviour of their own
    if (s.isDecl && !filters.showDecls) return false;
    return true;
  }
  function fileSub(f) {
    const parts = [];
    if (f.langName) parts.push(f.langName);
    else if (f.cat && f.cat !== 'code') parts.push(f.cat);
    if (f.lines) parts.push(U.fmt(f.lines) + ' lines');
    else if (f.size) parts.push(U.bytes(f.size));
    const nf = f.symbols ? f.symbols.length : 0;
    if (nf) parts.push(nf + (nf === 1 ? ' symbol' : ' symbols'));
    return parts.join(' · ');
  }

  /** Folder containers for a set of files, merging single-child folder chains ("include/eustass"). */
  function buildFolders(g, model, files, filters, F, scale, opts) {
    const collapsedUser = new Set(filters.collapsed || []);
    const expandedUser = new Set(filters.expanded || []);
    const dirsUsed = new Map(); // dir path -> count of visible files below
    for (const f of files) for (let d = f.dir; ; d = U.dirname(d)) { dirsUsed.set(d, (dirsUsed.get(d) || 0) + 1); if (!d) break; }
    // children per dir (visible)
    const kidsDirs = new Map(), kidsFiles = new Map();
    for (const d of dirsUsed.keys()) if (d) { const p = U.dirname(d); let a = kidsDirs.get(p); if (!a) kidsDirs.set(p, (a = [])); a.push(d); }
    for (const f of files) { let a = kidsFiles.get(f.dir); if (!a) kidsFiles.set(f.dir, (a = [])); a.push(f); }
    // auto-collapse big trees: expand folders breadth-first until the visible node budget is used
    const budget = opts.autoBudget || 140;
    const foldersOnly = !!opts.foldersOnly;
    const autoCollapsed = new Set();
    if ((foldersOnly ? dirsUsed.size : files.length) > budget) {
      let visible = 0;
      const q = [''];
      const open = new Set();
      while (q.length) {
        const d = q.shift();
        const nd = (kidsDirs.get(d) || []).length, nf0 = (kidsFiles.get(d) || []).length, nf = foldersOnly ? Math.min(1, nf0) : nf0;
        if (d && visible + nd + nf > budget && !expandedUser.has('d:' + d)) { autoCollapsed.add(d); continue; }
        open.add(d);
        visible += nd + nf;
        for (const c of kidsDirs.get(d) || []) q.push(c);
      }
    }
    const isCollapsed = (d) => d && (collapsedUser.has('d:' + d) || (foldersOnly && !(kidsDirs.get(d) || []).length) || (autoCollapsed.has(d) && !expandedUser.has('d:' + d)));
    // representative container id for each dir (after chain merging)
    const dirNode = new Map();
    const make = (d, parentId) => {
      // merge chains: dir with exactly one subdir and no files
      let label = U.basename(d);
      let cur = d;
      while (!isCollapsed(cur) && (kidsFiles.get(cur) || []).length === 0 && (kidsDirs.get(cur) || []).length === 1 && !collapsedUser.has('d:' + cur)) {
        const only = kidsDirs.get(cur)[0];
        label += '/' + U.basename(only);
        dirNode.set(cur, 'd:' + only);
        cur = only;
      }
      const id = 'd:' + cur;
      const dir = model.dirs.get(cur);
      const collapsed = isCollapsed(cur);
      const count = dirsUsed.get(cur) || 0;
      const n = addNode(g, {
        id, type: 'dir', label, sub: collapsed ? count + ' files' : '', badge: collapsed ? 'folder' : null, ref: dir, parent: parentId,
        isGroup: !collapsed, collapsed, leafFolder: foldersOnly && !(kidsDirs.get(cur) || []).length, colorKey: cur, depth: parentId ? g.nodes.get(parentId).depth + 1 : 0, path: cur, autoCollapsed: autoCollapsed.has(cur) && !collapsedUser.has('d:' + cur),
      });
      dirNode.set(cur, id);
      if (collapsed) { n.sub = count + (count === 1 ? ' file' : ' files') + (dir ? ' · ' + U.fmt(dir.lines) + ' lines' : ''); sizeLeaf(n, F, scale, opts); return; }
      groupHeader(n, F, scale);
      for (const c of (kidsDirs.get(cur) || []).sort()) make(c, id);
    };
    for (const c of (kidsDirs.get('') || []).sort()) make(c, null);
    /** container (or collapsed folder node) for a file */
    const containerOf = (f) => {
      let collapsedInto = null; // the outermost collapsed folder above the file wins
      for (let d = f.dir; d; d = U.dirname(d)) {
        const n = g.nodes.get(dirNode.get(d));
        if (n && n.collapsed) collapsedInto = n.id;
      }
      if (collapsedInto) return { collapsedInto };
      const id = dirNode.get(f.dir);
      return { parent: id && g.nodes.has(id) ? id : null };
    };
    return containerOf;
  }

  V.build = function (model, opts) {
    const view = opts.view || 'files';
    const filters = Object.assign(V.defaultFilters(), opts.filters || {});
    const F = fonts(opts);
    const scale = opts.nodeScale || 1;
    if (view === 'layers') return buildLayers(model, opts, filters, F, scale);
    if (view === 'files') return buildFiles(model, opts, filters, F, scale);
    if (view === 'folders') return buildFiles(model, Object.assign({}, opts, { groupBy: 'folder', foldersOnly: true }), filters, F, scale);
    return buildSymbols(model, opts, filters, F, scale, view);
  };

  // ---- Files view ----
  function buildFiles(model, opts, filters, F, scale) {
    const foldersOnly = !!opts.foldersOnly; // Folders view: every folder without sub-folders is one box, its files inside
    const g = newGraph(foldersOnly ? 'folders' : 'files');
    const hidden = new Set(filters.hidden || []);
    const onlyDirs = filters.onlyDirs || [];
    const connected = new Set();
    for (const e of model.fileEdges) { connected.add(e.from); connected.add(e.to); }
    const files = [];
    for (const f of model.files.values()) {
      if (!fileVisible(f, filters, hidden, onlyDirs)) continue;
      const isCode = f.cat === 'code' || f.cat === 'header' || f.parsed;
      if (!isCode && !(filters.onlyTypes && filters.onlyTypes.length)) { // types picked in the Types tab: every file of them
        if (filters.nonCode === 'none') continue;
        if (filters.nonCode === 'connected' && !connected.has(f.id)) continue;
      }
      files.push(f);
    }
    if (filters.hideIsolated) {
      const keep = files.filter((f) => connected.has(f.id));
      if (keep.length) files.splice(0, files.length, ...keep);
    }
    const grp = opts.groupBy || (filters.groupFolders === false ? 'none' : 'folder');
    const containerOf = grp === 'none' ? (() => ({ parent: null })) : buildFolders(g, model, files, filters, F, scale, opts);
    for (const f of files.sort((a, b) => (a.path < b.path ? -1 : 1))) {
      const c = containerOf(f);
      if (c.collapsedInto) { g.rep.set(f.id, c.collapsedInto); continue; }
      if (foldersOnly) { // the files of a folder that also has sub-folders: one box beside its sub-folders
        const hid = 'h:' + f.dir;
        let h = g.nodes.get(hid);
        if (!h) {
          h = addNode(g, { id: hid, type: 'dir', label: '', sub: '', badge: 'files', ref: model.dirs.get(f.dir) || null, parent: c.parent, collapsed: true, filesHere: true, colorKey: f.dir, path: f.dir, nFiles: 0 });
        }
        h.nFiles++;
        g.rep.set(f.id, hid);
        continue;
      }
      const n = addNode(g, { id: f.id, type: 'file', label: f.name, sub: fileSub(f), badge: f.isTest ? 'test' : (f.cat !== 'code' && f.cat !== 'header' ? f.cat : null), ref: f, parent: c.parent, colorKey: f.dir, lang: f.lang });
      sizeLeaf(n, F, scale, opts);
      g.rep.set(f.id, f.id);
    }
    for (const n of g.nodes.values()) if (n.filesHere) {
      n.label = U.plural(n.nFiles, 'file');
      n.sub = n.path ? 'in ' + U.basename(n.path) + '/' : 'at the top of the repo';
      sizeLeaf(n, F, scale, opts);
    }
    pruneEmptyGroups(g);
    const agg = edgeAgg();
    const redirect = filters.viaInterfaces !== false ? interfaceRedirector(model, g) : null;
    for (const e of model.fileEdges) {
      if (e.conf < filters.minConf) continue;
      const types = typesAllowed(e.types, filters);
      if (!types) continue;
      const a = g.rep.get(e.from);
      if (!a) continue;
      for (const part of redirect ? redirect(e, types) : [{ to: e.to, types }]) {
        const b = g.rep.get(part.to);
        if (!b || a === b) continue;
        agg.add(a, b, part.e || e, part.types);
      }
    }
    g.edges = agg.list('ve');
    if (filters.showLibs) addLibNodes(g, model, filters, F, scale, opts, (path) => g.rep.get('f:' + path));
    finish(g, F, scale);
    return g;
  }

  /**
   * "Smart" file links: point uses at the interface the caller actually sees.
   *  - a call/ref/instantiate into an implementation file (foo.cpp) is drawn to the header the caller
   *    includes (directly or through other headers) and that foo.cpp implements (foo.hpp);
   *  - a Python -> C++ binding call is drawn to the file that declares the binding (py_foo.cpp).
   * The counts stay on the edge (tooltip: "Imports x1, Calls x50"), only the drawing gets simpler:
   * one line per real dependency instead of one to the header and another to the .cpp.
   */
  const REDIRECTABLE = new Set(['call', 'ref', 'instantiate', 'render', 'inferred']);
  function interfaceRedirector(model, g) {
    const imports = new Map(), implHeaders = new Map();
    const add = (m, k, v) => { let s = m.get(k); if (!s) m.set(k, (s = new Set())); s.add(v); };
    for (const e of model.fileEdges) {
      if (e.types.import) add(imports, e.from, e.to);
      if (e.types.implements) add(implHeaders, e.from, e.to);
    }
    if (!implHeaders.size && !model.nativeModules.length) return null;
    const closureCache = new Map();
    const closure = (id) => { // files reachable through imports (bounded)
      let c = closureCache.get(id);
      if (c) return c;
      c = new Map();
      const q = [[id, 0]];
      while (q.length && c.size < 400) {
        const [x, d] = q.shift();
        for (const y of imports.get(x) || []) if (!c.has(y) && y !== id) { c.set(y, d + 1); q.push([y, d + 1]); }
      }
      closureCache.set(id, c);
      return c;
    };
    const stem = (id) => U.stripExt(U.basename(id)).toLowerCase();
    return function (e, types) {
      const moved = Object.create(null), kept = Object.create(null);
      let nMoved = 0, nKept = 0, target = null, bindTarget = null;
      // binding calls -> where the binding is declared
      if (types.binding && e.via && e.via.length) {
        const cnt = new Map();
        for (const v of e.via) if (v && v.file) cnt.set(v.file, (cnt.get(v.file) || 0) + 1);
        let best = null, bn = 0;
        for (const [f, n] of cnt) if (n > bn) { best = f; bn = n; }
        if (best && 'f:' + best !== e.from && g.rep.has('f:' + best)) bindTarget = 'f:' + best;
      }
      // calls into an implementation file -> the header the caller sees
      const hs = implHeaders.get(e.to);
      if (hs) {
        const seen = closure(e.from);
        let bestD = Infinity;
        for (const h of hs) {
          if (h === e.from || !seen.has(h) || !g.rep.has(h)) continue;
          const d = seen.get(h) - (stem(h) === stem(e.to) ? 0.5 : 0);
          if (d < bestD) { bestD = d; target = h; }
        }
      }
      for (const t in types) {
        if (t === 'binding' && bindTarget) { moved.binding = types[t]; nMoved += types[t]; }
        else if (target && REDIRECTABLE.has(t)) { moved[t] = types[t]; nMoved += types[t]; }
        else { kept[t] = types[t]; nKept += types[t]; }
      }
      if (!nMoved) return [{ to: e.to, types }];
      const out = [];
      if (nKept) out.push({ to: e.to, types: kept, e: { id: e.id, n: nKept, conf: e.conf } });
      if (moved.binding && bindTarget) {
        out.push({ to: bindTarget, types: { binding: moved.binding }, e: { id: e.id, n: moved.binding, conf: e.conf } });
        delete moved.binding;
      }
      const rest = Object.keys(moved);
      if (rest.length) out.push({ to: target, types: moved, e: { id: e.id, n: rest.reduce((a, t) => a + moved[t], 0), conf: e.conf } });
      return out;
    };
  }

  // ---- Functions / Nested views ----
  function buildSymbols(model, opts, filters, F, scale, view) {
    const g = newGraph(view);
    const nested = view === 'nested';
    const hidden = new Set(filters.hidden || []);
    const onlyDirs = filters.onlyDirs || [];
    const fileOk = new Map();
    for (const f of model.files.values()) fileOk.set(f.path, fileVisible(f, filters, hidden, onlyDirs));
    let syms = [];
    for (const s of model.symbols.values()) {
      if (!fileOk.get(s.file)) continue;
      if (!symVisible(s, filters, hidden)) continue;
      syms.push(s);
    }
    // degree within the visible set, to trim huge graphs and isolated nodes
    const vis = new Set(syms.map((s) => s.id));
    const deg = new Map();
    for (const e of model.symEdges) {
      if (e.from === e.to || !vis.has(e.from) || !vis.has(e.to)) continue;
      if (!typesAllowed(e.types, filters) || e.conf < filters.minConf) continue;
      deg.set(e.from, (deg.get(e.from) || 0) + 1);
      deg.set(e.to, (deg.get(e.to) || 0) + 1);
    }
    if (filters.hideIsolated || (!nested && syms.length > 60)) {
      const keepTypes = (s) => A.TYPEISH.has(s.kind) && (s.fields || s.bases);
      const conn = syms.filter((s) => deg.get(s.id) || (nested && keepTypes(s)));
      if (filters.hideIsolated || conn.length > syms.length * 0.5) {
        if (conn.length < syms.length) g.notes.push((syms.length - conn.length) + ' unconnected ' + (syms.length - conn.length === 1 ? 'symbol is' : 'symbols are') + ' hidden (turn on "Show unconnected" to see them).');
        syms = conn;
      }
    }
    // file  a box per file ("page") holding its functions
    // folder  light folder areas keep the functions of each folder together (Nested: folder boxes around the file boxes)
    // none  every function on its own
    const grp = nested ? opts.groupBy || (filters.groupFolders ? 'folder' : 'file') : opts.groupBy || (filters.funcFolders === false ? 'none' : 'file');
    const foldable = nested || grp === 'file';
    let folded = new Set(filters.folded || []);
    // a big codebase starts as an overview: every file folded into one box (until the user folds / opens something)
    if (foldable && filters.folded == null && syms.length > V.AUTO_FOLD) {
      folded = new Set();
      for (const x of model.symbols.values()) folded.add('f:' + x.file);
      g.autoFolded = [...folded].sort();
      g.notes.push('Big codebase: every file starts folded into one box, so the whole thing fits. Open a file with the arrow on it, or all of them with "Open files" (top left).');
    }
    // the limit counts the functions that get their own box, not the ones inside folded files
    const max = filters.maxNodes || 900;
    const shown = foldable ? syms.filter((x) => !folded.has('f:' + x.file)) : syms;
    if (shown.length > max) {
      shown.sort((a, b) => (deg.get(b.id) || 0) - (deg.get(a.id) || 0));
      g.notes.push('Showing the ' + max + ' most connected of ' + U.fmt(shown.length) + ' symbols. Fold some files, narrow it down with the Explorer (pick folders) or raise the limit in Settings.');
      const keep = new Set(shown.slice(0, max).map((x) => x.id));
      syms = syms.filter((x) => keep.has(x.id) || foldable && folded.has('f:' + x.file));
    }
    const symSet = new Set(syms.map((s) => s.id));

    if (!nested) {
      let containerOf = null;
      if (grp === 'folder') {
        const fileMap = new Map();
        for (const s of syms) fileMap.set(s.file, model.files.get(s.file));
        const fileList = [...fileMap.values()].filter(Boolean).sort((a, b) => (a.path < b.path ? -1 : 1));
        const dirs = new Set(fileList.map((f) => f.dir));
        if (dirs.size > 1) containerOf = buildFolders(g, model, fileList, filters, F, scale, Object.assign({}, opts, { autoBudget: 1e9 }));
      }
      const fileBox = new Map();
      for (const s of syms.sort((a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1) : a.line - b.line))) {
        const f = model.files.get(s.file);
        let parent = null;
        if (grp === 'file') {
          parent = fileBox.get(f.path);
          if (parent === undefined) {
            const shut = folded.has(f.id);
            const fb = addNode(g, {
              id: f.id, type: 'file', label: f.name, sub: U.dirname(f.path), badge: f.isTest ? 'test' : null, ref: f, parent: null,
              isGroup: !shut, folded: shut, colorKey: f.dir, lang: f.lang, path: f.path, fnBox: true,
            });
            if (shut) sizeLeaf(fb, F, scale, opts); else groupHeader(fb, F, scale);
            g.rep.set(f.id, f.id);
            fileBox.set(f.path, (parent = shut ? null : f.id));
          }
          if (parent === null) { // a folded file box stands in for its functions
            g.rep.set(s.id, f.id);
            const fb = g.nodes.get(f.id);
            fb.nFolded = (fb.nFolded || 0) + 1;
            continue;
          }
        } else if (containerOf) {
          const c = containerOf(f);
          if (c.collapsedInto) { g.rep.set(s.id, c.collapsedInto); continue; }
          parent = c.parent || null;
        }
        const n = addNode(g, { id: s.id, type: 'sym', label: V.symLabel(s, 'functions'), sub: grp === 'file' ? symSubNested(s) : f.name + ':' + s.line, badge: V.kindBadge(s), ref: s, parent, colorKey: f.dir, fileKey: f.path, lang: f.lang, kind: s.kind });
        sizeLeaf(n, F, scale, opts);
        g.rep.set(s.id, s.id);
      }
      // folded file boxes say what they hold
      for (const n of g.nodes.values()) if (n.folded) { n.sub = U.plural(n.nFolded || 0, 'function') + (n.sub ? ' · ' + n.sub : ''); sizeLeaf(n, F, scale, opts); }
      if (containerOf) pruneEmptyGroups(g);
    } else {
      // files that hold visible symbols (+ files linked at file level, e.g. data files)
      const files = new Map();
      for (const s of syms) files.set(s.file, model.files.get(s.file));
      if (filters.fileLinksInNested) {
        for (const e of model.fileEdges) {
          if (!typesAllowed(e.types, filters)) continue;
          if (!(e.types.reference || e.types.import || e.types.implements)) continue;
          for (const id of [e.from, e.to]) {
            const f = model.files.get(id.slice(2));
            if (f && fileOk.get(f.path) && !files.has(f.path) && (filters.nonCode !== 'none' || f.cat === 'code' || f.cat === 'header')) {
              if ((f.cat === 'code' || f.cat === 'header') || filters.nonCode !== 'none') files.set(f.path, f);
            }
          }
        }
      }
      const fileList = [...files.values()].filter(Boolean).sort((a, b) => (a.path < b.path ? -1 : 1));
      const containerOf = grp === 'folder' ? buildFolders(g, model, fileList, filters, F, scale, Object.assign({}, opts, { autoBudget: 1e9 })) : () => ({ parent: null });
      const symsByFile = U.groupBy(syms, (s) => s.file);
      for (const f of fileList) {
        const c = containerOf(f);
        const mine = symsByFile.get ? symsByFile.get(f.path) : symsByFile[f.path];
        if (c.collapsedInto) {
          g.rep.set(f.id, c.collapsedInto);
          for (const s of mine || []) g.rep.set(s.id, c.collapsedInto);
          continue;
        }
        const parentId = c.parent;
        const has = mine && mine.length;
        const shut = has && folded.has(f.id);
        const fnode = addNode(g, { id: f.id, type: 'file', label: f.name, sub: fileSub(f), badge: f.isTest ? 'test' : null, ref: f, parent: parentId, isGroup: !!has && !shut, folded: shut, fnBox: !!has, colorKey: f.dir, lang: f.lang, path: f.path });
        g.rep.set(f.id, f.id);
        if (shut) { for (const s of mine) g.rep.set(s.id, f.id); sizeLeaf(fnode, F, scale, opts); continue; } // its sub already counts the symbols
        if (!has) { sizeLeaf(fnode, F, scale, opts); continue; }
        groupHeader(fnode, F, scale);
        // class boxes
        const classBox = new Map();
        if (filters.groupClasses) {
          for (const s of mine) {
            if (!A.TYPEISH.has(s.kind)) continue;
            const kids = mine.filter((m) => m.parent === s.id && !A.TYPEISH.has(m.kind));
            if (!kids.length) continue;
            classBox.set(s.id, true);
          }
        }
        const order = mine.slice().sort((a, b) => a.line - b.line);
        for (const s of order) {
          if (classBox.has(s.id)) {
            const cn = addNode(g, { id: s.id, type: 'sym', label: V.symLabel(s, 'nested'), sub: '', badge: V.kindBadge(s), ref: s, parent: f.id, isGroup: true, colorKey: f.dir, fileKey: f.path, lang: f.lang, kind: s.kind, classBox: true });
            groupHeader(cn, F, scale);
            g.rep.set(s.id, s.id);
          }
        }
        for (const s of order) {
          if (classBox.has(s.id)) continue;
          const inClass = s.parent && classBox.has(s.parent);
          const n = addNode(g, {
            id: s.id, type: 'sym', label: V.symLabel(s, inClass ? 'nested-in-class' : 'nested'), sub: symSubNested(s), badge: V.kindBadge(s), ref: s,
            parent: inClass ? s.parent : f.id, colorKey: f.dir, fileKey: f.path, lang: f.lang, kind: s.kind,
          });
          sizeLeaf(n, F, scale, opts);
          g.rep.set(s.id, s.id);
        }
      }
      pruneEmptyGroups(g);
    }
    // edges
    const agg = edgeAgg();
    const linked = new Set();
    for (const e of model.symEdges) {
      if (e.conf < filters.minConf || e.from === e.to) continue;
      if (!symSet.has(e.from) || !symSet.has(e.to)) continue;
      const types = typesAllowed(e.types, filters);
      if (!types) continue;
      const a = g.rep.get(e.from), b = g.rep.get(e.to);
      if (!a || !b || a === b) continue;
      agg.add(a, b, e, types);
      const sa = model.symbols.get(e.from), sb = model.symbols.get(e.to);
      linked.add(sa.file + '\u0001' + sb.file);
    }
    if (nested && filters.fileLinksInNested) {
      for (const e of model.fileEdges) {
        const a = g.rep.get(e.from), b = g.rep.get(e.to);
        if (!a || !b || a === b) continue;
        const types = typesAllowed(e.types, filters);
        if (!types) continue;
        const fileOnly = Object.create(null);
        let any = false;
        for (const t of ['import', 'implements', 'reference']) if (types[t]) { fileOnly[t] = types[t]; any = true; }
        if (!any) continue;
        if (linked.has(e.from.slice(2) + '\u0001' + e.to.slice(2)) && !fileOnly.reference) continue; // calls already show the link
        agg.add(a, b, e, fileOnly);
      }
    }
    g.edges = agg.list('ve');
    if (filters.showLibs) addLibNodes(g, model, filters, F, scale, opts, null, symSet);
    finish(g, F, scale);
    return g;
  }
  function symSubNested(s) {
    if (s.kind === 'toplevel') return 'runs when the file runs';
    if (s.kind === 'test') return 'test · line ' + s.line;
    if (A.TYPEISH.has(s.kind)) return (s.fields ? s.fields.length + ' fields · ' : '') + 'line ' + s.line;
    const p = (s.params || []).filter(Boolean).map((x) => x.replace(/^\*+/, (m) => m)).filter((x) => x !== 'self' && x !== 'cls');
    let sig = '(' + p.join(', ') + ')';
    if (sig.length > 34) sig = sig.slice(0, 32) + '…)';
    return sig;
  }

  function addLibNodes(g, model, filters, F, scale, opts, fileRep, symSet) {
    const libs = [...model.libs.values()].filter((l) => !l.parent && (l.files.size || l.syms.size));
    const want = filters.libNodes && filters.libNodes.length ? new Set(filters.libNodes) : null;
    const box = addNode(g, { id: 'lib:box', type: 'libbox', label: 'External libraries', sub: '', ref: null, parent: null, isGroup: true, colorKey: '#lib' });
    groupHeader(box, F, scale);
    const agg = edgeAgg();
    for (const L of libs) {
      if (want && !want.has(L.id)) continue;
      const n = addNode(g, { id: L.id, type: 'lib', label: L.name, sub: L.kind === 'stdlib' ? 'standard library' : L.kind === 'unknown' ? 'external' : 'third-party', badge: L.eco === 'cpp' ? 'c++' : L.eco === 'cs' ? 'c#' : L.eco, ref: L, parent: 'lib:box', colorKey: '#lib' });
      sizeLeaf(n, F, scale, opts);
      if (fileRep) {
        for (const p of L.files) { const r = fileRep(p); if (r) agg.add(r, L.id, { id: 'lib', n: 1, conf: 1 }, { library: 1 }); }
      } else {
        for (const id of L.syms) if (symSet.has(id)) { const r = g.rep.get(id); if (r) agg.add(r, L.id, { id: 'lib', n: 1, conf: 1 }, { library: 1 }); }
      }
    }
    if (!box.children.length) { g.nodes.delete('lib:box'); g.roots = g.roots.filter((r) => r !== 'lib:box'); return; }
    if (filters.edgeTypes.library) g.edges = g.edges.concat(agg.list('vl'));
  }

  // Order of the boxes inside every box: the builders put them by name (functions in source order), which is A-Z;
  // tidy then re-orders by the real positions of the links during the layout (GF.layout: two passes + slot refinement).

  function pruneEmptyGroups(g) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const n of [...g.nodes.values()]) {
        if (n.isGroup && n.children.length === 0 && n.type === 'dir') {
          g.nodes.delete(n.id);
          if (n.parent) { const p = g.nodes.get(n.parent); if (p) p.children = p.children.filter((c) => c !== n.id); }
          else g.roots = g.roots.filter((r) => r !== n.id);
          changed = true;
        }
      }
    }
  }

  function finish(g, F, scale) {
    // depth + group child counts
    const setDepth = (id, d) => { const n = g.nodes.get(id); n.depth = d; for (const c of n.children) setDepth(c, d + 1); };
    for (const r of g.roots) setDepth(r, 0);
    g.stats = { nodes: 0, groups: 0, edges: g.edges.length };
    for (const n of g.nodes.values()) { if (n.isGroup) g.stats.groups++; else g.stats.nodes++; }
  }

  // ---- Layers view ----
  function buildLayers(model, opts, filters, F, scale) {
    const g = newGraph('layers');
    const valid = (id) => id && (model.symbols.has(id) || (id.startsWith('f:') && model.files.has(id.slice(2))));
    // several origins (Ctrl+click): all files or all symbols, like the first one
    let origins = (opts.focusSet && opts.focusSet.length > 1 ? opts.focusSet : [opts.focus]).filter(valid);
    if (origins.length) { const fileLevel = origins[0].startsWith('f:'); origins = U.uniq(origins.filter((id) => id.startsWith('f:') === fileLevel)); }
    const origin = origins[0];
    if (!origin) {
      g.empty = true;
      return g;
    }
    const L = V.layersFrom(model, origins.length > 1 ? origins : origin, { dir: opts.layerDir || 'out', filters, maxDepth: 30, fnOnly: opts.layerFnOnly });
    g.focus = origin;
    g.focusSet = origins;
    g.layers = L;
    g.groupBy = opts.groupBy || 'file'; // how LY.groupColumns gathers each column
    g.order = opts.order || 'tidy';
    const spec = opts.layerSpec || { mode: 'range', from: 1, to: 3 };
    const ghostMode = opts.ghosts !== false;
    const maxShowOut = V.layerMax(spec, L.maxOut);
    const maxShowIn = V.layerMax(spec, L.maxIn);
    const shown = new Map(); // id -> 'full' | 'ghost'
    for (const id of origins) shown.set(id, 'full');
    for (const [id, d] of L.layer) {
      const ad = Math.abs(d);
      if (d === 0) continue;
      if ((d > 0 && ad > maxShowOut) || (d < 0 && ad > maxShowIn)) continue;
      if (V.layerSelected(spec, ad)) shown.set(id, 'full');
    }
    // ghosts: nodes on the paths from the origin to the shown nodes, in layers that are not selected
    if (ghostMode) {
      const stack = [...shown.keys()].filter((id) => L.layer.get(id) !== 0);
      while (stack.length) {
        const id = stack.pop();
        for (const p of L.parent.get(id) || []) {
          if (L.layer.get(p) === 0 || shown.has(p)) continue;
          shown.set(p, 'ghost');
          stack.push(p);
        }
      }
    }
    const isFile = L.level === 'file';
    for (const [id, how] of shown) {
      const d = L.layer.get(id);
      let n;
      if (isFile) {
        const f = model.files.get(id.slice(2));
        n = { id, type: 'file', label: f.name, sub: U.dirname(f.path) || '(root)', badge: null, ref: f, parent: null, colorKey: f.dir, lang: f.lang };
      } else {
        const s = model.symbols.get(id);
        const f = model.files.get(s.file);
        n = { id, type: 'sym', label: V.symLabel(s, 'functions'), sub: f.name + ':' + s.line, badge: V.kindBadge(s), ref: s, parent: null, colorKey: f.dir, fileKey: f.path, lang: f.lang, kind: s.kind };
      }
      n.layer = d;
      n.ghost = how === 'ghost';
      if (n.ghost) { n.label = n.label; n.w = Math.round(14 * scale); n.h = Math.round(14 * scale); }
      addNode(g, n);
      if (!n.ghost) sizeLeaf(n, F, scale, opts);
      g.rep.set(id, id);
    }
    // edges between consecutive layers (the BFS tree + every other edge that also steps one layer)
    const agg = edgeAgg();
    const adj = L.adj;
    for (const id of shown.keys()) {
      const d = L.layer.get(id);
      for (const e of adj.out.get(id) || []) {
        if (!shown.has(e.to)) continue;
        const dt = L.layer.get(e.to);
        const step = dt - d;
        const tree = step === 1;
        if (!tree && !opts.layerCrossEdges) continue;
        const types = typesAllowed(e.types, filters);
        if (!types) continue;
        const x = agg.add(id, e.to, e, types);
        x.layer = Math.max(Math.abs(d), Math.abs(dt));
        x.cross = !tree;
      }
    }
    g.edges = agg.list('vy');
    // layer columns (for the layout + header labels)
    g.columns = [];
    for (let d = -maxShowIn; d <= maxShowOut; d++) {
      const ids = [...shown.keys()].filter((id) => L.layer.get(id) === d);
      if (!ids.length) continue;
      g.columns.push({ depth: d, ids, ghost: d !== 0 && !V.layerSelected(spec, Math.abs(d)), count: (L.byLayer.get(d) || []).length });
    }
    g.layerInfo = { maxOut: L.maxOut, maxIn: L.maxIn, counts: [...L.byLayer.entries()].map(([d, ids]) => ({ depth: d, n: ids.length })) };
    finish(g, F, scale);
    return g;
  }
})(typeof window !== 'undefined' ? window : globalThis);
