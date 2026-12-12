/* GitFiler - resolver for the brace languages parsed by clike.js:
 *   Java / Kotlin / Scala / Groovy (one JVM family - they call each other), C#, Go, Rust, Swift, Dart, PHP.
 * For each family it rebuilds the module system first:
 *   JVM packages + imports (single, wildcard, static), C# namespaces + usings (+ parent namespaces),
 *   Go module paths (go.mod) -> package folders, the Rust crate / module tree (Cargo.toml, mod.rs, `mod x;`),
 *   Swift modules (SwiftPM targets / Xcode folders), Dart libraries (pubspec `package:` URIs, parts, exports),
 *   PHP namespaces + `use` + include/require.
 * Then every call is resolved through scopes: nested functions > members of the enclosing type (implicit this,
 * inherited) > the file > imports > the package / namespace / module, and receivers by type: locals, parameters,
 * fields, `this` / `self` / `super`, static calls, constructors (`new Foo`, `Foo()`, composite literals) and
 * method references. Imports that leave the repo become libraries (Java SE, .NET, Go std, Rust std, Flutter ...). */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const K = GF.know;
  const A = GF.analyzer;

  const FAMILY = { java: 'jvm', kotlin: 'jvm', scala: 'jvm', groovy: 'jvm', csharp: 'cs', go: 'go', rust: 'rust', swift: 'swift', dart: 'dart', php: 'php' };
  const set = (s) => new Set(s.trim().split(/\s+/));
  // method names too generic to link by name alone
  const COMMON = set(`get set add put remove contains containsKey size length isEmpty clear toString equals hashCode compareTo
    map filter forEach reduce collect stream iterator next hasNext close open read write flush run start stop call apply accept
    test of from to valueOf parse format append insert delete update find findAll first last count sum min max sort sorted
    reverse join split trim replace substring indexOf startsWith endsWith lower upper print println printf log debug info warn
    error fatal init new create build execute invoke handle process send receive wait notify copy clone dispose then catch
    finally resolve reject emit on off listen subscribe dispatch render setState initState description encode decode
    Dispose ToString Equals GetHashCode Add Remove Contains Clear Count Get Set Run Start Stop Close Open Read Write Flush
    Init Create Build Execute Invoke Handle Process Send Wait Update Find Select Where String Error Len Append Printf Println
    Sprintf Errorf New Do Next Value Key Load Store Reset Lock Unlock unwrap expect into iter push pop len is_empty as_str
    as_ref to_string to_owned borrow borrow_mut main setUp tearDown let also takeIf use with`);
  const SELF = new Set(['this', 'self', 'Self', '$this']);
  const SUPER = new Set(['super', 'base', 'parent']);
  // languages where a bare call inside a class may call one of its methods
  const IMPLICIT_THIS = new Set(['java', 'kotlin', 'scala', 'groovy', 'csharp', 'swift', 'dart']);

  // ---------------------------------------------------------------------------------------------
  // Small catalogs: names that come from a platform library without an import
  // ---------------------------------------------------------------------------------------------
  const JAVA_LANG = set(`Appendable Readable Cloneable ThreadLocal InheritableThreadLocal StackTraceElement ClassLoader ProcessHandle
    InterruptedException CloneNotSupportedException ReflectiveOperationException ClassNotFoundException NoSuchMethodException
    NoSuchFieldException InstantiationException IllegalAccessException NumberFormatException ArithmeticException ClassCastException
    AssertionError StackOverflowError OutOfMemoryError LinkageError ExceptionInInitializerError SafeVarargs FunctionalInterface
    System Math StrictMath String StringBuilder StringBuffer Integer Long Double Float Short Byte Boolean
    Character Number Object Class Thread Runtime Process ProcessBuilder Iterable Comparable Runnable CharSequence Enum Record
    Void AutoCloseable Exception RuntimeException Error Throwable IllegalArgumentException IllegalStateException
    NullPointerException UnsupportedOperationException IndexOutOfBoundsException ArrayIndexOutOfBoundsException
    ClassCastException ArithmeticException InterruptedException CloneNotSupportedException NumberFormatException
    SecurityException AssertionError OutOfMemoryError StackOverflowError ThreadLocal Override Deprecated SuppressWarnings
    FunctionalInterface SafeVarargs ClassLoader`);
  const KOTLIN_STD = set(`println print readLine readln listOf mutableListOf arrayListOf emptyList listOfNotNull mapOf mutableMapOf
    hashMapOf linkedMapOf emptyMap setOf mutableSetOf hashSetOf linkedSetOf emptySet arrayOf arrayOfNulls emptyArray intArrayOf
    longArrayOf doubleArrayOf floatArrayOf booleanArrayOf charArrayOf byteArrayOf sequenceOf emptySequence generateSequence
    require requireNotNull check checkNotNull error TODO repeat run with apply also let takeIf takeUnless lazy lazyOf buildList
    buildMap buildSet buildString maxOf minOf synchronized runCatching Pair Triple assert measureTimeMillis measureNanoTime`);
  const SCALA_STD = set(`println print Some None Option Seq List Nil Vector Map Set Array ArrayBuffer ListBuffer Future Promise Try
    Success Failure Either Left Right require assert assume Await Duration StringBuilder Iterator Range BigInt BigDecimal`);
  const CS_BCL = set(`Console Math MathF String Task ValueTask List Dictionary HashSet Queue Stack LinkedList SortedDictionary
    SortedList SortedSet ConcurrentDictionary ConcurrentQueue ConcurrentBag ObservableCollection ReadOnlyCollection File Path
    Directory FileInfo DirectoryInfo FileStream MemoryStream Stream StreamReader StreamWriter StringReader StringWriter
    BinaryReader BinaryWriter TextReader TextWriter DateTime DateTimeOffset DateOnly TimeOnly TimeSpan Guid Convert Environment
    Enumerable Queryable Encoding Regex StringBuilder HttpClient HttpRequestMessage HttpResponseMessage JsonSerializer
    JsonDocument Debug Trace Stopwatch Thread ThreadPool Timer Interlocked Monitor Mutex Semaphore SemaphoreSlim Parallel
    CancellationToken CancellationTokenSource Array Tuple ValueTuple KeyValuePair Nullable Lazy Activator GC Random Uri Version
    BitConverter Buffer Span Memory ReadOnlySpan Exception ArgumentException ArgumentNullException ArgumentOutOfRangeException
    InvalidOperationException NotImplementedException NotSupportedException NullReferenceException IndexOutOfRangeException
    KeyNotFoundException FormatException TimeoutException OperationCanceledException ObjectDisposedException IOException
    FileNotFoundException UnauthorizedAccessException Process Assembly Type Attribute EventArgs EventHandler Action Func
    Predicate Comparer EqualityComparer StringComparer Object Int32 Int64 Double Single Boolean Char Byte Decimal Enum Delegate
    IList ICollection IEnumerable IEnumerator IDictionary IReadOnlyList IReadOnlyCollection IReadOnlyDictionary ISet IComparer
    IEqualityComparer IComparable IEquatable IDisposable IAsyncDisposable IAsyncEnumerable IAsyncEnumerator IQueryable IGrouping
    ILookup IProgress IObservable IObserver ICloneable IFormattable IServiceProvider AggregateException TaskCompletionSource
    TaskCanceledException ApplicationException SystemException ArithmeticException DivideByZeroException OverflowException
    InvalidCastException MissingMethodException TypeLoadException HttpRequestException JsonException Channel ChannelReader
    ChannelWriter ImmutableArray ImmutableList ImmutableDictionary ImmutableHashSet BlockingCollection ConcurrentStack
    ArrayPool ExceptionDispatchInfo CallerMemberName MethodImpl Interlocked Volatile WeakReference ConditionalWeakTable
    Claim ClaimsPrincipal ClaimsIdentity ClaimTypes Expression IAsyncResult Delegate MulticastDelegate RuntimeHelpers
    StackTrace StackFrame BindingFlags MethodInfo PropertyInfo FieldInfo ConstructorInfo ParameterInfo MemberInfo TypeInfo
    CultureInfo StringComparison DayOfWeek Index Range HashCode Half Int16 UInt16 UInt32 UInt64 IntPtr UIntPtr SByte`);
  // C# keyword aliases of System types: string.Join(..), object.Equals(..), int.Parse(..)
  const CS_ALIASES = { string: 'String', object: 'Object', int: 'Int32', long: 'Int64', short: 'Int16', byte: 'Byte', sbyte: 'SByte',
    uint: 'UInt32', ulong: 'UInt64', ushort: 'UInt16', double: 'Double', float: 'Single', decimal: 'Decimal', bool: 'Boolean',
    char: 'Char', nint: 'IntPtr', nuint: 'UIntPtr' };
  // well-known types of popular .NET packages -> namespace (picked when the file has that `using`, or when unambiguous)
  const CS_TYPES = (() => {
    const m = new Map();
    const add = (ns, names) => { for (const n of names.trim().split(/\s+/)) { if (!m.has(n)) m.set(n, []); m.get(n).push(ns); } };
    add('Microsoft.Extensions.DependencyInjection', `ServiceCollection ServiceDescriptor IServiceCollection ServiceLifetime ServiceProvider ServiceProviderOptions
      IServiceScope IServiceScopeFactory ActivatorUtilities ServiceCollectionServiceExtensions ServiceProviderServiceExtensions`);
    add('Microsoft.Extensions.Logging', `ILogger ILoggerFactory LoggerFactory ILoggerProvider LogLevel EventId NullLogger NullLoggerFactory`);
    add('Microsoft.Extensions.Options', 'IOptions IOptionsMonitor IOptionsSnapshot Options');
    add('Microsoft.Extensions.Configuration', 'IConfiguration IConfigurationRoot IConfigurationSection ConfigurationBuilder');
    add('Microsoft.Extensions.Hosting', 'IHost IHostBuilder Host IHostedService BackgroundService IHostEnvironment');
    add('Microsoft.AspNetCore.Mvc', `Controller ControllerBase IActionResult ActionResult OkResult OkObjectResult NotFoundResult
      BadRequestResult ApiController Route HttpGet HttpPost HttpPut HttpDelete FromBody FromQuery FromRoute FromServices`);
    add('Microsoft.AspNetCore.Builder', 'WebApplication WebApplicationBuilder IApplicationBuilder');
    add('Microsoft.AspNetCore.Http', 'HttpContext HttpRequest HttpResponse IHttpContextAccessor Results IResult StatusCodes');
    add('Microsoft.EntityFrameworkCore', 'DbContext DbSet DbContextOptions DbContextOptionsBuilder ModelBuilder EntityTypeBuilder');
    add('Xunit', 'Assert Fact Theory InlineData MemberData ClassData ITestOutputHelper IClassFixture ICollectionFixture Collection Trait');
    add('NUnit.Framework', 'Assert TestFixture Test TestCase TestCaseSource SetUp TearDown OneTimeSetUp OneTimeTearDown Is Has Does Throws');
    add('Microsoft.VisualStudio.TestTools.UnitTesting', 'Assert TestClass TestMethod TestInitialize TestCleanup DataRow CollectionAssert StringAssert');
    add('Shouldly', 'Should ShouldBeTestExtensions ShouldAssertException');
    add('FluentAssertions', 'AssertionOptions FluentActions');
    add('Moq', 'Mock It Times MockBehavior MockRepository');
    add('NSubstitute', 'Substitute Arg Received');
    add('Autofac', 'ContainerBuilder IContainer ILifetimeScope AutofacServiceProvider Module');
    add('Lamar', 'Container ServiceRegistry');
    add('SimpleInjector', 'Container Lifestyle');
    add('Newtonsoft.Json', 'JsonConvert JsonSerializerSettings JObject JArray JToken JsonProperty JsonIgnore Formatting');
    add('Serilog', 'Log LoggerConfiguration');
    add('AutoMapper', 'IMapper MapperConfiguration Profile');
    add('FluentValidation', 'AbstractValidator IValidator ValidationResult ValidationFailure');
    add('Polly', 'Policy IAsyncPolicy');
    add('DryIoc', 'Container Made Rules IfAlreadyRegistered Reuse');
    add('LightInject', 'ServiceContainer ContainerOptions PerContainerLifetime PerScopeLifetime');
    add('Stashbox', 'StashboxContainer');
    add('Castle.Windsor', 'WindsorContainer');
    add('Castle.MicroKernel.Registration', 'Component Classes Types AllTypes');
    add('Castle.MicroKernel.Resolvers.SpecializedResolvers', 'CollectionResolver ArrayResolver ListResolver');
    add('SimpleInjector', 'TypesToRegisterOptions ScopedLifestyle');
    add('Microsoft.IdentityModel.Tokens', 'TokenValidationParameters RsaSecurityKey SecurityKey SymmetricSecurityKey SigningCredentials SecurityAlgorithms CryptoProviderFactory SecurityTokenDescriptor');
    add('Microsoft.IdentityModel.JsonWebTokens', 'JsonWebTokenHandler JsonWebToken');
    add('Microsoft.Extensions.Logging.Testing', 'FakeLoggerProvider FakeLogger FakeLogRecord FakeLogCollector');
    add('System.Diagnostics', 'Process ProcessStartInfo Stopwatch Debug Trace Activity ActivitySource Debugger');
    add('System.Threading', 'ManualResetEventSlim ManualResetEvent AutoResetEvent Barrier SpinWait SemaphoreSlim CountdownEvent Interlocked Monitor Volatile Mutex ReaderWriterLockSlim');
    add('System.Reflection', 'Assembly AssemblyName BindingFlags MethodInfo PropertyInfo FieldInfo ConstructorInfo ParameterInfo MemberInfo TypeInfo');
    add('System.Reflection.Emit', 'AssemblyBuilder AssemblyBuilderAccess ModuleBuilder TypeBuilder MethodBuilder ILGenerator OpCodes');
    add('System.Security.Cryptography', 'RSA RSAParameters SHA256 SHA1 MD5 Aes RandomNumberGenerator HashAlgorithmName RSASignaturePadding');
    add('Dapper', 'SqlMapper DynamicParameters');
    return m;
  })();
  const SWIFT_STD = set(`print debugPrint fatalError precondition preconditionFailure assert assertionFailure min max abs zip stride
    repeatElement swap withUnsafePointer withUnsafeMutablePointer withExtendedLifetime readLine dump Array Dictionary Set String
    Int Double Float Bool Character Optional Result Range ClosedRange Task TaskGroup ThrowingTaskGroup AsyncStream
    AsyncThrowingStream MainActor withTaskGroup withThrowingTaskGroup withCheckedContinuation withCheckedThrowingContinuation
    withUnsafeContinuation withUnsafeThrowingContinuation withTaskCancellationHandler CheckedContinuation UnsafeContinuation
    Codable Decodable Encodable Hashable Equatable Comparable Identifiable CustomStringConvertible CustomDebugStringConvertible
    Error Sendable Never Void UnsafeMutablePointer UnsafePointer UnsafeRawPointer UnsafeMutableRawPointer UnsafeBufferPointer
    UnsafeMutableBufferPointer UnsafeRawBufferPointer Substring Int8 Int16 Int32 Int64 UInt UInt8 UInt16 UInt32 UInt64 Mirror
    ObjectIdentifier KeyPath WritableKeyPath AnyHashable Collection Sequence IteratorProtocol RawRepresentable CaseIterable
    OptionSet isKnownUniquelyReferenced numericCast unsafeBitCast withUnsafeBytes withUnsafeMutableBytes type ContiguousArray
    ArraySlice Unmanaged ManagedBuffer StaticString SIMD2 SIMD3 SIMD4 Duration ContinuousClock SuspendingClock`);
  const APPLE = set(`Foundation UIKit SwiftUI Combine AppKit CoreData CoreGraphics CoreImage CoreLocation CoreML MapKit AVFoundation
    AVKit Photos PhotosUI StoreKit WebKit CloudKit GameKit SpriteKit SceneKit ARKit RealityKit Metal MetalKit Network Security
    CryptoKit UserNotifications WidgetKit Charts OSLog os Dispatch XCTest Testing Darwin Glibc ObjectiveC CoreText QuartzCore
    LocalAuthentication HealthKit Contacts EventKit MessageUI SafariServices AuthenticationServices CoreBluetooth CoreMotion
    Vision NaturalLanguage Speech SwiftData Observation RegexBuilder Accelerate simd`);
  const SWIFT_FW_TYPES = {
    Foundation: set(`URL URLRequest URLSession URLComponents URLQueryItem Data Date DateFormatter ISO8601DateFormatter JSONDecoder
      JSONEncoder PropertyListDecoder PropertyListEncoder DispatchQueue DispatchGroup NotificationCenter UserDefaults FileManager
      Bundle NSObject NSError NSString NSNumber NSArray NSDictionary NSLock NSRegularExpression ProcessInfo Timer RunLoop Locale
      TimeZone Calendar DateComponents UUID NumberFormatter Measurement CharacterSet OperationQueue Operation Thread Scanner
      IndexPath IndexSet AttributedString NSAttributedString NSPredicate NSSortDescriptor URLError JSONSerialization URLProtocol
      URLResponse HTTPURLResponse URLCache URLCredential URLAuthenticationChallenge URLProtectionSpace URLSessionTask URLSessionDataTask
      URLSessionUploadTask URLSessionDownloadTask URLSessionWebSocketTask URLSessionConfiguration URLSessionDelegate
      URLSessionTaskDelegate URLSessionDataDelegate URLProtocolClient CachedURLResponse HTTPCookie HTTPCookieStorage InputStream
      OutputStream NSNull NSURL NSData NSCoder NSCoding NSCopying NSSecureCoding PropertyListSerialization ByteCountFormatter
      DateIntervalFormatter RelativeDateTimeFormatter ListFormatter PersonNameComponentsFormatter Decimal NSDecimalNumber
      NSMutableArray NSMutableDictionary NSMutableString NSSet NSValue NSNotification Notification NSRange NSMakeRange
      NSRecursiveLock NSCondition DispatchSemaphore DispatchWorkItem DispatchTime DispatchSource OperationQueue BlockOperation
      FileHandle Pipe Host NSKeyedArchiver NSKeyedUnarchiver NSLocalizedString NSClassFromString NSStringFromClass
      read write close open malloc free memcpy memset strlen getenv setenv exit usleep sleep fopen fclose fread fwrite`),
    SwiftUI: set(`Text VStack HStack ZStack LazyVStack LazyHStack LazyVGrid LazyHGrid Grid GridRow Button Image List ForEach
      NavigationView NavigationStack NavigationLink NavigationSplitView ScrollView Spacer Divider Color Font Toggle TextField
      SecureField Picker Slider Stepper DatePicker Form Section Group GeometryReader Rectangle Circle Capsule RoundedRectangle
      Ellipse Path Label Link Menu ProgressView TabView EmptyView AnyView State Binding ObservedObject StateObject
      EnvironmentObject Environment GridItem Gauge Canvas TimelineView Alert Animation`),
    UIKit: set(`UIView UIViewController UILabel UIButton UIImage UIImageView UITableView UICollectionView UIColor UIFont UIApplication
      UIScreen UIStackView UINavigationController UIAlertController UIAlertAction UIBezierPath UIGraphicsImageRenderer
      UITapGestureRecognizer UIScrollView UITextField UITextView UISwitch UISlider UIEdgeInsets NSLayoutConstraint UIWindow`),
    XCTest: set(`XCTAssert XCTAssertEqual XCTAssertNotEqual XCTAssertTrue XCTAssertFalse XCTAssertNil XCTAssertNotNil XCTAssertThrowsError
      XCTAssertNoThrow XCTFail XCTUnwrap XCTestExpectation XCTSkip XCTestCase XCTAssertGreaterThan XCTAssertGreaterThanOrEqual
      XCTAssertLessThan XCTAssertLessThanOrEqual XCTAssertIdentical XCTAssertNotIdentical XCTSkipIf XCTSkipUnless XCTWaiter
      XCTestObservationCenter XCTMeasureOptions XCTClockMetric XCTMemoryMetric XCTCPUMetric XCUIApplication XCUIElement`),
    Combine: set('Just Future PassthroughSubject CurrentValueSubject AnyPublisher AnyCancellable Published Empty Fail Deferred'),
  };
  const DART_CORE = set(`print identical identityHashCode List Map Set Iterable Future Stream Duration DateTime Uri RegExp StringBuffer
    Exception Error ArgumentError StateError RangeError FormatException UnimplementedError UnsupportedError Object int double
    num bool String Symbol Type Function Comparable Stopwatch Expando Completer StreamController Timer Zone`);
  // what common Dart libraries export (top-level functions / constants are imported without a prefix)
  const DART_EXPORTS = new Map(Object.entries({
    'dart:convert': 'json jsonEncode jsonDecode utf8 base64 base64Encode base64Decode base64Url latin1 ascii LineSplitter JsonEncoder JsonDecoder JsonCodec Utf8Decoder Utf8Encoder HtmlEscape htmlEscape',
    'dart:async': 'Future Stream Timer Completer StreamController StreamSubscription StreamTransformer runZoned runZonedGuarded scheduleMicrotask unawaited Zone FutureOr',
    'dart:math': 'Random max min sqrt pow pi e sin cos tan atan atan2 log exp Point Rectangle',
    'dart:io': 'File Directory Platform HttpClient HttpServer HttpRequest HttpHeaders HttpStatus stdout stderr stdin exit Process ProcessResult Socket InternetAddress FileSystemEntity',
    'dart:developer': 'log debugger inspect Timeline postEvent',
    'dart:typed_data': 'Uint8List ByteData Int32List Float64List Uint16List',
    test: 'test group expect setUp tearDown setUpAll tearDownAll equals isTrue isFalse isNull isNotNull throwsA throwsException throwsArgumentError throwsStateError throwsUnsupportedError isA contains hasLength isEmpty isNotEmpty predicate same completion completes emits emitsInOrder emitsDone emitsError neverEmits expectLater fail addTearDown printOnFailure markTestSkipped closeTo greaterThan lessThan anyOf allOf orderedEquals unorderedEquals containsAll everyElement isList isMap matches startsWith endsWith returnsNormally prints isZero isPositive isNegative isNot',
    flutter_test: 'testWidgets find expect WidgetTester TestWidgetsFlutterBinding findsOneWidget findsNothing findsWidgets findsNWidgets matchesGoldenFile setUp tearDown group test expectLater',
    mockito: 'when verify verifyNever verifyNoMoreInteractions verifyInOrder any anyNamed argThat captureAny captureAnyNamed Mock reset clearInteractions GenerateMocks GenerateNiceMocks',
    mocktail: 'when verify verifyNever verifyNoMoreInteractions any Mock Fake registerFallbackValue reset',
    bloc_test: 'blocTest whenListen MockBloc MockCubit',
    'flutter/material': 'runApp showDialog showModalBottomSheet showDatePicker showTimePicker showGeneralDialog showMenu showSearch showLicensePage showAboutDialog debugPrint',
    'flutter/widgets': 'runApp debugPrint',
    'flutter/foundation': 'debugPrint kDebugMode kReleaseMode kProfileMode kIsWeb compute describeIdentity defaultTargetPlatform',
    'flutter/services': 'SystemChrome Clipboard HapticFeedback MethodChannel EventChannel rootBundle SystemNavigator',
  }).map(([k, v]) => [k, set(v)]));
  const RUST_PRELUDE = set(`String Vec Box Option Result ToString ToOwned Clone Copy Default Drop Iterator IntoIterator Extend
    FromIterator From Into TryFrom TryInto AsRef AsMut Send Sync Sized Unpin Fn FnMut FnOnce PartialEq Eq PartialOrd Ord drop`);
  const RUST_VARIANTS = set('Some None Ok Err');
  // PHP functions that ship with the language (no import, no namespace)
  const PHP_BUILTINS = set(`strlen strtolower strtoupper ucfirst lcfirst ucwords trim ltrim rtrim substr strpos stripos strrpos str_replace
    str_ireplace str_contains str_starts_with str_ends_with str_pad str_repeat str_split strrev strstr stristr strrchr strcmp strcasecmp
    strncmp strncasecmp substr_count wordwrap nl2br htmlspecialchars htmlentities html_entity_decode strip_tags addslashes stripslashes
    sprintf printf vsprintf fprintf number_format implode explode join chr ord bin2hex hex2bin dechex hexdec md5 sha1 hash hash_hmac crc32
    base64_encode base64_decode urlencode urldecode rawurlencode rawurldecode http_build_query parse_str parse_url json_encode json_decode
    serialize unserialize var_dump var_export print_r debug_zval_refcount mb_strlen mb_substr mb_strtolower mb_strtoupper mb_strpos
    mb_str_split ctype_digit ctype_alpha ctype_alnum ctype_space preg_match preg_match_all preg_replace preg_replace_callback preg_split
    preg_quote preg_last_error count sizeof in_array array_key_exists array_keys array_values array_merge array_merge_recursive
    array_combine array_flip array_fill array_fill_keys array_filter array_map array_reduce array_walk array_search array_slice
    array_splice array_push array_pop array_shift array_unshift array_unique array_reverse array_diff array_diff_key array_intersect
    array_intersect_key array_column array_chunk array_sum array_product array_key_first array_key_last array_is_list array_replace
    array_pad array_rand range compact extract sort rsort usort uasort uksort ksort krsort asort arsort natsort shuffle current key next
    reset end prev iterator_to_array iterator_count iterator_apply is_string is_int is_integer is_float is_bool is_array is_object
    is_null is_numeric is_callable is_iterable is_countable is_resource is_scalar is_a is_subclass_of intval floatval boolval strval
    settype gettype get_debug_type get_class get_parent_class get_called_class get_object_vars class_exists interface_exists
    trait_exists enum_exists function_exists method_exists property_exists class_implements class_uses spl_object_hash spl_object_id
    spl_autoload_register call_user_func call_user_func_array func_get_args func_num_args is_file is_dir file_exists is_readable
    is_writable file_get_contents file_put_contents fopen fclose fread fwrite fgets feof fseek ftell rewind fflush ftruncate fstat
    stream_get_contents stream_get_meta_data unlink mkdir rmdir rename copy tempnam tmpfile sys_get_temp_dir dirname basename
    pathinfo realpath glob scandir touch filemtime filesize header headers_sent header_remove http_response_code setcookie
    ob_start ob_get_clean ob_get_contents ob_end_clean ob_end_flush ob_get_level ob_get_length flush microtime time hrtime date
    gmdate mktime strtotime checkdate date_default_timezone_get date_default_timezone_set sleep usleep uniqid random_int random_bytes
    mt_rand rand abs ceil floor round max min pow sqrt intdiv fmod log exp pi getenv putenv ini_get ini_set set_error_handler
    restore_error_handler set_exception_handler restore_exception_handler trigger_error error_reporting error_log debug_backtrace
    define defined constant php_sapi_name phpversion version_compare extension_loaded memory_get_usage gc_collect_cycles
    register_shutdown_function array_walk_recursive levenshtein similar_text soundex metaphone money_format filter_var`);
  const GO_BUILTINS = set(`append cap clear close complex copy delete imag len make max min new panic print println real recover
    bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any`);
  const RUST_STD = set('std core alloc proc_macro test');
  const JVM_KNOWN = [ // [prefix, display name]
    ['org.junit', 'JUnit'], ['junit', 'JUnit'], ['org.testng', 'TestNG'], ['org.mockito', 'Mockito'], ['io.mockk', 'MockK'],
    ['org.assertj', 'AssertJ'], ['org.hamcrest', 'Hamcrest'], ['io.kotest', 'Kotest'], ['org.springframework', 'Spring'],
    ['com.google.common', 'Guava'], ['com.google.gson', 'Gson'], ['com.google.protobuf', 'Protocol Buffers'],
    ['com.google.inject', 'Guice'], ['com.google.auto', 'AutoValue / AutoService'], ['com.fasterxml.jackson', 'Jackson'],
    ['org.slf4j', 'SLF4J'], ['org.apache.logging.log4j', 'Log4j'], ['org.apache.commons', 'Apache Commons'],
    ['org.apache.kafka', 'Apache Kafka'], ['org.apache.spark', 'Apache Spark'], ['org.apache.hadoop', 'Hadoop'],
    ['org.apache.http', 'Apache HttpClient'], ['io.reactivex', 'RxJava'], ['reactor', 'Project Reactor'], ['okhttp3', 'OkHttp'],
    ['okio', 'Okio'], ['retrofit2', 'Retrofit'], ['com.squareup.moshi', 'Moshi'], ['com.squareup.okhttp3', 'OkHttp'],
    ['com.squareup.javapoet', 'JavaPoet'], ['com.squareup.kotlinpoet', 'KotlinPoet'], ['lombok', 'Lombok'], ['io.ktor', 'Ktor'],
    ['org.jetbrains.exposed', 'Exposed'], ['dagger', 'Dagger'], ['javax.inject', 'javax.inject'], ['jakarta', 'Jakarta EE'],
    ['io.netty', 'Netty'], ['io.grpc', 'gRPC'], ['org.hibernate', 'Hibernate'], ['io.micronaut', 'Micronaut'], ['io.quarkus', 'Quarkus'],
    ['io.vertx', 'Vert.x'], ['akka', 'Akka'], ['cats', 'Cats'], ['zio', 'ZIO'], ['org.scalatest', 'ScalaTest'], ['play', 'Play'],
    ['org.json', 'org.json'], ['org.jsoup', 'jsoup'], ['org.yaml.snakeyaml', 'SnakeYAML'], ['com.amazonaws', 'AWS SDK'],
    ['software.amazon.awssdk', 'AWS SDK'], ['org.openjdk.jmh', 'JMH'], ['org.jetbrains.annotations', 'JetBrains annotations'],
    ['org.jetbrains.kotlin', 'Kotlin compiler'], ['com.android', 'Android tools'], ['org.gradle', 'Gradle'],
  ];
  const PHP_KNOWN = { Illuminate: 'Laravel', Laravel: 'Laravel', Symfony: 'Symfony', Doctrine: 'Doctrine', GuzzleHttp: 'Guzzle', PHPUnit: 'PHPUnit', Psr: 'PSR interfaces', Monolog: 'Monolog', Carbon: 'Carbon', League: 'The PHP League', Mockery: 'Mockery', Twig: 'Twig', Slim: 'Slim', Laminas: 'Laminas', Composer: 'Composer', Ramsey: 'ramsey/uuid', Faker: 'Faker', Predis: 'Predis', Swoole: 'Swoole', React: 'ReactPHP', Pest: 'Pest', Livewire: 'Livewire' };
  const CS_KNOWN = { Xunit: 'xUnit', NUnit: 'NUnit', Moq: 'Moq', Newtonsoft: 'Json.NET', AutoMapper: 'AutoMapper', Serilog: 'Serilog', MediatR: 'MediatR', FluentAssertions: 'FluentAssertions', FluentValidation: 'FluentValidation', Dapper: 'Dapper', Polly: 'Polly', NLog: 'NLog', UnityEngine: 'Unity', UnityEditor: 'Unity Editor', Godot: 'Godot', Avalonia: 'Avalonia', Xamarin: 'Xamarin', Grpc: 'gRPC', Google: 'Google APIs', Amazon: 'AWS SDK', Azure: 'Azure SDK', StackExchange: 'StackExchange.Redis', BenchmarkDotNet: 'BenchmarkDotNet', Bogus: 'Bogus', NSubstitute: 'NSubstitute', Shouldly: 'Shouldly' };

  // ---------------------------------------------------------------------------------------------
  // Library nodes per ecosystem
  // ---------------------------------------------------------------------------------------------
  function jvmLib(ctx, spec) {
    const parts = spec.replace(/\.\*$|\._$/, '').split('.');
    let n = 0;
    while (n < parts.length && /^[a-z_][\w]*$/.test(parts[n])) n++;
    const pkg = parts.slice(0, Math.max(1, Math.min(n, 4))).join('.');
    const top = parts[0];
    let L;
    if (top === 'java' || top === 'javax' && !/^javax\.inject/.test(spec) || top === 'jdk' || top === 'sun') L = ctx.lib('jvm', 'java', 'Java Standard Library', 'stdlib');
    else if (top === 'kotlin') L = ctx.lib('jvm', 'kotlin', 'Kotlin Standard Library', 'stdlib');
    else if (top === 'kotlinx' && parts[1]) return ctx.lib('jvm', 'kotlinx.' + parts[1], 'kotlinx.' + parts[1], 'third');
    else if (top === 'scala') L = ctx.lib('jvm', 'scala', 'Scala Standard Library', 'stdlib');
    else if (top === 'groovy' || top === 'org' && parts[1] === 'codehaus' && parts[2] === 'groovy') L = ctx.lib('jvm', 'groovy', 'Groovy', 'stdlib');
    else if (top === 'android' || top === 'dalvik') L = ctx.lib('jvm', 'android', 'Android SDK', 'stdlib');
    else if (top === 'androidx') L = ctx.lib('jvm', 'androidx', 'AndroidX', 'third');
    else {
      let best = null;
      for (const [pre, name] of JVM_KNOWN) if ((spec === pre || spec.startsWith(pre + '.')) && (!best || pre.length > best[0].length)) best = [pre, name];
      if (best) L = ctx.lib('jvm', best[0], best[1], 'third');
      else {
        const deep = /^(com|org|io|net|me|dev|de|uk|fr|nl|ch|edu|gov|co|app)$/.test(top) ? 3 : 2;
        const key = parts.slice(0, Math.min(deep, Math.max(1, n))).join('.');
        L = ctx.lib('jvm', key, key, 'third');
      }
    }
    if (pkg && pkg !== L.key && pkg.split('.').length > 1 && pkg.length > L.key.length) return ctx.lib('jvm', pkg, pkg, L.kind, L.id);
    return L;
  }
  function csLib(ctx, ns) {
    const parts = ns.split('.');
    const top = parts[0];
    let L;
    if (top === 'System') L = ctx.lib('cs', 'System', '.NET (System)', 'stdlib');
    else if (top === 'Microsoft') L = ctx.lib('cs', 'Microsoft.' + (parts[1] || ''), 'Microsoft.' + (parts[1] || ''), 'third');
    else L = ctx.lib('cs', top, CS_KNOWN[top] || top, 'third');
    if (parts.length > 1 && ns !== L.key) return ctx.lib('cs', ns, ns, L.kind, L.id);
    return L;
  }
  function goLib(ctx, spec) {
    const parts = spec.split('/');
    if (!parts[0].includes('.')) {
      const std = ctx.lib('go', 'std', 'Go Standard Library', 'stdlib');
      return ctx.lib('go', 'std/' + spec, spec, 'stdlib', std.id);
    }
    const host = parts[0];
    const n = /^(github\.com|gitlab\.com|bitbucket\.org|golang\.org|google\.golang\.org\/[^/]+|go\.googlesource\.com|codeberg\.org|sr\.ht)$/.test(host) ? 3 : 2;
    const rootKey = parts.slice(0, n).join('/');
    const name = parts.slice(0, n).filter((p) => !/^v\d+$/.test(p)).pop().replace(/\.v\d+$/, '');
    const L = ctx.lib('go', rootKey, rootKey.startsWith('github.com/') ? parts.slice(1, n).join('/') : name, 'third');
    if (parts.length > n) return ctx.lib('go', spec, spec.slice(rootKey.length + 1), 'third', L.id);
    return L;
  }
  function rustLib(ctx, parts) {
    const top = parts[0];
    if (RUST_STD.has(top)) {
      const std = ctx.lib('rust', 'std', 'Rust Standard Library', 'stdlib');
      return parts[1] && /^[a-z_]+$/.test(parts[1]) ? ctx.lib('rust', 'std/' + parts[1], 'std::' + parts[1], 'stdlib', std.id) : std;
    }
    return ctx.lib('rust', top, top, 'third');
  }
  function swiftLib(ctx, mod) {
    if (APPLE.has(mod)) { const p = ctx.lib('swift', 'apple', 'Apple SDK', 'stdlib'); return ctx.lib('swift', 'apple/' + mod, mod, 'stdlib', p.id); }
    if (mod === 'Swift') return ctx.lib('swift', 'swift', 'Swift Standard Library', 'stdlib');
    return ctx.lib('swift', mod, mod, 'third');
  }
  function dartLib(ctx, spec) {
    if (spec.startsWith('dart:')) { const p = ctx.lib('dart', 'sdk', 'Dart SDK', 'stdlib'); return ctx.lib('dart', spec, spec, 'stdlib', p.id); }
    const m = /^package:([^/]+)\/?(.*)$/.exec(spec);
    if (!m) return ctx.lib('dart', 'other', 'other', 'unknown');
    if (m[1] === 'flutter') { const p = ctx.lib('dart', 'flutter', 'Flutter', 'third'); const sub = m[2].replace(/\.dart$/, ''); return sub ? ctx.lib('dart', 'flutter/' + sub, 'flutter/' + sub, 'third', p.id) : p; }
    return ctx.lib('dart', m[1], m[1], 'third');
  }
  function phpLib(ctx, spec) {
    const parts = spec.replace(/^\\/, '').split('\\');
    const top = parts[0];
    const L = ctx.lib('php', top, PHP_KNOWN[top] || top, 'third');
    if (parts.length > 2) return ctx.lib('php', parts.slice(0, 2).join('\\'), parts.slice(0, 2).join('\\'), 'third', L.id);
    return L;
  }

  /** Swift module of a file: the SwiftPM target (Sources/<Target>/, Tests/<Target>/) or the top folder (Xcode). */
  function swiftModule(path) {
    const m = /(?:^|\/)(?:Sources|Tests)\/([^/]+)\//.exec(path);
    if (m) return m[1];
    const i = path.indexOf('/');
    return i > 0 ? path.slice(0, i) : '';
  }

  // ---------------------------------------------------------------------------------------------
  // Project files: go.mod, Cargo.toml, pubspec.yaml
  // ---------------------------------------------------------------------------------------------
  function readGoMods(ctx) {
    const out = []; // {dir, mod}
    for (const [path, text] of ctx.contents) {
      if (U.basename(path) !== 'go.mod' || text == null) continue;
      const m = /^\s*module\s+("?)([^\s"]+)\1/m.exec(text);
      if (m) out.push({ dir: U.dirname(path), mod: m[2] });
    }
    out.sort((a, b) => b.mod.length - a.mod.length);
    return out;
  }
  function readCargo(ctx) {
    const crates = new Map(); // crate name (with _) -> dir
    const deps = new Set();
    for (const [path, text] of ctx.contents) {
      if (U.basename(path).toLowerCase() !== 'cargo.toml' || text == null) continue;
      const pk = /\[package\][^[]*?\bname\s*=\s*"([^"]+)"/s.exec(text);
      if (pk) crates.set(pk[1].replace(/-/g, '_'), U.dirname(path));
      const lib = /\[lib\][^[]*?\bname\s*=\s*"([^"]+)"/s.exec(text);
      if (lib) crates.set(lib[1].replace(/-/g, '_'), U.dirname(path));
      // [dependencies] / [dev-dependencies] / [workspace.dependencies] / [target.'cfg(..)'.dependencies] / [dependencies.serde]
      let inDeps = false;
      for (const ln of text.split('\n')) {
        const h = /^\s*\[([^\]]+)\]/.exec(ln);
        if (h) {
          const m2 = /(?:^|\.)(?:dev-|build-)?dependencies(?:\.([A-Za-z0-9_-]+))?$/.exec(h[1].trim());
          inDeps = !!m2 && !m2[1];
          if (m2 && m2[1]) deps.add(m2[1].replace(/-/g, '_'));
          continue;
        }
        if (inDeps) { const d = /^\s*([A-Za-z0-9_-]+)\s*=/.exec(ln); if (d) deps.add(d[1].replace(/-/g, '_')); }
      }
    }
    return { crates, deps };
  }
  function readPubspecs(ctx) {
    const out = new Map(); // package name -> dir
    for (const [path, text] of ctx.contents) {
      if (U.basename(path) !== 'pubspec.yaml' || text == null) continue;
      const m = /^name:\s*['"]?([\w-]+)/m.exec(text);
      if (m) out.set(m[1], U.dirname(path));
    }
    return out;
  }

  const R = {
    name: 'clike',
    /** Package-level function values (`var hook = preExecHook`, `FuncMap{"x": fn}`) were set aside by the parser;
     *  they go to the file's `<module>` only when a function of that name exists, so plain constants add no node. */
    prepare(ctx) {
      const names = new Map(); // fam -> Set(function names)
      for (const fm of ctx.fms.values()) {
        const fam = FAMILY[fm.lang];
        if (!fam) continue;
        let s = names.get(fam);
        if (!s) names.set(fam, (s = new Set()));
        for (const sy of fm.symbols) if (sy.kind === 'function' || sy.kind === 'method') s.add(sy.name);
      }
      for (const fm of ctx.fms.values()) {
        if (!fm.declRefs || !fm.declRefs.length) continue;
        const s = names.get(FAMILY[fm.lang]);
        const keep = s ? fm.declRefs.filter((r) => s.has(r.name)) : [];
        if (!keep.length) continue;
        const m = GF.parse.moduleSym(fm, keep[0].line);
        for (const r of keep) m.refs.push(r);
      }
    },
    index(ctx) {
      const model = ctx.model;
      const X = ctx.cl = {
        paths: [],
        types: new Map(), // fam:name -> [type nodes]
        group: new Map(), // fam:qname -> [type nodes] (C# partial classes, Scala companions)
        fqn: new Map(), // fam:qualified.name -> node (types, top-level functions)
        kids: new Map(), // node id -> Map(name -> [nodes])
        ext: new Map(), // extension key -> Map(name -> [nodes]) (Go receivers, Kotlin / Swift / Rust / Dart extensions)
        top: new Map(), // path -> Map(name -> [nodes]) top-level symbols of a file
        pkgTop: new Map(), // fam|pkg -> Map(name -> [nodes])
        pkgFiles: new Map(), // fam|pkg -> [paths]
        pkgOf: new Map(), // path -> pkg key
        pkgVars: new Map(), // fam|pkg -> Map(name -> {ty, path}) package-level variables with a known type
        methods: new Map(), // fam:name -> [member functions]
        funcs: new Map(), // fam:name -> [top-level functions]
        env: new Map(),
        goMods: [], cargo: null, pubspecs: null, rustMods: new Map(), rustModOf: new Map(), dartPartOf: new Map(), swiftMods: new Set(),
      };
      const push = (map, key, v) => { let a = map.get(key); if (!a) map.set(key, (a = [])); a.push(v); return a; };
      const push2 = (map, key, name, v) => { let m = map.get(key); if (!m) map.set(key, (m = new Map())); push(m, name, v); };
      for (const [path, fm] of ctx.fms) {
        const F = model.files.get(path);
        if (!F || !FAMILY[F.lang]) continue;
        ctx.handled.add(path);
        X.paths.push(path);
      }
      if (!X.paths.length) return;
      X.goMods = readGoMods(ctx);
      X.cargo = readCargo(ctx);
      X.pubspecs = readPubspecs(ctx);

      // Rust module tree: crate dir (folder with Cargo.toml) -> module path -> file
      const cargoDirs = new Set([...model.files.keys()].filter((p) => U.basename(p).toLowerCase() === 'cargo.toml').map((p) => U.dirname(p)));
      const crateDirOf = (path) => {
        for (let d = U.dirname(path); ; d = U.dirname(d)) {
          if (cargoDirs.has(d)) return d;
          if (d === '') return cargoDirs.size ? null : '';
        }
      };
      // Dart: `part 'x.dart'` files share their library's scope
      for (const path of X.paths) {
        const F = model.files.get(path);
        const fm = ctx.fms.get(path);
        if (F.lang === 'rust') {
          const cd = crateDirOf(path);
          const base = cd == null ? U.dirname(path) : cd;
          const src = (base ? base + '/' : '') + 'src/';
          let segs;
          if (path.startsWith(src)) {
            const rel = path.slice(src.length).replace(/\.rs$/, '');
            segs = rel.split('/');
            if (segs[segs.length - 1] === 'mod') segs.pop();
            if (segs.length === 1 && (segs[0] === 'lib' || segs[0] === 'main')) segs = [];
            if (segs[0] === 'bin') segs = ['#bin'].concat(segs.slice(1)); // src/bin/x.rs: its own little crate
          } else segs = ['#' + path]; // tests/, examples/, benches/, build.rs: separate crates
          const crate = base;
          const key = crate + '::' + segs.join('::');
          if (!X.rustMods.has(key) || segs.length === 0 && /\/lib\.rs$|^lib\.rs$/.test(path.slice(src.length))) X.rustMods.set(key, path);
          X.rustModOf.set(path, { crate, segs });
        } else if (F.lang === 'dart') {
          for (const im of fm.imports) if (im.kind === 'part') { const t = ctx.findFile(im.spec, path, ['.dart'], []); if (t) X.dartPartOf.set(t, path); }
        }
      }
      const pkgKey = (path, F, fm, raw) => {
        switch (FAMILY[F.lang]) {
          case 'jvm': return fm.pkg || '';
          case 'cs': return (raw && raw.ns && raw.ns.length ? raw.ns.join('.') : fm.pkg || '');
          case 'php': return (raw && raw.ns && raw.ns.length ? raw.ns.join('\\') : (fm.pkg || ''));
          case 'go': return U.dirname(path);
          case 'rust': return path;
          case 'swift': return swiftModule(path);
          case 'dart': return X.dartPartOf.get(path) || path;
          default: return path;
        }
      };
      X.pkgKey = pkgKey;
      // C# project-wide usings: `global using X;` in any file of the project, <Using Include="X" /> and <ImplicitUsings> in the .csproj
      X.csProj = new Map(); // project dir -> [import records, implicit: true]
      const projDirs = [];
      for (const [p, text] of ctx.contents) {
        if (!/\.csproj$/i.test(p) || text == null) continue;
        const dir = U.dirname(p);
        projDirs.push(dir);
        const arr = [];
        X.csProj.set(dir, arr);
        if (/<ImplicitUsings>\s*(enable|true)\s*</i.test(text)) for (const ns of ['System', 'System.IO', 'System.Linq', 'System.Net.Http', 'System.Threading', 'System.Threading.Tasks', 'System.Collections.Generic']) arr.push({ spec: ns, line: 1, implicit: true });
        for (const m of text.matchAll(/<Using\s+Include="([^"]+)"([^>]*)>/g)) {
          const al = /Alias="([^"]+)"/.exec(m[2]);
          arr.push({ spec: m[1], line: 1, alias: al ? al[1] : null, static: /Static="true"/i.test(m[2]), implicit: true });
        }
      }
      X.csProjOf = (path) => { let best = null; for (const d of projDirs) if ((d === '' || path.startsWith(d + '/')) && (best == null || d.length > best.length)) best = d; return best == null ? '' : best; };
      for (const path of X.paths) {
        const fm = ctx.fms.get(path);
        if (FAMILY[fm.lang] !== 'cs') continue;
        for (const im of fm.imports) {
          if (!im.global) continue;
          const d = X.csProjOf(path);
          if (!X.csProj.has(d)) X.csProj.set(d, []);
          X.csProj.get(d).push(Object.assign({}, im, { implicit: true, from: path }));
        }
      }
      for (const path of X.paths) {
        const F = model.files.get(path);
        const fm = ctx.fms.get(path);
        const fam = FAMILY[F.lang];
        const fileKey = pkgKey(path, F, fm, null);
        X.pkgOf.set(path, fileKey);
        push(X.pkgFiles, fam + '|' + fileKey, path);
        if (fam === 'swift') X.swiftMods.add(fileKey);
        if (fm.varTypes && fm.varTypes.size) { let vm = X.pkgVars.get(fam + '|' + fileKey); if (!vm) X.pkgVars.set(fam + '|' + fileKey, (vm = new Map())); for (const [n, ty] of fm.varTypes) if (!vm.has(n)) vm.set(n, { ty, path }); }
        for (const id of F.symbols) {
          const s = model.symbols.get(id);
          if (!s) continue;
          const raw = s.raw || {};
          if (A.TYPEISH.has(s.kind)) {
            push(X.types, fam + ':' + s.name, s);
            push(X.group, fam + ':' + s.qname, s);
            if (fam === 'jvm' || fam === 'cs' || fam === 'php') X.fqn.set(fam + ':' + s.qname, s);
          }
          // methods declared outside their type (Go receivers, Rust impls, Swift / Dart extensions) are reached through
          // a receiver only; Kotlin extension functions stay visible by name (implicit receivers inside other extensions)
          const recvOnly = !s.parent && (raw.recv || raw.ownerName) && A.FUNCTIONISH.has(s.kind) && fam !== 'jvm';
          if (s.parent) push2(X.kids, s.parent, s.name, s);
          else {
            if (!recvOnly) {
              push2(X.top, path, s.name, s);
              if (s.kind !== 'toplevel') {
                const pk = pkgKey(path, F, fm, raw);
                push2(X.pkgTop, fam + '|' + pk, s.name, s);
                if (fam === 'jvm' && !A.TYPEISH.has(s.kind)) X.fqn.set('jvm:' + (pk ? pk + '.' : '') + s.name, s);
                if (fam === 'php' && !A.TYPEISH.has(s.kind)) X.fqn.set('php:' + (pk ? pk + '\\' : '') + s.name, s);
              }
            }
            const owner = raw.recv ? raw.recv.type : raw.ownerName;
            if (owner && A.FUNCTIONISH.has(s.kind)) push2(X.ext, fam === 'go' ? 'go:' + U.dirname(path) + ':' + owner : fam + ':' + owner, s.name, s);
          }
          if (A.FUNCTIONISH.has(s.kind) && s.kind !== 'toplevel') {
            if (s.parent || (raw.recv || raw.ownerName)) push(X.methods, fam + ':' + s.name, s);
            else push(X.funcs, fam + ':' + s.name, s);
          }
        }
      }
    },

    async resolve(ctx, y) {
      const X = ctx.cl;
      if (!X || !X.paths.length) return;
      const model = ctx.model;
      const sym = (id) => model.symbols.get(id);
      const famOf = (path) => FAMILY[model.files.get(path).lang];

      // ---------- small helpers ----------
      /** Pick the best of several same-named candidates for a call with argc arguments. */
      let curLabels = null; // argument labels of the Swift call being resolved
      const labelsFit = (params, call) => { if (!params) return false; let p = 0; for (const l of call) { while (p < params.length && params[p] !== l) p++; if (p >= params.length) return false; p++; } return true; };
      const pick = (cands, argc) => {
        if (!cands || !cands.length) return null;
        if (cands.length === 1 || argc == null) return cands[0];
        const fit = cands.filter((s) => argc >= (s.minArgs || 0) && argc <= (s.maxArgs == null ? Infinity : s.maxArgs === 0 && s.params.length === 0 ? 0 : s.maxArgs));
        let pool = fit.length ? fit : cands;
        if (curLabels && pool.length > 1) { const lf = pool.filter((s) => labelsFit(s.raw && s.raw.labels, curLabels)); if (lf.length) pool = lf; } // upload(for:fromFile:) vs upload(for:from:)
        return pool.find((s) => !s.isDecl) || pool[0];
      };
      const symT = (node, conf) => (node ? { k: 'sym', node, conf } : null);
      const sepOf = (fam) => (fam === 'php' ? '\\' : '.');

      // ---------- Go packages ----------
      const goDir = (spec) => {
        for (const g of X.goMods) {
          if (spec === g.mod || spec.startsWith(g.mod + '/')) {
            const rest = spec.slice(g.mod.length).replace(/^\//, '');
            const dir = g.dir && rest ? g.dir + '/' + rest : g.dir || rest;
            if (X.pkgFiles.has('go|' + dir)) return dir;
            return null;
          }
        }
        // no go.mod (GOPATH-style repos): match the import path's tail against package folders
        const parts = spec.split('/');
        for (let i = 1; i < parts.length; i++) { const tail = parts.slice(i).join('/'); if (X.pkgFiles.has('go|' + tail) && parts[0].includes('.')) return tail; }
        return null;
      };
      const goPkgName = (dir) => {
        const files = X.pkgFiles.get('go|' + dir) || [];
        let name = null;
        for (const p of files) { const fm = ctx.fms.get(p); if (fm && fm.pkg && !/_test$/.test(fm.pkg)) { name = fm.pkg; break; } }
        return name || U.basename(dir);
      };

      // ---------- Rust modules ----------
      const rustFile = (crate, segs) => X.rustMods.get(crate + '::' + segs.join('::')) || null;
      /** a::b::c from inside fromPath -> {k:'file'} | {k:'sym'} | {k:'lib'} */
      const rustPath = (parts, fromPath, depth) => {
        if (!parts.length || depth > 5) return null;
        const me = X.rustModOf.get(fromPath);
        if (!me) return null;
        let cur = null, i = 0;
        const head = parts[0];
        if (head === 'crate') { cur = me.segs.length && me.segs[0][0] === '#' ? { crate: me.crate, segs: me.segs.slice(0, me.segs[0] === '#bin' ? 2 : 1) } : { crate: me.crate, segs: [] }; i = 1; }
        else if (head === 'self') { cur = me; i = 1; }
        else if (head === 'super') { cur = me; while (parts[i] === 'super') { cur = { crate: cur.crate, segs: cur.segs.slice(0, -1) }; i++; } }
        else if (head === 'Self') return null;
        else if (X.cargo.crates.has(head)) { cur = { crate: X.cargo.crates.get(head), segs: [] }; i = 1; }
        else if (rustFile(me.crate, me.segs.concat(head))) cur = me;
        else if (rustFile(me.crate, [head])) cur = { crate: me.crate, segs: [] };
        else {
          // an item of this module (`use Foo::Bar` for an enum declared here) or an external crate
          const local = (X.top.get(fromPath) || new Map()).get(head);
          if (local) { let t = symT(local[0]); for (let j = 1; j < parts.length && t; j++) t = memberT(t, parts[j], null); return t; }
          return { k: 'lib', lib: rustLib(ctx, parts), member: parts.slice(1).join('::') };
        }
        for (; i < parts.length; i++) {
          const seg = parts[i];
          const sub = rustFile(cur.crate, cur.segs.concat(seg));
          if (sub) { cur = { crate: cur.crate, segs: cur.segs.concat(seg) }; continue; }
          const file = rustFile(cur.crate, cur.segs);
          if (!file) return null;
          let t = moduleMember(file, seg, depth + 1);
          for (let j = i + 1; j < parts.length && t; j++) t = memberT(t, parts[j], null);
          return t;
        }
        const file = rustFile(cur.crate, cur.segs);
        return file ? { k: 'file', path: file } : null;
      };
      /** name inside a module file: its items, child modules, then what it re-exports (`pub use`) */
      const moduleMember = (file, name, depth) => {
        const top = X.top.get(file);
        if (top && top.has(name)) return symT(pick(top.get(name).filter((s) => s.kind !== 'toplevel')) || null);
        const me = X.rustModOf.get(file);
        if (me) { const sub = rustFile(me.crate, me.segs.concat(name)); if (sub) return { k: 'file', path: sub }; }
        if ((depth || 0) > 4) return null;
        const env = envOf(file);
        if (env.names.has(name)) return env.names.get(name);
        for (const pk of env.pkgs) if (pk !== file) { const m = X.pkgTop.get(env.fam + '|' + pk); if (m && m.has(name)) return symT(m.get(name)[0]); }
        return null;
      };

      // ---------- Dart ----------
      const dartTarget = (spec, fromPath) => {
        if (spec.startsWith('dart:')) return null;
        const m = /^package:([^/]+)\/(.*)$/.exec(spec);
        if (m) { const dir = X.pubspecs.get(m[1]); if (dir == null) return null; const p = (dir ? dir + '/' : '') + 'lib/' + m[2]; return model.files.has(p) ? p : null; }
        return ctx.findFile(spec, fromPath, ['.dart'], []);
      };
      const dartExports = (file, seen) => {
        const out = [];
        if (seen.has(file) || seen.size > 40) return out;
        seen.add(file);
        const fm = ctx.fms.get(file);
        if (!fm) return out;
        for (const im of fm.imports) if (im.kind === 'export') { const t = dartTarget(im.spec, file); if (t) { out.push(X.pkgOf.get(t) || t); out.push(...dartExports(t, seen)); } }
        return out;
      };

      // ---------- per-file scope ----------
      function envOf(path) {
        let env = X.env.get(path);
        if (env) return env;
        const F = model.files.get(path);
        const fm = ctx.fms.get(path);
        const fam = FAMILY[F.lang];
        env = { path, F, fm, fam, lang: F.lang, names: new Map(), pkgs: [], typeStars: [], libStars: [], goImports: [], building: true };
        X.env.set(path, env);
        const own = X.pkgOf.get(path);
        const addImp = (rec) => { if (F.imports.length < 400) F.imports.push(rec); };
        // project-wide usings (C# global / implicit usings) shape name lookup but are not this file's imports
        const fileImport = (target, im) => { if (target && target !== path && !im.implicit) { ctx.fileEdge(path, target, 'import', im.line); addImp({ spec: im.spec, line: im.line, path: target }); } };
        const libImport = (L, im, member) => { if (im.implicit) return; ctx.useLib(path, null, L, member || null, im.line); addImp({ spec: im.spec, line: im.line, lib: L.id }); };
        if (fam === 'jvm') {
          env.pkgs.push(own);
          for (const im of fm.imports) {
            const wild = im.wildcard || /\._$/.test(im.spec);
            const spec = im.spec.replace(/\.\*$|\._$/, '');
            if (wild) {
              if (X.pkgTop.has('jvm|' + spec)) { env.pkgs.push(spec); addImp({ spec: im.spec, line: im.line, dir: spec }); }
              else if (X.fqn.has('jvm:' + spec) && A.TYPEISH.has(X.fqn.get('jvm:' + spec).kind)) { const T = X.fqn.get('jvm:' + spec); env.typeStars.push(T); fileImport(T.file, im); }
              else { const L = jvmLib(ctx, spec); env.libStars.push(L); libImport(L, im); }
              continue;
            }
            const t = jvmImport(spec);
            const name = im.alias || spec.split('.').pop();
            if (t && t.k === 'sym') { env.names.set(name, t); fileImport(t.node.file, im); }
            else { const L = jvmLib(ctx, spec); const member = spec.split('.').filter((p) => /^[A-Z]/.test(p) || p === name).join('.'); env.names.set(name, { k: 'lib', lib: L, member }); libImport(L, im, member || null); }
          }
        } else if (fam === 'cs') {
          const nss = new Set();
          if (fm.pkg) nss.add(fm.pkg);
          for (const s of fm.symbols) if (s.ns && s.ns.length) nss.add(s.ns.join('.'));
          for (const ns of [...nss].sort((a, b) => b.length - a.length)) {
            const parts = ns.split('.');
            for (let i = parts.length; i > 0; i--) { const k = parts.slice(0, i).join('.'); if (!env.pkgs.includes(k)) env.pkgs.push(k); }
          }
          env.pkgs.push('');
          // a using inside a namespace is relative to it: namespace MediatR { using Internal; } -> MediatR.Internal
          const nsList = [...nss].sort((a, b) => b.length - a.length);
          const known = (s) => X.pkgTop.has('cs|' + s) || isRepoNs('cs', s) || X.fqn.has('cs:' + s);
          const csUsingSpec = (s, inNs) => {
            if (known(s) || !inNs) return s;
            for (const ns of nsList) { const parts = ns.split('.'); for (let i = parts.length; i > 0; i--) { const full = parts.slice(0, i).join('.') + '.' + s; if (known(full)) return full; } }
            return s;
          };
          const csImports = fm.imports.filter((im) => !im.global).concat((X.csProj.get(X.csProjOf(path)) || []).filter((g) => g.from !== path || g.global));
          env.csUsings = csImports.filter((im) => !im.alias && !im.static).map((im) => csUsingSpec(im.spec, im.inNs));
          for (const im of csImports) {
            const spec = csUsingSpec(im.spec, im.inNs);
            if (im.alias) {
              if (X.pkgTop.has('cs|' + spec)) env.names.set(im.alias, { k: 'pkg', fam, key: spec });
              else if (X.fqn.has('cs:' + spec)) { env.names.set(im.alias, symT(X.fqn.get('cs:' + spec))); fileImport(X.fqn.get('cs:' + spec).file, im); }
              else { const parts = spec.split('.'); const L = csLib(ctx, parts.filter((p, i) => i < parts.length - 1 || !/^[A-Z]/.test(p) || parts.length === 1).join('.') || spec); env.names.set(im.alias, { k: 'lib', lib: L, member: parts[parts.length - 1] }); libImport(L, im); }
            } else if (im.static) {
              const T = X.fqn.get('cs:' + spec);
              if (T) { env.typeStars.push(T); fileImport(T.file, im); }
              else { const L = csLib(ctx, spec.split('.').slice(0, -1).join('.') || spec); env.libStars.push(L); libImport(L, im); }
            } else if (X.pkgTop.has('cs|' + spec)) { if (!env.pkgs.includes(spec)) env.pkgs.push(spec); if (!im.implicit) addImp({ spec, line: im.line, dir: spec }); }
            else if (!isRepoNs('cs', spec)) { const L = csLib(ctx, spec); env.libStars.push(L); libImport(L, im); }
          }
        } else if (fam === 'go') {
          env.pkgs.push(own);
          for (const im of fm.imports) {
            const dir = goDir(im.spec);
            if (dir != null) {
              if (im.alias === '.') env.pkgs.push(dir);
              else if (im.alias !== '_') env.names.set(im.alias || goPkgName(dir), { k: 'pkg', fam, key: dir });
              env.goImports.push({ dir, im });
              addImp({ spec: im.spec, line: im.line, dir });
            } else {
              const L = goLib(ctx, im.spec);
              const name = im.alias || im.spec.split('/').filter((p) => !/^v\d+$/.test(p)).pop().replace(/^go-|\.v\d+$|-go$/g, '').replace(/[^\w]/g, '');
              if (im.alias !== '_' && im.alias !== '.') env.names.set(name, { k: 'lib', lib: L, member: '' });
              else if (im.alias === '.') env.libStars.push(L);
              libImport(L, im);
            }
          }
        } else if (fam === 'rust') {
          env.pkgs.push(path);
          const me = X.rustModOf.get(path);
          for (const m of fm.mods || []) {
            let child = me ? rustFile(me.crate, me.segs.concat(m.name)) : null;
            if (!child) { // a module file next to a crate root that lives outside src/ (tests/x.rs: mod common;)
              const dir = U.dirname(path);
              const own = /(^|\/)(mod|lib|main)\.rs$/.test(path) || me && me.segs.length && me.segs[0][0] === '#' ? dir : path.replace(/\.rs$/, '');
              child = [own + '/' + m.name + '.rs', own + '/' + m.name + '/mod.rs'].map((p) => p.replace(/^\//, '')).find((p) => model.files.has(p)) || null;
            }
            if (child) { env.names.set(m.name, { k: 'file', path: child }); fileImport(child, { spec: 'mod ' + m.name, line: m.line }); }
          }
          for (const im of fm.imports) {
            const parts = im.spec.split('::');
            if (im.wildcard) {
              const t = rustPath(parts.slice(0, -1), path, 0);
              if (t && t.k === 'file') { if (t.path !== path) { env.pkgs.push(t.path); fileImport(t.path, im); } }
              else if (t && t.k === 'sym' && A.TYPEISH.has(t.node.kind)) { env.typeStars.push(t.node); fileImport(t.node.file, im); }
              else if (t && t.k === 'lib') { env.libStars.push(t.lib); libImport(t.lib, im); }
              continue;
            }
            const t = rustPath(parts, path, 0);
            const name = im.alias || parts[parts.length - 1];
            if (!t) continue;
            env.names.set(name, t);
            if (t.k === 'file') fileImport(t.path, im);
            else if (t.k === 'sym') fileImport(t.node.file, im);
            else if (t.k === 'lib') libImport(t.lib, im, t.member || null);
          }
        } else if (fam === 'swift') {
          env.pkgs.push(own);
          for (const im of fm.imports) {
            if (X.swiftMods.has(im.spec) && im.spec !== own) { env.pkgs.push(im.spec); addImp({ spec: im.spec, line: im.line, dir: im.spec }); }
            else if (im.spec !== own) { const L = swiftLib(ctx, im.spec); env.libStars.push(L); libImport(L, im); }
          }
        } else if (fam === 'dart') {
          env.pkgs.push(own);
          const seen = new Set([path]);
          for (const im of fm.imports) {
            const tgt = dartTarget(im.spec, path);
            if (im.kind === 'part') { if (tgt) fileImport(tgt, im); continue; }
            if (tgt) {
              fileImport(tgt, im);
              const libs = [X.pkgOf.get(tgt) || tgt].concat(dartExports(tgt, seen));
              if (im.alias) env.names.set(im.alias, { k: 'pkgs', keys: libs });
              else if (im.kind !== 'export') for (const k of libs) if (!env.pkgs.includes(k)) env.pkgs.push(k);
            } else {
              const L = dartLib(ctx, im.spec);
              if (im.alias) env.names.set(im.alias, { k: 'lib', lib: L, member: '' });
              else env.libStars.push(L);
              libImport(L, im);
            }
          }
        } else if (fam === 'php') {
          const nss = new Set([fm.pkg || '']);
          for (const s of fm.symbols) if (s.ns && s.ns.length) nss.add(s.ns.join('\\'));
          for (const ns of nss) env.pkgs.push(ns);
          if (!env.pkgs.includes('')) env.pkgs.push('');
          for (const im of fm.imports) {
            if (im.kind === 'include') {
              const spec = im.spec.replace(/^\.\//, '');
              const t = ctx.findFile(spec, path, [], []) || ctx.resolveFileRef(spec, path);
              if (t) fileImport(t, im);
              continue;
            }
            const spec = im.spec.replace(/^\\/, '');
            const name = im.alias || spec.split('\\').pop();
            const node = X.fqn.get('php:' + spec);
            if (node) { env.names.set(name, symT(node)); fileImport(node.file, im); }
            else if (X.pkgTop.has('php|' + spec)) env.names.set(name, { k: 'pkg', fam, key: spec });
            else { const L = phpLib(ctx, spec); env.names.set(name, { k: 'lib', lib: L, member: name }); libImport(L, im, name); }
          }
        }
        env.building = false;
        return env;
      }
      function isRepoNs(fam, ns) {
        if (!X.nsCache) {
          X.nsCache = new Set();
          for (const key of X.pkgTop.keys()) {
            const [f, k] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
            const parts = k.split(sepOf(f));
            for (let i = 1; i <= parts.length; i++) X.nsCache.add(f + '|' + parts.slice(0, i).join(sepOf(f)));
          }
        }
        return X.nsCache.has(fam + '|' + ns);
      }
      function jvmImport(spec) {
        const node = X.fqn.get('jvm:' + spec);
        if (node) return symT(node);
        const parts = spec.split('.');
        const last = parts.pop();
        const owner = parts.join('.');
        const T = X.fqn.get('jvm:' + owner);
        if (T && A.TYPEISH.has(T.kind)) { const m = memberOf(T, last, null, 0); return m ? symT(m) : symT(T); }
        const m = X.pkgTop.get('jvm|' + owner);
        if (m && m.has(last)) return symT(m.get(last)[0]);
        return null;
      }

      // ---------- types and members ----------
      const groupOf = (T) => X.group.get(famOf(T.file) + ':' + T.qname) || [T];
      const extKey = (T) => { const fam = famOf(T.file); return fam === 'go' ? 'go:' + U.dirname(T.file) + ':' + T.name : fam + ':' + T.name; };
      const basesCache = new Map();
      function basesOf(T) {
        if (basesCache.has(T.id)) return basesCache.get(T.id);
        basesCache.set(T.id, []);
        const out = [];
        for (const G of groupOf(T)) {
          for (const b of G.bases || []) {
            const env = envOf(G.file);
            const t = typeTarget(b, env, G.parent ? sym(G.parent) : null);
            if (t && t.k === 'sym' && A.TYPEISH.has(t.node.kind) && t.node !== T && !out.includes(t.node)) out.push(t.node);
          }
        }
        basesCache.set(T.id, out);
        return out;
      }
      /** Member `name` of type T (methods, properties, nested types; inherited; Kotlin companions). */
      function memberOf(T, name, argc, depth) {
        if (!T || depth > 6) return null;
        const cands = [];
        for (const G of groupOf(T)) {
          const k = X.kids.get(G.id);
          if (k && k.has(name)) cands.push(...k.get(name));
        }
        const e = X.ext.get(extKey(T));
        if (e && e.has(name)) cands.push(...e.get(name));
        if (cands.length) return pick(cands, argc);
        for (const G of groupOf(T)) {
          const k = X.kids.get(G.id);
          if (!k) continue;
          for (const [, arr] of k) for (const c of arr) if (A.TYPEISH.has(c.kind) && c.raw && (c.name === 'Companion' || c.raw.companion)) { const r = memberOf(c, name, argc, depth + 1); if (r) return r; }
        }
        for (const B of basesOf(T)) { const r = memberOf(B, name, argc, depth + 1); if (r) return r; }
        return null;
      }
      /** Library classes T inherits from, directly or through repo bases: class AppTest extends TestCase (PHPUnit),
       *  MainActivity : AppCompatActivity(), _HomeState extends State<Home>, HomeController : Controller. */
      const libBasesCache = new Map();
      function libBasesOf(T) {
        if (libBasesCache.has(T.id)) return libBasesCache.get(T.id);
        libBasesCache.set(T.id, []);
        const out = [];
        const seen = new Set([T]);
        const queue = [T];
        while (queue.length && out.length < 4) {
          const S = queue.shift();
          for (const G of groupOf(S)) {
            for (const b of G.bases || []) {
              const t = typeTarget(b, envOf(G.file), G.parent ? sym(G.parent) : null);
              if (t && t.k === 'lib') out.push({ lib: t.lib, member: t.member || b });
              else if (!t && /^[A-Z]/.test(b)) { const L = guessLib(envOf(G.file)); if (L) out.push({ lib: L, member: b }); } // class Proto: URLProtocol, State<Home>
            }
          }
          for (const B of basesOf(S)) if (!seen.has(B)) { seen.add(B); queue.push(B); }
        }
        libBasesCache.set(T.id, out);
        return out;
      }
      /** members every class / enum has without saying so: getClass(), GetType(), toString(), Kind.name(), values() */
      const ROOT_METHODS = { jvm: /^(getClass|toString|equals|hashCode|wait|notify|notifyAll|clone|finalize|javaClass)$/, cs: /^(GetType|ToString|Equals|GetHashCode|MemberwiseClone|ReferenceEquals)$/, dart: /^(toString|hashCode|runtimeType|noSuchMethod)$/ };
      const ENUM_METHODS = { jvm: /^(name|ordinal|values|valueOf|compareTo|getDeclaringClass|entries)$/, cs: /^(HasFlag|CompareTo|GetValues|GetNames|Parse|TryParse)$/, dart: /^(name|index|values)$/, swift: /^(rawValue|allCases)$/ };
      function rootLib(fam) {
        if (fam === 'jvm') return ctx.lib('jvm', 'java.lang', 'java.lang', 'stdlib', jvmLib(ctx, 'java').id);
        if (fam === 'cs') return csLib(ctx, 'System');
        if (fam === 'dart') return dartLib(ctx, 'dart:core');
        return swiftLib(ctx, 'Swift');
      }
      function rootMember(T, name) {
        const fam = famOf(T.file);
        if (T.kind === 'enum' && ENUM_METHODS[fam] && ENUM_METHODS[fam].test(name)) return { k: 'lib', lib: rootLib(fam), member: 'Enum.' + name };
        if (ROOT_METHODS[fam] && ROOT_METHODS[fam].test(name)) return { k: 'lib', lib: rootLib(fam), member: 'Object.' + name };
        return null;
      }
      let curEnv = null; // the file being resolved: C# extension methods depend on its usings
      const CS_EXT = [
        [/^Should/, ['Shouldly', 'FluentAssertions']],
        [/^(Where|Select|SelectMany|First|FirstOrDefault|Last|LastOrDefault|Single|SingleOrDefault|Any|All|Count|LongCount|Sum|Min|Max|MinBy|MaxBy|Average|OrderBy|OrderByDescending|ThenBy|ThenByDescending|GroupBy|ToList|ToArray|ToDictionary|ToHashSet|ToLookup|Distinct|DistinctBy|Skip|SkipWhile|Take|TakeWhile|Concat|Zip|Aggregate|Contains|Cast|OfType|Reverse|AsEnumerable|AsQueryable|DefaultIfEmpty|Except|ExceptBy|Intersect|Union|SequenceEqual|ElementAt|ElementAtOrDefault|Append|Prepend|Chunk|GroupJoin)$/, ['System.Linq']],
        [/^(Add(Singleton|Scoped|Transient|Logging|Options|HttpClient|Keyed\w+)|TryAdd\w*|GetRequiredService|GetService|GetServices|GetKeyedService|GetRequiredKeyedService|BuildServiceProvider|CreateScope|CreateAsyncScope)$/, ['Microsoft.Extensions.DependencyInjection']],
        [/^(Log(Trace|Debug|Information|Warning|Error|Critical)|BeginScope)$/, ['Microsoft.Extensions.Logging']],
      ];
      function extMember(name) {
        if (!curEnv || curEnv.fam !== 'cs') return null;
        for (const [re, nss] of CS_EXT) {
          if (!re.test(name)) continue;
          const used = curEnv.csUsings || [];
          const hit = nss.find((ns) => used.some((u) => u === ns || u.startsWith(ns + '.')));
          return { k: 'lib', lib: csLib(ctx, hit || nss[0]), member: name, weak: !hit };
        }
        return null;
      }
      /** member `name` of T that must come from a library base class */
      function libMember(T, name) {
        const lb = libBasesOf(T);
        if (!lb.length) return rootMember(T, name);
        const b = lb[0];
        return { k: 'lib', lib: b.lib, member: (b.member ? b.member + '.' : '') + name };
      }
      function ctorOf(T, argc) {
        const cands = [];
        for (const G of groupOf(T)) { const k = X.kids.get(G.id); if (k) for (const [, arr] of k) for (const c of arr) if (c.kind === 'constructor') cands.push(c); }
        return pick(cands, argc);
      }
      /** declared type of field `f` of type T (searching bases) -> {ty, T} */
      function fieldType(T, f, depth) {
        if (!T || depth > 5) return null;
        for (const G of groupOf(T)) { const ft = G.raw && G.raw.fieldTypes; if (ft && ft.has(f)) return { ty: ft.get(f), T: G }; }
        for (const B of basesOf(T)) { const r = fieldType(B, f, depth + 1); if (r) return r; }
        return null;
      }
      function enclosingType(node) {
        for (let s = node; s; s = s.parent ? sym(s.parent) : null) {
          if (A.TYPEISH.has(s.kind)) return s;
          const raw = s.raw;
          const own = raw && (raw.recv ? raw.recv.type : raw.ownerName);
          if (own && !s.parent) {
            const t = lookupName(own, envOf(s.file), null, true);
            if (t && t.k === 'sym' && A.TYPEISH.has(t.node.kind)) return t.node;
            return null;
          }
        }
        return null;
      }
      /** 'Foo' / 'pkg.Foo' / 'a.b.C' -> target; '@a.b.f' = "whatever a.b.f() returns" */
      function typeTarget(ty, env, scopeNode) {
        if (!ty || ty === 'param' || ty === 'var') return null;
        if (ty[0] === '@') return calleeType(ty, env, scopeNode);
        const parts = ty.split('.');
        if (parts.length === 1 && scopeNode && isGenericParam(ty, scopeNode)) return null; // fn f<E>(e: E) / struct W<D> { inner: D }
        // nested types of the enclosing classes (and their bases) come first: `Builder` inside AnnotationSpec is AnnotationSpec.Builder
        let t = scopeNode ? nestedType(parts[0], scopeNode) : null;
        if (!t) t = lookupName(parts[0], env, scopeNode, true);
        if (!t && parts.length > 1 && (env.fam === 'jvm' || env.fam === 'cs')) {
          const node = X.fqn.get(env.fam + ':' + ty);
          if (node) return symT(node);
          if (env.fam === 'cs') { const rel = csRelative(ty, env, scopeNode); if (rel) return symT(rel); }
          for (let i = parts.length - 1; i > 0; i--) { const n2 = X.fqn.get(env.fam + ':' + parts.slice(0, i).join('.')); if (n2) { t = symT(n2); for (let j = i; j < parts.length && t; j++) t = memberT(t, parts[j], null); return t; } }
        }
        for (let i = 1; i < parts.length && t; i++) t = memberT(t, parts[i], null);
        if (!t && parts.length > 1) { const L = libRoot(env.fam, parts.slice(0, -1)); if (L) return { k: 'lib', lib: L, member: parts[parts.length - 1] }; } // System.Threading.CancellationToken
        return t;
      }
      /** a fully qualified name that starts in a platform namespace (not shadowed by the repo) -> its library */
      function libRoot(fam, parts) {
        const head = parts[0];
        if (fam === 'cs' && (head === 'System' || head === 'Microsoft') && !isRepoNs('cs', head)) return csLib(ctx, parts.join('.'));
        if (fam === 'cs' && parts.length && csRoots().has(head)) return csLib(ctx, parts.join('.')); // DryIoc.Container, Lamar.Container
        if (fam === 'rust' && X.cargo && (RUST_STD.has(head) || X.cargo.deps.has(head)) && !X.cargo.crates.has(head)) return rustLib(ctx, parts); // core::result::Result, trybuild::TestCases
        if (fam === 'jvm' && /^(java|javax|jakarta|kotlin|kotlinx|android|androidx|scala|groovy|sun|jdk)$/.test(head) && !isRepoNs('jvm', head) && parts.length > 1) {
          return jvmLib(ctx, parts.filter((p) => /^[a-z_]/.test(p)).join('.'));
        }
        return null;
      }
      /** t.name (as a member reference) */
      function memberT(t, name, argc) {
        if (!t) return null;
        switch (t.k) {
          case 'sym': {
            const n = t.node;
            if (A.TYPEISH.has(n.kind)) {
              const m = memberOf(n, name, argc, 0);
              if (m) return symT(m);
              if (variantOf(n, name)) return symT(n); // Enum::Variant(..) builds the enum
              if (n.raw && n.raw.aliasOf) { const at = aliasTarget(n); if (at) return memberT(at, name, argc); } // type Result<T> = core::result::Result<T, Error>
              return libMember(n, name) || extMember(name);
            }
            return null;
          }
          case 'inst': { const m = memberOf(t.node, name, argc, 0); return m ? symT(m) : variantOf(t.node, name) ? symT(t.node) : libMember(t.node, name) || extMember(name); } // Self::Variant, xs.Where(..)
          case 'pkg': {
            const f = t.fam || 'go';
            const m = X.pkgTop.get(f + '|' + t.key);
            if (m && m.has(name)) return symT(pick(m.get(name), argc));
            const sub = t.key ? t.key + sepOf(f) + name : name;
            if (isRepoNs(f, sub)) return { k: 'pkg', fam: f, key: sub };
            return null;
          }
          case 'pkgs': { for (const key of t.keys) { const m = X.pkgTop.get('dart|' + key); if (m && m.has(name)) return symT(pick(m.get(name), argc)); } return null; }
          case 'file': return moduleMember(t.path, name, 0);
          case 'lib': return { k: 'lib', lib: t.lib, member: t.member ? t.member + '.' + name : name };
          case 'bases': { for (const B of t.list) { const m = memberOf(B, name, argc, 0); if (m) return symT(m); } return t.T ? libMember(t.T, name) : null; }
          default: return null;
        }
      }
      /** C#: `Inner.Type` written relative to the enclosing namespaces (inside namespace A.B, `C.D` may be A.B.C.D or A.C.D) */
      function csRelative(q, env, scopeNode) {
        const raw = scopeNode && scopeNode.raw;
        const segs = raw && raw.ns && raw.ns.length ? raw.ns : (env.fm.pkg || '').split('.').filter(Boolean);
        for (let i = segs.length; i > 0; i--) { const n2 = X.fqn.get('cs:' + segs.slice(0, i).join('.') + '.' + q); if (n2) return n2; }
        return null;
      }
      function csRelativeNs(q, env, scopeNode) {
        const raw = scopeNode && scopeNode.raw;
        const segs = raw && raw.ns && raw.ns.length ? raw.ns : (env.fm.pkg || '').split('.').filter(Boolean);
        for (let i = segs.length; i > 0; i--) { const full = segs.slice(0, i).join('.') + '.' + q; if (isRepoNs('cs', full)) return full; }
        return null;
      }
      /** first segments of the namespaces C# files import that are not the repo's: DryIoc, Lamar, Shouldly .. */
      let csRootsCache = null;
      function csRoots() {
        if (csRootsCache) return csRootsCache;
        csRootsCache = new Set();
        const repoSegs = new Set(); // Internal in MediatR.Internal: a relative using, no library
        for (const key of X.pkgTop.keys()) if (key.startsWith('cs|')) for (const p of key.slice(3).split('.')) repoSegs.add(p);
        for (const p of X.paths) { if (famOf(p) !== 'cs') continue; for (const im of ctx.fms.get(p).imports || []) { const h = (im.spec || '').split('.')[0]; if (h && !isRepoNs('cs', h) && !(im.inNs && repoSegs.has(h))) csRootsCache.add(h); } }
        return csRootsCache;
      }
      /** `name` is a type parameter of node or of what encloses it */
      function isGenericParam(name, node) {
        for (let s = node, d = 0; s && d < 8; s = s.parent ? sym(s.parent) : null, d++) if (s.raw && s.raw.generics && s.raw.generics.has(name)) return true;
        return false;
      }
      /** `name` is a case of enum T (Rust variants, Java / Kotlin constants, Swift cases ..) */
      function variantOf(T, name) {
        for (const G of groupOf(T)) if (G.raw && G.raw.variants && G.raw.variants.has(name)) return true;
        return false;
      }
      /** what a type alias stands for (null when unknown / itself) */
      const aliasCache = new Map();
      function aliasTarget(n) {
        if (aliasCache.has(n.id)) return aliasCache.get(n.id);
        aliasCache.set(n.id, null);
        const env = envOf(n.file);
        let t = typeTarget(n.raw.aliasOf, env, n.parent ? sym(n.parent) : null);
        if (t && (t.k === 'sym' || t.k === 'inst') && t.node === n) t = implicitLib(n.raw.aliasOf.split('.').pop(), env); // type Result<T> = Result<T, Error>
        if (t && t.k === 'unknown') t = null;
        aliasCache.set(n.id, t || null);
        return t || null;
      }
      const nestedCache = new Map();
      function nestedType(name, scopeNode) {
        const T0 = enclosingType(scopeNode);
        if (!T0) return null;
        const key = T0.id + '|' + name;
        if (nestedCache.has(key)) return nestedCache.get(key);
        let out = null;
        for (let T = T0, d = 0; T && d < 6 && !out; T = T.parent ? enclosingType(sym(T.parent)) : null, d++) {
          if (T.name === name) { out = symT(T); break; }
          const m = memberOf(T, name, null, 0);
          if (m && A.TYPEISH.has(m.kind)) out = symT(m);
        }
        nestedCache.set(key, out);
        return out;
      }
      /** value-level walk: `x.field` where x is an instance -> the field's type as an instance */
      function valueT(t, name) {
        if (!t) return null;
        if (t.k === 'inst' || (t.k === 'sym' && A.TYPEISH.has(t.node.kind))) {
          const T = t.node;
          const ft = fieldType(T, name, 0);
          if (ft) { const tt = typeTarget(ft.ty, envOf(ft.T.file), ft.T); return asInst(tt) || { k: 'unknown' }; } // a field of a generic / unknown type
          const m = memberOf(T, name, null, 0);
          if (m && A.TYPEISH.has(m.kind)) return symT(m); // nested type / companion: Outer.Inner
          if (!m && variantOf(T, name)) return { k: 'inst', node: T }; // Color.RED
          if (!m && t.k === 'sym' && name === 'this') return { k: 'inst', node: T }; // Outer.this.x()
          if (!m && t.k === 'sym' && name === 'class' && famOf(T.file) === 'jvm') return { k: 'lib', lib: rootLib('jvm'), member: 'Class' }; // Foo.class.getName()
          if (m) { const rt = m.raw && m.raw.retType; const tt = rt ? asInst(typeTarget(rt, envOf(m.file), m)) : null; return tt || { k: 'unknown' }; } // a getter / property: its declared type
          return libMember(T, name); // a property inherited from a library class: this.window.decorView

        }
        return memberT(t, name, null);
      }
      const asInst = (t) => (t && t.k === 'sym' && A.TYPEISH.has(t.node.kind) ? { k: 'inst', node: t.node } : t);
      /** Return-type inference: resolve the callee of `x = a.b.f(..)` and use its declared (or expression-body) result type. */
      const calleeCache = new Map();
      let calleeDepth = 0;
      function calleeType(ty, env, scopeNode) {
        const key = (scopeNode ? scopeNode.id : env.path) + '|' + ty;
        if (calleeCache.has(key)) return calleeCache.get(key);
        calleeCache.set(key, null); // recursion guard (f returns g() returns f() ...)
        let out = null;
        const savedLabels = curLabels;
        curLabels = null;
        if (calleeDepth < 8) {
          calleeDepth++;
          try {
            let body = ty.slice(1), pos = -1;
            const hash = body.indexOf('#');
            if (hash >= 0) { pos = +body.slice(hash + 1); body = body.slice(0, hash); } // the pos-th result of a tuple / multiple results
            const parts = body.split('.');
            const c = { name: parts.pop(), chain: parts, argc: null, line: 0 };
            const raw = scopeNode ? scopeNode.raw : null;
            const t = c.chain.length ? resolveChain(c, scopeNode, raw, env) : resolveBare(c, scopeNode, raw, env);
            out = resultOf(t, pos);
          } finally { calleeDepth--; }
        }
        curLabels = savedLabels;
        calleeCache.set(key, out);
        return out;
      }
      function resultOf(t, pos) {
        if (!t || t.k === 'unknown') return null;
        if (t.k === 'lib') return { k: 'lib', lib: t.lib, member: t.member ? t.member + '()' : '' }; // an object handed out by a library
        if (t.k !== 'sym' && t.k !== 'inst') return null;
        const n = t.node;
        if (A.TYPEISH.has(n.kind)) return symT(n); // Foo(..) / Foo.new(..) style construction
        if (n.kind === 'constructor') { const T = enclosingType(n); return T ? symT(T) : null; }
        const rt = n.raw && (pos >= 0 ? n.raw.retTuple && n.raw.retTuple[pos] : n.raw.retType);
        if (!rt || /^(void|Unit|Nothing|never|unit|\(\)|mixed|dynamic|Any|Object|object|any|T|R|E|V|K)$/.test(rt)) return null;
        return typeTarget(rt, envOf(n.file), n);
      }

      /** Bare name -> target, from inside scopeNode (null = file level). */
      function lookupName(name, env, scopeNode, typeOnly) {
        const fam = env.fam;
        const top = X.top.get(env.path);
        if (top && top.has(name)) {
          let c = top.get(name).filter((s) => s.kind !== 'toplevel');
          if (fam === 'rust' && c.length) { const ns = scopeNode ? scopeNode.ns || '' : ''; const same = c.filter((s) => (s.ns || '') === ns); c = same.length ? same : ns ? c : c.filter((s) => !s.ns); } // items of an inline `mod x { }` are not visible outside it
          if (c.length) return symT(c.find((s) => A.TYPEISH.has(s.kind)) && typeOnly ? c.find((s) => A.TYPEISH.has(s.kind)) : c[0]); }
        if (env.names.has(name)) return env.names.get(name);
        for (const k of env.pkgs) {
          const m = X.pkgTop.get(fam + '|' + k);
          if (m && m.has(name)) { const c = m.get(name); return symT((typeOnly && c.find((s) => A.TYPEISH.has(s.kind))) || c[0]); }
        }
        for (const T of env.typeStars) { const m = memberOf(T, name, null, 0); if (m) return symT(m); if (variantOf(T, name)) return symT(T); } // use Enum::*; then Variant
        // platform names that need no import
        const L = implicitLib(name, env);
        if (L) return L;
        if (env.libStars.length) {
          for (const L of env.libStars) if (libExports(L, name)) return { k: 'lib', lib: L, member: name };
          if (/^[A-Z]/.test(name)) {
            const prefer = env.libStars.find((l) => /flutter/.test(l.key)) || (env.libStars.length === 1 ? env.libStars[0] : null) || (fam === 'cs' ? soleThirdParty(env) : null);
            if (prefer) return { k: 'lib', lib: prefer, member: name, weak: true };
          } else if (fam === 'jvm' || !X.funcs.has(fam + ':' + name) && !X.methods.has(fam + ':' + name)) { // Java: a bare call that is no member can only be a static import
            // expect(..) / assertEquals(..) / when(..): a free function of the one third-party library imported with a wildcard
            const third = [...new Set(env.libStars.filter((l) => l.kind !== 'stdlib'))];
            if (third.length === 1) return { k: 'lib', lib: third[0], member: name, weak: true };
          }
        }
        // one type with that name in the whole family (C# namespaces we did not see, Swift modules, missed imports)
        const types = X.types.get(fam + ':' + name);
        if (types && types.length && types.every((t) => t.qname === types[0].qname)) return symT(types[0], 0.7);
        return null;
      }
      /** the single third-party library (by root) among the file's wildcard imports, platform namespaces aside */
      function soleThirdParty(env) {
        const rootOf = (l) => { let x = l; for (let d = 0; x.parent && model.libs.get(x.parent) && d < 4; d++) x = model.libs.get(x.parent); return x; };
        const third = [...new Set(env.libStars.filter((l) => l.kind !== 'stdlib' && !/^Microsoft\./.test(l.key)).map(rootOf))];
        return third.length === 1 ? third[0] : null;
      }
      /** does library L (or its parent) export `name`, as far as the catalogs know */
      function libExports(L, name) {
        for (let x = L, d = 0; x && d < 3; x = x.parent ? model.libs.get(x.parent) : null, d++) {
          if (x.eco === 'dart') { const ex = DART_EXPORTS.get(x.key); if (ex && ex.has(name)) return true; }
          if (x.eco === 'swift' && x.key.startsWith('apple/')) { const ex = SWIFT_FW_TYPES[x.key.slice(6)]; if (ex && ex.has(name)) return true; }
        }
        return false;
      }
      /** the library an unknown base class most likely comes from: the UI framework / the one third-party wildcard import */
      function guessLib(env) {
        const stars = env.libStars;
        if (!stars.length) return null;
        if (env.fam === 'swift') return stars.find((l) => /^apple\/(UIKit|SwiftUI|AppKit)$/.test(l.key)) || stars.find((l) => l.key === 'apple/Foundation') || null;
        if (env.fam === 'dart') return stars.find((l) => /^flutter/.test(l.key)) || null;
        const third = [...new Set(stars.filter((l) => l.kind !== 'stdlib'))];
        return third.length === 1 ? third[0] : null;
      }
      function implicitLib(name, env) {
        switch (env.lang) {
          case 'java': case 'groovy':
            if (JAVA_LANG.has(name)) return { k: 'lib', lib: ctx.lib('jvm', 'java.lang', 'java.lang', 'stdlib', jvmLib(ctx, 'java').id), member: name };
            break;
          case 'kotlin':
            if (KOTLIN_STD.has(name)) return { k: 'lib', lib: ctx.lib('jvm', 'kotlin', 'Kotlin Standard Library', 'stdlib'), member: name };
            if (JAVA_LANG.has(name)) return { k: 'lib', lib: ctx.lib('jvm', 'java.lang', 'java.lang', 'stdlib', jvmLib(ctx, 'java').id), member: name };
            break;
          case 'scala':
            if (SCALA_STD.has(name)) return { k: 'lib', lib: ctx.lib('jvm', 'scala', 'Scala Standard Library', 'stdlib'), member: name };
            break;
          case 'csharp': {
            if (CS_BCL.has(name)) return { k: 'lib', lib: csLib(ctx, 'System'), member: name };
            if (Object.prototype.hasOwnProperty.call(CS_ALIASES, name)) return { k: 'lib', lib: csLib(ctx, 'System'), member: CS_ALIASES[name] };
            const nss = CS_TYPES.get(name);
            if (nss) {
              const used = env.csUsings || [];
              const hit = nss.find((ns) => used.some((u) => u === ns || u.startsWith(ns + '.'))) || (nss.length === 1 ? nss[0] : null);
              if (hit) return { k: 'lib', lib: csLib(ctx, hit), member: name };
            }
            if (/^[A-Z]\w*Exception$/.test(name)) return { k: 'lib', lib: csLib(ctx, 'System'), member: name };
            break;
          }
          case 'swift':
            for (const fw in SWIFT_FW_TYPES) if (SWIFT_FW_TYPES[fw].has(name) && (env.libStars.some((l) => l.key === 'apple/' + fw) || fw === 'Foundation' && env.libStars.some((l) => /apple\/(UIKit|SwiftUI|AppKit|XCTest|Combine|CoreData|MapKit|WebKit)/.test(l.key)))) return { k: 'lib', lib: swiftLib(ctx, fw), member: name };
            if (SWIFT_STD.has(name)) return { k: 'lib', lib: swiftLib(ctx, 'Swift'), member: name };
            break;
          case 'dart':
            if (DART_CORE.has(name)) return { k: 'lib', lib: dartLib(ctx, 'dart:core'), member: name };
            break;
          case 'rust':
            if (RUST_PRELUDE.has(name)) return { k: 'lib', lib: rustLib(ctx, ['std', 'prelude']), member: name };
            break;
          case 'php':
            if (PHP_BUILTINS.has(name)) return { k: 'lib', lib: ctx.lib('php', '<php>', 'PHP Standard Library', 'stdlib'), member: name };
            break;
          default: break;
        }
        return null;
      }

      /** Target of a call / reference with a receiver chain. */
      function resolveChain(c, node, raw, env) {
        const ch = c.chain;
        const head = ch[0];
        let t = null;
        // Rust module paths: crate::error::ErrorImpl::error(..), super::helper(..), ::anyhow::Ok(..)
        if (env.fam === 'rust' && c.path && (head === 'crate' || head === 'super' || head === 'self' || X.cargo.crates.has(head) && !(raw && raw.locals.has(head)) && !lookupName(head, env, node, false))) {
          return rustPath(ch.concat(c.name), env.path, 0);
        }
        if (SELF.has(head)) { const T = enclosingType(node); t = T ? { k: 'inst', node: T } : null; if (!t) return { k: 'unknown' }; }
        else if (SUPER.has(head)) { const T = enclosingType(node); if (!T) return { k: 'unknown' }; t = { k: 'bases', list: basesOf(T), T }; if (!t.list.length && !libBasesOf(T).length) return { k: 'unknown' }; }
        else if (head === '<expr>' || head === '_' || head === 'it') return { k: 'unknown' };
        else if (raw && raw.locals.has(head) || localInOuter(node, head)) {
          const ty = raw && raw.locals.has(head) ? raw.locals.get(head) : localInOuter(node, head);
          t = asInst(typeTarget(ty, env, node));
          if (!t) return { k: 'unknown' };
        } else {
          const T = enclosingType(node);
          let ft = T ? fieldType(T, head, 0) : null;
          for (let O = T && T.parent ? enclosingType(sym(T.parent)) : null, d = 0; !ft && O && d < 4; O = O.parent ? enclosingType(sym(O.parent)) : null, d++) ft = fieldType(O, head, 0); // a field of an outer class
          const pv = ft ? null : pkgVar(head, env);
          if (ft) { t = asInst(typeTarget(ft.ty, envOf(ft.T.file), ft.T)); if (!t) return { k: 'unknown' }; }
          else if (pv) { t = asInst(typeTarget(pv.ty, envOf(pv.path), null)); if (!t) return { k: 'unknown' }; }
          else {
            // a nested type / member of the enclosing type used as a qualifier (Outer.Inner.make())
            const m = T && IMPLICIT_THIS.has(env.lang) ? memberOf(T, head, null, 0) : null;
            if (m && A.TYPEISH.has(m.kind)) t = symT(m);
            else t = lookupName(head, env, node, false);
            if (t && t.k === 'sym' && A.FUNCTIONISH.has(t.node.kind)) return { k: 'unknown' }; // f().x(): result type unknown
            // fully qualified names: com.example.Foo.bar(), \App\Models\User::find(), System.IO.File.Exists()
            if (!t && (env.fam === 'jvm' || env.fam === 'cs' || env.fam === 'php')) {
              const sep = sepOf(env.fam);
              for (let i = ch.length; i > 0; i--) {
                const q = ch.slice(0, i).join(sep);
                const n2 = X.fqn.get(env.fam + ':' + q) || (env.fam === 'cs' && i > 1 ? csRelative(q, env, node) : null);
                if (n2) { t = symT(n2); for (let j = i; j < ch.length && t && t.k !== 'unknown'; j++) t = valueT(t, ch[j]); return t ? (t.k === 'unknown' ? t : memberT(t, c.name, c.argc) || (t.k === 'lib' ? t : null)) : null; }
                const relNs = env.fam === 'cs' && i > 1 && !isRepoNs(env.fam, q) ? csRelativeNs(q, env, node) : null;
                if (isRepoNs(env.fam, q) || relNs) { t = { k: 'pkg', fam: env.fam, key: relNs || q }; for (let j = i; j < ch.length && t; j++) t = memberT(t, ch[j], null); return t ? memberT(t, c.name, c.argc) : null; }
              }
            }
            if (!t) { const L = libRoot(env.fam, ch); if (L) return { k: 'lib', lib: L, member: ch.slice(1).filter((p) => /^[A-Z]/.test(p)).concat(c.name).join('.') }; } // System.IO.File.Exists(..), java.util.Objects.hash(..)
            if (!t && env.fam === 'rust' && !c.path && /^[a-z_]/.test(head)) return { k: 'unknown' }; // a pattern / closure binding: if let Err(err) = .., |w| w.len()
            if (!t && T && IMPLICIT_THIS.has(env.lang)) t = libMember(T, head); // inherited library property: view.addSubview(..), context.getString(..)
          }
        }
        for (let i = 1; i < ch.length && t && t.k !== 'unknown'; i++) t = valueT(t, ch[i]);
        if (!t) return null;
        if (t.k === 'unknown') return t;
        if (t.k === 'pkg' && !t.fam) t.fam = env.fam;
        // obj.callback(..): a field holding a function value (Go func fields, Kotlin `(T) -> R` properties, C# delegates)
        if ((t.k === 'inst' || t.k === 'sym' && A.TYPEISH.has(t.node.kind)) && fieldType(t.node, c.name, 0) && !memberOf(t.node, c.name, c.argc, 0)) return { k: 'unknown' };
        return memberT(t, c.name, c.argc);
      }
      /** package / file level variable with a known type */
      function pkgVar(name, env) {
        const own = env.fm.varTypes && env.fm.varTypes.get(name);
        if (own) return { ty: own, path: env.path };
        const m = X.pkgVars.get(env.fam + '|' + X.pkgOf.get(env.path));
        return (m && m.get(name)) || null;
      }
      /** locals of enclosing functions (closures / lambdas / nested functions see them) */
      function localInOuter(node, name) {
        if (!node) return null;
        for (let s = node.parent ? sym(node.parent) : null; s; s = s.parent ? sym(s.parent) : null) {
          if (A.TYPEISH.has(s.kind)) return null;
          if (s.raw && s.raw.locals && s.raw.locals.has(name)) return s.raw.locals.get(name);
        }
        return null;
      }
      /** Target of a bare call / reference `name(..)`. */
      function resolveBare(c, node, raw, env) {
        const name = c.name;
        if (c.isNew && (name === 'static' || name === 'self' || name === 'Self')) { const T = enclosingType(node); return T ? symT(T) : { k: 'unknown' }; } // PHP new static(..)
        // nested functions of this function or its enclosing functions
        for (let s = node; s; s = s.parent ? sym(s.parent) : null) {
          if (A.TYPEISH.has(s.kind)) break;
          const k = X.kids.get(s.id);
          if (k && k.has(name)) { const m = pick(k.get(name), c.argc); if (m !== node || c.isNew) return symT(m); }
        }
        // implicit this: members of the enclosing type (and outer types)
        if (IMPLICIT_THIS.has(env.lang)) {
          for (let T = enclosingType(node), d = 0; T && d < 4; T = T.parent ? enclosingType(sym(T.parent)) : null, d++) {
            const m = memberOf(T, name, c.argc, 0);
            if (m) return symT(m);
            if (!c.isNew && fieldType(T, name, 0)) return { k: 'unknown' }; // a property holding a function: onClick()
          }
        }
        if (raw && raw.locals.has(name) || localInOuter(node, name)) return { k: 'unknown' }; // calling a local closure / callback parameter
        let t = lookupName(name, env, node, !!c.isNew);
        if (t && t.k === 'file' && env.fam === 'rust') t = implicitLib(name, env); // modules and functions live apart: mod drop; .. drop(x)
        if (t && !(t.k === 'sym' && (t.conf || 1) < 1)) return t;
        if (!c.isNew && pkgVar(name, env)) return { k: 'unknown' }; // a package-level variable holding a function (Go hooks, Kotlin lambdas)
        if (!t && IMPLICIT_THIS.has(env.lang)) { const T = enclosingType(node); const lm = T && libMember(T, name); if (lm) return lm; } // setState(..), setContentView(..), View()
        return t;
      }

      // ---------- edges ----------
      function applyCall(node, c, t, path, kind) {
        if (!t || t.k === 'unknown') return false;
        if (t.k === 'lib') {
          const member = (t.member || '') + (t.member && t.member.endsWith(c.name) ? '' : (t.member ? '.' : '') + c.name);
          ctx.useLib(path, node, t.lib, t.weak ? t.member : member || null, c.line);
          return true;
        }
        if (t.k !== 'sym' && t.k !== 'inst') return false;
        const n = t.node;
        const conf = t.conf || 1;
        if (A.TYPEISH.has(n.kind)) {
          if (kind === 'ref' && !(c.name === 'new' || c.isNew)) { if (n !== node) ctx.edge(node, n, 'ref', c.line, conf); return true; }
          const ctor = ctorOf(n, c.argc);
          ctx.edge(node, ctor || n, 'instantiate', c.line, conf);
          return true;
        }
        if (n === node && kind !== 'call') return true;
        const type = kind === 'ref' ? 'ref' : conf < 0.75 ? 'inferred' : 'call';
        ctx.edge(node, n, c.isNew && n.kind === 'constructor' ? 'instantiate' : type, c.line, conf);
        return true;
      }
      /** unknown receiver: obj.method() -> probable call when the method name is (almost) unique in the family */
      function inferByName(node, c, fam) {
        if (COMMON.has(c.name) || c.name.length < 3) return false;
        const cands = X.methods.get(fam + ':' + c.name);
        if (!cands || !cands.length || cands.length > 2) return false;
        const tgt = pick(cands.filter((s) => s !== node), c.argc);
        if (!tgt) return false;
        ctx.edge(node, tgt, 'inferred', c.line, 0.4);
        return true;
      }

      // ---------- resolve every file ----------
      for (const path of X.paths) {
        const env = envOf(path);
        curEnv = env;
        const fm = env.fm;
        const usedFiles = new Set();
        for (const raw of fm.symbols) {
          const node = ctx.node(raw);
          if (!node) continue;
          for (const c of raw.calls) {
            let t;
            if (c.name === '<init>') { // super(..) / this(..) / base(..)
              const T = enclosingType(node);
              if (!T) continue;
              const targets = c.isSuper ? basesOf(T) : [T];
              const ctor = targets.map((B) => ctorOf(B, c.argc)).find(Boolean);
              if (ctor) ctx.edge(node, ctor, 'call', c.line, 1);
              continue;
            }
            if (c.macro) { // Rust macros: macro_rules! in the repo, else the crate that exports it
              t = lookupName(c.name, env, node, false);
              if (!t) { const ms = (X.funcs.get('rust:' + c.name) || []).filter((s) => s.kind === 'macro'); if (ms.length) t = symT(ms[0]); }
              if (t && t.k === 'sym' && t.node.kind !== 'macro' && !A.FUNCTIONISH.has(t.node.kind)) t = null;
              if (!applyCall(node, c, t, path, 'call')) A.noteUnresolved(node, c);
              continue;
            }
            if (!c.chain.length && (env.fam === 'rust' && RUST_VARIANTS.has(c.name) || env.fam === 'go' && GO_BUILTINS.has(c.name) && !(X.top.get(path) || new Map()).has(c.name))) continue;
            curLabels = c.labels && !c.trailing ? c.labels : null;
            t = c.chain.length ? resolveChain(c, node, raw, env) : resolveBare(c, node, raw, env);
            curLabels = null;
            if (t && t.k === 'sym' && t.node.file !== path) usedFiles.add(t.node.file);
            if (applyCall(node, c, t, path, 'call')) continue;
            if (t && t.k === 'unknown' || c.chain.length) { if (!inferByName(node, c, env.fam) && !(t && t.k === 'unknown')) A.noteUnresolved(node, c); continue; }
            // bare name not found anywhere in scope: a unique top-level function of the family
            const fs = X.funcs.get(env.fam + ':' + c.name);
            if (fs && fs.length === 1 && fs[0] !== node && !COMMON.has(c.name)) { ctx.edge(node, fs[0], env.fam === 'php' || env.fam === 'swift' ? 'call' : 'inferred', c.line, env.fam === 'php' || env.fam === 'swift' ? 0.9 : 0.5); usedFiles.add(fs[0].file); continue; }
            A.noteUnresolved(node, c);
          }
          for (const r of raw.refs) {
            const t = r.chain && r.chain.length ? resolveChain(r, node, raw, env) : resolveBare(r, node, raw, env);
            if (!t || t.k === 'unknown') continue;
            if (r.kind === 'maybe') {
              if (t.k === 'sym' && A.FUNCTIONISH.has(t.node.kind) && t.node !== node && t.node.kind !== 'property') { ctx.edge(node, t.node, 'ref', r.line, 0.8); if (t.node.file !== path) usedFiles.add(t.node.file); }
              continue;
            }
            if (t.k === 'sym' && t.node.file !== path) usedFiles.add(t.node.file);
            applyCall(node, r, t, path, 'ref');
          }
          // inheritance / interfaces / traits
          if (A.TYPEISH.has(node.kind) && node.bases) {
            for (const b of node.bases) {
              const t = typeTarget(b, env, node.parent ? sym(node.parent) : null);
              if (!t) continue;
              if (t.k === 'sym' && A.TYPEISH.has(t.node.kind) && t.node !== node) { ctx.edge(node, t.node, 'inherit', node.line, t.conf || 1); usedFiles.add(t.node.file); }
              else if (t.k === 'lib') ctx.useLib(path, node, t.lib, t.member || b, node.line);
            }
          }
        }
        // Rust `impl Trait for Type` / Swift `extension Type: Proto` when the type lives in another file
        for (const it of fm.implTraits || []) {
          const T = typeTarget(it.type, env, null);
          if (!T || T.k !== 'sym') continue;
          for (const tr of it.traits) {
            const t = typeTarget(tr, env, null);
            if (t && t.k === 'sym' && A.TYPEISH.has(t.node.kind) && t.node !== T.node) ctx.edge(T.node, t.node, 'inherit', it.line, 1);
            else if (t && t.k === 'lib') ctx.useLib(path, null, t.lib, tr, it.line);
          }
        }
        // Go: an import of a repo package links to the files of that package that are actually used
        for (const gi of env.goImports) {
          const files = (X.pkgFiles.get('go|' + gi.dir) || []).filter((p) => p !== path);
          const used = files.filter((p) => usedFiles.has(p));
          const targets = used.length ? used : files.filter((p) => !/_test\.go$/.test(p)).slice(0, 1);
          for (const p of targets) ctx.fileEdge(path, p, 'import', gi.im.line);
        }
        await y();
      }

      // ---------- overrides: an interface / base method dispatches to the methods that implement or override it ----------
      const seenOv = new Set();
      const hasBase = new Set(); // methods that got an `override` edge from a repo base / trait method
      const ovEdge = (bm, m) => {
        if (!bm || bm === m || !A.FUNCTIONISH.has(bm.kind) || hasBase.has(m.id)) return;
        ctx.edge(bm, m, 'override', m.line, 1);
        hasBase.add(m.id);
        const P0 = bm.parent ? sym(bm.parent) : null;
        if (P0 && (P0.kind === 'trait' || P0.kind === 'interface')) bm.hasImpls = true; // a contract: callers reach it through trait objects / interfaces
      };
      for (const path of X.paths) {
        if (famOf(path) === 'go') continue; // Go interfaces are structural
        for (const id of model.files.get(path).symbols) {
          const T = sym(id);
          if (!T || !A.TYPEISH.has(T.kind) || seenOv.has(T.id)) continue;
          seenOv.add(T.id);
          const bases = basesOf(T);
          if (!bases.length) continue;
          const own = new Map();
          for (const G of groupOf(T)) { const k = X.kids.get(G.id); if (k) for (const [n, arr] of k) for (const m of arr) if (A.FUNCTIONISH.has(m.kind) && m.kind !== 'constructor' && m.kind !== 'destructor') { if (!own.has(n)) own.set(n, []); own.get(n).push(m); } }
          const e = X.ext.get(extKey(T));
          if (e) for (const [n, arr] of e) for (const m of arr) if (A.FUNCTIONISH.has(m.kind)) { if (!own.has(n)) own.set(n, []); own.get(n).push(m); }
          for (const [n, ms] of own) {
            // nearest base that declares `n` (breadth first)
            const queue = bases.slice();
            const seen = new Set(queue);
            let found = null;
            while (queue.length && !found) {
              const B = queue.shift();
              for (const G of groupOf(B)) { const k = X.kids.get(G.id); const c = k && k.get(n); if (c && c.length) { found = c; break; } }
              if (!found) { const eb = X.ext.get(extKey(B)); if (eb && eb.has(n)) found = eb.get(n); }
              if (!found) for (const BB of basesOf(B)) if (!seen.has(BB)) { seen.add(BB); queue.push(BB); }
            }
            if (!found) continue;
            for (const m of ms) {
              const labels = m.raw && m.raw.labels;
              const bm = (labels && found.find((f) => f.raw && f.raw.labels && f.raw.labels.join(',') === labels.join(','))) || found.find((f) => (f.params || []).length === (m.params || []).length) || found[0];
              ovEdge(bm, m);
            }
          }
        }
        await y();
      }
      // Rust `impl Trait for Type` methods (any file, any type: tuples, references, foreign types) and `override` / @Override members
      // without a repo base method: a library trait / base class calls them (Display::fmt, Drop::drop, Activity.onCreate ..)
      const FAM_ROOT = { jvm: 'Object', dart: 'Object', cs: 'object' };
      for (const path of X.paths) {
        const fam = famOf(path);
        if (fam === 'go') continue;
        for (const id of model.files.get(path).symbols) {
          const m = sym(id);
          if (!m || !m.raw || !A.FUNCTIONISH.has(m.kind) || hasBase.has(m.id)) continue;
          const raw = m.raw;
          if (raw.implOf) {
            const tt = typeTarget(raw.implOf, envOf(path), m);
            if (tt && tt.k === 'sym' && A.TYPEISH.has(tt.node.kind)) { const bm = memberOf(tt.node, m.name, null, 0); if (bm && bm !== m) ovEdge(bm, m); continue; }
            m.libDispatch = raw.implOf;
          } else if (raw.isOverride) {
            const T = enclosingType(m);
            const lb = T ? libBasesOf(T) : [];
            const rb = T ? basesOf(T) : [];
            m.libDispatch = ROOT_METHODS[fam] && ROOT_METHODS[fam].test(m.name) ? FAM_ROOT[fam] || 'its base class' : lb.length ? lb[0].member : rb.length ? rb[0].name : FAM_ROOT[fam] || 'its base class';
          }
        }
        await y();
      }
    },
  };

  A.addLangResolver(R);
})(typeof window !== 'undefined' ? window : globalThis);
