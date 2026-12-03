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

- **两个二进制, 来自同一个根包** (计划: 命令行全部移到 JS 包 `acde`, Rust 只留窗口模拟 `acdev-win` 和虚拟机模拟 `acdev-vm` 两个二进制, 见 [SPECS-1.3.md](SPECS-1.3.md) 第 2、3 节):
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
| 根文件 | `Cargo.toml` (工作区和根包)、`rustfmt.toml`、`LICENSE`、README、`AGENTS.md`、`SPECS-1.3.md`、`ARCH.md` | |

## `src/`: 运行时与原生命令行

| 文件 | 作用 |
| --- | --- |
| `main.rs` | 分发命令. `doctor` 自己处理; `run` / `desktops` / `sessions` / `applications` / `open` 交给 `acde::common`; 其余在 `acde_hostwin::run` 里起 Broker |
| `platform.rs` | `Host`: libacde `Platform` 的宿主窗口实现, 负责 surface、导出、文件选择器 |
| `hostnative.rs` | 宿主窗口的原生对象 `native.Shell` / Broker 表 (`acde::natives!`) |
| `hostinput.rs` | 注入序列: 把移动、按键、滚轮等步骤喂给宿主窗口 (测试和 dev IPC 用) |
| `chooser.rs` | 文件对话框: 先用 `acdev dev` 预设的答案, 再试 Linux portal, 最后用原生对话框 |
| `doctor.rs` | `acdev runtime doctor [--json]` 自检 |
| `bundle.rs`、`Info.plist` | macOS 应用包: Info.plist、places 目录、日志 |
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
- `create-acde/`: npm 包 `create-acde`, 让 `npm create acde` 等命令转到 `acdev new`. 见 [SPECS-1.3.md](SPECS-1.3.md) 第 1 节.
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

## 构建与发布

- **Rust 工作区**: 根工作区包含根包和 `crates/hostwin`. `acdevd`、`acdev-agent`、`acdevtool` 各是独立工作区, 有自己的 `.cargo/config.toml`.
- **测试**: 在仓库根依次跑:
  - `ACDEV_TEST_NATIVE_CLI=1 cargo nextest run --locked --workspace`
  - `cargo test --doc --locked --workspace`
  - `sh npm/test/run.sh`
- **发版**: 打标签触发 `release.yaml`, 构建五个目标, 打包后传到 `dl.0x00.community`. 用户用 `scripts/release/install.sh` / `install.ps1` 安装. 见 [release-distribution.md](docs/agents/release-distribution.md).
- **分支**: `main` 放和引擎无关的内容, `for-j8` 放 j8 相关的; `main` 只用 merge 合进 `for-j8`. 见 `AGENTS.md`.
