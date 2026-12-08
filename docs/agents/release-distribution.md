# 构建与分发

> CLI 相关路径相对 `npm/`, 安装器在仓库根 `scripts/`。

发布由 GitHub Actions 的 `.github/workflows/release.yaml` 做 (#14, 见下「发布工作流」). 下面记的是打包脚本 (`npm/scripts/dist.ts`、
`scripts/release/pack.sh`)、上传脚本 (`scripts/release/publish.sh`)、安装器 (`scripts/release/install.sh`、`scripts/release/install.ps1`)、
发布检查 (`scripts/release/release-guard.ts`) 和安装后的目录布局.

## 发布工作流 (`.github/workflows/release.yaml`)

- 只在推送版本标签 `vX.Y.Z` 时构建并发布。默认分支在两台自托管机运行 nextest 与文档测试；仓库的其他分支和 PR 在 Linux x64 测试。所有外部 fork 的 Actions 运行都由维护者审核后批准。macOS runner 只测默认分支。
- **plan** 在 `dopame-linux-x64` 上确认标签提交属于默认分支、标签等于两个项目清单中的版本，并解析四份 Cargo 锁。矩阵使用同一套锁和 `--locked`，同一次发布的重试沿用已经保存的锁。
- **build** 编译五个宿主目标，单格失败时其余目标继续。x86_64 产物在 `dopame-linux-x64`：Linux 用 Ubuntu 24.04 x64 sysroot，Windows 交叉编译用 cargo-xwin 和 MSVC SDK，Intel macOS 用 cargo-zigbuild、Zig 和 macOS SDK。
  ARM64 产物在 `dopame-mac-arm64`：macOS 原生编译，Linux 用 Clang、LLD 和 Ubuntu 24.04 ARM64 sysroot 交叉编译。两格 Linux 各自交出同架构的静态 musl 客户机程序 `acdevd` 和 `acdev-agent`。每次交付核对产物架构，Linux 宿主二进制最多要求 glibc 2.39。
  runner 管理员将 sysroot 与 SDK 放在 `$XDG_CACHE_HOME/acdev-ci/toolchains`（默认 `~/.cache/acdev-ci/toolchains`）。构建前置检查、目录名与使用方式见 `scripts/release/build-target.sh`。Rust 版本在工作流内配置，macOS 部署目标为 11.0。
- 每台机器持久化 Cargo 下载、Rust 工具链、测试与 dist 产物、esbuild 归档和 sccache。esbuild 从锁核对 SHA-512。同一次标签运行重试可复用完整且通过检查的 artifact，Linux x64 CLI smoke 和发布检查照跑。不同标签沿用 runner 本地缓存。
- **publish** 在五个目标全部成功后由 `dopame-linux-x64` 执行： 用标签提交里的脚本打包与上传。`pack.sh` 把各平台程序打成归档，
  `dist.ts --runtime` 放进版本目录并写
  `SHA256SUMS`、`latest`、`latest.json`; 从归档拼出 `bin/acdev` 和 `libexec/acde` 后起 CLI (`acdev help`), 本次构建的 `acde run` 执行 `release-guard.ts` 查五个平台; 最后 `publish.sh` 上传.
  只有上传那一步拿 R2 的密钥 (secrets `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`, 变量 `R2_BUCKET`). 同一时间只跑一个发布 (`concurrency: release`).
- **`scripts/release/pack.sh VERSION BUILT OUT`**: `BUILT` 里每个 `<triple>/` 的 `acde[.exe]`、`acdevtool[.exe]` 各打一个 `acdevrt-<triple>`、
  `acdevtools-<triple>` (格式按 triple, 见下「压缩格式」), `BUILT/vm/` 的四个客户机程序打成 `acdev-guest-<版本>.tar.gz`; ustar、属主 0、
  权限 755、时间 2000-01-01, 同样的程序得到同样的字节. 本地构建的输出目录 (`<triple>/`、`vm/`) 也直接能用.
- **`scripts/release/publish.sh RELEASE`** (R2 的 S3 接口, curl `--aws-sigv4 'aws:amz:auto:s3'`, 密钥经 stdin 给 `curl -K -`, 不上命令行; 同旧 acdev 的发布工作流):
  0. 上传前先核对 `latest.json` 的 `installers` 是这次 `install.sh`、`install.ps1` 的 SHA-256, 不是就什么都不传 (acdev update 只跑对得上的安装器).
  1. 读桶里的 `agentcomputer/acdev/latest`: 要发的版本不比它新就拒绝. `latest` 指过的版本 (现在的和更早的) 一律不覆盖; 比它新、还没当过 latest 的版本可以整体替换.
  2. 按 `SHA256SUMS` 上传版本目录的文件，最后上传 `SHA256SUMS`。用 ListObjectsV2 列出并删除版本目录中本次发布未包含的对象。
  3. 清理后从桶里逐个读回归档和 `SHA256SUMS`，核对内容和 SHA-256。
  4. 然后才是根上的文件: `install.sh`、`install.ps1`、`install.md`、`latest.json`, 最后 `latest`, 每个读回核对.
  单个 PUT 传整个文件: R2 的 S3 单次上传上限是 5 GiB 少 5 MiB (Cloudflare R2 文档「Limits」), 运行时最大的约 180 MB; wrangler 的 300 MiB 上限与此无关.
  版本目录的文件 `Cache-Control: public, max-age=3600` (还没当过 latest 时可能被替换), 根上的文件 `public, max-age=0, must-revalidate`.

一次发布、一个版本号, 把五个平台的 `acdevrt-<triple>` (运行时)、`acdevtools-<triple>` (宿主小工具 `acdevtool`)、客户机程序
`acdev-guest-<版本>.tar.gz` (两个架构的 acdevd 和客户机代理)、SDK `acde-api-<版本>.tar.gz`、`acdev` 命令行和安装器一起放进
`dl.0x00.community/agentcomputer/acdev/<版本>/`. 版本号是提交在仓库里的那个: `Cargo.toml` 的 `[workspace.package]` (crates/hostwin 跟着走) 和
`npm/package.json`, 两处必须一样. libacde 和它的 `acde-scene` 等小包保留自己的版本号 (blitz 要的是 `acde-scene` 0.1).
升号时改两份清单，并运行 `python3 scripts/cli/package-assets.py` 重生成内嵌 SDK 的版本，再用 `--check` 核对。把清单与新归档放进同一个发布提交 (`chore(release): <版本>`)。 `acdev --version` 打印的是这个版本号 (`acde::program_version`).
SDK 随 acdev 一起发, 版本号也是 acdev 的: `dist.ts --sdk <版本>` 把它写进两份 SDK 拷贝 (命令行包里的 `lib/acde-api` 和
`acde-api-<版本>.tar.gz`) 的 `package.json`, 源码里的 `vendor/libacde-next/acde-api` 不动; 工程里的 SDK 拷贝和 acdev 带的版本号不同时
`acdev check` 提示更新, 靠的就是它每版都变. 页面资源和启动器已嵌进 acde 二进制, 没有单独的 `acde-host` 包和 `libexec/app`.
TLS 的加密底层是 ring, 不是 aws-lc: aws-lc-sys 在 Windows x86_64 上要 NASM, 每个平台都多编一个大 C 库; ring 的 Windows 汇编是预生成好的.

## 分发 (仓库根 `scripts/release/install.sh`, `scripts/release/install.ps1`, `npm/scripts/dist.ts`)

两种装法: 安装器 (下面说的这一种) 把 acdev 和同一次发布的调试运行时 acdev runtime 一起装, 不经 npm, 不要 root, 不带也不下载 bun / Node. 下载地址 `ACDEV_DIST`
(默认 `Pkgs.ACDEV`), 两个脚本开头各一处, 末尾的 `/` 去掉. 地址只有一处: `src/pkgs.ts` 的 `Pkgs.BASE`
(`https://dl.0x00.community`), `Doctor.DIST`、`Sdk.DIST`、测试都引用它; 脚本不能 import,
`scripts/dist.ts` 打包前核对两个脚本的默认值, 不一致就失败 (`test/release/pkgs.test.ts` 也查). 前缀 `agentcomputer/acdev/`: `agentcomputer/acdev/install.sh`、
`agentcomputer/acdev/install.ps1`、`agentcomputer/acdev/install.md` (给 agent 读的安装步骤, 见 `skills.md`)、`agentcomputer/acdev/latest`、`agentcomputer/acdev/latest.json`, 和版本目录 `agentcomputer/acdev/<版本>/`:
`SHA256SUMS` (下面每个文件一行)、`acdev-<版本>.tar.gz` (命令行, 一个通用包)、`acde-api-<版本>.tar.gz` (SDK, `package/` 布局, 只有类型
声明, 工程的 `@acde/api` 指向它)、`acdevrt-<triple>.tar.zst` (Linux, `zstd -3`; macOS `.tar.xz`, Windows `.tar.gz`, 见下文「压缩格式」; 里面只有 `acde[.exe]`)、
`acdev-guest-<版本>.tar.gz` (`acdevd-x86_64`、`acdevd-aarch64`: 装进客户机的设备守护进程; `acdev-agent-x86_64`、`acdev-agent-aarch64`: 客户机代理, 见 `docs/agents/agent.md`; 都是静态 musl, 和宿主平台无关)、
`acdevtools-<triple>.tar.zst` (格式同 `acdevrt`, 里面只有 `acdevtool[.exe]`, 每个平台都有). `acdevtool` 是 `crates/acdevtool` 的一个程序, 两个子命令:
`relay SOCKET` (Windows 上命令行经它连 QMP 和客户机代理的 Unix 套接字) 和 `view` (客户机窗口, 见 `viewer.md`; 只在 unix 上编进去, 命令行目前只在 Linux 上用). 官网 `https://dopame.ai/install.*` 指向这里. 本地托管目录就是
dist.ts 的 `--out`: `install.sh`、`install.ps1`、`install.md`、`latest` (版本号)、`latest.json` (`{version, tag, commit, sdk, base, files, installers}`: 版本号、发版标签 `v<版本>`、打包所用的 acdev 提交 (完整 sha; 默认取检出的 `git rev-parse HEAD`, 不是 git 检出时用 `--commit <sha>` 给出, 两者都没有就在打包前失败)、SDK 版本号、版本目录的地址 `Pkgs.ACDEV/<版本>/`、版本目录里的全部文件, 和根上 `install.sh`、`install.ps1` 的 SHA-256 (`installers`, 只这两个键; acdev update 靠它核对安装器); `release-guard.ts` 核对版本、标签、提交的格式、地址、文件和 `installers`) 和上面的版本目录.

**托管**: 下载站是 Cloudflare R2 的桶 `dl-0x00` (账号 `08a4be188a15a094c20569deaf38a2a5`), 经 `https://dl.0x00.community` 公开, 没有目录列表, 所以安装器和命令行只按 `latest`、`latest.json`、`SHA256SUMS` 里写明的路径取文件. 发版把 dist.ts 的 `--out` 目录按原路径传进这个桶 (`publish.sh`, 见上「发布工作流」). wrangler 的 `r2 object put` 一次最多传 300 MiB; `publish.sh` 走 S3 接口, 单次上限约 5 GiB. 旧地址 `https://pkgs.dopame.ai` 路径相同, 暂时仍可用.

**运行时**: 命令行、调试运行时、页面资源和 SDK 是同一次发布, 同一个版本号, 都在 `agentcomputer/acdev/<版本>/` 里, 由同一份 `SHA256SUMS`
校验. 安装器 (含 `--version` / `-Version`) 取 `acdev-<版本>.tar.gz`、`acdevrt-<triple>` (按 SHA256SUMS 里列的: `.tar.zst`, 否则 `.tar.xz`; Windows `.tar.gz`), 再取 SHA256SUMS 里
列着的 `acdev-guest-<版本>.tar.gz`、`acdevtools-<triple>` (和旧版本才有的 `acde-host-<版本>.tar.gz`), 都校验后才落位: 运行时放成
`libexec/acde[.exe]`, guest 和 tools 包里的程序原样放进 `libexec/` (`libexec/acdevd-x86_64`、`libexec/acdevd-aarch64`、`libexec/acdevtool[.exe]`), 旧版本的 `app/` 放成 `libexec/app/`. 命令行找它们: `crateBinary` (`npm/src/vm/binary.ts`) 先看环境变量 (`ACDEV_DEVD`、
`ACDEVTOOL`), 再看安装目录的 `libexec/<名字>` (launcher 的 `libexecBeside`; acdevd 按客户机架构取 `acdevd-<x86_64|aarch64>`),
再看检出的构建产物. 0.0.9 及更早的版本是
命令行和 acdert 分开发的 (版本目录里有 `acdert-version`), 现在的安装器不装它们, 提示去掉 `--version` 装最新的. 没有这个平台的构建 (报出有哪些
平台)、下载或校验失败, 都在动安装目录之前失败, 之前装的版本和 `current` 照旧. Dopame 桌面包不随 acdev 安装.

装好后一个版本目录 (`versions/<版本>`; 归档里的顶层目录 `acdev-<版本>/` 加上安装器放的两项) 是:

```
bin/acdev, bin/acdev.cmd           开发者入口, 转发到 acde cli
bin/acde (Windows: bin/acde.exe)    Unix 相对符号链接和 Windows 硬链接，均指向下面的运行时
libexec/acde[.exe]                 安装器从宿主平台的 runtime 归档放入
libexec/acdevtool[.exe]            宿主工具
libexec/acdevd-*, acdev-agent-*    客户机守护进程与代理
lib/acdev/templates/              原生 new 使用的工程模板
lib/acdev/skills/                 随包分发的 agent skill
lib/acde-api/                     @acde/api 声明、清单及许可证
LICENSE                           CLI 许可证
```

从仓库根运行 `acde run npm/scripts/dist.ts`。安装后的 CLI 也可用 `acdev run npm/scripts/dist.ts`。打包只需要可执行脚本的原生运行时、Python 3、发布用的 launcher、资源和 SDK 子模块。它直接写归档, 无需安装 npm 依赖或构建 JS bundle。

- `--api <目录>` 默认取 `vendor/libacde-next/acde-api`, 必须有名为 `@acde/api` 的清单和 `src/index.d.ts`。`--sdk <版本>` 覆盖归档里的 SDK 版本。`--version <版本>` 覆盖 CLI 版本。`--commit <完整 SHA>` 默认取检出的 HEAD。`--out <目录>` 默认是 `npm/.dist`。`--runtime <目录>` 把已打好的平台和客户机归档加入版本目录和 `SHA256SUMS`。
- 2.0 的分发接口是 `acdev` 命令。1.x 的 JS CLI、`acdev/launcher`、`acdev/driver` 和 `acdev/test` 包导出已退役。
- 写归档之前校验 skill、安装地址和整棵 CLI 暂存树 (含内嵌 SDK)。`scripts/release/guard-acde.mjs` 的 `shipLeaks` 使用 `npm/scripts/shipped-rules.mjs` 的共享规则检查源码、source map、符号链接、密钥模式和构建机路径。发布工作流还须检查带所有平台附件的完整发布目录。
- **压缩格式** (目标是全换 zstd -3, 先换了不伤安装的部分): Linux 的 `acdevrt-*`、`acdevtools-*` 是 `.tar.zst` (`zstd -T0 -3`, 多线程输出和线程数无关);
  macOS 的仍是 `.tar.xz` (macOS 自带的 bsdtar 3.5.3 / libarchive 3.7.4 没有 libzstd, 解 `.tar.zst` 要调外部 `zstd`, 普通 Mac 上没有; 本机 macOS 27.2 验过);
  Windows 的仍是 `.tar.gz` (Windows 10 自带的 `tar.exe` 是 bsdtar 3.5.2, 只有 zlib, 不认 xz 也不认 zstd; Windows 11 较新的版本带 libzstd, 但不是每台都有);
  两个平台都用的命令行 `acdev-<版本>.tar.gz` 和 `acdev-guest-<版本>.tar.gz` 因此仍是 gzip; SDK `acde-api-<版本>.tar.gz` 必须是 gzip (包管理器按 URL 装 tarball, 只认 gzip).
  格式按 triple 定, `scripts/release/release-guard.ts` 和测试按同一规则取名 (`shipped.ts` 的 `compression` 给出 tar 的压缩参数).
- **install.sh** (sh / dash / `bash --posix`): 认 triple (Rosetta 里按 `sysctl.proc_translated` 换 aarch64; 有 `/lib/ld-musl-*` 是 musl; MSYS 叫去用
  install.ps1), 按 triple 选 `acdevrt-<triple>` (SHA256SUMS 里列着 `.tar.zst` 就取它, 否则 `.tar.xz`; tools 包同理); 解 `.tar.zst` 先用 `zstd` 解到临时目录再 `tar -xf`, 没有 `zstd` 时
  要 tar 自带 libzstd (`tar --version` 里有), 都没有时在下载 acdev runtime 之前就失败并提示装 zstd; 解 `.tar.xz` 要 tar 认 xz: bsdtar (macOS) 自带, GNU tar 调 `xz`,
  两样都没有时同样先失败并提示装 xz / xz-utils; 包里必须有普通文件 `acde`; curl / wget 下载 (`fetch` 取小文件, 不出声;
  `download` 取 acdev 包、acdev runtime、guest 和 tools 包: stderr 是终端时 curl `--progress-bar` / GNU wget `--show-progress` (在临时目录里按文件名下, 进度条标的是文件名),
  不是终端时 (agent、CI) 和 fetch 一样安静; 每个下完校验后一行 `<文件>: <大小>, SHA-256 matches`; 开头先说一行在做什么. 超时: curl
  `--connect-timeout 20 --retry 2 --speed-limit 1024 --speed-time 30` (30 s 不到 1 KB/s 算卡住, 重试两次后失败), wget `-T 30`, GNU wget 再加
  `--tries=3`; BusyBox wget 不认 `--tries` / `--show-progress`, 只用 `-q -T 30 -O`. 进度测试用 `Bun.spawn` 的 `terminal` 开伪终端), shasum / sha256sum / openssl 校验, acdev 和 acdev runtime 都下载校验完、在暂存目录里
  拼好 (`libexec/acde` 和 guest、tools 包里的程序) 才动安装目录, 失败什么都不动. 解进 `$ACDEV_INSTALL` (默认 `~/.acdev`) 的临时目录再改名成
  `versions/<版本>`; `current` 原子换 (`mv -T` / `mv -h`, 退回 `ln -sfn`); `bin` → `current/bin` (相对链接). 换完后清旧版本: 只留这次装的和 `current` 原先指的那个, 其余 `versions/*` 删掉; 还有程序在用的 (Linux 看 `/proc/*/exe`, 再看 `ps -axo command=` 里有没有那个目录) 留着, 说一声下次再删. `install.ps1` 同理: 先把旧版本改名成 `<版本>.old-<guid>` (里面有文件被占用时改名失败, 就留着), 改名成功再删. PATH 上没有且没给 `--no-modify-path` 时按
  `$SHELL` 往 zsh / bash (macOS 加 `.bash_profile`) / fish / `.profile` 的启动文件加一次. sh 一族的那行是
  `case ":$PATH:" in *":$HOME/.acdev/bin:"*) ;; *) export PATH=… ;; esac`: 同时读 `.zprofile` 和 `.zshrc` (登录的交互 zsh) 或 `.profile` 和 `.bashrc`
  的 shell 里也只加一次; 旧版装的不带判断的整行原地换成这行 (`awk` 改写, 写回原文件). 这个终端的 PATH 上没有时, 输出的最后单独一行是
  这个终端里要敲的 `export PATH=…` (fish 是 `fish_add_path`): 装完在原来的终端里敲 `acdev` 是 command not found, 人会漏看夹在中间的提示.
- **install.ps1** (Windows PowerShell 5.1 或 PowerShell 7.2+, 只有 x64): 出错 `throw` 不 `exit` (`irm | iex` 时 `exit` 关掉用户的终端); 参数也可走
  `ACDEV_VERSION` / `ACDEV_NO_MODIFY_PATH`; 用系统的 `tar.exe`. 下载不用 `Invoke-WebRequest` (5.1 上它的进度条每块重画, 下载慢几倍; 关掉进度又一声不吭): `Save-Remote` 用 `System.Net.Http.HttpClient` 流式写文件, 每个异步操作按 250 ms 轮询等 (Ctrl+C 能停),
  30 s 没数据算卡住 (`TimeoutException`), 连接失败、卡住、5xx/408/429、提前断开重试, 共 3 次, 其他 HTTP 错误直接失败 (`HTTP 404`).
  `-Shown` 的下载 (acdev 包、acdev runtime、guest 和 tools 包) 在终端里每 200 ms 一次 `Write-Progress` (标题是文件名, 已下/总量、速度、剩余秒数), 条件是调用方的
  `$ProgressPreference` 不是 `SilentlyContinue` (开头先记下, 再为脚本本身设成静默) 且输出没被重定向; 每个下完校验后一行
  `acdev: <文件>: <大小>, SHA-256 matches`, 和 install.sh 一样. Linux 上的 pwsh 7.4 / 7.6 跑过下载部分 (跳过 Windows 检查); Windows PowerShell 5.1 没在真机上跑过. triple 按 `PROCESSOR_ARCHITECTURE` (WOW64 下看 `PROCESSOR_ARCHITEW6432`):
  `x86_64-pc-windows-msvc` / `aarch64-pc-windows-msvc`, 取 `acdevrt-<triple>.tar.gz` (不用 xz: 安装器只用系统的 `tar.exe`, Windows 10 带的那个不一定认 xz), 用 `tar.exe` 解出 `acde.exe`; 同样先在临时目录拼好整个版本目录 (`libexec\acde.exe` 和 guest、tools 包里的程序) 再换. 同版本已在时整体改名挪开 (`<版本>.old-<guid>`, 改名失败才报「还在运行」), 装好再删,
  删不掉留到下次 (`Remove-Item -Recurse` 遇到占用的文件连 `-ErrorAction Stop` 都不停). `current` 是 junction, 先建 `current.next` 再换. PATH 加
  `current\bin` (`bin` 不做成链接: `acde.cmd` 的 `%~dp0..` 按字面算), 写 `HKCU\Environment` 的 `Path` (`DoNotExpandEnvironmentNames` 读、写回
  `REG_EXPAND_SZ`, 原有的 `%…%` 不展开), 设用户级 `ACDEV_INSTALL` (顺带广播 `WM_SETTINGCHANGE`), 当前会话也加上.
- **launcher**: Unix 和 Windows 入口分别执行 `libexec/acde cli` 和 `libexec\acde.exe cli`, 传递全部参数和退出码。`ACDEV_RUNTIME` 可用于显式指定运行时, `ACDEV_CLI_ROOT` 指向当前版本的 `lib/acdev`。
- musl 的 libacde 在 Alpine 上编 (`-C target-feature=-crt-static`, 动态链接 Alpine 的库).

## acdev update (`src/cli/update.rs`)

原生命令, 不经 JS 脚本 (要终端提问、继承 stdio 跑安装器). 按 `current_exe` (规范化后) 认装法 (`source`):

- 安装器: 程序在 `<根>/versions/<版本>/{bin,libexec}/` 下、旁边有 `lib/acdev`. 最新版看 `$ACDEV_DIST/latest.json` 的 `version`;
  下 `install.sh` (Windows `install.ps1`), SHA-256 和 `latest.json` 的 `installers` 对上才在临时目录里跑
  `sh install.sh --version V --no-modify-path` (Windows `powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -Version V -NoModifyPath`),
  环境给 `ACDEV_DIST` 和 `ACDEV_INSTALL=<根>`: 根从程序路径推出, 不读环境里的 `ACDEV_INSTALL`, 免得装进另一个目录. 指名的版本先查 `$ACDEV_DIST/<V>/SHA256SUMS` 在不在.
  `latest.json` 没有 `installers` (这个字段之前的版本) 就拒绝, 给出手动装一次的命令.
- `cargo install`: `<根>/bin/` 旁的 `.crates.toml` / `.crates2.json` 里有 `"acdev `. 最新版取 crates.io 稀疏索引 (`ACDEV_CRATES_INDEX`, 默认
  `https://index.crates.io/ac/de/acdev`) 里没撤回、不是预发布的最大版本 (2.1.0、2.1.1 只发了 crates.io), 跑 `cargo install --locked --root <根> --version =V acdev`.
- 检出 (`target/` 上一级有 `Cargo.toml`) 和别的布局: 不动, 说怎么更新.

下载用 `curl` (同 `vm/fetch.rs` 的参数, 认 `file://`, 测试用它代替下载站); 404 和 `file://` 找不到算「没有」. 版本比较用 `deno_semver`.
`acdev new`、`check`、`build` 开始前 `update::notice()`: 一天最多一次 (`$XDG_DATA_HOME/acdev/update-check.json`, Windows `%LOCALAPPDATA%\acdev\`, 先写时间再查, 离线也不会每次都查),
curl 最多 1.5 s, 有新版在 stderr 打一行; `CI`、`ACDEV_NO_UPDATE_CHECK=1`、stderr 不是终端、检出或别的布局都不查. 放在命令之前,
是因为 check / build 的脚本以 `acde_sys.exit` (即 `std::process::exit`) 结束, 命令之后的东西不会跑.
测试: 模块里的单元测试 (布局、版本、索引、安装器核对与确认、节流) 和 `npm/test/release/installed.py` 的 `exercise_update` (从本地分发装好后 `--check`、拒绝、篡改的安装器、指名版本、更新到最新).

## crates.io

2.1.0 和 2.1.1 的标签只对应 crates.io 发布, R2 工作流跳过这两个标签. 首次发布时先发工具库 `acdevd`、`acdev-agent` 和 `acdevtool`（其中
`acdev-agent` 依赖 `acdevd`），再发布独立工作区 `crates/cli/Cargo.toml` 的 `acdev-cli`。根工作区发布
`acde-hostwin`、`acdev`，按这个顺序。2.1.1 先发布 `acdev-agent` 0.1.1, 让宿主和客户机都使用 crates.io 的 `acde-wire` 1.2.1.
运行时从 crates.io 解析根清单固定的 libacde 版本. 后续版本复用未变的工具库.
增加 CLI 模板或构建输入时同步检查 `cargo package -p acdev --list`。

用空安装目录运行 `cargo install --locked --root "$prefix" --version '=2.1.1' acdev`，从仓库以外运行安装的程序，
检查 `--version`、应用目录里的 `check`、`run` 执行的模块输出和未捕获异常的退出码。
无 Node/Bun 的源码安装也要通过。

Cargo 安装两个程序到同一 `bin/`：`acdev` 调用旁边的 `acde cli`，`acde` 是运行时。
两者都不需要安装源目录。模板、schema、SDK 和 check 校验器嵌在运行时里。SDK 清单取本次发布版本。
修改模板、SDK 或 validator 输入后，指定锁定版本的 `ACDEV_ESBUILD` 并运行
`python3 scripts/cli/package-assets.py`，提交生成的两份压缩资源。`--check` 校验解压后的内容。

从 Cargo 归档验证本地安装时，把本批的归档都传给 `python3 scripts/release/test-cargo-install.py <acdev.crate> <dependency.crate>...`。
测试从归档构建，并在删除解包目录后验证命令行。
