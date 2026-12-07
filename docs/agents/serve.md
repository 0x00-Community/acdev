# acdev-win: 窗口模拟器的命令行 (`src/main.rs`, `src/serve.rs`, `src/control.rs`)

> 路径相对仓库根。规格见 [acdev#17](https://github.com/0x00-Community/acdev/issues/17) 第 2 节「Command line of the binaries」和第 5 节, 实现是 #20。

根包 `acdev` 只出一个二进制 `acdev-win` (`[[bin]]`)。照 workerd: 它只执行, 不管工程、模板、包管理器、自检; 命令行的一切在 JS 那边 (`npm/` 的 `acde`)。

## 命令

```text
acdev-win serve [<配置文件> | --config-stdin] [--control-fd N] [--<设置> …]
acdev-win --version
```

- `--help` / `-h` / 不给参数: 只印上面两行, 退出 0。别的第一个参数一行 `acdev-win: unknown command <它>` 加用法, 退出 2: 没有 `app` / `desktop` / `lock` / `desktops` / `sessions` / `applications` / `open` / `run` / `doctor` 子命令。
  `desktops`、`sessions`、`applications`、`open` 在 1.x 的启动器里早就不认 (`LaunchArgs` 只收 `app` / `desktop` / `lock` / `service`), 是死命令; `run` (在一个 isolate 里跑模块) 照 #17 第 3 节丢掉; `app` / `desktop` / `lock` 换成 `serve --app` / `--desktop` / `--lock`; `doctor` 整个删掉, 检查在 JS 的 `acde doctor` (`npm/src/doctor.ts`, 见 `acde-doctor.md`)。
  libacde 的 `acde::common` 还在 (acdes 用), `acdev-win` 不调它。
- `--version`: 一行 `acdev-win <版本> (contract level <N>, min level <M>, protocol <P>, target <三元组>)`。契约级别是 libacde 的 `acde::API_LEVEL` / `acde::MIN_API_LEVEL` (`acde-api/api-level`、`min-api-level`), 协议版本是 `serve::PROTOCOL` (现在 1: 参数、控制描述符那一行、dev IPC 不兼容地改了才加), 目标是编译时的 Rust 目标三元组 (`src/build.rs` 设 `BUILD_TARGET`)。acde 用 `Binary.parse` (`npm/src/binaries/check.ts`) 读这一行, 见 `acde-binaries.md`。

## serve 的设置

设置来自三处, 后面的盖前面的: 配置文件或 `--config-stdin` 的 JSON 对象 → 命令行参数。`--package-dir` 是追加 (配置里的在前)。配置里的键是参数名的驼峰写法 (`--package-dir` → `packageDirs`, 值是数组; 开关是 `true` / `false`), 不认的键、类型不对的值都是错误 (退出 2, 一行原因加用法到 stderr)。配置文件里的相对路径按文件所在目录解析 (应用包的配置写 `"packageDirs": ["packages"]`), 参数里的按当前目录。

| 参数 | 配置键 | 作用 | 以前的环境变量 |
| --- | --- | --- | --- |
| `--app ID\|DIR` / `--desktop ID\|DIR` / `--lock ID\|DIR` | `app` / `desktop` / `lock` | 跑什么, 三选一; 都不给时只起宿主 (空屏, 直到被结束), `acde doctor` 用它拿 GPU | 子命令 `app` / `desktop` / `lock` |
| `--package-dir DIR` | `packageDirs` | 包目录, 可多次 | `ACDE_PATH` |
| `--headless` | `headless` | 不开窗口 | `ACDE_HEADLESS` |
| `--size WxH` | `size` | 宿主屏幕的 CSS 尺寸 | `ACDE_SIZE` |
| `--scale N` | `scale` | headless 的缩放, 0.5–4 | `ACDE_SCALE` |
| `--storage DIR` / `--memory-storage` | `storage` / `memoryStorage` | 网页存储的根; 只放内存 | `ACDE_STORAGE` (空 = 内存) |
| `--places DIR` | `places` | 共享位置的沙箱目录 (各位置的目录仍经系统变量 `XDG_<名>_DIR` 给) | `ACDE_PLACES` |
| `--color-scheme light\|dark` | `colorScheme` | 配色 | `ACDE_COLOR_SCHEME` |
| `--backend-runtime bun\|node` | `backendRuntime` | 后端没写 `runtime` 时先找哪个 | `ACDE_RUNTIME` |
| `--dev ENDPOINT` | `dev` | 开发模式和 dev IPC 的端点 (Unix 套接字路径或 Windows 命名管道) | `ACDE_DEV` |
| `--inspect-backend PORT` | `inspectBackend` | 后端带调试器起, 要 `--dev` | `ACDE_INSPECT_BACKEND` |
| `--debug-dir DIR` | `debugDir` | 页面的 `debug` 服务 | `ACDE_DEBUG_DIR` |
| `--seconds N` / `--shot FILE` / `--shot-after MS` | `seconds` / `shot` / `shotAfter` | 交给启动器: N 秒后结束、截图; 要有 app / desktop / lock | 同名参数 |
| `--null-audio` | `nullAudio` | 没有声音 | `ACDE_AUDIO=null` |
| `--fake-capture` | `fakeCapture` | 假摄像头和麦克风 | `ACDE_CAPTURE=fake` |
| `--frame-style mac\|windows` | `frameStyle` | 标题栏样式 | `ACDE_FRAME_STYLE` |
| `--hud` | `hud` | 帧率面板开着起来 | `ACDE_HUD` |
| `--no-vsync` | `noVsync` | 不跟显示器刷新 (macOS) | `ACDE_NO_VSYNC` |
| `--host-dump DIR` / `--host-fault F[:MS]` | `hostDump` / `hostFault` | 合成器转储、注入故障 | `ACDE_HOST_DUMP` / `ACDE_HOST_FAULT` |
| `--gpu-allow-cpu` / `--gpu-cache-dir DIR` | `gpuAllowCpu` / `gpuCacheDir` | 交给 libacde 的 `gpu_allow_cpu` (只有 acdes 会话的设备读它; 宿主窗口只有软件适配器时不用它也会用, 见 `hostwin.md`「GPU」); 管线缓存目录 (绝对路径) | `ACDE_GPU_ALLOW_CPU` / `ACDE_GPU_CACHE_DIR` |
| `--no-code-cache` / `--code-cache-dir DIR` | `noCodeCache` / `codeCacheDir` | V8 代码缓存 | `ACDE_CODE_CACHE` / `ACDE_CODE_CACHE_DIR` |
| `--paint-verify` / `--canvas-max-commands N` / `--web-fps N` | `paintVerify` / `canvasMaxCommands` / `webFps` | 渲染诊断 | `ACDE_PAINT_VERIFY` / `ACDE_CANVAS_MAX_COMMANDS` / `ACDE_WEB_FPS` |
| `--profile-dir DIR` / `--profile-seconds N` | `profileDir` / `profileSeconds` | V8 采样 profile | `ACDE_PROFILE_DIR` / `ACDE_PROFILE_SECONDS` |
| `--js-dir DIR` | `jsDir` | debug 构建从目录读内嵌的 JS 包 | `ACDEV_JS_DIR` |
| `--log FILTER` | `log` | 日志过滤 (env_logger 写法); 不给时用 `RUST_LOG` (不是我们的变量) | `RUST_LOG` |

`serve` 解析完先把 libacde 的部分交给 `acde::settings::give`、宿主窗口的部分交给 `acde_hostwin::configure` (都在任何代码读设置之前; 读过了就拒绝, 退出 1), 再起日志和宿主。给了设置以后, libacde 不读环境里的这些名字, 页面和启动器看到的环境里也没有 `ACDE_*` / `ACDEV_*` (libacde `docs/agents/dev/build-run.md`「设置从哪来」)。

## 控制描述符 (`--control-fd N`)

照 workerd 的 `--control-fd`: 宿主起来后往描述符 N 写一行 JSON, 然后关掉它。Unix 上接管 N 并设 `FD_CLOEXEC` (后端、`osascript` 等子进程不继承); Windows 上 N 是 CRT 描述符 (Node / Bun 的 `stdio` 第 4 项经 `lpReserved2` 交来的), 取它的句柄并去掉继承标志 (Windows 上没编过, 只按代码推)。

「起来」指: GPU 适配器选好、窗口 (或 headless 的假屏) 和合成器起来、`--dev` 的端点已经在听 (先绑再报, 父进程读到这一行就能连)、启动器的线程已经起了。不等页面加载完。

```json
{"ready":true,"pid":123,"version":"1.3.0","protocol":1,"dev":"/…/acde-dev-456.sock","cdp":51234,"headless":true,
 "screen":{"width":1440,"height":900,"scale":1},
 "gpu":{"name":"Apple M3 Pro","backend":"metal","type":"IntegratedGpu","driver":"","driverInfo":"","vendor":0,"device":0,
        "cpu":false,"tier":"WebGPU features","renderer":{"computeShaders":true,"storageBuffersPerStage":29,"workgroupInvocations":1024}}}
```

`gpu` 是宿主窗口实际开成的设备 (`acde_hostwin::Ready`, 取自 libacde 的 `Gpu`): 适配器信息 (`name` … `device`), 加上 #46 起的三项, 都是加出来的, 协议版本不变
(#17: 只加不改时不升协议; 没有这几项的旧 acdev-win, `acde doctor` 照旧的说法报):
- `cpu`: 适配器是软件的 (wgpu `DeviceType::Cpu`: lavapipe / llvmpipe、WARP). 只有它时宿主窗口照样用它, 页面画得对, 只是在 CPU 上画、慢.
- `tier`: 设备开成的档位, `WebGPU features` (适配器的全部 WebGPU 可选特性) → `no optional features` → `vello's minimum limits` (见 `hostwin.md`「GPU」);
  不是第一档时页面的 WebGPU 拿不到可选特性. 不知道时为 `null`.
- `renderer`: 这块设备上渲染器 (vello) 依赖的几项的值 (`acde::vello::Capacity`): 有没有计算着色器、每个着色器阶段的存储缓冲数、一个工作组的调用数 (取
  `max_compute_invocations_per_workgroup` 和 `max_compute_workgroup_size_x` 的小者). 门槛在 libacde (`Capacity::VELLO`: 要有、8、256), 不够的设备
  宿主窗口不用 (换下一个适配器, 都不够就是下面的 `ready: false`, `error` 写着 `vello cannot draw on it: …`), 所以 `ready: true` 时它们总是够的.
  不报 WebGPU 可选特性的清单: vello 一个也不依赖 (没有 `SHADER_F16` 也照常画).

`cdp` 是开发模式下 CDP 端点 (`127.0.0.1`) 的端口, 不是开发模式时为 `null`。起不来时 (没有可用的 GPU、窗口或合成器失败、端点绑不上) 写 `{"ready":false,"pid":…,"error":"…"}` 并非零退出; 没写任何一行就退出 (崩溃) 时父进程读到 EOF。没给 `--control-fd` 时这一行只进日志 (info)。

## 环境变量: 读什么、不读什么

二进制在运行路径上不读我们自己的环境变量 (`ACDE_*` / `ACDEV_*`), 由 `npm/test/host/serve.test.ts` 守着: 一项总跑, 查 `src/` 和 `crates/hostwin/src` 测试以外的代码里没有 `"ACDE_…"` / `"ACDEV_…"` 字面量; 有真的二进制时 (`ACDEV_HOST_E2E=1`) 再把一堆互相矛盾的 `ACDE_*` 放进环境起 `serve --headless --size 800x600`, 就绪行必须照参数 (800x600、没有 `dev`、没有 CDP)。libacde 里按环境读的代码只在 `Settings::from_env` (给 acdes 用), `acdev-win` 先 `give` 了就走不到。还读的只有系统和生态的: `HOME`、`PATH`、`XDG_*` (含共享位置的 `XDG_<名>_DIR`)、`TMPDIR`、`DISPLAY` / `WAYLAND_DISPLAY`、`LANG` / `LC_*` / `LANGUAGE`、代理变量、`RUST_LOG` (没给 `--log` 时)、`MESA_D3D12_DEFAULT_ADAPTER_NAME`、wgpu 自己的 `WGPU_*`。

运行时给子进程设的变量不归这条规则管 (#17 第 5 节「Between parent and child」说的是 acde 起二进制), 现在照旧; 换成参数或 `acde:backend` 的 `info` 要改 libacde (它建后端的环境) 和 `npm/src/session/` 里读它们的 preload, 两边一起改:

- 应用后端: `ACDE_APP_ID`、`ACDE_APP_DATA`、`ACDE_APP_SOCKETS`、`ACDE_APP_CHANNEL`、`ACDE_APP_CONTROL`、`ACDE_APP_CALLS`、`ACDE_PLACES`、`PORT`、`NODE_ENV`、代理变量。
- 桌面后端: `ACDE_DEV`、`ACDE_STORAGE`、`ACDE_MANAGER=stdio`。
- Electron 应用的子进程: `ACDE_ELECTRON_NODE`、`ACDE_ELECTRON_UTILITY` (`npm/src/electron/runtime/`)。

macOS 通知以前经环境变量 `ACDE_NOTIFY_*` 把文字交给 `osascript`, 现在是 `osascript -l JavaScript -e <脚本> -- <标题> <正文> <副标题>` 的参数 (`run(argv)` 读), 页面的文字仍不进脚本。

## acde 怎么起它 (`npm/src/session/serve.ts`)

`acde dev` 起 `acdev-win serve --control-fd 3 --app|--desktop|--lock … --package-dir <构建目录>… --dev <端点> --places <目录> --backend-runtime bun|node [--headless] [--inspect-backend N]`,
`stdio` 第 4 项是管道, 读到那一行 (`Serve.ready`) 才连 dev IPC (以前是轮询端点)。给它的环境里去掉了所有 `ACDE_*` / `ACDEV_*`。
上表的运行时设置 (除 `--gpu-allow-cpu`、`--log` 和交给启动器的几项) 也是 `acde dev` 自己的同名参数 (`npm/src/session/settings.ts` 的 `Settings.RUNTIME`),
JS 这边先验值、把目录换成绝对路径, 再原样接在构建结果后面; acde 不读环境变量, 见 `acde-dev.md`。

## macOS 应用包 (`src/bundle.rs`)

见 `runtime-build.md`「macOS 应用包」: Finder 不带参数起包里的 `Contents/MacOS/<名>` 时, 它等于 `acdev-win serve <Contents/Resources/acdev-win.json> --places ~/<名> [给的参数]`。
