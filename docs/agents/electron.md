# Electron 应用 (`src/electron/`)

> 路径相对 CLI 包根 `npm/`。

不改代码把 Electron 工程跑成 acde 应用. 对外的用法在 skill `skills/acdev/references/guide/frameworks.md`「Electron apps」.

## 分工

- **构建** (`src/electron/framework.ts` `ElectronApp`, 在 `src/build/frameworks.ts` 的框架表里排第一): 依赖里有 `electron` / `electron-nightly` 就是它. 有 `electron-vite` 跑
  `electron-vite build`; 否则有 `build` 脚本就跑它, 但只跑到打包器之前 (`ElectronApp.beforePackaging`: 按 `&&` 拆开, 从第一个 electron-builder / forge / packager 那步起不跑,
  剩下的交给 shell, PATH 前面加上各级 `node_modules/.bin`; 没有打包器就照常 `run build`). 跑完 `main` 指的文件还不在就报错;
  装依赖时设 `ELECTRON_SKIP_BINARY_DOWNLOAD=1` (`Frameworks.install`), 不下 Electron 本体.
- **包的布局**: `web/` 是工程本身 (去掉 `node_modules`、`.git`、点开头的目录 (`main` 所在的那个除外: Electron Forge 构建进 `.webpack` / `.vite`)、打包器输出: electron-builder 的 `directories.output` (缺省 `dist`) 里有
  `builder-effective-config.yaml` 或安装包时、`release`、`out/make`), 加生产依赖 (`dependencies` + `optionalDependencies` 的闭包, 按 Node 的查找从工程目录往上找,
  符号链接解开, 同名不同版本的放进依赖它的包的 `node_modules`), 加 `web/node_modules/electron` (换成 acdev 的: `index.js` / `index.mjs` 都取
  `globalThis[Symbol.for('acde.electron')]`, `index.mjs` 逐个导出 `ElectronShim.EXPORTS`), 加 `web/__acde_electron/renderer.js` (预加载模块).
  `backend/` 是 `server.js` (把工程信息交给 `start`)、`electron-main.js` (主进程一侧)、`electron-utility.js` (utility 进程一侧) 和 acde-listen.js; 配置里的 `backend.files` 拷进 `web/` 而不是 `backend/` (`Output.backendFilesIn`), 主进程按相对路径在那里找. 清单: `entry` 是后端渲染的 `/` (框架输出 `page: null`,
  窗口的第一个请求由 hub 回答, 见下面「窗口身份」), `window.preload` 是
  `renderer.js`, `backend` 端口 39517、`lifetime: 'self'`, `multiple: true`, `requests: ['electron-window']`, `capabilities.open` 加上自己 (开自己的新窗口要它),
  `capabilities.fs.paths: true` (文件对话框要宿主路径).
- **打包好的应用** (`ElectronApp.packaged`): 没有 `electron` 依赖、但 `main` 是字符串, 且目录里有 `*.asar` / `*.asar.unpacked`, 或上一级 (`Resources/`) 有 `electron.asar` /
  `default_app.asar`, 或 `../Frameworks/Electron Framework.framework` 在 (macOS `.app` 的 `Contents/Resources/app`) 时, `Frameworks.detect` 也认成 electron
  (检测带上了工程目录 `Detecting.dir`). 这时 (`ElectronApp.prebuilt`, 框架表里的 `built`) 不装依赖、不跑构建: 整个目录 (`node_modules` 留着, 去掉 `SKIPPED` 里的 `.git`、`.acde` 等和 `.DS_Store`) 抄进 `web/` (点开头的目录也在: 运行时不提供前缀之后带点段的路径, 所以框架在产物里报出自己构建的点目录 (`Output.dotDirs`; Electron 报 `main` 所在的那个, Forge 的 `.webpack` / `.vite`), `Project` 只给它们各一个资源前缀 `/app/<id>/.webpack/` → `web/.webpack`, 别的点目录照旧不提供; Zettlr 这类 Forge 应用的页面在那里), 每个顶层 `*.asar` 由 `asar.ts` `Asar.extract` 解成同名的真目录
  (头是 pickle: `4`、头长, 再 JSON; 文件数据从 `8 + 头长` 起; `executable` 加执行位). 归档当不可信输入: 名字只能是一个普通路径分量 (不能空、`.`、`..`, 不含 `/`、`\\`、NUL);
  目标目录不能已存在, 文件用 `wx` 建 (不经已有路径写), 每次写前查 `realpath(dirname)` 还在目标里; 大小写不敏感的文件系统上 (现探) 同目录里 NFC + 小写后相同的名字报错;
  `unpacked` 的只从 `<名>.asar.unpacked` 里抄普通文件 (lstat, 不跟链接, 所在目录的 realpath 要在 unpacked 目录里); `link` 最后才建, 绝对的或出归档的报错, 建完 realpath 再查一遍;
  失败时删掉解了一半的目录. 解出的目录和归档同名, VS Code 按 `node_modules.asar/...` 拼的路径照样能用. Electron 版本取 `Frameworks/Electron Framework.framework/Resources/Info.plist` 的 `CFBundleVersion`
  (Linux/Windows 取 `../version`).
  - `app/` 所在的目录确是 Electron 包的 `Resources` 时 (`ElectronApp.inBundle`: 目录名是 `resources`, 旁边有 `electron.asar` / `default_app.asar`, 或上一级有
    `Frameworks/Electron Framework.framework`, 或上一级有 `version` 和 `resources.pak` / `icudtl.dat`), `Resources` 里 `app` 以外的东西 (别的归档、`extraResources`、语言文件; 去掉 Electron 自己的 `default_app.asar` / `electron.asar` 和 `.DS_Store`) 抄进包的
    `resources/` (`Output.resources`, 包根下、不进资源前缀, 页面拿不到; 不放进 `backend/`, 那里的 `package.json` 是 `type: module`), 主进程、utility 进程和
    窗口的 `process.resourcesPath` 是它 (MarkText 从 `resourcesPath/static/locales` 读翻译); 不在这样的包里 (比如解在下载目录里) 只带旁边的
    `app.asar` / `app.asar.unpacked`. 里面的归档不解开, 由主进程的归档文件系统读 (下面「asar 文件系统」).
    归档原样抄, 能克隆就克隆 (`COPYFILE_FICLONE`); MarkText 的 `app.asar` 有 171 MB, 包里 `web/` 和 `resources/app.asar` 是两份.
  - 单独一个 `app.asar` 的应用: 先在旁边解成 `app/` 再把 `app/` 交给 acdev (skill 里说了). Electron 发的包不会同时有 `app/` 和 `app.asar`
    (同时有时 Electron 先用 `app/`), 所以 `app/` 旁边有 `app.asar` 就当它是解出来的 (`ElectronApp.archived`): `web/` 是 `app/` (页面从这里供), 主进程却从
    `resources/app.asar` 本身跑, `app.getAppPath()` 是 `<resourcesPath>/app.asar`, `__dirname` 也在归档里, 同 Electron. Obsidian 的加载器靠这个: 它把
    `getAppPath()` 里 `app.asar` 之前的部分当成 `Resources`, 从那里载 `obsidian.asar`. `Places` 的根是 `appPath`, `<resourcesPath>/app.asar/x` 照样是
    `http://acde.local/x`. 从源码建的工程 (不是打包好的) 没有 `Resources`, `resourcesPath` 同 `appPath`.
- **原生模块** (`addons.ts`): 打包时不载入任何 `.node` (载入会跑它的初始化代码). `NativeBinary.read` 用小解析器读 Mach-O (含 universal)、ELF、PE 的头和符号表:
  导出 `napi_register_module_v1` 或引用 `napi_module_register` 是 N-API (哪个 Node/Bun 都能载), 导出 `node_register_module_v<N>` 是按 `NODE_MODULE_VERSION` N 编的,
  只引用 `node_module_register` 是老式自注册 (ABI 不明), 都没有就是这个平台上不注册模块. `NativeAddons.judge` 再比格式/架构和后端运行时的
  `process.versions.modules`, 载不了的打警告 (要为 Node.js 重编的会说). `--load-addons` (经 `BuildOptions.loadAddons` → `Build.loadAddons` → `ElectronBuild.loadAddons`) 时另外用运行时 `process.dlopen` 每个看着能载的 (缺依赖库这类只有载了才知道).
  `<x>.asar.unpacked` 和解好的 `<x>.asar` 里是同一批文件, 只看后者. VSCodium 1.143 的 13 个: 11 个 N-API; `@vscode/deviceid` 在 macOS 上不注册模块 (只在 Windows 用);
  kerberos 是 N-API, 但要 `libgssapi_krb5.so.2`, 只有加载时才发现 (Electron 里也是用时才载). 不自动重编.
- **VS Code (VSCodium 1.143) 现状** (12-02, 桌面会话): 包里放 `acde.config.jsonc` `{ "type": "app", "backend": { "env": { "VSCODE_PORTABLE": "${ACDE_APP_DATA}" } } }`
  (否则它按家目录写 `~/.vscode-oss`、`~/.vscode-oss-shared`、`~/Library/Application Support/VSCodium`; 便携模式要目录已存在, 所以直接指数据目录).
  主进程在 Node 上起完 (共享存储、窗口、`protocol.handle('vscode-file')`), workbench.html 和 workbench.js 由主进程经 hub 供, 预加载的
  `window.vscode` (ipcRenderer、context、process…) 在; 工作台、编辑器、扩展宿主 (utility 进程) 和终端 (node-pty, zsh) 都起来了; 缺口见本文末尾.
- **VSCodium 启动多快** (12-02, MacBook Pro M3 Pro, 桌面会话, 从桌面 `acde:open` 到 VS Code 自己的性能标记, 中位数; 原生是同一份 VSCodium 从起进程算, 不算第一次启动):
  工作台出来 (`code/didStartWorkbench`) 7.3 s → 3.6 s (原生 0.8 s), 扩展宿主就绪 (`code/didLoadExtensions`) 14.2 s → 4.8 s (原生 0.9 s),
  页面线程最后一个 ≥ 50 ms 的任务至少 28 s → 约 7 s; `acdev dev` 每次的打包 5.1 s → 2.7 s. 原来的大头是 acss 的重算 (每次约 200 ms, 见 acss 0.0.23)
  被页面量尺寸逼着一次次在页面线程上做. 还慢的, 按大小 (采样和 V8 剖析, 原生对照): 页面线程上逼出来的重算和排版约 1 s (`RUST_LOG=perf=debug` 的
  `perf::resolve` 一次启动 60 多次 ≥ 4 ms; 一半来自 ResizeObserver 在每个改了 DOM 的任务末尾量尺寸, libacde 33f5613b 有意这样做, 一半是 VS Code 自己读排版;
  原来每次都整页重算, 因为 VS Code 的 `:nth-last-child(1 of …)` 让 acss 对任何 DOM 改动都整页重算. acss 0.0.24 按兄弟精确失效、blitz 给 `<style>` 的新文字
  走 `set_sheet_text` 之后, 一次启动 ≥ 4 ms 的逼出来的重算约 9 次、共约 165 ms (原来 61 次、约 765 ms), 打开之后的整页重算从约 65 次降到 6 次 (文档元素换了、
  设备变了、带 `@keyframes` 的新表); 采样里页面线程上 acss 重算从约 520 ms 降到约 160 ms. 扩展宿主就绪的标记在这台机器的噪声里没动 (主进程那几段
  每次差 100–400 ms). 剩下的大头是样式表变了以后重建规则索引: 一次启动 17 次、共约 200 ms, 改前改后一样; 21 MB 的 workbench.desktop.main.js
  载入加求值 (`code/willLoadWorkbenchMain` → `didLoadWorkbenchMain`) 有了 V8 代码缓存 (libacde `docs/agents/web/web-apps.md`「代码缓存」)、源码一路是字节、
  开发模式不再给检查器算哈希之后 (12-02 晚, 在 898c729c 上量): 第二次起 (缓存命中) 约 0.26 s, 原生 0.18 s; 第一次 (没有缓存) 约 0.52 s, 原生 0.48 s,
  之后的一个任务里写缓存约 0.07 s; 原来两种都约 1 s. 命中时剩下的: 经 hub 同步取回约 45 ms (主进程供文件, 2500 多块), 读缓存和算源码哈希约 27 ms,
  反序列化约 50 ms, 顶层求值约 135 ms (`RUST_LOG=perf=debug` 的 `perf::sync`、`perf::script`); 隔离世界把端口消息深拷到页面 (`toMain`, 剖析里约 0.2 s, 细节没查).
- **窗口出来之前** (12-02 晚, 同一台机器, 交替跑 origin/main、只加「留下验过的原生二进制」、整套改动, 中位数 [最小–最大]; 负载 10–23 时 4 / 7 / 7 次,
  负载 20–60 时另一轮 5 / 11 / 11 次的中位数在括号里; 原生 5 次): 主进程 app ready → `willOpenNewWindow` 815 → 116 → 108 ms [100–140] (669 → 193 → 206; 原生 159),
  `willOpenNewWindow` → 渲染进程的 `code/didStartRenderer` 723 → 229 → 183 ms [149–288] (811 → 363 → 243; 原生 120). `code/timeOrigin` 现在是开窗口的时刻,
  不再是 workbench.html 开始导航, 所以两边都看 `didStartRenderer`. 前一段的差别几乎全是 `dlopen`: macOS 头一次载入一个新写的 Mach-O 时查它 (签名, 带
  provenance 的还过 XProtect), 记住的是这个文件不是内容, `acdev dev` 每次重新打包, VSCodium 的 policy-watcher、spdlog、sqlite3、native-keymap 四个插件
  每次各要 230–450 ms, 前两个卡在 app ready 和开窗口之间, 后两个卡在开窗口之后、workbench.html 回给页面之前 (主进程忙着); 重新打包时留下没变的原生二进制
  (`build/verified.ts`) 后每个 15–30 ms. 后一段另外少了启动页: 窗口直接开在 workbench.html 上 (见「窗口身份」), 不再停起一次页面线程.
  总数: 工作台出来 (`didStartWorkbench`) 3280 → 1675 → 2014 ms [1532–2418], 扩展宿主就绪 (`didLoadExtensions`) 5215 → 3489 → 4093 ms [2204–5864];
  对 origin/main 的进步主要是插件那一条. 整套对只加那一条的这两个总数在机器负载下没有定论 (范围重叠, 另一轮 3897 / 4149 和 5944 / 7149 ms): 页面现在和主进程
  同时起, utility 进程 (共享进程、扩展宿主、文件监视) 也更早一起 fork, 抢 CPU 时谁先谁后每次不同; 要在空闲的机器上再比.
- **hub 的流量** (同一轮, 每次启动): 原来页面发主进程 1760–1815 个 POST (`ipc` 863、端口消息 860–914) 共 3.9–4.2 MB, 主进程经 SSE 回 1400–1505 条共 16.0 MB,
  一条消息一个请求、带 base64 的 JSON. 现在 1415–1459 条套接字消息 (1760–1810 条, 一批平均 1.2 条) 共 2.85–3.08 MB, 回 977–1021 条消息 (1430–1500 条) 共 13.5–13.6 MB,
  没有同步调用. 回的 13.6 MB 里 9.2 MB 是端口消息的字节 (扩展宿主和共享进程经 MessagePort 发给工作台的帧)、2.4 MB 是 `vscode:message` 的字节、1.6 MB 是
  一个 `invoke` 的回答 (窗口配置的 JSON), 不是通道自己的开销. 单看通道 (探针应用, 单应用会话, 6 次中位数, 原来 → 现在): 300 次 100 B 的 `invoke` 79 → 42 ms,
  每任务一个的 300 次 `send` 30 → 5 ms, 页面 ↔ utility 进程 1000 条 1 KB 端口消息 126 → 63 ms、100 条 256 KB 642 → 136 ms, 主进程连发 1000 条 10 KB 184 → 43 ms,
  10 次 4 MB 的 `invoke` 3.4 s → 0.27 s.
- 量法: `acdev dev` 起会话, 记下调 `acde:open` 的时刻, 再用 `acdev eval vscodium` 读
  `MonacoPerformanceMarks.getMarks()` (渲染进程) 和 `vscode.context.configuration().perfMarks` (主进程), 标记都是墙上时间; 原生的用 `--remote-debugging-port`
  从 CDP 读同样两份, `--user-data-dir` / `--extensions-dir` 指到别处.
- **后端运行时**: 清单 `backend.runtime: 'node'` (libacde `docs/agents/web/backend.md`), 两个都有时用 Node.js 起主进程: Electron 主进程就是 Node, VS Code 要
  `module.registerHooks` (Bun 没有). 主进程和 utility 进程起来先装 asar 支持 (下一条), `original-fs` / `node:original-fs` 是装之前抄下的 fs (Node 用 `registerHooks`
  的 resolve + load: `require` 时给 CommonJS 源码, `import` 时给带具名导出的 ESM 源码, 都读同一个全局; Bun 用 `Bun.plugin` 的虚拟模块).
- **asar 文件系统** (`runtime/asar/`, 照 Electron 的 `lib/node/asar-fs-wrapper.ts`): Electron 的主进程里 `fs` 看得进 `.asar` 归档, 应用靠这个从归档里
  `require` 代码、读页面 (Obsidian 的 `app.asar` 只是个加载器, 真正的代码在 `Resources/obsidian.asar`, 还会把更新下成 `userData/obsidian-<版本>.asar` 再载;
  它的 `app://` 页面由主进程按归档里的路径读). 所以不在打包时解开这些归档, 而是在主进程里做一个只读的归档文件系统, 运行时才出现的归档也照样能用.
  - 认路径 (`AsarFs.split`): 路径里有以 `.asar` 结尾 (不分大小写) 的一段时, 从最深的这样一段往上找第一个是普通文件的 (目录叫 `x.asar` 的照旧是目录,
    VS Code 解开的 `node_modules.asar`; 不存在的照旧给 `ENOENT`), 它就是归档, 后面的段是归档里的路径. 归档文件本身读起来是归档的根目录 (`stat` 是目录,
    `readFile` 是 `EISDIR`), 同 Electron; 要读归档文件本身用 `original-fs`. `process.noAsar` 或 `ELECTRON_NO_ASAR` 时一律不认.
  - 包了的: `stat` / `lstat` (按归档文件自己的 stat 改 mode、size、ino; `bigint` 也行)、`exists`、`access` (`W_OK` 给 `EACCES`)、`realpath` (含 `.native`)、
    `readFile`、`readdir` (`withFileTypes`、`recursive`)、`open` (只读; 打包在里面的文件抄到本进程的 0700 临时目录再开, `unpacked` 的开 `.unpacked` 里的)、`copyFile`,
    各有同步、回调、`fs.promises` 三种. 就地改 `node:fs` 这个模块对象 (同 Electron), 所以 shim 自己 (`protocol.registerFileProtocol` 读文件、窗口经
    主进程的 `fs` 调用) 也看得见归档; `createReadStream` 经被包过的 `open` 也能读. 没包的 (写、`mkdir`、`watch`、`opendir`) 由系统报错 (归档是个文件, 下面的路径都是 `ENOTDIR`), 归档只读.
  - 归档当不可信输入 (`asar/archive.ts`, 打包时解归档的 `asar.ts` 用同一个 `readHeader`): 头长不能超出文件; 头一次读完转成 Map (查名字碰不到
    原型上的 `constructor`、`__proto__`); 每个名字是一个普通路径分量; 文件的 `offset + size` 不能超出数据区; 链接的目标相对归档根, 规范化后出了归档或是绝对路径
    就整个归档无效 (`Invalid package`); 链接最多跟 40 跳 (`ELOOP`); `unpacked` 的文件要是 `.unpacked` 目录里的普通文件 (lstat 不跟链接, 所在目录 realpath 在里面).
  - 模块: `module.registerHooks` 的 resolve 对父模块在归档里、或说明符落进归档的, 按 Node 的规则在被包过的 fs 上找 (`AsarResolver`: 文件和扩展名、目录的
    `package.json` `main` 和 `index`、往上逐级的 `node_modules`、`exports` / `imports` 的条件和 `*` 模式), 归档里的 `electron` 解析到 shim (同 Electron
    的内建模块); load 读源码, 格式按扩展名和最近的 `package.json` 的 `type`. 归档里的原生模块: `process.dlopen` 换成 `.unpacked` 里的真文件, 打包在里面的抄出来再载.
    没有 `registerHooks` 的运行时 (Bun、Node 22.15 之前) 只有 fs 这层; 主进程或 utility 进程的入口在归档里时起动就报错说明.
- **运行时的调用通道** (`main/runtime-link.ts` `RuntimeLink`, libacde `docs/agents/web/backend.md`「后端的调用通道」): 环境里有 `ACDE_APP_CALLS=fd` 时主进程拿 fd 3 / 4 / 5
  跟运行时说话, 不经页面; 读到就从 `process.env` 删掉这个变量 (子进程用不上, fd 本来也不传下去). `call(name, args)` 是异步的: 一行 JSON 同步写进 4 (`fs.writeSync`, 阻塞的 fd),
  回答从 3 来 (Node 用 `net.Socket({fd})`, `unref` 不拖住进程; Bun 的 `net.Socket` 收不到 fd 上的数据, 用 `fs.createReadStream({fd})`; Node 上不用后者, 它在线程池里阻塞读, 进程退出时
  libuv 等那条线程, 退不出去). `callSync` 写同样一行带 `wait: true`, 然后在主线程 `fs.readSync(5)` 一直读到换行: 主进程整个停住, 同 Electron 浏览器进程里的同步对话框.
  通道断了以后的调用都报错.
- **文件对话框和消息框**: `dialog.showOpenDialog` / `showSaveDialog` 有页面时请一个窗口调 `acde:fs.choose` (libacde `docs/agents/web/fs.md`「选路径」: 宿主的选择面板, 交回绝对路径, 只给有后端、
  声明了 `fs.paths` 的应用), 一个能借的页面都没有 (应用没有窗口) 时走调用通道的 `choose`: `properties` 的 `openDirectory` (没有 `openFile`) 选文件夹、`multiSelections` 多选,
  `filters` 的扩展名换成 `*.ext`, 保存时 `defaultPath` 的文件名当建议名 (`choiceOf`). `showOpenDialogSync` / `showSaveDialogSync` 一律走 `callSync('choose')`: 调它的页面多半正卡在
  `sendSync` 里 (Obsidian 的选库页经 @electron/remote 调 `remote.dialog.showOpenDialogSync`), 借页面必然等不到; 取消时前者回 `undefined`, 后者回 `''`, 同 Electron. 没有通道
  (旧运行时、Windows) 时照旧回 `undefined` 并提示. `showMessageBox` 有页面时在页面里画 (`renderer/ui.ts`), 没有页面时走通道的 `messageBox`; `showMessageBoxSync` 走
  `callSync('messageBox')` (宿主的消息框, macOS 上是挂在宿主窗口上的 NSAlert sheet: `defaultId` 的按钮回车、`cancelId` 的按钮 Esc, `checkboxLabel` 是抑制勾选框), 运行时说这个
  宿主没有消息框 (`unsupported`, Linux / Windows 宿主窗口还没有) 时退回旧做法 (提示, 回 `defaultId`). `showErrorBox` 同 `showMessageBox`, 不等回答. 测试和 Agent 用
  `acdev choose button <n> [--checked]` / driver 的 `chooseButton` / MCP 的 `choose_button` 预先回答下一个消息框 (宿主窗口的 `answerMessage`), 同 `acdev choose open`.
- **运行时代码** (`src/electron/runtime/`, `ElectronShim.build` 用 Bun.build 打包; 从源码跑时现打, 发版时 `scripts/dist.ts` 以 `ACDEV_ELECTRON_JSON` 嵌进 CLI):
  `main/` 是主进程的 `electron` 模块 (bun 和 node 都要能跑, 内建模块走 `process.getBuiltinModule`), `renderer/` 是页面里的预加载 (DOM 库, 自己的
  `tsconfig.json`, `typecheck` 脚本单独查它), `utility/child.ts` 是 utility 进程里先跑的那段, `codec.ts` 和 `protocol.ts` 几边共用.

## 主进程和窗口

- 主进程是应用的后端 (`backend.lifetime: 'self'`: 本地会话里这个应用的窗口共用一个, 页面导航、重载不重起; 最后一个窗口关掉后照样在跑, 主进程自己退出才算应用结束,
  见 libacde `docs/agents/web/backend.md`「后端的寿命」). 它在后端端口上起一个 HTTP 服务 (`main/hub.ts`), 页面经同源路径 `/__acde_electron/` 连它:
  每个文档一条 WebSocket (`/__acde_electron/socket`, `wire.ts`), 两个方向都走它; 另有 `GET /` (窗口的入口, 见「窗口身份」)、`GET /__acde_electron/boot.html`
  (启动页)、`POST /rpc` (只给阻塞页面线程的调用, 见「同步调用不排队」) 和 `protocol/` (应用的 scheme). 套接字关了算文档没了.
- **通道的格式** (`wire.ts` `Wire`): 一条消息是一批 (一个任务里攒下的都在一批里, 按序): `u32` 条数, 每条是头 (JSON, 操作和序号等)、值 (codec 的 JSON, 可无) 和
  若干块字节 (值里的 Buffer / TypedArray / ArrayBuffer 按序号指到这里, `Codec.pack`, 不再 base64). 一批大于 1 MiB 时拆成几条套接字消息, 每条第一个字节 1 表示后面还有、
  0 是最后一条 (运行时的 WebSocket 收不下几 MiB 的单条消息; `Reassembly` 收齐各段, `Wire.decode` 跨段读, 不再拼成一整块). hub 的 `ws` (`noServer`) 单条消息上限 1 MiB 多一点,
  超了断开 (1009); 一批的上限: hello 之前 1 MiB (`Wire.GREETING`, hello 远小于此), 之后 128 MiB (`PAGE_LIMIT`, 页面自己先拒大于它的一条消息, 抛 RangeError,
  攒的一批到它就分成几批), 主进程发给页面的 1 GiB (`MAIN_LIMIT`, 页面信主进程); 超了、拼不成批、头不是对象、字节块没有值、不是二进制, 断开 (1007).
  一个窗口同时至多 4 条还没 hello 的套接字 (第 5 个升级 429), 一条套接字 10 秒内不 hello 就断开 (1008).
  页面的值在到达时就解开 (`Hub.#input`): 解不开 (不是 JSON) 是页面的错, 断开它的套接字 (1007, 文档没了) 并记一行, 主进程不抛; codec 对任何形状都给出值
  (形状不对的标记值是 undefined 或空的, `__proto__` 键是自己的属性), 端口消息给主进程的端口时解不开就丢掉. 只有应用自己的监听器 (`ipcMain`、端口、事件、菜单)
  抛的才是主进程的未捕获异常 (`Hub.#guarded`: 有 `uncaughtException` 监听就交给它们, 同 Electron), 套接字和按序的队列照旧往下走. 页面一侧攒到本任务的微任务里一起发, 主进程一侧每个文档一个队列, 也在微任务里发;
  `#hand` 先 `deliver` 再 `give` 仍在同一个队列里, 先后不乱. 以前是一条消息一个 POST、主进程经 SSE 回, 都是带 base64 的 JSON (VSCodium 一次启动 1800 多个 POST).
- 谁连得上: 后端的 `listen` 被 acde-listen 换成每用户 0700 目录里的 unix socket (Windows 是通道或 ACL 只给本用户的目录), 运行时只把这个应用自己的页面的同源请求
  路由过去, 本机别的程序和网络连不上.
- 谁是谁: 同一个应用的窗口权限不同 (沙箱窗口 / 有 Node.js 的窗口), 所以 hub 不信页面自报的身份. 运行时给到后端的每个请求写上 `acde-window` (发请求的窗口号,
  页面改不了, 见 libacde `docs/agents/web/backend.md`, WebSocket 的升级请求也有), hub 只认它 (`Hub.sender`): 没有这个头的升级 403、入口 403、`/rpc` 拒绝.
  一条套接字只属于升级时的那个窗口, 上面第一条必须是 hello (之前别的都断开), 只能一次 (第二次断开); hello 里自报的窗口号和套接字的不同拒绝; 之后的条目都是这个文档的,
  不带 `doc` 号, 别的文档的端口号不认 (`ports.owns`). 一个窗口同时只认一个活着的文档 (`#greeting` / `#leaving` 跨套接字算: 另一条套接字上的 hello 等旧文档走, 3 秒还在就拒).
  `/rpc` 的阻塞调用照旧带 `doc`, 文档须属于这个窗口. 新窗口只能由主进程正在开的那个 `BrowserWindow` (`#opening`) 认领: 新窗口自己的入口请求 (`/?bw=`, 见下)
  或它的启动页的 hello 说出 `bw`, 开窗口的页面回报的窗口号不用; 一个已经属于某个 `BrowserWindow` 的窗口再要入口只回到自己的页面, 再说自己是启动页也认领不了别的. Node.js 调用按窗口的 `webPreferences` 放行. 同一个 `doc` 号只能 hello 一次.
- **preload 在隔离世界里** (清单 `window.world: 'isolated'`, 见 libacde `docs/agents/runtime/realms.md`「隔离世界」): `renderer.js` 和应用的 preload、我们的
  `ipcRenderer` / 通道 / Node 桥都在这个窗口的隔离世界里, 有自己的全局和内建; 页面改 `fetch`、`JSON`、`Array.prototype` 也看不到通道上的东西, 拿不到 `doc` 号.
  `contextBridge.exposeInMainWorld` 用 `acde:world` 的 `exposeInMainWorld` (抄数据, 函数变成页面的函数, promise 和错误两边都过; 类实例抄成普通对象, 同 Electron),
  `executeInMainWorld` 同理; `window.open` 由 `executeInMainWorld` 在页面里换掉. `contextIsolation: false` 的窗口: 套接字连上时主进程先说 `prefs`
  (按 `acde-window` 认窗口, 不是它的窗口是 null), 世界里的 `renderer.js` 看到 false 就关掉这条、`importInMainWorld` 自己, 在页面的世界里照旧跑 (Electron 也把这种 preload 放在页面的世界里);
  `nodeIntegration` 时页面才看得到 `require` / `process`, 而且只在页面的世界里. 启动页不问, 总在世界里.
  一个窗口同时只认一个活着的文档 (页面自己发 hello 被拒), 通道用的 `WebSocket`、`XMLHttpRequest`、`TextEncoder` / `TextDecoder`、`JSON`、`Reflect.apply` 等在 preload 求值时存下.
- 页面发来的 `ipc` / `port` / `portclose` / `invoke` / `node` / `sync` 带序号, hub 按序号开始处理 (`#inOrder`): 套接字本身有序, 序号管的是和阻塞调用的先后;
  重复或已过的序号断开 (阻塞调用回错误). `invoke` 只按序开始, 不等前一个做完; 回答 (`answer`) 和主进程发的消息在同一条套接字上, 先后同 Electron.
- 值经 `Codec` (带标记的 JSON): undefined、NaN、-0、BigInt、Date、RegExp、Map、Set、各种 TypedArray / ArrayBuffer / Buffer、Error (含自有字段)、共享和循环引用都保留, 函数丢掉.
  套接字和 utility 进程上用 `pack` / `unpack` (字节放在旁边, 打包时拷一份, 之后发送方改了也不影响); 只能走文本的地方 (`/rpc`) 用 `encode` / `decode` (字节 base64).
  解出的类型只认 TypedArray / DataView / ArrayBuffer / Buffer, 对方写别的名字当 Uint8Array, 不去构造全局里的别的东西.
- **窗口身份**: 一个 `BrowserWindow` 是应用的一个 acde 窗口 (实例). 页面的 `acde.window.id` 是窗口号, hello 时报给主进程.
  - 入口是后端渲染的 `/`: 窗口一开, 运行时就向后端要文档 (带 `acde-window` 和 `acde-document: 1`, 后者说运行时会照重定向落到的地址建文档, libacde
    `docs/agents/web/web-apps.md`). hub (`Hub.#start` → `Windows.start`) 扣着这个请求, 等认领这个窗口的 `BrowserWindow` 有了地址 (`whenUrl`: `loadFile` / `loadURL`),
    回 302 到那一页: 窗口直接开在应用的第一页上, 预加载在那一页上 hello, 不再先载启动页、hello、再跳 (少一次页面线程的停和起).
  - 谁认领: 已经属于某个 `BrowserWindow` 的窗口 (重载了入口, 如 `acdev dev` 的重载) 回到它的页面; `?bw=<号>` 是主进程正在开的那个 (`#opening`); 都不是时, 有在等窗口的
    `BrowserWindow` (`#waiting`) 就给它, 应用还一个都没建 (启动时运行时开的第一个窗口) 就等下一个建的 (`#launching`, 10 秒).
  - 认领不了 (没有 `BrowserWindow` 要它、另一个实例、一个要显示的 `BrowserWindow` 1 秒还没地址 (Electron 马上显示空白窗口), 藏着的 10 秒) 时 302 到启动页
    (`/__acde_electron/boot.html`, hub 供); 不带 `acde-document` 的运行时 (更早的) 在 `/` 上直接得到启动页. 启动页照旧: hello 时没有 `bw` 的交给第一个 `BrowserWindow`
    (`#unbound`), 拿到地址后经 `acde:window` 的 `load(url, {history: 'replace'})` 导航 (`webContents.reload()` 是 `reload()`):
    这是用户代理发起的导航, 同 Chromium 里浏览器进程发起的, 页面收不到 `navigate` 事件、拦不住 (Obsidian 会 `preventDefault` 它没想到的同源导航),
    `beforeunload` 照问; 已有窗口里主进程再 `loadURL` 是 `push`. 换了文档套接字会断, 15 秒内同一窗口号的新文档 hello 上来就接上, 否则算渲染进程没了.
  - 之后的 `BrowserWindow` 由主进程请一个开着的页面调 `acde.open(<自己>, {kind: 'electron-window', bw}, {newWindow, size, parent, modal, path: '/?bw=<号>'})`
    (libacde 的 `apps.open` 选项 `path`); 新窗口的入口请求带着 `bw`, 直接到它的页面. 运行时不认 `path` (400) 时不带它再开一次, 新窗口的启动页从请求里拿到 `bw`.
  - 一个窗口只在它没有活着的文档时才被认领 (`#quiet`, 同 hello 的 `#leaving`: 等 3 秒, 还有就给启动页), 所以入口请求不能替一个正显示着页面的窗口认领 `BrowserWindow`.
  - 第一个 `BrowserWindow` 认领了一个启动窗口后 2 秒 (`SPARE_MS`) 还在等的启动窗口 (主进程重起后它的窗口比原来少) 拿到启动页, hello 时直接关掉 (`#spare`),
    不发 `second-instance`, 同没人认领的启动页.
  - 入口把窗口送走之后、它的页面 hello 之前主进程又 `loadURL` 了: 欢迎消息的 `navigate` 是那个新地址 (`#elsewhere`, 不比片段), 页面接着过去.
  - 入口请求的连接断了 (窗口关了) 而 `BrowserWindow` 还没有文档: 15 秒内没有它的文档 hello 就算关了. `BrowserWindow` 载应用目录本身 (`/`) 时去启动页, 不重定向到入口自己.
  - 开新窗口要借一个页面, 所以借哪个要挑: 正在离开的文档 (`Doc.leaving`: 主进程让它 `navigate` / `reload`、启动页被交了地址、页面报了 `navigating`;
    同文档的导航报回 `loaded` 时清掉) 不借, 调用会随它丢掉; 已经销毁的窗口不借; 优先不在关的, 都在关时借在关的 (见下). 借的文档在答复前没了, 换一个再开
    (`#open` 重试), 不当作开失败. 都没有就排队, 下一个文档接上时开. 带 `bw` 的入口请求 (或启动页) 认领正在开或还在排队、还没绑窗口的那个; 认领不了的
    (重试时多开出来的) 当没人要的启动页, 2 秒后关.
  - `destroy()` 不当场发给页面, 而是 `setImmediate` 之后: Zettlr 先 `closeSplashScreen()` (销毁唯一的窗口) 再同步建主窗口, 这样开主窗口的调用先到启动屏的页面,
    页面的 `destroy` 等手上的 `open` 落定才 `acde.close()` (`opening`), 新窗口的启动页带着 `bw` 来认领. 窗口的文档正在离开时销毁它, 不发 `destroy`
    (页面在走), 只记 `closing`, 那个文档没了就算窗口关了 (`destroying` 让随后的 `navigating` 不再把 `closing` 清掉); 之后同一个 acde 窗口来的新文档不再绑给
    已销毁的窗口, 照没认领的启动页处理 (下一个排队的 `BrowserWindow` 收养, 没人要 2 秒后关).
  - 应用已经在跑时用户再开它: 多出来的启动页发 `second-instance` 和 `activate`, 两秒内没有 `BrowserWindow` 认领就关掉.
- **关窗口**: 用户点关闭 → 页面的 `beforeclose` 问主进程 → `close` 事件 (可 `preventDefault`). 主进程 `win.close()` 先在主进程发 `close`, 没拦下才让页面关
  (页面自己调 `acde.window.close()` 运行时不再问 `beforeclose`). 最后一个窗口关掉: 有 `window-all-closed` 监听就发它 (macOS 上的应用照例不退, 别的系统上的照例 `app.quit()`),
  否则 `app.quit()`. 应用没有窗口时照样在跑, 桌面的 Dock 上还亮着 (运行时推 `apprunning`). `app.quit()` (没被 `before-quit` / `will-quit` 拦下) 和 `app.exit(code)` 关掉所有窗口,
  有调用通道时 (新运行时, `lifetime: 'self'`) 在下一轮 `setImmediate` 里 `process.exit` (之前排的 `destroy` 先发出去), 运行时把后端退出当作应用结束, 还开着的窗口也关掉.
- **没有窗口的应用** (Zettlr 第一次启动先关引导窗口再开主窗口; macOS 习惯关掉窗口应用还在):
  - 开 `BrowserWindow` 时一个能借的页面都没有, 有调用通道就请运行时开 (`#openAlone`: 通道的 `open`, 请求和选项同页面开窗口时的 `{kind: 'electron-window', bw}`、`path: /?bw=<号>`, 带尺寸、父窗口、
    `hidden: true`), 新窗口的启动页照常带着 `bw` 认领; 没有通道时照旧排队等下一个页面.
  - 用户在 Dock 上再点它 (`apps.open(id)`): 会话开一个窗口, 它向入口要页面 (`Windows.start`). 曾经有过窗口、现在一个都没有时, 这就是用户激活了应用:
    主进程发 `activate` (`hasVisibleWindows` 为 false, 不发 `second-instance`), 应用照 Electron 的习惯在 `activate` 里建的 `BrowserWindow` 拿走这个窗口 (`#activatedWith`,
    等 `SPARE_MS` 2 秒, 不是第一次启动的 `START_MS`); 没人要就记成多余的, 它的启动页一来就关掉 (`#spare`). 从旧运行时的启动页来的同样处理: hello 时发 `activate`,
    2 秒没人认领就关 (`#sweepLater` 在曾经有过窗口时都扫, 原来窗口数为 0 时不扫). 还有窗口时同原来: `second-instance` 加 `activate`
    (`hasVisibleWindows` 按有没有显示着的窗口). 应用第一次起来、还没建过窗口时等第一个 `BrowserWindow`. 主进程开窗口时没有页面可借, 只在已经有页面来过
    (`#greeted`) 之后才请运行时开: 第一次启动时运行时自己开的窗口还在路上, 要等它.
- **地址**: 应用目录挂在 `http://acde.local/`; `loadFile`、`file:` URL 换成这个地址, `webContents.getURL()` 和 IPC 事件的 `senderFrame.url` 再换回 `file:` URL.
  `protocol.handle` 等注册的 scheme (file / http / https 以外) 是窗口自己的 scheme (libacde `docs/agents/web/web-apps.md`「应用自己的 scheme」): 欢迎消息的
  `schemes` 带上主进程注册过的 scheme 和它是不是标准的 (`registerSchemesAsPrivileged` 的 `standard`, `Windows.privileged`), 预加载对每个调
  `acde:window` 的 `serveScheme(scheme, {standard})`; 主进程之后才注册的 (`Windows.registerProtocol` 第一次见到它时) 由 hub 对每个还在的文档发 `scheme` 调用.
  只有标准的、带主机的地址能当页面 (`Windows.protocolUrl`; 别的 `loadURL` 打一次 `[electron] loadURL(<scheme>:)` 并 `did-fail-load`, 那样的文档在 Chromium 里是不透明源).
  这样 `loadURL('app://obsidian.md/index.html')` 的页面就在这个地址上 (`location.pathname` 是 `/index.html`, `/i18n/…` 落在 `app://obsidian.md/` 上, 源是
  `app://obsidian.md`), 文档和它的一切载入都由运行时发到后端, 带运行时写的 `acde-scheme: <scheme>` 和地址的 `Host`; hub (`#serve`) 见到这个头就把
  `<scheme>://<Host><路径>` 交给处理函数 (`#protocol`, 去掉 `acde-window`、`acde-scheme`、`host` 这几个运行时的头), 没有这个头的请求不进处理函数.
  所以 `http://acde.local` 的页面拿不到 scheme 的内容 (跨源, 照 CORS), 以前的 `/__acde_electron/protocol/<scheme>/~<host>/…` 路径没有了. 例外: hub 自己的
  `/__acde_electron/rpc`、`/app/` 在每个源上都答 (预加载按相对地址用它们, scheme 的页面也是同源请求, 不用预检), 所以 scheme 下这两个路径到不了处理函数;
  套接字总连 `ws://acde.local/__acde_electron/socket` (`SOCKET_URL`: scheme 的页面不能相对地写出 ws: 地址; 运行时照样给升级请求写上 `acde-window`,
  跨源的升级带页面自己的源、不带 cookie). 窗口的入口 (`/`) 不把窗口直接送到 scheme 的地址: 第一个文档还没登记过 scheme, 所以给启动页, 它 hello 时登记再过去.
  `getURL`、`senderFrame.url` / `origin` 就是这个地址 (VS Code 按 `senderFrame.url` 的 host 是不是 `vscode-app` 认 IPC). 别的远程地址不进窗口 (`did-fail-load`).
  `nodeIntegration` 的页面的 `require` 在 scheme 的页面上从应用目录找 (`http://acde.local/`, 同 Electron 对非 `file:` 页面从应用路径找). 包里的文件对 scheme 的
  页面是别的源的 (libacde 不许跨源读), 所以 `CjsLoader` (preload 和 `require`) 在别的源上改从 hub 的 `/__acde_electron/app/<应用里的路径>` 读 (`appFileUrl`;
  hub 的 `#appFile` 要 `?doc=` 是发请求的窗口 (`acde-window`) 还在的文档, 只有那个文档的 preload 知道它的号, 不然 403; `Places.packageFile` 读应用目录里的文件:
  不许 `..` 出去、点开头的段 (`.env`、`.git`, 运行时的资源也不给) 和目录, 解开链接后仍要在应用目录里; 同 Electron 由浏览器进程从盘上读 preload). 文档的地址由隔离世界里的
  preload 在页面脚本之前的 hello 报上来; 之后 `loaded` 报的新地址 (pushState 等) 只在换算后同源时采用, 跟 Chromium 里文档的源不变一致.
  文档 id 由页面生成 (`<时间>-<随机>`), hub 只收 `[0-9a-z]+-[0-9a-z]+`: 页面的 MessagePort id 是 `<文档 id>.<n>`, 主进程是 `m<n>`, utility 进程是 `u<n>.…`, 三者不会互相占名.
- **IPC 的接收方**: 页面的 `ipc` / `sync` 先给 `webContents.ipc` (每个 `WebContents` 一个 `IpcMain`) 再给 `ipcMain`; `invoke` 在 `webContents.ipc` 有处理函数时用它,
  否则用 `ipcMain` 的, 同 Electron. 事件的 `senderFrame` 有 `url`、`origin`、`processId`、`routingId`、`frameToken`、`top`、`send` / `postMessage`, `ports` 见下.
- **MessagePort** (`main/ports.ts` `PortRouter`): 主进程里每个端口端点有一个号 (`m1`…), 记着对端和它现在在哪: 主进程 (`MessagePortMain`)、某个页面文档、某个
  utility 进程 (都是 `PortLink`), 或者正在路上 (`at: null`). 消息总是发给对端: 对端在主进程就发 `message` 事件 (`start()` 之前排队, 同 Electron, 事件晚一个任务),
  在别处就经那条链路送过去; 跟着消息走的端口在消息之后才搬到收方那边 (`#hand` 先 `deliver` 再 `give`), 收方先知道有这个号, 再收到发给它的消息. 一端关了另一端发 `close`;
  页面没了 / 子进程退出时它那边的端点都按关掉算 (`forget`).
  - 主进程 → 页面: `webContents.postMessage(channel, message, [port])` 把端口号放进 `ipc` 消息的 `ports`; 页面 (`renderer/ports.ts` `PagePorts.adopt`) 为每个号建一对
    本地 `MessageChannel`, 一端给应用 (`event.ports`), 一端绑在这个号上转发 (套接字上页面的 `port` / `portclose`, 带序号走 `#inOrder`; 主进程的 `port` / `portclose`).
    端口消息的值在路由里一直是打包的 (`Packed`), 页面之间、页面和 utility 进程之间转手不解开.
  - 页面 → 主进程: `ipcRenderer.postMessage(channel, message, [port])` 先把应用的端口用 `structuredClone` 转移到自己手里 (应用那个就废了), 给它一个 `<doc>.<n>` 号绑上;
    主进程只认这个文档前缀的号 (`#bridged`), 为它配一个主进程端点交给 `event.ports`. 页面收到的端口再转出去时同样配新号, 消息经页面转一手, 顺序不乱.
  - libacde 的页面 `MessagePort` 支持在页面内转移 (`postMessage` / `structuredClone` 的转移列表、`MessageEvent.ports`), 以及在隔离世界和页面之间过 (世界的端口过去时
    换成页面的一对端口互相转发, 反过来也一样; VS Code 的 preload 用 `window.postMessage(nonce, '*', event.ports)` 把端口交给页面). 不支持交给 Worker.
- **utility 进程** (`main/utility.ts`): `utilityProcess.fork(modulePath, args, options)` 用 `child_process.fork` 起 `backend/electron-utility.js` (同一个 bun / node),
  模块路径、端口号前缀 (`u<n>.`)、版本号经环境变量 `ACDE_ELECTRON_UTILITY` 交过去; 子进程设好 `process.parentPort` (`message` 监听加上之前消息排队)、`process.type`
  (`utility`)、`process.argv[1]` (模块路径)、`require('electron')` 的 `parentPort` / `net` 后 `import()` 模块. 子进程报 `ready` 前主进程发的消息排队 (Bun 的子进程
  不缓存监听装上之前到的 IPC 消息). 消息是 Codec 编码的 JSON 行 (`ToChild` / `FromChild`): `parent` (`postMessage` 和 `parentPort.postMessage`, 前者可带端口)、
  `port` / `portclose` (子进程里的端口; 子进程用同一个 `PortRouter`, 收到的号配一个本地端点, 转出去的端口同页面那样配新号). `stdio` 的 `pipe` 给 `stdout` /
  `stderr` (IPC 用 `serialization: 'advanced'`, 打包的值里的字节仍是字节, 不转 base64); `spawn` / `exit` (信号退出给 128+信号号) / `message` / `error` 事件、`pid`、`kill()` 同 Electron; 不是 `kill()` 引起的非零退出、信号退出和起不来时
  `app` 发 `child-process-gone` (`{type: 'Utility', reason, exitCode, serviceName, name}`, VS Code 靠它认 utility 进程崩了). bun 后端忽略 `execArgv` (Node 的参数) 并提示一次;
  主进程退出时杀掉还在的子进程, 子进程在 IPC 断开时退出. `serviceName` 只当进程标题.
- **页面一侧** (`renderer/index.ts`, 清单 `window.preload`, 每个文档在自己的脚本前跑完): 沙箱语义同 Electron 20 起的默认: preload 的 `require` 只有
  `electron` / `events` / `timers` / `url` / `buffer` / `process` 和应用包里的文件 (`CjsLoader` 用同步 XHR 读包里的文件, 按 Node 的规则找 `.js` / `.json` /
  `index.js` / `package.json` 的 `main` 和 `exports`); `sandbox: false` 再加 `path`、`os`; `contextBridge.exposeInMainWorld` 直接挂到 `window` 上 (同一个
  全局, 没有隔离世界); `contextIsolation: false` 或 `nodeIntegration` 时页面也看得到 `process`、`Buffer`、`global`, 后者还有 `require`.
- **窗口里的 Node.js** (`sandbox: false`, `nodeIntegration` 隐含它): `util`、`assert`、`stream`、`string_decoder`、`path` 是打进 `renderer.js` 的纯 JS 实现
  (npm 的 `util` / `assert` / `stream-browserify` / `string_decoder`; 打包插件 `acde-electron-node-polyfills` 把这些名字指到 npm 包, 不用 Bun 自带的浏览器替身, 那个
  `util` 引用了没定义的变量; 它们读的 `process` 由 `define` 换成 `globalThis.__acdeElectronProcess`, 不往页面全局上挂; 设这个对象的 `polyfill-process.ts` 登记在
  `package.json` 的 `sideEffects` 里, 否则被摇掉). `fs`、`fs/promises`、`os`、`crypto` 的散列和 HMAC、`child_process` 的 `exec*` / `spawnSync` 在主进程里执行
  (`main/node-bridge.ts`, hub 的 `node` 操作; 窗口的 `original-fs` 同 `fs` 一样转过去, 在主进程里用 `original-fs`, 看不进归档, 同 Electron 的渲染进程; Obsidian 读写库全用它): `*Sync` 和 `os` 走同步 XHR (libacde 让页面的同步 XHR 到得了自己的后端), 回调和 promise 的走异步请求.
  文件描述符在主进程里 (`open` / `write` / `fsync` / `close` 的回调版调主进程的 `*Sync`; `read` / `readSync` 由主进程读出再拷回页面的 buffer). `Stats` / `Dirent`
  带着 `isFile()` 这些结果过来, 在页面里还原成方法. 沙箱窗口 (`sandbox` 默认为真) 调不到 (主进程按窗口的 `webPreferences` 拒绝). 没有:
  `child_process.spawn` / `fork`、`http` / `net`; `createReadStream` 一次读完, `createWriteStream` 每块一次追加.
- **窗口里的 `fs.watch`** (页面 `renderer/watch.ts` `PageWatches`, 主进程 `main/node-watch.ts` `NodeWatches`; `fs` 和 `original-fs` 都有): 页面给每个监视器一个号
  (`w<n>`), 经阻塞的 `node` 操作 `watch` / `watchFile` 让主进程开真的 `fs.watch` / `fs.watchFile` (`persistent: false`: 窗口的监视器不让主进程多活, 同 Electron 渲染进程的),
  路径不在时当场抛 `ENOENT`, 同 Node. 事件经文档 socket 的 `watch` 项 (`{t: 'watch', id, event: change | error | stat}`, 值是打包的参数) 回来: `change` 是 (类型, 文件名), `encoding: 'buffer'` 时文件名
  还原成 Buffer; `stat` 是 `watchFile` 的 (当前, 之前) 两份 `Stats`; `error` 之后主进程那边已关, 页面的监视器发 `error` 不再发别的. `close()` 只发一次 `close`
  (下一个微任务, 同 Node), 之后来的事件丢掉, 再异步告诉主进程 `unwatch`; `ref()` / `unref()` 返回自己 (页面没有进程寿命可管); `signal` 中止即 `close()`.
  `watchFile` 同 Node 按路径共用一个 `StatWatcher`, `unwatchFile` 去掉最后一个监听时才停 (发 `stop`). `fs.promises.watch` 在页面里搭在 `watch` 上: 异步迭代器,
  循环结束或 `signal` 中止 (抛 `AbortError`, `code: 'ABORT_ERR'`) 时关掉监视器. 监视器属于文档: 主进程按 `Doc` 记, 文档没了 (`disconnected`) 全部关掉;
  通用的 `node` 调用不收 `watch`、`watchFile`、`unwatchFile`、`promises.watch` (否则主进程里会多出没人管的监视器). 号由页面起, 主进程只收 `w` 加数字,
  同一文档里重号拒绝. `test/electron/node-watch.test.ts`: 主进程一侧 (事件到页面、`ENOENT`、`unwatch` 之后没有事件、`watchFile` 的两份 `Stats`、沙箱窗口拒绝、
  文档走了监视器全关) 和页面一侧 (关之后不再收、`signal`、`watchFile` 共用与停止、`fs.promises.watch` 的结束和中止).
- **同步调用不排队**: `sendSync` 和同步的 Node 调用阻塞页面线程, 走同步 XHR `POST /rpc`; 发之前先把攒着的一批发出去, 但那批可能还没到; hub 不让它们等前面的序号
  (`#inOrder` 的 `blocking`), 到了就处理, 序号记为已处理, 之后到的照旧按序. 否则会死锁 (Heynote 启动时就是这样卡住的). 同步 XHR 失败时改用异步请求再发一次, 序号不空着.
  `window.open` 和 `target="_blank"` 的链接交给主进程 (`setWindowOpenHandler`). 菜单按 acde 的两层菜单栏摊平 (更深的子菜单折成 `父 › 子`), 加速键换成 acde 的组合键
  (`CmdOrCtrl` → `mod`); `Menu.popup` 和消息框在页面里画. 加速键同 Electron 在页面之后: 键先给页面, 页面没拦 (`preventDefault`)、
  也不是它的编辑键 (文本框里打字、复制粘贴等) 时才选中菜单项 (libacde `docs/agents/runtime/layout.md`「菜单快捷键」), 主进程和宿主都不先截.
  `registerAccelerator: false` 的项照样显示加速键, 但菜单项带 `registerShortcut: false`, 按键不选中它; 这个选项同 Electron 只在 Linux / Windows
  生效 (`electron.d.ts` 标 `@platform linux,win32`), 主进程在 macOS 上 (`process.platform`) 仍登记 (`MenuItem.registers`). 标准编辑的 role 项
  (复制、粘贴、撤销、全选) 在文本框里由页面的编辑默认动作做 (结果同 role 项), 别处才走 role 项的 `edit` 调用.
  菜单项被选中时 (桌面的 `invokeMenu`、窗框菜单、快捷键) 那扇窗口先算获得焦点 (`Windows.menu` 调 `focused(true)`, 没有焦点时发 `focus` /
  `browser-window-focus`), 再跑 `click`: Electron 里用应用菜单时窗口一直是焦点窗口 (macOS 的菜单栏不拿走 key window, Windows / Linux 的菜单栏在窗口里),
  而 Dopame 的菜单栏是桌面的面板, 点它时窗口收到 `deactivate`. 不这样的话 VS Code 的菜单栏认为没有焦点窗口: `runActionInRenderer` 什么也不做
  (只在 trace 级记一行), 失焦时重建的菜单换成「没有窗口」的后备处理 (实测「新建文本文件」开了新窗口). 同一时刻只有一扇窗口算焦点: 另一扇获得焦点时
  (`focusChanged`, 文档接上时页面报的 `focused` 也走 `focused()`), 原来那扇发 `blur`.
- **几何和显隐** (libacde 的 `acde.window.setBounds` / `setSizeLimits` / `center` / `show` / `hide` / `bounds`): 包的清单写 `window.hidden: true`, 新窗口也带
  `hidden: true` 开, 所以每个窗口都藏着开. 第一个应用文档接上时 (`#placeFirst`, 不在启动页上做: 启动页拿到地址就跳走了, 发过去的调用会丢) 按选项发
  尺寸限制、`width` / `height` (当内容区尺寸, 窗框由 acde 另加)、`x` / `y` (没给就 `center`)、`resizable: false`; 之后 `show !== false` 的窗口在页面载完时
  (`ready-to-show`) 显示, `show: false` 的等应用 `show()`; 没载任何页面的窗口在启动页上直接显示. `setSize` / `setContentSize` / `setPosition` / `setBounds` /
  `center` / `setMinimumSize` / `setMaximumSize` / `hide` / `show` / `showInactive` 都转成对窗口的调用, `getBounds` 等读页面报回来的 `bounds`, 变了发
  `resize` / `move`. 平台做不到的 (acdes 会话里的位置和显隐) 打一次 `[electron] BrowserWindow …: this window system cannot do it`. 启动页 10 秒还没被
  `BrowserWindow` 认领就自己显示出来 (主进程起不来时看得到应用名, 而不是什么都没有).
- **网络** (`net-request.ts`, 主进程和 utility 进程的 `net` 都有): `net.fetch` 见 `system.ts` `electronFetch` (应用的 scheme 交处理函数, `file:` 读盘, http(s) 走 fetch);
  `net.request(options, callback)` 是 Electron 的 `ClientRequest` (Writable): 选项收 `url` 或 Node 式的 `protocol` / `host` / `hostname` / `port` / `path`, `method`、`headers`、
  `redirect` (跳转都由它自己一跳一跳地跟, fetch 一律 `manual`: 每跳都发 `redirect (status, method, url, headers)`; `follow` 照跟, `error` 报错, `manual` 只在事件里同步调了
  `followRedirect()` 时跟. 只许 http(s) 跳到 http(s), 别的 (`file:`、`data:`、应用自己的 scheme, 或从应用 scheme 跳出来) 报 `net::ERR_UNSAFE_REDIRECT`; 第一跳之后的请求直接
  上网, 不再经应用的 scheme 处理函数. 跳到别的源时去掉 `Authorization`、`Cookie`、`Proxy-Authorization` 和地址里的用户名密码; 303 (GET / HEAD 以外) 和 POST 的 301 / 302
  换成 GET, 去掉正文和正文头 (`Content-Type` / `-Length` / `-Encoding` / `-Language` / `-Location`), 同 Fetch 规范和 Chromium; 至多 20 跳); `setHeader` / `getHeader` / `removeHeader` (第一次 write 之后改头抛错, 同 Electron); 写进来的正文攒到 `end()` 一次发出 (fetch 没有流式上传). 回来的
  `IncomingMessage` (Readable) 有 `statusCode`、`statusMessage`、`headers` (小写, `set-cookie` 是数组)、`rawHeaders`, 正文已按 `content-encoding` 解开 (同 Chromium 的网络栈,
  VS Code 因此不再 gunzip). `abort()` 发 `abort`、`close`, 不发 `error`. 没有: `login` 事件 (认证质询)、`session` / `partition` 的 cookie 罐、上传进度的中间值.
- **缩放**: `webContents.setZoomFactor` / `setZoomLevel` 和页面里的 `webFrame.setZoomFactor` / `setZoomLevel` 都是 libacde 的页面缩放 (`acde:window` 的 `setZoom`,
  `innerWidth` 和 `devicePixelRatio` 跟着变, 同 Chromium), 不再在 `<html>` 上设 CSS `zoom` (那样 `innerWidth` 不变, VS Code 按没缩放的宽度排版, 缩小后右边和下边留白).
  页面设好后用 `zoom` 事件报回夹过的值, 主进程记在 webContents 上; 换页 (重载、`loadURL`) 时欢迎消息的 `prefs.zoomFactor` 带上它, 新文档一开就照它缩放 (Electron 的缩放
  也跨导航保留); 初值是 `webPreferences.zoomFactor`.
- **标题栏** (`main/chrome.ts` `WindowChrome`, libacde 的 `acde.window.setFrame`): 选项按主进程的 `process.platform` 照 Electron 换算成 acde 的窗框, 规则取自
  Electron 的 `native_window.cc` / `native_window_mac.mm` (`has_frame = frame !== false && titleBarStyle 是 default`): 有框 → `true`; macOS 上
  `titleBarStyle` 不是 default (`hidden` / `hiddenInset` / `customButtonsOnHover`, 带不带 `frame: false` 都一样) → `'overlay'`, 红绿灯在页面上
  (`customButtonsOnHover` 是 `visible: 'hover'`, `setWindowButtonVisibility(false)` 是 `false`, 对 hover 的不起作用), `titlebarArea` 只在给了 `titleBarOverlay` 时为真
  (Electron 只在那时给 `navigator.windowControlsOverlay`), `titleBarOverlay.height` 当高; `frame: false` 而样式是 default → `false` (没有按钮). Windows / Linux 上
  样式不是 default 且给了 `titleBarOverlay` → `'overlay'` 带 `color` / `symbolColor` / `height`, 否则没有框就是 `false`. `trafficLightPosition` /
  `setWindowButtonPosition` 是 Electron 的边距 (关闭按钮框的左上角), 交给运行时的是第一个按钮的中心: 加半个按钮 (macOS 26 起按钮 16 px, 之前 14 px, 按
  `os.release()` 的大版本 ≥ 25 判断, 同 VS Code), `hiddenInset` 没给位置时用 Electron 的 (12, 11). 每个应用文档接上时 (`attach`, 启动页除外) 先发 `frame`
  再摆位置; `setTitleBarOverlay` (并进已有的颜色和高)、`setWindowButtonPosition`、`setWindowButtonVisibility` 改了就再发一次. 页面一侧 `frame` 调用转
  `acde.window.setFrame`, 平台做不到时 (acdes 会话) 打一次 `[electron] BrowserWindow setFrame: …`. 拖动区就是页面的 `-webkit-app-region` (acss 的别名), 双击按桌面
  声明的动作铺满 / 还原, 铺满经 `state` 事件变成 `maximize` / `unmaximize`. VSCodium 在 macOS 宿主上 (`titleBarStyle: 'hidden'`, `titleBarOverlay: true`,
  `setWindowButtonPosition` 按它的 35 px 标题栏居中) 的标题栏和桌面里的红绿灯合成一条, 见本文末尾「标题栏实测」.
- **Electron 的内部绑定** (`runtime/bindings.ts` `ElectronBindings`): 主进程、utility 进程和窗口的 `process._linkedBinding('electron_common_v8_util')` 有
  `getHiddenValue` / `setHiddenValue` / `deleteHiddenValue` (Electron 里是 V8 的私有符号, 这里是 WeakMap, 对象上看不到)、`getObjectHash`、
  `requestGarbageCollectionForTesting`; `electron_common_features` 的 `is…Enabled` 照这一层有什么回答 (桌面采集、PDF、打印、扩展等都是 false). 别的名字交回
  运行时自己的 `_linkedBinding` (Node 的报 `No such binding was linked`), 窗口里没有就照这句报错. @electron/remote 靠它们: 主进程用 `v8_util` 认
  「简单对象」, 窗口用全局上的隐藏值 `contextId` (也是 `process.contextId`), 格式同 Electron `<进程号>-<序号>`, 这里是 `<BrowserWindow 号>-<文档 id>`.
  @electron/remote 主进程一侧还用到 `webContents.getOwnerBrowserWindow()`、`getLastWebPreferences()`、`sendToFrame`、`render-view-deleted`
  (窗口没了时带 BrowserWindow 号发, 再发 `destroyed`); 窗口一侧在 `pagehide` 时 `process.emit('exit')`, 它借此发 `CONTEXT_RELEASE` 放掉这个文档借的对象.
  `webContents.zoomLevel` / `zoomFactor` 是属性, 同 Electron (Obsidian 读 `zoomLevel` 再交给 `webFrame.setZoomLevel`).
- **应用的路径** (`main/paths.ts` `AppPaths`, `app.getPath` 和 `session` 的存储目录共用): 应用的数据目录是启动器给的 `ACDE_APP_DATA`, `userData`、`appData`、`sessionData`
  都是它 (`appData` 不再是它的上一级 `<XDG_DATA_HOME>/acde/apps`: 那里是所有应用的数据目录, 应用按 Electron 的习惯写 `appData/<名字>` 会写进别的应用的目录), `logs`、`crashDumps`
  (`Crashpad`)、`recent` 在它下面; `temp` 是 `os.tmpdir()` (启动器传了会话的 `TMPDIR`). `home` 是会话的位置目录 `ACDE_PLACES` (`acdev dev` 的 `~/.local/share/acdev/places`,
  Dopame.app 的 `~/<应用名>`), 没有时是 `os.homedir()` (Dopame OS 上家目录就是用户的). `desktop`、`documents`、`downloads`、`music`、`pictures`、`videos` 依次看
  `XDG_<名>_DIR` (启动器把会话的这些变量交给后端, 见 libacde `docs/agents/web/backend.md`; acdev 的位置目录是小写的 `documents`, 所以不自己拼), 再在 Linux 上
  且没有位置目录时读 `~/.config/user-dirs.dirs` (规则同运行时的 `acde-dirs`: 第一个非空的值, `$HOME` 展开, 不是绝对路径或就是家目录时不用), 最后是
  `home/<Documents …>`. 这样应用碰不到宿主用户真实的文稿、下载 (Obsidian 的 Quick start 原来会建 `~/Documents/Obsidian Vault`). `test/electron/paths.test.ts`.
- **未实现的接口** 不抛错, 第一次用时在 stderr 打 `[electron] <接口>: …` (`main/report.ts` `unsupported`, `inert`), 跑真实应用时收集缺口.

## 缺口 (要改运行时的)

- 每个 `BrowserWindow` 在桌面上是一个应用实例 (Dock 里各一个).
- Obsidian 1.15.1 (12-02, 桌面会话) 还差的, 都在运行时: (1) Navigation API 已有 (libacde `dom/navigation.ts`), 不改代码选库页就出来.
  (2) (已有主进程的同步对话框, 见「文件对话框和消息框」). (3) 自定义 scheme 的页面已在它自己的地址和源上 (`app://obsidian.md/…`, 见「地址」).
  (4) (已有窗口里的 `fs.watch`, 见上). (5) 标签栏的圆角遮罩画成白圆 (渲染). Quick start 的库在 `app.getPath('documents')` 下, 即会话的位置目录 (见「应用的路径」).
- 没有窗口的应用只在本地会话 (桌面会话、Dopame.app) 里有: 单应用会话只有一个窗口, 关掉它进程就结束, 主进程随之停; acdes 会话每个实例一个进程, 也还没有.
- 调用通道和宿主消息框只在 unix 宿主上: Windows 后端的 fd 3 / 4 是控制帧, 那里 `*Sync` 对话框照旧回 `undefined`; Linux 宿主窗口还没有消息框 (`showMessageBoxSync` 回 `defaultId`).
- `MessagePort` 交给页面里的 Worker 不行 (libacde 的 Worker 还不收端口); utility 进程里没有 `MessageChannelMain` (Electron 也没有), 它的 `parentPort.postMessage` 不带端口.
- `test/electron/wire.test.ts`: 打包的值 (字节旁放、打包时拷贝、坏序号、不构造别的类型)、通道格式 (先后、分块拼回、各种坏批).
- `test/electron/shim.test.ts`: 编解码、加速键、菜单摊平、地址换算, 以及主进程 hub 的端到端 (页面一侧是带 `acde-window` 的 WebSocket: 入口的扣住与重定向、启动页的认领、
  一个任务的消息一批到、`send` 的顺序、`invoke` 的报错、阻塞调用、第二个窗口经 `?bw=` 直接到页面、拒收 (没有窗口头、别的窗口号、hello 两次、hello 之前的条目、坏批、超长消息)、
  `close` 的拦截、`webContents.postMessage` 的端口在页面一侧收发和关闭、`event.ports`、`webContents.ipc` 优先、utility 进程的 `parentPort` / argv / 页面交来的端口).
  `test/electron/ports.test.ts`: `PortRouter` 本身 (排队到 `start`、端口随端口转移、关闭、跨链路的端点). `test/electron/framework.test.ts`: 认框架、包里有什么、没什么.
  `test/electron/asar-fs.test.ts`: 归档文件系统 (在 fs 的副本上包, 不碰测试进程的 fs): 读、目录、链接、只读、`open` 的副本、`original-fs` / `noAsar`、
  有敌意的归档 (原型上的名字、出归档的链接、坏名字、数据出界、头长超出文件、链接成环、`.unpacked` 里指出去的链接); 起 Node 子进程验 `require` / `import`
  从归档里载 (`node_modules`、`exports`、json、`electron`、`original-fs`) 和归档里的原生模块. 写归档的辅助在 `test/electron/asar-archive.ts`.
  `test/electron/asar.test.ts`: 按 @electron/asar 的格式现写归档, 解包 (unpacked、链接、执行位) 和拒收 (坏名字、已存在的目标、出归档的链接、同名 (大小写/NFC)、unpacked 里的链接、缺 unpacked 文件、不是归档), 打包好的应用的认法和构建.
  `test/electron/addons.test.ts`: `test/fixtures/addons/` 里 zig 交叉编的小库 (`make.sh` 重做; ELF x64/arm64、PE、Mach-O 和 universal; N-API、ABI 137、老式、不注册) 的格式/架构/ABI 和判定.
- 发版: `scripts/dist.ts` 把两份 bundle 嵌进 CLI (`ACDEV_ELECTRON_JSON`); 打包去掉空白 (否则 Bun 在每个模块前留 `// <路径>` 注释, 带出构建机路径), 发出去的 CLI 构建出的应用里查过没有路径.
- `acdev dev`: 主进程自己的模块 (`main-files.ts` 从 `main` 顺着相对的 `require` / `import` 找, 不进 `node_modules`) 的摘要写进 `backend/main-files.json`, 它们变了
  后端目录就变, acdev dev 重起主进程 (共享后端只起一次); 只改页面的文件时主进程不动, 各窗口重载回自己的页面 (重载回到入口, hub 把它重定向到窗口当前的地址).
  主进程重起后, 原来窗口的页面对新主进程是没认领的 (`#unbound`), 第一个 `BrowserWindow` 收养一个, 2 秒后还没人要的关掉, 同 Electron 开发时整个应用重起.
- 不支持: electron-vite 的 `bytecodePlugin` (把主进程编成只有 Electron 自己的 V8 能跑的字节码), 构建前就报错说明.
- 隔离世界实测 (探针 + Heynote, 桌面会话): 页面里改掉 `Array.prototype.map`、`JSON.stringify`、`window.fetch` 后 `invoke` 和 `sendSync` 照常, 页面一个都没看到;
  页面伪造的 hello 被拒; 页面没有 `require`、`process`; Heynote 的编辑器照常, 页面经暴露的 `heynote.buffer.save` 存的笔记落到磁盘.
- 真机: electron-quick-start (版本号由 preload 填进页面)、electron-vite 的 Vue 模板 (去掉 `bytecodePlugin`; 页面、preload 的版本号、`Send IPC` 到主进程)、Heynote (vite-plugin-electron + Vue + CodeMirror 6, `nodeIntegration` 的 preload 里跑 electron-store,
  不改代码: 编辑器、笔记列表、数学块都在, 配置和笔记写进应用的数据目录) 和一个覆盖 IPC、菜单、子窗口的探针应用, 在 Dopame 桌面会话 (`acdev dev <dopame 包> <应用>`) 里
  两个窗口共用一个主进程. 在探针里实测过: 菜单点击 (桌面 `windows.invokeMenu`) 跑主进程的 `click` 并 `webContents.send` 回页面、勾选项切换;
  `dialog.showMessageBox` 的按钮; 桌面关窗口时主进程的 `close` 拦下 (`preventDefault`), 放行后关掉; `sendSync`; 子窗口的尺寸和父窗口.
  没在运行时上跑过的: `Menu.popup`、`Notification`、`shell.openExternal` (会打开真浏览器)、`protocol.handle`、`globalShortcut`.
- 端口探针 (桌面会话, macOS): `MessageChannelMain` 主进程 ↔ 页面往返并由页面关掉、页面的端口经主进程交给 utility 进程再答回页面、主进程建的通道一端给 utility
  一端给页面、utility 的 `parentPort` / argv / `process.type` / `stdout` / 退出码、`webContents.ipc.handle` 先于 `ipcMain.handle`, 以及 VS Code preload 的做法
  (`ipcRenderer` 收到的端口用 `window.postMessage` 交给页面, 页面在上面同主进程说话) 都通. 单应用的 `acdev dev` 会话没有 `apps.open`, 开不了第二个窗口.
- 标题栏实测 (12-02, macOS 宿主, Dopame 桌面会话): VSCodium 的标题栏 (返回 / 前进、搜索框、布局按钮) 从窗口顶边开始, 桌面画的红绿灯在它左边、和它的 35 px
  一行竖直居中, 没有第二条标题栏; 按住标题栏空白处能拖动窗口, 双击铺满 (`navigator.windowControlsOverlay` 跟着变宽). 探针应用 (`hidden` + `titleBarOverlay`、
  `hiddenInset`、`frame: false`、`customButtonsOnHover`、Windows 样式带颜色的 `titleBarOverlay`) 各窗口的按钮、拖动、改尺寸、双击、`maximize` / `unmaximize`
  事件、`getWindowButtonPosition`、重载后窗框不变都照 Electron; 单独跑 (`acdev dev <探针>`) 时 macOS 宿主窗口的标题栏透明, 系统红绿灯挪到给的位置.
  铺满后的白底 (那时缩放还是 `<html>` 上的 CSS `zoom`, `innerWidth` 不跟着变, VS Code 按旧宽度排版) 在 ce2f1c84 (缩放即页面缩放) 之后不再出现:
  12-02 在 898c729c 上实测桌面会话里 `act fill`、Window > Zoom、Cmd+- 缩小后再铺满, 和单独跑时 `requestState('filled')`, `innerWidth` / 工作台尺寸都跟着变,
  截图铺满. 双击标题栏这条路没有实测 (注入的双击没有触发铺满, 原因没查).
