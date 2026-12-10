# CLI 和运行时 (libacde) 的契约

> 路径相对 CLI 包根 `npm/`。

- SDK: package.json 用 `file:../vendor/libacde-next/acde-api` (子模块里 libacde 的 `acde-api/`, 只有类型声明, 见 libacde 的 `docs/agents/acde-api.md`).
  清单校验、契约级别 `API_LEVEL`、平台表 (原 SDK 的 `validate.ts`、`runtime/*.js`) 在 libacde 的 `manifest/`, 运行时的页面一侧和命令行共用一份;
  `src/manifest/` 只是转出它的薄壳. Vite 插件在
  `src/build/vite-plugin.ts` (原 `@acde/api/vite`).
- `acdev check` 对有配置的工程也用 SDK 的 `Manifest.check` (按构建会写的 `apiLevel`): 配置换成临时清单 (入口、图片图标、资源不查, 那些由
  `Project.check` 管; 图标名原样交给 SDK, 旧的 Dopame 名字和不合规的名字在源码检查时就给警告; 空值同 `build.mjs` 当默认图标), 第 1 级的规则 (`fs.roots` 只许公共位置名、能力名、第三方应用的外壳模块、服务的保留名) 在构建前报出, 文字与构建时相同.
- 命令行 `acdev runtime app <id>` / `acdev runtime desktop <id|包目录>`。开发环境变量和 IPC 见 [acde-dev.md](acde-dev.md)。
- 窗口应用后端由 acde 启动，加载包内 ES 模块的默认 `fetch` 处理器。应用位置、取消信号和受控原生工作程序由 `acde:backend` 提供。以 libacde 的 SDK 声明为准。
- 包入口为 `/app/<id>/backend/<module>.mjs`。编译、npm 依赖图和文件布局见 [acde-build.md](acde-build.md)。
