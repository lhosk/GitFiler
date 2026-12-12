/* GitFiler - minimap: the whole diagram in a corner, click or drag to move around. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;

  class Minimap {
    constructor(host, canvas) {
      this.host = host;
      this.canvas = canvas;
      this.cv = U.el('canvas', { class: 'mm-canvas' });
      host.appendChild(this.cv);
      this.ctx = this.cv.getContext('2d');
      this._raf = 0;
      canvas.on('view', () => this.schedule());
      canvas.on('rendered', () => this.schedule());
      const go = (ev) => {
        const r = this.cv.getBoundingClientRect();
        const x = (ev.clientX - r.left - this.ox) / this.s + this.bx, y = (ev.clientY - r.top - this.oy) / this.s + this.by;
        const cr = this.canvas.svg.getBoundingClientRect();
        this.canvas.setView(this.canvas.k, cr.width / 2 - x * this.canvas.k, cr.height / 2 - y * this.canvas.k);
      };
      let down = false;
      this.cv.addEventListener('pointerdown', (ev) => { down = true; this.cv.setPointerCapture(ev.pointerId); go(ev); });
      this.cv.addEventListener('pointermove', (ev) => { if (down) go(ev); });
      this.cv.addEventListener('pointerup', () => { down = false; });
      this.cv.addEventListener('wheel', (ev) => { ev.preventDefault(); this.canvas.zoomAt(Math.exp(-ev.deltaY * 0.0016)); }, { passive: false });
    }
    schedule() {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => { this._raf = 0; this.draw(); });
    }
    draw() {
      const vg = this.canvas.vg, st = this.canvas.style;
      const W = this.host.clientWidth, H = this.host.clientHeight;
      if (!W || !H) return;
      const dpr = root.devicePixelRatio || 1;
      if (this.cv.width !== W * dpr || this.cv.height !== H * dpr) { this.cv.width = W * dpr; this.cv.height = H * dpr; this.cv.style.width = W + 'px'; this.cv.style.height = H + 'px'; }
      const c = this.ctx;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, W, H);
      if (!vg || !vg.bounds || !vg.bounds.w || !st) { this.host.classList.add('mm-idle'); return; }
      const b = vg.bounds;
      const pad = 6;
      this.s = Math.min((W - pad * 2) / b.w, (H - pad * 2) / b.h);
      this.bx = b.x; this.by = b.y;
      this.ox = (W - b.w * this.s) / 2; this.oy = (H - b.h * this.s) / 2;
      const tx = (x) => this.ox + (x - b.x) * this.s, ty = (y) => this.oy + (y - b.y) * this.s;
      const nodes = [...vg.nodes.values()].sort((a, b2) => (a.depth || 0) - (b2.depth || 0));
      for (const n of nodes) {
        if (n.x == null) continue;
        const col = st.nodeColor(n);
        if (n.isGroup && n.children.length) {
          c.fillStyle = U.alpha(col, 0.08); c.strokeStyle = U.alpha(col, 0.5); c.lineWidth = 1;
          c.fillRect(tx(n.x), ty(n.y), n.w * this.s, n.h * this.s);
          c.strokeRect(tx(n.x), ty(n.y), n.w * this.s, n.h * this.s);
        } else {
          c.fillStyle = col;
          c.fillRect(tx(n.x), ty(n.y), Math.max(1.5, n.w * this.s), Math.max(1.5, n.h * this.s));
        }
      }
      // viewport
      const v = this.canvas.viewRect();
      // nothing to navigate when the whole diagram is on screen: step out of the way
      this.host.classList.toggle('mm-idle', v.x <= b.x + 2 && v.y <= b.y + 2 && v.x + v.w >= b.x + b.w - 2 && v.y + v.h >= b.y + b.h - 2);
      c.strokeStyle = st.theme.select; c.lineWidth = 1.5;
      c.fillStyle = U.alpha(st.theme.select, 0.08);
      c.fillRect(tx(v.x), ty(v.y), v.w * this.s, v.h * this.s);
      c.strokeRect(tx(v.x), ty(v.y), v.w * this.s, v.h * this.s);
    }
  }
  GF.Minimap = Minimap;
})(typeof window !== 'undefined' ? window : globalThis);
