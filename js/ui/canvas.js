/* GitFiler - the diagram canvas (SVG).
 * Draws a laid-out view graph: folder/file/class boxes, nodes, orthogonal edges with rounded corners,
 * arrowheads and line hops. Handles zoom/pan, hover, selection, highlight overlays (layers, libraries,
 * search), dragging nodes and whole boxes (with re-routing), resizing nodes and marquee selection. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const V = GF.views;
  const svg = U.svg;
  const NS = 'http://www.w3.org/2000/svg';

  const f1 = (v) => Math.round(v * 10) / 10;
  const MONO = V.MONO || '"Cascadia Mono", "Cascadia Code", Consolas, "SF Mono", Menlo, monospace';

  class Canvas extends U.Emitter {
    constructor(host) {
      super();
      this.host = host;
      this.k = 1; this.tx = 0; this.ty = 0;
      this.vg = null;
      this.style = null;
      this.els = new Map(); // id -> element (nodes, groups)
      this.edgeEls = new Map(); // edge id -> {g, line, arrow, hit}
      this.nodeEdges = new Map();
      this.selected = new Set();
      this.highlight = null;
      this._hlTouched = [];
      this._build();
    }

    // ------------------------------------------------------------------ setup
    _build() {
      const host = this.host;
      host.classList.add('gf-canvas');
      this.svg = svg('svg', { class: 'gf-svg', width: '100%', height: '100%' });
      const defs = svg('defs');
      // dot grid
      const pat = svg('pattern', { id: 'gfGrid', width: 24, height: 24, patternUnits: 'userSpaceOnUse' });
      this.gridDot = svg('circle', { cx: 1, cy: 1, r: 1, class: 'grid-dot' });
      pat.appendChild(this.gridDot);
      defs.appendChild(pat);
      this.gridPat = pat;
      // glow filter for selection
      const flt = svg('filter', { id: 'gfGlow', x: '-50%', y: '-50%', width: '200%', height: '200%' });
      flt.appendChild(svg('feGaussianBlur', { stdDeviation: 4, result: 'b' }));
      const merge = svg('feMerge');
      merge.appendChild(svg('feMergeNode', { in: 'b' }));
      merge.appendChild(svg('feMergeNode', { in: 'SourceGraphic' }));
      flt.appendChild(merge);
      defs.appendChild(flt);
      const sh = svg('filter', { id: 'gfShadow', x: '-20%', y: '-20%', width: '140%', height: '160%' });
      sh.appendChild(svg('feDropShadow', { dx: 0, dy: 1.5, stdDeviation: 2, 'flood-opacity': 0.35 }));
      defs.appendChild(sh);
      this.svg.appendChild(defs);
      this.bg = svg('rect', { class: 'gf-bg', x: 0, y: 0, width: '100%', height: '100%', fill: 'url(#gfGrid)' });
      this.svg.appendChild(this.bg);
      this.vp = svg('g', { class: 'gf-vp' });
      this.gGroups = svg('g', { class: 'gf-groups' });
      this.gCols = svg('g', { class: 'gf-cols' });
      this.gEdges = svg('g', { class: 'gf-edges' });
      this.gNodes = svg('g', { class: 'gf-nodes' });
      this.gOver = svg('g', { class: 'gf-over' });
      // big zoomed-out titles of the boxes: above every box and line so nothing cuts through them
      this.gTitles = svg('g', { class: 'gf-titles' });
      this.titleEls = new Map();
      this.vp.append(this.gCols, this.gGroups, this.gEdges, this.gNodes, this.gTitles, this.gOver);
      this.svg.appendChild(this.vp);
      host.appendChild(this.svg);
      this.tip = U.el('div', { class: 'gf-tip' });
      host.appendChild(this.tip);
      this.marquee = svg('rect', { class: 'gf-marquee' });
      // left-drag on empty space: 'select' draws a box that selects what is inside, 'pan' moves the view
      // (right-drag, middle-drag and Space+drag always move the view)
      this.leftDrag = 'select';
      this._bindEvents();
      if (root.ResizeObserver) new ResizeObserver(() => this.emit('resize')).observe(host);
    }

    // ------------------------------------------------------------------ transforms
    _apply() {
      this.vp.setAttribute('transform', 'translate(' + f1(this.tx) + ',' + f1(this.ty) + ') scale(' + this.k + ')');
      const g = 24 * this.k;
      let step = g;
      while (step < 16) step *= 2; // grid dots never closer than 16px, however far out
      this.gridPat.setAttribute('width', step); this.gridPat.setAttribute('height', step);
      this.gridPat.setAttribute('x', this.tx % step); this.gridPat.setAttribute('y', this.ty % step);
      this.gridDot.setAttribute('r', Math.max(0.6, Math.min(1.4, this.k)));
      const lod = this.k < 0.22 ? 3 : this.k < 0.38 ? 2 : this.k < 0.6 ? 1 : 0;
      if (lod !== this._lod) {
        this._lod = lod;
        this.svg.classList.toggle('lod1', lod >= 1);
        this.svg.classList.toggle('lod2', lod >= 2);
        this.svg.classList.toggle('lod3', lod >= 3);
      }
      // zoomed-out group titles grow so folders stay readable (file names: one size on screen)
      if (this._groupTitleScale !== lod || lod >= 1 && Math.abs(Math.log(this.k / (this._titleK || this.k))) > 0.18) { this._groupTitleScale = lod; this._titleK = this.k; this._updateGroupTitles(); }
      this.emit('view', { k: this.k, tx: this.tx, ty: this.ty });
    }
    screenToGraph(sx, sy) {
      const r = this.svg.getBoundingClientRect();
      return { x: (sx - r.left - this.tx) / this.k, y: (sy - r.top - this.ty) / this.k };
    }
    /** The visible graph rectangle (where an animation is heading, when one is running). */
    viewRect() {
      const r = this.svg.getBoundingClientRect();
      const v = this._goal || this;
      return { x: -v.tx / v.k, y: -v.ty / v.k, w: r.width / v.k, h: r.height / v.k };
    }
    setView(k, tx, ty, animate) {
      k = U.clamp(k, 0.008, 4);
      cancelAnimationFrame(this._anim);
      if (!animate || document.hidden) { this._goal = null; this.k = k; this.tx = tx; this.ty = ty; this._apply(); return; }
      const k0 = this.k, x0 = this.tx, y0 = this.ty;
      const t0 = performance.now(), dur = 380;
      this._goal = { k, tx, ty };
      const step = (now) => {
        const t = Math.min(1, (now - t0) / dur);
        const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        // interpolate in log-zoom space so zooming feels even
        this.k = Math.exp(U.lerp(Math.log(k0), Math.log(k), e));
        this.tx = U.lerp(x0, tx, e); this.ty = U.lerp(y0, ty, e);
        if (t >= 1) this._goal = null;
        this._apply();
        if (t < 1) this._anim = requestAnimationFrame(step);
      };
      this._anim = requestAnimationFrame(step);
    }
    zoomAt(factor, sx, sy, animate) {
      const r = this.svg.getBoundingClientRect();
      const px = sx == null ? r.width / 2 : sx - r.left, py = sy == null ? r.height / 2 : sy - r.top;
      const k = U.clamp(this.k * factor, 0.008, 4);
      const gx = (px - this.tx) / this.k, gy = (py - this.ty) / this.k;
      this.setView(k, px - gx * k, py - gy * k, animate);
    }
    fit(animate) {
      let b = this.vg && this.vg.bounds;
      if (!b || !b.w) return;
      // layer columns draw their titles above the nodes
      if (this.vg.columns && this.vg.columns.length) b = { x: b.x - 16, y: b.y - 62, w: b.w + 32, h: b.h + 78 };
      // what must stay uncovered: the outermost boxes (an empty corner of the bounding box may sit under a panel), plus the
      // layer column titles
      const solid = [];
      for (const n of this.vg.nodes.values()) if (!n.parent && n.x != null) solid.push({ x: n.x, y: n.y, w: n.w, h: n.h });
      if (this.vg.columns && this.vg.columns.length) solid.push({ x: b.x, y: b.y, w: b.w, h: 64 });
      this._fitBox(b, { pad: 40, minK: 0.008, maxK: 1.25, solid, animate });
    }
    /** Show the graph rectangle b as big as fits (between minK and maxK), out from under the floating panels
     *  (legend, zoom buttons, view bar, layer bar, notices) when that doesn't shrink it much */
    _fitBox(b, o) {
      const r = this.svg.getBoundingClientRect();
      const pad = o.pad;
      const kIn = (w, h) => U.clamp(Math.min((w - pad * 2) / Math.max(b.w, 1), (h - pad * 2) / Math.max(b.h, 1)), o.minK, o.maxK);
      const W = r.width, H = r.height;
      let k = kIn(W, H), cx = W / 2, cy = H / 2;
      const ov = this._overlays(r);
      const hits = (x0, y0, x1, y1) => ov.some((q) => q.x0 < x1 && q.x1 > x0 && q.y0 < y1 && q.y1 > y0);
      const solid = o.solid && o.solid.length && o.solid.length <= 4000 ? o.solid : [b];
      const placed = (kk, px, py) => {
        const ox = px - (b.x + b.w / 2) * kk, oy = py - (b.y + b.h / 2) * kk;
        return solid.some((n) => hits(ox + n.x * kk - 6, oy + n.y * kk - 6, ox + (n.x + n.w) * kk + 6, oy + (n.y + n.h) * kk + 6));
      };
      if (ov.length && placed(k, cx, cy)) {
        const xs = [...new Set([0, W, ...ov.flatMap((o) => [o.x0, o.x1])])].filter((x) => x >= 0 && x <= W).sort((a, c) => a - c);
        const ys = [...new Set([0, H, ...ov.flatMap((o) => [o.y0, o.y1])])].filter((y) => y >= 0 && y <= H).sort((a, c) => a - c);
        let best = null;
        for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
          const w = xs[j] - xs[i];
          if (w < pad * 3) continue;
          for (let p = 0; p < ys.length; p++) for (let q = p + 1; q < ys.length; q++) {
            const h = ys[q] - ys[p];
            if (h < pad * 3 || hits(xs[i] + 1, ys[p] + 1, xs[j] - 1, ys[q] - 1)) continue;
            const kk = kIn(w, h), mx = (xs[i] + xs[j]) / 2, my = (ys[p] + ys[q]) / 2;
            const d = Math.hypot(mx - W / 2, my - H / 2);
            if (!best || kk > best.k * 1.02 || kk > best.k * 0.98 && d < best.d) best = { k: kk, d, cx: mx, cy: my };
          }
        }
        if (best && best.k >= k * (o.keep || 0.7)) { k = best.k; cx = best.cx; cy = best.cy; }
      }
      this.setView(k, cx - (b.x + b.w / 2) * k, cy - (b.y + b.h / 2) * k, o.animate);
    }
    /** Canvas-relative boxes of the floating panels (legend, zoom, minimap, layer bar, notices). */
    _overlays(r) {
      const out = [];
      const add = (el) => {
        if (!el) return;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity < 0.05) return;
        const q = el.getBoundingClientRect();
        if (q.width < 4 || q.height < 4) return;
        out.push({ x0: q.left - r.left - 6, y0: q.top - r.top - 6, x1: q.right - r.left + 6, y1: q.bottom - r.top + 6 });
      };
      // (not the minimap: it steps aside by itself once everything is on screen)
      for (const id of ['legend', 'zoomCtl', 'layerBar']) add(document.getElementById(id));
      { const det = document.getElementById('details'); if (det && getComputedStyle(det).position === 'absolute') add(det); } // small screens: it floats over the diagram
      // the settings drawer (it may still be sliding in: use where it ends up)
      const sd = document.getElementById('settings');
      if (sd && sd.classList.contains('on')) out.push({ x0: root.innerWidth - sd.offsetWidth - r.left - 6, y0: -1e5, x1: 1e6, y1: 1e6 });
      const notes = document.getElementById('notes');
      if (notes) for (const c of notes.children) add(c);
      return out;
    }
    focusOn(ids, animate) {
      const vg = this.vg;
      if (!vg) return;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const id of ids) {
        const n = vg.nodes.get(id);
        if (!n || n.x == null) continue;
        x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h);
      }
      if (!isFinite(x0)) return;
      // in the free part of the screen, so the view bar / layer bar / notices never cover its title
      this._fitBox({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, { pad: 80, minK: 0.2, maxK: ids.length === 1 ? 1.4 : 1.2, keep: 0.5, animate });
    }
    /** Where a box's top-left corner is on screen now (see keepAt), or null */
    anchorOf(id) {
      const n = this.vg && this.vg.nodes.get(id);
      return n && n.x != null ? { id, sx: this.tx + n.x * this.k, sy: this.ty + n.y * this.k } : null;
    }
    /** After a re-layout: put that box's top-left corner back where it was on screen, same zoom */
    keepAt(a) {
      const n = a && this.vg && this.vg.nodes.get(a.id);
      if (!n || n.x == null) return;
      this.setView(this.k, a.sx - n.x * this.k, a.sy - n.y * this.k);
      // a box that opened up past the screen edge: show as much of it as fits
      const r = this.svg.getBoundingClientRect();
      const right = a.sx + n.w * this.k, bottom = a.sy + n.h * this.k;
      let dx = 0, dy = 0;
      if (right > r.width - 30) dx = Math.max(r.width - 30 - right, 40 - a.sx);
      if (bottom > r.height - 30) dy = Math.max(r.height - 30 - bottom, 70 - a.sy);
      if (dx || dy) this.setView(this.k, this.tx + Math.min(0, dx), this.ty + Math.min(0, dy), true);
    }
    /** Make sure a node is visible without changing zoom much. */
    reveal(id) {
      const n = this.vg && this.vg.nodes.get(id);
      if (!n) return;
      const v = this.viewRect();
      if (n.x > v.x + 40 && n.y > v.y + 40 && n.x + n.w < v.x + v.w - 40 && n.y + n.h < v.y + v.h - 40) return;
      this.focusOn([id], true);
    }

    // ------------------------------------------------------------------ rendering
    render(vg, style) {
      this.vg = vg;
      this.style = style;
      this.els.clear();
      this.edgeEls.clear();
      this._hlTouched = [];
      for (const g of [this.gGroups, this.gEdges, this.gNodes, this.gTitles, this.gOver, this.gCols]) g.textContent = '';
      this.titleEls.clear();
      this.svg.style.setProperty('--font', style.fontFamily);
      this.svg.setAttribute('font-family', style.fontFamily);
      this.F = V.fonts({ fontSize: style.fontSize, fontFamily: style.fontFamily });
      this.bg.setAttribute('fill', 'url(#gfGrid)');
      this.svg.style.background = style.theme.bg;
      this.gridDot.setAttribute('fill', style.theme.grid);
      // node -> edges
      this.nodeEdges = new Map();
      for (const e of vg.edges) {
        for (const id of [e.from, e.to]) { let a = this.nodeEdges.get(id); if (!a) this.nodeEdges.set(id, (a = [])); a.push(e); }
      }
      // groups, outer first
      const groups = [...vg.nodes.values()].filter((n) => n.isGroup && n.children.length).sort((a, b) => a.depth - b.depth);
      for (const n of groups) this.gGroups.appendChild(this._groupEl(n));
      if (vg.kind === 'layers') this._drawColumns(vg);
      this._drawEdges();
      for (const n of vg.nodes.values()) if (!(n.isGroup && n.children.length)) this.gNodes.appendChild(this._nodeEl(n));
      this._updateGroupTitles();
      this._reselect();
      if (this.highlight) this.setHighlight(this.highlight);
      this.emit('rendered');
    }

    _colorOf(n) { return this.style.nodeColor(n); }

    _truncate(text, font, max) {
      if (U.measure(text, font) <= max) return text;
      let lo = 0, hi = text.length;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (U.measure(text.slice(0, mid) + '…', font) <= max) lo = mid; else hi = mid - 1; }
      return text.slice(0, Math.max(1, lo)) + '…';
    }

    _groupEl(n) {
      const st = this.style, th = st.theme, F = this.F;
      const c = this._colorOf(n);
      const hasSub = n.children.some((cid) => { const ch = this.vg.nodes.get(cid); return ch && ch.isGroup && ch.children.length; });
      const g = svg('g', { class: 'group g-' + n.type + (n.classBox ? ' g-class' : '') + (hasSub ? ' g-parent' : ''), 'data-id': n.id, transform: 'translate(' + f1(n.x) + ',' + f1(n.y) + ')' });
      const r = n.type === 'dir' ? 6 : 5;
      const hh = n.headerH || 30;
      const fillA = th.dark ? (n.type === 'dir' ? 0.045 : 0.055) : (n.type === 'dir' ? 0.05 : 0.06);
      g.appendChild(svg('rect', { class: 'gb', width: f1(n.w), height: f1(n.h), rx: r, fill: U.alpha(c, fillA), stroke: U.mix(th.border, c, n.type === 'dir' ? 0.5 : 0.42), 'stroke-width': 1, 'stroke-dasharray': n.classBox ? '4 3' : null }));
      const hp = 'M0,' + hh + 'V' + r + 'Q0,0 ' + r + ',0H' + f1(n.w - r) + 'Q' + f1(n.w) + ',0 ' + f1(n.w) + ',' + r + 'V' + hh + 'Z';
      g.appendChild(svg('path', { class: 'gh', d: hp, fill: U.alpha(c, th.dark ? 0.13 : 0.1) }));
      g.appendChild(svg('path', { class: 'ghl', d: 'M0.5,' + hh + 'H' + f1(n.w - 0.5), stroke: U.alpha(c, th.dark ? 0.2 : 0.18), 'stroke-width': 1, fill: 'none' }));
      let x = 12;
      if (n.type === 'dir') {
        const tog = svg('g', { class: 'gtoggle', 'data-toggle': n.id, transform: 'translate(8,' + f1(hh / 2) + ')' });
        tog.appendChild(svg('rect', { x: -2, y: -9, width: 18, height: 18, rx: 4, fill: 'transparent' }));
        tog.appendChild(svg('path', { d: 'M3,-2.5 L7,2 L11,-2.5', fill: 'none', stroke: th.textFaint, 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
        g.appendChild(tog);
        x = 28;
        g.appendChild(this._folderIcon(x, hh / 2, c));
        x += 20;
      } else if (n.type === 'file') {
        x = 10;
        if (n.fnBox) { // fold it into one box
          const tog = svg('g', { class: 'gtoggle', 'data-toggle': n.id, transform: 'translate(8,' + f1(hh / 2) + ')' });
          tog.appendChild(svg('rect', { x: -2, y: -9, width: 18, height: 18, rx: 4, fill: 'transparent' }));
          tog.appendChild(svg('path', { d: 'M3,-2.5 L7,2 L11,-2.5', fill: 'none', stroke: th.textFaint, 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
          tog.appendChild(svg('title')).textContent = 'Fold this file into one box';
          g.appendChild(tog);
          x = 28;
        }
        if (n.lang) {
          g.appendChild(svg('circle', { cx: x + 4, cy: hh / 2, r: 4.5, fill: st.langColor(n.lang) }));
          x += 14;
        }
      }
      const label = svg('text', { class: 'gl', x, y: f1(hh / 2 + F.size * 0.36), fill: th.text, 'font-size': F.size + 1, 'font-weight': 600 });
      const maxW = n.w - x - 12;
      const subW = n.sub ? U.measure(n.sub, F.sub) + 12 : 0;
      const badgeW = n.badge ? U.measure(n.badge, F.badge) + 18 : 0;
      label.textContent = this._truncate(n.label, F.header, Math.max(30, maxW - subW - badgeW));
      g.appendChild(label);
      const lw = U.measure(label.textContent, F.header);
      if (n.sub && x + lw + subW < n.w - 8) {
        g.appendChild(svg('text', { class: 'gs', x: f1(x + lw + 10), y: f1(hh / 2 + F.size * 0.34), fill: th.textFaint, 'font-size': F.size - 2, 'font-family': MONO })).textContent = n.sub;
      }
      if (n.badge && n.type !== 'dir') {
        const bx = n.w - badgeW - 6;
        if (bx > x + lw + 8) g.appendChild(this._badge(n.badge, bx, hh / 2 - (F.size * 1.05) / 2, c));
      }
      // big title for zoomed-out views
      // parents of other boxes put it along the top edge so it does not cover their children's titles;
      // a file box (Functions / Nested views) keeps its name where it is, the same size on screen for every file
      const cap = n.type === 'file';
      const big = cap
        ? svg('text', { class: 'gbig', x: f1(x), y: 4, 'text-anchor': 'start', 'dominant-baseline': 'hanging', fill: U.mix(th.text, c, 0.3), 'font-weight': 600 })
        : hasSub
          ? svg('text', { class: 'gbig', x: 12, y: 6, 'text-anchor': 'start', 'dominant-baseline': 'hanging', fill: U.mix(th.text, c, 0.45), 'font-weight': 600 })
          : svg('text', { class: 'gbig', x: f1(n.w / 2), y: f1(n.h / 2), 'text-anchor': 'middle', 'dominant-baseline': 'middle', fill: U.mix(th.text, c, 0.45), 'font-weight': 600 });
      big._top = hasSub && !cap;
      big._cap = cap;
      big._x = x;
      big.textContent = n.label;
      const bw = svg('g', { class: 'gbigw' + (cap ? ' f' : hasSub ? ' p' : '') + (n.parent ? ' c' : ''), transform: 'translate(' + f1(n.x) + ',' + f1(n.y) + ')' });
      bw.appendChild(big);
      const oldW = this.titleEls.get(n.id);
      if (oldW && oldW.parentNode) oldW.replaceWith(bw); else this.gTitles.appendChild(bw);
      this.titleEls.set(n.id, bw);
      g._big = big;
      g._bigW = bw;
      g._n = n;
      this.els.set(n.id, g);
      return g;
    }
    _updateGroupTitles() {
      if (!this.vg) return;
      const lod = this._lod || 0;
      const fam = (this.style && this.style.fontFamily) || 'sans-serif';
      const shown = [];
      for (const [id, g] of this.els) {
        if (!g._big) continue;
        const n = g._n;
        if (g._big._cap) { // a file box: 11px on screen whatever its size, cut short to fit in it
          const big = g._big, fs = Math.max(4, Math.min(11 / Math.max(this.k, 0.008), Math.max(n.h * 0.45, 24)));
          big.setAttribute('font-size', f1(fs));
          const font = '600 ' + f1(fs) + 'px ' + fam;
          const text = this._truncate(n.label, font, Math.max(fs * 2, n.w - big._x - 8));
          if (big.textContent !== text) big.textContent = text;
          if (lod < 1) { g._bigW.classList.remove('gbig-x'); continue; }
          const tw = U.measure(text, font);
          shown.push({ w: g._bigW, b: { x0: n.x + big._x, y0: n.y + 4, x1: n.x + big._x + tw, y1: n.y + 4 + fs * 1.1 }, top: false, depth: n.depth || 0, area: n.w * n.h });
          continue;
        }
        // size so the label spans ~70% of the box width on screen, readable when zoomed out
        const len = Math.max(4, n.label.length);
        const top = g._big._top;
        const fs = Math.max(6, top
          ? Math.min((n.w * 0.92) / (len * 0.6), 15 / Math.max(this.k, 0.008), n.h * 0.2)
          : Math.min((n.w * 0.8) / (len * 0.6), n.h * 0.35, 17 / Math.max(this.k, 0.008)));
        g._big.setAttribute('font-size', f1(fs));
        // which of these the current zoom level shows (see the lod rules in the css)
        if (top ? lod < 3 : lod < 2) { g._bigW.classList.remove('gbig-x'); continue; }
        const tw = U.measure(n.label, '600 100px ' + fam) * fs / 100;
        const b = top
          ? { x0: n.x + 12, y0: n.y + 6, x1: n.x + 12 + tw, y1: n.y + 6 + fs * 1.1 }
          : { x0: n.x + n.w / 2 - tw / 2, y0: n.y + n.h / 2 - fs * 0.55, x1: n.x + n.w / 2 + tw / 2, y1: n.y + n.h / 2 + fs * 0.55 };
        shown.push({ w: g._bigW, b, top, depth: n.depth || 0, area: n.w * n.h });
      }
      // labels that would print over each other: the outer folder wins, then the bigger box; the rest step aside
      shown.sort((a, c) => (c.top - a.top) || (a.depth - c.depth) || (c.area - a.area));
      const m = 3 / Math.max(this.k, 0.008), placed = [];
      for (const it of shown) {
        const b = it.b;
        const clash = placed.some((p) => p.x0 < b.x1 + m && p.x1 > b.x0 - m && p.y0 < b.y1 + m && p.y1 > b.y0 - m);
        it.w.classList.toggle('gbig-x', clash);
        if (!clash) placed.push(b);
      }
    }
    _folderIcon(x, cy, c) {
      return svg('path', { d: 'M' + x + ',' + (cy - 5) + 'h5l2,2h7v8h-14z', fill: U.alpha(c, 0.3), stroke: c, 'stroke-width': 1, 'stroke-linejoin': 'round' });
    }
    _badge(text, x, y, color) {
      const F = this.F, th = this.style.theme;
      const w = U.measure(text, F.badge) + 10, h = Math.round(F.size * 1.05);
      const g = svg('g', { class: 'badge', transform: 'translate(' + f1(x) + ',' + f1(y) + ')' });
      const t = svg('text', { x: f1(w - 2), y: f1(h / 2 + F.size * 0.3), 'text-anchor': 'end', 'font-size': Math.max(9, F.size - 3), 'font-weight': 500, 'font-family': MONO, fill: U.mix(th.textFaint, color, 0.3) });
      t.textContent = text;
      g.appendChild(t);
      return g;
    }

    _nodeEl(n) {
      const st = this.style, th = st.theme, F = this.F;
      const c = this._colorOf(n);
      const w = n.w, h = n.h;
      const g = svg('g', { class: 'node n-' + n.type + (n.ghost ? ' ghost' : '') + (n.kind ? ' k-' + n.kind : '') + (n.ref && n.ref.isTest ? ' is-test' : ''), 'data-id': n.id, transform: 'translate(' + f1(n.x) + ',' + f1(n.y) + ')' });
      g._n = n;
      if (n.ghost) {
        g.appendChild(svg('circle', { class: 'nb', cx: w / 2, cy: h / 2, r: Math.min(w, h) / 2, fill: U.alpha(c, 0.35), stroke: c, 'stroke-width': 1.2, 'stroke-dasharray': '2 2' }));
        this.els.set(n.id, g);
        return g;
      }
      const isDir = n.type === 'dir', isLib = n.type === 'lib';
      const rx = n.type === 'sym' ? (n.kind === 'class' || n.kind === 'struct' ? 2 : 4) : isDir ? 5 : 4;
      const fill = isLib ? U.mix(th.node, c, th.dark ? 0.1 : 0.07) : U.mix(th.node, c, th.dark ? (n.type === 'sym' ? 0.08 : 0.06) : (n.type === 'sym' ? 0.05 : 0.035));
      const stroke = U.mix(th.border, c, 0.34);
      // selection ring (hidden unless selected/highlighted)
      g.appendChild(svg('rect', { class: 'ring', x: -3, y: -3, width: f1(w + 6), height: f1(h + 6), rx: rx + 2, fill: 'none', 'stroke-width': 2 }));
      const body = svg('rect', { class: 'nb', width: f1(w), height: f1(h), rx, fill, stroke, 'stroke-width': 1 });
      if (n.ref && n.ref.isDecl) body.setAttribute('stroke-dasharray', '4 3');
      if (isLib) body.setAttribute('stroke-dasharray', '1 0');
      g.appendChild(body);
      // left color stripe
      g.appendChild(svg('rect', { class: 'stripe', x: 2.5, y: 3, width: 2.5, height: f1(Math.max(4, h - 6)), rx: 1.25, fill: c }));
      const padX = 10 * (st.nodeScale || 1) + 4;
      const padY = 7 * (st.nodeScale || 1);
      const badgeW = n.badge ? U.measure(n.badge, F.badge) + 12 : 0;
      let textX = padX;
      if (isDir) { g.appendChild(this._folderIcon(padX, padY + F.size * 0.62, c)); textX += 20; }
      if (n.folded) {
        const tog = svg('g', { class: 'gtoggle', 'data-toggle': n.id, transform: 'translate(' + f1(padX - 3) + ',' + f1(padY + F.size * 0.55) + ')' });
        tog.appendChild(svg('rect', { x: -2, y: -9, width: 18, height: 18, rx: 4, fill: 'transparent' }));
        tog.appendChild(svg('path', { d: 'M4.5,-4 L9,0.5 L4.5,5', fill: 'none', stroke: th.textDim, 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
        tog.appendChild(svg('title')).textContent = 'Open this file box again';
        g.appendChild(tog);
        textX += 16;
      }
      const lblY = padY + F.size * 0.98;
      const label = svg('text', { class: 'nl', x: f1(textX), y: f1(lblY), fill: th.text, 'font-size': F.size, 'font-weight': 600 });
      label.textContent = this._truncate(n.label, F.label, w - textX - padX - badgeW - 2);
      g.appendChild(label);
      if (n.sub) {
        const sub = svg('text', { class: 'ns', x: f1(textX), y: f1(lblY + (F.size - 2) * 1.3 + 2), fill: th.textFaint, 'font-size': F.size - 2, 'font-family': MONO });
        sub.textContent = this._truncate(n.sub, F.sub, w - textX - padX);
        g.appendChild(sub);
      }
      if (n.badge) {
        const bc = n.type === 'file' && n.lang ? st.langColor(n.lang) : (n.ref && n.ref.isTest ? st.kindColor('test') : n.type === 'sym' ? st.kindColor(n.kind) : c);
        g.appendChild(this._badge(n.badge, w - padX - badgeW + 6, padY - 1, bc));
      }
      if (n.type === 'file' && n.lang && !n.badge) {
        g.appendChild(svg('circle', { cx: f1(w - padX + 1), cy: f1(padY + F.size * 0.55), r: 3, fill: st.langColor(n.lang), opacity: 0.9 }));
      }
      // flags
      const r = n.ref;
      if (r && (r.unused || r.inCycle || r.recursive)) {
        const flag = r.inCycle ? '⟳' : r.recursive ? '↻' : '∅';
        const t = svg('text', { class: 'nflag', x: f1(w - 4), y: f1(h - 4), 'text-anchor': 'end', 'font-size': Math.max(9, F.size - 3), fill: r.unused ? th.textFaint : U.mix(th.textDim, th.select, 0.5) });
        t.textContent = flag;
        const ti = svg('title');
        ti.textContent = r.inCycle ? 'Part of a dependency cycle' : r.recursive ? 'Calls itself (recursive)' : 'Nothing in the repo calls this (possibly unused)';
        t.appendChild(ti);
        g.appendChild(t);
      }
      this.els.set(n.id, g);
      return g;
    }

    _drawColumns(vg) {
      if (!vg.columns) return;
      const th = this.style.theme, F = this.F;
      const lc = this.style.layerColors, ic = this.style.inLayerColors;
      for (const col of vg.columns) {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const id of col.ids) { const n = vg.nodes.get(id); if (!n) continue; x0 = Math.min(x0, n.x); x1 = Math.max(x1, n.x + n.w); y0 = Math.min(y0, n.y); y1 = Math.max(y1, n.y + n.h); }
        if (!isFinite(x0)) continue;
        const d = col.depth;
        const color = d === 0 ? lc[0] : d > 0 ? lc[Math.min(d, lc.length - 1)] : ic[Math.min(-d, ic.length - 1)];
        const pad = 14;
        const top = (vg.bounds ? vg.bounds.y : y0) - 58;
        const bottom = (vg.bounds ? vg.bounds.y + vg.bounds.h : y1) + 16;
        const cx = (x0 + x1) / 2;
        this.gCols.appendChild(svg('rect', { x: f1(x0 - pad), y: f1(top), width: f1(x1 - x0 + pad * 2), height: f1(bottom - top), rx: 6, fill: U.alpha(th.text, col.ghost ? 0.008 : 0.018), stroke: U.alpha(th.text, col.ghost ? 0.05 : 0.08), 'stroke-dasharray': col.ghost ? '4 4' : null }));
        this.gCols.appendChild(svg('rect', { x: f1(cx - 14), y: f1(top + 8), width: 28, height: 3, rx: 1.5, fill: color, opacity: col.ghost ? 0.4 : 1 }));
        const label = d === 0 ? 'Selected' : (d > 0 ? 'Layer ' + d : 'Used by · layer ' + -d) + (col.ghost ? ' (hidden)' : '');
        const t = svg('text', { x: f1(cx), y: f1(top + 27), 'text-anchor': 'middle', 'font-size': F.size, 'font-weight': 600, fill: col.ghost ? th.textDim : th.text, class: 'colhead' });
        t.textContent = label;
        this.gCols.appendChild(t);
        const t2 = svg('text', { x: f1(cx), y: f1(top + 27 + F.size + 1), 'text-anchor': 'middle', 'font-size': F.size - 3, fill: th.textFaint, class: 'colhead' });
        t2.textContent = col.count + (col.count === 1 ? ' item' : ' items');
        this.gCols.appendChild(t2);
      }
    }

    // ------------------------------------------------------------------ edges
    _edgeColor(e) { return this.style.edgeColor(e); }
    _edgeWidth(e) {
      const base = this.style.lineWidth || 1.5;
      return Math.min(base * 3.2, base * (1 + 0.28 * Math.log2(Math.max(1, e.n || 1))));
    }
    _drawEdges() {
      const vg = this.vg, st = this.style;
      const prio = GF.analyzer.EDGE_TYPE;
      this.gEdges.textContent = '';
      this.edgeEls.clear();
      if (vg.bundles && vg.bundles.length && this._bundling()) {
        const byId = new Map(vg.edges.map((e) => [e.id, e]));
        const base = st.lineWidth || 1.5;
        for (const b of vg.bundles) {
          const paths = (b.paths || [b.points]).filter((p) => p && p.length >= 2);
          if (!paths.length) continue;
          const cols = new Set(b.edges.map((id) => byId.get(id)).filter(Boolean).map((e) => this._edgeColor(e)));
          const col = cols.size === 1 ? [...cols][0] : st.theme.edge;
          const w = base * 2.2 + 2.2 * Math.log2(b.n);
          const r = Math.max(st.cornerRadius || 0, w / 2 + 2);
          this.gEdges.appendChild(svg('path', { class: 'bundle', d: paths.map((p) => roundedPath(p, r, null, 4)).join(' '), fill: 'none', stroke: col, 'stroke-opacity': st.theme.dark ? 0.07 : 0.09, 'stroke-width': f1(w), 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'data-bundle': b.id }));
        }
      }
      const edges = vg.edges.filter((e) => e.points && e.points.length >= 2).sort((a, b) => ((prio[a.type] || {}).prio || 0) - ((prio[b.type] || {}).prio || 0));
      const hops = st.hops && st.edgeRouting === 'ORTHOGONAL' && edges.length < 4000 ? this._computeHops(edges) : null;
      for (const e of edges) {
        const g = svg('g', { class: 'edge t-' + e.type + (e.cross ? ' cross' : ''), 'data-edge': e.id });
        const color = this._edgeColor(e);
        const w = this._edgeWidth(e);
        const { d, arrow } = this._edgePath(e, hops && hops.get(e.id), w);
        const hit = svg('path', { class: 'ehit', d, fill: 'none', stroke: 'transparent', 'stroke-width': Math.max(10, w + 8) });
        const line = svg('path', { class: 'eline', d, fill: 'none', stroke: color, 'stroke-width': f1(w), 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
        const dash = st.edgeDash(e);
        if (dash) line.setAttribute('stroke-dasharray', dash);
        if (e.conf != null && e.conf < 0.6) line.setAttribute('stroke-opacity', '0.75');
        g.append(hit, line);
        let ar = null;
        if (arrow) { ar = svg('path', { class: 'earrow', d: arrow, fill: color }); g.appendChild(ar); }
        this.gEdges.appendChild(g);
        this.edgeEls.set(e.id, { g, line, arrow: ar, hit, color, w });
      }
    }
    _redrawEdge(e) {
      const rec = this.edgeEls.get(e.id);
      if (!rec) return;
      const { d, arrow } = this._edgePath(e, null, rec.w);
      rec.line.setAttribute('d', d);
      rec.hit.setAttribute('d', d);
      if (rec.arrow) rec.arrow.setAttribute('d', arrow || '');
    }
    /** SVG path for an edge: rounded orthogonal corners, line hops, arrowhead at the end. */
    _edgePath(e, hops, w) {
      const st = this.style;
      let pts = e.points.map((p) => ({ x: p.x, y: p.y }));
      const arrows = st.arrows !== false && !e.noArrow;
      let arrow = null;
      if (arrows && pts.length >= 2) {
        const al = 5 + w * 2, aw = 2.8 + w * 1.05;
        const tip = pts[pts.length - 1], prev = pts[pts.length - 2];
        let dx = tip.x - prev.x, dy = tip.y - prev.y;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len; dy /= len;
        const use = Math.min(al, len * 0.9);
        const base = { x: tip.x - dx * use, y: tip.y - dy * use };
        arrow = 'M' + f1(tip.x) + ',' + f1(tip.y) + 'L' + f1(base.x - dy * aw) + ',' + f1(base.y + dx * aw) + 'L' + f1(base.x + dy * aw) + ',' + f1(base.y - dx * aw) + 'Z';
        pts[pts.length - 1] = { x: tip.x - dx * use * 0.85, y: tip.y - dy * use * 0.85 };
      }
      if (st.edgeRouting === 'SPLINES' && pts.length > 2 && (pts.length - 1) % 3 === 0) {
        let d = 'M' + f1(pts[0].x) + ',' + f1(pts[0].y);
        for (let i = 1; i + 2 < pts.length; i += 3) d += 'C' + f1(pts[i].x) + ',' + f1(pts[i].y) + ' ' + f1(pts[i + 1].x) + ',' + f1(pts[i + 1].y) + ' ' + f1(pts[i + 2].x) + ',' + f1(pts[i + 2].y);
        return { d, arrow };
      }
      if (st.edgeRouting === 'SPLINES' || st.edgeRouting === 'CURVED') return { d: smoothPath(pts), arrow };
      const r = st.edgeRouting === 'POLYLINE' ? 0 : (st.cornerRadius == null ? 8 : st.cornerRadius);
      return { d: roundedPath(pts, r, hops, st.hopSize || 4), arrow };
    }
    /** Crossings between horizontal and vertical segments of different edges -> hop positions (on horizontal segments). */
    _computeHops(edges) {
      const H = [], Vs = [];
      for (const e of edges) {
        const p = e.points;
        for (let i = 0; i + 1 < p.length; i++) {
          const a = p[i], b = p[i + 1];
          if (Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) > 1) H.push({ e: e.id, b: e.bundle, i, y: a.y, x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x) });
          else if (Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) > 1) Vs.push({ e: e.id, b: e.bundle, x: a.x, y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) });
        }
      }
      Vs.sort((a, b) => a.x - b.x);
      const xs = Vs.map((v) => v.x);
      const lower = (x) => { let lo = 0, hi = xs.length; while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] < x) lo = m + 1; else hi = m; } return lo; };
      const out = new Map();
      for (const h of H) {
        for (let k = lower(h.x0 + 6); k < Vs.length && Vs[k].x < h.x1 - 6; k++) {
          const v = Vs[k];
          if (v.e === h.e || (v.b && v.b === h.b)) continue;
          if (h.y > v.y0 + 6 && h.y < v.y1 - 6) {
            let m = out.get(h.e); if (!m) out.set(h.e, (m = new Map()));
            let a = m.get(h.i); if (!a) m.set(h.i, (a = [])); a.push(v.x);
          }
        }
      }
      return out;
    }

    // ------------------------------------------------------------------ selection + highlight
    setSelected(ids) {
      this.selected = new Set(ids || []);
      this._reselect();
    }
    _reselect() {
      for (const [id, g] of this.els) {
        const on = this.selected.has(id);
        g.classList.toggle('sel', on);
        const ring = g.querySelector(':scope > .ring');
        if (ring && on) { ring.setAttribute('stroke', this.style.theme.select); ring.removeAttribute('filter'); }
        else if (ring && !g.classList.contains('hl-ring')) { ring.removeAttribute('stroke'); ring.removeAttribute('filter'); }
      }
      this._drawResizeHandle();
    }
    /**
     * Highlight overlay. h = { nodes: Map(id -> {color, layer, label}), edges: Map(id -> {color}), dim: true }
     * or null to clear.
     */
    setHighlight(h) {
      // undo previous
      for (const t of this._hlTouched) t();
      this._hlTouched = [];
      this.highlight = h;
      this.svg.classList.toggle('hl-on', !!(h && h.dim));
      if (!h) return;
      const th = this.style.theme;
      const groupsWithHl = new Set();
      for (const [id, info] of h.nodes) {
        const g = this.els.get(id);
        if (!g) continue;
        g.classList.add('hl');
        this._hlTouched.push(() => g.classList.remove('hl'));
        if (g._bigW) { const w = g._bigW; w.classList.add('hl'); this._hlTouched.push(() => w.classList.remove('hl')); }
        // mark ancestors
        for (let p = this.vg.nodes.get(id) && this.vg.nodes.get(id).parent; p; p = this.vg.nodes.get(p) && this.vg.nodes.get(p).parent) groupsWithHl.add(p);
        if (info.color) {
          const ring = g.querySelector(':scope > .ring') || g.querySelector('.gb');
          if (ring && ring.classList.contains('ring')) {
            ring.setAttribute('stroke', info.color);
            g.classList.add('hl-ring');
            this._hlTouched.push(() => { g.classList.remove('hl-ring'); if (!g.classList.contains('sel')) { ring.removeAttribute('stroke'); ring.removeAttribute('filter'); } else ring.setAttribute('stroke', th.select); });
          } else if (ring) {
            const old = ring.getAttribute('stroke'), oldW = ring.getAttribute('stroke-width');
            ring.setAttribute('stroke', info.color); ring.setAttribute('stroke-width', 2.6);
            this._hlTouched.push(() => { ring.setAttribute('stroke', old); ring.setAttribute('stroke-width', oldW); });
          }
        }
        if (info.label) {
          const n = this.vg.nodes.get(id);
          const F = this.F;
          const t = svg('g', { class: 'layer-tag' });
          const tw = U.measure(info.label, F.badge) + 12;
          const th2 = F.size + 3;
          t.setAttribute('transform', 'translate(' + f1(-6) + ',' + f1(-th2 + 3) + ')');
          t.appendChild(svg('rect', { width: f1(tw), height: th2, rx: th2 / 2, fill: info.color || th.select }));
          const tt = svg('text', { x: f1(tw / 2), y: f1(th2 / 2 + F.size * 0.3), 'text-anchor': 'middle', 'font-size': Math.max(9, F.size - 3), 'font-weight': 800, fill: U.readableOn(info.color || th.select) });
          tt.textContent = info.label;
          t.appendChild(tt);
          if (n && n.isGroup) t.setAttribute('transform', 'translate(' + f1(n.w - tw - 6) + ',' + f1(-th2 / 2) + ')');
          g.appendChild(t);
          this._hlTouched.push(() => t.remove());
        }
        if (info.dots && info.dots.length) {
          const n = this.vg.nodes.get(id);
          const dg = svg('g', { class: 'lib-dots' });
          info.dots.forEach((col, i) => dg.appendChild(svg('circle', { cx: f1((n ? n.w : 20) - 8 - i * 11), cy: f1((n ? n.h : 20) + 1), r: 4.5, fill: col, stroke: th.bg, 'stroke-width': 1.5 })));
          g.appendChild(dg);
          this._hlTouched.push(() => dg.remove());
        }
      }
      for (const id of groupsWithHl) {
        const g = this.els.get(id);
        if (!g) continue;
        g.classList.add('hl-g');
        this._hlTouched.push(() => g.classList.remove('hl-g'));
        if (g._bigW) { const w = g._bigW; w.classList.add('hl-g'); this._hlTouched.push(() => w.classList.remove('hl-g')); }
      }
      for (const [id, info] of h.edges) {
        const rec = this.edgeEls.get(id);
        if (!rec) continue;
        rec.g.classList.add('hl');
        this.gEdges.appendChild(rec.g); // bring to front
        const restore = [];
        if (info.color) {
          rec.line.setAttribute('stroke', info.color);
          if (rec.arrow) rec.arrow.setAttribute('fill', info.color);
          restore.push(() => { rec.line.setAttribute('stroke', rec.color); if (rec.arrow) rec.arrow.setAttribute('fill', rec.color); });
        }
        if (info.width) {
          rec.line.setAttribute('stroke-width', f1(info.width));
          restore.push(() => rec.line.setAttribute('stroke-width', f1(rec.w)));
        }
        this._hlTouched.push(() => { rec.g.classList.remove('hl'); restore.forEach((f) => f()); });
      }
    }

    // ------------------------------------------------------------------ events
    _bindEvents() {
      const s = this.svg;
      s.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        if (this.wheelMode === 'pan' && !ev.ctrlKey) {
          this.setView(this.k, this.tx - ev.deltaX, this.ty - ev.deltaY);
          return;
        }
        if (ev.shiftKey && !ev.ctrlKey) { this.setView(this.k, this.tx - (ev.deltaY || ev.deltaX), this.ty); return; }
        const dy = ev.deltaMode === 1 ? ev.deltaY * 18 : ev.deltaY;
        const factor = Math.exp(-dy * (ev.ctrlKey ? 0.01 : 0.0016));
        this.zoomAt(factor, ev.clientX, ev.clientY);
      }, { passive: false });

      this._touches = new Map(); // fingers on the diagram (two = pinch zoom)
      s.addEventListener('pointerdown', (ev) => this._down(ev));
      s.addEventListener('pointermove', (ev) => this._move(ev));
      s.addEventListener('pointerup', (ev) => this._up(ev));
      s.addEventListener('pointercancel', (ev) => this._up(ev));
      s.addEventListener('dblclick', (ev) => {
        if (this._recentTouch()) return; // fingers: two quick taps are handled in _up
        const t = this._targetAt(ev);
        if (t && t.kind === 'node') this.emit('node:dblclick', t.id, ev);
        else if (!t) this.emit('bg:dblclick', ev);
      });
      s.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        if (this._recentTouch()) return; // fingers: holding still opens the menu (see _holdFire / _up)
        // right button still down (macOS / Linux send this on press): it may turn into a drag, decide on release
        if (this.rpan) { this.rpan.ctx = { clientX: ev.clientX, clientY: ev.clientY, target: ev.target, t: this._targetAt(ev) }; return; }
        // the right button was dragged (Windows sends this after the release): it moved the view, no menu
        if (this._noMenu && Date.now() - this._noMenu < 600) { this._noMenu = 0; return; }
        this._menuAt(ev, this._targetAt(ev));
      });
      s.addEventListener('pointerover', (ev) => {
        if (this.drag || this.pan || ev.pointerType === 'touch') return; // no hover tooltips under a finger
        const t = this._target(ev);
        if (t && t.kind === 'node' && t.id !== this._hoverId) this._hover(t.id, ev);
        else if (t && t.kind === 'edge') this._hoverEdge(t.id, ev);
      });
      s.addEventListener('pointerout', (ev) => {
        const t = this._target(ev);
        const to = ev.relatedTarget && ev.relatedTarget.closest ? ev.relatedTarget.closest('[data-id],[data-edge]') : null;
        if (t && t.kind === 'node' && (!to || to.getAttribute('data-id') !== t.id)) this._unhover();
        if (t && t.kind === 'edge') this._unhoverEdge();
      });
      s.addEventListener('pointermove', (ev) => { if (this.tip.classList.contains('on')) this._placeTip(ev); });
    }
    /** like _target, but while the pointer is captured the browser aims mouse events at the svg itself:
     *  then look up what is actually under the mouse */
    _targetAt(ev) {
      const t = this._target(ev);
      if (t || ev.target !== this.svg) return t;
      const el = document.elementFromPoint(ev.clientX, ev.clientY);
      return el && el !== this.svg && this.svg.contains(el) ? this._target({ target: el }) : null;
    }
    _menuAt(ev, t) {
      if (t && t.kind === 'node') this.emit('node:context', t.id, ev);
      else this.emit('bg:context', ev); // on a line or on empty space: the diagram's own menu
    }
    _target(ev) {
      const el = ev.target && ev.target.closest ? ev.target.closest('[data-id],[data-edge],[data-toggle],[data-resize]') : null;
      if (!el) return null;
      if (el.hasAttribute('data-resize')) return { kind: 'resize', id: el.getAttribute('data-resize'), el };
      if (el.hasAttribute('data-toggle')) return { kind: 'toggle', id: el.getAttribute('data-toggle'), el };
      if (el.hasAttribute('data-edge')) return { kind: 'edge', id: el.getAttribute('data-edge'), el };
      return { kind: 'node', id: el.getAttribute('data-id'), el };
    }
    _recentTouch() { return (this._touches && this._touches.size > 0) || Date.now() - (this._lastTouchAt || 0) < 900; }
    /** two fingers down: whatever one finger was doing stops, and they zoom (and move) the view */
    _startPinch() {
      if (this._hold) { clearTimeout(this._hold.timer); this._hold = null; }
      if (this.drag && this.drag.moved) {
        const d = this.drag;
        this._rerouteAround(d.movedSet || new Set(d.ids), false);
        LYbounds(this.vg);
        this.emit('nodes:moved', d.ids, { before: d.before, after: this._snapshot(d.ids) });
      }
      if (this._heldEl) { this._heldEl.classList.remove('mq-hit'); this._heldEl = null; }
      this._swapHint(null);
      this.drag = null; this.pan = null; this.mq = null; this._downAt = null;
      this.svg.classList.remove('panning', 'dragging');
      const [a, b] = [...this._touches.values()];
      const r = this.svg.getBoundingClientRect();
      const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
      this.pinch = { d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), k0: this.k, gx: (mx - this.tx) / this.k, gy: (my - this.ty) / this.k };
    }
    _pinchMove() {
      const [a, b] = [...this._touches.values()];
      if (!a || !b) return;
      const p = this.pinch, r = this.svg.getBoundingClientRect();
      const k = U.clamp(p.k0 * Math.hypot(a.x - b.x, a.y - b.y) / p.d0, 0.008, 4);
      const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
      this.setView(k, mx - p.gx * k, my - p.gy * k); // the spot between the fingers stays under them
    }
    /** a finger held still on the diagram: a box gets picked up (drag it, or let go for its menu); empty space: its menu on letting go */
    _holdFire(h) {
      if (this._hold !== h || !this.pan || this.pan.moved || this.pinch) return;
      h.fired = true;
      try { if (navigator.vibrate) navigator.vibrate(12); } catch (e) { /* not allowed */ }
      if (h.id && this.draggable !== false && this.vg && this.vg.nodes.has(h.id)) {
        this.pan = null;
        this.svg.classList.remove('panning');
        const ids = this.selected.has(h.id) && this.selected.size > 1 ? [...this.selected] : [h.id];
        this.drag = { id: h.id, ids, last: this.screenToGraph(h.x, h.y), moved: false, held: true };
        const g = this.els.get(h.id);
        if (g) { g.classList.add('mq-hit'); this._heldEl = g; }
      }
    }
    _down(ev) {
      if (ev.pointerType === 'touch') {
        this._lastTouchAt = Date.now();
        if (ev.isPrimary) this._touches.clear(); // a new gesture: forget fingers whose "up" never came
        this._touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
        if (this._touches.size >= 2) { try { this.svg.setPointerCapture(ev.pointerId); } catch (e) { /* */ } if (this._touches.size === 2) this._startPinch(); return; }
      }
      if (ev.button !== 0 && ev.button !== 1 && ev.button !== 2) return;
      if (this.rpan || this.pan || this.mq || this.drag) return; // a second button while one is busy
      const t = this._target(ev);
      this.svg.setPointerCapture(ev.pointerId);
      const p = this.screenToGraph(ev.clientX, ev.clientY);
      this._downAt = { sx: ev.clientX, sy: ev.clientY, t, time: Date.now() };
      // right button: dragging moves the view, a plain click opens the menu (see the contextmenu handler)
      if (ev.button === 2) { this.rpan = { sx: ev.clientX, sy: ev.clientY, tx: this.tx, ty: this.ty, moved: false, ctx: null }; return; }
      if (t && t.kind === 'toggle') { this.emit('group:toggle', t.id, ev); this._downAt = null; return; }
      if (t && t.kind === 'resize') { const n = this.vg.nodes.get(t.id); this.resize = { id: t.id, x0: p.x, y0: p.y, w0: n.w, h0: n.h }; return; }
      // a finger: dragging moves the view (also on top of boxes); hold still to pick a box up or get a menu
      if (ev.pointerType === 'touch') {
        this.pan = { sx: ev.clientX, sy: ev.clientY, tx: this.tx, ty: this.ty, touch: true, moved: false };
        this.svg.classList.add('panning');
        const h = this._hold = { id: t && t.kind === 'node' ? t.id : null, x: ev.clientX, y: ev.clientY, target: ev.target, t, fired: false };
        h.timer = setTimeout(() => this._holdFire(h), 450);
        return;
      }
      if (ev.button === 1 || !t || t.kind === 'edge' || this.spaceDown) {
        // left-drag on empty space (or on a line) draws a selection box; it starts once the mouse has moved,
        // so a plain click still clears the selection / picks the line
        const select = ev.button === 0 && !this.spaceDown && ev.pointerType !== 'touch' && (this.leftDrag !== 'pan' || ev.shiftKey);
        if (select) { this.mq = { x0: p.x, y0: p.y, sx: ev.clientX, sy: ev.clientY, t, on: false, add: ev.ctrlKey || ev.metaKey || ev.shiftKey }; return; }
        this.pan = { sx: ev.clientX, sy: ev.clientY, tx: this.tx, ty: this.ty };
        this.svg.classList.add('panning');
        return;
      }
      if (t.kind === 'node' && this.draggable !== false) {
        const n = this.vg.nodes.get(t.id);
        if (!n) return;
        const ids = this.selected.has(t.id) && this.selected.size > 1 ? [...this.selected] : [t.id];
        this.drag = { id: t.id, ids, last: p, moved: false };
      }
    }
    _move(ev) {
      if (ev.pointerType === 'touch' && this._touches.has(ev.pointerId)) {
        this._touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
        if (this.pinch) { this._pinchMove(); return; }
      }
      if (this.rpan) {
        const r = this.rpan;
        if (!r.moved) {
          if (Math.hypot(ev.clientX - r.sx, ev.clientY - r.sy) < 4) return;
          r.moved = true;
          this.svg.classList.add('panning');
          this._unhover();
          this.hideTip();
        }
        this.setView(this.k, r.tx + ev.clientX - r.sx, r.ty + ev.clientY - r.sy);
        return;
      }
      if (this.pan) {
        if (this.pan.touch && !this.pan.moved) { // a finger wobbles: only a real move pans (and stops the hold)
          if (Math.hypot(ev.clientX - this.pan.sx, ev.clientY - this.pan.sy) < 8) return;
          this.pan.moved = true;
          if (this._hold) clearTimeout(this._hold.timer);
        }
        this.setView(this.k, this.pan.tx + ev.clientX - this.pan.sx, this.pan.ty + ev.clientY - this.pan.sy);
        return;
      }
      const p = this.screenToGraph(ev.clientX, ev.clientY);
      if (this.mq) {
        const m = this.mq;
        if (!m.on) {
          if (Math.hypot(ev.clientX - m.sx, ev.clientY - m.sy) < 4) return;
          m.on = true;
          this.gOver.appendChild(this.marquee);
          this.svg.classList.add('selecting');
          this._unhover();
          this.hideTip();
        }
        const x = Math.min(p.x, m.x0), y = Math.min(p.y, m.y0), w = Math.abs(p.x - m.x0), h = Math.abs(p.y - m.y0);
        this.marquee.setAttribute('x', x); this.marquee.setAttribute('y', y);
        this.marquee.setAttribute('width', w); this.marquee.setAttribute('height', h);
        m.rect = { x, y, w, h };
        // show what will be selected while dragging
        if (!m.raf) m.raf = requestAnimationFrame(() => { m.raf = 0; if (this.mq === m) this._mqPreview(this._inBox(m.rect)); });
        return;
      }
      if (this.resize) {
        const n = this.vg.nodes.get(this.resize.id);
        n.w = Math.max(50, this.resize.w0 + p.x - this.resize.x0);
        n.h = Math.max(22, this.resize.h0 + p.y - this.resize.y0);
        n.userW = n.w; n.userH = n.h;
        this._rerenderNode(n);
        this._refitAncestors([n.id]);
        this._rerouteAround(new Set([n.id]), true);
        this._drawResizeHandle();
        return;
      }
      if (this.drag) {
        const d = this.drag;
        const dx = p.x - d.last.x, dy = p.y - d.last.y;
        if (!d.moved) {
          const sd = Math.hypot(ev.clientX - this._downAt.sx, ev.clientY - this._downAt.sy);
          if (sd < 4) return;
          d.moved = true;
          this.svg.classList.add('dragging');
          this._unhover();
          d.before = this._snapshot(d.ids);
        }
        d.last = p;
        const moved = this._moveNodes(d.ids, dx, dy);
        d.movedSet = moved;
        this._refitAncestors(d.ids);
        this._rerouteAround(moved, true);
        this._drawResizeHandle();
        // dropped mostly on top of a box beside it: the two swap places (shown with a dashed outline)
        d.swap = d.ids.length === 1 ? this._swapTarget(d.id) : null;
        this._swapHint(d.swap);
      }
    }
    /** a box in the same box as the dragged one that it mostly covers (half of the smaller of the two), or null */
    _swapTarget(id) {
      const vg = this.vg, A = vg.nodes.get(id);
      if (!A || A.ghost) return null;
      const sibs = A.parent ? (vg.nodes.get(A.parent) || {}).children || [] : vg.roots;
      let best = null, bestF = 0.5;
      for (const sid of sibs) {
        if (sid === id) continue;
        const B = vg.nodes.get(sid);
        if (!B || B.ghost || B.x == null) continue;
        const ox = Math.min(A.x + A.w, B.x + B.w) - Math.max(A.x, B.x), oy = Math.min(A.y + A.h, B.y + B.h) - Math.max(A.y, B.y);
        if (ox <= 0 || oy <= 0) continue;
        const f = (ox * oy) / Math.min(A.w * A.h, B.w * B.h);
        if (f >= bestF) { bestF = f; best = sid; }
      }
      return best;
    }
    _swapHint(id) {
      if (this._swapEl && this._swapEl._for === id) return;
      if (this._swapEl) { this._swapEl.remove(); this._swapEl = null; }
      const n = id && this.vg.nodes.get(id);
      if (!n) return;
      const pad = 4 / Math.max(this.k, 0.3);
      const r = svg('rect', { class: 'swap-hint', x: f1(n.x - pad), y: f1(n.y - pad), width: f1(n.w + 2 * pad), height: f1(n.h + 2 * pad), rx: 6, fill: 'none', stroke: this.style.theme.select, 'stroke-width': 2 / Math.max(this.k, 0.3), 'stroke-dasharray': (6 / Math.max(this.k, 0.3)) + ' ' + (4 / Math.max(this.k, 0.3)), 'pointer-events': 'none' });
      r._for = id;
      this.gOver.appendChild(r);
      this._swapEl = r;
    }
    /** Two boxes trade places (their top-left corners); A may already have been dragged away from aAt.
     *  Everything inside them moves along, the lines are routed again, and the move is saved like a drag. */
    swapBoxes(aId, bId, aAt, before) {
      const vg = this.vg, A = vg && vg.nodes.get(aId), B = vg && vg.nodes.get(bId);
      if (!A || !B || aId === bId) return false;
      before = before || this._snapshot([aId, bId]);
      if (!before[bId]) Object.assign(before, this._snapshot([bId]));
      const pa = aAt || { x: A.x, y: A.y }, pb = { x: B.x, y: B.y };
      this._moveNodes([aId], pb.x - A.x, pb.y - A.y);
      this._moveNodes([bId], pa.x - pb.x, pa.y - pb.y);
      this._refitAncestors([aId, bId]);
      const sa = this._descendants(aId), sb = this._descendants(bId);
      if (this._direct() || this._bundling()) this._rerouteAround(new Set([...sa, ...sb]), false);
      else { this._rerouteAround(sa, false); this._rerouteAround(sb, false); } // (lines between the two get routed too)
      LYbounds(vg);
      if (this.selected.size) this._reselect();
      this._drawResizeHandle();
      this.emit('nodes:moved', [aId, bId], { before, after: this._snapshot([aId, bId]) });
      return true;
    }
    _up(ev) {
      try { this.svg.releasePointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      if (ev.pointerType === 'touch') {
        this._lastTouchAt = Date.now();
        this._touches.delete(ev.pointerId);
        if (this.pinch) { if (this._touches.size < 2) this.pinch = null; return; }
      }
      const h = this._hold;
      if (h) { clearTimeout(h.timer); this._hold = null; }
      if (this._heldEl) { this._heldEl.classList.remove('mq-hit'); this._heldEl = null; }
      // held still on a box and let go without moving it: its menu
      if (this.drag && this.drag.held && !this.drag.moved && h) { this.drag = null; this._downAt = null; this._menuAt({ clientX: h.x, clientY: h.y, target: h.target }, h.t); return; }
      if (this.rpan) {
        if (ev.button !== 2 && ev.type !== 'pointercancel') return;
        const r = this.rpan;
        this.rpan = null;
        this._downAt = null;
        this.svg.classList.remove('panning');
        if (r.moved) this._noMenu = Date.now(); // swallow the contextmenu that Windows sends after a right-drag
        else if (r.ctx) this._menuAt(r.ctx, r.ctx.t); // the menu event came on press: open it now
        return;
      }
      const down = this._downAt;
      this._downAt = null;
      if (this.pan && this.pan.touch) {
        const pan = this.pan;
        this.pan = null;
        this.svg.classList.remove('panning');
        if (h && h.fired) { this._menuAt({ clientX: h.x, clientY: h.y, target: h.target }, h.t); return; } // held on empty space / a line
        if (pan.moved || !down) return;
        // a tap; two quick taps on the same spot count as a double-click
        const key = down.t && down.t.kind === 'node' ? down.t.id : '', now = Date.now(), lt = this._lastTap;
        clearTimeout(this._tapTimer);
        if (lt && now - lt.time < 350 && lt.key === key && Math.hypot(lt.x - ev.clientX, lt.y - ev.clientY) < 30) {
          this._lastTap = null;
          if (key) this.emit('node:dblclick', key, ev); else if (!down.t) this.emit('bg:dblclick', ev);
          return;
        }
        this._lastTap = { time: now, key, x: ev.clientX, y: ev.clientY };
        // a single tap waits a moment for a second one (the details panel it opens could cover the box)
        const dt = down.t;
        this._tapTimer = setTimeout(() => {
          if (key) this.emit('node:click', key, ev);
          else if (!dt) this.emit('bg:click', ev);
          else if (dt.kind === 'edge') this.emit('edge:click', dt.id, ev);
        }, 260);
        return;
      }
      if (this.pan) {
        this.svg.classList.remove('panning');
        const moved = down && Math.hypot(ev.clientX - down.sx, ev.clientY - down.sy) > 4;
        this.pan = null;
        if (!moved && down && !down.t) this.emit('bg:click', ev);
        else if (!moved && down && down.t && down.t.kind === 'edge') this.emit('edge:click', down.t.id, ev);
        return;
      }
      if (this.mq) {
        const m = this.mq;
        this.mq = null;
        if (m.raf) cancelAnimationFrame(m.raf);
        if (!m.on) { // it was a click
          if (m.t && m.t.kind === 'edge') this.emit('edge:click', m.t.id, ev);
          else if (!m.t) this.emit('bg:click', ev);
          return;
        }
        this.marquee.remove();
        this.svg.classList.remove('selecting');
        this._mqPreview([]);
        this.emit('marquee', m.rect ? this._inBox(m.rect) : [], ev, m.add);
        return;
      }
      if (this.resize) {
        const n = this.vg.nodes.get(this.resize.id);
        this._rerouteAround(new Set([n.id]), false);
        this.emit('node:resized', n.id, { w: n.w, h: n.h });
        this.resize = null;
        return;
      }
      if (this.drag) {
        const d = this.drag;
        this.drag = null;
        this.svg.classList.remove('dragging');
        this._swapHint(null);
        if (d.moved && d.swap && this.vg.nodes.has(d.swap) && d.before && d.before[d.id]) {
          const at = d.before[d.id];
          this.swapBoxes(d.id, d.swap, { x: at.x, y: at.y }, Object.assign({}, d.before));
          return;
        }
        if (d.moved) {
          this._rerouteAround(d.movedSet || new Set(d.ids), false);
          LYbounds(this.vg);
          this.emit('nodes:moved', d.ids, { before: d.before, after: this._snapshot(d.ids) });
          return;
        }
        if (down && down.t) this.emit('node:click', down.t.id, ev);
      }
    }

    /** boxes (not group boxes) whose middle lies inside the rectangle */
    _inBox(r) {
      const ids = [];
      if (!this.vg || !r) return ids;
      for (const n of this.vg.nodes.values()) {
        if ((n.isGroup && n.children.length) || n.ghost || n.x == null) continue;
        const cx = n.x + n.w / 2, cy = n.y + n.h / 2;
        if (cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h) ids.push(n.id);
      }
      return ids;
    }
    _mqPreview(ids) {
      if (this._mqHit) for (const g of this._mqHit) g.classList.remove('mq-hit');
      this._mqHit = [];
      for (const id of ids) { const g = this.els.get(id); if (g) { g.classList.add('mq-hit'); this._mqHit.push(g); } }
    }

    // ------------------------------------------------------------------ hover
    _hover(id, ev) {
      this._unhover();
      this._hoverId = id;
      const vg = this.vg;
      const n = vg.nodes.get(id);
      if (!n) return;
      const ids = new Set([id]);
      const stack = [id];
      while (stack.length) { const x = vg.nodes.get(stack.pop()); for (const c of (x && x.children) || []) { ids.add(c); stack.push(c); } }
      const touched = [];
      const nb = new Set();
      for (const x of ids) for (const e of this.nodeEdges.get(x) || []) {
        const rec = this.edgeEls.get(e.id);
        if (rec) { rec.g.classList.add('hov'); touched.push(rec.g); }
        nb.add(e.from); nb.add(e.to);
      }
      for (const x of nb) { const g = this.els.get(x); if (g) { g.classList.add('hov'); touched.push(g); } }
      for (const x of ids) { const g = this.els.get(x); if (g) { g.classList.add('hov'); touched.push(g); } }
      this._hovTouched = touched;
      if (touched.length > 1) this.svg.classList.add('hov-on');
      this.emit('node:hover', id, ev);
    }
    _unhover() {
      if (this._hovTouched) for (const g of this._hovTouched) g.classList.remove('hov');
      this._hovTouched = null;
      this._hoverId = null;
      this.svg.classList.remove('hov-on');
      this.emit('node:unhover');
    }
    _hoverEdge(id, ev) {
      const e = this.vg.edges.find((x) => x.id === id);
      if (!e) return;
      const rec = this.edgeEls.get(id);
      if (rec) { rec.g.classList.add('ehov'); this._ehov = rec.g; }
      this.emit('edge:hover', e, ev);
    }
    _unhoverEdge() {
      if (this._ehov) this._ehov.classList.remove('ehov');
      this._ehov = null;
      this.hideTip();
      this.emit('edge:unhover');
    }
    showTip(html, ev) {
      this.tip.innerHTML = html;
      this.tip.classList.add('on');
      if (ev) this._placeTip(ev);
    }
    hideTip() { this.tip.classList.remove('on'); }
    _placeTip(ev) {
      const r = this.host.getBoundingClientRect();
      let x = ev.clientX - r.left + 14, y = ev.clientY - r.top + 14;
      const tw = this.tip.offsetWidth, th = this.tip.offsetHeight;
      if (x + tw > r.width - 8) x = ev.clientX - r.left - tw - 14;
      if (y + th > r.height - 8) y = ev.clientY - r.top - th - 14;
      this.tip.style.transform = 'translate(' + Math.max(4, x) + 'px,' + Math.max(4, y) + 'px)';
    }

    // ------------------------------------------------------------------ drag helpers
    _descendants(id, out) {
      out = out || new Set();
      out.add(id);
      const n = this.vg.nodes.get(id);
      for (const c of (n && n.children) || []) this._descendants(c, out);
      return out;
    }
    _moveNodes(ids, dx, dy) {
      const vg = this.vg;
      const all = new Set();
      // never move a node twice when both it and its ancestor are selected
      const top = ids.filter((id) => { for (let p = vg.nodes.get(id) && vg.nodes.get(id).parent; p; p = vg.nodes.get(p).parent) if (ids.includes(p)) return false; return true; });
      for (const id of top) this._descendants(id, all);
      for (const id of all) {
        const n = vg.nodes.get(id);
        if (!n) continue;
        n.x += dx; n.y += dy;
        const g = this.els.get(id);
        if (g) {
          g.setAttribute('transform', 'translate(' + f1(n.x) + ',' + f1(n.y) + ')');
          if (g._bigW) g._bigW.setAttribute('transform', 'translate(' + f1(n.x) + ',' + f1(n.y) + ')');
        }
      }
      // edges fully inside the moved set just translate
      for (const e of vg.edges) {
        if (all.has(e.from) && all.has(e.to) && e.points) {
          for (const p of e.points) { p.x += dx; p.y += dy; }
          this._redrawEdge(e);
        }
      }
      return all;
    }
    _refitAncestors(ids) {
      const vg = this.vg;
      const seen = new Set();
      for (const id of ids) {
        for (let p = vg.nodes.get(id) && vg.nodes.get(id).parent; p; p = vg.nodes.get(p) && vg.nodes.get(p).parent) {
          if (seen.has(p)) continue;
          seen.add(p);
          GF.layout.fitGroup(vg, p);
          const n = vg.nodes.get(p);
          const old = this.els.get(p);
          if (old) { const nu = this._groupEl(n); old.replaceWith(nu); }
        }
      }
      if (seen.size) this._updateGroupTitles();
    }
    _rerenderNode(n) {
      const old = this.els.get(n.id);
      if (!old) return;
      const nu = n.isGroup && n.children.length ? this._groupEl(n) : this._nodeEl(n);
      old.replaceWith(nu);
      if (this.selected.has(n.id)) this._reselect();
    }
    _rerouteAround(movedSet, quick) {
      const vg = this.vg;
      if (this._direct()) { this._redirect(); return; }
      if (!quick && this._bundling() && this._rebundle()) {
        this._drawEdges();
        if (this.highlight) this.setHighlight(this.highlight);
        return;
      }
      const jobs = [];
      for (const e of vg.edges) {
        const a = movedSet.has(e.from), b = movedSet.has(e.to);
        if (!(a || b) || (a && b)) continue;
        const na = vg.nodes.get(e.from), nb = vg.nodes.get(e.to);
        if (!na || !nb) continue;
        jobs.push({ id: e.id, fromId: e.from, toId: e.to, a: na, b: nb, e });
      }
      if (!jobs.length) return;
      const dir = (vg.layoutOpts && vg.layoutOpts.direction) || 'RIGHT';
      if (quick) {
        for (const j of jobs) { j.e.points = GF.router.quick(j.a, j.b, dir); j.e.rerouted = true; this._redrawEdge(j.e); }
        return;
      }
      const obstacles = [];
      for (const n of vg.nodes.values()) if (!(n.isGroup && n.children.length)) obstacles.push({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h });
      const routes = GF.router.route(jobs, obstacles, dir);
      for (const j of jobs) { j.e.points = routes.get(j.id); j.e.rerouted = true; this._redrawEdge(j.e); }
    }
    /** Re-run the cable router after boxes moved; a tight time budget keeps a drop responsive on big diagrams. */
    _rebundle() {
      const vg = this.vg;
      let ok = false;
      try { ok = GF.bundler.route(vg, { direction: (vg.layoutOpts && vg.layoutOpts.direction) || 'RIGHT', budget: { soft: 900, hard: 2200 } }) !== false; } catch (err) { console.warn('[GitFiler] re-routing failed:', err); }
      if (!ok) vg.bundles = null;
      return ok;
    }
    /** Straight / curved lines drawn box edge to box edge (see GF.layout.directRoutes). */
    _direct() { return !!(this.vg && this.vg.directLines); }
    _directRoutes() {
      const vg = this.vg, o = vg.layoutOpts || {};
      GF.layout.directRoutes(vg, o.direction || 'RIGHT', o.edgeRouting === 'SPLINES');
    }
    /** Re-draw the straight lines after boxes moved: only the ones whose ends changed get new paths. */
    _redirect() {
      const vg = this.vg;
      const before = new Map(vg.edges.map((e) => [e.id, e.points]));
      this._directRoutes();
      const same = (p, q) => p && q && p.length === q.length && p.every((a, i) => Math.abs(a.x - q[i].x) < 0.05 && Math.abs(a.y - q[i].y) < 0.05);
      for (const e of vg.edges) if (!same(e.points, before.get(e.id))) this._redrawEdge(e);
    }
    _bundling() {
      const vg = this.vg;
      return !!(vg && vg.layoutOpts && vg.layoutOpts.bundle !== false && (vg.layoutOpts.edgeRouting || 'ORTHOGONAL') === 'ORTHOGONAL' && GF.bundler && GF.bundler.applies(vg));
    }
    _snapshot(ids) {
      const out = {};
      for (const id of ids) {
        for (const x of this._descendants(id)) { const n = this.vg.nodes.get(x); if (n) out[x] = { x: n.x, y: n.y, w: n.w, h: n.h }; }
      }
      return out;
    }
    _drawResizeHandle() {
      if (this._rh) { this._rh.remove(); this._rh = null; }
      if (this.selected.size !== 1 || this.draggable === false) return;
      const id = [...this.selected][0];
      const n = this.vg && this.vg.nodes.get(id);
      if (!n || n.isGroup || n.ghost) return;
      const s = 10 / Math.max(this.k, 0.5);
      const g = svg('g', { class: 'resize', 'data-resize': id, transform: 'translate(' + f1(n.x + n.w) + ',' + f1(n.y + n.h) + ')' });
      g.appendChild(svg('rect', { x: -s * 0.6, y: -s * 0.6, width: s * 1.4, height: s * 1.4, fill: 'transparent' }));
      g.appendChild(svg('path', { d: 'M' + (-s) + ',0 L0,' + (-s) + ' M' + (-s * 0.55) + ',0 L0,' + (-s * 0.55), stroke: this.style.theme.select, 'stroke-width': 1.6, 'stroke-linecap': 'round' }));
      const ti = svg('title'); ti.textContent = 'Drag to resize'; g.appendChild(ti);
      this.gOver.appendChild(g);
      this._rh = g;
    }

    /** Move whole boxes, everything inside them too, by {id: {dx, dy}} (after a fresh layout); the lines follow. */
    shiftBoxes(deltas) {
      const vg = this.vg;
      if (!vg || !deltas) return false;
      const by = new Map(); // node -> the move of the box it is in
      for (const id in deltas) {
        const d = deltas[id];
        if (!d || (Math.abs(d.dx) < 0.5 && Math.abs(d.dy) < 0.5)) continue;
        for (const x of this._descendants(id)) { const n = vg.nodes.get(x); if (n && n.x != null) { n.x += d.dx; n.y += d.dy; by.set(x, d); } }
      }
      if (!by.size) return false;
      // a line inside one moved box moves with it; the ones between boxes are routed again
      const jobs = [];
      for (const e of vg.edges) {
        const a = by.get(e.from), b = by.get(e.to);
        if (!a && !b) continue;
        if (a && a === b) { if (e.points) for (const p of e.points) { p.x += a.dx; p.y += a.dy; } continue; }
        const na = vg.nodes.get(e.from), nb = vg.nodes.get(e.to);
        if (na && nb) jobs.push({ id: e.id, fromId: e.from, toId: e.to, a: na, b: nb, e });
      }
      const dir = (vg.layoutOpts && vg.layoutOpts.direction) || 'RIGHT';
      if (this._direct()) this._directRoutes();
      else {
        let ok = false;
        if (this._bundling()) { try { ok = GF.bundler.route(vg, { direction: dir }) !== false; } catch (err) { console.warn('[GitFiler] re-routing failed:', err); } if (!ok) vg.bundles = null; }
        if (!ok && jobs.length) {
          const obstacles = [];
          for (const n of vg.nodes.values()) if (!(n.isGroup && n.children.length)) obstacles.push({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h });
          const routes = GF.router.route(jobs, obstacles, dir);
          for (const j of jobs) if (routes.has(j.id)) { j.e.points = routes.get(j.id); j.e.rerouted = true; }
        }
      }
      LYbounds(vg);
      return true;
    }

    /** Re-apply stored positions (after a fresh layout). positions: {id: {x, y, w, h}} */
    applyPositions(positions) {
      const vg = this.vg;
      if (!vg || !positions) return false;
      const moved = new Set();
      for (const id in positions) {
        const n = vg.nodes.get(id);
        const p = positions[id];
        if (!n || !p) continue;
        if (n.isGroup && n.children.length) continue; // groups follow their children
        const dx = p.x - n.x, dy = p.y - n.y;
        if (p.w && p.h && (Math.abs(p.w - n.w) > 0.5 || Math.abs(p.h - n.h) > 0.5)) { n.w = p.w; n.h = p.h; n.userW = p.w; n.userH = p.h; moved.add(id); }
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) { n.x = p.x; n.y = p.y; moved.add(id); }
      }
      if (!moved.size) return false;
      // refit every group bottom-up
      const groups = [...vg.nodes.values()].filter((n) => n.isGroup && n.children.length).sort((a, b) => b.depth - a.depth);
      for (const g of groups) {
        const anyMoved = [...this._descendants(g.id)].some((x) => moved.has(x));
        if (anyMoved) GF.layout.fitGroup(vg, g.id);
      }
      if (this._direct()) { this._directRoutes(); LYbounds(vg); return true; }
      if (this._bundling()) {
        let ok = false;
        try { ok = GF.bundler.route(vg, { direction: (vg.layoutOpts && vg.layoutOpts.direction) || 'RIGHT' }) !== false; } catch (err) { console.warn('[GitFiler] re-routing failed:', err); }
        if (ok) { LYbounds(vg); return true; }
        vg.bundles = null;
      }
      // reroute edges touching moved nodes
      const jobs = [];
      for (const e of vg.edges) {
        if (!(moved.has(e.from) || moved.has(e.to))) continue;
        jobs.push({ id: e.id, fromId: e.from, toId: e.to, a: vg.nodes.get(e.from), b: vg.nodes.get(e.to), e });
      }
      const obstacles = [];
      for (const n of vg.nodes.values()) if (!(n.isGroup && n.children.length)) obstacles.push({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h });
      const routes = GF.router.route(jobs.filter((j) => j.a && j.b), obstacles, (vg.layoutOpts && vg.layoutOpts.direction) || 'RIGHT');
      for (const j of jobs) if (routes.has(j.id)) { j.e.points = routes.get(j.id); j.e.rerouted = true; }
      LYbounds(vg);
      return true;
    }
  }

  function LYbounds(vg) { GF.layout.computeBounds(vg); }

  function roundedPath(pts, r, hops, hopR) {
    if (!pts.length) return '';
    let d = 'M' + f1(pts[0].x) + ',' + f1(pts[0].y);
    const n = pts.length;
    // corners: start/end of each segment after rounding
    const cut = new Array(n).fill(0);
    for (let i = 1; i < n - 1; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      const l1 = Math.hypot(b.x - a.x, b.y - a.y), l2 = Math.hypot(c.x - b.x, c.y - b.y);
      cut[i] = Math.max(0, Math.min(r, l1 / 2, l2 / 2));
    }
    for (let i = 0; i < n - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
      const endCut = i + 1 < n - 1 ? cut[i + 1] : 0;
      // hops along horizontal segments
      const hx = hops && hops.get(i);
      if (hx && Math.abs(uy) < 0.01) {
        const startX = a.x + ux * cut[i], endX = b.x - ux * endCut;
        const list = hx.filter((x) => (x - startX) * ux > hopR + 1 && (endX - x) * ux > hopR + 1).sort((p, q) => (p - q) * ux);
        for (const x of list) {
          d += 'L' + f1(x - ux * hopR) + ',' + f1(a.y) + 'A' + hopR + ',' + hopR + ' 0 0 ' + (ux > 0 ? 1 : 0) + ' ' + f1(x + ux * hopR) + ',' + f1(a.y);
        }
      }
      const ex = b.x - ux * endCut, ey = b.y - uy * endCut;
      d += 'L' + f1(ex) + ',' + f1(ey);
      if (endCut > 0.5) {
        const c = pts[i + 2];
        const l2 = Math.hypot(c.x - b.x, c.y - b.y) || 1;
        const vx = (c.x - b.x) / l2, vy = (c.y - b.y) / l2;
        d += 'Q' + f1(b.x) + ',' + f1(b.y) + ' ' + f1(b.x + vx * endCut) + ',' + f1(b.y + vy * endCut);
      }
    }
    return d;
  }
  function smoothPath(pts) { // Catmull-Rom through the points
    if (pts.length < 3) return 'M' + pts.map((p) => f1(p.x) + ',' + f1(p.y)).join('L');
    let d = 'M' + f1(pts[0].x) + ',' + f1(pts[0].y);
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
      const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
      d += 'C' + f1(c1.x) + ',' + f1(c1.y) + ' ' + f1(c2.x) + ',' + f1(c2.y) + ' ' + f1(p2.x) + ',' + f1(p2.y);
    }
    return d;
  }
  Canvas.roundedPath = roundedPath;
  GF.Canvas = Canvas;
})(typeof window !== 'undefined' ? window : globalThis);
