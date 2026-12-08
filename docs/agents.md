# 给 Agent 的文档目录

`docs/agents/` 是权威版本, 随代码一起改. 命令行的路径相对 `npm/`, 调试运行时的相对仓库根, 每篇开头注明. 运行时库的文档在 libacde 的 `docs/agents/`.

| 什么时候读 | 文件 |
| --- | --- |
| 改说明或新增说明文档 | [agents/writing-docs.md](agents/writing-docs.md) |
| 改运行时库 (libacde: V8、DOM、渲染、`acde:` 模块、存储、网页接口、清单规则、SDK、`protocol/`、C 接口、WPT) 或要弄清各仓的分工 | libacde 的 `AGENTS.md` 和它的 `docs/agents/` |
| 改客户机设备守护进程 acdevd (`crates/acdevd`): vsock、推送、运行、停止的协议 | [agents/devd.md](agents/devd.md) |
| 改客户机代理 acdev-agent (`crates/acdev-agent`): 管家开发钩子、合成器驱动、时间线进 journald | [agents/agent.md](agents/agent.md) |
| 改 acdev 自己的客户机窗口 `acdevtool view` (`crates/acdevtool`): QEMU 的 D-Bus 显示、画面、键鼠 | [agents/viewer.md](agents/viewer.md) |
| 改 `acdev vm` (`npm/src/vm/`): 在 QEMU 里起 Dopame OS 客户机 (KVM)、把文件送进客户机、串口日志、截图 | [agents/vm.md](agents/vm.md) |
| 起客户机缺 QEMU、固件或加速, 或改 Windows (WHPX)、macOS (HVF)、aarch64、WSL2 上的差别 | [agents/vm/host.md](agents/vm/host.md) |
| 改客户机目录、镜像的取得与装出、`--fresh`、`acdev vm provision` | [agents/vm/image.md](agents/vm/image.md) |
| 改客户机工具包 acdev-guest-tools | [agents/vm/guest-tools.md](agents/vm/guest-tools.md) |
| 改模拟硬件: 声音、U 盘、睡眠、双屏、Wi-Fi、蓝牙、电池 | [agents/vm/hardware.md](agents/vm/hardware.md) |
| 不走登录页, 直接把合成器和测试客户端放进客户机跑 | [agents/vm/compositor.md](agents/vm/compositor.md) |
| 弄清调试运行时在各仓架构里的位置、`src/` 各文件做什么、`acdev` 怎么找运行时 | [agents/architecture.md](agents/architecture.md) |
| 在本地编译、运行 `acdev runtime`, 或让 1.x 源码跑的 `acdev dev` 用上它; 选编译配置 (`dev` / `guest` / `release`)、产物目录 `CARGO_TARGET_DIR` | [agents/runtime-build.md](agents/runtime-build.md) |
| 改宿主窗口、合成、出帧、GPU、输入、窗框、菜单、headless 或系统能力 (`crates/hostwin`) | [agents/hostwin.md](agents/hostwin.md) |
| 了解命令行的启动速度、仓库脚本、工程与安装目录, 或写要在 bun 和 Node 上都跑的代码 | [agents/cli-overview.md](agents/cli-overview.md) |
| 2.x 的命令表 (`src/cli/dispatch.rs`) 和 1.x 的命令、参数, 改帮助、颜色、stderr 格式、退出码、`check --platform` 或 `acde:` 导入检查 | [agents/cli-commands.md](agents/cli-commands.md) |
| 改 `acdev new` (2.x: `src/cli/new.rs`; 文档记的是 1.x)、模板、包管理器选择、SDK 依赖写法或 `acdev sdk` | [agents/acde-new.md](agents/acde-new.md) |
| 改 `acdev build` (2.x: `src/cli/build.rs`、`scripts/cli/build.mjs`) / 1.x `install`: 工程与包、框架识别、打包器、`public/`、后端和 preload (含 Windows 通道模式) | [agents/acde-build.md](agents/acde-build.md) |
| 改 Electron 应用的支持: 认 Electron 工程、打包、主进程的 `electron` 模块、页面里的 preload 和 IPC | [agents/electron.md](agents/electron.md) |
| 改运行时自检 `acdev runtime doctor` (`src/doctor.rs`, 2.x 唯一的 doctor), 或 1.x `acdev doctor` 的检查项、修法文字、`--fix` | [agents/acde-doctor.md](agents/acde-doctor.md) |
| 1.x 的 `acdev dev` (2.x 没有): 契约级别检查、stderr 过滤、监听重建、热重载、信号、一个工程一个会话、会话文件、dev IPC 连接 | [agents/acde-dev.md](agents/acde-dev.md) |
| 1.x 的 `webs` / `eval` / `shot` / `inspect` / `act` 等会话命令、批准命令、devtools、driver、截图、trace、MCP 工具或 `acdev test` (2.x 都没有) | [agents/devtools-driver-mcp.md](agents/devtools-driver-mcp.md) |
| 打包, 改 `npm/scripts/dist.ts`、`scripts/release/install.sh` / `install.ps1`、launcher 或安装目录布局 | [agents/release-distribution.md](agents/release-distribution.md) |
| 改 `npm/skills/acdev/`、1.x 的 `acdev skills`、`scripts/release/install.md`, 或对外行为变了要同步文档 | [agents/skills.md](agents/skills.md) |
| 改命令行和运行时之间的东西: 清单校验、运行时命令行与环境变量、后端启动、Windows 后端契约 | [agents/contract-with-libacde.md](agents/contract-with-libacde.md) |
| 运行或添加原生命令行测试 | [agents/cli-tests.md](agents/cli-tests.md) |
| 挑下一件命令行的事做, 或判断某个功能是不是已经计划过 | [agents/roadmap.md](agents/roadmap.md) |
