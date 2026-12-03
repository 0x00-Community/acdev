# acdev

[English](README.md) · 简体中文

acdev 用来构建、运行和测试 Dopame 上的应用. acde 应用就是一个 web 应用 (HTML、CSS、JavaScript, 框架随意) 加一份清单.
acdev 用自己的运行时在原生窗口里跑它: V8 跑 JavaScript, Blitz 的一个 fork 在 GPU 上排版和绘制, 底下没有浏览器引擎.

文档: [docs.dopame.ai](https://docs.dopame.ai) (上手指南、`acde:` 模块、命令行参考).

## 组成

- **命令行 `acdev`** (TypeScript, `npm/`): 工程、模板、构建、开发会话、端到端测试, 以及让 shell 或编码 agent 操作运行中应用的工具.
- **`acdev runtime`** (Rust, `src/`、`crates/hostwin`): 在 Linux、macOS、Windows 的原生窗口里跑一个桌面或一个应用, 工程改了就重新加载.
- **`acdev vm`**: 在 QEMU 里起一台 Dopame OS 客户机 (Linux 上用 KVM, Windows 上 WHPX, macOS 上 HVF), 在里面跑你的应用.

运行时本身 (V8、DOM 和渲染器、`acde:` 模块) 是运行时库 [libacde](https://github.com/0x00-Community/libacde),
检出在子模块 `vendor/libacde-next`.

## 快速开始

```sh
# 安装 (Linux、macOS)
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
# 安装 (Windows, PowerShell)
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex

acdev new my-app --template react   # 或: bun create acde / npm create acde
cd my-app
acdev dev                           # 跑起来; 每次保存都重新构建、刷新
acdev test                          # 端到端测试, 每个测试一个独立的运行时
acdev install                       # 构建并把包装到本机
```

模板: `html` (默认)、`react`、`vue`、`svelte`、`solid`、`preact`、`vanilla`、`next`、`nuxt`、`sveltekit`、`astro`、`desktop`.
已有的 Electron 工程不改代码就能构建成 acde 应用; 还没覆盖的 Electron 接口见 [docs/agents/electron.md](docs/agents/electron.md).

`acdev doctor` 检查本机缺不缺 `acdev dev` 和 `acdev test` 要的东西; `acdev doctor --fix` 能修的直接修.

### 环境要求

| | 用于 | 版本 |
| --- | --- | --- |
| bun 或 Node.js | 命令行 | bun ≥ 1.4, Node.js ≥ 22.3 |
| bun | `acdev test` | ≥ 1.4 |
| 支持 DX12、Metal 或 Vulkan 的 GPU | `acdev runtime` | |
| QEMU | `acdev vm` | |

## 命令

`acdev --help` 列出全部命令; `acdev <命令> --help` 看它的选项和例子. 命令分几组:

- **工程:** `new`、`check`、`build`、`install`、`uninstall`、`sdk`
- **开发:** `dev`、`test`、`doctor`、`push`
- **查看运行中的会话:** `webs`、`inspect`、`query`、`act`、`eval`、`shot`、`console`、`network`、`wait`、`devtools`、`stop` 等
- **模拟器:** `vm`
- **Agent:** `mcp`、`skills`

## 编码 agent

- `acdev mcp` 把会话工具提供给任意 MCP 客户端, 例如 `claude mcp add acdev -- acdev mcp`.
- 同样的工具也是普通命令 (`acdev eval`、`acdev shot`、`acdev query`、`acdev act` …), 有 shell 就够了.
- `acdev skills install` 把 acdev skill 装给本机找到的编码 agent.

## 从源码构建

```sh
git clone --recurse-submodules https://github.com/0x00-Community/acdev.git
cd acdev
cargo build -p acdev                              # acdev runtime: target/debug/acdev-win
cd npm && bun install && bun run acdev -- --help  # 从源码跑命令行
```

libacde 依赖一个 Blitz fork 和 acde-scene, 这两个是 GitHub 上的私有仓库, 经 ssh 拉取. 没有它们的权限, 从源码构建解析不了依赖;
上面的安装脚本装的是编好的版本. 细节见 [docs/agents/runtime-build.md](docs/agents/runtime-build.md).

### 分支

| 分支 | JavaScript 引擎 | 钉的 libacde |
| --- | --- | --- |
| `main` | V8 | `main` |
| `for-j8` | 只有 [j8](https://github.com/0x00-Community/j8); Windows on Arm 用这个分支 | `for-j8` |

`for-j8` 是 `main` 加上 j8 的提交; 每次推送 `main` 后都合并进 `for-j8`.

## 文档

- 第一次接触: [docs/humans.md](docs/humans.md).
- 权威说明, 和代码同步: [docs/agents.md](docs/agents.md).

## 许可证

[AGPL-3.0-only](LICENSE).
