# Manifest

The runtime only understands **packages**: a directory whose `package.json` has an `acde` field holding the manifest. `acdev build` generates it from your config; you can also write it by hand.

```json
{
  "name": "my-pkg",
  "acdev": {
    "apiLevel": 1,
    "desktops": [{ "id": "dopame", "name": "Dopame", "entry": "desktop/index.html", "services": ["assistant"] }],
    "apps": [{ "id": "term", "label": "Terminal", "icon": "utilities-terminal", "entry": "/app/term/index.html", "capabilities": { "terminal": true } }],
    "assets": { "/app/term/": ["apps/term/web"], "/desktop/dopame/": ["desktop"] },
    "services": [{ "name": "assistant", "module": "services/assistant.js" }]
  }
}
```

There is a single manifest validator: the runtime and `acdev check` / `acdev build` run the same code (`@acde/api/manifest`). `acdev check <dir>` checks a handwritten package.

## PackageManifest

| Field | Description |
| --- | --- |
| `apiLevel` | The contract level the package is built for, a positive integer; required. See [Contract level](#contract-level) |
| `desktops` | List of desktops |
| `apps` | List of apps. In a package that has a desktop they are system apps |
| `assets` | Same-origin URL prefix (`/…/`) → list of directories in the package |
| `services` | `{name, module}`: service name and module file. A name cannot be that of a system module or capability |

## Contract level

`apiLevel` says which version of the contract between packages and the runtime a package follows. The current level is 1 (`API_LEVEL` in `@acde/api`; `acdev --version` prints its own and the runtime's, and the runtime binary (`libexec/acde` of the install) prints its own with `--version`). The runtime loads only packages of its own level:

| Package | What the runtime and `acdev check` say |
| --- | --- |
| No `apiLevel` (built before contract levels) | `no acde.apiLevel: a package built before contract levels; rebuild it with the current acdev (level 1)` |
| Another level | `acde.apiLevel 2: needs level 2, runtime is level 1` |

A package the runtime refuses is not in the app list or the desktop list. Rebuild it with the current `acdev`.

## DesktopManifest

| Field | Description |
| --- | --- |
| `id` / `name` / `description` | |
| `entry` | The desktop page: the path of an HTML file in the package (`desktop/index.html`), not a URL |
| `lock` | Optional. The lock screen page, written like `entry` (`desktop/lock.html`). The session shows it while the screen is locked; it gets only `acde:lock` (`user()`, `unlock(password)`) |
| `icon` | Optional. The desktop's icon: an `.svg` or `.png` in the package, written like `entry` (`desktop/icon.svg`). acdev runtime on macOS shows it in the Dock, and on Linux as the window icon; without it the Dock shows acdev's own icon. A square image with its own margins looks like other macOS app icons (the Dock does not mask it) |
| `services` | The services it uses: a name, or `{name, modules}` where `modules` lists the shell modules the service may get from `ctx.import()` (see [Service API](service.md)) |
| `heapMb` | Defaults to 1024, minimum 32 |

## AppManifest

| Field | Description |
| --- | --- |
| `id` | `[\w-]+`, required. The runtime accepts this; a config only allows `[a-z0-9][a-z0-9-]*` (see [acde.config.jsonc](config.md#appconfig)), so the looser rule matters only for a handwritten package |
| `label` | Required |
| `icon` | A freedesktop icon name, or a URL under assets ending in `.svg` / `.png`; required. When the app runs alone in acdev runtime (`acdev runtime app`), an image icon is the Dock icon on macOS (a name is not: the host has no icon theme) |
| `entry` | A URL starting with `/`, required. HTML or a module; a trailing `/` means the page is rendered by the backend (requires `backend`) |
| `capabilities` | System capabilities; see below |
| `optional` | Names from `capabilities` the app can run without |
| `services` | Names of the desktop services the app uses |
| `heapMb` | Defaults to 256, minimum 32 |
| `size` | `[width, height]`, defaults to 800 × 600 |
| `multiple` | Defaults to `false` |
| `frame` | `true` (the system title bar, the default), `false` (none) or `"overlay"` (the window buttons over the page); `acde:window` `setFrame` changes it at run time |
| `window` | `{material?, preload?}`. `material`: the material a window opens with, a name (`glass`, `blur`, `none`) or `{name, role?, group?, spacing?, overrides?, region?}`; same as `setMaterial` (see [Window material](../guide/window.md#window-material)). `preload`: a `.js` / `.mjs` URL under assets, a module each document of the app's windows imports and finishes (top-level `await` included) before its own scripts run; desktop pages and iframes don't run it. A badly shaped value is an error |
| `lifecycle` | `{suspendable?, endsAnytime?}`, both false by default: whether the system may freeze the app when it suspends it, and whether it may end it without asking |
| `actions` | The app's declared operations, `{name, description, inputSchema, outputSchema?, annotations?, longRunning?, target?}` each; see `actions` in [Configuration](config.md) |
| `mimeTypes` | File types the app can open: `type/subtype` or `type/*` |
| `schemes` | URL schemes of the links the app can open: lowercase, without the colon, not `file` |
| `requests` | Request kinds the app accepts from other apps: lowercase words, not `open-file` or `open-link` |
| `backend` | `{entry, port?, lifetime?, env?}`: `entry` is a `.js` / `.mjs` URL under `/app/<id>/backend/`; `port` defaults to 3000 and is the port of the request URLs the backend sees (`http://localhost:<port>/…`); `lifetime` is `window` (default: each window has its own backend, restarted when the page reloads; following a same-origin link or assigning `location.href` keeps it), `app` (the app's windows share one backend that page reloads and navigations leave running; it stops with the last window; host sessions only, an acdes session keeps one per window) or `self` (shared as with `app`, but the app runs as long as its backend does, with or without windows, until the backend exits; the desktop shows it running; Electron apps get it); `env` is variables the backend reads from `info.env` of `acde:backend`, except names the launcher keeps (`ACDE_*`, `LD_*`, `DYLD_*`, `NODE_*`, `BUN_*`, `PORT`, `PATH`, `HOME`, `USER`, `XDG_RUNTIME_DIR`, `BASH_ENV`, `ENV`), which are refused; `${ACDE_APP_DATA}` in a value is the app's data folder. The backend runs inside acde, not on Bun or Node.js, so there is no `runtime` field: any other field is refused (`unknown backend field "runtime"`) |

## Capabilities

| Key | Value | Grants | Asks the user |
| --- | --- | --- | --- |
| `fs` | `true` \| `{roots?: string[], paths?: true}` | `acde:fs`: the private folder and picked folders; `roots` names shared places (`desktop`, `documents`, `downloads`, `music`, `pictures`, `videos`); `paths` (only for an app with a backend) adds `acde:fs.choose()`, the host's file chooser answering absolute paths | |
| `terminal` | `true` | `acde:terminal` | |
| `network` | `true` | `acde:network` | |
| `system` | `true` | [`acde:system`](modules.md#acdesystem) (Linux only) | |
| `bluetooth` | `true` | [`acde:bluetooth`](modules.md#acdebluetooth) (Linux only) | |
| `audio` | `true` | [`acde:audio`](modules.md#acdeaudio) (Linux only) | |
| `devices` | `true` | [`acde:devices`](modules.md#acdedevices) (Linux only) | |
| `power` | `true` | [`acde:power`](modules.md#acdepower) (Linux only) | |
| `input` | `true` | [`acde:input`](modules.md#acdeinput) (Linux only) | |
| `display` | `true` | [`acde:display`](modules.md#acdedisplay) (Linux only) | |
| `office` | `true` | `acde:office` | |
| `launch` | `true` | `start` in `acde:launch` | |
| `slots` | `true` | `embed` in `acde:launch`: native programs embedded in the app's window | |
| `open` | `true` \| `string[]` | Opening (these) apps with `acde:open` | |
| `openFiles` | `true` | `acde:openPath`, `acde:handlers`, and `open(request)` without a target app | |
| `camera` / `microphone` | `true` | `getUserMedia()` video / audio | Yes, on first use |
| `idleDetection` | `true` | `IdleDetector` (Linux only) | Yes, when the page calls `IdleDetector.requestPermission()` |
| `windows` `packages` `session` `desktops` `inspect` `desktop` `setDefault` `permissions` | `true` | The shell module of that name. System apps only: an error in any other package | |

Any other key is an error: desktop services go in `services`. System notifications (`new Notification()`) need no key; `acde:capabilities` reports them as `notifications`. System apps are never asked for approval.

Everything in `capabilities` and `services` is required unless `optional` lists it (`optional` takes names from `capabilities` only). An app with a required item that is missing here (unsupported on the platform, service not running) is left out of the app list and refuses to start: `Notes needs "network" (not available on macOS host windows); list it in "optional" to run without it` (404 `unsupported_app`; the place is `Windows host windows`, `Linux host windows` or `Linux sessions`), or `Notes needs "clock" (service not running)` (503 `service_not_running`). Declaring a capability grants it; only the camera, the microphone and idle detection ask the user (see [Capabilities](../guide/capabilities.md#camera-and-microphone)).

## URLs

- Pages have the origin `http://acde.local`.
- An app's files are served at `/app/<id>/` and also mounted at `/`; a desktop is at `/desktop/<id>/`.
