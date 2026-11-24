# acdev

acdev 是 Dopame 的开发仓库, 方向是多平台模拟器: 内部用各平台的硬件虚拟化 (Linux KVM、Windows WHPX、macOS Hypervisor.framework) 跑装着 Dopame OS 的虚拟机, 开发者工具内置其中. 现在仓库里有:

- 仓库根 `src/` 和 `crates/hostwin`: 跨平台调试运行时 `acdev runtime` (宿主窗口).
- `npm/`: 开发者命令行 `acdev` (TypeScript), 跑在开发者已有的 bun ≥ 1.4 或 Node.js ≥ 22.3 上.
- `crates/devd`、`crates/agent`、`crates/tool` 与 `npm/src/vm/`: QEMU 客户机、客户机里的守护进程与代理、acdev 自己的客户机窗口.

运行时库在 [libacde](http://gitea.dopamine/AC/libacde), 和本仓库并排检出 (`../libacde`), 以 path 依赖链它 (代码里 `use acde::…`). 跨仓契约 (包清单与清单规则、SDK `@acde/api`、契约级别、`acde_*` 协议) 和运行时的文档都在 libacde. 开源, 许可证 AGPL-3.0-only. 给人看的介绍是 `README.md` / `README.zh-CN.md` 和 `docs/humans/`; 给 Agent 的说明在本文件和 `docs/agents/`, 子目录不放 AGENTS.md.

第一原则同 libacde 的 AGENTS.md: 不许在任何层次上魔改 web 接口; 系统能力只经 `acde:` 内置模块, 进程内注入, 不是 RPC. acdev 自己的补充:

- 开发者工具内置进 acdev, 不依赖 Chrome; 现在 `acdev devtools` 还借 Chrome / Edge 打开, 见 `docs/agents/devtools-driver-mcp.md`.
- SDK `@acde/api` 在 libacde 的 `acde-api/`, 命令行以 `file:../../libacde/acde-api` 引用; 清单规则在 libacde 的 `manifest/`, `npm/src/manifest/` 只是转出它的薄壳; Vite 插件在 `npm/src/vite-plugin.ts`.
- 宿主窗口运行时的 `acde:` 一致性用 [AC/acde-RFC](http://gitea.dopamine/AC/acde-RFC) 的 `runner/` 验 (`acdev dev` 跑这个应用).

## 代码约定

- 许可证 AGPL-3.0-only: 仓库根 `LICENSE` 和 `npm/LICENSE` 是同一份全文, Cargo.toml 写 `license = "AGPL-3.0-only"`, package.json 写 `"license": "AGPL-3.0-only"`. Rust 包 `publish = false`; npm 上发的包见 `docs/agents/release-distribution.md`.
- Rust 和 TypeScript 代码不写注释, 要说明的写进 `docs/agents/` 里对应的文件. 例外: 版权和许可证行、工具指令 (`/// <reference>`, `@ts-expect-error`). derive 要读的文字写成属性.
- 命令行的日志和输出只用英文; 同一份命令行代码在 bun 和 Node 上都跑, `Bun.*`、`bun:*`、宏只能出现在 bun 专属的路径上 (见 `docs/agents/cli-overview.md`「bun 和 Node」).
- 命令、参数、配置字段、清单、`acde:` 模块、测试 API、MCP 工具、对外可见的行为变了, 同一个提交里改 skill (`npm/skills/acdev/`, 见 `docs/agents/skills.md`); skill 只写对外的用法, 实现和取舍写在 `docs/agents/`.
- 系统调用走 rustix, 不直接依赖 libc; rustix 没有的用专门的 crate (signal-hook、jiff). 按平台的代码用 `#[cfg]` / `cfg_select!`, 先用 std.
- 依赖版本 1.0 及以上只写主版本号 (`wgpu = "30"`), 0.x 写到次版本 (`log = "0.4"`), 用最新的. 0.x 只写 `"0"` 时, workspace 版本号一变 cargo 会把它们解到旧锁里的老版本上.
- `Cargo.lock` 进 git (根上一份, `crates/devd`、`crates/agent`、`relay`、`viewer` 各一份): 依赖只在主动更新时变, CI 一律 `--locked`. 更新依赖见 `docs/agents/runtime-build.md`「依赖与 Cargo.lock」. `npm/bun.lock` 进 git, 改依赖时放在同一个提交里.
- 诊断用 `log` 的宏, 不用 `eprintln!` (测试、命令行输出除外).
- 格式化: Rust 只格式化自己改的文件: `rustfmt --edition 2024 --config-path rustfmt.toml <文件...>` (宽 160). 不跑不带参数的 `cargo fmt` / `cargo fmt --all`: 路径依赖 (并排的 `../libacde` 和它的 `vendor/blitz`) 会被一起改写.
- 构建不从外网取东西: 依赖都从内网 Gitea 取 (libacde 和它的 blitz 子模块、rusty_v8 预编译库、CI 的 action), 见 libacde 的 `docs/agents/dev/build-run.md`「构建不从外网取东西」. Cargo.toml / package.json 里的仓库地址写 gitea (`http://gitea.dopamine/AC/acdev`).

## 提交与推送

- 仓库在内网 Gitea (`origin` = `ssh://git@gitea.dopamine:2333/AC/acdev.git`), 是主仓库; main 和发版 tag 同步到 GitHub [0x00-Community/acdev](https://github.com/0x00-Community/acdev). 远端只有 `main` (加发版和存档的 tag), 不推别的分支; 不 force push, 不 amend / rebase 已推送的提交.
- 提交信息英文 Conventional Commits, 每行不超过 72 字符, 正文写原因和验证情况 (性能数字注明负载), 不加 Co-Authored-By. 只提交自己改的路径, 推前 `git show --stat HEAD` 和 `git log origin/main..HEAD` 看一眼.
- 提交前格式化自己改的文件; 改了 `npm/` 时在 `npm/` 跑 `bun run typecheck`. 测试: 命令行在 `npm/` 跑 `bun test`; 运行时见 libacde 的 `docs/agents/dev/testing.md`. 提交信息写清已验证 / 未验证.
- CI 与发版不在云端试错: 改 CI 工作流或准备发版前, 先在本机或执行机上复现 (本机用 `cargo xwin` 等把各平台构建与打包跑一遍), 全部通过后才动云端; 失败就回本地修, 不连续重跑. 工作流是 `.github/workflows/` 的 `build.yaml`、`test.yaml`、`tag.yaml` (发版的唯一手动入口)、`release.yaml`, 见 `docs/agents/release-distribution.md`.

## 文件路由

每篇什么时候读见 [docs/agents.md](docs/agents.md); 运行时库的文档在 libacde 的 `docs/agents/`. 改说明文档先读 `docs/agents/writing-docs.md`.
