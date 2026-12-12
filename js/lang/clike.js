/* GitFiler - one parser for the brace languages without a dedicated one:
 *   Java, Kotlin, Scala, Groovy, C#, Go, Rust, Swift, Dart, PHP.
 * A single token scanner, configured per language, finds:
 *   - the package / namespace and every import (`import a.b.C`, `using X;`, `use a::b::{c, d}`, Go import
 *     blocks, Dart `import 'package:..'`, PHP `use A\B` / `require 'x.php'`, Rust `mod x;`);
 *   - types (classes, interfaces, records, structs, enums, traits, objects, protocols) with their bases, and
 *     the blocks that add methods to a type elsewhere (Rust `impl`, Swift / Dart / Kotlin extensions);
 *   - functions and methods: keyword-led (fun / def / func / fn / function / init) or C-style
 *     (`public int foo(int x) {`), including expression bodies (`= expr`, `=> expr`), constructors,
 *     C# properties and Dart getters;
 *   - tests: annotations (@Test, [Fact], #[test]), naming rules (Go TestXxx, XCTest testXxx, PHPUnit
 *     testXxx) and `test('..', () {..})` style blocks;
 *   - calls with their receiver chains (`a.b.c()`, `Foo::bar()`, `$this->x()`), constructions (`new Foo`,
 *     Go / Rust composite literals), method references (`Foo::bar`, `::bar`) and callbacks passed by name;
 *   - typed locals, parameters and fields, so the resolver can follow `x.method()` to the right type. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const P = GF.parse;

  // ---------------------------------------------------------------------------------------------
  // Per-language configuration
  // ---------------------------------------------------------------------------------------------
  const JVM_TEST_ANN = /^(Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate|Property|Theory|Example)$/;
  const CFG = {
    java: {
      tok: 'java', cstyle: true, newKw: true, ann: true, seps: ['.'], qsep: '.',
      types: { class: 'class', interface: 'interface', enum: 'enum', record: 'class' },
      pkgKw: 'package', impKw: ['import'], testAnn: JVM_TEST_ANN, exprBody: [],
      publicByDefault: false, ctorSameName: true,
    },
    groovy: {
      tok: 'groovy', cstyle: true, trailing: true, fnKw: ['def'], newKw: true, ann: true, seps: ['.', '?.'], qsep: '.', nl: true,
      types: { class: 'class', interface: 'interface', enum: 'enum', trait: 'trait' },
      pkgKw: 'package', impKw: ['import'], testAnn: JVM_TEST_ANN, exprBody: [], publicByDefault: true, ctorSameName: true,
    },
    kotlin: {
      tok: 'kotlin', trailing: true, fnKw: ['fun', 'constructor'], ann: true, seps: ['.', '?.'], qsep: '.', nl: true, nameColon: true,
      types: { class: 'class', interface: 'interface', object: 'class', enum: 'enum' },
      pkgKw: 'package', impKw: ['import'], testAnn: JVM_TEST_ANN, exprBody: ['='], publicByDefault: true,
      varKw: ['val', 'var'], testCalls: ['test', 'should', 'it', 'scenario'],
    },
    scala: {
      tok: 'scala', methodValues: true, trailing: true, fnKw: ['def'], newKw: true, ann: true, seps: ['.'], qsep: '.', nl: true, nameColon: true,
      types: { class: 'class', trait: 'trait', object: 'class', enum: 'enum' },
      pkgKw: 'package', impKw: ['import'], testAnn: JVM_TEST_ANN, exprBody: ['='], publicByDefault: true,
      varKw: ['val', 'var', 'lazy'], testCalls: ['test', 'it', 'ignore', 'property'],
    },
    csharp: {
      tok: 'csharp', methodValues: true, cstyle: true, newKw: true, attrs: true, seps: ['.', '?.'], qsep: '.',
      types: { class: 'class', interface: 'interface', enum: 'enum', struct: 'struct', record: 'class' },
      nsKw: 'namespace', impKw: ['using'], testAttr: /^(Fact|Theory|Test|TestMethod|TestCase|TestCaseSource|DataTestMethod)$/,
      exprBody: ['=>'], publicByDefault: false, ctorSameName: true, props: true,
    },
    go: {
      tok: 'go', go: true, methodValues: true, fnKw: ['func'], seps: ['.'], qsep: '.', nl: true, goRecv: true,
      types: {}, pkgKw: 'package', impKw: ['import'], exprBody: [], publicCase: true,
    },
    rust: {
      tok: 'rust', rust: true, fnKw: ['fn'], seps: ['.', '::', '?.'], qsep: '::', rustAttrs: true, nameColon: true,
      types: { struct: 'struct', enum: 'enum', trait: 'trait', union: 'struct' },
      impKw: ['use'], exprBody: [], pubKw: true, varKw: ['let'], macros: true,
      testAttr: /^(test|tokio::test|async_std::test|rstest|test_case|quickcheck|proptest|wasm_bindgen_test|bench)$/,
    },
    swift: {
      tok: 'swift', methodValues: true, trailing: true, fnKw: ['func', 'init', 'deinit', 'subscript'], ann: true, seps: ['.', '?.'], qsep: '.', nl: true, nameColon: true,
      types: { class: 'class', struct: 'struct', enum: 'enum', protocol: 'interface', actor: 'class' },
      impKw: ['import'], exprBody: [], publicByDefault: true, varKw: ['let', 'var'], testAnn: /^Test$/,
    },
    dart: {
      tok: 'dart', methodValues: true, cstyle: true, newKw: true, ann: true, seps: ['.', '?.'], qsep: '.',
      types: { class: 'class', mixin: 'trait', enum: 'enum' },
      impKw: ['import', 'export', 'part'], exprBody: ['=>'], ctorSameName: true, privUnderscore: true,
      testCalls: ['test', 'testWidgets', 'blocTest', 'testGoldens'],
    },
    php: {
      tok: 'php', fnKw: ['function'], newKw: true, seps: ['->', '?->', '::'], qsep: '::',
      types: { class: 'class', interface: 'interface', trait: 'trait', enum: 'enum' },
      nsKw: 'namespace', impKw: ['use', 'require', 'require_once', 'include', 'include_once'], exprBody: [],
      publicByDefault: true, php: true, testAttr: /^Test$/,
    },
  };

  // words that may sit right before '(' but never name a function (only when there is no receiver)
  // NOT_CALL words that are ordinary identifiers in most languages, and the languages where they are reserved
  const SOFT_KW = new Set(['in', 'is', 'as', 'out', 'ref', 'params', 'object', 'lock', 'fixed', 'checked', 'unchecked', 'when', 'where',
    'guard', 'repeat', 'defer', 'unsafe', 'and', 'or', 'not', 'empty', 'array', 'list', 'echo', 'print', 'die', 'exit', 'eval', 'clone',
    'declare', 'match', 'loop', 'select', 'range', 'map', 'get', 'set', 'init', 'operator', 'implicit', 'explicit', 'it', 'parent', 'base',
    'mod', 'crate', 'extern', 'dyn', 'pub', 'go', 'chan', 'using', 'stackalloc', 'nameof', 'assert', 'default', 'yield', 'await']);
  const HARD_KW = {
    csharp: ['in', 'is', 'as', 'out', 'ref', 'params', 'object', 'lock', 'fixed', 'checked', 'unchecked', 'when', 'where', 'unsafe', 'using', 'stackalloc', 'nameof', 'default', 'yield', 'await', 'operator', 'implicit', 'explicit', 'base'],
    kotlin: ['in', 'is', 'as', 'object', 'when'], scala: ['match', 'yield', 'implicit', 'object'], swift: ['in', 'is', 'as', 'guard', 'repeat', 'defer', 'operator', 'init'],
    rust: ['in', 'as', 'match', 'loop', 'unsafe', 'mod', 'crate', 'extern', 'dyn', 'pub', 'ref', 'where', 'await'], go: ['go', 'chan', 'select', 'range', 'map', 'default'],
    php: ['as', 'and', 'or', 'not', 'empty', 'array', 'list', 'echo', 'print', 'die', 'exit', 'eval', 'clone', 'declare', 'match', 'default', 'yield', 'parent'],
    dart: ['in', 'is', 'as', 'default', 'yield', 'await', 'operator'], java: ['assert', 'default'], groovy: ['in', 'as', 'assert', 'default'],
  };
  const NOT_CALL = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'throw', 'new', 'do', 'else', 'case', 'try', 'finally',
    'typeof', 'sizeof', 'instanceof', 'await', 'yield', 'in', 'is', 'as', 'synchronized', 'lock', 'using', 'fixed', 'checked',
    'unchecked', 'foreach', 'nameof', 'default', 'when', 'guard', 'repeat', 'defer', 'unsafe', 'assert', 'elseif', 'elif', 'and', 'or',
    'not', 'isset', 'unset', 'empty', 'array', 'list', 'echo', 'print', 'die', 'exit', 'eval', 'require', 'require_once', 'include',
    'include_once', 'clone', 'declare', 'function', 'fn', 'func', 'fun', 'def', 'where', 'stackalloc', 'catch', 'match', 'loop',
    'static', 'final', 'const', 'let', 'var', 'val', 'operator', 'get', 'set', 'init', 'out', 'ref', 'params', 'implicit', 'explicit',
    'typealias', 'import', 'package', 'interface', 'class', 'struct', 'enum', 'object', 'trait', 'impl', 'mod', 'self', 'Self', 'it',
    'super', 'this', 'base', 'parent', 'go', 'select', 'range', 'chan', 'map', 'func', 'pub', 'crate', 'extern', 'dyn']);
  // words after which `name(` is still an expression (a call), not a declaration of `name`
  const EXPR_KW = new Set(['return', 'throw', 'else', 'case', 'do', 'new', 'await', 'yield', 'in', 'is', 'as', 'not', 'and', 'or',
    'typeof', 'go', 'defer', 'echo', 'print', 'when', 'if', 'while', 'match', 'then', 'try', 'out', 'ref', 'var', 'val', 'let', 'const',
    'final', 'static', 'unsafe', 'move', 'async', 'lazy', 'override', 'public', 'private', 'protected', 'internal']);
  // reserved words that can never be the name of a declared function
  const DECL_STOP = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'throw', 'new', 'do', 'else', 'case', 'try', 'finally',
    'typeof', 'sizeof', 'instanceof', 'await', 'yield', 'synchronized', 'lock', 'using', 'fixed', 'checked', 'unchecked', 'foreach',
    'nameof', 'when', 'assert', 'super', 'this', 'base', 'default', 'function', 'class', 'struct', 'interface', 'enum', 'stackalloc',
    'sizeof', 'is', 'as', 'in', 'out', 'ref', 'params', 'where', 'goto', 'not', 'and', 'or', 'with', 'switch', 'rethrow', 'late']);
  // words that turn a statement into an expression / control statement (so `x name(` is no declaration)
  const STMT_KW = new Set(['return', 'throw', 'new', 'else', 'case', 'await', 'yield', 'if', 'while', 'for', 'do', 'try', 'goto',
    'assert', 'echo', 'print', 'go', 'defer', 'in', 'is', 'as', 'typeof', 'sizeof', 'not', 'and', 'or', 'when', 'switch', 'catch',
    'using', 'lock', 'foreach', 'rethrow', 'with']);
  // `word {` that is no trailing-closure call, and words that make the whole line a control statement
  const TRAIL_STOP = new Set(['else', 'try', 'finally', 'do', 'repeat', 'defer', 'init', 'deinit', 'get', 'set', 'willSet', 'didSet',
    'catch', 'loop', 'unsafe', 'async', 'move', 'in', 'where', 'then', 'match', 'when', 'object', 'companion', 'static', 'return',
    'yield', 'class', 'struct', 'enum', 'interface', 'trait', 'extension', 'protocol', 'actor', 'impl', 'mod', 'some', 'any',
    'throws', 'rethrows', 'inout', 'synchronized', 'lazy', 'new', 'with', 'extends', 'implements', 'derives']);
  const TRAIL_CTL = new Set(['if', 'while', 'for', 'switch', 'guard', 'catch', 'when', 'match', 'else', 'repeat', 'case', 'class',
    'struct', 'enum', 'protocol', 'extension', 'object', 'interface', 'trait', 'where']);
  // modifiers that may precede a declaration
  const MODS = new Set(['public', 'private', 'protected', 'internal', 'static', 'final', 'abstract', 'sealed', 'open', 'override',
    'virtual', 'readonly', 'const', 'async', 'suspend', 'inline', 'tailrec', 'operator', 'infix', 'external', 'synchronized', 'native',
    'default', 'strictfp', 'transient', 'volatile', 'partial', 'extern', 'unsafe', 'new', 'data', 'enum', 'inner', 'annotation',
    'value', 'lateinit', 'expect', 'actual', 'case', 'implicit', 'lazy', 'mutating', 'nonmutating', 'convenience', 'required',
    'dynamic', 'optional', 'fileprivate', 'open', 'indirect', 'nonisolated', 'isolated', 'factory', 'external', 'covariant', 'late',
    'pub', 'crate', 'mut', 'ref', 'non-sealed', 'companion', 'fun', 'record', 'required', 'file', 'scoped', 'unowned', 'weak']);
  // Rust macros of the standard library (never repo code)
  const STD_MACROS = new Set(['println', 'print', 'eprintln', 'eprint', 'format', 'format_args', 'vec', 'assert', 'assert_eq', 'assert_ne',
    'debug_assert', 'debug_assert_eq', 'debug_assert_ne', 'panic', 'write', 'writeln', 'todo', 'unimplemented', 'unreachable', 'matches',
    'dbg', 'include_str', 'include_bytes', 'include', 'env', 'option_env', 'concat', 'stringify', 'cfg', 'line', 'column', 'file',
    'module_path', 'compile_error', 'thread_local', 'macro_rules', 'trace', 'debug', 'info', 'warn', 'error', 'log', 'bail', 'anyhow',
    'ensure', 'json', 'lazy_static', 'select', 'join', 'try_join', 'pin', 'quote', 'parse_quote', 'format_ident', 'ready', 'addr_of', 'addr_of_mut']);
  const TEST_PATH = /(^|\/)(tests?|spec|specs|__tests__|androidTest|testFixtures|integrationTest|Tests|UnitTests|IntegrationTests)\/|(_test\.go|Test\.(java|kt|groovy|scala|cs)|Tests\.(java|kt|cs|swift)|Spec\.(scala|groovy|kt)|_test\.dart|Test\.php|_spec\.rb)$/;
  const PRIMS = new Set(['int', 'long', 'short', 'byte', 'char', 'boolean', 'bool', 'float', 'double', 'void', 'string', 'String', 'Int',
    'Long', 'Short', 'Byte', 'Char', 'Boolean', 'Bool', 'Float', 'Double', 'Unit', 'Any', 'AnyObject', 'Object', 'object', 'dynamic', 'var',
    'val', 'let', 'auto', 'num', 'Nothing', 'Never', 'usize', 'isize', 'u8', 'u16', 'u32', 'u64', 'u128', 'i8', 'i16', 'i32', 'i64', 'i128',
    'f32', 'f64', 'str', 'decimal', 'uint', 'ulong', 'ushort', 'sbyte', 'nint', 'nuint', 'rune', 'error', 'uintptr', 'complex64',
    'complex128', 'float32', 'float64', 'int8', 'int16', 'int32', 'int64', 'uint8', 'uint16', 'uint32', 'uint64', 'mixed', 'self',
    'Self', 'static', 'null', 'callable', 'iterable', 'Future', 'Stream', 'Optional', 'Option', 'Result', 'Box', 'Rc', 'Arc',
    'Task', 'Promise', 'Some', 'None', 'Ok', 'Err']);
  // (collections - List, Map, Vec, Dictionary, IList .. - are real types: `items.add(x)` is a use of the platform library)
  // words in front of a type that do not name it
  const TYPE_SKIP = new Set(['mut', 'dyn', 'impl', 'const', 'final', 'inout', 'some', 'any', 'out', 'in', 'ref', 'readonly', 'required',
    'override', 'this', 'params', 'scoped', 'volatile', 'transient', 'late', 'covariant', 'borrowing', 'consuming', 'owned', 'unowned', 'weak', 'lateinit']);
  // wrapper types whose first type argument is the interesting one (Option<Foo> -> Foo)
  const WRAPPERS = new Set(['Result', 'Option', 'Optional', 'Box', 'Rc', 'Arc', 'RefCell', 'Cell', 'Mutex', 'RwLock', 'Weak', 'Lazy', 'Future',
    'Task', 'ValueTask', 'Lazy', 'AtomicReference', 'Provider', 'Supplier', 'Ref', 'Pin', 'Cow', 'Nullable', 'Promise']);
  // calls that hand back an instance of their single type argument: sp.GetService<IMediator>(), Substitute.For<IRepo>(),
  // GetComponent<Rigidbody>(), Get.find<Controller>(), context.read<Cart>(), getIt<Api>(), mockk<Repo>()
  // Swift compile-time conditions: #if canImport(UIKit) / os(iOS) / swift(>=5.9), if #available(iOS 15, *)
  const SWIFT_COND = new Set(['canImport', 'os', 'arch', 'targetEnvironment', 'compiler', 'swift', 'available', 'unavailable', 'hasFeature', 'hasAttribute']);
  const GENERIC_GETTERS = /^(GetService|GetRequiredService|GetKeyedService|GetRequiredKeyedService|Resolve|ResolveOptional|ResolveNamed|GetInstance|GetExport|Get|Create|CreateInstance|Deserialize|DeserializeObject|ReadFromJsonAsync|GetFromJsonAsync|ReadAsAsync|GetValue|Instantiate|For|GetComponent|GetComponentInChildren|GetComponentInParent|AddComponent|FindObjectOfType|FindFirstObjectByType|FindAnyObjectByType|Load|As|ShouldBeOfType|ShouldBeAssignableTo|inject|get|getBean|getInstance|create|mock|mockk|spy|spyk|fromJson|readValue|lookup|instance|resolve|make|find|put|read|watch|getIt|locator|service)$/;
  // calls that hand back an instance of their class-literal argument: mock(Foo.class), getBean(Foo.class), retrofit.create(Api::class.java)
  const CLASS_ARG_GETTERS = /^(mock|spy|getBean|readValue|fromJson|getInstance|getSystemService|create|getService|lookup|inject|get|treeToValue|convertValue|unwrap|getObject|getComponent|getExtension|load|newInstance|cast|requireNonNull)$/;

  /** Rust lifetimes / loop labels (`'a`, `'static`, `'outer`) arrive as `'` + identifier: one token, so `&'a (dyn E)` is no call to `a` */
  function mergeLifetimes(ts) {
    const out = [];
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i], n = ts[i + 1];
      if (t.t === 'op' && t.v === "'" && n && n.t === 'id' && n.l === t.l) { out.push({ t: 'op', v: "'" + n.v, s: t.s, e: n.e, l: t.l }); i++; continue; }
      out.push(t);
    }
    return out;
  }

  function parseClike(fm, src, id) {
    const C = CFG[id];
    const tk = GF.tok.tokenize(src, C.tok);
    fm.lines = tk.lines;
    const toks = C.rust ? mergeLifetimes(tk.toks) : tk.toks;
    const N = toks.length;
    const M = GF.tok.matchBrackets(toks);
    const comments = tk.comments;
    const testFile = TEST_PATH.test(fm.path);
    if (!fm.varTypes) fm.varTypes = new Map();
    fm.cfg = id;
    fm.mods = []; // Rust `mod x;`
    fm.implTraits = []; // Rust `impl Trait for Type` / Swift `extension Type: Proto` when the type lives elsewhere

    const v = (k) => (k >= 0 && k < N ? toks[k].v : null);
    const isId = (k) => k >= 0 && k < N && toks[k].t === 'id';
    const line = (k) => (toks[k] ? toks[k].l : fm.lines);
    const SEPS = new Set(C.seps);
    const exprKw = (k) => isId(k) && EXPR_KW.has(toks[k].v);
    const HARD = new Set(HARD_KW[id] || []);
    /** w cannot be the name of a variable in this language (out / in / object / list are fine names in Java, Go ..) */
    const isKw = (w) => NOT_CALL.has(w) && !(SOFT_KW.has(w) && !HARD.has(w));
    const NS_SEP = C.php ? '\\' : '.';
    /** PHP receiver names as the resolver expects them: $this -> this, self / static -> self, parent -> super, $x -> x. */
    const phpName = (s) => (s === '$this' ? 'this' : s === 'static' ? 'self' : s === 'parent' ? 'super' : s[0] === '$' ? s.slice(1) : s);
    /** Token k opens an argument: '(' or ',' or the colon of a named argument (`(name: x`, `, onTap: y`). */
    const argStart = (k) => {
      const x = v(k);
      if (x === '(' || x === ',') return true;
      if (x === ':' && id === 'rust' && isId(k - 1) && (v(k - 2) === '{' || v(k - 2) === ',')) return true; // Foo { field: f }
      if (x === ':' && (id === 'go' || id === 'dart' || id === 'swift') && toks[k - 1] && (toks[k - 1].t === 'id' || toks[k - 1].t === 'str') && (v(k - 2) === '{' || v(k - 2) === ',' || v(k - 2) === '[' || v(k - 2) === '(')) return true; // {Run: fn} / {"key": fn} / [key: fn]
      return (x === ':' || (x === '=' && (id === 'kotlin' || id === 'scala'))) && isId(k - 1) && (v(k - 2) === '(' || v(k - 2) === ',');
    };
    // languages where a bare function name is a value (Go funcs, C# method groups, Dart tear-offs, Swift / Scala functions)
    const FN_VALUES = id === 'go' || id === 'csharp' || id === 'dart' || id === 'swift' || id === 'scala' || id === 'rust';
    /** the expression that starts at k ends right there: `;` `,` `}` `)` `]` or a line break (not a continuation) */
    const valueEnd = (k) => {
      if (k >= N) return true;
      const x = v(k);
      if (x === ';' || x === ',' || x === '}' || x === ')' || x === ']') return true;
      return toks[k].l > toks[k - 1].l && !(toks[k].t === 'op' && /^(\.|\?\.|\(|\[|::|->|=>|\{|\+|-|\*|\/|&&|\|\||\?\?|\?|:)$/.test(x));
    };
    /** a value is expected after k: `return`, assignment, C# `+=` event handlers, composite / named arguments */
    const valueStart = (k) => {
      const x = v(k);
      if (x === 'return') return true;
      if (x === '=') { const p = v(k - 1); return isId(k - 1) || p === ']' || p === ':' || p === ')'; } // x = f / a[i] = f / h := f
      if (x === '+=' || x === '-=') return id === 'csharp';
      return argStart(k);
    };
    const NOT_VALUE = /^(true|false|null|nil|None|this|self|it|_|super|base|iota|undefined|default|new|value|Self|void|const|var|let|return|throw)$/;
    /** the name at k is one of the targets of `a, b := ..` / `a, b = ..` / `var (a, b) = ..` (being declared, not passed) */
    const assignTarget = (k) => {
      let x = k;
      while (v(x + 1) === ',' && isId(x + 2)) x += 2;
      if (v(x + 1) === ')') x++;
      return v(x + 1) === '=' && v(x + 2) !== '=' || v(x + 1) === ':' && v(x + 2) === '=';
    };

    // ---------- scopes ----------
    // declaration scopes: {kind: 'file'|'ns'|'type'|'block', ns: [..], type: sym|null, end: index of '}' or -1}
    // body scopes:        {body: true, fn: sym, end: last index (inclusive for expression bodies), brace: bool, lo}
    const scopes = [{ kind: 'file', ns: [], type: null, end: N }];
    const top = () => scopes[scopes.length - 1];
    let pkg = [];
    let pendingAnn = [];
    let stmt = 0;
    let fileNs = null; // C# / PHP file-scoped namespace

    // ---------- small readers ----------
    const skipAngles = (k) => { if (v(k) !== '<') return k; const j = P.angleFwd(toks, k, N); return j > 0 ? j + 1 : k; };
    /** Read a dotted / :: / \ qualified name at k: {parts, end}. */
    function readQual(k, seps) {
      const parts = [];
      if (v(k) === '\\') k++;
      while (isId(k)) {
        parts.push(toks[k].v);
        const s = v(k + 1);
        if (s && seps.includes(s) && isId(k + 2)) k += 2; else { k++; break; }
      }
      return { parts, end: k };
    }
    /** The core type named by a type expression starting at k (skips &, *, mut, ?, wrappers, qualifiers). */
    function typeAt(k, stop) {
      let guard = 0;
      while (k < stop && guard++ < 12) {
        const t = toks[k];
        if (!t) return null;
        if (t.t === 'op') {
          if (t.v === '&' || t.v === '*' || t.v === '&&' || t.v === '?' || t.v === '...' || t.v === '\\' ) { k++; continue; }
          if (t.v === '@') { k += isId(k + 1) ? 2 : 1; continue; } // Swift @escaping, Java @Nullable
          if (t.v[0] === "'") { k += t.v === "'" && isId(k + 1) ? 2 : 1; continue; } // Rust lifetime (`'a` is one token)
          if (t.v === '[' && v(k + 1) === ']') { k += 2; continue; } // Go []T
          if (t.v === '[' && C.go) { const j = M[k]; if (j > k) { k = j + 1; continue; } } // Go [N]T / map[K]V
          if (t.v === '[' && id === 'swift' && M[k] > k) { let colon = false; for (let y = k + 1; y < M[k]; y++) { if ((v(y) === '[' || v(y) === '(') && M[y] > y) { y = M[y]; continue; } if (v(y) === ':') colon = true; } return colon ? 'Dictionary' : 'Array'; } // Swift [T] / [K: V]
          return null;
        }
        if (t.t !== 'id') return null;
        if (TYPE_SKIP.has(t.v) || (C.go && (t.v === 'map' || t.v === 'chan'))) { k++; continue; }
        const q = readQual(k, C.php ? ['\\'] : C.rust ? ['::'] : ['.']);
        if (!q.parts.length) return null;
        const last = q.parts[q.parts.length - 1];
        // wrappers: Option<Foo> / Box<Foo> / Future<Foo> -> Foo
        if (WRAPPERS.has(last) && v(q.end) === '<') { const inner = typeAt(q.end + 1, stop); if (inner) return inner; }
        if (PRIMS.has(last)) return q.parts.length > 1 ? q.parts.join('.') : null;
        return q.parts.join('.');
      }
      return null;
    }
    /** Where an expression that starts at k ends (inclusive index): the statement end. */
    function exprEnd(k) {
      let last = k;
      for (let x = k; x < N; x++) {
        const t = toks[x];
        if (t.t === 'op') {
          if ((t.v === '(' || t.v === '[' || t.v === '{') && M[x] > x) { last = M[x]; x = M[x]; continue; }
          if (t.v === ';') return Math.max(k, x - 1);
          if (t.v === ')' || t.v === ']' || t.v === '}') return last; // closes an enclosing group
          if (t.v === ',' && C.cstyle === undefined && !C.nl) return last;
        }
        if (C.nl && x > k && t.l > toks[last].l) {
          const pv = toks[last];
          const cont = pv.t === 'op' && /^(\.|\?\.|\+|-|\*|\/|%|&&|\|\||=|==|!=|<|>|<=|>=|->|=>|,|\(|\[|\?:|\?|:|\|>|\.\.|::|&|\||\^)$/.test(pv.v);
          const contNext = t.t === 'op' && /^(\.|\?\.|\?:|&&|\|\||\)|\]|\}|::)$/.test(t.v);
          if (!cont && !contNext) return last;
        }
        last = x;
      }
      return last;
    }

    // ---------- symbols ----------
    const typeScope = () => { for (let s = scopes.length - 1; s >= 0; s--) { const sc = scopes[s]; if (sc.body) return null; if (sc.kind === 'type') return sc; } return null; };
    const nsOf = () => { for (let s = scopes.length - 1; s >= 0; s--) if (scopes[s].ns) return scopes[s].ns; return pkg; };
    const fnOf = () => { for (let s = scopes.length - 1; s >= 0; s--) { if (scopes[s].body) return scopes[s].fn; if (scopes[s].kind === 'type') return null; } return null; }; // a type (anonymous / local class) starts afresh
    function declOwner() { // where calls made outside any function body go
      const ts = typeScope();
      if (ts && ts.type) return ts.type;
      return P.moduleSym(fm, line(0));
    }
    function isPublic(mods, name) {
      if (C.publicCase) return /^[A-Z]/.test(name);
      if (C.privUnderscore) return !name.startsWith('_');
      if (C.pubKw) return mods.has('pub');
      if (mods.has('private') || mods.has('fileprivate')) return false;
      if (mods.has('public') || mods.has('protected') || mods.has('internal') || mods.has('open')) return true;
      return !!C.publicByDefault;
    }
    /** Modifiers written before index k in the current statement. */
    function modsBefore(k) {
      const out = new Set();
      for (let x = k - 1; x >= stmt && x >= 0 && k - x < 14; x--) {
        const t = toks[x];
        if (t.t === 'id' && MODS.has(t.v)) out.add(t.v);
        else if (t.t === 'op' && (t.v === ';' || t.v === '{' || t.v === '}')) break;
      }
      return out;
    }
    function takeAnn() { const a = pendingAnn; pendingAnn = []; return a; }
    function isTestAnn(anns) { return anns.some((a) => (C.testAnn && C.testAnn.test(a)) || (C.testAttr && C.testAttr.test(a))); }

    function newType(kind, name, k, bases, mods) {
      const ns = nsOf();
      const ts = typeScope();
      const owner = ts && ts.type;
      const anns = takeAnn();
      const sym = P.newSym(fm, {
        name, qname: (owner ? owner.qname + C.qsep : ns.length ? ns.join(NS_SEP) + NS_SEP : '') + name, kind, line: line(k), endLine: line(k),
        ns: ns.slice(), bases: bases || [], decorators: anns, parent: owner || null, cls: owner || null,
        exported: isPublic(mods || new Set(), name), doc: P.doc(src, comments, line(k)), signature: '',
      });
      sym.fieldTypes = new Map();
      if (testFile && /Test|Spec|Tests$/.test(name)) sym.isTestClass = true;
      return sym;
    }
    function newFn(name, k, opts) {
      const ts = typeScope();
      const owner = opts.ownerSym || (ts && ts.type) || null;
      const ownerName = opts.ownerName || (owner ? owner.name : (ts && ts.ext) || null);
      const anns = takeAnn().concat(opts.anns || []);
      const outer = fnOf();
      let kind = opts.kind || (ownerName ? 'method' : 'function');
      const isTest = isTestAnn(anns) || isTestName(name, owner, opts) || !!opts.test || (C.php && /@test\b/.test(P.doc(src, comments, line(k))));
      if (isTest) kind = 'test';
      const qual = outer ? outer.qname + '.' : ownerName ? (owner ? owner.qname : ownerName) + C.qsep : '';
      const sym = P.newSym(fm, {
        name, qname: qual + name, kind, line: line(k), endLine: line(k), ns: nsOf().slice(), parent: outer || owner || null,
        cls: owner, decorators: anns, exported: !outer && isPublic(opts.mods || new Set(), name), isStatic: !!(opts.mods && opts.mods.has('static')),
        isAsync: !!(opts.mods && (opts.mods.has('async') || opts.mods.has('suspend'))), isDecl: !!opts.isDecl, isTest,
        doc: P.doc(src, comments, line(k)), signature: opts.sig || '',
      });
      if (ownerName) sym.ownerName = ownerName;
      if (opts.recv) sym.recv = opts.recv;
      if (ts && ts.implOf && !outer) sym.implOf = ts.implOf; // a method of `impl Trait for Type`
      if (opts.generics && opts.generics.size || ts && ts.generics && !outer) sym.generics = new Set([...(opts.generics || []), ...(ts && ts.generics && !outer ? ts.generics : [])]);
      if (opts.mods && opts.mods.has('override') || anns.some((a) => /^Override\b/.test(a))) sym.isOverride = true;
      if (owner && (owner.kind === 'trait' || owner.kind === 'interface') && owner.exported && !outer) sym.exported = true; // trait / interface members are as public as the trait
      if (opts.params) {
        if (opts.params.labels && opts.params.labels.length) sym.labels = opts.params.labels;
        sym.params = opts.params.names;
        sym.minArgs = opts.params.min;
        sym.maxArgs = opts.params.max;
        for (const [n, ty] of opts.params.types) sym.locals.set(n, ty || 'param');
        for (const n of opts.params.names) if (!sym.locals.has(n)) sym.locals.set(n, 'param');
        if (opts.params.props.length && owner) for (const [n, ty] of opts.params.props) if (ty) owner.fieldTypes.set(n, ty);
      }
      if (opts.recv && opts.recv.name) sym.locals.set(opts.recv.name, opts.recv.type || 'param');
      return sym;
    }
    function isTestName(name, owner, opts) {
      if (id === 'go') return testFile && /_test\.go$/.test(fm.path) && /^(Test|Benchmark|Fuzz|Example)([A-Z_0-9]|$)/.test(name) && !opts.recv;
      if (id === 'swift' || id === 'php' || id === 'java' || id === 'kotlin' || id === 'groovy' || id === 'csharp') {
        if (!/^test[A-Z_0-9]/.test(name)) return false;
        if (!owner) return testFile;
        return testFile || owner.isTestClass || (owner.bases || []).some((b) => /TestCase$|^XCTestCase$/.test(b));
      }
      return false;
    }
    /** names declared by a generic parameter list opening at lt: <T, U: Bound, const N: usize, 'a> (lifetimes are no names) */
    function genericNames(lt) {
      const out = new Set();
      const gt = P.angleFwd(toks, lt, N);
      if (gt < 0) return out;
      let atStart = true, depth = 0;
      for (let x = lt + 1; x < gt; x++) {
        const tv = v(x);
        if (tv === '<') { depth++; atStart = false; continue; }
        if (tv === '>') { depth--; continue; }
        if ((tv === '(' || tv === '[') && M[x] > x) { x = M[x]; continue; }
        if (depth === 0 && tv === ',') { atStart = true; continue; }
        if (atStart && isId(x)) { if (/^(const|in|out|reified|each)$/.test(tv)) continue; out.add(tv); }
        atStart = false;
      }
      return out;
    }
    function pushBody(fn, open, endIdx, brace) {
      scopes.push({ body: true, fn, end: endIdx, brace, lo: open });
      fn.endLine = line(endIdx);
    }

    // ---------- parameters ----------
    function parseParams(open) {
      const out = { names: [], types: new Map(), min: 0, max: 0, props: [], labels: id === 'swift' ? [] : null };
      const close = M[open];
      if (close <= open + 1) return out;
      const parts = P.splitTop(toks, M, open + 1, close, true);
      let goPending = []; // Go: `a, b int` - names waiting for their type
      for (const [a0, b] of parts) {
        let a = a0;
        // annotations / attributes / modifiers in front of the parameter
        for (;;) {
          if (v(a) === '@' && isId(a + 1)) { a += 2; while (v(a) === '.' && isId(a + 1)) a += 2; if (v(a) === '(' && M[a] > a) a = M[a] + 1; continue; }
          if (v(a) === '[' && M[a] > a && M[a] < b && (id === 'csharp')) { a = M[a] + 1; continue; }
          if (v(a) === '#' && v(a + 1) === '[' && M[a + 1] > a) { a = M[a + 1] + 1; continue; }
          break;
        }
        if (a >= b) continue;
        let hasDefault = false, vararg = false, prop = false;
        let eq = -1;
        for (let x = a; x < b; x++) {
          if (toks[x].t === 'op' && (toks[x].v === '(' || toks[x].v === '[' || toks[x].v === '{') && M[x] > x) { x = M[x]; continue; }
          if (toks[x].v === '=' && eq < 0) { eq = x; hasDefault = true; }
          if (toks[x].v === '...' || toks[x].v === 'vararg' || toks[x].v === 'params') vararg = true;
          if (toks[x].v === 'val' || toks[x].v === 'var') prop = true;
        }
        const end = eq >= 0 ? eq : b;
        let name = null, type = null;
        if (C.nameColon || id === 'scala') {
          // [mods] [external] name: Type   (Swift `_ x: Int`, Rust `mut x: &Foo`, `&self`)
          let colon = -1;
          for (let x = a; x < end; x++) { if (toks[x].v === ':' && colon < 0) colon = x; if (toks[x].t === 'op' && (toks[x].v === '(' || toks[x].v === '<' || toks[x].v === '[')) { if (colon < 0 && toks[x].v !== '<') break; } }
          if (colon > a && isId(colon - 1)) { name = toks[colon - 1].v; type = typeAt(colon + 1, end); if (out.labels) out.labels.push(colon - 2 >= a && isId(colon - 2) ? toks[colon - 2].v : name); }
          else { // Rust `self` / `&mut self` / closures; Kotlin lambda params
            for (let x = end - 1; x >= a; x--) if (isId(x)) { name = toks[x].v; break; }
          }
          if (name === 'self' || name === 'this') continue;
        } else if (id === 'go') {
          const ids = [];
          for (let x = a; x < end; x++) if (isId(x)) ids.push(x);
          if (ids.length === 1 && end - a === 1) { goPending.push(toks[a].v); continue; } // `a,` (type comes later) - or a bare type
          name = isId(a) ? toks[a].v : null;
          type = typeAt(a + 1, end);
          for (const n of goPending) { out.names.push(n); if (type) out.types.set(n, type); }
          if (goPending.length) out.max += goPending.length, out.min += goPending.length;
          goPending = [];
        } else {
          // C-style: [mods] Type name   (PHP `Type $x`, Dart `this.x` / `required Foo x`)
          let x = end - 1;
          while (x >= a && !isId(x)) x--;
          if (x < a) continue;
          name = toks[x].v;
          if (v(x - 1) === '.' && v(x - 2) === 'this') { name = toks[x].v; type = null; }
          else {
            let tEnd = x - 1;
            if (tEnd >= a) type = typeAt(firstTypeTok(a, tEnd + 1), tEnd + 1);
          }
          if (id === 'php') {
            for (let y = a; y < x; y++) if (isId(y) && /^(public|private|protected|readonly)$/.test(toks[y].v)) prop = true;
          }
        }
        if (!name) continue;
        if (id === 'php' && name[0] === '$') name = name.slice(1);
        out.names.push(name);
        if (type) out.types.set(name, type);
        if (prop) out.props.push([name, type]);
        if (vararg) out.max = Infinity;
        else { out.max++; if (!hasDefault) out.min++; }
      }
      for (const n of goPending) { out.names.push(n); out.max++; out.min++; } // `(int, string)` result-like lists
      return out;
    }
    /** First token of the type inside a C-style parameter (skips modifiers like final / required / this.). */
    function firstTypeTok(a, b) {
      while (a < b && isId(a) && (MODS.has(toks[a].v) || toks[a].v === 'required' || toks[a].v === 'covariant')) a++;
      return a;
    }

    // ---------- annotations / attributes ----------
    /** @Name / @a.b.Name(args) at k; returns the index after it. */
    function readAnnotation(k) {
      const q = readQual(k + 1, ['.']);
      if (!q.parts.length) return k + 1;
      pendingAnn.push(q.parts[q.parts.length - 1]);
      let e = q.end;
      if (v(e) === '(' && M[e] > e) e = M[e] + 1;
      return e;
    }
    /** C# [Attr, Attr(args)] or Rust #[attr] at k (k = '['); returns the index of the closing bracket. */
    function readAttrList(k) {
      const close = M[k];
      if (close < 0) return k;
      for (const [a, b] of P.splitTop(toks, M, k + 1, close, false)) {
        let x = a;
        if (isId(x) && /^(assembly|module|return|field|method|param|property|type|event)$/.test(toks[x].v) && v(x + 1) === ':') x += 2;
        if (C.php && v(x) === '\\') x++;
        const q = readQual(x, C.php ? ['\\'] : ['.', '::']);
        if (q.parts.length && x < b) pendingAnn.push(C.rust ? q.parts.join('::') : q.parts[q.parts.length - 1].replace(/Attribute$/, ''));
      }
      return close;
    }

    // ---------- imports ----------
    function addImport(spec, k, extra) { if (spec) fm.imports.push(Object.assign({ kind: 'import', spec, line: line(k) }, extra || {})); }
    /** Statement end for import-like lines (`;` or end of line in newline languages). */
    function lineEnd(k) {
      let x = k;
      for (; x < N; x++) {
        const t = toks[x];
        if (t.v === ';') return x;
        if ((t.v === '(' || t.v === '{' || t.v === '[') && M[x] > x) { x = M[x]; continue; }
        if (x > k && t.l > toks[x - 1].l && !(toks[x - 1].t === 'op' && /^(\.|,|::|\\)$/.test(toks[x - 1].v)) && !(t.t === 'op' && /^(\.|,|::)$/.test(t.v))) return x - 1;
      }
      return N - 1;
    }
    function parseImport(k) {
      const kw = toks[k].v;
      if (id === 'go') {
        if (v(k + 1) === '(' && M[k + 1] > k) {
          const close = M[k + 1];
          for (let x = k + 2; x < close; x++) {
            if (toks[x].t === 'str') {
              const al = isId(x - 1) && toks[x - 1].l === toks[x].l ? toks[x - 1].v : (v(x - 1) === '.' || v(x - 1) === '_') && toks[x - 1].l === toks[x].l ? toks[x - 1].v : null;
              addImport(toks[x].v, x, { alias: al });
            }
          }
          return close;
        }
        let x = k + 1;
        let alias = null;
        if (isId(x) || v(x) === '.' || v(x) === '_') { alias = toks[x].v; x++; }
        if (toks[x] && toks[x].t === 'str') addImport(toks[x].v, x, { alias });
        return x;
      }
      const end = lineEnd(k);
      if (id === 'dart') {
        const s = toks[k + 1];
        if (s && s.t === 'str') {
          let alias = null;
          for (let x = k + 2; x <= end; x++) if (v(x) === 'as' && isId(x + 1)) alias = toks[x + 1].v;
          if (kw === 'part' && v(k + 1) === 'of') return end;
          addImport(s.v, k, { alias, kind: kw === 'export' ? 'export' : kw === 'part' ? 'part' : 'import' });
        }
        return end;
      }
      if (id === 'php') {
        if (kw !== 'use') { // require / include: the string literal in the expression
          for (let x = k + 1; x <= end; x++) if (toks[x].t === 'str') { addImport(toks[x].v.replace(/^\//, ''), x, { kind: 'include', dirRel: v(x - 1) === '.' }); break; }
          return end;
        }
        if (typeScope()) { // `use TraitA, TraitB;` inside a class: traits mixed in
          const ts = typeScope();
          for (const [a, b] of P.splitTop(toks, M, k + 1, end + (v(end) === ';' ? 0 : 1), false)) { const q = readQual(a, ['\\']); if (q.parts.length && q.end <= b) ts.type.bases.push(q.parts[q.parts.length - 1]); }
          if (v(end + 1) === '{' && M[end + 1] > 0) return M[end + 1];
          return end;
        }
        let x = k + 1;
        let fnUse = false;
        if (v(x) === 'function' || v(x) === 'const') { fnUse = true; x++; }
        const q = readQual(x, ['\\']);
        if (v(q.end) === '\\' && v(q.end + 1) === '{' && M[q.end + 1] > 0) { // group use
          const close = M[q.end + 1];
          for (const [a, b] of P.splitTop(toks, M, q.end + 2, close, false)) {
            const r = readQual(a, ['\\']);
            const alias = v(r.end) === 'as' && isId(r.end + 1) ? toks[r.end + 1].v : null;
            if (r.parts.length && r.end <= b) addImport(q.parts.concat(r.parts).join('\\'), a, { alias, fn: fnUse });
          }
          return end;
        }
        for (const [a, b] of P.splitTop(toks, M, x, end + (v(end) === ';' ? 0 : 1), false)) {
          const r = readQual(a, ['\\']);
          const alias = v(r.end) === 'as' && isId(r.end + 1) ? toks[r.end + 1].v : null;
          if (r.parts.length && r.end <= b) addImport(r.parts.join('\\'), a, { alias, fn: fnUse });
        }
        return end;
      }
      if (id === 'rust') {
        const out = [];
        const walk = (a, b, prefix) => {
          let x = a;
          const parts = prefix.slice();
          while (x < b) {
            if (isId(x)) { parts.push(toks[x].v); x++; if (v(x) === '::') { x++; continue; } break; }
            if (v(x) === '::') { x++; continue; }
            if (v(x) === '*') { out.push({ path: parts.concat('*'), alias: null }); return; }
            if (v(x) === '{' && M[x] > x) {
              for (const [c, d] of P.splitTop(toks, M, x + 1, M[x], false)) walk(c, d, parts);
              return;
            }
            break;
          }
          let alias = null;
          if (v(x) === 'as' && isId(x + 1)) alias = toks[x + 1].v;
          if (parts.length > prefix.length || alias) out.push({ path: parts, alias });
        };
        walk(k + 1, end + (v(end) === ';' ? 0 : 1), []);
        for (const u of out) {
          if (!u.path.length) continue;
          let path = u.path;
          if (path[path.length - 1] === 'self') path = path.slice(0, -1);
          addImport(path.join('::'), k, { alias: u.alias, wildcard: path[path.length - 1] === '*', pub: v(k - 1) === 'pub' || (v(k - 1) === ')' && v(k - 4) === 'pub') });
        }
        return end;
      }
      if (id === 'csharp') {
        // using X; using static X.Y; using A = X.Y; global using ...   (`using (..)` statements live in bodies)
        if (v(k + 1) === '(') return k;
        let x = k + 1;
        let isStatic = false, alias = null;
        if (v(x) === 'static') { isStatic = true; x++; }
        if (isId(x) && v(x + 1) === '=') { alias = toks[x].v; x += 2; }
        const rooted = v(x) === 'global' && v(x + 1) === '::'; // using global::Autofac; - never relative to the namespace
        if (rooted) x += 2;
        const q = readQual(x, ['.']);
        if (q.parts.length) addImport(q.parts.join('.'), k, { alias, static: isStatic, ns: !alias && !isStatic, global: v(k - 1) === 'global', inNs: !rooted && (nsOf() || []).length > 0 || undefined });
        return end;
      }
      if (id === 'scala') {
        let x = k + 1;
        const q = readQual(x, ['.']);
        if (!q.parts.length) return end;
        if (v(q.end) === '.' && v(q.end + 1) === '{' && M[q.end + 1] > 0) {
          for (const [a, b] of P.splitTop(toks, M, q.end + 2, M[q.end + 1], false)) {
            if (!isId(a)) continue;
            const nm = toks[a].v;
            const alias = (v(a + 1) === '=>' || v(a + 1) === 'as') && isId(a + 2) ? toks[a + 2].v : null;
            if (nm === '_') addImport(q.parts.join('.') + '.*', a, { wildcard: true }); else addImport(q.parts.concat(nm).join('.'), a, { alias });
          }
          return end;
        }
        if (v(q.end) === '.' && (v(q.end + 1) === '_' || v(q.end + 1) === '*')) { addImport(q.parts.join('.') + '.*', k, { wildcard: true }); return end; }
        addImport(q.parts.join('.'), k, { alias: v(q.end) === 'as' && isId(q.end + 1) ? toks[q.end + 1].v : null });
        return end;
      }
      if (id === 'swift') {
        let x = k + 1;
        if (isId(x) && /^(struct|class|enum|protocol|func|var|let|typealias)$/.test(toks[x].v)) x++;
        const q = readQual(x, ['.']);
        if (q.parts.length) addImport(q.parts.join('.'), k, { module: true });
        return end;
      }
      // Java / Kotlin / Groovy: import [static] a.b.C[.*] [as D]
      let x = k + 1;
      let isStatic = false;
      if (v(x) === 'static') { isStatic = true; x++; }
      const q = readQual(x, ['.']);
      if (!q.parts.length) return end;
      let wildcard = false;
      if (v(q.end) === '.' && v(q.end + 1) === '*') wildcard = true;
      const alias = v(q.end) === 'as' && isId(q.end + 1) ? toks[q.end + 1].v : null;
      addImport(q.parts.join('.') + (wildcard ? '.*' : ''), k, { static: isStatic, wildcard, alias });
      return end;
    }

    // ---------- type declarations ----------
    /** Parse a type header starting at the keyword at k. Returns the last consumed index. */
    function parseType(k, kw) {
      const mods = modsBefore(k);
      let x = k + 1;
      let kind = C.types[kw] || 'class';
      if (kw === 'object' && v(k - 1) === 'companion') { // companion object [Name]
        const name = isId(x) && v(x) !== ':' ? toks[x].v : 'Companion';
        if (isId(x)) x++;
        return typeBody(x, kind, name, mods, k, [], { companion: true });
      }
      if (id === 'kotlin' && kw === 'interface' && v(k - 1) === 'fun') kind = 'interface';
      if (id === 'java' && kw === 'interface' && v(k - 1) === '@') kind = 'interface';
      if (!isId(x)) return k;
      const name = toks[x].v;
      x++;
      const gen = v(x) === '<' ? genericNames(x) : null;
      x = skipAngles(x);
      if (id === 'scala' && v(x) === '[' && M[x] > x) x = M[x] + 1;
      return typeBody(x, kind, name, mods, k, [], gen && gen.size ? { generics: gen } : null);
    }
    /** Bases, primary constructor and body of a type whose name ended before x. */
    function typeBody(x, kind, name, mods, kwAt, bases, extra) {
      const sym = newType(kind, name, kwAt, bases, mods);
      if (extra) Object.assign(sym, extra);
      let primary = null;
      let ret = -1; // set when the type has no body: the last index that belongs to it
      for (let guard = 0; x < N && guard < 400; guard++) {
        const t = toks[x];
        if (t.t === 'op') {
          if (t.v === '{') break;
          if (t.v === ';') { sym.endLine = line(x); stmt = x + 1; ret = x; break; }
          if (t.v === '}') { sym.endLine = line(x - 1); stmt = x; ret = x - 1; break; }
          if (t.v === '(' && M[x] > x) {
            if (primary == null && !bases.length) primary = x; // Kotlin / Scala / record primary constructor
            x = M[x] + 1; continue;
          }
          if (t.v === '<') { const j = P.angleFwd(toks, x, N); x = j > 0 ? j + 1 : x + 1; continue; }
          if (t.v === '[' && M[x] > x) { x = M[x] + 1; continue; }
          if (t.v === ':' || t.v === ',') { x++; const q = readQual(x, C.php ? ['\\'] : ['.', '::']); if (q.parts.length) { bases.push(q.parts[q.parts.length - 1]); x = q.end; } continue; }
          if (t.v === '=' && (id === 'scala' || id === 'swift' || id === 'kotlin')) { sym.endLine = line(x); ret = x - 1; stmt = x; break; } // type alias like
          if (t.v === '@' && C.nl && t.l > line(x - 1)) { sym.endLine = line(x - 1); stmt = x; ret = x - 1; break; } // annotation of the next declaration
          x++; continue;
        }
        if (t.t === 'id') {
          if (/^(extends|implements|with|on|derives)$/.test(t.v)) {
            x++;
            const q = readQual(x, C.php ? ['\\'] : ['.']);
            if (q.parts.length) { bases.push(q.parts[q.parts.length - 1]); x = q.end; }
            continue;
          }
          if (t.v === 'where' || t.v === 'permits') { x++; continue; }
          // a new declaration on a new line: this type had no body
          if ((C.nl || id === 'rust') && t.l > line(x - 1) && (MODS.has(t.v) || (C.fnKw || []).includes(t.v) || C.types[t.v] || t.v === 'val' || t.v === 'var' || t.v === 'let' || t.v === 'import' || t.v === 'class')) {
            sym.endLine = line(x - 1); stmt = x; ret = x - 1; break;
          }
        }
        x++;
      }
      if (primary != null) {
        const ps = parseParams(primary);
        for (const [n, ty] of ps.types) if (ty && (ps.props.some((p) => p[0] === n) || id === 'scala' || id === 'csharp' || id === 'java' || kind === 'class')) sym.fieldTypes.set(n, ty);
        sym.params = ps.names; sym.minArgs = ps.min; sym.maxArgs = ps.max;
      }
      if (ret >= 0) return ret;
      if (v(x) !== '{' || M[x] < x) { stmt = x; return x - 1; }
      sym.endLine = line(M[x]);
      if (kind === 'enum') sym.variants = enumVariants(x);
      scopes.push({ kind: 'type', type: sym, ns: null, end: M[x] });
      stmt = x + 1;
      return x;
    }
    /** Names of the cases of the enum body that opens at `open`: Rust `A, B(u32), C { x: i32 }`, Java / Kotlin constants (up to `;`),
     *  C# `A = 1`, Swift / PHP / Scala 3 `case a, b(Int)`, Dart `a, b;` */
    function enumVariants(open) {
      const out = new Set();
      const close = M[open];
      let atStart = id !== 'swift' && id !== 'php';
      for (let x = open + 1; x < close; x++) {
        const t = toks[x];
        if (t.t === 'op') {
          if (t.v === '[' && atStart && M[x] > x) { x = M[x]; continue; } // C# [Description(..)]
          if ((t.v === '#' || t.v === '@') && atStart) { if (v(x + 1) === '[' && M[x + 1] > x) x = M[x + 1]; else if (isId(x + 1)) { x++; if (v(x + 1) === '(' && M[x + 1] > x) x = M[x + 1]; } continue; } // #[cfg(..)] / @Deprecated
          if ((t.v === '(' || t.v === '[' || t.v === '{') && M[x] > x) { x = M[x]; atStart = false; continue; }
          if (t.v === ',') { atStart = id !== 'swift' && id !== 'php' || toks[x - 1] && toks[x - 1].t !== 'op' || v(x - 1) === ')'; continue; }
          if (t.v === ';') { if (id === 'java' || id === 'kotlin' || id === 'dart') break; atStart = false; continue; } // members follow the constants
          atStart = false;
          continue;
        }
        if (t.t !== 'id') { atStart = false; continue; }
        if (t.v === 'case') { atStart = true; continue; }
        if (atStart && !MODS.has(t.v) && !(C.fnKw || []).includes(t.v) && !(C.varKw || []).includes(t.v) && !C.types[t.v]) {
          const n = v(x + 1);
          if (n === ',' || n === '(' || n === '{' || n === '=' || n === ';' || n === '}' || n === ':' || x + 1 === close || toks[x + 1].l > t.l) out.add(t.v);
        }
        atStart = false;
      }
      return out;
    }
    /** Rust `impl [<T>] [Trait for] Type [where ..] {` / Swift & Kotlin-less `extension Type[: P] {` / Dart `extension X on Type {`. */
    function parseImplBlock(k, kw) {
      let x = k + 1;
      const gen = v(x) === '<' ? genericNames(x) : null; // impl<T> ..
      x = skipAngles(x);
      let q = readQual(x, C.rust ? ['::'] : ['.']);
      x = skipAngles(q.end);
      let typeName = q.parts.length ? q.parts[q.parts.length - 1] : null;
      let trait = null;
      if (C.rust && v(x) === 'for') {
        trait = typeName;
        const q2 = readQual(x + 1, ['::']);
        if (q2.parts.length) { typeName = q2.parts[q2.parts.length - 1]; x = skipAngles(q2.end); }
        else { // impl Trait for (A, B) / for &T / for [T]: name the methods' owner after the type's text
          let e = x + 1;
          while (e < N && v(e) !== '{' && v(e) !== 'where' && v(e) !== ';') { if ((v(e) === '(' || v(e) === '[') && M[e] > e) e = M[e]; else if (v(e) === '<') { const j = P.angleFwd(toks, e, N); if (j > 0) e = j; } e++; }
          typeName = P.text(src, toks, x + 1, e - 1, 40) || null;
          x = e;
        }
      }
      if (id === 'dart') { // extension [Name] on Type
        while (x < N && v(x) !== 'on' && v(x) !== '{') x++;
        if (v(x) === 'on') { const q2 = readQual(x + 1, ['.']); typeName = q2.parts.length ? q2.parts[q2.parts.length - 1] : typeName; x = skipAngles(q2.end); }
      }
      const protos = [];
      let inWhere = false; // Rust `where T: Bound` / Swift `where Element: P`: bounds, not conformances
      while (x < N && v(x) !== '{' && v(x) !== ';' && !(v(x) === '}')) {
        if (v(x) === 'where') { inWhere = true; x++; continue; }
        if (!inWhere && (v(x) === ':' || v(x) === ',')) { const q2 = readQual(x + 1, ['.']); if (q2.parts.length) { protos.push(q2.parts[q2.parts.length - 1]); x = q2.end; continue; } }
        if (v(x) === '(' && M[x] > x) { x = M[x] + 1; continue; }
        if (v(x) === '<') { const j = P.angleFwd(toks, x, N); x = j > 0 ? j + 1 : x + 1; continue; }
        x++;
      }
      if (trait) protos.push(trait);
      const encl = fnOf();
      const local = typeName ? fm.symbols.find((s) => s.name === typeName && GF.analyzer && GF.analyzer.TYPEISH.has(s.kind) && (!s.parent || s.parent === encl)) : null;
      if (local) { for (const p of protos) if (!local.bases.includes(p)) local.bases.push(p); }
      else if (typeName && protos.length) fm.implTraits.push({ type: typeName, traits: protos, line: line(k) });
      takeAnn();
      if (v(x) !== '{' || M[x] < x) return x;
      scopes.push({ kind: 'type', type: local || null, ext: typeName, ns: null, end: M[x], implOf: trait || null, generics: gen && gen.size ? gen : null });
      stmt = x + 1;
      return x;
    }
    /** Go `type Name [T any] struct {..} | interface {..} | Other`. */
    function parseGoType(k) {
      let x = k + 1;
      if (v(x) === '(' && M[x] > x) { // type ( A struct{..}; B int )
        const close = M[x];
        let y = x + 1;
        while (y < close) {
          if (isId(y)) { y = goTypeSpec(y, close) + 1; continue; }
          y++;
        }
        return close;
      }
      return goTypeSpec(x, N);
    }
    function goTypeSpec(x, limit) {
      if (!isId(x)) return x;
      const nameAt = x;
      const name = toks[x].v;
      x++;
      if (v(x) === '[' && M[x] > x && isId(x + 1) && toks[x + 1].l === toks[x].l && v(x + 2) !== ']') x = M[x] + 1; // generic params
      if (v(x) === '=') x++; // alias
      const kw = v(x);
      if (kw === 'struct' || kw === 'interface') {
        const sym = newType(kw === 'struct' ? 'struct' : 'interface', name, nameAt, [], new Set());
        const open = x + 1;
        if (v(open) !== '{' || M[open] < open) return open;
        const close = M[open];
        sym.endLine = line(close);
        // fields / embedded types / interface methods, one per line
        let y = open + 1;
        while (y < close) {
          // one field per line; a bracket group (func(..) types, nested struct {..}) keeps the field going
          let e = y;
          for (let x = y; x < close; x++) {
            if (x > y && toks[x].l > toks[e].l) break;
            e = x;
            const tv = toks[x].v;
            if ((tv === '{' || tv === '(' || tv === '[') && M[x] > x && M[x] < close) { x = M[x]; e = x; }
          }
          if (kw === 'interface') {
            if (isId(y) && v(y + 1) === '(' && M[y + 1] > 0) {
              const ps = parseParams(y + 1);
              const m = newFn(toks[y].v, y, { ownerSym: sym, kind: 'method', params: ps, isDecl: true, mods: new Set() });
              m.exported = /^[A-Z]/.test(m.name);
            } else if (isId(y)) { const q = readQual(y, ['.']); if (q.parts.length && q.end > e) sym.bases.push(q.parts[q.parts.length - 1]); }
          } else if (isId(y)) {
            // `a, b *Foo` | `Foo` (embedded) | `*pkg.Foo` (embedded)
            const names = [];
            let z = y;
            while (isId(z) && (v(z + 1) === ',' && isId(z + 2))) { names.push(toks[z].v); z += 2; }
            if (isId(z) && z + 1 <= e && !(v(z + 1) === '.' )) {
              names.push(toks[z].v);
              const ty = typeAt(z + 1, e + 1);
              if (ty) for (const n of names) sym.fieldTypes.set(n, ty);
              else if (z === e) sym.bases.push(toks[z].v); // embedded type
            } else {
              const q = readQual(y, ['.']);
              if (q.parts.length) { sym.bases.push(q.parts[q.parts.length - 1]); sym.fieldTypes.set(q.parts[q.parts.length - 1], q.parts[q.parts.length - 1]); }
            }
          } else if (v(y) === '*') { const q = readQual(y + 1, ['.']); if (q.parts.length) { sym.bases.push(q.parts[q.parts.length - 1]); sym.fieldTypes.set(q.parts[q.parts.length - 1], q.parts[q.parts.length - 1]); } }
          y = Math.max(e + 1, y + 1);
        }
        return close;
      }
      // named non-struct type (`type Handler func(..)`, `type ID int`)
      const sym = newType('type', name, nameAt, [], new Set());
      const e = Math.min(limit - 1, lineEnd(x));
      sym.endLine = line(e);
      return e;
    }

    // ---------- function declarations ----------
    /** Find where a function's body starts after its header (from k): {kind: 'brace'|'expr'|'none', at}. */
    function findBody(k, allowNewlineStop) {
      let x = k;
      const l0 = line(k - 1);
      for (let guard = 0; x < N && guard < 300; guard++) {
        const t = toks[x];
        if (t.t === 'op') {
          if (t.v === '{') return { kind: 'brace', at: x };
          if (t.v === ';') return { kind: 'none', at: x };
          if (t.v === '}') return { kind: 'none', at: x - 1 };
          if (C.exprBody.includes(t.v) || (t.v === '=' && C.exprBody.includes('=')) || (t.v === '=>' && C.exprBody.includes('=>'))) return { kind: 'expr', at: x };
          if (t.v === '=' && (id === 'scala' || id === 'kotlin')) return { kind: 'expr', at: x };
          if ((t.v === '(' || t.v === '[') && M[x] > x) { x = M[x] + 1; continue; }
          if (t.v === '<') { const j = P.angleFwd(toks, x, N); x = j > 0 ? j + 1 : x + 1; continue; }
          x++; continue;
        }
        if (allowNewlineStop && t.l > l0 && x > k && t.l > line(x - 1)) {
          const pv = toks[x - 1];
          if (!(pv.t === 'op' && /^(:|->|,|\.|<|\?|&|=>|\+)$/.test(pv.v) || pv.v === 'where') && !(t.t === 'id' && (t.v === 'where' || t.v === 'throws' || t.v === 'rethrows' || t.v === 'async'))) return { kind: 'none', at: x - 1 };
        }
        if (t.t === 'id' && ((C.fnKw || []).includes(t.v) || C.types[t.v]) && x > k) return { kind: 'none', at: x - 1 };
        x++;
      }
      return { kind: 'none', at: Math.min(N - 1, x) };
    }
    /** Go `[T any, K comparable]` / Scala `[A, B <: C]` type parameter names */
    function goTypeParams(open) {
      const out = new Set();
      for (const [a] of P.splitTop(toks, M, open + 1, M[open], true)) if (isId(a) && /^[A-Z]\w*$/.test(toks[a].v)) out.add(toks[a].v);
      return out;
    }
    /** Go result list at open: {first: type of the first result, named: [[name, type]]}. */
    function goResults(open) {
      const out = { first: null, named: [], all: [] };
      const parts = P.splitTop(toks, M, open + 1, M[open], true);
      const named = parts.some(([a, b]) => isId(a) && b - a >= 2 && v(a + 1) !== '.');
      let pending = [];
      for (const [a, b] of parts) {
        if (named) {
          if (b - a === 1 && isId(a)) { pending.push(toks[a].v); continue; }
          const ty = typeAt(a + 1, b);
          for (const n of pending.concat(toks[a].v)) { out.named.push([n, ty]); out.all.push(ty); }
          if (out.first == null) out.first = ty;
          pending = [];
        } else { const ty = typeAt(a, b); out.all.push(ty); if (out.first == null) out.first = ty || ''; }
      }
      if (!out.first) out.first = null;
      return out;
    }
    /** Element types of a tuple type opening at k: `(IMediator Mediator, Logger Output)` / `(Int, String)` / `(a: Foo, b: Bar)` */
    function tupleTypes(k) {
      return P.splitTop(toks, M, k + 1, M[k], true).map(([a, b]) => {
        if (C.nameColon && isId(a) && v(a + 1) === ':') return typeAt(a + 2, b); // Swift labelled element
        return typeAt(a, b);
      });
    }
    /** Keyword-led function at k (fun / def / func / fn / function / init / deinit / subscript). Returns last index. */
    function parseFnKw(k, inBody) {
      const kw = toks[k].v;
      const mods = modsBefore(k);
      let x = k + 1;
      let recv = null;
      let ownerName = null;
      let name = null;
      let gen = null;
      if (kw === 'init' || kw === 'deinit' || kw === 'subscript' || kw === 'constructor') {
        name = kw;
        if (v(x) === '?' || v(x) === '!') x++;
      } else {
        if (C.goRecv && v(x) === '(' && M[x] > x) { // Go method receiver
          const close = M[x];
          const ids = [];
          for (let y = x + 1; y < close; y++) if (isId(y)) ids.push(y);
          const tyAt = ids.length >= 2 ? ids[1] : ids[0];
          recv = { name: ids.length >= 2 ? toks[ids[0]].v : null, type: tyAt != null ? toks[tyAt].v : null };
          ownerName = recv.type;
          x = close + 1;
        }
        if (v(x) === '<') { gen = genericNames(x); x = skipAngles(x); } // fun <T> f / func <T>
        if (v(x) === '&' && id === 'php') x++;
        if (!isId(x)) return inBody ? k : x - 1; // anonymous function / closure
        name = toks[x].v;
        x++;
        // Kotlin extension function: fun Type.name() / fun <T> List<T>.name()
        if (id === 'kotlin') {
          let y = skipAngles(x);
          if (v(y) === '?') y++;
          while (v(y) === '.' && isId(y + 1)) { ownerName = name; name = toks[y + 1].v; x = y + 2; y = skipAngles(x); }
        }
      }
      if (v(x) === '<') { const g2 = genericNames(x); gen = gen ? new Set([...gen, ...g2]) : g2; }
      x = skipAngles(x);
      if ((id === 'scala' || id === 'go') && v(x) === '[' && M[x] > x) { gen = new Set([...(gen || []), ...goTypeParams(x)]); x = M[x] + 1; }
      let params = { names: [], types: new Map(), min: 0, max: 0, props: [] };
      if (v(x) === '(' && M[x] > x) {
        params = parseParams(x);
        x = M[x] + 1;
        while (id === 'scala' && v(x) === '(' && M[x] > x) { const more = parseParams(x); params.names.push(...more.names); for (const [a, b] of more.types) params.types.set(a, b); x = M[x] + 1; }
      }
      // results / return type: Go `(n *T, err error)` / `*T`, Kotlin / Scala / PHP `: T`, Swift / Rust `-> T`
      let retType = null;
      let results = null;
      let tupleAt = -1;
      while (isId(x) && /^(async|throws|rethrows|reasync|mut)$/.test(toks[x].v)) x++;
      if (id === 'go') {
        if (v(x) === '(' && M[x] > x) { results = goResults(x); retType = results.first; x = M[x] + 1; }
        else if (v(x) !== '{' && toks[x] && toks[x].l === line(x - 1)) retType = typeAt(x, Math.min(N, x + 12));
      } else if ((v(x) === ':' && (id === 'kotlin' || id === 'scala' || id === 'php')) || v(x) === '->') { retType = typeAt(x + 1, Math.min(N, x + 16)); if (v(x + 1) === '(' && M[x + 1] > x + 1) tupleAt = x + 1; }
      const body = findBody(x, C.nl || id === 'rust');
      const ts = typeScope();
      const extOwner = ts && ts.ext && !ts.type ? ts.ext : null;
      let kind = kw === 'init' || kw === 'constructor' || name === '__construct' || name === 'constructor' ? 'constructor' : kw === 'deinit' || name === '__destruct' ? 'destructor' : null;
      const sig = P.text(src, toks, k, Math.max(k, body.kind === 'brace' || body.kind === 'expr' ? body.at - 1 : body.at), 200);
      const fn = newFn(name, k, { mods, params, recv, ownerName: ownerName || extOwner, kind, sig, isDecl: body.kind === 'none', generics: gen });
      if (retType) fn.retType = retType === 'Self' && (ownerName || extOwner || (ts && ts.type && ts.type.name)) ? ownerName || extOwner || ts.type.name : retType;
      if (!fn.retType && body.kind === 'expr') { const rt = exprType(body.at + 1); if (rt) fn.retType = rt; } // fun make() = Foo(..)
      if (results) for (const [n, ty] of results.named) fn.locals.set(n, ty || 'var');
      if (results && results.all.length > 1) fn.retTuple = results.all;
      if (id === 'swift' && tupleAt >= 0) fn.retTuple = tupleTypes(tupleAt);
      if (inBody && !fn.parent) fn.parent = fnOf();
      if (body.kind === 'brace' && M[body.at] > body.at) { pushBody(fn, body.at, M[body.at], true); stmt = body.at + 1; return body.at; }
      if (body.kind === 'expr') { const e = exprEnd(body.at + 1); pushBody(fn, body.at, e, false); stmt = e + 1; return body.at; }
      fn.endLine = line(body.at);
      stmt = body.at + 1;
      return body.at;
    }
    /** C-style declaration whose parameter list opens at i (Java / C# / Dart / Groovy). Returns last index or -1. */
    function tryCDecl(i) {
      let j = i - 1;
      if (v(j) === '>') { const lt = P.angleBack(toks, j, stmt); if (lt > stmt && isId(lt - 1)) j = lt - 1; else return -1; } // generic method M<T>(
      if (!isId(j)) return -1;
      let name = toks[j].v;
      let nameAt = j;
      const ts = typeScope();
      const typeName = ts && ts.type ? ts.type.name : null;
      let kind = null;
      // Dart named / factory constructors: Foo.named( ... )
      if (id === 'dart' && v(j - 1) === '.' && isId(j - 2) && toks[j - 2].v === typeName) { kind = 'constructor'; nameAt = j - 2; }
      if (DECL_STOP.has(name)) return -1;
      // what stands before the name must be modifiers / annotations / a return type
      let typeToks = 0;
      for (let x = stmt; x < nameAt; x++) {
        const t = toks[x];
        if (t.t === 'op') {
          if (t.v === '(' && isId(x - 1) && v(x - 2) === '@' && M[x] > x) { x = M[x]; continue; } // annotation arguments
          if (t.v === '?' && (isId(x - 1) || v(x - 1) === '>' || v(x - 1) === ']') && (isId(x + 1) || v(x + 1) === '[')) continue; // nullable type: string? Name( / List<T>? Name(
          if (t.v === '(' && id === 'csharp' && M[x] > x && M[x] < nameAt && (isId(M[x] + 1) || v(M[x] + 1) === '?')) { x = M[x]; typeToks++; continue; } // tuple return type: (int a, string b) Name(
          if (t.v === '=' || t.v === '(' || t.v === '?' || t.v === '+' || t.v === '-' || t.v === '!' || t.v === '&&' || t.v === '||' || t.v === '=>' || t.v === '->') return -1;
          if (t.v === '.' && x === nameAt - 1) return -1;
          if (t.v === '<') { const g = P.angleFwd(toks, x, nameAt); if (g > 0) { x = g; typeToks++; continue; } }
          if (t.v === '[' && M[x] > x) { x = M[x]; continue; }
          continue;
        }
        if (t.t === 'id' && STMT_KW.has(t.v)) return -1;
        if (t.t === 'id' && !MODS.has(t.v)) typeToks++;
        if (t.t === 'str' || t.t === 'num') return -1;
      }
      if (C.ctorSameName && name === typeName && kind === null) kind = 'constructor';
      if (!typeToks && kind !== 'constructor' && !(id === 'dart' || id === 'groovy')) return -1;
      // after ')'
      let k = M[i] + 1;
      for (let guard = 0; k < N && guard < 120; guard++) {
        const t = toks[k];
        if (t.v === '{' || t.v === ';' || t.v === '=>') break;
        if (t.t === 'id' && /^(throws|async|sync|const|where|override|default|noexcept)$/.test(t.v)) { k++; continue; }
        if (t.v === '*' && v(k - 1) === 'async' || t.v === '*' && v(k - 1) === 'sync') { k++; continue; }
        if (t.v === ':' || t.v === ',' || t.v === '.' || t.t === 'id') { k++; continue; } // C# base(..)/this(..) initialisers, Dart initialiser lists, throws lists
        if ((t.v === '(' || t.v === '[') && M[k] > k) { k = M[k] + 1; continue; }
        if (t.v === '<') { const g = P.angleFwd(toks, k, N); k = g > 0 ? g + 1 : k + 1; continue; }
        if (t.v === '=' && id === 'dart') { k++; continue; } // Dart initialiser `: x = y`
        return -1;
      }
      const tv = v(k);
      if (tv !== '{' && tv !== ';' && tv !== '=>') return -1;
      if (tv === ';' && !ts && id !== 'csharp') return -1; // a bodiless "declaration" at file level is a call statement
      const mods = modsBefore(nameAt);
      const params = parseParams(i);
      const sig = P.text(src, toks, Math.max(stmt, nameAt - 6), M[i], 200);
      const fn = newFn(name, nameAt, { mods, params, kind, sig, isDecl: tv === ';' && !(id === 'dart' && kind === 'constructor') });
      if (kind !== 'constructor') { // return type in front of the name: `public <T> List<T> find(`, `async Task<Order> GetAsync(`
        let a = firstTypeTok(stmt, nameAt);
        if (v(a) === '<') { const g = P.angleFwd(toks, a, nameAt); if (g > 0) a = firstTypeTok(g + 1, nameAt); }
        const rt = a < nameAt ? typeAt(a, nameAt) : null;
        if (rt) fn.retType = rt;
        if (v(a) === '(' && M[a] > a && M[a] < nameAt) fn.retTuple = tupleTypes(a); // (IMediator Mediator, Logger Output) Build(..)
        if (tv === '=>' && (!fn.retType || /^(var|dynamic)$/.test(fn.retType))) { const et = exprType(k + 1); if (et) fn.retType = et; } // Foo make() => Foo(..) / make() => Foo()
      }
      // C# `: base(..)` / `: this(..)`, Dart `: super(..)` / `: this.named(..)` initialisers between ')' and the body
      for (let x = M[i] + 1; x < k; x++) {
        if (v(x) === '(' && M[x] > x) {
          const w = v(x - 1);
          if (w === 'base' || w === 'super' || w === 'this') fn.calls.push({ name: '<init>', chain: [w === 'this' ? 'this' : 'super'], sep: '.', line: line(x), argc: P.argCount(toks, M, x), ti: x, isSuper: w !== 'this' });
          else if (isId(x - 1) && v(x - 2) === '.' && (v(x - 3) === 'super' || v(x - 3) === 'this')) fn.calls.push({ name: w, chain: [v(x - 3) === 'this' ? (ts && ts.type ? ts.type.name : 'this') : 'super'], sep: '.', line: line(x), argc: P.argCount(toks, M, x), ti: x });
          x = M[x];
        }
      }
      if (tv === '{' && M[k] > k) { pushBody(fn, k, M[k], true); stmt = k + 1; return k; }
      if (tv === '=>') { const e = exprEnd(k + 1); pushBody(fn, k, e, false); stmt = e + 1; return k; }
      fn.endLine = line(k);
      stmt = k + 1;
      return k;
    }
    /** C# property `Type Name { get .. set .. }` / `Type Name => expr;`, Dart getter `Type get name {` / `=>`. */
    function tryProperty(i) {
      const ts = typeScope();
      const nameAt = i - 1;
      if (!isId(nameAt)) return -1;
      let name = toks[nameAt].v;
      if (NOT_CALL.has(name) && name !== 'get' && name !== 'set') return -1;
      let typeToks = 0, ty = null;
      for (let x = stmt; x < nameAt; x++) {
        const t = toks[x];
        if (t.t === 'op' && (t.v === '=' || t.v === '(')) return -1;
        if (t.t === 'id' && !MODS.has(t.v)) { typeToks++; if (ty == null) ty = t.v; }
      }
      const getter = id === 'dart' && v(nameAt - 1) === 'get';
      if (id === 'dart' && !getter) return -1;
      if (id === 'csharp' && (!ts || !typeToks)) return -1;
      if (id === 'csharp' && v(i) === '{') { // must look like accessors
        const a = v(i + 1);
        if (!(a === 'get' || a === 'set' || a === 'init' || a === '[' || MODS.has(a))) return -1;
      }
      const fn = newFn(name, nameAt, { mods: modsBefore(nameAt), kind: 'property', sig: P.text(src, toks, stmt, nameAt, 160) });
      const pty = typeAt(firstTypeTok(stmt, nameAt), nameAt);
      if (ts && ts.type && pty) ts.type.fieldTypes.set(name, pty);
      if (v(i) === '{' && M[i] > i) {
        pushBody(fn, i, M[i], true);
        stmt = M[i] + 1;
        return i;
      }
      const e = exprEnd(i + 1);
      pushBody(fn, i, e, false);
      stmt = e + 1;
      return i;
    }

    // ---------- bodies ----------
    /** The `<` matching the `>` at j; generic arguments may hold `?` (List<? extends T>, string?), `+` / `=` / lifetimes (Box::<dyn E + Send>::from) */
    function looseAngleBack(j, lo) {
      let depth = 0;
      for (let k = j; k > lo && j - k < 80; k--) {
        const tv = v(k);
        if (tv === '>') depth++;
        else if (tv === '>>') depth += 2;
        else if (tv === '<') { depth--; if (depth === 0) return k; }
        else if ((tv === ')' || tv === ']') && M[k] >= 0 && M[k] < k) k = M[k];
        else if (tv === ';' || tv === '{' || tv === '}' || tv === '&&' || tv === '||' || tv === '==' || tv === '!=') return -1;
      }
      return -1;
    }
    const pendingTests = new Map(); // brace index -> test symbol (`test('x', () { .. })`)
    function onCall(i, sc) {
      const fn = sc.fn;
      let j = i - 1;
      if (j < sc.lo) return;
      if (v(j) === '>') {
        const lt = C.rust ? looseAngleBack(j, sc.lo) : P.angleBack(toks, j, sc.lo);
        if (lt > sc.lo && isId(lt - 1)) j = lt - 1;
        else if (lt > sc.lo && v(lt - 1) === '::' && isId(lt - 2)) j = lt - 2; // Rust turbofish
        else return;
      }
      if (v(j) === '!' && C.macros && isId(j - 1) && !isKw(toks[j - 1].v) && !/^(return|let|mut|move|else|break|continue|as)$/.test(toks[j - 1].v)) { // Rust macro call name!(..), not `if !(..)`
        const nm = toks[j - 1].v;
        if (!STD_MACROS.has(nm)) fn.calls.push({ name: nm, chain: [], sep: null, line: line(j), argc: 0, ti: i, macro: true });
        return;
      }
      if (!isId(j)) return;
      const name = toks[j].v;
      const chain = [];
      let sep = null, hsep = null, k = j;
      while (k - 1 > sc.lo) {
        const p = toks[k - 1];
        if (p.t !== 'op') break;
        let pv = p.v;
        let q = k - 2;
        if (pv === '.' && v(q) === '!' && v(q - 1) === '!') { q -= 2; } // Kotlin x!!.y()
        if (v(q) === '?' && (pv === '.' || pv === '->')) q--; // x?.y() / $x?->y() split as '?' + separator
        if (v(q) === '!' && (pv === '.' || pv === '?.') && !C.php && (isId(q - 1) || v(q - 1) === ')' || v(q - 1) === ']')) q--; // key!.Where(..) / x!.y()
        if (!SEPS.has(pv) && !(pv === '::' && (C.rust || C.php)) && !(pv === '\\' && C.php)) break;
        if (isId(q) && STMT_KW.has(toks[q].v) || isId(q) && /^(case|let|var|is|as|in|try|await)$/.test(toks[q].v)) { chain.unshift('<expr>'); sep = sep || pv; break; } // Swift implicit member: case .success(..), case let .failure(e)
        if (pv === '.' && toks[q] && toks[q].t === 'op' && !/^[)\]}?!>]$/.test(toks[q].v)) { chain.unshift('<expr>'); sep = sep || pv; break; } // `= .init(..)`, Dart cascades `..add(..)`
        if (isId(q)) { chain.unshift(C.php ? phpName(toks[q].v) : toks[q].v); k = q; sep = sep || pv; hsep = pv; continue; }
        if (v(q) === '>') {
          const lt = C.rust ? looseAngleBack(q, sc.lo) : P.angleBack(toks, q, sc.lo);
          if (lt > sc.lo && isId(lt - 1)) { chain.unshift(toks[lt - 1].v); k = lt - 1; sep = sep || pv; hsep = pv; continue; } // Vec<T>::new(), Array<Int>.init(..)
          if (C.rust && lt > sc.lo + 1 && v(lt - 1) === '::' && isId(lt - 2)) { chain.unshift(toks[lt - 2].v); k = lt - 2; sep = sep || pv; hsep = pv; continue; } // Box::<dyn E>::from(..)
        }
        if (pv === '\\' && C.php) { k--; break; }
        if (v(q) === ')' || v(q) === ']' || v(q) === '}' || toks[q] && toks[q].t === 'str') { chain.unshift('<expr>'); sep = sep || pv; }
        break;
      }
      if (!chain.length) {
        if (name === 'super' || name === 'this' || name === 'base') { fn.calls.push({ name: '<init>', chain: [name === 'base' ? 'super' : name], sep: '.', line: line(j), argc: P.argCount(toks, M, i), ti: i, isSuper: name !== 'this' }); return; }
        if (C.rust ? isKw(name) || /^(mut|const|dyn|impl|unsafe)$/.test(name) : NOT_CALL.has(name)) return; // Rust: assert::<T>(), default(), get(..) are plain functions; *mut () is a type
        if (C.php && (name[0] === '$' || name === 'use' && v(j - 1) === ')')) return; // $callable(..) / function () use ($x)
        if (name === 'async' && id === 'csharp') return; // async (x) => ..
        if (id === 'swift' && (SWIFT_COND.has(name) || /^(private|fileprivate|internal|public|open|nonisolated|unowned)$/.test(name) && (v(i + 1) === 'set' || v(i + 1) === 'safe' || v(i + 1) === 'unsafe'))) return; // #if canImport(UIKit), private(set)
        // `Type name(..) {` inside a body: C# / Dart local functions; other declaration-like `Type name(` are skipped
        const declLike = C.cstyle && k - 1 > sc.lo && isId(k - 1) && !exprKw(k - 1);
        const typedRet = C.cstyle && k - 1 > sc.lo && (v(k - 1) === '>' || v(k - 1) === '?' && (isId(k - 2) || v(k - 2) === '>'));
        if ((declLike || typedRet) && (id === 'csharp' || id === 'dart')) { const r = localFn(i, j, sc); if (r != null) return r; }
        if (declLike) return;
      }
      if (C.php && chain.length === 1 && chain[0] === 'super' && name === '__construct') { fn.calls.push({ name: '<init>', chain: ['super'], sep: '.', line: line(j), argc: P.argCount(toks, M, i), ti: i, isSuper: true }); return; }
      const isNew = v(k - 1) === 'new';
      const call = { name, chain, sep: sep || null, line: line(j), argc: P.argCount(toks, M, i), ti: i, isNew };
      if (C.rust && chain.length && hsep === '::') call.path = true; // a module / type path: crate::x::f(), Vec::<T>::new()
      if (id === 'swift' && M[i] > i + 1) call.labels = P.splitTop(toks, M, i + 1, M[i], false).map(([a]) => (isId(a) && v(a + 1) === ':' ? toks[a].v : '_'));
      fn.calls.push(call);
      // test('name', () { ... }) / test("name") { ... }
      if (C.testCalls && !chain.length && C.testCalls.includes(name) && toks[i + 1] && toks[i + 1].t === 'str') {
        const close = M[i];
        let brace = -1;
        for (let x = i + 2; x < close; x++) if (v(x) === '{' && M[x] > x) { brace = x; break; }
        if (brace < 0 && v(close + 1) === '{' && M[close + 1] > close) brace = close + 1;
        if (brace > 0) pendingTests.set(brace, { name: toks[i + 1].v, at: j });
      }
    }
    /** C# / Dart local function `Type name(params) [where ..] { .. }` / `=> expr;` whose parameter list opens at i.
     *  Returns the index of the body start (the scan continues inside the new function) or null. */
    function localFn(i, nameAt, sc) {
      const close = M[i];
      if (!(close > i)) return null;
      let b = close + 1;
      if (id === 'csharp') while (v(b) === 'where') { b++; while (b < N && v(b) !== '{' && v(b) !== '=>' && v(b) !== ';' && v(b) !== 'where') b++; }
      if (id === 'dart' && (v(b) === 'async' || v(b) === 'sync')) { b++; if (v(b) === '*') b++; }
      const brace = v(b) === '{' && M[b] > b;
      if (!brace && v(b) !== '=>') return null;
      if (id === 'dart' && brace && !(isId(nameAt - 1) || v(nameAt - 1) === '>' || v(nameAt - 1) === '?')) return null;
      const params = parseParams(i);
      let rt = null;
      let r = nameAt - 1;
      if (v(r) === '?') r--;
      if (v(r) === '>') { const lt = P.angleBack(toks, r, Math.max(sc.lo, r - 40)); r = lt > 0 ? lt - 1 : -1; }
      if (r > sc.lo && isId(r) && !/^(void|var|dynamic|async|static)$/.test(toks[r].v)) rt = toks[r].v;
      const fnL = newFn(toks[nameAt].v, nameAt, { params, sig: P.text(src, toks, Math.max(sc.lo + 1, r > 0 ? r : nameAt), close, 160) });
      if (rt && (rt === 'Task' || rt === 'ValueTask' || rt === 'Future') && v(r + 1) === '<' && isId(r + 2)) rt = toks[r + 2].v; // Task<Foo> -> Foo
      if (rt && !PRIMS.has(rt)) fnL.retType = rt;
      if (brace) { pushBody(fnL, b, M[b], true); stmt = b + 1; return b; }
      const e = exprEnd(b + 1);
      if (!fnL.retType) { const et = exprType(b + 1); if (et) fnL.retType = et; }
      pushBody(fnL, b, e, false);
      stmt = e + 1;
      return b;
    }
    /** `{` at i opens the block of a test('name') { .. } / test('name', () { .. }) call: make it a test symbol. */
    function openTest(i) {
      const pt = pendingTests.get(i);
      if (!pt || !(M[i] > i)) return false;
      pendingTests.delete(i);
      const t = newFn(U.truncate(pt.name, 120), pt.at, { kind: 'test', test: true, sig: P.text(src, toks, pt.at, Math.min(pt.at + 4, i), 160) });
      t.qname = (t.parent ? t.parent.qname + '.' : '') + pt.name;
      pushBody(t, i, M[i], true);
      stmt = i + 1;
      return true;
    }
    /** Anonymous class opening at `{` i: Java / Groovy / Scala `new Foo<T>(..) [with Bar] {`, PHP `new class(..) extends A implements B {`,
     *  Kotlin `object : Foo(..), Bar {` -> {bases, at} */
    function anonClass(i) {
      if (!(M[i] > i) || v(i - 1) === ']') return null; // new int[] { .. } is an array
      const jvm = id === 'java' || id === 'groovy' || id === 'scala';
      if (!jvm && id !== 'php' && id !== 'kotlin') return null;
      for (let k = i - 1; k >= Math.max(0, i - 60); k--) {
        const t = toks[k];
        if (t.t === 'op') {
          if ((t.v === ')' || t.v === ']') && M[k] >= 0 && M[k] < k) { k = M[k]; continue; }
          if (t.v === '>') { const lt = P.angleBack(toks, k, Math.max(0, k - 40)); if (lt > 0) { k = lt; continue; } return null; }
          if (t.v === '.' || t.v === ',' || t.v === ':' || t.v === '\\' || t.v === '<') continue;
          return null;
        }
        if (t.t !== 'id') return null;
        if (jvm && t.v === 'new') return k < i - 1 ? { bases: anonBases(k + 1, i), at: k } : null;
        if (id === 'php' && t.v === 'class') return v(k - 1) === 'new' ? { bases: anonBases(k + 1, i), at: k - 1 } : null;
        if (id === 'kotlin' && t.v === 'object') return v(k + 1) === ':' || k === i - 1 ? { bases: anonBases(k + 1, i), at: k } : null;
        if (STMT_KW.has(t.v) || NOT_CALL.has(t.v) && !/^(extends|implements|with)$/.test(t.v)) return null;
        if (C.nl && toks[k + 1].l > t.l && toks[k + 1].t === 'id') return null; // the previous statement (newline-terminated languages)
      }
      return null;
    }
    function anonBases(a, b) { // the type names between a and b: `Foo<T>(..), a.b.Bar with Baz`, `extends A implements B, C`
      const out = [];
      for (let y = a; y < b; y++) {
        if ((v(y) === '(' || v(y) === '[') && M[y] > y) { y = M[y]; continue; }
        if (v(y) === '<') { const g = P.angleFwd(toks, y, b); if (g > 0) { y = g; continue; } }
        if (!isId(y) || /^(extends|implements|with)$/.test(toks[y].v)) continue;
        const q = readQual(y, C.php ? ['\\'] : ['.']);
        if (q.parts.length) { out.push(q.parts[q.parts.length - 1]); y = q.end - 1; }
      }
      return out;
    }
    /** Give the anonymous class at `{` i a type of its own, nested in `owner` (the function or type that creates it). */
    function openAnon(i, anon, owner) {
      const name = '<anonymous' + (anon.bases.length ? ' ' + anon.bases[0] : '') + '>';
      const T = newType('class', name, anon.at, anon.bases, new Set());
      if (owner) { T.parent = owner; T.cls = owner.fieldTypes ? owner : owner.cls || null; T.qname = owner.qname + '.' + name; }
      T.anon = true;
      T.endLine = line(M[i]);
      scopes.push({ kind: 'type', type: T, ns: null, end: M[i] });
      stmt = i + 1;
    }
    function onBrace(i, sc) {
      if (openTest(i)) return;
      const anon = anonClass(i);
      if (anon) { openAnon(i, anon, sc.fn); return; }
      // trailing closures / lambdas: items.map { .. }, runBlocking { .. }, VStack { .. }, Future { .. }
      if (C.trailing && isId(i - 1) && !TRAIL_STOP.has(toks[i - 1].v) && v(i - 2) !== ':' && i - 1 > sc.lo) {
        let ctl = false;
        for (let x = i - 1; x > sc.lo && x >= i - 40; x--) {
          const t = toks[x];
          if (t.l !== toks[i].l) break;
          if (t.t === 'op' && (t.v === ';' || t.v === '{' || t.v === '}')) break;
          if (t.t === 'id' && TRAIL_CTL.has(t.v)) { ctl = true; break; }
        }
        if (!ctl) {
          const chain = [];
          let k = i - 1, sep = null;
          while (k - 2 > sc.lo && SEPS.has(v(k - 1))) {
            if (isId(k - 2)) { chain.unshift(toks[k - 2].v); sep = sep || v(k - 1); k -= 2; continue; }
            if (v(k - 2) === ')' || v(k - 2) === ']' || v(k - 2) === '}') { chain.unshift('<expr>'); sep = sep || v(k - 1); }
            break;
          }
          sc.fn.calls.push({ name: toks[i - 1].v, chain, sep, line: line(i), argc: 1, ti: i, trailing: true });
        }
      }
      // Go / Rust composite literals: Foo{..} / pkg.Foo{..} / Foo { a: 1 } after = ( , return & :
      if ((id === 'go' || id === 'rust') && isId(i - 1)) {
        let k = i - 1;
        const chain = [];
        while (SEPS.has(v(k - 1)) && isId(k - 2)) { chain.unshift(toks[k - 2].v); k -= 2; }
        const p = v(k - 1);
        const name = toks[i - 1].v;
        if (/^[A-Z]/.test(name) && (p === '=' || p === '(' || p === ',' || p === 'return' || p === '&' || p === '[' || p === '{' || p === ':' || p === '=>' || p === '<-' || p === 'Some' || p === 'Ok')) {
          sc.fn.calls.push({ name, chain, sep: chain.length ? (id === 'rust' ? '::' : '.') : null, line: line(i), argc: 0, ti: i, isNew: true, brace: true, path: id === 'rust' && chain.length > 0 });
        }
      }
    }
    /** Typed parameters of a function literal / lambda opening at `(` become locals of the function whose body holds it:
     *  Go `func(cmd *Command)`, PHP `function (Foo $x)` / `fn (Foo $x) =>`, Java `(Foo x) ->`, C# / Dart / Scala `(Foo x) =>`,
     *  Dart `(BuildContext context) { .. }`, Swift `{ (x: Foo) in .. }` */
    function lambdaParams(i, fn) {
      if (!(M[i] > i + 1)) return;
      const p = v(i - 1), after = v(M[i] + 1);
      const lit = p === 'catch' ? true // catch (IOException e) / catch (Exception $e) / catch (e: IOException)
        : id === 'go' ? p === 'func'
        : id === 'php' ? p === 'function' || p === 'fn'
        : id === 'java' ? after === '->'
        : id === 'csharp' || id === 'scala' ? after === '=>'
        : id === 'dart' ? after === '=>' || after === '{' && (p === '(' || p === ',' || p === ':' || p === '=')
        : id === 'swift' ? after === 'in' && p === '{'
        : false;
      if (!lit) return;
      const ps = parseParams(i);
      for (const n of ps.names) {
        const ty = ps.types.get(n);
        const cur = fn.locals.get(n);
        if (ty && !PRIMS.has(ty) && (!cur || cur === 'var' || cur === 'param')) fn.locals.set(n, ty);
        else if (!cur) fn.locals.set(n, 'var');
      }
    }
    function onIdent(i, sc) {
      const t = toks[i];
      const fn = sc.fn;
      P.ident(fn, t.v);
      if (C.rust && (t.v === 'let' || t.v === 'for')) rustBind(i, fn);
      const nx = v(i + 1), pv = v(i - 1);
      // a type declared inside a function body: Swift `actor Delegate: P { .. }`, Java / Kotlin local classes, Rust items in fns
      if (LOCAL_TYPES && C.types[t.v] && isId(i + 1) && pv !== '.' && pv !== '::' && !(t.v === 'enum' && nx === 'class') && fn.qname && (stmt >= i || !isId(i - 1) || MODS.has(toks[i - 1].v) || toks[i - 1].l < t.l)) {
        const before = fm.symbols.length;
        const r = parseType(i, t.v);
        const T = fm.symbols[before];
        if (T && T.fieldTypes && !T.parent) { T.parent = fn; T.qname = fn.qname + '.' + T.name; }
        return r;
      }
      // Rust `impl [Trait for] Type {` inside a function (test helpers implementing Display / Drop ..)
      if (C.rust && t.v === 'impl' && fn.qname && (isId(i + 1) || nx === '<') && (pv === ';' || pv === '{' || pv === '}' || pv === ']' || pv === 'unsafe')) return parseImplBlock(i, 'impl');
      // nested named functions (Kotlin / Rust / Swift / Scala / Go literal-less)
      if ((C.fnKw || []).includes(t.v) && t.v !== 'init' && t.v !== 'subscript' && isId(i + 1) && !(id === 'go')) return parseFnKw(i, true);
      // method references: Foo::bar / ::bar (JVM), Type::method value (Rust), callbacks passed by name
      if (nx === '::' && isId(i + 2) && v(i + 3) !== '(' && v(i + 3) !== '::' && v(i + 3) !== '<' && (id === 'java' || id === 'kotlin' || id === 'groovy' || id === 'rust')) {
        if (id !== 'rust' || /^(Self|[A-Z]\w*)$/.test(t.v)) fn.refs.push({ name: toks[i + 2].v, chain: [t.v], line: t.l, kind: 'ref', ti: i });
      }
      if (pv === '::' && id === 'kotlin' && !isId(i - 2) && v(i - 2) !== '>' && v(i - 2) !== ')' && v(i + 1) !== '(') fn.refs.push({ name: t.v, chain: [], line: t.l, kind: 'ref', ti: i });
      // functions passed / stored / returned by name: f(handler), {Run: handler}, return handler, x = handler, ev += OnClick
      let ve = i + 1; // Rust: a function value with a turbofish, object_drop::<E>
      if (C.rust && nx === '::' && v(i + 2) === '<') { const j = P.angleFwd(toks, i + 2, N); if (j > 0) ve = j + 1; }
      const nv = v(ve);
      const argRef = argStart(i - 1) && (nv === ',' || nv === ')' || C.rust && nv === '}' && pv === ':') && !PRIMS.has(t.v) && !(id === 'go' && v(i - 1) === '(' && v(i - 2) === '.') && !assignTarget(i); // not x.(string), not a, b := f()
      const valRef = !argRef && FN_VALUES && valueStart(i - 1) && valueEnd(ve) && !assignTarget(i) && !(C.rust && /^[A-Z]/.test(t.v));
      if ((argRef || valRef) && !fn.locals.has(t.v.replace(/^\$/, '')) && !NOT_VALUE.test(t.v) && t.v !== '$this' && !isKw(t.v) && !PRIMS.has(t.v)) {
        fn.refs.push({ name: t.v, chain: [], line: t.l, kind: 'maybe', ti: i });
      }
      // bound methods passed as values: mux.HandleFunc("/", s.handleIndex), list.forEach(this.add), button.onTap(widget.save)
      if (C.methodValues && pv === '.' && isId(i - 2) && argStart(i - 3) && (nx === ',' || nx === ')')) {
        fn.refs.push({ name: t.v, chain: [toks[i - 2].v], line: t.l, kind: 'maybe', ti: i });
      }
      // `new Foo` without parentheses (Scala, PHP, C# object initialisers)
      if (t.v === 'new' && C.newKw && isId(i + 1)) {
        const q = readQual(i + 1, C.php ? ['\\'] : ['.']);
        let e = skipAngles(q.end);
        if (q.parts.length && v(e) !== '(' && !PRIMS.has(q.parts[q.parts.length - 1])) {
          if (v(e) === '[') fn.refs.push({ name: q.parts[q.parts.length - 1], chain: q.parts.slice(0, -1), line: t.l, kind: 'ref', ti: i }); // new Foo[n]: an array of Foo, no Foo is built
          else fn.calls.push({ name: q.parts[q.parts.length - 1], chain: q.parts.slice(0, -1), sep: '.', line: t.l, argc: 0, ti: i, isNew: true });
        }
      }
      // result type of functions that leave it out (PHP / Dart / Groovy / untyped Scala): the first `return new Foo(..)` / `return f(..)`
      if (t.v === 'return' && !fn.retType && fn.kind !== 'constructor' && (id === 'php' || id === 'dart' || id === 'groovy' || id === 'scala')) { const rt = exprType(i + 1); if (rt) fn.retType = rt; }
      bindNames(i, fn);
      // typed locals
      localDecl(i, fn);
    }
    /** Names bound without a declaration keyword: untyped lambda parameters (`x => ..`, `x -> ..`, `{ a, b -> ..}`, `{ x in ..}`)
     *  and loop variables (`foreach (var x in xs)`, `for (x in xs)`, `for x in xs`, `for (x <- xs)`, `foreach ($xs as $k => $v)`).
     *  Locals shadow functions / types of the same name and make `x.foo()` an unknown receiver instead of a guess. */
    const LOCAL_TYPES = id === 'swift' || id === 'kotlin' || id === 'java' || id === 'scala' || id === 'rust' || id === 'groovy';
    /** Rust: the names a pattern in tokens a..b-1 binds (`Some(x)`, `Err(e)`, `Foo { a, b: c }`, `(x, y)`, `n @ 1..=9`) become locals */
    const RUST_NOT_BIND = /^(_|ref|mut|box|if|in|true|false|let|move|dyn|impl|as|where|for|self|crate|super)$/;
    function rustPat(a, b, fn) {
      for (let x = a; x < b; x++) {
        const t = toks[x];
        if (t.t !== 'id' || !/^[a-z_]\w*$/.test(t.v) || RUST_NOT_BIND.test(t.v)) continue;
        const n = v(x + 1), p = v(x - 1);
        if (n === '(' || n === '::' || n === '!' || n === '.' || n === '{' || p === '::' || p === '.') continue; // paths, calls, macros
        if (n === ':' && (p === '{' || p === ',')) continue; // Foo { field: pat }: the field name binds nothing
        if (!fn.locals.has(t.v)) fn.locals.set(t.v, 'var');
      }
    }
    /** `let PAT [: T] = ..` / `if let PAT = ..` / `while let PAT = ..` / `for PAT in ..` */
    function rustBind(i, fn) {
      const w = toks[i].v;
      let e = i + 1;
      for (; e < N && e < i + 200; e++) {
        const tv = v(e);
        if ((tv === '(' || tv === '[' || tv === '{' && w === 'let' && isId(e - 1)) && M[e] > e) { e = M[e]; continue; }
        if (w === 'let' ? tv === '=' || tv === ';' || tv === ':' || tv === 'else' || tv === '{' : tv === 'in' || tv === '{' || tv === ';') break;
      }
      rustPat(i + 1, e, fn);
    }
    /** match arm `PAT [if guard] =>` ending at i: bind the pattern's names, drop the function-value guesses made for them */
    function rustArm(i, fn) {
      let a = i - 1;
      for (let guard = 0; a > 0 && guard < 200; guard++) {
        const tv = v(a);
        if ((tv === ')' || tv === ']' || tv === '}') && M[a] >= 0 && M[a] < a) {
          if (tv === '}' && v(M[a] - 1) === '=>') break; // the block of the previous arm
          a = M[a] - 1; continue;
        }
        if (tv === ',' || tv === '{' || tv === ';' || tv === '=>') break;
        a--;
      }
      let e = i;
      for (let x = a + 1; x < i; x++) { if ((v(x) === '(' || v(x) === '[' || v(x) === '{') && M[x] > x) { x = M[x]; continue; } if (v(x) === 'if') { e = x; break; } }
      rustPat(a + 1, e, fn);
      const keep = [];
      while (fn.refs.length && fn.refs[fn.refs.length - 1].ti > a) { const r = fn.refs.pop(); if (!(r.kind === 'maybe' && r.ti < e && fn.locals.get(r.name) === 'var')) keep.push(r); }
      for (let k = keep.length - 1; k >= 0; k--) fn.refs.push(keep[k]);
    }
    /** closure parameters `|a, b: T|` (i = the opening bar) */
    function rustClosure(i, fn) {
      let seg = i + 1, colon = -1;
      for (let x = i + 1; x < N && x < i + 120; x++) {
        const tv = v(x);
        if ((tv === '(' || tv === '[' || tv === '{') && M[x] > x) { x = M[x]; continue; }
        if (tv === '<') { const j = P.angleFwd(toks, x, N); if (j > 0) { x = j; continue; } }
        if (tv === ':' && colon < 0) colon = x;
        if (tv === ',' || tv === '|') { rustPat(seg, colon >= 0 ? colon : x, fn); seg = x + 1; colon = -1; if (tv === '|') return; }
        if (tv === ';' || tv === '}' || tv === '=>') return;
      }
    }
    function bindNames(i, fn) {
      const t = toks[i];
      const nx = v(i + 1), pv = v(i - 1);
      const bind = (n, ty) => { const cur = fn.locals.get(n); if (!cur || (cur === 'var' && ty && ty !== 'var')) fn.locals.set(n, ty || 'var'); };
      if (C.php) {
        if (t.v[0] === '$' && (pv === 'as' || pv === '=>' && v(i - 2)[0] === '$' && v(i - 3) === 'as')) bind(t.v.slice(1), null);
        return;
      }
      const lambda = nx === '=>' ? id === 'csharp' || id === 'scala'
        : nx === '->' ? id === 'java' || id === 'kotlin' || id === 'groovy'
        : nx === 'in' && id === 'swift' ? pv === '{' || pv === ','
        : false;
      if (lambda && /^[a-z_]/.test(t.v) && pv !== '.') {
        bind(t.v, null);
        for (let k = i - 1; v(k) === ',' && isId(k - 1); k -= 2) bind(toks[k - 1].v, null); // { a, b -> }
        return;
      }
      if (nx === 'in' || nx === '<-' || nx === ':' && id === 'java') {
        let k = i - 1, ty = null;
        if (isId(k) && /^(var|val|let|final|const|mut|auto)$/.test(toks[k].v)) k--;
        else if (isId(k) && C.cstyle && v(k - 1) === '(' && !isKw(toks[k].v)) { ty = PRIMS.has(toks[k].v) ? null : toks[k].v; k--; } // foreach (Foo x in xs)
        if (v(k) === '(') k--;
        if (v(k) === 'for' || v(k) === 'foreach') bind(t.v, ty);
      }
    }
    /** Type of the initializer at k: a construction (initType) or `@callee` - the resolver looks up the callee's return type. */
    function exprType(k) {
      const ty = initType(k);
      if (ty) return ty;
      let x = k;
      while (isId(x) && /^(await|try|move)$/.test(toks[x].v) || v(x) === '&' || v(x) === '*' || v(x) === '!' && id === 'swift') x++;
      if (v(x) === '?' && id === 'swift') x++; // try?
      if (!isId(x)) return null;
      const parts = [C.php ? phpName(toks[x].v) : toks[x].v];
      let y = x + 1;
      for (let guard = 0; guard < 8; guard++) {
        if (v(y) === '!' && v(y + 1) === '!') y += 2; // Kotlin x!!.y()
        if (SEPS.has(v(y)) && isId(y + 1)) { parts.push(toks[y + 1].v); y += 2; continue; }
        if (v(y) === '?' && SEPS.has(v(y + 1)) && isId(y + 2)) { parts.push(toks[y + 2].v); y += 3; continue; }
        break;
      }
      if (v(y) === '::' && v(y + 1) === '<') y++; // Rust turbofish
      // a single type argument: GetService<IMediator>(), Substitute.For<IRepo>(), GetComponent<Rigidbody>(), mockk<Api>()
      let typeArg = null;
      if (v(y) === '<' && isId(y + 1)) { const g = P.angleFwd(toks, y, Math.min(N, y + 24)); if (g > y) { const q = readQual(y + 1, ['.']); if (q.end === g && q.parts.length) typeArg = q.parts.join('.'); } }
      y = skipAngles(y);
      if (v(y) !== '(' || !(M[y] > y)) return null;
      const callee = parts[parts.length - 1];
      if (typeArg && GENERIC_GETTERS.test(callee)) return typeArg;
      // a class literal argument: mock(Foo.class), getBean(Foo.class), retrofit.create(Api::class.java), gson.fromJson(s, Foo.class)
      if (CLASS_ARG_GETTERS.test(callee) && (id === 'java' || id === 'kotlin' || id === 'groovy')) {
        for (let x2 = M[y] - 1; x2 > y + 1; x2--) {
          if (v(x2) === 'class' && v(x2 - 1) === '.' && isId(x2 - 2)) return toks[x2 - 2].v;
          if (v(x2) === 'java' && v(x2 - 1) === '.' && v(x2 - 2) === 'class' && v(x2 - 3) === '::' && isId(x2 - 4)) return toks[x2 - 4].v;
          if (v(x2) === 'class' && v(x2 - 1) === '::' && isId(x2 - 2)) return toks[x2 - 2].v;
          if (v(x2) === ',' || v(x2) === '(') break;
        }
      }
      let after = M[y] + 1;
      // keep the type through `?`, `!!`, `.await`, `.unwrap()` / `.expect(..)`
      for (let guard = 0; guard < 4; guard++) {
        if (v(after) === '?' && !(isId(after + 1) && toks[after + 1].l === toks[after].l && v(after + 2) !== '.')) { after++; continue; }
        if (v(after) === '!' && v(after + 1) === '!') { after += 2; continue; }
        if (v(after) === '.' && v(after + 1) === 'await') { after += 2; continue; }
        if (v(after) === '.' && /^(unwrap|expect|unwrap_or_default|unwrap_or|get|orElseThrow|orElse|first|single|Result|GetAwaiter|ConfigureAwait)$/.test(v(after + 1)) && v(after + 2) === '(' && M[after + 2] > after) {
          if (/^(first|single|get)$/.test(v(after + 1))) return null; // element of a collection: unknown
          after = M[after + 2] + 1; continue;
        }
        break;
      }
      const tv = v(after);
      const ends = after >= N || tv === ';' || tv === ')' || tv === ',' || tv === '}' || tv === ']' || toks[after].l > toks[M[y]].l && !(toks[after].t === 'op' && /^(\.|\?\.|::|->)$/.test(tv));
      if (!ends || parts.length > 6) return null;
      return '@' + parts.join('.');
    }
    function initType(k) { // type created by the initializer expression at k: new Foo(..) / Foo(..) / Foo::new(..) / Foo{..} / &Foo{..} / NewFoo(..)
      // qualified results keep their package (`sync.Mutex`, `http.Client`) so the resolver can follow the import
      const qual = (parts) => parts.join('.');
      if (v(k) === 'new' && isId(k + 1)) { const q = readQual(k + 1, C.php ? ['\\'] : ['.']); return q.parts.length ? (C.php ? q.parts[q.parts.length - 1] : qual(q.parts)) : null; }
      if (v(k) === '&') k++;
      if (v(k) === 'await' || v(k) === 'try') k++;
      if (!isId(k)) return null;
      const q = readQual(k, C.rust ? ['::'] : ['.']);
      if (!q.parts.length) return null;
      const last = q.parts[q.parts.length - 1];
      const e = skipAngles(q.end);
      if (C.rust && q.parts.length >= 2 && /^(new|default|with_capacity|from|builder|open|create|init|try_new|try_from)$/.test(last) && v(e) === '(') return qual(q.parts.slice(0, -1));
      if (C.rust && q.parts.length >= 2 && /^[A-Z]/.test(q.parts[q.parts.length - 2]) && (v(e) === '(' || v(e) === '{')) return qual(q.parts.slice(0, -1)); // Kind::B(3)
      if (id === 'go' && /^New[A-Z]/.test(last) && v(e) === '(') return qual(q.parts.slice(0, -1).concat(last.slice(3)));
      // `Foo(..)` constructs only where `new` is optional (Kotlin, Swift, Scala, Dart, Rust tuple structs); `Foo{..}` in Go / Rust
      const ctorCall = v(e) === '(' && (id === 'kotlin' || id === 'swift' || id === 'scala' || id === 'dart' || id === 'rust' || id === 'groovy');
      const lowerQual = q.parts.slice(0, -1).every((p) => /^[a-z_]/.test(p)); // pkg.Foo, not obj.Method
      if (/^[A-Z]/.test(last) && (ctorCall || (v(e) === '{' && (id === 'go' || id === 'rust'))) && !PRIMS.has(last)) return lowerQual && id === 'go' ? qual(q.parts) : last;
      if (id === 'swift' && q.parts.length >= 2 && /^[A-Z]/.test(q.parts[q.parts.length - 2]) && /^(init|shared|default|standard)$/.test(last)) return q.parts[q.parts.length - 2];
      return null;
    }
    function localDecl(i, fn) {
      const t = toks[i];
      const nx = v(i + 1);
      // val / var / let [mut] name [: Type] [= init]
      if (C.varKw && C.varKw.includes(t.v)) {
        let x = i + 1;
        if (v(x) === 'mut' || v(x) === 'val' || v(x) === 'var') x++;
        if (!isId(x)) return;
        if (C.rust && (v(x + 1) === '(' || v(x + 1) === '{' || v(x + 1) === '::')) return; // if let Some(x) = .. / let Foo { a, b } = ..: rustBind has the names
        const name = toks[x].v;
        let ty = null;
        if (v(x + 1) === ':') ty = typeAt(x + 2, x + 12);
        if (!ty) { let e = x + 1; if (v(e) === ':') { while (e < N && v(e) !== '=' && toks[e].l === toks[x].l && e < x + 14) e++; } if (v(e) === '=') ty = exprType(e + 1); }
        fn.locals.set(name, ty || 'var');
        return;
      }
      if (id === 'go') {
        if (nx === ':' && v(i + 2) === '=') { // a := .. / v, err := .. / for i, x := range ..
          const names = [t.v];
          for (let k = i; v(k - 1) === ',' && isId(k - 2); k -= 2) names.push(toks[k - 2].v);
          const ty = exprType(i + 3); // the first name gets the (first) result type
          names.forEach((n, j) => { const p = names.length - 1 - j; if (n !== '_') fn.locals.set(n, (p === 0 ? ty : ty && ty[0] === '@' ? ty + '#' + p : null) || fn.locals.get(n) || 'var'); });
          return;
        }
        if (t.v === 'var' && isId(i + 1)) { const ty = v(i + 2) === '=' ? null : typeAt(i + 2, i + 10); fn.locals.set(toks[i + 1].v, ty || (v(i + 2) === '=' ? exprType(i + 3) : null) || 'var'); }
        else if (nx === '=' && v(i + 2) !== '=' && fn.locals.has(t.v) && fn.locals.get(t.v) === 'var' && pv(i) !== '.' && pv(i) !== ',') { const ty = exprType(i + 2); if (ty) fn.locals.set(t.v, ty); } // x = f() after var x
        return;
      }
      if (id === 'php') {
        if (t.v[0] === '$' && nx === '=' && v(i + 2) !== '=' ) { const ty = exprType(i + 2); fn.locals.set(t.v.slice(1), ty || (fn.locals.get(t.v.slice(1)) || 'var')); }
        return;
      }
      // deconstruction: var (a, b) = F(..) / (var a, var b) = F(..) / let (a, b) = f() / val (a, b) = f() -> a: F's 1st result, b: 2nd ..
      if ((nx === ',' || nx === ')') && (v(i - 1) === '(' || v(i - 1) === ',' || isId(i - 1) && /^(var|let|val|mut)$/.test(toks[i - 1].v) && (v(i - 2) === '(' || v(i - 2) === ','))) {
        let o = i - 1;
        while (o > 0 && v(o) !== '(') o--;
        const close = M[o];
        const lead = v(o - 1);
        if (close > i && v(close + 1) === '=' && v(close + 2) !== '=' && (/^(var|let|val)$/.test(lead) || isId(o + 1) && /^(var|let|val)$/.test(toks[o + 1].v))) {
          const parts = P.splitTop(toks, M, o + 1, close, false);
          const pos = parts.findIndex(([a, b]) => i >= a && i < b);
          const ty = exprType(close + 2);
          if (pos >= 0) fn.locals.set(t.v, ty && ty[0] === '@' ? ty + '#' + pos : 'var');
          return;
        }
      }
      if (C.cstyle && v(i - 1) === '?' && isId(i - 2) && (nx === '=' || nx === ';') && v(i + 2) !== '=' && !exprKw(i - 2) && !isKw(toks[i - 2].v) && (/^[A-Z]/.test(toks[i - 2].v) || PRIMS.has(toks[i - 2].v)) && !isKw(t.v)) { // string? name = .. / Foo? x;
        const ty = toks[i - 2].v;
        fn.locals.set(t.v, PRIMS.has(ty) ? 'var' : ty);
        return;
      }
      if (id === 'csharp' && v(i - 1) === '}' && M[i - 1] >= 0 && M[i - 1] < i - 1 && !isKw(t.v)) { // x is { IsGenericType: true } t / x is Foo { } f
        const o = M[i - 1];
        if (/^(is|case)$/.test(v(o - 1)) || isId(o - 1) && /^(is|case)$/.test(v(o - 2))) { fn.locals.set(t.v, isId(o - 1) && !/^(is|case)$/.test(v(o - 1)) ? toks[o - 1].v : 'var'); return; }
      }
      if (id === 'csharp' && isId(i - 1) && /^(is|case|out)$/.test(v(i - 2)) && !isKw(t.v) && (nx === ')' || nx === ':' || nx === '&&' || nx === '||' || nx === ',' || nx === ';' || nx === 'when')) { // e is Sing s / case Foo f: / out var x
        const ty = toks[i - 1].v;
        fn.locals.set(t.v, ty === 'var' || PRIMS.has(ty) ? 'var' : ty);
        return;
      }
      // C-style: Type name = .. | Type name; | for (Type name : xs) | var name = new Foo(..)
      const VARISH = /^(var|final|dynamic|val|def|let|const|late|auto)$/;
      if ((nx === '=' || nx === ';' || nx === ':' || nx === ',' || nx === ')') && isId(i - 1) && VARISH.test(toks[i - 1].v) && !isKw(t.v)) {
        fn.locals.set(t.v, nx === '=' ? exprType(i + 2) || 'var' : 'var');
      } else if ((nx === '=' || nx === ';' || nx === ':' || nx === ',') && isId(i - 1) && !exprKw(i - 1) && !isKw(t.v)) {
        const p = toks[i - 1].v;
        if (!MODS.has(p) && !isKw(p)) {
          // Outer.Inner name = .. (a qualified type), not obj.field = ..
          const parts = [p];
          for (let k = i - 1; v(k - 1) === '.' && isId(k - 2); k -= 2) parts.unshift(toks[k - 2].v);
          if (parts.length === 1 || /^[A-Z]/.test(p)) fn.locals.set(t.v, PRIMS.has(p) ? 'var' : parts.join('.'));
        }
      } else if ((nx === '=' || nx === ';' || nx === ':') && v(i - 1) === '>' ) { // List<Foo> x = .. / Map.Entry<K, V> e : .. / List<? extends T> xs = ..
        const lt = looseAngleBack(i - 1, Math.max(0, i - 40));
        if (lt > 0 && isId(lt - 1) && /^[A-Z]/.test(toks[lt - 1].v)) { const parts = [toks[lt - 1].v]; for (let k = lt - 1; v(k - 1) === '.' && isId(k - 2); k -= 2) parts.unshift(toks[k - 2].v); fn.locals.set(t.v, PRIMS.has(parts[parts.length - 1]) ? 'var' : parts.join('.')); }
      }
    }
    const pv = (i) => v(i - 1);

    // ---------- declaration level ----------
    /** File / package level variables with a known type (Go `var mu = &sync.Mutex{}`, Kotlin `val log = Logger()`, Rust `static X: Foo`). */
    function fileVar(i) {
      if (typeScope()) return;
      const t = toks[i];
      const kws = id === 'go' ? ['var', 'const'] : id === 'rust' ? ['static', 'const'] : C.varKw || [];
      if (!kws.includes(t.v)) {
        // PHP `$x = new Foo()` at file level, C-style `static Foo x = ..` (Dart top-level `final x = Foo()` goes through varKw)
        if (id === 'php' && t.v[0] === '$' && v(i + 1) === '=' && v(i + 2) !== '=') { const ty = exprType(i + 2); if (ty) fm.varTypes.set(t.v.slice(1), ty); }
        else if (C.cstyle && (v(i + 1) === '=' || v(i + 1) === ';') && isId(i - 1) && !MODS.has(toks[i - 1].v) && !PRIMS.has(toks[i - 1].v) && !STMT_KW.has(toks[i - 1].v) && stmt <= i - 1) {
          const p = toks[i - 1].v;
          const ty = /^(var|final|const|late|dynamic|auto)$/.test(p) ? (v(i + 1) === '=' ? exprType(i + 2) : null) : p;
          if (ty) fm.varTypes.set(t.v, ty);
        }
        return;
      }
      let x = i + 1;
      if (v(x) === 'mut') x++;
      if (!isId(x)) return;
      const name = toks[x].v;
      let ty = null;
      if (v(x + 1) === ':') ty = typeAt(x + 2, x + 14);
      else if (id === 'go' && v(x + 1) !== '=') ty = typeAt(x + 1, x + 12);
      if (!ty) {
        let e = x + 1;
        while (e < N && e < x + 16 && v(e) !== '=' && toks[e].l === toks[x].l) e++;
        if (v(e) === '=') ty = exprType(e + 1);
      }
      fm.varTypes.set(name, ty || null);
    }
    function fieldDecl(i) { // field / property declarations with a type in a type body
      const t = toks[i];
      if (C.varKw && C.varKw.includes(t.v)) pendingAnn = []; // @Published var x / @Inject lateinit var y: annotations end here
      const ts = typeScope();
      if (!ts || !ts.type) { fileVar(i); return; }
      const nx = v(i + 1);
      if (C.varKw && C.varKw.includes(t.v) && isId(i + 1)) {
        let x = i + 1;
        if (v(x) === 'mut' || v(x) === 'val' || v(x) === 'var') x++;
        if (!isId(x)) return;
        let ty = v(x + 1) === ':' ? typeAt(x + 2, x + 12) : null;
        if (!ty) { let e = x + 1; while (e < N && e < x + 14 && v(e) !== '=' && toks[e].l === toks[x].l) e++; if (v(e) === '=') ty = exprType(e + 1); }
        if (ty) ts.type.fieldTypes.set(toks[x].v, ty);
        return;
      }
      if (id === 'rust' && nx === ':' && v(i + 2) !== ':' && (pv(i) === '{' || pv(i) === ',' || pv(i) === 'pub' || pv(i) === ')')) { const ty = typeAt(i + 2, i + 12); if (ty) ts.type.fieldTypes.set(t.v, ty); return; }
      if (id === 'php' && t.v[0] === '$' && (nx === ';' || nx === '=' || nx === ',') && isId(i - 1) && !MODS.has(toks[i - 1].v)) { ts.type.fieldTypes.set(t.v.slice(1), toks[i - 1].v); return; }
      const e0 = C.cstyle && v(i - 1) === '?' && (isId(i - 2) || v(i - 2) === '>') ? i - 1 : i; // Foo? x; / List<Foo>? xs;
      if (C.cstyle && (nx === ';' || nx === '=' || nx === ',') && isId(e0 - 1) && !MODS.has(toks[e0 - 1].v) && !NOT_CALL.has(toks[e0 - 1].v)) {
        let a = e0 - 1;
        while (v(a - 1) === '.' && isId(a - 2)) a -= 2; // CodeBlock.Builder javadoc / java.util.List xs
        const parts = [];
        for (let y = a; y < e0; y += 2) parts.push(toks[y].v);
        if (!(v(a - 1) === '.' || v(a - 1) === '=')) ts.type.fieldTypes.set(t.v, parts.join('.'));
      } else if (C.cstyle && (nx === ';' || nx === '=') && v(e0 - 1) === '>') {
        const lt = looseAngleBack(e0 - 1, Math.max(0, e0 - 40));
        if (lt > 0 && isId(lt - 1)) { const parts = [toks[lt - 1].v]; for (let k = lt - 1; v(k - 1) === '.' && isId(k - 2); k -= 2) parts.unshift(toks[k - 2].v); ts.type.fieldTypes.set(t.v, parts.join('.')); }
      }
    }
    /** Calls made outside functions (field initialisers, top-level script code) go to a pseudo body. */
    let declBody = null;
    function declCall(i) {
      const ts = typeScope();
      // enum constants / variants with arguments: RED(0xff0000), B(u32) - declarations, not calls
      if (ts && ts.type && ts.type.kind === 'enum' && isId(i - 1) && (v(i - 2) === '{' || v(i - 2) === ',' || v(i - 2) === ';' || v(i - 2) === 'case' || (i - 1 === stmt) || toks[i - 2].t === 'op' && v(i - 2) === ')' && toks[i - 1].l > toks[i - 2].l)) return;
      // collect into a scratch body first so files without top-level calls get no `<module>` symbol
      const tmp = { calls: [], refs: [], locals: new Map(), idents: new Set() };
      declBody = { body: true, fn: tmp, end: -1, brace: false, lo: Math.max(0, stmt - 1) };
      onCall(i, declBody);
      if (tmp.calls.length) { const owner = declOwner(); for (const c of tmp.calls) owner.calls.push(c); }
    }

    let maxI = -1;
    for (let i = 0; i < N; i++) {
      if (i <= maxI) i = maxI + 1; // a handler never moves the scan backwards (no endless loops on odd code)
      if (i >= N) break;
      maxI = i;
      let sc = top();
      // close finished scopes
      while (sc && sc !== scopes[0] && i > sc.end) { scopes.pop(); sc = top(); stmt = i; }
      const t = toks[i];
      if (sc.body) {
        if (sc.brace && i === sc.end) { scopes.pop(); stmt = i + 1; continue; }
        if (t.t === 'op') {
          if (t.v === '(') { lambdaParams(i, sc.fn); const r = onCall(i, sc); if (typeof r === 'number' && r > i) i = r; }
          else if (t.v === '{') onBrace(i, sc);
          else if (t.v === '!' && C.macros && (v(i + 1) === '[' || v(i + 1) === '{') && isId(i - 1) && !STD_MACROS.has(toks[i - 1].v)) sc.fn.calls.push({ name: toks[i - 1].v, chain: [], sep: null, line: t.l, argc: 0, ti: i, macro: true });
          else if (t.v === '@' && C.ann && isId(i + 1)) { /* annotations on locals / lambdas */ }
          else if (t.v === '#' && C.rustAttrs && (v(i + 1) === '[' || v(i + 1) === '!' && v(i + 2) === '[')) { const o = v(i + 1) === '[' ? i + 1 : i + 2; if (M[o] > o) i = M[o]; } // #[cfg(..)] on statements / fields / arms
          else if (t.v === '=>' && C.rust) rustArm(i, sc.fn);
          else if (t.v === '|' && C.rust && /^(\(|,|=|move|\{|return|=>|;|\[|:)$/.test(v(i - 1))) rustClosure(i, sc.fn);
        } else if (t.t === 'id') {
          const r = onIdent(i, sc);
          if (typeof r === 'number' && r > i) i = r;
        } else if (t.t === 'str') {
          P.maybeFileRef(fm, t.v, t.l);
          // PHP callables: [$this, 'method'], [self::class, 'method'], [Foo::class, 'method']
          if (C.php && v(i - 1) === ',' && /^[\w]+$/.test(t.v) && v(i + 1) === ']') {
            if (v(i - 2) === '$this' && v(i - 3) === '[') sc.fn.refs.push({ name: t.v, chain: ['this'], line: t.l, kind: 'ref', ti: i });
            else if (v(i - 2) === 'class' && v(i - 3) === '::' && isId(i - 4) && v(i - 5) === '[') sc.fn.refs.push({ name: t.v, chain: [phpName(toks[i - 4].v)], line: t.l, kind: 'ref', ti: i });
          }
        }
        continue;
      }
      // ---- declaration level ----
      // newline-terminated languages: a new line starts a new statement unless the previous line continues
      if (C.nl && i > stmt && t.l > toks[i - 1].l) {
        const pt = toks[i - 1];
        const cont = pt.t === 'op' && /^(\.|\?\.|,|=|:|\(|\[|->|=>|&&|\|\||\+|-|\*|\/|<|\?|::|@)$/.test(pt.v);
        const contNext = t.t === 'op' && /^(\.|\?\.|:|=|->|=>|&&|\|\||\)|\]|::)$/.test(t.v);
        if (!cont && !contNext) stmt = i;
      }
      if (t.t === 'op') {
        switch (t.v) {
          case ';': stmt = i + 1; pendingAnn = []; continue;
          case '}': stmt = i + 1; pendingAnn = []; if (sc !== scopes[0] && i >= sc.end) scopes.pop(); continue;
          case '@':
            if (C.ann && isId(i + 1)) {
              if (v(i + 1) === 'interface' && id === 'java') { i = parseType(i + 1, 'interface'); continue; }
              const e = readAnnotation(i);
              if (stmt === i) stmt = e;
              i = e - 1;
              continue;
            }
            break;
          case '#':
            if ((C.rustAttrs || C.php) && (v(i + 1) === '[' || (C.rustAttrs && v(i + 1) === '!' && v(i + 2) === '['))) { // Rust #[..] / #![..], PHP 8 #[Attr(..)]
              const open = v(i + 1) === '[' ? i + 1 : i + 2;
              const e = readAttrList(open);
              if (open === i + 2) pendingAnn = []; // inner attribute #![..] applies to the module
              i = e; stmt = i + 1;
              continue;
            }
            break;
          case '[':
            if (C.attrs && stmt === i && M[i] > i) { i = readAttrList(i); stmt = i + 1; continue; }
            break;
          case '(':
            if (C.cstyle && (sc.kind === 'type' || sc.kind === 'file' || sc.kind === 'ns' || sc.kind === 'block')) {
              const r = tryCDecl(i);
              if (r >= 0) { i = r; continue; }
            }
            declCall(i);
            if (M[i] > i) { /* keep scanning inside: lambdas in initialisers still make calls */ }
            continue;
          case '{': {
            if (openTest(i)) continue;
            const anon = anonClass(i); // private Runnable r = new Runnable() { .. } / val x = object : Foo { .. }
            if (anon) { const ts = typeScope(); openAnon(i, anon, ts && ts.type ? ts.type : null); continue; }
            if ((C.props || id === 'dart') && isId(i - 1)) { const r = tryProperty(i); if (r >= 0) { i = r; continue; } }
            // unknown block at declaration level: Kotlin init {}, static {}, namespaces with braces, Rust mod x {}, extern blocks
            const close = M[i];
            if (close > i) {
              const kwPrev = v(i - 1);
              if (sc.kind === 'type') {
                // computed property (Swift / Kotlin / Scala `var x: T {`), compact record constructor (`Point {`),
                // initialiser blocks (`{ .. }`, `static { .. }`, `init { .. }`), enum constant bodies, event accessors
                let fn = null;
                let x = stmt;
                while (x < i && isId(x) && MODS.has(toks[x].v) && !(C.varKw || []).includes(toks[x].v)) x++;
                if ((C.varKw || []).includes(v(x)) && isId(x + 1) && x + 1 < i) {
                  fn = newFn(toks[x + 1].v, x + 1, { kind: 'property', mods: modsBefore(x), sig: P.text(src, toks, stmt, i - 1, 160) });
                  const pty = v(x + 2) === ':' ? typeAt(x + 3, i) : null;
                  if (pty && sc.type) sc.type.fieldTypes.set(toks[x + 1].v, pty);
                } else if (sc.type && kwPrev === sc.type.name && i - 1 >= stmt && C.ctorSameName) fn = newFn(sc.type.name, i - 1, { kind: 'constructor', mods: modsBefore(i - 1) });
                if (fn) { pushBody(fn, i, close, true); stmt = i + 1; continue; }
                scopes.push({ body: true, fn: declOwner(), end: close, brace: true, lo: i });
              } else if (kwPrev === 'init' || kwPrev === 'static') {
                scopes.push({ body: true, fn: declOwner(), end: close, brace: true, lo: i });
              } else scopes.push({ kind: 'block', ns: null, type: null, end: close });
            }
            stmt = i + 1;
            continue;
          }
          case '=>':
            if ((C.props || id === 'dart') && isId(i - 1)) { const r = tryProperty(i); if (r >= 0) { i = r; continue; } }
            break;
          case '!':
            if (C.macros && isId(i - 1) && toks[i - 1].v === 'macro_rules' && isId(i + 1)) {
              const m = P.newSym(fm, { name: toks[i + 1].v, qname: toks[i + 1].v, kind: 'macro', line: t.l, endLine: t.l, doc: P.doc(src, comments, t.l) });
              const open = i + 2;
              if ((v(open) === '{' || v(open) === '(') && M[open] > open) { m.endLine = line(M[open]); i = M[open]; }
              stmt = i + 1;
              continue;
            }
            if (C.macros && isId(i - 1) && (v(i + 1) === '(' || v(i + 1) === '{' || v(i + 1) === '[') && !STD_MACROS.has(toks[i - 1].v)) { // macro invocation at item level
              const owner = declOwner();
              owner.calls.push({ name: toks[i - 1].v, chain: [], sep: null, line: t.l, argc: 0, ti: i, macro: true });
              if (M[i + 1] > i) { i = M[i + 1]; stmt = i + 1; }
              continue;
            }
            break;
          default: break;
        }
        continue;
      }
      if (t.t === 'str') { P.maybeFileRef(fm, t.v, t.l); continue; }
      if (t.t !== 'id') continue;
      const w = t.v;
      // function values in package-level initialisers: var hook = preExecHook, FuncMap{"x": fn}, static F: fn() = f.
      // Kept aside: the resolver's prepare step gives them to `<module>` only if such a function exists.
      if ((id === 'go' || id === 'rust' || id === 'dart' || id === 'swift') && !typeScope() && !NOT_VALUE.test(w) && !NOT_CALL.has(w) && !(C.fnKw || []).includes(w) && v(i - 1) !== '.'
        && (valueStart(i - 1) && valueEnd(i + 1) || id === 'go' && argStart(i - 1) && (v(i + 1) === ',' || v(i + 1) === ')'))) {
        (fm.declRefs || (fm.declRefs = [])).push({ name: w, chain: [], line: t.l, kind: 'maybe', ti: i });
      }
      // package / namespace
      if (C.pkgKw && w === C.pkgKw && (stmt === i || i === 0 || modsBefore(i).size === 0)) {
        const q = readQual(i + 1, ['.']);
        if (q.parts.length) { pkg = q.parts; if (!fm.pkg) fm.pkg = q.parts.join('.'); scopes[0].ns = pkg; }
        if (v(q.end) === '{' && M[q.end] > q.end) { scopes.push({ kind: 'ns', ns: q.parts, type: null, end: M[q.end] }); i = q.end; stmt = i + 1; continue; }
        i = q.end - 1; stmt = q.end;
        continue;
      }
      if (C.nsKw && w === C.nsKw) {
        const q = readQual(i + 1, C.php ? ['\\'] : ['.']);
        if (!fm.pkg && q.parts.length) fm.pkg = q.parts.join(C.php ? '\\' : '.');
        if (v(q.end) === '{' && M[q.end] > q.end) { scopes.push({ kind: 'ns', ns: nsOf().concat(q.parts), type: null, end: M[q.end] }); i = q.end; stmt = i + 1; continue; }
        fileNs = q.parts; scopes[0].ns = q.parts; pkg = q.parts;
        i = q.end; stmt = i + 1;
        continue;
      }
      if (C.impKw.includes(w) && (stmt === i || modsBefore(i).size > 0 || w !== 'use' || id === 'rust' || id === 'php') && !(id === 'swift' && v(i - 1) === '.')) {
        if (!(id === 'kotlin' || id === 'java' || id === 'scala' || id === 'groovy') || stmt === i || C.nl) {
          const e = parseImport(i);
          pendingAnn = [];
          i = Math.max(i, e); stmt = i + 1;
          continue;
        }
      }
      if (w === 'mod' && C.rust && isId(i + 1)) {
        if (v(i + 2) === ';') { fm.mods.push({ name: toks[i + 1].v, line: t.l, pathAttr: pendingAnn.find((a) => /^path/.test(a)) || null }); pendingAnn = []; i += 2; stmt = i + 1; continue; }
        if (v(i + 2) === '{' && M[i + 2] > i) { const isTests = pendingAnn.some((a) => /cfg/.test(a)) && toks[i + 1].v === 'tests'; pendingAnn = []; scopes.push({ kind: 'ns', ns: nsOf().concat(toks[i + 1].v), type: null, end: M[i + 2], tests: isTests }); i += 2; stmt = i + 1; continue; }
      }
      if (w === 'type' && id === 'go') { i = parseGoType(i); stmt = i + 1; continue; }
      if ((w === 'impl' && C.rust) || (w === 'extension' && (id === 'swift' || id === 'dart'))) { i = parseImplBlock(i, w); continue; }
      if (w === 'class' && C.types.class && (v(i - 1) === 'enum' || v(i - 1) === 'annotation') && isId(i + 1)) { i = parseType(i, v(i - 1) === 'enum' ? 'enum' : 'class'); continue; }
      if (C.types[w] && !(w === 'enum' && v(i + 1) === 'class') && !(w === 'object' && id === 'kotlin' && v(i - 1) === '=') && v(i - 1) !== '.' && v(i - 1) !== '::') {
        // Kotlin `data class`, `sealed interface`, Scala `case class`: the keyword is the type word
        if (isId(i + 1) || (w === 'object' && v(i - 1) === 'companion')) { i = parseType(i, w); continue; }
      }
      if (w === 'typealias' || (w === 'type' && (id === 'scala' || id === 'rust' || id === 'swift'))) {
        if (isId(i + 1)) {
          const s = newType('type', toks[i + 1].v, i, [], modsBefore(i)); const e = lineEnd(i); s.endLine = line(e);
          let eq = i + 2;
          if (v(eq) === '<') { const j = P.angleFwd(toks, eq, N); eq = j > 0 ? j + 1 : eq; }
          if (v(eq) === '=') { let a = eq + 1; if (v(a) === '::') a++; const q = readQual(a, C.rust ? ['::'] : ['.']); if (q.parts.length) s.aliasOf = q.parts.join('.'); }
          i = e; stmt = i + 1; continue;
        }
      }
      if (C.fnKw && C.fnKw.includes(w) && (isId(i + 1) || v(i + 1) === '(' || v(i + 1) === '<' || v(i + 1) === '&' || w === 'init' || w === 'deinit')) {
        if (w === 'func' && id === 'go' && v(i + 1) === '(' && !(M[i + 1] > i && isId(M[i + 1] + 1))) { /* func literal */ }
        else if (!(w === 'def' && id === 'groovy' && !(isId(i + 1) && v(i + 2) === '('))) {
          if (!(w === 'init' && v(i + 1) !== '(' && v(i + 1) !== '?' && v(i + 1) !== '!' && v(i + 1) !== '<') && !(w === 'deinit' && v(i + 1) !== '{')) {
            i = parseFnKw(i, false);
            continue;
          }
        }
      }
      // Groovy / Spock: def "feature name"() { .. }
      if (id === 'groovy' && w === 'def' && toks[i + 1] && toks[i + 1].t === 'str' && v(i + 2) === '(') {
        const body = findBody(M[i + 2] + 1, true);
        const fn = newFn(toks[i + 1].v, i, { kind: 'test', test: true, mods: new Set() });
        if (body.kind === 'brace') { pushBody(fn, body.at, M[body.at], true); i = body.at; stmt = i + 1; }
        continue;
      }
      fieldDecl(i);
    }
    // Rust: functions inside `mod tests` are tests even without #[test]; Kotlin/Scala/Swift test classes
    for (const s of fm.symbols) {
      if (s.kind === 'test' && !s.isTest) s.isTest = true;
    }
    return fm;
  }

  const reg = (id, name, short, color, exts, extra) => P.register(Object.assign({ id, name, short, color, exts, tok: CFG[id].tok, parse: (fm, src) => parseClike(fm, src, id) }, extra || {}));
  reg('java', 'Java', 'JAVA', '#b07219', ['.java']);
  reg('kotlin', 'Kotlin', 'KT', '#A97BFF', ['.kt', '.kts']);
  reg('scala', 'Scala', 'SCALA', '#c22d40', ['.scala', '.sc']);
  reg('groovy', 'Groovy', 'GR', '#4298b8', ['.groovy', '.gradle', '.gvy']);
  reg('csharp', 'C#', 'C#', '#178600', ['.cs', '.csx']);
  reg('go', 'Go', 'GO', '#00ADD8', ['.go']);
  reg('rust', 'Rust', 'RS', '#dea584', ['.rs']);
  reg('swift', 'Swift', 'SWIFT', '#F05138', ['.swift']);
  reg('dart', 'Dart', 'DART', '#00B4AB', ['.dart']);
  reg('php', 'PHP', 'PHP', '#4F5D95', ['.php', '.phtml', '.php8', '.php7', '.inc']);
  P.parseClike = parseClike;
  P.CLIKE = CFG;
})(typeof window !== 'undefined' ? window : globalThis);
