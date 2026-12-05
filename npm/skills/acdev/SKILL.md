---
name: acdev
description: Build, run, debug, and test apps and desktops for Dopame OS with the acde CLI and its runtime, acdev-win (built on libacde). Use when a project has an acde.config.jsonc, imports an acde: module (acde:fs, acde:window, ...) or depends on @acde/api, and when the user mentions acde, libacde, or Dopame OS, or asks to create, run, inspect, screenshot, drive, or end-to-end test a Dopame app or desktop.
---

# acdev

A Dopame OS app is a web project: HTML, CSS, and JS in any framework, optionally with a Bun or Node.js backend. `acde` is the developer CLI (create, check, build, run, inspect, test). acdev-win (a binary that comes in the npm package `@dopame/acdev-win-<platform>`, installed with acde) is the runtime that draws the desktop and the apps (built on the libacde runtime library); `acde dev` starts it. The relation is wrangler to workerd.

This skill ships inside acde and describes the version it came with. When it and the CLI disagree, the CLI is right: `acde --help` prints every command, and `acde <command> --help` that command's options.

## Check the environment first

Run `acde doctor`, in the project directory when there is one. It checks what follows and more (where acdev-win and acdev-vm come from, their versions and contract levels, and the GPU acdev-win picks), prints one line per check (`ok`, `warn`, `error` or `skip`) with a `fix:` line under each problem, and exits with code 1 on an error. Run it again whenever `acde dev`, `acde test` or the MCP `start` does not come up, before guessing. `acde doctor --fix` then fixes what acde may (the skill, `.acde/` in `.gitignore`, the sessions directory) and asks before what downloads, installs or stops something; without a terminal it skips those unless given `--yes`, which you pass only when the user agreed. Approvals, GPU drivers and the project's code it leaves to you and the user. See [Check the setup](references/guide/doctor.md).

1. `acde` must be on PATH. If it is not, follow [Install](references/start/install.md).
2. `acde dev` and `acde test` need the runtime, acdev-win. It comes as the npm platform package `@dopame/acdev-win-<platform>` of acde's version, installed together with acde; `--acdev-win PATH` runs another one instead (any version that speaks acde's protocol, for example `target/release/acdev-win` of an acdev checkout). acde checks it before it starts it and stops with an error that names the command to install it when it is missing or does not fit; see [The runtime](references/start/install.md#the-runtime). Get it from nowhere else. Without it, `acde new`, `acde check`, and `acde build` still work, and `acde dev` says what is missing.
3. A project runs on Bun when its package manager is bun, and on Node.js with npm, pnpm, or yarn. `acde test` needs Bun.

## What is not like a browser

The runtime has its own renderer and is not Chromium. Standard APIs follow the spec, and what the runtime lacks is absent rather than faked. Before relying on anything beyond the DOM, `fetch`, and storage, read [Web compatibility](references/reference/web.md). The mistakes to avoid:

- **No modules from a CDN.** ES modules load only from the app's own files (`import('https://…')` fails): bundle every code dependency. Images, stylesheets and fonts can come from other hosts, as in a browser.
- **Missing APIs**: Service Workers, `crypto.subtle`, OffscreenCanvas, fullscreen. WebGL 1 and 2 work, with some parts missing (see [Web compatibility](references/reference/web.md#rendering-and-canvas)). Dedicated workers (`new Worker(url, { type })`) and pointer lock work. `confirm()` returns `false` and `prompt()` returns `null`; build dialogs in the page.
- **System access goes through `acde:` modules only** (`import { fs } from 'acde:fs'`), and only for capabilities the config requests. There is no global object. Importing a module that was not requested fails. See [Capabilities](references/guide/capabilities.md).
- **The backend has no TCP port.** A backend's `listen(port)` becomes a unix socket, and the page reaches it with a same-origin `fetch('/api/…')`. Do not `curl localhost`. See [Backend](references/guide/backend.md).
- **Developer tools.** F12 in an `acde dev` window or `acde devtools` opens the DevTools of Chrome or Edge on the page, over the Chrome DevTools Protocol. See [acde dev](references/guide/dev.md#devtools).
- **Platforms differ.** An app that requires a capability the platform lacks does not start there; one that lists it as optional finds that `import('acde:<name>')` rejects. See [Platform support](references/reference/platforms.md).

## The working loop

Create a project without prompts (`--yes` asks nothing; without it `acde new` waits for answers in a terminal):

```sh
acde new my-app --template html --label "My App" --yes
```

Run it. `acde dev` builds, starts acdev-win, and rebuilds and reloads on every change. It does not exit: start it in the background and keep it running while you work; `acde stop` ends it. Add `--headless` when no window is needed; pages still render and screenshots still work. It is ready when `acde webs`, run from the project directory, lists the app's page.

```sh
acde dev --headless
```

Look at what the app does, from another shell in the project directory:

```sh
acde inspect                      # the screen as text, every visible element with a ref
acde query 'form button'          # elements by CSS selector, hidden ones too, each with a ref
acde act w1.15 click              # act on a ref: click, type, key, drag, ...
acde shot my-app -o shot.png      # a PNG of the app's window; read it to see the page
acde console --level errors       # console.error and uncaught errors
acde network --failed             # requests that failed
acde eval my-app 'document.title' # run code in the page, print JSON
```

After a change, wait for the rebuild line in the `acde dev` output, then check `acde console --level errors` and look at the page (`acde inspect` or `acde shot`) before saying it works. A failed build keeps the window on the last good build, puts a red banner over it, and adds a `BUILD` error entry to `acde console --level errors`; the next good build clears both.

Write end-to-end tests in `*.e2e.ts` with the Playwright-like API from `acde/test`, and run them with `acde test`: each test gets its own isolated headless session. See [Testing](references/guide/testing.md).

Before handing over: `acde check` (config and entry), `acde build` (the package in `.acde/`), and `acde test` if the project has tests.

## Rules

- Edit `acde.config.jsonc`, never the generated `.acde/package.json`.
- Request a capability in the config before importing its module.
- Declaring a capability grants it. Only the camera and the microphone (the first time a page calls `getUserMedia()`) and idle detection (`idleDetection`, when the page calls `IdleDetector.requestPermission()`) ask the user; the call waits for the answer: run `acde permissions`, then `acde allow` or `acde deny`. Answering is the user's decision, and it is kept for the app: allow only what the user asked for or agreed to, and say what you allowed. See [Capabilities](references/guide/capabilities.md#camera-and-microphone).
- In `acde:fs` a root is an id, not a path. `"fs": true` gives the app its own folder, the root `private`: keep the app's working files there. See [Files and folders](references/guide/files.md).
- An app that lists `services` only runs in the desktop that provides them: `acde dev` in the app project alone does not start it, `acde dev --desktop <dir>` does. See [Services](references/guide/services.md).
- Keep `.acde/` out of git.
- In scripts and tests, select elements by role and name (the semantic tree), not by coordinates.
- An MCP server with the same tools is available as `acde mcp`; the CLI commands above need no setup, so prefer them unless the user has set MCP up. See [MCP](references/guide/mcp.md).

## References

Read the one that matches the task; each is self-contained.

Getting started:

- [Install](references/start/install.md): install, upgrade, uninstall, the runtime, and the Dopame desktop
- [First app](references/start/first-app.md): from `acde new` to a capability and a build
- [Project layout](references/start/project.md): files, config versus manifest, build output, the SDK

Guides:

- [Configuration](references/guide/config.md): `acde.config.jsonc` for apps and desktops
- [Frameworks](references/guide/frameworks.md): how React, Vue, Next.js, Nuxt, SvelteKit, Astro, and others are built
- [Assets and icons](references/guide/assets.md): `public/`, icons
- [Backend](references/guide/backend.md): `export default { fetch }` or any server that listens
- [Capabilities](references/guide/capabilities.md): requesting and importing `acde:` modules
- [Windows](references/guide/window.md): `acde:window`: title, menus, closing, shortcuts
- [Files and folders](references/guide/files.md): `acde:fs` and the file pickers
- [Opening apps](references/guide/open.md): `acde:open`, default apps, file handlers
- [Desktops](references/guide/desktop.md): writing a desktop instead of an app
- [Services](references/guide/services.md): desktop services and the capabilities they provide
- [acde dev](references/guide/dev.md): what runs, reloading, several projects, `--desktop`
- [Check the setup](references/guide/doctor.md): `acde doctor`, what it checks, what to do about each finding, and what `--fix` repairs
- [Debugging](references/guide/tools.md): `webs`, `eval`, `shot`, `screen`, `inspect`, `query`, `act`, `console`, `network`, `permissions`, `allow`, `deny`, `revoke`, and `devtools`
- [Coding agents](references/guide/agents.md): this skill, `acde skills`, where it is installed
- [MCP](references/guide/mcp.md): `acde mcp` and its tools
- [Testing](references/guide/testing.md): `acde test`, locators, assertions, screenshots, traces
- [Local install](references/guide/install.md): `acde install`, `acde uninstall`, where packages are looked up

Reference:

- [CLI](references/reference/cli.md): every command and option
- [acde.config.jsonc](references/reference/config.md): every config field
- [Manifest](references/reference/manifest.md): the `acde` field of a built package
- [acde: modules](references/reference/modules.md): signatures of every module
- [Service API](references/reference/service.md): `ServiceFactory` and its context
- [Testing API](references/reference/testing.md): fixtures, locators, assertions, settings
- [Web compatibility](references/reference/web.md): storage, network, what is unsupported
- [Environment variables](references/reference/env.md): acde, the runtime, app backends
- [Platform support](references/reference/platforms.md): what works on macOS, Windows, Linux, and Dopame OS

For partners:

- [agentrt as an executor](references/partners/agentrt-executor.md): for agentrt maintainers: how Dopame runs agents, the executor interface, and how agentrt can plug in again
