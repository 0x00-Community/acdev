# acde 找、查、选模拟器二进制 (`src/binaries/`)

> 路径相对 CLI 包根 `npm/`。规格见 #17 第 3 节「Binary resolution」「Version check」「Command table」, 实现是 #24。

两种二进制: `acdev-win` (窗口模拟, `serve` 和 `--version`) 和 `acdev-vm` (VM 模拟, `crates/acdev-vm`, 见 `acdev-vm.md`; 宿主构建由 `acde vm start` / `provision` 查, 客户机构建另由 `guest.ts` 找和查). 命令行一处找、一处查、一张表选, 别的模块不自己找二进制.

- `kinds.ts`: 两种的名字、说明、参数名 (`--acdev-win` / `--acdev-vm`)、伞包名、各自的协议版本 (acdev-win 的就是 `Serve.PROTOCOL`, 只有一个常量);
  `PLATFORMS` 是五个平台键 (`process.platform-process.arch`), 平台包名 `@dopame/<种类>-<平台键>`, 包里的程序在 `bin/<种类>[.exe]`.
- `find.ts` (`Finder.find`): 先看参数 (相对当前目录解析成绝对路径, 不查 PATH; 空值报错), 否则从 acde 自己的 `package.json` 用 `createRequire(...).resolve('<平台包>/package.json')` 找,
  找不到再经伞包 (`@dopame/acdev-win` 的依赖) 找一次. 两种分开找, 一种缺不影响另一种. 缺了给一条只装缺的那种的命令 (`Finder.install`), 按 acde 是怎么装的 (`Finder.place`):
  - 从检出跑 (`packageRoot()` 下有 `src/cli.ts`, 不在 `node_modules` 里): 没有平台包, 只能 `--acdev-win <自己编的>`, acdev-win 加上 `cargo build --release` 的提示;
  - 工程依赖 (`node_modules` 上一层的 `package.json` 声明了 `acde`): 用工程的包管理器 (`PackageManager.of`) `npm install -D` / `bun add -d` / `<pm> add -D` 装进工程;
  - 其余 (全局、npx/bunx 缓存): `npm install -g acde@<版本> <包>@<版本>`.
  acdev-win 装平台包本身 (发布的 acde 的 `optionalDependencies` 就是这五个平台包, 由 `dist.ts --npm` 写进去, 源码的 `package.json` 没有), acdev-vm 装伞包 `@dopame/acdev-vm` (它带上平台包和 guest 包). 平台键不在五个里时只能给参数.
  包的内容和发布见 `release-distribution.md`「npm 包」.
- `check.ts` (`Binary.check`): 跑 `<二进制> --version` (10 s 超时, `Runtime.capture`), 只认一行
  `<种类> <版本> (contract level N, min level M, protocol P, target <三元组>)` (`Binary.LINE`, 和 `src/serve.rs` 打印的一致). 规则:
  - 来自平台包: 版本必须等于 acde 自己的版本; 来自参数: 版本不限, 协议必须相同.
  - 目标平台按 OS 和架构比 (gnu、musl 都算 Linux). Apple 芯片上 Node 跑在 Rosetta 下 (`sysctl.proc_translated`) 时, 平台包里的 x64 不认, 参数给的 x64 可以跑.
  - 契约级别是范围: 工程 `apiLevel` 在 `min level`..`contract level` 之间才起 (`DevSession.refusal`, 和 libacde `Manifest.supports` 一样).
  每种失败一条 `BinaryProblem` (`reason` + `fix`), 消息末尾不加别的; 不是版本行的 (旧 `acdev …`、`acdert …`、别的程序) 说「not an acdev-win version line」.
- 缓存 (`VersionCache`): 用户缓存目录下 `acde/binaries.json` (`cacheDir`: macOS `~/Library/Caches`, Linux `$XDG_CACHE_HOME` 或 `~/.cache`, Windows `%LOCALAPPDATA%`),
  键是绝对路径, 值是 `mtimeMs:size` 和那一行. 只缓存答出合法版本行的; 规则每次都重新判 (升级 acde 后旧包照样被拒). 写的时候顺手删掉已不存在的路径, 先写临时文件再改名.
- `table.ts`: 一张表, 每条命令一行 `{ uses, how }`: `starts` (起之前查, dev、test), `later` (之后由它起的命令查: mcp 的 `start` 跑 `acde dev`; vm 的 `start`、`provision` 一定查, 别的子命令只在给了 `--acdev-vm` 时查),
  `probes` (doctor, 两种都看, 不报错退出), `talks` (只连已在跑的会话, 不接参数), `none`. `test --vm` 单独一行 (talks acdev-vm). `flagsOf` 由表算出哪些命令接受 `--acdev-win` / `--acdev-vm`,
  `Cli.parse` 用它, 不在 `SPECS` 里重复写. `--help` 列出的每条命令都必须有一行 (`test/commands/binaries.test.ts` 核对).
- `index.ts` (`Binaries.require` / `Binaries.probe`): 前者给 dev、test 用, 缺了或不合规就抛 (`acde dev` 在构建之前就退出 1); 后者给 `-v` 和 doctor 用, 把问题当数据返回.

调用方:
- `acde dev`: `Cli.binary('acdev-win')` 得到 `Checked`, `DevSession` 用它的 `path` 起 `serve`, 用 `level`/`minLevel` 判工程的契约级别; 不再自己跑 `--version`.
- `acde test`: 起测试之前查一次; 是参数给的就放进测试设置的 `acdevWin` (经 preload 交给测试进程, 见 devtools-driver-mcp.md) 传给每个测试的 `acde dev`, 驱动的 `Acde.launch({ acdevWin })` 加 `--acdev-win`.
  `--vm` 和 `--acdev-win` 同时给报错.
- `acde mcp --acdev-win`: 传给 `start` (`Acde.launch`) 和 `doctor` 工具.
- `acde -v [--acdev-win P] [--acdev-vm P]`: 每种一行, 找到的打版本行加路径和来源, 找不到的打原因和修法.

测试: `test/binaries/` 用假二进制 (`fake.ts` 写一个打指定版本行的脚本) 测找、查、缓存和表; `test/commands/binaries.test.ts` 黑盒跑 CLI: 协议不符时只被问了 `--version`、没被叫去 `serve`、没构建;
缺的时候只提缺的那种; 第二次不再问. 平台包的布局 (全局 npm、工程依赖、npx) 在 `Finder` 的单元测试里用假目录测; `test/release/npm-packages.test.ts`
把发版组装出的包解成 `node_modules`, 查 `Finder` 和伞包的 `index.js` 找到同一个二进制.
