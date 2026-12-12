/* GitFiler - C / C++ / CUDA / Objective-C resolver.
 *  - merges header declarations with their definitions (one node per function, "implements" file edges)
 *  - resolves #includes to repo files or libraries (C++ Standard Library > <cmath>, Eigen, pybind11, doctest ...)
 *  - resolves calls with namespaces, using-directives, namespace aliases, class scopes and arity
 *  - collects pybind11 modules + bindings so Python calls can reach the C++ functions they wrap */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const K = GF.know;
  const A = GF.analyzer;

  const FAMILY = new Set(['c', 'cpp', 'objc', 'cuda']);
  const FN_KINDS = new Set(['function', 'method', 'constructor', 'destructor']);
  const COMMON_MEMBERS = new Set(('size push_back emplace_back emplace begin end cbegin cend rbegin rend empty clear data at find insert erase get set reset ' +
    'front back c_str str count resize reserve swap append substr length value first second load store lock unlock join wait notify_one ' +
    'notify_all exchange compare_exchange_strong fetch_add pop_back pop push top what release operator() operator[] good fail eof close open ' +
    'read write seekg tellg rows cols norm transpose dot cross sum mean array matrix block segment head tail cast eval noalias setZero ' +
    'setOnes setConstant fill copy move run start stop update apply call invoke cbegin_iter key second_value add remove contains has ' +
    'append_child parent children name type id to_string format print flush assign replace sort format_to log debug info warn error').split(' '));

  const isC = (fm) => FAMILY.has(fm.lang);

  function libForInclude(ctx, spec) {
    const s = spec.toLowerCase();
    const first = s.split('/')[0];
    const base = U.basename(s);
    if (!s.includes('/') && K.CPP_STD_HEADERS.has(s)) {
      const std = ctx.lib('cpp', 'std', 'C++ Standard Library', 'stdlib');
      return ctx.lib('cpp', 'std/' + s, '<' + s + '>', 'stdlib', std.id);
    }
    if (K.C_STD_HEADERS.has(s)) {
      const cs = ctx.lib('cpp', 'cstd', 'C Standard Library', 'stdlib');
      return ctx.lib('cpp', 'cstd/' + s, '<' + s + '>', 'stdlib', cs.id);
    }
    if (K.POSIX_HEADERS.has(s) || /^(sys|netinet|arpa|net|linux|bits)\//.test(s)) {
      const px = ctx.lib('cpp', 'posix', 'POSIX / OS headers', 'stdlib');
      return ctx.lib('cpp', 'posix/' + s, '<' + s + '>', 'stdlib', px.id);
    }
    if (K.WIN_HEADERS.has(s)) {
      const w = ctx.lib('cpp', 'win', 'Windows API', 'stdlib');
      return ctx.lib('cpp', 'win/' + s, '<' + s + '>', 'stdlib', w.id);
    }
    const name = K.CPP_LIBS[first] || K.CPP_LIBS[s] || K.CPP_LIBS[base] || K.CPP_LIBS[base.replace(/\.(h|hpp|hh|hxx)$/, '')];
    if (name) return ctx.lib('cpp', name, name, 'third');
    // unknown external header: group by its first folder (or file name)
    const key = s.includes('/') ? spec.split('/')[0] : spec.replace(/\.(h|hpp|hh|hxx|inl)$/i, '');
    return ctx.lib('cpp', 'ext/' + key, key, 'unknown');
  }

  function stdLib(ctx, member) {
    const std = ctx.lib('cpp', 'std', 'C++ Standard Library', 'stdlib');
    const hdr = member && K.STD_HEADER_OF[member];
    return hdr ? ctx.lib('cpp', 'std/' + hdr, '<' + hdr + '>', 'stdlib', std.id) : std;
  }

  const R = {
    name: 'c-family',

    /** Merge declarations (headers, class bodies) into their definitions. */
    prepare(ctx) {
      const byQ = new Map();
      for (const fm of ctx.fms.values()) {
        if (!isC(fm)) continue;
        for (const s of fm.symbols) {
          if (!FN_KINDS.has(s.kind)) continue;
          let arr = byQ.get(s.qname);
          if (!arr) byQ.set(s.qname, (arr = []));
          arr.push(s);
        }
      }
      for (const arr of byQ.values()) {
        if (arr.length < 2) continue;
        const defs = arr.filter((s) => !s.isDecl);
        const decls = arr.filter((s) => s.isDecl);
        if (!defs.length || !decls.length) continue;
        for (const d of decls) {
          let def = defs.find((x) => x.params.length === d.params.length) || defs[0];
          d.mergedInto = def;
          if (!def.decls) def.decls = [];
          def.decls.push({ file: d.file, line: d.line, signature: d.signature });
          if (!def.doc && d.doc) def.doc = d.doc;
          if (!def.cls && d.cls) def.cls = d.cls;
          if (!def.parent && d.parent) def.parent = d.parent;
          def.minArgs = Math.min(def.minArgs, d.minArgs);
          if (d.isStatic) def.isStatic = true;
          // fields of `this` / types used in the declaration
          for (const [k, v] of d.nsRoots) def.nsRoots.set(k, (def.nsRoots.get(k) || 0) + v);
        }
      }
    },

    index(ctx) {
      const idx = ctx.c = {
        byQ: new Map(), byName: new Map(), types: new Map(), typesByName: new Map(),
        namespaces: new Set(), includes: new Map(), closure: new Map(), env: new Map(), modules: [],
      };
      const add = (m, k, v) => { let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(v); };
      for (const [path, fm] of ctx.fms) {
        if (!isC(fm)) continue;
        ctx.handled.add(path);
        for (const s of fm.symbols) {
          const n = ctx.node(s);
          if (!n) continue;
          add(idx.byQ, n.qname, n);
          add(idx.byName, n.name, n);
          if (A.TYPEISH.has(n.kind)) { idx.types.set(n.qname, n); add(idx.typesByName, n.name, n); }
          const ns = s.ns || [];
          for (let i = 1; i <= ns.length; i++) idx.namespaces.add(ns.slice(0, i).join('::'));
        }
        for (const nm of fm.nativeModules) {
          const n = ctx.node(nm.sym);
          idx.modules.push({ name: nm.name, kind: nm.kind || 'pybind11', file: path, symId: n ? n.id : null, node: n, bindings: [], byName: new Map(), fm });
        }
      }
      // includes -> files / libraries
      for (const [path, fm] of ctx.fms) {
        if (!isC(fm)) continue;
        const F = ctx.fileNode(path);
        const inc = [];
        for (const im of fm.imports) {
          if (im.kind !== 'include') continue;
          const spec = U.normPath(im.spec);
          let target = null;
          const rel = U.joinPath(U.dirname(path), spec);
          if (ctx.model.files.has(rel)) target = rel;
          else {
            const cands = ctx.bySuffix(spec);
            if (cands.length) target = ctx.closest(cands, path);
          }
          if (target && target !== path) {
            inc.push(target);
            F.imports.push({ spec: im.spec, line: im.line, path: target, system: im.system });
            ctx.fileEdge(path, target, 'import', im.line);
          } else if (!target) {
            const L = libForInclude(ctx, im.spec);
            F.imports.push({ spec: im.spec, line: im.line, lib: L.id, system: im.system });
            ctx.useLib(path, null, L, null, im.line);
          }
        }
        idx.includes.set(path, inc);
      }
    },

    async resolve(ctx, y) {
      const idx = ctx.c;
      const model = ctx.model;
      // "implements" edges: source file defines what a header declares
      for (const fm of ctx.fms.values()) {
        if (!isC(fm)) continue;
        for (const s of fm.symbols) {
          if (!s.decls || s.mergedInto) continue;
          for (const d of s.decls) if (d.file !== s.file) ctx.fileEdge(s.file, d.file, 'implements', s.line);
        }
      }

      const closureOf = (path) => {
        let c = idx.closure.get(path);
        if (c) return c;
        c = new Set([path]);
        const q = [path];
        while (q.length && c.size < 3000) {
          const p = q.shift();
          for (const t of idx.includes.get(p) || []) if (!c.has(t)) { c.add(t); q.push(t); }
        }
        idx.closure.set(path, c);
        return c;
      };
      const envOf = (path) => {
        let e = idx.env.get(path);
        if (e) return e;
        const closure = closureOf(path);
        const usingNs = new Set();
        const aliases = Object.create(null);
        for (const p of closure) {
          const fm = ctx.fms.get(p);
          if (!fm || !isC(fm)) continue;
          for (const u of fm.usingNs) usingNs.add(u);
          for (const k in fm.nsAliases) if (!(k in aliases) || p === path) aliases[k] = fm.nsAliases[k];
        }
        // header <-> source pairing: a .cpp also sees what its own header includes
        e = { path, closure, usingNs: [...usingNs], aliases, testLib: null };
        for (const p of closure) {
          const F = model.files.get(p);
          if (!F) continue;
          for (const im of F.imports) {
            if (!im.lib) continue;
            const L = model.libs.get(im.lib);
            if (L && K.TEST_FRAMEWORK_LIBS.has(L.name)) { e.testLib = L; break; }
          }
          if (e.testLib) break;
        }
        idx.env.set(path, e);
        return e;
      };
      const visible = (env, n) => env.closure.has(n.file) || (n.decls && n.decls.some((d) => env.closure.has(d.file)));

      const pick = (cands, env, argc) => {
        if (!cands || !cands.length) return null;
        let c = cands;
        if (argc != null && c.length > 1) {
          const ar = c.filter((x) => !FN_KINDS.has(x.kind) || (argc >= x.minArgs && argc <= Math.max(x.maxArgs, x.minArgs)));
          if (ar.length) c = ar;
        }
        if (c.length > 1) { const v = c.filter((x) => visible(env, x)); if (v.length) c = v; }
        if (c.length > 1) { const d = c.filter((x) => !x.isDecl); if (d.length) c = d; }
        return c[0];
      };
      const classOf = (n) => {
        if (!n) return null;
        if (A.TYPEISH.has(n.kind)) return n.qname;
        if (n.kind === 'method' || n.kind === 'constructor' || n.kind === 'destructor') {
          const i = n.qname.lastIndexOf('::');
          return i > 0 ? n.qname.slice(0, i) : null;
        }
        return null;
      };
      const basesOf = (clsQ, depth) => {
        const out = [];
        const t = idx.types.get(clsQ);
        if (!t || !t.bases || depth > 4) return out;
        for (const b of t.bases) {
          const bn = resolveType(b.replace(/<.*$/, ''), t, envOf(t.file));
          if (bn) { out.push(bn.qname); out.push(...basesOf(bn.qname, depth + 1)); }
        }
        return out;
      };
      /** Lookup of a (possibly qualified) name from inside node `from`. */
      const lookup = (chain, name, from, env, argc, wantType) => {
        let ch = chain.slice();
        if (ch.length && env.aliases[ch[0]]) ch = env.aliases[ch[0]].split('::').concat(ch.slice(1));
        if (ch.length && ch[0] === '') ch = ch.slice(1);
        const rel = ch.concat([name]).join('::');
        const table = wantType ? null : idx.byQ;
        const get = (q) => (wantType ? (idx.types.get(q) ? [idx.types.get(q)] : null) : table.get(q));
        const tries = [];
        const clsQ = classOf(from);
        if (clsQ && !ch.length) {
          tries.push(clsQ + '::' + rel);
          for (const b of basesOf(clsQ, 0)) tries.push(b + '::' + rel);
        } else if (clsQ && ch.length) tries.push(clsQ + '::' + rel);
        const ns = from && from.ns ? from.ns.split('::') : [];
        for (let i = ns.length; i >= 0; i--) tries.push(ns.slice(0, i).concat([rel]).join('::'));
        for (const u of env.usingNs) tries.push(u + '::' + rel);
        for (const q of tries) {
          const hit = get(q);
          if (hit && hit.length) return pick(hit, env, argc);
        }
        return null;
      };
      const resolveType = (typeName, from, env) => {
        const parts = typeName.split('::').filter(Boolean);
        if (!parts.length) return null;
        const name = parts.pop();
        const t = lookup(parts, name, from, env, null, true);
        if (t) return t;
        const byName = idx.typesByName.get(name);
        if (byName && byName.length) return pick(byName, env, null);
        return null;
      };
      const constructorOf = (typeNode, argc, env) => {
        const ctor = idx.byQ.get(typeNode.qname + '::' + typeNode.name);
        return ctor && ctor.length ? pick(ctor, env, argc) : null;
      };
      const isLibNs = (root, env) => {
        if (idx.namespaces.has(root) || idx.types.has(root)) return false;
        const real = env.aliases[root] ? env.aliases[root].split('::')[0] : root;
        if (real === 'std') return 'std';
        return K.CPP_NAMESPACES[real] || K.CPP_NAMESPACES[root] || null;
      };

      for (const [path, fm] of ctx.fms) {
        if (!isC(fm)) continue;
        const env = envOf(path);
        for (const raw of fm.symbols) {
          const node = ctx.node(raw);
          if (!node) continue;
          // ---- library usage through namespaces (std::, Eigen::, py:: ...) ----
          for (const [rootNs] of raw.nsRoots) {
            const libName = isLibNs(rootNs, env);
            if (!libName) continue;
            if (libName === 'std') {
              let any = false;
              if (raw.nsMembers) {
                for (const [k] of raw.nsMembers) {
                  const [r, m] = k.split('::');
                  if (r !== rootNs) continue;
                  ctx.useLib(path, node, stdLib(ctx, m), 'std::' + m);
                  any = true;
                }
              }
              if (!any) ctx.useLib(path, node, stdLib(ctx, null), null);
            } else {
              const L = ctx.lib('cpp', libName, libName, 'third');
              let any = false;
              if (raw.nsMembers) for (const [k] of raw.nsMembers) { const [r, m] = k.split('::'); if (r === rootNs) { ctx.useLib(path, node, L, libName + '::' + m); any = true; } }
              if (!any) ctx.useLib(path, node, L, null);
            }
          }
          if (node.kind === 'test' && env.testLib) ctx.useLib(path, node, env.testLib, raw.macro || null);
          if (node.kind === 'module' && node.macro) {
            for (const [re, ln] of K.CPP_MACRO_PREFIX) if (re.test(node.macro)) { ctx.useLib(path, node, ctx.lib('cpp', ln, ln, 'third'), node.macro); break; }
          }
          // ---- calls ----
          for (const c of raw.calls) {
            const res = resolveCall(c, node, raw, env);
            if (res) {
              ctx.edge(node, res.target, res.type, c.line, res.conf);
              continue;
            }
            // not in the repo: library?
            const ch = c.chain || [];
            if (ch.length && (c.sep === '::' || !c.sep)) {
              if (isLibNs(ch[0], env)) continue; // already counted via nsRoots
            }
            if (!ch.length || c.sep === '::') {
              if (U.isUpperIdent(c.name)) {
                let L = null;
                for (const [re, ln] of K.CPP_MACRO_PREFIX) if (re.test(c.name)) { L = ctx.lib('cpp', ln, ln, 'third'); break; }
                if (!L && K.TEST_MACROS.has(c.name) && env.testLib) L = env.testLib;
                if (L) { ctx.useLib(path, node, L, c.name, c.line); continue; }
              }
              if (!ch.length) {
                const hdr = K.C_STD_FUNCS[c.name];
                if (hdr) {
                  const cxx = 'c' + hdr.replace(/\.h$/, '');
                  const F = model.files.get(path);
                  const viaCxx = F.imports.some((im) => im.spec === cxx) || !F.imports.some((im) => im.spec === hdr);
                  const L = viaCxx && K.CPP_STD_HEADERS.has(cxx) && fm.lang !== 'c' ? ctx.lib('cpp', 'std/' + cxx, '<' + cxx + '>', 'stdlib', ctx.lib('cpp', 'std', 'C++ Standard Library', 'stdlib').id) : ctx.lib('cpp', 'cstd/' + hdr, '<' + hdr + '>', 'stdlib', ctx.lib('cpp', 'cstd', 'C Standard Library', 'stdlib').id);
                  ctx.useLib(path, node, L, c.name, c.line);
                  continue;
                }
                if (env.usingNs.includes('std') && K.STD_HEADER_OF[c.name]) { ctx.useLib(path, node, stdLib(ctx, c.name), 'std::' + c.name, c.line); continue; }
              }
            }
            if (c.sep === '.' || c.sep === '->') continue; // member calls on library objects (vec.size()) are not interesting
            if (c.brace || c.isNew || (!ch.length && raw.locals.has(c.name))) continue; // callable locals/params, declarators
            A.noteUnresolved(node, c);
          }
          // ---- references (&fn, callbacks) ----
          for (const r of raw.refs) {
            if (r.kind === 'maybe') {
              const cands = (idx.byName.get(r.name) || []).filter((x) => FN_KINDS.has(x.kind) && visible(env, x));
              if (cands.length && !raw.locals.has(r.name)) ctx.edge(node, pick(cands, env, null), 'ref', r.line, 0.7);
              continue;
            }
            const t = lookup(r.chain || [], r.name, node, env, null, false);
            if (t && (FN_KINDS.has(t.kind) || A.TYPEISH.has(t.kind))) ctx.edge(node, t, 'ref', r.line, 1);
          }
          // ---- inheritance ----
          if (node.bases && A.TYPEISH.has(node.kind)) {
            for (const b of node.bases) {
              const bn = resolveType(b.replace(/<.*$/, ''), node, env);
              if (bn && bn !== node) ctx.edge(node, bn, 'inherit', node.line, 1);
              else {
                const rootNs = b.split('::')[0];
                const ln = isLibNs(rootNs, env);
                if (ln) ctx.useLib(path, node, ln === 'std' ? stdLib(ctx, b.split('::')[1]) : ctx.lib('cpp', ln, ln, 'third'), b);
              }
            }
          }
        }
        await y();
      }

      function resolveCall(c, node, raw, env) {
        const ch = c.chain || [];
        const argc = c.argc;
        if (c.sep === '.' || c.sep === '->') {
          // obj.method(): use the declared type of obj when we know it
          let clsQ = null;
          if (ch.length === 1) {
            const obj = ch[0];
            if (obj === 'this') clsQ = classOf(node);
            else {
              const ty = raw.locals.get(obj);
              if (ty && ty !== 'param' && ty !== 'var' && ty !== 'auto') {
                const tn = resolveType(ty, node, env);
                if (tn) clsQ = tn.qname;
              }
            }
          } else if (ch.length === 0) clsQ = null;
          if (clsQ) {
            const qs = [clsQ].concat(basesOf(clsQ, 0));
            for (const q of qs) {
              const hit = idx.byQ.get(q + '::' + c.name);
              if (hit && hit.length) return { target: pick(hit, env, argc), type: 'call', conf: 1 };
            }
          }
          if (COMMON_MEMBERS.has(c.name)) return null;
          const cands = (idx.byName.get(c.name) || []).filter((x) => x.kind === 'method' || x.kind === 'property');
          if (cands.length === 1 || (cands.length > 1 && cands.length <= 3 && cands.every((x) => classOf(x) === classOf(cands[0])))) {
            return { target: pick(cands, env, argc), type: 'inferred', conf: 0.45 };
          }
          return null;
        }
        // qualified / unqualified name
        if (c.isNew || c.brace) {
          const tn = resolveType(ch.concat([c.name]).join('::'), node, env);
          if (tn) return { target: constructorOf(tn, argc, env) || tn, type: 'instantiate', conf: 1 };
          return null;
        }
        let t = lookup(ch, c.name, node, env, argc, false);
        if (!t && ch.length) {
          // Class::method / Class::Class without namespace
          const clsName = ch[ch.length - 1];
          const types = idx.typesByName.get(clsName);
          if (types) for (const ty of types) { const hit = idx.byQ.get(ty.qname + '::' + c.name); if (hit && hit.length) { t = pick(hit, env, argc); break; } }
        }
        if (!t && !ch.length) {
          const cands = (idx.byName.get(c.name) || []).filter((x) => x.kind !== 'type' && x.kind !== 'enum' && x.kind !== 'test' && x.kind !== 'module');
          const vis = cands.filter((x) => visible(env, x));
          if (vis.length) t = pick(vis, env, argc);
          else if (cands.length === 1 && !COMMON_MEMBERS.has(c.name) && !raw.locals.has(c.name)) return { target: cands[0], type: 'inferred', conf: 0.4 };
        }
        if (!t) return null;
        if (A.TYPEISH.has(t.kind)) {
          if (t.kind === 'type' || t.kind === 'enum') return null;
          return { target: constructorOf(t, argc, env) || t, type: 'instantiate', conf: 1 };
        }
        if (t.kind === 'test' || t.kind === 'module') return null;
        return { target: t, type: 'call', conf: 1 };
      }

      // ---- pybind11 modules + bindings ----
      const modules = idx.modules;
      if (modules.length) {
        // which functions belong to which module: everything reachable through calls from the module body
        const reach = new Map(); // symId -> module
        const out = new Map();
        for (const e of ctx.symEdgeSet.map.values()) { let a = out.get(e.from); if (!a) out.set(e.from, (a = [])); a.push(e.to); }
        for (const m of modules) {
          if (!m.symId) continue;
          const q = [m.symId];
          const seen = new Set(q);
          while (q.length) {
            const id = q.shift();
            if (!reach.has(id)) reach.set(id, m);
            for (const t of out.get(id) || []) if (!seen.has(t) && seen.size < 5000) { seen.add(t); q.push(t); }
          }
        }
        for (const [path, fm] of ctx.fms) {
          if (!isC(fm) || !fm.bindings.length) continue;
          const env = envOf(path);
          for (const b of fm.bindings) {
            const owner = ctx.node(b.owner);
            let mod = owner && reach.get(owner.id);
            if (!mod) mod = modules.length === 1 ? modules[0] : modules.find((m) => m.file === path) || modules[0];
            const targets = [];
            for (const t of b.targets) {
              let n = null;
              if (t.type) n = resolveType(t.chain.concat([t.name]).join('::'), owner, env);
              else n = lookup(t.chain || [], t.name, owner, env, null, false);
              if (!n && t.viaLambda) n = lookup(t.chain || [], t.name, owner, env, null, false);
              if (n && !targets.includes(n.id)) targets.push(n.id);
            }
            const entry = { pyName: b.pyName, member: b.member, cls: b.cls || null, isClass: !!b.isClass, prop: !!b.prop, file: path, line: b.line, owner: owner ? owner.id : null, targets };
            mod.bindings.push(entry);
            const prevB = mod.byName.get(b.pyName);
            if (prevB) { for (const id of targets) if (!prevB.targets.includes(id)) prevB.targets.push(id); }
            else mod.byName.set(b.pyName, entry);
          }
        }
        for (const m of modules) {
          model.nativeModules.push({ name: m.name, kind: m.kind, file: m.file, symId: m.symId, bindings: m.bindings });
          const n = m.node;
          if (n) n.bindingCount = m.bindings.length;
        }
      }
      ctx.nativeModules = new Map(modules.map((m) => [m.name, m]));
    },
  };

  A.addLangResolver(R);
})(typeof window !== 'undefined' ? window : globalThis);
