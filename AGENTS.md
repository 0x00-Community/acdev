# acdev

acdev 是 Dopame 的开发仓库, 方向是多平台模拟器: 内部用各平台的硬件虚拟化 (Linux KVM、Windows WHPX、macOS Hypervisor.framework) 跑装着 Dopame OS 的虚拟机, 开发者工具内置其中. 现在仓库里有:

- 仓库根 `src/` 和 `crates/hostwin`: 跨平台调试运行时 `acdev runtime` (宿主窗口).
- `npm/`: 开发者命令行 `acdev` (TypeScript), 跑在开发者已有的 bun ≥ 1.4 或 Node.js ≥ 22.3 上.
- `crates/acdevd`、`crates/acdev-agent`、`crates/acdevtool` 与 `npm/src/vm/`: QEMU 客户机、客户机里的守护进程与代理、acdev 自己的客户机窗口.

运行时库在 libacde, 是子模块 `vendor/libacde-next` (`Akira-TL/libacde-next`, 钉提交号; 检出用 `git clone --recurse-submodules`), 以 path 依赖链它 (代码里 `use acde::…`). 跨仓契约 (包清单与清单规则、SDK `@acde/api`、契约级别、`acde_*` 协议) 和运行时的文档都在 libacde. 开源, 许可证 AGPL-3.0-only. 给人看的介绍是 `README.md` / `README.zh-CN.md` 和 `docs/humans/`; 给 Agent 的说明在本文件和 `docs/agents/`, 子目录不放 AGENTS.md.

第一原则同 libacde 的 AGENTS.md: 不许在任何层次上魔改 web 接口; 系统能力只经 `acde:` 内置模块, 进程内注入, 不是 RPC. acdev 自己的补充:

- 开发者工具内置进 acdev, 不依赖 Chrome; 现在 `acdev devtools` 还借 Chrome / Edge 打开, 见 `docs/agents/devtools-driver-mcp.md`.
- SDK `@acde/api` 在 libacde 的 `acde-api/`, 命令行以 `file:../vendor/libacde-next/acde-api` 引用; 清单规则在 libacde 的 `manifest/`, `npm/src/manifest/` 只是转出它的薄壳; Vite 插件在 `npm/src/vite-plugin.ts`.
- 宿主窗口运行时的 `acde:` 一致性用 acde-RFC 的 `runner/` 验 (`acdev dev` 跑这个应用).

## 文件放哪

顶层目录各放什么:

- `src/`: `acdev runtime` 本体 (Rust 根包, 产品二进制), 含 `build.rs` 和 macOS 的 `Info.plist`.
- `crates/`: 其余 Rust crate, 目录名就是产物名: `hostwin` (宿主窗口, 根工作区成员)、`acdevd` (客户机守护进程)、`acdev-agent` (客户机代理)、
  `acdevtool` (主机侧的套接字转发与客户机窗口). 后三个编 musl 或各自的目标, 是各带 `.cargo/config.toml` 的独立工作区.
- `npm/`: 开发者命令行 `acdev` 这个 JS 包: `src/` 源码 (较大的功能各占一个子目录, 如 `vm/`、`mcp/`、`driver/`)、`test/` 测试 (按功能分子目录)、
  `scripts/` 包自己的构建与打包脚本、`templates/` `acdev new` 的模板、`skills/acdev/` 随包发的 skill、`bin/` 入口、`create-acde/` `bun create acde`.
- `scripts/`: 不随包发的脚本. `scripts/release/` 放发版用的安装器 (`install.sh`、`install.ps1`、`install.md`) 和发版检查 `release-guard.ts`;
  开发用的直接放 `scripts/` (`scripts/vm.sh`).
- `vendor/`: 子模块 `libacde-next`, 不在这里改.
- `docs/`: `docs/agents/` 给 Agent, `docs/humans/` 给人.
- 根目录只放入口、清单与配置: `Cargo.toml`、`rustfmt.toml`、`LICENSE`、README、本文件.

新文件放哪: 先看它属于哪一层 (宿主运行时、客户机程序、命令行), 进那一层的目录; 命令行里属于已有功能的放进那个功能的子目录,
一个新功能有几个文件就新开子目录. 测试放 `npm/test/` 下与源码功能对应的子目录; Rust 单元测试写在被测模块里.
只给打包用的脚本进 `npm/scripts/`, 只给发版用的进 `scripts/release/`.

不许放的地方:

- 根目录 (新增配置要有工具规定它在根上).
- `utils`、`common`、`misc`、`helpers` 这类杂物箱目录 (`npm/test/helpers.ts` 是测试共用的辅助, 只放测试辅助).
- `logs/`、`target/`、`dist/`、`.vm/` 这类不进 Git 的目录: 脚本和要保留的数据不放进去.

命名: Rust 文件、模块用 snake_case; TypeScript 文件、目录和脚本用小写加中划线; crate 目录与包产物同名; 名字说明用途, 改了用途就跟着改名.

一个目录直接放的文件一般不超过 8 个, 多了按职责分子目录; `npm/skills/acdev/references/` 的 skill 文档按 skill 的约定平铺, 不受此限.

以后再整理 (协作者正在改, 暂不搬): `npm/src` 根上平铺了四十多个文件, 计划把构建相关的 (`bundler.ts`、`frameworks.ts`、`inline-styles.ts`、
`vite-plugin.ts`、`listen.ts`、`listen-bundle.ts`、`changes.ts`、`imports.ts`) 归到 `npm/src/build/`, 会话与连接的 (`ipc.ts`、`sessions.ts`、`sockets.ts`、
`channel.ts`、`runtime.ts`) 归到 `npm/src/session/`. 在那之前新文件不再往 `npm/src` 根上加, 放进对应功能的子目录.

## 代码约定

- 许可证 AGPL-3.0-only: 仓库根 `LICENSE` 和 `npm/LICENSE` 是同一份全文, Cargo.toml 写 `license = "AGPL-3.0-only"`, package.json 写 `"license": "AGPL-3.0-only"`. Rust 包 `publish = false`.
- Rust 和 TypeScript 代码不写注释, 要说明的写进 `docs/agents/` 里对应的文件. 例外: 版权和许可证行、工具指令 (`/// <reference>`, `@ts-expect-error`). derive 要读的文字写成属性.
- 命令行的日志和输出只用英文; 同一份命令行代码在 bun 和 Node 上都跑, `Bun.*`、`bun:*`、宏只能出现在 bun 专属的路径上 (见 `docs/agents/cli-overview.md`「bun 和 Node」).
- 命令、参数、配置字段、清单、`acde:` 模块、测试 API、MCP 工具、对外可见的行为变了, 同一个提交里改 skill (`npm/skills/acdev/`, 见 `docs/agents/skills.md`); skill 只写对外的用法, 实现和取舍写在 `docs/agents/`.
- 系统调用走 rustix, 不直接依赖 libc; rustix 没有的用专门的 crate (signal-hook、jiff). 按平台的代码用 `#[cfg]` / `cfg_select!`, 先用 std.
- 依赖版本 1.0 及以上只写主版本号 (`wgpu = "30"`), 0.x 写到次版本 (`log = "0.4"`), 用最新的. 0.x 只写 `"0"` 时, workspace 版本号一变 cargo 会把它们解到旧锁里的老版本上.
- `Cargo.lock` 不入库, 按子模块里的 libacde 解析; acde-scene 以 git 依赖钉和子模块里 libacde 同一个提交. 升 libacde 就是把子模块指到新提交, 同时对齐 acde-scene 的 `rev`. 更新依赖见 `docs/agents/runtime-build.md`「依赖与 Cargo.lock」. `npm/bun.lock` 进 git, 改依赖时放在同一个提交里.
- 诊断用 `log` 的宏, 不用 `eprintln!` (测试、命令行输出除外).
- 格式化: Rust 只格式化自己改的文件: `rustfmt --edition 2024 --config-path rustfmt.toml <文件...>` (宽 160). 不跑不带参数的 `cargo fmt` / `cargo fmt --all`: 路径依赖 (子模块 `vendor/libacde-next` 和它的 `vendor/blitz`) 会被一起改写.
- Cargo.toml / package.json 里的仓库地址写 `https://github.com/0x00-Community/acdev-next`.

## 提交与推送

- 仓库在 GitHub [0x00-Community/acdev-next](https://github.com/0x00-Community/acdev-next). 远端只有 `main` (V8) 和 `for-j8` (只有 j8) 两个分支, 不推别的分支; 不 force push, 不 amend / rebase 已推送的提交.
- 提交信息英文 Conventional Commits, 每行不超过 72 字符, 正文写原因和验证情况 (性能数字注明负载), 不加 Co-Authored-By. 只提交自己改的路径, 推前 `git show --stat HEAD` 和 `git log origin/main..HEAD` 看一眼.
- 提交前格式化自己改的文件; 改了 `npm/` 时在 `npm/` 跑 `bun run typecheck`. 测试: 命令行在 `npm/` 跑 `bun test`; 运行时见 libacde 的 `docs/agents/dev/testing.md`. 提交信息写清已验证 / 未验证.
- 两个分支怎么同步: 和引擎无关的功能与修复进 `main`; j8 相关的只进 `for-j8`. 每推一波 `main`, 就把 `main` 合进 `for-j8`,
  只用 merge, 不变基、不强推; 子模块 `vendor/libacde-next` 在 `for-j8` 上始终钉 libacde-next 的 `for-j8` (先同步那边, 再取它的新头).
  第一次合并会带进 `main` 上删 j8 的提交 (f664bf35: 去掉特性 `engine-j8`、改钉 libacde-next 的 `main`): 提交合并前把这些改动还原,
  `for-j8` 的默认特性 `engine-j8` 和 j8 的内容一行不少. 每次合完先在 `for-j8` 上跑默认特性的 `cargo check --workspace --all-targets`
  和 `npm/` 的 `bun test`, 过了才提交、推送.
- acdev 目前只构建不发版, 仓库里没有 CI 工作流; 构建与打包见 `docs/agents/release-distribution.md`.

## 文件路由

每篇什么时候读见 [docs/agents.md](docs/agents.md); 运行时库的文档在 libacde 的 `docs/agents/`. 改说明文档先读 `docs/agents/writing-docs.md`.
