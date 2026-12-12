/* GitFiler - application controller.
 * Loading pipeline, view switching, selection + layer highlighting, library highlighting, search,
 * persistence (settings, colors, positions per repo/view), undo, URL hash, keyboard shortcuts. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const V = GF.views;
  const T = GF.theme;
  const A = GF.analyzer;
  const S = GF.sources;
  const el = U.el;
  const $ = U.$;

  const DEFAULT_SETTINGS = {
    theme: 'dark',
    fontSize: 13,
    fontFamily: '"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif',
    nodeScale: 1,
    spacing: 1,
    layerSpacing: 1,
    lineWidth: 1.3,
    cornerRadius: 6,
    edgeRouting: 'POLYLINE', // straight lines, box edge to box edge
    hops: true,
    arrows: true,
    mergeEdges: false,
    bundleEdges: true,
    direction: 'RIGHT',
    edgeColorBy: 'type', // type | source | target | single
    nodeColorBy: 'folder', // folder | language | kind | heat | single
    palette: 'clear',
    design: 3,
    wheel: 'zoom',
    minimap: true,
    legend: true,
    maxLabelWidth: 280,
    thoroughness: 10,
    nodePlacement: 'BRANDES_KOEPF',
    animate: true,
    sidebar: true,
    details: true,
    parseVendored: false,
    maxFiles: 6000,
    groupBy: { files: 'folder', functions: 'file', nested: 'folder', layers: 'file', folders: 'folder' }, // see GF.views.GROUPS
    order: 'tidy', // tidy | az (GF.views.ORDERS)
    leftDrag: 'select', // left-drag on empty space: select (draw a box around things) | pan
  };
  const PERSIST_FILTERS = ['showTests', 'showTypes', 'showTopLevel', 'showMacros', 'showDecls', 'nonCode', 'showLibs', 'hideIsolated', 'groupFolders', 'funcFolders', 'groupClasses', 'fileLinksInNested', 'viaInterfaces', 'minConf', 'maxNodes', 'edgeTypes'];
  const LAYOUT_SETTINGS = ['fontSize', 'fontFamily', 'nodeScale', 'spacing', 'layerSpacing', 'edgeRouting', 'mergeEdges', 'bundleEdges', 'direction', 'maxLabelWidth', 'thoroughness', 'nodePlacement'];

  const App = GF.app = new U.Emitter();
  Object.assign(App, {
    model: null,
    source: null,
    vg: null,
    view: 'files',
    selection: [], // view-graph node ids
    primary: null,
    focus: null, // Layers view origin (model id)
    focusSet: null, // several origins at once (Ctrl+click several, then L): model ids, focus is the first
    layer: { dir: 'out', spec: { mode: 'range', from: 1, to: 3 }, ghosts: true, cross: false, active: true, fnOnly: true, autoSpec: true },
    libSel: { ids: [], transitive: false, dim: true },
    typeSel: { ids: [], dim: true }, // file types lit up from the Types tab (GF.views.fileType)
    searchHits: null,
    layoutCache: new Map(),
    undoStack: [],
    redoStack: [],
  });

  // ------------------------------------------------------------------------------------------
  // Persistence
  // ------------------------------------------------------------------------------------------
  function loadPrefs() {
    const saved = U.store.get('settings', {});
    if ((saved.design || 0) < 2) { // the old look's fonts / palette / line weights give way to the new defaults once
      for (const k of ['fontFamily', 'palette', 'lineWidth', 'cornerRadius']) delete saved[k];
      if (saved.theme && !T.THEMES[saved.theme] || saved.theme === 'midnight') delete saved.theme;
      saved.design = 2;
    }
    if (saved.design < 3) { // straight lines and the clearer colours become the defaults once
      for (const k of ['edgeRouting', 'palette']) delete saved[k];
      saved.design = 3;
      U.store.set('settings', saved);
    }
    App.settings = Object.assign({}, DEFAULT_SETTINGS, saved);
    App.settings.groupBy = Object.assign({}, DEFAULT_SETTINGS.groupBy); // not the saved one: every visit starts grouped by folders
    if (!V.ORDERS.some((o) => o[0] === App.settings.order)) App.settings.order = 'tidy'; // (Most used / Biggest are gone)
    const f = V.defaultFilters();
    const savedF = U.store.get('filters', {});
    for (const k of PERSIST_FILTERS) if (savedF[k] !== undefined) f[k] = k === 'edgeTypes' ? Object.assign(f.edgeTypes, savedF[k]) : savedF[k];
    App.filters = f;
    App.colors = Object.assign({ edge: {}, layers: {}, inLayers: {}, kinds: {} }, U.store.get('colors', {}));
    const ly = U.store.get('layer', null);
    if (ly) Object.assign(App.layer, ly, { active: true });
  }
  App.saveSettings = U.debounce(() => U.store.set('settings', App.settings), 200);
  App.saveFilters = U.debounce(() => {
    const out = {};
    for (const k of PERSIST_FILTERS) out[k] = App.filters[k];
    U.store.set('filters', out);
  }, 200);
  App.saveColors = U.debounce(() => U.store.set('colors', App.colors), 200);
  App.saveLayer = U.debounce(() => U.store.set('layer', { dir: App.layer.dir, spec: App.layer.spec, ghosts: App.layer.ghosts, cross: App.layer.cross, fnOnly: App.layer.fnOnly, autoSpec: App.layer.autoSpec }), 200);
  function repoKey() { const r = App.model && App.model.repo; return r ? 'repo:' + (r.source === 'local' ? 'local/' + r.name : r.fullName.toLowerCase()) : null; }
  // folded: null = never chosen (a big codebase then starts folded, see GF.views.AUTO_FOLD)
  App.repoPrefs = { folderColors: {}, positions: {}, hidden: [], collapsed: [], expanded: [], folded: null };
  function loadRepoPrefs() {
    const k = repoKey();
    App.repoPrefs = Object.assign({ folderColors: {}, positions: {}, hidden: [], collapsed: [], expanded: [], folded: null }, (k && U.store.get(k, {})) || {});
    App.filters.hidden = App.repoPrefs.hidden.slice();
    App.filters.collapsed = App.repoPrefs.collapsed.slice();
    App.filters.expanded = App.repoPrefs.expanded.slice();
    App.filters.folded = Array.isArray(App.repoPrefs.folded) ? App.repoPrefs.folded.slice() : null;
    App.filters.onlyDirs = [];
    App.filters.onlyTypes = [];
    App.typeSel.ids = [];
  }
  App.saveRepoPrefs = U.debounce(() => {
    const k = repoKey();
    if (!k) return;
    App.repoPrefs.hidden = App.filters.hidden.slice();
    App.repoPrefs.collapsed = App.filters.collapsed.slice();
    App.repoPrefs.expanded = App.filters.expanded.slice();
    App.repoPrefs.folded = Array.isArray(App.filters.folded) ? App.filters.folded.slice() : null;
    U.store.set(k, App.repoPrefs);
  }, 300);

  // ------------------------------------------------------------------------------------------
  // Style for the canvas
  // ------------------------------------------------------------------------------------------
  App.folderColors = null;
  App.recolor = function () {
    if (!App.model) return;
    App.folderColors = T.folderColors(App.model, App.settings.palette, App.repoPrefs.folderColors, App.settings.theme);
  };
  App.colorOfDir = function (dir) {
    const fc = App.folderColors;
    if (!fc) return '#8b949e';
    for (let d = dir; ; d = U.dirname(d)) { if (fc.has(d)) return fc.get(d); if (!d) break; }
    return fc.get('') || '#8b949e';
  };
  App.style = function () {
    const st = App.settings;
    const theme = T.THEMES[st.theme] || T.THEMES.dark;
    const edgeColors = T.edgeColors(st.theme, App.colors.edge);
    const kindColors = Object.assign({}, T.KIND_COLORS, App.colors.kinds);
    const model = App.model;
    let maxIn = 1;
    if (st.nodeColorBy === 'heat' && model) for (const s of model.symbols.values()) maxIn = Math.max(maxIn, s.fanIn);
    let maxFileIn = 1;
    if (st.nodeColorBy === 'heat' && model) for (const f of model.files.values()) maxFileIn = Math.max(maxFileIn, f.fanIn);
    const langColor = (lang) => { const L = GF.parse.byId(lang) || GF.parse.byId(lang === 'python' ? 'python' : lang); return (L && L.color) || '#8b949e'; };
    const nodeColor = (n) => {
      if (n.type === 'lib' || n.type === 'libbox') return edgeColors.library;
      switch (st.nodeColorBy) {
        case 'language': return n.lang ? langColor(n.lang) : App.colorOfDir(n.colorKey || '');
        case 'kind': return n.type === 'sym' ? kindColors[n.kind] || '#8b949e' : n.type === 'file' ? (n.ref && n.ref.isTest ? kindColors.test : kindColors.function) : App.colorOfDir(n.colorKey || '');
        case 'heat':
          if (n.type === 'sym' && n.ref) return T.heat(Math.log1p(n.ref.fanIn) / Math.log1p(maxIn), theme.dark);
          if (n.type === 'file' && n.ref) return T.heat(Math.log1p(n.ref.fanIn) / Math.log1p(maxFileIn), theme.dark);
          return App.colorOfDir(n.colorKey || '');
        case 'single': return theme.accent;
        default: return App.colorOfDir(n.colorKey || '');
      }
    };
    const vg = App.vg;
    const edgeColor = (e) => {
      switch (st.edgeColorBy) {
        case 'source': return nodeColor(vg.nodes.get(e.from) || {});
        case 'target': return nodeColor(vg.nodes.get(e.to) || {});
        case 'single': return theme.edge;
        default: return edgeColors[e.type] || theme.edge;
      }
    };
    const edgeDash = (e) => T.EDGE_DASH[e.type] || (e.cross ? '4 4' : null);
    return {
      theme, themeName: st.theme, dark: theme.dark, fontSize: st.fontSize, fontFamily: st.fontFamily, nodeScale: st.nodeScale,
      lineWidth: st.lineWidth, cornerRadius: st.cornerRadius, edgeRouting: st.edgeRouting, hops: st.hops, arrows: st.arrows,
      nodeColor, edgeColor, edgeDash, langColor, kindColor: (k) => kindColors[k] || '#8b949e', edgeColors,
      layerColors: T.layerColors(st.theme, App.colors.layers, false), inLayerColors: T.layerColors(st.theme, App.colors.inLayers, true),
    };
  };

  // ------------------------------------------------------------------------------------------
  // Build + layout + render
  // ------------------------------------------------------------------------------------------
  function viewOpts() {
    const st = App.settings;
    return {
      view: App.view, filters: App.filters, fontSize: st.fontSize, fontFamily: st.fontFamily, nodeScale: st.nodeScale, maxLabelWidth: st.maxLabelWidth,
      focus: App.focus, focusSet: App.focusSet, layerDir: App.layer.dir, layerSpec: App.layer.spec, ghosts: App.layer.ghosts, layerCrossEdges: App.layer.cross, layerFnOnly: App.layer.fnOnly,
      groupBy: App.groupBy(), order: st.order,
    };
  }
  /** how the current (or given) view groups its boxes */
  App.groupBy = (view) => V.groupFor(view || App.view, App.settings.groupBy);
  function layoutOpts() {
    const st = App.settings;
    return { direction: st.direction, edgeRouting: st.edgeRouting === 'CURVED' ? 'ORTHOGONAL' : st.edgeRouting, spacing: st.spacing, layerSpacing: st.layerSpacing, mergeEdges: st.mergeEdges, bundle: st.bundleEdges && st.edgeRouting === 'ORTHOGONAL', thoroughness: st.thoroughness, nodePlacement: st.nodePlacement, order: st.order };
  }
  function layoutSig() {
    const st = App.settings;
    return LAYOUT_SETTINGS.map((k) => st[k]).join('|') + '|' + App.groupBy() + '|' + st.order;
  }
  function layoutKey() {
    const f = App.filters;
    const fk = JSON.stringify([f.edgeTypes, f.minConf, f.showTests, f.showTypes, f.showTopLevel, f.showMacros, f.showDecls, f.nonCode, f.showLibs, f.hideIsolated, f.groupFolders, f.funcFolders, f.groupClasses, f.fileLinksInNested, f.viaInterfaces, f.maxNodes, f.hidden, f.collapsed, f.expanded, f.folded, f.onlyDirs, f.onlyTypes, f.libNodes]);
    const lk = App.view === 'layers' ? JSON.stringify([App.focus, App.focusSet, App.layer.dir, App.layer.spec, App.layer.ghosts, App.layer.cross, App.layer.fnOnly]) : '';
    return App.view + '#' + layoutSig() + '#' + fk + '#' + lk;
  }
  function posKey() { return (App.view === 'layers' ? 'layers:' + (App.focusSet && App.focusSet.length > 1 ? App.focusSet.join(',') : App.focus) : App.view) + '@' + U.hash(layoutSig()); }

  let refreshSeq = 0;
  let layoutCtrl = null;
  App.refresh = async function (opts) {
    opts = opts || {};
    if (!App.model) return;
    const seq = ++refreshSeq;
    let key = layoutKey();
    let vg = !opts.force && App.layoutCache.get(key);
    const fresh = !vg;
    if (!vg) {
      vg = V.build(App.model, viewOpts());
      if (vg.autoFolded) { // a big codebase starts folded: remember that as this repo's choice
        App.filters.folded = vg.autoFolded;
        App.saveRepoPrefs();
        key = layoutKey();
      }
      vg.key = key;
      if (!vg.empty && vg.nodes.size) {
        if (layoutCtrl) layoutCtrl.abort();
        layoutCtrl = new AbortController();
        const ctrl = layoutCtrl;
        App.busy(true, vg.nodes.size > 400 ? 'Laying out ' + U.fmt(vg.nodes.size) + ' boxes …' : 'Laying out …');
        try {
          await GF.layout.run(vg, layoutOpts(), ctrl.signal);
        } catch (e) {
          if (e.name === 'AbortError') return;
          console.error(e);
          App.busy(false);
          App.toast('Layout failed: ' + e.message, 'error');
          return;
        }
        App.busy(false);
        if (seq !== refreshSeq) return;
      }
      App.layoutCache.set(key, vg);
      if (App.layoutCache.size > 10) App.layoutCache.delete(App.layoutCache.keys().next().value);
    }
    if (seq !== refreshSeq) return;
    App.vg = vg;
    const canvas = App.canvas;
    canvas.vg = vg;
    canvas.draggable = true;
    canvas.wheelMode = App.settings.wheel;
    canvas.leftDrag = App.settings.leftDrag;
    if (fresh || opts.reapply) canvas.applyPositions(App.repoPrefs.positions[posKey()]);
    // another Order: the top-level boxes (folders) stay where they were, only what is inside them moves
    if (opts.keepRoots) { const d = rootShifts(vg, opts.keepRoots); if (d) canvas.shiftBoxes(d); }
    // Group: None: every box stays where it was, only the boxes around them go
    if (opts.keepLeaves) {
      const p = placeAll(vg, opts.keepLeaves), lo = vg.layoutOpts || {};
      if (p && fitsAt(vg, p)) {
        if (lo.edgeRouting === 'POLYLINE' || lo.edgeRouting === 'SPLINES') vg.directLines = true; // straight lines box to box, as with the folders
        canvas.applyPositions(p);
      } else opts.fit = true;
    }
    App.recolor();
    canvas.render(vg, App.style());
    // keep selection that still exists
    App.selection = App.selection.filter((id) => vg.nodes.has(id));
    if (App.primary && !vg.nodes.has(App.primary)) App.primary = App.selection[App.selection.length - 1] || null;
    canvas.setSelected(App.selection);
    App.updateHighlight();
    App.emit('rendered', vg);
    if (opts.fit || fresh && opts.fitIfNew) canvas.fit(App.settings.animate && !opts.noAnimate);
    else if (opts.anchor && vg.nodes.has(opts.anchor.id)) canvas.keepAt(opts.anchor);
    else if (opts.reveal && App.primary) canvas.reveal(App.primary);
  };
  App.relayout = function () {
    for (const k of [...App.layoutCache.keys()]) if (k.startsWith(App.view + '#')) App.layoutCache.delete(k);
    return App.refresh({ fit: true });
  };
  /** Group the boxes of the current view another way (GF.views.GROUPS) */
  App.setGroup = function (value) {
    if (App.groupBy() === value) return Promise.resolve();
    const keep = value === 'none' ? leafPlaces(App.vg) : null; // to None: the boxes stay put, the ones around them go
    App.applySettings({ groupBy: Object.assign({}, App.settings.groupBy, { [App.view]: value }) });
    App.emit('group');
    return App.refresh(keep ? { keepLeaves: keep } : { fit: true });
  };
  /** Which of the Folders / Files / Functions switches are on (in the Layers view: the view you came from). */
  App.switches = function () {
    const v = App.view === 'layers' ? App.lastView || 'files' : App.view;
    return V.switchesFor(v, App.groupBy(v)) || { folders: true, files: true, functions: false };
  };
  /** Turn one of the switches on or off: the view and how its boxes are grouped follow from what is on. */
  App.setSwitch = function (id, on) {
    if (on == null && App.view === 'layers') on = true; // in the Layers view a switch takes you back, with it on
    const next = Object.assign({}, App.switches(), { [id]: on == null ? !App.switches()[id] : !!on });
    if (!next.folders && !next.files && !next.functions) { App.toast('Keep at least one of Folders, Files and Functions on.', 'warn'); return Promise.resolve(); }
    const want = V.viewFor(next);
    if (want.view === App.view) return App.setGroup(want.group);
    App.settings.groupBy = Object.assign({}, App.settings.groupBy, { [want.view]: want.group });
    return App.setView(want.view);
  };
  /** Order of the boxes inside every box (GF.views.ORDERS): the folders stay where they are */
  App.setOrder = function (value) {
    if (App.settings.order === value) return Promise.resolve();
    const keep = rootPlaces(App.vg);
    App.applySettings({ order: value });
    App.emit('group');
    return App.refresh(keep ? { keepRoots: keep } : { fit: true });
  };
  /** Where the top-level boxes are now (another Order keeps them there) */
  function rootPlaces(vg) {
    if (!vg || vg.empty || vg.kind === 'layers' || !vg.roots) return null;
    const m = new Map();
    for (const id of vg.roots) { const n = vg.nodes.get(id); if (n && n.x != null) m.set(id, { x: n.x, y: n.y }); }
    return m.size ? m : null;
  }
  /** How far each top-level box moves to be back where it was. One that grew (its inside was laid out anew) pushes
   *  the boxes after it down or to the right, only as far as it takes to clear it. {id: {dx, dy}} or null */
  function rootShifts(vg, old) {
    if (!vg.roots) return null;
    const GAP = 30, items = [];
    for (const id of vg.roots) {
      const n = vg.nodes.get(id);
      if (!n || n.x == null) continue;
      const o = old.get(id);
      items.push({ id, n, x: o ? o.x : n.x, y: o ? o.y : n.y });
    }
    items.sort((a, b) => a.y - b.y || a.x - b.x);
    const placed = [];
    for (const it of items) {
      for (let guard = 0; guard < 400; guard++) {
        const hit = placed.find((p) => it.x < p.x + p.w - 0.5 && it.x + it.n.w > p.x + 0.5 && it.y < p.y + p.h - 0.5 && it.y + it.n.h > p.y + 0.5);
        if (!hit) break;
        const down = hit.y + hit.h + GAP - it.y, right = hit.x + hit.w + GAP - it.x;
        if (down <= right) it.y += down; else it.x += right;
      }
      placed.push({ x: it.x, y: it.y, w: it.n.w, h: it.n.h });
    }
    const d = {};
    let any = false;
    for (const it of items) { const dx = it.x - it.n.x, dy = it.y - it.n.y; if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) { d[it.id] = { dx, dy }; any = true; } }
    return any ? d : null;
  }
  /** Where every box with nothing inside it is now (Group: None keeps them there) */
  function leafPlaces(vg) {
    if (!vg || vg.empty || vg.kind === 'layers') return null;
    const out = {};
    for (const n of vg.nodes.values()) if (!(n.isGroup && n.children.length) && !n.ghost && n.x != null) out[n.id] = { x: n.x, y: n.y };
    return out;
  }
  /** A place for every box: where it was, and under all of that, in rows by folder, the ones that were not there
   *  (they were inside a closed folder). Null when none was there before. */
  function placeAll(vg, places) {
    const out = Object.assign({}, places), missing = [];
    let x0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of vg.nodes.values()) {
      if ((n.isGroup && n.children.length) || n.ghost) continue;
      const p = places[n.id];
      if (p) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x + n.w); y1 = Math.max(y1, p.y + n.h); } else missing.push(n);
    }
    if (!missing.length) return out;
    if (!isFinite(x0)) return null;
    const key = (n) => (n.ref ? (n.ref.dir != null ? n.ref.dir : n.ref.file || '') : '');
    missing.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.id < b.id ? -1 : 1));
    const W = Math.max(x1 - x0, 1200), GAP = 24;
    let cx = x0, cy = y1 + 90, rowH = 0, last = null;
    for (const n of missing) {
      const k = key(n);
      if (last !== null && (k !== last || cx + n.w > x0 + W)) { cx = x0; cy += rowH + (k !== last ? 3 * GAP : GAP); rowH = 0; }
      out[n.id] = { x: cx, y: cy };
      cx += n.w + GAP;
      rowH = Math.max(rowH, n.h);
      last = k;
    }
    return out;
  }
  /** Can every box of this picture go where those places say, without two of them overlapping? */
  function fitsAt(vg, places) {
    const bs = [];
    for (const n of vg.nodes.values()) {
      if ((n.isGroup && n.children.length) || n.ghost) continue;
      const p = places[n.id];
      if (!p) return false;
      bs.push({ x: p.x, y: p.y, w: n.w, h: n.h });
    }
    bs.sort((a, b) => a.x - b.x);
    for (let i = 0; i < bs.length; i++) {
      const a = bs[i];
      for (let j = i + 1; j < bs.length && bs[j].x < a.x + a.w - 0.5; j++) { const b = bs[j]; if (a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5) return false; }
    }
    return true;
  }
  /** Fold a file box (Functions / Nested views) into one box, or open it again */
  App.toggleFold = function (fileId, open) {
    const folded = new Set(App.filters.folded || []);
    const shut = open === undefined ? !folded.has(fileId) : !open;
    if (shut) folded.add(fileId); else folded.delete(fileId);
    return App.setFilter({ folded: [...folded] }, { anchor: App.canvas.anchorOf(fileId), reveal: true });
  };
  /** Fold every file that holds functions (also ones the filters hide now), or open them all */
  App.foldAll = function (shut) {
    if (!App.model) return;
    const ids = new Set();
    if (shut) for (const s of App.model.symbols.values()) ids.add('f:' + s.file);
    return App.setFilter({ folded: [...ids].sort() }, { fit: true });
  };
  App.resetPositions = function () {
    const k = posKey();
    const before = App.repoPrefs.positions[k];
    delete App.repoPrefs.positions[k];
    App.saveRepoPrefs();
    App.pushUndo({ kind: 'positions', key: k, before, after: undefined });
    return App.relayout();
  };
  App.invalidate = function () { App.layoutCache.clear(); };

  // ------------------------------------------------------------------------------------------
  // Views, selection, layers
  // ------------------------------------------------------------------------------------------
  App.setView = function (view, opts) {
    if (!V.VIEWS.find((v) => v.id === view)) return;
    const prev = App.view;
    if (prev && prev !== 'layers' && prev !== view) App.lastView = prev; // where double-click in Layers goes back to
    // the Layers view groups its columns like the switches: by folder, by file, or not at all
    if (view === 'layers' && prev && prev !== 'layers') {
      const s = V.switchesFor(prev, App.groupBy(prev));
      if (s) App.settings.groupBy = Object.assign({}, App.settings.groupBy, { layers: s.folders ? 'folder' : s.files ? 'file' : 'none' });
    }
    // keep the selected model object across views
    const prevSel = App.primary && App.vg && App.vg.nodes.get(App.primary);
    App.view = view;
    if (view === 'layers' && !App.focus && prevSel) { App.focus = modelIdOf(prevSel); App.focusSet = null; }
    const mid = prevSel ? modelIdOf(prevSel) : null;
    App.selection = [];
    App.primary = null;
    App.emit('view', view, prev);
    updateHash();
    return App.refresh({ fit: true }).then(() => {
      if (mid) {
        const id = App.vgIdFor(mid);
        if (id) { App.select(id, { reveal: true, noFocusChange: true }); }
      }
      if (opts && opts.then) opts.then();
    });
  };
  /** model id (sym id / 'f:path' / 'd:dir' / lib id) for a view node */
  function modelIdOf(n) {
    if (!n) return null;
    if (n.type === 'sym' || n.type === 'file' || n.type === 'dir' || n.type === 'lib') return n.id;
    return null;
  }
  App.modelIdOf = modelIdOf;
  /** visible view node for a model id (or its representative, e.g. the collapsed folder / file box) */
  App.vgIdFor = function (mid) {
    const vg = App.vg;
    if (!vg || !mid) return null;
    if (vg.nodes.has(mid)) return mid;
    if (vg.rep && vg.rep.has(mid)) return vg.rep.get(mid);
    if (mid.startsWith('s:')) {
      const s = App.model.symbols.get(mid);
      if (s) return App.vgIdFor('f:' + s.file);
    }
    if (mid.startsWith('f:')) {
      for (let d = U.dirname(mid.slice(2)); ; d = U.dirname(d)) { if (vg.nodes.has('d:' + d)) return 'd:' + d; if (!d) break; }
    }
    return null;
  };

  App.select = function (id, opts) {
    opts = opts || {};
    if (!id) { App.selection = []; App.primary = null; }
    else if (opts.toggle) {
      const i = App.selection.indexOf(id);
      if (i >= 0) App.selection.splice(i, 1); else App.selection.push(id);
      App.primary = App.selection.includes(id) ? id : App.selection[App.selection.length - 1] || null;
    } else if (opts.add) {
      if (!App.selection.includes(id)) App.selection.push(id);
      App.primary = id;
    } else { App.selection = [id]; App.primary = id; }
    layerReopen();
    App.canvas.setSelected(App.selection);
    App.updateHighlight();
    if (opts.reveal && App.primary) App.canvas.reveal(App.primary);
    if (opts.zoom && App.primary) App.canvas.focusOn([App.primary], true);
    App.emit('select', App.primary);
  };
  App.selectModel = function (mid, opts) {
    // select a model object, switching view when it is not visible in the current one
    let id = App.vgIdFor(mid);
    // a function picked while the Files view is open: show the function itself
    if (id && id !== mid && mid.startsWith('s:') && (App.view === 'files' || App.view === 'folders')) id = null;
    if (!id) {
      const wantView = mid.startsWith('s:') ? 'functions' : 'files';
      if (App.view !== wantView && App.view !== 'nested') {
        return App.setView(wantView).then(() => { const id2 = App.vgIdFor(mid); if (id2) App.select(id2, Object.assign({ zoom: true }, opts)); });
      }
      App.toast('That item is hidden by the current filters.', 'warn');
      return Promise.resolve();
    }
    App.select(id, Object.assign({ zoom: true }, opts));
    return Promise.resolve();
  };
  App.focusLayers = function (mid) {
    if (!mid || (Array.isArray(mid) && !mid.length)) return;
    // several at once (all functions or all files, like the first)
    let many = Array.isArray(mid) ? U.uniq(mid) : null;
    if (many) { const fileLevel = many[0].startsWith('f:'); many = many.filter((id) => id.startsWith('f:') === fileLevel); mid = many[0]; if (many.length < 2) many = null; }
    App.focus = mid;
    App.focusSet = many;
    App.layer.active = true;
    // until levels are picked by hand: every level at once when the tree is small enough to read, else levels 1-3
    if (App.layer.autoSpec !== false && App.model) {
      const L = V.layersFrom(App.model, many || mid, { dir: App.layer.dir, filters: App.filters, maxDepth: 30, fnOnly: App.layer.fnOnly });
      App.layer.spec = L.layer.size <= 150 ? { mode: 'all' } : { mode: 'range', from: 1, to: 3 };
    }
    const pick = () => { if (App.vg) App.selectMany(many || [mid]); };
    // coming from another view: open on the origin with its details showing
    if (App.view !== 'layers') return App.setView('layers', { then: () => { if (!App.primary || many) pick(); } });
    App.selection = [];
    App.primary = null;
    updateHash();
    return App.refresh({ fit: true }).then(pick);
  };
  /** Layers view of everything selected (L, double-click, "Open in Layers view") */
  App.focusSelection = function (fallback) {
    const o = App.layerOrigins();
    return App.focusLayers(o.length ? (o.length > 1 ? o : o[0]) : fallback);
  };
  /** Back from the Layers view to the view you came from, on the same function / file. */
  App.leaveLayers = function (mid) {
    const n = mid && App.vg && App.vg.nodes.get(mid);
    const isFile = !!n && n.type === 'file';
    // the view you came from, unless it cannot draw this box (a function in the Files view, a file in the Functions view)
    const fits = isFile ? ['files', 'nested', 'folders'] : ['functions', 'nested'];
    const back = fits.includes(App.lastView) ? App.lastView : isFile ? 'files' : 'functions';
    const set = App.focusSet && App.focusSet.includes(mid) ? App.focusSet.slice() : [mid];
    return App.setView(back, { then: () => { const ids = set.map((m) => App.vgIdFor(m)).filter(Boolean); if (ids.length) App.selectMany(ids, { zoom: true }); } });
  };
  /** The x on the layer bar (outside the Layers view): the bar and the lit-up layers go away until another box is picked. */
  App.closeLayerBar = function () {
    App._layerClosedFor = App.primary || null;
    App.layer.active = false;
    App.updateHighlight();
    App.emit('layer');
  };
  /** another box picked after the layer bar was closed: it comes back */
  function layerReopen() {
    if (App._layerClosedFor !== undefined && App._layerClosedFor !== null && App.primary !== App._layerClosedFor) { App._layerClosedFor = null; App.layer.active = true; }
  }
  App.setLayer = function (patch) {
    if (patch.spec) patch = Object.assign({ autoSpec: false }, patch);
    Object.assign(App.layer, patch);
    App.layer.active = patch.active !== false;
    if (App.layer.active) App._layerClosedFor = null;
    App.saveLayer();
    if (App.view === 'layers') return App.refresh({ fit: true }).then(() => App.emit('layer'));
    App.updateHighlight();
    App.emit('layer');
    return Promise.resolve();
  };

  /** Layer BFS for the current primary selection (in-place) or the Layers view focus. */
  App.currentLayers = function () {
    const vg = App.vg;
    if (!vg || !App.model) return null;
    if (vg.kind === 'layers') return vg.layers ? { L: vg.layers, origin: vg.focus, inPlace: false } : null;
    if (!App.primary || !App.layer.active) return null;
    const origins = App.layerOrigins();
    if (!origins.length) return null;
    const L = V.layersFrom(App.model, origins.length > 1 ? origins : origins[0], { dir: App.layer.dir, filters: App.filters, maxDepth: 30, fnOnly: App.layer.fnOnly });
    return { L, origin: origins[0], origins, inPlace: true };
  };
  /** Where layers start from: the selected functions - or files, whichever the main selection is - main one first. */
  App.layerOrigins = function () {
    const vg = App.vg;
    if (!vg || !App.primary) return [];
    const p = vg.nodes.get(App.primary);
    if (!p || (p.type !== 'sym' && p.type !== 'file') || p.ghost) return [];
    const ids = [App.primary].concat(App.selection.filter((id) => id !== App.primary));
    return ids.filter((id) => { const n = vg.nodes.get(id); return n && n.type === p.type && !n.ghost; });
  };
  /** Select several boxes at once (the first is the main one). */
  App.selectMany = function (ids, opts) {
    ids = U.uniq((ids || []).filter((id) => App.vg && App.vg.nodes.has(id)));
    if (ids.length <= 1) return App.select(ids[0] || null, opts);
    App.selection = ids;
    App.primary = ids[0];
    layerReopen();
    App.canvas.setSelected(ids);
    App.updateHighlight();
    if (opts && opts.zoom) App.canvas.focusOn(ids, true);
    App.emit('select', App.primary);
  };

  App.updateHighlight = function () {
    const vg = App.vg;
    const canvas = App.canvas;
    if (!vg) return;
    const st = App.style();
    const nodes = new Map(), edges = new Map();
    let dim = false;
    // ---- layers ----
    const cl = App.currentLayers();
    App.layerInfo = null;
    if (cl && cl.inPlace) {
      const L = cl.L;
      const spec = App.layer.spec;
      const best = new Map(); // vg id -> signed depth (closest)
      for (const [mid, d] of L.layer) {
        if (d !== 0 && !V.layerSelected(spec, Math.abs(d))) continue;
        const id = App.vgIdFor(mid);
        if (!id) continue;
        if (!best.has(id) || Math.abs(d) < Math.abs(best.get(id))) best.set(id, d);
      }
      const colorOf = (d) => (d === 0 ? st.layerColors[0] : d > 0 ? st.layerColors[Math.min(d, st.layerColors.length - 1)] : st.inLayerColors[Math.min(-d, st.inLayerColors.length - 1)]);
      for (const [id, d] of best) nodes.set(id, { color: colorOf(d), label: d === 0 ? null : (d > 0 ? 'L' + d : '↑' + -d), depth: d });
      // edges: one step between highlighted layers, in the BFS direction
      for (const e of vg.edges) {
        const a = best.get(e.from), b = best.get(e.to);
        if (a == null || b == null) continue;
        if (b - a === 1) edges.set(e.id, { color: colorOf(b > 0 ? b : a), width: (canvas.edgeEls.get(e.id) || {}).w * 1.35 || 2.2 });
      }
      dim = true;
      const counts = [];
      for (const [d, ids] of L.byLayer) if (d !== 0) counts.push({ depth: d, n: ids.length });
      App.layerInfo = { origin: cl.origin, origins: cl.origins, counts: counts.sort((a, b) => a.depth - b.depth), maxOut: L.maxOut, maxIn: L.maxIn, inPlace: true };
    } else if (vg.kind === 'layers' && vg.layers) {
      const counts = [];
      for (const [d, ids] of vg.layers.byLayer) if (d !== 0) counts.push({ depth: d, n: ids.length });
      App.layerInfo = { origin: vg.focus, origins: vg.focusSet, counts: counts.sort((a, b) => a.depth - b.depth), maxOut: vg.layers.maxOut, maxIn: vg.layers.maxIn, inPlace: false };
      // color nodes + edges by layer
      const colorOf = (d) => (d === 0 ? st.layerColors[0] : d > 0 ? st.layerColors[Math.min(d, st.layerColors.length - 1)] : st.inLayerColors[Math.min(-d, st.inLayerColors.length - 1)]);
      for (const n of vg.nodes.values()) if (n.layer != null && !n.ghost) nodes.set(n.id, { color: colorOf(n.layer), label: n.layer === 0 ? null : (n.layer > 0 ? 'L' + n.layer : '↑' + -n.layer) });
      if (App.settings.edgeColorBy === 'type') { /* keep relation colors */ } else for (const e of vg.edges) { const t = vg.nodes.get(e.to), f = vg.nodes.get(e.from); const d = t && f ? (t.layer > 0 ? t.layer : f.layer) : 1; edges.set(e.id, { color: colorOf(d) }); }
    }
    // ---- libraries ----
    if (App.libSel.ids.length && App.model) {
      const libCols = App.libColors();
      App.libSel.ids.forEach((lid, i) => {
        const users = V.libUsers(App.model, lid, App.libSel.transitive, App.filters);
        const col = libCols[i % libCols.length];
        const add = (mid, direct) => {
          const id = App.vgIdFor(mid);
          if (!id) return;
          const cur = nodes.get(id) || {};
          const dots = (cur.dots || []).slice();
          if (!dots.includes(col)) dots.push(col);
          nodes.set(id, Object.assign({}, cur, { dots, color: cur.color || col, libDirect: cur.libDirect || direct }));
        };
        const symLevel = vg.kind === 'functions' || vg.kind === 'nested' || vg.kind === 'layers';
        if (symLevel) for (const sid of users.syms) add(sid, users.direct.has(sid));
        for (const p of users.files) {
          const fid = 'f:' + p;
          if (!symLevel || vg.nodes.has(fid)) add(fid, users.direct.has(fid));
        }
        if (vg.nodes.has(lid)) nodes.set(lid, { color: col });
        for (const e of vg.edges) if (e.to === lid) edges.set(e.id, { color: col });
      });
      if (App.libSel.dim) dim = true;
    }
    // ---- file types (Types tab) ----
    if (App.typeSel.ids.length && App.model) {
      const cols = App.libColors();
      const symLevel = vg.kind === 'functions' || vg.kind === 'nested' || vg.kind === 'layers';
      const symsOf = symLevel ? U.groupBy([...App.model.symbols.values()], (s) => s.file) : null;
      const mark = (mid, col) => {
        const id = App.vgIdFor(mid);
        if (!id) return;
        const cur = nodes.get(id) || {};
        const dots = (cur.dots || []).slice();
        if (!dots.includes(col)) dots.push(col);
        nodes.set(id, Object.assign({}, cur, { dots, color: cur.color || col }));
      };
      App.typeSel.ids.forEach((t, i) => {
        const col = cols[i % cols.length];
        for (const f of App.model.files.values()) {
          if (V.fileType(f) !== t) continue;
          const fid = 'f:' + f.path;
          if (!symLevel || vg.nodes.has(fid)) mark(fid, col);
          if (symLevel) for (const s of symsOf.get(f.path) || []) mark(s.id, col);
        }
      });
      if (App.typeSel.dim) dim = true;
    }
    // ---- search ----
    if (App.searchHits && App.searchHits.size) {
      for (const mid of App.searchHits) {
        const id = App.vgIdFor(mid);
        if (!id) continue;
        if (!nodes.has(id)) nodes.set(id, { color: st.theme.accent });
      }
      dim = true;
    }
    canvas.setHighlight(nodes.size || edges.size ? { nodes, edges, dim } : null);
    App.emit('highlight', App.layerInfo);
  };
  App.libColors = function () {
    const out = T.LIB_COLORS.slice();
    if (App.colors.libs) for (const k in App.colors.libs) out[+k] = App.colors.libs[k];
    return out;
  };
  App.toggleLib = function (libId, only) {
    const ids = App.libSel.ids;
    const i = ids.indexOf(libId);
    if (only) App.libSel.ids = i >= 0 && ids.length === 1 ? [] : [libId];
    else if (i >= 0) ids.splice(i, 1);
    else ids.push(libId);
    if (App.filters.showLibs) { App.filters.libNodes = App.libSel.ids.length ? App.libSel.ids.map((id) => topLib(id)) : null; App.refresh(); }
    App.updateHighlight();
    App.emit('libs');
  };
  function topLib(id) { let L = App.model.libs.get(id); while (L && L.parent) L = App.model.libs.get(L.parent); return L ? L.id : id; }
  /** Light up every file of a type (and the functions in them), or stop (Types tab) */
  App.toggleType = function (type) {
    const ids = App.typeSel.ids, i = ids.indexOf(type);
    if (i >= 0) ids.splice(i, 1); else ids.push(type);
    App.updateHighlight();
    App.emit('types');
  };
  /** Show only files of these types in the diagrams (empty: every type) */
  App.setOnlyTypes = function (list) {
    return App.setFilter({ onlyTypes: (list || []).slice() }, { fit: true });
  };
  /** The Only button of a type: just that type (again: every type); add: one more type */
  App.onlyType = function (type, add) {
    const cur = App.filters.onlyTypes || [];
    let next;
    if (cur.length === 1 && cur[0] === type) next = [];
    else if (add || cur.includes(type)) next = cur.includes(type) ? cur.filter((x) => x !== type) : cur.concat(type);
    else next = [type];
    return App.setOnlyTypes(next);
  };

  // ------------------------------------------------------------------------------------------
  // Filters / hide / collapse
  // ------------------------------------------------------------------------------------------
  App.setFilter = function (patch, opts) {
    Object.assign(App.filters, patch);
    App.saveFilters();
    App.saveRepoPrefs();
    App.emit('filters');
    return App.refresh(Object.assign({ fitIfNew: false }, opts || {}));
  };
  App.hide = function (ids) {
    const mids = ids.map((id) => modelIdOf(App.vg.nodes.get(id)) || id).filter(Boolean);
    const before = App.filters.hidden.slice();
    const hidden = U.uniq(App.filters.hidden.concat(mids));
    App.pushUndo({ kind: 'filters', before: { hidden: before }, after: { hidden } });
    App.selection = App.selection.filter((x) => !ids.includes(x));
    if (ids.includes(App.primary)) App.primary = null;
    App.toast('Hidden ' + U.plural(mids.length, 'item') + '. Undo with Ctrl+Z, or bring everything back from the Explorer.', 'info', { action: 'Undo', fn: () => App.undo() });
    return App.setFilter({ hidden });
  };
  App.unhideAll = function () { return App.setFilter({ hidden: [] }); };
  App.toggleCollapse = function (dirId) {
    const vgn = App.vg && App.vg.nodes.get(dirId);
    const collapsed = new Set(App.filters.collapsed), expanded = new Set(App.filters.expanded);
    const isCollapsed = vgn ? vgn.collapsed : collapsed.has(dirId);
    if (isCollapsed) { collapsed.delete(dirId); expanded.add(dirId); } else { collapsed.add(dirId); expanded.delete(dirId); }
    if (dirId.startsWith('d:')) App.emit('folderOpen', dirId, isCollapsed); // the Explorer tree follows
    return App.setFilter({ collapsed: [...collapsed], expanded: [...expanded] }, { anchor: App.canvas.anchorOf(dirId), reveal: true });
  };
  /** A folder opened or closed in the Explorer: open or close it in the diagram too (when it has folder boxes). */
  App.setFolderOpen = function (dirId, open) {
    const vg = App.vg;
    if (!vg || vg.empty || App.view === 'layers' || !App.switches().folders) return Promise.resolve();
    const p = dirId.slice(2);
    const under = (n) => n.type === 'dir' && !n.filesHere && n.path != null && (n.path === p || n.path.startsWith(p + '/'));
    const shown = [...vg.nodes.values()].filter(under); // its box, or a merged "a/b" box that starts with it
    const isOpen = shown.some((n) => !n.collapsed);
    if (open ? isOpen : !isOpen) { if (shown.length) App.canvas.reveal(shown[0].id); return Promise.resolve(); } // already so
    const collapsed = new Set(App.filters.collapsed), expanded = new Set(App.filters.expanded);
    if (open) {
      for (let d = p; d; d = U.dirname(d)) { collapsed.delete('d:' + d); expanded.add('d:' + d); }
      for (const n of shown) { collapsed.delete(n.id); expanded.add(n.id); } // a merged "a/b" box opens too
    } else { collapsed.add(dirId); expanded.delete(dirId); }
    const at = shown.length ? shown[0].id : App.vgIdFor('f:' + p + '/x');
    return App.setFilter({ collapsed: [...collapsed], expanded: [...expanded] }, at && vg.nodes.has(at) ? { anchor: App.canvas.anchorOf(at) } : {});
  };
  App.collapseAll = function (collapse) {
    if (!App.model) return;
    App.emit('collapseAll', collapse); // the Explorer folds or opens its tree the same way
    const tops = [...App.model.dirs.values()].filter((d) => d.depth === 1).map((d) => d.id);
    return App.setFilter(collapse ? { collapsed: tops, expanded: [] } : { collapsed: [], expanded: [...App.model.dirs.values()].map((d) => d.id) }, { fit: true });
  };

  // ------------------------------------------------------------------------------------------
  // Undo / redo (positions, filters)
  // ------------------------------------------------------------------------------------------
  App.pushUndo = function (entry) {
    App.undoStack.push(entry);
    if (App.undoStack.length > 100) App.undoStack.shift();
    App.redoStack = [];
  };
  function applyEntry(entry, which) {
    if (entry.kind === 'positions') {
      const val = entry[which];
      if (val) App.repoPrefs.positions[entry.key] = val; else delete App.repoPrefs.positions[entry.key];
      App.saveRepoPrefs();
      for (const k of [...App.layoutCache.keys()]) if (k.startsWith(App.view + '#')) App.layoutCache.delete(k);
      return App.refresh({ reapply: true });
    }
    if (entry.kind === 'filters') { Object.assign(App.filters, entry[which]); App.saveRepoPrefs(); App.emit('filters'); return App.refresh(); }
    return Promise.resolve();
  }
  App.undo = function () { const e = App.undoStack.pop(); if (!e) return App.toast('Nothing to undo.'); App.redoStack.push(e); applyEntry(e, 'before'); };
  App.redo = function () { const e = App.redoStack.pop(); if (!e) return App.toast('Nothing to redo.'); App.undoStack.push(e); applyEntry(e, 'after'); };

  // ------------------------------------------------------------------------------------------
  // Search
  // ------------------------------------------------------------------------------------------
  App.search = function (q, limit) {
    const model = App.model;
    if (!model || !q) return [];
    q = q.trim();
    const out = [];
    for (const f of model.files.values()) {
      const sc = Math.max(U.fuzzy(q, f.name) * 1.1, U.fuzzy(q, f.path) * 0.9);
      if (sc > 0) out.push({ id: f.id, score: sc + 0.05, label: f.name, sub: f.path, kind: 'file', lang: f.lang });
    }
    for (const s of model.symbols.values()) {
      const sc = Math.max(U.fuzzy(q, s.name), U.fuzzy(q, s.qname) * 0.95);
      if (sc > 0) out.push({ id: s.id, score: sc + Math.min(0.1, s.fanIn * 0.01), label: V.symLabel(s, 'functions'), sub: s.file + ':' + s.line, kind: V.kindBadge(s), lang: s.lang });
    }
    for (const L of model.libs.values()) {
      const sc = U.fuzzy(q, L.name);
      if (sc > 0) out.push({ id: L.id, score: sc - 0.05, label: L.name, sub: 'library · ' + L.files.size + ' files', kind: 'lib' });
    }
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, limit || 30);
  };
  App.setSearchHighlight = function (ids) {
    App.searchHits = ids && ids.length ? new Set(ids) : null;
    App.updateHighlight();
  };

  // ------------------------------------------------------------------------------------------
  // Loading
  // ------------------------------------------------------------------------------------------
  let loadCtrl = null;
  App.cancelLoad = function () { if (loadCtrl) loadCtrl.abort(); };
  App.load = async function (spec) {
    if (loadCtrl) loadCtrl.abort();
    const ctrl = new AbortController();
    loadCtrl = ctrl;
    const signal = ctrl.signal;
    const label = spec.local ? spec.label || 'local folder' : spec.owner + '/' + spec.name + (spec.ref ? '@' + spec.ref : '');
    const L = App.loading;
    L.show(label);
    try {
      L.step('list', 'active', spec.local ? 'Reading the folder …' : 'Asking GitHub for the file list …');
      const source = spec.local ? S.openLocal(spec.items, spec.label) : await S.openGitHub(spec, { signal, onStatus: (m) => L.step('list', 'active', m) });
      const entries = source.entries;
      L.step('list', 'done', U.fmt(entries.length) + ' files' + (source.repo.via === 'jsdelivr' ? ' (via jsDelivr)' : '') + (source.repo.truncated ? ' — GitHub truncated the list (very large repo)' : ''));
      if (!entries.length) throw new Error('This repository has no files' + (spec.path ? ' under ' + spec.path : '') + '.');
      const { targets, skipped } = A.selectParseTargets(entries, { maxFiles: App.settings.maxFiles, parseVendored: App.settings.parseVendored });
      if (!targets.some((e) => !A.isAuxFile(e.path))) L.note('No source files GitFiler can read were found — showing the file tree only.');
      L.step('download', 'active', '0 / ' + U.fmt(targets.length));
      const contents = await S.fetchAll(source, targets, {
        signal,
        concurrency: source.repo.source === 'local' ? 24 : 12,
        onProgress: (p) => L.step('download', 'active', U.fmt(p.done) + ' / ' + U.fmt(p.total) + (p.cached ? ' (' + U.fmt(p.cached) + ' from cache)' : ''), p.total ? p.done / p.total : 0),
      });
      L.step('download', 'done', U.fmt(contents.size) + ' source files' + (contents.failed && contents.failed.length ? ', ' + contents.failed.length + ' failed' : ''));
      L.step('parse', 'active', '');
      const model = await A.analyze(source.repo, entries, contents, {
        signal, skipped,
        onProgress: (p) => {
          if (p.phase === 'parse') L.step('parse', 'active', U.fmt(p.done) + ' / ' + U.fmt(p.total), p.total ? p.done / p.total : 0);
          else if (p.phase === 'resolve') { L.step('parse', 'done', ''); L.step('resolve', 'active', 'Matching calls, imports and libraries …'); }
        },
      });
      if (contents.failed && contents.failed.length) model.warnings.push(contents.failed.length + ' files could not be downloaded: ' + contents.failed.slice(0, 8).join(', ') + (contents.failed.length > 8 ? ' …' : ''));
      L.step('parse', 'done', U.fmt(model.stats.symbols) + ' functions, classes and tests');
      L.step('resolve', 'done', U.fmt(model.stats.symEdges) + ' function links, ' + U.fmt(model.stats.fileEdges) + ' file links, ' + model.stats.libs + ' libraries');
      if (signal.aborted) return;
      L.step('layout', 'active', 'Arranging the diagram …');
      App.setModel(model, source);
      if (spec.view && V.VIEWS.find((v) => v.id === spec.view)) App.view = spec.view;
      if (spec.focus && (model.symbols.has(spec.focus) || model.files.has(spec.focus.replace(/^f:/, '')))) App.focus = spec.focus;
      await App.refresh({ fit: true, noAnimate: true });
      L.step('layout', 'done', '');
      L.hide();
      addRecent(source.repo);
      updateHash();
      if (spec.select) { const id = App.vgIdFor(spec.select); if (id) App.select(id, { zoom: true }); }
      App.toast('Mapped ' + (source.repo.fullName || source.repo.name) + ': ' + U.fmt(model.stats.files) + ' files, ' + U.fmt(model.stats.functions) + ' functions in ' + ((Date.now() - L.t0) / 1000).toFixed(1) + 's', 'ok');
    } catch (e) {
      if (e.name === 'AbortError') { L.hide(); return; }
      console.error(e);
      L.error(e);
    } finally {
      if (loadCtrl === ctrl) loadCtrl = null;
    }
  };
  App.setModel = function (model, source) {
    App.model = model;
    App.source = source;
    App.vg = null;
    App.selection = [];
    App.primary = null;
    App.focus = null;
    App.focusSet = null;
    App.libSel.ids = [];
    App.searchHits = null;
    App.undoStack = [];
    App.redoStack = [];
    App.invalidate();
    loadRepoPrefs();
    App.recolor();
    document.title = (model.repo.fullName || model.repo.name) + ' · GitFiler';
    App.emit('model', model);
  };
  function addRecent(repo) {
    if (repo.source !== 'github') return;
    const list = U.store.get('recent', []).filter((r) => r.fullName.toLowerCase() !== repo.fullName.toLowerCase());
    list.unshift({ fullName: repo.fullName, ref: repo.ref, path: repo.path || '', at: Date.now(), description: repo.description || '', language: repo.language || '' });
    U.store.set('recent', list.slice(0, 12));
  }
  App.recent = () => U.store.get('recent', []);

  // ------------------------------------------------------------------------------------------
  // URL hash: #repo=owner/name&ref=x&view=nested
  // ------------------------------------------------------------------------------------------
  function updateHash() {
    const r = App.model && App.model.repo;
    if (!r) return;
    if (r.source !== 'github') { // a folder from this computer: no link (so a reload does not open the last GitHub repo)
      if (location.hash) { try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* */ } }
      return;
    }
    const p = new URLSearchParams();
    p.set('repo', r.fullName + (r.path ? '/' + r.path : ''));
    if (r.ref && r.ref !== r.defaultBranch) p.set('ref', r.ref);
    p.set('view', App.view);
    if (App.view === 'layers' && App.focus) p.set('focus', App.focus);
    const h = '#' + p.toString();
    if (location.hash !== h) {
      // from the start screen (no repo in the address): a new step in the history, so Back returns to the start screen
      try { if (location.hash) history.replaceState(null, '', h); else history.pushState(null, '', h); } catch (e) { location.hash = h; }
    }
  }
  /** The logo: the start screen, with the repo taken out of the address (a reload stays there; Back returns to the repo) */
  App.goHome = function () {
    if (location.hash || location.search) { try { history.pushState(null, '', location.pathname); } catch (e) { /* */ } }
    App.loading.welcome(true);
  };
  /** Back / Forward in the browser: the start screen, or the repo in the address */
  function onHistory() {
    const spec = readStartSpec();
    if (!spec) { App.loading.welcome(true); return; }
    const want = (new URLSearchParams(location.hash.replace(/^#/, '')).get('repo') || '').toLowerCase();
    const r = App.model && App.model.repo;
    const have = r && r.source === 'github' ? (r.fullName + (r.path ? '/' + r.path : '')).toLowerCase() : '';
    if (want && want === have) { App.loading.hide(); return; } // the repo already open
    App.load(spec);
  }
  function readStartSpec() {
    const params = new URLSearchParams((location.hash || '').replace(/^#/, ''));
    const q = new URLSearchParams(location.search || '');
    const repo = params.get('repo') || q.get('repo');
    if (!repo) return null;
    const spec = S.parseRepoInput(repo);
    if (!spec) return null;
    spec.ref = params.get('ref') || q.get('ref') || spec.ref;
    spec.view = params.get('view') || q.get('view');
    spec.focus = params.get('focus') || q.get('focus');
    return spec;
  }

  // ------------------------------------------------------------------------------------------
  // UI helpers: toast, busy
  // ------------------------------------------------------------------------------------------
  App.toast = function (msg, kind, action) {
    const host = $('#toasts');
    if (!host) return;
    const t = el('div', { class: 'toast ' + (kind || 'info') }, el('span', { class: 'toast-msg' }, msg));
    if (action) t.appendChild(el('button', { class: 'btn small', onclick: () => { action.fn(); t.remove(); } }, action.action));
    t.appendChild(el('button', { class: 'toast-x', title: 'Dismiss', onclick: () => t.remove() }, '×'));
    host.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, kind === 'error' ? 9000 : 4200);
  };
  App.busy = function (on, msg) {
    const b = $('#busy');
    if (!b) return;
    b.classList.toggle('on', !!on);
    if (msg) $('#busyMsg').textContent = msg;
  };

  // ------------------------------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------------------------------
  App.applySettings = function (patch, how) {
    Object.assign(App.settings, patch);
    App.saveSettings();
    T.applyCss(App.settings.theme);
    document.body.classList.toggle('no-minimap', !App.settings.minimap);
    document.body.classList.toggle('no-legend', !App.settings.legend);
    document.body.classList.toggle('no-sidebar', !App.settings.sidebar);
    document.body.classList.toggle('no-details', !App.settings.details);
    if (App.canvas) { App.canvas.wheelMode = App.settings.wheel; App.canvas.leftDrag = App.settings.leftDrag; }
    if (!App.model) return;
    if (how === 'relayout') return App.refresh({ fitIfNew: true });
    if (how === 'restyle') { App.recolor(); if (App.vg) { App.canvas.render(App.vg, App.style()); App.updateHighlight(); App.emit('rendered', App.vg); } }
    App.emit('settings');
  };
  App.isLayoutSetting = (k) => LAYOUT_SETTINGS.includes(k);

  App.init = function () {
    loadPrefs();
    T.applyCss(App.settings.theme);
    App.canvas = new GF.Canvas($('#canvasHost'));
    App.minimap = new GF.Minimap($('#minimap'), App.canvas);
    App.canvas.wheelMode = App.settings.wheel;
    GF.ui.init(App);
    if (window.matchMedia('(max-width: 1000px)').matches) App.settings.sidebar = false; // small screens: the diagram first, the sidebar on request
    App.applySettings({});
    wireCanvas();
    wireKeys();
    window.addEventListener('popstate', onHistory);
    const start = readStartSpec();
    if (start) App.load(start);
    else App.loading.welcome();
  };

  function wireCanvas() {
    const c = App.canvas;
    c.on('node:click', (id, ev) => {
      if (ev.shiftKey || ev.ctrlKey || ev.metaKey) App.select(id, { toggle: true });
      else if (App.primary === id && App.selection.length === 1 && App.view !== 'layers') App.select(id);
      else App.select(id);
    });
    c.on('node:dblclick', (id) => {
      const n = App.vg.nodes.get(id);
      if (!n) return;
      // Folders view: a folder with no sub-folders (or the files box of one that has some): turn Files on, on that folder
      if (n.type === 'dir' && (n.leafFolder || n.filesHere) && App.view === 'folders') {
        const dir = n.path;
        return App.setSwitch('files', true).then(() => { const id2 = dir && App.vgIdFor('d:' + dir); if (id2) App.select(id2, { zoom: true }); });
      }
      if (n.type === 'dir') return App.toggleCollapse(id);
      // double-click flips between the normal view and the Layers view of the same thing
      if (App.view === 'layers') { if ((n.type === 'sym' || n.type === 'file') && !n.ghost) return App.leaveLayers(id); return; }
      if (n.type === 'sym' || n.type === 'file') return App.focusLayers(id);
    });
    c.on('group:toggle', (id) => (id.startsWith('f:') ? App.toggleFold(id) : App.toggleCollapse(id)));
    // double-click on empty space in the Layers view: back to the normal view, on what it started from
    c.on('bg:dblclick', () => {
      if (App.view !== 'layers') return;
      const o = App.focus && App.vg && App.vg.nodes.has(App.focus) ? App.focus : null;
      if (o) App.leaveLayers(o); else App.setView(App.lastView || 'files');
    });
    c.on('bg:click', () => { if (App.selection.length) App.select(null); else if (App.searchHits) App.setSearchHighlight(null); });
    // a box drawn on empty space: select what is inside it (Ctrl / Shift held when it started: add to the selection)
    c.on('marquee', (ids, ev, add) => {
      if (add) { const cur = App.primary ? [App.primary].concat(App.selection.filter((x) => x !== App.primary)) : App.selection; App.selectMany(cur.concat(ids.filter((id) => !cur.includes(id)))); return; }
      App.selectMany(ids);
    });
    c.on('nodes:moved', (ids, snap) => {
      const k = posKey();
      const before = App.repoPrefs.positions[k] ? Object.assign({}, App.repoPrefs.positions[k]) : undefined;
      const pos = Object.assign({}, App.repoPrefs.positions[k] || {});
      for (const id in snap.after) {
        const n = App.vg.nodes.get(id);
        if (!n || (n.isGroup && n.children.length)) continue;
        pos[id] = { x: Math.round(n.x * 10) / 10, y: Math.round(n.y * 10) / 10, w: n.userW ? n.w : undefined, h: n.userH ? n.h : undefined };
      }
      App.repoPrefs.positions[k] = pos;
      App.saveRepoPrefs();
      App.pushUndo({ kind: 'positions', key: k, before, after: Object.assign({}, pos) });
      App.minimap.schedule();
      App.emit('moved');
    });
    c.on('node:resized', (id) => {
      const k = posKey();
      const before = App.repoPrefs.positions[k] ? Object.assign({}, App.repoPrefs.positions[k]) : undefined;
      const n = App.vg.nodes.get(id);
      const pos = Object.assign({}, App.repoPrefs.positions[k] || {});
      pos[id] = { x: n.x, y: n.y, w: n.w, h: n.h };
      App.repoPrefs.positions[k] = pos;
      App.saveRepoPrefs();
      App.pushUndo({ kind: 'positions', key: k, before, after: Object.assign({}, pos) });
    });
    c.on('resize', () => App.minimap.schedule());
  }

  function wireKeys() {
    document.addEventListener('keydown', (ev) => {
      const tag = (ev.target && ev.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ev.target && ev.target.isContentEditable);
      if (ev.key === ' ' && !typing) { App.canvas.spaceDown = true; }
      if (typing) { if (ev.key === 'Escape') ev.target.blur(); return; }
      if (!App.model && ev.key !== '?') return;
      const k = ev.key;
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && (k === 'z' || k === 'Z')) { ev.preventDefault(); if (ev.shiftKey) App.redo(); else App.undo(); return; }
      if (mod && (k === 'y' || k === 'Y')) { ev.preventDefault(); App.redo(); return; }
      if (mod && (k === 'f' || k === 'k')) { ev.preventDefault(); $('#search').focus(); return; }
      if (mod && k === 'a') { ev.preventDefault(); App.selection = [...App.vg.nodes.values()].filter((n) => !n.isGroup).map((n) => n.id); App.primary = null; App.canvas.setSelected(App.selection); return; }
      if (mod) return;
      switch (k) {
        case '1': case '2': case '3': App.setSwitch(V.SWITCHES[+k - 1].id); break; // Folders / Files / Functions on or off
        case '4': if (App.view === 'layers') App.setView(App.lastView || 'files'); else if (App.layerOrigins().length) App.focusSelection(); else App.setView('layers'); break;
        case 'f': case 'F': App.canvas.fit(true); break;
        case '+': case '=': App.canvas.zoomAt(1.25, null, null, true); break;
        case '-': case '_': App.canvas.zoomAt(0.8, null, null, true); break;
        case '0': App.canvas.setView(1, App.canvas.tx, App.canvas.ty, true); break;
        case '/': ev.preventDefault(); $('#search').focus(); break;
        case 'Escape': App.select(null); App.setSearchHighlight(null); GF.ui.closeMenus(); break;
        case 'Delete': case 'Backspace': if (App.selection.length) App.hide(App.selection.slice()); break;
        case 'l': case 'L': if (App.primary) { const n = App.vg.nodes.get(App.primary); if (n && (n.type === 'sym' || n.type === 'file') && !n.ghost) { if (App.view === 'layers') App.leaveLayers(n.id); else App.focusSelection(n.id); } } break;
        case 'o': case 'O': App.setLayer({ dir: 'out' }); break;
        case 'i': case 'I': App.setLayer({ dir: 'in' }); break;
        case 'b': case 'B': App.setLayer({ dir: 'both' }); break;
        case 'r': case 'R': App.relayout(); break;
        case 'h': case 'H': App.applySettings({ sidebar: !App.settings.sidebar }); break;
        case 'd': case 'D': App.applySettings({ details: !App.settings.details }); break;
        case 'm': case 'M': App.applySettings({ minimap: !App.settings.minimap }); break;
        case 't': case 'T': { const order = Object.keys(T.THEMES); App.applySettings({ theme: order[(order.indexOf(App.settings.theme) + 1) % order.length] }, 'restyle'); break; }
        case '?': GF.ui.showHelp(); break;
        default:
          if (/^[5-9]$/.test(k)) App.setLayer({ spec: { mode: App.layer.spec.mode === 'only' ? 'only' : 'range', from: 1, to: +k - 4, n: +k - 4 } });
      }
    });
    document.addEventListener('keyup', (ev) => { if (ev.key === ' ') App.canvas.spaceDown = false; });
  }

  App.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', () => App.init());
})(typeof window !== 'undefined' ? window : globalThis);
