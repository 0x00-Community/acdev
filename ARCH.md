# ARCH: acdev 项目结构

acdev 是 Dopame 的开发仓库, 目标是多平台模拟器. 它由三块组成:

1. 开发者命令行 `acde` (`npm/`, npm 包 `acde`).
2. 窗口模拟器 `acdev-win`: 跨平台调试运行时, 在宿主桌面上开窗口跑应用 (`src/`、`crates/hostwin`).
3. 在 QEMU 里跑 Dopame OS 的虚拟机工具 (`npm/src/vm/`、`crates/acdev-vm`、`crates/acdevtool`).

运行时库是 libacde, 以子模块 `vendor/libacde-next` 引入. 许可证 AGPL-3.0-only.

细节以 `docs/agents/` 为准, 本文只给全局地图. 入口是 [docs/agents/architecture.md](docs/agents/architecture.md) 和 [docs/agents.md](docs/agents.md).

## 总体关系

```text
                   ┌──────────── 开发者 ─────────────┐
                   │  acde <cmd>  /  npm create acde  │
                   └────────────────┬─────────────────┘
                                    │
         npm 包 acde: bin/acde-cli.js ──► launcher.mjs ──► src/cli.ts (Node.js 或 Bun)
                                    │
             ┌──────────────────────┼────────────────────────┐
             ▼                      ▼                        ▼
   new / check / build /   dev / test / mcp / eval …   acde vm (npm/src/vm/)
   install (不起模拟器)     起 acdev-win serve          起 QEMU 客户机
                                    │                        │
                                    ▼                        ▼
             acdev-win (src/main.rs, 只认 serve)       Dopame OS 客户机
             ├─ crates/hostwin  宿主窗口/合成          ├─ acdev-vm devd  (crates/acdev-vm, 设备守护进程 acdevd)
             └─ libacde (vendor/libacde-next)         ├─ acdev-vm agent (同一程序, 客户机代理)
                V8 · DOM/排版 (Blitz fork) ·           └─ 宿主侧 acdevtool (crates/acdevtool:
                vello/wgpu · acde: 模块 · 存储              套接字转发、客户机窗口)
```

- **一个命令行, 两个模拟器** (类似 wrangler 和 workerd, 见 [acdev#17](https://github.com/0x00-Community/acdev/issues/17) 第 2、3 节):
  - `acde`: 纯 JS 的命令行, 跑在开发者已有的 Node.js ≥ 22.3 或 Bun ≥ 1.4 上. 新建、检查、构建、安装都在它自己里做, 只有要跑应用时才起模拟器.
  - `acdev-win` (`src/main.rs`, 根包 `acdev` 唯一的二进制): 窗口模拟器, 只认 `serve` 和 `--version`, 设置全是参数. acde 经 `--acdev-win` 参数或平台包
    `@dopame/acdev-win-<平台>` 找到它, 起之前先查 `--version` (见 [acde-binaries.md](docs/agents/acde-binaries.md)).
  - `acdev-vm` (`crates/acdev-vm`): 虚拟机模拟器, 一个程序两种构建: 宿主构建 (vsock 转接 `connect`) 和装进客户机的 musl 构建 (`devd`、`agent`). `acde vm` 由
    `npm/src/vm/` 起 QEMU, 经 `--acdev-vm` 或平台包找宿主构建, 经 `--guest` 或 `@dopame/acdev-vm-guest` 找同版本的客户机构建 (见 [acdev-vm.md](docs/agents/acdev-vm.md)).
- **与 libacde 的分工**:
  - libacde 拥有所有跨仓契约: 包清单与清单规则 (`manifest/`)、SDK `@acde/api` (`acde-api/`)、契约级别、`acde_*` 协议.
  - 本仓只实现宿主侧的 `Platform` 和工具链.
- **第一原则**: 不在任何层次上魔改 web 接口. 系统能力只经 `acde:` 内置模块, 进程内注入, 不走 RPC. 见 `AGENTS.md`.

## 顶层目录

| 路径 | 内容 | 详细文档 |
| --- | --- | --- |
| `src/` | 根包 `acdev` (Rust): 窗口模拟器 `acdev-win` | [architecture.md](docs/agents/architecture.md) |
| `crates/hostwin` | 宿主窗口、合成、出帧、输入、系统能力 (crate `acde-hostwin`, 根工作区成员) | [hostwin.md](docs/agents/hostwin.md) |
| `crates/acdev-vm` | 虚拟机模拟器 acdev-vm: 客户机里的设备守护进程 (`devd`) 和客户机代理 (`agent`), 宿主上的 vsock 转接 (`connect`); 一份源码一个版本 (独立工作区, 客户机构建是 musl) | [acdev-vm.md](docs/agents/acdev-vm.md) |
| `crates/acdevtool` | 宿主侧的套接字转发和客户机窗口 `acdevtool view` (独立工作区) | [viewer.md](docs/agents/viewer.md) |
| `npm/` | 命令行 `acde` (npm 包): 源码、模板、随包 skill、打包脚本、测试 | [cli-overview.md](docs/agents/cli-overview.md) |
| `scripts/` | 不随包发的脚本: `release/` (安装器、打包、发版检查、npm 发布) 和 `vm.sh` | [release-distribution.md](docs/agents/release-distribution.md) |
| `vendor/libacde-next` | 子模块 libacde, 钉提交号, 不在本仓改 | libacde 的 `AGENTS.md` |
| `docs/` | `agents/` 给 Agent 看 (权威), `humans/` 给人看 | [writing-docs.md](docs/agents/writing-docs.md) |
| `.github/workflows/` | `test.yaml` 跑 CI 测试, `release.yaml` 由标签触发发版 | [release-distribution.md](docs/agents/release-distribution.md) |
| 根文件 | `Cargo.toml` (工作区和根包)、`rustfmt.toml`、`LICENSE`、README、`AGENTS.md`、`ARCH.md` | |

## `src/`: 窗口模拟器 acdev-win

| 文件 | 作用 |
| --- | --- |
| `main.rs` | 二进制 `acdev-win`: 只认 `serve` 和 `--version` / `--help` ([docs/agents/serve.md](docs/agents/serve.md)) |
| `serve.rs`、`control.rs` | `serve` 的参数和 JSON 配置变成 libacde 的 `acde::settings` 和 hostwin 的设置; 就绪的那一行 JSON 写到 `--control-fd` |
| `platform.rs` | `Host`: libacde `Platform` 的宿主窗口实现, 负责 surface、导出、文件选择器 |
| `hostnative.rs` | 宿主窗口的原生对象 `native.Shell` / Broker 表 (`acde::natives!`) |
| `hostinput.rs` | 注入序列: 把移动、按键、滚轮等步骤喂给宿主窗口 (测试和 dev IPC 用) |
| `chooser.rs` | 文件对话框: 先用 `acde dev` 预设的答案, 再试 Linux portal, 最后用原生对话框 |
| `bundle.rs`、`Info.plist` | macOS 应用包: 不带参数起时等于 `serve <包里的 acdev-win.json>`, 加 places 目录、日志 |
| `build.rs` | 构建脚本: Windows 上把 libacde 的 N-API `.def` 传给链接器 |

## `crates/hostwin`: 宿主窗口

- `app.rs`、`lib.rs`: 应用循环入口 `acde_hostwin::run`.
- `output/`: 合成与出帧 (`compose`、`gpu`、`present`、`surface`、`vsync`、`decor` 窗框、`hud`、`banner`).
- `platform/`: 窗口后端 (`host_winit`、`win32`、`headless`).
- `shell/`: 菜单、指针、拖入拖出.
- `system/`: 系统能力 (批准、文件关联、文件选择、文档、拖放).
- `display.rs`、`keys.rs`、`clipimage.rs`、`dev.rs`: 显示、键位、剪贴板图像、开发接口.

## `npm/`: 命令行 acde

- `bin/acde-cli.js`: npm 包的 `acde` 命令 (检出里的 `bun run acde` 也走它). 查过 `engines` 里的 Node.js / Bun 版本, 交给 `launcher.mjs` 的 `run`.
- `launcher.mjs`: 选跑 CLI 的运行时、按 PATH 找程序 (`which`), 包外经 `acde/launcher` 导入.
- `bin/acdev.sh`、`bin/acdev.cmd`: 命令行归档 (`scripts/dist.ts` 产出) 里的 `bin/acdev`, 不经 `launcher.mjs`, 见 [release-distribution.md](docs/agents/release-distribution.md).
- `src/`: TS 源码. `cli.ts` 分命令; `build/` (构建)、`binaries/` (找 acdev-win / acdev-vm)、`session/` (开发会话)、`driver/`、`mcp/`、`electron/`、`vm/` (`acde vm`)、
  `manifest/` (转出 libacde 的清单规则) 等.
- `templates/`: `acde new` 的模板: `app`、`desktop`、`backend`、`framework`, 以及 `config.schema.json`. 见 [acde-new.md](docs/agents/acde-new.md).
- `skills/acdev/`: 随包发的 skill, 只写对外用法. 见 [skills.md](docs/agents/skills.md).
- `scripts/`: `dist.ts` 产出命令行归档和 npm 包目录, `shipped.ts` 是发布前的检查, `skill.ts` 校验 skill, `startup.ts` 量启动时间.
- `create-acde/`: npm 包 `create-acde`, 让 `npm create acde` 等命令转到 `acde new`. 见 [acdev#17](https://github.com/0x00-Community/acdev/issues/17) 第 1 节.
- `test/`: `bun test` 的测试, 按主题分目录 (`binaries/`、`build/`、`commands/`、`dev/`、`session/`、`driver/`、`release/`、`vm/`、`host/` 等), 夹具在 `fixtures/`.
  见 [cli-tests.md](docs/agents/cli-tests.md).

## `scripts/`

- `release/`: 安装器 (`install.sh`、`install.ps1`、`install.md`, 都只装 npm 包 `acde`); 构建、打包、上传 (`build-target.sh`、`pack.sh`、`publish.sh`、`tarball.ts`);
  发版检查 `release-guard.ts`; npm 包的组装、检查、发布和旧包的弃用 (`npm-packages.ts`、`npm-guard.ts`、`npm-publish.ts`、`npm-deprecate.ts`);
  CI 辅助 `github-known-hosts.sh`.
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

在开发者的电脑上跑一台**真正的 Dopame OS**. 窗口模拟 (`acdev-win` / hostwin) 只是在普通桌面上开一个窗口, 用 libacde 跑一个应用. 下面这些它模拟不出来, 只能拿真系统跑:

- 系统态运行时 acdes: Wayland 合成器、DRM/KMS、会话、登录页.
- 管家 (acdes 的 manager)、systemd、logind. 管家是 Dopame OS 的一部分, 由客户机开机时自己拉起, 不归 acdev 管.
- 真实的硬件路径: 声音、U 盘、睡眠、多屏、Wi-Fi、蓝牙、电池.

`acde vm` 用 QEMU 和硬件虚拟化 (Linux KVM、macOS HVF、Windows WHPX; 都没有时退回 TCG) 起客户机, 再把开发流程接进去: 推送文件、在客户机里运行命令、截图、读日志、登录测试用户、`acde test --vm`、`provision` 部署新编的 acdes. 用法见 [vm.md](docs/agents/vm.md).

### 四个程序

| 程序 | 跑在哪 | 作用 | 文档 |
| --- | --- | --- | --- |
| `npm/src/vm/` (`acde vm`) | 宿主 | 起停 QEMU、管覆盖盘、经 QMP / guest agent 控制虚拟机; QEMU 分离地起, 不是谁的子进程; `start` 另起看守进程 `acdev-vm keep` (`keeper.ts` 的 `Keeper` 写 `run/keep.json` 并起它; WHPX 下必需, 客户机重启时由它重起 QEMU), `vm keep` / `vm view` 各自开关 (`--close`) | [vm.md](docs/agents/vm.md) |
| `acdev-vm devd` (acdevd, `crates/acdev-vm`) | 客户机, root 身份, 系统服务 `acdevd.service` | 设备守护进程, 类似 adbd: 推送、运行、停止、隧道; 同一程序在 Linux 宿主上做 `acdev-vm connect` (vsock 转接) | [devd.md](docs/agents/devd.md) |
| `acdev-vm agent` (acdev-agent, `crates/acdev-vm`) | 客户机, root 身份, 系统服务 `acdev-agent.service` | 开发代理: 管家的开发钩子、驱动合成器注入输入、时间线写进 journald | [agent.md](docs/agents/agent.md) |
| `acdevtool` (`crates/acdevtool`) | 宿主 | `view`: 客户机窗口; `fit`: Windows 上把 QEMU 窗口的尺寸报给显卡 | [viewer.md](docs/agents/viewer.md) |

### 为什么和宿主窗口不在一个 crate

两边跑在不同的机器上, 编译目标、依赖和发布方式都对不上:

1. **运行的地方不同**: hostwin 跑在宿主的 macOS / Windows / Linux 桌面上; acdev-vm 的 `devd`、`agent` 跑在客户机的 Dopame OS (Linux) 上.
2. **编译目标不同**:
   - acdev-vm 的客户机构建是 `x86_64` / `aarch64-unknown-linux-musl` 的静态程序, 用 rust-lld 链接 (`crates/acdev-vm/.cargo/config.toml`). 在 macOS、Windows 上也不用 C 工具链就能交叉编.
   - hostwin 编宿主自己的平台.
   - 所以它们是独立工作区, 根工作区把它们 `exclude` 掉.
3. **依赖规模差几个数量级**:
   - hostwin 依赖 libacde 的 V8、Blitz、vello、wgpu 和各平台窗口库.
   - acdev-vm 只用 libacde 的小包 `acde-wire`、`acde-scene` (只在 Linux 构建里), 不链接 libacde 主库.
   - V8 和 GPU 驱动编不进 musl 静态程序.
4. **发布方式不同**:
   - acdev-win 进宿主平台的 `acdevrt` 归档和 npm 平台包 `@dopame/acdev-win-<平台>`.
   - acdev-vm 的宿主构建进 npm 平台包 `@dopame/acdev-vm-<平台>`, 客户机构建按架构进 `@dopame/acdev-vm-guest` (也打进 `acdev-guest` 归档);
     `acde vm start` / `provision` 把同版本的客户机构建装进客户机, 见 [acdev-vm.md](docs/agents/acdev-vm.md).
5. **版本跟 acdev 走**: acdev-vm 的版本号就是 acdev 的 (发布时三处核对), 宿主只把同版本的客户机构建装进客户机, 装之前从文件里读它的版本行比对.
6. **该共用的已经共用**: 设备守护进程和代理在同一个程序里, 共用 `src/guest/` (读密钥的 `key`、问 logind 活动用户的 `seat`).

### 套接字: 由虚拟机本身负责

**宿主这一侧连的每个套接字, 都由虚拟机本身 (QEMU 进程) 开、由它负责, 不是客户机里的程序开的.** 唯一的例外是 Linux 的 vsock. 客户机里的程序只在客户机内部监听, 宿主碰不到它们的套接字. 参数由 `npm/src/vm/machine.ts` 给 QEMU.

| 套接字 (宿主上) | 谁开 | 另一头 | 用途 |
| --- | --- | --- | --- |
| `qmp.sock` (Windows 上是带 TLS 的 `127.0.0.1:<端口>`) | QEMU (`-qmp`) | QEMU 自己 | 控制虚拟机: 截图、唤醒、查状态、给窗口交出描述符 |
| `keeper.sock` (每台客户机都有; Windows 上也是 AF_UNIX, 在 `%TEMP%` 下) | QEMU, 为看守进程多开的第二个 QMP | QEMU 自己 | `acdev-vm keep` 等 `SHUTDOWN` 事件 |
| `qga.sock` (Windows 上是带 TLS 的 `127.0.0.1:<端口>`) | QEMU (`-chardev`) | 客户机里的 qemu-guest-agent, 经 virtio-serial 接进去 | 探测客户机是否就绪、写入认证文件 |
| `127.0.0.1:<端口>` (`tcp`, macOS / Windows 默认) | QEMU 用户态网络 (`hostfwd=tcp:…-:5252`) | 客户机里 acdevd 监听的 TCP 5252 | 开发通道 |
| `devd.sock` (`unix`, 显式设置才用) | QEMU (`hostfwd=unix:…-:5252`) | 同上 | 开发通道 |

- **端点记在 `run/endpoints.json`** (`Machine.newEndpoints`): unix 上是套接字路径. Windows 上 QMP 和 guest agent 是 `start` 选的两个空闲
  `127.0.0.1` 端口 (Node 在 Windows 上连不了 AF_UNIX, 以前靠 `acdevtool relay` 转接, 现在 acde 直接连, #17), QEMU 只接受带 `run\tls\` 里
  客户端证书的连接 (这台客户机专用的 CA, 私钥目录只给当前用户), 否则本机任何进程都能经 guest agent 以 root 在客户机里跑命令; 看守进程的 QMP
  仍是 AF_UNIX 套接字. 细节和代价见 [vm/host.md](docs/agents/vm/host.md) Windows 一节.
- **生命周期**: 宿主上能看到的套接字文件和端口都和 QEMU 一致: QEMU 起来它们才在, QEMU 退出它们就失效.
- **另一头**: QMP 的另一头是 QEMU 自己. qga 和开发通道的另一头是客户机里的程序, 但宿主面对的端点仍是 QEMU 的, QEMU 只是把数据转进去.
- **客户机内部**: acdevd 只在客户机内部监听 TCP 5252 或 vsock 端口 5252, 不在宿主上开任何东西.
- **例外, Linux 的 vsock (Linux 默认)**:
  - QEMU 只加一个 `vhost-vsock-pci` 设备, 宿主上没有套接字文件.
  - 宿主按 CID 加端口直连, 由内核把连接送到客户机里正在监听的 acdevd.
  - 宿主的 JS 开不了 vsock, 所以经 `acdev-vm connect CID` 子进程转接.
- **窗口**: `acdevtool view` 不另开套接字. 它建一对 Unix 套接字, 经 QMP 的 `getfd` 把一端交给 QEMU (`-display dbus,p2p=yes`).

计划中的改动见 [acdev#17](https://github.com/0x00-Community/acdev/issues/17) 第 2 节:
- 虚拟机 (QEMU) 活得最长.
- 虚拟机和客户机操作系统同生共死, 客户机重启仍算同一台.
- 看守进程、桌面 (`acdevtool view`)、调试器三者平级、互不相关, 都在虚拟机的生命周期之内, 可以各自单独开关. 例外是 Windows (WHPX) 上看守进程必需.
- 「管家」只指客户机里 acdes 的 manager. 宿主上看守 QEMU 的叫看守进程.
- QEMU 开的套接字由各组件直接连, 没有唯一入口.

## 构建与发布

- **Rust 工作区**: 根工作区包含根包和 `crates/hostwin`. `crates/acdev-vm` 和 `crates/acdevtool` 各是独立工作区 (acdev-vm 有自己的 `.cargo/config.toml`, 给 musl 目标用 rust-lld). `npm/` 不用 cargo.
- **测试**: 在仓库根跑 `cargo nextest run --workspace`, 在 `npm/` 跑 `bun run typecheck` 和 `bun test` (CI 的 `test.yaml` 也是这几步); 宿主端到端
  测试要真的 acdev-win: `ACDEV_RUNTIME=<acdev-win> bun run test:host`.
- **发版**: 打标签触发 `release.yaml`, 构建五个目标, 打包后传到 `dl.0x00.community`; npm 包的发布步骤还没进工作流 (#23). 用户用
  `scripts/release/install.sh` / `install.ps1` 装 npm 包 `acde`. 见 [release-distribution.md](docs/agents/release-distribution.md).

## 环境变量

规则 ([acdev#17](https://github.com/0x00-Community/acdev/issues/17) 第 5 节): 设置都是参数. acde (`npm/`) 和 acdev-win 不读自己的 `ACDE_*` / `ACDEV_*`;
还读的只有系统的和生态的 (文末). 用户能设的旧变量换成了什么见 skill [env.md](npm/skills/acdev/references/reference/env.md#retired).

`npm/test/commands/environment.test.ts` 守着这条: 扫 `src/`、`crates/`、`npm/src/`、`npm/bin/`、`npm/scripts/`、`npm/launcher.mjs`、`npm/create-acde/`、
`npm/package.json`、`scripts/`、`.github/workflows/` 里测试以外的代码 (Rust 去掉 `#[cfg(test)] mod`), 出现的每个 `ACDE_*` / `ACDEV_*` / `ACDEVTOOL` /
`OVMF_*` 名字都得在它的清单里, 且只出现在清单列出的文件里; 清单里的每一项也必须还在, 换掉一个就在同一个提交里删掉它; `npm/test/` 里只许读清单里的测试开关.
清单分下面几类.

### acde vm (#25): 换成参数的和还读的

`acde vm` 的设置在 #25 换成了参数: `ACDEV_VM_ARCH` → `start` / `fetch` 的 `--arch` (目录记下上次 `start` 的架构, 见
[vm/host.md](docs/agents/vm/host.md)), `ACDEV_VM_CPUS` / `ACDEV_VM_MEMORY` → `start --cpus N` / `--memory SIZE`, `ACDEV_VM_TRANSPORT` →
`start --transport`, `ACDEV_VM_DIST` → `fetch --dist URL`, `ACDEV_VM_PASSWORD` → `provision` / `login` / `smoke` 和 `acde test --vm` 的
`--password` (`Machine` 的第一个参数 `VmSettings`, `command.ts` 的 `vmSettings` 按子命令收和查); `ACDEV_VM_DIR` → `--vm-dir DIR`, `acde vm`
的每个子命令都收, 碰客户机的命令 (带 `--session vm` 的那些、`acde mcp --session vm`、`acde push`、`acde devtools`, `acde test` 带 `--vm`) 也收, 不配
`--session vm` / `--vm` 时报错. 进程里客户机由 `Machine` 代表: `Acde.attach({session: 'vm', vmDir})` 建它, `Acde.vm` 带着它, 留证
(`guestCapture`)、时间线 (`guestRunner`)、拖放 (`stageInGuest`)、DevTools 转发 (`Forward.open`) 都用它, 不再各自 `new Machine()`;
`acde test --vm` 把目录放进测试设置 (`E2eSettings.guest.vmDir`) 交给每个测试进程. 下面这些还读; 右列是要换成的参数.

| 变量 | 读的地方 | 换成 |
| --- | --- | --- |
| `ACDEV_QEMU_DIR` | `npm/src/vm/host.ts` | `acde vm --qemu-dir DIR` |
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
`ACDEV_SDK` → `--sdk`, `ACDE_STORAGE` (卸载) → `acde uninstall --storage`, `ACDEV_DEVD` / `ACDEV_AGENT` → `acde vm start|provision --guest` (一个 acdev-vm 客户机构建); `ACDEV_INSTALL` 和 `ACDE_GPU_ALLOW_CPU` 没有代替的 (安装目录从 acde 所在的位置算,
acdev-win 没有 GPU 时自己用软件适配器). 不再有的内部变量: `ACDEV_HOST_RUNTIME`、`ACDEV_FOLLOWED` (看进程自己的运行时)、`ACDEV_TEST_*` / `ACDE_TEST_DESKTOP`
(preload)、`ACDEV_CI_TOOLCHAINS` (`build-target.sh --toolchains`).

### 系统变量

- 路径与目录: `HOME`、`PATH` / `Path`、`PATHEXT`、`XDG_DATA_HOME`、`XDG_CACHE_HOME`、`XDG_CONFIG_HOME`、`XDG_STATE_HOME`、`XDG_RUNTIME_DIR`、`TMPDIR` / `TMP` / `TEMP`、
  `LOCALAPPDATA`、`ProgramFiles`、`SystemRoot`、`ComSpec`.
- 显示与桌面: `DISPLAY`、`WAYLAND_DISPLAY`、`GDK_BACKEND`、`XDG_CURRENT_DESKTOP`.
- 平台识别: `WSL_DISTRO_NAME`.
- 终端与区域: `TERM`、`LANG`、`NO_COLOR`、`FORCE_COLOR`.
- 包管理器和运行时: `npm_config_user_agent`、`npm_config_registry`、`NODE_ENV`、`PORT` / `HOST` / `BUN_PORT` / `NODE_PORT` (后端监听)、`ELECTRON_NO_ASAR`.
- 构建: `CARGO_TARGET_DIR` (`acde vm` 找本地构建的 acdevtool)、QEMU 的 `RENDER_SERVER_EXEC_PATH`.
- 日志: `JOURNAL_STREAM` (`crates/acdev-vm` 的 `agent`, systemd 设的).
- CI: `CI`.
