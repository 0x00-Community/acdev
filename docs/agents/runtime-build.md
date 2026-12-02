# 本地构建与运行 acdev runtime

> 路径相对仓库根。

运行时库是子模块 `vendor/libacde-next` 里的 libacde (path 依赖, 不是本工作区的成员, 自成一个工作区), 它的 `vendor/blitz` 又是子模块
(`git submodule update --init --recursive`); acde-scene 是 git 依赖 (`Akira-TL/acde-scene`, 私有仓库, `.cargo/config.toml` 让 cargo 用 git 命令行取, ssh 密钥才生效),
`rev` 和子模块里 libacde 钉的同一个提交. rusty_v8 的预编译包可用 `RUSTY_V8_MIRROR` 指向自己的镜像. `Cargo.lock` 不入库, 见下文「依赖与 Cargo.lock」.

```sh
cargo build -p acdev                              # target/debug/acdev
target/debug/acdev doctor
```

main 上的运行时只有 V8; j8 的运行时在 for-j8 分支 (见 README「分支」).

## 编译配置与产物目录

- 产物目录: 本机按仓共用一个, 检出和所有工作树都设同一个 `CARGO_TARGET_DIR`. 新工作树第一次编只重编改过的路径包, 依赖全部复用; 同一目录上
  Cargo 加锁, 同一仓的两次编译自动排队. 产物目录不在工作树里, 删工作树不会删它.
- `dev` (日常调试版): 只留行号级调试信息, 依赖包不带调试信息 (带全部调试信息的调试版二进制约 1.2 GB, 链接和推送都慢).
- `guest` (进客户机的日常编译, `cargo build --profile guest`, 产物在 `<产物目录>/guest/`): 以 `release` 为底, 不做链接时
  优化 (Link-Time Optimization, LTO)、256 个代码生成单元、增量编译、只留行号级调试信息、不剥符号; 依赖包优化级别 2, 本工作区
  自己的包 (libacde、根包、hostwin) 优化级别 0. 渲染和排版的热点 (vello、detour、blitz、stylo) 都在依赖包里, 照样优化; 改 libacde
  一个文件重编 10～14 秒 (全按级别 1 时是 1 分 14 秒);
  程序比正式发布版慢、体积大, 不能拿来量性能或冷启动. `acdev vm dev` 在项目有 `[profile.guest]` 时默认用它.
- `release` / `dist`: 正式发布 (体积优先、链接时优化), 只在量性能、发版前用.
- 链接器: Rust 1.90 起 x86_64 Linux 默认用自带的 rust-lld, 本机 rustc 1.97.1 编出的二进制 `.comment` 里是 `Linker: LLD`, 不用另装.

当前固定的 libacde 提交用 Bun 把 `js/` 的页面包打进二进制，`ACDEV_BUN` 可以指定路径。直接起是 `target/debug/acdev app <目录>` 或 `desktop <目录>` (没有管家时桌面是本地会话, 见 libacde 的 `docs/agents/runtime/layout.md`「本地会话」). 用 `acdev` (`npm/`): `ACDEV_RUNTIME=<本仓库>/target/debug/acdev acdev dev`.

## acde.lock 引导

使用已存在的 1.2.3 或 1.2.4 运行时二进制和提供 `js/acde.lock` 的 libacde 版本，可以通过仓库里的脚本引导原生打包。
Linux ARM64 的命令如下。

```sh
export ACDEV_ESBUILD="$("$ACDEV_BOOTSTRAP_RUNTIME" run scripts/pm/install.mjs install vendor/libacde-next/js linux-arm64)"
cargo build -p acdev
```

已有内置包管理的二进制可直接用 `acdev pm install vendor/libacde-next/js --target linux-arm64` 得到同一个路径。
已下载的包可由 `acdev pm fetch` 预热，给 `install` 加 `--offline` 即可禁止联网。锁文件逐包校验 SHA-512。
共享缓存由 `acdev pm cache` 打印，可用 `ACDE_PACKAGE_CACHE` 指定。构建 libacde 的 v1 工具锁仍将 esbuild 安装在 `.acde/packages`。
一般 npm 项目使用 v2 锁。首次运行 `acdev pm install` 从 package.json 解析 npm 依赖、别名、版本范围和 peer 上下文并写入 acde.lock。
`acdev pm lock` 显式重新解析，`--frozen-lockfile` 要求已有锁，生成锁中记录的根版本要求须与清单相符。构建复用仓库提交的锁。
安装器只物化当前平台可达的包；用 `--target linux-arm64` 选择其他平台，用 `ACDE_TARGET_LIBC=musl` 选择 libc。
每个依赖上下文有独立的目录名。安装成功才替换 `.acde-pm/current`，运行时按调用方所在图的依赖别名定位包。旧图保留供已运行的脚本继续使用。
本地 `file:` 叶子包从清单声明的相对路径复制文件快照；本地源码的变更会使安装器生成新图。
Linux 尝试 reflink、硬链接、复制，macOS 尝试 clonefile 后复制，Windows 走系统文件复制。

## Windows 的 N-API 导出

napi-rs 在 MSVC 上经 `GetProcAddress` 在本进程里找 `napi_*`, 所以 `acdev.exe` 要导出它们, 否则启动即 panic (`napi-sys` 的
`LoadLibraryExW failed`, 接着 `panic in a function that cannot unwind`). 名单由 libacde 的 `build.rs` 生成 (`napi.def`, 见它的 `docs/agents/runtime/ffi.md`),
经 `links = "acde"` 的元数据 `DEP_ACDE_NAPI_DEF` 交过来, 本仓库的 `src/build.rs` 给 bin 加 `/DEF:`. 别的平台没有这个变量, 什么也不做.

## macOS 的 Info.plist

`acdev` 可执行文件的 `__TEXT,__info_plist` 段带 `NSCameraUsageDescription` / `NSMicrophoneUsageDescription` (macOS 没有它们时拒绝或结束要摄像头、
麦克风的进程) 和 `NSLocationWhenInUseUsageDescription` (`acde:network` 的 `requestLocation()`: macOS 把 Wi-Fi 名字算作位置信息, 没有这条时不弹定位授权,
libacde 直接回 `unsupported`), 内容在 `src/Info.plist`, `src/main.rs` 用 `#[used]` + `#[unsafe(link_section = "__TEXT,__info_plist")]` 的静态数组
`include_bytes!` 进去. 不用链接参数 `-sectcreate`: CI 用 cargo-zigbuild 编 macOS, zig 的链接器不认它.
放进 `.app` 后 (下一节) 以包里的 Info.plist 为准, 所以打包的一方要把这三条用途说明也写进去 (dopame 的 `scripts/release/macos.ts`).
裸跑的 `acdev` 由终端起, 定位授权弹窗算在谁名下、记给 `org.dopame.Acde` 还是终端, 没有实测.

## macOS 应用包 (`src/bundle.rs`)

运行时可以就是一个 `.app` 的可执行文件 (`<名>.app/Contents/MacOS/<名>`): 包的 Info.plist 有 `AcdeDesktop` (桌面 id) 时, 第一个参数缺省或是标志
(不是 `app`、`desktop`、`doctor`、`--version` 这类自己的命令) 就跑 `desktop <AcdeDesktop>` 加上给的标志, 丢掉旧 Finder 的 `-psn_*`.
在 `main` 最前面、`acde::log::init` 和任何线程之前设好环境 (Finder 起的进程只有极少的环境变量), 相当于 `acdev dev` 替开发会话做的那几件:
- `ACDE_PATH` 前面加 `Contents/Resources/packages` (桌面包在那里; 用户用 `acdev install` 装的应用照旧从 `$XDG_DATA_HOME/acde/packages` 找到).
- `PATH` 前面加 `Contents/Helpers` (包里带的 Bun: 桌面后台只按 `PATH` 找 `bun`); `ACDE_RUNTIME=bun`.
- 位置目录 `~/<CFBundleName>` (700), 下有 Desktop、Documents、Downloads、Music、Pictures、Videos: 设 `ACDE_PLACES` 和各 `XDG_<名>_DIR`
  (`acde_dirs::Place`), 页面只碰得到这里, 碰不到用户自己的文稿、下载等, 同 `acdev dev` 的隔离位置.
- stdout、stderr 用 dup2 接到 `~/Library/Logs/<CFBundleName>/<CFBundleName>.log` (600; 上一次的改名 `.previous.log`), 子进程跟着写进去.
没有 `AcdeDesktop` 或不在 `.app` 里时什么都不做. 崩溃后不自动重启 (`acdev dev` 会).
访达、程序坞和 `open -a` 交给包的文件不在参数里, 是打开文档的 Apple Event: hostwin 收下转给本地会话 (`docs/agents/hostwin.md`「系统交来的文件」),
包声明哪些类型 (`CFBundleDocumentTypes`) 由桌面的打包脚本按清单生成. 包由用它的桌面自己做: dopame `scripts/release/macos.ts`
(dopame `docs/agents/packaging.md`「macOS 应用」). 测试在 `bundle.rs` 里 (参数判断、位置目录、日志轮换); 真包的验收见 dopame 那份文档.

## DXC 钉版本

Windows 目标经 wgpu-hal 的 `static-dxc` 依赖 `mach-dxcompiler-rs`, 它的 build.rs 在编译时从 GitHub 下预编译的 DXC.
0.1.6 和 0.1.7 下载前先不带认证查 GitHub 的 releases API, 确认那个发布是「不可变发布」, 查不到 `"immutable": true` 就 panic,
报 `Refusing to download a mutable GitHub release`. 匿名调用 API 每小时只有 60 次, 同一出口的几台构建机很快用完, 用完后的回应里
没有这个字段, 也会报同样的错. 一次 Windows 构建就停在这里; 本机同时查 API 得到的是 rate limit, 所以推断原因是限流, 不是发布真的可变 (没在构建机上核实). 0.1.5 已撤回. 0.1.4 不查 API, 直接下载并按包里写死的
SHA-256 校验, 所以根包在 Windows MSVC (x86_64) 上直接依赖 `mach-dxcompiler-rs = "=0.1.4"` (wgpu-hal 30 要求 `^0.1.4`, 合得上),
把它钉住. acdev 不提交 `Cargo.lock`, CI 每次 `cargo update`, 不钉就会解析到最新的 0.1.7.

解除条件 (任一): 上游新版不再在构建时匿名调用 GitHub API (或允许带令牌、允许跳过); 或预编译的 DXC 放到自己的下载源, 由环境变量指给它;
解除时删掉根 `Cargo.toml` 里这一项和本节. 锁文件不入库, 所以靠 `Cargo.toml` 里的 `=0.1.4` 把它定住.

## 依赖与 Cargo.lock

- `Cargo.lock` 不入库 (`.gitignore`): 锁文件由每个检出按子模块里的 libacde 自己解析生成; libacde 的直接依赖都写死了版本,
  间接依赖每次重新解析, 要复现一次构建, 记下本仓库的提交 (它钉住了子模块) 即可. 另编的 `crates/acdevd`、`crates/acdev-agent`、`crates/acdevtool` 同样不入库.
- 版本号提交在仓库里: `Cargo.toml` 的 `[workspace.package]` 和 `npm/package.json`. libacde 的版本号归 libacde.
- 升 libacde: 把子模块指到 libacde-next 的新提交, 同时把根 `Cargo.toml` 和 `crates/acdev-agent/Cargo.toml` 里 acde-scene 的 `rev` 对齐到它钉的那个.
- 只升某一个包用 `cargo update -p <包>`; libacde 改了依赖 (Cargo.toml 增删或改版本要求) 后, 本地已有的锁文件跟着 `cargo update -p libacde` (必要时加上新依赖的名字).

## 全局分配器 (`src/main.rs`)

| 平台 | Rust 的全局分配器 | 为什么 |
|---|---|---|
| Linux | jemalloc (`tikv-jemallocator`) | 原有 |
| macOS | libacde 的 `acde::memory::Alloc`: 小于 1 MiB 的交给系统 malloc, 1 MiB 及以上直接 `mach_vm_allocate`, 释放时立刻还给系统 | 系统的 xzone malloc 把释放掉的大块留着 (`vmmap` 里 `MALLOC_LARGE (empty)`, 算进 footprint), 页面 ⇄ 后端的大块请求 / 响应跑久了多出几百 MB |
| Windows | 系统 (`System`) | 没改 |

V8 的 ArrayBuffer 在 macOS 上也按同样的规则分配, 那部分在 libacde 里 (建 isolate 时设), 不归这里管. 机制、代价和测量见 libacde 的
`docs/agents/runtime/architecture.md`「大块内存 (macOS)」. macOS 上也换 jemalloc 不行: jemalloc 在 macOS 上没有后台线程, 脏页只在分配器再被调用时才按
`dirty_decay_ms` 归还, 进程一闲下来就一直留着, 和要解决的问题一样.
