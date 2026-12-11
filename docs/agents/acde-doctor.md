# acdev doctor (`src/doctor.ts`)

> 只记录 1.x。源码仍在 `npm/src/`，但 2.x 的原生 CLI（`src/cli/dispatch.rs`）不调用它。2.1.1 没有 `acdev doctor`，只有运行时自检 `acdev runtime doctor [--json]`（`src/doctor.rs`，见下文「运行时自检」）。

> 路径相对 CLI 包根 `npm/`。

一条命令查完「`acdev dev` 为什么起不来」的常见原因, 每项 `ok` / `warn` / `error` / `skip` 加一条 `fix`. 原则: **和 `acdev dev` 用同一份逻辑, 不另写一套**,
所以 doctor 说的就是 dev 会遇到的:
- 找 acdev runtime: launcher 的 `findAcdert()` (返回 `{path, from: 'ACDEV_RUNTIME' | 'install' | null, problem}`), `requireAcdert()` 就是它加上抛错,
  抛的消息末尾加 `(acdev doctor checks the whole setup)`; doctor 直接显示 `problem` (不带这句).
- 探测 acdev runtime: `DevSession.runtimeLevel` (`acdev runtime --version`, 经 `Runtime.capture`: 带超时跑一个程序、收 stdout / stderr, 起不来时给出原因而不是抛错).
  它现在还回 `failed`: 起不来 (`EACCES`、`ENOENT`)、10 s 没退出、退出码不是 0 (加上 stderr 最后一行, Linux 缺动态库时就是动态链接器那句). `acdev dev` 的契约
  级别检查在级别不符且 `failed` 时把原因写进错误.
- 会话目录: `Sessions.problem(dir)` (不是普通目录、不是自己的), `Sessions.prepare` 也用它; doctor 只看不建.
- 工程: `AppPackage.check()` (就是 `acdev check`)、`AppPackage.platform(<本平台>)` (就是 `--platform`), 不另判.
- skill: `Skills.places` / `Skills.look` (就是 `acdev skills` 的状态).

检查和顺序 (`Doctor.run`; JSON 的 id 在括号里): `acdev` (版本、跑在哪个运行时上、在哪) → `PATH` (`path`: PATH 上第一个 `acdev` realpath 后是否落在这个 acdev
里: 全局装的是版本目录, 检出是仓库; 不在 PATH 上或是别的那个都是警告) → `Bun and Node.js` (`runtimes`: launcher 的 `runtimes()`, 只探测一次, 工程那项也用;
没有 Bun 是警告, 因为 `acdev test` 和 bun 工程要它) → `acdev runtime` (找到没有、从哪来、`--version` 起不起得来、有没有契约级别) → `contract level` (`contract`:
运行时级别和 SDK 的 `API_LEVEL` 不同是错误 (dev 会拒绝); 相同但 acdev runtime 版本不是 SDK 的版本 (配对的那版) 是警告) → 运行时自检 (`runtime.<id>`, 见下) →
`acdev dev sessions` (`sessions`: 会话目录有问题是错误; 列出在跑的; 每个会话连上去问 `permissions`, 3 s 不答是警告) 和每个待答提示一条 `approval` 警告
(应用答之前不开窗口, fix 说批准是用户的决定) → 工程 (见下) → `agent skill` (`skill`: 没装、`outdated` / `broken` 是警告) → `--online` 时 `latest release`
(`latest`: GET `$ACDEV_DIST/latest` (默认 `https://dl.0x00.community/agentcomputer/acdev`), 5 s; 比这个新是警告, fix 是重跑安装器; 取不到是警告).
有 `error` 退出 1. 输出 `Doctor.format`: 每项 `<状态补到 6 列> <标题>: <内容>`, 有 fix 时下一行 7 个空格加 `fix: …`, 最后一行
`acdev doctor: N errors, M warnings` / `no errors, M warnings` / `everything acdev needs is here`; `--json` 是 `{ok, checks: [{id, title, status, summary, fix?}]}`.

- **运行时自检**: 运行时的 `acdev runtime doctor --json` (本仓 `src/doctor.rs`, 见下「运行时自检」), 它的每项变成 `runtime.<id>`, 标题、状态、fix 照搬. 支不支持看
  `acdev runtime --help` 的 stdout 里有没有以 `acdev runtime doctor` (或旧的 `acdert doctor`) 开头的一行, 不按版本号 (同一版本号的开发构建可能有也可能没有). 旧的 acdert 不认 `doctor`, 会把它当成
  会话参数起桌面, 所以不能盲调. 没有时是一条 `runtime` 警告 (版本号和 SDK 相同时 fix 是换一个更新的构建, 不同时是装配对的那版); 60 s 没结束、stdout 不是
  报告都是错误. acdev runtime 没找到或起不来时这项和 `contract` 是 `skip`.
- **工程** (`Doctor.project`): 目录 (参数, 默认当前目录) 里有 `acde.config.jsonc` / `.json` 或 package.json 有 `acde` 字段才算工程; 不是时默认 `skip`,
  给了目录参数就是错误. `project` (`acdev check` 的第一个错误或警告加剩几条, fix `acdev check lists them`)、`platform` (缺必需能力是错误, 可选的写进内容)、
  `dependencies` (工程的包管理器对应的运行时不在 PATH 上是警告; 依赖没装是警告, 像 Node 解析一样往上找 `node_modules/<名字>/package.json`, 所以 workspace
  里提升到上层的也算装了; SDK 版本只报一次: package.json 写的 (`Sdk.state`) 或装的 `@acde/api` 和这个 acdev 构建所用的版本不同时,
  `dependencies` 报这一行 (排在依赖没装之前), fix 是 `Doctor.sdkFix` (`run acdev sdk update`; `acdev doctor <目录>` 给的不是当前目录时
  后面跟上它, 当前目录里的写相对路径、外面的写绝对路径, 含空白加双引号, 不然照抄去跑会改当前目录), 这时 `project` 去掉 `acdev check` 里同一条 SDK 警告;
  运行时不在 PATH 上而轮不到这一行时, SDK 警告是 `project` 唯一一条就用同一个 fix; `PackageManager.of` 往上读到不是 JSON 的 package.json 时
  报 `<文件> is not valid JSON (…): acdev reads it to tell which package manager the project uses`, `dependencies` 报这条错误,
  不崩. SDK 警告只在要写 `run <pm> install` 时才找包管理器 (`Sdk.warning` 收的是函数), 所以 `acdev sdk` / `check` / `dev` 平时不碰它;
  `Cli.follow` (打好的 `cli.js` 换运行时) 遇到它打这一行加 `: going on with <现在的运行时>`, 接着跑)、`gitignore` (在 git 仓库里
  且 `git check-ignore -q .acde/` 不中是警告; 没有 git 或不在仓库里不出这项).
- **修法的文字** (`Doctor.runtimeFix` / `pairFix` / `runFix` / `pathFix`): 全局装的 acdev 一律是重跑安装器 (`curl -fsSL $ACDEV_DIST/install.sh | sh`, Windows
  `irm …/install.ps1 | iex`), 检出的 acdev 是编 acdev runtime 再设 `ACDEV_RUNTIME`; `ACDEV_RUNTIME` 指错时是改它; macOS 上起不来且有 `com.apple.quarantine` 属性时是
  `xattr -d com.apple.quarantine <路径>`; stderr 有 `error while loading shared libraries` 时是装那个库. 不替用户下载或批准任何东西.
- **npm 装的 acdev** (`Doctor.fromNpm`: 包根是 `node_modules/@dopame/acde-<os>-<cpu>`, 布局和安装器的版本目录一样, `installed()` 照认):
  `PATH` 上的 `acdev` 是 `@dopame/acdev` 的 `acde.mjs` 而它解析到的平台包就是这一个 (`Doctor.npmWrapper`) 时算「是这一个」; 重装和升级的修法是
  `npm install -g @dopame/acdev[@<版本>]`, `pathFix` 指向 `npm prefix -g` 的 bin; 不挂 `reinstall` 修复 (安装器不该往 `node_modules` 里装).
- **`acdev dev` 指向 doctor**: 找不到 acdev runtime 的错误末尾那句; acdev runtime 在 dev IPC 连上之前就退出且退出码不是 0 (GPU 不可用、宿主文件缺失、动态库缺失都是这样)
  时打 `acdev: acdev runtime exited (<码>) before it was ready; acdev doctor checks the runtime, the GPU and this setup`, 退出码跟 acdev runtime.
- MCP 的 `doctor` 工具 (`{dir?, online?}`) 回同一份 `Doctor.format`, 只读, `openWorldHint` (`online` 时联网); 有错误也不是 `isError` (那是工具本身失败).
- **`--fix`** (范围: 直接修 acdev 自己的、可撤销的; 下载 / 安装 / 结束进程的先问; 用户该做的决定一律不碰): 能修的检查带一个
  可序列化的 `repair` `{action, target, ask, does}` (和给人看的 `fix` 文字分开, 修的时候只看 `repair`, 不解析文字; 不该修的检查根本没有 `repair`,
  想修也修不了). `Doctor.repairs` 只取 `warn` / `error` 上的, 按 `action:target` 去重 (重装可能挂在 `runtime.binary`、`contract`、`runtime.host` 几项上).
  `Doctor.fix` 逐个做: `ask` 的先问 (`--yes` 不问; 终端里 @clack 的 confirm, 默认否; 不在终端也没 `--yes` 时跳过并说 `pass --yes to allow it`),
  打 `fixing:` / `fixed:` / `failed: …: <原因>` / `skipped:`; 有修成的就再跑一遍检查, 退出码看第二遍. 动作 (`Doctor.apply`):
  - `skill` (不问): 子进程跑 `acdev skills install` (`cliRuntime()` + `cliFile()`), 和用户敲的同一条路, 不在这里另装一份.
  - `gitignore` (不问): `Creator.ignoreBuild` (`acdev new` 的框架模板也用它).
  - `sessions-dir` (不问): 只在它是链接或文件时 (别的用户的目录不修), 删掉再 `Sessions.prepare`.
  - `reinstall` (问): 全局装的 acdev、`ACDEV_RUNTIME` 没指定时, 挂在 acdev runtime 找不到 / 起不来 (macOS 隔离的除外: 重装不解决, 那是用户的安全决定) / 没有契约级别、
    契约级别或版本不配对、`runtime.host` 错误、旧 acdert 版本也不对 这几处. 从 `$ACDEV_DIST` 取 `install.sh` (Windows `install.ps1`) 存进临时目录,
    `sh <它> --version <这个 acdev 的版本> --no-modify-path` (Windows `powershell -NoProfile -ExecutionPolicy Bypass -File <它> -Version … -NoModifyPath`),
    `ACDEV_INSTALL` 设成这个 acdev 的安装根. 只修当前版本, 不顺手升级; 不改 shell 启动文件. 下载、校验、原子替换都是安装器自己的, TS 里不另写一份.
  - `dependencies` (问): 工程包管理器的 `install` (`PackageManager.install`).
  - `stop` (问): 子进程跑 `acdev stop --session <pid>`.
  子进程的输出: 文字模式直接给终端; `--json` 时 stdout 指到 fd 2, stdout 上只有最后的 JSON (`{ok, fixed: [{repair, result, said}], checks}`);
  MCP 收下来, 每个最多留最后 20 行. 时限: acdev 子命令 60 s, 安装器和包管理器 15 min.
  MCP 的 `doctor_fix` (`{dir?}`, `dir` 要在工作目录里): 同一个 `Doctor.fix`, 只做不问的那几个; 问的那几个跳过并点名 (`the user runs acdev doctor
  --fix in a terminal, or agrees to acdev doctor --fix --yes`). 不给它 `allow` 参数: 同意要来自用户本人 (终端里的确认, 或宿主对那条 shell 命令的权限确认),
  不该是 agent 自己填的参数 (MCP 的 elicitation 在 SDK 2.4 里已标为废弃、要换成 2026-07-28 协议的 `inputRequired`,
  没为这一个工具做两套). 不修的: 待答的批准、GPU 驱动和系统库、macOS 隔离、PATH 上别的 acdev、工程的代码和配置
  (含 `@acde/api` 版本不对, 要改 package.json).
- 实测: macOS (M3 Pro, Metal) 源码跑和经 `install.sh` 从本地镜像装到临时 HOME 后跑 (PATH 前后两种);
  Linux (Panther Lake, Mesa Vulkan) 经 SSH 无显示 (`display` 警告)、`WAYLAND_DISPLAY` 设了、`VK_DRIVER_FILES` 指向不存在的 ICD (`gpu` 错误);
  一个不可执行的 `ACDEV_RUNTIME`、退出码 127 加动态库报错的、启动就退出的假运行时. 没在 Windows 上跑.

## 运行时自检 (`acdev runtime doctor`, 仓库根的 `src/doctor.rs`)

`acdev runtime doctor [--json]` 由 `src/main.rs` 直接分派, 不起 V8 也不起 Broker: 查这台机器上 `acdev runtime app` / `acdev runtime desktop` 起得来要的
东西, 给 `acdev doctor` 用 (acdev 看 `--help` 里有没有 `acdev runtime doctor` (或旧的 `acdert doctor`) 判断支不支持, 不按版本号). 每项 `ok` /
`warn` / `error`, 可带一条 `fix`:

- `gpu`: 和宿主窗口同一条路打开设备 (`acde::gpu::Gpu::open`: 真 GPU 排在前面, 只有 CPU 适配器 (lavapipe) 时也用它; 一个都没有时的原因和提示就是 `no_adapter` 那句), 再用
  `acde::vello::Offscreen` 画一张 16x16 的纯色图、回读中心像素和画的颜色比 (每通道差 ≤ 2). 所以着色器编译 (Metal / DXC / Vulkan)、提交、
  回读都走过一遍. 在 `acde-doctor` 线程上做, 30 s 没结果算错误 (驱动挂住时不卡死), 回读是 doctor 自己要的像素, 不在 GPU 硬约束的禁止之列.
  打开的是 CPU 适配器时是警告 (页面在 CPU 上画, 整屏动画只有几帧); WSL 上 (`/proc/sys/kernel/osrelease` 含 `microsoft`) fix 指向
  `WGPU_ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER=1`: wgpu 默认藏起不是一致性实现的 Vulkan 驱动, WSL 的 Dozen 就是, 于是只剩 lavapipe.
  错误时 (只在 Linux) 再 `dlopen` 一次 Vulkan 加载器 `libvulkan.so.1` (`libloading`; wgpu-hal 经 ash 加载的就是这个名字): 加载不了时挂一条 fix,
  说装加载器 (Arch `vulkan-icd-loader`、Debian / Ubuntu `libvulkan1`) 或把它的目录加进 `LD_LIBRARY_PATH`, 驱动也不在系统路径时设
  `VK_DRIVER_FILES` 指向它的 ICD 文件. 这时 wgpu 只说 `vulkan drivers/libraries could not be loaded`, 分不出缺的是加载器还是驱动 (加载器在、
  一个 ICD 都没有时 wgpu 也这样说), 所以靠这一次 `dlopen` 分. 加载器能加载时不挂 fix, 内容 (libacde `no_adapter` 那句) 里已有装驱动和
  `VK_DRIVER_FILES` 的提示; 1.2.2 之后的 libacde 里 `no_adapter` 自己也先查加载器, 缺时内容就说加载器 (acdev#135). Dopame OS 镜像把加载器放进
  `/run/opengl-driver/lib` 或系统库路径、导出 `VK_DRIVER_FILES` 是装配镜像一方的事.
- `display` (只在 Linux): 和起会话同一个判断 (`main.rs` 的 `outer()`: `WAYLAND_DISPLAY` / `DISPLAY` / `ACDE_HEADLESS`); 都没有时是警告:
  这时 `acdev runtime app` / `desktop` 不开宿主窗口, 而是去试着起 DRM 会话 (按代码的分支读出来的, 没在共用的机器上实测抢屏), fix 是
  `acdev dev --headless` 或在图形会话里跑.

- `keyboard` (只在 Linux): `acde_hostwin::keyboard()`, 和宿主窗口开窗前同一个探测 (见 `docs/agents/hostwin.md`「键盘布局数据」): 找到时 ok,
  内容列出 libxkbcommon 的数据目录; 找不到键盘数据或 `libxkbcommon.so.0` (X11 会话还有 `libxkbcommon-x11.so.0`) 加载不了时是错误, 因为开窗那一步
  会以同样的原因退出; fix 是装 xkeyboard-config 或把 `XKB_CONFIG_ROOT` 设成它的 `share/X11/xkb`, 库缺时是装 libxkbcommon 或设
  `LD_LIBRARY_PATH`. 设了 `ACDE_HEADLESS` 时是 ok (不开宿主窗口, 不读键盘). 镜像里把 xkeyboard-config 接进系统路径或导出
  `XKB_CONFIG_ROOT` 是装配系统的一方的事, doctor 只报.

不查的: 视频解码器 (只影响 `<video>`, 不影响起得来)、存储目录 (位置由 JS 的 `places.ts` 定, Rust 这边重算一份会分叉)、缺动态库 (那时
acdev runtime 自己就起不来, 由 acdev 从 stderr 读出原因).

输出: 第一行 `acdev runtime <版本> (contract level N): <exe>`, 每项一行 `<状态> <标题>: <内容>`, 有 fix 时下一行 `fix: …`; `--json` 是一个
对象 `{"acdev runtime": <版本>, level, platform, exe, checks: [{id, title, status, summary, fix}]}` (`fix` 可为 null), stdout 上只有它.
有 `error` 退出 1, 否则 0; 不认的参数一行原因加用法, 退出 2.
