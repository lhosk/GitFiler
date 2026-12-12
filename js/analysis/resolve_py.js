/* GitFiler - Python resolver.
 *  - module index (handles src/ layouts, packages, relative imports, re-exports through __init__.py)
 *  - per-file name scopes: nested defs, module level, imports, star imports, builtins
 *  - self/cls/super and simple type inference (x = Foo(); x.bar())
 *  - native modules: `import eustass as eu; eu.trapz(...)` -> the C++ function behind the pybind11 binding
 *  - stdlib / third-party libraries with submodules (numpy, scipy.integrate, matplotlib.pyplot ...) */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const K = GF.know;
  const A = GF.analyzer;

  const PY_EXT = /\.(py|pyw|pyi|pyx|pxd|ipynb)$/i;
  const COMMON = new Set(('append extend insert remove pop clear index count sort reverse copy get items keys values update setdefault add discard ' +
    'join split rsplit strip lstrip rstrip replace format startswith endswith lower upper find encode decode read write readline readlines ' +
    'close open seek tell flush send recv put get_nowait put_nowait run start stop wait set is_set acquire release submit result cancel ' +
    'mean sum max min std reshape astype tolist item any all dot sqrt exp log abs fit predict transform fit_transform score to apply map ' +
    'groupby merge plot show savefig figure subplot subplots set_title set_xlabel set_ylabel legend grid xlabel ylabel title tight_layout ' +
    'exists mkdir resolve parent glob iterdir unlink with_suffix with_name relative_to as_posix is_file is_dir stat match search sub findall ' +
    'group groups compile dumps loads dump load info debug warning error exception critical log name __init__ __call__ __enter__ __exit__').split(' '));

  function modName(path) {
    let p = path.replace(PY_EXT, '');
    if (p === '__init__') return '';
    if (p.endsWith('/__init__')) p = p.slice(0, -9);
    return p.split('/').join('.');
  }

  function pyLib(ctx, spec) {
    const parts = spec.split('.');
    const top = parts[0];
    if (K.PY_STDLIB.has(top)) {
      const parent = ctx.lib('py', 'stdlib', 'Python Standard Library', 'stdlib');
      return ctx.lib('py', 'stdlib/' + top, top, 'stdlib', parent.id);
    }
    const L = ctx.lib('py', top, K.PY_DISPLAY[top] || top, 'third');
    if (parts.length > 1 && /^[a-z_][a-z0-9_]*$/.test(parts[1])) return ctx.lib('py', top + '.' + parts[1], top + '.' + parts[1], 'third', L.id);
    return L;
  }

  const R = {
    name: 'python',
    index(ctx) {
      const py = ctx.py = { modIndex: new Map(), paths: [], env: new Map(), children: new Map(), methodsByName: new Map(), building: new Set() };
      for (const [path] of ctx.fms) {
        const F = ctx.fileNode(path);
        if (!F || F.lang !== 'python') continue;
        ctx.handled.add(path);
        py.paths.push(path);
        const mn = modName(path);
        if (!mn) continue;
        const parts = mn.split('.');
        for (let i = parts.length - 1; i >= 0; i--) {
          const suf = parts.slice(i).join('.');
          let arr = py.modIndex.get(suf);
          if (!arr) py.modIndex.set(suf, (arr = []));
          arr.push(path);
        }
      }
      for (const path of py.paths) {
        const F = ctx.fileNode(path);
        for (const id of F.symbols) {
          const s = ctx.model.symbols.get(id);
          if (!s) continue;
          if (s.parent) {
            let m = py.children.get(s.parent);
            if (!m) py.children.set(s.parent, (m = new Map()));
            if (!m.has(s.name)) m.set(s.name, s);
          }
          if (s.kind === 'method' || s.kind === 'property' || s.kind === 'constructor') {
            let a = py.methodsByName.get(s.name);
            if (!a) py.methodsByName.set(s.name, (a = []));
            a.push(s);
          }
        }
      }
    },

    async resolve(ctx, y) {
      const py = ctx.py;
      const model = ctx.model;
      const natives = ctx.nativeModules || new Map();

      const fileForModulePath = (base) => {
        for (const e of ['.py', '.pyi', '.pyx', '/__init__.py', '/__init__.pyi', '.ipynb']) if (model.files.has(base + e) && ctx.fms.has(base + e)) return { k: 'mod', path: base + e };
        if (model.dirs.has(base)) return { k: 'pkg', dir: base };
        return null;
      };
      const pkgDirOf = (path) => (/(^|\/)__init__\.pyi?$/.test(path) ? U.dirname(path) : U.stripExt(path));

      /** absolute module spec -> target (repo module / package / native module / library) */
      const resolveAbs = (spec, fromPath) => {
        const top = spec.split('.')[0];
        const cands = py.modIndex.get(spec) || [];
        let path = null;
        if (cands.length) {
          const exact = cands.filter((p) => modName(p) === spec);
          const sib = cands.filter((p) => U.dirname(p) === U.dirname(fromPath) || pkgDirOf(p) === U.joinPath(U.dirname(fromPath), spec.split('.').join('/')));
          const known = K.PY_STDLIB.has(top) || K.PY_DISPLAY[top];
          if (exact.length) path = exact[0];
          else if (sib.length) path = sib[0];
          else if (!known || spec.includes('.')) path = ctx.closest(cands, fromPath);
        }
        if (path) return { k: 'mod', path };
        // package dir without __init__.py (namespace package) at root or in src/
        for (const base of [spec.split('.').join('/'), 'src/' + spec.split('.').join('/')]) if (model.dirs.has(base) && !K.PY_STDLIB.has(top)) return { k: 'pkg', dir: base };
        if (natives.has(spec)) return { k: 'native', mod: natives.get(spec), member: '' };
        if (natives.has(top) && spec !== top) return { k: 'native', mod: natives.get(top), member: spec.slice(top.length + 1) };
        if (top === '__future__') return null;
        return { k: 'lib', lib: pyLib(ctx, spec), member: '', spec };
      };
      const resolveRel = (spec, fromPath) => {
        const m = /^(\.+)(.*)$/.exec(spec);
        let dir = U.dirname(fromPath);
        for (let i = 1; i < m[1].length; i++) dir = U.dirname(dir);
        const rest = m[2] ? m[2].split('.').join('/') : '';
        return fileForModulePath(rest ? U.joinPath(dir, rest) : dir) || (rest ? null : { k: 'pkg', dir });
      };
      const resolveSpec = (spec, fromPath) => (spec.startsWith('.') ? resolveRel(spec, fromPath) : resolveAbs(spec, fromPath));

      // ---------- per-file scope ----------
      const envOf = (path) => {
        let env = py.env.get(path);
        if (env) return env;
        env = { path, top: new Map(), scope: new Map(), stars: [], fm: ctx.fms.get(path), ready: false };
        py.env.set(path, env);
        const F = model.files.get(path);
        for (const id of F.symbols) {
          const s = model.symbols.get(id);
          if (s && !s.parent && s.kind !== 'toplevel' && !env.top.has(s.name)) env.top.set(s.name, s);
        }
        const fm = env.fm;
        for (const im of fm.imports) {
          if (im.kind === 'import') {
            const full = resolveSpec(im.spec, path);
            if (im.alias) env.scope.set(im.alias, full);
            else {
              const top = im.spec.split('.')[0];
              if (!env.scope.has(top)) env.scope.set(top, im.spec.includes('.') ? resolveSpec(top, path) || full : full);
            }
            noteImport(F, path, im, full);
          } else if (im.kind === 'from') {
            const base = resolveSpec(im.spec, path);
            noteImport(F, path, im, base);
            if (im.star) { if (base) env.stars.push(base); continue; }
            for (const n of im.names) {
              const local = n.alias || n.name;
              let t = null;
              if (base) t = { k: 'member', base, name: n.name };
              env.scope.set(local, t);
              // `from pkg import submodule` -> file edge to the submodule as well
              if (base && (base.k === 'mod' || base.k === 'pkg')) {
                const sub = fileForModulePath(U.joinPath(base.k === 'mod' ? pkgDirOf(base.path) : base.dir, n.name));
                if (sub && sub.k === 'mod') ctx.fileEdge(path, sub.path, 'import', im.line);
              }
            }
          }
        }
        env.ready = true;
        return env;
      };
      function noteImport(F, path, im, t) {
        if (!t) return;
        if (t.k === 'mod') { ctx.fileEdge(path, t.path, 'import', im.line); F.imports.push({ spec: im.spec, line: im.line, path: t.path }); }
        else if (t.k === 'native') { ctx.fileEdge(path, t.mod.file, 'import', im.line); F.imports.push({ spec: im.spec, line: im.line, path: t.mod.file, native: t.mod.name }); }
        else if (t.k === 'lib') {
          let L = t.lib;
          if (im.kind === 'from' && im.names && !im.star) {
            // from scipy.integrate import quad -> child scipy.integrate ; from numpy import x -> numpy
            L = t.lib;
          }
          ctx.useLib(path, null, L, null, im.line);
          F.imports.push({ spec: im.spec, line: im.line, lib: L.id });
        } else if (t.k === 'pkg') F.imports.push({ spec: im.spec, line: im.line, dir: t.dir });
      }

      /** Normalize a scope target: follow `member` links. */
      const deref = (t, depth) => {
        if (!t || depth > 6) return null;
        if (t.k !== 'member') return t;
        const b = deref(t.base, depth + 1);
        if (!b) return null;
        return memberOf(b, t.name, depth + 1);
      };
      /** target.name -> target */
      const memberOf = (t, name, depth) => {
        depth = depth || 0;
        if (!t || depth > 6) return null;
        t = deref(t, depth);
        if (!t) return null;
        switch (t.k) {
          case 'mod': {
            const env = envOf(t.path);
            const s = env.top.get(name);
            if (s) return { k: 'sym', node: s };
            const sub = fileForModulePath(U.joinPath(pkgDirOf(t.path), name));
            if (sub) return sub;
            if (env.scope.has(name)) return deref(env.scope.get(name), depth + 1);
            for (const st of env.stars) { const r = memberOf(st, name, depth + 1); if (r) return r; }
            return null;
          }
          case 'pkg': return fileForModulePath(U.joinPath(t.dir, name));
          case 'sym': {
            if (A.TYPEISH.has(t.node.kind)) { const m = methodOf(t.node, name, 0); return m ? { k: 'sym', node: m } : null; }
            return null;
          }
          case 'lib': return t.opaque ? t : { k: 'lib', lib: t.lib, member: t.member ? t.member + '.' + name : name, spec: t.spec };
          case 'native': return { k: 'native', mod: t.mod, member: t.member ? t.member + '.' + name : name };
          default: return null;
        }
      };
      const basesOf = (clsNode) => {
        const out = [];
        if (!clsNode.bases) return out;
        const env = envOf(clsNode.file);
        for (const b of clsNode.bases) {
          const t = resolveDotted(b, null, env);
          if (t && t.k === 'sym' && A.TYPEISH.has(t.node.kind) && t.node !== clsNode) out.push(t.node);
        }
        return out;
      };
      const methodOf = (clsNode, name, depth) => {
        if (!clsNode || depth > 5) return null;
        const kids = py.children.get(clsNode.id);
        const m = kids && kids.get(name);
        if (m) return m;
        for (const b of basesOf(clsNode)) { const r = methodOf(b, name, depth + 1); if (r) return r; }
        return null;
      };
      /** Look a bare name up from inside a symbol (raw parser symbol for scope info). */
      const lookupName = (name, node, raw, env) => {
        // enclosing function scopes (closures / nested defs) - class bodies are skipped like in Python
        for (let s = node; s; s = s.parent ? model.symbols.get(s.parent) : null) {
          if (s.kind === 'class') continue;
          const kids = py.children.get(s.id);
          if (kids && kids.has(name) && kids.get(name) !== node) return { k: 'sym', node: kids.get(name) };
        }
        if (raw && raw.locals && raw.locals.has(name)) return { k: 'local', type: raw.locals.get(name) };
        if (env.top.has(name)) return { k: 'sym', node: env.top.get(name) };
        if (env.scope.has(name)) return deref(env.scope.get(name), 0);
        for (const st of env.stars) { const r = memberOf(st, name, 1); if (r) return r; }
        if (K.PY_BUILTINS.has(name)) return { k: 'builtin', name };
        return null;
      };
      const resolveDotted = (dotted, node, env, raw) => {
        const parts = dotted.split('.');
        let t = lookupName(parts[0], node, raw, env);
        for (let i = 1; i < parts.length && t; i++) t = memberOf(t, parts[i], 0);
        return t;
      };
      const enclosingClass = (node) => {
        for (let s = node; s; s = s.parent ? model.symbols.get(s.parent) : null) if (s.kind === 'class') return s;
        return null;
      };
      /** type name (e.g. 'Foo', 'eu.Vec3', 'np.ndarray') -> target */
      const typeTarget = (ty, node, env) => {
        if (!ty || ty === 'param') return null;
        const clean = ty.replace(/^['"]|['"]$/g, '').replace(/\[.*$/, '');
        const t = resolveDotted(clean, node, env, null);
        return t && t.k !== 'local' ? t : null;
      };

      /** chain + name of a call/ref -> final target */
      const resolveRef = (c, node, raw, env) => {
        const ch = c.chain || [];
        if (!ch.length) return lookupName(c.name, node, raw, env);
        const head = ch[0];
        let t = null;
        if (head === 'self' || head === 'cls') {
          const cls = enclosingClass(node);
          if (!cls) return null;
          if (ch.length === 1) { const m = methodOf(cls, c.name, 0); return m ? { k: 'sym', node: m } : { k: 'unknown-self' }; }
          const raw2 = cls.raw && cls.raw.attrTypes;
          if (raw2 && raw2[ch[1]]) {
            t = typeTarget(raw2[ch[1]], cls, env);
            for (let i = 2; i < ch.length && t; i++) t = memberOf(t, ch[i], 0);
            return t ? memberOf(instanceOf(t), c.name, 0) : null;
          }
          return null;
        }
        if (head === 'super') {
          const cls = enclosingClass(node);
          if (!cls) return null;
          for (const b of basesOf(cls)) { const m = methodOf(b, c.name, 0); if (m) return { k: 'sym', node: m }; }
          return null;
        }
        if (head === '<expr>') return null;
        t = lookupName(head, node, raw, env);
        if (t && t.k === 'local') {
          t = typeTarget(t.type, node, env);
          if (!t) return null;
          t = instanceOf(t);
        } else if (!t && env.fm.moduleTypes && env.fm.moduleTypes[head]) {
          t = typeTarget(env.fm.moduleTypes[head], node, env);
          if (t) t = instanceOf(t);
        }
        for (let i = 1; i < ch.length && t; i++) t = memberOf(t, ch[i], 0);
        return t ? memberOf(t, c.name, 0) : null;
      };
      /** "an instance of target" - for classes that's the class itself (methods are looked up on it) */
      const instanceOf = (t) => {
        if (!t) return null;
        if (t.k === 'sym' && A.TYPEISH.has(t.node.kind)) return t;
        if (t.k === 'sym' && (t.node.kind === 'constructor')) { const p = t.node.parent && model.symbols.get(t.node.parent); return p ? { k: 'sym', node: p } : null; }
        if (t.k === 'lib') return { k: 'lib', lib: t.lib, member: '', spec: '', opaque: true };
        return t; // native members: keep
      };
      const nativeTargets = (t) => {
        const b = t.mod.byName.get(t.member);
        if (b && b.targets.length) return b.targets.map((id) => model.symbols.get(id)).filter(Boolean);
        return [];
      };

      // ---------- resolve every Python symbol ----------
      for (const path of py.paths) {
        const env = envOf(path);
        const fm = env.fm;
        for (const raw of fm.symbols) {
          const node = ctx.node(raw);
          if (!node) continue;
          for (const c of raw.calls) {
            const t = resolveRef(c, node, raw, env);
            if (!applyTarget(node, t, c, c.decorator ? 'call' : 'call', path)) {
              // unknown receiver: obj.method() -> probable call when the method name is unique in the repo
              if ((c.chain || []).length && !COMMON.has(c.name) && (!t || t.k === 'unknown-self')) {
                const cands = py.methodsByName.get(c.name) || [];
                const head = c.chain[0];
                const headIsLib = env.scope.has(head) && (() => { const d = deref(env.scope.get(head), 0); return d && (d.k === 'lib' || d.k === 'native'); })();
                if (!headIsLib && cands.length && cands.length <= 2) { ctx.edge(node, cands[0], 'inferred', c.line, 0.4); continue; }
              }
              const head = (c.chain || [])[0];
              if (!t && (!head || (head !== '<expr>' && head !== 'self' && head !== 'cls' && !raw.locals.has(head) && !(env.fm.moduleTypes && head in env.fm.moduleTypes) && lookupName(head, node, raw, env) == null))) A.noteUnresolved(node, c);
            }
          }
          for (const r of raw.refs) {
            const t = resolveRef(r, node, raw, env);
            if (!t) continue;
            if (r.kind === 'maybe') {
              if (t.k === 'sym' && A.FUNCTIONISH.has(t.node.kind) && t.node !== node) ctx.edge(node, t.node, 'ref', r.line, 0.8);
              else if (t.k === 'native') { const bd = t.mod.byName.get(t.member); for (const n of nativeTargets(t)) ctx.edge(node, n, 'binding', r.line, 0.8, { file: (bd && bd.file) || t.mod.file, line: bd ? bd.line : null, name: t.mod.name + '.' + t.member }); }
              continue;
            }
            applyTarget(node, t, r, 'ref', path);
          }
          if (node.bases && node.kind === 'class') {
            for (const b of node.bases) {
              const t = resolveDotted(b, node.parent ? model.symbols.get(node.parent) : null, env, null);
              if (!t) continue;
              if (t.k === 'sym' && A.TYPEISH.has(t.node.kind)) ctx.edge(node, t.node, 'inherit', node.line, 1);
              else if (t.k === 'lib') ctx.useLib(path, node, t.lib, (t.member ? t.member : b), node.line);
              else if (t.k === 'native') for (const n of nativeTargets(t)) ctx.edge(node, n, 'inherit', node.line, 0.9);
            }
          }
        }
        await y();
      }

      /** Turn a resolved target into an edge / library use. Returns true when handled. */
      function applyTarget(node, t, c, type, path) {
        if (!t) return false;
        switch (t.k) {
          case 'sym': {
            const n = t.node;
            if (n === node && type !== 'call') return true;
            if (A.TYPEISH.has(n.kind)) {
              if (type === 'call') {
                const init = methodOf(n, '__init__', 0);
                ctx.edge(node, init && init.kind === 'constructor' ? init : n, 'instantiate', c.line, 1);
              } else ctx.edge(node, n, 'ref', c.line, 1);
              return true;
            }
            ctx.edge(node, n, type, c.line, 1);
            return true;
          }
          case 'lib': {
            const memberName = (t.spec ? t.spec.split('.').slice(1).concat(t.member ? [t.member] : []).join('.') : t.member) || '';
            let L = t.lib;
            // np.linalg.solve -> numpy (member linalg.solve); scipy.integrate.quad via `import scipy` -> child scipy.integrate
            if (!L.parent && t.member && t.member.includes('.')) {
              const sub = t.member.split('.')[0];
              if (/^[a-z_][a-z0-9_]*$/.test(sub) && L.kind === 'third') L = ctx.lib('py', L.key + '.' + sub, L.key + '.' + sub, 'third', L.id);
            }
            ctx.useLib(path, node, L, memberName || null, c.line);
            return true;
          }
          case 'native': {
            const targets = nativeTargets(t);
            const bd = t.mod.byName.get(t.member);
            for (const n of targets) ctx.edge(node, n, 'binding', c.line, 1, { file: (bd && bd.file) || t.mod.file, line: bd ? bd.line : null, name: t.mod.name + '.' + t.member });
            if (!targets.length) {
              // a bound name we could not map (constants, lambdas without a call) - still a use of the native module
              node.nativeUses = (node.nativeUses || 0) + 1;
            }
            return true;
          }
          case 'mod': return true; // calling a module? (callable module) - ignore
          case 'builtin': return false;
          case 'local': return false;
          default: return false;
        }
      }
    },
  };

  A.addLangResolver(R);
})(typeof window !== 'undefined' ? window : globalThis);
