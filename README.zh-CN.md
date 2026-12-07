# acdev

[English](README.md) · 简体中文

acdev 用来构建、运行和测试 Dopame 上的应用. acde 应用就是一个 web 应用 (HTML、CSS、JavaScript, 框架随意) 加一份清单.
命令行 `acde` 构建它, 窗口模拟器 acdev-win 用自己的运行时在原生窗口里跑它: V8 跑 JavaScript, Blitz 的一个 fork 在 GPU 上排版和绘制,
底下没有浏览器引擎. `acde` 和 acdev-win 的关系就是 wrangler 和 workerd 的关系.

文档: [docs.dopame.ai](https://docs.dopame.ai) (上手指南、`acde:` 模块、命令行参考).

## 组成

- **命令行 `acde`** (TypeScript, `npm/`, npm 包 `acde`): 全部命令: 工程、模板、构建、开发会话、端到端测试, 以及让 shell 或编码 agent
  操作运行中应用的工具. 跑在 Node.js 或 Bun 上.
- **`acdev-win`** (Rust, `src/`、`crates/hostwin`): 窗口模拟器. 在 Linux、macOS、Windows 的原生窗口里跑一个桌面或一个应用, 只认 `serve`
  和 `--version`; `acde dev` 起它, 工程改了就重新加载. 它以 npm 平台包 `@dopame/acdev-win-<平台>` 发布, 装 acde 时 npm 一起装上.
- **`acde vm`** (`npm/src/vm/`, 加上 `crates/acdevd`、`crates/acdev-agent`、`crates/acdevtool`): 在 QEMU 里起一台 Dopame OS 客户机
  (Linux 上用 KVM, Windows 上 WHPX, macOS 上 HVF), 在里面跑你的应用.

运行时本身 (V8、DOM 和渲染器、`acde:` 模块) 是运行时库 [libacde](https://github.com/0x00-Community/libacde),
检出在子模块 `vendor/libacde-next`.

## 快速开始

```sh
# 安装 (Linux、macOS)
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
# 安装 (Windows, PowerShell)
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex
# 或者, 已有 Node.js 22.3 及以上时
npm install -g acde

acde new my-app --template react   # 或: bun create acde / npm create acde
cd my-app
acde dev                           # 跑起来; 每次保存都重新构建、刷新
acde test                          # 端到端测试, 每个测试一个独立的运行时
acde install                       # 构建并把包装到本机
```

安装脚本只装 npm 包 `acde`, 缺 Node.js 时先装 Node.js (在终端里先问). 本机用的 acdev-win 由 npm 随 acde 一起装上.

模板: `html` (默认)、`react`、`vue`、`svelte`、`solid`、`preact`、`vanilla`、`next`、`nuxt`、`sveltekit`、`astro`、`desktop`.
已有的 Electron 工程不改代码就能构建成 acde 应用; 还没覆盖的 Electron 接口见 [docs/agents/electron.md](docs/agents/electron.md).

`acde doctor` 检查本机缺不缺 `acde dev` 和 `acde test` 要的东西; `acde doctor --fix` 能修的直接修.

### 环境要求

| | 用于 | 版本 |
| --- | --- | --- |
| bun 或 Node.js | 命令行 | bun ≥ 1.4, Node.js ≥ 22.3 |
| bun | `acde test` | ≥ 1.4 |
| 支持 DX12、Metal 或 Vulkan 的 GPU | acdev-win | |
| QEMU | `acde vm` | |

## 命令

`acde --help` 列出全部命令; `acde <命令> --help` 看它的选项和例子. 命令分几组:

- **工程:** `new`、`check`、`build`、`install`、`uninstall`、`sdk`
- **开发:** `dev`、`test`、`doctor`、`push`
- **查看运行中的会话:** `webs`、`inspect`、`query`、`act`、`eval`、`shot`、`console`、`network`、`wait`、`devtools`、`stop` 等
- **模拟器:** `vm`
- **Agent:** `mcp`、`skills`

## 编码 agent

- `acde mcp` 把会话工具提供给任意 MCP 客户端, 例如 `claude mcp add acde -- acde mcp`.
- 同样的工具也是普通命令 (`acde eval`、`acde shot`、`acde query`、`acde act` …), 有 shell 就够了.
- `acde skills install` 把 acdev skill 装给本机找到的编码 agent.

## 从源码构建

```sh
git clone --recurse-submodules https://github.com/0x00-Community/acdev.git
cd acdev
cargo build -p acdev                              # acdev-win: target/debug/acdev-win
cd npm && bun install && bun run acde -- --help   # 从源码跑 acde
```

从检出跑的 acde 没有平台包, 要用参数给它编出来的 acdev-win: `acde dev --acdev-win <检出>/target/debug/acdev-win`.

libacde 依赖一个 Blitz fork 和 acde-scene, 这两个是 GitHub 上的私有仓库, 经 ssh 拉取. 没有它们的权限, 从源码构建解析不了依赖;
从 npm 装 acde 会带上编好的 acdev-win. 细节见 [docs/agents/runtime-build.md](docs/agents/runtime-build.md).

## 文档

- 第一次接触: [docs/humans.md](docs/humans.md).
- 权威说明, 和代码同步: [docs/agents.md](docs/agents.md).

## 许可证

[AGPL-3.0-only](LICENSE).
