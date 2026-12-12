/* GitFiler - JavaScript / TypeScript parser (also JSX/TSX and the script parts of Vue, Svelte and Astro files).
 *
 * Finds functions (declarations, arrow functions and function expressions bound to a name, object and
 * class methods, class fields holding functions, prototype / exports assignments), classes (extends /
 * implements), TypeScript interfaces / types / enums / namespaces, React components, test blocks
 * (describe / it / test), ES imports and re-exports, require(), dynamic import(), exports (ESM and
 * CommonJS) and calls (plain, member chains, `new`, JSX elements) plus functions passed as values. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const P = GF.parse;
  const U = GF.util;

  const NOT_CALL = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete',
    'void', 'throw', 'do', 'else', 'case', 'await', 'yield', 'function', 'class', 'super', 'import', 'export', 'from', 'as', 'let', 'const',
    'var', 'async', 'static', 'satisfies', 'keyof', 'infer', 'is', 'asserts', 'declare', 'readonly', 'abstract', 'override', 'public',
    'private', 'protected', 'extends', 'implements', 'interface', 'enum', 'namespace', 'debugger', 'this', 'true', 'false', 'null',
    'undefined', 'unique', 'accessor', 'default', 'try', 'finally', 'break', 'continue']);
  const MODIFIERS = new Set(['static', 'async', 'public', 'private', 'protected', 'readonly', 'abstract', 'override', 'declare', 'get', 'set', 'accessor', 'export', 'default']);
  const TEST_FNS = new Set(['describe', 'it', 'test', 'context', 'suite', 'specify', 'fdescribe', 'fit', 'xdescribe', 'xit', 'xtest', 'bench', 'scenario', 'feature']);
  const TEST_MODS = new Set(['only', 'skip', 'each', 'todo', 'concurrent', 'failing', 'sequential', 'serial', 'runIf', 'skipIf', 'fails']);
  const STMT_KW = new Set(['const', 'let', 'var', 'function', 'class', 'export', 'import', 'return', 'if', 'for', 'while', 'switch', 'try', 'throw', 'interface', 'type', 'enum']);
  const REF_PREV = new Set(['(', ',', '{', ':', '=', '?', '[', '&&', '||', '??', '=>', 'return', 'default', '...']);
  const REF_NEXT = new Set([')', ',', '}', ']', ';', 'as', 'satisfies']);
  const VALUE_WORDS = new Set(['true', 'false', 'null', 'undefined', 'this', 'NaN', 'Infinity', 'arguments', 'window', 'document', 'globalThis', 'self', 'event', 'e', 'err', 'error', 'i', 'j', 'k', 'x', 'y', 'n']);

  /** Skip a TypeScript type starting at k. Returns the index of the first token after it. */
  function skipType(toks, M, k) {
    const n = toks.length;
    let cond = false;
    for (let guard = 0; guard < 300 && k < n; guard++) {
      while (toks[k] && (toks[k].v === '|' || toks[k].v === '&')) k++;
      while (toks[k] && toks[k].t === 'id' && /^(keyof|typeof|readonly|unique|infer|new|asserts|abstract)$/.test(toks[k].v) && toks[k + 1] && toks[k + 1].v !== '=>' && toks[k + 1].v !== ',' && toks[k + 1].v !== ')') k++;
      const t = toks[k];
      if (!t) return k;
      if (t.v === '{' || t.v === '[' || t.v === '(') {
        const j = M[k];
        if (j < 0) return k + 1;
        k = j + 1;
        if (t.v === '(' && toks[k] && toks[k].v === '=>') { k++; continue; }
      } else if (t.v === '<') {
        const j = P.angleFwd(toks, k, Math.min(n, k + 300));
        if (j < 0) return k;
        k = j + 1;
        continue;
      } else if (t.t === 'id' || t.t === 'str' || t.t === 'num') {
        k++;
        while (toks[k] && toks[k].v === '.' && toks[k + 1] && toks[k + 1].t === 'id') k += 2;
        if (toks[k] && toks[k].v === '<') { const j = P.angleFwd(toks, k, Math.min(n, k + 300)); if (j > 0) k = j + 1; }
        if (toks[k] && toks[k].t === 'id' && toks[k].v === 'is') { k++; continue; }
      } else if (t.v === '-' && toks[k + 1] && toks[k + 1].t === 'num') {
        k += 2;
      } else return k;
      while (toks[k] && toks[k].v === '[' && M[k] > k) k = M[k] + 1;
      const nx = toks[k];
      if (!nx) return k;
      if (nx.v === '|' || nx.v === '&') { k++; continue; }
      if (nx.t === 'id' && nx.v === 'extends') { cond = true; k++; continue; }
      if (cond && (nx.v === '?' || nx.v === ':')) { k++; continue; }
      return k;
    }
    return k;
  }

  /** TS types that say nothing about which class an object is */
  const TYPE_SKIP = new Set(['string', 'number', 'boolean', 'any', 'unknown', 'void', 'never', 'object', 'null', 'undefined', 'symbol', 'bigint',
    'true', 'false', 'this', 'keyof', 'typeof', 'readonly', 'unique', 'infer', 'Partial', 'Readonly', 'Required', 'Pick', 'Omit', 'Record',
    'Exclude', 'Extract', 'NonNullable', 'ReturnType', 'Parameters', 'InstanceType', 'Awaited', 'Function', 'Object', 'String', 'Number', 'Boolean']);
  /** `Foo` / `ns.Foo` / `Foo<T>` / `Foo | null` at k -> 'Foo' / 'ns.Foo', else null (unions, arrays, literals ...) */
  function typeName(toks, M, k) {
    const t = toks[k];
    if (!t || t.t !== 'id' || TYPE_SKIP.has(t.v)) return null;
    let name = t.v;
    k++;
    while (toks[k] && toks[k].v === '.' && toks[k + 1] && toks[k + 1].t === 'id') { name += '.' + toks[k + 1].v; k += 2; }
    if (toks[k] && toks[k].v === '<') { const j = P.angleFwd(toks, k, k + 200); if (j < 0) return null; k = j + 1; }
    if (toks[k] && toks[k].v === '[') return null;
    if (toks[k] && (toks[k].v === '|' || toks[k].v === '&')) { const nx = toks[k + 1]; if (!nx || !/^(null|undefined)$/.test(nx.v)) return null; }
    return name;
  }

  /** Parameter names / arity / TS types from a parameter list ( ... ). */
  function params(toks, M, open, close) {
    const names = [], types = new Map(), props = [], destr = [];
    let min = 0, max = 0, rest = false;
    if (close <= open + 1) return { names, min, max, types, props, destr };
    for (const [s, e] of P.splitTop(toks, M, open + 1, close, true)) {
      let k = s, isProp = false;
      while (toks[k] && toks[k].t === 'id' && /^(public|private|protected|readonly|override)$/.test(toks[k].v) && k + 1 < e) { k++; isProp = true; }
      if (toks[k] && toks[k].v === '...') { rest = true; k++; }
      let name = toks[k] && toks[k].t === 'id' ? toks[k].v : toks[k] && (toks[k].v === '{' || toks[k].v === '[') ? '{…}' : '?';
      if (name === 'this') continue; // TS `this` parameter
      if (name === '{…}' && M[k] > k) { for (let q = k + 1; q < M[k]; q++) if (toks[q].t === 'id' && toks[q + 1] && /^[,}\]=]$/.test(toks[q + 1].v)) destr.push(toks[q].v); }
      let optional = rest;
      for (let q = k + 1; q < e; q++) {
        const v = toks[q].v;
        if (v === '=' || (v === '?' && q === k + 1)) { optional = true; break; }
        if ((v === '{' || v === '[' || v === '(') && M[q] > q) q = M[q];
      }
      if (name !== '{…}' && name !== '?') {
        let q = k + 1;
        if (toks[q] && toks[q].v === '?') q++;
        if (toks[q] && toks[q].v === ':') { const ty = typeName(toks, M, q + 1); if (ty) types.set(name, ty); }
        if (isProp) props.push({ name, type: types.get(name) || null });
      }
      names.push(name);
      max++;
      if (!optional) min = max;
    }
    return { names, min, max: rest ? 99 : max, types, props, destr };
  }

  /**
   * @param fm   FileModel
   * @param src  source (for SFCs: everything outside the script blocks blanked out)
   * @param opt  {jsx, comp: symbol that owns top-level code (Vue/Svelte/Astro component)}
   */
  function parseScript(fm, src, opt) {
    opt = opt || {};
    const tk = GF.tok.tokenize(src, 'js', { jsx: !!opt.jsx });
    fm.lines = Math.max(fm.lines || 0, tk.lines);
    const toks = tk.toks, comments = tk.comments, n = toks.length;
    const M = GF.tok.matchBrackets(toks);
    const stem = U.basename(fm.path).replace(/\.[^.]+$/, '').replace(/\.(d|test|spec|stories|story)$/, '');
    const jsxBefore = new Int32Array(n + 1); // prefix counts of JSX tokens (component detection)
    for (let k = 0; k < n; k++) jsxBefore[k + 1] = jsxBefore[k] + (toks[k].t === 'jsx' ? 1 : 0);
    const hasJsx = (a, b) => jsxBefore[Math.min(n, b + 1)] - jsxBefore[Math.max(0, a)] > 0;

    const stack = [{ kind: 'file', end: n, sym: null, name: '' }];
    const pending = new Map(); // token index of a function/class expression -> {name, exported, cls, kind}
    let modSym = opt.comp || null;
    const moduleSym = (line) => modSym || (modSym = P.moduleSym(fm, line));

    if (!fm.varTypes) fm.varTypes = new Map(); // file-level `const x = new Foo()` / `const x: Foo` / `const app = express()`
    const top = () => stack[stack.length - 1];
    const classCtx = () => { for (let s = stack.length - 1; s >= 0; s--) if (stack[s].kind === 'class' && stack[s].sym && stack[s].sym.kind === 'class') return stack[s].sym; return null; };
    const fieldTypesOf = (cls) => cls.fieldTypes || (cls.fieldTypes = new Map());
    /** what a value expression at k creates: `new a.Foo(` -> 'a.Foo', `express()` / `express.Router()` -> '()express.Router' */
    function newTypeAt(k) {
      if (toks[k] && toks[k].v === 'await') k++;
      if (!toks[k]) return null;
      const isNew = toks[k].v === 'new';
      if (isNew) k++;
      if (!toks[k] || toks[k].t !== 'id' || NOT_CALL.has(toks[k].v)) return null;
      let name = toks[k].v;
      k++;
      while (toks[k] && toks[k].v === '.' && toks[k + 1] && toks[k + 1].t === 'id') { name += '.' + toks[k + 1].v; k += 2; }
      if (toks[k] && toks[k].v === '<') { const j = P.angleFwd(toks, k, k + 200); if (j > 0) k = j + 1; }
      if (isNew) return name;
      if (!toks[k] || toks[k].v !== '(' || M[k] < k) return null;
      const after = toks[M[k] + 1];
      if (after && (after.v === '.' || after.v === '(' || after.v === '?.')) return null; // foo().bar - type of the chain unknown
      return '()' + name;
    }
    /** a variable declared in the current function (shadows outer names) or a typed file-level variable */
    function recordVar(name, type) {
      const o = fnOwner();
      if (o && o.kind !== 'class') { if (o.locals.size < 400) o.locals.set(name, type || 'var'); }
      else if (!o && type && !fm.varTypes.has(name)) fm.varTypes.set(name, type);
    }
    /** innermost function-like symbol (calls belong to it) */
    const fnOwner = () => { for (let s = stack.length - 1; s >= 0; s--) if (stack[s].sym && (stack[s].kind === 'fn' || stack[s].kind === 'class')) return stack[s].sym; return null; };
    const callOwner = (line) => fnOwner() || moduleSym(line);
    /** owner for a new declaration: enclosing function / test / class symbol */
    const declOwner = () => { for (let s = stack.length - 1; s >= 0; s--) { const c = stack[s]; if (c.kind === 'fn' || c.kind === 'class') return c.sym; } return opt.comp || null; };
    const nsPrefix = () => { for (let s = stack.length - 1; s >= 0; s--) if (stack[s].kind === 'ns' || stack[s].kind === 'obj') return stack[s].name; return ''; };

    function exportedAt(i) {
      let exp = false, def = false;
      for (let k = i - 1; k >= 0 && k >= i - 4; k--) {
        const v = toks[k].v;
        if (toks[k].t !== 'id') break;
        if (v === 'export') { exp = true; break; }
        if (v === 'default') def = true;
        else if (!/^(async|declare|abstract)$/.test(v)) break;
      }
      return { exp: exp || def, def };
    }
    function atStatementStart(i) {
      const p = toks[i - 1];
      if (!p) return true;
      if (p.v === ';' || p.v === '}' || p.v === '{') return true;
      if (p.l < toks[i].l && (p.t !== 'op' || p.v === ')' || p.v === ']')) return true;
      return false;
    }

    /** A function expression / arrow function starting at k: {open, close, bodyStart, end, isAsync, name} or null. */
    function fnAt(k) {
      let a = k, isAsync = false;
      if (!toks[a]) return null;
      if (toks[a].v === 'async' && toks[a + 1] && toks[a + 1].l === toks[a].l) { isAsync = true; a++; }
      if (!toks[a]) return null;
      if (toks[a].v === 'function') {
        let q = a + 1, name = null;
        if (toks[q] && toks[q].v === '*') q++;
        if (toks[q] && toks[q].t === 'id') { name = toks[q].v; q++; }
        if (toks[q] && toks[q].v === '<') { const j = P.angleFwd(toks, q, q + 300); if (j > 0) q = j + 1; }
        if (!toks[q] || toks[q].v !== '(' || M[q] < 0) return null;
        const close = M[q];
        let b = close + 1;
        if (toks[b] && toks[b].v === ':') b = skipType(toks, M, b + 1);
        if (!toks[b] || toks[b].v !== '{' || M[b] < 0) return null;
        return { open: q, close, bodyStart: b, end: M[b], isAsync, name, kw: a };
      }
      if (toks[a].v === '<') { const j = P.angleFwd(toks, a, a + 200); if (j < 0) return null; a = j + 1; }
      let open, close, arrow;
      if (toks[a] && toks[a].v === '(' && M[a] > a) {
        open = a; close = M[a];
        let b = close + 1;
        if (toks[b] && toks[b].v === ':') b = skipType(toks, M, b + 1);
        if (!toks[b] || toks[b].v !== '=>') return null;
        arrow = b;
      } else if (toks[a] && toks[a].t === 'id' && toks[a + 1] && toks[a + 1].v === '=>') {
        open = a; close = a; arrow = a + 1;
      } else return null;
      const b = arrow + 1;
      if (!toks[b]) return null;
      if (toks[b].v === '{' && M[b] > b) return { open, close, bodyStart: b, end: M[b], isAsync, arrow: true };
      return { open, close, bodyStart: b, end: exprEnd(b), isAsync, arrow: true, expr: true };
    }
    /** End (inclusive) of an expression starting at b. */
    function exprEnd(b) {
      for (let k = b; k < n; k++) {
        const t = toks[k];
        if (t.t === 'op') {
          if ((t.v === '(' || t.v === '[' || t.v === '{') && M[k] > k) { k = M[k]; continue; }
          if (t.v === ')' || t.v === ']' || t.v === '}' || t.v === ',' || t.v === ';') return Math.max(b, k - 1);
        } else if (t.t === 'id' && k > b && t.l > toks[k - 1].l && STMT_KW.has(t.v) && toks[k - 1].v !== '.') return k - 1;
      }
      return n - 1;
    }
    /** `require('x')` / `await import('x')` starting at k -> {spec, end, dynamic} */
    function requireAt(k) {
      let q = k;
      if (toks[q] && toks[q].v === 'await') q++;
      if (!toks[q]) return null;
      if ((toks[q].v === 'require' || toks[q].v === 'import') && toks[q + 1] && toks[q + 1].v === '(' && toks[q + 2] && toks[q + 2].t === 'str' && toks[q + 3] && toks[q + 3].v === ')') {
        return { spec: toks[q + 2].v, end: q + 3, dynamic: toks[q].v === 'import' };
      }
      return null;
    }
    /** names in a destructuring pattern { a, b: c, ...rest } -> [{name, alias}] */
    function patternNames(open, close) {
      const out = [];
      for (const [s, e] of P.splitTop(toks, M, open + 1, close, false)) {
        let k = s;
        if (toks[k] && toks[k].v === '...') k++;
        if (!toks[k] || toks[k].t !== 'id') continue;
        const name = toks[k].v;
        let alias = name;
        if (toks[k + 1] && toks[k + 1].v === ':' && toks[k + 2] && toks[k + 2].t === 'id') alias = toks[k + 2].v;
        out.push({ name, alias });
        void e;
      }
      return out;
    }

    /** where the scan continues after a function head: its '{', or just before an expression body */
    const cont = (f) => (f.expr ? f.bodyStart - 1 : f.bodyStart);

    function newFn(name, f, declIdx, extra) {
      extra = extra || {};
      const owner = extra.owner !== undefined ? extra.owner : declOwner();
      const prefix = extra.prefix != null ? extra.prefix : (owner ? owner.qname : nsPrefix());
      const ps = f.open != null ? (f.open === f.close ? { names: [toks[f.open].v], min: 1, max: 1 } : params(toks, M, f.open, f.close)) : { names: [], min: 0, max: 0 };
      let kind = extra.kind || (owner && owner.kind === 'class' ? 'method' : 'function');
      if (kind === 'function' && /^[A-Z]/.test(name) && hasJsx(f.bodyStart, f.end)) kind = 'component';
      const line = toks[declIdx].l;
      const sigEnd = f.arrow ? f.close : f.close;
      const sym = P.newSym(fm, {
        name, qname: (prefix ? prefix + '.' : '') + name, kind, line, endLine: toks[Math.min(n - 1, f.end)].l,
        params: ps.names, minArgs: ps.min, maxArgs: ps.max,
        signature: P.text(src, toks, declIdx, Math.max(declIdx, sigEnd), 180) + (f.arrow ? ' =>' : ''),
        doc: P.doc(src, comments, line), parent: owner, exported: !!extra.exported, isAsync: !!f.isAsync, isStatic: !!extra.isStatic,
        cls: extra.cls || (owner && owner.kind === 'class' ? owner.name : null) || null,
      });
      if (extra.isTest) sym.isTest = true;
      if (extra.escapes) sym.escapes = true;
      if (extra.defaultExport) sym.defaultExport = true;
      if (extra.decorators && extra.decorators.length) sym.decorators = extra.decorators;
      // parameters are locals (typed ones help resolve `param.method()`); TS parameter properties are class fields
      for (const pn of ps.names) if (pn !== '{…}' && pn !== '?') sym.locals.set(pn, (ps.types && ps.types.get(pn)) || 'param');
      for (const pn of ps.destr || []) if (!sym.locals.has(pn)) sym.locals.set(pn, 'param');
      if (ps.props && ps.props.length && owner && owner.kind === 'class') for (const pp of ps.props) if (pp.type) fieldTypesOf(owner).set(pp.name, pp.type);
      stack.push({ kind: 'fn', sym, end: f.end, name: sym.qname });
      return sym;
    }

    function decoratorsBefore(i) {
      const out = [];
      let k = i - 1;
      while (k >= 0 && toks[k].t === 'id' && MODIFIERS.has(toks[k].v)) k--;
      for (let guard = 0; guard < 8 && k >= 1; guard++) {
        if (toks[k].v === ')' && M[k] >= 0) { const o = M[k]; if (toks[o - 1] && toks[o - 1].t === 'id' && toks[o - 2] && toks[o - 2].v === '@') { out.unshift(toks[o - 1].v); k = o - 3; continue; } }
        if (toks[k].t === 'id' && toks[k - 1] && toks[k - 1].v === '@') { out.unshift(toks[k].v); k -= 2; continue; }
        break;
      }
      return out;
    }

    /** class / object member at i. Returns the index to continue from, or -1. */
    function member(i, ctx) {
      let k = i, isStatic = false, isAsync = false;
      while (toks[k] && toks[k].t === 'id' && MODIFIERS.has(toks[k].v) && toks[k + 1] && (toks[k + 1].t === 'id' || toks[k + 1].t === 'str' || toks[k + 1].v === '[' || toks[k + 1].v === '*' || toks[k + 1].v === '#')) {
        if (toks[k].v === 'static') isStatic = true;
        if (toks[k].v === 'async') isAsync = true;
        k++;
      }
      if (toks[k] && toks[k].v === '*') k++;
      let name = null;
      const nameIdx = k;
      if (!toks[k]) return -1;
      if (toks[k].t === 'id' || toks[k].t === 'str' || toks[k].t === 'num') { name = toks[k].v; k++; }
      else if (toks[k].v === '#' && toks[k + 1] && toks[k + 1].t === 'id') { name = '#' + toks[k + 1].v; k += 2; }
      else if (toks[k].v === '[' && M[k] > k) { name = '[' + P.text(src, toks, k + 1, M[k] - 1, 40) + ']'; k = M[k] + 1; }
      else return -1;
      if (!name || name.length > 120) return -1;
      if (toks[k] && (toks[k].v === '?' || toks[k].v === '!')) k++;
      if (toks[k] && toks[k].v === '<') { const j = P.angleFwd(toks, k, k + 300); if (j > 0) k = j + 1; }
      const cls = ctx.kind === 'class' ? ctx.sym : null;
      const decorators = ctx.kind === 'class' ? decoratorsBefore(i) : [];
      if (toks[k] && toks[k].v === '(' && M[k] > k) {
        const close = M[k];
        let b = close + 1;
        if (toks[b] && toks[b].v === ':') b = skipType(toks, M, b + 1);
        if (!toks[b] || toks[b].v !== '{' || M[b] < 0) return ctx.kind === 'class' ? close : -1; // abstract method / overload
        const f = { open: k, close, bodyStart: b, end: M[b], isAsync };
        if (cls) newFn(name, f, nameIdx, { owner: cls, kind: name === 'constructor' ? 'constructor' : 'method', isStatic, decorators, cls: cls.name });
        else newFn(name, f, nameIdx, { owner: declOwner(), prefix: ctx.name, kind: 'method', cls: ctx.name, exported: ctx.exported, escapes: true });
        return b;
      }
      if (ctx.kind === 'class' && toks[k] && (toks[k].v === '=' || toks[k].v === ':' || toks[k].v === ';')) {
        let ty = null;
        if (toks[k].v === ':') { ty = typeName(toks, M, k + 1); k = skipType(toks, M, k + 1); }
        if (toks[k] && toks[k].v === '=') {
          const f = fnAt(k + 1);
          if (f) { newFn(name, f, nameIdx, { owner: cls, kind: 'method', isStatic, decorators, cls: cls.name }); return cont(f); }
          if (!ty) ty = newTypeAt(k + 1);
        }
        if (ty && cls && /^[\w$#]+$/.test(name)) fieldTypesOf(cls).set(name, ty);
        return -1;
      }
      if (ctx.kind === 'obj' && toks[k] && toks[k].v === ':') {
        const f = fnAt(k + 1);
        if (f) { newFn(name, f, nameIdx, { owner: declOwner(), prefix: ctx.name, kind: 'method', cls: ctx.name, exported: ctx.exported, escapes: true }); return cont(f); }
        if (toks[k + 1] && toks[k + 1].v === '{' && M[k + 1] > k + 1 && (ctx.depth || 0) < 3) {
          const flat = /^(methods|computed|watch|actions|getters|mutations|filters|directives)$/.test(name);
          stack.push({ kind: 'obj', name: flat ? ctx.name : ctx.name + '.' + name, end: M[k + 1], depth: (ctx.depth || 0) + 1, exported: ctx.exported });
          return k + 1;
        }
      }
      return -1;
    }
    function memberStart(i, ctx) {
      const p = toks[i - 1];
      if (!p) return false;
      if (ctx.kind === 'class') {
        if (p.v === '{' || p.v === '}' || p.v === ';') return true;
        if (p.t === 'op' && p.v === ')' && M[i - 1] >= 0 && toks[M[i - 1] - 2] && toks[M[i - 1] - 2].v === '@') return true; // @dec(...) member
        if (p.t === 'id' && toks[i - 2] && toks[i - 2].v === '@') return true; // @dec member
        return false;
      }
      return p.v === '{' || p.v === ',';
    }

    // ---------------- main scan ----------------
    for (let i = 0; i < n; i++) {
      while (stack.length > 1 && i > stack[stack.length - 1].end) stack.pop();
      const t = toks[i];
      const ctx = top();
      if (t.t === 'jsx') {
        const nm = t.v;
        if (/^[A-Z]/.test(nm) || (nm.includes('.') && !/^[a-z]+:/.test(nm))) {
          const parts = nm.split('.');
          const o = callOwner(t.l);
          o.calls.push({ name: parts[parts.length - 1], chain: parts.slice(0, -1), sep: '.', line: t.l, argc: 0, ti: i, jsx: true });
        }
        continue;
      }
      if (t.t === 'op' && t.v === '#' && ctx.kind === 'class' && memberStart(i, ctx)) {
        const r = member(i, ctx);
        if (r >= 0) { i = Math.max(i, r); continue; }
      }
      // parameters of an anonymous arrow callback are locals of the enclosing function (they shadow outer names)
      if (t.t === 'op' && t.v === '=>') {
        const o = fnOwner();
        if (o && o.kind !== 'class' && o.locals.size < 400) {
          const p = toks[i - 1];
          if (p && p.t === 'id' && !(toks[i - 2] && toks[i - 2].v === ':')) { if (!o.locals.has(p.v)) o.locals.set(p.v, 'param'); }
          else if (p && p.v === ')' && M[i - 1] >= 0) {
            for (let q = M[i - 1] + 1; q < i - 1; q++) {
              const x = toks[q], b4 = toks[q - 1].v;
              if (x.t === 'id' && toks[q + 1] && /^[,)=:}\]?]$/.test(toks[q + 1].v) && b4 !== ':' && b4 !== '=' && b4 !== '.' && !o.locals.has(x.v)) o.locals.set(x.v, 'param');
            }
          }
        }
        continue;
      }
      if (t.t !== 'id' && !(t.t === 'str' && ctx.kind === 'obj')) continue;
      // `this.#secret()` : the tokenizer gives '#' and 'secret' separately
      const priv = t.t === 'id' && i >= 2 && toks[i - 1].v === '#' && toks[i - 1].t === 'op' && (toks[i - 2].v === '.' || toks[i - 2].v === '?.');
      const nameStart = priv ? i - 1 : i;
      const v = priv ? '#' + t.v : t.v;
      const prev = toks[nameStart - 1], next = toks[i + 1];
      const afterDot = !!prev && prev.t === 'op' && (prev.v === '.' || prev.v === '?.');

      // ---- class bodies / object literals ----
      if ((ctx.kind === 'class' || ctx.kind === 'obj') && !afterDot && memberStart(i, ctx)) {
        const r = member(i, ctx);
        if (r >= 0) { i = Math.max(i, r); continue; }
      }
      if (t.t !== 'id') continue;

      if (!afterDot) {
        // ---- this.x = new Foo() : remember the field's class ----
        if (v === 'this' && next && next.v === '.' && toks[i + 2] && toks[i + 2].t === 'id' && toks[i + 3] && toks[i + 3].v === '=' && toks[i + 4]) {
          const ty = newTypeAt(i + 4);
          const c = ty && classCtx();
          if (c && !fieldTypesOf(c).has(toks[i + 2].v)) fieldTypesOf(c).set(toks[i + 2].v, ty);
        }
        // ---- super(...) : the base class constructor ----
        if (v === 'super' && next && next.v === '(' && M[i + 1] > i + 1) {
          callOwner(t.l).calls.push({ name: 'constructor', chain: ['super'], sep: '.', line: t.l, argc: P.argCount(toks, M, i + 1), ti: i, isSuper: true });
          continue;
        }
        // ---- imports ----
        if (v === 'import' && next && next.v !== '(' && next.v !== '.') {
          let k = i + 1, typeOnly = false;
          if (toks[k] && toks[k].v === 'type' && toks[k + 1] && (toks[k + 1].v === '{' || toks[k + 1].v === '*' || (toks[k + 1].t === 'id' && toks[k + 1].v !== 'from'))) { typeOnly = true; k++; }
          const imp = { kind: 'esm', spec: '', names: [], def: null, ns: null, line: t.l, typeOnly };
          if (toks[k] && toks[k].t === 'str') { imp.spec = toks[k].v; imp.sideEffect = true; k++; }
          else {
            if (toks[k] && toks[k].t === 'id' && toks[k].v !== 'from') {
              if (toks[k + 1] && toks[k + 1].v === '=') { // TS: import x = require('y') / import x = A.B
                const req = requireAt(k + 2);
                if (req) { fm.imports.push({ kind: 'require', spec: req.spec, def: toks[k].v, line: t.l }); i = req.end; }
                continue;
              }
              imp.def = toks[k].v; k++;
              if (toks[k] && toks[k].v === ',') k++;
            }
            if (toks[k] && toks[k].v === '*' && toks[k + 1] && toks[k + 1].v === 'as' && toks[k + 2]) { imp.ns = toks[k + 2].v; k += 3; }
            else if (toks[k] && toks[k].v === '{' && M[k] > k) {
              const close = M[k];
              for (const [s, e] of P.splitTop(toks, M, k + 1, close, false)) {
                let q = s;
                if (toks[q] && toks[q].v === 'type' && q + 1 < e) q++;
                if (!toks[q] || (toks[q].t !== 'id' && toks[q].t !== 'str')) continue;
                const name = toks[q].v;
                const alias = toks[q + 1] && toks[q + 1].v === 'as' && toks[q + 2] ? toks[q + 2].v : name;
                imp.names.push({ name, alias });
                void e;
              }
              k = close + 1;
            }
            if (toks[k] && toks[k].v === 'from' && toks[k + 1] && toks[k + 1].t === 'str') { imp.spec = toks[k + 1].v; k += 2; }
          }
          if (imp.spec) fm.imports.push(imp);
          i = Math.max(i, k - 1);
          continue;
        }
        if (v === 'import' && next && next.v === '(' && toks[i + 2] && toks[i + 2].t === 'str') {
          fm.imports.push({ kind: 'dynamic', spec: toks[i + 2].v, line: t.l });
          continue;
        }
        if (v === 'require' && next && next.v === '(' && toks[i + 2] && toks[i + 2].t === 'str' && (!prev || prev.v !== 'function')) {
          fm.imports.push({ kind: 'require', spec: toks[i + 2].v, line: t.l });
          i += 3;
          continue;
        }
        // ---- exports without a declaration ----
        if (v === 'export' && next) {
          let k = i + 1;
          if (toks[k].v === 'type' && toks[k + 1] && toks[k + 1].v === '{') k++;
          if (toks[k].v === '{' && M[k] > k) {
            const close = M[k];
            const names = [];
            for (const [s] of P.splitTop(toks, M, k + 1, close, false)) {
              let q = s;
              if (toks[q] && toks[q].v === 'type') q++;
              if (!toks[q] || (toks[q].t !== 'id' && toks[q].t !== 'str')) continue;
              const local = toks[q].v;
              const name = toks[q + 1] && toks[q + 1].v === 'as' && toks[q + 2] ? toks[q + 2].v : local;
              names.push({ name: local, alias: name });
            }
            if (toks[close + 1] && toks[close + 1].v === 'from' && toks[close + 2] && toks[close + 2].t === 'str') {
              fm.reexports.push({ spec: toks[close + 2].v, names, line: t.l });
              fm.imports.push({ kind: 'reexport', spec: toks[close + 2].v, names, line: t.l });
              i = close + 2;
            } else {
              for (const x of names) fm.exports.push({ name: x.alias, local: x.name, line: t.l });
              i = close;
            }
            continue;
          }
          if (toks[k].v === '*') {
            let q = k + 1, as = null;
            if (toks[q] && toks[q].v === 'as' && toks[q + 1]) { as = toks[q + 1].v; q += 2; }
            if (toks[q] && toks[q].v === 'from' && toks[q + 1] && toks[q + 1].t === 'str') {
              fm.reexports.push({ spec: toks[q + 1].v, star: !as, as, line: t.l });
              fm.imports.push({ kind: 'reexport', spec: toks[q + 1].v, star: !as, ns: as, line: t.l });
              i = q + 1;
            }
            continue;
          }
          if (toks[k].v === '=' && toks[k + 1] && toks[k + 1].t === 'id') { fm.exports.push({ name: 'default', local: toks[k + 1].v, line: t.l }); continue; } // TS export =
          if (toks[k].v === 'default' && toks[k + 1] && toks[k + 1].t === 'id' && !/^(function|class|async|abstract|interface)$/.test(toks[k + 1].v)) {
            const q = k + 1;
            if (!toks[q + 1] || toks[q + 1].v === ';' || toks[q + 1].l > toks[q].l) { fm.exports.push({ name: 'default', local: toks[q].v, line: t.l }); i = q; continue; }
          }
          if (toks[k].v === 'default' && toks[k + 1] && toks[k + 1].v === '{' && M[k + 1] > k + 1) {
            // export default { ... }  (Vue options object, config objects)
            const nm = opt.comp ? opt.comp.name : stem;
            stack.push({ kind: 'obj', name: nm, end: M[k + 1], depth: 0, exported: true });
            i = k + 1;
            continue;
          }
          if (toks[k].v === 'default') {
            const f = fnAt(k + 1);
            if (f && !f.kw) { newFn(stem === 'index' ? U.basename(U.dirname(fm.path)) || stem : stem, f, k, { exported: true, defaultExport: true }); i = cont(f); continue; }
          }
          continue;
        }
        // ---- function declarations / expressions ----
        if (v === 'function') {
          let k = i + 1;
          if (toks[k] && toks[k].v === '*') k++;
          let name = null;
          if (toks[k] && toks[k].t === 'id') { name = toks[k].v; k++; }
          if (toks[k] && toks[k].v === '<') { const j = P.angleFwd(toks, k, k + 300); if (j > 0) k = j + 1; }
          if (!toks[k] || toks[k].v !== '(' || M[k] < 0) continue;
          const close = M[k];
          let b = close + 1;
          if (toks[b] && toks[b].v === ':') b = skipType(toks, M, b + 1);
          if (!toks[b] || toks[b].v !== '{' || M[b] < 0) { i = close; continue; } // overload / declare function
          const isAsync = !!prev && prev.v === 'async';
          const pend = pending.get(i) || (isAsync ? pending.get(i - 1) : null);
          const ex = exportedAt(isAsync ? i - 1 : i);
          let nm = (pend && pend.name) || name;
          if (!nm && ex.def) nm = stem === 'index' ? U.basename(U.dirname(fm.path)) || stem : stem;
          if (!nm) { // anonymous callback: its calls belong to the enclosing function, its parameters shadow outer names
            const o = fnOwner();
            if (o && o.kind !== 'class') for (const pn of params(toks, M, k, close).names) if (pn !== '{…}' && pn !== '?' && !o.locals.has(pn)) o.locals.set(pn, 'param');
            continue;
          }
          // a named function *expression* handed to a call (`on('x', function onX() {})`) is a callback
          const fs = isAsync ? i - 1 : i;
          const isExpr = !pend && !ex.exp && !atStatementStart(fs) && !!toks[fs - 1] && /^[(,:?=]$|^(\|\||&&|\?\?|return|=>)$/.test(toks[fs - 1].v);
          newFn(nm, { open: k, close, bodyStart: b, end: M[b], isAsync }, pend && pend.declIdx != null ? pend.declIdx : i, {
            exported: ex.exp || (pend && pend.exported), defaultExport: ex.def || (pend && pend.defaultExport),
            kind: pend && pend.kind, cls: pend && pend.cls, prefix: pend ? pend.prefix : undefined, owner: pend ? pend.owner : undefined, escapes: (pend && pend.escapes) || isExpr,
          });
          i = b;
          continue;
        }
        // ---- classes ----
        if (v === 'class' && (!prev || prev.v !== '.')) {
          let k = i + 1, name = null;
          if (toks[k] && toks[k].t === 'id' && toks[k].v !== 'extends' && toks[k].v !== 'implements') { name = toks[k].v; k++; }
          const bases = [];
          let open = -1;
          for (; k < n && k < i + 500; k++) {
            const tv = toks[k].v;
            if (tv === '{') { open = k; break; }
            if (tv === ';') break;
            if ((tv === 'extends' || tv === 'implements' || tv === ',') && toks[k + 1] && toks[k + 1].t === 'id') {
              let q = k + 1, nm = toks[q].v;
              while (toks[q + 1] && toks[q + 1].v === '.' && toks[q + 2] && toks[q + 2].t === 'id') { nm += '.' + toks[q + 2].v; q += 2; }
              if (toks[q + 1] && toks[q + 1].v === '(') { // extends mixin(Base) - the call result; record the call + inner base
                const c = M[q + 1];
                if (c > q + 1 && toks[q + 2] && toks[q + 2].t === 'id') bases.push(toks[q + 2].v);
              } else bases.push(nm);
            }
            if ((tv === '(' || tv === '[') && M[k] > k) k = M[k];
            else if (tv === '<') { const j = P.angleFwd(toks, k, k + 300); if (j > 0) k = j; }
          }
          if (open < 0 || M[open] < 0) continue;
          const pend = pending.get(i);
          const ex = exportedAt(i);
          if (!name) name = (pend && pend.name) || (ex.def ? stem : null);
          const owner = declOwner();
          const sym = name ? P.newSym(fm, {
            name, qname: (owner ? owner.qname + '.' : nsPrefix() ? nsPrefix() + '.' : '') + name, kind: 'class', line: t.l, endLine: toks[M[open]].l,
            bases, exported: ex.exp || !!(pend && pend.exported), signature: P.text(src, toks, i, open - 1, 180), doc: P.doc(src, comments, t.l), parent: owner,
          }) : null;
          if (sym) { sym.decorators = decoratorsBefore(i); if (ex.def) sym.defaultExport = true; }
          stack.push({ kind: 'class', sym: sym || callOwner(t.l), end: M[open], name: sym ? sym.qname : '' });
          i = open;
          continue;
        }
        // ---- TypeScript declarations ----
        if ((v === 'interface' || v === 'enum') && next && next.t === 'id' && atStatementStartish(i)) {
          let k = i + 2;
          const bases = [];
          for (; k < n && k < i + 300; k++) {
            const tv = toks[k].v;
            if (tv === '{') break;
            if ((tv === 'extends' || tv === ',') && toks[k + 1] && toks[k + 1].t === 'id') bases.push(toks[k + 1].v);
            if (tv === '<') { const j = P.angleFwd(toks, k, k + 300); if (j > 0) k = j; }
          }
          if (!toks[k] || toks[k].v !== '{' || M[k] < 0) continue;
          const ex = exportedAt(i);
          P.newSym(fm, { name: next.v, qname: (nsPrefix() ? nsPrefix() + '.' : '') + next.v, kind: v, line: t.l, endLine: toks[M[k]].l, bases, exported: ex.exp, doc: P.doc(src, comments, t.l), signature: P.text(src, toks, i, k - 1, 160), parent: declOwner() });
          i = M[k];
          continue;
        }
        if (v === 'type' && next && next.t === 'id' && toks[i + 2] && (toks[i + 2].v === '=' || toks[i + 2].v === '<') && atStatementStartish(i)) {
          const ex = exportedAt(i);
          // the type expression itself is not code: skip it (method signatures in it are not calls)
          let k = i + 2;
          if (toks[k].v === '<') { const j = P.angleFwd(toks, k, k + 400); k = j > 0 ? j + 1 : k; }
          let end = i + 1;
          if (toks[k] && toks[k].v === '=') { end = skipType(toks, M, k + 1) - 1; if (toks[end + 1] && toks[end + 1].v === ';') end++; }
          P.newSym(fm, { name: next.v, qname: (nsPrefix() ? nsPrefix() + '.' : '') + next.v, kind: 'type', line: t.l, endLine: toks[Math.max(i, Math.min(n - 1, end))].l, exported: ex.exp, doc: P.doc(src, comments, t.l), signature: P.text(src, toks, i, Math.min(n - 1, i + 12), 160), parent: declOwner() });
          i = Math.max(i + 1, end);
          continue;
        }
        if ((v === 'namespace' || v === 'module') && next && next.t === 'id' && atStatementStartish(i)) {
          let k = i + 1, name = next.v;
          while (toks[k + 1] && toks[k + 1].v === '.' && toks[k + 2] && toks[k + 2].t === 'id') { name += '.' + toks[k + 2].v; k += 2; }
          if (toks[k + 1] && toks[k + 1].v === '{' && M[k + 1] > k + 1) {
            stack.push({ kind: 'ns', name: (nsPrefix() ? nsPrefix() + '.' : '') + name, end: M[k + 1], exported: exportedAt(i).exp });
            i = k + 1;
          }
          continue;
        }
        if (v === 'declare' && next && ((next.v === 'module' && toks[i + 2] && toks[i + 2].t === 'str') || next.v === 'global')) {
          let k = i + 2;
          while (k < n && toks[k].v !== '{' && k < i + 6) k++;
          if (toks[k] && toks[k].v === '{' && M[k] > k) i = M[k];
          continue;
        }
        // ---- variables bound to functions / classes / objects / require() ----
        if ((v === 'const' || v === 'let' || v === 'var') && next) {
          let k = i + 1;
          if (next.v === 'enum') continue;
          const ex = exportedAt(i);
          if ((next.v === '{' || next.v === '[') && M[k] > k) {
            const close = M[k];
            if (toks[close + 1] && toks[close + 1].v === '=') {
              const req = requireAt(close + 2);
              if (req && next.v === '{') { fm.imports.push({ kind: req.dynamic ? 'dynamic' : 'require', spec: req.spec, names: patternNames(k, close), line: t.l }); i = req.end; continue; }
              // file level `const { a, b: c } = lib` : a -> lib.a, c -> lib.b
              let q = close + 2;
              if (next.v === '{' && !fnOwner() && toks[q] && toks[q].t === 'id' && !NOT_CALL.has(toks[q].v)) {
                let target = toks[q].v;
                q++;
                while (toks[q] && toks[q].v === '.' && toks[q + 1] && toks[q + 1].t === 'id') { target += '.' + toks[q + 1].v; q += 2; }
                if (!toks[q] || toks[q].v === ';' || toks[q].l > toks[q - 1].l) {
                  if (!fm.aliases) fm.aliases = new Map();
                  for (const x of patternNames(k, close)) if (x.alias !== target) fm.aliases.set(x.alias, target + '.' + x.name);
                }
              }
            }
            for (const x of patternNames(k, close)) recordVar(x.alias, null);
            i = close;
            continue;
          }
          if (!next || next.t !== 'id') continue;
          const name = next.v;
          k = i + 2;
          let vty = null;
          if (toks[k] && toks[k].v === '!') k++;
          if (toks[k] && toks[k].v === ':') { vty = typeName(toks, M, k + 1); k = skipType(toks, M, k + 1); }
          if (!toks[k] || toks[k].v !== '=') { recordVar(name, vty); i = Math.max(i, k - 1); continue; }
          k++;
          const req = requireAt(k);
          if (req) { fm.imports.push({ kind: req.dynamic ? 'dynamic' : 'require', spec: req.spec, def: name, line: t.l }); i = req.end; continue; }
          recordVar(name, vty || newTypeAt(k));
          const f = fnAt(k);
          if (f) {
            if (f.kw != null) { pending.set(f.kw, { name, exported: ex.exp, defaultExport: ex.def, declIdx: i + 1 }); if (f.isAsync) pending.set(f.kw - 1, pending.get(f.kw)); i = k - 1; continue; }
            newFn(name, f, i + 1, { exported: ex.exp });
            i = cont(f);
            continue;
          }
          if (toks[k] && toks[k].v === 'class') { pending.set(k, { name, exported: ex.exp }); i = k - 1; continue; }
          if (toks[k] && toks[k].v === '{' && M[k] > k && (ctx.kind === 'file' || ctx.kind === 'ns')) {
            stack.push({ kind: 'obj', name: (nsPrefix() ? nsPrefix() + '.' : '') + name, end: M[k], depth: 0, exported: ex.exp });
            i = k;
            continue;
          }
          // wrapped: memo(() => ...), forwardRef(function X() {}), useCallback(async () => {}, [])
          let q = k;
          if (toks[q] && toks[q].v === 'await') q++;
          while (toks[q] && toks[q].t === 'id' && toks[q + 1] && toks[q + 1].v === '.' && toks[q + 2] && toks[q + 2].t === 'id') q += 2;
          if (toks[q] && toks[q].t === 'id' && toks[q + 1] && toks[q + 1].v === '<' ) { const j = P.angleFwd(toks, q + 1, q + 200); if (j > 0 && toks[j + 1] && toks[j + 1].v === '(') q = j; }
          if (toks[q] && (toks[q].t === 'id' || toks[q].v === '>') && toks[q + 1] && toks[q + 1].v === '(' && M[q + 1] > q + 1) {
            const inner = fnAt(q + 2);
            if (inner) {
              // keep the wrapper call (memo / useCallback ...) as a call of the enclosing function
              if (toks[q].t === 'id' && !NOT_CALL.has(toks[q].v)) {
                const chain = [];
                for (let z = q - 1; z > k - 1 && toks[z].v === '.'; z -= 2) chain.unshift(toks[z - 1].v);
                callOwner(t.l).calls.push({ name: toks[q].v, chain, sep: '.', line: toks[q].l, argc: P.argCount(toks, M, q + 1), ti: q });
              }
              if (inner.kw != null) { pending.set(inner.kw, { name, exported: ex.exp, declIdx: i + 1, escapes: true }); i = q + 1; continue; }
              newFn(name, inner, i + 1, { exported: ex.exp, escapes: true, kind: /^[A-Z]/.test(name) && hasJsx(inner.bodyStart, inner.end) ? 'component' : undefined });
              i = cont(inner);
              continue;
            }
          }
          // `const b = a` / `export const b = a as T` at file level: another name for a
          if (!fnOwner() && toks[k] && toks[k].t === 'id' && !NOT_CALL.has(toks[k].v) && !VALUE_WORDS.has(toks[k].v)) {
            let q2 = k + 1, target = toks[k].v;
            while (toks[q2] && toks[q2].v === '.' && toks[q2 + 1] && toks[q2 + 1].t === 'id') { target += '.' + toks[q2 + 1].v; q2 += 2; }
            while (toks[q2] && (toks[q2].v === 'as' || toks[q2].v === 'satisfies')) q2 = skipType(toks, M, q2 + 1);
            if (!toks[q2] || toks[q2].v === ';' || toks[q2].v === ',' || toks[q2].l > toks[q2 - 1].l) {
              if (!fm.aliases) fm.aliases = new Map();
              if (target !== name) fm.aliases.set(name, target);
            }
          }
          i = k - 1;
          continue;
        }
        // ---- a.b.c = function / module.exports / exports.x / X.prototype.y ----
        if (next && next.v === '.' && v !== 'this' && (atStatementStart(i) || (v === 'module' && prev && prev.v === '=' && toks[i - 2] && toks[i - 2].v === 'exports'))) {
          let k = i + 1;
          const parts = [v];
          while (toks[k] && toks[k].v === '.' && toks[k + 1] && toks[k + 1].t === 'id') { parts.push(toks[k + 1].v); k += 2; }
          if (toks[k] && toks[k].v === '=' && parts.length >= 2 && toks[k + 1]) {
            const rhs = k + 1;
            const isMod = parts[0] === 'module' && parts[1] === 'exports';
            const isExp = parts[0] === 'exports' || isMod;
            if (isMod && parts.length === 2) {
              const f = fnAt(rhs);
              if (f) {
                if (f.kw != null) { pending.set(f.kw, { name: f.name || stem, exported: true, defaultExport: true, declIdx: i }); i = rhs - 1; continue; }
                newFn(stem, f, i, { exported: true, defaultExport: true }); i = cont(f); continue;
              }
              const req = requireAt(rhs);
              if (req) { fm.reexports.push({ spec: req.spec, star: true, cjs: true, line: t.l }); fm.imports.push({ kind: 'require', spec: req.spec, line: t.l, reexport: true }); i = req.end; continue; }
              if (toks[rhs].v === '{' && M[rhs] > rhs) {
                for (const [s, e] of P.splitTop(toks, M, rhs + 1, M[rhs], false)) {
                  const a = toks[s];
                  if (!a || a.t !== 'id') continue;
                  if (e === s + 1) fm.exports.push({ name: a.v, local: a.v, line: a.l, cjs: true });
                  else if (toks[s + 1].v === ':' && toks[s + 2] && toks[s + 2].t === 'id' && e === s + 3) fm.exports.push({ name: a.v, local: toks[s + 2].v, line: a.l, cjs: true });
                }
                stack.push({ kind: 'obj', name: stem, end: M[rhs], depth: 0, exported: true });
                i = rhs;
                continue;
              }
              if (toks[rhs].t === 'id' && toks[rhs].v !== 'class') { fm.exports.push({ name: 'default', local: toks[rhs].v, line: t.l, cjs: true }); i = rhs; continue; }
              if (toks[rhs].v === 'class') { pending.set(rhs, { name: stem, exported: true }); i = rhs - 1; continue; }
              continue;
            }
            const name = parts[parts.length - 1];
            const f = fnAt(rhs);
            let extra;
            if (isExp) extra = { exported: true, prefix: '', owner: null };
            else if (parts.length === 3 && parts[1] === 'prototype') extra = { kind: 'method', cls: parts[0], prefix: parts[0], owner: null, escapes: true };
            else extra = { kind: 'method', cls: parts.slice(0, -1).join('.'), prefix: parts.slice(0, -1).join('.'), owner: null, escapes: true };
            if (f) {
              if (f.kw != null) { pending.set(f.kw, Object.assign({ name, declIdx: i }, extra)); i = rhs - 1; continue; }
              newFn(name, f, i, extra);
              i = cont(f);
              continue;
            }
            if (isExp && toks[rhs].t === 'id' && (!toks[rhs + 1] || toks[rhs + 1].v === ';' || toks[rhs + 1].l > toks[rhs].l)) fm.exports.push({ name, local: toks[rhs].v, line: t.l, cjs: true });
            else if (isExp) { const req = requireAt(rhs); if (req) fm.reexports.push({ spec: req.spec, names: [{ name: '*', alias: name }], line: t.l }); }
            if (toks[rhs].v === 'class') pending.set(rhs, { name, exported: isExp });
          }
        }
        // ---- tests: describe('x', () => {...}) / it.each(...)('x', fn) ----
        if (TEST_FNS.has(v) && next) {
          let k = i + 1;
          while (toks[k] && toks[k].v === '.' && toks[k + 1] && TEST_MODS.has(toks[k + 1].v)) k += 2;
          if (toks[k] && toks[k].t === 'str' && toks[k - 1].v === 'each') k++; // each`table`
          if (toks[k] && toks[k].v === '(' && M[k] > k) {
            let open = k;
            if (toks[k - 1].v === 'each' && toks[M[k] + 1] && toks[M[k] + 1].v === '(') open = M[k] + 1;
            const a0 = toks[open + 1];
            const close = M[open];
            if (a0 && (a0.t === 'str' || a0.t === 'id') && close > open) {
              let fnStart = -1;
              for (let q = open + 1; q < close; q++) {
                if (toks[q].v === ',') { fnStart = q + 1; break; }
                if ((toks[q].v === '(' || toks[q].v === '[' || toks[q].v === '{') && M[q] > q) q = M[q];
              }
              const f = fnStart > 0 ? fnAt(fnStart) : null;
              if (f) {
                const label = (a0.t === 'str' ? a0.v.replace(/\$\{\}/g, '…') : a0.v).replace(/\s+/g, ' ').slice(0, 90) || v;
                const owner = declOwner();
                const sym = newFn(label, f, i, { kind: 'test', isTest: true, owner, prefix: '' });
                sym.qname = owner && owner.isTest ? owner.qname + ' › ' + label : label;
                sym.testKind = v;
                i = cont(f);
                continue;
              }
            }
          }
        }
        // `new Foo` without parentheses
        if (v === 'new' && next && next.t === 'id') {
          let k = i + 1;
          const chain = [];
          while (toks[k + 1] && toks[k + 1].v === '.' && toks[k + 2] && toks[k + 2].t === 'id') { chain.push(toks[k].v); k += 2; }
          if (!toks[k + 1] || (toks[k + 1].v !== '(' && toks[k + 1].v !== '<')) {
            callOwner(t.l).calls.push({ name: toks[k].v, chain, sep: '.', line: t.l, argc: 0, ti: k, isNew: true });
            i = k;
          }
          continue;
        }
      }

      // ---- calls ----
      let open = -1;
      if (next && next.v === '(') open = i + 1;
      else if (next && next.v === '?.' && toks[i + 2] && toks[i + 2].v === '(') open = i + 2;
      else if (next && next.v === '<') open = genericOpen(i + 1);
      if (open > 0 && M[open] > open) {
        if (NOT_CALL.has(v) && !afterDot) continue;
        if (prev && prev.v === 'function') continue;
        // `name(...) { ... }` is a method written inside an object literal, not a call
        if (!afterDot) {
          let p = i - 1;
          while (p >= 0 && toks[p].t === 'id' && /^(async|get|set|static)$/.test(toks[p].v)) p--;
          if (p >= 0 && toks[p].v === '*') p--;
          const pv = p >= 0 ? toks[p].v : ';';
          if (pv === '{' || pv === ',') {
            let b = M[open] + 1;
            if (toks[b] && toks[b].v === ':') b = skipType(toks, M, b + 1);
            if (toks[b] && toks[b].v === '{' && M[b] > b) {
              const owner = declOwner();
              newFn(v, { open, close: M[open], bodyStart: b, end: M[b], isAsync: toks[i - 1] && toks[i - 1].v === 'async' }, i, { owner, kind: 'method', prefix: owner ? owner.qname : nsPrefix(), escapes: true });
              i = b;
              continue;
            }
          }
        }
        const chain = [];
        let k = nameStart - 1;
        while (k > 0 && (toks[k].v === '.' || toks[k].v === '?.')) {
          const p = toks[k - 1];
          if (p.t === 'id') {
            if (k >= 3 && toks[k - 2].v === '#' && (toks[k - 3].v === '.' || toks[k - 3].v === '?.')) { chain.unshift('#' + p.v); k -= 3; continue; }
            chain.unshift(p.v); k -= 2; continue;
          }
          chain.unshift('?');
          k = -1;
          break;
        }
        const isNew = k >= 0 && toks[k] && toks[k].v === 'new';
        callOwner(t.l).calls.push({ name: v, chain, sep: '.', line: t.l, argc: P.argCount(toks, M, open), ti: i, isNew });
        continue;
      }
      // ---- functions passed as values: arr.map(fn), onClick={handler}, export default fn ----
      if (VALUE_WORDS.has(v) || NOT_CALL.has(v)) continue;
      if (next && next.v === '.' ) continue;
      const prevOk = !prev || REF_PREV.has(prev.v) || prev.t === 'jsx' || (afterDot && toks[nameStart - 2] && toks[nameStart - 2].v === 'this');
      const nextOk = !next || REF_NEXT.has(next.v) || next.t === 'jsx';
      if (prevOk && nextOk && !(next && next.v === ')' && toks[i + 2] && toks[i + 2].v === '=>')) {
        if (prev && prev.v === '{' && ctx.kind === 'obj') continue;
        const o = callOwner(t.l);
        if (o.refs.length < 400) o.refs.push({ name: v, chain: afterDot ? ['this'] : [], line: t.l, kind: 'maybe', ti: i });
      }
    }

    /** `name<T, U>(` : index of the '(' when the angle brackets hold types (not a comparison), else -1 */
    function genericOpen(lt) {
      const j = P.angleFwd(toks, lt, Math.min(n, lt + 200));
      if (j < 0 || !toks[j + 1] || toks[j + 1].v !== '(') return -1;
      for (let k = lt + 1; k < j; k++) {
        const x = toks[k];
        if (x.t === 'op' && !/^(<|>|>>|,|\.|\[|\]|\||&|\?|:|=>|\(|\)|\{|\}|;)$/.test(x.v)) return -1;
      }
      return j + 1;
    }
    function atStatementStartish(i) {
      // allow `export`, `declare`, `export default` before TS declarations
      let k = i - 1;
      while (k >= 0 && toks[k].t === 'id' && /^(export|declare|default|abstract|const)$/.test(toks[k].v)) k--;
      return atStatementStart(k + 1);
    }
    return fm;
  }

  /** Blank out everything except the given ranges (keeps newlines, so lines and offsets stay right). */
  function keepRanges(text, ranges) {
    const out = text.split('');
    let r = 0;
    ranges.sort((a, b) => a[0] - b[0]);
    for (let k = 0; k < out.length; k++) {
      while (r < ranges.length && k >= ranges[r][1]) r++;
      const inside = r < ranges.length && k >= ranges[r][0] && k < ranges[r][1];
      if (!inside && out[k] !== '\n') out[k] = ' ';
    }
    return out.join('');
  }
  const pascal = (s) => s.split(/[-_.\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');

  /** Template part of a Vue / Svelte / Astro file: child components, handlers and calls inside expressions. */
  function scanTemplate(comp, text, from, to, kind) {
    const lineAt = (() => {
      const starts = [0];
      for (let k = 0; k < text.length; k++) if (text.charCodeAt(k) === 10) starts.push(k + 1);
      return (pos) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; } return lo + 1; };
    })();
    const part = text.slice(from, to);
    const tagRe = /<([A-Z][\w.]*|[a-z][a-z0-9]*(?:-[a-z0-9]+)+)(?=[\s/>])/g;
    let m;
    const HTMLISH = /^(svelte:|font-face|annotation-xml|color-profile|missing-glyph)/;
    while ((m = tagRe.exec(part))) {
      const raw = m[1];
      if (HTMLISH.test(raw)) continue;
      const parts = raw.includes('-') ? [pascal(raw)] : raw.split('.');
      comp.calls.push({ name: parts[parts.length - 1], chain: parts.slice(0, -1), sep: '.', line: lineAt(from + m.index), argc: 0, jsx: true, alt: raw.includes('-') ? raw : null });
    }
    const exprs = [];
    if (kind === 'vue') {
      const re = /\{\{([\s\S]*?)\}\}|(?:\s)(?:v-[\w-]+(?::[\w.-]+)?|[:@#][\w.[\]-]+)\s*=\s*"([^"]*)"/g;
      while ((m = re.exec(part))) exprs.push([m[1] != null ? m[1] : m[2], from + m.index]);
    } else {
      const re = /\{([^{}]*)\}/g;
      while ((m = re.exec(part))) exprs.push([m[1].replace(/^\s*[#:/@][\w-]+/, ''), from + m.index]);
    }
    for (const [code, at] of exprs) {
      const line = lineAt(at);
      const callRe = /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/g;
      let c, any = false;
      while ((c = callRe.exec(code))) {
        const parts = c[1].split('.');
        const name = parts.pop();
        if (NOT_CALL.has(name)) continue;
        comp.calls.push({ name, chain: parts, sep: '.', line, argc: 0 });
        any = true;
      }
      const bare = code.trim();
      if (!any && /^[A-Za-z_$][\w$]*$/.test(bare) && !VALUE_WORDS.has(bare)) comp.refs.push({ name: bare, chain: [], line, kind: 'maybe' });
    }
  }

  function parseJs(fm, src) {
    const ext = U.extname(fm.path);
    return parseScript(fm, src, { jsx: ext !== '.ts' && ext !== '.mts' && ext !== '.cts' });
  }

  /** Vue / Svelte / Astro single-file components. */
  function parseSfc(fm, src, kind) {
    fm.lines = U.countLines(src);
    const ranges = [];
    let tplFrom = 0, tplTo = src.length;
    if (kind === 'astro') {
      const m = /^\s*---\r?\n([\s\S]*?)\r?\n---/.exec(src);
      if (m) { const s = src.indexOf(m[1]); ranges.push([s, s + m[1].length]); tplFrom = m.index + m[0].length; }
    }
    const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m, ts = false;
    while ((m = scriptRe.exec(src))) {
      const attrs = m[1] || '';
      if (/\btype\s*=\s*["'](?!module|text\/javascript|application\/javascript|ts|text\/typescript)[^"']+["']/i.test(attrs)) continue;
      if (/\blang\s*=\s*["']ts|tsx["']/i.test(attrs)) ts = true;
      const s = m.index + m[0].indexOf('>') + 1;
      ranges.push([s, s + m[2].length]);
    }
    const name = pascal(U.basename(fm.path).replace(/\.[^.]+$/, '')) || 'Component';
    const comp = P.newSym(fm, { name, qname: name, kind: 'component', line: 1, endLine: fm.lines, exported: true, doc: '', signature: '<' + name + '>' });
    comp.defaultExport = true;
    const masked = keepRanges(src, ranges);
    parseScript(fm, masked, { jsx: !ts || kind === 'astro', comp });
    // template: everything outside <script>/<style> (Vue: the <template> block)
    const blank = src.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, (x) => x.replace(/[^\n]/g, ' '));
    if (kind === 'vue') {
      const t = /<template\b[^>]*>([\s\S]*)<\/template>/i.exec(blank);
      if (t) { tplFrom = t.index; tplTo = t.index + t[0].length; }
    }
    scanTemplate(comp, blank, tplFrom, tplTo, kind);
    fm.sfc = kind;
    return fm;
  }

  P.register({ id: 'javascript', name: 'JavaScript', short: 'JS', color: '#f1e05a', exts: ['.js', '.mjs', '.cjs', '.jsx'], tok: 'js', parse: parseJs });
  P.register({ id: 'typescript', name: 'TypeScript', short: 'TS', color: '#3178c6', exts: ['.ts', '.tsx', '.mts', '.cts'], tok: 'js', parse: parseJs });
  P.register({ id: 'vue', name: 'Vue', short: 'VUE', color: '#41b883', exts: ['.vue'], tok: 'js', parse: (fm, src) => parseSfc(fm, src, 'vue') });
  P.register({ id: 'svelte', name: 'Svelte', short: 'SV', color: '#ff3e00', exts: ['.svelte'], tok: 'js', parse: (fm, src) => parseSfc(fm, src, 'svelte') });
  P.register({ id: 'astro', name: 'Astro', short: 'AST', color: '#ff5a03', exts: ['.astro'], tok: 'js', parse: (fm, src) => parseSfc(fm, src, 'astro') });
  P.parseJs = parseScript;
  P.jsSkipType = skipType;
})(typeof window !== 'undefined' ? window : globalThis);
