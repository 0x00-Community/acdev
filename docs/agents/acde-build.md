# 构建

`src/cli/build.rs` 用 acde 运行内置的 `scripts/cli/build.mjs`。`acdev check --web-root DIR` 和 `acdev build --web-root DIR` 都以项目内的 DIR 为前端目录。应用的 HTML `entry` 和图片图标相对于 DIR，后端源入口和附带文件相对于项目。`fallback`（包里没有文件的地址上显示的 HTML 页面，见 libacde `docs/agents/web/web-apps.md`「入口」）按构建后的 `web/` 写，`public/404.html` 写成 `404.html`，构建时查它是 `web/` 里的 `.html` / `.htm` 文件，清单里写成 `/app/<id>/<路径>`；入口是 `/`（后端渲染）时不收。普通 HTML 应用可以直接构建。前端框架先生成浏览器可用的文件，再交给 acdev。

## 应用后端

- 入口可以是 TypeScript 或 JavaScript。`acdev build` 用 `scripts/release/esbuild/acde.lock` 钉住的原生编译器编译本地模块，产物为 `backend/<源路径去扩展名>.mjs`。`acde:` 导入由运行时解析。
- npm 裸导入从 `acde.lock` 解析。CLI 在 `backend/.acde-pm/` 写入入口所需的依赖闭包，保留包自身清单供运行时查找模块。
- `backend.files` 复制文件和目录到 `backend/` 下相同的项目相对路径。在 Unix 上保留权限位。已声明的后端文件和参与编译的本地模块都排除在前端文件之外。
- `backend.files` 的规则在两处各写一份：`build.mjs` 的 `relative()` 和 `copy()`（后端模式），`npm/src/app.ts` 的 `Project.#backendFiles`（`acdev check`）。条目不含 `..`、以 `.` 开头的段、`\`、`:`；符号链接一律拒绝（`acde_sys.stat` 对断链返回 null，所以 check 把目录里列出却不存在的名字当断链报）；真实路径要在项目内；目录里跳过 `.` 开头的名字、`node_modules`、`package.json`、`*.map`。改一处就改另一处，`native-build.py` 对同一组输入比较两个命令的结论。
- 图片图标（`.svg` / `.png` 路径）同样两处各写一份：`build.mjs` 的 `packageIcon()` 和 `npm/src/app.ts` 的 `Project.#iconProblem`。先按 `relative()` / `Project.assetPath` 的文字规则查（没有开头的 `/`、`..`、以 `.` 开头的段、`\`、`:`），不读文件；再拒绝符号链接本身，要求真实路径在根目录内（两边都取真实路径，macOS 临时目录在 `/private` 后面）。根目录是 `--web-root` 的 DIR，没给时是项目：构建时 `web/` 就是 DIR 的副本，图标只能在里面。构建时图标已经随 `src/`、`public/` 或 `--web-root` 进了 `web/` 的就不再复制。文字相同（`not a path in the project …`、`a symbolic link, which acdev build does not package …`、`resolves outside the project …`）。
- `backend.port` 只收 1 到 65535 的整数，规则也写两处：`build.mjs` 的 `backendOf()` 和 `npm/src/app.ts` 的 `Project.portProblem`（`acdev check` 和 1.x 的 `#manifestOf`），文字相同（`a port number is an integer from 1 to 65535`）。0 也拒绝：运行时把它当逻辑端口放进后端收到的请求地址 `http://localhost:<port>/…`（libacde `js/page/src/application-backend.ts`，页面里写 `http://localhost:<port>` 的请求也按它路由到后端，见 `js/dom/src/core/backend.ts`），而 0 在套接字里是「任选空闲端口」，不是客户端能连的端口，后端拿它拼出的地址没有意义。libacde 1.2.1 的 `Manifest` 对构建好的包仍收 0 到 65535，手写包里的 0 在 `acdev check <包>` 里不报。
- 产物应用清单的后端入口为 `/app/<id>/backend/<module>.mjs`。该前缀映射到包内的 `backend/`，浏览器资源走前端映射。运行契约见 [CLI 和运行时的契约](contract-with-libacde.md)。

构建先写入输出目录旁的临时目录，所有文件写完才替换现有包。失败时保留上次成功的包。

## 清单

`heapMb` 只在是不小于 32 的有限数时写进产物清单（写成数），否则省略，运行时用默认值（应用 256；桌面在宿主上 256，在 acdes 会话里 1024，见 acdes `crates/manager/src/registry.rs` 的 `DESKTOP_HEAP_MB`）。规则同 SDK 的 `Manifest.heapMb`；`acdev check` 对源工程给出 `heapMb below 32 is ignored (256 then)` 警告，`acdev build` 本身不打印清单警告。
