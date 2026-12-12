/* GitFiler - export the current diagram (SVG / PNG / clipboard) or the analysis (Mermaid, DOT, JSON, Markdown report). */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const A = GF.analyzer;
  const V = GF.views;

  const X = GF.exporter = {};
  const app = () => GF.app;

  function baseName() {
    const App = app();
    const r = App.model && App.model.repo;
    const name = r ? (r.fullName || r.name || 'repo').replace(/[\/\\:*?"<>|]+/g, '_') : 'gitfiler';
    let view = App.view;
    if (view === 'layers' && App.focus) {
      const s = App.model.symbols.get(App.focus);
      view += '-' + (s ? s.name : U.basename(App.focus.replace(/^f:/, ''))).replace(/[^\w.-]+/g, '_');
    }
    return name + '-' + view;
  }
  function need() {
    const App = app();
    if (!App.vg || !App.vg.nodes.size) { App.toast('Nothing to export yet. Load a repo first.', 'warn'); return false; }
    return true;
  }

  // ------------------------------------------------------------------------------------------
  // SVG (a cleaned copy of what is on screen, at full detail, with the highlight baked in)
  // ------------------------------------------------------------------------------------------
  function buildSvg() {
    const App = app();
    const c = App.canvas;
    const st = App.style();
    const th = st.theme;
    const bb = c.vp.getBBox();
    const pad = 28;
    const x = Math.floor(bb.x - pad), y = Math.floor(bb.y - pad), w = Math.ceil(bb.width + pad * 2), h = Math.ceil(bb.height + pad * 2);
    const NS = 'http://www.w3.org/2000/svg';
    const out = document.createElementNS(NS, 'svg');
    out.setAttribute('xmlns', NS);
    out.setAttribute('width', w);
    out.setAttribute('height', h);
    out.setAttribute('viewBox', [x, y, w, h].join(' '));
    out.setAttribute('font-family', st.fontFamily);
    const style = document.createElementNS(NS, 'style');
    style.textContent = 'text{font-family:' + st.fontFamily.replace(/</g, '') + ';}';
    out.appendChild(style);
    const defs = c.svg.querySelector('defs').cloneNode(true);
    out.appendChild(defs);
    const bg = document.createElementNS(NS, 'rect');
    bg.setAttribute('x', x); bg.setAttribute('y', y); bg.setAttribute('width', w); bg.setAttribute('height', h); bg.setAttribute('fill', th.bg);
    out.appendChild(bg);
    const vp = c.vp.cloneNode(true);
    vp.removeAttribute('transform');
    for (const e of vp.querySelectorAll('.ehit, .resize, .gf-marquee, .gbig, .gbigw, .gf-titles, .gtoggle')) e.remove();
    for (const r of vp.querySelectorAll('.ring')) if (!r.getAttribute('stroke')) r.remove();
    for (const t of vp.querySelectorAll('title')) t.remove();
    if (c.svg.classList.contains('hl-on')) {
      for (const n of vp.querySelectorAll('.node:not(.hl)')) n.setAttribute('opacity', '0.2');
      for (const e of vp.querySelectorAll('.edge:not(.hl)')) e.setAttribute('opacity', '0.1');
      for (const g of vp.querySelectorAll('.group:not(.hl-g):not(.hl)')) g.setAttribute('opacity', '0.6');
    }
    for (const g of vp.querySelectorAll('.hov, .ehov')) g.classList.remove('hov', 'ehov');
    out.appendChild(vp);
    // small caption
    const cap = document.createElementNS(NS, 'text');
    cap.setAttribute('x', x + 10); cap.setAttribute('y', y + h - 10);
    cap.setAttribute('font-size', 11); cap.setAttribute('fill', th.textFaint);
    const r = App.model.repo;
    cap.textContent = (r.fullName || r.name) + (r.ref ? ' @ ' + r.ref : '') + ' · ' + (V.VIEWS.find((v) => v.id === App.view) || {}).label + ' view · GitFiler';
    out.appendChild(cap);
    return { svg: out, w, h };
  }
  function svgString() {
    const { svg, w, h } = buildSvg();
    return { text: '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(svg), w, h };
  }
  /** The SVG export as text (what X.svg saves). */
  X.svgText = function () { return need() ? svgString().text : ''; };
  X.svg = function () {
    if (!need()) return;
    const { text } = svgString();
    U.download(baseName() + '.svg', new Blob([text], { type: 'image/svg+xml' }));
    app().toast('Saved ' + baseName() + '.svg', 'ok');
  };

  // ------------------------------------------------------------------------------------------
  // PNG
  // ------------------------------------------------------------------------------------------
  function pngBlob(scale) {
    const { text, w, h } = svgString();
    // browsers refuse canvases above ~16k px per side / ~250M px
    let s = scale || 2;
    s = Math.min(s, 16000 / w, 16000 / h, Math.sqrt(120e6 / (w * h)));
    s = Math.max(0.1, s);
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml;charset=utf-8' }));
      img.onload = () => {
        try {
          const cv = document.createElement('canvas');
          cv.width = Math.round(w * s); cv.height = Math.round(h * s);
          const ctx = cv.getContext('2d');
          ctx.setTransform(s, 0, 0, s, 0, 0);
          ctx.drawImage(img, 0, 0, w, h);
          URL.revokeObjectURL(url);
          cv.toBlob((b) => (b ? resolve({ blob: b, scale: s }) : reject(new Error('The image is too large for the browser.'))), 'image/png');
        } catch (e) { URL.revokeObjectURL(url); reject(e); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not render the image.')); };
      img.src = url;
    });
  }
  X.png = async function (scale) {
    if (!need()) return;
    const App = app();
    App.busy(true, 'Rendering PNG …');
    try {
      const { blob, scale: s } = await pngBlob(scale || 2);
      U.download(baseName() + '.png', blob);
      App.toast('Saved ' + baseName() + '.png' + (s < (scale || 2) - 0.01 ? ' (scaled to ' + s.toFixed(2) + '× to fit browser limits)' : ''), 'ok');
    } catch (e) { App.toast('PNG export failed: ' + e.message, 'error'); } finally { App.busy(false); }
  };
  X.copyPng = async function () {
    if (!need()) return;
    const App = app();
    try {
      if (!navigator.clipboard || !root.ClipboardItem) throw new Error('clipboard images are not supported here');
      App.busy(true, 'Rendering …');
      const { blob } = await pngBlob(2);
      await navigator.clipboard.write([new root.ClipboardItem({ 'image/png': blob })]);
      App.toast('Diagram copied to the clipboard.', 'ok');
    } catch (e) {
      App.toast('Could not copy (' + e.message + '). Downloading instead.', 'warn');
      X.png(2);
    } finally { App.busy(false); }
  };

  // ------------------------------------------------------------------------------------------
  // Mermaid / DOT of the current view
  // ------------------------------------------------------------------------------------------
  function viewData() {
    const App = app();
    const vg = App.vg, st = App.style();
    const ids = new Map();
    let k = 0;
    for (const n of vg.nodes.values()) ids.set(n.id, 'n' + (k++));
    return { App, vg, st, ids };
  }
  function mermaidText() {
    const { App, vg, st, ids } = viewData();
    const q = (s) => '"' + String(s).replace(/#/g, '#35;').replace(/"/g, '#quot;').replace(/[\r\n]+/g, ' ') + '"';
    const dir = { RIGHT: 'LR', LEFT: 'RL', DOWN: 'TD', UP: 'BT' }[App.settings.direction] || 'LR';
    const lines = ['flowchart ' + dir];
    const classOf = new Map();
    const classes = new Map();
    const nodeLine = (n) => {
      const id = ids.get(n.id);
      const label = n.label + (n.sub && n.type === 'file' ? '' : '');
      if (n.type === 'lib') return id + '{{' + q(label) + '}}';
      if (n.type === 'dir') return id + '[[' + q(label + ' (folder)') + ']]';
      if (n.type === 'sym') return id + '(' + q(label) + ')';
      if (n.ghost) return id + '((' + q('·') + '))';
      return id + '[' + q(label) + ']';
    };
    const emit = (n, depth) => {
      const pad = '  '.repeat(depth);
      if (n.isGroup && n.children.length) {
        lines.push(pad + 'subgraph ' + ids.get(n.id) + ' [' + q(n.label) + ']');
        for (const c of n.children) { const cn = vg.nodes.get(c); if (cn) emit(cn, depth + 1); }
        lines.push(pad + 'end');
      } else lines.push(pad + nodeLine(n));
      const color = st.nodeColor(n);
      let cls = classes.get(color);
      if (!cls) { cls = 'c' + classes.size; classes.set(color, cls); }
      if (!(n.isGroup && n.children.length)) classOf.set(n.id, cls);
      else lines.push(pad + 'style ' + ids.get(n.id) + ' fill:' + U.alpha(color, 0.08) + ',stroke:' + color);
    };
    for (const r of vg.roots || []) { const n = vg.nodes.get(r); if (n) emit(n, 1); }
    if (!vg.roots || !vg.roots.length) for (const n of vg.nodes.values()) if (!n.parent) emit(n, 1);
    const linkColors = new Map();
    let li = 0;
    for (const e of vg.edges) {
      const a = ids.get(e.from), b = ids.get(e.to);
      if (!a || !b) continue;
      const t = e.type;
      const arrow = t === 'binding' ? '==>' : (T_DASHED.has(t) ? '-.->' : '-->');
      const label = (A.EDGE_TYPE[t] || { label: t }).label + (e.n > 1 ? ' ×' + e.n : '');
      lines.push('  ' + a + ' ' + arrow + '|' + q(label) + '| ' + b);
      const col = st.edgeColor(e);
      let arr = linkColors.get(col);
      if (!arr) linkColors.set(col, (arr = []));
      arr.push(li++);
    }
    for (const [color, cls] of classes) lines.push('  classDef ' + cls + ' fill:' + U.mix(st.theme.node, color, 0.18) + ',stroke:' + color + ',color:' + st.theme.text + ';');
    const byCls = new Map();
    for (const [id, cls] of classOf) { let a = byCls.get(cls); if (!a) byCls.set(cls, (a = [])); a.push(ids.get(id)); }
    for (const [cls, list] of byCls) for (let i = 0; i < list.length; i += 40) lines.push('  class ' + list.slice(i, i + 40).join(',') + ' ' + cls + ';');
    for (const [color, idx] of linkColors) for (let i = 0; i < idx.length; i += 60) lines.push('  linkStyle ' + idx.slice(i, i + 60).join(',') + ' stroke:' + color + ',stroke-width:1.6px;');
    return lines.join('\n') + '\n';
  }
  const T_DASHED = new Set(['inferred', 'implements', 'reference', 'library']);
  X.mermaid = function () {
    if (!need()) return;
    const text = mermaidText();
    U.download(baseName() + '.mmd', text, 'text/plain');
    U.copyText(text);
    app().toast('Saved ' + baseName() + '.mmd (also copied). Paste it into mermaid.live or a GitHub markdown ```mermaid block.', 'ok');
  };
  X.mermaidText = mermaidText;

  X.dot = function () {
    if (!need()) return;
    const { App, vg, st, ids } = viewData();
    const q = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '"';
    const rank = { RIGHT: 'LR', LEFT: 'RL', DOWN: 'TB', UP: 'BT' }[App.settings.direction] || 'LR';
    const th = st.theme;
    const lines = ['digraph GitFiler {', '  rankdir=' + rank + '; compound=true; splines=ortho; nodesep=0.35; ranksep=0.9;',
      '  bgcolor=' + q(th.bg) + '; fontname="Helvetica"; fontcolor=' + q(th.text) + ';',
      '  node [shape=box, style="rounded,filled", fontname="Helvetica", fontsize=11, fontcolor=' + q(th.text) + '];',
      '  edge [fontname="Helvetica", fontsize=9, arrowsize=0.7];'];
    let ci = 0;
    const emit = (n, depth) => {
      const pad = '  '.repeat(depth);
      const color = st.nodeColor(n);
      if (n.isGroup && n.children.length) {
        lines.push(pad + 'subgraph cluster_' + (ci++) + ' {');
        lines.push(pad + '  label=' + q(n.label) + '; style="rounded,filled"; color=' + q(color) + '; fillcolor=' + q(U.mix(th.bg, color, 0.06)) + '; fontcolor=' + q(color) + ';');
        for (const c of n.children) { const cn = vg.nodes.get(c); if (cn) emit(cn, depth + 1); }
        lines.push(pad + '}');
      } else {
        const shape = n.type === 'lib' ? 'hexagon' : n.type === 'dir' ? 'folder' : n.ghost ? 'point' : 'box';
        lines.push(pad + ids.get(n.id) + ' [label=' + q(n.label + (n.sub && n.type !== 'sym' ? '\n' + n.sub : '')) + ', shape=' + shape + ', color=' + q(color) + ', fillcolor=' + q(U.mix(th.node, color, 0.16)) + (n.ref && n.ref.file ? ', tooltip=' + q(n.ref.file + ':' + n.ref.line) : '') + '];');
      }
    };
    const rootsList = vg.roots && vg.roots.length ? vg.roots.map((r) => vg.nodes.get(r)).filter(Boolean) : [...vg.nodes.values()].filter((n) => !n.parent);
    for (const n of rootsList) emit(n, 1);
    for (const e of vg.edges) {
      const a = ids.get(e.from), b = ids.get(e.to);
      if (!a || !b) continue;
      const col = st.edgeColor(e);
      const dash = T_DASHED.has(e.type) ? 'dashed' : e.type === 'binding' ? 'bold' : 'solid';
      lines.push('  ' + a + ' -> ' + b + ' [color=' + q(col) + ', style=' + dash + ', tooltip=' + q(Object.keys(e.types).map((t) => (A.EDGE_TYPE[t] || { label: t }).label + ' x' + e.types[t]).join(', ')) + (e.n > 1 ? ', penwidth=' + Math.min(4, 1 + Math.log2(e.n) * 0.5).toFixed(2) : '') + '];');
    }
    lines.push('}');
    U.download(baseName() + '.dot', lines.join('\n') + '\n', 'text/vnd.graphviz');
    App.toast('Saved ' + baseName() + '.dot (render it with Graphviz: dot -Tsvg).', 'ok');
  };

  // ------------------------------------------------------------------------------------------
  // JSON (the whole analysis + the current view's positions)
  // ------------------------------------------------------------------------------------------
  X.json = function () {
    if (!need()) return;
    const App = app();
    const m = App.model, vg = App.vg;
    const data = {
      generator: 'GitFiler ' + GF.version,
      exportedAt: new Date().toISOString(),
      repo: Object.assign({}, m.repo),
      stats: m.stats,
      languages: [...m.langs.values()],
      files: [...m.files.values()].map((f) => ({ path: f.path, lang: f.lang, lines: f.lines, size: f.size, category: f.cat, test: f.isTest || undefined, header: f.isHeader || undefined, symbols: f.symbols.length, imports: f.imports.map((i) => ({ spec: i.spec, line: i.line, path: i.path, lib: i.lib })), fanIn: f.fanIn, fanOut: f.fanOut, skipped: f.skipReason || undefined })),
      symbols: [...m.symbols.values()].map((s) => ({ id: s.id, name: s.name, qname: s.qname, kind: s.kind, file: s.file, line: s.line, endLine: s.endLine, signature: s.signature || undefined, parent: s.parent || undefined, test: s.isTest || undefined, fanIn: s.fanIn, fanOut: s.fanOut, unresolved: s.unresolved && s.unresolved.length ? s.unresolved : undefined })),
      fileEdges: m.fileEdges.map((e) => ({ from: e.from, to: e.to, type: e.type, types: e.types, count: e.n, lines: e.lines })),
      symbolEdges: m.symEdges.map((e) => ({ from: e.from, to: e.to, type: e.type, types: e.types, count: e.n, lines: e.lines, confidence: e.conf, via: e.via || undefined })),
      libraries: [...m.libs.values()].map((L) => ({ id: L.id, name: L.name, ecosystem: L.eco, kind: L.kind, parent: L.parent || undefined, files: [...L.files], symbols: [...L.syms], members: Object.fromEntries(L.members) })),
      nativeModules: m.nativeModules.map((nm) => ({ name: nm.name, file: nm.file, bindings: nm.bindings.map((b) => ({ python: b.pyName, targets: b.targets })) })),
      cycles: m.cycles,
      view: {
        kind: vg.kind,
        nodes: [...vg.nodes.values()].map((n) => ({ id: n.id, type: n.type, label: n.label, parent: n.parent || undefined, x: Math.round(n.x), y: Math.round(n.y), w: Math.round(n.w), h: Math.round(n.h), layer: n.layer != null ? n.layer : undefined })),
        edges: vg.edges.map((e) => ({ from: e.from, to: e.to, type: e.type, count: e.n, points: e.points ? e.points.map((p) => [Math.round(p.x), Math.round(p.y)]) : undefined })),
      },
    };
    delete data.repo.submodules;
    U.download(baseName() + '.json', JSON.stringify(data, null, 1), 'application/json');
    App.toast('Saved ' + baseName() + '.json', 'ok');
  };

  // ------------------------------------------------------------------------------------------
  // Markdown report
  // ------------------------------------------------------------------------------------------
  X.report = function () {
    const App = app();
    if (!App.model) return App.toast('Load a repo first.', 'warn');
    const m = App.model, r = m.repo, st = m.stats;
    const md = [];
    const esc = (s) => String(s).replace(/\|/g, '\\|');
    const symName = (s) => '`' + V.symLabel(s, 'functions') + '`';
    md.push('# ' + (r.fullName || r.name) + ' — GitFiler report', '');
    if (r.description) md.push('> ' + r.description, '');
    md.push('- Source: ' + (r.url ? r.url : 'local folder') + (r.ref ? ' (`' + r.ref + '`)' : ''));
    md.push('- Generated: ' + new Date().toLocaleString());
    md.push('- **' + U.fmt(st.files) + '** files · **' + U.fmt(st.lines) + '** lines of code · **' + U.fmt(st.functions) + '** functions · **' + U.fmt(st.types) + '** classes/structs · **' + U.fmt(st.tests) + '** tests');
    md.push('- **' + U.fmt(st.symEdges) + '** function-level links · **' + U.fmt(st.fileEdges) + '** file-level links · **' + st.libs + '** external libraries', '');
    const langs = [...m.langs.values()].sort((a, b) => b.lines - a.lines);
    const tl = langs.reduce((a, l) => a + l.lines, 0) || 1;
    if (langs.length) {
      md.push('## Languages', '', '| Language | Files | Lines | Share |', '|---|---:|---:|---:|');
      for (const l of langs) md.push('| ' + l.name + ' | ' + l.files + ' | ' + U.fmt(l.lines) + ' | ' + (100 * l.lines / tl).toFixed(1) + '% |');
      md.push('');
    }
    const libs = [...m.libs.values()].filter((l) => !l.parent).sort((a, b) => b.files.size - a.files.size);
    if (libs.length) {
      md.push('## Libraries', '', '| Library | Kind | Files | Functions | Most used |', '|---|---|---:|---:|---|');
      for (const L of libs) {
        const top = [...L.members.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => '`' + esc(k) + '`').join(', ');
        md.push('| ' + esc(L.name) + ' | ' + (L.kind === 'stdlib' ? 'standard' : L.kind === 'unknown' ? 'external' : 'third-party') + ' | ' + L.files.size + ' | ' + L.syms.size + ' | ' + top + ' |');
      }
      md.push('');
    }
    const files = [...m.files.values()];
    const hubs = files.filter((f) => f.fanIn > 0).sort((a, b) => b.fanIn - a.fanIn).slice(0, 15);
    if (hubs.length) {
      md.push('## Hub files', '', 'Files that the most other files depend on.', '', '| File | Used by | Depends on | Lines |', '|---|---:|---:|---:|');
      for (const f of hubs) md.push('| `' + esc(f.path) + '` | ' + f.fanIn + ' | ' + f.fanOut + ' | ' + U.fmt(f.lines) + ' |');
      md.push('');
    }
    const syms = [...m.symbols.values()];
    const fn = syms.filter((s) => A.FUNCTIONISH.has(s.kind) && s.kind !== 'toplevel');
    const most = fn.filter((s) => s.fanIn > 0).sort((a, b) => b.fanIn - a.fanIn).slice(0, 20);
    if (most.length) {
      md.push('## Most used functions', '', '| Function | Callers | Calls | Location |', '|---|---:|---:|---|');
      for (const s of most) md.push('| ' + symName(s) + ' | ' + s.fanIn + ' | ' + s.fanOut + ' | `' + esc(s.file) + ':' + s.line + '` |');
      md.push('');
    }
    if (m.nativeModules.length) {
      md.push('## Native modules (C++ exposed to Python)', '');
      for (const nm of m.nativeModules) {
        md.push('### `' + nm.name + '` (' + nm.file + ')', '');
        for (const b of nm.bindings.slice(0, 80)) {
          const t = b.targets.map((id) => m.symbols.get(id)).filter(Boolean).map((s) => '`' + s.qname + '`');
          md.push('- `' + nm.name + '.' + b.pyName + '`' + (t.length ? ' → ' + t.join(', ') : ''));
        }
        md.push('');
      }
    }
    if (m.cycles.files.length) {
      md.push('## Dependency cycles', '');
      for (const c of m.cycles.files.slice(0, 15)) md.push('- ' + c.map((id) => '`' + id.slice(2) + '`').join(' → '));
      md.push('');
    }
    const unused = fn.filter((s) => s.unused);
    if (unused.length) {
      md.push('## Possibly unused functions', '', 'Nothing inside the repo calls these (they may still be used from outside).', '');
      for (const s of unused.slice(0, 60)) md.push('- ' + symName(s) + ' — `' + s.file + ':' + s.line + '`');
      if (unused.length > 60) md.push('- … ' + (unused.length - 60) + ' more');
      md.push('');
    }
    const entries = syms.filter((s) => s.entry);
    if (entries.length) {
      md.push('## Entry points', '');
      for (const s of entries.slice(0, 40)) md.push('- ' + symName(s) + ' — `' + s.file + ':' + s.line + '`');
      md.push('');
    }
    if (App.vg && App.vg.nodes.size && App.vg.nodes.size <= 160) {
      md.push('## Diagram (' + App.view + ' view)', '', '```mermaid', mermaidText().trimEnd(), '```', '');
    }
    md.push('---', '*Made with GitFiler.*', '');
    const text = md.join('\n');
    U.download((r.fullName || r.name || 'repo').replace(/[\/\\:*?"<>|]+/g, '_') + '-report.md', text, 'text/markdown');
    App.toast('Saved the report (Markdown).', 'ok');
  };
})(typeof window !== 'undefined' ? window : globalThis);
