/* GitFiler - small code viewer with syntax highlighting (uses the same tokenizer as the parsers). */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;

  const KW = new Set(('auto break case catch class const constexpr consteval constinit continue default delete do else enum explicit export extern false ' +
    'for friend goto if inline mutable namespace new noexcept nullptr operator private protected public return sizeof static static_assert ' +
    'static_cast dynamic_cast reinterpret_cast const_cast struct switch template this throw true try typedef typename union using virtual void ' +
    'volatile while override final co_await co_return co_yield concept requires decltype alignas alignof ' +
    'False None True and as assert async await class def del elif except finally from global import in is lambda nonlocal not or pass raise ' +
    'with yield match self cls let var function of instanceof typeof extends implements interface package super val fun fn func impl trait ' +
    'pub mod crate use where loop mut ref move dyn go defer chan select type struct map range fallthrough begin end module require unless until ' +
    'elsif then local nil function_handle end endfunction endif endwhile endfor').split(' '));
  const TYPES = new Set(('bool char short int long float double unsigned signed size_t ssize_t int8_t int16_t int32_t int64_t uint8_t uint16_t ' +
    'uint32_t uint64_t wchar_t string str list dict set tuple object number boolean any never unknown void i8 i16 i32 i64 u8 u16 u32 u64 f32 f64 usize isize ' +
    'byte rune float32 float64 complex128 String Vec Option Result Box').split(' '));

  function segments(src, langId, path) {
    const P = GF.parse;
    const lang = P.byId(langId) || null;
    const preset = (lang && lang.tok) || (langId === 'ipynb' ? 'python' : langId) || 'c';
    let tk;
    const jsx = preset === 'js' && (/\.(jsx|tsx|vue|svelte|astro)$/i.test(path || '') || (/\.js$/i.test(path || '') && /<[A-Z][\w.]*[\s/>]|<\/[a-z]+>/.test(src.slice(0, 200000))));
    try { tk = GF.tok.tokenize(src, GF.tok.PRESETS[preset] ? preset : 'c', { jsx }); } catch (e) { return []; }
    const segs = [];
    for (const c of tk.comments) segs.push({ s: c.s, e: c.e, cls: 'c-com' });
    const toks = tk.toks;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      let cls = null;
      if (t.t === 'str') cls = 'c-str';
      else if (t.t === 'num') cls = 'c-num';
      else if (t.t === 'pp') cls = 'c-pp';
      else if (t.t === 'jsx') cls = 'c-tag';
      else if (t.t === 'id') {
        if (KW.has(t.v)) cls = 'c-kw';
        else if (TYPES.has(t.v)) cls = 'c-type';
        else if (toks[i + 1] && toks[i + 1].v === '(') cls = 'c-fn';
        else if (/^[A-Z][a-z0-9]+[A-Z]?\w*$/.test(t.v) || (toks[i + 1] && toks[i + 1].v === '::')) cls = 'c-type';
        else if (toks[i - 1] && (toks[i - 1].v === '.' || toks[i - 1].v === '->')) cls = 'c-prop';
      }
      if (cls) segs.push({ s: t.s, e: t.e, cls });
    }
    segs.sort((a, b) => a.s - b.s || b.e - a.e);
    // drop overlaps (template literal pieces, comments inside strings ...)
    const out = [];
    let end = -1;
    for (const s of segs) { if (s.s >= end) { out.push(s); end = s.e; } }
    return out;
  }

  /**
   * Render source into a container.
   * opts: {lang, from, to (highlighted lines, 1-based), around (lines of context), onLine(line)}
   */
  GF.renderSource = function (host, src, opts) {
    opts = opts || {};
    host.textContent = '';
    if (src == null) { host.appendChild(U.el('div', { class: 'src-empty' }, 'Source not available.')); return; }
    const lines = src.split('\n');
    const from = opts.from || 1, to = opts.to || from;
    const around = opts.around == null ? 400 : opts.around;
    const lo = Math.max(1, Math.min(from - 20, from - Math.floor(around / 4))), hi = Math.min(lines.length, Math.max(to + around, lo + around));
    const startOff = lines.slice(0, lo - 1).reduce((a, l) => a + l.length + 1, 0);
    const chunk = lines.slice(lo - 1, hi).join('\n');
    const segs = src.length > 600000 ? [] : segments(src, opts.lang, opts.path).filter((s) => s.e > startOff && s.s < startOff + chunk.length + 1);
    const table = U.el('div', { class: 'src' });
    let si = 0;
    let off = startOff;
    for (let ln = lo; ln <= hi; ln++) {
      const text = lines[ln - 1];
      const ls = off, le = off + text.length;
      let html = '';
      let pos = ls;
      while (si < segs.length && segs[si].e <= ls) si++;
      let k = si;
      while (k < segs.length && segs[k].s < le) {
        const s = segs[k];
        const a = Math.max(s.s, ls), b = Math.min(s.e, le);
        if (a > pos) html += U.esc(src.slice(pos, a));
        if (b > a) html += '<span class="' + s.cls + '">' + U.esc(src.slice(a, b)) + '</span>';
        pos = Math.max(pos, b);
        if (s.e <= le) k++; else break;
      }
      if (pos < le) html += U.esc(src.slice(pos, le));
      const row = U.el('div', { class: 'src-row' + (ln >= from && ln <= to ? ' hl' : '') + (ln === from ? ' hl-first' : ''), 'data-line': ln });
      row.appendChild(U.el('span', { class: 'src-ln' }, String(ln)));
      row.appendChild(U.el('span', { class: 'src-code', html: html || ' ' }));
      table.appendChild(row);
      off = le + 1;
    }
    if (lo > 1 || hi < lines.length) {
      const more = U.el('button', { class: 'btn small src-more', onclick: () => GF.renderSource(host, src, Object.assign({}, opts, { around: lines.length + 10 })) }, 'Show the whole file (' + U.fmt(lines.length) + ' lines)');
      host.appendChild(more);
    }
    host.appendChild(table);
    if (opts.onLine) table.addEventListener('click', (ev) => { const r = ev.target.closest('.src-row'); if (r) opts.onLine(+r.dataset.line); });
    // scroll highlighted line into view
    requestAnimationFrame(() => {
      const first = table.querySelector('.hl-first');
      if (first && host.scrollHeight > host.clientHeight) host.scrollTop = Math.max(0, first.offsetTop - 40);
    });
  };
})(typeof window !== 'undefined' ? window : globalThis);
