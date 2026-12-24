# 构建与分发

> CLI 相关路径相对 `npm/`, 安装器在仓库根 `scripts/`。

发布由 GitHub Actions 的 `.github/workflows/release.yaml` 做 (#14, 见下「发布工作流」). 下面记的是打包脚本 (`npm/scripts/dist.ts`、
`scripts/release/pack.sh`)、上传脚本 (`scripts/release/publish.sh`)、安装器 (`scripts/release/install.sh`、`scripts/release/install.ps1`)、
发布检查 (`scripts/release/release-guard.ts`) 和安装后的目录布局.

## 发布工作流 (`.github/workflows/release.yaml`)

- **触发**: 推送标签 `vX.Y.Z`; 或手动 `workflow_dispatch`, 输入一个已有的标签, 用这个工作流 (默认分支上的) 构建并发布那个标签的提交
  (给工作流出现之前的标签用, 如 v1.2.2). 普通推送和 PR 不跑.
- **plan**: 标签必须是 `vX.Y.Z`, 并且等于那个提交里 `Cargo.toml` 的 `[workspace.package] version` 和 `npm/package.json` 的 `version`, 否则整个流程停下.
- **build** (四个平台各在自己的系统上原生编, 不交叉编译; 一个失败就取消其余, `fail-fast`): `x86_64-unknown-linux-gnu` 在 `ubuntu-24.04`
  (glibc 2.39, 同本地构建), `x86_64-pc-windows-msvc` 在 `windows-2025`, `aarch64-apple-darwin` 在 `macos-15`, `x86_64-apple-darwin` 在
  `macos-15-intel` (GitHub 仍提供的 Intel 镜像; `macos-13` 2025-12 退役, `macos-14` 2026-11-02 退役). 各平台编 `acdev` (`--profile dist`) 和
  `acdevtool` (`--release`), Linux 那一格另编客户机的 `acdevd`、`acdev-agent` (x86_64、aarch64 musl), 按 `<triple>/`、`vm/` 交出 (同本地构建输出的布局).
  缓存: `Swatinem/rust-cache` (按目标分开, 所有 crate 共用一个 `CARGO_TARGET_DIR`) 和 bun 的安装缓存, macOS 按 10 倍计费, 靠它少编依赖.
  macOS 的 `MACOSX_DEPLOYMENT_TARGET` 是 11.0. Rust 版本和 bun 版本写在工作流的 `env` 里.
- **私有依赖**: libacde-next 子模块、它的 blitz 子模块、Cargo 的 git 依赖 acde-scene、acss 都是私有仓库. 工作流用一个只读令牌 (secret
  `RELEASE_DEPS_TOKEN`) 取它们: 检出用它, 另把 `ssh://git@github.com/`、`git@github.com:`、`https://github.com/` 改写成带令牌的 HTTPS 地址
  (`git config --global url.*.insteadOf`), Cargo 照 `.cargo/config.toml` 用 git 命令行取, 也走这条. 不依赖 gitea.
- **publish** (四个都成功才跑): 检出发布的那个提交 (dist.ts、release-guard.ts 用它的), 另检出工作流所在提交的 `scripts/release/`
  (pack.sh、publish.sh 用这一份, 手动重发旧标签时它比那个提交新); `pack.sh` 把各平台程序打成归档, `dist.ts --runtime` 放进版本目录并写
  `SHA256SUMS`、`latest`、`latest.json`; 从归档起 CLI (`--help`、`acdev check`), `release-guard.ts` 查四个平台; 最后 `publish.sh` 上传.
  只有上传那一步拿 R2 的密钥 (secrets `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`, 变量 `R2_BUCKET`). 同一时间只跑一个发布 (`concurrency: release`).
- **链进的 V8** (`release-guard.ts`, #156): 每个 `acdevrt-<triple>` 里的 `acdev[.exe]` 中的 V8 版本串 (`<主>.<次>.<build>.<patch>-rusty`) 要和 `Cargo.lock`
  里 v8 crate 的主版本对得上 (crate `152.2.0` 是 V8 15.2), 对不上或找不到版本串就停下发布. rusty_v8 把静态库放在不带版本的
  `<target>/release/build/gn_out/obj/librusty_v8.a`, 两棵钉不同 V8 的树共用产物目录时会链到对方的库; 链错的运行时平时能跑, 一旦有错误被报告
  (例如一个未处理的 Promise 拒绝) 就以 V8 致命错误退出, 正常流程不报错, e2e 发现不了.
- **`scripts/release/pack.sh VERSION BUILT OUT`**: `BUILT` 里每个 `<triple>/` 的 `acdev[.exe]`、`acdevtool[.exe]` 各打一个 `acdevrt-<triple>`、
  `acdevtools-<triple>` (格式按 triple, 见下「压缩格式」), `BUILT/vm/` 的四个客户机程序打成 `acdev-guest-<版本>.tar.gz`; ustar、属主 0、
  权限 755、时间 2000-01-01, 同样的程序得到同样的字节. 本地构建的输出目录 (`<triple>/`、`vm/`) 也直接能用.
- **`scripts/release/publish.sh RELEASE`** (R2 的 S3 接口, curl `--aws-sigv4 'aws:amz:auto:s3'`, 密钥经 stdin 给 `curl -K -`, 不上命令行; 同旧 acdev 的发布工作流):
  1. 读桶里的 `acdev/latest`: 要发的版本不比它新就拒绝. `latest` 指过的版本 (现在的和更早的) 一律不覆盖; 比它新、还没当过 latest 的版本可以整体替换.
  2. 按 `SHA256SUMS` 逐个 PUT 版本目录的文件, 最后 PUT `SHA256SUMS`, 再逐个读回, 按 `SHA256SUMS` 核对 SHA-256.
  3. 删掉 `acdev/<版本>/` 下这次没有的对象 (以前不完整的上传), 用 ListObjectsV2 列出.
  4. 然后才是根上的文件: `install.sh`、`install.ps1`、`install.md`、`latest.json`, 最后 `latest`, 每个读回核对.
  单个 PUT 传整个文件: R2 的 S3 单次上传上限是 5 GiB 少 5 MiB (Cloudflare R2 文档「Limits」), 运行时最大的约 180 MB; wrangler 的 300 MiB 上限与此无关.
  版本目录的文件 `Cache-Control: public, max-age=3600` (还没当过 latest 时可能被替换), 根上的文件 `public, max-age=0, must-revalidate`.

一次发布、一个版本号, 把四个平台的 `acdevrt-<triple>` (运行时)、`acdevtools-<triple>` (宿主小工具 `acdevtool`)、客户机程序
`acdev-guest-<版本>.tar.gz` (两个架构的 acdevd 和客户机代理)、SDK `acde-api-<版本>.tar.gz`、`acdev` 命令行和安装器一起放进
`dl.0x00.community/acdev/<版本>/`. 版本号是提交在仓库里的那个: `Cargo.toml` 的 `[workspace.package]` (crates/hostwin 跟着走) 和
`npm/package.json`, 两处必须一样. libacde 和它的 `acde-scene` 等小包保留自己的版本号 (blitz 要的是 `acde-scene` 0.1).
发一版先单独提交新版本号 (`chore(release): <版本>`: 两处版本号). `acdev --version` 打印的是这个版本号 (`acde::program_version`).
SDK 随 acdev 一起发, 版本号也是 acdev 的: `dist.ts --sdk <版本>` 把它写进两份 SDK 拷贝 (命令行包里的 `lib/acde-api` 和
`acde-api-<版本>.tar.gz`) 的 `package.json`, 源码里的 `vendor/libacde-next/acde-api` 不动; 工程里的 SDK 拷贝和 acdev 带的版本号不同时
`acdev check` 提示更新, 靠的就是它每版都变. 页面资源和启动器已嵌进 acdev 二进制, 没有单独的 `acde-host` 包和 `libexec/app`.
TLS 的加密底层是 ring, 不是 aws-lc: aws-lc-sys 在 Windows x86_64 上要 NASM, 每个平台都多编一个大 C 库; ring 的 Windows 汇编是预生成好的.

## 分发 (仓库根 `scripts/release/install.sh`, `scripts/release/install.ps1`, `npm/scripts/dist.ts`)

两种装法: 安装器 (下面说的这一种) 把 acdev 和同一次发布的调试运行时 acdev runtime 一起装, 不经 npm, 不要 root, 不带也不下载 bun / Node. 下载地址 `ACDEV_DIST`
(默认 `Pkgs.ACDEV`), 两个脚本开头各一处, 末尾的 `/` 去掉. 地址只有一处: `src/pkgs.ts` 的 `Pkgs.BASE`
(`https://dl.0x00.community`), `Doctor.DIST`、`Sdk.DIST`、测试都引用它; 脚本不能 import,
`scripts/dist.ts` 打包前用 `Pkgs.scriptProblems` 对两个脚本的默认值, 不一致就失败 (`test/release/pkgs.test.ts` 也查). 前缀 `acdev/`: `acdev/install.sh`、
`acdev/install.ps1`、`acdev/install.md` (给 agent 读的安装步骤, 见 `skills.md`)、`acdev/latest`、`acdev/latest.json`, 和版本目录 `acdev/<版本>/`:
`SHA256SUMS` (下面每个文件一行)、`acdev-<版本>.tar.gz` (命令行, 一个通用包)、`acde-api-<版本>.tar.gz` (SDK, `package/` 布局, 只有类型
声明, 工程的 `@acde/api` 指向它)、`acdevrt-<triple>.tar.zst` (Linux, `zstd -3`; macOS `.tar.xz`, Windows `.tar.gz`, 见下文「压缩格式」; 里面只有 `acdev[.exe]`)、
`acdev-guest-<版本>.tar.gz` (`acdevd-x86_64`、`acdevd-aarch64`: 装进客户机的设备守护进程; `acdev-agent-x86_64`、`acdev-agent-aarch64`: 客户机代理, 见 `docs/agents/agent.md`; 都是静态 musl, 和宿主平台无关)、
`acdevtools-<triple>.tar.zst` (格式同 `acdevrt`, 里面只有 `acdevtool[.exe]`, 每个平台都有). `acdevtool` 是 `crates/acdevtool` 的一个程序, 两个子命令:
`relay SOCKET` (Windows 上命令行经它连 QMP 和客户机代理的 Unix 套接字) 和 `view` (客户机窗口, 见 `viewer.md`; 只在 unix 上编进去, 命令行目前只在 Linux 上用). 官网 `https://dopame.ai/install.*` 指向这里. 本地托管目录就是
dist.ts 的 `--out`: `install.sh`、`install.ps1`、`install.md`、`latest` (版本号)、`latest.json` (`{version, tag, commit, sdk, base, files, installers}`; `installers` 是 `install.sh`、`install.ps1` 的 sha256, `acdev update` 跑安装器前核对, `release-guard.ts` 和 `publish-ces.sh` 也核对 (ces-9 起才有, 之前的发布不能被自动升到); 前几项: 版本号、发版标签 `v<版本>`、打包所用的 acdev 提交 (完整 sha; 默认取检出的 `git rev-parse HEAD`, 不是 git 检出时用 `--commit <sha>` 给出, 两者都没有就在打包前失败)、SDK 版本号、版本目录的地址 `Pkgs.ACDEV/<版本>/` 和版本目录里的全部文件; `release-guard.ts` 核对版本、标签、提交的格式、地址和文件; 链进的 V8 见上「链进的 V8」) 和上面的版本目录.

**托管**: 下载站是 Cloudflare R2 的桶 `dl-0x00` (账号 `08a4be188a15a094c20569deaf38a2a5`), 经 `https://dl.0x00.community` 公开, 没有目录列表, 所以安装器和命令行只按 `latest`、`latest.json`、`SHA256SUMS` 里写明的路径取文件. 发版把 dist.ts 的 `--out` 目录按原路径传进这个桶 (`publish.sh`, 见上「发布工作流」). wrangler 的 `r2 object put` 一次最多传 300 MiB; `publish.sh` 走 S3 接口, 单次上限约 5 GiB. 旧地址 `https://pkgs.dopame.ai` 路径相同, 暂时仍可用.

**运行时**: 命令行、调试运行时、页面资源和 SDK 是同一次发布, 同一个版本号, 都在 `acdev/<版本>/` 里, 由同一份 `SHA256SUMS`
校验. 安装器 (含 `--version` / `-Version`) 取 `acdev-<版本>.tar.gz`、`acdevrt-<triple>` (按 SHA256SUMS 里列的: `.tar.zst`, 否则 `.tar.xz`; Windows `.tar.gz`), 再取 SHA256SUMS 里
列着的 `acdev-guest-<版本>.tar.gz`、`acdevtools-<triple>` (和旧版本才有的 `acde-host-<版本>.tar.gz`), 都校验后才落位: 运行时放成
`libexec/acdev[.exe]`, guest 和 tools 包里的程序原样放进 `libexec/` (`libexec/acdevd-x86_64`、`libexec/acdevd-aarch64`、`libexec/acdevtool[.exe]`), 旧版本的 `app/` 放成 `libexec/app/`. 命令行找它们: `crateBinary` (`npm/src/vm/binary.ts`) 先看环境变量 (`ACDEV_DEVD`、
`ACDEVTOOL`), 再看安装目录的 `libexec/<名字>` (launcher 的 `libexecBeside`; acdevd 按客户机架构取 `acdevd-<x86_64|aarch64>`),
再看检出的构建产物. 0.0.9 及更早的版本是
命令行和 acdert 分开发的 (版本目录里有 `acdert-version`), 现在的安装器不装它们, 提示去掉 `--version` 装最新的. 没有这个平台的构建 (报出有哪些
平台)、下载或校验失败, 都在动安装目录之前失败, 之前装的版本和 `current` 照旧. Dopame 桌面包不随 acdev 安装.

装好后一个版本目录 (`versions/<版本>`; 归档里的顶层目录 `acdev-<版本>/` 加上安装器放的两项) 是:

```
bin/acdev            bin/acdev.sh 跑 lib/acdev/dist/cli.js: bun ≥ 1.4 用 bun, 否则 node ≥ 22.3 用 node; 都不行时 bun 太旧提示更新 bun, 否则 node 太旧提示更新 node, 都没有提示装其中一个
bin/acdev.cmd        Windows 的启动器: bin/acdev.cmd (CRLF), 同样的选法和提示; PowerShell 调 .cmd 时经 cmd 会丢掉参数里的双引号; 按 `where bun.exe` / `node.exe` 的完整路径直接调 (yarn 4 跑脚本时 PATH 最前面是它的 `node.cmd` 包装, 不带 `call` 调 .cmd 不会回来, acdev 一声不响地退出 0; `call` 又会把参数里的 % 再展开一次); 跑 CLI 的那一行写成 `endlocal & goto #_undefined_# 2>nul || title %COMSPEC% & "<bun 或 node>" cli.js %*` (npm cmd-shim、yarn 的做法, deno#9873): goto 一个不存在的标签结束批处理, 已经解析好的这一行接着在命令行上下文里跑, 按 Ctrl-C 不问 "Terminate batch job (Y/N)?" (问了答 n 也照样退出, 因为 Ctrl-C 已经停了 node), 退出码照样传回调用方 (这一行必须是文件里最后执行的), 屏幕上可能剩一对 ^C
libexec/acdev[.exe]  安装器放的调试运行时 (不在 acdev 归档里)
libexec/acdevd-x86_64, libexec/acdevd-aarch64   客户机的设备守护进程 (acdev-guest 包)
libexec/acdev-agent-x86_64, libexec/acdev-agent-aarch64   客户机代理 (acdev-guest 包, provision 装进 acdev-guest-tools)
libexec/acdevtool[.exe]   宿主小工具: relay 和 view (acdevtools 包)
lib/runtime-cache   两个启动器记下的选择 (每次起 bun/node 探版本在 Windows 上要 1 s 以上): 第一行是 PATH 上 bun 和 node 的
                    路径 (acde.cmd 再加 %~t 和 %~z), 第二行 (acde.cmd 用 * 隔开) 是选中的运行时. 键对得上、
                    选中的文件还在 (sh 另要求 bun/node 都不比缓存新, -nt) 就直接起它, 否则照旧探测再写; 写不进去不报错. 只在探测通过时写
LICENSE             专有 LICENSE, 归档顶层 (和 lib/acdev/LICENSE 一样)
lib/acdev/           package.json (exports, 与源码仓库不同: 指向 dist)、launcher.mjs (压缩和轻度混淆)、launcher.d.mts、LICENSE、templates/ (用户起步模板, 含 .ts 是正常的)、
                    skills/acdev/ (SKILL.md 和 references/, 原样; `acdev skills` 把它装给 agent)、
                    dist/cli.js、dist/driver/index.js、dist/e2e/index.js (acdev/driver、acdev/test) 和它们共用的 dist/chunk-*.js (压缩和轻度混淆)、dist/types/**/*.d.ts (声明)、
                    dist/lightningcss_node.wasm (lightningcss-wasm 的原样拷贝, 它的 JS 按 import.meta.url 在同目录找它; 见 acde-build.md「无效的 CSS 规则」)
lib/acde-api/       @acde/api 的构建产物 (压缩的 js、d.ts、package.json、config.schema.json; 没有 src/*.ts、test/)
```

- `bun scripts/dist.ts [--api <目录>] [--sdk <版本>] [--version] [--out .dist] [--runtime <目录>]` (`--api` 默认
  `../vendor/libacde-next/acde-api` (子模块里 libacde 的 SDK); 现在对不上: 新的 SDK 只有类型声明, 没有下面要求的 `src/index.js`, 见 libacde 的 `docs/agents/acde-api.md`; 没有 `package.json` 和 `src/index.js`, 或包名不是
  `@acde/api` 时报错; `--sdk` 是 SDK 发出去的版本号, 写进两份拷贝的 `package.json`, 不给时用 `--api` 自己的). 它把 `--api` 打成 `acde-api-<SDK 版本>.tar.gz`, 把 `--runtime` 目录里的文件 (发布时是各平台的
  `acdevrt-<triple>`、`acdevtools-<triple>` 和 `acdev-guest-<版本>` 包) 拷进版本目录, 最后按版本目录里的全部文件写 `SHA256SUMS`. Windows 上打的归档
  没有 unix 的可执行位, 只供 Windows 和测试用 (`.gitattributes` 让 `skills/**`、`bin/acdev.sh` 和仓库根 `scripts/release/` 的 `install.sh`、`install.md` 在 Windows 检出里也是 LF); 发布在 Linux 上打. 归档前检查 (`scripts/shipped.ts` 的 `shipLeaks()`):
  不许有 `lib/acdev/src`、`lib/acdev/test`、`lib/acde-api/test`、`.map`、`sourcesContent`、任何 `.js`/`.mjs`/`.d.ts` 里的 `sourceMappingURL`、
  模板之外的 `.ts` 源码, 也不许有符号链接、点文件、密钥和本机构建路径; 覆盖整个包. 有就不出包. 内容规则不查别人构建好的二进制
  (`THIRD_PARTY_BUILDS`, 现在只有 `CSS_WASM`): 里面是上游 CI 的路径, 不是我们的.
- **轻度混淆** (`javascript-obfuscator` 5.9.0, 精确钉住, 发版前至少两周): 在 `Bun.build` 的 `minify` 之后对 `dist/cli.js`、`dist/driver.js`、
  `dist/test.js`、`launcher.mjs` 做一遍: 标识符改名 (含顶层, `renameGlobals`) 和字符串数组 (base64). 不做控制流平坦化、死代码注入、自我防护
  或调试保护, 不出 sourcemap. 导出名不变 (只改本地绑定, 别名保留). 预加载 `acde-listen.js` 不混淆: `dist.ts` 把它的 JSON 文本 `define` 进去、
  `src/build/listen-bundle.ts` 用 `JSON.parse` 还原, 让它在 bundle 里是普通字符串字面量, `reservedStrings` 留下 `getBuiltinModule`. 预加载的源码
  是压缩后的普通 JS, 写进每个用户应用的后端目录 (混淆它没有保护价值, 它就跑在用户的应用里).
- 压缩: `dist/cli.js`、`dist/driver.js` (target node)、`dist/test.js` (target bun, `bun:test` 留作外部) 和根上的 `launcher.mjs` 都是 `Bun.build` 的
  `minify: true`, 不出 sourcemap. 打完去掉 shebang 和随之加的 `// @bun`: 带它 bun 不转译、按 latin1 读, 非 ASCII 乱码. `acdev/launcher` 留作外部
  (`launcher.mjs` 在包根, `import.meta.url` 仍指对), 运行时按包的 `exports` 自引用. 归档可复现: 混淆固定 `seed`, 打包前把暂存树的时间戳统一为 2000-01-01, 先 `tar -cf` 再用 `zlib.gzipSync` 压 (gzip 头不写时间), 同一提交两次构建字节相同 (`dist.ts` 里的 `OBFUSCATION_SEED`、`pinTimes`). `*.d.ts` 由 TypeScript 从 `src/driver/index.ts` 和
  `src/e2e/index.ts` 生成到 `dist/types/`. 包根的 `package.json` 由 dist.ts 生成, `exports` 指向 dist (源码仓库的 package.json 不变).
- dist 测试 (`test/release/dist.test.ts`) 需要 SDK: 它用 `acde-api` (同上, 对不上).
- **压缩格式** (目标是全换 zstd -3, 先换了不伤安装的部分): Linux 的 `acdevrt-*`、`acdevtools-*` 是 `.tar.zst` (`zstd -T0 -3`, 多线程输出和线程数无关);
  macOS 的仍是 `.tar.xz` (macOS 自带的 bsdtar 3.5.3 / libarchive 3.7.4 没有 libzstd, 解 `.tar.zst` 要调外部 `zstd`, 普通 Mac 上没有; 本机 macOS 27.2 验过);
  Windows 的仍是 `.tar.gz` (Windows 10 自带的 `tar.exe` 是 bsdtar 3.5.2, 只有 zlib, 不认 xz 也不认 zstd; Windows 11 较新的版本带 libzstd, 但不是每台都有);
  两个平台都用的命令行 `acdev-<版本>.tar.gz` 和 `acdev-guest-<版本>.tar.gz` 因此仍是 gzip; SDK `acde-api-<版本>.tar.gz` 必须是 gzip (包管理器按 URL 装 tarball, 只认 gzip).
  格式按 triple 定, `scripts/release/release-guard.ts` 和测试按同一规则取名 (`shipped.ts` 的 `compression` 给出 tar 的压缩参数).
- **install.sh** (sh / dash / `bash --posix`): 认 triple (Rosetta 里按 `sysctl.proc_translated` 换 aarch64; 有 `/lib/ld-musl-*` 是 musl; MSYS 叫去用
  install.ps1), 按 triple 选 `acdevrt-<triple>` (SHA256SUMS 里列着 `.tar.zst` 就取它, 否则 `.tar.xz`; tools 包同理); 解 `.tar.zst` 先用 `zstd` 解到临时目录再 `tar -xf`, 没有 `zstd` 时
  要 tar 自带 libzstd (`tar --version` 里有), 都没有时在下载 acdev runtime 之前就失败并提示装 zstd; 解 `.tar.xz` 要 tar 认 xz: bsdtar (macOS) 自带, GNU tar 调 `xz`,
  两样都没有时同样先失败并提示装 xz / xz-utils; 包里必须有普通文件 `acdev runtime`; curl / wget 下载 (`fetch` 取小文件, 不出声;
  `download` 取 acdev 包、acdev runtime、guest 和 tools 包: stderr 是终端时 curl `--progress-bar` / GNU wget `--show-progress` (在临时目录里按文件名下, 进度条标的是文件名),
  不是终端时 (agent、CI) 和 fetch 一样安静; 每个下完校验后一行 `<文件>: <大小>, SHA-256 matches`; 开头先说一行在做什么. 超时: curl
  `--connect-timeout 20 --retry 2 --speed-limit 1024 --speed-time 30` (30 s 不到 1 KB/s 算卡住, 重试两次后失败), wget `-T 30`, GNU wget 再加
  `--tries=3`; BusyBox wget 不认 `--tries` / `--show-progress`, 只用 `-q -T 30 -O`. 进度测试用 `Bun.spawn` 的 `terminal` 开伪终端), shasum / sha256sum / openssl 校验, acdev 和 acdev runtime 都下载校验完、在暂存目录里
  拼好 (`libexec/acdev` 和 guest、tools 包里的程序) 才动安装目录, 失败什么都不动. 解进 `$ACDEV_INSTALL` (默认 `~/.acdev`) 的临时目录再改名成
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
  `x86_64-pc-windows-msvc` / `aarch64-pc-windows-msvc`, 取 `acdevrt-<triple>.tar.gz` (不用 xz: 安装器只用系统的 `tar.exe`, Windows 10 带的那个不一定认 xz), 用 `tar.exe` 解出 `acdev.exe`; 同样先在临时目录拼好整个版本目录 (`libexec\acdev.exe` 和 guest、tools 包里的程序) 再换. 同版本已在时整体改名挪开 (`<版本>.old-<guid>`, 改名失败才报「还在运行」), 装好再删,
  删不掉留到下次 (`Remove-Item -Recurse` 遇到占用的文件连 `-ErrorAction Stop` 都不停). `current` 是 junction, 先建 `current.next` 再换. PATH 加
  `current\bin` (`bin` 不做成链接: `acde.cmd` 的 `%~dp0..` 按字面算), 写 `HKCU\Environment` 的 `Path` (`DoNotExpandEnvironmentNames` 读、写回
  `REG_EXPAND_SZ`, 原有的 `%…%` 不展开), 设用户级 `ACDEV_INSTALL` (顺带广播 `WM_SETTINGCHANGE`), 当前会话也加上.
- **launcher** (`launcher.mjs`, 只用 `node:` 模块, 类型手写在 `launcher.d.mts`; 源码一律 `import … from 'acdev/launcher'`): `bin/acdev.mjs` (检出用) →
  `run`: `cliRuntime()` 跑 `cliFile()` (`dist/cli.js`, 否则 `src/cli.ts`, 这时 Node 上找 PATH 上的 bun), 环境 `cliEnv`; unix 上 SIGINT、SIGTERM、
  SIGHUP 都转给子进程 (只发给 launcher 的 SIGINT 也要停下 `acdev dev`; 终端 Ctrl+C 时子进程收到两份, `acdev dev` 合并成一次, 见 `acde-dev.md`;
  别的命令要么收到第一份就退, 要么第二份无害), Windows 上 SIGINT 只吞掉 (Ctrl+C 本来就到子进程), 别的不转. 全局装的
  `bin/acdev` 不经它. `requireAcdert()`: `ACDEV_RUNTIME` (设了找不到直接报错), 全局装时安装器放在旁边的
  `libexec/acdev[.exe]` (旧装法是 `bin/acdert[.exe]`; `runtimeBeside` (旧名 `acdertBeside` 留一版), 同一版本目录), 最后 PATH; 检出跑的 acdev 只认 `ACDEV_RUNTIME` 和 PATH. 都没有时报错, 说出安装器该放的位置.
- musl 的 libacde 在 Alpine 上编 (`-C target-feature=-crt-static`, 动态链接 Alpine 的库).

## CES 预发布

`ces` 只接受 bug 修复。此分支的预发布版本格式为 `1.2.3-ces.N`，其中 N 是正整数。同步改 Cargo workspace 和 npm 的版本，从此分支的发布提交打 `ces-N` 标签。`release-ces.yml` 从标签检出，并核对两个版本及提交在 CES 分支的历史中。

Linux x64、Windows x64 和 Intel macOS 由 Linux x64 runner 构建，Linux ARM64 和 macOS ARM64 由 Mac ARM64 runner 构建。公开 libacde 子模块提供 SDK 和清单源码，Cargo 从 crates.io 获取精确的 libacde CES 版本，scene、dirs 和 wire 沿用该版 libacde 对应的公开 crate。只有构建和打包步骤需要公开子模块，不检出嵌套依赖。Cargo 发布前先验证 CES 源码使用的依赖有对应 registry 版本，先发 `acde-hostwin`，再发 `acdev`。两个 crate 的 crates.io Trusted Publisher 都指向 `0x00-Community/acdev` 的 `release-ces.yml`。

R2 在两个 Cargo 包通过发布校验后, 只写 `dl-0x00` 的 `ces/acdev/ces-N/`. 对象存在时校验原内容, 最后提供 `release.json`. 每个平台的 runtime 归档根有 `libacde.json`, 记录锁定构建实际使用的 registry 包名、版本、来源、校验和与 SDK 提交. `release.json` 的 `libacde` 记录同一身份和各 runtime 归档的 SHA-256 (`artifacts`), 供 CES ISO 核对; 构建来源不一致时发布失败. 此渠道使用显式版本，无 `latest`。安装时运行该版本目录下的 `install.sh --version <版本>`，Windows 对应 `install.ps1 -Version <版本>`。可以通过 `ACDEV_INSTALL` 指定独立安装目录。
