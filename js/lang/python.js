/* GitFiler - Python parser (also Jupyter notebooks).
 * Indentation-aware: functions, methods, nested functions, classes (with bases, fields, docstrings),
 * decorators, imports (absolute/relative/star), top-level script code, calls, references to
 * module attributes (np.trapz, eu.trapz passed as a value) and simple local type inference. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const P = GF.parse;

  const KW = new Set(['if', 'elif', 'else', 'while', 'for', 'in', 'not', 'and', 'or', 'is', 'return', 'yield', 'await', 'async',
    'lambda', 'def', 'class', 'import', 'from', 'as', 'with', 'try', 'except', 'finally', 'raise', 'assert', 'del', 'pass',
    'break', 'continue', 'global', 'nonlocal', 'None', 'True', 'False']);

  function indentOf(src, lineStarts, tok) {
    let col = 0;
    for (let k = lineStarts[tok.l - 1] || 0; k < tok.s; k++) {
      const c = src.charCodeAt(k);
      if (c === 9) col = (Math.floor(col / 8) + 1) * 8;
      else col++;
    }
    return col;
  }

  function parsePython(fm, src) {
    const tk = GF.tok.tokenize(src, 'python');
    fm.lines = tk.lines;
    const toks = tk.toks;
    const M = GF.tok.matchBrackets(toks);
    const comments = tk.comments;
    const aliases = new Set(); // names bound by imports (module aliases / imported names)

    // ---- logical lines ----
    const lines = [];
    let depth = 0, a = -1;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.t === 'nl') {
        if (depth === 0 && a >= 0) { lines.push([a, i]); a = -1; }
        continue;
      }
      if (t.t === 'op') {
        if (t.v === '(' || t.v === '[' || t.v === '{') depth++;
        else if (t.v === ')' || t.v === ']' || t.v === '}') depth = Math.max(0, depth - 1);
        else if (t.v === ';' && depth === 0) { if (a >= 0) lines.push([a, i]); a = -1; continue; }
      }
      if (a < 0) a = i;
    }
    if (a >= 0) lines.push([a, toks.length]);

    const stack = []; // {indent, sym}
    let pendingDecorators = [];
    let expectDoc = null;
    let lastLine = 1;
    let prevIndent = 0, prevLineNo = 0;

    const ownerFor = () => (stack.length ? stack[stack.length - 1].sym : null);

    function parseParams(open, close, isMethod) {
      const names = [], types = new Map();
      let min = 0, max = 0, variadic = false, kwOnly = false;
      if (close <= open + 1) return { names, min, max, types };
      for (const [s, e] of P.splitTop(toks, M, open + 1, close, false)) {
        let k = s;
        let star = '';
        if (toks[k].v === '*' || toks[k].v === '**') { star = toks[k].v; k++; }
        if (toks[k] && toks[k].v === '/' && k + 1 === e) continue; // positional-only marker
        if (!toks[k] || toks[k].t !== 'id') { if (star === '*') kwOnly = true; continue; }
        const name = toks[k].v;
        let hasDefault = false, annStart = -1;
        for (let q = k + 1; q < e; q++) {
          if (toks[q].v === ':' && annStart < 0) annStart = q + 1;
          if (toks[q].v === '=') { hasDefault = true; break; }
        }
        if (annStart > 0 && toks[annStart] && toks[annStart].t === 'id') {
          let ann = toks[annStart].v, q = annStart;
          while (toks[q + 1] && toks[q + 1].v === '.' && toks[q + 2] && toks[q + 2].t === 'id') { ann += '.' + toks[q + 2].v; q += 2; }
          if (ann === 'Optional' || ann === 'List' || ann === 'list') { // Optional[Foo] -> Foo
            if (toks[q + 1] && toks[q + 1].v === '[' && toks[q + 2] && toks[q + 2].t === 'id') ann = toks[q + 2].v;
          }
          types.set(name, ann);
        }
        names.push(star + name);
        if (star === '*') { variadic = true; kwOnly = true; continue; }
        if (star === '**') continue;
        if (kwOnly) continue;
        max++;
        if (!hasDefault) min++;
      }
      if (isMethod && names.length && (names[0] === 'self' || names[0] === 'cls')) { min = Math.max(0, min - 1); max = Math.max(0, max - 1); }
      if (variadic) max = 99;
      return { names, min, max, types };
    }

    function dotted(k, end) { // read a.b.c starting at k, returns {name, end}
      if (!toks[k] || toks[k].t !== 'id') return null;
      let name = toks[k].v, q = k;
      while (q + 2 < end && toks[q + 1].v === '.' && toks[q + 2].t === 'id') { name += '.' + toks[q + 2].v; q += 2; }
      return { name, end: q + 1 };
    }

    function handleImport(a, b) {
      const t0 = toks[a];
      if (t0.v === 'import') {
        for (const [s, e] of P.splitTop(toks, M, a + 1, b, false)) {
          const d = dotted(s, e);
          if (!d) continue;
          let alias = null;
          if (toks[d.end] && toks[d.end].v === 'as' && toks[d.end + 1]) alias = toks[d.end + 1].v;
          fm.imports.push({ kind: 'import', spec: d.name, alias, line: t0.l });
          aliases.add(alias || d.name.split('.')[0]);
        }
        return true;
      }
      if (t0.v === 'from') {
        let k = a + 1, spec = '';
        while (toks[k] && (toks[k].v === '.' || toks[k].v === '...')) { spec += toks[k].v; k++; }
        const d = dotted(k, b);
        if (d) { spec += d.name; k = d.end; }
        if (!toks[k] || toks[k].v !== 'import') return true;
        k++;
        const names = [];
        let star = false;
        let s = k, e = b;
        if (toks[s] && toks[s].v === '(') { e = M[s] > 0 ? M[s] : b; s++; }
        if (toks[s] && toks[s].v === '*') star = true;
        else {
          for (const [cs, ce] of P.splitTop(toks, M, s, e, false)) {
            if (!toks[cs] || toks[cs].t !== 'id') continue;
            const name = toks[cs].v;
            let alias = null;
            if (toks[cs + 1] && toks[cs + 1].v === 'as' && toks[cs + 2]) alias = toks[cs + 2].v;
            names.push({ name, alias });
            aliases.add(alias || name);
          }
        }
        fm.imports.push({ kind: 'from', spec, names, star, line: t0.l });
        return true;
      }
      return false;
    }

    /** Calls, refs, idents and local types in tokens [a, b) owned by `owner` (null = module level). */
    function scan(a, b, owner) {
      let sym = owner;
      const getSym = (line) => sym || (sym = P.moduleSym(fm, line));
      for (let i = a; i < b; i++) {
        const t = toks[i];
        if (t.t === 'str') { P.maybeFileRef(fm, t.v, t.l); continue; }
        if (t.t === 'id') {
          if (owner) P.ident(owner, t.v);
          const prev = toks[i - 1];
          const next = toks[i + 1];
          if (prev && prev.v === '.' && i - 1 >= a) continue; // middle of a chain
          if (KW.has(t.v)) continue;
          // module attribute references: alias.member (not called)
          if (next && next.v === '.' && aliases.has(t.v)) {
            const d = dotted(i, b);
            if (d && toks[d.end] && toks[d.end].v !== '(') {
              const parts = d.name.split('.');
              if (parts.length >= 2) getSym(t.l).refs.push({ name: parts[parts.length - 1], chain: parts.slice(0, -1), line: t.l, kind: 'ref', attr: true });
            }
            if (owner === null || owner) P.ident(getSym(t.l), t.v);
            continue;
          }
          // bare identifiers handed over as values: map(f, xs), Thread(target=f), x = f
          if (prev && next && /^[(,=[:]$/.test(prev.v) && /^[,)\]}]$/.test(next.v) && i - 1 >= a) {
            getSym(t.l).refs.push({ name: t.v, chain: [], line: t.l, kind: 'maybe' });
          }
          continue;
        }
        if (t.t === 'op' && t.v === '(' && i - 1 >= a) {
          const p = toks[i - 1];
          if (p.t !== 'id' || KW.has(p.v)) continue;
          const chain = [];
          let k = i - 1;
          while (k - 2 >= a && toks[k - 1].v === '.' && toks[k - 2].t === 'id') { chain.unshift(toks[k - 2].v); k -= 2; }
          if (k - 1 >= a && toks[k - 1].v === '.') {
            const q = k - 2;
            if (toks[q] && toks[q].v === ')' && M[q] > 0 && toks[M[q] - 1] && toks[M[q] - 1].v === 'super') chain.unshift('super');
            else chain.unshift('<expr>');
          }
          if (k - 1 >= a && (toks[k - 1].v === 'def' || toks[k - 1].v === 'class')) continue;
          getSym(p.l).calls.push({ name: p.v, chain, sep: '.', line: p.l, argc: P.argCount(toks, M, i), ti: i });
        }
      }
      return sym;
    }

    function inferAssign(a, b, owner) {
      // x = Foo(...)   /   self.x = Foo(...)   /   x: Foo = ...
      let k = a, target = null, isSelf = false;
      if (toks[k] && toks[k].t === 'id' && (toks[k].v === 'self' || toks[k].v === 'cls') && toks[k + 1] && toks[k + 1].v === '.' && toks[k + 2] && toks[k + 2].t === 'id') {
        target = toks[k + 2].v; isSelf = true; k += 3;
      } else if (toks[k] && toks[k].t === 'id' && !KW.has(toks[k].v)) { target = toks[k].v; k += 1; }
      if (!target || !toks[k]) return;
      let type = null;
      if (toks[k].v === ':' && toks[k + 1] && toks[k + 1].t === 'id') {
        const d = dotted(k + 1, b);
        type = d && d.name;
        k = d ? d.end : k + 2;
        if (toks[k] && toks[k].v === '=') k++;
        else k = -1;
      } else if (toks[k].v === '=') k++;
      else return;
      if (k > 0 && !type) {
        const d = dotted(k, b);
        if (d && toks[d.end] && toks[d.end].v === '(' && M[d.end] === b - 1) type = d.name;
        else if (toks[k] && toks[k].v === 'lambda') return { lambda: target, start: k };
      }
      if (!type) return;
      if (isSelf) {
        const cls = owner && (owner.kind === 'class' ? owner : owner.cls);
        if (cls) { cls.attrTypes = cls.attrTypes || {}; cls.attrTypes[target] = type; }
      } else if (owner) owner.locals.set(target, type);
      else { fm.moduleTypes = fm.moduleTypes || {}; fm.moduleTypes[target] = type; }
      return null;
    }

    for (const [la, lb] of lines) {
      const first = toks[la];
      const indent = indentOf(src, tk.lineStarts, first);
      // a deeper-indented line right after a non-block line is a continuation we can't see (rare) - treat normally
      while (stack.length && indent <= stack[stack.length - 1].indent) {
        const s = stack.pop();
        s.sym.endLine = Math.max(s.sym.line, lastLine);
      }
      const owner = ownerFor();
      const endTokLine = toks[lb - 1].l;

      // docstring right after a def/class header
      if (expectDoc) {
        if (lb - la === 1 && first.t === 'str' && indent > expectDoc.indent) {
          expectDoc.sym.doc = GF.tok.cleanComment(first.v).slice(0, 1200);
          lastLine = endTokLine;
          expectDoc = null;
          continue;
        }
        expectDoc = null;
      }

      // decorators
      if (first.v === '@') {
        const d = dotted(la + 1, lb);
        if (d) pendingDecorators.push({ name: d.name, line: first.l, a: la + 1, b: lb });
        lastLine = endTokLine;
        continue;
      }

      let k = la, isAsync = false;
      if (first.v === 'async' && toks[k + 1] && toks[k + 1].v === 'def') { k++; isAsync = true; }
      if (toks[k].v === 'def' && toks[k + 1] && toks[k + 1].t === 'id' && toks[k + 2] && toks[k + 2].v === '(') {
        const name = toks[k + 1].v;
        const open = k + 2, close = M[open] > 0 ? M[open] : open;
        const isMethod = !!(owner && owner.kind === 'class');
        const params = parseParams(open, close, isMethod);
        let colon = close + 1;
        while (colon < lb && toks[colon].v !== ':') colon++;
        const decos = pendingDecorators;
        pendingDecorators = [];
        const isStatic = decos.some((d) => d.name === 'staticmethod');
        const isProp = decos.some((d) => d.name === 'property' || /\.setter$|\.getter$/.test(d.name));
        const sym = P.newSym(fm, {
          name,
          qname: owner ? owner.qname + '.' + name : name,
          kind: isMethod ? (name === '__init__' ? 'constructor' : isProp ? 'property' : 'method') : 'function',
          line: toks[k].l,
          endLine: endTokLine,
          params: params.names,
          minArgs: params.min,
          maxArgs: params.max,
          signature: P.text(src, toks, la, Math.min(colon, lb - 1), 240),
          doc: P.doc(src, comments, (decos[0] ? decos[0].line : first.l)),
          parent: owner,
          cls: isMethod ? owner : null,
          decorators: decos.map((d) => d.name),
          isAsync,
          isStatic,
          isTest: /^test_|^test$/.test(name) || (isMethod && owner && /^Test/.test(owner.name) && /^test/.test(name)),
        });
        for (const [pn, ty] of params.types) sym.locals.set(pn, ty);
        for (const pn of params.names) if (!sym.locals.has(pn.replace(/^\*+/, ''))) sym.locals.set(pn.replace(/^\*+/, ''), 'param');
        for (let q = open; q < colon; q++) if (toks[q].t === 'id') P.ident(sym, toks[q].v);
        for (const d of decos) { // decorators apply to the function at definition time
          const parts = d.name.split('.');
          sym.calls.push({ name: parts[parts.length - 1], chain: parts.slice(0, -1), sep: '.', line: d.line, argc: 1, decorator: true });
        }
        stack.push({ indent, sym });
        if (colon + 1 < lb) scan(colon + 1, lb, sym); // one-line body
        else expectDoc = { sym, indent };
        lastLine = endTokLine;
        continue;
      }
      if (first.v === 'class' && toks[la + 1] && toks[la + 1].t === 'id') {
        const name = toks[la + 1].v;
        const bases = [];
        let colon = la + 2;
        if (toks[colon] && toks[colon].v === '(' && M[colon] > 0) {
          for (const [s, e] of P.splitTop(toks, M, colon + 1, M[colon], false)) {
            if (toks[s + 1] && toks[s + 1].v === '=') continue; // metaclass=...
            const d = dotted(s, e);
            if (d) bases.push(d.name);
          }
          colon = M[colon] + 1;
        }
        const decos = pendingDecorators;
        pendingDecorators = [];
        const sym = P.newSym(fm, {
          name,
          qname: owner ? owner.qname + '.' + name : name,
          kind: 'class',
          line: first.l,
          endLine: endTokLine,
          bases,
          parent: owner,
          decorators: decos.map((d) => d.name),
          doc: P.doc(src, comments, decos[0] ? decos[0].line : first.l),
          signature: P.text(src, toks, la, Math.min(colon, lb - 1), 200),
          isTest: /^Test/.test(name),
        });
        stack.push({ indent, sym });
        expectDoc = { sym, indent };
        if (colon + 1 < lb) scan(colon + 1, lb, sym);
        lastLine = endTokLine;
        continue;
      }
      if (pendingDecorators.length) pendingDecorators = [];

      if (first.v === 'import' || first.v === 'from') {
        if (handleImport(la, lb)) { lastLine = endTokLine; continue; }
      }

      // class-level fields: name: type [= value] / name = value
      if (owner && owner.kind === 'class' && first.t === 'id' && toks[la + 1] && (toks[la + 1].v === ':' || toks[la + 1].v === '=')) {
        const type = toks[la + 1].v === ':' ? P.text(src, toks, la + 2, Math.max(la + 2, (() => { let q = la + 2; while (q < lb && toks[q].v !== '=') q++; return q - 1; })()), 60) : '';
        owner.fields.push({ name: first.v, type, line: first.l });
      }

      const inf = inferAssign(la, lb, owner);
      if (inf && inf.lambda) { // name = lambda args: body
        const sym = P.newSym(fm, {
          name: inf.lambda,
          qname: owner ? owner.qname + '.' + inf.lambda : inf.lambda,
          kind: owner && owner.kind === 'class' ? 'method' : 'function',
          line: first.l, endLine: endTokLine, parent: owner, cls: owner && owner.kind === 'class' ? owner : null,
          signature: P.text(src, toks, la, lb - 1, 200), isLambda: true,
        });
        scan(inf.start + 1, lb, sym);
        lastLine = endTokLine;
        continue;
      }
      scan(la, lb, owner);
      lastLine = endTokLine;
      prevIndent = indent; prevLineNo = first.l;
    }
    while (stack.length) { const s = stack.pop(); s.sym.endLine = Math.max(s.sym.line, lastLine); }
    if (fm.moduleSym) fm.moduleSym.endLine = fm.lines;
    return fm;
  }

  /** Jupyter: concatenate code cells, turning shell/magic lines into comments. */
  function parseNotebook(fm, src) {
    let code = '';
    try {
      const nb = JSON.parse(src);
      const cells = nb.cells || (nb.worksheets && nb.worksheets[0] && nb.worksheets[0].cells) || [];
      const parts = [];
      cells.forEach((c, idx) => {
        if (c.cell_type !== 'code') return;
        const s = Array.isArray(c.source) ? c.source.join('') : String(c.source || c.input || '');
        parts.push('# ---- cell ' + (idx + 1) + ' ----\n' + s.split('\n').map((l) => (/^\s*[%!]/.test(l) ? '# ' + l : l)).join('\n'));
      });
      code = parts.join('\n\n');
    } catch (e) {
      fm.warnings.push('notebook JSON could not be read');
    }
    fm.derivedSource = code;
    return parsePython(fm, code);
  }

  P.register({ id: 'python', name: 'Python', short: 'PY', color: '#3572A5', exts: ['.py', '.pyw', '.pyi', '.pyx', '.pxd'], filenames: ['sconstruct', 'sconscript'], parse: parsePython });
  P.register({ id: 'ipynb', name: 'Jupyter', short: 'NB', color: '#DA5B0B', exts: ['.ipynb'], parse: parseNotebook, resolveAs: 'python' });
  P.parsePython = parsePython;
})(typeof window !== 'undefined' ? window : globalThis);
