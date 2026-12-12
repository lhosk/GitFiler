/* GitFiler - themes and color assignment.
 * Every color can be overridden by the user (legend swatches, Explorer folder dots, Settings).
 * The categorical sets (folders, line types) were checked for lightness, chroma, contrast and
 * color-blind separation against the surface they sit on; levels use one-hue ramps (they are ordered). */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;

  const T = GF.theme = {};

  T.THEMES = {
    dark: {
      name: 'Graphite', dark: true,
      bg: '#151515', grid: '#242424', panel: '#1b1b1b', panel2: '#232323', border: '#2f2f2f', text: '#e7e5e0', textDim: '#a3a19b', textFaint: '#6f6d68',
      accent: '#4f86d0', select: '#d9a441', node: '#1d1d1d', group: '#151515', edge: '#8a8883', shadow: 'rgba(0,0,0,0.5)',
    },
    dim: {
      name: 'Slate', dark: true,
      bg: '#1e2023', grid: '#2b2e32', panel: '#24272b', panel2: '#2b2f34', border: '#383c42', text: '#e3e5e8', textDim: '#9ea3aa', textFaint: '#6c7178',
      accent: '#5b8fd4', select: '#d9a441', node: '#26292d', group: '#1e2023', edge: '#8b9097', shadow: 'rgba(0,0,0,0.45)',
    },
    light: {
      name: 'Paper', dark: false,
      bg: '#f5f4f1', grid: '#e1dfd9', panel: '#ffffff', panel2: '#f2f1ed', border: '#dcdad4', text: '#1f1e1c', textDim: '#66645e', textFaint: '#9a978f',
      accent: '#2f62b0', select: '#b07a12', node: '#ffffff', group: '#f5f4f1', edge: '#7a776f', shadow: 'rgba(40,35,25,0.12)',
    },
    paper: {
      name: 'Sepia', dark: false,
      bg: '#f8f4ea', grid: '#e8e1d0', panel: '#fffdf8', panel2: '#f3eee2', border: '#ddd3be', text: '#2b2620', textDim: '#6b6052', textFaint: '#9a8f7e',
      accent: '#9c4f26', select: '#a8700a', node: '#fffdf8', group: '#f8f4ea', edge: '#857a69', shadow: 'rgba(60,45,20,0.14)',
    },
  };

  // line kinds: the six solid ones (calls, imports, creates, references, inherits, bindings) are spread around the colour
  // wheel with alternating lightness so every pair stays apart (OKLab distance >= 15.7 in both themes); the rarer
  // derived kinds lean on their dash pattern as well (data file: dash-dot, library: dotted, probable call: dashed)
  T.EDGE_COLORS = {
    dark: { call: '#5bbb52', import: '#609cf1', instantiate: '#f2823b', ref: '#52d0d4', inherit: '#9d60d8', library: '#e9504d', reference: '#f1ca47',
      override: '#9d60d8', inferred: '#8d8b86', binding: '#eb64a7', render: '#5bbb52', implements: '#8d8b86', indirect: '#bdbbb5' },
    light: { call: '#2e9226', import: '#236bcf', instantiate: '#db640e', ref: '#1d97a3', inherit: '#7733b1', library: '#c51d24', reference: '#b49e2c',
      override: '#7733b1', inferred: '#8a877f', binding: '#cd3380', render: '#2e9226', implements: '#8a877f', indirect: '#4a4842' },
  };
  T.EDGE_DASH = { override: '6 3', inferred: '5 4', implements: '2 3', reference: '8 3 2 3', library: '1.5 3', indirect: '3 3' };

  // levels: every level its own hue, so L1 / L2 / L3 tell apart at a glance (neighbouring levels >= 15 apart in OKLab).
  // "Depends on" walks the cool side (blue, violet, magenta ...), "used by" the green side (teal, green, lime ...), so the
  // two directions never share a colour at the same level; index 0 is the selected item (gold, kept clear of both)
  T.LAYER_COLORS = {
    dark: ['#d9a441', '#65a7fa', '#9867e1', '#f070be', '#d9553f', '#81daef', '#5f6cc0', '#fba0ad'],
    light: ['#b07a12', '#276ed2', '#7336b4', '#d44996', '#b3241f', '#3aa1bb', '#3a4198', '#e27a8c'],
  };
  T.IN_LAYER_COLORS = {
    dark: ['#d9a441', '#55d7be', '#51aa3c', '#d8df44', '#2ba9c2', '#318f5a', '#a3eac3', '#1d9999'],
    light: ['#b07a12', '#3eaca1', '#297d0f', '#a2af10', '#037da2', '#036639', '#77c4a3', '#086b6f'],
  };
  T.LIB_COLORS = ['#f2823b', '#609cf1', '#5bbb52', '#9d60d8', '#f1ca47', '#52d0d4', '#eb64a7', '#e9504d'];

  T.KIND_COLORS = {
    function: '#609cf1', method: '#8fbaf5', constructor: '#9d60d8', destructor: '#9d60d8', property: '#8fbaf5', class: '#f2823b', struct: '#f2823b',
    enum: '#f1ca47', interface: '#eb64a7', trait: '#eb64a7', type: '#8a8883', macro: '#8a8883', test: '#5bbb52', module: '#e9504d', toplevel: '#52d0d4', component: '#5bbb52',
  };

  T.PALETTES = {
    // default: the same eight hues as the lines, ordered so the first six folders all stay clearly apart
    clear: { name: 'Clear', dark: ['#609cf1', '#f2823b', '#5bbb52', '#9d60d8', '#52d0d4', '#eb64a7', '#f1ca47', '#e9504d'], light: ['#236bcf', '#db640e', '#2e9226', '#7733b1', '#1d97a3', '#cd3380', '#b49e2c', '#c51d24'] },
    studio: { name: 'Muted', dark: ['#5a8dd6', '#cf7845', '#22a088', '#bf9530', '#c8679a', '#5a9c48', '#8c78d8', '#d05a5a'], light: ['#3270c0', '#c8682e', '#008f75', '#a8840f', '#b24c84', '#3f8a2c', '#6f58c4', '#c0403f'] },
    colorblind: { name: 'Colorblind-safe', fixed: ['#E69F00', '#56B4E9', '#009E73', '#F0E442', '#0072B2', '#D55E00', '#CC79A7', '#999999'] },
    vivid: { name: 'Bright', s: 62, l: 60, ls: 54, l2: 46 },
    pastel: { name: 'Pastel', s: 45, l: 72, ls: 72, l2: 60 },
    earth: { name: 'Earth', s: 36, l: 56, ls: 42, l2: 40, hues: [28, 95, 200, 12, 50, 160, 330, 260, 75, 185] },
    mono: { name: 'Single accent', mono: true },
  };

  T.edgeColors = function (themeName, custom) {
    const base = T.THEMES[themeName] && !T.THEMES[themeName].dark ? T.EDGE_COLORS.light : T.EDGE_COLORS.dark;
    return Object.assign({}, base, custom || {});
  };
  T.layerColors = function (themeName, custom, incoming) {
    const dark = !(T.THEMES[themeName] && !T.THEMES[themeName].dark);
    const base = incoming ? (dark ? T.IN_LAYER_COLORS.dark : T.IN_LAYER_COLORS.light) : (dark ? T.LAYER_COLORS.dark : T.LAYER_COLORS.light);
    const out = base.slice();
    if (custom) for (const k in custom) out[+k] = custom[k];
    return out;
  };

  /** Colors for every folder: top-level folders take the palette in order, subfolders are shades of their parent. */
  T.folderColors = function (model, paletteName, overrides, themeName) {
    const pal = T.PALETTES[paletteName] || T.PALETTES.clear;
    const theme = T.THEMES[themeName] || T.THEMES.dark;
    const out = new Map();
    const dirs = [...model.dirs.values()];
    const tops = dirs.filter((d) => d.depth === 1).sort((a, b) => (a.path < b.path ? -1 : 1));
    const golden = 137.508;
    const lAdj = theme.dark ? 0 : -18;
    const topColor = (i) => {
      const list = pal.fixed || (pal.dark ? (theme.dark ? pal.dark : pal.light) : null);
      if (list) {
        const c = list[i % list.length];
        const round = Math.floor(i / list.length);
        if (!round) return c;
        const h = U.rgbToHsl(c); // past the palette: the same hues again, a step lighter (dark) / darker (light)
        return U.hsl(h.h, h.s, U.clamp(h.l + round * (theme.dark ? 10 : -9), 25, 80));
      }
      if (pal.mono) return theme.accent;
      const hue = pal.hues ? pal.hues[i % pal.hues.length] : (i * golden + 205) % 360;
      return U.hsl(hue, pal.s, pal.l + lAdj);
    };
    tops.forEach((d, i) => out.set(d.path, topColor(i)));
    out.set('', theme.dark ? '#8a8883' : '#77746d');
    // deeper folders: shift lightness / hue slightly per sibling index
    const byDepth = dirs.filter((d) => d.depth > 1).sort((a, b) => a.depth - b.depth || (a.path < b.path ? -1 : 1));
    const sibIdx = new Map();
    for (const d of byDepth) {
      const p = d.parent || '';
      const k = sibIdx.get(p) || 0;
      sibIdx.set(p, k + 1);
      const pc = out.get(p) || topColor(0);
      const hslv = U.rgbToHsl(pc);
      const dh = ((k % 2 ? 1 : -1) * Math.ceil(k / 2) * 12);
      const dl = (d.depth - 1) * (theme.dark ? 5 : -4) * (k % 2 ? 1 : -0.6);
      out.set(d.path, pal.mono ? pc : U.hsl((hslv.h + dh + 360) % 360, Math.max(22, hslv.s - 4), U.clamp(hslv.l + dl, 30, 78)));
    }
    if (overrides) for (const k in overrides) out.set(k, overrides[k]);
    return out;
  };

  /** 0..1 -> one-hue ramp (little use .. heavy use). */
  T.heat = function (t, dark) {
    const stops = dark ? ['#2b4366', '#3b62a0', '#5a8dd6', '#a9c8f2'] : ['#c6d8ef', '#7aa5da', '#3270c0', '#1d4f91'];
    const x = U.clamp(t, 0, 1) * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(x));
    return U.mix(stops[i], stops[i + 1], x - i);
  };

  /** Apply theme colors as CSS variables on the document. */
  T.applyCss = function (themeName, fontSize) {
    const th = T.THEMES[themeName] || T.THEMES.dark;
    const r = document.documentElement;
    r.dataset.theme = th.dark ? 'dark' : 'light';
    r.dataset.themeName = themeName;
    const set = (k, v) => r.style.setProperty(k, v);
    set('--bg', th.bg); set('--grid', th.grid); set('--panel', th.panel); set('--panel2', th.panel2); set('--border', th.border);
    set('--text', th.text); set('--text-dim', th.textDim); set('--text-faint', th.textFaint); set('--accent', th.accent); set('--select', th.select);
    set('--shadow', th.shadow);
    if (fontSize) set('--ui-font', Math.max(11, Math.min(16, fontSize)) + 'px');
  };
})(typeof window !== 'undefined' ? window : globalThis);
