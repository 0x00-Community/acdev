# ARCH: acdev 项目结构

acdev 是 Dopame 的开发仓库, 目标是多平台模拟器. 它由三块组成:

1. 跨平台调试运行时 `acdev runtime` (宿主窗口).
2. 在 QEMU 里跑 Dopame OS 的客户机工具.
3. 开发者命令行 `acdev`.

运行时库是 libacde, 以子模块 `vendor/libacde-next` 引入. 许可证 AGPL-3.0-only.

细节以 `docs/agents/` 为准, 本文只给全局地图. 入口是 [docs/agents/architecture.md](docs/agents/architecture.md) 和 [docs/agents.md](docs/agents.md).

## 总体关系

```text
                 ┌──────────── 开发者 ────────────┐
                 │  acdev <cmd>  /  npm create acde │
                 └───────────────┬─────────────────┘
                                 │
        bin/acdev (src/cli/launcher.rs) ──► libexec/acde cli
                                 │
              ┌──────────────────┼────────────────────────┐
              ▼                  ▼                        ▼
   原生命令 (src/cli/)     JS 脚本 (scripts/cli,    acdev vm (src/cli/vm/)
   new/check/build/sdk/    scripts/pm, npm/src)     QEMU 客户机
   pm/run/runtime                                     │
              │                                       ▼
              ▼                             Dopame OS 客户机
   acdev runtime (src/main.rs)              ├─ acdevd   (crates/acdevd, vsock 守护进程)
   ├─ crates/hostwin  宿主窗口/合成          ├─ acdev-agent (crates/acdev-agent)
   └─ libacde (vendor/libacde-next)          └─ 主机侧 acdevtool (crates/acdevtool:
      V8 · DOM/排版 (Blitz fork) ·               套接字转发、客户机窗口)
      vello/wgpu · acde: 模块 · 存储
```

- **两个二进制, 来自同一个根包** (计划: 命令行全部移到 JS 包 `acde`, Rust 只留窗口模拟 `acdev-win` 和虚拟机模拟 `acdev-vm` 两个二进制, 见 [acdev#17](https://github.com/0x00-Community/acdev/issues/17) 第 2、3 节; 2.0 的原生命令行、`acdev pm` 和 `acde_sys` 脚本整体废弃, 见第 4 节):
  - `acde` (`src/main.rs`): 运行时. 它的 `cli` 子命令执行原生命令行.
  - `acdev` (`src/cli/launcher.rs`): 启动器, 安装后在 `bin/` 下. 它调用 `libexec/acde cli`.
- **与 libacde 的分工**:
  - libacde 拥有所有跨仓契约: 包清单与清单规则 (`manifest/`)、SDK `@acde/api` (`acde-api/`)、契约级别、`acde_*` 协议.
  - 本仓只实现宿主侧的 `Platform` 和工具链.
- **第一原则**: 不在任何层次上魔改 web 接口. 系统能力只经 `acde:` 内置模块, 进程内注入, 不走 RPC. 见 `AGENTS.md`.

## 顶层目录

| 路径 | 内容 | 详细文档 |
| --- | --- | --- |
| `src/` | 根包 `acdev` (Rust): 运行时本体和原生命令行 | [architecture.md](docs/agents/architecture.md) |
| `crates/hostwin` | 宿主窗口、合成、出帧、输入、系统能力 (crate `acde-hostwin`, 根工作区成员) | [hostwin.md](docs/agents/hostwin.md) |
| `crates/acdevd` | 客户机设备守护进程: vsock 协议, 推送、运行、停止 (独立工作区, musl) | [devd.md](docs/agents/devd.md) |
| `crates/acdev-agent` | 客户机代理: 开发钩子、合成器驱动、时间线写进 journald (独立工作区, musl) | [agent.md](docs/agents/agent.md) |
| `crates/acdevtool` | 主机侧的套接字转发和客户机窗口 `acdevtool view` (独立工作区) | [viewer.md](docs/agents/viewer.md) |
| `npm/` | 2.0 启动器、模板、随包 skill、打包脚本、测试, 以及校验器引用的 TS 源码 | [cli-overview.md](docs/agents/cli-overview.md) |
| `scripts/` | 不随包发的脚本: `cli/`、`pm/`、`release/`、`vm.sh` | [release-distribution.md](docs/agents/release-distribution.md) |
| `vendor/libacde-next` | 子模块 libacde, 钉提交号, 不在本仓改 | libacde 的 `AGENTS.md` |
| `docs/` | `agents/` 给 Agent 看 (权威), `humans/` 给人看 | [writing-docs.md](docs/agents/writing-docs.md) |
| `.github/workflows/` | `test.yaml` 跑 CI 测试, `release.yaml` 由标签触发发版 | [release-distribution.md](docs/agents/release-distribution.md) |
| 根文件 | `Cargo.toml` (工作区和根包)、`rustfmt.toml`、`LICENSE`、README、`AGENTS.md`、`ARCH.md` | |

## `src/`: 运行时与原生命令行

| 文件 | 作用 |
| --- | --- |
| `main.rs` | 二进制 `acdev-win`: 只认 `serve` 和 `--version` / `--help` ([docs/agents/serve.md](docs/agents/serve.md)) |
| `serve.rs`、`control.rs` | `serve` 的参数和 JSON 配置变成 libacde 的 `acde::settings` 和 hostwin 的设置; 就绪的那一行 JSON 写到 `--control-fd` |
| `platform.rs` | `Host`: libacde `Platform` 的宿主窗口实现, 负责 surface、导出、文件选择器 |
| `hostnative.rs` | 宿主窗口的原生对象 `native.Shell` / Broker 表 (`acde::natives!`) |
| `hostinput.rs` | 注入序列: 把移动、按键、滚轮等步骤喂给宿主窗口 (测试和 dev IPC 用) |
| `chooser.rs` | 文件对话框: 先用 `acdev dev` 预设的答案, 再试 Linux portal, 最后用原生对话框 |
| `bundle.rs`、`Info.plist` | macOS 应用包: 不带参数起时等于 `serve <包里的 acdev-win.json>`, 加 places 目录、日志 |
| `pm.rs`、`pm/` | `acdev pm` 包管理器: npm registry (`registry.rs`) 和锁文件 `acde.lock` (`lock.rs`) |
| `build.rs` | 构建脚本: Windows 上把 libacde 的 N-API `.def` 传给链接器 |
| `cli/` | 原生命令行: `dispatch.rs` 分命令 (`help` / `version` / `new` / `check` / `build` / `sdk` / `vm` / `pm` / `run` / `runtime`)、`launcher.rs` 是 `acdev` 启动器, 另有 `arguments.rs`、`assets.rs`、`new.rs`、`check.rs`、`build.rs`、`sdk.rs`. `assets.rs` / `check.rs` / `build.rs` 用 `include_bytes!` / `include_str!` 嵌入 `scripts/cli/` 的资源 |
| `cli/vm/` | `acdev vm`: QEMU 启动 (`qemu.rs`、`start.rs`)、镜像取得与装出 (`fetch.rs`、`install.rs`、`provision.rs`)、与 acdevd 通信 (`devd.rs`)、文件、日志、USB、冒烟测试, 客户机资源在 `guest-assets/` |

## `crates/hostwin`: 宿主窗口

- `app.rs`、`lib.rs`: 应用循环入口 `acde_hostwin::run`.
- `output/`: 合成与出帧 (`compose`、`gpu`、`present`、`surface`、`vsync`、`decor` 窗框、`hud`、`banner`).
- `platform/`: 窗口后端 (`host_winit`、`win32`、`headless`).
- `shell/`: 菜单、指针、拖入拖出.
- `system/`: 系统能力 (批准、文件关联、文件选择、文档、拖放).
- `display.rs`、`keys.rs`、`clipimage.rs`、`dev.rs`: 显示、键位、剪贴板图像、开发接口.

## `npm/`: 命令行资源

- `bin/`: `acdev.sh` / `acdev.cmd` 启动脚本. `launcher.mjs` 负责找运行时 (`ACDEV_RUNTIME` → 安装目录的 `libexec/acde`).
- `templates/`: `acdev new` 的模板: `app`、`desktop`、`backend`、`framework`, 以及 `config.schema.json`. 见 [acde-new.md](docs/agents/acde-new.md).
- `skills/acdev/`: 随包发的 skill, 只写对外用法. 见 [skills.md](docs/agents/skills.md).
- `src/`: TS 源码, 包括 1.x 实现和校验器引用的部分: `build/`、`manifest/` (转出 libacde 的清单规则)、`driver/`、`mcp/`、`session/`、`vm/`、`electron/` 等.
- `scripts/`: 打包用, `dist.ts` 产出发版归档.
- `create-acde/`: npm 包 `create-acde`, 让 `npm create acde` 等命令转到 `acdev new`. 见 [acdev#17](https://github.com/0x00-Community/acdev/issues/17) 第 1 节.
- `test/`: `run.sh` 是总入口. 子目录 `native/`、`commands/`、`release/`、`driver/`、`vm/`、`fixtures/`, 另有 Rust 集成测试 `native_cli.rs`. 见 [cli-tests.md](docs/agents/cli-tests.md).
- `acde.lock`: 由 `acdev pm lock npm` 生成.

## `scripts/`

- `cli/`: 原生命令行嵌入的 JS 资源: `build.mjs`、`check.ts` / `check.mjs.gz`、`assets.tar.gz`, 以及打包这些资源的脚本.
- `pm/`: `install.mjs` 是 `acdev pm` 的安装逻辑, 离线端到端测试在 `test/`.
- `release/`: 安装器 (`install.sh`、`install.ps1`、`install.md`), 打包、上传、发版守卫 (`pack.sh`、`publish.sh`、`release-guard.ts`、`guard-acde.mjs`), CI 辅助脚本, 锁定版本的 esbuild.
- `vm.sh`: 从检出管理客户机.

## `vendor/libacde-next`: 运行时库 (子模块)

这里只列各目录的职责, 规则以 libacde 的 `AGENTS.md` 和它的 `docs/agents/` 为准.

- `src/`: Rust 库 `libacde` (库名 `acde`): V8 运行时、渲染 (`render`、`vello`、`gpu`、`webgl`)、媒体、存储、`host`、`napi`、`ffi`.
- `js/`: 网页接口层和页面胶水, 嵌进二进制.
- `acde-api/`: SDK `@acde/api`, 只有类型声明, 加上 `api-level` / `min-api-level`.
- `manifest/`: 清单规则, 运行时和命令行共用.
- `protocol/`、`wire/`: `acde_*` 协议.
- `scene/`: acde-scene.
- `dirs/`: acde-dirs.
- `include/`、`cbindgen.toml`: C 接口.
- `vendor/`: blitz (DOM/排版 fork)、fontique、wgpu-hal、gpu-allocator.

## 虚拟机

### 做什么

在开发者的电脑上跑一台**真正的 Dopame OS**. 窗口模拟 (`acdev runtime` / hostwin) 只是在普通桌面上开一个窗口, 用 libacde 跑一个应用. 下面这些它模拟不出来, 只能拿真系统跑:

- 系统态运行时 acdes: Wayland 合成器、DRM/KMS、会话、登录页.
- 管家 (acdes 的 manager)、systemd、logind. 管家是 Dopame OS 的一部分, 由客户机开机时自己拉起, 不归 acdev 管.
- 真实的硬件路径: 声音、U 盘、睡眠、多屏、Wi-Fi、蓝牙、电池.

`acdev vm` 用 QEMU 和硬件虚拟化 (Linux KVM、macOS HVF、Windows WHPX; 都没有时退回 TCG) 起客户机, 再把开发流程接进去: 推送文件、在客户机里运行命令、截图、读日志、登录测试用户、`acdev test --vm`、`provision` 部署新编的 acdes. 用法见 [vm.md](docs/agents/vm.md).

### 四个程序

| 程序 | 跑在哪 | 作用 | 文档 |
| --- | --- | --- | --- |
| `src/cli/vm/` (`acdev vm`) | 宿主 | 起停 QEMU、管覆盖盘、经 QMP / guest agent 控制虚拟机; Windows 上另起看守进程 `acdev vm keep` (`keeper.rs`), 客户机重启时由它重起 QEMU | [vm.md](docs/agents/vm.md) |
| `acdevd` (`crates/acdevd`) | 客户机, root 身份, 系统服务 | 设备守护进程, 类似 adbd: 推送、运行、停止、隧道; 也用在宿主上做 `acdevd connect` (vsock 转接) | [devd.md](docs/agents/devd.md) |
| `acdev-agent` (`crates/acdev-agent`) | 客户机, root 身份, 系统服务 | 开发代理: 管家的开发钩子、驱动合成器注入输入、时间线写进 journald | [agent.md](docs/agents/agent.md) |
| `acdevtool` (`crates/acdevtool`) | 宿主 | `relay`: Windows 上转接 QMP / guest agent 套接字; `view`: 客户机窗口 | [viewer.md](docs/agents/viewer.md) |

### 为什么和宿主窗口不在一个 crate

两边跑在不同的机器上, 编译目标、依赖和发布方式都对不上:

1. **运行的地方不同**: hostwin 跑在宿主的 macOS / Windows / Linux 桌面上; acdevd、acdev-agent 跑在客户机的 Dopame OS (Linux) 上.
2. **编译目标不同**:
   - acdevd、acdev-agent 编成 `x86_64` / `aarch64-unknown-linux-musl` 的静态程序, 用 rust-lld 链接 (各自的 `.cargo/config.toml`). 在 macOS、Windows 上也不用 C 工具链就能交叉编.
   - hostwin 编宿主自己的平台.
   - 所以它们是独立工作区, 根工作区把它们 `exclude` 掉.
3. **依赖规模差几个数量级**:
   - hostwin 依赖 libacde 的 V8、Blitz、vello、wgpu 和各平台窗口库.
   - acdevd 只用 std, 编一次不到一秒.
   - acdev-agent 只用 libacde 的小包 `acde-wire`、`acde-scene`.
   - V8 和 GPU 驱动编不进 musl 静态程序.
4. **发布方式不同**:
   - hostwin 进宿主平台的归档 (`libexec/acde`).
   - acdevd、acdev-agent 按客户机架构打进 `acdev-guest` 包 (`libexec/acdevd-<架构>`), 由 `acdev vm start` 装进客户机.
5. **版本各自演进**: acdevd 有自己的版本号 (0.5.0). 宿主装它进客户机之前先比对版本.
6. **该共用的已经共用**: acdevd 的库部分 (`src/guest/`: 读密钥的 `key`、问 logind 活动用户的 `seat`) 由 acdev-agent 以 path 依赖引用.

### 套接字: 由虚拟机本身负责

**宿主这一侧连的每个套接字, 都由虚拟机本身 (QEMU 进程) 开、由它负责, 不是客户机里的程序开的.** 唯一的例外是 Linux 的 vsock. 客户机里的程序只在客户机内部监听, 宿主碰不到它们的套接字. 参数由 `src/cli/vm/start.rs` 给 QEMU.

| 套接字 (宿主上) | 谁开 | 另一头 | 用途 |
| --- | --- | --- | --- |
| `qmp.sock` | QEMU (`-qmp`) | QEMU 自己 | 控制虚拟机: 截图、唤醒、查状态、给窗口交出描述符 |
| `keeper.sock` (只在 Windows) | QEMU, 为看守进程多开的第二个 QMP | QEMU 自己 | 看守进程等 `SHUTDOWN` 事件 |
| `qga.sock` | QEMU (`-chardev`) | 客户机里的 qemu-guest-agent, 经 virtio-serial 接进去 | 探测客户机是否就绪、写入认证文件 |
| `127.0.0.1:<端口>` (`tcp`, macOS / Windows 默认) | QEMU 用户态网络 (`hostfwd=tcp:…-:5252`) | 客户机里 acdevd 监听的 TCP 5252 | 开发通道 |
| `devd.sock` (`unix`, 显式设置才用) | QEMU (`hostfwd=unix:…-:5252`) | 同上 | 开发通道 |

- **生命周期**: 宿主上能看到的套接字文件和端口都和 QEMU 一致: QEMU 起来它们才在, QEMU 退出它们就失效.
- **另一头**: QMP 的另一头是 QEMU 自己. qga 和开发通道的另一头是客户机里的程序, 但宿主面对的端点仍是 QEMU 的, QEMU 只是把数据转进去.
- **客户机内部**: acdevd 只在客户机内部监听 TCP 5252 或 vsock 端口 5252, 不在宿主上开任何东西.
- **例外, Linux 的 vsock (Linux 默认)**:
  - QEMU 只加一个 `vhost-vsock-pci` 设备, 宿主上没有套接字文件.
  - 宿主按 CID 加端口直连, 由内核把连接送到客户机里正在监听的 acdevd.
  - 宿主的 JS 开不了 vsock, 所以经 `acdevd connect CID` 子进程转接.
- **窗口**: `acdevtool view` 不另开套接字. 它建一对 Unix 套接字, 经 QMP 的 `getfd` 把一端交给 QEMU (`-display dbus,p2p=yes`).

计划中的改动见 [acdev#17](https://github.com/0x00-Community/acdev/issues/17) 第 2 节:
- 虚拟机 (QEMU) 活得最长.
- 虚拟机和客户机操作系统同生共死, 客户机重启仍算同一台.
- 看守进程、桌面 (`acdevtool view`)、调试器三者平级、互不相关, 都在虚拟机的生命周期之内, 可以各自单独开关. 例外是 Windows (WHPX) 上看守进程必需.
- 「管家」只指客户机里 acdes 的 manager. 宿主上看守 QEMU 的叫看守进程.
- QEMU 开的套接字由各组件直接连, 没有唯一入口.

## 构建与发布

- **Rust 工作区**: 根工作区包含根包和 `crates/hostwin`. `acdevd`、`acdev-agent`、`acdevtool` 各是独立工作区, 有自己的 `.cargo/config.toml`.
- **测试**: 在仓库根依次跑:
  - `ACDEV_TEST_NATIVE_CLI=1 cargo nextest run --locked --workspace`
  - `cargo test --doc --locked --workspace`
  - `sh npm/test/run.sh`
- **发版**: 打标签触发 `release.yaml`, 构建五个目标, 打包后传到 `dl.0x00.community`. 用户用 `scripts/release/install.sh` / `install.ps1` 安装. 见 [release-distribution.md](docs/agents/release-distribution.md).

## 环境变量

统计于 2026-12-03. 范围: `src/`、`crates/`、`npm/`、`scripts/`、`.github/` 里读或设的变量, 不含 `vendor/`. 运行时那组 (`ACDE_*`) 多数由 libacde 读, 用法以 skill [env.md](npm/skills/acdev/references/reference/env.md) 为准.

代码里出现的 `ACDEV_` / `ACDE_` 变量共 **84** 个, 另有 `ACDE_FD_<名字>` 一族. 1.x 的 `ACDEVTOOL` 不算在内 (见「不一致」). 分组如下:

| 分组 | 数量 |
| --- | --- |
| 命令行与安装 | 7 |
| 虚拟机 | 13 |
| 客户机工具 | 3 |
| 运行时 (用户可设) | 11 |
| 宿主窗口调试 | 5 |
| 运行时内部 | 8 |
| 包管理 | 2 |
| 构建、测试、发版 | 6 |
| 只有 1.x TS 读 | 34 |
| 系统变量 | 另计, 见文末 |

各组合计 89, 比 84 多出 5 个: 不带前缀的 `OVMF_CODE`、`OVMF_VARS`、`JOURNAL_STREAM`、`DEP_ACDE_NAPI_DEF`, 以及 `ACDE_FD_<名字>` 这一族.

### 命令行与安装 (7)

| 变量 | 读的地方 | 作用 |
| --- | --- | --- |
| `ACDEV_INSTALL` | `src/cli`、`launcher.mjs`、安装器、`create-acde` | 安装目录, 默认 `~/.acdev` |
| `ACDEV_DIST` | 安装器、`create-acde`、发版工作流 | 下载站, 默认 `https://dl.0x00.community/agentcomputer/acdev` |
| `ACDEV_VERSION` | `install.ps1` | 装指定版本 (sh 安装器用 `--version`) |
| `ACDEV_NO_MODIFY_PATH` | `install.ps1` | 不改用户的 `Path` |
| `ACDEV_RUNTIME` | `src/cli/launcher.rs`、`launcher.mjs` | 运行时二进制的路径; 不设时用同目录或 `libexec/` 下的 `acde` |
| `ACDEV_CLI_ROOT` | `src/cli/assets.rs`; `launcher.mjs` 设 | 命令行资源目录, 不设时用嵌入的 `assets.tar.gz` |
| `ACDEV_SDK` | `src/cli` | `acdev new` / `sdk update` 拷进工程的 SDK 目录 |

### 虚拟机 (13, `src/cli/vm/`)

| 变量 | 作用 |
| --- | --- |
| `ACDEV_VM_DIR` | 客户机的数据目录, 默认 `~/.local/share/acdev/vm`; `scripts/vm.sh` 也读 |
| `ACDEV_VM_TRANSPORT` | 怎么连到客户机的 acdevd: `vsock` / `tcp` / `unix` |
| `ACDEV_VM_ARCH` | `x86_64` / `aarch64` |
| `ACDEV_VM_CPUS` | CPU 数, 默认 4 |
| `ACDEV_VM_MEMORY` | 内存, 默认 `8G` |
| `ACDEV_VM_DIST` | 客户机镜像的下载站, 默认 `https://dl.0x00.community/agentcomputer/dopameos` |
| `ACDEV_VM_PASSWORD` | 测试用户的密码, 默认 `dopame-dev` |
| `ACDEV_QEMU_DIR` | QEMU 所在目录, 比 `PATH` 先找 |
| `ACDEV_DEVD` | 放进客户机的 acdevd 二进制 |
| `ACDEV_AGENT` | `provision` 放进客户机的 acdev-agent 二进制 |
| `ACDEV_TOOL` | acdevtool 二进制 (见下面「不一致」) |
| `OVMF_CODE`、`OVMF_VARS` | UEFI 固件, 两个都设时代替内置的搜索路径 |

### 客户机工具 (3)

| 变量 | 读的地方 | 作用 |
| --- | --- | --- |
| `ACDEV_VIEWER_DEBUG` | `crates/acdevtool` | 客户机窗口打调试日志 |
| `ACDEV_VIEWER_WAYLAND` | `crates/acdevtool` | WSLg 上也试 Wayland (默认用 X11) |
| `JOURNAL_STREAM` | `crates/acdev-agent` | systemd 设的; 有它时日志直接写进 journald |

### 运行时, 用户可设 (11)

#20 以后 `acdev-win` 不读这一组和下面「宿主窗口调试」「运行时内部」里的运行时设置: 都是 `serve` 的参数 (对照表见 [docs/agents/serve.md](docs/agents/serve.md)), `acdev dev` 读这些变量再换成参数 (留到 #29). `ACDE_DESKTOP`、`ACDE_AUTOSTART` 早就没人读. libacde 只在没给设置的前端 (acdes) 里按这些名字读环境.

| 变量 | 作用 |
| --- | --- |
| `ACDE_PATH` | 额外的包目录 (Windows 上用 `;` 分隔); `acdev dev` 用它交出构建 |
| `ACDE_DESKTOP` | 默认桌面 |
| `ACDE_HEADLESS` | `1` 时不开窗口 |
| `ACDE_SIZE` | 屏幕大小, 如 `1280x800` |
| `ACDE_SCALE` | 无窗口时的缩放 (0.5–4) |
| `ACDE_COLOR_SCHEME` | `light` / `dark` |
| `ACDE_STORAGE` | web 存储的根目录; 设为空时只放内存 |
| `ACDE_AUTOSTART` | `1` 在宿主窗口里也跑自启动项, `0` 跳过 |
| `ACDE_AUDIO` | `null` 时没有声音 |
| `ACDE_CAPTURE` | `fake` 时用假摄像头和麦克风 |
| `ACDE_FRAME_STYLE` | 标题栏样式 `mac` / `windows` |

### 宿主窗口调试 (5, `crates/hostwin`)

| 变量 | 作用 |
| --- | --- |
| `ACDE_DEV` | dev IPC 的端点, 由 `acdev dev` 设; 有它才开调试接口 |
| `ACDE_HUD` | 非空且不是 `0` 时显示 HUD |
| `ACDE_NO_VSYNC` | 关垂直同步 |
| `ACDE_HOST_DUMP` | 把合成的帧转储到这个目录 |
| `ACDE_HOST_FAULT` | `<故障>[:<毫秒>]`: 注入合成器故障, 如过期的 surface 或丢掉 GPU 设备 |

### 运行时内部 (8)

不是给用户设的.

| 变量 | 作用 |
| --- | --- |
| `ACDE_RUNTIME`、`ACDE_PLACES` | macOS 应用包启动时由 `src/bundle.rs` 设 (`ACDE_PATH` 也在那里补上包内目录) |
| `ACDE_NOTIFY_TITLE` / `_SUBTITLE` / `_BODY` | hostwin 发 macOS 通知时传给 `osascript` |
| `ACDE_HOSTWIN_TEST_CHILD` | hostwin 的 GPU 测试起子进程时用 |
| `ACDE_FD_TOOLS`、`ACDE_FD_<名字>` | Dopame 起执行器时用它们传继承下来的文件描述符号 (MCP 通道等) |

### 包管理 (2, `scripts/pm/install.mjs`)

| 变量 | 作用 |
| --- | --- |
| `ACDE_PACKAGE_CACHE` | 包的缓存目录 |
| `ACDE_TARGET_LIBC` | `glibc` / `musl`; Linux 上认不出 libc 时要设 |

另外, 离线端到端测试 `scripts/pm/test/offline-e2e.py` 读 `PM_OFFLINE`、`PM_REGISTRY`.

### 构建、测试、发版 (6)

| 变量 | 作用 |
| --- | --- |
| `ACDEV_TEST_NATIVE_CLI` | `1` 时 `cargo nextest` 跑 `npm/test/native_cli.rs` 的原生命令行测试 |
| `ACDEV_ESBUILD` | 锁定版本的 esbuild 路径; CI 写进 `GITHUB_ENV` |
| `ACDEV_ESBUILD_ARCHIVE_DIR` | `bootstrap-esbuild.sh` 的 esbuild 归档缓存 |
| `ACDEV_CI_TOOLCHAINS` | `build-target.sh` 的工具链缓存, 默认 `~/.cache/acdev-ci/toolchains` |
| `ACDE_GPU_ALLOW_CPU` | `1` 时 acdes 会话的设备可用 CPU 适配器 (libacde 的 `vello::Device` 读); acdev-win 的宿主窗口不看它, 只有软件适配器 (lavapipe、WARP) 时自己就用 (`docs/agents/hostwin.md`「GPU」) |
| `DEP_ACDE_NAPI_DEF` | Cargo 从 libacde 的 `links` 传来; `src/build.rs` 在 Windows 上把它交给链接器 |

还有两个不算环境变量但常被误认的:
- `CARGO_TARGET_DIR`: 产物目录, 见 `docs/agents/runtime-build.md`.
- `ACDEV_API_LEVEL` / `ACDEV_MIN_API_LEVEL`: `check-bundle.sh` 里 esbuild 的 `--define` 常量.

### 只有 1.x TS 读 (34, `npm/src/`)

2.0 的原生命令行不读这些.

| 用途 | 变量 |
| --- | --- |
| 命令行 | `ACDEV_BUNDLER`、`ACDEV_DEBUG`、`ACDEV_BROWSER`、`ACDEV_HOST_RUNTIME`、`ACDEV_FOLLOWED`、`ACDEV_SDK_VERSION` |
| 构建 / Electron | `ACDEV_LISTEN_JSON`、`ACDEV_ELECTRON_JSON`、`ACDEV_ELECTRON_LOAD_ADDONS`、`ACDE_ELECTRON_NODE`、`ACDE_ELECTRON_UTILITY` |
| 会话 / 后端 | `ACDE_APP_ID`、`ACDE_APP_CHANNEL`、`ACDE_APP_CONTROL`、`ACDE_APP_SOCKETS`、`ACDE_APP_DATA`、`ACDE_APP_CALLS`、`ACDE_INSPECT_BACKEND`、`ACDE_MS` |
| `acdev test` | `ACDEV_TEST_DIRS` / `FILE` / `GUEST_HOME` / `HEADLESS` / `MARKS` / `OUT` / `PATTERN` / `RESULTS` / `RETRIES` / `SESSION` / `TIMEOUT` / `TRACE` / `UPDATE` / `VIDEO`、`ACDE_TEST_DESKTOP` |

按 [acdev#17](https://github.com/0x00-Community/acdev/issues/17) 第 3 节, 命令行将搬到 JS 包 `acde`. 搬的时候, 这组和「命令行与安装」「虚拟机」两组要一起重新清点.

### 不一致

- **acdevtool 的变量名**: skill 的 env.md 写 `ACDEVTOOL` (1.x TS `npm/src/vm/binary.ts` 读它), 2.0 的 `src/cli/vm/mod.rs` 读的却是 `ACDEV_TOOL`.
- **skill 写了、2.0 不读**: env.md 把 `ACDEV_BUNDLER`、`ACDEV_DEBUG`、`ACDEV_BROWSER`、`NO_COLOR`、`FORCE_COLOR` 写成 acdev 的变量, 但 2.0 的 Rust 命令行一个都不读, 只有 1.x TS 读.

### 系统变量

- 路径与目录: `HOME`、`PATH`、`PATHEXT`、`XDG_DATA_HOME`、`XDG_CACHE_HOME`、`XDG_RUNTIME_DIR`、`TMPDIR` / `TMP` / `TEMP`、`LOCALAPPDATA`.
- 显示: `DISPLAY`、`WAYLAND_DISPLAY`、`GDK_BACKEND`.
- 平台识别: `WSL_DISTRO_NAME`、`PROCESSOR_ARCHITECTURE` / `PROCESSOR_ARCHITEW6432`.
- 终端与区域: `TERM`、`LANG`.
- 1.x 后端: `NODE_ENV`、`PORT`.
- 包管理器: `npm_config_user_agent`.
- CI: `CI`.
