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
- **测试**: 在仓库根跑 `cargo nextest run --workspace`, 在 `npm/` 跑 `bun run typecheck` 和 `bun test` (CI 的 `test.yaml` 也是这几步); 宿主端到端
  测试要真的 acdev-win: `ACDEV_RUNTIME=<acdev-win> bun run test:host`.
- **发版**: 打标签触发 `release.yaml`, 构建五个目标, 打包后传到 `dl.0x00.community`. 用户用 `scripts/release/install.sh` / `install.ps1` 安装. 见 [release-distribution.md](docs/agents/release-distribution.md).

## 环境变量

规则 ([acdev#17](https://github.com/0x00-Community/acdev/issues/17) 第 5 节): 设置都是参数. acde (`npm/`) 和 acdev-win 不读自己的 `ACDE_*` / `ACDEV_*`;
还读的只有系统的和生态的 (文末). 用户能设的旧变量换成了什么见 skill [env.md](npm/skills/acdev/references/reference/env.md#retired).

`npm/test/commands/environment.test.ts` 守着这条: 扫 `src/`、`crates/`、`npm/src/`、`npm/bin/`、`npm/scripts/`、`npm/launcher.mjs`、`npm/create-acde/`、
`npm/package.json`、`scripts/`、`.github/workflows/` 里测试以外的代码 (Rust 去掉 `#[cfg(test)] mod`), 出现的每个 `ACDE_*` / `ACDEV_*` / `ACDEVTOOL` /
`OVMF_*` 名字都得在它的清单里, 且只出现在清单列出的文件里; 清单里的每一项也必须还在, 换掉一个就在同一个提交里删掉它; `npm/test/` 里只许读清单里的测试开关.
清单分下面几类.

### acde vm: 还没换 (#25)

`acde vm` 留给 #25 按新模型重写, 现在照旧读这些; 右列是要换成的参数.

| 变量 | 读的地方 | 换成 |
| --- | --- | --- |
| `ACDEV_VM_DIR` | `npm/src/vm/machine.ts`、`scripts/vm.sh` | `acde vm --dir DIR` |
| `ACDEV_VM_TRANSPORT` | `npm/src/vm/machine.ts` | `acde vm start --transport vsock\|tcp\|unix` |
| `ACDEV_VM_ARCH` | `npm/src/vm/host.ts`、`machine.ts` | `acde vm --arch x86_64\|aarch64` |
| `ACDEV_VM_CPUS` / `ACDEV_VM_MEMORY` | `npm/src/vm/machine.ts` | `acde vm start --cpus N` / `--memory SIZE` |
| `ACDEV_VM_DIST` | `npm/src/vm/machine.ts` | `acde vm fetch --dist URL` |
| `ACDEV_VM_PASSWORD` | `npm/src/vm/guest.ts` (`acde vm provision` 和 `acde test --vm`) | `--password` (两处) |
| `ACDEV_QEMU_DIR` | `npm/src/vm/host.ts` | `acde vm --qemu-dir DIR` |
| `ACDEV_DEVD` | `npm/src/vm/devd.ts`、`machine.ts` | `acde vm start --devd PATH` |
| `ACDEV_AGENT` | `npm/src/vm/guesttools/index.ts`、`command.ts` | `acde vm provision --agent PATH` |
| `ACDEVTOOL` | `npm/src/vm/binary.ts` | `acde vm --acdevtool PATH` |
| `OVMF_CODE` / `OVMF_VARS` | `npm/src/vm/host.ts`、`machine.ts` | `acde vm start --ovmf-code PATH --ovmf-vars PATH` |
| `ACDEV_VIEWER_DEBUG` / `ACDEV_VIEWER_WAYLAND` | `crates/acdevtool/src/view/mod.rs` | `acdevtool view --debug` / `--wayland` (`acde vm` 起它时传) |

`acde push --session vm` 的构建也走这条路径, 现在用默认的打包器 (没有 `--bundler`).

### 运行时交给后端的 (要和 libacde 一起改)

libacde 起应用后端时在它的环境里设 `ACDE_APP_ID`、`ACDE_APP_DATA`、`ACDE_APP_SOCKETS`、`ACDE_APP_CHANNEL`、`ACDE_APP_CONTROL`、`ACDE_APP_CALLS`、`ACDE_PLACES`
(桌面后端还有 `ACDE_DEV`、`ACDE_STORAGE`、`ACDE_MANAGER`), acde 打进后端的 preload 读它们 (`npm/src/session/channel.ts`、`sockets.ts`、`lifeline.ts`,
`npm/src/electron/runtime/main/paths.ts`、`runtime-link.ts`). 按 #17 应改成 `acde:backend` 的 `info`, 要 libacde 建环境的代码和这些 preload 一起换, 见
[serve.md](docs/agents/serve.md).

### Electron 子进程

`ACDE_ELECTRON_NODE`、`ACDE_ELECTRON_UTILITY` (`npm/src/electron/runtime/protocol.ts`): Electron 应用起的子进程靠它们认出自己是 `ELECTRON_RUN_AS_NODE`
式的 Node 进程或 utility 进程, 和 Electron 自己的做法一样; 换成参数会出现在应用看得到的 `process.argv` 里.

### 构建时常量

不是环境变量: `ACDEV_LISTEN_JSON`、`ACDEV_ELECTRON_JSON`、`ACDEV_SDK_VERSION`、`ACDEV_API_LEVEL`、`ACDEV_MIN_API_LEVEL` 是 `npm/scripts/dist.ts` 打包时
`--define` 进去的常量; `DEP_ACDE_NAPI_DEF` 是 Cargo 从 libacde 的 `links` 传给 `src/build.rs` 的, 只在构建时.

### 脚本里的局部变量

`npm/bin/acdev.cmd` 的 `ACDEV_CLI`、`ACDEV_CACHE`、`ACDEV_BUN`、`ACDEV_NODE`、`ACDEV_KEY`、`ACDEV_CACHED_KEY`、`ACDEV_CHOSEN`: `setlocal` 之后的批处理变量,
不从外面读.

### 测试开关

`bun test` 不把自定义参数交给测试文件 (实测 bun 1.4.4), 所以 `npm/test/` 只靠这几个, 只给开发和 CI 用, 不进用户文档:
`ACDEV_HOST_E2E` (`bun run test:host` 设) 和 `ACDEV_RUNTIME` (真的 acdev-win) 打开宿主端到端测试, `ACDEV_HOST_KEEP` 留着窗口, `ACDEV_TEST_NODE` 是后端测试用的
node, `ACDEV_TEST_API` 是发版测试打包的 SDK, `ACDEV_VM_TEST_IMAGE` 是客户机测试的镜像; 夹具里的后端读运行时给的 `ACDE_APP_*` / `ACDE_PLACES`.
`acde test` 交给每个 `bun test` 子进程的设置不走环境变量, 走 `--preload` 的设置模块 (见 [devtools-driver-mcp.md](docs/agents/devtools-driver-mcp.md)).
`ACDE_HOSTWIN_TEST_CHILD` 只在 hostwin 的 `#[cfg(test)]` 里.

### 退役的

`npm/src/env/retired.ts` 列着以前读、现在不读的变量和代替它们的参数; 还设着时用过它的命令打一行 warning 再照常跑 (不拒绝, 留着旧变量的脚本和 CI 照样能跑).
运行时设置 (`ACDE_PATH`、`ACDE_SIZE`、`ACDE_STORAGE` …) 是 `acde dev` / `test` / `mcp` 的参数 (`npm/src/session/settings.ts`, 原样交给 `acdev-win serve`);
`ACDEV_DEBUG` → `--debug`, `ACDEV_BROWSER` → `--browser`, `ACDEV_BUNDLER` / `ACDEV_ELECTRON_LOAD_ADDONS` → `--bundler` / `--load-addons`,
`ACDEV_SDK` → `--sdk`, `ACDE_STORAGE` (卸载) → `acde uninstall --storage`; `ACDEV_INSTALL` 和 `ACDE_GPU_ALLOW_CPU` 没有代替的 (安装目录从 acde 所在的位置算,
acdev-win 没有 GPU 时自己用软件适配器). 不再有的内部变量: `ACDEV_HOST_RUNTIME`、`ACDEV_FOLLOWED` (看进程自己的运行时)、`ACDEV_TEST_*` / `ACDE_TEST_DESKTOP`
(preload)、`ACDEV_CI_TOOLCHAINS` (`build-target.sh --toolchains`).

### 系统变量

- 路径与目录: `HOME`、`PATH` / `Path`、`PATHEXT`、`XDG_DATA_HOME`、`XDG_CACHE_HOME`、`XDG_CONFIG_HOME`、`XDG_STATE_HOME`、`XDG_RUNTIME_DIR`、`TMPDIR` / `TMP` / `TEMP`、
  `LOCALAPPDATA`、`ProgramFiles`、`SystemRoot`、`ComSpec`.
- 显示与桌面: `DISPLAY`、`WAYLAND_DISPLAY`、`GDK_BACKEND`、`XDG_CURRENT_DESKTOP`.
- 平台识别: `WSL_DISTRO_NAME`.
- 终端与区域: `TERM`、`LANG`、`NO_COLOR`、`FORCE_COLOR`.
- 包管理器和运行时: `npm_config_user_agent`、`npm_config_registry`、`NODE_ENV`、`PORT` / `HOST` / `BUN_PORT` / `NODE_PORT` (后端监听)、`ELECTRON_NO_ASAR`.
- 构建: `CARGO_TARGET_DIR` (`acde vm` 找本地构建的客户机程序)、QEMU 的 `RENDER_SERVER_EXEC_PATH`.
- 日志: `JOURNAL_STREAM` (`crates/acdev-agent`, systemd 设的).
- CI: `CI`.
