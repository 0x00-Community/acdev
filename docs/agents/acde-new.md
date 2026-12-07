# acde new (`src/create.ts`, `src/pm.ts`)

> 路径相对 CLI 包根 `npm/`。

- 在终端里 (stdin、stdout 都是 TTY, 没给 `--yes`) 用 @clack/prompts 问缺的 (`Creator.ask`): 目录 (默认 `my-app`, 非空或算不出 id 当场提示)、
  应用 / 桌面、模板、显示名、后端 (只有 html)、装依赖、`git init` (不在仓库里且有 git 才问; 没配 user.name / email 时跳过首次提交).
  Ctrl+C 退出码 3 (`Exit.DECLINED`). 不在终端里什么都不问: 目录必填, 模板默认 html, 不装依赖、不建仓库.
- **运行时和包管理器**: 工程跑在 bun 或 Node 上, 由包管理器定 (bun → bun, npm / pnpm / yarn → Node). 新工程: `--pm`, 否则 `npm_config_user_agent`;
  在终端里问的时候按 PATH (`runtimes()`: ≥ 1.4 的 bun, 和 ≥ 22.3 的 node; 其实是 bun 的 `node` 软链接不算): 只有一个就用它, 两个都有问 `Run this project on` (Bun → bun, Node.js → npm,
  默认是跑 acde 的那个); 不在终端里是跑 acde 的运行时 (bun → bun, Node → npm; 看的是进程自己的 `process.versions.bun`, `PackageManager.invoking(env, runtime)` 的参数只给测试用).
  建好写上 `packageManager: <pm>@<版本>` (已经有的不动). 已有工程 (`PackageManager.of`): lockfile, 再 `packageManager` 字段, 都没有是跑 acde 的那个.
  `acde dev` / `build` / `install` 跑在别的运行时上时 (`bin/acde-cli.js` 是 node 脚本: 打好的 `dist/cli.js` 跑在起它的运行时上, `acde` 是 Node, `bunx acde` 是 bun; 检出的 `src/cli.ts` 换到 PATH 上的 bun), `Cli.follow` 换到工程的运行时重新跑一遍 (`run(argv, exe)`, 原样的参数; 子进程算出的运行时就是它自己的, 所以只换一次, 不靠环境变量 (打好的 dist 实测: Node 跑 bun 工程、bun 跑 npm 工程各一跳);
  只对打好的 `cli.js`, `cli.ts` 只能 bun 跑); 那个运行时不在 PATH 上就打一行, 接着在现在的上面跑.
  yarn 的工程写 `.yarnrc.yml` `nodeLinker: node-modules` (PnP 下 bun 和框架的构建找不到依赖).
- **package.json** (`Creator.lay` / `adopt`): 自带模板的脚本 `dev` / `build` / `check` 是 `acde <同名>`; 框架模板不动框架的脚本, 加 `acde:dev` /
  `acde:build` / `acde:check`. 脚本调 PATH 上全局装的 `acde`, 工程里没有 `acde` 依赖. 框架的脚本也要能用 (React 模板自己的
  `build` 遇到 `acde:` 导入就失败, `tsc` 不认识 `acde:` 模块): 有 Vite 依赖的工程 `adopt` 写 `acde.vite.ts` (`vite-plugin.ts` 的 `standalone()`, 同 `acdeVite`
  的行为, 有测试比对; 不能放进 `@acde/api`, 那里只有类型), 接进 Vite 配置 (`Creator.vite`: 只有一个 `plugins: [` 时插在最前、import 加在 import 之后;
  `plugins: [` 后换行的写法插成单独一行, 分号跟着文件走; 没有配置时新建 `vite.config.ts`; 别的写法不动, README 说怎么手动加; 已经接过的不再接, `adopt`
  跑两遍结果不变), 用 `./acde.vite.ts` (模板的 `tsconfig.node.json` 是 nodenext, 要扩展名). 服务端渲染的框架 (`SERVER_RENDERED`: SvelteKit、Astro、Nuxt、Next)
  不接: 页面也在服务端跑, 那里没有 `acde:` 模块, 接了只是把失败从 `vite build` 挪到 acde 打后端的时候; README 改为说只在页面里跑的代码中导入;
  有 `tsconfig.json` 的工程写 `src/acde-env.d.ts` (没有 `src` 时放根上, `Creator.types`), 内容是 `/// <reference types="@acde/api/app" />`;
  README 换成先讲怎么在 acde 里跑 (`Creator.readme`), 模板自带的内容降一级放在「About the <框架> template」下. 建好后的下一步提示 (`Creator.next`)
  给含空白的目录加双引号, Windows 上不转义反斜杠. devDependencies: `@acde/api` (`Creator.api`); npm / pnpm / yarn 下自带模板另加 `vite: ^8` (`Creator.VITE`: Node 上用工程的 Vite 打包).
- 框架脚手架的“save to test HMR”(`Creator.reloading` / `readmeReloading`): `adopt` 最后遍历工程 (跳过 `SKIPPED` 目录). 页面源码里
  `save to test HMR` / `to test HMR` 改成 `(and) save to reload the page`, `HMR` 可以包在 `<code>` 里、和前文隔着换行 (create-vite 9 的写法:
  `and save to test <code>HMR</code>`; lit 模板拆成两行). `README.md` 里删掉标题行 (`**…**`) 提到 HMR 的整节 (svelte 的问答), 把
  `with HMR and` 改成 `with`、`HMR and ` 删掉 (react、svelte 的介绍句). acde dev 每次保存跑同一种生产构建再整页重载, 没有 HMR, 组件状态会丢
  (表单值、滚动、焦点、选区由运行时恢复). 测试用 `test/fixtures/create-vite/<模板>/` 里 create-vite 9.3.4 原样的文件 (提到 HMR 的那些; 源码加了
  `.txt` 后缀, 免得被类型检查和格式检查当成本仓源码), 换新版 create-vite 时照着更新.
- `@acde/api` 的依赖写法: `acde new` 和 `acde sdk update` 把这个 acde 自己那份 SDK
  (`Sdk.dir()`: 检出跑的是 acde 自己 `file:` 依赖的 SDK, 即子模块里的 `vendor/libacde-next/acde-api`; `dist.ts` 的归档布局里是 `lib/acdev` 旁边的 `lib/acde-api` (`installed()`; 版本目录 `<根>/versions/<版本>/lib` 下另认 `<根>/current/lib/acde-api`); 从 npm 装的 acde 还不带 SDK (`release-distribution.md`「组装、检查、发布」); 给了 `--sdk DIR`
  (`acde new` / `acde sdk`, 命令行先查它有 `package.json` 再 `Sdk.use`) 时用它) 拷进工程的 `.acde-sdk/` (`Sdk.vendor`: SDK `package.json` 和它 `files` 列的项, 再加 `LICENSE` (SDK 目录或它上一层的, AGPL-3.0), 先拷到旁边的临时目录再换上),
  依赖写成相对路径 `file:./.acde-sdk` (`Sdk.spec()`). SDK 只有类型声明 (约 200 KB), 不发 npm; 工程连同 `.acde-sdk/` 进 git 就能在别的机器、CI 里装, 不要 acde.
  `.acde-sdk` 不在模板的 `.gitignore` 里 (那里只有 `.acde/`), 在 `SKIPPED` (导入检查等的遍历) 和 `Changes.IGNORED` (`acde dev` 的改动和监视) 里;
  以点开头, TypeScript 的通配不会把里面的声明再收一遍. 验过: 新工程拷到别处、换一个空的 HOME、删掉 `node_modules`, bun 1.4.4 和 npm 11.16 都装得上,
  `acde check` 无警告.
  开发 acde 的人 `bun link` / `npm link` 把 `bin/acde-cli.js` 放上 PATH.
  版本配对 (`src/sdk.ts`): `Sdk.state` 的版本取依赖指向的那份 SDK 的 `package.json` (`Sdk.path`; tarball 地址从文件名取, 别的写法读
  `node_modules` 里装的). 依赖不是这个 acde 的那份 SDK 时 (别的路径、旧工程的 tarball 地址; 两边都解析软链后比, 归档布局的 `current` 是软链) `acde check` 打警告、`acde dev` 开始时打一行
  (`Sdk.warning`, `AppPackage.sdkWarning`): `package.json: @acde/api is <写法>, but this acde keeps the SDK in the project (file:./.acde-sdk): run acde sdk update`.
  指向工程的 `.acde-sdk` 或这个 acde 自己那份 SDK 的都算对 (本仓库写 `file:../vendor/libacde-next/acde-api`, 照旧不报); 只是指向自己那份却写成绝对路径
  (11-24 之前 `acde new` 写的) 时报 `… a path on this machine only, so the project does not install elsewhere: run acde sdk update …`.
  路径对、版本和 `Sdk.paired()` 不同时报版本. `acde sdk [dir]` 显示两边; `acde sdk update [dir]` 把依赖 (在哪一节就改哪一节, 没有就加进
  devDependencies) 改成 `Sdk.spec()` 并重拷 `.acde-sdk/` (旧的先改名备着, 成功后删、失败或中断时换回), 按 `PackageManager.of` (锁文件或 `packageManager`) 重装. 版本对得上但 `node_modules` 里 (往上找)
  装的是别的版本时, 警告改成 `package.json names … but X is installed: run <pm> install` (`SdkState.installed`). `sdk update` 先做完会失败的 (读 package.json、`PackageManager.of`、找包管理器的程序: 不在 PATH 上报
  `<pm> is not on PATH, and this project installs with <pm>: nothing was changed`) 并记下 package.json、各锁文件和 `.npmrc`, 然后才写.
  workspace 成员的锁文件在根上: 记下的是工程目录、`PackageManager.of` 找到锁文件或 `packageManager` 的目录 (`PackageManager.at`) 和 npm 时
  `npm prefix` 给的目录 (npm 的 workspace 根) 这几处的文件; `.npmrc` 写在 `npm prefix` 那里 (npm 12.2.2 实测: 成员里的 `.npmrc` 报
  `ignoring workspace config` 不读). 往上找到的锁文件可能不属于这个工程 (外层不是 workspace), 所以写回只动内容变了的.
  之后任何失败 (安装起不来、退出码非 0、写文件抛错、SIGINT / SIGTERM / SIGHUP) 都写回: 只动内容变了的, 新出现的删掉,
  每个文件单独恢复, 恢复不了的列在同一条报错里 (`could not be undone completely: could not put back <文件> (<原因>)`), 恢复了的照报
  `… was undone: package.json and <锁文件> are as before`. 收到信号时先停包管理器 (SIGINT 发 SIGTERM, SIGTERM / SIGHUP 原样转; Windows 上
  Ctrl+C 本来就到它, 不转), 等它退出再写回 (不然它还会写锁文件), 第二个信号 SIGKILL; 被打断退出码 3 (`Exit.DECLINED`), 别的失败 1.
  `node_modules` 不回滚; 安装真跑过时才提示重跑安装.
- 配置的 JSON Schema (`templates/config.schema.json`, 原 SDK 的 `config.schema.json`, 随模板走): `lay` 和 `adopt` 把它拷进工程,
  名为 `acde.config.schema.json`, 模板配置的 `$schema` 指向它. 升级 acde 后工程里的这份不会自己更新. 说明文字是英文 (同下「模板的注释」).
- 模板 (`STARTERS`): `html` (`templates/app`, `--backend` 再叠 `templates/backend`)、`desktop` (`templates/desktop`)、`react` / `vue` / `svelte` /
  `solid` / `preact` / `vanilla` (create-vite)、`next` / `nuxt` / `sveltekit` / `astro` (官方脚手架). 框架模板照 `npm create cloudflare`: 经工程的包管理器
  跑脚手架最新版 (`PackageManager.exec`: `bun x --bun` / `npx --yes` / `dlx`), stdin 关掉, 输出收着、失败时整段打出; 只有这一步带 `CI=1` (yarn 见到
  `CI` 不许新建 lockfile, 装依赖那步不能带). 再叠 `templates/framework/acde.config.jsonc` (没有 `entry`: 构建认框架), `.gitignore` 加 `.acde/`; 根上有 `index.html` 的 (Vite 系)
  把它的 `<title>` 换成显示名 (窗口标题先用 `document.title`), 别的框架的标题在组件里, 不改.
  加模板就是 `STARTERS` 加一项.
- 某一步失败 (`Creator.create`): 先一句话说结果, 再接命令的输出. 铺文件或脚手架失败时撤掉做了一半的工程 (目录是 acde new 建的就删掉, 原本就有的
  空目录清空、保留 `.git`): `the <模板> project was not made (<dir> was removed): ...`; 装依赖失败时工程留着, 说怎么补:
  `the project is in <dir>, but its dependencies are not installed; once the cause below is fixed, run <pm> install there: ...`;
  `git init` 失败同样留着工程 (`... ready, but it is not a git repository yet: ...`).
- 模板按第 1 级契约写 (`test/build/templates.test.ts`): 应用的配置 (`templates/app`、`templates/framework`) 列出 `capabilities`、`optional`、
  `services`、`requests`、`schemes` (空值加说明; `fs.roots` 只点名 SDK 的 `SHARED_PLACES`), 声明即授予 (运行时没有批准步骤), 新工程无界面也能启动;
  类型引用分层: 应用写 `@acde/api/app`, 桌面页写 `@acde/api/shell`; 桌面页经 `apps.open(id)` 打开应用 (第 1 级的 `acde:apps`
  没有 `launch`); 不用 `copyIn` (第 1 级由 `fs.copy` 取代).
- 模板的注释和默认文字用英文, 与 skill 一致; 有界面的模板 (`templates/app`、`templates/desktop`) 带最小的 i18n: 文案在 `src/locales/<语言>.js` (至少 en、zh, 键相同), `src/i18n.js` (两份相同) 按 `navigator.language` 精确标签→`Intl.Locale` 的基础语言→`en` 选表, 缺的键回落英文, 设 `<html lang>` 并填 `data-i18n`; 不用第三方库. `templates/` 里除 `locales/zh.js` 外不出现中日韩文字, 不写死 `lang="zh"` (测试检查). 框架模板的界面由各自脚手架生成, 不改.
- **`bun create acde`** (`create-acde/`, #28): `bun create acde` / `npm create acde` / `pnpm create acde` / `yarn create acde` 都去 npm 取
  `create-acde` 跑它的 bin. 它只有 `index.mjs` (不压缩不混淆), 唯一的依赖是 `acde`, 钉死同一个版本 (所以 `create-acde` 的版本号跟 acde 走, 每次发 acde 都要发它).
  它从自己的位置 `createRequire(import.meta.url).resolve('acde/package.json')` 找 acde, 读 `bin.acde`, 用 `process.execPath` (create 命令用的 Node 或 bun) 跑 `<acde 的 bin> new <参数…>`,
  参数原样传; 不查 PATH, 不找 `~/.acdev`, 不提安装器. 找不到 acde 包 (或它没有 `acde` 命令) 时说 `run npm create acde@latest again`, 退出 1.
  退出码照传; unix 上 SIGINT、SIGTERM、SIGHUP 转给子进程, 子进程被 SIGINT 结束时退出 3, 被别的信号结束时退出 1. 成功后多打一行 `create-acde: to run the project, go into its directory and run npx acde dev`.
  包管理器: create 命令设了 `npm_config_user_agent`, 子进程继承, `acde new` 照它选 (见上「运行时和包管理器」). 测试: `test/commands/create-acde.test.ts` 用假的 acde 包 (bin 记下参数, 按环境变量给退出码或信号) 和 PATH 上的假 `acde`.
