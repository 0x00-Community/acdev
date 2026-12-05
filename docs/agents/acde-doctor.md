# acde doctor (`src/doctor.ts`)

> 路径相对 CLI 包根 `npm/`。#26 起所有检查都在这里, 仓库里没有 Rust 的 doctor (`grep -rni doctor src crates` 什么都不出); acdev-win 只有 `serve` 和 `--version`.

一条命令查完「`acde dev` 为什么起不来」的常见原因, 每项 `ok` / `warn` / `error` / `skip` 加一条 `fix`. 原则: **和 `acde dev` 用同一份逻辑, 不另写一套**,
所以 doctor 说的就是 dev 会遇到的:
- 找、查二进制: `Binaries.probe` (`src/binaries/`, 见 `acde-binaries.md`), 和 `acde dev` 的 `Binaries.require` 是同一个查法, 只是把问题当数据返回; 缓存也共用.
- 会话目录: `Sessions.problem(dir)` (不是普通目录、不是自己的), `Sessions.prepare` 也用它; doctor 只看不建.
- 工程: `AppPackage.check()` (就是 `acde check`)、`AppPackage.platform(<本平台>)` (就是 `--platform`), 不另判.
- skill: `Skills.places` / `Skills.look` (就是 `acde skills` 的状态).

检查和顺序 (`Doctor.run`; JSON 的 id 在括号里):
- `acde` (版本、跑在哪个 JS 运行时上、包根在哪).
- `PATH` (`path`): PATH 上第一个 `acde` realpath 后落在这个包根里 (npm 全局装是 `<prefix>/bin/acde` 链到包里的 `bin/acde-cli.js`), 或者是 Windows 上 npm 的
  `acde.cmd` / `.ps1` 垫片而旁边的 `node_modules/acde` 就是这个包 (`Doctor.runs`), 才算「是这一个」; 不在 PATH 上或是别的那个都是警告.
  修法按 acde 怎么装的 (`Finder.place`): 检出是 `bun link`, 工程依赖是在工程里用 `npx acde` / `bunx acde`, 全局是把 npm 全局 bin 目录加进 PATH.
- `Bun and Node.js` (`runtimes`): launcher 的 `runtimes()`, 只探测一次, 工程那项也用; 没有 Bun 是警告 (`acde test` 和 bun 工程要它).
- `acdev-win` (`acdev-win`): 来源 (`given by --acdev-win` 或 `from the package @dopame/acdev-win-<平台>`)、版本、契约级别 (含 min)、协议、路径;
  找不到或不合规 (版本、协议、目标平台、不是版本行、起不来) 是错误, `reason` / `fix` 原样来自 `BinaryProblem`.
- `acdev-vm` (`acdev-vm`): 同上; 只是平台包里没有时是 `skip` (只有 `acde vm` 用它, 内容里带上装它的命令), 给了 `--acdev-vm` 或包在但用不了时是错误.
- `contract level` (`contract`): acde 构建的 `API_LEVEL` 不在 acdev-win 的 `min level`..`contract level` 里是错误 (dev 会拒绝). acdev-win 用不了时 `skip`.
- 运行时自检 (见下), 然后 `acde dev sessions` (`sessions`: 会话目录有问题是错误; 列出在跑的; 每个会话连上去问 `permissions`, 3 s 不答是警告) 和每个待答提示一条
  `approval` 警告 (fix 说批准是用户的决定) → 工程 (见下) → `agent skill` (`skill`: 没装、`outdated` / `broken` 是警告).
- `--online` 时 `latest release` (`latest`): GET `<registry>/acde/latest` (`npm_config_registry`, 否则 `https://registry.npmjs.org`), 5 s, 读 JSON 的 `version`;
  比这个新是警告, fix 按装法 (`Doctor.upgrade`): 全局 `npm install -g acde@<版本>`, 工程里 `<pm> add -D acde@<版本>`, 检出 `git pull`; 取不到是警告.

有 `error` 退出 1. 输出 `Doctor.format`: 每项 `<状态补到 6 列> <标题>: <内容>`, 有 fix 时下一行 7 个空格加 `fix: …`, 最后一行
`acde doctor: N errors, M warnings` / `no errors, M warnings` / `everything acde needs is here`; `--json` 是 `{ok, checks: [{id, title, status, summary, fix?}]}`.

- **运行时自检** (`Doctor.selfCheck`): `display` (`runtime.display`, 只在 Linux): `WAYLAND_DISPLAY` / `DISPLAY` 都没有是警告, fix 是 `acde dev --headless` 或在图形会话里跑.
  `gpu` (`runtime.gpu`): 起一个普通的 `acdev-win serve --headless --control-fd 3`, 带上 `acde dev` 也会从环境换成的参数 (`Serve.args`, 如 `ACDE_GPU_ALLOW_CPU=1` 的 `--gpu-allow-cpu`;
  不加 doctor 专用参数), 读它就绪时那一行的 `gpu` (见 `serve.md`「控制描述符」), 读完就结束它. `ready: false` 时它的 `error` 是错误内容, 没写那一行就退出时是错误
  (带 stderr 最后一行), 60 s 没写也是错误. 不画一帧回读像素: 就绪意味着这块 GPU 上已经建好了窗口 (或 headless 的屏) 和合成器, 而且设备过了渲染器的门槛 (#46 起).
  `Doctor.gpuCheck` 只读就绪行, 不自己定门槛 (门槛在 libacde 的 `Capacity::VELLO`, 就绪行各项见 `serve.md`「控制描述符」):
  - `ready: false` 是错误, 内容是它的 `error` (没有驱动、或驱动给的不够渲染器用: `… vello cannot draw on it: 4 storage buffers per shader stage, vello needs 8`;
    宿主窗口先试别的适配器, 都不行才这样), fix 是 `Doctor.NOT_READY_FIX`. 所以 `ok` / `warn` 时页面一定画得出来.
  - 硬件适配器是 `ok`: `<名字>: acdev-win draws pages on it`; `tier` 不是 `WebGPU features` 时后面加 `(its device opened with <档位>, so WebGPU pages get
    none of the adapter's optional features)`, 档位是 `vello's minimum limits` (`Doctor.FLOOR_TIER`) 时再加 `and only the lowest limits`.
  - CPU 适配器 (`cpu` 为真, llvmpipe / lavapipe / WARP) 是**警告**, 和 skill 一致 (#46): `Doctor.CPU_SAYS` (画得出来, 在 CPU 上画、动画慢), fix 是 `Doctor.CPU_FIX`
    (要流畅就换有 GPU 和驱动的机器; acde dev、acde shot、acde test 在这里都能用). WSL 上 fix 是 `Doctor.WSL_FIX`
    (`WGPU_ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER=1`, 经 Dozen 用真显卡). 不用设 `ACDE_GPU_ALLOW_CPU`: acdev-win 不看它 (`hostwin.md`「GPU」).
  - 没有 `tier` 这一项的就绪行是 #46 之前的 acdev-win (协议仍是 1): 硬件照旧 `acdev-win serve started on it`; CPU 是警告 `Doctor.LEGACY_CPU_SAYS`
    (它不报渲染器合不合这块设备, 白屏可能是机器的事), fix `Doctor.LEGACY_CPU_FIX` (用这个 acde 的 acdev-win).
  #46 原报告说 llvmpipe 没有 float16、0.1.3 的着色器要它, 所以窗口全白. 在现在的运行时上不成立: c8-46 (aarch64 Debian 容器, lavapipe, Mesa 25.0.7) 上
  有窗口 (Xvfb) 和 headless 都画对了色块页 (逐像素同预期), 强制按不带可选特性开设备 (没有 `SHADER_F16`) 也一样; 能复现的全白只有设备退到 downlevel 默认
  限制那一档 (存储缓冲不够, vello 管线建不出来), 已在 libacde 修掉 (`Gpu::open` 的最后一档改成 vello 的下限, 不够的设备不用).
- **工程** (`Doctor.project`): 目录 (参数, 默认当前目录) 里有 `acde.config.jsonc` / `.json` 或 package.json 有 `acde` 字段才算工程; 不是时默认 `skip`,
  给了目录参数就是错误. `project` (`acde check` 的第一个错误或警告加剩几条, fix `acde check lists them`)、`platform` (缺必需能力是错误, 可选的写进内容)、
  `dependencies` (工程的包管理器对应的运行时不在 PATH 上是警告; 依赖没装是警告, 像 Node 解析一样往上找 `node_modules/<名字>/package.json`, 所以 workspace
  里提升到上层的也算装了; SDK 版本只报一次: package.json 写的 (`Sdk.state`) 或装的 `@acde/api` 和这个 acde 构建所用的版本不同时,
  `dependencies` 报这一行 (排在依赖没装之前), fix 是 `Doctor.sdkFix` (`run acde sdk update`; `acde doctor <目录>` 给的不是当前目录时
  后面跟上它, 当前目录里的写相对路径、外面的写绝对路径, 含空白加双引号), 这时 `project` 去掉 `acde check` 里同一条 SDK 警告;
  `PackageManager.of` 往上读到不是 JSON 的 package.json 时 `dependencies` 报这条错误, 不崩)、`gitignore` (在 git 仓库里
  且 `git check-ignore -q .acde/` 不中是警告; 没有 git 或不在仓库里不出这项).
- **`acde dev` 指向 doctor**: acdev-win 在 dev IPC 连上之前就退出且退出码不是 0 (GPU 不可用、动态库缺失都是这样) 时打
  `acde: acdev-win exited (<码>) before it was ready; acde doctor checks the runtime, the GPU and this setup`, 退出码跟 acdev-win.
- MCP 的 `doctor` 工具 (`{dir?, online?}`) 回同一份 `Doctor.format`, 只读, `openWorldHint` (`online` 时联网); `acde mcp --acdev-win` 给的二进制也传进来. 有错误也不是 `isError`.
- **`--fix`** (范围: 直接修 acde 自己的、可撤销的; 下载 / 安装 / 结束进程的先问; 用户该做的决定一律不碰): 能修的检查带一个
  可序列化的 `repair` `{action, target, ask, does}` (和给人看的 `fix` 文字分开, 修的时候只看 `repair`; 不该修的检查根本没有 `repair`).
  `Doctor.repairs` 只取 `warn` / `error` 上的, 按 `action:target` 去重. `Doctor.fix` 逐个做: `ask` 的先问 (`--yes` 不问; 终端里 @clack 的 confirm, 默认否;
  不在终端也没 `--yes` 时跳过并说 `pass --yes to allow it`), 打 `fixing:` / `fixed:` / `failed: …: <原因>` / `skipped:`; 有修成的就再跑一遍检查, 退出码看第二遍. 动作 (`Doctor.apply`):
  - `skill` (不问): 子进程跑 `acde skills install` (`cliRuntime()` + `cliFile()`).
  - `gitignore` (不问): `Creator.ignoreBuild` (`acde new` 的框架模板也用它).
  - `sessions-dir` (不问): 只在它是链接或文件时, 删掉再 `Sessions.prepare`.
  - `dependencies` (问): 工程包管理器的 `install` (`PackageManager.install`).
  - `stop` (问): 子进程跑 `acde stop --session <pid>`.
  没有重装二进制的修复 (#26 去掉了 `reinstall`): 二进制是 npm 包, 装哪个、装到哪由 fix 那一行的命令说, 用户自己跑; doctor 不替用户装包.
  子进程的输出: 文字模式直接给终端; `--json` 时 stdout 指到 fd 2, stdout 上只有最后的 JSON (`{ok, fixed: [{repair, result, said}], checks}`);
  MCP 收下来, 每个最多留最后 20 行. 时限: acde 子命令 60 s, 包管理器 15 min.
  MCP 的 `doctor_fix` (`{dir?}`, `dir` 要在工作目录里): 同一个 `Doctor.fix`, 只做不问的那几个; 问的那几个跳过并点名. 不给它 `allow` 参数: 同意要来自用户本人.
  不修的: 待答的批准、GPU 驱动和系统库、macOS 隔离、PATH 上别的 acde、工程的代码和配置.
- 测试: `test/commands/doctor.test.ts` 用假 acdev-win (`test/fixtures/dev/fake-acdert.ts`, `FAKE_ACDERT_DOCTOR` 选就绪行: `ok`、`cpu`、`reduced`、`floor`、`legacy`、`legacy-cpu`、`gpu` / `cannot` (没就绪)、`garbage`) 和假 acdev-vm (`test/binaries/fake.ts`),
  `--online` 用本地起的假 registry. 真 GPU、真平台包没有在这次改动里跑过.
