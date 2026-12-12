/* GitFiler - C / C++ / CUDA / Objective-C parser.
 * Tracks namespaces, classes, functions (definitions + declarations), macro blocks such as
 * TEST_CASE("x") {...} / TEST(A, B) {...} / PYBIND11_MODULE(name, m) {...}, calls, function
 * references (&ns::fn), namespace qualifiers (std::, Eigen::) and pybind11 bindings. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const P = GF.parse;

  // words that can sit right before '(' but are never function names
  const NOT_FN = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'alignof', 'decltype', 'static_cast', 'dynamic_cast',
    'reinterpret_cast', 'const_cast', 'typeid', 'noexcept', 'new', 'delete', 'throw', 'co_await', 'co_return', 'co_yield', 'requires',
    'static_assert', '_Static_assert', 'defined', '__attribute__', '__declspec', 'alignas', '_Alignas', '_Alignof', '__typeof__', 'typeof',
    '__typeof', 'asm', '__asm__', '__asm', 'do', 'else', 'case', 'default', 'using', 'namespace', 'template', 'typename', 'this', 'true',
    'false', 'nullptr', 'NULL', 'not', 'and', 'or', 'explicit', 'constexpr', 'consteval', 'constinit', 'const', 'volatile', 'static',
    'extern', 'inline', 'virtual', 'override', 'final', 'mutable', 'register', 'thread_local', 'unsigned', 'signed', 'short', 'long',
    'int', 'char', 'bool', 'float', 'double', 'void', 'auto', 'wchar_t', 'char8_t', 'char16_t', 'char32_t', 'struct', 'class', 'union',
    'enum', 'public', 'private', 'protected', 'friend', 'goto', 'break', 'continue', 'try', '__restrict', 'restrict', '_Noreturn',
    '__inline', '__forceinline', 'operator', '_Generic', '__builtin_offsetof', 'offsetof', 'va_arg', '__extension__', 'size_t']);
  // identifiers that may precede a call expression (so `kw name(` is a call, not a declaration)
  const EXPR_KW = new Set(['return', 'throw', 'else', 'case', 'do', 'co_return', 'co_await', 'co_yield', 'new', 'delete', 'sizeof',
    'not', 'and', 'or', 'typeid', 'decltype', 'goto', 'default', 'noexcept', 'requires', 'xor', 'bitand', 'bitor', 'compl']);
  const TAIL_WORDS = new Set(['const', 'volatile', 'override', 'final', 'noexcept', 'throw', 'mutable', 'try', 'requires', 'restrict', '__restrict', 'NOEXCEPT', 'Q_DECL_OVERRIDE', 'Q_DECL_NOEXCEPT']);
  const TYPEISH = new Set(['void', 'int', 'char', 'bool', 'float', 'double', 'long', 'short', 'unsigned', 'signed', 'auto', 'const', 'volatile', 'size_t', 'struct', 'enum', 'class', 'union', 'typename', 'wchar_t', 'char16_t', 'char32_t', 'char8_t']);

  /** Drop tokens in inactive preprocessor branches (#else/#elif after a taken branch, #if 0). Keeps #include lines everywhere. */
  function activeTokens(toks) {
    const out = [];
    const stack = []; // {keep, done}
    let keep = true;
    const recompute = () => { keep = stack.every((s) => s.keep); };
    for (const t of toks) {
      if (t.t === 'pp') {
        const m = /^(\w+)\s*(.*)$/.exec(t.v);
        const d = m ? m[1] : '';
        const arg = m ? m[2].trim() : '';
        if (d === 'if' || d === 'ifdef' || d === 'ifndef') {
          const zero = d === 'if' && /^(0|false)\b/.test(arg);
          stack.push({ keep: !zero, done: !zero });
          recompute();
          continue;
        }
        if (d === 'elif' || d === 'elifdef' || d === 'elifndef') {
          const top = stack[stack.length - 1];
          if (top) { const zero = /^(0|false)\b/.test(arg); top.keep = !top.done && !zero; if (top.keep) top.done = true; }
          recompute();
          continue;
        }
        if (d === 'else') {
          const top = stack[stack.length - 1];
          if (top) { top.keep = !top.done; top.done = true; }
          recompute();
          continue;
        }
        if (d === 'endif') { stack.pop(); recompute(); continue; }
        if (keep || d === 'include' || d === 'import') out.push(t);
        continue;
      }
      if (keep) out.push(t);
    }
    return out;
  }

  function parseCFamily(fm, src, opts) {
    const tk = GF.tok.tokenize(src, 'cpp');
    fm.lines = tk.lines;
    const toks = activeTokens(tk.toks);
    const M = GF.tok.matchBrackets(toks);
    const N = toks.length;
    const comments = tk.comments;
    const isCpp = fm.lang !== 'c';

    // ---------- scopes ----------
    // decl-level scope: {kind: 'file'|'ns'|'class'|'extern'|'enum'|'init'|'block'|'initMember', ns: [], clsPath: [], cls: sym}
    // function scope: {kind: 'fn'|'fblock', fn: sym}
    const scopes = [{ kind: 'file', ns: [], clsPath: [], cls: null }];
    let stmt = 0;
    const top = () => scopes[scopes.length - 1];

    // ---------- helpers ----------
    function qualBefore(start, lo) {
      const parts = [];
      let k = start;
      while (k - 2 >= lo && toks[k - 1].v === '::') {
        let q = k - 2;
        if (toks[q].v === '>') { const lt = P.angleBack(toks, q, lo); if (lt <= lo) break; q = lt - 1; }
        if (toks[q].t !== 'id') break;
        parts.unshift(toks[q].v);
        k = q;
      }
      if (k - 1 >= lo && toks[k - 1].v === '::') k--;
      return { parts, start: k };
    }

    /** Name of the function whose parameter list opens at x. */
    function nameBefore(x, lo) {
      const j = x - 1;
      if (j < lo) return null;
      const t = toks[j];
      // operator overloads: scan back a few tokens for 'operator'
      for (let back = 1; back <= 4 && j - back + 1 >= lo; back++) {
        const p = j - back + 1;
        if (toks[p].t === 'id' && toks[p].v === 'operator') {
          let name = 'operator';
          for (let q = p + 1; q <= j; q++) name += (toks[q].t === 'id' ? ' ' : '') + toks[q].v;
          const qb = qualBefore(p, lo);
          return { name, start: qb.start, qual: qb.parts, operator: true };
        }
      }
      if (t.t === 'id') {
        let start = j, name = t.v;
        if (j - 1 >= lo && toks[j - 1].v === '~') { name = '~' + name; start = j - 1; }
        const qb = qualBefore(start, lo);
        return { name, start: qb.start, qual: qb.parts };
      }
      if (t.v === '>') { // explicit template specialization: foo<int>(
        const lt = P.angleBack(toks, j, lo);
        if (lt > lo && toks[lt - 1].t === 'id') {
          const qb = qualBefore(lt - 1, lo);
          return { name: toks[lt - 1].v, start: qb.start, qual: qb.parts };
        }
      }
      return null;
    }

    /** What may follow a parameter list: qualifiers, trailing return type, init list, = 0 ... */
    function checkTail(k, b, isDef) {
      while (k < b) {
        const t = toks[k];
        if (t.t === 'id') {
          if (TAIL_WORDS.has(t.v)) {
            if (t.v === 'requires') return { requires: true };
            if ((t.v === 'noexcept' || t.v === 'throw') && toks[k + 1] && toks[k + 1].v === '(') { const j = M[k + 1]; if (j < 0) return null; k = j + 1; continue; }
            k++; continue;
          }
          if (/^([A-Z_][A-Z0-9_]{2,}|__\w+__|__declspec)$/.test(t.v)) { k++; if (toks[k] && toks[k].v === '(' && M[k] > 0) k = M[k] + 1; continue; }
          return null;
        }
        if (t.t === 'op') {
          if (t.v === '&' || t.v === '&&') { k++; continue; }
          if (t.v === '->') return { trailing: true };
          if (t.v === '=') return isDef ? null : { pure: true };
          if (t.v === ':') return { initList: true };
          if (t.v === '[' && toks[k + 1] && toks[k + 1].v === '[' && M[k] > 0) { k = M[k] + 1; continue; }
          return null;
        }
        return null;
      }
      return {};
    }

    /** Find a function header inside tokens [a, b). */
    function findFunction(a, b, isDef) {
      for (let x = a; x < b; x++) {
        const t = toks[x];
        if (t.t === 'id' && t.v === 'template' && toks[x + 1] && toks[x + 1].v === '<') {
          const gt = P.angleFwd(toks, x + 1, b);
          if (gt > 0) { x = gt; continue; }
        }
        if (t.t !== 'op') continue;
        if (t.v === '[' && toks[x + 1] && toks[x + 1].v === '[' && M[x] > 0) { x = M[x]; continue; }
        if (t.v === '{' || t.v === '[') { if (M[x] > x && M[x] < b) { x = M[x]; continue; } return null; }
        if (t.v !== '(') continue;
        const close = M[x];
        if (close < 0 || close >= b) return null;
        const nm = nameBefore(x, a);
        if (nm && !NOT_FN.has(nm.name)) {
          const tail = checkTail(close + 1, b, isDef);
          if (tail) return { name: nm.name, qual: nm.qual, nameStart: nm.start, open: x, close, tail, operator: !!nm.operator };
        }
        x = close;
      }
      return null;
    }

    function classHeader(a, b) {
      let k = a;
      for (; k < b; k++) {
        const t = toks[k];
        if (t.t === 'id' && t.v === 'template' && toks[k + 1] && toks[k + 1].v === '<') { const gt = P.angleFwd(toks, k + 1, b); if (gt > 0) { k = gt; continue; } }
        if (t.t === 'op' && (t.v === '(' || t.v === '[') && M[k] > k && M[k] < b) { k = M[k]; continue; }
        if (t.t === 'id' && (t.v === 'class' || t.v === 'struct' || t.v === 'union' || t.v === 'enum')) break;
        if (t.t === 'op' && t.v === '=') return null;
      }
      if (k >= b) return null;
      const kw = toks[k].v;
      let name = '', bases = [];
      let x = k + 1;
      if (kw === 'enum' && toks[x] && (toks[x].v === 'class' || toks[x].v === 'struct')) x++;
      for (; x < b; x++) {
        const t = toks[x];
        if (t.t === 'op') {
          if (t.v === '[' && M[x] > x) { x = M[x]; continue; }
          if (t.v === '(' && M[x] > x) { x = M[x]; continue; }
          if (t.v === '<') { const gt = P.angleFwd(toks, x, b); if (gt > 0) { x = gt; continue; } }
          if (t.v === ':' ) { // bases / enum underlying type
            if (kw !== 'enum') {
              for (const [s, e] of P.splitTop(toks, M, x + 1, b, true)) {
                const ids = [];
                for (let q = s; q < e; q++) {
                  const tq = toks[q];
                  if (tq.t === 'id' && !/^(public|private|protected|virtual)$/.test(tq.v)) ids.push(tq.v);
                  else if (tq.v === '<') { const gt = P.angleFwd(toks, q, e); if (gt > 0) q = gt; }
                }
                if (ids.length) bases.push(ids.join('::'));
              }
            }
            break;
          }
          if (t.v === '::') continue;
          continue;
        }
        if (t.t === 'id' && t.v !== 'final' && !/^(alignas|__declspec|__attribute__)$/.test(t.v)) name = t.v;
      }
      return { kind: kw, name, bases };
    }

    function parseParams(open, close) {
      const names = [];
      const types = new Map();
      let min = 0, max = 0, variadic = false;
      if (close === open + 1) return { names, min, max, types };
      const chunks = P.splitTop(toks, M, open + 1, close, true);
      if (chunks.length === 1 && close - open === 2 && toks[open + 1].v === 'void') return { names, min, max, types };
      for (const [s, e] of chunks) {
        let hasDefault = false, name = '';
        let lastId = '', lastIdx = -1;
        for (let q = s; q < e; q++) {
          const t = toks[q];
          if (t.v === '...') variadic = true;
          if (t.v === '=') { hasDefault = true; break; }
          if (t.v === '<' && q > s && toks[q - 1].t === 'id') { const gt = P.angleFwd(toks, q, e); if (gt > 0) { q = gt; continue; } }
          if (t.t === 'id' && !TYPEISH.has(t.v)) { lastId = t.v; lastIdx = q; }
        }
        if (e - s >= 2 && lastId) {
          name = lastId;
          // parameter type: the (qualified) name right before the parameter name, e.g. const eustass::Spectrum& sp -> eustass::Spectrum
          let ty = '';
          for (let q = s; q < lastIdx; q++) {
            const t = toks[q];
            if (t.v === '<' && q > s && toks[q - 1].t === 'id') { const gt = P.angleFwd(toks, q, lastIdx); if (gt > 0) { q = gt; continue; } }
            if (t.t === 'id' && !TYPEISH.has(t.v)) ty = (toks[q - 1] && toks[q - 1].v === '::' && ty) ? ty + '::' + t.v : t.v;
          }
          if (ty) types.set(name, ty);
        }
        names.push(name);
        max++;
        if (!hasDefault) min++;
      }
      if (variadic) { max = 99; min = Math.max(0, min - 1); }
      return { names, min, max, types };
    }

    function macroDisplayName(open, close) {
      const parts = [];
      for (let q = open + 1; q < close; q++) {
        const t = toks[q];
        if (t.t === 'str') { parts.push(t.v); }
        else if (t.t === 'id') parts.push(t.v);
        else if (t.v === '(' && M[q] > q) q = M[q];
      }
      return parts.length ? (toks[open + 1] && toks[open + 1].t === 'str' ? parts[0] : parts.join('.')) : '';
    }

    function clsScope() {
      for (let s = scopes.length - 1; s >= 0; s--) if (scopes[s].kind === 'class') return scopes[s];
      return null;
    }

    function makeFunction(h, a, b, isDecl) {
      const sc = top();
      const cls = sc.kind === 'class' ? sc : null;
      const pre = h.nameStart - a;
      let name = h.name, kind = 'function';
      let qual = h.qual.slice();
      const macroBlock = !isDecl && !qual.length && pre === 0 && U.isUpperIdent(name) && name.length > 2;
      let pyModule = null;
      if (macroBlock) {
        const disp = macroDisplayName(h.open, h.close);
        if (/MODULE/.test(name)) {
          kind = 'module';
          pyModule = (toks[h.open + 1] && toks[h.open + 1].t === 'id') ? toks[h.open + 1].v : disp;
          if (pyModule) { name = pyModule; qual = []; }
        }
        else if (/TEST|CASE|SCENARIO|SPEC|BENCHMARK|FIXTURE|SUITE|DESCRIBE|IT$|SECTION/.test(name)) kind = 'test';
        else kind = 'macro';
        if (kind !== 'module') name = disp || name;
        qual = [];
      } else if (cls) {
        kind = name === cls.name ? 'constructor' : (name[0] === '~' ? 'destructor' : 'method');
      } else if (qual.length) {
        const owner = qual[qual.length - 1];
        if (name === owner || name === '~' + owner) kind = name[0] === '~' ? 'destructor' : 'constructor';
        else kind = 'method';
      }
      const params = macroBlock ? { names: [], min: 0, max: 0 } : parseParams(h.open, h.close);
      const ns = sc.ns.slice();
      const clsPath = cls ? sc.clsPath.slice() : [];
      const qn = macroBlock ? (h.name + ':' + name) : ns.concat(clsPath, qual, [name]).join('::');
      const line = toks[h.nameStart].l;
      const sym = P.newSym(fm, {
        name,
        qname: qn,
        kind,
        line,
        endLine: isDecl ? toks[b].l : line,
        isDecl,
        params: params.names,
        minArgs: params.min,
        maxArgs: params.max,
        signature: P.text(src, toks, a, h.close, 240),
        doc: P.doc(src, comments, toks[a].l),
        ns,
        cls: cls ? cls.cls : null,
        parent: cls ? cls.cls : null,
        ownerPath: clsPath.concat(qual),
        macro: macroBlock ? h.name : null,
        isStatic: toks.slice(a, h.nameStart).some((t) => t.v === 'static'),
        isPure: !!(h.tail && h.tail.pure),
      });
      if (pyModule) fm.nativeModules.push({ name: pyModule, kind: 'pybind11', sym });
      // parameter names are locals (helps avoid treating callbacks as calls)
      for (const p of params.names) if (p) sym.locals.set(p, (params.types && params.types.get(p)) || 'param');
      // types used in the signature
      for (let q = a; q < h.close; q++) {
        const t = toks[q];
        if (t.t === 'id') { P.ident(sym, t.v); if (toks[q + 1] && toks[q + 1].v === '::' && !(toks[q - 1] && toks[q - 1].v === '::')) P.nsRoot(sym, t.v, memberAt(q + 2)); }
      }
      return sym;
    }

    // ---------- declaration-level handling ----------
    function openBlockDecl(i) {
      const sc = top();
      const a = stmt, b = i;
      // namespace
      let k = a;
      while (k < b && toks[k].t === 'id' && (toks[k].v === 'inline' || toks[k].v === 'export')) k++;
      if (k < b && toks[k].v === 'namespace') {
        const parts = [];
        for (let q = k + 1; q < b; q++) if (toks[q].t === 'id' && toks[q].v !== 'inline') parts.push(toks[q].v);
        scopes.push({ kind: 'ns', ns: sc.ns.concat(parts.length ? parts : ['(anonymous)']), clsPath: [], cls: null });
        stmt = i + 1;
        return;
      }
      if (b - a >= 2 && toks[a].v === 'extern' && toks[a + 1].t === 'str' && b === a + 2) {
        scopes.push({ kind: 'extern', ns: sc.ns, clsPath: sc.clsPath, cls: sc.cls });
        stmt = i + 1;
        return;
      }
      if (a < b) {
        const h = findFunction(a, b, true);
        if (h) {
          if (h.tail && h.tail.initList) {
            const p = toks[i - 1];
            if (p && (p.t === 'id' || p.v === '>')) { // member brace-initializer inside the init list
              scopes.push({ kind: 'initMember', ns: sc.ns, clsPath: sc.clsPath, cls: sc.cls, keepStmt: true });
              return;
            }
          }
          if (sc.kind === 'class' || sc.kind === 'file' || sc.kind === 'ns' || sc.kind === 'extern') {
            const sym = makeFunction(h, a, b, false);
            scopes.push({ kind: 'fn', fn: sym, ns: sc.ns, startTok: i, declStmt: false, pyClass: null });
            return;
          }
        }
        const c = classHeader(a, b);
        if (c) {
          if (c.kind === 'enum') {
            scopes.push({ kind: 'enum', ns: sc.ns, clsPath: sc.clsPath, cls: sc.cls });
            if (c.name) P.newSym(fm, { name: c.name, qname: sc.ns.concat(sc.clsPath, [c.name]).join('::'), kind: 'enum', line: toks[a].l, ns: sc.ns.slice(), doc: P.doc(src, comments, toks[a].l) });
            return;
          }
          const name = c.name || '(anonymous)';
          const clsPath = sc.clsPath.concat([name]);
          const sym = P.newSym(fm, {
            name,
            qname: sc.ns.concat(clsPath).join('::'),
            kind: c.kind === 'class' ? 'class' : 'struct',
            line: toks[a].l,
            endLine: toks[a].l,
            bases: c.bases,
            ns: sc.ns.slice(),
            parent: sc.cls,
            doc: P.doc(src, comments, toks[a].l),
            anonymous: !c.name,
          });
          scopes.push({ kind: 'class', ns: sc.ns, clsPath, cls: sym, name });
          stmt = i + 1;
          return;
        }
      }
      // initializer or unknown block: skip its contents
      scopes.push({ kind: a < b ? 'init' : 'block', ns: sc.ns, clsPath: sc.clsPath, cls: sc.cls });
      stmt = i + 1;
    }

    function closeBlockDecl(i) {
      const s = scopes.length > 1 ? scopes.pop() : top();
      if (s.kind === 'class' && s.cls) {
        s.cls.endLine = toks[i].l;
        // typedef struct { ... } Name;
        if (s.cls.anonymous && toks[i + 1] && toks[i + 1].t === 'id' && toks[i + 2] && (toks[i + 2].v === ';' || toks[i + 2].v === ',')) {
          s.cls.name = toks[i + 1].v;
          s.cls.qname = s.ns.concat([s.cls.name]).join('::');
          s.cls.anonymous = false;
        }
      }
      if (!s.keepStmt) stmt = i + 1;
    }

    function endDeclStatement(a, b) {
      if (a >= b) return;
      const t0 = toks[a];
      const sc = top();
      if (t0.t === 'id') {
        if (t0.v === 'using') {
          if (toks[a + 1] && toks[a + 1].v === 'namespace') {
            const parts = [];
            for (let q = a + 2; q < b; q++) if (toks[q].t === 'id') parts.push(toks[q].v);
            if (parts.length) fm.usingNs.push(parts.join('::'));
            return;
          }
          if (toks[a + 2] && toks[a + 2].v === '=') { // using X = Y;
            const roots = [];
            for (let q = a + 3; q < b; q++) if (toks[q].t === 'id' && toks[q + 1] && toks[q + 1].v === '::') roots.push(toks[q].v);
            fm.typeAliases[toks[a + 1].v] = { roots, text: P.text(src, toks, a + 3, b - 1, 160), line: t0.l };
            P.newSym(fm, { name: toks[a + 1].v, qname: sc.ns.concat(sc.clsPath, [toks[a + 1].v]).join('::'), kind: 'type', line: t0.l, endLine: t0.l, ns: sc.ns.slice(), signature: P.text(src, toks, a, b - 1, 200), doc: P.doc(src, comments, t0.l), nsRootsInit: roots });
            return;
          }
          const parts = [];
          for (let q = a + 1; q < b; q++) if (toks[q].t === 'id' && toks[q].v !== 'typename') parts.push(toks[q].v);
          if (parts.length > 1) fm.usingDecls = (fm.usingDecls || []).concat([parts.join('::')]);
          return;
        }
        if (t0.v === 'namespace' && toks[a + 2] && toks[a + 2].v === '=') {
          const parts = [];
          for (let q = a + 3; q < b; q++) if (toks[q].t === 'id') parts.push(toks[q].v);
          fm.nsAliases[toks[a + 1].v] = parts.join('::');
          return;
        }
        if (t0.v === 'friend' || t0.v === 'static_assert' || t0.v === 'typedef') return;
        if (t0.v === 'template' && toks[a + 1] && toks[a + 1].v !== '<') return; // explicit instantiation
      }
      if (sc.kind === 'enum' || sc.kind === 'init' || sc.kind === 'block' || sc.kind === 'initMember') return;
      const h = findFunction(a, b, false);
      if (h) {
        const pre = h.nameStart - a;
        const isCtorLike = sc.kind === 'class' && (h.name === sc.name || h.name === '~' + sc.name);
        let ok = pre > 0 || isCtorLike || h.operator;
        if (ok && U.isUpperIdent(h.name) && pre === 0) ok = false;
        if (ok) { // literal arguments mean a constructed variable, not a declaration: Foo x(1, 2);
          for (let q = h.open + 1; q < h.close; q++) {
            const t = toks[q];
            if (t.v === '=') break;
            if ((t.t === 'num' || t.t === 'str') && !(toks[q - 1] && toks[q - 1].v === '=')) { ok = false; break; }
          }
        }
        if (ok) { makeFunction(h, a, b, true); return; }
      }
      if (sc.kind === 'class' && sc.cls) recordFields(a, b, sc.cls);
    }

    function recordFields(a, b, cls) {
      const chunks = P.splitTop(toks, M, a, b, true);
      let typeText = '';
      chunks.forEach(([s, e], idx) => {
        let end = e;
        for (let q = s; q < e; q++) { const v = toks[q].v; if (v === '=' || v === '{' || v === ':' || v === '[') { end = q; break; } }
        let nameIdx = -1;
        for (let q = end - 1; q >= s; q--) if (toks[q].t === 'id') { nameIdx = q; break; }
        if (nameIdx < 0) return;
        if (idx === 0) typeText = nameIdx > s ? P.text(src, toks, s, nameIdx - 1, 80) : '';
        if (idx === 0 && nameIdx === s) return;
        cls.fields.push({ name: toks[nameIdx].v, type: typeText, line: toks[nameIdx].l });
        for (let q = s; q < e; q++) if (toks[q].t === 'id' && toks[q + 1] && toks[q + 1].v === '::' && !(toks[q - 1] && toks[q - 1].v === '::')) P.nsRoot(cls, toks[q].v, memberAt(q + 2));
      });
    }

    function handlePP(t) {
      const m = /^(include|import|include_next)\s*([<"])\s*([^>"]+?)\s*[>"]/.exec(t.v);
      if (m) {
        fm.imports.push({ kind: 'include', spec: m[3], system: m[2] === '<', line: t.l });
        return;
      }
      const d = /^define\s+([A-Za-z_]\w*)\(/.exec(t.v);
      if (d && !/^_/.test(d[1])) {
        P.newSym(fm, { name: d[1], qname: d[1], kind: 'macro', line: t.l, endLine: t.l, signature: '#' + U.truncate(t.v, 200), doc: P.doc(src, comments, t.l) });
      }
    }

    // ---------- function-body handling ----------
    function isDeclBefore(p, sc) {
      const t = toks[p];
      if (!t) return false;
      if (t.t === 'id') return !EXPR_KW.has(t.v) && !NOT_FN.has(t.v) ? true : TYPEISH.has(t.v);
      if (t.v === '>') { const lt = P.angleBack(toks, p, sc.startTok); return lt > 0 && toks[lt - 1].t === 'id' && !EXPR_KW.has(toks[lt - 1].v); }
      if (t.v === ',' && sc.declStmt) return true;
      return false;
    }

    function onCallParen(i, sc) {
      const fn = sc.fn;
      let j = i - 1;
      if (j <= sc.startTok) return;
      let t = toks[j];
      let tmplEnd = -1;
      if (t.v === '>') {
        const lt = P.angleBack(toks, j, sc.startTok);
        if (lt > sc.startTok && toks[lt - 1].t === 'id') { tmplEnd = j; j = lt - 1; t = toks[j]; } else return;
      }
      if (t.t !== 'id') return;
      const name = t.v;
      if (NOT_FN.has(name)) {
        if (name === 'operator') return;
        return;
      }
      const chain = [];
      let sep = null, k = j;
      while (k - 1 > sc.startTok) {
        const p = toks[k - 1];
        if (p.v === '::') {
          sep = sep || '::';
          let q = k - 2;
          if (toks[q] && toks[q].v === '>') { const lt = P.angleBack(toks, q, sc.startTok); if (lt > 0) q = lt - 1; }
          if (toks[q] && toks[q].t === 'id') { chain.unshift(toks[q].v); k = q; continue; }
          k--; break;
        }
        if (p.v === '.' || p.v === '->') {
          sep = sep || p.v;
          const q = toks[k - 2];
          if (q && q.t === 'id') { chain.unshift(q.v); k -= 2; continue; }
          chain.unshift('<expr>');
          break;
        }
        break;
      }
      // `Type name(args)` declares a variable, it doesn't call `name`
      if (!chain.length && isDeclBefore(k - 1, sc)) {
        fn.locals.set(name, toks[k - 1].t === 'id' ? toks[k - 1].v : 'var');
        sc.declStmt = true;
        return;
      }
      const isNew = toks[k - 1] && toks[k - 1].v === 'new';
      const call = { name, chain, sep, line: t.l, argc: P.argCount(toks, M, i), ti: i, isNew };
      if (U.isUpperIdent(name) && !chain.length) call.macro = true;
      fn.calls.push(call);
      if (name === 'def' || name === 'def_static' || name === 'def_property' || name === 'def_property_readonly') detectBinding(i, sc, name);
      if ((name === 'class_' || name === 'enum_') && tmplEnd > 0) detectClassBinding(j, tmplEnd, i, sc);
    }

    function memberAt(k) { return toks[k] && toks[k].t === 'id' ? toks[k].v : null; }

    function readQualName(k) { // at an id, read A::B::c ; returns {parts, end}
      const parts = [];
      while (toks[k] && toks[k].t === 'id') {
        parts.push(toks[k].v);
        if (toks[k + 1] && toks[k + 1].v === '::' && toks[k + 2] && toks[k + 2].t === 'id') k += 2; else { k++; break; }
      }
      return { parts, end: k };
    }

    function detectBinding(i, sc, kindName) {
      const close = M[i];
      if (close < 0) return;
      const s = toks[i + 1];
      if (!s || s.t !== 'str' || !toks[i + 2] || toks[i + 2].v !== ',') return;
      const a = i + 3;
      let b = a;
      while (b < close) {
        const t = toks[b];
        if (t.t === 'op' && (t.v === '(' || t.v === '[' || t.v === '{') && M[b] > b) { b = M[b] + 1; continue; }
        if (t.t === 'op' && t.v === '<' && toks[b - 1] && toks[b - 1].t === 'id') { const gt = P.angleFwd(toks, b, close); if (gt > 0) { b = gt + 1; continue; } }
        if (t.v === ',') break;
        b++;
      }
      const targets = [];
      const isLambda = toks[a] && toks[a].v === '[';
      for (let x = a; x < b && !isLambda; x++) {
        if (toks[x].v === '&' && toks[x + 1] && toks[x + 1].t === 'id' && (x === a || toks[x - 1].v === '(' || toks[x - 1].v === ',')) {
          const q = readQualName(x + 1);
          if (q.parts.length) targets.push({ name: q.parts[q.parts.length - 1], chain: q.parts.slice(0, -1) });
          x = q.end - 1;
        }
      }
      const isProp = kindName !== 'def' && kindName !== 'def_static';
      fm.bindings.push({ pyName: sc.pyClass ? sc.pyClass + '.' + s.v : s.v, member: s.v, line: s.l, owner: sc.fn, targets, range: [a, b], cls: sc.pyClass, prop: isProp });
    }

    function detectClassBinding(nameIdx, tmplEnd, i, sc) {
      const lt = nameIdx + 1;
      const q = readQualName(lt + 1);
      const close = M[i];
      let pyName = null;
      for (let x = i + 1; x < close; x++) if (toks[x].t === 'str') { pyName = toks[x].v; break; }
      if (!q.parts.length || !pyName) return;
      sc.pyClass = pyName;
      fm.bindings.push({ pyName, member: pyName, line: toks[nameIdx].l, owner: sc.fn, targets: [{ name: q.parts[q.parts.length - 1], chain: q.parts.slice(0, -1), type: true }], range: null, isClass: true });
    }

    function onAmp(i, sc) {
      const prev = toks[i - 1];
      if (!prev || !(prev.v === '(' || prev.v === ',' || prev.v === '=' || prev.v === '{' || prev.v === 'return' || prev.v === '?' || prev.v === ':')) return;
      if (!toks[i + 1] || toks[i + 1].t !== 'id') return;
      const q = readQualName(i + 1);
      if (!q.parts.length) return;
      const nx = toks[q.end];
      if (nx && (nx.v === '(' || nx.v === '<' || nx.v === '[' || nx.v === '.' || nx.v === '->')) return;
      sc.fn.refs.push({ name: q.parts[q.parts.length - 1], chain: q.parts.slice(0, -1), line: toks[i].l, kind: 'ref', ti: i });
    }

    function onIdentInFn(i, sc) {
      const t = toks[i];
      const fn = sc.fn;
      P.ident(fn, t.v);
      const nx = toks[i + 1];
      if (nx && nx.v === '::' && !(toks[i - 1] && toks[i - 1].v === '::')) P.nsRoot(fn, t.v, memberAt(i + 2));
      // `auto x =` / `Type x =` / `Type x;` / `Type x{` local declarations
      if (nx && (nx.v === '=' || nx.v === ';' || nx.v === '{' || nx.v === '[') && i - 1 > sc.startTok) {
        const p = toks[i - 1];
        if ((p.t === 'id' && !EXPR_KW.has(p.v) && !NOT_FN.has(p.v)) || (p.t === 'id' && TYPEISH.has(p.v)) || p.v === '>' || p.v === '*' && toks[i - 2] && toks[i - 2].t === 'id' || p.v === '&' && toks[i - 2] && toks[i - 2].t === 'id') {
          if (p.t === 'id' || p.v === '>') fn.locals.set(t.v, p.t === 'id' ? p.v : 'var');
        }
      }
      // callback references: f(a, helper, b)
      const pv = toks[i - 1];
      if (pv && (pv.v === '(' || pv.v === ',') && nx && (nx.v === ',' || nx.v === ')') && !fn.locals.has(t.v) && !/^(true|false|nullptr|NULL|this)$/.test(t.v)) {
        fn.refs.push({ name: t.v, chain: [], line: t.l, kind: 'maybe', ti: i });
      }
      // `new Type(...)` / `new Type{...}` / `new Type;`
      if (t.v === 'new' && nx && nx.t === 'id') {
        const q = readQualName(i + 1);
        if (q.parts.length && !(toks[q.end] && toks[q.end].v === '(')) {
          fn.calls.push({ name: q.parts[q.parts.length - 1], chain: q.parts.slice(0, -1), sep: '::', line: t.l, argc: 0, ti: i, isNew: true });
        }
      }
      // brace construction of a type: Type{...} after return/=/(/,
      if (nx && nx.v === '{' && pv && (pv.v === 'return' || pv.v === '=' || pv.v === '(' || pv.v === ',' || pv.v === '::')) {
        if (/^[A-Z]/.test(t.v) || pv.v === '::') {
          const chain = [];
          let k = i;
          while (toks[k - 1] && toks[k - 1].v === '::' && toks[k - 2] && toks[k - 2].t === 'id') { chain.unshift(toks[k - 2].v); k -= 2; }
          fn.calls.push({ name: t.v, chain, sep: '::', line: t.l, argc: 0, ti: i, isNew: true, brace: true });
        }
      }
      if (t.v === 'using' && nx && nx.v === 'namespace') {
        const parts = [];
        for (let q = i + 2; toks[q] && toks[q].v !== ';'; q++) if (toks[q].t === 'id') parts.push(toks[q].v);
        if (parts.length) fm.usingNs.push(parts.join('::'));
      }
    }

    // ---------- main loop ----------
    for (let i = 0; i < N; i++) {
      const t = toks[i];
      const sc = top();
      if (sc.kind === 'fn' || sc.kind === 'fblock') {
        if (t.t === 'op') {
          switch (t.v) {
            case '{': scopes.push({ kind: 'fblock', fn: sc.fn, startTok: sc.startTok, ns: sc.ns, declStmt: false, pyClass: sc.pyClass }); break;
            case '}': {
              const s = scopes.pop();
              if (s.kind === 'fn') { s.fn.endLine = t.l; stmt = i + 1; }
              break;
            }
            case '(': onCallParen(i, sc); break;
            case '&': onAmp(i, sc); break;
            case ';': sc.declStmt = false; sc.pyClass = null; break;
            default: break;
          }
        } else if (t.t === 'id') {
          onIdentInFn(i, sc);
        } else if (t.t === 'str') {
          P.maybeFileRef(fm, t.v, t.l);
        } else if (t.t === 'pp') {
          handlePP(t);
        }
        continue;
      }
      // declaration level
      if (t.t === 'pp') { handlePP(t); if (stmt === i) stmt = i + 1; else stmt = i + 1; continue; }
      if (t.t === 'op') {
        if ((t.v === '(' || t.v === '[') && M[i] > i) { i = M[i]; continue; }
        if (t.v === '{') { openBlockDecl(i); continue; }
        if (t.v === '}') { closeBlockDecl(i); continue; }
        if (t.v === ';') {
          if (sc.kind !== 'init' && sc.kind !== 'block' && sc.kind !== 'enum') endDeclStatement(stmt, i);
          stmt = i + 1;
          continue;
        }
        if (t.v === ':' && sc.kind === 'class' && toks[i - 1] && /^(public|private|protected|signals|slots|Q_SLOTS|Q_SIGNALS)$/.test(toks[i - 1].v)) { stmt = i + 1; continue; }
      } else if (t.t === 'str' && (sc.kind === 'init' || sc.kind === 'file' || sc.kind === 'ns')) {
        P.maybeFileRef(fm, t.v, t.l);
      }
    }
    // close any dangling functions
    for (const s of scopes) if (s.kind === 'fn' && s.fn) s.fn.endLine = tk.lines;

    // lambda-bound bindings: the targets are the calls made inside the lambda
    // (namespace-qualified calls such as eustass::fn win over local helpers such as to_numpy)
    for (const bnd of fm.bindings) {
      if (bnd.targets.length || !bnd.range || !bnd.owner) continue;
      const [a, b] = bnd.range;
      const found = [];
      for (const c of bnd.owner.calls) {
        if (c.ti > a && c.ti < b && !c.macro) {
          const root = c.chain[0];
          if (root === 'std' || root === 'py' || root === 'pybind11' || root === 'nb') continue;
          if (c.sep === '.' || c.sep === '->') continue;
          found.push({ name: c.name, chain: c.chain.slice(), viaLambda: true });
        }
      }
      for (const r of bnd.owner.refs) {
        if (r.kind === 'ref' && r.ti > a && r.ti < b && r.chain.length) found.push({ name: r.name, chain: r.chain.slice(), viaLambda: true });
      }
      const qualified = found.filter((x) => x.chain.length);
      bnd.targets = qualified.length ? qualified : found;
    }
    // namespace roots from `using X = std::...` type alias symbols
    for (const s of fm.symbols) if (s.nsRootsInit) { for (const r of s.nsRootsInit) P.nsRoot(s, r); delete s.nsRootsInit; }
    return fm;
  }

  const C_EXTS = ['.c'];
  const CPP_EXTS = ['.cpp', '.cc', '.cxx', '.c++', '.hpp', '.hh', '.hxx', '.h++', '.ipp', '.tpp', '.inl', '.h', '.cu', '.cuh', '.mm', '.ino'];
  P.register({ id: 'c', name: 'C', short: 'C', color: '#6e7681', exts: C_EXTS, tok: 'c', parse: parseCFamily });
  P.register({ id: 'cpp', name: 'C++', short: 'C++', color: '#f34b7d', exts: CPP_EXTS, tok: 'cpp', parse: parseCFamily });
  P.register({ id: 'objc', name: 'Objective-C', short: 'OBJC', color: '#438eff', exts: [], tok: 'c', parse: parseCFamily });
  P.parseCFamily = parseCFamily;
})(typeof window !== 'undefined' ? window : globalThis);
