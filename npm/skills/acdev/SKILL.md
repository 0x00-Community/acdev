---
name: acdev
description: Build, run, debug, and test apps and desktops for Dopame OS with the acdev CLI and its runtime, acdev runtime (built on libacde). Use when a project has an acde.config.jsonc, imports an acde: module (acde:fs, acde:window, ...) or depends on @acde/api, and when the user mentions acdev, libacde, or Dopame OS, or asks to create, run, inspect, screenshot, drive, or end-to-end test a Dopame app or desktop.
---

# acdev

The 2.0 installer pairs the developer CLI `acdev` with the native runtime `acde`. Run `acdev --version`, `acdev runtime --version`, and `acdev help` to inspect the installation. Use `acdev runtime doctor` for host diagnostics. See [Install](references/start/install.md).

Create a static application with `acdev new my-app --template html --yes`, then run `acdev check my-app` and `acdev build my-app`. The desktop template uses `--template desktop`. Use `acdev run script.mjs` to execute a script. New projects use `acdev pm` by default, including when a different package manager launched the parent process.

acdev 2.x (2.1.1) has these commands: `new`, `check`, `build`, `sdk`, `pm`, `run`, `vm`, `runtime`, and `help`. Any other command, including `acdev dev`, `acdev test`, `acdev doctor`, `acdev install`, and the session tools (`inspect`, `shot`, `eval`, ...), prints "is not implemented in the native CLI". Some references below still describe those 1.x tools; each such page says so at the top. Check `acdev help` before following one.

## What is not like a browser

The runtime has its own renderer and is not Chromium. Standard APIs follow the spec, and what the runtime lacks is absent rather than faked. Before relying on anything beyond the DOM, `fetch`, and storage, read [Web compatibility](references/reference/web.md). The mistakes to avoid:

- **No modules from a CDN.** ES modules load only from the app's own files (`import('https://…')` fails): bundle every code dependency. Images, stylesheets and fonts can come from other hosts, as in a browser.
- **Missing APIs**: Service Workers, `crypto.subtle`, OffscreenCanvas, fullscreen. WebGL 1 and 2 work, with some parts missing (see [Web compatibility](references/reference/web.md#rendering-and-canvas)). Dedicated workers (`new Worker(url, { type })`) and pointer lock work. `confirm()` returns `false` and `prompt()` returns `null`; build dialogs in the page.
- **System access goes through `acde:` modules only** (`import { fs } from 'acde:fs'`), and only for capabilities the config requests. There is no global object. Importing a module that was not requested fails. See [Capabilities](references/guide/capabilities.md).
- An app backend exports a default `fetch` handler and runs in acde. The page calls it with a same-origin `fetch('/api/…')`. See [Backend](references/guide/backend.md).
- **Developer tools.** In 1.x, F12 in an `acdev dev` window or `acdev devtools` opened the DevTools of Chrome or Edge on the page, over the Chrome DevTools Protocol; 2.x has neither. See [acdev dev](references/guide/dev.md#devtools).
- **Platforms differ.** An app that requires a capability the platform lacks does not start there; one that lists it as optional finds that `import('acde:<name>')` rejects. See [Platform support](references/reference/platforms.md).

## The working loop

Create a project without prompts (`--yes` asks nothing; without it `acdev new` waits for answers in a terminal). `acdev new` runs `acdev pm lock` and `acdev pm install` for you. The templates are `html` (the default) and `desktop`; `--backend` adds a `server.ts` to an HTML app.

```sh
acdev new my-app --template html --label "My App" --yes
cd my-app
```

Check and build, then run the built package in acdev runtime. This is what the generated `dev` script does. It does not watch for changes: build and start it again after an edit.

```sh
acdev check
acdev build                        # the package in .acde/
acdev runtime app ./.acde          # a desktop project: acdev runtime desktop ./.acde
```

Add a dependency by writing it into `dependencies` (or `devDependencies`) in package.json, then run `acdev pm lock` and `acdev pm install`. There is no `add` command. Commit the generated `acde.lock`, and use `acdev pm install --frozen-lockfile` in CI. Use `acdev pm fetch` to prefill the shared cache, `acdev pm cache` to find it, and `acdev pm install --offline` to install from that cache. The runtime follows each importing package's dependency map, including when two packages require different versions of the same dependency.

An app backend (`server.ts`) exports a default `fetch` handler and runs in acde; it does not listen on a port. `acdev build` bundles it and rejects `bun:` and `node:` imports. Neither bun nor Node.js is needed to create, build, or run a project.

There is no `acdev test` in 2.x. To check logic without a window, write a script that throws when a check fails and run it with `acdev run`: the exit status is 1 after an uncaught error or rejection, 0 otherwise. `acdev run` loads plain JavaScript modules, so bundle TypeScript or package imports with esbuild first. See [Testing](references/guide/testing.md#tests-in-acdev-2x).

Run `acdev runtime doctor` when the runtime does not start.

Before handing over: `acdev check`, `acdev build`, and the project's own check scripts, if it has any.

## The 1.x working loop

acdev 1.x (the bun/Node.js CLI) had a development session with tools to drive it. The commands below do not exist in 2.x; use them only with a 1.x installation.

Create a project without prompts (`--yes` asks nothing; without it `acdev new` waits for answers in a terminal):

```sh
acdev new my-app --template html --label "My App" --yes
```

Run it. `acdev dev` builds, starts acdev runtime, and rebuilds and reloads on every change. It does not exit: start it in the background and keep it running while you work; `acdev stop` ends it. Add `--headless` when no window is needed; pages still render and screenshots still work. It is ready when `acdev webs`, run from the project directory, lists the app's page.

```sh
acdev dev --headless
```

Look at what the app does, from another shell in the project directory:

```sh
acdev inspect                      # the screen as text, every visible element with a ref
acdev query 'form button'          # elements by CSS selector, hidden ones too, each with a ref
acdev act w1.15 click              # act on a ref: click, type, key, drag, ...
acdev shot my-app -o shot.png      # a PNG of the app's window; read it to see the page
acdev console --level errors       # console.error and uncaught errors
acdev network --failed             # requests that failed
acdev eval my-app 'document.title' # run code in the page, print JSON
```

After a change, wait for the rebuild line in the `acdev dev` output, then check `acdev console --level errors` and look at the page (`acdev inspect` or `acdev shot`) before saying it works. A failed build keeps the window on the last good build, puts a red banner over it, and adds a `BUILD` error entry to `acdev console --level errors`; the next good build clears both.

Write end-to-end tests in `*.e2e.ts` with the Playwright-like API from `acdev/test`, and run them with `acdev test`: each test gets its own isolated headless session. See [Testing](references/guide/testing.md).

In 1.x, before handing over: `acdev check`, `acdev build`, and `acdev test` if the project had tests.

## Rules

- Edit `acde.config.jsonc`, never the generated `.acde/package.json`.
- Request a capability in the config before importing its module.
- Declaring a capability grants it. Only the camera and the microphone (the first time a page calls `getUserMedia()`) and idle detection (`idleDetection`, when the page calls `IdleDetector.requestPermission()`) ask the user; the call waits for the answer (in 1.x: `acdev permissions`, then `acdev allow` or `acdev deny`; 2.x has no such commands). Answering is the user's decision, and it is kept for the app: allow only what the user asked for or agreed to, and say what you allowed. See [Capabilities](references/guide/capabilities.md#camera-and-microphone).
- In `acde:fs` a root is an id, not a path. `"fs": true` gives the app its own folder, the root `private`: keep the app's working files there. See [Files and folders](references/guide/files.md).
- An app that lists `services` only runs in the desktop that provides them: run that desktop (`acdev runtime desktop <its built package>`), not the app alone. See [Services](references/guide/services.md).
- Keep `.acde/` out of git.
- In 1.x scripts and tests, select elements by role and name (the semantic tree), not by coordinates.
- 1.x also had an MCP server, `acdev mcp`; 2.x has none. See [MCP](references/guide/mcp.md).

## References

Read the one that matches the task; each is self-contained.

Getting started:

- [Install](references/start/install.md): install, upgrade, uninstall, the runtime, and the Dopame desktop
- [First app](references/start/first-app.md): from `acdev new` to a capability and a build
- [Project layout](references/start/project.md): files, config versus manifest, build output, the SDK

Guides:

- [Configuration](references/guide/config.md): `acde.config.jsonc` for apps and desktops
- [Frameworks](references/guide/frameworks.md): how React, Vue, Next.js, Nuxt, SvelteKit, Astro, and others are built
- [Assets and icons](references/guide/assets.md): `public/`, icons
- [Backend](references/guide/backend.md): `export default { fetch }`, run inside acde; what a backend can load, `acde:backend`, and what changed from 1.x
- [Capabilities](references/guide/capabilities.md): requesting and importing `acde:` modules
- [Windows](references/guide/window.md): `acde:window`: title, menus, closing, shortcuts
- [Files and folders](references/guide/files.md): `acde:fs` and the file pickers
- [Opening apps](references/guide/open.md): `acde:open`, default apps, file handlers
- [Desktops](references/guide/desktop.md): writing a desktop instead of an app
- [Services](references/guide/services.md): desktop services and the capabilities they provide
- [acdev dev](references/guide/dev.md): running a project in 2.x; the 1.x dev session, reloading, several projects, `--desktop`
- [Check the setup](references/guide/doctor.md): `acdev runtime doctor` in 2.x; 1.x `acdev doctor`, what it checks, what to do about each finding, and what `--fix` repairs
- [Debugging](references/guide/tools.md): 1.x only: `webs`, `eval`, `shot`, `screen`, `inspect`, `query`, `act`, `console`, `network`, `permissions`, `allow`, `deny`, `revoke`, and `devtools`
- [Coding agents](references/guide/agents.md): this skill, `acdev skills`, where it is installed
- [MCP](references/guide/mcp.md): 1.x only: `acdev mcp` and its tools
- [Testing](references/guide/testing.md): tests in 2.x with `acdev run`; 1.x `acdev test`, locators, assertions, screenshots, traces
- [Local install](references/guide/install.md): 1.x only: `acdev install`, `acdev uninstall`, where packages are looked up

Reference:

- [CLI](references/reference/cli.md): every command and option
- [acde.config.jsonc](references/reference/config.md): every config field
- [Manifest](references/reference/manifest.md): the `acde` field of a built package
- [acde: modules](references/reference/modules.md): signatures of every module
- [Service API](references/reference/service.md): `ServiceFactory` and its context
- [Testing API](references/reference/testing.md): 1.x only: fixtures, locators, assertions, settings
- [Web compatibility](references/reference/web.md): storage, network, what is unsupported
- [Environment variables](references/reference/env.md): acdev, the runtime, app backends
- [Platform support](references/reference/platforms.md): what works on macOS, Windows, Linux, and Dopame OS

For partners:

- [agentrt as an executor](references/partners/agentrt-executor.md): for agentrt maintainers: how Dopame runs agents, the executor interface, and how agentrt can plug in again
