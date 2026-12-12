/* GitFiler - analyzer core.
 *
 * Turns the repo tree + file contents into one Model:
 *   files     every path in the repo (code, headers, data, docs, config, assets)
 *   dirs      folder tree
 *   symbols   functions, methods, classes, structs, tests, top-level code ...
 *   libs      external libraries, hierarchical (C++ Standard Library > <cmath>, Python stdlib > os, NumPy ...)
 *   fileEdges file -> file   (import, call, binding, implements, reference, ...)
 *   symEdges  symbol -> symbol (call, binding, instantiate, inherit, ref, inferred, reference)
 * Language families plug in resolvers (resolve_c.js, resolve_py.js, resolve_misc.js) that turn the
 * parsers' raw calls/imports into edges. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const P = GF.parse;

  const A = GF.analyzer = { resolvers: [] };

  // ---------------------------------------------------------------------------------------------
  // Edge types (colors live in the theme; these are meaning + priority when several types overlap)
  // ---------------------------------------------------------------------------------------------
  A.EDGE_TYPES = [
    { id: 'call', label: 'Calls', desc: 'a function calls another function', prio: 80 },
    { id: 'binding', label: 'Language binding', desc: 'Python code calling C++ through pybind11 (or another binding layer)', prio: 100 },
    { id: 'inherit', label: 'Inherits', desc: 'a class extends / derives from another class', prio: 95 },
    { id: 'instantiate', label: 'Creates', desc: 'constructs an object of a class or struct', prio: 90 },
    { id: 'render', label: 'Renders', desc: 'a UI component renders another component (JSX / Vue / Svelte tag)', prio: 85 },
    { id: 'ref', label: 'References', desc: 'passes, stores or registers a function without calling it (callbacks, &fn, decorators)', prio: 70 },
    { id: 'override', label: 'Overridden by', desc: 'an interface / base-class method dispatches to a method that implements or overrides it', prio: 75 },
    { id: 'inferred', label: 'Probable call', desc: 'call matched by name only (the object type could not be worked out)', prio: 40 },
    { id: 'import', label: 'Imports / includes', desc: 'a file imports or #includes another file', prio: 60 },
    { id: 'implements', label: 'Implements header', desc: 'a source file defines functions that a header declares', prio: 30 },
    { id: 'reference', label: 'Uses data file', desc: 'code mentions the path of a file in the repo (CSV, JSON, config ...)', prio: 20 },
    { id: 'library', label: 'Uses library', desc: 'depends on an external library', prio: 10 },
  ];
  A.EDGE_TYPE = Object.create(null);
  for (const t of A.EDGE_TYPES) A.EDGE_TYPE[t.id] = t;
  /** The type that best describes an edge that carries several relation types. */
  A.primaryType = function (types) {
    let best = null, bp = -1;
    for (const k in types) {
      const t = A.EDGE_TYPE[k];
      const p = t ? t.prio : 0;
      if (p > bp) { bp = p; best = k; }
    }
    return best;
  };
  A.CALLISH = new Set(['call', 'binding', 'instantiate', 'render', 'ref', 'inferred', 'inherit', 'override']);

  A.SYMBOL_KINDS = {
    function: { label: 'Function', short: 'fn' },
    method: { label: 'Method', short: 'm' },
    constructor: { label: 'Constructor', short: 'ctor' },
    destructor: { label: 'Destructor', short: 'dtor' },
    property: { label: 'Property', short: 'prop' },
    class: { label: 'Class', short: 'C' },
    struct: { label: 'Struct', short: 'S' },
    interface: { label: 'Interface', short: 'I' },
    trait: { label: 'Trait', short: 'T' },
    enum: { label: 'Enum', short: 'E' },
    type: { label: 'Type alias', short: 'T' },
    macro: { label: 'Macro', short: '#' },
    test: { label: 'Test', short: '✓' },
    module: { label: 'Native module', short: 'mod' },
    toplevel: { label: 'Top-level code', short: '▸' },
    component: { label: 'Component', short: '<>' },
    namespace: { label: 'Module', short: 'M' },
    variable: { label: 'Variable', short: 'v' },
  };
  A.FUNCTIONISH = new Set(['function', 'method', 'constructor', 'destructor', 'property', 'test', 'module', 'toplevel', 'macro', 'component']);
  A.TYPEISH = new Set(['class', 'struct', 'interface', 'trait', 'enum', 'type', 'namespace']);

  // ---------------------------------------------------------------------------------------------
  // File classification
  // ---------------------------------------------------------------------------------------------
  const IGNORED_DIR = /(^|\/)(node_modules|\.git|bower_components|jspm_packages|__pycache__|\.mypy_cache|\.pytest_cache|\.ruff_cache|\.tox|\.nox|\.venv|venv|\.idea|\.vs|site-packages|\.gradle|\.next|\.nuxt|\.svelte-kit|\.parcel-cache|\.cache|\.terraform|\.dart_tool|\.pub-cache|DerivedData|\.eggs|[^/]+\.egg-info|renv\/library|packrat\/lib[^/]*|lua_modules|\.luarocks|\.bundle|blib|\.julia)(\/|$)/;
  const VENDOR_DIR = /(^|\/)(vendor|vendors|third_party|third-party|thirdparty|3rdparty|3rd_party|external|externals|extern|deps|dependencies|lib\/external|Pods|Carthage|packages\/vendor|_vendor|contrib\/[^/]+\/vendor)(\/|$)/i;
  const BUILD_DIR = /(^|\/)(dist|build|builds|out|target|bin|obj|cmake-build-[^/]+|_build|public\/build|coverage|htmlcov|\.output)(\/|$)/;
  const DOC_EXT = new Set(['.md', '.markdown', '.rst', '.adoc', '.asciidoc', '.tex', '.org', '.rtf', '.pdf', '.doc', '.docx', '.txt']);
  const DOC_NAMES = /^(readme|license|licence|copying|changelog|changes|history|authors|contributors|contributing|code_of_conduct|security|notice|patents|todo|news|install|citation)(\.|$)/i;
  const DATA_EXT = new Set(['.csv', '.tsv', '.json', '.jsonl', '.ndjson', '.geojson', '.dat', '.data', '.npy', '.npz', '.h5', '.hdf5', '.hdf', '.mat', '.parquet', '.feather', '.arrow', '.pkl', '.pickle', '.joblib', '.sqlite', '.sqlite3', '.db', '.xlsx', '.xls', '.ods', '.nc', '.fits', '.fit', '.xml', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.properties', '.env', '.proto', '.graphql', '.gql', '.sql', '.bin', '.raw', '.log', '.tle', '.epw', '.wkt', '.kml', '.gpx', '.vtk', '.vtu', '.stl', '.obj', '.ply', '.off', '.gltf', '.glb', '.fbx', '.dae', '.3ds', '.blend', '.las', '.laz', '.tif', '.tiff', '.onnx', '.pt', '.pth', '.ckpt', '.safetensors', '.tflite', '.pb', '.weights', '.model', '.vocab', '.spm', '.bson', '.avro', '.orc', '.msgpack', '.ics', '.vcf', '.srt', '.sub']);
  const ASSET_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.icns', '.svg', '.webp', '.avif', '.psd', '.ai', '.eps', '.ttf', '.otf', '.woff', '.woff2', '.eot', '.wav', '.mp3', '.ogg', '.flac', '.aac', '.m4a', '.mp4', '.webm', '.mov', '.avi', '.mkv', '.zip', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.jar', '.war', '.dll', '.so', '.dylib', '.a', '.lib', '.exe', '.o', '.obj', '.pyc', '.class', '.wasm', '.node', '.apk', '.ipa', '.dmg', '.iso', '.keystore', '.p12', '.pem', '.crt', '.key', '.css', '.scss', '.sass', '.less', '.styl', '.map', '.lock']);
  const CONFIG_NAMES = /^(cmakelists\.txt|makefile|gnumakefile|meson\.build|meson_options\.txt|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|pom\.xml|build\.xml|build\.sbt|cargo\.toml|cargo\.lock|go\.mod|go\.sum|package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|tsconfig.*\.json|jsconfig\.json|babel\.config\.\w+|\.babelrc|webpack\.config\.\w+|vite\.config\.\w+|rollup\.config\.\w+|next\.config\.\w+|nuxt\.config\.\w+|svelte\.config\.\w+|tailwind\.config\.\w+|postcss\.config\.\w+|eslint\.config\.\w+|\.eslintrc(\.\w+)?|\.prettierrc(\.\w+)?|\.editorconfig|\.gitignore|\.gitattributes|\.gitmodules|\.dockerignore|\.npmignore|dockerfile|docker-compose\.ya?ml|compose\.ya?ml|procfile|vagrantfile|gemfile|gemfile\.lock|rakefile|podfile|podfile\.lock|requirements.*\.txt|constraints\.txt|pipfile|pipfile\.lock|pyproject\.toml|setup\.cfg|tox\.ini|pytest\.ini|mypy\.ini|\.flake8|\.pylintrc|environment\.ya?ml|conda\.ya?ml|manifest\.in|composer\.json|composer\.lock|\.travis\.yml|appveyor\.yml|\.gitlab-ci\.yml|azure-pipelines\.yml|jenkinsfile|codecov\.yml|\.pre-commit-config\.yaml|renovate\.json|\.clang-format|\.clang-tidy|\.clangd|vcpkg\.json|conanfile\.(txt|py)|\.env\.\w+|netlify\.toml|vercel\.json|firebase\.json|app\.json|pubspec\.yaml|pubspec\.lock|project\.clj|deps\.edn|mix\.exs|rebar\.config|stack\.yaml|cabal\.project|\.nvmrc|\.python-version|\.ruby-version|\.tool-versions|justfile|taskfile\.ya?ml|bazel|workspace|build\.bazel|\.bazelrc|sconstruct|premake5\.lua|xmake\.lua|description|namespace|project\.toml|manifest\.toml|julia_?project\.toml|cpanfile|dist\.ini|\.rspec|\.rubocop\.yml|\.luacheckrc|\.busted)$/i;
  const CONFIG_EXT = new Set(['.cmake', '.in', '.mk', '.gradle', '.sln', '.vcxproj', '.csproj', '.fsproj', '.vbproj', '.xcodeproj', '.pbxproj', '.plist', '.entitlements', '.xcconfig', '.props', '.targets', '.bzl', '.nix', '.dockerfile', '.tf', '.tfvars', '.hcl']);
  const HEADER_EXT = new Set(['.h', '.hpp', '.hh', '.hxx', '.h++', '.inl', '.ipp', '.tpp', '.cuh', '.pxd', '.pyi', '.d.ts']);
  const TEST_PATH = /(^|\/)(tests?|testing|spec|specs|__tests__|__test__|test_?suite|unittests?|integration_tests?|e2e|cypress|androidTest|testdata|fixtures)(\/|$)|(^|\/)(test_[^/]+|[^/]+_test|[^/]+_tests|[^/]+\.test|[^/]+\.spec|[^/]+_spec|[^/]+Tests?|[^/]+IT|conftest)\.[a-z0-9]+$|(^|\/)[^/]+\.(t|bats)$|(^|\/)t\/[^/]+\.pl$/i;

  /** Category of a repo path: code | header | test-code | data | doc | config | asset | other (+ flags). */
  A.classifyPath = function (path, size) {
    const base = U.basename(path);
    const lower = base.toLowerCase();
    const ext = lower.endsWith('.d.ts') ? '.d.ts' : U.extname(path);
    const r = { cat: 'other', ext, isTest: false, isHeader: false, vendored: false, ignored: false, generated: false };
    if (IGNORED_DIR.test(path)) { r.ignored = true; return r; }
    r.vendored = VENDOR_DIR.test(path);
    r.generated = BUILD_DIR.test(path) || /\.min\.(js|css|mjs)$/i.test(lower) || /[-.](bundle|chunk|min)\.[a-z]+$/i.test(lower) || /_pb2(_grpc)?\.py$|\.pb\.(go|cc|h)$|\.g\.dart$|\.designer\.cs$|\.generated\./i.test(lower);
    if (CONFIG_NAMES.test(lower) || CONFIG_EXT.has(ext) || /(^|\/)\.github\//.test(path) || /(^|\/)\.circleci\//.test(path)) r.cat = 'config';
    else if (P.isSourcePath(path)) r.cat = HEADER_EXT.has(ext) ? 'header' : 'code';
    else if (DOC_NAMES.test(lower) || DOC_EXT.has(ext)) r.cat = (ext === '.txt' && !DOC_NAMES.test(lower) && /(^|\/)(data|datasets?|input|inputs|resources|res|assets)\//i.test(path)) ? 'data' : 'doc';
    else if (DATA_EXT.has(ext)) r.cat = 'data';
    else if (ASSET_EXT.has(ext)) r.cat = 'asset';
    if (r.cat === 'header') r.isHeader = true;
    r.isTest = TEST_PATH.test(path);
    return r;
  };

  A.DEFAULTS = {
    maxFiles: 6000, // parse at most this many files
    maxFileSize: 1024 * 1024, // skip parsing bigger files
    parseVendored: false,
    parseGenerated: false,
  };

  /** Small project files the resolvers read (module paths, workspace packages, aliases). */
  const AUX_NAMES = /^(DESCRIPTION|NAMESPACE|Project\.toml|package\.json|(tsconfig|jsconfig)[\w.-]*\.json|deno\.jsonc?|go\.mod|go\.work|cargo\.toml|pubspec\.yaml|composer\.json|settings\.gradle(\.kts)?|[\w.-]+\.csproj)$/i;
  A.isAuxFile = (path) => AUX_NAMES.test(U.basename(path));

  /** Which files to download + parse. Returns {targets, skipped:[{path, reason}]} */
  A.selectParseTargets = function (entries, opt) {
    opt = Object.assign({}, A.DEFAULTS, opt);
    const targets = [], skipped = [], aux = [];
    for (const e of entries) {
      const c = A.classifyPath(e.path, e.size);
      if (c.ignored) continue;
      if (c.cat === 'config' && AUX_NAMES.test(U.basename(e.path)) && !c.vendored && !c.generated && (e.size == null || e.size < 256 * 1024)) { aux.push(e); continue; }
      if (c.cat !== 'code' && c.cat !== 'header' && !(c.cat === 'config' && P.isSourcePath(e.path))) continue;
      if (c.vendored && !opt.parseVendored) { skipped.push({ path: e.path, reason: 'vendored / third-party folder' }); continue; }
      if (c.generated && !opt.parseGenerated) { skipped.push({ path: e.path, reason: 'generated / build output / minified' }); continue; }
      if (e.size != null && e.size > opt.maxFileSize) { skipped.push({ path: e.path, reason: 'larger than ' + U.bytes(opt.maxFileSize) }); continue; }
      targets.push(e);
    }
    if (targets.length > opt.maxFiles) {
      // keep the most "central" files: non-tests first, shallow paths first, then smaller files
      targets.sort((a, b) => {
        const ta = TEST_PATH.test(a.path) ? 1 : 0, tb = TEST_PATH.test(b.path) ? 1 : 0;
        if (ta !== tb) return ta - tb;
        const da = a.path.split('/').length, db = b.path.split('/').length;
        if (da !== db) return da - db;
        return (a.size || 0) - (b.size || 0);
      });
      for (const e of targets.splice(opt.maxFiles)) skipped.push({ path: e.path, reason: 'file limit (' + opt.maxFiles + ') reached' });
    }
    // project files (package.json, tsconfig.json, go.mod ...): shallow ones first, bounded
    aux.sort((a, b) => a.path.split('/').length - b.path.split('/').length);
    for (const e of aux.slice(0, 400)) targets.push(e);
    return { targets, skipped };
  };

  // ---------------------------------------------------------------------------------------------
  // Edge accumulator
  // ---------------------------------------------------------------------------------------------
  class EdgeSet {
    constructor() { this.map = new Map(); }
    add(from, to, type, line, conf, via) {
      const key = from + '\u0001' + to;
      let e = this.map.get(key);
      if (!e) {
        e = { id: '', from, to, type: null, types: Object.create(null), n: 0, lines: [], conf: 0, via: null };
        this.map.set(key, e);
      }
      e.types[type] = (e.types[type] || 0) + 1;
      e.n++;
      if (line != null && e.lines.length < 32 && e.lines[e.lines.length - 1] !== line) e.lines.push(line);
      const c = conf == null ? 1 : conf;
      if (c > e.conf) e.conf = c;
      if (via) {
        if (!e.via) e.via = [];
        if (e.via.length < 12 && !e.via.some((v) => v.file === via.file && v.line === via.line)) e.via.push(via);
      }
      return e;
    }
    finalize(prefix) {
      const out = [];
      let i = 0;
      for (const e of this.map.values()) {
        // a 'call' that also has a precise match never stays 'inferred'
        if (e.types.inferred && (e.types.call || e.types.binding)) delete e.types.inferred;
        e.type = A.primaryType(e.types);
        e.id = prefix + (i++).toString(36);
        out.push(e);
      }
      return out;
    }
  }
  A.EdgeSet = EdgeSet;

  // ---------------------------------------------------------------------------------------------
  // Context shared by resolvers
  // ---------------------------------------------------------------------------------------------
  class Ctx {
    constructor(model, fms, contents) {
      this.model = model;
      this.fms = fms; // path -> FileModel
      this.contents = contents;
      this.symEdgeSet = new EdgeSet();
      this.fileEdgeSet = new EdgeSet();
      this.nodeOf = new Map(); // raw parser symbol -> symbol node
      this.handled = new Set(); // paths a family resolver took care of
      this._suffix = null;
      this._base = null;
    }

    // ----- symbol / file edges -----
    /** Symbol-level relation (also rolls up into a file-level edge). */
    edge(fromNode, toNode, type, line, conf, via) {
      if (!fromNode || !toNode) return null;
      if (fromNode === toNode && type !== 'call' && type !== 'inferred') return null;
      const e = this.symEdgeSet.add(fromNode.id, toNode.id, type, line, conf, via);
      if (fromNode.file !== toNode.file) this.fileEdgeSet.add('f:' + fromNode.file, 'f:' + toNode.file, type, line, conf, via);
      return e;
    }
    fileEdge(fromPath, toPath, type, line, conf, via) {
      if (!fromPath || !toPath || fromPath === toPath) return null;
      if (!this.model.files.has(fromPath) || !this.model.files.has(toPath)) return null;
      return this.fileEdgeSet.add('f:' + fromPath, 'f:' + toPath, type, line, conf, via);
    }
    node(raw) { return raw ? this.nodeOf.get(raw) || null : null; }
    fileNode(path) { return this.model.files.get(path) || null; }

    /** Innermost symbol node of a file that contains a line (functions before classes). */
    containing(path, line) {
      const F = this.model.files.get(path);
      if (!F || !F.symbols) return null;
      let best = null, bestSpan = Infinity;
      for (const id of F.symbols) {
        const s = this.model.symbols.get(id);
        if (!s || s.kind === 'toplevel') continue;
        if (line >= s.line && line <= (s.endLine || s.line)) {
          const span = (s.endLine || s.line) - s.line + (A.TYPEISH.has(s.kind) ? 1e6 : 0);
          if (span < bestSpan) { bestSpan = span; best = s; }
        }
      }
      if (!best) {
        const top = F.symbols.map((id) => this.model.symbols.get(id)).find((s) => s && s.kind === 'toplevel');
        if (top) best = top;
      }
      return best;
    }

    // ----- libraries -----
    lib(eco, key, name, kind, parentId, extra) {
      const id = 'l:' + eco + ':' + key;
      let L = this.model.libs.get(id);
      if (!L) {
        L = { id, eco, key, name: name || key, kind: kind || 'third', parent: parentId || null, children: [], files: new Set(), syms: new Set(), members: new Map(), uses: 0, depth: 0 };
        if (extra) Object.assign(L, extra);
        this.model.libs.set(id, L);
        if (parentId) {
          const p = this.model.libs.get(parentId);
          if (p) { p.children.push(id); L.depth = p.depth + 1; }
        }
      }
      return L;
    }
    /** Record that a file (and optionally one of its symbols) uses a library. */
    useLib(path, node, L, member, line) {
      if (!L) return;
      const model = this.model;
      let fl = model.fileLib.get(path);
      if (!fl) model.fileLib.set(path, (fl = new Map()));
      let sl = null;
      if (node) { sl = model.symLib.get(node.id); if (!sl) model.symLib.set(node.id, (sl = new Map())); }
      for (let x = L; x; x = x.parent ? model.libs.get(x.parent) : null) {
        x.files.add(path);
        if (node) x.syms.add(node.id);
        if (member && (x.members.has(member) || x.members.size < 600)) x.members.set(member, (x.members.get(member) || 0) + 1);
        x.uses++;
        fl.set(x.id, (fl.get(x.id) || 0) + 1);
        if (sl) sl.set(x.id, (sl.get(x.id) || 0) + 1);
      }
    }

    // ----- path lookups -----
    /** All repo paths that end with `suffix` at a path-segment boundary. */
    bySuffix(suffix) {
      if (!this._suffix) {
        const idx = new Map();
        for (const p of this.model.files.keys()) {
          const parts = p.split('/');
          for (let i = parts.length - 1; i >= 0 && parts.length - i <= 8; i--) {
            const s = parts.slice(i).join('/');
            let arr = idx.get(s);
            if (!arr) idx.set(s, (arr = []));
            arr.push(p);
          }
        }
        this._suffix = idx;
      }
      return this._suffix.get(suffix) || [];
    }
    /** Pick the candidate path "closest" to fromPath (shares the most leading folders, then shortest). */
    closest(cands, fromPath) {
      if (!cands.length) return null;
      if (cands.length === 1) return cands[0];
      const fromDir = U.dirname(fromPath);
      let best = null, bs = -Infinity;
      for (const c of cands) {
        const score = U.commonPrefixLen(fromDir, U.dirname(c)) * 10 - c.split('/').length - (A.classifyPath(c).vendored ? 50 : 0);
        if (score > bs) { bs = score; best = c; }
      }
      return best;
    }
    /** Resolve a relative/absolute spec to a repo file, trying extensions and index files. */
    findFile(spec, fromPath, exts, indexNames) {
      const files = this.model.files;
      const tryBase = (base) => {
        if (base && files.has(base)) return base;
        if (base) for (const e of exts || []) if (files.has(base + e)) return base + e;
        const pre = base ? base + '/' : ''; // '' = the repo root (require('../../'))
        for (const ix of indexNames || []) for (const e of exts || []) if (files.has(pre + ix + e)) return pre + ix + e;
        return null;
      };
      if (/^\.\.?(\/|$)/.test(spec)) return tryBase(U.joinPath(U.dirname(fromPath), spec));
      if (spec.startsWith('/')) return tryBase(U.normPath(spec));
      return tryBase(U.normPath(spec));
    }
    /** File path mentioned in code (data files, configs) -> repo path, or null. */
    resolveFileRef(value, fromPath) {
      const v = U.normPath(value.replace(/^\.\//, ''));
      if (!v || v.startsWith('..') && v.split('/').every((x) => x === '..')) return null;
      const files = this.model.files;
      const rel = U.joinPath(U.dirname(fromPath), value);
      if (files.has(rel) && rel !== fromPath) return rel;
      if (files.has(v) && v !== fromPath) return v;
      const tail = v.replace(/^(\.\.\/)+/, '');
      const cands = this.bySuffix(tail).filter((p) => p !== fromPath);
      if (cands.length === 1) return cands[0];
      if (cands.length > 1 && cands.length <= 6) return this.closest(cands, fromPath);
      return null;
    }
  }
  A.Ctx = Ctx;

  // ---------------------------------------------------------------------------------------------
  // Model construction
  // ---------------------------------------------------------------------------------------------
  function newModel(repo) {
    return {
      repo,
      files: new Map(), // path -> file
      dirs: new Map(), // path -> dir ('' = root)
      symbols: new Map(), // id -> symbol
      libs: new Map(), // id -> library
      fileEdges: [],
      symEdges: [],
      fileLib: new Map(), // path -> Map(libId -> count)
      symLib: new Map(), // symId -> Map(libId -> count)
      langs: new Map(), // langId -> {id, name, color, files, lines}
      nativeModules: [], // {name, kind, file, symId, bindings:[{pyName, targets:[symId]}]}
      cycles: { files: [], syms: [] },
      skipped: [],
      warnings: [],
      stats: {},
      createdAt: Date.now(),
    };
  }

  function ensureDir(model, path) {
    if (model.dirs.has(path)) return model.dirs.get(path);
    const parent = path === '' ? null : ensureDir(model, U.dirname(path));
    const d = { id: 'd:' + path, path, name: path === '' ? (model.repo && model.repo.name) || '/' : U.basename(path), parent: parent ? parent.path : null, dirs: [], files: [], depth: parent ? parent.depth + 1 : 0, lines: 0, nFiles: 0 };
    model.dirs.set(path, d);
    if (parent) parent.dirs.push(path);
    return d;
  }

  function addFile(model, e) {
    const c = A.classifyPath(e.path, e.size);
    if (c.ignored) return null;
    const dir = ensureDir(model, U.dirname(e.path));
    const f = {
      id: 'f:' + e.path,
      path: e.path,
      name: U.basename(e.path),
      dir: dir.path,
      ext: c.ext,
      cat: c.cat,
      isTest: c.isTest,
      isHeader: c.isHeader,
      vendored: c.vendored,
      generated: c.generated,
      size: e.size || 0,
      sha: e.sha || null,
      lang: null,
      langName: null,
      lines: 0,
      parsed: false,
      parseError: null,
      skipReason: null,
      symbols: [],
      imports: [], // [{spec, line, path?, lib?}]
      fanIn: 0,
      fanOut: 0,
    };
    model.files.set(e.path, f);
    dir.files.push(e.path);
    return f;
  }

  /** Create symbol nodes from parser symbols (after resolvers' prepare step merged decls/defs). */
  function createSymbols(ctx) {
    const model = ctx.model;
    for (const [path, fm] of ctx.fms) {
      const F = model.files.get(path);
      if (!F) continue;
      const used = new Set();
      for (const s of fm.symbols) {
        if (s.mergedInto) continue;
        const isTop = s.name === '<module>' && s.kind === 'module';
        const kind = isTop ? 'toplevel' : s.kind;
        let id = 's:' + path + '#' + (isTop ? '<top>' : s.qname);
        if (used.has(id)) id += '@' + s.line;
        used.add(id);
        const node = {
          id,
          file: path,
          name: isTop ? F.name : s.name,
          qname: isTop ? F.name + ' (top level)' : s.qname,
          kind,
          line: s.line || 1,
          endLine: Math.max(s.endLine || s.line || 1, s.line || 1),
          isDecl: !!s.isDecl,
          params: s.params || [],
          minArgs: s.minArgs || 0,
          maxArgs: s.maxArgs == null ? 0 : s.maxArgs,
          signature: s.signature || '',
          doc: s.doc || '',
          parent: null,
          ns: Array.isArray(s.ns) ? s.ns.join('::') : (s.ns || ''),
          isTest: !!s.isTest || kind === 'test' || (F.isTest && (kind === 'toplevel' || /^test/i.test(s.name))),
          isStatic: !!s.isStatic,
          isAsync: !!s.isAsync,
          exported: !!s.exported,
          escapes: s.escapes ? true : undefined, // attached to an object that leaves the function (obj.fn = ..., { fn() {} })
          decorators: s.decorators && s.decorators.length ? s.decorators : null,
          bases: s.bases && s.bases.length ? s.bases : null,
          fields: s.fields && s.fields.length ? s.fields : null,
          decls: s.decls || null,
          macro: s.macro || null,
          lang: F.lang,
          fanIn: 0,
          fanOut: 0,
          unresolved: null,
          raw: s,
        };
        model.symbols.set(id, node);
        ctx.nodeOf.set(s, node);
        F.symbols.push(id);
      }
      for (const s of fm.symbols) {
        const n = ctx.nodeOf.get(s);
        if (!n) continue;
        const p = s.parent && ctx.nodeOf.get(s.parent.mergedInto || s.parent);
        if (p) n.parent = p.id;
      }
    }
  }

  function noteUnresolved(node, call) {
    if (!node) return;
    if (!node.unresolved) node.unresolved = [];
    if (node.unresolved.length < 60) {
      const label = (call.chain && call.chain.length ? call.chain.join(call.sep || '.') + (call.sep || '.') : '') + call.name;
      if (!node.unresolved.includes(label)) node.unresolved.push(label);
    }
  }
  A.noteUnresolved = noteUnresolved;

  // ---------------------------------------------------------------------------------------------
  // Generic resolver (any language without a dedicated one): imports by path, calls by name
  // ---------------------------------------------------------------------------------------------
  const GENERIC_EXTS = {
    javascript: ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.vue', '.svelte', '.json'],
    ruby: ['.rb'], php: ['.php'], lua: ['.lua'], r: ['.R', '.r'], julia: ['.jl'], shell: ['.sh', '.bash', '.zsh'],
  };
  function genericResolve(ctx, paths) {
    const model = ctx.model;
    const byName = new Map();
    for (const path of paths) {
      const F = model.files.get(path);
      for (const id of F.symbols) {
        const s = model.symbols.get(id);
        if (!s || s.kind === 'toplevel') continue;
        let arr = byName.get(s.name);
        if (!arr) byName.set(s.name, (arr = []));
        arr.push(s);
      }
    }
    for (const path of paths) {
      const fm = ctx.fms.get(path);
      const F = model.files.get(path);
      const exts = GENERIC_EXTS[F.lang] || [U.extname(path)];
      const imported = new Set();
      for (const imp of fm.imports) {
        const spec = imp.spec || '';
        const target = ctx.findFile(spec, path, exts, ['index', 'init', '__init__', 'main', 'mod']) || (spec.includes('/') || spec.includes('.') ? ctx.closest(ctx.bySuffix(spec.replace(/^\.\//, '')), path) : null);
        if (target) { ctx.fileEdge(path, target, 'import', imp.line); imported.add(target); F.imports.push({ spec, line: imp.line, path: target }); }
        else if (spec) {
          const key = spec.replace(/^@?([^/]+(\/[^/]+)?).*$/, (m, a) => (spec[0] === '@' ? '@' + a : a.split('/')[0]));
          const L = ctx.lib(F.lang || 'other', key, key, 'third');
          ctx.useLib(path, null, L, null, imp.line);
          F.imports.push({ spec, line: imp.line, lib: L.id });
        }
      }
      for (const raw of fm.symbols) {
        const node = ctx.node(raw);
        if (!node) continue;
        for (const c of raw.calls) {
          const cands = byName.get(c.name);
          if (!cands || !cands.length) { noteUnresolved(node, c); continue; }
          const same = cands.filter((s) => s.file === path);
          const imp = cands.filter((s) => imported.has(s.file));
          let tgt = null, type = 'call', conf = 1;
          if (same.length) tgt = same[0];
          else if (imp.length) tgt = imp[0];
          else if (cands.length === 1) { tgt = cands[0]; type = 'inferred'; conf = 0.5; }
          if (tgt) ctx.edge(node, tgt, A.TYPEISH.has(tgt.kind) && /^[A-Z]/.test(c.name) ? 'instantiate' : type, c.line, conf);
          else noteUnresolved(node, c);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Metrics: degrees, cycles (Tarjan SCC), entry points, unused symbols
  // ---------------------------------------------------------------------------------------------
  function tarjan(nodes, adj) {
    // iterative Tarjan; returns SCCs with more than one node
    let index = 0;
    const idx = new Map(), low = new Map(), onStack = new Set(), stack = [], out = [];
    for (const v of nodes) {
      if (idx.has(v)) continue;
      const work = [[v, 0]];
      idx.set(v, index); low.set(v, index); index++; stack.push(v); onStack.add(v);
      while (work.length) {
        const top = work[work.length - 1];
        const [u, i] = top;
        const nbrs = adj.get(u) || [];
        if (i < nbrs.length) {
          top[1]++;
          const w = nbrs[i];
          if (!idx.has(w)) {
            idx.set(w, index); low.set(w, index); index++; stack.push(w); onStack.add(w);
            work.push([w, 0]);
          } else if (onStack.has(w)) low.set(u, Math.min(low.get(u), idx.get(w)));
        } else {
          work.pop();
          if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p), low.get(u))); }
          if (low.get(u) === idx.get(u)) {
            const comp = [];
            let w;
            do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== u);
            if (comp.length > 1) out.push(comp);
          }
        }
      }
    }
    return out;
  }
  A.tarjan = tarjan;

  const MAGIC_OK = /^(main|__init__|__new__|__call__|__enter__|__exit__|__repr__|__str__|__eq__|__hash__|__len__|__iter__|__next__|__getitem__|__setitem__|__contains__|__add__|__sub__|__mul__|__rmul__|__truediv__|__lt__|__le__|__gt__|__ge__|__ne__|__bool__|__del__|__getattr__|__setattr__|__post_init__|setUp|tearDown|setUpClass|tearDownClass|setup|teardown|operator.*|WinMain|wmain|DllMain|init|module_init|render|constructor|ngOnInit|componentDidMount|run|handler|handle|lambda_handler)$/;

  function computeMetrics(model) {
    const inS = new Map(), outS = new Map();
    const adj = new Map();
    for (const e of model.symEdges) {
      if (e.from === e.to) { const s = model.symbols.get(e.from); if (s) s.recursive = true; continue; }
      outS.set(e.from, (outS.get(e.from) || 0) + 1);
      inS.set(e.to, (inS.get(e.to) || 0) + 1);
      if (e.type !== 'inherit') { let a = adj.get(e.from); if (!a) adj.set(e.from, (a = [])); a.push(e.to); }
    }
    for (const s of model.symbols.values()) { s.fanIn = inS.get(s.id) || 0; s.fanOut = outS.get(s.id) || 0; }
    const inF = new Map(), outF = new Map(), fadj = new Map();
    for (const e of model.fileEdges) {
      outF.set(e.from, (outF.get(e.from) || 0) + 1);
      inF.set(e.to, (inF.get(e.to) || 0) + 1);
      if (e.type !== 'reference' && e.type !== 'implements') { let a = fadj.get(e.from); if (!a) fadj.set(e.from, (a = [])); a.push(e.to); }
    }
    for (const f of model.files.values()) { f.fanIn = inF.get(f.id) || 0; f.fanOut = outF.get(f.id) || 0; }
    model.cycles.syms = tarjan([...model.symbols.keys()], adj).sort((a, b) => b.length - a.length);
    model.cycles.files = tarjan([...model.files.values()].map((f) => f.id), fadj).sort((a, b) => b.length - a.length);
    for (const comp of model.cycles.syms) for (const id of comp) { const s = model.symbols.get(id); if (s) s.inCycle = true; }
    for (const comp of model.cycles.files) for (const id of comp) { const f = model.files.get(id.slice(2)); if (f) f.inCycle = true; }

    // entry points / unused
    const bound = new Set();
    for (const nm of model.nativeModules) for (const b of nm.bindings) for (const t of b.targets) bound.add(t);
    for (const s of model.symbols.values()) {
      s.bound = bound.has(s.id) || undefined;
      const fnish = A.FUNCTIONISH.has(s.kind);
      if (!fnish) continue;
      if (s.kind === 'toplevel' || s.kind === 'module' || s.kind === 'test' || s.name === 'main' || s.name === 'Main' && s.isStatic || s.isTest) { if (s.fanIn === 0) s.entry = true; continue; } // C# static Main
      if (s.fanIn === 0 && !s.bound && !s.libDispatch && !s.hasImpls && !s.exported && !s.escapes && !s.decorators && !s.isDecl && !MAGIC_OK.test(s.name) && s.kind !== 'macro' && s.kind !== 'destructor' && s.kind !== 'constructor' && s.kind !== 'property' && s.kind !== 'component') {
        s.unused = true;
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Main entry
  // ---------------------------------------------------------------------------------------------
  /**
   * @param repo      {owner, name, ref, source, url}
   * @param entries   [{path, size, sha}] every file in the repo
   * @param contents  Map(path -> text) for the files to parse
   * @param opt       {onProgress({phase, done, total, path}), signal, skipped:[{path, reason}]}
   */
  A.analyze = async function (repo, entries, contents, opt) {
    opt = Object.assign({ onProgress: U.noop, signal: null, skipped: [] }, opt);
    const t0 = Date.now();
    const model = newModel(repo);
    const y = U.makeYielder(20);
    const checkAbort = () => { if (opt.signal && opt.signal.aborted) { const e = new Error('Cancelled'); e.name = 'AbortError'; throw e; } };
    ensureDir(model, '');
    for (const e of entries) addFile(model, e);
    for (const s of opt.skipped || []) { const f = model.files.get(s.path); if (f) f.skipReason = s.reason; }
    model.skipped = (opt.skipped || []).slice();

    // ---- parse ----
    const fms = new Map();
    const total = contents.size;
    let done = 0;
    for (const [path, text] of contents) {
      checkAbort();
      const F = model.files.get(path);
      if (!F || text == null) { done++; continue; }
      const lang = P.detect(path, text);
      F.lines = U.countLines(text);
      if (lang && lang.parse) {
        const fm = P.newFile(path, lang);
        fm.lines = F.lines;
        try {
          lang.parse(fm, text);
          F.parsed = true;
        } catch (err) {
          F.parseError = String((err && err.message) || err);
          model.warnings.push('Could not parse ' + path + ': ' + F.parseError);
        }
        F.lang = lang.resolveAs || lang.id;
        F.langName = lang.name;
        F.langColor = lang.color;
        if (fm.derivedSource != null) F.derivedSource = true;
        fms.set(path, fm);
        let L = model.langs.get(lang.id);
        if (!L) model.langs.set(lang.id, (L = { id: lang.id, name: lang.name, color: lang.color, files: 0, lines: 0 }));
        L.files++;
        L.lines += F.lines;
      }
      done++;
      if (done % 10 === 0 || done === total) opt.onProgress({ phase: 'parse', done, total, path });
      await y();
    }

    // ---- resolve ----
    opt.onProgress({ phase: 'resolve', done: 0, total: 1 });
    const ctx = new Ctx(model, fms, contents);
    for (const R of A.resolvers) if (R.prepare) { R.prepare(ctx); await y(); }
    createSymbols(ctx);
    for (const R of A.resolvers) if (R.index) { R.index(ctx); await y(); }
    for (const R of A.resolvers) if (R.resolve) { checkAbort(); await R.resolve(ctx, y); }
    const rest = [...fms.keys()].filter((p) => !ctx.handled.has(p));
    if (rest.length) genericResolve(ctx, rest);

    // data-file references mentioned in code
    for (const [path, fm] of fms) {
      for (const r of fm.fileRefs || []) {
        const target = ctx.resolveFileRef(r.value, path);
        if (!target || target === path) continue;
        const tf = model.files.get(target);
        const type = tf && (tf.cat === 'code' || tf.cat === 'header') && ctx.fms.has(target) ? 'reference' : 'reference';
        const node = ctx.containing(path, r.line);
        ctx.fileEdge(path, target, type, r.line, 1, null);
        if (node) {
          if (!node.fileRefs) node.fileRefs = [];
          if (!node.fileRefs.includes(target)) node.fileRefs.push(target);
        }
      }
    }
    await y();

    model.symEdges = ctx.symEdgeSet.finalize('se');
    model.fileEdges = ctx.fileEdgeSet.finalize('fe');
    opt.onProgress({ phase: 'metrics', done: 0, total: 1 });
    computeMetrics(model);

    // folder stats
    for (const f of model.files.values()) {
      for (let d = model.dirs.get(f.dir); d; d = d.parent != null ? model.dirs.get(d.parent) : null) { d.lines += f.lines; d.nFiles++; }
    }
    // drop parser internals we no longer need
    for (const s of model.symbols.values()) {
      if (s.raw && s.raw.locals && s.raw.locals.size && !s.locals) s.localCount = s.raw.locals.size;
      s.raw = undefined;
    }
    model.contents = contents;
    const syms = [...model.symbols.values()];
    model.stats = {
      files: model.files.size,
      parsedFiles: fms.size,
      codeFiles: [...model.files.values()].filter((f) => f.cat === 'code' || f.cat === 'header').length,
      lines: [...model.files.values()].reduce((a, f) => a + (f.parsed ? f.lines : 0), 0),
      symbols: syms.length,
      functions: syms.filter((s) => A.FUNCTIONISH.has(s.kind) && s.kind !== 'toplevel').length,
      types: syms.filter((s) => A.TYPEISH.has(s.kind)).length,
      tests: syms.filter((s) => s.isTest).length,
      symEdges: model.symEdges.length,
      fileEdges: model.fileEdges.length,
      libs: [...model.libs.values()].filter((l) => !l.parent).length,
      unresolvedCalls: syms.reduce((a, s) => a + (s.unresolved ? s.unresolved.length : 0), 0),
      ms: Date.now() - t0,
    };
    opt.onProgress({ phase: 'done', done: 1, total: 1 });
    return model;
  };

  // helpers for resolvers
  A.addLangResolver = function (R) { A.resolvers.push(R); return R; };
})(typeof window !== 'undefined' ? window : globalThis);
