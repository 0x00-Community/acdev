# acdev doctor (`src/doctor.ts`)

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
没有 Bun 是警告, 因为 `acdev test` 和 bun 工程要它) → `acdev runtime` (找到没有、从哪来、`--version` 起不起得来、有没有契约级别; `--version` 那一行不以 `acdev-win ` 开头
(`acdev X` / `acdert X`, #20 以前的运行时) 是错误, fix 是重编或重装, 从 `ACDEV_RUNTIME` 来的另说把它指向新编的 `target/release/acdev-win`,
判断和文字与 `acdev dev` 共用 `Runtime.preServe`) → `contract level` (`contract`: 运行时级别和 SDK 的 `API_LEVEL` 不同、协议版本不是 `Serve.PROTOCOL` 都是错误
(dev 会拒绝); 都相同时, 装好的运行时 (不是 `ACDEV_RUNTIME` 给的) 版本不是 acdev 自己的版本 (同一次发版的那版) 是警告. 不再拿运行时版本和 SDK 版本比:
1.3 起 acdev 和 acdev-win 同一个版本号 (1.3.0), SDK 是 libacde 的版本 (1.2.0), 两者本来就不同; 自己编的 (`ACDEV_RUNTIME`) 照 #17 第 3 节只要协议和契约级别对得上) → 运行时自检 (`runtime.<id>`, 见下) →
`acdev dev sessions` (`sessions`: 会话目录有问题是错误; 列出在跑的; 每个会话连上去问 `permissions`, 3 s 不答是警告) 和每个待答提示一条 `approval` 警告
(应用答之前不开窗口, fix 说批准是用户的决定) → 工程 (见下) → `agent skill` (`skill`: 没装、`outdated` / `broken` 是警告) → `--online` 时 `latest release`
(`latest`: GET `$ACDEV_DIST/latest` (默认 `https://dl.0x00.community/agentcomputer/acdev`), 5 s; 比这个新是警告, fix 是重跑安装器; 取不到是警告).
有 `error` 退出 1. 输出 `Doctor.format`: 每项 `<状态补到 6 列> <标题>: <内容>`, 有 fix 时下一行 7 个空格加 `fix: …`, 最后一行
`acdev doctor: N errors, M warnings` / `no errors, M warnings` / `everything acdev needs is here`; `--json` 是 `{ok, checks: [{id, title, status, summary, fix?}]}`.

- **运行时的检查** (`Doctor.selfCheck`, 本仓没有 Rust 的 doctor, #17 第 3 节 / #20): `--help` 的 stdout 里有没有 `serve` 判断这个运行时能不能查
  (旧的 acdert / acdev runtime 不认 `serve`; 没有时是一条 `runtime` 警告, 版本号和 SDK 相同时 fix 是换一个更新的构建, 不同时是装配对的那版).
  `display` (`runtime.display`, 只在 Linux): `WAYLAND_DISPLAY` / `DISPLAY` 都没有是警告, fix 是 `acdev dev --headless` 或在图形会话里跑.
  `gpu` (`runtime.gpu`): 起一个普通的 `acdev-win serve --headless --control-fd 3`, 带上 `acdev dev` 也会从环境换成的参数 (`Serve.args`, 如 `ACDE_GPU_ALLOW_CPU=1` 的 `--gpu-allow-cpu`; 环境里没有我们的变量, 不加任何 doctor 专用参数), 读它就绪时那一行的
  `gpu` (见 `serve.md`「控制描述符」), 读完就结束它. 是 CPU 适配器 (`type: Cpu`) 时警告 (页面在 CPU 上画; WSL 上 fix 指向
  `WGPU_ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER=1`), `ready: false` 时它的 `error` 就是错误内容, 没写那一行就退出时是错误 (带 stderr 的最后一行), 60 s 没写也是错误.
  不再画一帧回读像素: 就绪意味着这块 GPU 上已经建好了窗口 (或 headless 的屏) 和合成器. acdev runtime 没找到或起不来时这项和 `contract` 是 `skip`.
  完整的 JS doctor (两种二进制的来源、版本、契约级别) 是 #26.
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

