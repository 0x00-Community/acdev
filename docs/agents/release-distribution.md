# 构建与分发

> CLI 相关路径相对 `npm/`, 安装器在仓库根 `scripts/`。

发布由 GitHub Actions 的 `.github/workflows/release.yaml` 做 (#14, 见下「发布工作流」). 下面记的是打包脚本 (`npm/scripts/dist.ts`、
`scripts/release/pack.sh`)、上传脚本 (`scripts/release/publish.sh`)、安装器 (`scripts/release/install.sh`、`scripts/release/install.ps1`)、
发布检查 (`scripts/release/release-guard.ts`)、npm 包 (`scripts/release/npm-*.ts`, 见下「npm 包」; 含旧包的弃用) 和命令行归档的目录布局.

## npm 包 (#23, #17 第 2 节「Packaging」)

一次发布 14 个 npm 包, 版本号都是 acde 的 (同 `Cargo.toml`、`npm/package.json`). 包名、平台键、包里程序的路径都取自 `npm/src/binaries/kinds.ts`,
acde 找二进制 (`acde-binaries.md`) 和发版用的是同一份, 两边不会对不上.

| 包 | 内容 | `os` / `cpu` |
| --- | --- | --- |
| `@dopame/acdev-win-<平台>` ×5 | `bin/acdev-win[.exe]` | 平台键 `process.platform-process.arch`: darwin-arm64、darwin-x64、linux-x64、linux-arm64、win32-x64 |
| `@dopame/acdev-vm-<平台>` ×5 | `bin/acdev-vm[.exe]`、`bin/acdevtool[.exe]` | 同上 |
| `@dopame/acdev-vm-guest` | `bin/acdev-vm-x86_64`、`bin/acdev-vm-aarch64` (静态 musl, 装进客户机) | 不限, 和宿主平台无关 |
| `@dopame/acdev-win`、`@dopame/acdev-vm` (伞包) | 没有二进制; `index.js` 导出本机的 `path`、`version`、`platform` (vm 另有 `tool`、`guests`) | 不限 |
| `acde` | 命令行 (`dist.ts --npm` 的目录), `bin` 是 `acde` → `bin/acde-cli.js` | 不限 |

- **依赖**: acde 的 `optionalDependencies` 是五个 acdev-win 平台包, 精确钉住这个版本 (`Finder` 先按平台包名直接找); `@dopame/acdev-win` 也列这五个.
  `@dopame/acdev-vm` 列五个 VM 平台包, 另以 `dependencies` 带上 guest 包. acde 不依赖 VM 的包 (规格: 默认只装窗口模拟).
- **只装本机的那个**: 包管理器按平台包的 `os` / `cpu` 跳过别的平台, 没有 `postinstall`、不下载. 规格只要 `os` / `cpu`, 没写 `libc`:
  Linux 包是 glibc 2.39 的构建, musl 系统上装得上但起不来, acde 查版本时报「will not start」.
- **平台包** 另有 `preferUnplugged: true` (yarn PnP 也把二进制解出来); 所有包都带 `LICENSE`、`publishConfig.access: public`.
- **压缩包**: `scripts/release/tarball.ts` 自己写 ustar + gzip, 和 `npm pack` 一样是 `package/` 布局, 文件名也同 `npm pack` (`dopame-acdev-win-linux-x64-<版本>.tgz`).
  二进制和 `bin/acde-cli.js` 权限 755、其余 644, 属主 0, 时间固定, 同样的输入得到同样的字节; 长路径用 ustar 的 prefix 字段.

### 组装、检查、发布

- **`dist.ts --npm <目录>`**: 把检查过的 `lib/acdev` 暂存树 (打包、混淆、`shipLeaks` 之后) 拷进目录, 加上 `bin/acde-cli.js`, 写 npm 用的 `package.json`
  (`published()` 加 `bin` 和 `optionalDependencies`, 没有 `private`). 源码里的 `npm/package.json` 不变, 检出照旧没有平台包 (`Finder.place` 认检出).
  目录非空且不是 acde 包时拒绝. 还没带 SDK: `Sdk.dir()` 只认安装器的 `lib/` 布局或 `file:` 依赖, 从 npm 装的 acde 跑 `new` / `check` 要等 SDK 上 npm (#17 第 3 节「SDK published on npm」).
- **`scripts/release/npm-packages.ts --version V --built DIR --acde DIR --out DIR [--placeholders]`**: `--built` 是 `build-target.sh` 的输出
  (`<triple>/acdev-win[.exe]`、`acdevtool[.exe]`、`acdev-vm[.exe]`, `vm/acdev-vm-<arch>`), 平台键对 triple 见文件里的 `TARGETS`. 缺一个程序就失败.
  `--out` 里只许有这次的包. `--placeholders` 是演练: 缺的程序换成一个打印 `ACDEV-RELEASE-PLACEHOLDER` 并退出 1 的脚本, 输出里逐个标 `PLACEHOLDER`.
- **`release-guard.ts --npm DIR [--allow-placeholders]`** (`npm-guard.ts` 的 `npmProblems`, 可和 `--dir` 一起给): 读压缩包本身, 不解到盘上. 不合格就退出 1:
  - 少了哪个包 (报出是哪种、哪个平台), 或多了不是这次的包 (版本号不同的文件名也算); 每个包的 `name`、`version` 要对, 许可证 AGPL-3.0-only, 不许 `private`、
    `preinstall` / `install` / `postinstall`, 条目只许 `package/` 下的普通文件和目录.
  - 平台包的 `os` / `cpu` 正好是它的平台, 没有依赖; 程序齐全、可执行, 按文件头 (ELF / Mach-O / PE) 认出的系统和架构就是这个平台的; guest 的程序是没有解释器的静态 ELF.
  - 伞包和 acde 的依赖正好是上面「依赖」说的、钉在这个版本; acde 有 `bin`、`launcher.mjs`、`dist/cli.js`.
  - 占位程序默认算问题; 只有 `--allow-placeholders` 时放过, 并逐个警告 `PLACEHOLDER (dry run only)`.
- **`scripts/release/npm-publish.ts --dir DIR --version V --registry URL --userconfig NPMRC [--npm PATH] [--dry-run] [--allow-placeholders]`**:
  先跑同一份检查, 不过不发. 顺序: 十个平台包和 guest 包, 再两个伞包, 最后 acde; 用户装 acde 时它要的包都已经在了.
  - 每个包先读注册表: 这个版本已有且 `dist.integrity` (sha512) 和本地包相同就跳过 (重跑失败的发布), 不同就停下 (发出去的版本不能改, 只能发新版本).
  - 发完再读回核对 integrity (最多 10 次, 隔 3 s). 预发布版本 (`x.y.z-…`) 用 tag `next`, 其余 `latest`; `--access public`.
  - `--registry`、`--userconfig` 都要明给, 不回落到 `~/.npmrc` 或 npmjs. 占位程序永远不发到 `https://registry.npmjs.org` (`--dry-run` 除外).
  - `--dry-run` 只读注册表、按顺序列出要发的包, 什么也不发.

### 旧包标成弃用 (`scripts/release/npm-deprecate.ts`, #30, #17 第 2 节「Old packages」)

`@dopame` 下以前发过的十个包, 等新包发出去之后用 `npm deprecate` 标成弃用, 每条消息说换成什么 (`retired()`):

| 旧包 | 范围 | 消息指向 |
| --- | --- | --- |
| `@dopame/acdev` (0.1.x, `bin` 也叫 `acde`) | 全部版本 (`@*`) | npm 包 `acde`; 先 `npm uninstall -g @dopame/acdev`, 不然两个 `acde` 命令打架 |
| `@dopame/acdev-<平台>` ×4 (darwin-arm64、darwin-x64、linux-x64、win32-x64) | 全部版本 | `@dopame/acdev-win-<平台>` 和 `@dopame/acdev-vm-<平台>`, 装 `acde` 就带上本机的 acdev-win |
| `@dopame/acde` (0.0.x, `bin` 叫 `acde`) | `<1.3.0` | 同 `@dopame/acdev`; 只标 1.3.0 以下, #17 把 `@dopame/acde` 留作抢不到 `acde` 时的备用名 |
| `@dopame/acde-<平台>` ×4 | 全部版本 | `@dopame/acdev-win-<平台>` |

`@dopame/acde-api` 不在里面: 它是 SDK 的新名字 (#17 第 3 节「SDK published on npm」). npm 的范围算上预发布版本 (`0.0.0-stage` 也标上), 脚本自己的 `isBelow` 同样算.

- **`bun scripts/release/npm-deprecate.ts --userconfig NPMRC [--registry URL] [--npm PATH] [--otp CODE]`** (`--registry` 默认 `https://registry.npmjs.org`):
  先读注册表, `acde` 和所有 `@dopame/acdev-win-<平台>`、`@dopame/acdev-vm-<平台>` 都有了才动手, 缺一个就一个都不标, 报出缺哪些 (先跑 `npm-publish.ts`).
  然后逐个跑 `npm deprecate <包>@<范围> <消息> --registry … --userconfig …` (要 2FA 时 `--otp`), 再读回: 范围里每个版本的 `deprecated` 都是这条消息才算完
  (最多 10 次, 隔 3 s). 都已经是这条消息的跳过, 所以失败后可以整个重跑. `--userconfig` 同 `npm-publish.ts`, 不回落到 `~/.npmrc`.
- `--dry-run` 只读注册表, 列出每个包要标的版本和对应的 `npm deprecate` 命令 (新包还没发时先说缺哪些), 什么也不改; `--print` 不连网, 只打十条命令.
- 测试 `test/release/npm-deprecate.test.ts`: 假注册表和假 npm, 查十个包和消息、范围 (`@dopame/acde` 的 1.3.0 不动)、读回、重跑不再调 npm、新包没发时拒绝、dry run.
  对真注册表只跑过 `--dry-run` (2026-12-07: 十个包都在, 新包都还没发), 没有真的标过.

## 发布工作流 (`.github/workflows/release.yaml`)

- **触发**: 推送标签 `vX.Y.Z` 或手动选择已有标签. 手动勾选 `verify_only` 会构建并检查当前 `main` 的发布归档, 跳过 R2 上传.
- **plan**: 发布标签必须和提交里的 Cargo / npm 版本一致. 普通分支的构建和测试由 `test.yaml` 在两台 runner 上执行.
- **build**: Linux x64、Windows x64 和 Intel macOS 在 `dopame-linux-x64` runner 上构建. ARM64 的 Linux 和 macOS
  在 `dopame-mac-arm64` runner 上构建. `scripts/release/build-target.sh` 用 Ubuntu 24.04 sysroot 构建 Linux, 用
  cargo-xwin 构建 Windows、cargo-zigbuild 构建 Intel macOS. 每个目标另编 `crates/acdev-vm` 的宿主构建 (`built/<triple>/acdev-vm[.exe]`), 两个 Linux 目标各带同架构的 musl 客户机构建 (`built/vm/acdev-vm-<架构>`;
  verify 查它是静态 ELF、文件里的版本行的 target 对).
  参数 `build-target.sh <目标> [build|verify] [--toolchains DIR]`, 工具链缓存默认 `$XDG_CACHE_HOME/acdev-ci/toolchains` (`~/.cache/...`).
- **私有依赖**: runner 自己的 SSH 配置用于检出 Blitz 子模块和 Cargo 的 acde-scene git 依赖.
- **publish** (五个都成功才跑): 检出发布的那个提交 (dist.ts、release-guard.ts 用它的), 另检出工作流所在提交的 `scripts/release/`
  (pack.sh、publish.sh 用这一份, 手动重发旧标签时它比那个提交新); `pack.sh` 把各平台程序打成归档, `dist.ts --runtime` 放进版本目录并写
  `SHA256SUMS`、`latest`、`latest.json`; 从命令行归档起 `bin/acdev` (`--help` 里找 `Usage: acdev <command>`、在一个小工程里 `check`), `release-guard.ts` 查五个平台; 最后 `publish.sh` 上传.
  npm 包的组装、检查、发布 (上面「npm 包」) 还没接进这个工作流.
  只有上传那一步拿 R2 的密钥 (secrets `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`, 变量 `R2_BUCKET`). 同一时间只跑一个发布 (`concurrency: release`).
- **`scripts/release/pack.sh VERSION BUILT OUT`**: `BUILT` 里每个 `<triple>/` 的 `acdev-win[.exe]` 打成 `acdevrt-<triple>`, `acdevtool[.exe]` 和 `acdev-vm[.exe]` 打成
  `acdevtools-<triple>` (格式按 triple, 见下「压缩格式」), `BUILT/vm/` 的两个 acdev-vm 客户机构建打成 `acdev-guest-<版本>.tar.gz`; ustar、属主 0、
  权限 755、时间 2000-01-01, 同样的程序得到同样的字节. 本地构建的输出目录 (`<triple>/`、`vm/`) 也直接能用.
- **`scripts/release/publish.sh RELEASE`** (R2 的 S3 接口, curl `--aws-sigv4 'aws:amz:auto:s3'`, 密钥经 stdin 给 `curl -K -`, 不上命令行; 同旧 acdev 的发布工作流):
  1. 读桶里的 `agentcomputer/acdev/latest`: 要发的版本不比它新就拒绝. `latest` 指过的版本 (现在的和更早的) 一律不覆盖; 比它新、还没当过 latest 的版本可以整体替换.
  2. 按 `SHA256SUMS` 逐个 PUT 版本目录的文件, 最后 PUT `SHA256SUMS`, 再逐个读回, 按 `SHA256SUMS` 核对 SHA-256.
  3. 删掉 `agentcomputer/acdev/<版本>/` 下这次没有的对象 (以前不完整的上传), 用 ListObjectsV2 列出.
  4. 然后才是根上的文件: `install.sh`、`install.ps1`、`install.md`、`latest.json`, 最后 `latest`, 每个读回核对.
  单个 PUT 传整个文件: R2 的 S3 单次上传上限是 5 GiB 少 5 MiB (Cloudflare R2 文档「Limits」), 运行时最大的约 180 MB; wrangler 的 300 MiB 上限与此无关.
  版本目录的文件 `Cache-Control: public, max-age=3600` (还没当过 latest 时可能被替换), 根上的文件 `public, max-age=0, must-revalidate`.

一次发布、一个版本号, 把五个平台的 `acdevrt-<triple>` (acdev-win)、`acdevtools-<triple>` (宿主小工具 `acdevtool` 和 VM 模拟程序 `acdev-vm` 的宿主构建)、客户机程序
`acdev-guest-<版本>.tar.gz` (两个架构的 acdev-vm 客户机构建, 跑成 acdevd 和客户机代理)、SDK `acde-api-<版本>.tar.gz`、命令行归档 `acdev-<版本>.tar.gz` 和安装器一起放进
`dl.0x00.community/agentcomputer/acdev/<版本>/`. 版本号是提交在仓库里的那个: `Cargo.toml` 的 `[workspace.package]` (crates/hostwin 跟着走)、`crates/acdev-vm/Cargo.toml`
(独立工作区, 自己写版本号) 和 `npm/package.json`, 三处必须一样 (发布工作流的 gate 核对). libacde 和它的 `acde-scene` 等小包保留自己的版本号 (blitz 要的是 `acde-scene` 0.1).
发一版先单独提交新版本号 (`chore(release): <版本>`: 三处版本号). `acde --version` 和 `acdev-win --version` (`acde::program_version`) 打印的都是这个版本号.
SDK 随同一次发布, 版本号也是这一个: `dist.ts --sdk <版本>` 把它写进两份 SDK 拷贝 (命令行包里的 `lib/acde-api` 和
`acde-api-<版本>.tar.gz`) 的 `package.json`, 源码里的 `vendor/libacde-next/acde-api` 不动; 工程里的 SDK 拷贝和 acde 带的版本号不同时
`acde check` 提示更新, 靠的就是它每版都变. 页面资源和启动器已嵌进 acdev-win 二进制, 没有单独的 `acde-host` 包和 `libexec/app`.
TLS 的加密底层是 ring, 不是 aws-lc: aws-lc-sys 在 Windows x86_64 上要 NASM, 每个平台都多编一个大 C 库; ring 的 Windows 汇编是预生成好的.

## 分发 (仓库根 `scripts/release/install.sh`, `scripts/release/install.ps1`, `npm/scripts/dist.ts`)

安装器只装 npm 包 acde (见下「install.sh / install.ps1」), 二进制来自 npm 平台包; 下载站上的归档不再有安装器去装, 由 `dist.ts`、`pack.sh` 照旧产出, 发布工作流从命令行归档冒烟测试后上传.
地址只有一处: `src/pkgs.ts` 的 `Pkgs.BASE` (`https://dl.0x00.community`), `Pkgs.ACDEV` 是它下面的 `agentcomputer/acdev`, 客户机镜像的 `Machine.DIST` 是 `agentcomputer/dopameos`;
安装脚本不能 import, 把自己的地址写在用法和提示里. `scripts/dist.ts` 打包前用 `Pkgs.scriptProblems` 查两个脚本: 要用 `npm install -g` 装, 不许提 `~/.acdev`、`SHA256SUMS` 和 `.tar.` 归档
(`test/release/pkgs.test.ts` 也查). 前缀 `agentcomputer/acdev/`: `agentcomputer/acdev/install.sh`、
`agentcomputer/acdev/install.ps1`、`agentcomputer/acdev/install.md` (给 agent 读的安装步骤, 见 `skills.md`)、`agentcomputer/acdev/latest`、`agentcomputer/acdev/latest.json`, 和版本目录 `agentcomputer/acdev/<版本>/`:
`SHA256SUMS` (下面每个文件一行)、`acdev-<版本>.tar.gz` (命令行, 一个通用包)、`acde-api-<版本>.tar.gz` (SDK, `package/` 布局, 只有类型
声明, 工程的 `@acde/api` 指向它)、`acdevrt-<triple>.tar.zst` (Linux, `zstd -3`; macOS `.tar.xz`, Windows `.tar.gz`, 见下文「压缩格式」; 里面只有 `acdev-win[.exe]`)、
`acdev-guest-<版本>.tar.gz` (`acdev-vm-x86_64`、`acdev-vm-aarch64`: acdev-vm 的客户机构建, 在客户机里跑成设备守护进程和客户机代理, 见 `docs/agents/acdev-vm.md`; 都是静态 musl, 和宿主平台无关)、
`acdevtools-<triple>.tar.zst` (格式同 `acdevrt`, 里面是 `acdevtool[.exe]` 和 `acdev-vm[.exe]`, 每个平台都有). `acdevtool` 是 `crates/acdevtool` 的一个程序, 两个子命令:
`relay SOCKET` (Windows 上命令行经它连 QMP 和客户机代理的 Unix 套接字) 和 `view` (客户机窗口, 见 `viewer.md`; 只在 unix 上编进去, 命令行目前只在 Linux 上用). 官网 `https://dopame.ai/install.*` 指向这里. 本地托管目录就是
dist.ts 的 `--out`: `install.sh`、`install.ps1`、`install.md`、`latest` (版本号)、`latest.json` (`{version, tag, commit, sdk, base, files}`: 版本号、发版标签 `v<版本>`、打包所用的 acdev 提交 (完整 sha; 默认取检出的 `git rev-parse HEAD`, 不是 git 检出时用 `--commit <sha>` 给出, 两者都没有就在打包前失败)、SDK 版本号、版本目录的地址 `Pkgs.ACDEV/<版本>/` 和版本目录里的全部文件; `release-guard.ts` 核对版本、标签、提交的格式、地址和文件) 和上面的版本目录.

**托管**: 下载站是 Cloudflare R2 的桶 `dl-0x00` (账号 `08a4be188a15a094c20569deaf38a2a5`), 经 `https://dl.0x00.community` 公开, 没有目录列表, 只能按 `latest`、`latest.json`、`SHA256SUMS` 里写明的路径取文件. 发版把 dist.ts 的 `--out` 目录按原路径传进这个桶 (`publish.sh`, 见上「发布工作流」). wrangler 的 `r2 object put` 一次最多传 300 MiB; `publish.sh` 走 S3 接口, 单次上限约 5 GiB. 旧地址 `https://pkgs.dopame.ai` 路径相同, 暂时仍可用.

**客户机程序**: `acde vm` 的宿主程序 acdev-vm 和装进客户机的 acdev-vm 客户机构建都按 `docs/agents/acdev-vm.md` 找 (参数 `--acdev-vm`、`--guest`, 否则 npm 包
`@dopame/acdev-vm` 带来的 `@dopame/acdev-vm-<平台>` 和 `@dopame/acdev-vm-guest`), 不看 `libexec/`. 只有 acdevtool 还用 `crateBinary` (`npm/src/vm/binary.ts`):
先看 `ACDEVTOOL`, 再看 launcher 的 `libexecBeside` 给的 `libexec/acdevtool`, 最后用检出的构建产物或在检出里 `cargo build`. `libexecBeside` 只在 acde 跑在下面的
命令行归档布局里时给路径 (`lib/acdev` 的上两级), 那是 1.x 安装器摆程序的地方; 现在的归档没有 `libexec/`, 安装器也不再摆, 所以这一步实际找不到; `ACDEVTOOL` 只在用到
acdevtool 时要 (Windows 的转接和调窗口、`--viewer`、`vm view`).
Dopame 桌面包不随 acde 安装.

命令行归档 `acdev-<版本>.tar.gz` 的顶层目录 `acdev-<版本>/` (`dist.ts` 的暂存树; 没有 `libexec/`, 二进制在各自的归档里; `bin/acdev` 只给发布工作流的冒烟测试和 `dist.test.ts` 用) 是:

```
bin/acdev            bin/acdev.sh 跑 lib/acdev/dist/cli.js: bun ≥ 1.4 用 bun, 否则 node ≥ 22.3 用 node; 都不行时 bun 太旧提示更新 bun, 否则 node 太旧提示更新 node, 都没有提示装其中一个
bin/acdev.cmd        Windows 的启动器: bin/acdev.cmd (CRLF), 同样的选法和提示; PowerShell 调 .cmd 时经 cmd 会丢掉参数里的双引号; 按 `where bun.exe` / `node.exe` 的完整路径直接调 (yarn 4 跑脚本时 PATH 最前面是它的 `node.cmd` 包装, 不带 `call` 调 .cmd 不会回来, acdev 一声不响地退出 0; `call` 又会把参数里的 % 再展开一次); 跑 CLI 的那一行写成 `endlocal & goto #_undefined_# 2>nul || title %COMSPEC% & "<bun 或 node>" cli.js %*` (npm cmd-shim、yarn 的做法, deno#9873): goto 一个不存在的标签结束批处理, 已经解析好的这一行接着在命令行上下文里跑, 按 Ctrl-C 不问 "Terminate batch job (Y/N)?" (问了答 n 也照样退出, 因为 Ctrl-C 已经停了 node), 退出码照样传回调用方 (这一行必须是文件里最后执行的), 屏幕上可能剩一对 ^C
lib/runtime-cache   两个启动器记下的选择 (每次起 bun/node 探版本在 Windows 上要 1 s 以上): 第一行是 PATH 上 bun 和 node 的
                    路径 (acdev.cmd 再加 %~t 和 %~z), 第二行 (acdev.cmd 用 * 隔开) 是选中的运行时. 键对得上、
                    选中的文件还在 (sh 另要求 bun/node 都不比缓存新, -nt) 就直接起它, 否则照旧探测再写; 写不进去不报错. 只在探测通过时写
LICENSE             AGPL-3.0-only 全文 (`npm/LICENSE`), 归档顶层 (和 lib/acdev/LICENSE 一样)
lib/acdev/           package.json (exports, 与源码仓库不同: 指向 dist)、launcher.mjs (压缩和轻度混淆)、launcher.d.mts、LICENSE、templates/ (用户起步模板, 含 .ts 是正常的)、
                    skills/acdev/ (SKILL.md 和 references/, 原样; `acde skills` 把它装给 agent)、
                    dist/cli.js、dist/driver/index.js、dist/e2e/index.js (acde/driver、acde/test) 和它们共用的 dist/chunk-*.js (压缩和轻度混淆)、dist/types/**/*.d.ts (声明)、
                    dist/lightningcss_node.wasm (lightningcss-wasm 的原样拷贝, 它的 JS 按 import.meta.url 在同目录找它; 见 acde-build.md「无效的 CSS 规则」)
lib/acde-api/       @acde/api 的构建产物 (压缩的 js、d.ts、package.json、config.schema.json; 没有 src/*.ts、test/)
```

- `bun scripts/dist.ts [--api <目录>] [--sdk <版本>] [--version] [--out .dist] [--runtime <目录>]` (`--api` 默认
  `../vendor/libacde-next/acde-api` (子模块里 libacde 的 SDK); 现在对不上: 新的 SDK 只有类型声明, 没有下面要求的 `src/index.js`, 见 libacde 的 `docs/agents/acde-api.md`; 没有 `package.json` 和 `src/index.js`, 或包名不是
  `@acde/api` 时报错; `--sdk` 是 SDK 发出去的版本号, 写进两份拷贝的 `package.json`, 不给时用 `--api` 自己的). 它把 `--api` 打成 `acde-api-<SDK 版本>.tar.gz`, 把 `--runtime` 目录里的文件 (发布时是各平台的
  `acdevrt-<triple>`、`acdevtools-<triple>` 和 `acdev-guest-<版本>` 包) 拷进版本目录, 最后按版本目录里的全部文件写 `SHA256SUMS`. Windows 上打的归档
  没有 unix 的可执行位, 只供 Windows 和测试用 (`.gitattributes` 让 `skills/**`、`bin/acdev.sh` 和仓库根 `scripts/release/` 的 `install.sh`、`install.md` 在 Windows 检出里也是 LF); 发布在 Linux 上打. 归档前检查 (`scripts/shipped.ts` 的 `shipLeaks()`):
  不许有 `lib/acdev/src`、`lib/acde/test`、`lib/acde-api/test`、`.map`、`sourcesContent`、任何 `.js`/`.mjs`/`.d.ts` 里的 `sourceMappingURL`、
  模板之外的 `.ts` 源码, 也不许有符号链接、点文件、密钥和本机构建路径; 覆盖整个包. 有就不出包. 内容规则不查别人构建好的二进制
  (`THIRD_PARTY_BUILDS`, 现在只有 `CSS_WASM`): 里面是上游 CI 的路径, 不是我们的.
- **轻度混淆** (`javascript-obfuscator` 5.9.0, 精确钉住, 发版前至少两周): 在 `Bun.build` 的 `minify` 之后对 `dist/cli.js`、`dist/driver.js`、
  `dist/test.js`、`launcher.mjs` 做一遍: 标识符改名 (含顶层, `renameGlobals`) 和字符串数组 (base64). 不做控制流平坦化、死代码注入、自我防护
  或调试保护, 不出 sourcemap. 导出名不变 (只改本地绑定, 别名保留). 预加载 `acde-listen.js` 不混淆: `dist.ts` 把它的 JSON 文本 `define` 进去、
  `src/build/listen-bundle.ts` 用 `JSON.parse` 还原, 让它在 bundle 里是普通字符串字面量, `reservedStrings` 留下 `getBuiltinModule`. 预加载的源码
  是压缩后的普通 JS, 写进每个用户应用的后端目录 (混淆它没有保护价值, 它就跑在用户的应用里).
- 压缩: `dist/cli.js`、`dist/driver.js` (target node)、`dist/test.js` (target bun, `bun:test` 留作外部) 和根上的 `launcher.mjs` 都是 `Bun.build` 的
  `minify: true`, 不出 sourcemap. 打完去掉 shebang 和随之加的 `// @bun`: 带它 bun 不转译、按 latin1 读, 非 ASCII 乱码. `acde/launcher` 留作外部
  (`launcher.mjs` 在包根, `import.meta.url` 仍指对), 运行时按包的 `exports` 自引用. 归档可复现: 混淆固定 `seed`, 打包前把暂存树的时间戳统一为 2000-01-01, 先 `tar -cf` 再用 `zlib.gzipSync` 压 (gzip 头不写时间), 同一提交两次构建字节相同 (`dist.ts` 里的 `OBFUSCATION_SEED`、`pinTimes`). `*.d.ts` 由 TypeScript 从 `src/driver/index.ts` 和
  `src/e2e/index.ts` 生成到 `dist/types/`. 包根的 `package.json` 由 dist.ts 生成, `exports` 指向 dist (源码仓库的 package.json 不变).
- dist 测试 (`test/release/dist.test.ts`) 需要 SDK: 它用 `acde-api` (同上, 对不上).
- **压缩格式** (目标是全换 zstd -3, 先换了不伤安装的部分): Linux 的 `acdevrt-*`、`acdevtools-*` 是 `.tar.zst` (`zstd -T0 -3`, 多线程输出和线程数无关);
  macOS 的仍是 `.tar.xz` (macOS 自带的 bsdtar 3.5.3 / libarchive 3.7.4 没有 libzstd, 解 `.tar.zst` 要调外部 `zstd`, 普通 Mac 上没有; 本机 macOS 27.2 验过);
  Windows 的仍是 `.tar.gz` (Windows 10 自带的 `tar.exe` 是 bsdtar 3.5.2, 只有 zlib, 不认 xz 也不认 zstd; Windows 11 较新的版本带 libzstd, 但不是每台都有);
  两个平台都用的命令行 `acdev-<版本>.tar.gz` 和 `acdev-guest-<版本>.tar.gz` 因此仍是 gzip; SDK `acde-api-<版本>.tar.gz` 必须是 gzip (包管理器按 URL 装 tarball, 只认 gzip).
  格式按 triple 定, `scripts/release/release-guard.ts` 和测试按同一规则取名 (`shipped.ts` 的 `compression` 给出 tar 的压缩参数).
- **install.sh / install.ps1** (#27, #17 第 3 节「Install」): 只装 npm 包 `acde`, 不下载任何归档、不建 `~/.acdev`、不用 sudo、不改 shell 启动文件; 二进制由 npm 经 acde 的
  `optionalDependencies` 装. 参数而不是环境变量: `--yes` / `-y` (PowerShell `-Yes`)、`--version X.Y.Z` (`-Version`), 别的参数退出 2. 每步一行 `acde-install: …`.
  - 有 npm (在 PATH 上且 `npm --version` 能跑) 且 `node --version` 至少 22.3 才算有; 太旧当作没有.
  - 没有时: `--yes` 直接装; 否则只在终端里问 `Install Node.js 22.3 or newer now? (Y/n)` (回车算是). 终端的判断是 stdout 是 tty 且能打开 `/dev/tty`, 问和读都走 `/dev/tty`:
    `curl … | sh` 时 stdin 是管道, 照 stdin 判断就永远不问. 不在终端也没 `--yes`: 说怎么手装, 退出 1. 拒绝: `installed nothing`, 退出 1.
  - 装 Node: macOS 有 Homebrew 用 `brew install node` (已装但旧时 `brew upgrade node`), 再把 `$(brew --prefix)/bin` 放进这次的 PATH; 没有 Homebrew 或它失败、以及
    Linux / 其他: fnm (PATH 上有就用, 否则 `curl -fsSL https://fnm.vercel.app/install | bash -s -- --install-dir ~/.local/share/fnm --skip-shell`),
    `fnm install --lts`、`fnm default lts-latest`, `eval "$(fnm env --shell bash)"`, 最后告诉用户新终端要加的 `eval "$(<fnm> env --use-on-cd)"`. 都不行时按 `/etc/os-release`
    给出发行版的命令让用户自己跑 (pacman / dnf / apk / zypper; Debian/Ubuntu 指向 nodejs.org, apt 的版本常常太旧). Windows: `winget install OpenJS.NodeJS.LTS`, 装完从注册表重读
    Machine + User 的 `Path`; 没有 winget 指向 nodejs.org 的安装包, 退出 1.
  - `npm install -g <acde 或 acde@版本>`; 失败且输出里有 `EACCES` / `EPERM` 时不问、不用 sudo, 改成 `--prefix ~/.local` (Windows `%LOCALAPPDATA%\npm`: 规格写的是 `%LOCALAPPDATA%`,
    放进它的 `npm` 子目录免得 npm 的文件铺在它根上); 别的失败照原样报 npm 输出的最后 20 行, 退出 1. 装完跑 `<bin>/acde --version` 确认; bin 不在用户原来的 PATH 上时说要加的那一行.
  - 退出码: 0 装好; 1 没装 (拒绝、不在终端、某一步失败, 说是哪一步和怎么手动完成); 2 参数错.
  - install.ps1 在 `irm | iex` 里不 `exit` (那会关掉用户的终端), 只设 `$LASTEXITCODE`; 作为文件跑 (`-File`) 时 `exit <码>`.
  - 测试: `test/release/install.test.ts` 在临时 PATH (只有假的 node / npm / brew / fnm / curl / uname 和几样系统工具的链接) 和临时 HOME 里跑 install.sh: 问 (Bun 的 `terminal` 开伪终端,
    `cat install.sh | sh` 模拟 `curl | sh`)、`--yes`、不在终端、Node 太旧、Homebrew、fnm、装 Node 失败、EACCES 回退、别的 npm 失败、退出码. 这台机器没有 pwsh, install.ps1 没跑过.
  `Pkgs.scriptProblems` (dist.ts 发布前也查) 只核对两个脚本用 `npm install -g` 装、不提 `~/.acdev`、不碰 `SHA256SUMS` 和 `.tar.` 归档.
- **launcher** (`launcher.mjs`, 只用 `node:` 模块, 类型手写在 `launcher.d.mts`; 源码一律 `import … from 'acde/launcher'`): `bin/acde-cli.js` (检出和 npm 包都是它; 先按 `package.json` 的 `engines` 查 Node / Bun 版本) →
  `run`: `cliRuntime()` 跑 `cliFile()` (`dist/cli.js`, 否则 `src/cli.ts`, 这时 Node 上找 PATH 上的 bun), 环境 `cliEnv`; unix 上 SIGINT、SIGTERM、
  SIGHUP 都转给子进程 (只发给 launcher 的 SIGINT 也要停下 `acde dev`; 终端 Ctrl+C 时子进程收到两份, `acde dev` 合并成一次, 见 `acde-dev.md`;
  别的命令要么收到第一份就退, 要么第二份无害), Windows 上 SIGINT 只吞掉 (Ctrl+C 本来就到子进程), 别的不转. 命令行归档的
  `bin/acdev` 不经它. 找、查模拟器二进制不在 launcher 里, 见 `acde-binaries.md`.
- musl 的 libacde 在 Alpine 上编 (`-C target-feature=-crt-static`, 动态链接 Alpine 的库).
