/* GitFiler - resolver for the scripting languages parsed by js/lang/scripting.js:
 *   Ruby, Lua, R, Julia, MATLAB, shell scripts and Perl.
 * It rebuilds each module system first:
 *   Ruby require / require_relative + the lib/ load path + lexical constant lookup (Zeitwerk-style autoload),
 *   Lua require + the table a module returns, R packages (DESCRIPTION / NAMESPACE) + library() + source(),
 *   Julia modules + include() + using / import, the MATLAB path (+packages, @class folders, classdef),
 *   shell source / . / script runs, Perl packages + use / require + @ISA / use parent.
 * Then calls are resolved through scopes: the enclosing class and its ancestors (incl. mixins), the file,
 * imported files, the package / module, the whole repo when a name is unique, and finally the language's
 * standard library or a required third-party library. Calls on receivers of unknown type link only when
 * the method name is nearly unique (as 'inferred'), and bare words that may not be calls at all link when
 * they name something in scope and are otherwise ignored - never reported as unresolved. */
(function (root) {
  'use strict';
  const GF = root.GF;
  const U = GF.util;
  const K = GF.know;
  const A = GF.analyzer;

  const LANGS = new Set(['ruby', 'lua', 'r', 'julia', 'matlab', 'shell', 'perl']);
  const set = (s) => new Set(s.trim().split(/\s+/));
  const norm = (s) => String(s).toLowerCase().replace(/[-_.\/:]/g, '');

  // method names too generic to link by name alone (receiver of unknown type)
  const COMMON = set(`new call get set add put remove delete update find each map select reject reduce first last count size length
    to_s to_a to_h to_i to_f to_sym to_json inspect empty? nil? include? key? fetch push pop shift unshift join split strip sub gsub
    match open close read write run start stop init initialize setup teardown print puts log debug info warn error format parse
    load save create build execute process handle send emit on off apply clone copy dup equals hash insert append clear sort reverse
    keys values merge filter save! update! create! destroy destroy! valid? render call_args each_with_index tostring tonumber ipairs
    pairs next value name type id data text len str show display summary plot cat paste paste0 isa string sum min max abs new_from
    reset flush draw update_all tick step wait notify lock unlock attach detach connect disconnect listen bind trigger fire
    dispatch subscribe publish register unregister`);

  // ---------------------------------------------------------------------------------------------------- catalogs
  const RB_KERNEL = set(`puts print p pp require require_relative load raise fail format sprintf printf putc loop lambda proc rand srand
    sleep gets open system exit exit! abort at_exit catch throw binding block_given? caller caller_locations eval Integer Float String
    Array Hash Rational Complex warn trap fork spawn select autoload exec freeze frozen? respond_to? is_a? kind_of? instance_of? send
    public_send __send__ tap then yield_self dup clone inspect instance_variable_get instance_variable_set instance_variables
    instance_variable_defined? define_method attr_accessor attr_reader attr_writer attr include extend prepend private public protected
    module_function method methods singleton_class instance_eval instance_exec class_eval class_exec module_eval
    define_singleton_method const_get const_set const_defined? object_id itself display __method__ __dir__ local_variables
    global_variables readline readlines alias_method remove_method undef_method private_constant attr_internal refine using
    private_class_method public_class_method protected_method_defined? method_defined? instance_method ancestors superclass
    to_s to_str to_proc hash equal? eql? frozen? taint untaint`);
  const RB_CORE = set(`Object BasicObject Kernel Module Class Comparable Enumerable Enumerator Struct Hash Array String Symbol Integer Float
    Numeric Rational Complex Range Regexp MatchData Proc Method UnboundMethod Time Random Math Process Signal Thread Mutex Queue
    SizedQueue ConditionVariable Fiber ObjectSpace GC Marshal IO File Dir FileTest Errno Exception StandardError RuntimeError
    ArgumentError TypeError NameError NoMethodError KeyError IndexError StopIteration RangeError IOError EOFError SystemExit Interrupt
    NotImplementedError ScriptError LoadError SyntaxError SecurityError ZeroDivisionError FloatDomainError FrozenError Encoding Data
    Warning ENV ARGV ARGF STDIN STDOUT STDERR TrueClass FalseClass NilClass Binding TracePoint Ractor RUBY_VERSION RUBY_PLATFORM
    RUBY_ENGINE DATA UncaughtThrowError LocalJumpError ThreadError FiberError ClosedQueueError SignalException SystemCallError
    NoMatchingPatternError NoMatchingPatternKeyError RegexpError EncodingError Refinement`);
  const RB_STD_CONST = { JSON: 'json', FileUtils: 'fileutils', Pathname: 'pathname', Set: 'set', SortedSet: 'set', SecureRandom: 'securerandom',
    Base64: 'base64', Digest: 'digest', OpenSSL: 'openssl', URI: 'uri', Net: 'net/http', CSV: 'csv', YAML: 'yaml', Psych: 'psych', ERB: 'erb',
    Logger: 'logger', Benchmark: 'benchmark', Timeout: 'timeout', Tempfile: 'tempfile', OpenStruct: 'ostruct', Shellwords: 'shellwords',
    Open3: 'open3', StringIO: 'stringio', Socket: 'socket', SocketError: 'socket', Addrinfo: 'socket', BasicSocket: 'socket', IPSocket: 'socket', UNIXServer: 'socket', TCPSocket: 'socket', TCPServer: 'socket', UDPSocket: 'socket', UNIXSocket: 'socket',
    Date: 'date', DateTime: 'date', BigDecimal: 'bigdecimal', OptionParser: 'optparse', Forwardable: 'forwardable', SingleForwardable: 'forwardable',
    Singleton: 'singleton', Observable: 'observer', Find: 'find', Etc: 'etc', Zlib: 'zlib', IPAddr: 'ipaddr', Prime: 'prime', Matrix: 'matrix',
    Vector: 'matrix', PP: 'pp', Ripper: 'ripper', Coverage: 'coverage', Monitor: 'monitor', MonitorMixin: 'monitor', WeakRef: 'weakref',
    Delegator: 'delegate', SimpleDelegator: 'delegate', Readline: 'readline', Resolv: 'resolv', StringScanner: 'strscan', Syslog: 'syslog',
    GetoptLong: 'getoptlong', PStore: 'pstore', TSort: 'tsort', DRb: 'drb', CGI: 'cgi', Gem: 'rubygems', Racc: 'racc', IRB: 'irb',
    ObjectSpace: 'objspace', PTY: 'pty', Fiddle: 'fiddle', Reline: 'reline', English: 'English', RDoc: 'rdoc', Tmpdir: 'tmpdir' };
  // well-known gem constants -> gem
  const RB_GEM_CONST = { EventMachine: 'eventmachine', EM: 'eventmachine', Commonmarker: 'commonmarker', CommonMarker: 'commonmarker', Erubi: 'erubi', Tilt: 'tilt', Mustermann: 'mustermann', Rails: 'rails', ActiveRecord: 'activerecord', ActiveSupport: 'activesupport', ActionController: 'actionpack',
    ActionDispatch: 'actionpack', AbstractController: 'actionpack', ActionView: 'actionview', ActiveModel: 'activemodel', ActiveJob: 'activejob',
    ActionMailer: 'actionmailer', ActionCable: 'actioncable', ActiveStorage: 'activestorage', ActionText: 'actiontext', ApplicationRecord: null,
    Sinatra: 'sinatra', Rack: 'rack', Thor: 'thor', Nokogiri: 'nokogiri', Faraday: 'faraday', HTTParty: 'httparty', Sidekiq: 'sidekiq',
    Redis: 'redis', RSpec: 'rspec', Minitest: 'minitest', MiniTest: 'minitest', Rake: 'rake', Bundler: 'bundler', Capybara: 'capybara',
    FactoryBot: 'factory_bot', FactoryGirl: 'factory_girl', Devise: 'devise', Pundit: 'pundit', Sequel: 'sequel', Puma: 'puma', Grape: 'grape',
    Hanami: 'hanami', Dry: 'dry-rb', Zeitwerk: 'zeitwerk', Concurrent: 'concurrent-ruby', MultiJson: 'multi_json', Oj: 'oj', Excon: 'excon',
    Typhoeus: 'typhoeus', Mechanize: 'mechanize', Mail: 'mail', Aws: 'aws-sdk', Stripe: 'stripe', Slim: 'slim', Haml: 'haml', Liquid: 'liquid',
    Kramdown: 'kramdown', Redcarpet: 'redcarpet', Pry: 'pry', Byebug: 'byebug', WebMock: 'webmock', VCR: 'vcr', Timecop: 'timecop',
    SimpleCov: 'simplecov', RuboCop: 'rubocop', Sorbet: 'sorbet', T: 'sorbet-runtime', Jbuilder: 'jbuilder', Kaminari: 'kaminari',
    Paperclip: 'paperclip', CarrierWave: 'carrierwave', Shrine: 'shrine', Sprockets: 'sprockets', Webpacker: 'webpacker', Turbo: 'turbo-rails',
    Stimulus: 'stimulus-rails', GraphQL: 'graphql', Rouge: 'rouge', Addressable: 'addressable', Mustermann: 'mustermann', Tilt: 'tilt',
    Erubi: 'erubi', Builder: 'builder', I18n: 'i18n', TZInfo: 'tzinfo', Zip: 'rubyzip', Octokit: 'octokit', Jekyll: 'jekyll', Liquid2: null,
    Vagrant: 'vagrant', Chef: 'chef', Puppet: 'puppet', Fastlane: 'fastlane', Pod: 'cocoapods', Gosu: 'gosu', Discordrb: 'discordrb',
    Telegram: 'telegram-bot-ruby', Slop: 'slop', TTY: 'tty', Pastel: 'pastel', Colorize: 'colorize', Rainbow: 'rainbow', Optimist: 'optimist' };
  // DSL words of frameworks (looked up when nothing in scope matches)
  const RB_DSL = [
    ['guard', /(^|\/)Guardfile$/, set('guard watch group notification interactor scope clearing directories ignore ignore! filter filter! logger')],
    ['capistrano', /(^|\/)(Capfile|deploy\.rb)$|(^|\/)config\/deploy\//, set('set fetch append remove namespace task desc on roles execute within with as test capture upload! download! invoke after before server role ask')],
    ['cucumber', /(^|\/)features\/|_steps?\.rb$/, set(`Given When Then And But Before After Around AfterStep BeforeStep BeforeAll AfterAll AfterConfiguration
      InstallPlugin World Transform ParameterType Step step steps pending skip_this_scenario log attach embed`)],
    ['rspec', /_spec\.rb$|(^|\/)(spec|features)\//, set(`describe context it specify example let let! subject before after around expect allow receive eq eql equal
      be be_a be_an be_nil be_truthy be_falsey be_empty be_within include match raise_error change instance_double class_double object_double double
      spy have_received and_return and_raise and_call_original to not_to to_not shared_examples shared_examples_for it_behaves_like include_examples
      shared_context include_context described_class aggregate_failures pending skip xit fit xdescribe fdescribe xcontext fcontext is_expected
      contain_exactly match_array start_with end_with have_attributes satisfy output yield_control respond_to all an_instance_of a_kind_of
      kind_of instance_of have_key a_hash_including hash_including anything any_args no_args with exactly once twice times at_least at_most
      expect_any_instance_of allow_any_instance_of stub_const hide_const raise_exception throw_symbol be_between cover exist have_http_status
      render_template redirect_to receive_messages receive_message_chain be_instance_of be_an_instance_of be_kind_of be_a_kind_of
      and_yield and_wrap_original and_invoke ordered have_received_messages instance_spy class_spy object_spy be_present be_blank
      be_zero be_positive be_negative be_odd be_even be_frozen be_finite be_valid have_content have_css have_selector have_text
      visit click_on click_link click_button fill_in within find_field select_option page current_path`)],
    ['webmock', /_spec\.rb$|_test\.rb$|(^|\/)(spec|test|features)\//, set(`stub_request to_return to_raise to_timeout to_rack a_request
      have_requested have_not_requested have_been_made have_been_requested assert_requested assert_not_requested remove_request_stub
      hash_including stub_http_request with`)],
    ['minitest', /_test\.rb$|(^|\/)test\//, set(`assert assert_equal assert_nil assert_not_nil assert_raises assert_includes assert_empty
      assert_instance_of assert_kind_of assert_match assert_predicate assert_respond_to assert_same assert_in_delta assert_output assert_silent
      assert_operator assert_throws refute refute_equal refute_nil refute_empty refute_includes refute_match refute_predicate assert_not
      assert_not_equal assert_difference assert_no_difference assert_changes assert_response assert_redirected_to assert_select flunk skip pass
      setup teardown test must_equal must_be_nil wont_equal assert_mock assert_true assert_false assert_raise assert_nothing_raised assert_block`)],
    ['rake', /(^|\/)rakefile$|\.rake$/i, set('task namespace desc file directory rule multitask sh ruby safe_ln verbose import CLEAN CLOBBER')],
    ['bundler', /(^|\/)gemfile$|\.gemspec$/i, set('gem source group gemspec git_source platforms path git github ruby plugin install_if')],
  ];
  const RB_STD_EXTRA = set('rubygems rbconfig mkmf objspace expect nkf win32ole continuation enumerator thread rational complex fiddle io kconv un unicode_normalize ruby2_keywords error_highlight did_you_mean');
  const RB_HOOKS = set(`initialize to_s to_str inspect == != eql? equal? hash <=> each call method_missing respond_to_missing? to_h to_a to_ary
    to_json as_json to_proc coerce included extended inherited prepended method_added const_missing perform up down change
    [] []= + - * / % < > <= >= ! =~ === ! -@ +@ << >> each_pair initialize_copy marshal_dump marshal_load _dump _load encode_with init_with`);

  const LUA_STD = set('string table math io os coroutine debug utf8 package bit32 bit jit ffi');
  const LUA_GLOBALS = set(`print pairs ipairs type tostring tonumber error assert pcall xpcall select setmetatable getmetatable rawget rawset
    rawequal rawlen next unpack require load loadstring loadfile dofile collectgarbage module setfenv getfenv newproxy gcinfo _G _VERSION`);
  const LUA_HOST = { vim: 'Neovim API', love: 'LÖVE', ngx: 'OpenResty', redis: 'Redis', awesome: 'awesome', hs: 'Hammerspoon',
    minetest: 'Minetest', game: 'Roblox', workspace: 'Roblox', Instance: 'Roblox', Vector3: 'Roblox', CFrame: 'Roblox', UDim2: 'Roblox',
    Color3: 'Roblox', Enum: 'Roblox', wezterm: 'WezTerm', mp: 'mpv', obs: 'OBS', playdate: 'Playdate', uv: 'luv', luv: 'luv',
    lfs: 'LuaFileSystem', lpeg: 'LPeg', cjson: 'lua-cjson', socket: 'LuaSocket', ssl: 'LuaSec', turtle: 'ComputerCraft', peripheral: 'ComputerCraft',
    rednet: 'ComputerCraft', fs: 'ComputerCraft', term: 'ComputerCraft', colors: 'ComputerCraft', textutils: 'ComputerCraft', pd_sys: null,
    describe: 'busted', it: 'busted', spy: 'busted', stub: 'busted', mock: 'busted', before_each: 'busted', after_each: 'busted',
    setup: 'busted', teardown: 'busted', pending: 'busted', insulate: 'busted', expose: 'busted', finally: 'busted', lazy_setup: 'busted',
    lazy_teardown: 'busted', strict_setup: 'busted', strict_teardown: 'busted', randomize: 'busted' };

  const R_BASE_PKGS = set('base stats utils methods graphics grDevices datasets tools parallel grid splines stats4 tcltk compiler');
  const R_BASE_FUNS = set(`c list length paste paste0 sprintf cat print stop warning message is.null is.na lapply sapply vapply mapply Map Filter
    Reduce Position Find do.call match.arg stopifnot seq seq_along seq_len rep rep_len nrow ncol NROW NCOL names unlist vector matrix data.frame
    as.character as.numeric as.integer as.logical as.list as.vector as.data.frame as.matrix as.factor as.double as.environment as.name
    as.symbol as.call as.function factor levels nchar substr substring strsplit gsub sub grepl grep regmatches regexpr gregexpr regexec
    toupper tolower trimws format formatC prettyNum round signif floor ceiling abs sqrt exp log log2 log10 log1p expm1 sum mean median
    var sd min max pmin pmax range prod cumsum cumprod cummax cummin which which.max which.min any all ifelse identical all.equal
    isTRUE isFALSE xor is.numeric is.character is.function is.list is.logical is.data.frame is.matrix is.vector is.factor is.atomic
    is.environment is.element inherits class oldClass unclass structure attr attributes invisible tryCatch try on.exit stop warning
    Sys.time Sys.getenv Sys.setenv Sys.Date Sys.sleep Sys.which Sys.info Sys.setlocale file.path file.exists file.remove file.rename
    file.copy dir.create dir.exists list.files list.dirs basename dirname normalizePath path.expand tempfile tempdir unlink readRDS
    saveRDS load save readLines writeLines readline scan sink file url gzfile close open rbind cbind merge order sort unique duplicated
    rev table tabulate apply tapply outer crossprod solve t diag rownames colnames dimnames dim array environment new.env assign get
    get0 mget exists missing nargs sys.call sys.function match.call deparse substitute quote bquote eval evalq parse expression body
    formals args emptyenv globalenv topenv parent.frame parent.env local with within setdiff union intersect match rnorm runif rbinom
    rpois rexp sample set.seed lm glm predict summary plot lines points abline hist barplot boxplot legend par png pdf svg dev.off
    UseMethod NextMethod standardGeneric setClass setGeneric setMethod setValidity validObject new slot slotNames isVirtualClass is
    methods getMethod existsMethod showMethods callNextMethod setRefClass library require requireNamespace loadNamespace
    source sys.source suppressWarnings suppressMessages nlevels droplevels mode typeof storage.mode Recall Vectorize Negate identity
    seq.int numeric character logical integer double complex raw strtoi chartr casefold startsWith endsWith utf8ToInt intToUtf8
    enc2utf8 iconv Encoding toString noquote shQuote sQuote dQuote encodeString is.finite is.infinite is.nan rowSums colSums rowMeans
    colMeans sweep scale aggregate split unsplit by stack unstack reshape expand.grid combn choose factorial gamma beta lgamma trunc
    as.Date as.POSIXct as.POSIXlt difftime strftime strptime ISOdate ISOdatetime months weekdays julian system system2 proc.time
    system.time interactive commandArgs quit q warningCondition errorCondition simpleError simpleWarning simpleCondition
    signalCondition withCallingHandlers conditionMessage conditionCall invokeRestart computeRestarts rapply environmentName sys.frames
    nlevels head tail str object.size Negate mapply emptyenv sprintf vapply array nchar rev sort.int order quantile cor cov
    weighted.mean cut findInterval tabulate rowsum ave fivenum IQR mad optim optimize uniroot integrate nls approx spline splinefun
    density ecdf rmultinom dnorm pnorm qnorm dbinom pbinom qbinom dpois ppois dunif punif dt pt qt dchisq pchisq qchisq df pf qf
    t.test wilcox.test chisq.test fisher.test cor.test shapiro.test ks.test aov anova TukeyHSD model.matrix model.frame residuals
    fitted coef confint vcov update na.omit complete.cases is.na<- setNames modifyList utils::head packageVersion installed.packages
    install.packages capture.output menu flush stdout stderr nargs regexpr sprintf bitwAnd bitwOr strtoi rawToChar charToRaw
    Reduce emptyenv nchar mapply max.col trace untrace browser debug undebug traceback Sys.setenv return asNamespace getNamespace
    ngettext gettext gettextf isNamespace loadedNamespaces getExportedValue sys.calls sys.frame sys.nframe sys.parent sys.parents
    sys.on.exit Sys.getpid file.info file.size file.mtime Sys.chmod Sys.readlink unname is.primitive is.call is.name is.symbol
    is.pairlist is.language is.expression as.pairlist pairlist alist lengths aperm lockBinding unlockBinding makeActiveBinding
    bindingIsLocked lockEnvironment delayedAssign forceAndCall force match.fun serialize unserialize dput dget deparse1 quarters
    OlsonNames Sys.timezone date file.show Sys.glob path.package system.file packageDescription getRversion svd qr chol det eigen
    kronecker backsolve forwardsolve norm tcrossprod bitwXor bitwNot bitwShiftL bitwShiftR strtrim suppressPackageStartupMessages
    packageStartupMessage gc Rprof is.ordered ordered addNA relevel reorder emptyenv Negate nchar rawConnection textConnection
    file.append file.symlink Sys.chmod nchar vapply mapply sprintf regexpr enquote environment<- levels<- names<- attr<- class<-
    dim<- dimnames<- body<- formals<- substr<- regmatches<- is.na<- diag<- units units<- is.object isS4 setattr rawToBits intToBits
    packBits utf8ToInt validUTF8 iconvlist enc2native Encoding<- Sys.setlocale Sys.getlocale l10n_info make.names make.unique
    abbreviate formatC format.Date prettyNum format.POSIXct sprintf toupper rev.default sort.default order is.unsorted
    sort.list rowsum prop.table proportions margin.table addmargins xtabs ftable mapply array slice.index arrayInd which.max
    nchar strtoi chartr sprintf sQuote dQuote noquote writeLines readLines readChar writeChar readBin writeBin seek isOpen
    isIncomplete pushBack showConnections getConnection closeAllConnections stdin nullfile file.access Sys.readlink tolower
    nlevels max min sum prod mean range rev cumall vapply environmentName isTRUE`);
  // a few exports of popular packages (used to pick the package of a bare call when several are attached)
  const R_PKG_FUNS = (() => {
    const m = new Map();
    const add = (pkg, names) => { for (const n of names.trim().split(/\s+/)) if (!m.has(n)) m.set(n, pkg); };
    add('dplyr', `filter mutate select arrange summarise summarize group_by ungroup left_join right_join inner_join full_join anti_join semi_join
      bind_rows bind_cols n distinct rename pull case_when if_else across everything starts_with ends_with contains matches slice slice_head
      slice_tail slice_max slice_min transmute count tally n_distinct lag lead desc between coalesce row_number relocate rowwise nest_by
      group_split group_map summarise_all mutate_all mutate_at mutate_if select_if rename_with na_if recode cur_data cur_group_id glimpse`);
    add('ggplot2', `ggplot aes geom_point geom_line geom_bar geom_col geom_histogram geom_boxplot geom_smooth geom_text geom_label geom_tile
      geom_area geom_ribbon geom_errorbar geom_hline geom_vline geom_abline geom_density geom_violin geom_jitter geom_segment geom_path
      geom_polygon geom_sf facet_wrap facet_grid labs theme theme_bw theme_minimal theme_classic theme_void scale_x_continuous scale_y_continuous
      scale_x_discrete scale_y_discrete scale_x_log10 scale_y_log10 scale_color_manual scale_fill_manual scale_colour_manual scale_fill_brewer
      scale_color_brewer scale_fill_viridis_c scale_color_viridis_d ggsave xlab ylab ggtitle element_text element_blank element_line
      element_rect coord_flip coord_cartesian coord_fixed coord_polar guides guide_legend position_dodge position_stack annotate unit
      after_stat stat_summary`);
    add('tidyr', `pivot_longer pivot_wider gather spread separate unite drop_na fill replace_na nest unnest expand_grid complete crossing
      separate_rows hoist unnest_wider unnest_longer`);
    add('purrr', `map map_dbl map_chr map_lgl map_int map_df map_dfr map_dfc map2 map2_dbl map2_chr pmap pmap_dbl walk walk2 pwalk reduce
      accumulate keep discard compact imap iwalk possibly safely quietly partial compose flatten pluck detect every some none set_names
      list_rbind list_cbind map_vec`);
    add('stringr', `str_detect str_replace str_replace_all str_sub str_split str_trim str_squish str_to_lower str_to_upper str_to_title str_c
      str_glue str_length str_pad str_extract str_extract_all str_match str_count str_starts str_ends str_remove str_remove_all str_wrap
      str_subset str_which str_sort str_dup str_flatten str_locate fixed regex`);
    add('readr', 'read_csv write_csv read_tsv write_tsv read_rds write_rds read_lines write_lines read_file write_file read_delim cols col_character col_double col_integer parse_number');
    add('tibble', 'tibble as_tibble tribble add_row add_column rownames_to_column column_to_rownames enframe deframe');
    add('testthat', `test_that expect_equal expect_true expect_false expect_error expect_identical expect_null expect_warning expect_message
      expect_s3_class expect_s4_class expect_length expect_named expect_match expect_snapshot expect_output expect_silent expect_type
      expect_is expect_gt expect_lt expect_gte expect_lte expect_setequal expect_no_error expect_condition expect_invisible expect_visible
      expect_equivalent expect_vector skip skip_on_cran skip_if skip_if_not skip_on_ci skip_on_os skip_if_not_installed local_edition context
      describe it test_check test_dir local_mocked_bindings with_mocked_bindings`);
    add('rlang', `abort warn inform enquo enquos quo quos sym syms expr exprs eval_tidy is_string arg_match check_installed caller_env
      env_get env_bind fn_fmls set_names list2 is_null is_true is_false is_character is_list is_function as_function exec inject
      ensym as_name as_label quo_name new_function local_options with_options`);
    add('cli', 'cli_abort cli_warn cli_inform cli_alert cli_alert_success cli_alert_info cli_alert_warning cli_alert_danger cli_text cli_h1 cli_h2 cli_ul cli_li cli_progress_bar cli_progress_update cli_bullets format_inline');
    add('glue', 'glue glue_collapse glue_data');
    add('magrittr', 'extract extract2 set_colnames set_rownames');
    add('data.table', 'data.table fread fwrite setDT setkey setkeyv setnames setorder rbindlist as.data.table copy shift fifelse fcase uniqueN');
    add('shiny', `fluidPage shinyApp renderPlot renderText renderTable renderUI reactive observe observeEvent eventReactive reactiveVal
      reactiveValues textInput numericInput selectInput sliderInput actionButton plotOutput textOutput tableOutput uiOutput sidebarLayout
      sidebarPanel mainPanel tabsetPanel tabPanel fluidRow column moduleServer NS req validate need updateSelectInput showNotification
      runApp navbarPage wellPanel checkboxInput radioButtons dateInput fileInput downloadButton downloadHandler isolate invalidateLater`);
    add('httr', 'GET POST PUT DELETE PATCH content status_code add_headers authenticate stop_for_status http_error modify_url');
    add('jsonlite', 'fromJSON toJSON read_json write_json unbox prettify minify serializeJSON');
    add('lubridate', 'ymd mdy dmy ymd_hms today now year month day hour minute second wday yday floor_date ceiling_date interval duration period days weeks months years as_date as_datetime');
    add('forcats', 'fct_reorder fct_relevel fct_infreq fct_lump fct_recode fct_collapse fct_rev as_factor');
    add('devtools', 'load_all document install check build use_package');
    add('usethis', 'use_package use_test use_r use_git use_github use_readme_rmd use_vignette ui_done ui_todo ui_info');
    add('knitr', 'knit kable opts_chunk include_graphics');
    add('R6', 'R6Class is.R6 is.R6Class');
    add('withr', 'with_options with_envvar with_dir with_seed local_tempfile local_envvar local_dir local_options defer');
    add('vctrs', 'vec_size vec_cast vec_ptype vec_assert vec_c vec_rbind vec_slice vec_recycle new_vctr vec_init vec_unique');
    return m;
  })();
  const R_S3_GENERICS = set(`print format summary plot toString as.character as.data.frame as.list as.vector as.numeric length head tail
    update predict str c rev sort unique merge mean median quantile all.equal seq rep t dim levels names subset transform with within
    split aggregate by labels coef residuals fitted anova logLik AIC BIC nobs vcov confint simulate xtfrm Ops Math Summary [ [[ $ [<- [[<- $<-
    == != < > + - * / & | ! knit_print autoplot fortify tidy glance augment vec_ptype2 vec_cast obj_sum type_sum pillar_shaft
    format_glimpse tbl_sum`);

  const JL_STDLIB = set(`Base Core LinearAlgebra Statistics Random Test Printf Dates DelimitedFiles Distributed InteractiveUtils Logging Markdown
    Pkg Serialization SharedArrays Sockets SparseArrays SHA UUIDs Unicode Libdl Mmap REPL Profile LibGit2 FileWatching Downloads TOML Tar
    ArgTools NetworkOptions Artifacts LazyArtifacts LibCURL CRC32c Future Base64 Main Threads Iterators Meta Broadcast MathConstants`);
  const JL_BASE = set(`println print show display string repr length size push! pop! append! prepend! insert! deleteat! empty! resize! map
    map! filter filter! reduce foldl foldr mapreduce mapfoldl sum prod maximum minimum extrema min max abs abs2 sqrt cbrt exp exp2 log log2
    log10 log1p sin cos tan sinh cosh tanh asin acos atan floor ceil round trunc div rem mod fld cld divrem zeros ones fill fill! similar
    copy copyto! deepcopy collect enumerate zip eachindex axes keys values pairs haskey get get! getindex setindex! first last isempty in
    occursin startswith endswith split rsplit join replace strip lstrip rstrip chomp chop uppercase lowercase titlecase parse tryparse
    convert promote typeof eltype isa error throw rethrow ArgumentError ErrorException BoundsError DomainError KeyError MethodError
    DimensionMismatch AssertionError OverflowError InexactError UndefVarError sort sort! sortperm partialsort unique unique! reverse
    reverse! vcat hcat hvcat cat reshape vec permutedims transpose adjoint any all count findall findfirst findlast findnext findprev
    findmax findmin argmax argmin isnothing ismissing something coalesce Int Float64 Float32 Float16 String Symbol Vector Matrix Array
    Dict Set Tuple NamedTuple Pair Ref Some Nothing Missing UnitRange range LinRange StepRange BitVector BitArray Char Bool Int8 Int16
    Int32 Int64 Int128 UInt UInt8 UInt16 UInt32 UInt64 UInt128 BigInt BigFloat Rational Complex isapprox iszero isone isfinite isnan
    isinf isreal isinteger iseven isodd rand randn sign signbit hypot clamp clamp! iterate eachrow eachcol eachslice eachline readline
    readlines open close read read! write readdir mkdir mkpath rm cp mv isfile isdir ispath joinpath dirname basename abspath
    normpath realpath splitext splitdir pwd cd homedir tempdir tempname mktemp mktempdir stat filesize sleep time Threads Channel put!
    take! wait notify lock unlock ReentrantLock Condition Task schedule fetch yield getfield setfield! fieldnames fieldtypes
    propertynames hasproperty getproperty setproperty! nameof parentmodule methods hasmethod applicable include include_string esc
    QuoteNode Expr Meta gensym eval invokelatest invoke ntuple accumulate accumulate! cumsum cumprod diff identity isequal isless
    hash objectid sizeof ndims isbits isbitstype isconcretetype isabstracttype supertype subtypes fieldcount Val Type DataType Union
    UnionAll Function Number Real Integer Signed Unsigned AbstractFloat AbstractString AbstractChar AbstractArray AbstractVector
    AbstractMatrix AbstractDict AbstractSet AbstractRange AbstractUnitRange Exception IO IOBuffer IOStream stdout stderr stdin
    devnull flush seek seekstart seekend skip position eof bytesavailable take! sprint print_with_color printstyled lpad rpad
    repeat ^ nextind prevind thisind codeunit codeunits ncodeunits textwidth isascii isvalid isdigit isletter isspace ispunct
    isuppercase islowercase uppercasefirst lowercasefirst escape_string unescape_string Regex match eachmatch SubString
    SubstitutionString @r_str @s_str @b_str @raw_str @v_str VersionNumber stacktrace backtrace catch_backtrace exit atexit
    ENV ARGS PROGRAM_FILE VERSION @show @time @elapsed @allocated @timed @inbounds @simd @views @view @inline @noinline @macroexpand
    @eval @async @sync @spawn @threads @info @warn @error @debug @assert @kwdef @enum @generated @boundscheck @static @nospecialize
    @specialize @doc @__DIR__ @__FILE__ @__LINE__ @__MODULE__ @label @goto @isdefined @code_warntype @code_typed @code_lowered
    @code_llvm @code_native @which @edit @less @fastmath @polly @propagate_inbounds @deprecate @locals @invokelatest @atomic @lock
    @cfunction @ccall ccall cglobal unsafe_load unsafe_store! pointer Ptr Cint Cdouble Cstring Csize_t Cvoid Clong Cchar typemax
    typemin empty keytype valtype ifelse merge merge! mergewith mergewith! lastindex firstindex one zero oneunit union union! intersect
    intersect! setdiff setdiff! symdiff symdiff! issubset issetequal isdisjoint issorted trailing_zeros leading_zeros trailing_ones
    leading_ones count_ones count_zeros nextpow prevpow ispow2 allunique allequal mapslices selectdim view checkbounds checkindex
    LinearIndices CartesianIndices CartesianIndex strides stride isassigned isdefined isconst popfirst! pushfirst! popat! splice!
    keepat! sizehint! delete! pop! getkey sum! prod! maximum! minimum! extrema! cumsum! rotl90 rotr90 rot180 circshift circshift!
    bitrotate rationalize numerator denominator gcd lcm gcdx powermod invmod factorial binomial big widen signed unsigned reinterpret
    bswap hton ntoh ltoh htol trues falses only notnothing exp10 rem2pi mod2pi sincos sinpi cospi deg2rad rad2deg muladd fma copysign
    flipsign nextfloat prevfloat eps floatmin floatmax maxintfloat issubnormal precision exponent significand frexp ldexp modf digits
    ndigits bitstring hex2bytes bytes2hex fldmod inv conj real imag angle cis isnumeric isxdigit eachsplit chopprefix chopsuffix
    reverseind rand! randstring shuffle shuffle! randperm randcycle seed! Random MersenneTwister Xoshiro AbstractRNG dot cross norm
    normalize det pinv rank nullspace kron lu qr cholesky eigen eigvals svd svdvals diag diagm Diagonal Symmetric Hermitian
    UpperTriangular LowerTriangular Tridiagonal mul! ldiv! rdiv! axpy! rmul! lmul! tr issymmetric ishermitian isdiag sparse spzeros
    nnz nonzeros findnz sprand mean median std var cor cov quantile middle Ordering Forward Reverse By Lt Perm lt ord DataType
    Base Core Main AbstractIrrational Irrational MathConstants pi ℯ π Inf NaN Inf32 NaN32 nothing missing isunordered
    unsafe_trunc unsafe_wrap unsafe_string unsafe_copyto! GC finalizer finalize disable_sigint reenable_sigint @gc_preserve
    WeakRef WeakKeyDict IdDict IdSet ImmutableDict PermutedDimsArray SubArray ReshapedArray Iterators Generator
    skipmissing nonmissingtype promote_type promote_rule promote_shape typejoin typeintersect fieldoffset sizeof Base.Fix1 Base.Fix2
    Returns ComposedFunction splat isnothing Some something convert hasfield getglobal setglobal! isexported @nospecialize
    StackOverflowError OutOfMemoryError ReadOnlyMemoryError SystemError EOFError ProcessFailedException TaskFailedException
    CompositeException InvalidStateException InterruptException StringIndexError UndefRefError UndefKeywordError
    EnvDict Cmd pipeline run success read readchomp readuntil readavailable write unsafe_write print_matrix summary
    showerror sprint dump @dump AbstractDisplay TextDisplay displayable istextmime MIME @MIME_str showable redisplay`);
  const JL_PKG_FUNS = { Test: set('detect_ambiguities detect_unbound_args'), Random: set('randstring shuffle shuffle! randperm randcycle seed! bitrand randsubseq'),
    Statistics: set('mean median std var cor cov quantile middle mean! median! varm stdm'), DelimitedFiles: set('readdlm writedlm'),
    Dates: set('now today Date DateTime Day Month Year Hour Minute Second Millisecond dayofweek dayname monthname year month day hour minute second unix2datetime datetime2unix'),
    Serialization: set('serialize deserialize'), InteractiveUtils: set('versioninfo subtypes supertypes clipboard'), Printf: set('Format format'),
    SparseArrays: set('sparse spzeros nnz nonzeros findnz sprand sprandn spdiagm sparsevec blockdiag dropzeros dropzeros!'),
    LinearAlgebra: set('dot cross norm normalize det inv pinv rank nullspace kron lu qr cholesky eigen eigvals eigvecs svd svdvals diag diagm Diagonal Symmetric Hermitian UpperTriangular LowerTriangular Tridiagonal mul! ldiv! rdiv! axpy! I tr opnorm logdet lyap sylvester factorize bunchkaufman ldlt hessenberg schur'),
    Logging: set('global_logger with_logger ConsoleLogger SimpleLogger NullLogger current_logger'), Distributed: set('addprocs rmprocs workers nworkers myid remotecall fetch pmap @distributed RemoteChannel'),
    Sockets: set('connect listen accept getaddrinfo IPv4 IPv6 TCPSocket UDPSocket send recv'), UUIDs: set('uuid1 uuid4 uuid5 UUID'), SHA: set('sha1 sha256 sha512 sha2_256 sha3_256'),
    Base64: set('base64encode base64decode'), Pkg: set('activate add develop instantiate resolve status update test build') };
  const JL_PKG_MACROS = { Test: set('@test @testset @test_throws @test_broken @test_skip @test_logs @test_warn @test_nowarn @inferred'),
    BenchmarkTools: set('@btime @benchmark @belapsed @ballocated @benchmarkable'), Printf: set('@printf @sprintf'),
    Distributed: set('@distributed @everywhere @spawnat @fetchfrom'), Logging: set('@logmsg'), InteractiveUtils: set('@which @edit @less @code_warntype') };

  const ML_EXTRA = set(`addpath rmpath genpath mfilename fileparts dir exist which isfolder isfile mkdir rmdir delete copyfile movefile cd pwd
    rng clock etime datenum datevec now weekday calendar inputname nargin nargout narginchk nargoutchk validatestring isprop isobject
    ismethod methods properties events notify addlistener listener deal num2cell cellfun arrayfun structfun isspace regexpi strncmp
    strncmpi upper lower blanks deblank fliplr flipud rot90 circshift kron trace null orth expm logm sqrtm chol ldivide mldivide
    mrdivide floor idivide bitand bitor bitxor bitshift typecast cast int2str mat2str str2num str2double sprintf sscanf textscan
    fgetl fgets fwrite fseek ftell frewind feof ferror tempname tempdir getenv setenv system dos unix computer ispc isunix ismac
    version ver verLessThan tic toc pause input keyboard dbstop beep uigetfile uiputfile msgbox errordlg warndlg questdlg inputdlg
    waitbar gcbo gco findobj findall allchild ancestor uicontrol uimenu uipanel uitable uifigure uiaxes uibutton uilabel axes hold
    line patch surface rectangle annotation light lighting shading view camlight daspect pbaspect zlim caxis clim colormap colorbar
    legend gtext ginput saveas print exportgraphics savefig openfig hgsave hgload mat2cell cellfun cell2struct struct2cell iscellstr
    sortrows histcounts discretize accumarray interp1 griddata scatteredInterpolant griddedInterpolant fit polyfit lsqnonlin lsqcurvefit
    optimoptions optimset fminunc fmincon linprog quadprog intlinprog ga patternsearch particleswarm ode45 ode23 ode15s ode113 odeset
    deval integral integral2 quadgk cumtrapz trapz fft ifft fftshift ifftshift filter filtfilt conv conv2 deconv xcorr butter freqz
    designfilt resample decimate interp downsample upsample hilbert spectrogram pwelch periodogram imread imwrite imshow imresize
    imrotate imcrop imfilter rgb2gray im2double im2uint8 edge regionprops bwlabel imbinarize strel imdilate imerode audioread
    audiowrite sound soundsc table2array array2table cell2table struct2table height width addvars removevars renamevars rowfun
    varfun groupsummary splitapply findgroups innerjoin outerjoin join stack unstack readcell writecell jsondecode jsonencode
    webread webwrite weboptions containers.Map isKey keys values remove assert error MException throw rethrow getReport lasterr
    onCleanup evalin assignin inputParser addRequired addOptional addParameter parse validateattributes mustBePositive
    mustBeNonnegative mustBeInteger mustBeNumeric mustBeMember mustBeNonempty mustBeFinite mustBeText strlength pad compose newline
    string join strings isstring isStringScalar convertStringsToChars convertCharsToStrings matlab.lang.makeValidName fprintf disp
    handle ishandle setappdata getappdata rmappdata isappdata single double int8 nan NaN inf Inf permute ipermute winopen web uigetdir
    strtok copyobj setpref getpref ispref addpref rmpref rgb2ind ind2rgb setdiff intersect union isfloat isinteger gobjects
    getpixelposition setpixelposition evalc urlwrite urlread unzip zip gzip gunzip tar untar uiwait uiresume uistack type transpose
    ctranspose shiftdim uisplittool uipushtool uitoggletool uitoolbar uicontextmenu nargchk javachk javaaddpath javarmpath
    javaclasspath javaObject javaMethod javaArray imfinfo hasbehavior graphicsversion getCurrentTask flip fileattrib Tiff isgraphics
    isvalid func2str str2func ishghandle groot gcbf dbstack mlock munlock what lookfor help doc lastwarn printopt hgexport getframe
    frame2im im2frame movie VideoWriter VideoReader writeVideo readFrame hasFrame strvcat cellstr iscolumn ismatrix issparse isequaln
    colon tiledlayout nexttile box rotate3d zoom pan datacursormode linkaxes linkprop refreshdata hggroup hgtransform makehgtform
    image imwrite imagesc colororder cla clf gcbo uitab uitabgroup uibuttongroup uigridlayout uiprogressdlg uialert uiconfirm
    timer start stop wait delete isrunning batch parfeval parpool gcp spmdIndex labindex numlabs gpuArray gather distributed
    codistributed arrayfun cellfun cell2mat mat2cell num2cell struct2cell cell2struct isspace isletter isdigit isstrprop
    regexptranslate validatestring fieldnames orderfields isfield rmfield setfield getfield dynamicprops metaclass meta.class
    superclasses events enumeration typecast swapbytes dec2bin bin2dec dec2hex hex2dec dec2base base2dec num2hex hex2num
    blanks newline sprintf compose datestr datenum datetime duration calendarDuration seconds minutes hours days years milliseconds
    caldays calmonths calyears posixtime juliandate isdatetime isduration NaT tic toc cputime clock etime date weekday eomday
    addtodate isweekend isbetween dateshift between caldiff timeofday ymd hms split splitlines strip pad extractAfter extractBefore
    insertAfter insertBefore erase eraseBetween reverse count matches pattern digitsPattern lettersPattern wildcardPattern
    unwrap mod ceil fix floor round idivide nthroot realsqrt reallog realpow hypot expm1 log1p gamma gammaln beta betaln erf erfc
    erfinv erfcinv besselj bessely legendre factorial nchoosek primes isprime gcd lcm rat rats perms randsample cumsum cumprod
    cummax cummin movmean movmedian movsum movmax movmin smoothdata fillmissing rmmissing ismissing standardizeMissing normalize
    rescale bounds mode range iqr prctile quantile skewness kurtosis corrcoef cov histcounts2 hist3 boxplot errorbar area pie
    pie3 stairs stem fill fill3 contour contourf contour3 quiver quiver3 streamline mesh meshc surfc surfl waterfall ribbon
    scatter3 bar3 bar3h barh histogram2 polarplot polarhistogram compass rose feather comet comet3 animatedline addpoints
    clearpoints fplot fsurf fmesh fcontour fimplicit sgtitle suptitle subtitle yyaxis xticks yticks zticks xticklabels yticklabels
    xtickangle ytickangle xline yline rectangle annotation alpha material camproj campos camtarget camup camva camzoom
    hidden isosurface patch reducepatch shrinkfaces daspect pbaspect axis tight equal`);

  const PERL_CORE = set(`strict warnings utf8 constant parent base lib feature vars overload integer bytes Carp Exporter POSIX Data::Dumper
    List::Util Scalar::Util Hash::Util File::Spec File::Spec::Functions File::Basename File::Path File::Temp File::Find File::Copy
    File::Compare File::stat File::Glob Cwd Getopt::Long Getopt::Std Time::HiRes Time::Local Time::Piece Time::Seconds Storable Encode
    IO::File IO::Handle IO::Socket IO::Socket::INET IO::Socket::IP IO::Select IO::Pipe IO::Seekable IO::Dir Socket Sys::Hostname
    Text::Wrap Text::ParseWords Text::Abbrev Text::Balanced Test::More Test::Simple Test::Builder Test::Harness JSON::PP HTTP::Tiny
    MIME::Base64 MIME::QuotedPrint Digest::MD5 Digest::SHA Benchmark Fcntl Errno FindBin English Env Symbol Tie::Hash Tie::Array
    Term::ANSIColor Term::ReadLine Pod::Usage Pod::Text Unicode::Normalize Unicode::UCD Math::BigInt Math::BigFloat Math::BigRat
    Math::Complex Math::Trig Memoize Safe threads threads::shared Thread::Queue Thread::Semaphore B Config DB_File SelectSaver IPC::Open2
    IPC::Open3 IPC::Cmd Module::Load Module::Loaded Module::CoreList Params::Check version autodie bigint bignum mro re experimental
    Attribute::Handlers Class::Struct Compress::Zlib IO::Compress::Gzip IO::Uncompress::Gunzip IO::Zlib Archive::Tar CPAN
    ExtUtils::MakeMaker Module::Build Dumpvalue Filter::Simple I18N::LangTags Locale::Maketext Net::Ping Net::FTP Net::SMTP Net::POP3
    Net::Domain PerlIO Search::Dict SelfLoader AutoLoader Tie::File Tie::RefHash Time::gmtime Time::localtime User::pwent Sub::Util
    Hash::Util::FieldHash List::Util::XS Opcode Safe Storable Term::Cap Test::Builder::Module Text::Tabs Unicode::Collate
    IO::Uncompress::Unzip IO::Compress::Zip Encode::Guess open sort less subs if diagnostics charnames deprecate fields filetest
    locale ok sigtrap vmsish warnings::register`);
  const PERL_BUILTINS = set(`chomp chop chr crypt hex index lc lcfirst length oct ord pack reverse rindex sprintf substr uc ucfirst abs atan2
    cos exp int log rand sin sqrt srand pop push shift splice unshift grep join map sort unpack delete each exists keys values defined
    undef binmode close eof fileno flock getc open print printf read readline seek tell truncate write chdir chmod chown mkdir opendir
    readdir rmdir unlink rename stat lstat link symlink readlink utime glob alarm exec fork kill pipe sleep system wait waitpid exit die
    warn eval return wantarray caller local my our ref bless tie untie tied lock time localtime gmtime select sysread syswrite sysopen
    sysseek scalar say printf sprintf lc uc quotemeta split study pos reset dump prototype sprintf formline getppid getpgrp setpgrp
    getpriority setpriority umask chroot syscall ioctl fcntl socket bind connect listen accept shutdown getsockopt setsockopt send recv
    gethostbyname getprotobyname getservbyname exists local`);
  const PERL_LIB_DSL = [
    ['Test::More', set(`ok is isnt like unlike is_deeply cmp_ok can_ok isa_ok new_ok pass fail diag note explain done_testing plan subtest
      skip todo_skip BAIL_OUT use_ok require_ok eq_array eq_hash eq_set`)],
    ['Test::Exception', set('throws_ok dies_ok lives_ok lives_and')],
    ['Test::Fatal', set('exception')],
    ['Test::Deep', set('cmp_deeply re bag set superbagof subbagof any all ignore code methods noclass superhashof subhashof num str bool array_each')],
    ['Moose', set('has extends with around before after override augment inner super blessed confess meta')],
    ['Moo', set('has extends with around before after')],
    ['Mouse', set('has extends with around before after override augment')],
    ['Mojo::Base', set('has')],
    ['Mojolicious::Lite', set('get post put del patch any under app plugin helper websocket group hook')],
    ['Dancer2', set('get post put del patch any prefix hook template config set dance to_json from_json params param redirect halt')],
    ['Carp', set('croak carp confess cluck')],
    ['Scalar::Util', set('blessed reftype looks_like_number weaken dualvar readonly refaddr')],
    ['List::Util', set('first sum sum0 max min maxstr minstr reduce shuffle uniq uniqnum any all none notall pairs pairkeys pairvalues pairmap product head tail')],
    ['Data::Dumper', set('Dumper')],
    ['File::Basename', set('basename dirname fileparse')],
    ['File::Path', set('make_path remove_tree mkpath rmtree')],
    ['File::Temp', set('tempfile tempdir')],
    ['File::Copy', set('copy move cp mv')],
    ['File::Spec::Functions', set('catfile catdir curdir rel2abs abs2rel splitdir file_name_is_absolute')],
    ['Cwd', set('getcwd cwd abs_path realpath')],
    ['Getopt::Long', set('GetOptions')],
    ['POSIX', set('floor ceil strftime setlocale LC_ALL EXIT_SUCCESS EXIT_FAILURE WNOHANG _exit mktime fmod strtol isatty')],
    ['Time::HiRes', set('gettimeofday tv_interval usleep nanosleep')],
    ['Storable', set('store retrieve nstore freeze thaw dclone')],
    ['Encode', set('encode decode encode_utf8 decode_utf8 find_encoding')],
    ['JSON::PP', set('encode_json decode_json')],
    ['JSON', set('encode_json decode_json to_json from_json')],
    ['Try::Tiny', set('try catch finally')],
  ];

  const BATS = set(`run load skip setup teardown setup_file teardown_file setup_suite teardown_suite bats_load_library bats_require_minimum_version
    assert refute assert_success assert_failure assert_output refute_output assert_line refute_line assert_equal assert_not_equal
    assert_regex refute_regex assert_file_exist assert_file_not_exist assert_dir_exist fail`);

  // ---------------------------------------------------------------------------------------------------- library nodes
  const rbStd = (ctx, key) => { const p = ctx.lib('ruby', 'std', 'Ruby standard library', 'stdlib'); return key ? ctx.lib('ruby', 'std/' + key, key === 'core' ? 'Ruby core' : key, 'stdlib', p.id) : p; };
  const rbGem = (ctx, name) => ctx.lib('ruby', 'gem/' + norm(name), name, 'third');
  function rbLibOfRequire(ctx, spec) {
    const top = spec.split('/')[0];
    if (K.RUBY_STDLIB.has(spec) || K.RUBY_STDLIB.has(top) || RB_STD_EXTRA.has(top)) return rbStd(ctx, top === 'net' ? spec.split('/').slice(0, 2).join('/') : top);
    return rbGem(ctx, top);
  }
  const luaStd = (ctx, key) => { const p = ctx.lib('lua', 'std', 'Lua standard library', 'stdlib'); return key ? ctx.lib('lua', 'std/' + key, key, 'stdlib', p.id) : p; };
  const luaLib = (ctx, top) => (LUA_STD.has(top) ? luaStd(ctx, top) : ctx.lib('lua', top, top, 'third'));
  const luaHost = (ctx, name) => ctx.lib('lua', 'host/' + norm(name), name, 'third');
  const rStd = (ctx, pkg) => { const p = ctx.lib('r', 'base', 'R base packages', 'stdlib'); return pkg ? ctx.lib('r', 'base/' + pkg, pkg, 'stdlib', p.id) : p; };
  const rPkg = (ctx, pkg) => (R_BASE_PKGS.has(pkg) ? rStd(ctx, pkg) : ctx.lib('r', pkg, pkg, 'third'));
  const jlStd = (ctx, mod) => { const p = ctx.lib('julia', 'std', 'Julia standard library', 'stdlib'); return mod ? ctx.lib('julia', 'std/' + mod, mod, 'stdlib', p.id) : p; };
  const jlLib = (ctx, mod) => (JL_STDLIB.has(mod) ? jlStd(ctx, mod === 'Core' || mod === 'Main' || mod === 'Threads' || mod === 'Iterators' || mod === 'Meta' || mod === 'Broadcast' || mod === 'MathConstants' ? 'Base' : mod) : ctx.lib('julia', mod, mod, 'third'));
  const mlStd = (ctx) => ctx.lib('matlab', 'matlab', 'MATLAB', 'stdlib');
  const shBuiltins = (ctx) => ctx.lib('shell', 'builtins', 'Shell builtins', 'stdlib');
  const shTool = (ctx, name) => { const p = ctx.lib('shell', 'tools', 'Command-line tools', 'third'); return ctx.lib('shell', 'tool/' + name, name, 'third', p.id); };
  const plCore = (ctx, mod) => { const p = ctx.lib('perl', 'core', 'Perl core modules', 'stdlib'); return mod ? ctx.lib('perl', 'core/' + mod, mod, 'stdlib', p.id) : p; };
  function plLib(ctx, mod) {
    if (PERL_CORE.has(mod)) return plCore(ctx, mod);
    const parts = mod.split('::');
    const single = /^(Moose|Moo|Mouse|DBI|Mojo|Mojolicious|Dancer|Dancer2|Plack|Catalyst|Template|LWP|JSON|YAML|DateTime|AnyEvent|Coro|EV|POE|Tk|Wx|PDL|Imager|URI|Readonly|Specio|Kavorka|Function|Role|Throwable|Path|Future|IO::Async|Net::Async|Starman|Twiggy|Gtk2|Gtk3|Glib|Cairo|SDL|OpenGL|Inline|FFI|Excel|Spreadsheet|Paws|Amazon|Google|Azure|Dist|Minion|Selenium|WWW|Pod)$/.test(parts[0]);
    const key = parts.slice(0, !single && parts.length > 1 ? 2 : 1).join('::');
    return ctx.lib('perl', key, key, 'third');
  }

  // ---------------------------------------------------------------------------------------------------- index
  let X = null;
  function buildIndex(ctx) {
    const model = ctx.model;
    X = {
      paths: [], sym: (id) => model.symbols.get(id), fieldNames: new Set(),
      top: new Map(), // path -> Map(name -> [function nodes without an owning type])
      funcs: new Map(), // lang:name -> [function nodes without an owning type]
      methods: new Map(), // lang:name -> [member function nodes]
      types: new Map(), // lang:name -> [type nodes]
      typesQ: new Map(), // lang:qname -> [type nodes] (reopened Ruby classes, Perl packages over several files)
      kids: new Map(), // type id -> Map(name -> [member nodes])
      bases: new Map(), libBases: new Map(),
      rbGems: new Map(), // norm(gem) -> lib (every gem required anywhere)
      rOwnPkg: null, rImportFrom: new Map(), rImportAll: new Set(), rDeps: new Set(), rAttached: false,
      jlGroup: new Map(), jlGroupFuncs: new Map(), jlMods: new Map(), jlExports: new Map(), jlScope: new Map(),
      mlMain: new Map(), mlPkg: new Map(), mlClassDir: new Map(),
      shSourced: new Set(),
      plFilePkg: new Map(), plRoots: new Set(),
      rbConsts: new Map(), // NAME -> [{ qn, path, node: class / module holding it (null at top level) }]
    };
    const push = (m, k, v) => { let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(v); };
    for (const [path, fm] of ctx.fms) {
      if (!LANGS.has(fm.lang)) continue;
      X.paths.push(path);
      const F = model.files.get(path);
      const top = new Map();
      X.top.set(path, top);
      for (const id of F.symbols) {
        const s = model.symbols.get(id);
        if (!s || s.kind === 'toplevel') continue;
        const L = fm.lang;
        if (A.TYPEISH.has(s.kind)) {
          push(X.types, L + ':' + s.name, s);
          push(X.typesQ, L + ':' + s.qname, s);
          for (const f of s.fields || []) X.fieldNames.add(L + ':' + f.name);
          continue;
        }
        if (!A.FUNCTIONISH.has(s.kind) || s.kind === 'test') continue;
        const P = s.parent ? model.symbols.get(s.parent) : null;
        if (P && A.TYPEISH.has(P.kind)) {
          let k = X.kids.get(P.id);
          if (!k) X.kids.set(P.id, (k = new Map()));
          push(k, s.name, s);
          push(X.methods, L + ':' + s.name, s);
        } else {
          push(top, s.name, s);
          push(X.funcs, L + ':' + s.name, s);
        }
      }
    }
    for (const [path, fm] of ctx.fms) if (fm.rbConsts) for (const c of fm.rbConsts) push(X.rbConsts, c.name, { qn: c.ns ? c.ns + '::' + c.name : c.name, path, node: c.sym ? ctx.node(c.sym) : null });
    // ---- R package metadata: DESCRIPTION + NAMESPACE
    for (const [path, text] of ctx.contents) {
      if (text == null) continue;
      const b = U.basename(path);
      if (b === 'DESCRIPTION' && /^Package:\s*(\S+)/m.test(text)) {
        if (!X.rOwnPkg || path.split('/').length < 2) X.rOwnPkg = /^Package:\s*(\S+)/m.exec(text)[1];
        for (const f of ['Imports', 'Depends', 'LinkingTo']) {
          const m = new RegExp('^' + f + ':([^]*?)(?=^\\S|(?![^]))', 'm').exec(text);
          if (m) for (const d of m[1].split(',')) { const n = d.trim().split(/[\s(]/)[0]; if (n && n !== 'R') X.rDeps.add(n); }
        }
      } else if (b === 'NAMESPACE') {
        let m;
        const re = /\bimportFrom\(\s*["']?([\w.]+)["']?\s*,([^)]*)\)|\bimport\(\s*["']?([\w.]+)["']?\s*\)/g;
        while ((m = re.exec(text))) {
          if (m[3]) X.rImportAll.add(m[3]);
          else for (const f of m[2].split(',')) { const n = f.trim().replace(/^["'`]|["'`]$/g, ''); if (n) X.rImportFrom.set(n, m[1]); }
        }
      }
    }
    // ---- Julia: files joined by include() share a module; module names -> files
    const jl = X.paths.filter((p) => ctx.fms.get(p).lang === 'julia');
    if (jl.length) {
      const parent = new Map(jl.map((p) => [p, p]));
      const find = (p) => { while (parent.get(p) !== p) { parent.set(p, parent.get(parent.get(p))); p = parent.get(p); } return p; };
      for (const p of jl) {
        for (const im of ctx.fms.get(p).imports) {
          if (im.kind !== 'include') continue;
          const t = ctx.findFile(/^\.\.?\//.test(im.spec) ? im.spec : './' + im.spec, p, ['.jl']);
          if (t && parent.has(t)) { im._path = t; parent.set(find(t), find(p)); }
        }
      }
      for (const p of jl) {
        const g = find(p);
        X.jlGroup.set(p, g);
        let gf = X.jlGroupFuncs.get(g);
        if (!gf) X.jlGroupFuncs.set(g, (gf = new Map()));
        for (const [n, arr] of X.top.get(p)) for (const s of arr) push(gf, n, s);
        const fm = ctx.fms.get(p);
        for (const m of fm.modules || []) push(X.jlMods, m.split('.').pop(), p);
        let ex = X.jlExports.get(g);
        if (!ex) X.jlExports.set(g, (ex = new Set()));
        for (const e of fm.exports) ex.add(e.name);
      }
      for (const p of jl) { // exported names are API: never "unused"
        const ex = X.jlExports.get(X.jlGroup.get(p));
        for (const [n, arr] of X.top.get(p)) if (ex.has(n)) for (const s of arr) s.exported = true;
      }
    }
    // ---- MATLAB path: main functions, +package functions, @class folders
    for (const p of X.paths) {
      const fm = ctx.fms.get(p);
      if (fm.lang !== 'matlab') continue;
      const base = U.basename(p).replace(/\.m$/i, '');
      const pkg = (p.match(/(?:^|\/)\+([^/]+)(?=\/)/g) || []).map((s) => s.replace(/^\/?\+/, '')).join('.');
      const cdir = /(?:^|\/)@([^/]+)\//.exec(p);
      const main = fm.mainFn && (X.top.get(p).get(fm.mainFn) || [])[0];
      if (main) {
        if (cdir) { let m = X.mlClassDir.get(cdir[1]); if (!m) X.mlClassDir.set(cdir[1], (m = new Map())); m.set(main.name, main); } else if (pkg) X.mlPkg.set(pkg + '.' + base, main);
        else push(X.mlMain, base, main);
      }
      if (pkg) for (const T of (X.typesQ.get('matlab:' + base) || []).filter((t) => t.file === p)) X.mlPkg.set(pkg + '.' + base, T);
    }
    // ---- Perl: the package of each file
    for (const p of X.paths) {
      const fm = ctx.fms.get(p);
      if (fm.lang === 'perl' && fm.packages && fm.packages.length) { X.plFilePkg.set(p, fm.packages[0]); for (const k of fm.packages) X.plRoots.add(k.split('::')[0]); }
    }
  }

  // ---------------------------------------------------------------------------------------------------- scope helpers
  const group = (T) => X.typesQ.get(T.lang + ':' + T.qname) || [T];
  function ownerType(node) {
    if (A.TYPEISH.has(node.kind)) return node;
    let p = node.parent ? X.sym(node.parent) : null;
    while (p && !A.TYPEISH.has(p.kind)) p = p.parent ? X.sym(p.parent) : null;
    return p;
  }
  function kidsOf(T, name) {
    const out = [];
    for (const G of group(T)) { const k = X.kids.get(G.id); const a = k && k.get(name); if (a) out.push(...a); }
    if (T.lang === 'matlab') { const m = X.mlClassDir.get(T.name); if (m && m.has(name)) out.push(m.get(name)); }
    return out;
  }
  /** Member `name` of T or its ancestors (breadth first); skipOwn for super calls. */
  function memberOf(ctx, T, name, skipOwn) {
    const seen = new Set();
    const queue = [T];
    while (queue.length && seen.size < 60) {
      const B = queue.shift();
      if (seen.has(B.id)) continue;
      seen.add(B.id);
      if (!(skipOwn && B.qname === T.qname)) { const a = kidsOf(B, name); if (a.length) return a; }
      for (const BB of basesOf(ctx, B)) queue.push(BB);
    }
    return null;
  }
  function ctorOf(ctx, T) {
    for (const G of group(T)) { const k = X.kids.get(G.id); if (!k) continue; for (const arr of k.values()) for (const m of arr) if (m.kind === 'constructor') return m; }
    return null;
  }
  function pickArgs(cands, argc) {
    if (!cands || !cands.length) return null;
    if (cands.length === 1 || argc == null) return cands[0];
    return cands.find((s) => argc >= (s.minArgs || 0) && argc <= (s.maxArgs == null ? 99 : s.maxArgs)) || cands[0];
  }
  function closestNode(ctx, cands, from) {
    if (cands.length === 1) return cands[0];
    const same = cands.find((s) => s.file === from);
    if (same) return same;
    const p = ctx.closest([...new Set(cands.map((s) => s.file))], from);
    return cands.find((s) => s.file === p) || cands[0];
  }
  const symT = (node, conf, type) => (node ? { k: 'sym', node, conf, type } : null);

  /** Types the bases / mixins of T name (repo types only); library bases are kept in X.libBases. */
  function basesOf(ctx, T) {
    if (X.bases.has(T.id)) return X.bases.get(T.id);
    const out = [], libs = [];
    X.bases.set(T.id, out);
    X.libBases.set(T.id, libs);
    for (const G of group(T)) {
      const raw = G.raw;
      if (!raw) continue;
      const nb = (raw.bases || []).length;
      (raw.bases || []).concat(raw.mixins || []).forEach((b, k) => {
        const t = BASE[T.lang] ? BASE[T.lang](ctx, G, b) : null;
        if (!t) return;
        if (t.k === 'sym' && t.node.qname !== T.qname && !out.includes(t.node)) out.push(t.node);
        else if (t.k === 'lib') libs.push({ lib: t.lib, name: b, mixin: k >= nb });
      });
    }
    return out;
  }
  /** First library base class anywhere up the ancestry of T (ActiveRecord::Base, Moose::Object, handle ...).
   *  dsl: only third-party superclasses (they provide DSL methods: has_many, validates, before_action ...). */
  function libBaseOf(ctx, T, dsl) {
    const seen = new Set();
    const queue = [T];
    while (queue.length && seen.size < 40) {
      const B = queue.shift();
      if (seen.has(B.id)) continue;
      seen.add(B.id);
      const bs = basesOf(ctx, B);
      const lb = X.libBases.get(B.id);
      if (lb) for (const x of lb) if (!dsl || (!x.mixin && x.lib.kind !== 'stdlib')) return x;
      queue.push(...bs);
    }
    return null;
  }
  /** Unknown receiver: link when the method name is (almost) unique among the language's members. */
  function inferByName(ctx, env, node, c) {
    if (COMMON.has(c.name) || c.name.length < 3 || X.fieldNames.has(env.lang + ':' + c.name)) return { k: 'quiet' }; // attr_reader :name elsewhere: ambiguous
    const cands = (X.methods.get(env.lang + ':' + c.name) || []).filter((s) => s !== node);
    if (!cands.length || cands.length > 2) return { k: 'quiet' };
    return { k: 'sym', node: closestNode(ctx, cands, env.path), conf: 0.4, type: 'inferred' };
  }
  /** Function without an owning type: this file, imported files, then the whole repo when unique. */
  function topFunc(ctx, env, name, argc, uniqueConf) {
    const own = X.top.get(env.path).get(name);
    if (own && own.length) return symT(pickArgs(own, argc));
    for (const f of env.files) { const a = X.top.has(f) && X.top.get(f).get(name); if (a && a.length) return symT(pickArgs(a, argc)); }
    const all = X.funcs.get(env.lang + ':' + name);
    if (all && all.length === 1) return symT(all[0], uniqueConf || 0.9, (uniqueConf || 0.9) < 0.75 ? 'inferred' : undefined);
    if (all && all.length > 1) return symT(closestNode(ctx, all, env.path), 0.5, 'inferred');
    return null;
  }

  // ---------------------------------------------------------------------------------------------------- imports
  function linkFile(ctx, env, target, im, kind) {
    ctx.fileEdge(env.path, target, kind || 'import', im.line);
    env.files.add(target);
    env.F.imports.push({ spec: im.spec, line: im.line, path: target });
  }
  function linkLib(ctx, env, L, im) {
    ctx.useLib(env.path, null, L, null, im.line);
    if (!env.libs.includes(L)) env.libs.push(L);
    env.F.imports.push({ spec: im.spec, line: im.line, lib: L.id });
  }
  const files = (ctx) => ctx.model.files;

  function rbLoadPath(ctx, spec, from) {
    for (const pre of ['lib/', '', 'app/', 'src/', 'spec/', 'test/']) if (files(ctx).has(pre + spec + '.rb')) return pre + spec + '.rb';
    const cands = ctx.bySuffix(spec + '.rb').filter((p) => {
      const pre = p.slice(0, p.length - spec.length - 3);
      return pre === '' || /(^|\/)(lib|app\/[^/]+|src|spec|test)\/$/.test(pre) || (spec.includes('/') && pre.length > 0);
    });
    const lib = cands.filter((p) => /(^|\/)lib\//.test(p));
    return ctx.closest(lib.length ? lib : cands, from);
  }
  const IMPORTS = {
    ruby(ctx, env) {
      for (const im of env.fm.imports) {
        const spec = im.spec.replace(/\.rb$/, '').replace(/^\.\//, im.kind === 'relative' ? './' : '');
        if (!spec || /[#$]/.test(spec)) continue;
        let target = null;
        if (im.kind === 'relative') target = ctx.findFile(/^\.\.?\//.test(spec) ? spec : './' + spec, env.path, ['.rb']);
        else if (/^\.\.?\//.test(spec)) target = ctx.findFile(spec, env.path, ['.rb']);
        else if (!(K.RUBY_STDLIB.has(spec) && !files(ctx).has('lib/' + spec + '.rb'))) target = rbLoadPath(ctx, spec, env.path);
        if (target && target !== env.path) linkFile(ctx, env, target, im);
        else if (!target && im.kind !== 'relative') { const L = rbLibOfRequire(ctx, spec); X.rbGems.set(norm(spec.split('/')[0]), L); linkLib(ctx, env, L, im); }
      }
    },
    lua(ctx, env) {
      for (const im of env.fm.imports) {
        const target = luaFind(ctx, im.spec, env.path);
        if (target && target !== env.path) linkFile(ctx, env, target, im);
        else if (!target) linkLib(ctx, env, luaLib(ctx, im.spec.split(/[./]/)[0]), im);
      }
      for (const b of env.fm.bindings) {
        const target = luaFind(ctx, b.spec, env.path);
        env.bind.set(b.name, target ? { file: target } : { lib: luaLib(ctx, b.spec.split(/[./]/)[0]) });
      }
    },
    r(ctx, env) {
      for (const im of env.fm.imports) {
        if (im.kind === 'source') {
          const spec = im.spec;
          const target = ctx.findFile(/^\.\.?\//.test(spec) ? spec : './' + spec, env.path, []) || (files(ctx).has(spec) ? spec : null) || ctx.closest(ctx.bySuffix(spec.replace(/^(\.\.?\/)+/, '')), env.path);
          if (target && target !== env.path) linkFile(ctx, env, target, im);
          continue;
        }
        if (im.spec === X.rOwnPkg) continue;
        X.rAttached = true;
        linkLib(ctx, env, rPkg(ctx, im.spec), im);
      }
    },
    julia(ctx, env) {
      const g = X.jlGroup.get(env.path);
      let G = X.jlScope.get(g);
      if (!G) X.jlScope.set(g, (G = { using: [], libs: new Map(), open: [], bind: new Map() }));
      env.jlUsing = G.using; // [{group, names?}]
      env.jlLibs = G.libs;
      env.jlOpen = G.open;
      env.bind = G.bind;
      for (const im of env.fm.imports) {
        if (im.kind === 'include') { if (im._path) linkFile(ctx, env, im._path, im); continue; }
        const parts = im.spec.split('.');
        const last = parts[parts.length - 1], top = parts[0];
        const mods = X.jlMods.get(last) || (im.rel ? null : X.jlMods.get(top));
        if (mods && mods.length) {
          const target = ctx.closest(mods, env.path);
          const tg = X.jlGroup.get(target);
          if (target !== env.path && tg !== g) linkFile(ctx, env, target, im);
          env.jlUsing.push({ group: tg, names: im.kind === 'using' && !im.names ? null : im.names || [] , alias: im.alias || last });
          continue;
        }
        if (im.rel) continue;
        const L = jlLib(ctx, top);
        linkLib(ctx, env, L, im);
        env.jlLibs.set(im.alias || last, L);
        if (im.names) for (const n of im.names) env.bind.set(n, { lib: L });
        if (im.kind === 'using' && !im.names) env.jlOpen.push({ L, mod: top });
      }
    },
    matlab() {},
    shell(ctx, env) {
      for (const im of env.fm.imports) {
        const target = shFind(ctx, im.spec, env.path, im.kind === 'load' ? ['.bash', '.sh', ''] : ['', '.sh', '.bash']);
        if (target && target !== env.path) {
          linkFile(ctx, env, target, im);
          if (im.kind === 'run') env.runs.push({ target, line: im.line });
          else X.shSourced.add(target);
        }
      }
      // functions of files sourced by sourced files are in scope too
      const queue = [...env.files];
      for (let k = 0; k < queue.length && k < 40; k++) {
        const fm = ctx.fms.get(queue[k]);
        if (!fm || fm.lang !== 'shell') continue;
        for (const im of fm.imports) {
          if (im.kind === 'run') continue;
          const t = shFind(ctx, im.spec, queue[k], ['', '.sh', '.bash']);
          if (t && !env.files.has(t) && t !== env.path) { env.files.add(t); queue.push(t); }
        }
      }
    },
    perl(ctx, env) {
      for (const im of env.fm.imports) {
        let target = null;
        if (im.kind === 'file') {
          const spec = im.spec;
          target = ctx.findFile(/^\.\.?\//.test(spec) ? spec : './' + spec, env.path, []) || (files(ctx).has(spec) ? spec : null) || ctx.closest(ctx.bySuffix(spec.replace(/^(\.\.?\/)+/, '')), env.path);
          if (target && target !== env.path) linkFile(ctx, env, target, im);
          continue;
        }
        const rel = im.spec.replace(/::/g, '/') + '.pm';
        target = files(ctx).has('lib/' + rel) ? 'lib/' + rel : files(ctx).has(rel) ? rel : ctx.closest(ctx.bySuffix(rel), env.path);
        if (!target) { const T = X.typesQ.get('perl:' + im.spec); if (T) target = T[0].file; }
        if (target) {
          if (target !== env.path) linkFile(ctx, env, target, im);
          env.plUse.push({ pkg: im.spec, names: im.names || [], file: target });
        } else {
          const L = plLib(ctx, im.spec);
          linkLib(ctx, env, L, im);
          env.plUse.push({ pkg: im.spec, names: im.names || [], lib: L });
        }
      }
    },
  };
  function luaFind(ctx, spec, from) {
    if (!spec || /[%$]/.test(spec)) return null;
    const rel = spec.replace(/\./g, '/');
    for (const c of [rel + '.lua', rel + '/init.lua', rel + '.luau', rel + '/init.luau']) {
      for (const pre of ['', 'src/', 'lua/', 'lib/']) if (files(ctx).has(pre + c)) return pre + c;
    }
    const cands = ctx.bySuffix(rel + '.lua').concat(ctx.bySuffix(rel + '/init.lua'), ctx.bySuffix(rel + '.luau'));
    return ctx.closest(cands, from);
  }
  function shFind(ctx, raw, from, exts) {
    let s = String(raw).trim().replace(/^["']|["']$/g, '').replace(/["']/g, '');
    if (!s || /^(\/(usr|etc|bin|opt|lib|var|dev|proc|sys)\b|~)/.test(s)) return null;
    // $DIR/x.sh  ${BASH_SOURCE%/*}/x.sh  $(dirname "$0")/x.sh  -> relative to the script
    s = s.replace(/^(\$\{[^}]*\}|\$\([^)]*\)|\$\w+)\/?/, './').replace(/\$\{?\w+\}?/g, '*');
    if (s.includes('*')) {
      const tail = s.slice(s.lastIndexOf('*') + 1).replace(/^\/+/, '');
      if (!tail || !/\w/.test(tail)) return null;
      return ctx.closest(ctx.bySuffix(tail), from);
    }
    for (const e of exts) {
      const rel = ctx.findFile(/^\.\.?\//.test(s) ? s + e : './' + s + e, from, []);
      if (rel) return rel;
      const rt = U.normPath(s.replace(/^\.\//, '') + e);
      if (files(ctx).has(rt)) return rt;
    }
    const tail = s.replace(/^(\.\.?\/)+/, '');
    if (!tail.includes('/') && !/\.\w+$/.test(tail)) return null;
    for (const e of exts) { const c = ctx.bySuffix(tail + e); if (c.length) return ctx.closest(c, from); }
    return null;
  }

  // ---------------------------------------------------------------------------------------------------- bases
  const BASE = {
    ruby(ctx, T, name) { const t = rbConst(ctx, name, rbNs(T, true), T.file); return t && t.k === 'const' ? null : t; },
    perl(ctx, T, name) {
      const G = X.typesQ.get('perl:' + name);
      if (G) return symT(G[0]);
      return { k: 'lib', lib: plLib(ctx, name) };
    },
    r(ctx, T, name) { const G = X.typesQ.get('r:' + name) || X.types.get('r:' + name); return G ? symT(G[0]) : null; },
    matlab(ctx, T, name) {
      const G = X.typesQ.get('matlab:' + name) || X.mlPkg.get(name) && [X.mlPkg.get(name)];
      if (G && G[0] && A.TYPEISH.has(G[0].kind)) return symT(G[0]);
      return { k: 'lib', lib: mlStd(ctx) };
    },
    julia(ctx, T, name) {
      const last = name.split('.').pop();
      const G = (X.types.get('julia:' + last) || []).filter((t) => t !== T);
      if (G.length) return symT(closestNode(ctx, G, T.file));
      return JL_BASE.has(last) ? { k: 'lib', lib: jlStd(ctx, 'Base') } : null;
    },
    lua() { return null; },
    shell() { return null; },
  };

  // ---------------------------------------------------------------------------------------------------- Ruby
  /** Namespace path of a node: method in A::B::C -> [A, B, C]; for a class's own bases, its outer namespace. */
  function rbNs(node, outer) {
    const T = ownerType(node);
    if (!T) return [];
    const parts = T.qname.split('::');
    return outer && T === node ? parts.slice(0, -1) : parts;
  }
  function rbConst(ctx, name, ns, from) {
    name = name.replace(/^::/, '');
    for (let k = ns.length; k >= 0; k--) {
      const G = X.typesQ.get('ruby:' + ns.slice(0, k).concat([name]).join('::'));
      if (G) return symT(closestNode(ctx, G, from));
    }
    const parts = name.split('::');
    const last = parts[parts.length - 1];
    const cands = (X.types.get('ruby:' + last) || []).filter((t) => ('::' + t.qname).endsWith('::' + name));
    if (cands.length) return symT(closestNode(ctx, cands, from));
    const cs = X.rbConsts.get(last);
    if (cs) { // a constant defined in the repo (FORMATS = {...}): it belongs to the class / module around it
      let hit = null;
      for (let k = ns.length; k >= 0 && !hit; k--) { const q = ns.slice(0, k).concat(parts).join('::'); hit = cs.find((c) => c.qn === q); }
      if (!hit) hit = cs.find((c) => ('::' + c.qn).endsWith('::' + name)) || (parts.length === 1 && cs.length === 1 ? cs[0] : null);
      if (hit) return { k: 'const', node: hit.node };
    }
    const top = parts[0];
    if (parts.length > 1) { // Foo::BAR / Foo::Bar where only Foo is in the repo
      for (let k = parts.length - 1; k >= 1; k--) {
        const pre = parts.slice(0, k).join('::');
        const r = (X.typesQ.get('ruby:' + pre) || (X.types.get('ruby:' + parts[k - 1]) || []).filter((t) => ('::' + t.qname).endsWith('::' + pre)));
        if (r && r.length) {
          // the repo only reopens a gem / stdlib namespace (module Rack; module Protection …): Rack::Utils still comes from the gem
          const outer = rbOuterLib(ctx, top);
          if (outer) return { k: 'lib', lib: outer };
          return { k: 'sym', node: closestNode(ctx, r, from), partial: true };
        }
      }
    }
    if (RB_CORE.has(top)) return { k: 'lib', lib: rbStd(ctx, 'core') };
    if (RB_STD_CONST[top]) return { k: 'lib', lib: rbStd(ctx, RB_STD_CONST[top]) };
    const g = X.rbGems.get(norm(top));
    if (g) return { k: 'lib', lib: g };
    if (RB_GEM_CONST[top]) return { k: 'lib', lib: rbGem(ctx, RB_GEM_CONST[top]) };
    if (/[a-z]/.test(top) && /^[A-Z]/.test(top)) return { k: 'lib', lib: ctx.lib('ruby', 'ext/' + top, top, 'unknown'), unknown: true };
    return null;
  }
  /** The gem / stdlib behind a top-level constant name, if any. */
  function rbOuterLib(ctx, top) {
    if (RB_CORE.has(top)) return rbStd(ctx, 'core');
    if (RB_STD_CONST[top]) return rbStd(ctx, RB_STD_CONST[top]);
    const g = X.rbGems.get(norm(top));
    if (g) return g;
    if (RB_GEM_CONST[top]) return rbGem(ctx, RB_GEM_CONST[top]);
    return null;
  }
  /** A use of a repo constant: a reference to the class / module holding it, unless the user sits inside that very class. */
  function constRef(node, T) {
    if (!T) return { k: 'quiet' };
    for (let p = node; p; p = p.parent ? X.sym(p.parent) : null) if (p === T || p.id === T.id) return { k: 'quiet' };
    return symT(T, 1, 'ref');
  }
  function rbDsl(ctx, env, name) {
    for (const [gem, re, words] of RB_DSL) if (words.has(name) && (re.test(env.path) || env.libs.some((L) => norm(L.name) === norm(gem)))) return { k: 'lib', lib: rbGem(ctx, gem), member: name };
    return null;
  }
  function rbCall(ctx, env, node, raw, c) {
    const ch = c.chain, name = c.name;
    const T = ownerType(node);
    if (!ch.length) {
      if (name === 'new' && T) return symT(T);
      if (T) { const m = memberOf(ctx, T, name); if (m) return symT(pickArgs(m, c.argc)); }
      const f = topFunc(ctx, env, name, c.argc, c.bare ? 0.5 : 0.9);
      if (f && !(c.bare && f.conf != null && f.conf < 0.75)) return f;
      if (RB_KERNEL.has(name)) return { k: 'lib', lib: rbStd(ctx, 'core'), member: 'Kernel#' + name };
      if (!c.bare) {
        const mm = (X.methods.get('ruby:' + name) || []).filter((m) => { const P = X.sym(m.parent); return P && P.kind === 'namespace'; });
        if (mm.length && mm.length <= 3) return symT(closestNode(ctx, mm, env.path), 0.6, 'inferred');
      }
      if (T && !c.bare) { const lb = libBaseOf(ctx, T, true); if (lb) return { k: 'lib', lib: lb.lib, member: lb.name + '.' + name }; }
      const d = rbDsl(ctx, env, name);
      if (d) return d;
      if (/^[A-Z]/.test(name)) { const t = rbConst(ctx, name, rbNs(node), env.path); if (t) return t.k === 'const' ? { k: 'quiet' } : t; } // Integer("1") / Foo(x)
      return c.noParen ? { k: 'quiet' } : null;
    }
    const head = ch[0];
    if (ch.length === 1 && head === 'super') {
      if (!T) return { k: 'quiet' };
      const m = memberOf(ctx, T, name, true);
      if (m) return symT(pickArgs(m, c.argc));
      const lb = libBaseOf(ctx, T, true);
      return lb ? { k: 'lib', lib: lb.lib, member: lb.name + '#' + name } : { k: 'quiet' };
    }
    if (head === 'self' && (ch.length === 1 || (ch.length === 2 && ch[1] === 'class'))) {
      if (!T) return { k: 'quiet' };
      if (name === 'new') return symT(T);
      const m = memberOf(ctx, T, name);
      if (m) return symT(pickArgs(m, c.argc));
      const lb = libBaseOf(ctx, T, true);
      return lb ? { k: 'lib', lib: lb.lib, member: lb.name + '.' + name } : { k: 'quiet' };
    }
    if (ch.every((p) => /^[A-Z]/.test(p))) { // Foo::Bar.baz / Foo.new / Foo::Bar::baz
      const cq = ch.join('::');
      const t = rbConst(ctx, cq, rbNs(node), env.path);
      if (t && t.k === 'const') return constRef(node, t.node); // FORMATS.keys
      if (t && t.k === 'sym' && !t.partial) {
        if (name === 'new') return symT(t.node);
        const m = memberOf(ctx, t.node, name);
        if (m) return symT(pickArgs(m, c.argc));
        const lb = libBaseOf(ctx, t.node, true);
        return lb ? { k: 'lib', lib: lb.lib, member: lb.name + '.' + name } : { k: 'quiet' };
      }
      if (t && t.k === 'lib') return { k: 'lib', lib: t.lib, member: cq + '.' + name };
      return { k: 'quiet' };
    }
    return inferByName(ctx, env, node, c);
  }
  function rbRef(ctx, env, node, raw, r) {
    if (r.konst && !r.chain.length) { const d = rbDsl(ctx, env, r.name); if (d) return d; } // cucumber: Given /^a step$/ do
    if (r.konst) {
      const t = rbConst(ctx, r.chain.length ? r.chain.concat([r.name]).join('::') : r.name, rbNs(node), env.path);
      if (!t) return null;
      if (t.k === 'const') return constRef(node, t.node);
      if (t.k === 'lib') return t.unknown && !/^[A-Z][a-z]/.test(r.name) ? null : { k: 'lib', lib: t.lib, member: r.chain.concat([r.name]).join('::') };
      return { k: 'sym', node: t.node, type: 'ref' };
    }
    const T = ownerType(node);
    if (T) { const m = memberOf(ctx, T, r.name); if (m) return symT(m[0]); }
    return topFunc(ctx, env, r.name, null, 0.5);
  }

  // ---------------------------------------------------------------------------------------------------- Lua
  function luaMemberOfFile(ctx, file, name) {
    const fm = ctx.fms.get(file);
    if (!fm) return null;
    if (fm.luaReturn) { const G = (X.typesQ.get('lua:' + fm.luaReturn) || []).filter((t) => t.file === file); if (G.length) { const a = kidsOf(G[0], name); if (a.length) return a[0]; } }
    const F = ctx.model.files.get(file);
    for (const id of F.symbols) { const s = X.sym(id); if (s && s.name === name && A.FUNCTIONISH.has(s.kind) && s.kind !== 'toplevel') return s; }
    return null;
  }
  /** A module table called like a function: its __call / new / init, else the table itself. */
  function luaCallable(ctx, file) {
    const fm = ctx.fms.get(file);
    const G = fm && fm.luaReturn ? (X.typesQ.get('lua:' + fm.luaReturn) || []).filter((t) => t.file === file) : [];
    if (!G.length) return null;
    for (const n of ['__call', 'new', 'init']) { const a = kidsOf(G[0], n); if (a.length) return symT(a[0], 1, 'instantiate'); }
    return symT(G[0]);
  }
  function luaCall(ctx, env, node, raw, c) {
    const ch = c.chain, name = c.name;
    if (!ch.length) {
      const own = X.top.get(env.path).get(name);
      if (own && own.length) return symT(own[0]);
      if (env.bind.has(name)) { // local Class = require('x'); Class(...) / Class { ... }
        const b = env.bind.get(name);
        if (b.lib) return { k: 'lib', lib: b.lib, member: name };
        return luaCallable(ctx, b.file) || { k: 'quiet' };
      }
      const al = env.fm.luaAlias && env.fm.luaAlias[name];
      if (al && (c.local || raw.locals && raw.locals.has(name))) {
        const t = luaCall(ctx, env, node, raw, { name: al[al.length - 1], chain: al.slice(0, -1), sep: '.', line: c.line, argc: c.argc, bare: true });
        return t && t.k !== 'quiet' ? t : { k: 'quiet' };
      }
      if (c.local || (raw.locals && raw.locals.has(name))) return { k: 'quiet' };
      if (LUA_GLOBALS.has(name)) return { k: 'lib', lib: luaStd(ctx, 'base'), member: name };
      const all = (X.funcs.get('lua:' + name) || []).filter((s) => s.exported);
      if (all.length === 1) return symT(all[0], 0.8);
      if (all.length > 1) return symT(closestNode(ctx, all, env.path), 0.5, 'inferred');
      if (LUA_HOST[name] && (LUA_HOST[name] !== 'busted' || /spec|test/i.test(env.path))) return { k: 'lib', lib: luaHost(ctx, LUA_HOST[name]), member: name };
      return null;
    }
    const head = ch[0];
    if (head === 'self') {
      const T = ownerType(node);
      if (T) { const a = kidsOf(T, name); if (a.length) return symT(a[0]); }
      return inferByName(ctx, env, node, c);
    }
    if (env.bind.has(head)) {
      const b = env.bind.get(head);
      if (b.lib) return { k: 'lib', lib: b.lib, member: ch.concat([name]).join('.') };
      const s = ch.length === 1 ? luaMemberOfFile(ctx, b.file, name) : null;
      return s ? symT(s) : { k: 'quiet' };
    }
    const q = ch.join('.');
    const G = X.typesQ.get('lua:' + q);
    if (G) {
      const T = closestNode(ctx, G, env.path);
      const a = kidsOf(T, name);
      if (a.length) return symT(a[0], T.file === env.path ? 1 : 0.8);
      if (G.length > 1) for (const g of G) { const b = kidsOf(g, name); if (b.length) return symT(b[0], 0.8); }
      return { k: 'quiet' };
    }
    if (LUA_STD.has(head) && !(raw.locals && raw.locals.has(head))) return { k: 'lib', lib: luaStd(ctx, head), member: head + '.' + name };
    if (LUA_HOST[head] && !(raw.locals && raw.locals.has(head))) return { k: 'lib', lib: luaHost(ctx, LUA_HOST[head]), member: ch.concat([name]).join('.') };
    if (head === 'assert' && /spec|test/i.test(env.path)) return { k: 'lib', lib: luaHost(ctx, 'busted'), member: ch.concat([name]).join('.') };
    return inferByName(ctx, env, node, c);
  }

  // ---------------------------------------------------------------------------------------------------- R
  function rCall(ctx, env, node, raw, c) {
    const ch = c.chain, name = c.name;
    if (!ch.length) {
      const own = X.top.get(env.path).get(name);
      if (own && own.length) return symT(own[0]);
      const all = X.funcs.get('r:' + name);
      if (all && all.length) return symT(closestNode(ctx, all, env.path), all.length === 1 ? 1 : 0.8);
      const G = X.typesQ.get('r:' + name); // setRefClass generator / S4 class used as a function
      if (G && /^[A-Z]/.test(name)) return symT(G[0]);
      if (X.rImportFrom.has(name)) return { k: 'lib', lib: rPkg(ctx, X.rImportFrom.get(name)), member: name };
      const known = R_PKG_FUNS.get(name);
      if (known && (env.libs.some((L) => L.key === known) || X.rDeps.has(known) || X.rImportAll.has(known))) return { k: 'lib', lib: rPkg(ctx, known), member: name };
      if (R_BASE_FUNS.has(name)) return { k: 'lib', lib: rStd(ctx, 'base'), member: name };
      if (known) return { k: 'lib', lib: rPkg(ctx, known), member: name };
      if (c.bare || X.rAttached || X.rDeps.size || X.rImportAll.size) return { k: 'quiet' };
      return null;
    }
    const head = ch[0];
    if (c.sep === '::' || c.sep === ':::') {
      if (head === X.rOwnPkg) { const a = X.funcs.get('r:' + name); return a ? symT(a[0]) : { k: 'quiet' }; }
      return { k: 'lib', lib: rPkg(ctx, head), member: head + '::' + name };
    }
    if (head === 'self' || head === 'private' || head === 'super' || head === '.self') {
      const T = ownerType(node);
      if (!T) return { k: 'quiet' };
      const m = memberOf(ctx, T, name, head === 'super');
      return m ? symT(m[0]) : { k: 'quiet' };
    }
    if (ch.length === 1) {
      const G = X.typesQ.get('r:' + head);
      if (G) {
        if (name === 'new') return symT(G[0]);
        const m = memberOf(ctx, G[0], name);
        return m ? symT(m[0]) : { k: 'quiet' };
      }
    }
    return inferByName(ctx, env, node, c);
  }

  // ---------------------------------------------------------------------------------------------------- Julia
  function jlGroupFunc(env, name, argc) {
    const gf = X.jlGroupFuncs.get(X.jlGroup.get(env.path));
    let a = gf && gf.get(name);
    if (!a || !a.length) return null;
    // Base.length(x::MyType) & co: a call to a Base function dispatches to this file's own method at best
    if (JL_BASE.has(name) || a.every((s) => s.raw && s.raw.extends)) { a = a.filter((s) => s.file === env.path); if (!a.length) return null; }
    const fit = a.filter((s) => argc == null || (argc >= (s.minArgs || 0) && argc <= (s.maxArgs == null ? 99 : s.maxArgs)));
    const use = (fit.length ? fit : a).slice(0, 3);
    return use.length === 1 ? symT(use[0]) : { k: 'multi', nodes: use, conf: 0.8 };
  }
  function jlCall(ctx, env, node, raw, c) {
    const ch = c.chain, name = c.name;
    if (!ch.length && !c.macro && ((raw.locals && raw.locals.has(name)) || /^[A-Z]\d*$/.test(name))) return { k: 'quiet' }; // f(x) with f a parameter, T(x) with T a type parameter
    if (!ch.length) {
      const g = jlGroupFunc(env, name, c.argc);
      if (g) return g;
      const types = (X.types.get('julia:' + name) || []);
      if (types.length) return symT(closestNode(ctx, types, env.path));
      for (const u of env.jlUsing) {
        if (u.names && !u.names.includes(name)) continue;
        const gf = X.jlGroupFuncs.get(u.group);
        const a = gf && gf.get(name);
        if (a && a.length) return a.length === 1 ? symT(a[0]) : { k: 'multi', nodes: a.slice(0, 4), conf: 0.8 };
      }
      if (env.bind.has(name)) return { k: 'lib', lib: env.bind.get(name).lib, member: name };
      for (const o of env.jlOpen) { const m = (c.macro ? JL_PKG_MACROS : JL_PKG_FUNS)[o.mod]; if (m && m.has(name)) return { k: 'lib', lib: o.L, member: name }; }
      if (/^[^\w@]/.test(name)) return { k: 'lib', lib: jlStd(ctx, 'Base'), member: name }; // ∪(a, b) / ≈(x, y)
      if (JL_BASE.has(name)) return { k: 'lib', lib: jlStd(ctx, 'Base'), member: name };
      if (c.macro && JL_PKG_MACROS.Test.has(name)) return { k: 'lib', lib: jlStd(ctx, 'Test'), member: name };
      const all = X.funcs.get('julia:' + name);
      if (all && all.length === 1) return symT(all[0], 0.6, 'inferred');
      const third = env.jlOpen.filter((o) => o.L.kind === 'third');
      if (third.length === 1 && /^[A-Z]/.test(name)) return { k: 'lib', lib: third[0].L, member: name }; // OrderedDict(...) from `using OrderedCollections`
      if (third.length || c.macro) return { k: 'quiet' };
      return null;
    }
    const head = ch[0];
    if (ch.length === 1) {
      if (env.jlLibs.has(head)) return { k: 'lib', lib: env.jlLibs.get(head), member: head + '.' + name };
      const mods = X.jlMods.get(head);
      if (mods) {
        const gf = X.jlGroupFuncs.get(X.jlGroup.get(ctx.closest(mods, env.path)));
        const a = gf && gf.get(name);
        if (a && a.length) return symT(pickArgs(a, c.argc));
        return { k: 'quiet' };
      }
      if (JL_STDLIB.has(head)) return { k: 'lib', lib: jlLib(ctx, head), member: head + '.' + name };
    }
    return inferByName(ctx, env, node, c);
  }

  // ---------------------------------------------------------------------------------------------------- MATLAB
  function mlCall(ctx, env, node, raw, c) {
    const ch = c.chain, name = c.name;
    const T = ownerType(node);
    if (!ch.length) {
      const own = X.top.get(env.path).get(name);
      if (own && own.length) return symT(own[0]);
      if (T) { const m = memberOf(ctx, T, name); if (m) return symT(m[0]); }
      const main = X.mlMain.get(name);
      if (main && main.length) return symT(closestNode(ctx, main, env.path));
      const G = X.typesQ.get('matlab:' + name);
      if (G) return symT(G[0]);
      if (K.MATLAB_BUILTINS.has(name) || ML_EXTRA.has(name)) return { k: 'lib', lib: mlStd(ctx), member: name };
      if (c.paren && /^[a-zA-Z]\w{2,}$/.test(name)) return { k: 'lib', lib: ctx.lib('matlab', 'path', 'Other MATLAB-path functions', 'unknown'), member: name };
      return { k: 'quiet' };
    }
    const q = ch.join('.') + '.' + name;
    if (X.mlPkg.has(q)) return symT(X.mlPkg.get(q));
    const head = ch[0];
    if (ch.length === 1) {
      const G = X.typesQ.get('matlab:' + head) || (X.mlPkg.has(head) && A.TYPEISH.has(X.mlPkg.get(head).kind) ? [X.mlPkg.get(head)] : null);
      if (G) { const m = memberOf(ctx, G[0], name); return m ? symT(m[0]) : { k: 'quiet' }; }
      if (T && raw.params && (raw.params[0] === head || head === 'obj' || head === 'this' || head === 'self')) {
        const m = memberOf(ctx, T, name);
        return m ? symT(m[0]) : { k: 'quiet' };
      }
    }
    if (/^(matlab|java|py|containers|javax|System)$/.test(head)) return { k: 'lib', lib: mlStd(ctx), member: q };
    const pk = X.mlPkg.get(ch.join('.'));
    if (pk && A.TYPEISH.has(pk.kind)) { const m = memberOf(ctx, pk, name); return m ? symT(m[0]) : { k: 'quiet' }; }
    return inferByName(ctx, env, node, c);
  }

  // ---------------------------------------------------------------------------------------------------- shell
  function shCall(ctx, env, node, raw, c) {
    const name = c.name;
    const own = X.top.get(env.path).get(name);
    if (own && own.length) return symT(own[0]);
    for (const f of env.files) { const a = X.top.has(f) && X.top.get(f).get(name); if (a && a.length) return symT(a[0]); }
    if (K.SHELL_BUILTINS.has(name) || /^(\[|\[\[|:|test|true|false)$/.test(name)) return { k: 'lib', lib: shBuiltins(ctx), member: name };
    if (BATS.has(name) && /\.bats$|(^|\/)test/.test(env.path)) return { k: 'lib', lib: ctx.lib('shell', 'bats', 'bats', 'third'), member: name };
    const all = X.funcs.get('shell:' + name);
    if (all && all.length && !K.SHELL_TOOLS.has(name)) return symT(closestNode(ctx, all, env.path), 0.5, 'inferred');
    if (/^[\w.+-]+$/.test(name) && !/^\d/.test(name)) return { k: 'lib', lib: shTool(ctx, name), member: name };
    return { k: 'quiet' };
  }

  // ---------------------------------------------------------------------------------------------------- Perl
  function plPkgOf(node, path) {
    const T = ownerType(node);
    return T ? T.qname : X.plFilePkg.get(path) || 'main';
  }
  function plSubIn(ctx, pkg, name) {
    const G = X.typesQ.get('perl:' + pkg);
    if (!G) return null;
    const m = memberOf(ctx, G[0], name);
    return m ? m[0] : null;
  }
  function plCall(ctx, env, node, raw, c) {
    const ch = c.chain, name = c.name;
    const T = ownerType(node);
    if (c.sep === '->') {
      const recv = ch[0];
      if (/^\$(self|class|this|me|proto)$/.test(recv) || recv === '__PACKAGE__' || recv === 'shift') {
        if (!T) return { k: 'quiet' };
        if (ch[1] === 'SUPER') {
          const m = memberOf(ctx, T, name, true);
          if (m) return symT(m[0]);
          const lb = libBaseOf(ctx, T, true);
          return lb ? { k: 'lib', lib: lb.lib, member: lb.name + '::' + name } : { k: 'quiet' };
        }
        const m = memberOf(ctx, T, name);
        if (m) return symT(m[0]);
        const lb = libBaseOf(ctx, T, true);
        if (lb) return { k: 'lib', lib: lb.lib, member: lb.name + '::' + name };
        return { k: 'quiet' }; // accessors (has), AUTOLOAD
      }
      if (recv && !recv.startsWith('$') && recv !== '<expr>') {
        const G = X.typesQ.get('perl:' + recv);
        if (G) {
          const m = memberOf(ctx, G[0], name);
          if (m) return symT(m[0], 1, m[0].kind === 'constructor' ? 'instantiate' : undefined);
          if (name === 'new') return symT(G[0]);
          const lb = libBaseOf(ctx, G[0], true);
          return lb ? { k: 'lib', lib: lb.lib, member: lb.name + '::' + name } : { k: 'quiet' };
        }
        const u = env.plUse.find((x) => x.pkg === recv && x.lib);
        if (!u && X.plRoots.has(recv.split('::')[0])) return { k: 'quiet' };
        return { k: 'lib', lib: u ? u.lib : plLib(ctx, recv), member: recv + '->' + name };
      }
      return inferByName(ctx, env, node, c);
    }
    if (ch.length) { // Pkg::sub()
      const pkg = ch.join('::');
      if (pkg === 'SUPER' && T) { const m = memberOf(ctx, T, name, true); return m ? symT(m[0]) : { k: 'quiet' }; }
      const s = plSubIn(ctx, pkg, name);
      if (s) return symT(s);
      if (X.typesQ.has('perl:' + pkg) || X.plRoots.has(ch[0])) return { k: 'quiet' };
      if (pkg === 'CORE' || pkg === 'CORE::GLOBAL') return { k: 'quiet' };
      return { k: 'lib', lib: plLib(ctx, pkg), member: pkg + '::' + name };
    }
    // sub(): this package, then subs imported by `use`, then the file
    const pkg = plPkgOf(node, env.path);
    if (pkg !== 'main') { const s = plSubIn(ctx, pkg, name); if (s) return symT(s); }
    const own = X.top.get(env.path).get(name);
    if (own && own.length) return symT(own[0]);
    for (const u of env.plUse) {
      if (u.file) {
        const s = plSubIn(ctx, u.pkg, name) || ((X.top.get(u.file) || new Map()).get(name) || [])[0];
        if (s && (!u.names.length || u.names.includes(name) || u.names.some((n) => n[0] === ':'))) return symT(s);
      }
    }
    for (const u of env.plUse) if (u.lib && u.names.includes(name)) return { k: 'lib', lib: u.lib, member: u.pkg + '::' + name };
    for (const [mod, words] of PERL_LIB_DSL) if (words.has(name)) { const u = env.plUse.find((x) => x.pkg === mod || x.pkg.startsWith(mod + '::')); if (u && u.lib) return { k: 'lib', lib: u.lib, member: name }; }
    if (PERL_BUILTINS.has(name)) return { k: 'quiet' };
    const all = X.funcs.get('perl:' + name) || [];
    const meths = X.methods.get('perl:' + name) || [];
    if (all.length + meths.length === 1) return symT(all[0] || meths[0], 0.5, 'inferred');
    if (c.bare || env.plUse.some((u) => u.lib)) return { k: 'quiet' };
    return null;
  }

  const CALL = { ruby: rbCall, lua: luaCall, r: rCall, julia: jlCall, matlab: mlCall, shell: shCall, perl: plCall };

  // ---------------------------------------------------------------------------------------------------- apply
  function edgeTo(ctx, env, node, n, c, kind, type, conf) {
    conf = conf == null ? 1 : conf;
    if (A.TYPEISH.has(n.kind)) {
      if (kind === 'ref' || type === 'ref') { if (n !== node) ctx.edge(node, n, 'ref', c.line, conf); return; }
      const ctor = ctorOf(ctx, n);
      ctx.edge(node, ctor || n, 'instantiate', c.line, conf);
      if (n.file !== env.path) env.used.add(n.file);
      return;
    }
    if (n === node && kind !== 'call') return;
    if (!type) type = kind === 'ref' ? 'ref' : conf < 0.75 ? 'inferred' : n.kind === 'constructor' && (c.name === 'new' || c.name === n.name) ? 'instantiate' : 'call';
    ctx.edge(node, n, type, c.line, conf);
    if (n.file !== env.path) env.used.add(n.file);
  }
  function apply(ctx, env, node, c, t, kind) {
    if (!t) return false;
    if (t.k === 'quiet') return true;
    if (t.k === 'lib') { ctx.useLib(env.path, node, t.lib, t.member || c.name, c.line); return true; }
    if (t.k === 'multi') { for (const n of t.nodes) edgeTo(ctx, env, node, n, c, kind, t.type, t.conf); return true; }
    if (t.k === 'sym') { edgeTo(ctx, env, node, t.node, c, kind, t.type, t.conf); return true; }
    return false;
  }

  // ---------------------------------------------------------------------------------------------------- resolver
  const R = {
    name: 'script',
    async resolve(ctx, y) {
      const model = ctx.model;
      buildIndex(ctx);
      if (!X.paths.length) return;
      // imports first everywhere (Ruby gems required anywhere name constants everywhere)
      const envs = new Map();
      for (const path of X.paths) {
        const fm = ctx.fms.get(path);
        ctx.handled.add(path);
        const env = { path, fm, F: model.files.get(path), lang: fm.lang, files: new Set(), libs: [], bind: new Map(), used: new Set(), runs: [], plUse: [], jlLibs: new Map(), jlOpen: [], jlUsing: [] };
        IMPORTS[fm.lang](ctx, env);
        envs.set(path, env);
      }
      if (X.jlScope.size) {
        const runtests = [...X.jlGroup.keys()].filter((p) => /(^|\/)runtests\.jl$/.test(p));
        for (const [g, G] of X.jlScope) {
          if (G.using.length || G.open.length || G.libs.size || !/(^|\/)(test|tests|benchmark|bench)\//.test(g)) continue;
          let dir = U.dirname(g), rt = null;
          for (; !rt; dir = U.dirname(dir)) { rt = runtests.find((p) => U.dirname(p) === dir); if (!dir) break; }
          const R0 = rt && X.jlScope.get(X.jlGroup.get(rt));
          if (!R0 || R0 === G) continue;
          G.using.push(...R0.using);
          G.open.push(...R0.open);
          for (const [k, v] of R0.libs) G.libs.set(k, v);
          for (const [k, v] of R0.bind) G.bind.set(k, v);
        }
      }
      await y();
      for (const path of X.paths) {
        const env = envs.get(path);
        const fm = env.fm;
        const call = CALL[fm.lang];
        for (const raw of fm.symbols) {
          const node = ctx.node(raw);
          if (!node) continue;
          for (const c of raw.calls) {
            const t = call(ctx, env, node, raw, c);
            if (apply(ctx, env, node, c, t, 'call')) continue;
            if (c.bare || c.noParen || c.cmd || c.command) continue;
            A.noteUnresolved(node, c);
          }
          for (const r of raw.refs) {
            if (r.kind === 'maybe') { // a function handed over as a value: link only to functions we can see
              const t = fm.lang === 'ruby' ? rbRef(ctx, env, node, raw, r) : call(ctx, env, node, raw, Object.assign({ bare: true, argc: null }, r));
              if (t && t.k === 'sym' && A.FUNCTIONISH.has(t.node.kind) && t.node !== node) edgeTo(ctx, env, node, t.node, r, 'ref', 'ref', Math.min(t.conf || 1, 0.8));
              else if (t && t.k === 'multi') for (const n of t.nodes) if (n !== node) edgeTo(ctx, env, node, n, r, 'ref', 'ref', 0.8);
              continue;
            }
            const t = fm.lang === 'ruby' ? rbRef(ctx, env, node, raw, r) : r.libRef && fm.lang === 'r' ? rCall(ctx, env, node, raw, r) : null;
            if (t && t.k === 'lib') ctx.useLib(path, node, t.lib, t.member || r.name, r.line);
            else if (t && t.k === 'sym') edgeTo(ctx, env, node, t.node, r, 'ref', t.type || 'ref', t.conf);
          }
          // inheritance / mixins
          if (A.TYPEISH.has(node.kind) && ((raw.bases && raw.bases.length) || (raw.mixins && raw.mixins.length))) {
            for (const b of (raw.bases || []).concat(raw.mixins || [])) {
              const t = BASE[fm.lang] ? BASE[fm.lang](ctx, node, b) : null;
              if (!t) continue;
              if (t.k === 'sym' && A.TYPEISH.has(t.node.kind) && t.node.qname !== node.qname) ctx.edge(node, t.node, 'inherit', node.line, 1);
              else if (t.k === 'lib') ctx.useLib(path, node, t.lib, b, node.line);
            }
          }
        }
        // scripts that run other scripts: the caller -> the script's top level
        for (const r of env.runs) {
          const from = ctx.containing(path, r.line);
          const tf = model.files.get(r.target);
          const top = tf && tf.symbols.map((id) => model.symbols.get(id)).find((s) => s && s.kind === 'toplevel');
          if (from && top) ctx.edge(from, top, 'call', r.line, 1);
        }
        await y();
      }

      // ---- methods that override a repo base method / are called by a library (framework hooks)
      for (const path of X.paths) {
        const lang = ctx.fms.get(path).lang;
        if (lang === 'shell') continue;
        for (const id of model.files.get(path).symbols) {
          const m = X.sym(id);
          if (!m || !A.FUNCTIONISH.has(m.kind) || m.kind === 'toplevel' || m.kind === 'test') continue;
          const T = m.parent ? X.sym(m.parent) : null;
          if (T && A.TYPEISH.has(T.kind)) {
            const bases = basesOf(ctx, T);
            let done = false;
            for (const B of bases) {
              const bm = memberOf(ctx, B, m.name);
              if (bm && bm[0] !== m && A.FUNCTIONISH.has(bm[0].kind)) { ctx.edge(bm[0], m, 'override', m.line, 1); done = true; break; }
            }
            if (!done) {
              const lb = libBaseOf(ctx, T);
              if (lb && m.kind !== 'constructor') m.libDispatch = lb.name;
              else if (lang === 'ruby' && RB_HOOKS.has(m.name)) m.libDispatch = 'Ruby';
              else if (lang === 'perl' && /^(DESTROY|AUTOLOAD|import|unimport|BUILD|BUILDARGS|DEMOLISH|CLONE)$/.test(m.name)) m.libDispatch = 'Perl';
            }
          }
          if (lang === 'julia' && m.raw && m.raw.extends) { // Base.show(io, x::T) = ... : Base calls it
            const mods = X.jlMods.get(m.raw.extends.split('.').pop());
            const gf = mods && X.jlGroupFuncs.get(X.jlGroup.get(mods[0]));
            const base = gf && (gf.get(m.name) || []).find((s) => s !== m);
            if (base) ctx.edge(base, m, 'override', m.line, 1);
            else m.libDispatch = m.raw.extends;
          }
          if (lang === 'r' && !T) { // S3 methods: print.myclass / summary.foo dispatched by UseMethod
            const dot = m.name.indexOf('.', 1);
            if (dot > 0) {
              for (let k = dot; k > 0; k = m.name.indexOf('.', k + 1)) {
                const gen = m.name.slice(0, k);
                const g = (X.funcs.get('r:' + gen) || []).find((s) => s.raw && s.raw.calls.some((c) => c.name === 'UseMethod'));
                if (g) { ctx.edge(g, m, 'override', m.line, 1); break; }
                if (R_S3_GENERICS.has(gen)) { m.libDispatch = gen; break; }
              }
            }
          }
          if (lang === 'r' && T && m.kind === 'method') { // S4: setMethod("area", "Circle") -> the generic
            const gen = (X.funcs.get('r:' + m.name) || [])[0];
            if (gen && gen !== m) ctx.edge(gen, m, 'override', m.line, 1);
            else if (!gen && R_S3_GENERICS.has(m.name)) m.libDispatch = m.name;
          }
        }
        await y();
      }
      for (const [id, L] of [...model.libs]) {
        if (!LANGS.has(L.eco) || L.uses) continue;
        model.libs.delete(id);
        const p = L.parent && model.libs.get(L.parent);
        if (p) p.children = p.children.filter((x) => x !== id);
      }
      // shell functions in files nobody sources are private to their script
      for (const path of X.paths) {
        if (ctx.fms.get(path).lang !== 'shell' || X.shSourced.has(path)) continue;
        for (const id of model.files.get(path).symbols) { const s = X.sym(id); if (s && s.kind === 'function') s.exported = false; }
      }
      X = null;
    },
  };
  A.addLangResolver(R);
})(typeof window !== 'undefined' ? window : globalThis);
