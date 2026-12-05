# 定位、三仓关系与仓库结构

> 路径相对仓库根。

## 是什么

acdev 是 Dopame 的开发仓库, 方向是多平台模拟器. 本仓库有三块: 跨平台调试运行时 `acdev runtime` (仓库根的 `src/` 和 `crates/hostwin`)、
在 QEMU 里跑 Dopame OS 的客户机工具 (`npm/src/vm/`、`crates/acdevd`、`crates/acdev-agent`、`crates/acdevtool`) 和开发者命令行 `acdev` (`npm/`, 见 `docs/agents/cli-overview.md`).
运行时库是子模块 `vendor/libacde-next` 里的 libacde, Dopame OS 上的系统态运行时是 acdes.

窗口模拟器 `acdev-win` (以前叫 `acdev runtime`) 在 Linux / Windows / macOS 的别人桌面里开宿主原生窗口, 跑一个应用 (`acdev-win serve --app <id>`) 或一个桌面
(`acdev-win serve --desktop <id|包目录>`); `acdev dev` 拉起的就是它. 它只有 `serve` 和 `--version`, 设置全是参数 (见 `serve.md`). `acde` 找它: `--acdev-win` 参数, 否则 acde 旁边的平台包 `@dopame/acdev-win-<平台>`, 起之前先查 `--version` (`npm/src/binaries/`, 见 `acde-binaries.md`).

## 仓库结构

- 仓库根的包 `acdev` (`src/`): 可执行文件 `acdev-win`. `main.rs` 只认 `serve` 和 `--version` / `--help`; `serve.rs` 把参数和 JSON 配置解析成 libacde 的
  `acde::settings::Settings` 和 hostwin 的 `Settings`, 在 `acde_hostwin::run` 里起 Broker, `control.rs` 往 `--control-fd` 写就绪的那一行 (见 `serve.md`); `platform.rs` 的 `Host` 是 libacde `Platform` 的宿主窗口实现
  (surface 认领给 hostwin、`Platform::exports` 给启动器的 `native` 加 hostnative 的导出、Windows 的内容类型、文件选择器); `hostnative.rs` 是
  `native.Shell` 等宿主窗口的原生对象, 写成 libacde 引擎无关的 `acde::natives!` 表 (`acde::binding`), 启动器装这一张:
  `Shell` 是 `SHELL_NATIVES`, `Shell.broker()` 返回 `BROKER` 表 (只在某些平台有的方法在表项上写 `#[cfg]`); 状态在启动器线程的线程局部量
  `SHELL` 里, 对象参数经 `args.json` 读, 耗时的事 (截图、捕获、注入序列、审批、打开文件) 返回 `Value::Later`, `onEvents` 的回调是 `Callback`,
  事件经 `acde::event_value` 转成值; `grant` 的 `token` 是十进制字符串 (令牌只是不透明的句柄, 进得了 JSON); `chooser.rs` 先用 `acdev dev` 预设的答案 (选文件夹的打开请求, 即 `acde:fs.choose` 的 `folder`, 先取 `choose folder` 的答案, 没有再取 `choose open` 的), Linux 上不是无头时走 portal
  (`acde::Portal`), 否则用宿主窗口的原生对话框; `bundle.rs` 是 macOS 应用包 (`runtime-build.md`).
- `crates/hostwin`: 宿主窗口和合成 (见 `docs/agents/hostwin.md`).
- 合成器: 现在直接用 libacde 的 acde-gpu (wgpu: Vulkan / OpenGL / Metal / DX12); libacde 抽出合成器接口后, wgpu (vello) 实现搬到本仓库,
  另加 detour 实现.

目录: `src/` 是 acdev runtime 本体 (Rust, 仓库根的包); `crates/hostwin` 宿主窗口; `npm/` 是开发者 CLI `acdev` 这个 JS 包 (连同它自己的构建脚本 `npm/scripts/`); `scripts/release/` 是不随包发的安装器
(`install.sh` / `install.ps1` / `install.md`, 发版时传到 pkgs) 和发版检查 `release-guard.ts`.
