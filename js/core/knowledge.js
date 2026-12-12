/* GitFiler - knowledge base: standard libraries, builtins and well-known third-party libraries,
 * used to classify every import / namespace / call that does not resolve inside the repo. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const set = (s) => new Set(s.split(/\s+/).filter(Boolean));

  const K = GF.know = {};

  // ---------------- Python ----------------
  K.PY_STDLIB = set(`abc aifc argparse array ast asynchat asyncio asyncore atexit audioop base64 bdb binascii bisect builtins bz2 cProfile
    calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall concurrent configparser contextlib contextvars
    copy copyreg crypt csv ctypes curses dataclasses datetime dbm decimal difflib dis distutils doctest email encodings ensurepip enum
    errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc genericpath getopt getpass gettext glob graphlib grp
    gzip hashlib heapq hmac html http idlelib imaplib imghdr imp importlib inspect io ipaddress itertools json keyword lib2to3 linecache
    locale logging lzma mailbox mailcap marshal math mimetypes mmap modulefinder msilib msvcrt multiprocessing netrc nis nntplib nt ntpath
    nturl2path numbers opcode operator optparse os ossaudiodev pathlib pdb pickle pickletools pipes pkgutil platform plistlib poplib posix
    posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc pydoc_data pyexpat queue quopri random re readline reprlib resource
    rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtpd smtplib sndhdr socket socketserver spwd sqlite3
    sre_compile sre_constants sre_parse ssl stat statistics string stringprep struct subprocess sunau symtable sys sysconfig syslog
    tabnanny tarfile telnetlib tempfile termios textwrap this threading time timeit tkinter token tokenize tomllib trace traceback
    tracemalloc tty turtle turtledemo types typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser winreg
    winsound wsgiref xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo __future__ typing_extensions _thread`);
  K.PY_BUILTINS = set(`abs aiter all anext any ascii bin bool breakpoint bytearray bytes callable chr classmethod compile complex delattr
    dict dir divmod enumerate eval exec exit filter float format frozenset getattr globals hasattr hash help hex id input int isinstance
    issubclass iter len list locals map max memoryview min next object oct open ord pow print property quit range repr reversed round set
    setattr slice sorted staticmethod str sum super tuple type vars zip Exception ValueError TypeError KeyError IndexError RuntimeError
    AssertionError AttributeError NotImplementedError StopIteration OSError IOError FileNotFoundError ImportError ZeroDivisionError
    PermissionError TimeoutError KeyboardInterrupt SystemExit ArithmeticError LookupError NameError UnicodeDecodeError UnicodeEncodeError
    RecursionError OverflowError MemoryError BaseException Warning DeprecationWarning UserWarning`);
  K.PY_DISPLAY = {
    cv2: 'OpenCV', sklearn: 'scikit-learn', skimage: 'scikit-image', PIL: 'Pillow', yaml: 'PyYAML', bs4: 'BeautifulSoup',
    dateutil: 'python-dateutil', dotenv: 'python-dotenv', attr: 'attrs', jwt: 'PyJWT', serial: 'pyserial', usb: 'pyusb',
    Crypto: 'PyCryptodome', OpenSSL: 'pyOpenSSL', google: 'Google libs', mpl_toolkits: 'matplotlib', tf: 'TensorFlow',
    tensorflow: 'TensorFlow', torch: 'PyTorch', torchvision: 'torchvision', np: 'numpy', pd: 'pandas', sqlalchemy: 'SQLAlchemy',
    pytest: 'pytest', fastapi: 'FastAPI', flask: 'Flask', django: 'Django', pydantic: 'Pydantic', jax: 'JAX', scipy: 'SciPy',
    numpy: 'NumPy', pandas: 'pandas', matplotlib: 'Matplotlib', seaborn: 'seaborn', plotly: 'Plotly', requests: 'Requests',
    pvlib: 'pvlib', numba: 'Numba', sympy: 'SymPy', networkx: 'NetworkX', tqdm: 'tqdm', click: 'Click', typer: 'Typer',
    rich: 'Rich', aiohttp: 'aiohttp', httpx: 'HTTPX', boto3: 'boto3', botocore: 'botocore', transformers: 'Transformers',
    gym: 'Gym', gymnasium: 'Gymnasium', wx: 'wxPython', PyQt5: 'PyQt5', PyQt6: 'PyQt6', PySide6: 'PySide6', kivy: 'Kivy',
    pygame: 'pygame', h5py: 'h5py', xarray: 'xarray', polars: 'Polars', pyarrow: 'PyArrow', lxml: 'lxml', openai: 'OpenAI',
    anthropic: 'Anthropic SDK', langchain: 'LangChain', celery: 'Celery', redis: 'redis-py', pymongo: 'PyMongo', psycopg2: 'psycopg2',
  };

  // ---------------- JavaScript / TypeScript ----------------
  K.NODE_BUILTINS = set(`assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain
    events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder
    sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib test sqlite sea`);
  K.JS_GLOBALS = set(`console Math JSON Object Array Promise Number String Boolean Symbol Map Set WeakMap WeakSet Date RegExp Error
    TypeError RangeError SyntaxError parseInt parseFloat isNaN isFinite setTimeout clearTimeout setInterval clearInterval
    requestAnimationFrame cancelAnimationFrame fetch structuredClone queueMicrotask encodeURIComponent decodeURIComponent encodeURI
    decodeURI document window globalThis navigator location history localStorage sessionStorage alert confirm prompt require
    Reflect Proxy BigInt Intl URL URLSearchParams Blob File FileReader FormData Headers Request Response AbortController
    TextEncoder TextDecoder Uint8Array Int32Array Float32Array Float64Array ArrayBuffer DataView Worker WebSocket EventSource
    performance crypto atob btoa process Buffer __dirname __filename module exports describe it test expect beforeEach afterEach
    beforeAll afterAll jest vi`);

  // ---------------- C / C++ ----------------
  K.C_STD_HEADERS = set(`assert.h complex.h ctype.h errno.h fenv.h float.h inttypes.h iso646.h limits.h locale.h math.h setjmp.h
    signal.h stdalign.h stdarg.h stdatomic.h stdbit.h stdbool.h stdckdint.h stddef.h stdint.h stdio.h stdlib.h stdnoreturn.h
    string.h tgmath.h threads.h time.h uchar.h wchar.h wctype.h`);
  K.CPP_STD_HEADERS = set(`algorithm any array atomic barrier bit bitset cassert ccomplex cctype cerrno cfenv cfloat charconv chrono
    cinttypes ciso646 climits clocale cmath codecvt compare complex concepts condition_variable coroutine csetjmp csignal cstdalign
    cstdarg cstdbool cstddef cstdint cstdio cstdlib cstring ctgmath ctime cuchar cwchar cwctype deque exception execution expected
    filesystem flat_map flat_set format forward_list fstream functional future generator initializer_list iomanip ios iosfwd iostream
    istream iterator latch limits list locale map mdspan memory memory_resource mutex new numbers numeric optional ostream print queue
    random ranges ratio regex scoped_allocator semaphore set shared_mutex source_location span spanstream sstream stack stacktrace
    stdexcept stdfloat stop_token streambuf string string_view strstream syncstream system_error thread tuple type_traits typeindex
    typeinfo unordered_map unordered_set utility valarray variant vector version`);
  K.POSIX_HEADERS = set(`unistd.h pthread.h fcntl.h dirent.h dlfcn.h netdb.h poll.h termios.h semaphore.h sched.h spawn.h syslog.h
    glob.h regex.h strings.h getopt.h pwd.h grp.h libgen.h fnmatch.h ifaddrs.h err.h execinfo.h sysexits.h utime.h aio.h mqueue.h
    langinfo.h iconv.h ftw.h utmp.h wordexp.h`);
  K.WIN_HEADERS = set(`windows.h winsock2.h ws2tcpip.h tchar.h conio.h direct.h io.h process.h shlobj.h objbase.h winbase.h
    windef.h winuser.h wininet.h shellapi.h commctrl.h d3d11.h d3d12.h dxgi.h comdef.h atlbase.h intrin.h malloc.h crtdbg.h
    shlwapi.h psapi.h tlhelp32.h winreg.h mmsystem.h`);
  // header prefix (first path component, lowercased) -> library display name
  K.CPP_LIBS = {
    eigen: 'Eigen', unsupported: 'Eigen', boost: 'Boost', pybind11: 'pybind11', nanobind: 'nanobind', gtest: 'GoogleTest',
    gmock: 'GoogleTest', doctest: 'doctest', catch2: 'Catch2', 'catch.hpp': 'Catch2', fmt: 'fmt', spdlog: 'spdlog',
    nlohmann: 'nlohmann/json', opencv2: 'OpenCV', opencv: 'OpenCV', gl: 'OpenGL', glfw: 'GLFW', glad: 'glad', glew: 'GLEW',
    'glm': 'GLM', sdl2: 'SDL2', sdl: 'SDL', sdl3: 'SDL3', vulkan: 'Vulkan', curl: 'libcurl', openssl: 'OpenSSL', 'zlib.h': 'zlib',
    json: 'JsonCpp', 'yaml-cpp': 'yaml-cpp', tinyxml2: 'TinyXML-2', 'tinyxml2.h': 'TinyXML-2', 'pugixml.hpp': 'pugixml',
    rapidjson: 'RapidJSON', cereal: 'cereal', google: 'Google libs', grpcpp: 'gRPC', grpc: 'gRPC', absl: 'Abseil', folly: 'Folly',
    tbb: 'oneTBB', oneapi: 'oneAPI', 'omp.h': 'OpenMP', 'mpi.h': 'MPI', cuda: 'CUDA', 'cuda.h': 'CUDA', 'cuda_runtime.h': 'CUDA',
    'cuda_runtime_api.h': 'CUDA', cublas_v2: 'cuBLAS', 'cublas_v2.h': 'cuBLAS', 'cufft.h': 'cuFFT', thrust: 'Thrust', cub: 'CUB',
    torch: 'LibTorch', aten: 'LibTorch', c10: 'LibTorch', tensorflow: 'TensorFlow', benchmark: 'Google Benchmark',
    'range': 'range-v3', imgui: 'Dear ImGui', 'imgui.h': 'Dear ImGui', assimp: 'Assimp', bullet: 'Bullet', box2d: 'Box2D',
    sfml: 'SFML', 'raylib.h': 'raylib', 'lua.h': 'Lua', 'lua.hpp': 'Lua', 'lauxlib.h': 'Lua', 'lualib.h': 'Lua', 'python.h': 'CPython',
    'jni.h': 'JNI', 'node.h': 'Node.js', 'napi.h': 'node-addon-api', 'node_api.h': 'Node-API', 'v8.h': 'V8', qt: 'Qt',
    qtcore: 'Qt', qtgui: 'Qt', qtwidgets: 'Qt', qtnetwork: 'Qt', qtqml: 'Qt', qtquick: 'Qt', 'gsl': 'GSL', armadillo: 'Armadillo',
    'armadillo': 'Armadillo', 'fftw3.h': 'FFTW', 'hdf5.h': 'HDF5', 'h5cpp.h': 'HDF5', 'netcdf.h': 'NetCDF', 'sqlite3.h': 'SQLite',
    'mysql.h': 'MySQL', 'libpq-fe.h': 'libpq', 'png.h': 'libpng', 'jpeglib.h': 'libjpeg', 'stb_image.h': 'stb', 'stb_image_write.h': 'stb',
    'ft2build.h': 'FreeType', 'portaudio.h': 'PortAudio', 'al.h': 'OpenAL', 'zmq.h': 'ZeroMQ', 'zmq.hpp': 'ZeroMQ', 'uv.h': 'libuv',
    asio: 'Asio', 'asio.hpp': 'Asio', 'ros': 'ROS', 'rclcpp': 'ROS 2', 'pcl': 'PCL', 'ceres': 'Ceres Solver', 'gtsam': 'GTSAM',
    'mujoco': 'MuJoCo', 'arrow': 'Apache Arrow', 'llvm': 'LLVM', 'clang': 'Clang', 'magic_enum.hpp': 'magic_enum', 'cxxopts.hpp': 'cxxopts',
    'cli11': 'CLI11', 'argparse': 'argparse', 'sol': 'sol2', 'entt': 'EnTT', 'kokkos_core.hpp': 'Kokkos', 'petsc.h': 'PETSc',
    'mkl.h': 'Intel MKL', 'cblas.h': 'BLAS', 'lapacke.h': 'LAPACK', 'openblas_config.h': 'OpenBLAS', 'xtensor': 'xtensor',
  };
  // namespaces -> library
  K.CPP_NAMESPACES = {
    std: 'C++ Standard Library', Eigen: 'Eigen', boost: 'Boost', pybind11: 'pybind11', py: 'pybind11', nb: 'nanobind',
    nanobind: 'nanobind', testing: 'GoogleTest', doctest: 'doctest', Catch: 'Catch2', fmt: 'fmt', spdlog: 'spdlog',
    nlohmann: 'nlohmann/json', cv: 'OpenCV', glm: 'GLM', sf: 'SFML', torch: 'LibTorch', at: 'LibTorch', c10: 'LibTorch',
    tbb: 'oneTBB', absl: 'Abseil', folly: 'Folly', google: 'Google libs', grpc: 'gRPC', thrust: 'Thrust', cub: 'CUB',
    asio: 'Asio', ImGui: 'Dear ImGui', YAML: 'yaml-cpp', Json: 'JsonCpp', rapidjson: 'RapidJSON', tinyxml2: 'TinyXML-2',
    pugi: 'pugixml', cereal: 'cereal', arma: 'Armadillo', ceres: 'Ceres Solver', rclcpp: 'ROS 2', ros: 'ROS', pcl: 'PCL',
    llvm: 'LLVM', clang: 'Clang', sol: 'sol2', entt: 'EnTT', Kokkos: 'Kokkos', xt: 'xtensor', ranges: 'range-v3', Qt: 'Qt',
    benchmark: 'Google Benchmark', arrow: 'Apache Arrow', mujoco: 'MuJoCo', gtsam: 'GTSAM', CLI: 'CLI11', cxxopts: 'cxxopts',
  };
  // macro prefixes -> library
  K.CPP_MACRO_PREFIX = [
    [/^PYBIND11_/, 'pybind11'], [/^NB_/, 'nanobind'], [/^BOOST_/, 'Boost'], [/^Q_|^QT_|^SIGNAL$|^SLOT$|^emit$/, 'Qt'],
    [/^GTEST_|^TEST$|^TEST_F$|^TEST_P$|^EXPECT_|^ASSERT_|^INSTANTIATE_TEST/, 'GoogleTest'], [/^DOCTEST_/, 'doctest'],
    [/^CATCH_|^SECTION$|^SCENARIO$|^GIVEN$|^WHEN$|^THEN$/, 'Catch2'], [/^SPDLOG_/, 'spdlog'], [/^FMT_/, 'fmt'], [/^EIGEN_/, 'Eigen'],
    [/^CUDA_|^__global__$/, 'CUDA'], [/^GL_/, 'OpenGL'], [/^BENCHMARK/, 'Google Benchmark'], [/^IMGUI_/, 'Dear ImGui'],
    [/^NLOHMANN_/, 'nlohmann/json'], [/^ABSL_/, 'Abseil'], [/^LOG$|^CHECK_EQ$|^DCHECK/, 'glog'],
  ];
  K.TEST_MACROS = set('TEST_CASE CHECK REQUIRE CHECK_FALSE REQUIRE_FALSE CHECK_THROWS CHECK_THROWS_AS CHECK_NOTHROW REQUIRE_THROWS REQUIRE_THROWS_AS REQUIRE_NOTHROW SUBCASE TEST_SUITE CHECK_EQ CHECK_NE CHECK_LT CHECK_GT CHECK_LE CHECK_GE REQUIRE_EQ CHECK_MESSAGE REQUIRE_MESSAGE WARN INFO CAPTURE FAIL MESSAGE TEMPLATE_TEST_CASE SECTION TEST_CASE_METHOD');
  // std:: name -> header (common subset, for per-header filtering)
  K.STD_HEADER_OF = (function () {
    const map = Object.create(null);
    const add = (hdr, names) => names.split(/\s+/).forEach((n) => { if (n) map[n] = hdr; });
    add('cmath', 'abs fabs sqrt cbrt pow exp exp2 expm1 log log2 log10 log1p sin cos tan asin acos atan atan2 sinh cosh tanh asinh acosh atanh floor ceil round lround trunc fmod remainder hypot isfinite isnan isinf signbit copysign fma fmin fmax erf erfc tgamma lgamma nextafter ldexp frexp modf');
    add('vector', 'vector');
    add('string', 'string wstring to_string to_wstring stoi stol stoll stoul stoull stof stod stold getline u8string');
    add('string_view', 'string_view');
    add('algorithm', 'sort stable_sort partial_sort nth_element min max minmax clamp min_element max_element find find_if find_if_not count count_if copy copy_if copy_n move_backward fill fill_n transform replace replace_if remove remove_if unique reverse rotate shuffle lower_bound upper_bound equal_range binary_search merge all_of any_of none_of for_each for_each_n equal mismatch search includes set_union set_intersection set_difference is_sorted next_permutation prev_permutation generate generate_n swap_ranges iter_swap partition stable_partition adjacent_find lexicographical_compare sample');
    add('numeric', 'accumulate inner_product partial_sum adjacent_difference iota reduce transform_reduce inclusive_scan exclusive_scan gcd lcm midpoint');
    add('functional', 'function bind ref cref invoke hash less greater plus minus multiplies divides equal_to not_fn mem_fn reference_wrapper placeholders');
    add('stdexcept', 'invalid_argument runtime_error logic_error out_of_range length_error domain_error range_error overflow_error underflow_error');
    add('exception', 'exception terminate rethrow_exception current_exception exception_ptr make_exception_ptr nested_exception');
    add('fstream', 'ifstream ofstream fstream filebuf');
    add('sstream', 'stringstream istringstream ostringstream stringbuf');
    add('iostream', 'cout cin cerr clog endl wcout wcerr');
    add('ostream', 'ostream flush ends');
    add('istream', 'istream ws');
    add('iomanip', 'setw setprecision setfill fixed scientific put_time get_time quoted hex dec oct boolalpha');
    add('memory', 'unique_ptr shared_ptr weak_ptr make_unique make_shared allocate_shared enable_shared_from_this allocator addressof static_pointer_cast dynamic_pointer_cast');
    add('utility', 'move forward pair make_pair swap exchange declval as_const integer_sequence index_sequence in_place');
    add('map', 'map multimap');
    add('unordered_map', 'unordered_map unordered_multimap');
    add('set', 'set multiset');
    add('unordered_set', 'unordered_set unordered_multiset');
    add('array', 'array to_array');
    add('deque', 'deque');
    add('list', 'list');
    add('queue', 'queue priority_queue');
    add('stack', 'stack');
    add('tuple', 'tuple make_tuple tie get tuple_size tuple_element apply forward_as_tuple');
    add('optional', 'optional nullopt make_optional');
    add('variant', 'variant visit holds_alternative get_if monostate');
    add('any', 'any any_cast');
    add('random', 'mt19937 mt19937_64 random_device default_random_engine uniform_int_distribution uniform_real_distribution normal_distribution bernoulli_distribution poisson_distribution exponential_distribution discrete_distribution minstd_rand seed_seq');
    add('chrono', 'chrono');
    add('thread', 'thread this_thread jthread');
    add('mutex', 'mutex lock_guard unique_lock scoped_lock recursive_mutex timed_mutex call_once once_flag');
    add('condition_variable', 'condition_variable condition_variable_any');
    add('atomic', 'atomic atomic_flag memory_order');
    add('future', 'future promise async packaged_task shared_future launch');
    add('limits', 'numeric_limits');
    add('numbers', 'numbers');
    add('cstddef', 'size_t ptrdiff_t nullptr_t byte max_align_t');
    add('cstdint', 'int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t intptr_t uintptr_t');
    add('cstdlib', 'exit abort malloc free calloc realloc atoi atof strtol strtod rand srand getenv system qsort bsearch');
    add('cstring', 'memcpy memset memmove memcmp strlen strcmp strncmp strcpy strncpy strcat strchr strstr');
    add('cstdio', 'printf fprintf sprintf snprintf puts fopen fclose fread fwrite fgets fputs scanf sscanf perror remove rename');
    add('filesystem', 'filesystem');
    add('regex', 'regex regex_match regex_search regex_replace smatch cmatch sregex_iterator');
    add('format', 'format format_to vformat');
    add('span', 'span');
    add('bitset', 'bitset');
    add('complex', 'complex polar arg norm conj real imag');
    add('type_traits', 'is_same is_same_v enable_if enable_if_t decay decay_t remove_reference remove_cv conditional is_integral is_floating_point is_arithmetic underlying_type');
    add('iterator', 'begin end cbegin cend rbegin rend size ssize empty data distance advance next prev back_inserter inserter istream_iterator ostream_iterator reverse_iterator');
    add('ranges', 'ranges views');
    add('initializer_list', 'initializer_list');
    add('valarray', 'valarray slice');
    add('ratio', 'ratio');
    add('system_error', 'error_code system_error error_category errc');
    add('typeinfo', 'type_info bad_cast');
    return map;
  })();
  K.C_STD_FUNCS = (function () {
    const m = Object.create(null);
    const add = (hdr, names) => names.split(/\s+/).forEach((n) => { if (n) m[n] = hdr; });
    add('stdio.h', 'printf fprintf sprintf snprintf vprintf vfprintf vsnprintf puts putchar getchar fopen fclose fread fwrite fgets fputs fputc fgetc fseek ftell rewind fflush scanf sscanf fscanf perror remove rename tmpfile feof ferror setvbuf getline');
    add('stdlib.h', 'malloc calloc realloc free exit abort atexit atoi atol atof strtol strtoul strtod strtof rand srand getenv system qsort bsearch abs labs div');
    add('string.h', 'memcpy memset memmove memcmp memchr strlen strcmp strncmp strcpy strncpy strcat strncat strchr strrchr strstr strtok strdup strerror strspn strcspn');
    add('math.h', 'sqrt pow exp log log10 log2 sin cos tan asin acos atan atan2 sinh cosh tanh floor ceil fabs fmod round trunc hypot cbrt fmin fmax isnan isinf isfinite expm1 log1p erf erfc tgamma lgamma sqrtf powf expf logf sinf cosf tanf fabsf floorf ceilf roundf');
    add('ctype.h', 'isalpha isdigit isalnum isspace isupper islower toupper tolower isprint ispunct isxdigit');
    add('time.h', 'time clock difftime mktime localtime gmtime strftime asctime ctime nanosleep clock_gettime');
    add('assert.h', 'assert');
    add('signal.h', 'signal raise');
    add('setjmp.h', 'setjmp longjmp');
    add('pthread.h', 'pthread_create pthread_join pthread_mutex_lock pthread_mutex_unlock pthread_mutex_init pthread_cond_wait pthread_cond_signal pthread_exit pthread_self pthread_detach');
    add('unistd.h', 'read write close sleep usleep fork execv execvp pipe dup dup2 getpid chdir getcwd access unlink lseek isatty');
    add('fcntl.h', 'open fcntl');
    return m;
  })();
  // gtest/doctest/catch2 macros live in whichever test framework the file includes
  K.TEST_FRAMEWORK_LIBS = new Set(['doctest', 'Catch2', 'GoogleTest', 'Boost', 'CppUnit', 'Unity', 'cmocka']);

  // ---------------- other languages ----------------
  K.GO_STDLIB = set(`archive bufio builtin bytes cmp compress container context crypto database debug embed encoding errors expvar flag
    fmt go hash html image index io iter log maps math mime net os path plugin reflect regexp runtime slices sort strconv strings
    sync syscall testing text time unicode unique unsafe`);
  K.RUST_STD = set('std core alloc proc_macro test');
  K.RUBY_STDLIB = set(`abbrev base64 benchmark bigdecimal cgi csv date delegate digest drb English erb etc fiber fileutils find forwardable
    getoptlong io/console ipaddr irb json logger matrix monitor net/http net/https net/ftp net/smtp observer open-uri open3 openssl
    optparse ostruct pathname pp prettyprint prime pstore psych racc rdoc readline reline resolv ripper securerandom set shellwords
    singleton socket stringio strscan syslog tempfile time timeout tmpdir tsort uri weakref yaml zlib coverage objspace pty`);
  K.MATLAB_BUILTINS = set(`abs accumarray acos all and any arrayfun asin assert atan atan2 axis bar bsxfun cat ceil cell cell2mat cellfun
    char circshift class clc clear close colorbar colormap containers cos cross cumprod cumsum datestr deal det diag diff disp
    display double dot drawnow eig end eps error eval exist exp eye false fclose feval fft fft2 fieldnames figure find fix fliplr
    flipud floor fopen fprintf fread fscanf full fullfile func2str fzero fminsearch fminbnd fsolve fmincon gca gcf get getfield grid
    gradient histogram histc hold horzcat ifft imag imread imshow imagesc int16 int32 int64 int8 interp1 interp2 interp3 inv isa
    iscell ischar isempty isequal isfield isfinite isinf islogical ismember isnan isnumeric isreal isrow isstruct isvector kron
    legend length linspace load log log10 log2 logical logspace lower lu max mean median meshgrid min mod ndgrid nnz norm not num2cell
    num2str numel ode15s ode23 ode45 ones optimset or pause pi pinv plot plot3 polyfit polyval prod qr rand randi randn randperm
    rank rat readmatrix readtable real regexp regexprep rem repmat reshape round rmfield save scatter semilogx semilogy set setfield
    sign sin size sort sortrows sparse spline sprintf sqrt squeeze std strcat strcmp strcmpi strfind strjoin strrep strsplit strtrim
    struct struct2cell sub2ind ind2sub subplot sum surf svd tan tanh text tic title toc trapz cumtrapz integral quad true uint16
    uint32 uint64 uint8 unique upper var vertcat warning writematrix writetable xlabel xlim ylabel ylim zeros zlabel isscalar
    validateattributes inputParser nargin nargout varargin varargout narginchk nargoutchk fieldnames numel datetime duration
    table timetable categorical string strings contains startsWith endsWith extractBetween replace split join`);
  K.SHELL_BUILTINS = set(`echo printf cd pwd export unset local declare readonly set shift source eval exec exit return read test true
    false break continue trap wait kill jobs bg fg alias unalias type command builtin let getopts umask ulimit times hash help
    mapfile readarray pushd popd dirs shopt caller enable logout history fc compgen complete if then else elif fi for while until do
    done case esac in function select time coproc`);
  K.SHELL_TOOLS = set(`git curl wget docker docker-compose kubectl helm npm npx yarn pnpm node python python3 pip pip3 poetry conda make cmake
    gcc g++ clang go cargo rustc java mvn gradle ruby gem bundle php composer terraform aws gcloud az jq yq sed awk grep find xargs
    ssh scp rsync tar zip unzip gzip openssl systemctl service apt apt-get yum dnf brew pacman sudo chmod chown mkdir rm cp mv ln
    cat ls head tail sort uniq wc tee cut tr date sleep basename dirname realpath mktemp touch diff patch ps pkill pgrep nohup
    crontab rclone ffmpeg convert pandoc latexmk pytest tox black ruff mypy eslint prettier tsc vite webpack deno bun`);
})(typeof window !== 'undefined' ? window : globalThis);
