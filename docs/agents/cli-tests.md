# CLI 测试

> 路径相对 CLI 包根 `npm/`。

`test/` 按主题分目录；`helpers.ts` 和 `fixtures/` 留在根上：
- `binaries/`：找、查、缓存模拟器二进制和命令表（`binaries`；`fake.ts` 写打指定版本行的假二进制）；
- `build/`：构建、安装与检查（`cli`、`node`、`imports`、`errors`、`asset-urls`、`page-urls`、`inline-styles`、`check`、`templates`、`unpackaged`、`verified`）；
- `commands/`：命令行的用法、输出与工具（`usage`、`output`、`doctor`、`binaries`、`environment`、`uninstall`、`skills`、`mcp`、`devtools`、`choose`、`create-acde`、`launcher`）；
- `dev/`：开发会话与通信（`dev`、`actions`、`channel`、`listen`、`lifeline`、`watch`、`changes`、`runtime`、`e2e`）；
- `session/`：对替身运行时跑真的 `acde dev`（`build`：构建、监视与重载、日志；`tools`：会话文件、命令行工具、DevTools、批准与用错的参数；另有 `evidence`、`lastrun`、`settings`、`stuck`；`standin.ts` 是共用的起会话函数）；
- `driver/`：驱动与截图（`driver`、`png`、`call`、`confirms`、`place`、`gone`、`ready`、`wait`、`probe/`）；
- `electron/`：Electron 应用的打包和运行时替身；`push/`、`timeline/`：`acde push`、`acde timeline`；
- `emulator/`：不起客户机的模拟器与准备（`gl`、`guesthw`、`kernelpkgs`、`venus`）；
- `release/`：打包与发布（`dist`、`pkgs`、`guard`、`install`、`npm-packages`、`npm-guard`、`npm-publish`）；
- `vm/`、`host/`：见下文。

`bun test`: `cli` (build、install、配置、public 和图标、新工程、用错的参数)、`doctor` (假 acdev-win 扮演没有、给的路径不在或起不来、能用 (来源、版本、契约级别),
`serve --headless` 报 GPU、不就绪、CPU 适配器、旧的就绪行、`serve` 之前的旧运行时、另一个协议或契约级别; acdev-vm 没装时跳过; 工程的几项和旧 SDK; PATH 和升级的修法按 acde 是怎么装的;
跑着的 `acde dev` 里等批准的应用; `acde dev` 在 acdev-win 提前退出时的提示; `--fix`: 不问就修的 skill / `.gitignore` / 会话目录, 不在终端时跳过、`--yes` 才做的工程依赖,
`--json`, 去重和拒绝)、`templates` (自带模板和框架配置的第 1 级形态: 新建、check、
build 后 SDK 校验无错无警告)、`skills` (skill 的写法规则、和命令 / MCP 工具对得上、`acde skills` 在临时 HOME 里装和删)、`imports` (`acde:` 导入:
分词, 第三方 / 系统应用、桌面页、服务、手写的包、框架应用; check 和 Bun / Vite 两种 build)、`launcher`、`runtime`、`listen`、`channel` (帧编解码与流量控制;
打好的 preload 在真的 node 上由测试扮演运行时, 用 `node:child_process` 的额外管道当 fd 3 / 4, 没有 node ≥ 22 就跳过这一半)、`node` (打好的后端在 Node 上跑; 要
`ACDEV_TEST_NODE` 或 PATH 上真的 node ≥ 22.3, 没有就跳过)、`dev` / `driver` / `mcp` / `e2e` (都用 `test/fixtures/dev/fake-acdert.ts` 这个有状态的假
acdev-win (它只认 `serve`, 照参数听 `--dev` 的端点、往 `--control-fd` 写就绪的那一行, 并记下参数和环境里有没有我们的变量) 跑真的 `acde dev`; `FAKE_ACDERT_WAITS=1` 时它先不开窗口, `launch` 的提示被批准后才开, 用来测批准的命令、`webs` 的提示和 MCP 的 `answer`)、
`dist` (`dist.ts` 的归档: `bin/acdev`、`lib/acdev` 只有打包产物没有源码、`lib/acde-api`、`SHA256SUMS`; `--npm` 写的 acde 包; `--sdk`; `bin/acdev.cmd` 的退出码和 Ctrl-C)、
`install` (假的 node / npm / brew / fnm 跑 install.sh: 询问、`--yes`、不在终端、退出码、权限回退, 见 `release-distribution.md`)、`npm-packages` / `npm-guard` / `npm-publish` (npm 包的组装、检查和发布顺序).
给包管理器搭 PATH 用符号链接, 不用 `exec` 的 sh 脚本: 包了一层的 `node` 让 pnpm 不装 rolldown 的平台原生包.

在 Windows x64 原生终端运行 `bun test --timeout 30000`。临时目录须允许建立目录联接、命名管道和 Bun 的文件系统套接字。
install.sh 的测试只在 macOS 和 Linux 上运行; install.ps1 没有测试 (还没在 Windows 上跑过, #27)。开发会话测试使用替身运行时，真实启动和正常退出须单独用实际运行时验证。

Windows 跳过 `install.sh`、Unix 会话权限与 Unix 域套接字文件清理、Node.js 后端文件系统套接字场景。
应用后端的 Windows 运行时一侧见 `contract-with-libacde.md` 的「Windows 后端契约」。Bun 预加载的新套接字请求、
Vite 构建及参数检查照常执行。没有 `lsof` 或 `/proc` 时，测试仍验证套接字 HTTP 响应，跳过对进程网络套接字的枚举。
未安装对应工具时，测试会跳过 npm、pnpm 或 Unix Node.js 后端的相关场景。

## 对真实运行时的端到端测试 (`bun run test:host`)

上面的测试都用假运行时, 测不出运行时一侧的缺口.
`test/host/` 经命令行驱动真实的 acdev-win: 把 `test/fixtures/host/hello` (带 `server.ts` 后端的示例应用) 拷到临时目录, 起
`acde dev <目录> --acdev-win <运行时> --app hello-backend --headless --force`, 再用 `acde webs`、`acde eval`、`acde console` 检查. 只在
`ACDEV_HOST_E2E=1` 且 `ACDEV_RUNTIME` 指向真的运行时 (比如 `target/debug/acdev-win`, 要和子模块里的 libacde 同一版本) 时跑, 否则跳过 (这个变量只是测试的输入, 测试把它当 `--acdev-win` 传给 `acde dev`);
`bun run test:host` 设好前一个. 数据、配置和缓存放进临时目录, 运行时目录 (`XDG_RUNTIME_DIR`) 在 unix 上是 `/tmp/acdev-run-*` (`helpers.ts` 的 `runtimeDir`: macOS 的临时目录很长, 放在它下面时后端的 socket 路径超过 `sun_path` 的 104 字节, 后端起不来); 设 `ACDEV_HOST_KEEP=1` 时测完不删它, 打印路径, 里面的 `dev.out.log`、`dev.err.log` 是 `acde dev` 的输出, 查失败用. 每个用例默认最多 60 秒. 在 Linux、macOS 宿主上跑; Windows 由用户安排人测.
应用后端的用例: 页面拿到 `backend says hi`; 改 `server.ts` 后重新构建、重载, 后端换了进程 (pid 变了) 且答新内容;
页面请求 `/api/crash` 让后端以 3 退出, `acde dev` 的 stderr 里有后端自己的输出和 `[hello-backend#backend] stopped (exit 3); starting it again`,
之后后端以新进程回来. 这几条放在 `route` 用例之前 (那条会把 `/api/hello` 换成假回应).
