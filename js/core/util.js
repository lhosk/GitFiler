/* GitFiler - core utilities (namespace, helpers, storage, events).
 * Plain classic scripts (no modules) so index.html works straight from file://. */
(function (root) {
  'use strict';
  const GF = root.GF = root.GF || {};
  GF.version = '1.0.0';

  const U = GF.util = {};

  U.clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  U.lerp = (a, b, t) => a + (b - a) * t;
  U.noop = () => {};
  U.isFn = (f) => typeof f === 'function';
  U.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  U.nextFrame = () => new Promise((r) => (root.requestAnimationFrame ? root.requestAnimationFrame(() => r()) : setTimeout(r, 0)));

  let _uid = 0;
  U.uid = (p) => (p || 'u') + (++_uid).toString(36);

  U.debounce = function (fn, ms) {
    let t = null;
    const d = function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
    d.cancel = () => clearTimeout(t);
    d.flush = (...args) => { clearTimeout(t); fn(...args); };
    return d;
  };

  U.throttle = function (fn, ms) {
    let last = 0, t = null, lastArgs = null;
    return function (...args) {
      const now = Date.now();
      lastArgs = args;
      if (now - last >= ms) {
        last = now;
        fn.apply(this, args);
      } else if (!t) {
        t = setTimeout(() => { t = null; last = Date.now(); fn.apply(this, lastArgs); }, ms - (now - last));
      }
    };
  };

  /** Run an async loop that yields to the browser every ~budget ms so the UI stays alive. */
  U.makeYielder = function (budget) {
    budget = budget || 24;
    let start = Date.now();
    return async function maybeYield() {
      if (Date.now() - start > budget) {
        await new Promise((r) => setTimeout(r, 0));
        start = Date.now();
      }
    };
  };

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  U.esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);

  // ---------- paths ----------
  U.basename = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? p : p.slice(i + 1); };
  U.dirname = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
  U.extname = (p) => {
    const b = U.basename(p);
    const i = b.lastIndexOf('.');
    return i <= 0 ? '' : b.slice(i).toLowerCase();
  };
  U.stripExt = (p) => {
    const b = U.basename(p);
    const i = b.lastIndexOf('.');
    return i <= 0 ? p : p.slice(0, p.length - (b.length - i));
  };
  U.normPath = function (p) {
    const parts = [];
    for (const seg of String(p).replace(/\\/g, '/').split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') { if (parts.length && parts[parts.length - 1] !== '..') parts.pop(); else parts.push('..'); continue; }
      parts.push(seg);
    }
    return parts.join('/');
  };
  U.joinPath = (...xs) => U.normPath(xs.filter((x) => x != null && x !== '').join('/'));
  /** Number of leading path segments two paths share. */
  U.commonPrefixLen = function (a, b) {
    const A = a.split('/'), B = b.split('/');
    let n = 0;
    while (n < A.length && n < B.length && A[n] === B[n]) n++;
    return n;
  };

  // ---------- numbers / text ----------
  U.fmt = (n) => (n == null ? '' : Number(n).toLocaleString('en-US'));
  U.plural = (n, one, many) => n + ' ' + (n === 1 ? one : (many || one + 's'));
  U.bytes = function (n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  };
  U.truncate = (s, n) => (s.length > n ? s.slice(0, Math.max(0, n - 1)) + '…' : s);
  U.hash = function (str) { // FNV-1a 32-bit
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(36);
  };
  U.countLines = function (s) {
    let n = 1;
    for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
    return s.length && s.charCodeAt(s.length - 1) === 10 ? n - 1 : n;
  };
  U.isUpperIdent = (s) => /^[A-Z][A-Z0-9_]*$/.test(s) && /[A-Z]/.test(s);
  U.cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

  // ---------- collections ----------
  U.uniq = (arr) => Array.from(new Set(arr));
  U.groupBy = function (arr, keyFn) {
    const m = new Map();
    for (const x of arr) {
      const k = keyFn(x);
      let g = m.get(k);
      if (!g) m.set(k, (g = []));
      g.push(x);
    }
    return m;
  };
  U.sortBy = (arr, keyFn) => arr.slice().sort((a, b) => { const ka = keyFn(a), kb = keyFn(b); return ka < kb ? -1 : ka > kb ? 1 : 0; });
  U.mapGetOr = function (m, k, mk) {
    let v = m.get(k);
    if (v === undefined) { v = mk(); m.set(k, v); }
    return v;
  };

  /** Fuzzy subsequence score (higher is better, -1 = no match). */
  U.fuzzy = function (query, text) {
    if (!query) return 0;
    const q = query.toLowerCase(), t = text.toLowerCase();
    const direct = t.indexOf(q);
    if (direct >= 0) return 1000 - direct * 2 - (t.length - q.length) * 0.5 + (direct === 0 ? 200 : 0);
    let qi = 0, score = 0, streak = 0;
    for (let i = 0; i < t.length && qi < q.length; i++) {
      if (t[i] === q[qi]) { qi++; streak++; score += 10 + streak * 4; } else streak = 0;
    }
    return qi === q.length ? score - t.length * 0.3 : -1;
  };

  // ---------- events ----------
  U.Emitter = class Emitter {
    constructor() { this._h = new Map(); }
    on(ev, fn) { U.mapGetOr(this._h, ev, () => new Set()).add(fn); return () => this.off(ev, fn); }
    off(ev, fn) { const s = this._h.get(ev); if (s) s.delete(fn); }
    emit(ev, ...args) {
      const s = this._h.get(ev);
      if (!s) return;
      for (const fn of Array.from(s)) {
        try { fn(...args); } catch (e) { console.error('[GitFiler] handler for', ev, 'failed:', e); }
      }
    }
  };

  // ---------- localStorage (JSON) ----------
  const PREFIX = 'gitfiler:';
  U.store = {
    get(key, def) {
      try {
        const raw = root.localStorage && root.localStorage.getItem(PREFIX + key);
        return raw == null ? def : JSON.parse(raw);
      } catch (e) { return def; }
    },
    set(key, val) {
      try { root.localStorage && root.localStorage.setItem(PREFIX + key, JSON.stringify(val)); return true; } catch (e) { return false; }
    },
    remove(key) { try { root.localStorage && root.localStorage.removeItem(PREFIX + key); } catch (e) { /* ignore */ } },
    keys() {
      const out = [];
      try {
        for (let i = 0; i < root.localStorage.length; i++) {
          const k = root.localStorage.key(i);
          if (k && k.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
        }
      } catch (e) { /* ignore */ }
      return out;
    },
  };

  // ---------- IndexedDB key/value cache (file contents by blob sha) ----------
  U.idb = (function () {
    let dbp = null;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise((resolve) => {
        try {
          if (!root.indexedDB) return resolve(null);
          const req = root.indexedDB.open('gitfiler-cache', 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
            if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
        } catch (e) { resolve(null); }
      });
      return dbp;
    }
    function tx(store, mode, fn) {
      return open().then((db) => new Promise((resolve) => {
        if (!db) return resolve(undefined);
        try {
          const t = db.transaction(store, mode);
          const st = t.objectStore(store);
          const out = fn(st);
          t.oncomplete = () => resolve(out && out.result !== undefined ? out.result : out);
          t.onerror = () => resolve(undefined);
          t.onabort = () => resolve(undefined);
        } catch (e) { resolve(undefined); }
      }));
    }
    return {
      get: (store, key) => tx(store, 'readonly', (st) => st.get(key)),
      put: (store, key, val) => tx(store, 'readwrite', (st) => { st.put(val, key); return true; }),
      getMany(store, keys) {
        return open().then((db) => new Promise((resolve) => {
          const out = new Map();
          if (!db || !keys.length) return resolve(out);
          try {
            const t = db.transaction(store, 'readonly');
            const st = t.objectStore(store);
            for (const k of keys) {
              const r = st.get(k);
              r.onsuccess = () => { if (r.result !== undefined) out.set(k, r.result); };
            }
            t.oncomplete = () => resolve(out);
            t.onerror = () => resolve(out);
          } catch (e) { resolve(out); }
        }));
      },
      putMany(store, entries) {
        return open().then((db) => new Promise((resolve) => {
          if (!db || !entries.length) return resolve(false);
          try {
            const t = db.transaction(store, 'readwrite');
            const st = t.objectStore(store);
            for (const [k, v] of entries) st.put(v, k);
            t.oncomplete = () => resolve(true);
            t.onerror = () => resolve(false);
          } catch (e) { resolve(false); }
        }));
      },
      clear(store) { return tx(store, 'readwrite', (st) => { st.clear(); return true; }); },
    };
  })();

  // ---------- colors ----------
  U.hexToRgb = function (hex) {
    let h = String(hex || '').replace('#', '').trim();
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h.slice(0, 6), 16);
    if (isNaN(n)) return { r: 128, g: 128, b: 128 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  };
  U.rgbToHex = (r, g, b) => '#' + [r, g, b].map((v) => U.clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  U.hsl = function (h, s, l) { // h 0..360, s/l 0..100 -> hex
    h = ((h % 360) + 360) % 360; s = U.clamp(s, 0, 100) / 100; l = U.clamp(l, 0, 100) / 100;
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return U.rgbToHex(f(0) * 255, f(8) * 255, f(4) * 255);
  };
  U.rgbToHsl = function (hex) {
    const { r, g, b } = U.hexToRgb(hex);
    const R = r / 255, G = g / 255, B = b / 255;
    const max = Math.max(R, G, B), min = Math.min(R, G, B);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === R) h = (G - B) / d + (G < B ? 6 : 0);
      else if (max === G) h = (B - R) / d + 2;
      else h = (R - G) / d + 4;
      h *= 60;
    }
    return { h, s: s * 100, l: l * 100 };
  };
  U.mix = function (a, b, t) {
    const A = U.hexToRgb(a), B = U.hexToRgb(b);
    return U.rgbToHex(U.lerp(A.r, B.r, t), U.lerp(A.g, B.g, t), U.lerp(A.b, B.b, t));
  };
  U.alpha = function (hex, a) {
    const { r, g, b } = U.hexToRgb(hex);
    return `rgba(${r},${g},${b},${a})`;
  };
  U.luminance = function (hex) {
    const { r, g, b } = U.hexToRgb(hex);
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  U.readableOn = (bg) => (U.luminance(bg) > 0.42 ? '#0d1117' : '#ffffff');

  // ---------- DOM helpers (browser only) ----------
  U.el = function (tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') e.className = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
        else if (k === 'html') e.innerHTML = v;
        else if (k === 'text') e.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
        else if (k === 'dataset') Object.assign(e.dataset, v);
        else e.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      e.appendChild(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
    }
    return e;
  };
  U.svg = function (tag, attrs) {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]);
    return e;
  };
  U.$ = (sel, rootEl) => (rootEl || document).querySelector(sel);
  U.$$ = (sel, rootEl) => Array.from((rootEl || document).querySelectorAll(sel));

  U.download = function (filename, data, mime) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime || 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  U.copyText = async function (text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { /* ignore */ }
      ta.remove();
      return ok;
    }
  };

  /** Text width measurement with a shared canvas, cached per font. */
  U.measure = (function () {
    let ctx = null;
    const cache = new Map();
    return function (text, font) {
      const key = font + '\u0000' + text;
      let w = cache.get(key);
      if (w !== undefined) return w;
      if (!ctx) {
        try { ctx = document.createElement('canvas').getContext('2d'); } catch (e) { ctx = null; }
      }
      if (ctx) { ctx.font = font; w = ctx.measureText(text).width; } else { const m = /(\d+(?:\.\d+)?)px/.exec(font); w = text.length * (m ? +m[1] : 12) * 0.58; }
      if (cache.size > 20000) cache.clear();
      cache.set(key, w);
      return w;
    };
  })();
})(typeof window !== 'undefined' ? window : globalThis);
