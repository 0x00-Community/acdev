# acde.config.jsonc

The project configuration. The JSON Schema is `acde.config.schema.json`, which `acdev new` puts next to it (it comes with acdev), and the TypeScript type is `AcdeConfig` (from `@acde/api`):

```ts
type AcdeConfig = AppConfig | DesktopConfig
```

## Common fields

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `$schema` | string | | Path to the JSON Schema |
| `type` | `"app"` \| `"desktop"` | | Required |
| `name` | string | `name` from `package.json` | Package name |
| `version` | string | `version` from `package.json` | |
| `apiLevel` | integer ≥ 1 | The SDK's `API_LEVEL` (1) | The contract level; `acdev build` writes it into the manifest. Leave it out |
| `public` | string | `"public"` | Directory of static files copied as is |

## AppConfig

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | string | Derived from the package name | `[a-z0-9][a-z0-9-]*` |
| `label` | string | | Display name |
| `icon` | icon name \| path | `"application-x-executable"` | See [Icons](../guide/assets.md#icons) |
| `entry` | string | `"index.html"` | HTML, or a module whose default export is a `WindowApp`; omit when using a framework |
| `framework` | `Framework` | `"auto"` | See below |
| `capabilities` | `Capabilities` | `{}` | System capabilities; see [Manifest](manifest.md#capabilities). A desktop service's name here is an error |
| `optional` | string[] | `[]` | Names that are also in `capabilities`: the app runs without them and reaches them with a dynamic `import('acde:<name>')` |
| `services` | string[] | `[]` | Desktop services the app uses, imported as `acde:<name>`; not the name of a system module |
| `size` | `[number, number]` | `[800, 600]` | Content area in logical pixels, positive integers. When acdev runtime runs the app alone (`acdev runtime app`), the size the host window opens at (the app fills it); not applied when headless |
| `frame` | `boolean \| "overlay"` | `true` | System title bar; `false`: none; `"overlay"`: the window buttons float over the page (Window Controls Overlay) |
| `window` | `{material?}` | | `material`: the window background material at start, a name or `{name, role?, group?, spacing?, overrides?, region?}`; see [Window material](../guide/window.md#window-material) |
| `multiple` | boolean | `false` | Allow multiple windows |
| `lifecycle` | `{suspendable?, endsAnytime?}` | both `false` | `suspendable`: when the system suspends the app it may freeze it (no code runs until it resumes), otherwise it only slows its timers and stops its animation frames; the page gets `acde:window` `suspend` and `resume` either way. `endsAnytime`: the system may end the app without asking |
| `actions` | object[] | `[]` | Operations agents and the system can ask of the app, each `{name, description, inputSchema, outputSchema?, annotations?: {readOnly?, destructive?, toolRisk?}, longRunning?, target?: {type}}` (the shape of a plugin tool; `name` is lower case letters, digits, `_` and `-`, unique in the app). The page answers them with `acde:actions` `handle(name, (args, call) => ({ok: true, output}))`. The runtime does not check `args` against `inputSchema`: the handler gets the arguments as the caller sent them (only a call to an action the app does not declare is stopped, with `no_action`). Dopame's agent checks the arguments against `inputSchema` before it calls and does not call when they do not match; other callers are not checked, so check `args` in the handler and answer `{error: {code: 'bad_args', message}}` |
| `mimeTypes` | string[] | `[]` | `type/subtype` or `type/*` |
| `schemes` | string[] | `[]` | URL schemes of links the app opens: `[a-z][a-z0-9+.-]*`, no colon, not `file` |
| `requests` | string[] | `[]` | Request kinds the app accepts from `open()`: `[a-z][a-z0-9-]*`, not `open-file` or `open-link` |
| `heapMb` | number | 256 | JS heap limit per window, ≥ 32; `acdev build` leaves a smaller or non-numeric value out of the package, so the default applies |
| `backend` | `false` \| `{entry?, port?, lifetime?, env?, files?}` | Detected automatically | A module run inside acde; see [Backend](../guide/backend.md) and `backend` in [Manifest](manifest.md#appmanifest) |

`Framework`: `auto` `none` `next` `nuxt` `sveltekit` `astro` `react-router` `remix` `angular` `vite` `cra` `script`.

## DesktopConfig

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `id` / `label` / `description` | string | | |
| `entry` | string | `"index.html"` | The desktop page |
| `heapMb` | number | 1024 in an acdes session, 256 on the host | JS heap limit of the desktop page, ≥ 32; `acdev build` leaves a smaller or non-numeric value out of the package, so the default applies |
| `services` | `Record<string, string \| ServiceConfig>` | | Service name → module path, or `{ module, modules? }`: the module path and the shell modules the service gets from `ctx.import()`; see [Services](../guide/services.md#shell-modules-in-a-service) |
| `apps` | `WindowAppConfig[]` | | Bundled apps (system apps): the `AppConfig` fields except `framework`; `id` and `entry` are required, and `capabilities` may name shell modules |
