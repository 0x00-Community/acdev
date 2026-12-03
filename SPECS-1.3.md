# SPECS 1.3

## 1. create-acde npm 包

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

1. 两个二进制都不解析面向用户的命令, 也不打帮助、颜色或下一步提示. 它们的参数和输出是给 `acde` JS 包调用的接口, 不是用户界面.
2. `src/cli/` 整个移出 Rust 根包. `acde` 二进制改名为 `acdev-win`; `src/cli/launcher.rs` 删掉, 不再有叫 `acdev` 的二进制.
3. `acdev-vm` 是新的 `[[bin]]`, 或单独的 crate (待定). 宿主窗口和虚拟机互不依赖.
4. **安装布局**: 两个二进制放在安装目录的 `libexec/` (`libexec/acdev-win[.exe]`、`libexec/acdev-vm[.exe]`), 由 `acde` JS 包去找. 客户机版放在 `libexec/acdev-vm-guest-<x86_64|aarch64>` (代替现在的 `libexec/acdevd-*`), `acdevtool` 位置不变.
5. **acdev-vm 不链接 libacde 主库**: 宿主一侧只管 QEMU、覆盖盘、QMP / guest agent 和 acdevtool, 用不到 V8、渲染和 GPU. 客户机一侧只用 libacde 的小包 `acde-wire`、`acde-scene` (现在 acdev-agent 就是这样用的). 所以建议放成单独的 crate `crates/acdev-vm`, 不做根包的 `[[bin]]`.

### acdev-vm 的进程模型

**客户机和 acdev-vm 是一体的**: 同一个 crate、同一份源码、同一个版本号. 宿主一侧和客户机一侧是同一个程序, 只是拉起的命令不同.

| 角色 | 跑在哪 | 拉起命令 (名字待定) | 谁拉起 |
| --- | --- | --- | --- |
| 管家 | 宿主 | `acdev-vm keep` | `acde vm start` |
| 设备守护进程 (现在的 acdevd) | 客户机, root | `acdev-vm devd` | 客户机的 systemd |
| 开发代理 (现在的 acdev-agent) | 客户机, root | `acdev-vm agent` | 客户机的 systemd |

1. **一体的具体含义**:
   - 宿主版按宿主平台编 (五个目标); 客户机版按 `x86_64` / `aarch64-unknown-linux-musl` 编, 和现在的 acdevd 一样.
   - 两边版本号相同. `crates/acdevd`、`crates/acdev-agent` 并进 `crates/acdev-vm`.
   - 宿主装进客户机之前先比对版本, 对不上就拒绝, 同现在的 acdevd.
2. **管家的生命周期和虚拟机完全一致**:
   - 每个虚拟机一个管家进程. 由它起 QEMU, QEMU 是它的子进程.
   - 客户机重启 (`guest-reset`) 时, 管家用同一条命令行再起 QEMU, 算同一个虚拟机, 管家不退出.
   - QEMU 因关机或其他原因结束时, 管家收尾后退出.
   - 管家被杀或崩溃时, QEMU 跟着结束. 不留没人管的 QEMU.
   - 现在只有 Windows (WHPX) 有看守进程; 改成后**所有平台**都由管家起 QEMU.
3. **acdevtool 的生命周期包在管家里面, 但可以单独开关**:
   - **管家不依赖 acdevtool**: 没有 acdevtool (没装, 或一个都没开) 时, 管家照样能起、能看守、能关虚拟机. 所有不需要窗口的命令 (`status` / `run` / `shell` / `screenshot` / `stop` …) 都能用.
   - **acdevtool 只能经管家开**: `acde vm view` 让管家起 `acdevtool view`, `acde vm start --viewer` 等于起完再开一个. acdevtool 是管家的子进程, 不会比管家活得久.
   - **单独关不影响虚拟机**: 关掉窗口或结束 acdevtool, 只结束它自己, 管家和虚拟机照跑. 之后可以再开.
   - **虚拟机结束时一并收掉**: 管家退出前结束它所有的 acdevtool 子进程.
   - 没装 acdevtool 时, 开窗口的命令报缺 acdevtool 并给出安装办法, 虚拟机不受影响.
   - `acdevtool relay` 是给不会说 Windows AF_UNIX 套接字的 JS 用的. 管家成为唯一入口后, `acde` 只和管家说话, 不再需要 relay; relay 是否保留待定.
4. **管家是虚拟机的唯一入口**:
   - 管家在虚拟机目录里开一个控制套接字 (如 `run/keeper.sock`).
   - `acde vm status` / `run` / `shell` / `stop` / `screenshot` … 都经它办事, 不再各自直连 QEMU 的 QMP 或 acdevd.
   - `stop` 就是请管家关机: 管家关掉 QEMU 和 acdevtool 后退出.
5. **pid 与状态**: 虚拟机在不在跑, 只看管家进程在不在. `run/qemu.pid` 只用来诊断. 现在 Windows 上客户机重启的间隙「`qemu.pid` 不在, 误判没在跑」的问题, 这样就没有了.

### 打包

两个二进制**分别打包**, 各自是独立的下载单元, 可以只装其中一个.

| 包 | 内容 | 按什么分 |
| --- | --- | --- |
| `acdev-win-<triple>` | `acdev-win[.exe]` | 宿主平台 (五个目标) |
| `acdev-vm-<triple>` | 宿主版 `acdev-vm[.exe]` 和 `acdevtool[.exe]` (acdevtool 仍是单独的程序, 可以不用) | 宿主平台 (五个目标) |
| `acdev-guest-<版本>` | 客户机版 `acdev-vm` 的 x86_64 和 aarch64 两份 (代替原来的 `acdevd`、`acdev-agent`) | 客户机架构, 与宿主平台无关; 只有虚拟机用 |

1. `scripts/release/pack.sh` 打出上面三种包.
   - `acdevrt-<triple>` 换成 `acdev-win-<triple>`.
   - `acdevtools-<triple>` 并进 `acdev-vm-<triple>`.
   - `acdev-guest` 改装客户机版 `acdev-vm`.
   - 压缩格式照旧: Linux `.tar.zst`, macOS `.tar.xz`, Windows `.tar.gz`.
2. `SHA256SUMS`、`latest.json` 分别列出两种包. `release-guard.ts` 检查五个平台都各有 `acdev-win` 和 `acdev-vm` 两种包.
3. **安装器** (`install.sh` / `install.ps1`) 默认两种都装, 也可以只装一种 (参数名待定, 如 `--only win|vm`). 只装 `win` 时, 不下载 `acdev-vm` 和 `acdev-guest`.
4. 两种包的版本号相同, 同一次发布产出; `acde` 只认和自己版本配对的二进制.

### 待定

- `acdev-vm` 是否按上面的建议做成单独的 crate `crates/acdev-vm`?
- 三个角色的子命令名 (`keep` / `devd` / `agent`).
- `acdevtool relay` 是否保留 (见上面第 3 条).
- 两个二进制的调用接口: 用命令行参数, 还是 stdin/stdout 上的 JSON?
- 发 crates.io 的包名 (现在是 `acdev`) 要不要变?

## 3. acde: JS 命令行

一句话: `npx acde <命令>` 是唯一的命令行. 所有命令行操作都在这个 JS 包里, 不在 acdev 的 Rust `src/` 里.

### 包

- npm 包名 `acde` (2026-12-03 查过, npm 上还没有), bin 名 `acde`, 公开发布, 许可证 `AGPL-3.0-only`.
- 能用 `npx acde`、`bunx acde`、`pnpm dlx acde` 运行, 也能全局安装.
- 在 Node 和 bun 上都能跑, 最低版本待定.
- 源码位置待定. 候选是把 `npm/` 改成这个包: 那里已有 TS 源码、模板和 skill.

### 命令

下面这些都归 `acde`:

| 命令 | 现在在哪 |
| --- | --- |
| `new` / `check` / `build` / `dev` / `sdk` / `pm` / `run` / `help` / `version` | `src/cli/` (Rust) 和 `npm/src/` (1.x TS) |
| `doctor`: 环境与运行时自检 | `acdev runtime doctor` (`src/doctor.rs`) |
| `vm …`: 虚拟机的各个子命令 | `acdev vm …` (`src/cli/vm/`) |
| 会话命令 (`eval` / `shot` / `inspect` / `act` 等)、`test`、`devtools`、`mcp` | `npm/src/` |

- **拉起哪个二进制, 由 `acde` 决定**: 两个二进制互不调用, 也不互相转发. `acde` 按命令选:

  | 命令 | 拉起 |
  | --- | --- |
  | `dev`、`runtime …`、会话命令 (`eval` / `shot` / `inspect` / `act` …)、`devtools`、`mcp`、`test` | `acdev-win` |
  | `vm …`、`test --vm` | `acdev-vm` |
  | `doctor` | 装了哪个就探测哪个, 两个都装了就两个都探测 |
  | `new` / `check` / `build` / `sdk` / `pm` / `run` / `help` / `version` | 都不拉起, 在 JS 里做完 |

  - 选择表写在 `acde` 里, 只有一处. 新命令加一行就行, 不在二进制里判断.
  - 要的那个二进制没装时: 说明缺的是哪一种 (窗口模拟还是虚拟机模拟), 并给出只补装这一种的安装命令. 退出码非 0, 不退回去用另一个.
- **找二进制**: 两个二进制各有自己的环境变量 (命名待定, 如 `ACDEV_WIN`、`ACDEV_VM`; 现在的 `ACDEV_RUNTIME` 对应 `acdev-win`). 没设时找安装目录的 `libexec/`. 两个分开找, 互不影响.
- **找不到二进制**: 给出安装命令, 不自己下载 (是否自动下载待定).
- **`acde doctor`**:
  - 检查项和修法提示都在 JS 里.
  - 需要 GPU 或窗口的探测时, 调 `acdev-win` 做一次探测, 读它的结构化结果. `src/doctor.rs` 只剩探测这部分.
- 用户可见的输出只用英文, 报错以 `acde:` 开头.

### 对其他部分的影响

- **第 1 节 create-acde**: 改成调 `acde new`. 找不到时可以直接 `npx acde new`, 不再要求先装模拟器.
- **skill、docs**: skill `npm/skills/acdev/` 里的命令写法都换成 `acde …`, 也许改名为 `acde`. `docs/agents/` 跟着改, 包括 `cli-overview.md`、`cli-commands.md`、`acde-doctor.md`、`vm.md`、`release-distribution.md`.
- **ARCH.md**: 改成「JS 命令行 + 两个模拟器二进制」的结构.
- **命名冲突**: 现在运行时二进制叫 `acde`, `cargo install acdev` 会把它放上 PATH, 和 npm 的 `acde` 同名. 第 2 节把它改名为 `acdev-win` 后, 冲突就没有了.
- **测试**: `npm/test/native_cli.rs` 和 `npm/test/commands/*.py` 测的是 Rust 命令行, 要改成测 `acde` JS 包.

### 验收

- `npx acde --help` 列出全部命令, 其中有 `doctor` 和 `vm`.
- `npx acde new my-app --yes && npx acde build my-app` 通过.
- `npx acde dev my-app` 能起 `acdev-win` 窗口.
- `npx acde doctor` 能跑出结果.
- `npx acde vm start --headless` 能起 `acdev-vm`.
- Rust `src/` 里没有面向用户的命令解析.
