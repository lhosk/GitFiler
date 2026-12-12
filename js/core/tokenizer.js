/* GitFiler - a configurable multi-language tokenizer.
 * Produces a flat token list: {t: type, v: value, s: start, e: end, l: line}
 *   t = 'id' | 'num' | 'str' | 'op' | 'pp' (preprocessor line) | 'jsx' (JSX element name) | 'nl' (newline, opt-in)
 * Comments are dropped from the token stream but collected in `comments` (for doc extraction).
 * Handles: block/line comments (nested where needed), raw strings (C++ R"d(..)d", Rust r#"..."#, Go `..`),
 * triple-quoted strings, string prefixes, interpolation (JS ${}, Python f"{}", C# $"{}", Ruby #{}, Swift \()),
 * JS regex literals, JSX, heredocs, the C preprocessor and MATLAB/Julia transpose quotes. */
(function (root) {
  'use strict';
  const GF = root.GF;

  const ID_START = new Uint8Array(128), ID_PART = new Uint8Array(128), DIGIT = new Uint8Array(128);
  for (let c = 0; c < 128; c++) {
    const ch = String.fromCharCode(c);
    if (/[A-Za-z_]/.test(ch)) { ID_START[c] = 1; ID_PART[c] = 1; }
    if (/[0-9]/.test(ch)) { ID_PART[c] = 1; DIGIT[c] = 1; }
  }

  const BASE_OPS2 = ['::', '->', '=>', '==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '?.', '??', '**'];
  const BASE_OPS3 = ['...', '===', '!==', '**=', '??=', '<=>'];

  /** Language token presets. */
  const PRESETS = {
    c: { lc: ['//'], bc: [['/*', '*/']], q: '"\'', chars: true, pp: true, prefixes: /^(L|u8|u|U|R|LR|u8R|uR|UR)$/, digitSep: "'" },
    java: { lc: ['//'], bc: [['/*', '*/']], q: '"\'', chars: true, triple: true },
    csharp: { lc: ['//'], bc: [['/*', '*/']], q: '"\'', chars: true, pp: true, csharp: true, triple: true, interpWrap: true },
    js: { lc: ['//'], bc: [['/*', '*/']], q: '"\'`', template: true, regex: true, dollarIds: true },
    go: { lc: ['//'], bc: [['/*', '*/']], q: '"\'`', chars: true, rawBacktick: true },
    rust: { lc: ['//'], bc: [['/*', '*/']], nested: true, q: '"\'', chars: true, rust: true, prefixes: /^(b|r|br|rb|c|cr)$/ },
    swift: { lc: ['//'], bc: [['/*', '*/']], nested: true, q: '"', triple: true, interp: 'swift', backtickIds: true, interpWrap: true },
    kotlin: { lc: ['//'], bc: [['/*', '*/']], nested: true, q: '"\'', chars: true, triple: true, interp: 'dollar', backtickIds: true, interpWrap: true },
    scala: { lc: ['//'], bc: [['/*', '*/']], nested: true, q: '"\'', chars: true, triple: true, interp: 'dollar', prefixes: /^(s|f|raw|q|sql|json)$/, backtickIds: true, interpWrap: true },
    dart: { lc: ['//'], bc: [['/*', '*/']], nested: true, q: '"\'', triple: true, interp: 'dollar', interpSingle: true, prefixes: /^r$/, interpWrap: true },
    groovy: { lc: ['//'], bc: [['/*', '*/']], q: '"\'', triple: true, interp: 'dollar', interpWrap: true },
    python: { lc: ['#'], bc: [], q: '"\'', triple: true, pyPrefixes: true, nl: true, ops2x: ['//', ':=', '->', '**'] },
    ruby: { lc: ['#'], bc: [], q: '"\'`', ruby: true, interp: 'hash', regex: true, nl: true, heredoc: true },
    php: { lc: ['//', '#'], bc: [['/*', '*/']], q: '"\'`', php: true, dollarIds: true, heredoc: true },
    lua: { lc: ['--'], bc: [], q: '"\'', lua: true, nl: true, ops2x: ['..', '~=', '::'] },
    r: { lc: ['#'], bc: [], q: '"\'`', nl: true, ops2x: ['<-', '->', '|>', '%%'], rRaw: true },
    julia: { lc: ['#'], bc: [['#=', '=#']], nested: true, q: '"`', triple: true, transposeQuote: true, interp: 'julia', nl: true },
    matlab: { lc: ['%'], bc: [], q: '"', matlab: true, transposeQuote: true, nl: true, ops2x: ['.*', './', '.^', ".'", '~='] },
    shell: { lc: ['#'], bc: [], q: '"\'`', shell: true, heredoc: true, nl: true },
    perl: { lc: ['#'], bc: [], q: '"\'`', perl: true, nl: true },
  };

  function compile(L) {
    if (L._compiled) return L;
    const ops2 = new Set(BASE_OPS2.concat(L.ops2x || []));
    if (L.python) ops2.delete('??');
    return Object.assign({}, L, {
      _compiled: true,
      ops2,
      ops3: new Set(BASE_OPS3.concat(L.ops3x || [])),
      quoteSet: new Set((L.q || '').split('')),
    });
  }
  for (const k in PRESETS) PRESETS[k] = compile(PRESETS[k]);
  PRESETS.cpp = PRESETS.c;
  PRESETS.objc = PRESETS.c;
  PRESETS.ts = PRESETS.js;

  const RB_VALUE_WORDS = new Set(['end', 'self', 'nil', 'true', 'false', 'super', '__FILE__', '__LINE__', '__dir__']);
  const REGEX_KEYWORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await', 'when', 'if', 'unless', 'and', 'or', 'not', 'puts', 'split', 'match', 'gsub', 'sub', 'scan', 'elsif', 'while', 'until']);
  const JSX_PREV_KEYWORDS = new Set(['return', 'yield', 'await', 'default', 'case', 'else', 'in', 'of', 'typeof', 'void']);
  const JSX_PREV_OPS = new Set(['(', '[', '{', ',', '=', ':', '?', '&&', '||', '??', '=>', '!', ';', '}']);

  /**
   * @param {string} src
   * @param {object|string} lang preset name or config object. extra: {jsx: bool}
   */
  function tokenize(src, lang, extra) {
    const L = typeof lang === 'string' ? (PRESETS[lang] || PRESETS.c) : compile(lang || {});
    const jsx = !!(extra && extra.jsx);
    const n = src.length;
    const toks = [];
    const comments = [];
    const lineStarts = [0];
    let line = 1;
    let i = 0;
    let lineHasCode = false; // any token emitted since the last newline (preprocessor detection)
    const pendingHeredocs = [];

    function nl(at) { line++; lineStarts.push(at + 1); lineHasCode = false; }
    function add(t, v, s, e, l) { const tk = { t, v, s, e, l: l || line }; toks.push(tk); lineHasCode = true; return tk; }
    function last() { return toks.length ? toks[toks.length - 1] : null; }
    function addComment(s, e, l0) { comments.push({ s, e, l: l0, el: line }); }
    function countNl(a, b) { for (let y = a; y < b; y++) if (src.charCodeAt(y) === 10) nl(y); }
    function toEol(k) { while (k < n && src.charCodeAt(k) !== 10) k++; return k; }

    function prevCharIsWordBoundary(k) {
      if (k === 0) return true;
      const c = src.charCodeAt(k - 1);
      return c === 32 || c === 9 || c === 10 || c === 13 || c === 59 || c === 40 || c === 124 || c === 38 || c === 96;
    }

    /** Scan a quoted string body starting after the opening quote; returns the index after the closing quote.
     * opts: {esc, doubled (quote doubled = escape), multiline, interp: mode|null} */
    function scanStr(k, q, opts) {
      const ql = q.length;
      while (k < n) {
        const c = src.charCodeAt(k);
        if (c === 10) {
          if (!opts.multiline && ql === 1) return k; // unterminated: stop at end of line
          nl(k); k++; continue;
        }
        if (opts.esc && c === 92) {
          if (opts.interp === 'swift' && src.charCodeAt(k + 1) === 40) { k = runInterp(k + 2, ')'); continue; }
          if (src.charCodeAt(k + 1) === 10) nl(k + 1);
          k += 2; continue;
        }
        if (src.startsWith(q, k)) {
          if (opts.doubled && src.startsWith(q, k + ql)) { k += ql * 2; continue; }
          return k + ql;
        }
        const m = opts.interp;
        if (m) {
          if ((m === 'dollar' || m === 'julia') && c === 36) {
            const c2 = src.charCodeAt(k + 1);
            if (c2 === 123) { k = runInterp(k + 2, '}'); continue; }
            if (m === 'julia' && c2 === 40) { k = runInterp(k + 2, ')'); continue; }
          } else if (m === 'brace' && c === 123) {
            if (src.charCodeAt(k + 1) === 123) { k += 2; continue; }
            k = runInterp(k + 1, '}'); continue;
          } else if (m === 'hash' && c === 35 && src.charCodeAt(k + 1) === 123) {
            k = runInterp(k + 2, '}'); continue;
          }
        }
        k++;
      }
      return k;
    }

    /** Tokenize the code inside an interpolation up to its closer; returns the index after the closer. */
    function runInterp(k, closer) {
      const saveI = i;
      i = k;
      const s0 = toks.length;
      run(closer);
      const end = i;
      i = saveI;
      // interpWrap: wrap each interpolation in ( .. ) so `{a.b} {c(d)}` cannot read as `b c(d)` (a declaration)
      if (L.interpWrap && toks.length > s0) {
        const a = toks[s0], b = toks[toks.length - 1];
        toks.splice(s0, 0, { t: 'op', v: '(', s: a.s, e: a.s, l: a.l });
        toks.push({ t: 'op', v: ')', s: b.e, e: b.e, l: b.l });
      }
      return end;
    }

    /** A string token whose value is filled in after scanning (so interpolated tokens follow it). */
    function stringToken(s, l0, scanFrom, quote, opts, valueStartOff, valueEndOff) {
      const tk = add('str', '', s, s, l0);
      const end = scanStr(scanFrom, quote, opts);
      i = end;
      tk.v = src.slice(scanFrom + (valueStartOff || 0), Math.max(scanFrom, end - (valueEndOff == null ? quote.length : valueEndOff)));
      tk.e = end;
      return true;
    }

    /** Try to scan a string whose quote char is at k (any prefix starts at s). Returns true if consumed. */
    function tryString(s, k, prefix) {
      const ch = src[k];
      const l0 = line;
      const pfx = prefix || '';
      // C++ raw string R"delim( ... )delim"
      if (L.pp && L.prefixes && /R$/.test(pfx) && ch === '"') {
        const open = src.indexOf('(', k + 1);
        if (open > k && open - k <= 17) {
          const delim = src.slice(k + 1, open);
          const close = ')' + delim + '"';
          const end = src.indexOf(close, open + 1);
          const stop = end < 0 ? n : end + close.length;
          countNl(k, stop);
          i = stop;
          add('str', src.slice(open + 1, end < 0 ? n : end), s, stop, l0);
          return true;
        }
      }
      // Rust raw strings r"..." r#"..."#
      if (L.rust && /r/.test(pfx) && (ch === '"' || ch === '#')) {
        let h = 0, x = k;
        while (src[x] === '#') { h++; x++; }
        if (src[x] !== '"') return false;
        const close = '"' + '#'.repeat(h);
        const end = src.indexOf(close, x + 1);
        const stop = end < 0 ? n : end + close.length;
        countNl(x, stop);
        i = stop;
        add('str', src.slice(x + 1, end < 0 ? n : end), s, stop, l0);
        return true;
      }
      // MATLAB / Julia: a quote right after a value is the transpose operator
      if (ch === "'" && L.transposeQuote) {
        const pc = k > 0 ? src.charCodeAt(k - 1) : 0;
        const isTranspose = pc && (pc < 128 ? (ID_PART[pc] === 1 || pc === 41 || pc === 93 || pc === 125 || pc === 39 || pc === 46) : pc > 160);
        if (isTranspose) return false;
        if (L.matlab) return stringToken(s, l0, k + 1, "'", { esc: false, doubled: true, multiline: false });
        let x = k + 1; // Julia char literal
        x += src.charCodeAt(x) === 92 ? 2 : 1;
        while (x < n && x < k + 12 && src[x] !== "'" && src.charCodeAt(x) !== 10) x++;
        if (src[x] === "'") { i = x + 1; add('str', src.slice(k + 1, x), s, i, l0); return true; }
        return false;
      }
      if (!L.quoteSet.has(ch)) return false;
      // Go raw backtick strings
      if (ch === '`' && L.rawBacktick) {
        const end = src.indexOf('`', k + 1);
        const stop = end < 0 ? n : end + 1;
        countNl(k, stop);
        i = stop;
        add('str', src.slice(k + 1, Math.max(k + 1, stop - 1)), s, stop, l0);
        return true;
      }
      // JS template literal
      if (ch === '`' && L.template) {
        const tk = add('str', '', s, s, l0);
        let x = k + 1, parts = '', partStart = x;
        while (x < n) {
          const c = src.charCodeAt(x);
          if (c === 92) { if (src.charCodeAt(x + 1) === 10) nl(x + 1); x += 2; continue; }
          if (c === 10) { nl(x); x++; continue; }
          if (c === 96) break;
          if (c === 36 && src.charCodeAt(x + 1) === 123) {
            parts += src.slice(partStart, x) + '${}';
            x = runInterp(x + 2, '}');
            partStart = x;
            continue;
          }
          x++;
        }
        parts += src.slice(partStart, Math.min(x, n));
        i = Math.min(x + 1, n);
        tk.v = parts; tk.e = i;
        return true;
      }
      // triple quotes
      if (L.triple && src.startsWith(ch + ch + ch, k)) {
        let interp = null;
        if (L.pyPrefixes) interp = /f/i.test(pfx) ? 'brace' : null;
        else if (L.csharp) interp = pfx.indexOf('$') >= 0 ? 'brace' : null;
        else if (!/r/.test(pfx)) interp = L.interp || null;
        return stringToken(s, l0, k + 3, ch + ch + ch, { esc: true, multiline: true, interp }, 0, 3);
      }
      // C# verbatim @"..." (and $@"...")
      if (L.csharp && pfx.indexOf('@') >= 0 && ch === '"') {
        return stringToken(s, l0, k + 1, '"', { esc: false, doubled: true, multiline: true, interp: pfx.indexOf('$') >= 0 ? 'brace' : null });
      }
      // char literals (C-like) and Rust lifetimes
      if (ch === "'" && L.chars) {
        const c1 = src.charCodeAt(k + 1);
        if (c1 === 92) { // escape: skip the backslash and the escaped char, then find the closing quote
          let x = k + 3;
          while (x < n && x < k + 14 && src[x] !== "'" && src.charCodeAt(x) !== 10) x++;
          if (src[x] === "'") { i = x + 1; add('str', src.slice(k + 1, x), s, i, l0); return true; }
          return false;
        }
        if (src[k + 2] === "'" && c1 !== 10) { i = k + 3; add('str', src[k + 1], s, i, l0); return true; }
        if (c1 >= 0xd800 && c1 <= 0xdbff && src[k + 3] === "'") { i = k + 4; add('str', src.slice(k + 1, k + 3), s, i, l0); return true; }
        return false; // a Rust lifetime ('a) or a stray quote: emitted as an operator
      }
      // Python strings (with r/b/u/f prefixes)
      if (L.pyPrefixes) {
        return stringToken(s, l0, k + 1, ch, { esc: true, multiline: false, interp: /f/i.test(pfx) ? 'brace' : null });
      }
      // shell single quotes: no escapes at all
      if (L.shell && ch === "'") {
        const end = src.indexOf("'", k + 1);
        const stop = end < 0 ? n : end + 1;
        countNl(k, stop);
        i = stop;
        add('str', src.slice(k + 1, Math.max(k + 1, stop - 1)), s, stop, l0);
        return true;
      }
      // generic quoted string
      let interp = null;
      if (L.csharp) interp = pfx.indexOf('$') >= 0 ? 'brace' : null;
      else if (L.interp && (ch !== "'" || L.interpSingle) && pfx !== 'r') interp = L.interp;
      const multiline = !!(L.shell || L.ruby || L.php || L.rust || L.rRaw || L.julia || L.lua || L.perl || ch === '`');
      return stringToken(s, l0, k + 1, ch, { esc: true, multiline, interp });
    }

    function regexAllowed() {
      const p = last();
      if (!p) return true;
      if (p.t === 'op') return !(p.v === ')' || p.v === ']' || p.v === '}' || p.v === '++' || p.v === '--');
      if (p.t === 'id') {
        if (REGEX_KEYWORDS.has(p.v)) return true;
        // Ruby reads "foo /re/" (space before the slash, none after) as a call with a regex argument:
        // cucumber's  Given /^a step$/ do,  assert_match /x/, s  …
        if (L.ruby && p.e < i && !RB_VALUE_WORDS.has(p.v) && !/[\s=]/.test(src[i + 1] || ' ')) return true;
        return false;
      }
      if (p.t === 'nl') return !!L.ruby;
      return false;
    }

    function scanRegex(k) { // k at '/', returns end index or -1
      let x = k + 1, inClass = false;
      while (x < n) {
        const c = src.charCodeAt(x);
        if (c === 10) return -1;
        if (c === 92) { x += 2; continue; }
        if (c === 91) inClass = true;
        else if (c === 93) inClass = false;
        else if (c === 47 && !inClass) { x++; while (x < n && ID_PART[src.charCodeAt(x)] === 1) x++; return x; }
        x++;
      }
      return -1;
    }

    function jsxAllowed() {
      const p = last();
      if (!p) return true;
      if (p.t === 'op') return JSX_PREV_OPS.has(p.v);
      if (p.t === 'id') return JSX_PREV_KEYWORDS.has(p.v);
      return false;
    }

    function skipWs(k) {
      while (k < n) {
        const c = src.charCodeAt(k);
        if (c === 10) { nl(k); k++; continue; }
        if (c === 32 || c === 9 || c === 13) { k++; continue; }
        break;
      }
      return k;
    }

    // ---- JSX: returns true if an element was consumed ----
    function tryJsx() {
      const save = { i, line, tl: toks.length, ls: lineStarts.length, cl: comments.length, lhc: lineHasCode };
      let ok = false;
      try { ok = jsxElement(); } catch (e) { ok = false; }
      if (!ok) {
        i = save.i; line = save.line; toks.length = save.tl; lineStarts.length = save.ls; comments.length = save.cl; lineHasCode = save.lhc;
      }
      return ok;
    }
    /** JSX expression container {…} at k: its braces stay in the token stream (parsers see `{handler}` as a value) */
    function jsxExpr(k) {
      add('op', '{', k, k + 1);
      i = k + 1;
      run('}');
      add('op', '}', i - 1, i);
      return i;
    }
    function jsxElement() {
      let k = i + 1;
      if (src[k] === '>') { i = k + 1; return jsxChildren(); } // <> fragment
      const m = /^[A-Za-z_$][\w$.:-]*/.exec(src.slice(k, k + 120));
      if (!m) return false;
      const name = m[0];
      const after = src.slice(k + name.length, k + name.length + 12);
      if (/^\s*(,|extends\b|\(|=[^{"'<])/.test(after)) return false; // TS generic arrows, comparisons
      add('jsx', name, i, k + name.length);
      k += name.length;
      for (let guard = 0; guard < 500; guard++) {
        k = skipWs(k);
        if (k >= n) return false;
        if (src.startsWith('/>', k)) { i = k + 2; return true; }
        if (src[k] === '>') { i = k + 1; return jsxChildren(); }
        if (src[k] === '{') { k = jsxExpr(k); continue; }
        const am = /^[\w$:.-]+/.exec(src.slice(k, k + 80));
        if (!am) return false;
        k += am[0].length;
        k = skipWs(k);
        if (src[k] === '=') {
          k = skipWs(k + 1);
          const c = src[k];
          if (c === '"' || c === "'") {
            const end = src.indexOf(c, k + 1);
            if (end < 0) return false;
            countNl(k, end);
            add('str', src.slice(k + 1, end), k, end + 1);
            k = end + 1;
          } else if (c === '{') {
            k = jsxExpr(k);
          } else if (c === '<') {
            i = k; if (!jsxElement()) return false; k = i;
          } else return false;
        }
      }
      return false;
    }
    function jsxChildren() {
      while (i < n) {
        const c = src.charCodeAt(i);
        if (c === 123) { jsxExpr(i); continue; }
        if (c === 60) {
          if (src[i + 1] === '/') {
            const end = src.indexOf('>', i);
            i = end < 0 ? n : end + 1;
            return true;
          }
          if (!tryJsx()) i++;
          continue;
        }
        if (c === 10) nl(i);
        i++;
      }
      return true;
    }

    function readHeredocBodies(k) { // called right after a newline; k = start of the next line
      while (pendingHeredocs.length) {
        const h = pendingHeredocs.shift();
        const l0 = line;
        let x = k;
        while (x < n) {
          const eol = toEol(x);
          const text = src.slice(x, eol);
          const t = h.squiggly ? text.trim() : text.replace(/\s+$/, '');
          if (t === h.tag || (L.php && new RegExp('^\\s*' + h.tag + '\\b').test(text))) {
            add('str', src.slice(k, x), k, eol, l0);
            x = eol;
            break;
          }
          if (eol >= n) { x = n; break; }
          nl(eol);
          x = eol + 1;
        }
        k = x;
      }
      return k;
    }

    /** Main loop. With a closer it stops after the matching unbalanced closer (interpolation). */
    function run(closer) {
      let depth = 0;
      const opener = closer === '}' ? '{' : closer === ')' ? '(' : null;
      while (i < n) {
        const c = src.charCodeAt(i);
        if (c === 10) {
          if (L.nl) add('nl', '\n', i, i + 1);
          nl(i);
          i++;
          if (pendingHeredocs.length) i = readHeredocBodies(i);
          if (L.matlab && /^[ \t]*%\{[ \t]*\r?$/.test(src.slice(i, toEol(i)))) { // %{ ... %} block comment
            const s = i, l0 = line;
            let d = 0, x = i;
            while (x < n) {
              const eol = toEol(x);
              const t = src.slice(x, eol).trim();
              if (t === '%{') d++;
              else if (t === '%}') { d--; if (d === 0) { x = eol; break; } }
              if (eol >= n) { x = n; break; }
              nl(eol);
              x = eol + 1;
            }
            addComment(s, x, l0);
            i = x;
          }
          if (L.ruby && src.startsWith('=begin', i)) { // =begin ... =end
            const s = i, l0 = line;
            let x = i;
            while (x < n) {
              const eol = toEol(x);
              if (src.startsWith('=end', x)) { x = eol; break; }
              if (eol >= n) { x = n; break; }
              nl(eol); x = eol + 1;
            }
            addComment(s, x, l0);
            i = x;
          }
          continue;
        }
        if (c === 32 || c === 9 || c === 13 || c === 12 || c === 11 || c === 0xfeff || c === 0xa0) { i++; continue; }

        // backslash-newline continuation
        if (c === 92 && (src.charCodeAt(i + 1) === 10 || (src.charCodeAt(i + 1) === 13 && src.charCodeAt(i + 2) === 10))) {
          const k = src.charCodeAt(i + 1) === 10 ? i + 1 : i + 2;
          nl(k); i = k + 1; continue;
        }

        // hashbang
        if (i === 0 && c === 35 && src.charCodeAt(1) === 33) { i = toEol(0); continue; }

        // PHP: skip inline HTML outside <?php ... ?>
        if (L.php) {
          if (i === 0 && !src.startsWith('<?', 0)) {
            const open = src.indexOf('<?', 0);
            const stop = open < 0 ? n : open;
            countNl(0, stop); i = stop; continue;
          }
          if (src.startsWith('<?php', i)) { i += 5; continue; }
          if (src.startsWith('<?=', i)) { i += 3; continue; }
          if (src.startsWith('<?', i)) { i += 2; continue; }
          if (src.startsWith('?>', i)) {
            const open = src.indexOf('<?', i + 2);
            const stop = open < 0 ? n : open;
            countNl(i, stop); i = stop; continue;
          }
        }

        // preprocessor directive
        if (L.pp && c === 35 && !lineHasCode) {
          const s = i, l0 = line;
          let x = i + 1, text = '';
          while (x < n) {
            const d = src.charCodeAt(x);
            if (d === 92 && src.charCodeAt(x + 1) === 10) { nl(x + 1); x += 2; text += ' '; continue; }
            if (d === 92 && src.charCodeAt(x + 1) === 13 && src.charCodeAt(x + 2) === 10) { nl(x + 2); x += 3; text += ' '; continue; }
            if (d === 10) break;
            if (d === 47 && src.charCodeAt(x + 1) === 47) { x = toEol(x); break; }
            if (d === 47 && src.charCodeAt(x + 1) === 42) {
              const end = src.indexOf('*/', x + 2);
              const stop = end < 0 ? n : end + 2;
              countNl(x, stop);
              x = stop; text += ' '; continue;
            }
            if (d === 34 || d === 39) { // strings verbatim
              const q = src[x];
              let y = x + 1;
              while (y < n && src[y] !== q && src.charCodeAt(y) !== 10) { if (src.charCodeAt(y) === 92) y++; y++; }
              text += src.slice(x, Math.min(y + 1, n));
              x = y + 1; continue;
            }
            text += src[x];
            x++;
          }
          add('pp', text.trim().replace(/\s+/g, ' '), s, x, l0);
          i = x;
          continue;
        }

        // block comments
        let handled = false;
        for (let b = 0; b < L.bc.length; b++) {
          const open = L.bc[b][0], close = L.bc[b][1];
          if (src.startsWith(open, i)) {
            const s = i, l0 = line;
            let x = i + open.length, d = 1;
            while (x < n) {
              if (L.nested && src.startsWith(open, x)) { d++; x += open.length; continue; }
              if (src.startsWith(close, x)) { d--; x += close.length; if (d === 0 || !L.nested) break; continue; }
              if (src.charCodeAt(x) === 10) nl(x);
              x++;
            }
            addComment(s, x, l0);
            i = x;
            handled = true;
            break;
          }
        }
        if (handled) continue;

        // Lua long comments / long strings
        if (L.lua) {
          if (src.startsWith('--', i)) {
            const m = /^--\[(=*)\[/.exec(src.slice(i, i + 40));
            const s = i, l0 = line;
            if (m) {
              const close = ']' + m[1] + ']';
              const end = src.indexOf(close, i + m[0].length);
              const stop = end < 0 ? n : end + close.length;
              countNl(i, stop);
              addComment(s, stop, l0);
              i = stop; continue;
            }
            const eol = toEol(i);
            addComment(s, eol, l0);
            i = eol; continue;
          }
          if (c === 91) {
            const m = /^\[(=*)\[/.exec(src.slice(i, i + 40));
            if (m) {
              const s = i, l0 = line;
              const close = ']' + m[1] + ']';
              const end = src.indexOf(close, i + m[0].length);
              const stop = end < 0 ? n : end + close.length;
              countNl(i, stop);
              add('str', src.slice(i + m[0].length, end < 0 ? n : end), s, stop, l0);
              i = stop; continue;
            }
          }
        }

        // line comments
        for (let b = 0; b < L.lc.length; b++) {
          const lc = L.lc[b];
          if (src.startsWith(lc, i)) {
            if (lc === '#' && L.shell && !prevCharIsWordBoundary(i)) break;
            if (lc === '#' && L.php && src[i + 1] === '[') break; // PHP 8 attribute
            if (lc === '#' && L.ruby && src[i + 1] === '{') break;
            const s = i, l0 = line;
            const eol = toEol(i);
            addComment(s, eol, l0);
            i = eol;
            handled = true;
            break;
          }
        }
        if (handled) continue;

        // MATLAB: '...' continuation makes the rest of the line a comment
        if (L.matlab && c === 46 && src.startsWith('...', i)) {
          const eol = toEol(i);
          if (eol < n) nl(eol);
          i = eol < n ? eol + 1 : n;
          continue;
        }

        // interpolation closer
        if (closer) {
          const ch = src[i];
          if (ch === opener) depth++;
          else if (ch === closer) {
            if (depth === 0) { i++; return; }
            depth--;
          }
        }

        // backtick-quoted identifiers (Kotlin / Scala / Swift): `finds users`, `default`
        if (c === 96 && L.backtickIds) {
          const end = src.indexOf('`', i + 1);
          const nlAt = src.indexOf('\n', i + 1);
          if (end > i + 1 && (nlAt < 0 || end < nlAt)) { add('id', src.slice(i + 1, end), i, end + 1); i = end + 1; continue; }
        }
        // Ruby punctuation globals ($' $" $& $~ $1 $! …) and Perl's $' $" $`: a quote after $ must not open a string
        if (c === 36 && i + 1 < n && ((L.ruby && /['"&`+~=\/\\,;.<>*$?:@!0-9]/.test(src[i + 1]) && !(src[i + 1] === ':' && src[i + 2] === ':')) || (L.perl && /['"`]/.test(src[i + 1])))) {
          let x = i + 2;
          if (/[0-9]/.test(src[i + 1])) while (x < n && /[0-9]/.test(src[x])) x++;
          add('num', src.slice(i, x), i, x);
          i = x;
          continue;
        }
        // identifiers (+ string prefixes)
        if ((c < 128 && ID_START[c] === 1) || (c === 36 && L.dollarIds) || c > 160) {
          const s = i;
          let x = i + 1;
          while (x < n) {
            const d = src.charCodeAt(x);
            if ((d < 128 && ID_PART[d] === 1) || (d === 36 && L.dollarIds) || (d > 160 && d !== 0xfeff && d !== 0xa0 && d !== 0x2028 && d !== 0x2029)) x++;
            else break;
          }
          if (L.ruby && (src[x] === '?' || src[x] === '!') && src[x + 1] !== '=' && !/\w/.test(src[x + 1] || '')) x++; // has_file?(v) / save!(x)
          const word = src.slice(s, x);
          const q = src[x];
          if (q === '"' || q === "'" || (q === '#' && L.rust)) {
            if (L.pyPrefixes && /^(r|u|b|f|br|rb|fr|rf)$/i.test(word)) { if (tryString(s, x, word)) continue; }
            else if (L.prefixes && L.prefixes.test(word)) { if (tryString(s, x, word)) continue; }
          }
          if (L.rRaw && /^[rR]$/.test(word) && (q === '"' || q === "'") && /[([{]/.test(src[x + 1] || '')) { // R raw r"(...)"
            const open = src[x + 1];
            const closeCh = open === '(' ? ')' : open === '[' ? ']' : '}';
            const end = src.indexOf(closeCh + q, x + 2);
            const stop = end < 0 ? n : end + 2;
            const l0 = line;
            countNl(x, stop);
            add('str', src.slice(x + 2, end < 0 ? n : end), s, stop, l0);
            i = stop; continue;
          }
          add('id', word, s, x);
          i = x;
          continue;
        }

        // numbers
        if ((c < 128 && DIGIT[c] === 1) || (c === 46 && DIGIT[src.charCodeAt(i + 1)] === 1)) {
          const s = i;
          let x = i + 1;
          while (x < n) {
            const d = src.charCodeAt(x);
            if (d < 128 && (ID_PART[d] === 1 || d === 46)) {
              if (d === 46 && src.charCodeAt(x + 1) === 46) break; // range 1..2
              x++;
              continue;
            }
            if ((d === 43 || d === 45) && /[eE]/.test(src[x - 1]) && !/^0[xX]/.test(src.slice(s, x))) { x++; continue; }
            if (L.digitSep && d === 39 && /[0-9a-fA-F]/.test(src[x + 1] || '') && /[0-9a-fA-F]/.test(src[x - 1])) { x++; continue; }
            break;
          }
          add('num', src.slice(s, x), s, x);
          i = x;
          continue;
        }

        // strings
        if (c === 34 || c === 39 || c === 96) {
          if (tryString(i, i, '')) continue;
        }
        // C#: @"..." $"..." $@"..." @$"..."
        if (L.csharp && (c === 64 || c === 36)) {
          const m = /^(\$@|@\$|\$+|@)"/.exec(src.slice(i, i + 4));
          if (m && tryString(i, i + m[1].length, m[1])) continue;
        }
        // Ruby percent literals %w[...] %q(...) %Q{...} %r{...} %i[...] %(...)
        if (L.ruby && c === 37) {
          const m = /^%([qQwWiIrsx]?)([([{<|!/])/.exec(src.slice(i, i + 3));
          const p = last();
          if (m && (!p || p.t === 'op' || p.t === 'nl' || (p.t === 'id' && (m[1] || (p.e < i && !RB_VALUE_WORDS.has(p.v)))))) {
            const open = m[2];
            const closeCh = { '(': ')', '[': ']', '{': '}', '<': '>' }[open] || open;
            let x = i + m[0].length, d = 1;
            const l0 = line;
            while (x < n) {
              const ch = src[x];
              if (ch === '\\') { x += 2; continue; }
              if (ch === '\n') nl(x);
              if (ch === open && closeCh !== open) d++;
              else if (ch === closeCh) { d--; if (d === 0) break; }
              x++;
            }
            add('str', src.slice(i + m[0].length, x), i, x + 1, l0);
            i = Math.min(x + 1, n);
            continue;
          }
        }
        // heredocs: <<EOF <<-EOF <<~EOF <<'EOF' (shell/ruby), <<<EOT (php)
        if (L.heredoc && c === 60 && src.charCodeAt(i + 1) === 60) {
          let m = L.php ? /^<<<\s*(["']?)([A-Za-z_]\w*)\1/.exec(src.slice(i, i + 64)) : /^<<([-~]?)(["']?)([A-Za-z_]\w*)\2/.exec(src.slice(i, i + 64));
          // `<<word` without a quote or -/~ is only a heredoc when the tag looks like one (EOF, SQL, END_OF_TEXT)
          if (m && !L.php && !m[1] && !m[2] && !/^[A-Z_][A-Z0-9_]*$/.test(m[3])) m = null;
          if (m) {
            const tag = L.php ? m[2] : m[3];
            pendingHeredocs.push({ tag, squiggly: L.php || m[1] === '~' || m[1] === '-' });
            add('str', '', i, i + m[0].length);
            i += m[0].length;
            continue;
          }
        }

        // regex literal
        if (L.regex && c === 47 && regexAllowed()) {
          const end = scanRegex(i);
          if (end > 0) { add('str', src.slice(i, end), i, end); i = end; continue; }
        }
        // Ruby character literal in value position: ?a  ?"  ?\n  ?é  (a ternary has a space after the ?)
        if (L.ruby && c === 63 && i + 1 < n && !/\s/.test(src[i + 1])) {
          const p = last();
          if (!p || p.t === 'nl' || (p.t === 'op' && !(p.v === ')' || p.v === ']' || p.v === '}')) || (p.t === 'id' && REGEX_KEYWORDS.has(p.v))) {
            let x = i + 2;
            if (src[i + 1] === '\\') {
              const e = src[i + 2];
              x = i + 3;
              if (e === 'u') { if (src[x] === '{') { const z = src.indexOf('}', x); x = z > 0 && z - x < 12 ? z + 1 : x; } else x += 4; }
              else if ((e === 'C' || e === 'M') && src[x] === '-') x += 2;
              else if (e === 'x') { while (x < i + 5 && /[0-9a-fA-F]/.test(src[x] || '')) x++; }
            }
            const lone = !(ID_PART[src.charCodeAt(i + 1)] === 1 && x < n && ID_PART[src.charCodeAt(x)] === 1);
            if (lone && x <= n && src[i + 1] !== '\n') { add('str', src.slice(i + 1, x), i, x); i = x; continue; }
          }
        }
        // JSX element
        if (jsx && c === 60 && jsxAllowed() && /[A-Za-z_$>]/.test(src[i + 1] || '')) {
          if (tryJsx()) continue;
        }

        // operators
        const s3 = src.substr(i, 3);
        if (L.ops3.has(s3)) { add('op', s3, i, i + 3); i += 3; continue; }
        const s2 = src.substr(i, 2);
        if (L.ops2.has(s2)) { add('op', s2, i, i + 2); i += 2; continue; }
        add('op', src[i], i, i + 1);
        i++;
      }
    }

    run(null);
    return { toks, comments, lineStarts, lines: line };
  }

  /** Precompute matching bracket indices for (), [], {} in a token array. Returns Int32Array (-1 = none). */
  function matchBrackets(toks) {
    const m = new Int32Array(toks.length).fill(-1);
    const stack = [];
    for (let k = 0; k < toks.length; k++) {
      const t = toks[k];
      if (t.t !== 'op') continue;
      const v = t.v;
      if (v === '(' || v === '[' || v === '{') stack.push(k);
      else if (v === ')' || v === ']' || v === '}') {
        const want = v === ')' ? '(' : v === ']' ? '[' : '{';
        for (let s = stack.length - 1; s >= 0 && stack.length - s <= 4; s--) { // tolerate small mismatches
          if (toks[stack[s]].v === want) {
            const o = stack[s];
            stack.length = s;
            m[o] = k; m[k] = o;
            break;
          }
        }
      }
    }
    return m;
  }

  /** Text of the comment block that ends right above `line` (doc comment), or ''. */
  function docAbove(src, comments, line, maxGap) {
    maxGap = maxGap == null ? 1 : maxGap;
    let lo = 0, hi = comments.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (comments[mid].el < line) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (idx < 0 || line - comments[idx].el > maxGap) return '';
    const parts = [];
    let expect = line;
    for (let k = idx; k >= 0 && parts.length < 40; k--) {
      const c = comments[k];
      if (expect - c.el > maxGap) break;
      parts.unshift(src.slice(c.s, c.e));
      expect = c.l;
    }
    return cleanComment(parts.join('\n'));
  }

  function cleanComment(text) {
    return text
      .split('\n')
      .map((l) => l.replace(/^\s*(\/\*\*?|\*\/|\*(?!\/)|\/\/[\/!]?|#+'?|--+|%+[{}]?|;+)\s?/, '').replace(/\s*\*\/\s*$/, ''))
      .join('\n')
      .replace(/^\s*\n+|\n+\s*$/g, '')
      .trim();
  }

  GF.tok = { tokenize, matchBrackets, docAbove, cleanComment, PRESETS };
})(typeof window !== 'undefined' ? window : globalThis);
