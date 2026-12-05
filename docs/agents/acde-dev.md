# acdev dev (`src/dev.ts`, `src/session/ipc.ts`, `src/session/sessions.ts`)

> 路径相对 CLI 包根 `npm/`。

- 一个工程、没有 `--desktop`: 桌面工程起 `acdev-win serve --desktop <id>`, 应用起 `acdev-win serve --app <id>` (`--app` 挑). 几个工程或给了 `--desktop`: 都构建进
  各自的产物目录 (不许 `--out` / `--app`), 起 `acdev-win serve --desktop <D>`: `--desktop` 的值, 否则其中唯一的桌面工程, 否则 `dopame`: acdev 安装时不带 Dopame 桌面包 (release-distribution.md), 要先装进本机的包目录 (在 dopame 仓里 `acdev install`, 装到 `~/.local/share/acde/packages`), 没装就起不来.
- 产物目录在工程外 (`devOut`, `src/paths.ts`): 缓存目录 (Linux `$XDG_CACHE_HOME` 或 `~/.cache`, macOS `~/Library/Caches`, Windows `%LOCALAPPDATA%`) 下的 `acdev/dev/<工程目录名>-<路径的 SHA-256 前 12 位>`, `--out` 给了才用它. 放在工程外是为了和装好的应用一样: 后端按自己文件的位置往上找包, 产物在工程里时会找到工程的 `node_modules`, 没打进 `server.js` 的包 (原生扩展) 开发时能用、装好后坏掉. `acdev test` 构建进同一处下的 `test` (`E2e.build`).
  `--desktop` 的值像路径 (含 `/`、`.` / `..`) 或当前目录下有同名工程时当作又一个工程 (要恰好一个桌面). 两个工程有同一 id 报错.
- 二进制: 构建之前 `Cli.binary('acdev-win')` 找到并查好 acdev-win (`--acdev-win`, 否则平台包; 版本行、协议、目标平台, 见 `acde-binaries.md`), 不合格就不构建、不起, 退出 1.
  `DevSession` 拿到的是查好的 `Checked`, 自己不再跑 `--version`.
- 契约级别: 工程的 `apiLevel` 要在那一行的 `min level`..`contract level` 之间, 否则报 `<名字>: needs level N, runtime is level M` (范围时 `supports levels L–M`) 加上二进制路径并退出 1,
  不起 acdev-win; 所有工程都没写 `apiLevel` (旧的手写包) 时不判. 重新构建后级别变得不符算构建失败, 不发 `reload`.
- acdev runtime 的 stderr: 默认经管道逐行转出, 只丢运行时自己的 info 及以下日志, 开发者的代码打的和关于应用的事都留下 (`DevSession.keeps`).
  运行时的日志行是 `<毫秒>.<3 位> <级别 E|W|I|D|T> <线程> <目标>: <消息>` (libacde `src/log`). 留下: 不是这种格式的行 (panic、多行消息
  的后续行)、任何目标的 `W` / `E`、目标 `js` 的任何级别 (页面的 `console.*`, 消息里没有页面名)、目标 `acde::host::child` / `acde::host::backends`
  里消息以 `[` 开头的 `I` 行 (后端和桌面服务进程的输出 `[<app>#backend] …` / `[<服务>] …`; 走 `spawnBackend` 的是 `acde::host::backends`,
  走 `spawn` 的是 `acde::host::child`; 不带 `[` 的是运行时自己的, 如 `removed …, left by a runtime that is gone`)、目标 `acde_host` 的 `I` 行
  (宿主讲应用发生了什么: 后端 `started (pid …, port …)` / `stopped`、重载后的 `acdev dev: state restored`、页面的 `alert:`、`waits for the user
  to allow "camera"` 这类待答的批准、`color scheme: …`), 但不含每次都有的生命周期行 (`DevSession.LIFECYCLE`: `startup: …`、`broker started (…)`、
  `ended (…), exit N` / `session <kind>, exit N`). 其余目标的 `I` (GPU、监听地址、`acdev dev: reload <id>`, acdev dev 自己打 `rebuilt …, reloading`)
  和各目标的 `D` / `T` 都丢. 宿主的行不带统一标记, 所以是按 libacde `js/` 里 `Log.write(Level.Info, 'acde_host', …)` 写的行逐条定的;
  那边加了每次启动都打的行, 要加进 `LIFECYCLE`. `--verbose` 时 stderr 直接继承, 什么都不丢 (带 `--inspect-backend` 时仍经管道, 全部照转, 只为认出调试地址). driver (`Acde.launch`, MCP 的 `start`、`acdev test`)
  总带 `--verbose`, 日志照旧完整.
- 参数 (`src/session/serve.ts`): `acdev-win serve --control-fd 3 --app|--desktop|--lock <id> --package-dir <每个构建结果> --dev <端点> --places <目录>
  --backend-runtime bun|node`, `--headless` 时加 `--headless`, `--inspect-backend` 时加 `--inspect-backend N`. 环境里去掉所有 `ACDE_*` / `ACDEV_*`.
- 运行时设置 (`src/session/settings.ts` 的 `Settings.RUNTIME`): `acde dev` 自己的参数, 名字和 `serve` 的一样 (`--package-dir` 可多次、`--size`、`--storage` /
  `--memory-storage`、`--color-scheme`、`--fake-capture`、`--hud` …, 对照见 `serve.md` 的表), 照表的顺序原样接在构建结果的 `--package-dir` 后面交给 `serve`.
  `Settings.argv` 先在 JS 这边验值 (`serve` 会拒的一律在构建前拒, 一行 `acde: dev: --scale 9: a scale from 0.5 to 4 (acde dev --help)`, 退出 1), 目录按当前目录
  换成绝对路径 (`acde test` 的子进程在工程目录里跑, 相对路径不能留给它). `--gpu-allow-cpu` 不在表里: 只有 acdes 会话的设备读它, acdev-win 的宿主窗口
  只有软件适配器时自己就用. 这张表也是帮助 (`help.ts` 的 `RUNTIME`) 和命令行声明 (`Cli.SPECS.dev`) 的来源.
  `acde mcp` 收同一张表, 验过的参数经 `McpOptions.settings` 交给 `start` 的 `Acde.launch({ args })`. `acde test` 收 `Settings.TEST` (去掉每个测试自己定的
  `--size`、`--color-scheme`、`--storage`、`--memory-storage`), 验过后放进测试设置的 `dev` (经 preload 交给测试进程), `E2eRun` 起会话时接在 `E2eRun.ARGS`
  后面; 和 `--vm` 同给报错 (`--vm` 不起 acde dev).
- 不读环境: 以前 acdev dev 读来换成参数的 `ACDE_*` 现在一个都不读; 还设着时 `src/env/retired.ts` (`RetiredEnv`) 按命令 (`dev`、`test`、`mcp`; `test` 不提它自己定的四个) 打一行 warning 指明对应参数
  (`acde: warning: ACDE_SIZE is set, but acde no longer reads it: pass --size WxH (acde dev --help)`), 照常往下跑. 拒绝而不忽略会让留着旧变量的脚本
  和 CI 起不来, 所以只提示.
- 就绪: `stdio` 第 4 项是管道 (fd 3), 读到 `acdev-win` 写的那一行 JSON (`Serve.ready`) 才连 `dev` 端点; `ready: false` 时把 `error` 打出来,
  没写就退出时照旧按退出码处理. 10 s 还没那一行时提示一次. 以前是每 50 ms 试连端点.
- 锁屏页预览 (`--lock`): 对一个桌面工程起 `<运行时> lock <桌面 id>`, 单应用启动器单独打开清单 `lock` 写的页面, 页面拿到的 `acde:lock` 是
  启动器的假实现 (`js/launcher/src/app/lock.ts`): 固定用户、头像 null; `right-password` 解锁, `wrong-password` 回 auth (403), `busy-password` 回 busy (409),
  `throttled-password` 回 throttled (429, `retryAfter` 3), 别的密码回 auth. 约定与 dopame `docs/agents/verify.md` 的锁屏页无头检查一致.
- 共享位置: `DevSession.places` 给 `$XDG_DATA_HOME/acdev/places` (没设时 `~/.local/share/acdev/places`), 下有 desktop、documents、downloads、music、pictures、videos, 每个用户一份、各会话共用、会话之间留着 (同网页存储: 应用写的文稿重启后还在). 带 `--memory-storage` (`acdev test` 的每个测试、给 Agent 的会话) 时照旧在系统临时目录建 `acdev-places-*`, 会话结束时删掉. 启动时打印用的是哪个目录. 经 `XDG_<名>_DIR` 交给运行时 (运行时找公共位置先看这些变量, Windows 也一样), 另传 `--places <目录>` 让启动器按清单 `fs.roots` 授予这些位置; 应用碰不到本机真实的文档、下载等. 应用私有目录仍是运行时的 `$XDG_DATA_HOME/acde/files/<应用 id>`.
- 没有显示 (`Runtime.noDisplay`: Linux 上 `WAYLAND_DISPLAY` 和 `DISPLAY` 都没有): 不带 `--headless` 的 `acdev dev` 和 `acdev test --headed`
  在构建前就报 `no display here (no WAYLAND_DISPLAY or DISPLAY): run acdev dev --headless` (test 说去掉 `--headed`) 并退出 1; 否则 acdev runtime 只报
  `acde_shell registry … Connection reset by peer` 和 libseat 的错. 不带 `--headless` 的 acdev runtime 非零退出 (不是信号, 码 < 128) 时
  再补一行 `DevSession.WINDOW_HINT`. 测试的 `env()` 在没有显示的机器上补 `WAYLAND_DISPLAY=acde-test`, 假运行时 照常起.
- 监听每个工程 (`TreeWatch.start`, `src/watch.ts`): macOS、Windows 用 `fs.watch(工程, {recursive: true})`, 事件先过 `Settled` (`src/watch.ts`): 文件的 inode、大小、mtime、ctime 和上次看到的一样就不算改动, 第一次看到的文件只要 mtime 和 ctime 都早于监听开始也不算 (macOS 上构建复制 `public/` 用的是 APFS 克隆 (`copyFileSync` / `cpSync`), FSEvents 会给**源文件**报一次 rename, 不这样过滤的话复制一次就重建一次, 停不下来: 带原生二进制的 `public/bin/…` 每 200 ms 重载一次); 改名、删除、原子保存和就地写都会改 ctime 或 mtime, 照常报出. Linux 不经过它 (inotify 不给克隆的源报事件, 而且新目录里已有的文件要当作改动报); Linux 上递归监听挂在文件的 inode 上, 原子保存 (写临时文件再改名盖过去, vim、JetBrains、`sed -i`、`git checkout`、多数编码 agent 都这样) 之后新文件不再被监听, 所以改为每个目录一个 非递归 `fs.watch` (目录的监听按名字报子项, 不受换 inode 影响): 起步时遍历, 跳过名字在 `SKIPPED` 里的目录和 `--out`; 事件里出现的目录换了 inode 或新建时重新遍历挂上, 并把里面已有的文件当作改动报出; 删掉的目录摘掉. 再往下的过滤一样: 跳过路径里任何一段在 `SKIPPED` (`src/paths.ts`, 含 `__screenshots__` / `__snapshots__`) 的、e2e 测试文件、只是目录的事件、`--out` 目录和嵌在里面的别的工程 (acdev test 写基线时不能把应用重载掉); 150 ms 合并, 一次构建一个, 只重建改了的那个 (重读配置),
  给它的每个应用发 `reload {app}`, 它是在跑的桌面时再发 `reload`. 构建失败只打一行.
- **热重载** (`src/build/changes.ts`, 运行时一侧见 libacde 的 `docs/agents/dev/dev-ipc.md`「热重载」): 每次构建后给运行时加载的文件拍快照
  (`Changes.snapshot`: 相对路径 → SHA-256, HTML 先去掉 `<script>` / `<style>` / `<link rel=stylesheet>` 再算, 不看 `node_modules`、`.git`、`.acde`),
  和上一次比 (`Changes.reload`): 变了的全是 `.css` / `.js` / `.mjs` / `.map` 且不在后端目录或服务模块里 (`Served.fixed`) 时发
  `reload {app, hot: true}` (桌面 `reload {hot: true}`), 运行时能换的原地换、换不了自己整页重载; 别的变化照旧 `reload`.
  后端目录和服务模块都没变 (`Changes.touches` 为假) 时应用的 `reload` 另带 `backend: false`, 宿主窗口 (`crates/hostwin/src/dev.rs`) 把它变成
  `devreload` 事件的 `data.backend = "same"`, 启动器整页重载时不重启还在跑的后端 (libacde `js/launcher/src/main.ts` `#devReload`); 原地换失败后页面自己要的
  重载 (`page.devreload`) 也不重启后端, 因为发 `hot` 时后端没变. 后端的构建要稳定: 包装入口 `acde-server.mjs` 是打包器里的虚拟模块
  (`Bundler.ENTRY`, bun 的 `acde-server` 命名空间、Vite 的 `\0acde-server.mjs`), 不落到随机的临时目录, 否则产物里的路径注释每次都变, 每次保存都成了后端变更.
  Vite 工程的 dev 构建开 source map 并且不压缩 (`Frameworks.#vite`; 压缩时调用栈里的函数名是 `ne` 这类), `sourcemapPathTransform` 把来源写成工程根下的路径 (`/src/App.tsx`, `Frameworks.sourceUrl`;
  工程外的文件写 `file:` URL): Vite 默认按临时输出目录算相对路径, 搬进 `.acde` 后就对不上了.
  工程拍整个产物目录; 手写的包 (`package.json` 的 `acdev`, 产物由仓库自己的脚本构建, 如 Dopame 的 `dist/`) 拍清单点名的目录
  (`Changes.served`: 桌面入口、`assets`、后端、服务所在的顶层目录, 加 `package.json`; 有落在包根上的就拍整个包), 这些目录即使叫 `dist` /
  `build` 也照样监听. 手写的包快照没变 (改的是 `src/` 这类源码) 时不重载, 等它自己的构建写出产物再比; 工程快照没变时照旧整页重载.
- **有窗口的会话不轻易退出** (`DevSession.#resilient`: 不带 `--headless`、不是测试会话): acdev runtime 以非 0 退出 (崩溃、被外面杀掉), 又不是
  acdev dev 自己转发信号让它停的, 就打 `acdev: acdev runtime exited (<码>); starting it again …`, 等 `REVIVE_MS` (1 s) 后删掉旧 socket 重新起它 (这 1 s 里收到 SIGINT / SIGTERM / SIGHUP 就不再起, 以旧的退出码结束), 连上后照常
  `hello`、写会话文件; 已有的构建和监听沿用. 60 s 内第 4 次退出就放弃, 照旧以它的退出码结束 (`#revives`). 第一次起就没连上 (GPU、宿主文件、动态库) 不重起,
  照旧报 `exited (<码>) before it was ready`. 第一次构建失败时打 `acdev: build failed: …` 和 `acdev: waiting for a change to build again`, 监听工程, 有改动再构建,
  成功后照常起运行时 (`#firstBuild`). 无头会话和测试会话照旧: 运行时退出 acdev dev 跟着退出, 第一次构建失败直接退出, 给脚本、agent 和 `acdev test` 看到失败.
- **之后的构建失败** (`#rebuild` 的 catch, 有窗口和无头都一样): 终端打 `acdev: build failed: …` (原样带颜色), 窗口留着上一次好的构建, 并经 dev IPC
  告诉运行时 `{"type":"build","app"?,"ok":false,"error"}`: 对这个工程上一次好的构建里的每个应用一条, 显示的桌面在这个工程里时再加一条不带 app 的
  (`DevSession.buildTargets`); `error` 是去掉终端控制序列的整段错误 (`DevSession.buildError`, `stripVTControlCharacters`). 失败记在 `Unit.broken`
  (目标和文字), 运行时重起后 `hello` 之后重发. 下一次构建成功时先对同样的目标发 `{"type":"build","app"?,"ok":true}` 再比较产物、决定重载: 手写的包修好后的产物常和
  上次好的一样 (`reload === 'none'`), 那时不重载, 但横幅和状态也要清掉. 失败的构建不碰产物目录 (见 `cli-overview.md` 的 `<out>.next`), 所以「窗口留着
  上一次好的构建」对之后新开的窗口和重载也成立. 运行时一侧 (横幅、console 里的 `build` 条目) 见 `hostwin.md`「构建失败的横幅」
  和 libacde `docs/agents/dev/dev-ipc.md`. 宿主窗口的桌面会话里 `acdev console` 不带 `--web` 只读桌面的日志 (`PageLogs.read` 只在客户机里合并各页面),
  应用的 build 条目要 `--web <应用>` 看.
- **后端的调试器** (`--inspect-backend[=PORT]`, `DevSession.inspectPort`): 运行时给后端的环境从零建 (libacde `docs/agents/web/backend.md`), 开发者终端里的
  `BUN_INSPECT` / `NODE_OPTIONS` 到不了后端, 所以由 acdev dev 显式要: 给运行时设 `ACDE_INSPECT_BACKEND=<端口>` (不带端口是 0, 系统挑空闲端口), 没给这个选项时
  删掉继承来的同名变量, 打开它的只有这个选项; 运行时的启动器在后端的 bun / node 后面加 `--inspect=127.0.0.1:<端口>` (两边同一个写法).
  - 端口: 给定端口只能用在单应用会话 (`target.kind === 'app'`, 一个窗口一个实例, 只有一个后端); 有桌面的会话里应用各有后端, 装着的应用也会被打开,
    acdev 数不清有几个, 所以 `DevSession.inspectRefusal` 在起运行时之前拒绝, 退出 1, 叫人去掉端口. 端口被占时 bun / node 照样起后端, 只是没有调试器, 自己打一行原因.
  - 地址: 后端自己宣布 (Bun 是 `Listening:` 下的 `ws://…` 和 `Inspect in browser:` 下的 `https://debug.bun.sh/#…`, Node 是 `Debugger listening on ws://…`),
    运行时照常把这些行带 `[<app>#backend]` 前缀转出; `DevSession.quiet` 里的 `Debuggers` 认出它们, 另打一行 `acdev: <app> backend: debugger at …`
    (Bun 给 debug.bun.sh 链接并注明 WebKit inspector 协议和 ws 地址, Node 给 ws 地址并注明 Chrome DevTools 协议). 后端每次重起都重新宣布, 所以每次都打.
  - 不变量的例外: 后端平时没有 TCP 监听; 这个调试端口是唯一的例外, 只在 `127.0.0.1`, 只在带这个选项的 acdev dev 会话里 (运行时只在开发模式下认这个变量).
- **同时开有窗口和无头的两个会话**: dev socket (`<会话目录>/<pid>.sock`)、会话文件、后端的 socket 目录 (运行时按自己的 pid 分) 和 DevTools 端口
  (`127.0.0.1` 上系统挑的) 各自独立; 截图、调试工具、热重载在无头会话里走同一条 dev IPC, 和有窗口的一样. 同一个工程目录第二个 `acdev dev` 要
  `--force` (一个工程一个会话, 见下). 两个运行时共用的是用户目录下的状态: 网页存储 `$XDG_DATA_HOME/acde/storage` (`--storage` 改根目录)、
  窗口位置 `$XDG_STATE_HOME/acde/windows.json`、文件夹授权 `$XDG_STATE_HOME/acde/grants/`、批准决定 `$XDG_CONFIG_HOME/acde/permissions.json`
  (不看 `--storage`), 会互相改写. 给 agent 的那个会话照 `acdev test` 的做法 (`E2eRun.ARGS`) 带 `--memory-storage` (前三样只在内存),
  要连批准决定也分开再设自己的 `XDG_CONFIG_HOME`. 推荐用户的有窗口会话跑主检出, agent 的无头会话跑各自的工作树: 目录不同就不用 `--force`,
  监听互不触发, 半成品也不会出现在用户屏幕上.
- acdev runtime 退出 acdev 跟着退出 (退出码跟它; 有窗口的会话崩溃时重起, 见上), acdev 的连接断了 acdev runtime 也退出. SIGTERM / SIGHUP 转给 acdev runtime. SIGINT 和 SIGTERM 一样:
  unix 上给 acdev runtime 发 SIGTERM (只发给 acdev dev 进程的 SIGINT, 如 pm2、编辑器任务面板、agent 发的, 也要让 acdev dev 退出),
  第二次中断发 SIGKILL; Windows 上 Ctrl+C 同时到 acdev runtime, 先等它自己退 `DevSession.INTERRUPT_MS` (2 s), 再按强制结束, 第二次立刻结束.
  unix 上 `DevSession.SAME_INTERRUPT_MS` (500 ms) 内的几个 SIGINT 算同一次中断 (从上一次算数的那个起算): 经 launcher 跑时 (`bun run acde`、
  `bin/acde-cli.js`、`Cli.follow` 换运行时) launcher 把 SIGINT 转给子进程, 而终端的 Ctrl+C 发给整个前台进程组, 子进程自己也收到一份, 再加上
  转来的 (`Cli.follow` 时最多三份), 几毫秒内到齐; 人有意按第二次总在这之后. 只能靠时间分: Node 和 Bun 的信号处理拿不到发送者 (没有 siginfo),
  launcher 也分不出 Ctrl+C 和只发给它的 `kill -INT`; 让子进程另成进程组 (只收 launcher 转的) 会把它变成后台作业, 读终端时被 SIGTTIN 停住,
  交互的提示就坏了; 改转别的信号又改了其他命令收到的东西和退出码. Windows 上 launcher 不转 (没有发给单个进程的 SIGINT), 不合并.
- 一个工程一个会话: 另一个活着的 acdev dev 跑着本次的某个工程 (含 `--desktop <目录>` 那个) 时报
  `acdev dev <pid> already runs <目录>; stop it first (acdev stop --session <pid>), or pass --force to start another` 退出 1, `--force` 照样起
  (不认领、不查). 判断在 `run()` 开头、构建之前 (`DevSession.#claim`): 先认领, 再看会话文件.
  - **认领** (`Claims`, `src/session/sessions.ts`): 让同时起的两个会话互相看见.
    每个工程 (真实路径, Windows 小写) 在会话目录里有一个认领文件 `<sha256 前 16 位>.claim` `{pid, dir, beacon}`: 先写
    `<名>.claim.<pid>.tmp` 再 `link` 过去 (已存在就 `EEXIST`, 原子的排他创建, 内容一出现就是完整的), 几个工程按文件名排序逐个认领 (同时起的两个
    不会各占一半), 有一个被占就放掉已认领的并报占着它的 pid 和目录. 退出时 (`run()` 的 `finally`, 包住构建) 只删内容还是自己那份的.
  - **谁还活着**: 认领者先在 `beacon` 上听 (`Claims.beacon`: unix 上 `<会话目录>/<pid>.<开始时间 36 进制>.sock`, Windows 上
    `\\.\pipe\acde-dev-<pid>.<开始时间>`; `unref`, 来连接就关掉). 判断占着的人: pid 死了, 或连 beacon `ECONNREFUSED` / `ENOENT`
    (`Sessions.answers`) 都算死; 名字里有 pid 和开始时间, pid 被复用也连不上; 只要内核接受连接就算活, 不用对方的事件循环回答, 所以正在同步构建、
    事件循环卡住的认领者也算活. 连上、超时、别的错都算活 (拿不准不抢).
  - **抢死了的认领**: 不直接删 (两个进程都判它死了时, 后删的会删掉先到者刚建的新认领), 而是 `rename` 到 `<名>.claim.<pid>.aside`
    (只有一个进程挪得走这一份), 再看挪走的是不是自己判过的那份内容: 是就删掉再去 `link`; 不是 (别人已经抢过、建了新的) 就 `link` 回原处. 剩下的
    竞争只在三个进程同时抢同一个死认领、且第三个恰好在挪走与放回之间建了认领时: 被挪走的那个认领者以为自己还占着, 一个工程跑两个; 不阻塞, 接受.
    抢 `Claims.TRIES` (20) 次都没定下来报错 (`… keeps changing; run it again, or pass --force`).
  - **再看会话文件**: 认领之后照旧找跑着这些工程的活会话 (`Sessions.running`, `sameDir` 在 Windows 不分大小写, 返回所有这样的会话), 有就放掉认领并报它:
    `--force` 起的和旧版 acdev 起的会话不认领, 只能这样看到. 报之前先确认它真活着 (`Sessions.live`): `Sessions.list` 只看 pid (`kill(pid, 0)`), pid
    被别的进程复用时会话文件留着; 所以连一下各自的 `endpoint` (`Sessions.answers`, 最多 `PROBE_MS` 1 s; 只连上就断开, 不发东西), `ECONNREFUSED` /
    `ENOENT` 算死, 用 `removeIfCurrent` 删掉它的会话文件, 连上、超时或别的错算活 (拿不准不删). 会话文件是连上 acdev runtime 之后才写的, 活着的会话总连得上.
  - `acdev test` 的会话 (`Acde.launch({force: true})`) 用自己的输出目录, 带 `--force`, 不认领 (`--workers` 时同一工程同时有几个); 它们还是**测试会话**:
    `E2eRun.ARGS` 带 `--test-session` (帮助和 skill 里不列, 只给 `acde test` 用), `cli.ts` 见到它给 `DevOptions.test`, 会话文件写 `test: true`;
    测试会话不带 `--force` 时也不认领, 但照样查会话文件. 一个工程一个会话的判断 (`Sessions.running`)、按目录挑会话 (`Sessions.pick` 没给 pid
    的各支, 含"只有一个"和报错里的计数与列表) 和 MCP 的 `start` 都跳过测试会话 (它跑着时不挡 `acdev dev`, `acdev eval` 等也不会挑中这个转瞬即逝的
    会话); 只有 `--session <pid>` (MCP 的 `sessions {use}`) 到得了它. 只剩测试会话时报 `no acdev dev is running, only sessions of acdev test, which
    are reached only with --session <pid>` 并列出; `Sessions.what` 在它后面标 `acdev test`.
  - MCP 的 `start` 先看有没有活着的 (同样经 `Sessions.live` 确认) 会话**正好**跑着它要的 (`Sessions.wanted` 按 `acdev dev` 的规则把参数归一:
    `dirs` 默认工作目录、取真实路径, `--desktop` 是工程目录时取真实路径并算进 `dirs`, 否则是 id; 是不是工程目录由
    `Sessions.desktopProject` / `Sessions.pathy` 判, `DevSession.#desktopOf` 用的是同一条规则; `Sessions.runs` 比: `dirs` 作为集合相同、
    会话文件的 `options` (`acdev dev` 写的 `{desktop, app}`, 即它收到的 `--desktop` 归一后的值和 `--app`, 没给是 `null`) 相同、`headless` 相同;
    没有 `options` 的旧会话文件算不同): 有就先 `Acde.attach({session: pid})` 连上, 成功后才换掉原来接的、钉住它, 回 `attached to acdev dev <pid>,
    which already runs <目录>; it was started elsewhere, so logs and stop do not reach it (start {force: true} starts another)` 加 webs 表
    (agent 常忘了后台开着的会话, 不让它卡在报错上). 只是工程有重叠 (另一组工程、别的桌面或应用、有无 headless 不同) 时不接、不起, 报
    `acdev dev <pid> already runs <目录> (<Sessions.what>), which is not what start asked for; to use it, sessions {use: <pid>}; to start another
    beside it, start {force: true}; or stop it first (acdev stop --session <pid>)` (起了也只会被 acdev dev 拒绝); `force: true` 才另起 (带 `--force`).
    只有认领、还没写会话文件的 acdev dev (正在构建) 看不到, 这时起的 acdev dev 被拒绝, 报的是 `LaunchError` 里它的那行.
- 会话目录 (`Sessions.dir`): `$XDG_RUNTIME_DIR/acde-dev`, 否则 `$TMPDIR/acde-dev-<uid>`; `prepare` 建成 0700 后 `lstat`, 是链接、不是目录、
  不是自己的就报错 (防 `/tmp` 里别人先放的链接). 会话文件 `<pid>.json` `{pid, endpoint, dirs, apps, desktop, headless, test?, options: {desktop, app}, started}`: 起来后写、重建后重写、
  退出时删, 临时文件再 rename, 0600; 列的时候只认自己的普通文件, 删掉 pid (取自文件名) 死了的; 读不出来的文件 (正被改写) 再读一次, pid 还活着就跳过不删, 列表中途消失的文件也跳过;
  见到活着的写入者留下的 `<pid>.json.<写入者>.tmp` 也补上 `<pid>.json`. 已有的会话文件原地改写 (`Sessions.#rewrite`: `r+` 打开, 从头写,
  比原来短时用空格补齐, 不截断; JSON.parse 不在乎尾部空白), 只有第一次写才经临时文件 rename. 原因: btrfs 打开目录时记下当时最大的
  目录项序号, rename 覆盖给文件名一个新序号, 打开目录之后才改写的会话文件这次 readdir 就看不到 (实测单遍约 1.5% 漏掉, 读三遍取并集仍会漏;
  tmpfs 不漏), 所以改写不能换目录项. 读不出来的文件最多读 `Sessions.READS` (3) 次, 每次隔 2 ms
  (重载时改写会话文件, 旧版把读到一半的文件当坏文件删掉、或在两种错误里同时报“没有”和“好几个”). Windows 上 rename 碰上正在读的文件可能 EPERM / EBUSY,
  写会话文件时重试 (最多 20 次, 每次 5 ms). 工具和 driver 用 `Sessions.find` 挑会话: 挑不到时, 只在有会话文件正被改写 (`Sessions.scan` 的 `busy`: 有活着的写入者留下的临时文件, 或 pid 活着的会话文件读不出来) 时
  1 s 内每 50 ms 重列重挑, 到时才报最后一次的错; 根本没有会话文件时立即报错 (不白等 1 s);
  不在任何会话的目录里又有几个会话时报 `none of the N acdev dev sessions runs <目录>; pick one with --session <pid>`. acdev dev 被外部结束 (Windows 的 `taskkill /F`、
  任务管理器, 别处的 SIGKILL) 时来不及删, acdev runtime 因连接断开跟着退出, 文件留到下一个工具或下一个 acdev dev 列会话时删; pid 已被复用时连不上,
  报 `is gone` 并删. 列会话时也删 pid 死了的 `<pid>.sock`、beacon `<pid>.<id>.sock`、写一半的 `<pid>.json.<写者 pid>.tmp` 和
  `<名>.claim.<pid>.tmp` / `.aside`, 以及认领者 pid 死了 (或内容读不懂) 的认领 (`Claims.sweep`, 同样挪开再删); pid 活着但 beacon 连不上的
  认领留给下一个认领这个工程的 acdev dev 去抢 (`list` 是同步的, 不连).
- dev IPC: **acdev runtime 听, acdev 不转发.** 地址 `DevClient.endpoint()`: unix 上 `<会话目录>/<pid>.sock` (acdev 先 `prepare` 目录、删掉旧 socket;
  acdev runtime 设 0600: 它能在页面里求值), Windows 上 `\\.\pipe\acde-dev-<pid>`. acdev dev 起了 acdev runtime 后每 50 ms 重试连接 (`DevClient.reach`; 10 s 还连不上
  就提示 acdev runtime 太旧), 连上发 `{type: 'hello', role: 'dev'}` 再写会话文件, `reload` 走这条连接. 一行一个 JSON; 工具和 driver 各自直连 acdev runtime 发
  `{type: 'request', id, op, ...}`, 唯一的超时在 `DevClient` (30 s). `DevClient.close()` 立即让在途的请求失败
  (清掉它们的 30 s 定时器), `end()` 后销毁连接 (最多等 1 s) 并 `unref`: Windows 的命名管道没有半关闭, 只 `end()` 时 acdev runtime 收不到 EOF,
  连接和在途请求的定时器会让进程一直不退. 请求失败 (`RequestError`、超时、连接断开) 的错误带发请求那一处的调用栈 (`request` 时记下的; JS 引擎的栈连着 `await` 的调用方),
  不是收到回答的 socket 回调, 所以测试失败指向测试里那一行 (`E2eRun.ownFrames` 再去掉 acdev 自己的帧). op 见 libacde-next 的 `docs/agents/dev/dev-ipc.md`.
