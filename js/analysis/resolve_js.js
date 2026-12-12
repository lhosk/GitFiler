/* GitFiler - JavaScript / TypeScript resolver (also Vue, Svelte and Astro components).
 *  - module resolution: relative paths (with or without extensions, .js -> .ts), index files, tsconfig /
 *    jsconfig `paths` + `baseUrl`, the common `@/` and `~/` aliases, workspace packages of a monorepo
 *  - exports: ESM named / default, `export * from` barrels, `export { a as b } from`, CommonJS
 *    (`module.exports = ...`, `exports.x = ...`), exported objects (`export const api = { get() {} }`)
 *  - calls: nested + top-level functions, imported bindings, namespace imports (ns.fn()), class statics,
 *    this.method() (with base classes), typed variables / parameters / fields (`users: UserService`,
 *    `const x = new Foo()`), `new X()`, super(...), JSX / template components ("renders"), callbacks
 *  - libraries: Node.js built-ins, npm packages (scoped), JavaScript built-ins (Math, JSON, fetch ...),
 *    including objects made by a library (`const app = express(); app.get(...)`) */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const K = GF.know;
  const A = GF.analyzer;

  const JS_LANGS = new Set(['javascript', 'typescript', 'vue', 'svelte', 'astro']);
  const EXTS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte', '.astro', '.json'];
  /** member names too generic to match by name alone */
  const COMMON = new Set(('push pop shift unshift map filter forEach reduce reduceRight then catch finally get set has add delete keys values entries join split ' +
    'slice splice concat indexOf lastIndexOf includes find findIndex findLast some every sort reverse flat flatMap fill toString valueOf call apply bind on off once emit ' +
    'addEventListener removeEventListener dispatchEvent querySelector querySelectorAll getElementById createElement appendChild removeChild insertBefore ' +
    'setAttribute getAttribute removeAttribute log error warn info debug trace json text send status end write read close open next resolve reject assign ' +
    'create freeze stringify parse test match matchAll replace replaceAll trim trimStart trimEnd toLowerCase toUpperCase startsWith endsWith padStart padEnd ' +
    'charAt charCodeAt substring substr at toFixed toISOString getTime now format render update init destroy dispose clear reset start stop run exec query ' +
    'use listen handle subscribe unsubscribe dispatch commit setState forceUpdate preventDefault stopPropagation focus blur click submit ' +
    'useState useEffect useRef useMemo useCallback useContext useReducer useLayoutEffect toBe toEqual toHaveBeenCalled toBeTruthy toBeFalsy toMatch ' +
    'toContain toThrow toHaveLength toBeDefined toBeNull toStrictEqual mockReturnValue mockResolvedValue mockImplementation expect it describe test ' +
    'equal deepEqual ok strictEqual notEqual throws length size count copy clone merge extend pipe tap of from emitWarning constructor').split(' '));
  const DISPLAY = {
    react: 'React', 'react-dom': 'React DOM', 'react-native': 'React Native', next: 'Next.js', vue: 'Vue', 'vue-router': 'Vue Router', pinia: 'Pinia',
    vuex: 'Vuex', svelte: 'Svelte', '@sveltejs/kit': 'SvelteKit', '@angular/core': 'Angular', '@angular/common': 'Angular Common', express: 'Express',
    koa: 'Koa', fastify: 'Fastify', '@nestjs/common': 'NestJS', '@nestjs/core': 'NestJS core', lodash: 'Lodash', 'lodash-es': 'Lodash', axios: 'Axios',
    jquery: 'jQuery', rxjs: 'RxJS', redux: 'Redux', '@reduxjs/toolkit': 'Redux Toolkit', 'react-redux': 'React Redux', zustand: 'Zustand', mobx: 'MobX',
    graphql: 'GraphQL', '@apollo/client': 'Apollo Client', d3: 'D3', three: 'three.js', jest: 'Jest', vitest: 'Vitest', mocha: 'Mocha', chai: 'Chai',
    '@testing-library/react': 'Testing Library', typescript: 'TypeScript', webpack: 'webpack', vite: 'Vite', electron: 'Electron', 'socket.io': 'Socket.IO',
    mongoose: 'Mongoose', prisma: 'Prisma', '@prisma/client': 'Prisma', sequelize: 'Sequelize', typeorm: 'TypeORM', zod: 'Zod',
    'styled-components': 'styled-components', '@emotion/react': 'Emotion', 'framer-motion': 'Framer Motion', tailwindcss: 'Tailwind CSS',
    'date-fns': 'date-fns', moment: 'Moment.js', dayjs: 'Day.js', '@tanstack/react-query': 'TanStack Query', 'react-router-dom': 'React Router',
    'react-router': 'React Router', '@mui/material': 'Material UI', antd: 'Ant Design', chalk: 'chalk', commander: 'Commander', yargs: 'yargs',
    debug: 'debug', dotenv: 'dotenv', 'node-fetch': 'node-fetch', ws: 'ws', uuid: 'uuid', 'body-parser': 'body-parser', cors: 'cors',
  };

  /** tsconfig / package.json are JSON with comments and trailing commas */
  function looseJson(text) {
    if (!text) return null;
    try { return JSON.parse(text); } catch (e) { /* fall through */ }
    try {
      const s = text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str || '').replace(/,(\s*[}\]])/g, '$1');
      return JSON.parse(s);
    } catch (e) { return null; }
  }
  const stemOf = (path) => U.basename(path).replace(/\.[^.]+$/, '').replace(/\.(d|test|spec|stories|story)$/, '');

  const R = {
    id: 'js',
    async resolve(ctx, y) {
      const model = ctx.model;
      const paths = [];
      for (const path of ctx.fms.keys()) {
        const F = model.files.get(path);
        if (F && JS_LANGS.has(F.lang)) { paths.push(path); ctx.handled.add(path); }
      }
      if (!paths.length) return;
      const sym = (id) => model.symbols.get(id);
      const parentOf = (s) => (s && s.parent ? sym(s.parent) : null);
      const envs = new Map(); // path -> import bindings
      const libsBefore = new Set(model.libs.keys());

      // ================= configuration: tsconfig paths, workspace packages =================
      const tsconfigs = []; // {dir, baseUrl, paths:[[prefix, suffix|null, targets[]]]}
      const packages = new Map(); // npm name -> {dir, entry[]}
      for (const [p, text] of ctx.contents) {
        const base = U.basename(p).toLowerCase();
        if (/^(tsconfig|jsconfig)[\w.-]*\.json$/.test(base)) {
          const j = looseJson(text);
          const co = j && j.compilerOptions;
          if (!co) continue;
          const dir = U.dirname(p);
          const baseUrl = co.baseUrl != null ? U.joinPath(dir, co.baseUrl) : null;
          const list = [];
          for (const key in co.paths || {}) {
            const star = key.indexOf('*');
            const targets = (Array.isArray(co.paths[key]) ? co.paths[key] : []).map((t) => U.joinPath(baseUrl != null ? baseUrl : dir, String(t)));
            list.push([star >= 0 ? key.slice(0, star) : key, star >= 0 ? key.slice(star + 1) : null, targets]);
          }
          list.sort((a, b) => b[0].length - a[0].length);
          tsconfigs.push({ dir, baseUrl, paths: list });
        } else if (base === 'package.json') {
          const j = looseJson(text);
          if (j && typeof j.name === 'string' && j.name) {
            const entry = [j.source, j.module, j.main, j.types, j.typings, j.browser].filter((x) => typeof x === 'string');
            if (j.exports && typeof j.exports === 'object') {
              const dot = j.exports['.'] || j.exports;
              for (const k of ['source', 'import', 'module', 'default', 'require', 'node', 'types']) {
                const v = typeof dot === 'string' ? dot : dot && dot[k];
                if (typeof v === 'string') entry.push(v);
                else if (v && typeof v === 'object' && typeof v.default === 'string') entry.push(v.default);
              }
            } else if (typeof j.exports === 'string') entry.push(j.exports);
            if (!packages.has(j.name)) packages.set(j.name, { dir: U.dirname(p), entry });
          }
        }
      }
      tsconfigs.sort((a, b) => b.dir.length - a.dir.length);
      const tsconfigFor = (path) => tsconfigs.filter((t) => !t.dir || path.startsWith(t.dir + '/'));
      const hasDir = (d) => model.dirs.has(d);

      const findJs = (spec, from) => {
        let r = ctx.findFile(spec, from, EXTS, ['index']);
        if (!r && /\.(js|jsx|mjs|cjs)$/.test(spec)) r = ctx.findFile(spec.replace(/\.(js|jsx|mjs|cjs)$/, ''), from, EXTS, ['index']); // TS: './x.js' is x.ts
        return r;
      };
      const abs = (p) => (p ? findJs(U.normPath(p), '') : null);
      const libCache = new Map();
      function libFor(spec) {
        let L = libCache.get(spec);
        if (L) return L;
        const bare = spec.replace(/^node:/, '');
        const head = bare.split('/')[0];
        if (spec.startsWith('node:') || (K.NODE_BUILTINS && K.NODE_BUILTINS.has(head) && !packages.has(head))) {
          const parent = ctx.lib('js', 'node', 'Node.js', 'stdlib');
          L = ctx.lib('js', 'node:' + head, head, 'stdlib', parent.id);
        } else if (/^(bun|deno|jsr|npm):/.test(spec)) {
          const sch = spec.split(':')[0];
          if (sch === 'npm' || sch === 'jsr') { const rest = spec.slice(sch.length + 1).replace(/@[^/@]+$/, ''); const key = rest[0] === '@' ? rest.split('/').slice(0, 2).join('/') : rest.split('/')[0]; L = ctx.lib('js', key, DISPLAY[key] || key, 'third'); }
          else L = ctx.lib('js', sch, sch === 'bun' ? 'Bun' : 'Deno', 'stdlib');
        } else {
          const key = spec[0] === '@' ? spec.split('/').slice(0, 2).join('/') : head;
          L = ctx.lib('js', key, DISPLAY[key] || key, 'third');
        }
        libCache.set(spec, L);
        return L;
      }
      let builtinsLib = null;
      const builtins = () => builtinsLib || (builtinsLib = ctx.lib('js', 'builtins', 'JavaScript built-ins', 'stdlib'));

      const specCache = new Map();
      /** import spec -> {path} | {lib} | null (asset / unknown) */
      function resolveSpec(spec, from) {
        const key = from + '\u0001' + spec;
        if (specCache.has(key)) return specCache.get(key);
        let out = null;
        if (/^\.{1,2}(\/|$)/.test(spec) || spec.startsWith('/')) {
          const p = findJs(spec, from);
          out = p ? { path: p } : null;
        } else if (/^(https?:)?\/\//.test(spec) || /^(data|virtual):/.test(spec) || spec.startsWith('\0')) {
          out = null;
        } else {
          // tsconfig paths / baseUrl
          for (const tc of tsconfigFor(from)) {
            for (const [pre, suf, targets] of tc.paths) {
              if (suf == null ? spec !== pre : !(spec.startsWith(pre) && spec.endsWith(suf) && spec.length >= pre.length + suf.length)) continue;
              const mid = suf == null ? '' : spec.slice(pre.length, spec.length - suf.length);
              for (const t of targets) { const p = abs(t.replace('*', mid)); if (p) { out = { path: p }; break; } }
              if (out) break;
            }
            if (!out && tc.baseUrl != null) { const p = abs(U.joinPath(tc.baseUrl, spec)); if (p) out = { path: p }; }
            if (out) break;
          }
          // workspace packages (monorepos)
          if (!out) {
            const name = spec[0] === '@' ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
            const pk = packages.get(name);
            if (pk) {
              const sub = spec.slice(name.length).replace(/^\//, '');
              let p = null;
              if (sub) p = abs(U.joinPath(pk.dir, sub)) || abs(U.joinPath(pk.dir, 'src/' + sub)) || abs(U.joinPath(pk.dir, 'src/' + sub.replace(/^(dist|lib|build|esm|cjs)\//, '')));
              else {
                for (const e of pk.entry) {
                  p = abs(U.joinPath(pk.dir, e)) || abs(U.joinPath(pk.dir, e.replace(/^(\.\/)?(dist|lib|build|out|esm|cjs)\//, 'src/'))) || abs(U.joinPath(pk.dir, e.replace(/\.d\.ts$/, '')));
                  if (p) break;
                }
                if (!p) p = abs(U.joinPath(pk.dir, 'src/index')) || abs(U.joinPath(pk.dir, 'index')) || abs(U.joinPath(pk.dir, 'lib/index'));
              }
              if (p) out = { path: p };
            }
          }
          // common aliases without a tsconfig entry: @/x, ~/x, #/x -> <nearest src>/x
          if (!out && /^[@~#]\//.test(spec)) {
            const rest = spec.slice(2);
            for (let d = U.dirname(from); ; d = U.dirname(d)) {
              const srcDir = d ? d + '/src' : 'src';
              const p = (hasDir(srcDir) && abs(srcDir + '/' + rest)) || abs((d ? d + '/' : '') + rest);
              if (p) { out = { path: p }; break; }
              if (!d) break;
            }
          }
          // a bare path into a top-level folder of the repo (baseUrl: "." style imports)
          if (!out && !spec.startsWith('@') && spec.includes('/')) {
            const head = spec.split('/')[0];
            if (hasDir(head) && !packages.has(head)) { const p = abs(spec); if (p) out = { path: p }; }
          }
          if (!out && !/^[@~#]\//.test(spec) && spec !== '@') out = { lib: libFor(spec) };
        }
        specCache.set(key, out);
        return out;
      }

      // ================= per-file tables: top-level names, members, exports =================
      const tables = new Map();
      function table(path) {
        let T = tables.get(path);
        if (T) return T;
        const fm = ctx.fms.get(path);
        const F = model.files.get(path);
        const syms = (F && F.symbols ? F.symbols : []).map(sym).filter(Boolean);
        const stem = stemOf(path);
        const comp = fm && fm.sfc ? syms.find((s) => s.kind === 'component' && s.line === 1 && !s.parent) || null : null;
        const topLevel = new Map(), named = new Map(), members = new Map(), classes = new Map(), kids = new Map();
        const addMember = (owner, s) => {
          let m = members.get(owner);
          if (!m) members.set(owner, (m = new Map()));
          if (!m.has(s.name)) m.set(s.name, s);
        };
        let def = null, defObj = null;
        for (const s of syms) {
          if (s.kind === 'toplevel' || s.kind === 'test') continue;
          const raw = s.raw || {};
          const par = parentOf(s);
          const isTop = !s.parent || (comp && s.parent === comp.id);
          const owner = par && A.TYPEISH.has(par.kind) ? par.name : raw.cls || null;
          if (owner) addMember(owner, s);
          else if (isTop) {
            if (!topLevel.has(s.name)) topLevel.set(s.name, s);
            if (s.qname !== s.name && s.qname.endsWith('.' + s.name) && !s.parent) addMember(s.qname.slice(0, -s.name.length - 1), s); // TS namespace NS.fn
          } else if (par) {
            let km = kids.get(par.id);
            if (!km) kids.set(par.id, (km = new Map()));
            if (!km.has(s.name)) km.set(s.name, s);
          }
          if (A.TYPEISH.has(s.kind) && !classes.has(s.name)) classes.set(s.name, s);
          if (s !== comp && raw.exported && isTop && !owner) named.set(s.name, s);
          if (raw.defaultExport && !def) def = s;
        }
        const objExports = new Map(), from = new Map(), stars = [];
        if (fm) for (const ex of fm.exports || []) {
          const node = topLevel.get(ex.local) || classes.get(ex.local);
          if (node) { if (ex.name === 'default') { if (!def) def = node; } else if (!named.has(ex.name)) named.set(ex.name, node); }
          else if (members.has(ex.local)) { if (ex.name === 'default') defObj = defObj || ex.local; else objExports.set(ex.name, ex.local); }
          else if (fm.varTypes && fm.varTypes.has(ex.local)) objExports.set(ex.name === 'default' ? '\u0000default' : ex.name, '\u0000var:' + ex.local);
          else {
            // exporting something imported: `import x from './x'; export { x }` / `exports.Router = require('router')`-style
            const b = envOf(path).get(ex.local);
            if (b && !from.has(ex.name)) from.set(ex.name, b.k === 'imp' ? { path: b.path, name: b.name } : b.k === 'ns' ? { path: b.path, name: '*' } : { lib: b.lib, member: b.member });
          }
        }
        if (!def && comp) def = comp;
        if (!def && !defObj && members.has(stem)) defObj = stem; // export default { ... } / module.exports = { ... }
        if (fm) for (const re of fm.reexports || []) {
          const r = resolveSpec(re.spec, path);
          if (!r) continue;
          if (r.lib) { // export { debounce } from 'lodash'
            if (re.as) from.set(re.as, { lib: r.lib, member: '' });
            for (const x of re.names || []) from.set(x.alias, { lib: r.lib, member: x.name === '*' || x.name === 'default' ? '' : x.name });
            continue;
          }
          if (re.star) { stars.push(r.path); if (re.cjs && !from.has('default') && !def && !defObj) from.set('default', { path: r.path, name: 'default' }); } // module.exports = require('./x')
          else if (re.as) from.set(re.as, { path: r.path, name: '*' });
          for (const x of re.names || []) from.set(x.alias, { path: r.path, name: x.name });
        }
        T = { path, syms, stem, comp, topLevel, named, members, classes, kids, def, defObj, objExports, from, stars, varTypes: (fm && fm.varTypes) || new Map(), aliases: (fm && fm.aliases) || null };
        tables.set(path, T);
        return T;
      }

      /** exported `name` of a module (follows barrels) -> target | null.
       *  targets: {node, inst?} | {obj:{file, name}} (object literal / namespace) | {ns: path} | {lib, member} | {opaque} */
      function resolveExport(path, name, depth) {
        depth = depth || 0;
        if (depth > 10 || !ctx.fms.has(path)) return null;
        const T = table(path);
        if (name === 'default') {
          if (T.def) return { node: T.def };
          if (T.defObj) return { obj: { file: path, name: T.defObj } };
          if (T.objExports.has('\u0000default')) return varTarget(path, T.objExports.get('\u0000default').slice(5));
          if (T.from.has('default')) return viaFrom(T.from.get('default'), depth);
          return { ns: path }; // CommonJS module object / interop default
        }
        if (T.named.has(name)) return { node: T.named.get(name) };
        if (T.objExports.has(name)) { const o = T.objExports.get(name); return o.startsWith('\u0000var:') ? varTarget(path, o.slice(5)) : { obj: { file: path, name: o } }; }
        if (T.from.has(name)) return viaFrom(T.from.get(name), depth);
        if (T.defObj) { const m = T.members.get(T.defObj); if (m && m.has(name)) return { node: m.get(name) }; } // module.exports = { name() {} }
        if (T.members.has(name)) return { obj: { file: path, name } };
        if (T.varTypes.has(name)) return varTarget(path, name);
        if (T.aliases && T.aliases.has(name)) { const r = lookupName(name, path, null); if (r) return r; }
        for (const sp of T.stars) { const r = resolveExport(sp, name, depth + 1); if (r && !r.opaque && !(r.ns && r.ns === sp)) return r; }
        if (T.topLevel.has(name)) return { node: T.topLevel.get(name), loose: true };
        if (T.classes.has(name)) return { node: T.classes.get(name), loose: true };
        return null;
      }
      function viaFrom(f, depth) {
        if (f.lib) return { lib: f.lib, member: f.member };
        return f.name === '*' ? { ns: f.path } : resolveExport(f.path, f.name, depth + 1);
      }
      /** a typed file-level variable (`export const api = new ApiClient()`) -> its class / library object */
      function varTarget(path, name) {
        const ty = table(path).varTypes.get(name);
        return (ty && typeTarget(ty, path, null)) || { opaque: true };
      }

      /** member of a class (own, then inherited) or of any node used as a namespace (Foo.bar = function) */
      function memberOf(node, name, depth) {
        depth = depth || 0;
        if (!node || depth > 6) return null;
        const T = table(node.file);
        const own = T.members.get(node.name);
        if (own && own.has(name)) return own.get(name);
        if (node.qname && node.qname !== node.name) { const q = T.members.get(node.qname); if (q && q.has(name)) return q.get(name); }
        for (const b of node.bases || []) {
          const bt = typeTarget(b, node.file, null);
          if (bt && bt.node && bt.node !== node) { const m = memberOf(bt.node, name, depth + 1); if (m) return m; }
        }
        return null;
      }
      function fieldType(cls, field, depth) {
        depth = depth || 0;
        if (!cls || depth > 6) return null;
        const ft = cls.raw && cls.raw.fieldTypes;
        if (ft && ft.has(field)) return { type: ft.get(field), file: cls.file };
        for (const b of cls.bases || []) {
          const bt = typeTarget(b, cls.file, null);
          if (bt && bt.node && bt.node !== cls) { const r = fieldType(bt.node, field, depth + 1); if (r) return r; }
        }
        return null;
      }

      // ================= imports per file =================
      function envOf(path) {
        let env = envs.get(path);
        if (env) return env;
        env = new Map(); // local name -> {k:'imp', path, name} | {k:'ns', path} | {k:'lib', lib, member}
        envs.set(path, env);
        const fm = ctx.fms.get(path);
        for (const imp of fm.imports || []) {
          if (imp.kind === 'reexport') continue; // `export { a } from` binds nothing locally
          const r = resolveSpec(imp.spec, path);
          if (!r) continue;
          const bind = (local, name) => {
            if (!local || env.has(local)) return;
            if (r.path) env.set(local, name === '*' ? { k: 'ns', path: r.path } : { k: 'imp', path: r.path, name });
            else if (r.lib) env.set(local, { k: 'lib', lib: r.lib, member: name === '*' || name === 'default' ? '' : name });
          };
          if (imp.def) bind(imp.def, imp.kind === 'require' || imp.kind === 'dynamic' ? '*' : 'default');
          if (imp.ns) bind(imp.ns, '*');
          for (const x of imp.names || []) bind(x.alias, x.name);
        }
        return env;
      }

      const lookCache = new Map();
      /** a bare name seen inside `node` -> target | null */
      function lookupName(name, path, node) {
        // nested functions and local variables of the caller and its enclosing functions
        for (let s = node; s; s = parentOf(s)) {
          if (A.TYPEISH.has(s.kind)) continue; // class bodies are not a scope for bare names
          const km = table(s.file).kids.get(s.id);
          if (km && km.has(name) && km.get(name) !== node) return { node: km.get(name) };
          const lv = s.raw && s.raw.locals && s.raw.locals.get(name);
          if (lv != null) return lv === 'param' || lv === 'var' ? { opaque: true, local: true } : typeTarget(lv, path, parentOf(s)) || { opaque: true, local: true };
        }
        const key = path + '\u0001' + name;
        if (lookCache.has(key)) return lookCache.get(key);
        lookCache.set(key, null); // cycle guard (a.b = a.c ...)
        const T = table(path);
        let out = null;
        if (T.topLevel.has(name)) out = { node: T.topLevel.get(name) };
        else if (T.classes.has(name)) out = { node: T.classes.get(name) };
        else if (T.members.has(name)) out = { obj: { file: path, name } };
        else {
          const b = envOf(path).get(name);
          if (b) {
            if (b.k === 'imp') { const r = resolveExport(b.path, b.name); out = r || { ns: b.path, missing: b.name }; }
            else if (b.k === 'ns') out = { ns: b.path };
            else if (b.k === 'lib') out = { lib: b.lib, member: b.member };
          } else if (T.varTypes.has(name)) out = varTarget(path, name);
          else if (T.aliases && T.aliases.has(name)) {
            // const b = a  /  export const devtools = devtoolsImpl as Devtools
            const parts = T.aliases.get(name).split('.');
            out = parts.length === 1 ? lookupName(parts[0], path, null) : viaHead(parts.slice(0, -1), parts[parts.length - 1], path, null);
          } else if (name === 'exports') out = { ns: path };
        }
        lookCache.set(key, out);
        return out;
      }
      /** a type / value-producer string ('Foo', 'ns.Foo', '()express.Router') -> what an object of it is */
      function typeTarget(ty, path, node) {
        if (!ty) return null;
        const made = ty.startsWith('()');
        const parts = (made ? ty.slice(2) : ty).split('.');
        const t = parts.length === 1 ? lookupName(parts[0], path, node) : viaHead(parts.slice(0, -1), parts[parts.length - 1], path, node);
        if (!t) return null;
        if (t.lib) return { lib: t.lib, member: t.member || (parts.length === 1 ? '' : parts[parts.length - 1]) };
        if (made) return null; // a repo function's return value: type unknown
        if (t.node && (A.TYPEISH.has(t.node.kind) || t.node.kind === 'function')) return { node: t.node, inst: true };
        return null;
      }
      /** one `.member` step from a target */
      function step(t, member) {
        if (!t || t.opaque) return null;
        if (t.lib) return { lib: t.lib, member: !t.member ? member : t.member.split('.').length >= 2 ? t.member : t.member + '.' + member }; // keep library members short: screen.getByText, Router.get
        if (t.ns) { if (!ctx.fms.has(t.ns)) return null; return resolveExport(t.ns, member); }
        if (t.obj) {
          const T = table(t.obj.file);
          const mm = T.members.get(t.obj.name);
          if (mm && mm.has(member)) return { node: mm.get(member) };
          const sub = t.obj.name + '.' + member;
          return T.members.has(sub) ? { obj: { file: t.obj.file, name: sub } } : null;
        }
        if (t.node) {
          if ((member === 'call' || member === 'apply' || member === 'bind') && A.FUNCTIONISH.has(t.node.kind)) return { node: t.node };
          const m = memberOf(t.node, member);
          if (m) return { node: m };
          if (A.TYPEISH.has(t.node.kind)) {
            const ft = fieldType(t.node, member);
            if (ft) return typeTarget(ft.type, ft.file, null);
          }
          const sub = t.node.name + '.' + member;
          const T = table(t.node.file);
          return T.members.has(sub) ? { obj: { file: t.node.file, name: sub } } : null;
        }
        return null;
      }
      /** a.b.name where the head names a namespace / class / object / library / typed variable */
      function viaHead(chain, name, path, node) {
        let t = lookupName(chain[0], path, node);
        if (!t) return null;
        for (let k = 1; k <= chain.length; k++) {
          const member = k < chain.length ? chain[k] : name;
          if (member === '?') return null;
          t = step(t, member);
          if (!t) return null;
        }
        return t;
      }
      /** the class (or Vue component / object literal) a method belongs to */
      function classOf(node) {
        for (let s = node; s; s = parentOf(s)) {
          if (A.TYPEISH.has(s.kind)) return s;
          if (s.kind === 'component' && !s.parent && table(s.file).comp === s) return s;
          if (s.raw && s.raw.cls) {
            const T = table(s.file);
            return T.classes.get(s.raw.cls) || { name: s.raw.cls, file: s.file, pseudo: true };
          }
        }
        return null;
      }
      function thisMember(cls, name) {
        if (!cls) return null;
        if (cls.pseudo) { const mm = table(cls.file).members.get(cls.name); return mm ? mm.get(name) || null : null; }
        const m = memberOf(cls, name);
        if (m) return m;
        if (cls.kind === 'component') return table(cls.file).topLevel.get(name) || null;
        return null;
      }

      // ================= edges =================
      function edgeFor(node, target, type, c, conf) {
        if (!target || target === node) return;
        let t = type;
        if (type === 'call' && (c.isNew || A.TYPEISH.has(target.kind))) t = 'instantiate';
        if (type === 'render' && A.TYPEISH.has(target.kind) && target.kind !== 'class') t = 'ref';
        ctx.edge(node, target, t, c.line, conf == null ? 1 : conf);
      }
      function applyTarget(node, t, c, path, type) {
        if (t.node) {
          // calling a class-typed *value* is not a call of the class (only `new Foo()` is)
          if (t.inst && !c.isNew && A.TYPEISH.has(t.node.kind)) return false;
          edgeFor(node, t.node, type, c);
          return true;
        }
        if (t.lib) { ctx.useLib(path, node, t.lib, t.member || c.name, c.line); return true; }
        return false;
      }

      function resolveCall(node, c, path, type) {
        const chain = c.chain || [];
        if (!chain.length) {
          const t = lookupName(c.name, path, node);
          if (t && applyTarget(node, t, c, path, type)) return;
          if (t && t.ns) {
            // calling a module: default export / `module.exports = function`
            const r = resolveExport(t.ns, t.missing || 'default');
            if (r) applyTarget(node, r, c, path, type);
            return;
          }
          if (t && (t.opaque || t.obj || t.node)) return; // a local callable / callback parameter / non-callable
          if (K.JS_GLOBALS && K.JS_GLOBALS.has(c.name)) { ctx.useLib(path, node, builtins(), c.name, c.line); return; }
          if (type === 'render') {
            // auto-registered components (Vue / Nuxt / Svelte): a component with that name somewhere in the repo
            const cands = (methodsByName.get(c.name) || []).filter((s) => s.kind === 'component' && s !== node);
            if (cands.length === 1) ctx.edge(node, cands[0], 'render', c.line, 0.7);
            else if (cands.length > 1) { const best = ctx.closest(cands.map((s) => s.file), path); const s = cands.find((x) => x.file === best); if (s) ctx.edge(node, s, 'render', c.line, 0.6); }
            return;
          }
          return fallback(node, c, path);
        }
        const head = chain[0];
        if (head === 'super') {
          const cls = classOf(node);
          if (!cls || cls.pseudo || !cls.bases) { if (!c.isSuper) fallback(node, c, path); return; }
          for (const b of cls.bases) {
            const bt = typeTarget(b, cls.file, parentOf(cls));
            if (bt && bt.lib) { ctx.useLib(path, node, bt.lib, (bt.member ? bt.member + '.' : '') + c.name, c.line); return; }
            if (bt && bt.node) { const m = memberOf(bt.node, c.name); if (m) { edgeFor(node, m, 'call', c); return; } }
          }
          return;
        }
        if (head === 'this') {
          const cls = classOf(node);
          if (chain.length === 1) {
            const m = thisMember(cls, c.name);
            if (m) return edgeFor(node, m, type, c);
            return fallback(node, c, path);
          }
          if (cls && !cls.pseudo) {
            // this.users.findAll() through a typed field
            const ft = fieldType(cls, chain[1]);
            let t = ft ? typeTarget(ft.type, ft.file, null) : null;
            for (let k = 2; t && k <= chain.length; k++) t = step(t, k < chain.length ? chain[k] : c.name);
            if (t && applyTarget(node, t, c, path, type)) return;
          }
          return fallback(node, c, path);
        }
        if (head === '?') return fallback(node, c, path);
        let h = head, ch = chain;
        if (head === 'module' && chain[1] === 'exports') { h = 'exports'; ch = ['exports'].concat(chain.slice(2)); }
        const t = viaHead(ch, c.name, path, node);
        if (t && applyTarget(node, t, c, path, type)) return;
        const ht = lookupName(h, path, node);
        if (!ht && K.JS_GLOBALS && K.JS_GLOBALS.has(h)) { ctx.useLib(path, node, builtins(), h + '.' + c.name, c.line); return; }
        if (ht && ht.ns && !ctx.fms.has(ht.ns)) return;
        return fallback(node, c, path);
      }
      /** receiver we could not type: a method name that exists exactly once in the repo (or once nearby) */
      function fallback(node, c, path) {
        if (COMMON.has(c.name) || c.name.length < 3 || c.isSuper) { A.noteUnresolved(node, c); return; }
        let cands = methodsByName.get(c.name);
        if (cands && !(c.chain && c.chain.length)) cands = cands.filter((s) => s.kind !== 'method'); // a bare call is never a method
        if (cands && cands.length === 1 && cands[0] !== node) { ctx.edge(node, cands[0], 'inferred', c.line, 0.5); return; }
        if (cands && cands.length > 1) {
          const imported = new Set([...envOf(path).values()].map((b) => b.path).filter(Boolean));
          const near = cands.filter((s) => s.file === path || imported.has(s.file));
          if (near.length === 1 && near[0] !== node) { ctx.edge(node, near[0], 'inferred', c.line, 0.5); return; }
        }
        A.noteUnresolved(node, c);
      }
      function resolveRef(node, r, path) {
        if (r.chain && r.chain[0] === 'this') {
          const m = thisMember(classOf(node), r.name);
          if (m && A.FUNCTIONISH.has(m.kind) && m !== node) ctx.edge(node, m, 'ref', r.line, 0.8);
          return;
        }
        const t = lookupName(r.name, path, node);
        if (!t) return;
        if (t.node && t.node !== node && !t.inst && (A.FUNCTIONISH.has(t.node.kind) || t.node.kind === 'class') && t.node.kind !== 'test' && t.node.kind !== 'toplevel') ctx.edge(node, t.node, 'ref', r.line, 0.8);
        else if (t.lib && t.member) ctx.useLib(path, node, t.lib, t.member, r.line);
      }

      // ================= name index (fallback for receivers we cannot type) =================
      const methodsByName = new Map();
      for (const p of paths) for (const s of table(p).syms) {
        if (s.kind !== 'method' && s.kind !== 'function' && s.kind !== 'component') continue;
        let a = methodsByName.get(s.name);
        if (!a) methodsByName.set(s.name, (a = []));
        a.push(s);
      }

      // ================= resolve every file =================
      for (const path of paths) {
        const F = model.files.get(path);
        const fm = ctx.fms.get(path);
        // file-level imports
        for (const imp of fm.imports || []) {
          const r = resolveSpec(imp.spec, path);
          if (r && r.path) {
            ctx.fileEdge(path, r.path, 'import', imp.line);
            F.imports.push({ spec: imp.spec, line: imp.line, path: r.path });
          } else if (r && r.lib) {
            if (!imp.typeOnly) ctx.useLib(path, null, r.lib, null, imp.line);
            F.imports.push({ spec: imp.spec, line: imp.line, lib: r.lib.id });
          } else {
            // non-code assets: import './x.css' / logo from './logo.svg'
            const p = /^\.{1,2}\//.test(imp.spec) ? ctx.resolveFileRef(imp.spec, path) : null;
            if (p) { ctx.fileEdge(path, p, 'reference', imp.line); F.imports.push({ spec: imp.spec, line: imp.line, path: p }); }
            else F.imports.push({ spec: imp.spec, line: imp.line });
          }
        }
        for (const raw of fm.symbols) {
          const node = ctx.node(raw);
          if (!node) continue;
          for (const c of raw.calls) resolveCall(node, c, path, c.jsx ? 'render' : 'call');
          for (const r of raw.refs) resolveRef(node, r, path);
          if (A.TYPEISH.has(node.kind) && node.bases) {
            for (const b of node.bases) {
              const t = typeTarget(b, path, parentOf(node));
              if (t && t.node && t.node !== node) ctx.edge(node, t.node, 'inherit', node.line, 1);
              else if (t && t.lib) ctx.useLib(path, node, t.lib, t.member || b, node.line);
            }
          }
          if (node.decorators) for (const d of node.decorators) {
            const t = lookupName(d, path, null);
            if (t && t.node && A.FUNCTIONISH.has(t.node.kind)) ctx.edge(node, t.node, 'ref', node.line, 0.9);
            else if (t && t.lib) ctx.useLib(path, node, t.lib, t.member || d, node.line);
          }
        }
        await y();
      }
      // libraries that were only named in type-only imports: nothing really uses them
      for (const [id, L] of [...model.libs]) {
        if (libsBefore.has(id) || L.eco !== 'js' || L.files.size || L.uses) continue;
        model.libs.delete(id);
        const p = L.parent && model.libs.get(L.parent);
        if (p) p.children = p.children.filter((c) => c !== id);
      }
      for (const path of paths) for (const imp of model.files.get(path).imports) if (imp.lib && !model.libs.has(imp.lib)) delete imp.lib;
    },
  };

  A.addLangResolver(R);
  A.JS_LANGS = JS_LANGS;
})(typeof window !== 'undefined' ? window : globalThis);
