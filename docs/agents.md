# 给 Agent 的文档目录

`docs/agents/` 是权威版本, 随代码一起改. 命令行的路径相对 `npm/`, 调试运行时的相对仓库根, 每篇开头注明. 运行时库的文档在 libacde 的 `docs/agents/`.

| 什么时候读 | 文件 |
| --- | --- |
| 改说明或新增说明文档 | [agents/writing-docs.md](agents/writing-docs.md) |
| 改运行时库 (libacde: V8、DOM、渲染、`acde:` 模块、存储、网页接口、清单规则、SDK、`protocol/`、C 接口、WPT) 或要弄清各仓的分工 | libacde 的 `AGENTS.md` 和它的 `docs/agents/` |
| 改 VM 模拟程序 acdev-vm (`crates/acdev-vm`) 本身: 子命令、版本行、构建 (含 musl 交叉编译)、acde 怎样找和核对客户机构建 | [agents/acdev-vm.md](agents/acdev-vm.md) |
| 改客户机设备守护进程 acdevd (`acdev-vm devd`, `crates/acdev-vm/src/devd/`): vsock、推送、运行、停止的协议 | [agents/devd.md](agents/devd.md) |
| 改客户机代理 acdev-agent (`acdev-vm agent`, `crates/acdev-vm/src/agent/`): 管家开发钩子、合成器驱动、时间线进 journald | [agents/agent.md](agents/agent.md) |
| 改 acdev 自己的客户机窗口 `acdevtool view` (`crates/acdevtool`): QEMU 的 D-Bus 显示、画面、键鼠 | [agents/viewer.md](agents/viewer.md) |
| 改 `acde vm` (`npm/src/vm/`): 在 QEMU 里起 Dopame OS 客户机 (KVM)、把文件送进客户机、串口日志、截图 | [agents/vm.md](agents/vm.md) |
| 起客户机缺 QEMU、固件或加速, 或改 Windows (WHPX)、macOS (HVF)、aarch64、WSL2 上的差别 | [agents/vm/host.md](agents/vm/host.md) |
| 改客户机目录、镜像的取得与装出、`--fresh`、`acde vm provision` | [agents/vm/image.md](agents/vm/image.md) |
| 改客户机工具包 acdev-guest-tools | [agents/vm/guest-tools.md](agents/vm/guest-tools.md) |
| 改模拟硬件: 声音、U 盘、睡眠、双屏、Wi-Fi、蓝牙、电池 | [agents/vm/hardware.md](agents/vm/hardware.md) |
| 不走登录页, 直接把合成器和测试客户端放进客户机跑 | [agents/vm/compositor.md](agents/vm/compositor.md) |
| 弄清调试运行时在各仓架构里的位置、`src/` 各文件做什么、`acde` 怎么找 acdev-win | [agents/architecture.md](agents/architecture.md) |
| 改窗口模拟器 `acdev-win` 的命令行: `serve` 的参数和 JSON 配置、`--control-fd` 的就绪行、`--version`、它不读的环境变量 | [agents/serve.md](agents/serve.md) |
| 在本地编译、运行 `acdev-win`, 或让源码跑的 `acde dev` 用上它; 选编译配置 (`dev` / `guest` / `release`)、产物目录 `CARGO_TARGET_DIR` | [agents/runtime-build.md](agents/runtime-build.md) |
| 改宿主窗口、合成、出帧、GPU、输入、窗框、菜单、headless 或系统能力 (`crates/hostwin`) | [agents/hostwin.md](agents/hostwin.md) |
| 了解命令行的启动速度、仓库脚本、工程与安装目录, 或写要在 bun 和 Node 上都跑的代码 | [agents/cli-overview.md](agents/cli-overview.md) |
| 加改命令行的命令或参数, 改帮助、颜色、stderr 格式、退出码、`check --platform` 或 `acde:` 导入检查 | [agents/cli-commands.md](agents/cli-commands.md) |
| 改 `acde new`、模板、包管理器选择、SDK 依赖写法或 `acde sdk` | [agents/acde-new.md](agents/acde-new.md) |
| 改 `acde build` / `install`: 工程与包、框架识别、打包器、`public/`、后端和 preload (含 Windows 通道模式) | [agents/acde-build.md](agents/acde-build.md) |
| 改 Electron 应用的支持: 认 Electron 工程、打包、主进程的 `electron` 模块、页面里的 preload 和 IPC | [agents/electron.md](agents/electron.md) |
| 改 `acde` 怎么找、查、选 acdev-win / acdev-vm: `--acdev-win` / `--acdev-vm`、平台包 `@dopame/<种类>-<平台>`、`--version` 行的检查、命令表 (`npm/src/binaries/`) | [agents/acde-binaries.md](agents/acde-binaries.md) |
| 改 `acde doctor` 的检查项、修法文字或 `--fix` (运行时的 GPU 由一次 `acdev-win serve --headless` 的就绪行得来) | [agents/acde-doctor.md](agents/acde-doctor.md) |
| 改 `acde dev`: 契约级别检查、stderr 过滤、监听重建、热重载、信号、一个工程一个会话、会话文件、dev IPC 连接 | [agents/acde-dev.md](agents/acde-dev.md) |
| 改 `webs` / `eval` / `shot` / `inspect` / `act` 等会话命令、批准命令、devtools、driver、截图、trace、MCP 工具或 `acde test` | [agents/devtools-driver-mcp.md](agents/devtools-driver-mcp.md) |
| 打包, 改 `npm/scripts/dist.ts`、`scripts/release/install.sh` / `install.ps1`、npm 平台包、发布与旧包弃用 (`scripts/release/npm-*.ts`)、launcher 或安装目录布局 | [agents/release-distribution.md](agents/release-distribution.md) |
| 改 `npm/skills/acdev/`、`acde skills`、`scripts/release/install.md`, 或对外行为变了要同步文档 | [agents/skills.md](agents/skills.md) |
| 改命令行和运行时之间的东西: 清单校验、运行时命令行与环境变量、后端启动、Windows 后端契约 | [agents/contract-with-libacde.md](agents/contract-with-libacde.md) |
| 跑或加命令行的测试, 在 Windows 上跑 `bun test` | [agents/cli-tests.md](agents/cli-tests.md) |
| 挑下一件命令行的事做, 或判断某个功能是不是已经计划过 | [agents/roadmap.md](agents/roadmap.md) |
