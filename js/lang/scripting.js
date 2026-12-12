/* GitFiler - parsers for scripting languages: Ruby, Lua, R, Julia, MATLAB, shell scripts and Perl.
 * Each one finds functions and methods (inside their classes, modules or packages), the calls and
 * function references in their bodies, imports (require / source / include / using / library / use) and
 * tests (RSpec, minitest, busted, testthat, @testset, bats, Test::More). Bodies come from keyword pairs
 * (def / function / do ... end) or from matched braces. js/analysis/resolve_script.js links them up. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const P = GF.parse;

  const words = (s) => new Set(s.trim().split(/\s+/));
  const isId = (t) => !!t && t.t === 'id';
  const touch = (a, b) => !!a && !!b && a.e === b.s;

  /** Per-file helpers shared by every parser below. */
  function setup(fm, src, lang) {
    const tk = GF.tok.tokenize(src, lang);
    fm.lines = tk.lines;
    const toks = tk.toks, N = toks.length;
    const M = GF.tok.matchBrackets(toks);
    const v = (i) => (i >= 0 && i < N ? toks[i].v : '');
    let modSym = null;
    const S = {
      tk, toks, N, M, v, src,
      /** End (exclusive) of the logical line from i: the next newline (or ';') outside brackets. */
      lineEnd(i, semis) {
        let k = i;
        for (; k < N; k++) {
          const t = toks[k];
          if (t.t === 'nl') break;
          if (t.t === 'op') {
            if ((t.v === '(' || t.v === '[' || t.v === '{') && M[k] > k) { k = M[k]; continue; }
            if (t.v === ';' && semis !== false) break;
          }
        }
        return k;
      },
      /** Index of the previous / next token that is not a line break. */
      prev(k) { k--; while (k >= 0 && toks[k].t === 'nl') k--; return k; },
      next(k) { k++; while (k < N && toks[k].t === 'nl') k++; return k; },
      sym(props) { return P.newSym(fm, props); },
      top(line) { return modSym || (modSym = P.moduleSym(fm, line)); },
      doc(line) { return P.doc(src, tk.comments, line); },
      /** Comment block right below a line (MATLAB / Julia style help text). */
      docBelow(line) {
        const out = [];
        let want = line + 1;
        for (const c of tk.comments) {
          if (c.l < want) continue;
          if (c.l > want) break;
          out.push(GF.tok.cleanComment(src.slice(c.s, c.e)));
          want = (c.el || c.l) + 1;
          if (out.length > 30) break;
        }
        const d = out.join('\n').trim();
        return d.length > 1200 ? d.slice(0, 1200) + '…' : d;
      },
      text(a, b, max) { return P.text(src, toks, a, b, max || 200); },
      call(owner, name, chain, sep, line, open, extra) {
        const c = { name, chain: chain || [], sep: sep || '.', line, argc: open >= 0 && v(open) === '(' && M[open] > open ? P.argCount(toks, M, open) : 0, ti: open };
        if (extra) Object.assign(c, extra);
        owner.calls.push(c);
        return c;
      },
      ref(owner, name, chain, line, kind, extra) {
        const r = { name, chain: chain || [], line, kind: kind || 'maybe' };
        if (extra) Object.assign(r, extra);
        owner.refs.push(r);
      },
      /** Receiver chain in front of the name at i over the given separators: a.b::c.name -> [a, b, c]. */
      chainBack(i, seps, sigils) {
        const chain = [];
        let k = i, sep = '';
        while (k >= 2 && seps.has(v(k - 1))) {
          if (!sep) sep = v(k - 1);
          const q = k - 2, pt = toks[q];
          if (pt.t === 'id') {
            let name = pt.v;
            k = q;
            if (sigils && q > 0 && toks[q - 1].t === 'op' && sigils.has(toks[q - 1].v) && touch(toks[q - 1], pt)) { name = toks[q - 1].v + name; k = q - 1; }
            chain.unshift(name);
            continue;
          }
          chain.unshift('<expr>'); // ) ] } "str" 1 or a line break: the value of an expression
          break;
        }
        return { chain, sep };
      },
      /** Parameters between ( at open and its match; nameOf(s, e) -> {name, opt, variadic, skip} | null. */
      params(open, nameOf) {
        const out = { names: [], min: 0, max: 0 };
        if (v(open) !== '(' || !(M[open] > open)) return out;
        let variadic = false;
        for (const [s, e] of P.splitTop(toks, M, open + 1, M[open], false)) {
          const r = nameOf(s, e);
          if (!r) continue;
          if (r.name) out.names.push(r.name);
          if (r.variadic) { variadic = true; continue; }
          if (r.skip) continue;
          out.max++;
          if (!r.opt) out.min++;
        }
        if (variadic) out.max = 99;
        return out;
      },
      /** Innermost ( enclosing token i (or -1). */
      enclosingParen(i, want) {
        for (let k = i - 1, n = 0; k >= 0 && n < 4000; k--, n++) {
          const t = toks[k];
          if (t.t !== 'op') continue;
          if ((t.v === ')' || t.v === ']' || t.v === '}') && M[k] >= 0 && M[k] < k) { k = M[k]; continue; }
          if ((t.v === (want || '(')) && M[k] > i) return k;
          if ((t.v === '(' || t.v === '[' || t.v === '{') && M[k] > i && !want) return -1;
        }
        return -1;
      },
      /** String argument at k or inside ( at k. */
      strArg(k) {
        if (v(k) === '(') k++;
        const t = toks[k];
        if (!t || t.t !== 'str' || /[#$]\{|\$\(/.test(t.v)) return null;
        const nx = toks[k + 1];
        if (nx && nx.t === 'op' && nx.l === t.l && !/^[),;\]}]$/.test(nx.v)) return null; // 'mod.' .. name / "x" + y
        return t.v;
      },
    };
    return S;
  }

  /** Blank out a range of the source, keeping newlines (line numbers stay right). */
  const blank = (s) => s.replace(/[^\n]/g, ' ');

  // ======================================================================= Ruby
  const RB_KW = words(`alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo
    rescue retry return self super then true undef unless until when while yield __method__ __FILE__ __LINE__ __dir__ BEGIN END`);
  const RB_EXPR = words('then do else begin and or not in when elsif if unless while until');
  const RB_NOARG = words('if unless while until and or then do rescue end in ensure else elsif when');
  const RB_IT = words('it specify example scenario its it_behaves_like include_examples');
  const RB_SPEC = words('describe context feature shared_examples shared_examples_for shared_context');
  const RB_VIS = words('private protected public module_function private_class_method public_class_method private_constant extend_self ruby2_keywords');
  const RB_SEP = new Set(['.', '&.', '::']);
  const RB_SIGIL = new Set(['@', '@@', '$']);
  const ASSIGN = /^([-+*\/%|&^]|\|\||&&|<<|>>|\*\*)?=$/;

  function parseRuby(fm, src) {
    src = src.replace(/^=begin\b[\s\S]*?^=end\b.*$/gm, blank);
    const endData = src.search(/^__END__\s*$/m);
    if (endData >= 0) src = src.slice(0, endData) + src.slice(endData).replace(/[^\n]/g, '');
    const S = setup(fm, src, 'ruby');
    const { toks, N, M, v } = S;
    const stack = []; // {k: def|class|module|sclass|block|test|spec, sym?, ns?, end?, desc?}
    const atDo = new Map(); // index of a `do` -> the entry it opens
    const topLocals = new Set();
    let loopHdr = false;
    const owner = (line) => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k].sym) return stack[k].sym; return S.top(line); };
    const fn = () => { for (let k = stack.length - 1; k >= 0; k--) { const e = stack[k]; if (e.k === 'def' || e.k === 'test') return e.sym; if (e.k === 'class' || e.k === 'module') return null; } return null; };
    const typeE = () => { for (let k = stack.length - 1; k >= 0; k--) { const e = stack[k]; if (e.k === 'class' || e.k === 'module') return e; } return null; };
    const singleton = () => { for (let k = stack.length - 1; k >= 0; k--) { const e = stack[k]; if (e.k === 'sclass') return true; if (e.k === 'class' || e.k === 'module' || e.k === 'def') return false; } return false; };
    const nsPath = () => { const out = []; for (const e of stack) if (e.ns) out.push(...e.ns.split('::')); return out; };
    const chainBefore = (i) => { const p = toks[i - 1]; return !!(p && p.t === 'op' && (p.v === '::' || p.v === '.')); };
    const pop = (line) => { const e = stack.pop(); if (e && e.sym && line > e.sym.endLine) e.sym.endLine = line; return e; };
    const isLocal = (n) => { const f = fn(); return f ? f.locals.has(n) : topLocals.has(n); };
    const addLocal = (n) => { const f = fn(); if (f) f.locals.set(n, 'var'); else topLocals.add(n); };
    const stmtStart = (i) => {
      const p = toks[i - 1];
      if (!p || p.t === 'nl') return true;
      if (p.t === 'op') return !/^([)\]}.:?]|&\.|::)$/.test(p.v);
      if (p.t === 'id') return RB_EXPR.has(p.v);
      return false;
    };
    const qual = (k) => {
      if (v(k) === '::') k++;
      if (!isId(toks[k])) return null;
      let name = toks[k].v;
      k++;
      while (v(k) === '::' && isId(toks[k + 1])) { name += '::' + toks[k + 1].v; k += 2; }
      return { name, end: k };
    };
    /** Index of the `do` / `{` that opens the block of a call starting at i (same line), or -1. */
    const blockOpen = (i) => {
      const le = S.lineEnd(i, false);
      let last = -1;
      for (let k = i + 1; k < le; k++) {
        const t = toks[k];
        if (t.t === 'op' && (t.v === '(' || t.v === '[') && M[k] > k) { k = M[k]; continue; }
        if (t.t === 'op' && t.v === '{' && M[k] > k) { last = k; k = M[k]; continue; }
        if (t.t === 'id' && t.v === 'do') last = k;
      }
      return last;
    };
    const openWith = (o, e) => { if (o < 0) return; if (v(o) === '{') { e.end = M[o]; stack.push(e); } else atDo.set(o, e); };
    function rbParam(s, e) {
      let q = s, star = '';
      if (/^(\*|\*\*|&)$/.test(v(q))) { star = v(q); q++; }
      if (!isId(toks[q])) return star === '*' ? { variadic: true } : star ? { skip: true } : null;
      const name = toks[q].v;
      if (star === '*') return { name: '*' + name, variadic: true };
      if (star) return { name: star + name, skip: true };
      if (v(q + 1) === ':' && touch(toks[q], toks[q + 1])) return { name, skip: true }; // keyword argument
      let opt = false;
      for (let x = q + 1; x < e; x++) if (v(x) === '=') { opt = true; break; }
      return { name, opt };
    }
    function parseDef(i) {
      const t = toks[i];
      let k = i + 1, recv = null;
      if (isId(toks[k]) && v(k + 1) === '.' && touch(toks[k], toks[k + 1]) && toks[k + 2] && toks[k + 2].l === t.l) { recv = toks[k].v; k += 2; }
      let name = '';
      if (isId(toks[k])) {
        name = toks[k].v;
        k++;
        if ((v(k) === '!' || v(k) === '?') && touch(toks[k - 1], toks[k])) { name += v(k); k++; } else if (v(k) === '=' && touch(toks[k - 1], toks[k]) && v(k + 1) === '(') { name += '='; k++; }
      } else {
        while (k < N && toks[k].t === 'op' && toks[k].v !== '(' && toks[k].l === t.l && name.length < 4) { name += toks[k].v; k++; }
      }
      if (!name) return i;
      let ps = { names: [], min: 0, max: 0 }, after = k;
      if (v(k) === '(' && M[k] > k) { ps = S.params(k, rbParam); after = M[k] + 1; } else if (k < N && toks[k].t !== 'nl' && v(k) !== ';' && v(k) !== '=') {
        const le = S.lineEnd(k);
        for (const [s, e] of P.splitTop(toks, M, k, le, false)) {
          const r = rbParam(s, e);
          if (!r) continue;
          if (r.name) ps.names.push(r.name);
          if (r.variadic) ps.max = 99; else if (!r.skip && ps.max < 99) { ps.max++; if (!r.opt) ps.min++; }
        }
        after = le;
      }
      const ty = typeE();
      const ns = nsPath();
      const kind = ty || recv ? (name === 'initialize' ? 'constructor' : 'method') : 'function';
      const s = S.sym({
        name, qname: (ns.length ? ns.join('::') + '.' : '') + name, kind, line: t.l, endLine: t.l,
        params: ps.names, minArgs: ps.min, maxArgs: ps.max, signature: S.text(i, Math.max(i, Math.min(after, N) - 1)), doc: S.doc(t.l),
        parent: ty ? ty.sym : null, cls: ty ? ty.sym : null, ns, isStatic: !!recv || singleton(),
        isTest: /^test_/.test(name) && !!ty && /Test|Spec/.test(ty.sym.name),
      });
      for (const p of ps.names) s.locals.set(p.replace(/^[*&]+/, ''), 'param');
      if (v(after) === '=' && toks[after].l === t.l) { // endless method: def x(a) = expr
        stack.push({ k: 'def', sym: s, end: S.lineEnd(after + 1) - 1 });
        return after;
      }
      stack.push({ k: 'def', sym: s });
      return after - 1;
    }
    function parseClass(i, kind) {
      const t = toks[i];
      if (kind === 'class' && (v(i + 1) === '<<' || (v(i + 1) === '<' && v(i + 2) === '<' && touch(toks[i + 1], toks[i + 2])))) { stack.push({ k: 'sclass' }); return v(i + 1) === '<<' ? i + 1 : i + 2; }
      const q = qual(i + 1);
      if (!q) { stack.push({ k: 'block' }); return i; }
      let k = q.end;
      const bases = [];
      if (kind === 'class' && v(k) === '<') { const b = qual(k + 1); if (b) { bases.push(b.name); k = b.end; } }
      const outer = nsPath();
      const parts = q.name.split('::');
      const name = parts[parts.length - 1];
      const s = S.sym({
        name, qname: outer.concat(parts).join('::'), kind: kind === 'class' ? 'class' : 'namespace', line: t.l, endLine: t.l, bases,
        doc: S.doc(t.l), signature: S.text(i, Math.max(i, k - 1)), ns: outer.concat(parts.slice(0, -1)), isTest: kind === 'class' && /(Test|Spec)$/.test(name),
      });
      stack.push({ k: kind, sym: s, ns: q.name });
      return k - 1;
    }
    /** Point = Struct.new(:x, :y) do ... end  /  Foo = Class.new(Base) { ... } */
    function structDef(i) {
      const t = toks[i];
      const what = v(i + 2);
      if (!/^(Struct|Class|Data|Module)$/.test(what) || v(i + 3) !== '.' || !/^(new|define)$/.test(v(i + 4))) return false;
      const outer = nsPath();
      const bases = what === 'Class' && v(i + 5) === '(' && isId(toks[i + 6]) ? [toks[i + 6].v] : [];
      const s = S.sym({ name: t.v, qname: outer.concat([t.v]).join('::'), kind: what === 'Module' ? 'namespace' : 'class', line: t.l, endLine: t.l, bases, ns: outer, signature: S.text(i, Math.max(i, S.lineEnd(i) - 1)) });
      if (what !== 'Class' && v(i + 5) === '(' && M[i + 5] > i + 5) for (let q = i + 6; q < M[i + 5]; q++) if (v(q) === ':' && isId(toks[q + 1])) s.fields.push({ name: toks[q + 1].v, type: '', line: t.l });
      openWith(blockOpen(i), { k: 'class', sym: s, ns: t.v });
      return true;
    }
    function specBlock(i, isIt) {
      const t = toks[i];
      let desc = '', k = i + 1;
      if (v(k) === '(') k++;
      if (toks[k] && toks[k].t === 'str') desc = toks[k].v;
      else if (isId(toks[k]) && /^[A-Z]/.test(toks[k].v)) { const q = qual(k); desc = q ? q.name : toks[k].v; } else if (v(k) === ':' && isId(toks[k + 1])) desc = ':' + toks[k + 1].v;
      const o = blockOpen(i);
      if (o < 0) return false;
      if (isIt) {
        const path = stack.filter((e) => e.desc).map((e) => e.desc);
        const name = (desc || t.v).replace(/\s+/g, ' ').slice(0, 80);
        const s = S.sym({ name, qname: path.concat([name]).join(' ').slice(0, 160), kind: 'test', line: t.l, endLine: t.l, isTest: true, signature: S.text(i, Math.max(i, o - 1), 160) });
        openWith(o, { k: 'test', sym: s });
      } else openWith(o, { k: 'spec', desc: (desc || t.v).replace(/\s+/g, ' ').slice(0, 60) });
      return true;
    }
    function ident(i, member) {
      const t = toks[i];
      let name = t.v, k = i + 1;
      if (v(k) === '!' && touch(t, toks[k]) && v(k + 1) !== '=') { name += '!'; k++; }
      const nx = v(k);
      const open = nx === '(' && touch(toks[k - 1], toks[k]) ? k : -1;
      if (member) {
        if (ASSIGN.test(nx)) return; // obj.attr = value
        const { chain, sep } = S.chainBack(i, RB_SEP, RB_SIGIL);
        S.call(owner(t.l), name, chain, sep || '.', t.l, open);
        return;
      }
      const pv = v(i - 1);
      if (/^[A-Z]/.test(name)) {
        if (nx === '.' || nx === '&.' || nx === '::') return; // receiver of a chain: the member records it
        if (open >= 0) { const { chain, sep } = S.chainBack(i, RB_SEP); S.call(owner(t.l), name, chain, sep || '::', t.l, open); return; }
        if (nx === '=' && stmtStart(i) && structDef(i)) return;
        if (nx === '=' && stmtStart(i) && !chainBefore(i) && !fn()) { // FORMATS = {...} inside a class / module: a constant of that scope
          const ty = typeE();
          (fm.rbConsts || (fm.rbConsts = [])).push({ name, ns: nsPath().join('::'), sym: ty ? ty.sym : null, line: t.l });
          return;
        }
        const { chain } = S.chainBack(i, new Set(['::']));
        S.ref(owner(t.l), name, chain, t.l, 'ref', { konst: true });
        return;
      }
      if (/^(require|require_relative|load|autoload|require_dependency)$/.test(name) && (stmtStart(i) || pv === '=')) {
        const le = S.lineEnd(k);
        for (let q = k; q < le; q++) {
          const st = toks[q];
          if (st.t !== 'str') continue;
          if (!/#\{/.test(st.v)) fm.imports.push({ kind: name === 'require_relative' ? 'relative' : name === 'autoload' ? 'autoload' : 'require', spec: st.v, line: t.l });
          break;
        }
        return;
      }
      if (/^attr(_accessor|_reader|_writer)?$/.test(name) && stmtStart(i)) {
        const ty = typeE();
        if (!ty) return;
        const le = S.lineEnd(k);
        for (let q = k; q < le; q++) if (v(q) === ':' && isId(toks[q + 1])) ty.sym.fields.push({ name: toks[q + 1].v, type: '', line: t.l });
        return;
      }
      if (/^(include|extend|prepend)$/.test(name) && stmtStart(i)) {
        const le = S.lineEnd(k);
        const ty = typeE();
        for (let q = k; q < le; q++) {
          if (v(q) === '(' || v(q) === ',') continue;
          const m = qual(q);
          if (!m || !/^[A-Z]/.test(m.name)) break;
          if (ty) (ty.sym.mixins || (ty.sym.mixins = [])).push(m.name);
          else S.ref(owner(t.l), m.name.split('::').pop(), m.name.split('::').slice(0, -1), t.l, 'ref', { konst: true });
          q = m.end - 1;
        }
        return le - 1;
      }
      if (RB_VIS.has(name) && stmtStart(i)) return i;
      if (stmtStart(i) && (RB_IT.has(name) || RB_SPEC.has(name) || (name === 'test' && !fn()))) {
        if (specBlock(i, !RB_SPEC.has(name))) return;
      }
      if (name === 'define_method' && stmtStart(i)) {
        let q = k;
        if (v(q) === '(') q++;
        if (v(q) === ':' && isId(toks[q + 1])) {
          const mname = toks[q + 1].v, ty = typeE(), ns = nsPath();
          const s = S.sym({ name: mname, qname: (ns.length ? ns.join('::') + '.' : '') + mname, kind: ty ? 'method' : 'function', line: t.l, endLine: t.l, parent: ty ? ty.sym : null, cls: ty ? ty.sym : null, ns });
          openWith(blockOpen(i), { k: 'def', sym: s });
          return;
        }
      }
      if (/^(method|instance_method|send|public_send|__send__|try)$/.test(name)) {
        let q = k;
        if (v(q) === '(') q++;
        if (v(q) === ':' && isId(toks[q + 1]) && touch(toks[q], toks[q + 1])) {
          if (name === 'method' || name === 'instance_method') S.ref(owner(t.l), toks[q + 1].v, [], t.l, 'maybe');
          else S.call(owner(t.l), toks[q + 1].v, [], '.', t.l, -1, { bare: true });
          return;
        }
      }
      if (ASSIGN.test(nx)) { addLocal(name); return; }
      if (nx === ',' && stmtStart(i)) { // a, b = ...
        let q = i;
        const names = [];
        while (isId(toks[q]) && v(q + 1) === ',') { names.push(toks[q].v); q += 2; }
        if (isId(toks[q]) && v(q + 1) === '=') { names.push(toks[q].v); for (const n of names) addLocal(n); return; }
      }
      if (open >= 0) { S.call(owner(t.l), name, [], '.', t.l, open); return; }
      if (isLocal(name)) return;
      const nt = toks[k];
      const argStart = nt && nt.l === t.l && !touch(toks[k - 1], nt) && (nt.t === 'str' || nt.t === 'num' || (nt.t === 'id' && !RB_NOARG.has(nt.v)) ||
        (nt.t === 'op' && /^(:|@|@@|\$|\[|->|::|-|\*|&)$/.test(nt.v) && touch(nt, toks[k + 1])));
      if (argStart && (stmtStart(i) || /^(=|\(|,|\|\||&&|return|\?|:)$/.test(pv))) {
        const le = S.lineEnd(k);
        let argc = 1;
        for (let q = k; q < le; q++) {
          if ((v(q) === '(' || v(q) === '[' || v(q) === '{') && M[q] > q) { q = M[q]; continue; }
          if (v(q) === 'do' || v(q) === 'if' || v(q) === 'unless') break;
          if (v(q) === ',') argc++;
        }
        S.call(owner(t.l), name, [], '.', t.l, -1, { argc, noParen: true });
        return;
      }
      // a bare name: a method call when it names a method in scope (the resolver decides; never "unresolved")
      S.call(owner(t.l), name, [], '.', t.l, -1, { bare: true });
    }

    for (let i = 0; i < N; i++) {
      while (stack.length && stack[stack.length - 1].end != null && i > stack[stack.length - 1].end) pop(toks[i - 1].l);
      const t = toks[i];
      if (t.t === 'nl') { loopHdr = false; continue; }
      if (t.t === 'str') { P.maybeFileRef(fm, t.v, t.l); continue; }
      if (t.t === 'op') {
        if (t.v === ';') loopHdr = false;
        else if (t.v === '|' && (v(i - 1) === 'do' || v(i - 1) === '{')) { // block parameters
          let k = i + 1;
          for (; k < N && v(k) !== '|' && toks[k].t !== 'nl'; k++) if (isId(toks[k])) addLocal(toks[k].v);
          i = k;
        }
        continue;
      }
      if (t.t !== 'id') continue;
      const pv = v(i - 1);
      if (pv === ':' && touch(toks[i - 1], t)) { // :symbol, but not the colon of a ternary written a ?b:c
        const pp = toks[i - 2];
        if (!pp || !touch(pp, toks[i - 1]) || (pp.t === 'op' && /^([(\[{,=|!]|=>|&&|\|\||<<)$/.test(pp.v)) || pp.t === 'nl') continue;
      }
      if (v(i + 1) === ':' && touch(t, toks[i + 1]) && !touch(toks[i + 1], toks[i + 2])) continue; // key: value
      const member = pv === '.' || pv === '&.' || (pv === '::' && /^[a-z_]/.test(t.v));
      if (!member && pv !== 'def' && pv !== 'alias') {
        switch (t.v) {
          case 'def': i = parseDef(i); continue;
          case 'class': i = parseClass(i, 'class'); continue;
          case 'module': i = parseClass(i, 'module'); continue;
          case 'end':
            if (stack.length && stack[stack.length - 1].end == null) pop(t.l);
            continue;
          case 'do':
            if (loopHdr) { loopHdr = false; continue; }
            stack.push(atDo.get(i) || { k: 'block' });
            continue;
          case 'for':
            if (stmtStart(i)) {
              stack.push({ k: 'block' });
              loopHdr = true;
              for (let q = i + 1; q < N && v(q) !== 'in' && toks[q].t !== 'nl'; q++) if (isId(toks[q])) addLocal(toks[q].v);
            }
            continue;
          case 'if': case 'unless': case 'while': case 'until': case 'case': case 'begin':
            if (stmtStart(i)) { stack.push({ k: 'block' }); if (t.v === 'while' || t.v === 'until') loopHdr = true; }
            continue;
        }
      }
      if (!member && RB_KW.has(t.v)) {
        if (t.v === 'defined?') { const o = v(i + 1) === '(' ? i + 1 : -1; if (o > 0 && M[o] > o) i = M[o]; else i = S.lineEnd(i) - 1; continue; }
        if (t.v === 'super') { const f = fn(); if (f) S.call(f, f.name, ['super'], '.', t.l, v(i + 1) === '(' ? i + 1 : -1); }
        continue;
      }
      if (pv === 'def' || pv === 'alias') continue;
      const to = ident(i, member);
      if (to > i) i = to;
    }
    while (stack.length) pop(fm.lines);
    return fm;
  }

  // ======================================================================= Lua
  const LUA_KW = words('and break do else elseif end false for function goto if in local nil not or repeat return then true until while');
  const LUA_SEP = new Set(['.', ':']);
  const LUA_TEST = words('it test spec pending');

  function parseLua(fm, src) {
    const S = setup(fm, src, 'lua');
    const { toks, N, M, v } = S;
    const stack = []; // {k: fn|block|repeat, sym?}
    const tables = new Map(); // table name -> {line, sym}
    const topLocals = new Set();
    const owner = (line) => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k].sym) return stack[k].sym; return S.top(line); };
    const fn = () => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k].sym) return stack[k].sym; return null; };
    const isLocal = (n) => { const f = fn(); return f ? f.locals.has(n) : topLocals.has(n); };
    const isLocalAny = (n) => topLocals.has(n) || stack.some((e) => e.sym && e.sym.locals.has(n));
    const addLocal = (n) => { const f = fn(); if (f) f.locals.set(n, 'var'); else topLocals.add(n); };
    const pop = (line) => {
      const e = stack.pop();
      if (e && e.sym) {
        if (line > e.sym.endLine) e.sym.endLine = line;
        const p = e.sym.parent;
        if (p && line > p.endLine) p.endLine = line;
      }
    };
    const container = (name, line) => {
      let c = tables.get(name);
      if (!c) tables.set(name, (c = { line }));
      if (!c.sym) c.sym = S.sym({ name, qname: name, kind: 'namespace', line: c.line, endLine: line });
      return c.sym;
    };
    /** Name of the table constructor ({ ... }) that encloses token q: X = { ... } / local X = { ... } */
    const tableOf = (q) => {
      const o = S.enclosingParen(q + 1, '{');
      if (o < 1 || v(S.prev(o)) !== '=') return null;
      let k = S.prev(S.prev(o));
      if (!isId(toks[k])) return null;
      const parts = [toks[k].v];
      while ((v(k - 1) === '.' || v(k - 1) === ':') && isId(toks[k - 2])) { parts.unshift(toks[k - 2].v); k -= 2; }
      return parts.join('.');
    };
    function lfunc(i) {
      const t = toks[i];
      let k = i + 1, name = null, owners = [], sep = '.', isLocalFn = v(i - 1) === 'local', test = null;
      if (isId(toks[k])) {
        const parts = [toks[k].v];
        k++;
        while ((v(k) === '.' || v(k) === ':') && isId(toks[k + 1])) { sep = v(k); parts.push(toks[k + 1].v); k += 2; }
        name = parts.pop();
        owners = parts;
      } else if (v(i - 1) === '=' && isId(toks[i - 2])) {
        // name = function / local name = function / M.name = function / { name = function ... }
        let q = i - 2;
        const parts = [toks[q].v];
        while ((v(q - 1) === '.' || v(q - 1) === ':') && isId(toks[q - 2])) { parts.unshift(toks[q - 2].v); q -= 2; }
        name = parts.pop();
        owners = parts;
        const pq = v(S.prev(q));
        if (pq === 'local') isLocalFn = true;
        else if (!owners.length && (pq === ',' || pq === '{' || pq === ';')) { const tb = tableOf(q); if (tb) owners = tb.split('.'); else name = null; }
      } else {
        // it("does x", function() ... end)
        const o = S.enclosingParen(i);
        if (o > 0 && isId(toks[o - 1]) && LUA_TEST.has(toks[o - 1].v) && toks[o + 1] && toks[o + 1].t === 'str') test = toks[o + 1].v;
      }
      const open = v(k) === '(' ? k : -1;
      const ps = open >= 0 ? S.params(open, (s) => (isId(toks[s]) ? { name: toks[s].v, opt: true } : v(s) === '...' ? { name: '...', variadic: true } : null)) : { names: [], min: 0, max: 0 };
      const after = open >= 0 && M[open] > open ? M[open] : k - 1;
      if (!name && !test) { stack.push({ k: 'fn' }); return after; } // anonymous: its calls belong to the enclosing function
      let s;
      if (test) s = S.sym({ name: test.slice(0, 80), qname: test.slice(0, 160), kind: 'test', isTest: true, line: t.l, endLine: t.l, signature: S.text(i, after) });
      else {
        const parent = owners.length ? container(owners.join('.'), t.l) : null;
        s = S.sym({
          name, qname: owners.length ? owners.join('.') + sep + name : name, kind: parent ? 'method' : 'function', line: t.l, endLine: t.l,
          params: ps.names, minArgs: 0, maxArgs: ps.max, signature: S.text(i, after), doc: S.doc(t.l), parent, cls: parent,
          isStatic: !!parent && sep !== ':', exported: !isLocalFn,
        });
        if (sep === ':') s.locals.set('self', 'param');
      }
      for (const p of ps.names) s.locals.set(p, 'param');
      stack.push({ k: 'fn', sym: s });
      return after;
    }
    for (let i = 0; i < N; i++) {
      const t = toks[i];
      if (t.t === 'str') { P.maybeFileRef(fm, t.v, t.l); continue; }
      if (t.t !== 'id') continue;
      const pv = v(i - 1), nx = v(i + 1);
      const member = pv === '.' || pv === ':';
      if (!member) {
        switch (t.v) {
          case 'function': i = lfunc(i); continue;
          case 'if': case 'do': stack.push({ k: 'block' }); continue;
          case 'repeat': stack.push({ k: 'repeat' }); continue;
          case 'until': if (stack.length && stack[stack.length - 1].k === 'repeat') stack.pop(); continue;
          case 'end': if (stack.length && stack[stack.length - 1].k !== 'repeat') pop(t.l); continue;
          case 'local':
            if (nx !== 'function') for (let q = i + 1; q < N && isId(toks[q]); q += 2) { addLocal(toks[q].v); if (v(q + 1) === '<') q += 3; if (v(q + 1) !== ',') break; }
            if (nx !== 'function' && isId(toks[i + 1]) && v(i + 2) === '=' && isId(toks[i + 3])) {
              let q = i + 3;
              const parts = [toks[q].v];
              while ((v(q + 1) === '.' || v(q + 1) === ':') && isId(toks[q + 2])) { parts.push(toks[q + 2].v); q += 2; }
              const after = toks[q + 1];
              if (parts.length > 1 && (!after || after.t === 'nl' || after.v === ';')) (fm.luaAlias || (fm.luaAlias = Object.create(null)))[toks[i + 1].v] = parts;
            }
            continue;
          case 'for':
            for (let q = i + 1; q < N && isId(toks[q]); q += 2) { addLocal(toks[q].v); if (v(q + 1) !== ',') break; }
            continue;
          case 'return':
            if (!stack.length && isId(toks[i + 1]) && (!toks[i + 2] || toks[i + 2].t === 'nl' || v(i + 2) === ';')) fm.luaReturn = toks[i + 1].v;
            continue;
          case 'require': {
            const spec = S.strArg(i + 1);
            if (spec) fm.imports.push({ kind: 'require', spec, line: t.l });
            continue;
          }
        }
        if (LUA_KW.has(t.v)) continue;
        if (nx === '=' && v(i + 2) !== '=') {
          const r = v(i + 2);
          if ((r === '{' || r === 'setmetatable' || r === 'class' || r === 'Class') && !tables.has(t.v) && (pv !== '.' && pv !== ':')) tables.set(t.v, { line: t.l });
          if (r === 'require') { const spec = S.strArg(i + 3); if (spec) fm.bindings.push({ name: t.v, spec, line: t.l }); }
          if (!stack.length && pv !== 'local') { /* global assignment */ } else if (pv !== 'local' && !isLocal(t.v)) { /* assignment to an outer variable */ }
          continue;
        }
      }
      const nt = toks[i + 1];
      if (nt && nt.l === t.l && (nt.v === '(' || nt.t === 'str' || (nt.v === '{' && !member)) && !(nt.v === '(' && !touch(t, nt) && v(i - 1) === 'function')) {
        const { chain, sep } = S.chainBack(i, LUA_SEP);
        const extra = nt.v === '(' ? {} : { argc: 1 };
        if (!chain.length && isLocalAny(t.v)) extra.local = true;
        S.call(owner(t.l), t.v, chain, sep || '.', t.l, nt.v === '(' ? i + 1 : -1, extra);
        continue;
      }
      // a function handed over as a value: pcall(f, x) / table.sort(t, cmp) / { handler = M.on_event }
      if (!/^[,)}\]]$/.test(nx) && !(nx === '' || toks[i + 1].t === 'nl')) continue;
      const { chain } = S.chainBack(i, LUA_SEP);
      const start = i - chain.length * 2;
      if (!/^[(,=]$/.test(v(start - 1)) && v(start - 1) !== 'return') continue;
      if (!chain.length && isLocal(t.v)) continue;
      S.ref(owner(t.l), t.v, chain, t.l, 'maybe');
    }
    while (stack.length) pop(fm.lines);
    return fm;
  }

  // ======================================================================= Julia
  const JL_KW = words(`abstract baremodule begin break catch const continue do else elseif end export false finally for function global if
    import in isa let local macro module mutable new outer primitive quote return struct true try type using where while nothing missing`);
  const JL_SEP = new Set(['.']);

  function parseJulia(fm, src) {
    const S = setup(fm, src, 'julia');
    const { toks, N, M, v } = S;
    const stack = []; // {k: fn|module|struct|block|test, sym?, ns?, br, end?}
    const br = []; // indices of open brackets
    const atBlock = new Map(); // index of begin/for/let after @testset -> test entry
    const inBr = () => (br.length ? br[br.length - 1] : -1);
    const owner = (line) => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k].sym) return stack[k].sym; return S.top(line); };
    const fn = () => { for (let k = stack.length - 1; k >= 0; k--) { const e = stack[k]; if (e.k === 'fn' && e.sym || e.k === 'test') return e.sym; } return null; };
    const structE = () => { const e = stack[stack.length - 1]; return e && e.k === 'struct' ? e : null; };
    const nsPath = () => stack.filter((e) => e.ns).map((e) => e.ns);
    const pop = (line) => { const e = stack.pop(); if (e && e.sym && line > e.sym.endLine) e.sym.endLine = line; };
    const stmtStart = (i) => {
      const p = toks[i - 1];
      if (!p || p.t === 'nl' || p.v === ';') return true;
      // @inline f(x) = ... / const f = ...
      if (isId(p) && toks[i - 2] && toks[i - 2].v === '@' && touch(toks[i - 2], p)) return stmtStart(i - 2);
      return false;
    };
    const jparam = (s, e) => {
      if (v(s) === ';') return null;
      if (!isId(toks[s])) return v(s) === '::' ? { skip: true } : null;
      let opt = false, va = false;
      for (let q = s + 1; q < e; q++) { if (v(q) === '=') opt = true; if (v(q) === '...') va = true; }
      return va ? { name: toks[s].v + '...', variadic: true } : { name: toks[s].v, opt };
    };
    /** Parameter list that may contain ; keyword arguments: f(a, b; k=1) */
    const jparams = (open) => {
      const ps = S.params(open, jparam);
      if (M[open] > open) for (let q = open + 1; q < M[open]; q++) if (v(q) === ';') { // keyword args do not count
        let max = 0, min = 0;
        for (const [s, e] of P.splitTop(toks, M, open + 1, q, false)) { const r = jparam(s, e); if (r && !r.skip) { if (r.variadic) { max = 99; continue; } max++; if (!r.opt) min++; } }
        ps.max = Math.max(max, ps.max === 99 ? 99 : 0) || max; ps.min = min;
        break;
      }
      return ps;
    };
    function mkFn(i, nameTok, parts, name, open, kind, end) {
      const t = toks[i];
      const ps = open >= 0 ? jparams(open) : { names: [], min: 0, max: 0 };
      const st = structE();
      const ns = nsPath();
      const isCtor = st && st.sym.name === name;
      const s = S.sym({
        name, qname: (parts.length ? parts.join('.') + '.' : ns.length ? ns.join('.') + '.' : '') + name, kind: isCtor ? 'constructor' : kind, line: t.l, endLine: t.l,
        params: ps.names, minArgs: ps.min, maxArgs: ps.max, signature: S.text(i, Math.max(i, Math.min(N - 1, open >= 0 && M[open] > open ? M[open] : nameTok))),
        doc: S.doc(t.l), parent: isCtor ? st.sym : null, cls: isCtor ? st.sym : null, ns, extends: parts.length ? parts.join('.') : null,
      });
      for (const p of ps.names) s.locals.set(p.replace(/\.\.\.$/, ''), 'param');
      if (open >= 0 && M[open] > open) {
        const le = S.lineEnd(M[open] + 1);
        for (let q = M[open] + 1; q < le; q++) {
          if (v(q) !== 'where') continue;
          for (let r = q + 1; r < le && v(r) !== '='; r++) if (isId(toks[r]) && /^(where|\{|,)$/.test(v(r - 1))) s.locals.set(toks[r].v, 'type');
          break;
        }
      }
      const e = { k: 'fn', sym: s, br: inBr() };
      if (end != null) e.end = end;
      stack.push(e);
      return s;
    }
    function jfunc(i) {
      const t = toks[i];
      const isMacro = t.v === 'macro';
      let k = i + 1;
      if (!isId(toks[k])) { stack.push({ k: 'fn', br: inBr() }); return v(k) === '(' && M[k] > k ? M[k] : i; } // anonymous / functor
      const parts = [toks[k].v];
      k++;
      while (v(k) === '.' && touch(toks[k - 1], toks[k])) {
        if (v(k + 1) === ':' && toks[k + 2]) { parts.push(v(k + 2)); k += 3; break; } // Base.:+
        if (!isId(toks[k + 1])) break;
        parts.push(toks[k + 1].v);
        k += 2;
      }
      const name = (isMacro ? '@' : '') + parts.pop();
      if (v(k) === '{' && M[k] > k) k = M[k] + 1;
      const open = v(k) === '(' ? k : -1;
      mkFn(i, k - 1, parts, name, open, isMacro ? 'macro' : 'function');
      return open >= 0 && M[open] > open ? M[open] : k - 1;
    }
    /** f(x) = expr  /  Base.show(io::IO, p::P) = ...  /  f(x)::T where {T} = ... */
    function shortDef(i) {
      let k = i + 1;
      const parts = [toks[i].v];
      while (v(k) === '.' && touch(toks[k - 1], toks[k]) && isId(toks[k + 1])) { parts.push(toks[k + 1].v); k += 2; }
      if (v(k) === '.' && v(k + 1) === ':' && toks[k + 2]) { parts.push(v(k + 2)); k += 3; }
      if (v(k) === '{' && M[k] > k && touch(toks[k - 1], toks[k])) k = M[k] + 1;
      if (v(k) !== '(' || !touch(toks[k - 1], toks[k]) || !(M[k] > k)) return -1;
      const open = k;
      let q = M[k] + 1;
      const le = S.lineEnd(q);
      for (; q < le; q++) {
        if (v(q) === '=') break;
        if ((v(q) === '(' || v(q) === '{' || v(q) === '[') && M[q] > q) { q = M[q]; continue; }
        if (!(v(q) === '::' || v(q) === 'where' || isId(toks[q]) || v(q) === '.' || v(q) === '<' || v(q) === ':')) return -1;
      }
      if (v(q) !== '=') return -1;
      const name = parts.pop();
      mkFn(i, open - 1, parts, name, open, 'function', S.lineEnd(q + 1) - 1);
      return q;
    }
    function jtype(i, kind) {
      const t = toks[i];
      let k = i + 1;
      if (t.v === 'abstract' || t.v === 'primitive') k++; // abstract type X ... end
      if (!isId(toks[k])) { stack.push({ k: 'block', br: inBr() }); return i; }
      const name = toks[k].v;
      k++;
      if (v(k) === '{' && M[k] > k) k = M[k] + 1;
      const bases = [];
      if (v(k) === '<:' || (v(k) === '<' && v(k + 1) === ':')) {
        k += v(k) === '<:' ? 1 : 2;
        if (isId(toks[k])) { let b = toks[k].v; k++; while (v(k) === '.' && isId(toks[k + 1])) { b += '.' + toks[k + 1].v; k += 2; } bases.push(b); }
      }
      const ns = nsPath();
      const s = S.sym({ name, qname: (ns.length ? ns.join('.') + '.' : '') + name, kind, line: t.l, endLine: t.l, bases, ns, doc: S.doc(t.l), signature: S.text(i, Math.max(i, k - 1)) });
      stack.push({ k: 'struct', sym: s, br: inBr() });
      return k - 1;
    }
    function jimport(i) {
      const t = toks[i];
      const le = S.lineEnd(i + 1);
      let k = i + 1;
      while (k < le) {
        let rel = 0;
        while (v(k) === '.' || v(k) === '..') { rel += v(k).length; k++; }
        if (!isId(toks[k])) { k++; continue; }
        const parts = [toks[k].v];
        k++;
        while (v(k) === '.' && isId(toks[k + 1])) { parts.push(toks[k + 1].v); k += 2; }
        const im = { kind: t.v, spec: parts.join('.'), rel, line: t.l };
        if (v(k) === ':') {
          im.names = [];
          for (k++; k < le; k++) if (isId(toks[k]) && v(k - 1) !== 'as') im.names.push(toks[k].v);
        }
        if (v(k) === 'as' && isId(toks[k + 1])) { im.alias = toks[k + 1].v; k += 2; }
        fm.imports.push(im);
        if (v(k) === ',') k++;
        else if (!im.names) k++;
      }
      return le - 1;
    }
    for (let i = 0; i < N; i++) {
      while (stack.length && stack[stack.length - 1].end != null && i > stack[stack.length - 1].end) pop(toks[i - 1].l);
      const t = toks[i];
      if (t.t === 'op') {
        if ((t.v === '(' || t.v === '[' || t.v === '{') && M[i] > i) br.push(i);
        else if ((t.v === ')' || t.v === ']' || t.v === '}') && M[i] >= 0 && M[i] < i) { while (br.length && br[br.length - 1] !== M[i]) br.pop(); br.pop(); }
        continue;
      }
      if (t.t === 'str') { P.maybeFileRef(fm, t.v, t.l); continue; }
      if (t.t !== 'id') continue;
      const pv = v(i - 1);
      const member = pv === '.' && touch(toks[i - 1], t) && !(v(i - 2) === '.');
      if (pv === ':' && touch(toks[i - 1], t) && !touch(toks[i - 2], toks[i - 1])) continue; // :symbol
      if (pv === '@' && touch(toks[i - 1], t)) { // macro call
        if (t.v === 'testset') {
          let k = i + 1;
          const desc = toks[k] && toks[k].t === 'str' ? toks[k].v : 'testset';
          const le = S.lineEnd(k, false);
          for (; k < le; k++) if (/^(begin|for|let)$/.test(v(k))) break;
          if (k < le) {
            const s = S.sym({ name: desc.slice(0, 80), qname: desc.slice(0, 160), kind: 'test', isTest: true, line: t.l, endLine: t.l });
            atBlock.set(k, { k: 'test', sym: s, br: inBr() });
          }
          continue;
        }
        const { chain } = S.chainBack(i - 1, JL_SEP);
        S.call(owner(t.l), '@' + t.v, chain, '.', t.l, v(i + 1) === '(' && touch(t, toks[i + 1]) ? i + 1 : -1, { macro: true });
        continue;
      }
      if (!member) {
        switch (t.v) {
          case 'function': case 'macro': i = jfunc(i); continue;
          case 'module': case 'baremodule': {
            const name = v(i + 1);
            const ns = nsPath();
            const s = S.sym({ name, qname: ns.concat([name]).join('.'), kind: 'namespace', line: t.l, endLine: t.l, ns, doc: S.doc(t.l) });
            (fm.modules || (fm.modules = [])).push(ns.concat([name]).join('.'));
            stack.push({ k: 'module', sym: s, ns: name, br: inBr() });
            i++;
            continue;
          }
          case 'struct': i = jtype(i, 'struct'); continue;
          case 'abstract': case 'primitive': if (v(i + 1) === 'type') { i = jtype(i, 'interface'); continue; } break;
          case 'mutable': continue;
          case 'quote': case 'let': case 'try': case 'do': case 'while':
            stack.push(atBlock.get(i) || { k: 'block', br: inBr() });
            continue;
          case 'begin':
            if (inBr() >= 0 && v(inBr()) === '[') continue; // a[begin]
            stack.push(atBlock.get(i) || { k: 'block', br: inBr() });
            continue;
          case 'for': case 'if': {
            const b = inBr();
            if (b >= 0) { // generators / comprehensions: [f(x) for x in xs if p(x)]
              if (t.v === 'for' && i > b + 1) { const f = fn(); for (let q = i + 1; q < N && isId(toks[q]) && f; q += 2) { f.locals.set(toks[q].v, 'var'); if (v(q + 1) !== ',') break; } continue; }
              if (t.v === 'if') { let gen = false; for (let q = b + 1; q < i; q++) { if (v(q) === 'for') { gen = true; break; } if ((v(q) === '(' || v(q) === '[' || v(q) === '{') && M[q] > q && M[q] < i) q = M[q]; } if (gen) continue; }
            }
            if (t.v === 'for') for (let q = i + 1; q < N && isId(toks[q]) && fn(); q += 2) { fn().locals.set(toks[q].v, 'var'); if (v(q + 1) !== ',') break; }
            stack.push(atBlock.get(i) || { k: 'block', br: b });
            continue;
          }
          case 'end': {
            const top = stack[stack.length - 1];
            if (top && top.end == null && top.br === inBr()) pop(t.l);
            continue;
          }
          case 'using': case 'import': i = jimport(i); continue;
          case 'export': {
            const le = S.lineEnd(i + 1);
            for (let q = i + 1; q < le; q++) if (isId(toks[q])) fm.exports.push({ name: toks[q].v, line: t.l });
            i = le - 1;
            continue;
          }
          case 'include':
            if (v(i + 1) === '(') { const spec = S.strArg(i + 1); if (spec) fm.imports.push({ kind: 'include', spec, line: t.l }); i = M[i + 1] > i ? M[i + 1] : i; continue; }
            break;
        }
        if (JL_KW.has(t.v)) continue;
        const st = structE();
        if (st && stmtStart(i) && (v(i + 1) === '::' || toks[i + 1] && toks[i + 1].t === 'nl' || v(i + 1) === '=' && v(i + 2) !== '=')) { st.sym.fields.push({ name: t.v, type: v(i + 1) === '::' ? v(i + 2) : '', line: t.l }); continue; }
        if (stmtStart(i) && (v(i + 1) === '(' || v(i + 1) === '.' || v(i + 1) === '{')) { const q = shortDef(i); if (q >= 0) { i = q; continue; } }
      }
      const nx = v(i + 1);
      if ((nx === '(' && touch(t, toks[i + 1])) || (nx === '.' && v(i + 2) === '(' && touch(t, toks[i + 1]) && touch(toks[i + 1], toks[i + 2]))) {
        const { chain, sep } = S.chainBack(i, JL_SEP);
        S.call(owner(t.l), t.v, chain, sep || '.', t.l, nx === '(' ? i + 1 : i + 2);
        continue;
      }
      if (!member && nx === '=' && v(i + 2) !== '=') { const f = fn(); if (f) f.locals.set(t.v, 'var'); continue; }
      // functions as values: map(f, xs) / x |> f / foreach(println, xs)
      if (!member && (/^[(,]$/.test(pv) && /^[,)]$/.test(nx) || pv === '|>' || pv === '∘' || nx === '∘')) {
        const f = fn();
        if (!(f && f.locals.has(t.v))) S.ref(owner(t.l), t.v, [], t.l, 'maybe');
      }
    }
    while (stack.length) pop(fm.lines);
    return fm;
  }

  // ======================================================================= MATLAB
  const ML_BLOCK = words('if for parfor while switch try spmd');
  const ML_CBLOCK = words('properties methods events enumeration');
  const ML_KW = words('if elseif else end for parfor while switch case otherwise try catch function return break continue global persistent classdef spmd');

  function parseMatlab(fm, src) {
    const S = setup(fm, src, 'matlab');
    const { toks, N, M, v } = S;
    const isClassFile = /^\s*classdef\b/m.test(src);
    const stmtStart = (i) => { const p = toks[i - 1]; return !p || p.t === 'nl' || p.v === ';' || p.v === ','; };
    // functions close with `end` only if the file says so: count block openers and ends outside brackets
    let depth = 0, nOpen = 0, nFn = 0, nEnd = 0;
    for (let i = 0; i < N; i++) {
      const t = toks[i];
      if (t.t === 'op') { if (/^[([{]$/.test(t.v)) depth++; else if (/^[)\]}]$/.test(t.v)) depth = Math.max(0, depth - 1); continue; }
      if (t.t !== 'id' || depth || v(i - 1) === '.') continue;
      if (t.v === 'function') { nOpen++; nFn++; } else if (ML_BLOCK.has(t.v) || t.v === 'classdef' || (isClassFile && ML_CBLOCK.has(t.v) && stmtStart(i)) || (t.v === 'arguments' && stmtStart(i) && (toks[i + 1] && toks[i + 1].t === 'nl' || v(i + 1) === '('))) nOpen++;
      else if (t.v === 'end') nEnd++;
    }
    const fnEnds = nEnd > nOpen - nFn;
    const stack = []; // {k: fn|class|cblock|block, sym?, attrs?}
    const br = [];
    const topLocals = new Set();
    const owner = (line) => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k].sym) return stack[k].sym; return S.top(line); };
    const fn = () => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k].k === 'fn') return stack[k].sym || null; return null; };
    const classE = () => stack.find((e) => e.k === 'class') || null;
    const cblockE = () => { const e = stack[stack.length - 1]; return e && e.k === 'cblock' ? e : null; };
    const isLocal = (n) => { const f = fn(); return f ? f.locals.has(n) : topLocals.has(n); };
    const addLocal = (n) => { const f = fn(); if (f) f.locals.set(n, 'var'); else topLocals.add(n); };
    const pop = (line) => { const e = stack.pop(); if (e && e.sym && line > e.sym.endLine) e.sym.endLine = line; };
    function mfunc(i) {
      const t = toks[i];
      if (!fnEnds) while (stack.length && stack[stack.length - 1].k === 'fn') pop(t.l - 1);
      const le = S.lineEnd(i + 1, false);
      let k = i + 1, eq = -1;
      const outs = [];
      for (let q = k; q < le; q++) { if ((v(q) === '(' || v(q) === '[') && M[q] > q) { q = M[q]; continue; } if (v(q) === '=') { eq = q; break; } }
      if (eq > 0) { for (let q = k; q < eq; q++) if (isId(toks[q])) outs.push(toks[q].v); k = eq + 1; }
      if (!isId(toks[k])) { stack.push({ k: 'fn' }); return le - 1; }
      let name = toks[k].v;
      k++;
      while (v(k) === '.' && isId(toks[k + 1])) { name += '.' + toks[k + 1].v; k += 2; } // get.Prop / set.Prop
      const open = v(k) === '(' ? k : -1;
      const ps = open >= 0 ? S.params(open, (s) => (isId(toks[s]) ? (toks[s].v === 'varargin' ? { name: 'varargin', variadic: true } : { name: toks[s].v, opt: true }) : v(s) === '~' ? { name: '~', opt: true } : null)) : { names: [], min: 0, max: 0 };
      const cls = classE(), cb = cblockE();
      const inMethods = !!(cls && cb && cb.kind === 'methods');
      const kind = inMethods ? (name === cls.sym.name ? 'constructor' : /^(get|set)\./.test(name) ? 'property' : 'method') : 'function';
      const first = !fm.mainFn && !cls;
      if (first) fm.mainFn = name;
      const s = S.sym({
        name, qname: cls ? cls.sym.name + '.' + name : name, kind, line: t.l, endLine: t.l, params: ps.names, minArgs: 0, maxArgs: ps.max,
        signature: S.text(i, Math.max(i, le - 1)), doc: S.docBelow(t.l) || S.doc(t.l), parent: inMethods ? cls.sym : null, cls: inMethods ? cls.sym : null,
        isStatic: !!(cb && /Static/.test(cb.attrs || '')), exported: first || (inMethods && !/Access\s*=\s*(private|protected)/i.test(cb.attrs || '')),
        isTest: (inMethods && /\bTest/.test(cb.attrs || '')) || (/^test/i.test(name) && !first && /test/i.test(fm.path)),
      });
      for (const p of ps.names.concat(outs)) s.locals.set(p, 'param');
      stack.push({ k: 'fn', sym: s });
      return le - 1;
    }
    function mclass(i) {
      const t = toks[i];
      let k = i + 1;
      if (v(k) === '(' && M[k] > k) k = M[k] + 1;
      if (!isId(toks[k])) { stack.push({ k: 'block' }); return i; }
      const name = toks[k].v;
      k++;
      const bases = [];
      if (v(k) === '<') {
        const le = S.lineEnd(k);
        let cur = '';
        for (let q = k + 1; q < le; q++) {
          if (isId(toks[q])) cur += toks[q].v;
          else if (v(q) === '.') cur += '.';
          else if (v(q) === '&') { if (cur) bases.push(cur); cur = ''; }
        }
        if (cur) bases.push(cur);
        k = le;
      }
      const s = S.sym({ name, qname: name, kind: 'class', line: t.l, endLine: t.l, bases, doc: S.docBelow(t.l) || S.doc(t.l), signature: S.text(i, Math.max(i, k - 1)), isTest: bases.some((b) => /TestCase$/.test(b)) });
      stack.push({ k: 'class', sym: s });
      return k - 1;
    }
    for (let i = 0; i < N; i++) {
      const t = toks[i];
      if (t.t === 'op') {
        if ((t.v === '(' || t.v === '[' || t.v === '{') && M[i] > i) {
          // [a, b] = f(x): the names in the brackets are variables
          if (t.v === '[' && stmtStart(i) && v(M[i] + 1) === '=' && v(M[i] + 2) !== '=') for (let q = i + 1; q < M[i]; q++) if (isId(toks[q])) addLocal(toks[q].v);
          br.push(i);
        } else if ((t.v === ')' || t.v === ']' || t.v === '}') && M[i] >= 0 && M[i] < i) { while (br.length && br[br.length - 1] !== M[i]) br.pop(); br.pop(); }
        if (t.v === '@' && isId(toks[i + 1]) && touch(t, toks[i + 1])) { // @fname handle
          const { chain } = S.chainBack(i + 1, new Set(['.']));
          let k = i + 1;
          const parts = [toks[k].v];
          while (v(k + 1) === '.' && isId(toks[k + 2])) { parts.push(toks[k + 2].v); k += 2; }
          const name = parts.pop();
          S.ref(owner(t.l), name, chain.length ? chain : parts, t.l, 'maybe');
          i = k;
        }
        continue;
      }
      if (t.t === 'str') { P.maybeFileRef(fm, t.v, t.l); continue; }
      if (t.t !== 'id') continue;
      const pv = v(i - 1), nx = v(i + 1);
      const member = pv === '.';
      if (!member && !br.length) {
        if (t.v === 'function') { i = mfunc(i); continue; }
        if (t.v === 'classdef') { i = mclass(i); continue; }
        if (t.v === 'end') {
          const top = stack[stack.length - 1];
          if (top && (fnEnds || top.k !== 'fn')) pop(t.l);
          continue;
        }
        if (ML_BLOCK.has(t.v)) {
          stack.push({ k: 'block' });
          if ((t.v === 'for' || t.v === 'parfor') && isId(toks[i + 1])) { addLocal(toks[i + 1].v); i++; }
          continue;
        }
        if (isClassFile && ML_CBLOCK.has(t.v) && stmtStart(i)) {
          const attrs = v(i + 1) === '(' && M[i + 1] > i + 1 ? S.text(i + 1, M[i + 1]) : '';
          stack.push({ k: 'cblock', kind: t.v, attrs });
          if (attrs) i = M[i + 1];
          continue;
        }
        if (t.v === 'arguments' && stmtStart(i) && (toks[i + 1] && toks[i + 1].t === 'nl' || nx === '(')) { stack.push({ k: 'block' }); continue; }
        if (t.v === 'global' || t.v === 'persistent') { const le = S.lineEnd(i + 1); for (let q = i + 1; q < le; q++) if (isId(toks[q])) addLocal(toks[q].v); i = le - 1; continue; }
      }
      if (ML_KW.has(t.v) && !member) continue;
      const top = stack[stack.length - 1];
      if (top && top.k === 'cblock' && stmtStart(i) && !member) { // properties / events / enumeration rows
        if (top.kind === 'properties') { const cls = classE(); if (cls) cls.sym.fields.push({ name: t.v, type: isId(toks[i + 1]) ? toks[i + 1].v : '', line: t.l }); }
        i = S.lineEnd(i) - 1;
        continue;
      }
      // assignment targets are variables: x = ..., x(i) = ..., x.f = ...
      if (!member && stmtStart(i)) {
        let q = i + 1;
        for (;;) {
          if ((v(q) === '(' || v(q) === '{') && M[q] > q) { q = M[q] + 1; continue; }
          if (v(q) === '.' && isId(toks[q + 1])) { q += 2; continue; }
          break;
        }
        if (v(q) === '=' && v(q + 1) !== '=') { addLocal(t.v); continue; }
      }
      if (/^(feval|str2func|func2str)$/.test(t.v) && nx === '(') { const s = S.strArg(i + 1); if (s) S.ref(owner(t.l), s, [], t.l, 'maybe'); }
      if (member) {
        if (nx === '(' || stmtStart(i - 2) || true) {
          const { chain, sep } = S.chainBack(i, new Set(['.']));
          if (nx === '=' && v(i + 2) !== '=') continue;
          S.call(owner(t.l), t.v, chain, sep || '.', t.l, nx === '(' ? i + 1 : -1, nx === '(' ? { paren: true } : { bare: true });
        }
        continue;
      }
      if (isLocal(t.v) || nx === '.' && !(isId(toks[i + 2]) && v(i + 3) === '(')) {
        if (!isLocal(t.v) && nx === '.') { /* pkg.fn / obj.field: the member records the chain */ }
        continue;
      }
      if (nx === '.') continue;
      if (nx === '(') { S.call(owner(t.l), t.v, [], '.', t.l, i + 1, { paren: true }); continue; }
      const nt = toks[i + 1];
      if (stmtStart(i) && nt && nt.l === t.l && !touch(t, nt) && (nt.t === 'id' || nt.t === 'num' || (nt.v === '-' && touch(nt, toks[i + 2])))) {
        const le = S.lineEnd(i + 1);
        let argc = 0;
        for (let q = i + 1; q < le; q++) if (q === i + 1 || !touch(toks[q - 1], toks[q])) argc++;
        S.call(owner(t.l), t.v, [], '.', t.l, -1, { argc, command: true });
        i = le - 1;
        continue;
      }
      // command syntax (hold on / close all) and bare function names (pi, figure, tic)
      S.call(owner(t.l), t.v, [], '.', t.l, -1, { bare: true });
    }
    while (stack.length) pop(fm.lines);
    return fm;
  }

  // ======================================================================= R
  const R_KW = words('if else repeat while function for in next break TRUE FALSE NULL Inf NaN NA NA_integer_ NA_real_ NA_character_ T F');
  const R_SEP = new Set(['::', ':::', '$', '@']);
  const R_BASE_TEST = words('test_that it describe');

  function parseR(fm, src) {
    const S = setup(fm, src, 'r');
    const { toks, N, M, v } = S;
    const stack = []; // {sym, end}
    const classesAt = new Map(); // ( index of R6Class(...) / setRefClass(...) -> class symbol
    const classByName = new Map();
    const topLocals = new Set();
    const owner = (line) => (stack.length ? stack[stack.length - 1].sym : S.top(line));
    const fn = () => (stack.length ? stack[stack.length - 1].sym : null);
    const isLocal = (n) => { const f = fn(); return f ? f.locals.has(n) : topLocals.has(n); };
    const addLocal = (n) => { const f = fn(); if (f) f.locals.set(n, 'var'); else topLocals.add(n); };
    const pop = (line) => { const e = stack.pop(); if (e && e.sym && line > e.sym.endLine) e.sym.endLine = line; };
    const assignedName = (k) => { // NAME <- / NAME = / "NAME" <- in front of token k
      const ai = S.prev(k), ni = S.prev(ai);
      const a = toks[ai], n = toks[ni];
      if (!a || !/^(<-|<<-|=|:=)$/.test(a.v) || !n || !(n.t === 'id' || n.t === 'str')) return null;
      return { name: n.v, at: ni, op: a.v };
    };
    /** R6Class / setRefClass that owns `name = function` inside list(...) at token k. */
    const classOwner = (k) => {
      let o = S.enclosingParen(k);
      for (let d = 0; o >= 0 && d < 3; d++) {
        if (classesAt.has(o)) return classesAt.get(o);
        o = S.enclosingParen(o);
      }
      return null;
    };
    function rfunc(i) {
      const t = toks[i];
      const open = i + 1, close = M[open] > open ? M[open] : open;
      let b = close + 1;
      while (toks[b] && toks[b].t === 'nl') b++;
      const bodyEnd = v(b) === '{' && M[b] > b ? M[b] : Math.max(close, S.lineEnd(close + 1) - 1);
      let name = null, kind = 'function', parent = null, owners = [];
      const an = assignedName(i);
      if (an) {
        name = an.name;
        if (v(an.at - 1) === '$' && isId(toks[an.at - 2])) owners = [toks[an.at - 2].v];
        if (an.op === '=' && /^[(,]$/.test(v(S.prev(an.at)))) {
          const cls = classOwner(i);
          if (cls) { parent = cls; kind = name === 'initialize' ? 'constructor' : 'method'; } else if (stack.length || S.enclosingParen(i) >= 0) name = null; // an argument: f(cb = function(x) ...)
        }
      } else {
        const o = S.enclosingParen(i);
        if (o > 0 && isId(toks[o - 1]) && /^(setMethod|setGeneric|setReplaceMethod|setValidity)$/.test(toks[o - 1].v) && toks[o + 1] && toks[o + 1].t === 'str') {
          name = toks[o + 1].v;
          const cl = toks[o + 3];
          if (toks[o - 1].v !== 'setGeneric' && cl && cl.t === 'str') { parent = classByName.get(cl.v) || null; kind = 'method'; owners = parent ? [] : [cl.v]; }
          if (toks[o - 1].v === 'setValidity') name = 'validity';
        }
      }
      if (!name) return close; // anonymous: its calls belong to the enclosing function
      const ps = S.params(open, (s, e) => {
        if (v(s) === '...') return { name: '...', variadic: true };
        if (!isId(toks[s])) return null;
        let opt = false;
        for (let q = s + 1; q < e; q++) if (v(q) === '=') { opt = true; break; }
        return { name: toks[s].v, opt };
      });
      const s = S.sym({
        name, qname: parent ? parent.name + '$' + name : owners.length ? owners.join('.') + '$' + name : name, kind, line: (an ? toks[an.at] : t).l, endLine: toks[bodyEnd] ? toks[bodyEnd].l : t.l,
        params: ps.names, minArgs: ps.min, maxArgs: ps.max, signature: S.text(an ? an.at : i, close), doc: S.doc((an ? toks[an.at] : t).l), parent, cls: parent,
        exported: !/^\./.test(name),
      });
      for (const p of ps.names) s.locals.set(p, 'param');
      stack.push({ sym: s, end: bodyEnd });
      return close;
    }
    for (let i = 0; i < N; i++) {
      while (stack.length && i > stack[stack.length - 1].end) pop(toks[i - 1].l);
      const t = toks[i];
      if (t.t === 'str') {
        P.maybeFileRef(fm, t.v, t.l);
        // "name" <- function: handled at `function`
        continue;
      }
      if (t.t !== 'id') continue;
      const pv = v(i - 1), nx = v(i + 1);
      const member = R_SEP.has(pv);
      if (t.v === 'function' && nx === '(') { i = rfunc(i); continue; }
      if (R_KW.has(t.v) && !member) { if (t.v === 'for' && v(i + 1) === '(' && isId(toks[i + 2])) addLocal(toks[i + 2].v); continue; }
      if (nx === '(' && !member) {
        const name = t.v, open = i + 1;
        if (/^(library|require|requireNamespace|loadNamespace|attachNamespace)$/.test(name)) {
          const a = toks[open + 1];
          const rest = M[open] > open ? S.text(open, M[open]) : '';
          if (a && (a.t === 'str' || (a.t === 'id' && /^(library|require)$/.test(name))) && !/character\.only\s*=\s*(TRUE|T)\b/.test(rest)) fm.imports.push({ kind: 'library', spec: a.v, line: t.l });
          i = M[open] > open ? M[open] : i;
          continue;
        }
        if (name === 'source' || name === 'sys.source') { const spec = S.strArg(open); if (spec) fm.imports.push({ kind: 'source', spec, line: t.l }); }
        if (/^(R6Class|setRefClass|setClass)$/.test(name)) {
          const an = assignedName(v(i - 1) === '::' ? i - 2 : i);
          const first = toks[open + 1] && toks[open + 1].t === 'str' ? toks[open + 1].v : null;
          const cname = first || (an && an.name);
          if (cname) {
            const bases = [];
            const rest = M[open] > open ? S.text(open, M[open], 4000) : '';
            const inh = /\b(?:inherit|contains)\s*=\s*(?:"([\w.]+)"|([\w.]+))/.exec(rest);
            if (inh) bases.push(inh[1] || inh[2]);
            const s = S.sym({ name: cname, qname: cname, kind: 'class', line: t.l, endLine: M[open] > open ? toks[M[open]].l : t.l, bases, doc: S.doc(an ? toks[an.at].l : t.l), signature: S.text(an ? an.at : i, Math.min(N - 1, open + 3)) });
            classesAt.set(open, s);
            classByName.set(cname, s);
          }
        }
        if (R_BASE_TEST.has(name) && toks[open + 1] && toks[open + 1].t === 'str' && M[open] > open) {
          const s = S.sym({ name: toks[open + 1].v.slice(0, 80), qname: toks[open + 1].v.slice(0, 160), kind: 'test', isTest: true, line: t.l, endLine: toks[M[open]].l });
          stack.push({ sym: s, end: M[open] });
          continue;
        }
        if (/^(do\.call|match\.fun|Recall|getFunction|get)$/.test(name)) { const s = S.strArg(open); if (s && /^[\w.]+$/.test(s)) S.ref(owner(t.l), s, [], t.l, 'maybe'); }
        S.call(owner(t.l), name, [], '.', t.l, open);
        continue;
      }
      if (member) {
        const { chain, sep } = S.chainBack(i, R_SEP);
        if (nx === '(') S.call(owner(t.l), t.v, chain, sep, t.l, i + 1);
        else if ((sep === '::' || sep === ':::') && !(/^(<-|=)$/.test(nx))) S.ref(owner(t.l), t.v, chain, t.l, 'ref', { libRef: true }); // pkg::fn handed over
        continue;
      }
      // assignments make variables
      if ((nx === '<-' || nx === '<<-' || (nx === '=' && (!toks[i - 1] || toks[i - 1].t === 'nl' || pv === '{' || pv === ';'))) && v(i + 2) !== 'function') { addLocal(t.v); continue; }
      if (nx === '<-' || nx === '<<-' || nx === '=') continue;
      // x %>% f  /  lapply(xs, f)  /  sapply(x, FUN = f)
      const piped = pv === '%' && v(i - 2) === '>' && v(i - 3) === '%';
      if (piped && !isLocal(t.v)) { S.call(owner(t.l), t.v, [], '.', t.l, -1, { argc: 1, bare: true }); continue; }
      if (/^[(,=]$/.test(v(S.prev(i))) && /^[,)]$/.test(v(S.next(i))) && !isLocal(t.v)) S.ref(owner(t.l), t.v, [], t.l, 'maybe');
    }
    while (stack.length) pop(fm.lines);
    return fm;
  }

  // ======================================================================= shell
  const SH_KW = words('if then else elif fi case esac for select while until do done in function time coproc');
  const SH_PREFIX = words('sudo env exec command builtin nohup time nice timeout xargs watch stdbuf ionice chroot doas');
  const SH_INTERP = words('bash sh zsh ksh dash fish source');

  function parseShell(fm, src) {
    const S = setup(fm, src, 'shell');
    const { toks, N, M, v } = S;
    const stack = []; // {sym, end}
    const owner = (line) => (stack.length ? stack[stack.length - 1].sym : S.top(line));
    const pop = (line) => { const e = stack.pop(); if (e && e.sym && line > e.sym.endLine) e.sym.endLine = line; };
    /** Raw shell word starting at token i (up to whitespace or ; | & ( ) < >). */
    const word = (i) => { let e = toks[i].s; while (e < src.length && !/[\s;|&()<>]/.test(src[e])) e++; return src.slice(toks[i].s, e); };
    const skipWord = (i) => { const end = toks[i].s + word(i).length; let k = i; while (k + 1 < N && toks[k + 1].s < end && toks[k + 1].l === toks[i].l) k++; return k; };
    const bodyAfter = (k) => { // ( ) [newline] { ... }  -> index of the body opener
      let q = k;
      while (toks[q] && toks[q].t === 'nl') q++;
      return (v(q) === '{' || v(q) === '(') && M[q] > q ? q : -1;
    };
    function defFn(i, name, after) {
      const b = bodyAfter(after);
      if (b < 0) return -1;
      const t = toks[i];
      const s = S.sym({ name, qname: name, kind: 'function', line: t.l, endLine: toks[M[b]].l, signature: S.text(i, Math.max(i, b - 1)), doc: S.doc(t.l), exported: true });
      stack.push({ sym: s, end: M[b] });
      return b;
    }
    let cmd = true, caseSt = [], prefix = false;
    const bats = /\.bats$/.test(fm.path);
    const record = (i, w) => {
      const t = toks[i];
      const le = S.lineEnd(i);
      if (w === 'source' || w === '.') {
        const k = skipWord(i) + 1;
        if (k < le && toks[k]) fm.imports.push({ kind: 'source', spec: word(k), line: t.l });
        return;
      }
      if (SH_INTERP.has(w)) {
        let k = skipWord(i) + 1;
        while (k < le && toks[k] && v(k) === '-' ) k = skipWord(k) + 1; // flags
        if (k < le && toks[k] && toks[k].t !== 'str') { const sw = word(k); if (/[/.]/.test(sw) && !/^-/.test(sw)) fm.imports.push({ kind: 'run', spec: sw, line: t.l }); }
        S.call(owner(t.l), w, [], '.', t.l, -1, { cmd: true });
        return;
      }
      if (w.includes('/')) { fm.imports.push({ kind: 'run', spec: w, line: t.l }); return; }
      S.call(owner(t.l), w, [], '.', t.l, -1, { cmd: true });
    };
    for (let i = 0; i < N; i++) {
      while (stack.length && i > stack[stack.length - 1].end) pop(toks[i - 1].l);
      const t = toks[i];
      if (t.t === 'nl') { cmd = true; continue; }
      if (t.t === 'op') {
        const c = caseSt[caseSt.length - 1];
        if (t.v === '$' && (v(i + 1) === '{' || (v(i + 1) === '(' && v(i + 2) === '(')) && M[i + 1] > i) { i = M[i + 1]; cmd = false; continue; } // ${var} / $(( math ))
        if (t.v === '$' && v(i + 1) === '(') { cmd = true; i++; continue; } // $( command )
        if (t.v === ')' && c === 'pat') { caseSt[caseSt.length - 1] = 'body'; cmd = true; continue; }
        if (t.v === ';' && (v(i + 1) === ';' || v(i + 1) === '&') && c === 'body') { caseSt[caseSt.length - 1] = 'pat'; cmd = false; i++; if (v(i + 1) === '&') i++; continue; }
        if (prefix && (t.v === '-' || t.v === '--')) { i = skipWord(i); continue; } // sudo -u x / env -i
        prefix = false;
        if (t.v === '@' && v(i + 1) === 'test' && toks[i + 2] && toks[i + 2].t === 'str') { // bats
          const b = bodyAfter(i + 3);
          if (b >= 0) {
            const s = S.sym({ name: toks[i + 2].v.slice(0, 80), qname: toks[i + 2].v.slice(0, 160), kind: 'test', isTest: true, line: t.l, endLine: toks[M[b]].l });
            stack.push({ sym: s, end: M[b] });
            i = b;
            cmd = true;
            continue;
          }
        }
        if (t.v === '!') continue; // ! cmd keeps the command position; [ ! -d x ] stays a test
        if (t.v === '$' && cmd && (isId(toks[i + 1]) || v(i + 1) === '{')) { i = v(i + 1) === '{' && M[i + 1] > i ? M[i + 1] : i + 1; cmd = false; continue; }
        if (/^(;|&&|\|\||\||\|&|&|\(|\{|`)$/.test(t.v)) { cmd = true; continue; }
        if (cmd && (t.v === '.' || t.v === '/' || t.v === '~') && caseSt[caseSt.length - 1] !== 'pat') {
          const w = t.v === '.' && !touch(t, toks[i + 1]) ? '.' : word(i);
          record(i, w);
          i = w === '.' ? S.lineEnd(i) - 1 : skipWord(i);
          cmd = false;
          continue;
        }
        if (t.v === '[' || t.v === '[[') cmd = false;
        continue;
      }
      if (t.t === 'str') { P.maybeFileRef(fm, t.v, t.l); cmd = false; prefix = false; continue; }
      if (t.t === 'num' && prefix) continue; // timeout 10 cmd
      prefix = false;
      if (t.t !== 'id') { cmd = false; continue; }
      const cs = caseSt[caseSt.length - 1];
      if (t.v === 'esac' && cs) { caseSt.pop(); cmd = false; continue; }
      if (cs === 'pat') continue;
      if (t.v === 'in' && cs === 'head') { caseSt[caseSt.length - 1] = 'pat'; cmd = false; continue; }
      if (t.v === 'function' && cmd) {
        const k = i + 1;
        if (toks[k] && toks[k].l === t.l) {
          const name = word(k);
          let after = skipWord(k) + 1;
          if (v(after) === '(' && v(after + 1) === ')') after += 2;
          const b = defFn(i, name, after);
          if (b >= 0) { i = b; cmd = true; continue; }
        }
      }
      if (!cmd) continue;
      if (SH_KW.has(t.v)) {
        if (t.v === 'case') { caseSt.push('head'); cmd = false; } else if (/^(then|else|elif|do|if|while|until|time|coproc)$/.test(t.v)) cmd = true;
        else cmd = false;
        continue;
      }
      // assignments: NAME=value [NAME2=value] command
      if (v(i + 1) === '=' && touch(t, toks[i + 1])) { i = skipWord(i); continue; }
      if (v(i + 1) === '+=' && touch(t, toks[i + 1])) { i = skipWord(i); continue; }
      const w = word(i);
      const k = skipWord(i);
      // name() { ... }
      if (v(k + 1) === '(' && v(k + 2) === ')' && /^[\w:.@+-]+$/.test(w)) {
        const b = defFn(i, w, k + 3);
        if (b >= 0) { i = b; cmd = true; continue; }
      }
      if (/^(local|export|declare|readonly|typeset|let|unset|shift|return|exit|set|shopt|trap|cd|echo|printf|read|true|false|eval|wait|test|alias|unalias|getopts|break|continue|pushd|popd|umask|ulimit|hash|type)$/.test(w)) { if (!stack.length) S.top(t.l); cmd = false; i = k; continue; }
      if (w === 'load' && bats) { // bats: load test_helper -> test_helper.bash
        const a = skipWord(i) + 1;
        if (toks[a] && toks[a].l === t.l) fm.imports.push({ kind: 'load', spec: word(a), line: t.l });
        i = S.lineEnd(i) - 1;
        cmd = false;
        continue;
      }
      record(i, w);
      i = k;
      cmd = prefix = SH_PREFIX.has(w) || (bats && w === 'run');
    }
    while (stack.length) pop(fm.lines);
    return fm;
  }

  // ======================================================================= Perl
  const PL_KW = words(`my our local return shift unshift push pop splice keys values each defined undef exists delete die warn eval do
    open close binmode map grep sort reverse join split length substr index rindex sprintf lc uc lcfirst ucfirst ref bless scalar wantarray
    chomp chop chdir mkdir rmdir unlink rename sleep time localtime gmtime abs int sqrt exit require use no sub if elsif else unless while until
    for foreach last next redo goto qw qq q qr m s tr y and or not xor x lt gt le ge eq ne cmp package BEGIN END INIT CHECK UNITCHECK
    print printf say caller local exp log sin cos atan2 hex oct ord chr pack unpack sprintf lock stat lstat select binmode fileno eof
    readline seek tell truncate opendir readdir closedir system exec fork kill wait waitpid chmod chown utime glob link symlink readlink
    __PACKAGE__ __FILE__ __LINE__ __SUB__ __DATA__ __END__ STDIN STDOUT STDERR ARGV ENV INC`);
  const PL_PRAGMA = words('strict warnings utf8 constant parent base lib feature vars overload integer bytes bigint bignum bigrat open autodie diagnostics fields if less sort subs version threads mro re experimental English POSIX');

  /** Hide POD, __END__ data, regexes and quote-like strings that the generic tokenizer cannot read. */
  function perlPrep(src) {
    src = src.replace(/^=[a-zA-Z][\s\S]*?(^=cut\b.*$|(?![\s\S]))/gm, blank);
    const end = src.search(/^__(END|DATA)__\s*$/m);
    if (end >= 0) src = src.slice(0, end) + src.slice(end).replace(/[^\n]/g, '');
    const out = src.split('');
    const n = src.length;
    const close = { '(': ')', '[': ']', '{': '}', '<': '>' };
    const wipe = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '; };
    /** End index (exclusive) of a delimited part that starts after the opening delimiter at k. */
    const part = (k, open) => {
      const cl = close[open] || open;
      let depth = 1;
      for (let q = k + 1; q < n; q++) {
        const c = src[q];
        if (c === '\\') { q++; continue; }
        if (cl !== open && c === open) depth++;
        else if (c === cl && --depth === 0) return q + 1;
      }
      return n;
    };
    let i = 0, prevSig = '';
    while (i < n) {
      const c = src[i];
      if (c === '#') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === 'q' && src[i + 1] === 'w' && !/[\w$@%&]/.test(src[i - 1] || '') && !/\w/.test(src[i + 2] || '')) { // qw(a b) -> "a b"
        let q = i + 2;
        while (q < n && /[ \t]/.test(src[q])) q++;
        const d = src[q];
        if (d && /[^\w\s,;=]/.test(d)) {
          const p = part(q, d);
          wipe(i, q + 1);
          out[q] = '"';
          for (let k = q + 1; k < p - 1; k++) if (out[k] === '"' || out[k] === '\\') out[k] = ' ';
          out[p - 1] = '"';
          i = p;
          prevSig = 'v';
          continue;
        }
      }
      if (c === '"' || c === '\'' || c === '`') { const e = part(i, c); i = e; prevSig = 'v'; continue; }
      if (/[A-Za-z_]/.test(c)) {
        let e = i;
        while (e < n && /\w/.test(src[e])) e++;
        const w = src.slice(i, e);
        const before = src[i - 1];
        let q = e;
        while (q < n && (src[q] === ' ' || src[q] === '\t')) q++;
        const d = src[q];
        const quoteLike = /^(m|s|qr|tr|y|q|qq|qx)$/.test(w) && before !== '$' && before !== '@' && before !== '%' && before !== '&' && !(src[i - 1] === '>' && src[i - 2] === '-') && src.slice(i - 2, i) !== '::' &&
          d && /[^\w\s,;)=]/.test(d) && !(d === '=' && src[q + 1] === '>') && !(src.slice(q, q + 2) === '=>');
        if (quoteLike) {
          let p = part(q, d);
          if (/^(s|tr|y)$/.test(w)) { if (close[d]) { let r = p; while (r < n && /\s/.test(src[r])) r++; p = part(r, src[r]); } else p = part(p - 1, d); }
          while (p < n && /[a-z]/.test(src[p])) p++; // flags
          if (w === 'q' || w === 'qq') { out[i] = '"'; wipe(i + 1, p - 1); out[p - 1] = '"'; } else wipe(i, p);
          i = p;
          prevSig = 'v';
          continue;
        }
        i = e;
        prevSig = /^(split|grep|if|unless|and|or|not|return|when)$/.test(w) ? 'o' : 'v';
        continue;
      }
      if (c === '/' && (prevSig === 'o' || prevSig === '')) { // a regex where an operand is expected
        const p = part(i, '/');
        let e = p;
        while (e < n && /[a-z]/.test(src[e])) e++;
        wipe(i, e);
        i = e;
        prevSig = 'v';
        continue;
      }
      if (/\s/.test(c)) { i++; continue; }
      if (/[0-9]/.test(c)) { prevSig = 'v'; i++; continue; }
      prevSig = /[)\]}$@%]/.test(c) ? 'v' : 'o';
      if ((c === '=' || c === '!') && src[i + 1] === '~') prevSig = 'o';
      i++;
    }
    return out.join('');
  }

  function parsePerl(fm, src) {
    src = perlPrep(src);
    const S = setup(fm, src, 'perl');
    const { toks, N, M, v } = S;
    const stack = []; // {sym, end, pkg?}
    const pkgs = new Map(); // name -> symbol
    let filePkg = 'main';
    const curPkg = () => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k].pkg) return stack[k].pkg; return filePkg; };
    const owner = (line) => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k].sym && !stack[k].pkg) return stack[k].sym; const p = pkgSym(curPkg(), line); return p || S.top(line); };
    const fn = () => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k].sym && !stack[k].pkg) return stack[k].sym; return null; };
    const pop = (line) => { const e = stack.pop(); if (e && e.sym && line > e.sym.endLine) e.sym.endLine = line; };
    function pkgSym(name, line, create) {
      if (name === 'main') return null;
      let s = pkgs.get(name);
      if (!s && create) {
        const parts = name.split('::');
        s = S.sym({ name: parts[parts.length - 1], qname: name, kind: 'namespace', line, endLine: line, ns: parts.slice(0, -1), doc: S.doc(line) });
        pkgs.set(name, s);
        (fm.packages || (fm.packages = [])).push(name);
      }
      return s || null;
    }
    const qual = (k) => {
      if (!isId(toks[k])) return null;
      let name = toks[k].v;
      k++;
      while ((v(k) === '::' || v(k) === '\'') && isId(toks[k + 1]) && touch(toks[k - 1], toks[k])) { name += '::' + toks[k + 1].v; k += 2; }
      return { name, end: k };
    };
    for (let i = 0; i < N; i++) {
      while (stack.length && i > stack[stack.length - 1].end) pop(toks[i - 1].l);
      const t = toks[i];
      if (t.t === 'str') { P.maybeFileRef(fm, t.v, t.l); continue; }
      if (t.t === 'op') {
        if (t.v === '->' && isId(toks[i + 1])) { // method call: $obj->name(...) / Class->new / $self->SUPER::name
          let k = i + 1;
          const q = qual(k);
          const parts = q.name.split('::');
          const name = parts.pop();
          k = q.end;
          // receiver in front of ->
          let recv = '<expr>';
          const p = toks[i - 1];
          if (isId(p)) {
            let j = i - 1, r = p.v;
            while (v(j - 1) === '::' && isId(toks[j - 2])) { r = toks[j - 2].v + '::' + r; j -= 2; }
            recv = v(j - 1) === '->' ? '<expr>' : (toks[j - 1] && toks[j - 1].v === '$' && touch(toks[j - 1], toks[j]) ? '$' : '') + r;
          }
          S.call(owner(t.l), name, parts.length ? [recv, parts.join('::')] : [recv], '->', t.l, v(k) === '(' ? k : -1, { method: true });
          i = k - 1;
          continue;
        }
        if (t.v === '&' && isId(toks[i + 1]) && touch(t, toks[i + 1]) && !(toks[i - 1] && (toks[i - 1].t === 'id' || toks[i - 1].t === 'num' || /[)\]}]/.test(toks[i - 1].v)))) {
          const q = qual(i + 1);
          const parts = q.name.split('::');
          const name = parts.pop();
          if (v(q.end) === '(' || !/^[(,=]$/.test(v(i - 1)) && v(i - 1) !== '\\') S.call(owner(t.l), name, parts, '::', t.l, v(q.end) === '(' ? q.end : -1);
          else S.ref(owner(t.l), name, parts, t.l, 'maybe');
          i = q.end - 1;
        }
        continue;
      }
      if (t.t !== 'id') continue;
      const pv = v(i - 1);
      if (pv === '$' || pv === '@' || pv === '%' || pv === '->' || (pv === '{' && v(i + 1) === '}') || v(i + 1) === '=>') continue; // variables, hash keys
      if (t.v === 'package') {
        const q = qual(i + 1);
        if (!q) continue;
        const s = pkgSym(q.name, t.l, true);
        let k = q.end;
        if (toks[k] && toks[k].t === 'num') k++; // package Foo 1.2;
        if (v(k) === '{' && M[k] > k) { stack.push({ sym: s, pkg: q.name, end: M[k] }); i = k; } else { filePkg = q.name; i = k; }
        continue;
      }
      if (t.v === 'sub') {
        const q = qual(i + 1);
        if (!q) continue; // anonymous sub: its calls belong to the enclosing one
        let k = q.end;
        if (v(k) === '(' && M[k] > k) k = M[k] + 1; // prototype / signature
        while (v(k) === ':' && isId(toks[k + 1])) { k += 2; if (v(k) === '(' && M[k] > k) k = M[k] + 1; } // attributes
        if (v(k) !== '{' || !(M[k] > k)) { i = k; continue; } // forward declaration
        const parts = q.name.split('::');
        const name = parts.pop();
        const pkgName = parts.length ? parts.join('::') : curPkg();
        const parent = pkgSym(pkgName, t.l, true);
        const s = S.sym({
          name, qname: pkgName === 'main' ? name : pkgName + '::' + name, kind: parent ? (name === 'new' ? 'constructor' : 'method') : 'function', line: t.l, endLine: toks[M[k]].l,
          signature: S.text(i, k - 1), doc: S.doc(t.l), parent, cls: parent, exported: !/^_/.test(name),
          isTest: /^test_?/i.test(name) && /\.t$/.test(fm.path),
        });
        if (parent && name === 'new') parent.kind = 'class';
        stack.push({ sym: s, end: M[k] });
        i = k;
        continue;
      }
      if ((t.v === 'use' || t.v === 'no' || t.v === 'require') && !/^(->|::)$/.test(pv)) {
        const k = i + 1;
        if (toks[k] && toks[k].t === 'str') { if (t.v === 'require') fm.imports.push({ kind: 'file', spec: toks[k].v, line: t.l }); continue; }
        const q = qual(k);
        if (!q) continue;
        const le = S.lineEnd(q.end);
        if (q.name === 'parent' || q.name === 'base') {
          const p = pkgSym(curPkg(), t.l, true);
          for (let x = q.end; x < le; x++) {
            if (toks[x].t === 'str') { for (const bn of toks[x].v.split(/[\s,]+/)) if (bn && !/^-/.test(bn) && p) { p.bases.push(bn); p.kind = 'class'; } continue; }
            if (isId(toks[x]) && /::|^[A-Z]/.test(toks[x].v) && v(x - 1) !== '-') { const b = qual(x); if (p) { p.bases.push(b.name); p.kind = 'class'; } x = b.end - 1; }
          }
          continue;
        }
        if (t.v !== 'no' && !PL_PRAGMA.has(q.name) && !/^v?\d/.test(q.name)) {
          const names = [];
          for (let x = q.end; x < le; x++) if (isId(toks[x]) && v(x - 1) !== '-' && v(x + 1) !== '=>') names.push(toks[x].v); else if (toks[x].t === 'str') names.push(...toks[x].v.split(/\s+/).filter(Boolean));
          fm.imports.push({ kind: t.v, spec: q.name, names, line: t.l });
        }
        i = le - 1;
        continue;
      }
      if (t.v === 'ISA' && pv === '@' ) continue;
      if (t.v === 'our' && v(i + 1) === '@' && v(i + 2) === 'ISA' || (t.v === 'ISA' && v(i - 1) === '@')) continue;
      if (t.v === 'subtest' && toks[i + 1] && toks[i + 1].t === 'str') {
        let k = i + 2;
        if (v(k) === '=>' || v(k) === ',') k++;
        if (v(k) === 'sub' && v(k + 1) === '{' && M[k + 1] > k + 1) {
          const s = S.sym({ name: toks[i + 1].v.slice(0, 80), qname: toks[i + 1].v.slice(0, 160), kind: 'test', isTest: true, line: t.l, endLine: toks[M[k + 1]].l });
          stack.push({ sym: s, end: M[k + 1] });
          i = k + 1;
          continue;
        }
      }
      const q = qual(i);
      const parts = q.name.split('::');
      const name = parts.pop();
      if (v(q.end) === '->') { i = q.end - 1; continue; } // Class->method: recorded at ->
      if (PL_KW.has(q.name)) { i = q.end - 1; continue; }
      if (v(q.end) === '(') { S.call(owner(t.l), name, parts, '::', t.l, q.end); i = q.end; continue; }
      // bare word call: a sub of this file or an imported one (the resolver decides)
      if (/^[a-z_]\w*$/i.test(name) && !/^[A-Z_]+$/.test(name)) {
        const p = toks[i - 1];
        if (!p || p.t === 'nl' || /^(;|\{|\}|\(|,|=|\|\||&&|or|and|return|unless|if|!|\?|:)$/.test(p.v)) S.call(owner(t.l), name, parts, '::', t.l, -1, { bare: true });
      }
      i = q.end - 1;
    }
    while (stack.length) pop(fm.lines);
    for (const s of pkgs.values()) if (s.endLine < fm.lines && filePkg === s.qname) s.endLine = fm.lines;
    // @ISA = (...) / our @ISA = qw(...)
    const isa = /(?:our\s+)?@ISA\s*=\s*(?:qw\s*\(([^)]*)\)|\(([^)]*)\)|"([^"]*)")/g;
    let m;
    const raw = src;
    while ((m = isa.exec(raw))) {
      const line = raw.slice(0, m.index).split('\n').length;
      let pkgAt = null;
      for (const s of pkgs.values()) if (s.line <= line && (!pkgAt || s.line > pkgAt.line)) pkgAt = s;
      if (pkgAt) { for (const b of (m[1] || m[2] || m[3] || '').split(/[\s,'"]+/).filter(Boolean)) pkgAt.bases.push(b); pkgAt.kind = 'class'; }
    }
    return fm;
  }

  P.register({ id: 'ruby', name: 'Ruby', short: 'RB', color: '#701516', exts: ['.rb', '.rake', '.gemspec', '.ru', '.thor', '.jbuilder'], filenames: ['rakefile', 'gemfile', 'guardfile', 'capfile', 'vagrantfile', 'podfile', 'fastfile', 'brewfile'], tok: 'ruby', parse: parseRuby });
  P.register({ id: 'lua', name: 'Lua', short: 'LUA', color: '#000080', exts: ['.lua', '.rockspec', '.luau'], tok: 'lua', parse: parseLua });
  P.register({ id: 'julia', name: 'Julia', short: 'JL', color: '#a270ba', exts: ['.jl'], tok: 'julia', parse: parseJulia });
  P.register({ id: 'matlab', name: 'MATLAB', short: 'M', color: '#e16737', exts: ['.m'], tok: 'matlab', parse: parseMatlab });
  P.register({ id: 'r', name: 'R', short: 'R', color: '#198CE7', exts: ['.r', '.rprofile'], filenames: ['.rprofile', '.rprofile.site'], tok: 'r', parse: parseR });
  P.register({ id: 'shell', name: 'Shell', short: 'SH', color: '#89e051', exts: ['.sh', '.bash', '.zsh', '.ksh', '.bats', '.command'], filenames: ['.bashrc', '.bash_profile', '.zshrc', '.profile'], tok: 'shell', parse: parseShell });
  P.register({ id: 'perl', name: 'Perl', short: 'PL', color: '#0298c3', exts: ['.pl', '.pm', '.t', '.psgi', '.cgi'], tok: 'perl', parse: parsePerl });
  P.parseScript = { ruby: parseRuby, lua: parseLua, julia: parseJulia, matlab: parseMatlab, r: parseR, shell: parseShell, perl: parsePerl };
})(typeof window !== 'undefined' ? window : globalThis);
