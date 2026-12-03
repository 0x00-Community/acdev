# SPECS 1.3

## 1. create-acde npm 包

> **保留, 很重要**: `npm create acde` 是新用户的第一个入口, 地位同 create-cloudflare. `acde` 包发布后, 它改成依赖 `acde` 并调 `acde new` (见第 3 节).

源码在 `npm/create-acde/`, 实现说明见 [docs/agents/acde-new.md](docs/agents/acde-new.md) 的「`bun create acde`」一条.

### 目的

`npm create acde` / `bun create acde` / `pnpm create acde` / `yarn create acde` 会从 npm 取 `create-acde` 并运行它的 bin. 这个包让这几条命令都能新建 acde 工程, 效果等同 `acdev new`.

### 包

- 名字 `create-acde`, 公开发在 npm 上, 许可证 `AGPL-3.0-only`, `repository` 指向 `https://github.com/0x00-Community/acdev` (`directory: npm/create-acde`).
- 只发 `index.mjs`, bin 名为 `create-acde`. 不压缩, 不混淆, 没有依赖.
- 在 Node ≥ 18 和 bun 上都能跑.
- 版本号独立于 acdev, 只有 `index.mjs` 变了才发新版. 在 `npm/create-acde/` 里手动执行 `npm publish --access public`.

### 行为

1. **找 acdev**: 先找 `PATH`, 再找 `$ACDEV_INSTALL/bin` (默认 `~/.acdev/bin`). Windows 上认 `acdev.cmd`、`acdev.exe`、`acdev.bat`.
2. **找到了**: 运行 `acdev new <原样的参数…>`, 原样传回退出码.
   - 非 Windows 上把 SIGINT / SIGTERM / SIGHUP 转给子进程.
   - 子进程被 SIGINT 结束时退出码为 3, 被别的信号结束时为 1.
3. **没找到, 在终端里** (stdin 和 stdout 都是 TTY, 且没给 `--yes` / `-y`):
   - 说明 acdev 是什么, 打出安装命令, 再问 `Install acdev now? (Y/n)` (直接回车算同意).
   - 同意就运行官方安装器. 安装成功后再找一次 acdev, 找到就接着做第 2 步.
   - 拒绝, 或安装器失败: 说明什么都没建, 退出码 1.
4. **没找到, 不在终端里**: 在 stderr 打出安装命令, 退出码 1.
5. **安装命令**: `ACDEV_DIST` 默认为 `https://dl.0x00.community/agentcomputer/acdev`.
   - Unix: `curl -fsSL $ACDEV_DIST/install.sh | sh`
   - Windows: `irm $ACDEV_DIST/install.ps1 | iex`
6. **不依赖 npm 上的 acdev**: 工程的 `@acde/api` 写成 acdev 自带 SDK 的路径. 从 bunx / npx 的缓存跑 acdev 会让这个路径指进缓存目录.
7. **包管理器**: 子进程会继承 create 命令设的 `npm_config_user_agent`. 2.0 的 `acdev new` 默认用 `acdev pm`, 不按这个变量选.
8. 输出只用英文, 报错以 `create-acde:` 开头.

### 验收

- `node --check npm/create-acde/index.mjs` 通过.
- `PATH` 上放一个假 acdev: 收到的参数是 `new <参数…>`, 退出码原样传回.
- 没有 acdev 且不在终端里: 打出安装命令, 退出码 1.
- `npm pack --dry-run` 只有 `index.mjs` 和 `package.json`.

## 2. 两个模拟器: acdev-win 和 acdev-vm

一句话: `acdev-win` 是**窗口模拟**的二进制, `acdev-vm` 是**虚拟机模拟**的二进制. 两者都只负责拉起模拟, 不带命令行功能. 命令行全部归 JS 包 `acde` (第 3 节).

### 现状

- 根包构建出两个二进制 (`[[bin]]`):
  - `acde` (`src/main.rs`): 运行时. 它的 `cli` 子命令执行原生命令行 (`src/cli/`).
  - `acdev` (`src/cli/launcher.rs`): 启动器, 执行同目录的 `acde cli <参数…>`.
- 虚拟机是子命令 `acdev vm …`, 实现在 `src/cli/vm/`.
- 自检是 `acdev runtime doctor` (`src/doctor.rs`).

### 目标

| 二进制 | 拉起什么 | 源码 |
| --- | --- | --- |
| `acdev-win` | 窗口模拟: 在宿主桌面上开原生窗口, 跑应用或桌面 (libacde + `crates/hostwin`) | `src/` 去掉 `cli/` 后剩下的部分, 即现在 `acde` 运行时的那部分 |
| `acdev-vm` | 虚拟机模拟: QEMU 里的 Dopame OS 客户机 (KVM / WHPX / HVF), 带客户机里的 acdevd / acdev-agent 和主机侧的 acdevtool | 从 `src/cli/vm/` 里拆出的拉起与管理客户机的部分 |

### 要求

1. 两个二进制的命令行**极度简单**, 严格照 workerd 和 wrangler 的关系 (见下面「二进制的命令行」和第 3 节「对照 workerd / wrangler」).
2. `src/cli/` 整个移出 Rust 根包. `acde` 二进制改名为 `acdev-win`; `src/cli/launcher.rs` 删掉, 不再有叫 `acdev` 的二进制.
3. `acdev-vm` 是新的 `[[bin]]`, 或单独的 crate (待定). 宿主窗口和虚拟机互不依赖.
4. **安装布局**: 二进制在各自的 npm 平台包里 (见下面「打包」), 由 `acde` 从 `node_modules` 解析. 不再有 `~/.acdev` 安装目录和 `libexec/`.
5. **acdev-vm 不链接 libacde 主库**: 宿主一侧只管 QEMU、覆盖盘、QMP / guest agent 和 acdevtool, 用不到 V8、渲染和 GPU. 客户机一侧只用 libacde 的小包 `acde-wire`、`acde-scene` (现在 acdev-agent 就是这样用的). 所以建议放成单独的 crate `crates/acdev-vm`, 不做根包的 `[[bin]]`.

### 二进制的命令行 (照 workerd)

workerd 只有 `workerd serve <配置>`、`workerd --version` 这类最少的命令. 配置由 wrangler / miniflare 生成, workerd 不知道 npm、Node、模板和工程是什么. 两个二进制照这个做.

| 二进制 | 命令 | 说明 |
| --- | --- | --- |
| `acdev-win` | `acdev-win serve [--config-stdin \| <配置文件>] [--control-fd N]` | 按配置起窗口模拟. 配置是 JSON, 由 `acde` 生成, 写明包目录、桌面、窗口大小、无头、存储等 |
| | `acdev-win --version` | 打一行: 版本、契约级别、协议版本、目标平台 |
| `acdev-vm` (宿主) | `acdev-vm keep [--config-stdin \| <配置文件>]` | 看守进程 |
| | `acdev-vm connect <CID> [端口]` | 把标准输入输出接到客户机的开发通道 (vsock; JS 开不了 vsock) |
| | `acdev-vm --version` | 同上 |
| `acdev-vm` (客户机) | `acdev-vm devd` / `acdev-vm agent` | 设备守护进程 / 开发代理, 由客户机的 systemd 拉起 |

1. **二进制里不要有的**:
   - `doctor` 和自检.
   - `check` 和清单校验.
   - `new` 和模板生成.
   - 构建、打包.
   - 任何 Node / npm / 包管理器相关的逻辑 (找 Node、装依赖、读 `package.json`、锁文件).
   - 帮助长文、颜色、下一步提示.
   - 镜像下载、`provision`、QEMU 命令行的拼装.
   - 这些全在 `acde` (JS) 里.
2. **设置走命令行参数, 不走环境变量**: 见第 5 节. 现在由 `ACDE_HEADLESS`、`ACDE_SIZE`、`ACDE_PATH`、`ACDE_STORAGE` 等环境变量控制的, 都改成 `serve` 的参数 (如 `--headless`、`--size 1280x800`、`--package-dir DIR`、`--storage DIR`). 由 `acde` 拼, 二进制只认参数. 参数多到命令行放不下的 (例如一长串包目录), 才用 `--config-stdin`.
3. **就绪与端口**: 照 workerd 的 `--control-fd`. 二进制起好后往控制描述符写一行 JSON, 报告就绪、开的端口 (dev IPC、CDP)、GPU 适配器等. `acde` 读它, 不靠解析日志.
4. **用户直接用的入口**: 只有 `serve` 和 `--version`. `acdev install` 装出的 macOS 应用包, 也以 `acdev-win serve <包内配置>` 启动.
5. 现在 `acdev runtime` 的 `run` / `open` / `desktops` / `sessions` / `applications` / `doctor` 子命令, 都由 `acde` 生成配置调 `serve` 来代替, 或者干脆不要.

### acdev-vm 的进程模型

**客户机和 acdev-vm 是一体的**: 同一个 crate、同一份源码、同一个版本号. 宿主一侧和客户机一侧是同一个程序, 只是拉起的命令不同.

| 角色 | 跑在哪 | 拉起命令 (名字待定) | 谁拉起 |
| --- | --- | --- | --- |
| 看守进程 | 宿主 | `acdev-vm keep` | `acde vm start` |
| 开发通道转接 | 宿主 | `acdev-vm connect` | `acde` (调试器需要 vsock 时) |
| 设备守护进程 (现在的 acdevd) | 客户机, root | `acdev-vm devd` | 客户机的 systemd |
| 开发代理 (现在的 acdev-agent) | 客户机, root | `acdev-vm agent` | 客户机的 systemd |

1. **一体的具体含义**:
   - 宿主版按宿主平台编 (五个目标); 客户机版按 `x86_64` / `aarch64-unknown-linux-musl` 编, 和现在的 acdevd 一样.
   - 两边版本号相同. `crates/acdevd`、`crates/acdev-agent` 并进 `crates/acdev-vm`.
   - 宿主装进客户机之前先比对版本, 对不上就拒绝, 同现在的 acdevd.
2. **虚拟机和操作系统同生共死**:
   - 虚拟机 (QEMU 进程) 和里面的客户机操作系统 (Dopame OS) 是一个生命周期, 没有「QEMU 在跑但系统没了」或反过来的状态.
   - 客户机关机 → QEMU 退出. 不给 `-no-shutdown`, 不留空跑或暂停的 QEMU.
   - QEMU 退出或被杀 → 客户机随之结束.
   - **客户机重启仍是同一台**, 不算结束:
     - KVM / HVF 下, QEMU 在进程内重启客户机, 照旧.
     - WHPX 下 QEMU 会退出, 由看守进程用同一条命令行重起, 也算同一台. 看守进程在重起前写 `run/restarting`, 新 QEMU 起来后删掉.
   - 睡眠 (`wake`) 不是结束, 虚拟机和系统都还在.
   - 「虚拟机结束」只有一种意思: 客户机关机, 或 QEMU 退出且不是 WHPX 下的重启.
   - **客户机的管家是操作系统的一部分**:
     - 管家 (acdes 的 manager) 是 Dopame OS 的特色之一. 它由客户机自己拉起 (开机时由 systemd 起), 跟着操作系统生灭, 所以也和虚拟机同生共死.
     - acdev 一侧 (`acde`、`acdev-vm`、看守进程、acdevd、acdev-agent) 都不负责它: 不起、不停、不重启、不看守它.
     - acdev-agent 只是连到管家的开发钩子上. 管家不依赖 acdev-agent, 没有 acdev-agent 时照常工作.
     - `provision` 可以换上新编的 acdes (管家随 acdes 一起), 但拉起管家仍是客户机自己的事.
3. **生命周期: 虚拟机 (连同操作系统) 最外层, 看守进程、桌面、调试器三者平级且互不相关**

   ```text
   虚拟机 (QEMU) ───────────────────────────────────────────────┐ 最先起, 最后结束
     ├─ 看守进程 ─────────────┐        ┌───────────┐            │ 各自可以随时开、随时关
     ├─ 桌面          ┌───────────┐              ┌──────────┐   │ 互不依赖, 谁也不是谁的父进程
     └─ 调试器   ┌──────┐        ┌─────────────────┐            │ 都不会比虚拟机活得久
   ```

   | 组件 | 是什么 | 进程 |
   | --- | --- | --- |
   | 虚拟机 | QEMU 和里面的客户机 | `acde vm start` 拼好 QEMU 命令行, 以分离进程起 QEMU (Unix 上 `setsid`, Windows 上 `DETACHED_PROCESS`). 它不是任何 acde / acdev-vm 进程的子进程 |
   | 看守进程 | 宿主上看守虚拟机的进程: 等 QEMU 事件, WHPX 下客户机重启时重起 QEMU, 记录状态 | `acdev-vm keep` |
   | 桌面 | 显示客户机桌面的窗口 | `acdevtool view` |
   | 调试器 | 宿主上连客户机开发通道的调试会话 (`acde vm dev`、devtools、`shell` / `run` 的连接) | `acde` / `acdev-vm` 的会话进程 |

   规则:
   - **虚拟机活得最长**: 看守进程、桌面、调试器都要求虚拟机在跑才能开. 它们哪一个结束 (正常关、被杀、崩溃), 虚拟机都照跑.
   - **三者平级、互不相关**:
     - 开或关其中一个, 不影响另外两个.
     - 三者之间没有父子关系, 也不经对方才能工作. 桌面和调试器不经看守进程, 看守进程也不负责开关它们.
     - 每个都能单独开: `acde vm keep` / `acde vm view` / `acde vm dev` 之类, 命令名待定.
   - **虚拟机结束时各自退出**: 三者各自监视虚拟机 (QMP 连接断开、QEMU 进程不在), 发现虚拟机结束就自己收尾退出. 不靠别人来杀.
   - **重启时不退出**: 客户机重启时, 桌面和调试器不退出, 等系统回来后重连. WHPX 下连接会断, 见到 `run/restarting` 就等新 QEMU, 不算虚拟机结束.
   - **看守进程在各平台的地位不同**:
     - KVM / HVF: QEMU 自己处理重启, 看守进程可选, 可以单独开关.
     - WHPX: 没有看守进程, 重启就会让 QEMU 退出, 违反「重启仍是同一台」. 所以 Windows 上看守进程**必需**: 随虚拟机一起起, 不能单独关; 被杀时 `acde vm status` 要报出来.
   - 现在只有 Windows (WHPX) 有看守进程, 而且由它起 QEMU、QEMU 是它的子进程. 改成后 QEMU 不再挂在看守进程下面.
4. **acdevtool**:
   - `acdevtool view` 就是上面的「桌面」, 是可选的: 没装时, 开桌面的命令报缺 acdevtool 并给出安装办法, 虚拟机、看守进程、调试器都不受影响.
   - `acdevtool relay` 是给不会说 Windows AF_UNIX 套接字的 JS 用的. 改成 Windows 上 QEMU 的 QMP 和 guest agent 用回环 TCP 后, JS 能直连, relay 就可以删掉 (待定).
5. **没有唯一入口**: 各组件直接连自己要用的端点, 端点都由虚拟机 (QEMU) 开 (见 ARCH.md「套接字: 由虚拟机本身负责」).
   - 控制虚拟机 (`status` / `stop` / `screenshot` / `wake` …): 由 `acde` (JS) 直接连 QEMU 的 QMP. Unix 上用 Unix 套接字, Windows 上用回环 TCP.
   - 桌面: `acdevtool view` 连 QMP 拿显示.
   - 调试器: `acde` 经开发通道连客户机里的设备守护进程. TCP 或 Unix 转发时直连; vsock 时经 `acdev-vm connect` 转接.
   - 看守进程: 用 QEMU 为它多开的那个 QMP.
   - `stop` 是经 QMP 请虚拟机关机. 看守进程、桌面、调试器看到虚拟机结束, 各自退出.
6. **pid 与状态**:
   - 虚拟机在不在跑, 看 QEMU 本身 (`run/qemu.pid` 和 QMP 能否连上), 不看看守进程.
   - 看守进程、桌面、调试器各记自己的 pid (`run/keeper.pid`、`run/viewer.pid` …), 只用来说明它们开着没有.
   - WHPX 下看守进程重起 QEMU 的间隙会出现「`qemu.pid` 不在」, 那段时间命令要报「正在重启」, 不能报「没在跑」. 看守进程在重起前写一个标记 (如 `run/restarting`).

### 打包

两个二进制**分别打包**, 经 npm 分发, 各自是独立的包, 可以只装其中一个.

| npm 包 (名字待定) | 内容 | 按什么分 |
| --- | --- | --- |
| `@acde/win` | 不含二进制. 用 `optionalDependencies` 列出各平台包, 导出本机二进制的路径和版本 (同 npm 包 `workerd`) | 一个 |
| `@acde/win-<平台>` | `acdev-win[.exe]` | 宿主平台, 五个: `darwin-arm64`、`darwin-x64`、`linux-x64`、`linux-arm64`、`win32-x64` |
| `@acde/vm-<平台>` | 宿主版 `acdev-vm[.exe]` 和 `acdevtool[.exe]` (acdevtool 仍是单独的程序, 可以不用) | 宿主平台, 同上 |
| `@acde/vm-guest` | 客户机版 `acdev-vm` 的 x86_64 和 aarch64 两份 (代替原来的 `acdevd`、`acdev-agent`) | 客户机架构, 与宿主平台无关; 只有虚拟机用 |

1. **分发方式**: 照 esbuild / swc / biome 的做法.
   - 每个平台包在 `package.json` 里写 `os` / `cpu`.
   - `acde` 用 `optionalDependencies` 列出它们, 包管理器只装本机平台那一个.
   - 不用安装脚本 (`postinstall`) 下载.
2. **只装一种**: `acde` 本身只依赖窗口模拟的平台包. 虚拟机的包 (`@acde/vm-<平台>`、`@acde/vm-guest`) 要用户自己加, 或由 `acde vm` 提示安装命令 (具体做法待定).
3. **版本**: 所有平台包和 `acde` 的版本号相同, 同一次发布产出. `acde` 的 `optionalDependencies` 写死这个版本.
4. **发版**: `release.yaml` 构建五个目标后, 发布全部平台包, 最后发 `acde`. `release-guard.ts` 检查每个平台都有两种包.
5. **旧通道**: 下载站 `dl.0x00.community` 和 curl 安装器 (`install.sh` / `install.ps1`) 是否保留, 待定. 保留的话只作没有 npm 时的备用.

### 待定

- `acdev-vm` 是否按上面的建议做成单独的 crate `crates/acdev-vm`?
- 三个角色的子命令名 (`keep` / `devd` / `agent`).
- `acdevtool relay` 是否保留 (见上面第 3 条).
- 「调试器」具体包括哪些会话, 以及看守进程、桌面、调试器各自的开关命令名.
- 两个二进制的调用接口: 用命令行参数, 还是 stdin/stdout 上的 JSON?
- npm 上的作用域和包名 (`@acde` 是否能用; SDK `@acde/api` 现在不发 npm).
- 发 crates.io 的包名 (现在是 `acdev`) 要不要变?

## 3. acde: JS 命令行

一句话: `npx acde <命令>` 是唯一的命令行. 它是 npm 生态里的普通 JS 包, 跑在 Node 和 bun 上. 所有命令行操作都在这个包里, 不在 acdev 的 Rust `src/` 里.

### 包

- npm 包名 `acde` (2026-12-03 查过, npm 上还没有), 公开发布, 许可证 `AGPL-3.0-only`.
- bin 名 `acde`, 入口文件 `acde-cli.js`. 照 wrangler 的 `bin/wrangler.js`, 只做 Node 版本检查后转进命令实现. `npx acde …` 跑的就是它.
- 运行方式: `npx acde`、`bunx acde`、`pnpm dlx acde`, 也可以装进工程的 devDependencies 或全局安装.
- 运行时: 在 Node 和 bun 上跑 (最低版本待定). **不跑在 `acde_sys` 上** (见第 4 节).
- 依赖: 用 npm 生态的包. 构建用工程自己的 Vite 或 bun, 装依赖用用户自己的包管理器 (npm / pnpm / yarn / bun).
- 源码: 以 `npm/src/` 里 1.x 的 TS 命令行为起点 (完整版本在标签 `v1.2.4`, 以及 `f9b3e07d^` 上的 `npm/src/cli.ts`), 包放在 `npm/`.

### 对照 workerd / wrangler

| Cloudflare | acde | 职责 |
| --- | --- | --- |
| `workerd` (C++ 二进制) | `acdev-win`, 以及 `acdev-vm` | 只执行. 命令只有 `serve` 和 `--version` 这一级, 配置从外面给 |
| npm 包 `workerd` + `@cloudflare/workerd-<平台>` | `@acde/win` + `@acde/win-<平台>`, `@acde/vm-<平台>` | 分发二进制: 平台包加 `optionalDependencies`, 导出二进制路径和版本 |
| miniflare (库) | `acde` 里的一层, 先不单独发包 | 生成 `serve` 配置、起二进制、读控制描述符、管端口和重启 |
| wrangler (`bin/wrangler.js`) | `acde` (`acde-cli.js`) | 所有命令: `new` / `dev` / `build` / `check` / `doctor` / `vm` / 会话命令 / `test` / `mcp` … |
| create-cloudflare (`npm create cloudflare`) | `create-acde` (`npm create acde`) | 新建工程, 新用户的第一个入口. 内部调 `acde new` |

几条照搬的规矩:
- wrangler 把 workerd 的版本钉死 (精确版本). `acde` 同样精确钉住二进制包的版本.
- workerd 不读工程文件. 工程、清单、包管理、模板只存在于 JS 一侧.
- 二进制升级跟着 `acde` 发版走. 用户只升级 `acde` 一个包.

### 命令

| 命令 | 来源 |
| --- | --- |
| `new` / `check` / `build` / `dev` / `sdk` / `help` / `version` | 1.x TS (`npm/src/`) |
| `doctor`: 环境与运行时自检 | 1.x `npm/src/doctor.ts`, 加上用探测配置跑 `acdev-win serve` |
| `vm …`: 虚拟机的各个子命令 | 全在 JS: 拼 QEMU 命令行、下载镜像、`provision`、连 QMP. 只有看守进程和 vsock 转接交给 `acdev-vm` |
| 会话命令 (`eval` / `shot` / `inspect` / `act` 等)、`test`、`devtools`、`mcp` | 1.x TS (`npm/src/`) |

2.0 的 `pm` (自己实现的包管理器) 和 `run` (在原生运行时上跑脚本) 不要了, 用户用自己的包管理器和 Node / bun.

### 拉起哪个二进制, 由 `acde` 决定

两个二进制互不调用, 也不互相转发. `acde` 按命令选:

| 命令 | 拉起 |
| --- | --- |
| `dev`、`runtime …`、会话命令 (`eval` / `shot` / `inspect` / `act` …)、`devtools`、`mcp`、`test` | `acdev-win` |
| `vm …`、`test --vm` | `acdev-vm` |
| `doctor` | 装了哪个就探测哪个, 两个都装了就两个都探测 |
| `new` / `check` / `build` / `sdk` / `help` / `version` | 都不拉起, 在 JS 里做完 |

- 选择表写在 `acde` 里, 只有一处. 新命令加一行就行, 不在二进制里判断.
- 要的那个二进制没装时: 说明缺的是哪一种 (窗口模拟还是虚拟机模拟), 并给出只补装这一种的命令. 退出码非 0, 不退回去用另一个.

### 找二进制

1. 先看命令行参数. 两个二进制各有一个 (如 `--acdev-win PATH`、`--acdev-vm PATH`; 代替现在的环境变量 `ACDEV_RUNTIME`), 用来接自己编的二进制.
2. 没设时, 从 `node_modules` 解析本机平台的包 (`require.resolve('@acde/win-<平台>/package.json')`).
3. 两个分开找, 互不影响.

### 检查二进制的版本是否可用

`acde` 每次拉起二进制之前, 先确认它能用、版本对得上. 不能用就不拉起.

1. **问版本**: 跑 `<二进制> --version` (照 `workerd --version`, 只打一行), 从中读出:
   - 版本号
   - 契约级别 (`api-level` / `min-api-level`, 来自 libacde)
   - 与 `acde` 之间的协议版本
   - 目标平台
2. **判断规则**:
   - 来自 npm 平台包的: 版本号必须和 `acde` 完全相同.
   - 由参数指定的 (自己编的): 不要求版本号相同, 但协议版本必须相同. 契约级别必须覆盖工程要的级别.
   - 目标平台必须是本机. 例如 Apple silicon 上不能误用 x64 的包, 除非显式允许 Rosetta.
3. **不能用的情形**, 每种都给出一句原因和修法:
   - 文件不存在
   - 没有执行权限
   - 起不来 (缺动态库、架构不对)
   - 超时
   - 输出解析不了
   - 版本或协议不符
   修法比如: `npm install`、补装某个平台包、改 `--acdev-win` / `--acdev-vm` 参数. 退出码非 0.
4. **工程的 SDK**: 工程 `@acde/api` 的契约级别若高于二进制支持的, `acde check` / `dev` 报出来. 这里沿用 1.x `Sdk.warning` 的思路.
5. **客户机版**: `acde` 把客户机版装进客户机前, 也按同样规则比对. 版本必须和宿主版相同, 对不上就拒绝并说明.
6. **开销**: 结果按「路径 + 修改时间 + 大小」缓存在工程的 `.acde/` 或用户缓存目录里. 二进制没变就不重复问, 避免每条命令都多起一个进程.
7. `acde doctor` 把两个二进制的检查结果都列出来, 包括来源 (npm 包或参数)、版本和契约级别.

### 其他

- **`acde doctor`**:
  - 全部在 JS 里, 二进制没有 `doctor`.
  - 需要 GPU 或窗口的信息时, `acde` 用一份探测配置跑 `acdev-win serve` (无头, 画一帧就退出), 从控制描述符读适配器和结果.
  - `src/doctor.rs` 删掉, 它的检查项搬进 JS.
- 用户可见的输出只用英文, 报错以 `acde:` 开头.

### 对其他部分的影响

- **第 1 节 create-acde**: 保留. 改成依赖 `acde` (精确版本), 直接调它的 `new`, 参数原样转过去. 不再找 acdev、不再提示 curl 安装. 照 create-cloudflare 的做法, 建好后提示 `npx acde dev`.
- **skill、docs**:
  - skill `npm/skills/acdev/` 里的命令写法都换成 `acde …`, 也许改名为 `acde`.
  - `docs/agents/` 跟着改, 包括 `cli-overview.md`、`cli-commands.md`、`acde-doctor.md`、`vm.md`、`release-distribution.md`、`cli-tests.md`.
- **ARCH.md**: 改成「JS 命令行 + 两个模拟器二进制」的结构.
- **命名冲突**: 现在运行时二进制叫 `acde`, 和 npm 的 `acde` 同名. 第 2 节把它改名为 `acdev-win` 后, 冲突就没有了.
- **测试**: 回到 JS 的测试 (1.x 在 `f9b3e07d` 删掉的 `npm/test/build/*` 等), 用 Node 和 bun 两边跑.

### 验收

- `npx acde --help` 列出全部命令, 其中有 `doctor` 和 `vm`.
- 在一台只有 Node、没有任何 acdev 安装的机器上: `npx acde new my-app --yes && cd my-app && npm install && npx acde build` 通过.
- `npx acde dev` 能起 `acdev-win` 窗口.
- `npx acde doctor` 列出二进制的来源、版本和契约级别.
- 用 `--acdev-win` 指向一个版本不符的二进制, `acde dev` 报版本不符, 退出码非 0, 不起窗口.
- 装上虚拟机的包后, `npx acde vm start --headless` 能起 `acdev-vm`.
- Rust `src/` 里没有面向用户的命令解析. `acdev-win --help` 只列 `serve` 和 `--version`.
- 不设任何 `ACDE_*` / `ACDEV_*` 环境变量, `acde dev` 和 `acde vm start` 照常工作.

## 4. 废弃 2.0 原生命令行

一句话: 2.0 把命令行搬进原生运行时、绕开 npm, 这个方向是错的, 整体废弃. acde 本身是 web 栈, 不能抛弃 npm 生态.

### 为什么

- **用户本来就在 npm 生态里**: 用 acde 的人写的是 web 应用, 用的是 npm 上的框架、Vite、TypeScript 和自己的包管理器. 命令行应该是这个生态里的一个普通包, 而不是另起一套.
- **2.0 在重复造轮子**:
  - 自己的包管理器 `acdev pm` 和锁文件 `acde.lock`.
  - 在 `acde_sys` 上跑 JS (`scripts/cli`、`scripts/pm`), 这些脚本在 Node 上跑不了.
  - 不经 npm 的安装器和下载站.
  - 这些都要自己维护, 还和生态对不上.
- **分发更麻烦**: `npx` 不能直接用, 版本要靠安装器配对.

### 要删的 (2.0 从 `917f4ac1` 开始)

| 部分 | 路径 |
| --- | --- |
| 原生命令行 | `src/cli/` 里除 `vm/` 以外的全部 (`dispatch.rs`、`new.rs`、`check.rs`、`build.rs`、`sdk.rs`、`assets.rs`、`arguments.rs`), 以及启动器 `launcher.rs` 和根包的 `[[bin]] acdev` |
| 自己的包管理器 | `src/pm.rs`、`src/pm/`、`scripts/pm/`、`npm/acde.lock` |
| 跑在 `acde_sys` 上的脚本 | `scripts/cli/` (`build.mjs`、`check.ts` / `check.mjs.gz`、`assets.tar.gz` 及其打包脚本) |
| 运行时里的命令行功能 | `src/doctor.rs`, 以及 `src/main.rs` 里除 `serve` / `--version` 以外的子命令 (`run` / `open` / `desktops` / `sessions` / `applications` / `doctor`) |
| 原生测试 | `npm/test/native/`、`npm/test/commands/`、`npm/test/release/`、`npm/test/native_cli.rs`、`[[test]] native_cli`、环境变量 `ACDEV_TEST_NATIVE_CLI` |
| 锁定版本的 esbuild | `scripts/release/esbuild/`、`bootstrap-esbuild.sh`、`ACDEV_ESBUILD*`. 改为 npm 依赖 |
| Cargo 包里的随包资源 | 根 `Cargo.toml` 的 `include` 里的 `scripts/cli/*`、`scripts/pm/install.mjs` 等 |

### 保留并改造的

- **`src/cli/vm/`**: 不删, 改造成 `acdev-vm` (第 2 节). 用户命令的解析搬进 `acde`.
- **运行时** (`src/` 其余部分、`crates/hostwin`): 改名为 `acdev-win` (第 2 节).
- **`npm/src/`**: 1.x TS 命令行, 是 `acde` 的起点. `npm/templates/`、`npm/skills/` 继续用.
- **`create-acde`**: 见第 1 节和第 3 节「对其他部分的影响」.

### 顺序

1. 先让 `acde` JS 包能做 2.0 原生命令行做的全部事情 (第 3 节验收). 再删 2.0 的代码, 中间不留没有命令行可用的窗口期.
2. 删除放在一个提交里. 提交信息写清删了哪些, 以及由什么替代.
3. 发版: `acde` 的第一个版本号待定. 是接着 2.0.7 往上 (如 3.0.0), 还是从 1.x 接续, 需要说明.
4. **AGENTS.md 要改**: 里面多处写着 2.0 的做法, 跟着改掉.
   - 「2.0 的命令由原生 `acde cli` 执行」
   - 「用 `acdev pm lock npm` 更新 `npm/acde.lock`」
   - 「`ACDEV_TEST_NATIVE_CLI=1 cargo nextest …` 跑 CLI 测试」
   - 「测试与发布脚本使用原生运行时」

### 待定

- 已经装了 2.0 的用户怎么迁移: `~/.acdev` 安装目录, 以及 PATH 上的 `acdev`.
- 2.0 写进工程的 `packageManager: acdev pm …` 或 `acde.lock`, 是否要在 `acde check` 里提示迁移.

## 5. 环境变量减到最少

一句话: 能用命令行参数的, 一律用参数, 不用环境变量. 环境变量只留系统和生态约定的那些.

现状见 ARCH.md「环境变量」: 代码里有 84 个 `ACDEV_` / `ACDE_` 变量.

### 规则

1. **我们自己不新增环境变量**. 新设置一律做成参数.
2. **二进制** (`acdev-win`、`acdev-vm`): 不读任何 `ACDE_*` / `ACDEV_*`. 所有设置都由 `acde` 以参数传入.
3. **父子进程之间**: `acde` 起二进制时, 用参数和 `--control-fd` 传信息, 不用环境变量. 现在靠环境变量传的都要改:
   - `ACDE_DEV` (dev IPC 端点)
   - `ACDE_APP_*` (后端身份)
   - `ACDEV_LISTEN_JSON`、`ACDEV_ELECTRON_JSON` 等
4. **`acde` 自己**: 用户可设的都改成参数. 例如:
   - `ACDEV_BUNDLER` → `--bundler`
   - `ACDEV_BROWSER` → `--browser`
   - `ACDEV_DEBUG` → `--debug`
   - `ACDEV_VM_*` → `acde vm start --cpus / --memory / --arch / --transport` 等
   - `ACDEV_QEMU_DIR` → `--qemu-dir`
   - `ACDEV_SDK` → `--sdk`
5. **客户机一侧**: 密钥等经 fw_cfg 或文件传, 不用环境变量.
6. **只保留不是我们定的**:
   - 系统的: `HOME`、`PATH`、`XDG_*`、`TMPDIR`、`DISPLAY`、`WAYLAND_DISPLAY` …
   - 生态约定的: `NO_COLOR`、`FORCE_COLOR`、`CI`、`npm_config_user_agent`
   - systemd 给的: `JOURNAL_STREAM`
7. **测试和发版脚本**: 也改成参数 (例如 `ACDEV_TEST_*` 改成 `acde test` 的参数). 实在需要时, 只在 CI 里用, 不进用户文档.
8. **后端运行时给应用的信息** (应用身份、数据目录): 已经经 `acde:backend` 的 `info` 读, 不再另放环境变量.

### 验收

- 在 `src/`、`crates/`、`npm/` 里, 除第 6 条列出的以外, 搜不到读环境变量的代码.
- skill 的 `env.md` 删掉, 或者只剩第 6 条那几个. 原来的内容并进各命令的参数说明.

### 待定

- `ACDEV_DIST`、`ACDEV_INSTALL` 随 curl 安装器一起去留 (见第 2 节「打包」第 5 条).
