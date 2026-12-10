# 构建 (`src/app.ts`, `src/package.ts`, `src/build/bundler.ts`, `src/build/frameworks.ts`)

> 路径相对 CLI 包根 `npm/`。

libacde 只认包 (package.json 的 `acde` 字段, `PackageManifest`); `acde.config.jsonc` 只在构建时读, 变成 `.acde/package.json` 的清单.

- **工程** (`AppPackage`): 有 `acde.config.jsonc` / `.json` 的是 `Project` (字段见 SDK 的 `AcdeConfig` / `config.schema.json`; `"type"` 是 `app` 或
  `desktop`; 后端默认按 `BACKENDS` 找 `server.ts` 等, port 3000); 没有配置、package.json 的 `acde` 有 `apps` 的是手写的**包**; 都没有是默认 app
  (入口 `index.html`, id 由 `name` 经 `Project.idOf`, label 取 `displayName` / `productName`).
- **产物**: app 是 `web/` (URL `/app/<id>/`) 和 `backend/`; desktop 是 `desktop/` (`/desktop/<id>/`)、`services/<名>.js`、`apps/<id>/{web,backend}`.
  `Project.build` 会 `chdir` 进工程, 不能并行构建.
- 应用配置的 `optional` 和 `services` 非空时原样进清单 (运行时据 `optional` 决定缺了哪些能力仍可启动).
- **契约级别**: 产物清单写 `apiLevel`, 值是构建所用 SDK 的 `API_LEVEL` (`acde.config.jsonc` 不写它). 手写的包由 `Manifest.check` 查:
  没写、不是正整数或与 SDK 的级别不同都是错误 (第 0 级已移除, 运行时不再加载没写级别的包).
- **图标**: 图标名原样写进清单, 没给是 freedesktop 名 `application-x-executable` (`Project.ICON`; 旧的 Dopame 图标名如 `app` 会被 SDK 校验器警告); 像路径的 (`Project.isIconPath`: 含 `/`、`\` 或有扩展名) 是工程里的
  `.svg` / `.png` (查文件和内容), 复制进应用的 `web/` 叫 `icon.<ext>` (重名时 `icon-<hash8>.<ext>`), 清单写 `/app/<id>/icon.<ext>`.

**框架** (app 的 `framework`, 默认 `auto`, `Frameworks.LIST` 按依赖先认先得): 用框架自己的构建, 不改用户的配置; 没有 node_modules 先
`<pm> install`. 工具不经 `node_modules/.bin` (pnpm 那里是 sh 脚本): `PackageManager.bin` 读依赖的 `bin` 字段拿 JS 文件, bun 上 `bun --bun` 跑,
Node 上 `node` 跑. 配置写了 `entry` 时不认 Vite 和 `build` 脚本 (`Framework.generic`; html / desktop 模板带 vite 是为 acde 自己打包, `build` 脚本常做别的事, 如生成资源), 要它们构建就去掉 `entry` 或写 `"framework": "vite"` / `"script"`.

| 依赖 | 构建 | 产物 |
| --- | --- | --- |
| `electron` / `electron-nightly` | 有 `electron-vite` 时 `electron-vite build`, 否则 `main` 不在时跑 `build` 脚本 | 工程本身加生产依赖和替换的 `electron` 模块, 主进程是后端; 见 [electron.md](electron.md) |
| `next` | `next build`, `NEXT_PRIVATE_STANDALONE=1` | `.next/standalone` 是后端 (补 `.next/static`、`public`); `output: 'export'` 时 `out/` |
| `nuxt` | `nuxt build`, `NITRO_PRESET=node-server` | `.output/server/index.mjs` 后端, `.output/public` |
| `@sveltejs/kit` | `vite build` | `Server` 包成 `export default {fetch}` 照后端规则打; `client` |
| `astro` | `astro build` | `dist/`; 有 `dist/server/entry.mjs` 时是后端 |
| `@react-router/dev` / `@remix-run/dev` | `react-router build` / `remix vite:build` | 有 `build/server/index.js` 时 `createRequestHandler` 包成后端 |
| `@angular/core` + `@angular/cli` | `ng build --base-href /` | `dist/**/browser`; 有 `server/server.mjs` 时是后端 |
| `vite` | 进程内调工程的 vite `build()` (读它的 vite.config), 加 SDK 的 Vite 插件 | 静态页 |
| `react-scripts` | `react-scripts build` | `build/` |
| `build` 脚本 | bun 上 `bun --bun run build`, Node 上 `<pm> run build` | `dist` / `build` / `out` / `www` / `.output/public` 里第一个有 HTML 的 |

调 acde 自己的 `build` 脚本 (`acde`、`acde-cli.js`、`bunx acde`、`npx acde`, 和旧工程的 `acdev`; `Frameworks.#ownBuild`) 不算, 否则 `acde build` 调自己. 后端渲染的应用清单 `entry` 是 `/app/<id>/`
(文档从后端取). 都不认 (或 `"framework": "none"`) 时 acde 自己打:

- `Bundler.for`: bun 上 `BunBundler`, Node 上 `ViteBundler` (`--bundler vite` 在 bun 上也用 Vite; 选择经 `BuildOptions.bundler` 在每次 `Project.build` 时定, build / install / dev 收这个参数, test / mcp 原样转给它们起的 acde dev). `ViteBundler` 从工程往上找 `node_modules/vite`
  (不打进 acde, 没有就报 `add it with <pm> add -D vite`), `configFile: false` (规则和 bun 上一样), Vite 8 起 `rolldownOptions`, 之前 `rollupOptions`.
  两边文件名不同, 规则相同:
- HTML 入口: `base` 是 `/app/<id>/` (桌面页 `/desktop/<id>/`), `acde:*` 外部, `NODE_ENV` `"production"`, `import.meta.env` 照 Vite (bun 上 define
  成一样的, 带 `VITE_*`), 不注入 modulepreload, 子目录里的页面出成 `web/<文件名>`. 模块入口的应用: `<名字>.js`, 保留导出. 桌面服务: 单文件, 不压缩标识符.
- 桌面服务里对 `acde:` 的导入 (静态、动态都算; 包括依赖里的) 两边一样拒绝 (`ServiceImports`, 插件 `acde-service`): 构建失败、不留
  `services/<名>.js`, 报 `service <名>: <文件> imports acde:<模块>, …: a service gets shell modules from ctx.import('acde:<name>'), …`
  (文件相对工程, 排好序, 两边逐字相同). 依据是 libacde 的运行时: 服务在 Broker isolate 里经 `import(file URL)` 加载, 而 `acde:*` 只经
  `defineModule` 注入每个 web 的 isolate (libacde `js/page/src/remote.ts`), 服务所在的 isolate 没有, 静态导入在链接时就报 `is not given to`;
  服务只能经 `ctx.import('acde:<模块>')` 拿外壳模块 (桌面清单 `services` 项的 `modules` 授权). 所以不把 `acde:*` 设为外部.
  **配置里的授权**: 桌面配置的 `services` 每项是模块文件, 或 `{ "module": 文件, "modules": [外壳模块] }` (SDK 的 `ServiceConfig`,
  `config.schema.json` 同). 怎么读只有一处: SDK 的 `Manifest.configServices(config.services)` 给出 `{name, module, modules}[]` 或一句错误
  (`modules` 用清单那条规则 `Manifest.desktopServices` 判, 文字相同; 没有 `module`、多出别的字段也是错误). `Project.check` 把错误报成
  `services in acde.config.jsonc: service "clock": …`, 再查每个模块文件在不在; `Project.build` 经 `Project.services` / `Project.grants`
  把有 `modules` 的写成桌面清单的 `{name, modules}`, 没有的照旧写服务名 (产物不变); `acde check` 的临时清单 (`#configFindings`) 用同一份.
  服务里静态导入 `acde:*` 的报错末尾指向这个字段: `…, listed in its modules in acde.config.jsonc ("services": { "clock": { "module": "<file>",
  "modules": ["<name>"] } })`. 模板的注释和 skill 写的是同一个字段 (`test/build/templates.test.ts` 把注释里的例子交给 `Manifest.configServices`, 并对着 schema 的两种写法).
- `public/` (插件 `acde-public`): 复制进工程自己的应用的 `web/` 和桌面页的 `desktop/` (桌面里的应用不复制). 以 `/` 开头、落在 public 里的引用:
  HTML 里的照常打包; CSS 的 `url(/x)` 在工程自己的 HTML 入口应用里原样留着 (运行时应用目录也挂在 `/` 下), 别处照打包处理; 哪儿都没有时: 工程自己的 HTML 入口应用
  有后端 (`PublicRules.backend`) 就原样留着 (运行时把应用根下不是资源的同源路径交给后端, 见 libacde `docs/agents/web/backend.md`), 否则构建失败,
  说清哪个文件的哪个 URL、public 里缺什么 (`PublicError`).
- HTML 入口里内联 `<style>` 和 `style` 属性的 `url()`: Vite 自己当 CSS 处理; Bun 不管它们, 构建后 `InlineStyles` (`src/build/inline-styles.ts`)
  改写产出的 HTML: 相对 URL 按入口所在目录找文件, 复制成 `<名字>-<hash8>.<ext>` 放进产物根目录, URL 换成 `<base><文件名>` (保留 `?`/`#` 后缀);
  `/x`、`#x`、带协议的 (`data:`、`https:` 等) 原样留着; 找不到文件时构建失败 (`<url> in an inline style in <入口>: there is no <路径>`).
  `style` 属性先解码字符引用 (数字的和 `&amp;` `&quot;` `&apos;` `&lt;` `&gt;`) 再找 `url()`, 改了才编码回去 (`&` 和包住属性的那种引号),
  没改的属性原样留着; `<style>` 里是原始文本, 不解码.
- **经典脚本** (`ClassicScripts`): HTML 入口里只有 `<script type="module">` 交给打包器. 别的 `<script src>` (经典脚本、`nomodule`、
  数据块) 原样留在页面里, 本地文件原样复制: 相对的放到页面旁边的同一相对路径 (只能在页面所在目录及其下, 否则构建失败), `/` 开头的从工程或 public 找
  (都没有时同上: 有后端就留给后端, 否则 `PublicError`), 放到产物根下同一路径. 原因: Bun 1.4 把 HTML 里所有 `<script src>` 并进一个 ES 模块块, 经典脚本被包进 `__commonJS`
  而且不执行, `this` 和顶层 `var` 也变了, 带查询串的 `src` 解析失败 (webpack 产物里的 `module.exports` 因此出错). Bun 上用插件 `acde-classic-scripts` 把这些
  引用标成外部 (按 `src` 原文和解析后的绝对路径认, 只认入口 HTML 发出的); Vite 本来就不打它们, 只报 `can't be bundled without type="module"`
  警告, 不复制文件. 两边构建后都由 `ClassicScripts.copy` 复制. 现成的站点 (别的工具打好的) 不另设模式: 配置写 `"public": "<目录>"`、
  `"entry": "<目录>/index.html"`, 整个目录原样复制, 页面里的经典脚本不重打包.
- **worker 脚本**: `new Worker(new URL('./w.js', import.meta.url), 选项)` (还有 `SharedWorker`) 指向的脚本是单独的入口, 连同它的 import 打成一个文件.
  Vite 本来就这样做. Bun 不认这个写法 (1.4 原样留着指向源码的 URL, 产物里没有这个文件), 由插件 `acde-asset-urls` (`AssetUrls.rewrite`) 照 Vite 认:
  路径是以 `./` 或 `../` 开头、存在的文件的字面量; 选项字面量里写了 `type: 'module'` 就打成 ES 模块, 否则 IIFE (经典 worker). URL 换成
  `<base><文件名>-<hash>.js` (`BunBundler.page` 里登记: hash 取自入口的绝对路径和格式, 所以在主构建里就能先写进 URL); 主构建结束后再逐个
  `Bun.build` (在插件里嵌套 `Bun.build` 会卡住), worker 里再起的 worker 也照此处理. 不是这个写法的 (`new Worker('/w.js')` 这类字符串) 哪个打包器都看不到, 放 `public/`.
- **iframe 页面** (`framePages`): HTML 入口里 `<iframe src>` 指向的工程内 `.html` 页面 (相对路径, 去掉 `?`/`#` 后存在的文件) 也是页面入口,
  子页面里的 iframe 照此递归. 两个打包器都不管 iframe 的 `src`, 所以由 `Bundler.web` 统一处理: 先打主页面 (`page`, 各打包器自己的实现),
  再对每个 iframe 页面单独调一次 `page`, 产物放在主页面旁边的同一相对路径 (`base` 和输出目录都加上子目录), `src` 原样不改.
  页面必须在主页面所在目录及其下, 否则构建失败 (`<src> in <页面>: the page of an <iframe> is built beside the app's page, …`);
  `/` 开头的、带协议的、`srcdoc` 不管 (前者照 public 和后端的规则).
- **无效的 CSS 规则** (`recoveredCss`): 浏览器只丢掉选择器无效的那一条规则 (如 Bootstrap 4 主题里的 `.b::before input`), 构建也这样: 丢掉并警告.
  两边用同一份 lightningcss 设置 `CSS_RECOVERY` (`errorRecovery`). Vite 8 本来用 lightningcss 压缩 CSS, 设置给 `css.lightningcss`, 警告由 Vite 打.
  Bun 的 CSS 解析器 (移植自 lightningcss) 没有对外的容错开关, 所以 Bun 上插件 `acde-css-recovery` 先用 `lightningcss-wasm` (1.33.0, 精确钉住) 读每个
  `.css`: 没有警告就原样交给 Bun; 有警告就打 `warning: <文件>:<行>:<列>: <原因>; the rule is dropped, as a browser drops it`, 交给 Bun 的是丢掉坏规则后的结果.
  用 wasm 版是为了发行包仍是一个各平台通用的 tarball (原生版每个平台一个 `.node`): 发行包多 `dist/lightningcss_node.wasm` 15.8 MB (gzip 后 3.75 MB);
  第一次处理 CSS 时载入 wasm 约 50 ms, 之后 Bootstrap 4 那样大小 (约 190 KB) 的样式表每张约 40 ms. 只在第一次遇到 `.css` 时载入.
- Bun 1.4 的毛病: 同一资源同时被 HTML 和 CSS 引用时 HTML 里的引用原样留下、文件不出; fixture 因此两边引用不同的文件.

**`backend.files`** (`Project.#carry`): 相对工程的路径原样拷进后端目录, 链接和权限位照旧; 在后端打好之后拷, 所以框架构建 (`build` 脚本) 生成的文件也行,
这时还没有的报 `no <文件> (backend.files in …) after the build`. 所有后端形态都拷: acde 自己打的后端 (`#ownBackend`: 页面入口、`entry: "/"`、桌面里的应用 `apps/<id>/backend/`),
框架产出的后端 (`#place` 里 `Output.server` 那一支: Next standalone、Nuxt、SvelteKit、Astro、React Router / Remix、Angular) 拷进 `backend/`; Electron 例外 (`Output.backendFilesIn: 'web'`):
主进程从 `web/` 里的工程副本跑, `backend/` 只有垫片, 所以拷进 `web/` (工程副本不带的点目录里的文件这样才进包). 没有后端可放时是错误: 不是框架的应用和桌面里的应用在
`Project.check` 里报 `there is no backend to carry them`, 框架应用要构建完才知道, 由 `#app` 报 `the build made no backend to carry them`. `Project.check` 对 `backend.files`
只查在不在工程里 (所有形态, 包括框架应用和桌面里的应用), 不查文件在不在: 构建会生成的文件在干净的检出上还没有.

**包外的原生程序** (`src/build/unpackaged.ts`, `Unpackaged.find`): 包只装构建产物、`public/` 和 `backend.files`, `vendor/` 之类不按名字收. `AppPackage.build` 在
`linksLeaving` 之后 (`dev: true` 的重建不跑; `build`、`install`、`push` 会跑) 走一遍工程 (跳过 `node_modules`、点开头的目录、输出目录和框架有意不带的目录
(`Output.leftOut` → `Project.leftOut`: Electron 的打包器输出 `dist/` 等, 里面的 `.app` 是原生程序), 不跟链接), 前 8 字节是
Mach-O / ELF / PE (`NativeBinary.format`; `cafebabe` 后的数要像 fat 头的切片数 (1..31), 否则是 Java class) 且不小于 64 字节的算原生程序; 包里有同样大小、
同样 sha256 的文件就算带上了 (`public/bin/ffmpeg` 落在 `web/bin/ffmpeg` 也认). 工程或包任一边走到 `MAX_FILES` 个文件就什么都不报 (没走完的包里可能就有那份拷贝). 剩下的按顶层目录各报一行 warning (最多列 3 个), 不失败: 判不准
"该不该带" (工具链、测试用的二进制), 所以只提醒, CI 照绿. 只认原生程序, 模板和测试夹具里都没有, 那些 `stderr === ''` 的测试不受影响.

**后端** (`Bundler.backend`): `backend/server.js` 是 ES 模块, 开发和发布都是 target node (同一个包在两种构建里解析到同一份文件; 不加 `// @bun` 横幅: 带它 Bun 不再转译、按 latin1 读, 源码里的非 ASCII 字符会乱码, 见 release-distribution.md) (Vite 上 SSR `noExternal: true`), npm 包打进去, Node 内置模块和
`bun` / `bun:*` 留作 import. 入口是生成的一层 (`Bundler.wrapper`): `await import(用户入口)`, `export default` 它的默认导出, 默认导出有 `fetch` 且
有 `Symbol.for('acde.serve')` 时交给它. 旁边写 `{"type": "module"}` 的 `package.json` (免得 Node 打 `MODULE_TYPELESS_PACKAGE_JSON`) 和 preload
`acde-listen.js`. 框架的后端也在入口旁边放 preload. 声明的入口经包装层导入, 打包器会把它当成被导入的模块, 把 `if (import.meta.main) { 起服务 }` 整段优化掉 (grist);
所以两种打包器都把入口文件里的 `import.meta.main` 换成 `true` (`Bundler.asMain`: bun 上按入口文件名过滤的 `onLoad`, Vite 上 `transform`), 被它导入的模块照旧是 `false`, 和直接跑入口一样.

**TypeScript 的 UMD 包** (`src/build/umd.ts`, bun 上的插件 `acde-umd-main`): `main` 是 TypeScript 出的 UMD (`factory(require, exports)`, 带 `define.amd`) 时,
`require` 是参数, 打包器跟不进去, 产物里留着 `require("./impl/format")`, 装到别处就找不到 (jsonc-parser 3.3.1). 裸导入解析到这样的 `main`, 且包有 `module`、
没有 `exports` 时, 后端构建改用 `module` 那份 ES 模块.

**构建机上的路径** (`src/build/baked-paths.ts`, `fix`): Bun 把打进去的 CommonJS 模块的 `__dirname`、`__filename` 写成构建时所在位置的字面量, 把
`require.resolve("./x")` 写成 x 的绝对路径; 装到别处这些路径都不在 (字体读不到、模块一加载就解析的文件找不到). 发布构建 (`dev` 不为真) 打完后把落在工程里的这类字面量
改成后端里同一相对位置, 运行时按产物文件自己的 `import.meta.url` 算 (后端照工程的结构摆: `backend.files` 保持相对工程的路径, 所以 `BackendJob.root`, 即后端目录, 代表工程目录);
指向某个 npm 包时把这个包拷进后端 (不带它自己的 `node_modules`、sourcemap 和类型声明), 打一行 `note:`; 指向应用自己的目录, 而 `backend.files` 在那里 (它本身、包含它的目录或它下面的路径) 什么都没带时打 `warning:`.
Prisma 生成的客户端 (prisma-client-js) 在配置里留着生成器的 `output.value` 和 `sourceFilePath` 两个绝对路径; 运行时从不读 `sourceFilePath`, `output.value` 只是找引擎的备选位置, 不在也不报错; 落在工程里时同样改成后端里的同一位置 (`PRISMA`), 不拷东西.
工程外的路径, 和改完后产物里还剩的构建机路径, 都让构建失败: 不然包只在装好之后才出错. 开发构建就在构建的地方跑, 不改.

**preload** (`src/build/listen.ts`):
- 没有 `import` / `export` (内置模块经 `process.getBuiltinModule`), 既是 CJS 也是 ESM: `"type": "commonjs"` 的包里 (Next standalone) 也能 `--import`.
- `Bun.serve` / `Bun.listen` / `net`、`http`、`https`、`tls`、`http2` 的 `listen(P)` 换成 `<sockets>/P.sock` (`src/session/sockets.ts`: `ACDE_APP_SOCKETS`, 或
  `$XDG_RUNTIME_DIR/acde/apps/<ACDE_APP_ID>`; P 没给时 `BUN_PORT` / `PORT` / `NODE_PORT` / 3000); 指定端口的 UDP bind、在现成 fd 上 listen 抛 `EACCES`.
- 换到套接字上的 `Bun.serve` 没写 `idleTimeout` 时设成 0 (`serveQuietly`): Bun 缺省 10 秒没有字节进出就断开连接, 处理中的请求和写到一半的流式响应
  (SSE、长轮询、慢的上游) 都算, 实测 Bun 1.4.4 静默约 8-12 秒后切断. Node.js 的 `http.Server` 对处理中的请求不设空闲超时, 后端应有的是这个.
  运行时一个请求一条连接、回完就关 (`force_close`), 没有空闲的 keep-alive 连接要回收; 页面中止请求时运行时关连接, 后端的 `request.signal` 照常中止.
  应用自己写了 `idleTimeout` (含 `export default {fetch, idleTimeout}`) 照它的. `Bun.listen` 不动.
- 换到套接字上的连接的对端是 `127.0.0.1` (`IPv4`): AF_UNIX 没有对端地址, 原样是 undefined, Express 的 `req.ip`、express-rate-limit v8 (`ERR_ERL_UNDEFINED_IP_ADDRESS`)、
  按 IP 记日志的都坏. 连过来的只有本机: 运行时 (替应用自己的页面) 和应用自己的进程, 和本机 TCP 一样报环回地址. `node:net` 系的 server 在 `connection`
  (`tls.Server` 还有 `secureConnection`) 上先给 socket 定义 `remoteAddress` / `remoteFamily` (`fromLoopback`, 已有值不动), server 关了摘掉;
  `Bun.serve` 的 `requestIP()` 原来回 null 时回 `{address: '127.0.0.1', family: 'IPv4', port: 0}`; `Bun.listen` 包一层 `socket.open` 做同样的事.
  没有端口: `remotePort` 仍是 undefined, `requestIP()` 的 `port` 类型要数字, 给 0. 应用自己 `listen` 一个路径的不动 (`requestIP()` 照旧 null).
  不加 `X-Forwarded-*`: 没有转发的客户端地址可报, 主机就是 `Host`.
- 后端连自己 (`src/build/listen.ts` `patchConnect`、`patchFetch`, 通道模式不装): 连环回地址 (`localhost`、`127.0.0.1`、`[::1]`、`0.0.0.0`) 上本应用
  正在服务的端口 (`<sockets>/P.sock` 在) 时改连那个套接字, 别的端口照旧走 TCP, 本机的服务照样连得上. `net.Socket#connect` 管住 `net.connect`、
  `http` 的 agent、`tls` 和 Node 的 `fetch`; Bun 的 `fetch` 是原生的, 不经 `node:net`, 所以 bun 上另换 `globalThis.fetch`: 只认 `http:`、没给 `unix` 的,
  补上 `unix: <套接字>` (字符串、`URL`、`Request` 都认, `fetch.preconnect` 留着). 管不到: `Bun.fetch` (只读属性)、Bun 的 `WebSocket` 客户端和
  `Bun.connect`、这样的请求的重定向 (Bun 1.4.4 跟重定向时丢掉 `unix`, 同端口也走 TCP, `ECONNREFUSED`; 不在包装里重做重定向算法, 该由 Bun 修)、
  bun 内置的 `undici` / `node-fetch` 模块 (实测的是没打包的后端)、Node 上 `https` 连自己 (`tls.connect` 改道后 `setServername` 碰到空句柄抛错). 页面的源 `http://acde.local` 后端连不到 (不是能解析的主机,
  macOS 上 `.local` 走 mDNS, 约 5 秒后 `ENOTFOUND`): 后端用 `http://localhost:<PORT>`.
- Windows 上的套接字模式 (bun 总是它, 见 `contract-with-libacde.md` 的「Windows 后端契约」): 同样换成 `<ACDE_APP_SOCKETS>\P.sock`, `Bun.serve` 照原样 bind (AF_UNIX),
  `ACDE_APP_CHANNEL` 不看. 目录由运行时建好并设 ACL, 预加载只在缺目录时 `mkdir`, Windows 上不 `chmod`. 路径超过 107 字节 (AF_UNIX 的
  `sun_path` 上限) 时抛 `ENAMETOOLONG` 说清楚; Windows 上没有 `ACDE_APP_SOCKETS` 时要 `XDG_RUNTIME_DIR`, 不猜 `/run/user`.
  有 `ACDE_APP_CONTROL=fd` (且不是通道模式, `controlMode`) 时, 第一个换到套接字上的 server 起来后读 fd 3 的控制帧 (同一套
  `Decoder`; bun 上 `Bun.file(3).stream()`: bun 在 Windows 上 `net.Socket({fd: 3})` 读不到数据; Node 上 `net.Socket`), 只认流号 0 的
  SHUTDOWN, 别的帧忽略. 收到后对登记的每个 server 优雅停止 (`Bun.serve` / `Bun.listen` 的 `stop()` 等在途请求做完, `node:net` 系的
  `close()`), 都结束后 `exit(0)`. 应用自己停掉最后一个 server 时取消读取 (bun 上读着 fd 3 会让进程不退出), 再有 server 时重开.
  fd 3 打不开或读出错时 stderr 打一行, 之后不再读, 服务照常; 读到头不退出. unix 不变 (没有 `ACDE_APP_CONTROL`).
- 运行时没了就退出 (`src/session/lifeline.ts`, unix, 有 `ACDE_APP_ID` 时): 运行时用 `setsid` 起后端, macOS 没有 Linux 的父进程死亡信号,
  运行时被杀或崩溃时不走停止后端的路, 后端和它起的进程 (同一进程组) 会被 launchd 收养、一直留着. 预加载记下起动时的 `process.ppid`, 每秒看一次,
  变了就在 stderr 打一行, 给自己的进程组发 SIGTERM, 3 秒后还在就发 SIGKILL (进程组发不了时只发给自己). 计时器 `unref`, 不拦着退出;
  起动时父进程已是 1 就不看. Windows 靠作业对象, 不看.
- Node 上 `export default {fetch}`: `acde.serve` 用 `node:http` 起服务, 请求换成 WHATWG `Request` (流式 body, 断开时 abort), `server` 只有
  `upgrade()` (false, 没有 WebSocket 升级)、`requestIP()` (请求所在 socket 的 `remoteAddress` / `remoteFamily` / `remotePort` (没有时 0), 没有地址时 null)、`port`、`hostname`; `Response` 流式写回; 抛错回 500.
- 开发时: `bun --preload <acde>/src/build/listen.ts server.ts`.
- **通道模式** (`src/session/channel.ts`, Windows 上的 Node; 帧和信用见 `contract-with-libacde.md` 的「Windows 后端契约」): 只在 Node 上且 `ACDE_APP_CHANNEL=fd` 时
  (`channelMode`; bun 不看它, 照常走套接字). 这时 `listen(P)` 不真正监听: 把 server 登记到端口 P, 下一个 tick 发 `listening`,
  `address()` 给 P, `listening` 为真; `close()` 注销后照原型方法关 (回调不报 `ERR_SERVER_NOT_RUNNING`), `signal` 中止同样注销;
  同一端口第二次 listen 发 `EADDRINUSE`. 应用显式 `listen` 一个路径 (含命名管道 `\\.\pipe\…`) 照原样放行: 那是应用自己开的端点,
  不在契约范围内, 契约只管 `listen(P)` 的端口. 第一次登记时用 `net.Socket` 打开 fd 3 (读) 和 fd 4 (写): libuv 在 Windows 上把匿名管道的阻塞读
  放进系统线程池, unix 上是 epoll, 都不占 libuv 线程池 (`fs.read` 会一直占一个, `UV_THREADPOOL_SIZE=1` 时文件操作全卡住, 测试里有这条).
  没有登记的 server 也没有在途流时 fd 3 `unref`, 应用关掉 server 后进程照常退出. fd 3 读到头或出错 (运行时没了)、帧超过 64 KiB 时
  所有流按 RST 失败, stderr 打一行后 `exit(0)`.
- 每条流是一个 `ChannelSocket` (Duplex, `allowHalfOpen`), 经 `server.emit('connection')` 交给 server, HTTP 和 `upgrade` 都走它; 补了
  `setTimeout` (空闲计时)、`setNoDelay` / `setKeepAlive` / `ref` / `unref` (空操作)、`destroySoon`, `remoteAddress` 为 `127.0.0.1`、`remoteFamily` 为 `IPv4`、`remotePort` 为 undefined (同套接字模式).
  写出的数据按对方信用切成至多 64 KiB 的 DATA, 信用用完就停, 收到 WINDOW 续发; `end()` 在数据发完后发 FIN. 收到的 DATA 交给 server
  读走 (`_read`) 后攒够 32 KiB 回一个 WINDOW; 超出给过的信用、FIN 之后再来 DATA 都回 RST 并让连接以错误结束. 对方 RST: 连接以
  `ECONNRESET` 出错, 不回帧. 带错误的 `destroy` 发 RST; 不带错误的 `destroy` (keep-alive 超时、`Connection: close` 之后) 补发 FIN,
  流号留到对方的 FIN 再了结, 这期间对方的 DATA 回 RST (像 TCP 关闭后收到数据). 不认识的类型忽略.
- **SHUTDOWN** (流号 0, 别的流号忽略, 只认第一个): 之后的 OPEN 回 RST `the backend is shutting down`; 对每个登记的 server 调
  `close()` (`http.Server` 的 `close` 顺带关掉空闲的 keep-alive 连接, 在途的回完响应后关); 没有登记的 server 也没有在途流时
  `end` fd 4 再 `exit(0)`. 应用别的句柄 (定时器、数据库连接) 不拦着退出.
- 构建出的 `acde-listen.js` 含 `acde-listen-channel/1` (`CHANNEL_MARK`, 也是 `Symbol.for('acde.listen')` 的值), 运行时据此判断支持通道.
