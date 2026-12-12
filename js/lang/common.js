/* GitFiler - language registry + helpers shared by all parsers.
 *
 * Every parser turns one source file into a FileModel:
 *   { path, lang, lines, imports[], symbols[], usingNs[], nsAliases{}, exports[], reexports[],
 *     bindings[], nativeModules[], fileRefs[], pkg, ... }
 * Symbols (functions, methods, classes, tests, top-level code) carry raw calls/refs that the
 * analyzer resolves into a call graph afterwards. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;

  const LANGS = [];
  const BY_EXT = new Map();
  const BY_NAME = new Map();

  const P = GF.parse = {
    LANGS,
    register(def) {
      LANGS.push(def);
      for (const e of def.exts || []) BY_EXT.set(e, def);
      for (const f of def.filenames || []) BY_NAME.set(f.toLowerCase(), def);
      return def;
    },
    byId(id) { return LANGS.find((l) => l.id === id) || null; },
    /** Pick a language for a path (content is optional, used to tell MATLAB from Objective-C .m files). */
    detect(path, content) {
      const base = U.basename(path).toLowerCase();
      if (BY_NAME.has(base)) return BY_NAME.get(base);
      const ext = U.extname(path);
      if (ext === '.m' && content != null) {
        if (/^\s*(#import|#include|@interface|@implementation|@protocol)\b/m.test(content)) return P.byId('objc') || BY_EXT.get('.c');
        return P.byId('matlab');
      }
      if (ext === '.h' && content != null && /\b(class|namespace|template\s*<|public:|private:|std::)\b/.test(content)) return P.byId('cpp');
      return BY_EXT.get(ext) || null;
    },
    isSourcePath(path) {
      const base = U.basename(path).toLowerCase();
      return BY_NAME.has(base) || BY_EXT.has(U.extname(path));
    },
  };

  /** New, empty FileModel. */
  P.newFile = function (path, lang) {
    return {
      path,
      lang: lang.id,
      langName: lang.name,
      lines: 0,
      imports: [],
      symbols: [],
      usingNs: [],
      nsAliases: Object.create(null),
      typeAliases: Object.create(null),
      exports: [],
      reexports: [],
      bindings: [],
      nativeModules: [],
      fileRefs: [],
      pkg: null,
      moduleSym: null,
      warnings: [],
    };
  };

  /** Create a symbol and add it to the file. */
  P.newSym = function (fm, props) {
    const s = Object.assign({
      name: '',
      qname: '',
      kind: 'function',
      line: 0,
      endLine: 0,
      isDecl: false,
      params: [],
      minArgs: 0,
      maxArgs: 0,
      signature: '',
      doc: '',
      parent: null,
      cls: null,
      ns: [],
      ownerPath: [],
      bases: [],
      decorators: [],
      calls: [],
      refs: [],
      idents: new Set(),
      nsRoots: new Map(),
      locals: new Map(),
      fields: [],
      exported: false,
      isAsync: false,
      isStatic: false,
      file: fm.path,
    }, props);
    if (!s.qname) s.qname = s.name;
    fm.symbols.push(s);
    return s;
  };

  /** Pseudo-symbol that owns calls made at the top level of a file (scripts, module init code). */
  P.moduleSym = function (fm, line) {
    if (!fm.moduleSym) {
      fm.moduleSym = P.newSym(fm, { name: '<module>', qname: '<module>', kind: 'module', line: line || 1, endLine: fm.lines || line || 1 });
    }
    return fm.moduleSym;
  };

  /** Add an identifier to a symbol's ident set (bounded). */
  P.ident = function (sym, name) {
    if (sym && sym.idents.size < 4000) sym.idents.add(name);
  };
  P.nsRoot = function (sym, name, member) {
    if (!sym) return;
    sym.nsRoots.set(name, (sym.nsRoots.get(name) || 0) + 1);
    if (member) {
      if (!sym.nsMembers) sym.nsMembers = new Map();
      const k = name + '::' + member;
      if (sym.nsMembers.size < 500) sym.nsMembers.set(k, (sym.nsMembers.get(k) || 0) + 1);
    }
  };

  /** Count top-level arguments between an open paren at i and its match. */
  P.argCount = function (toks, M, i) {
    const close = M[i];
    if (close < 0 || close === i + 1) return 0;
    let n = 1;
    for (let k = i + 1; k < close; k++) {
      const t = toks[k];
      if (t.t === 'op') {
        if (t.v === '(' || t.v === '[' || t.v === '{') { const j = M[k]; if (j > k) { k = j; continue; } }
        else if (t.v === ',') n++;
      }
    }
    return n;
  };

  /** Find the index of the matching '<' for a '>' at j (scanning backwards). Returns -1 if it doesn't look like template args. */
  P.angleBack = function (toks, j, lo) {
    let depth = 0;
    for (let k = j; k >= lo && j - k < 64; k--) {
      const t = toks[k];
      if (t.t === 'op') {
        if (t.v === '>') depth++;
        else if (t.v === '<') { depth--; if (depth === 0) return k; }
        else if (t.v === '>=' || t.v === '<=' || t.v === ';' || t.v === '{' || t.v === '}' || t.v === '&&' || t.v === '||' || t.v === '=' || t.v === '==' || t.v === '!=' || t.v === '?' || t.v === '+' || t.v === '-' || t.v === '/' || t.v === '%' || t.v === '!') return -1;
        else if (t.v === ')' ) { // allow e.g. decltype(x) inside template args - skip back over a balanced group
          let d = 0, x = k;
          for (; x >= lo; x--) { const v = toks[x].v; if (v === ')') d++; else if (v === '(') { d--; if (d === 0) break; } }
          k = x;
        }
      } else if (t.t === 'str') return -1;
    }
    return -1;
  };

  /** Forward: given '<' at j, index of matching '>' (or -1). */
  P.angleFwd = function (toks, j, hi) {
    let depth = 0;
    for (let k = j; k < hi && k - j < 200; k++) {
      const t = toks[k];
      if (t.t !== 'op') continue;
      if (t.v === '<') depth++;
      else if (t.v === '>') { depth--; if (depth === 0) return k; }
      else if (t.v === '>>') { depth -= 2; if (depth <= 0) return k; }
      else if (t.v === ';' || t.v === '{' || t.v === '}') return -1;
    }
    return -1;
  };

  /** Source text for tokens [a, b] inclusive, whitespace-normalized and capped. */
  P.text = function (src, toks, a, b, max) {
    if (a > b || !toks[a] || !toks[b]) return '';
    const s = src.slice(toks[a].s, toks[b].e).replace(/\s+/g, ' ').trim();
    return max && s.length > max ? s.slice(0, max - 1) + '…' : s;
  };

  /** Split tokens (a..b exclusive) at top-level commas, honoring (), [], {} and <> nesting. */
  P.splitTop = function (toks, M, a, b, angles) {
    const out = [];
    let start = a, ang = 0;
    for (let k = a; k < b; k++) {
      const t = toks[k];
      if (t.t !== 'op') continue;
      if (t.v === '(' || t.v === '[' || t.v === '{') { const j = M[k]; if (j > k && j < b) { k = j; continue; } }
      if (angles) {
        if (t.v === '<' && k > a && toks[k - 1].t === 'id') { ang++; continue; }
        if (t.v === '>' && ang > 0) { ang--; continue; }
        if (t.v === '>>' && ang > 0) { ang = Math.max(0, ang - 2); continue; }
      }
      if (t.v === ',' && ang === 0) { out.push([start, k]); start = k + 1; }
    }
    if (start < b) out.push([start, b]);
    return out;
  };

  /** Docstring/comment above a line. */
  P.doc = function (src, comments, line) {
    const d = GF.tok.docAbove(src, comments, line, 1);
    return d.length > 1200 ? d.slice(0, 1200) + '…' : d;
  };

  /** Python-ish string literal paths that look like repo files. */
  P.maybeFileRef = function (fm, value, line) {
    if (!value || value.length > 200 || value.length < 3) return;
    if (/[\s<>|*?"]/.test(value) || /^https?:/i.test(value)) return;
    if (!/\.[A-Za-z0-9]{1,6}$/.test(value)) return;
    if (!/^[\w.\-/\\@]+$/.test(value)) return;
    fm.fileRefs.push({ value: value.replace(/\\/g, '/'), line });
  };

  // Common "not a call" words across C-like languages.
  P.CLIKE_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'typeof', 'instanceof', 'new', 'delete', 'throw', 'do', 'else', 'case', 'default', 'try', 'finally', 'function', 'class', 'struct', 'enum', 'interface', 'await', 'yield', 'void', 'in', 'of', 'with', 'as', 'is', 'super', 'this', 'import', 'export', 'from', 'package', 'using', 'namespace', 'static', 'const', 'let', 'var', 'val', 'fun', 'fn', 'func', 'def', 'lock', 'using', 'fixed', 'checked', 'unchecked', 'foreach', 'when', 'match', 'loop', 'elif', 'and', 'or', 'not', 'assert', 'synchronized', 'nameof', 'default', 'guard', 'repeat', 'defer', 'go', 'select', 'unsafe', 'where', 'typeof', 'get', 'set']);
})(typeof window !== 'undefined' ? window : globalThis);
