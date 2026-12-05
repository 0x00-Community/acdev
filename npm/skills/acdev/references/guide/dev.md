# acde dev

```sh
acde dev
```

This does three things:

1. Builds the project (into `.acde/`).
2. Starts acdev-win, which opens **one** window on your computer: the **host window**, standing in for the screen of a Dopame OS machine.
3. Watches the project's files, and on every change rebuilds and reloads the affected windows.

A running `acde dev` is a **dev session**: the [debugging commands](tools.md), [MCP](mcp.md), and `acde test` all work with one.

## What runs

| Command | What you get |
| --- | --- |
| `acde dev` (app project) | Just this app, filling the host window; closing the app ends the session |
| `acde dev` (desktop project) | This desktop |
| `acde dev --app ID` | Picks one app when the project has several |
| `acde dev ./a ./b` | Several projects together, in one desktop |
| `acde dev ./app --desktop ./my-desktop` | The app runs in the given desktop project |
| `acde dev ./app --desktop dopame` | The app runs in the `dopame` desktop, once it is [installed](../start/install.md#install-the-dopame-desktop) |

With several projects or `--desktop`, the desktop is chosen like this: the value of `--desktop`; otherwise the only desktop project among them; otherwise `dopame`. A `--desktop` value that looks like a path (contains `/`, or is `.` / `..`), or that names a project in the current directory, is treated as one more project.

The session is ready when `acde webs`, run from the project directory, lists the app's page. Declaring a capability grants it, so the app opens its window right away. The camera and the microphone wait for an answer, which `acde allow` or `acde deny` gives from another terminal: only a page that asks for one waits. See [Camera and microphone](tools.md#camera-and-microphone).

`--headless` doesn't open a window (a **headless session**), which suits scripts and CI. Pages still render and screenshots still work. On Linux without a GPU it draws on the CPU through the software Vulkan driver (lavapipe), slowly; see [Platform support](../reference/platforms.md).

On a machine without a display, such as a Linux server over ssh, use `--headless` and look at the session with `acde shot`, `acde screen` and `acde inspect` (see [Without a display](tools.md#without-a-display)). On Linux, `acde dev` without `--headless` (and `acde test --headed`) stops at once when neither `WAYLAND_DISPLAY` nor `DISPLAY` is set, and says so. If acdev-win exits with an error anyway, `acde dev` adds the same `--headless` hint after acdev-win's own messages.

A headless session can run beside one with a window, for example the window on your main checkout for you to use and a headless session on a git worktree for an agent to build, test and inspect. Sessions on different directories do not get in each other's way; a second session on the same directory needs `--force`. Both runtimes share the web storage, window places, folder grants and permission decisions kept in your user directories; start the agent's session with `--memory-storage` to keep its storage, places and grants in memory, and with its own `XDG_CONFIG_HOME` to keep its permission decisions apart too. The tools pick the session that runs the current directory, or take `--session <pid>`.

## Reloading

- Changes within 150 ms are merged into one build, and only the project that changed is rebuilt.
- Apps: the window is closed and reopened at its previous position and size (or the new `size`, if that changed in the config). Desktops: the desktop page reloads; services are not restarted.
- When a build changes only stylesheets and scripts (the HTML is the same apart from its `<style>`, `<link rel="stylesheet">` and `<script>` tags), `acde dev` asks the runtime to swap them into the open pages without reloading: styles are replaced in place, and changed function bodies of module scripts are replaced while the page keeps running. A change the runtime cannot swap (the page's HTML, a module's top-level code, a classic script, a function that is running) reloads the page as below. Scripts of backends and desktop services are never swapped.
- In a hand-written package (an `acde` field in `package.json`, built by your own scripts), the directories its manifest names, such as `dist/`, are watched even though `dist` and `build` are skipped elsewhere; a change to its other files (its sources) reloads nothing until your build writes new output.
- State survives a reload where possible: form values, scroll position, focus, and selection are restored. The page itself reloads: there is no hot module replacement, so component state (a React counter, Vue state, values in memory) starts over; see [Frameworks](frameworks.md#saving-in-acde-dev).
- An app's backend keeps running when the build left it unchanged (a change to pages, styles or page scripts only), so values it holds in memory stay; it is restarted when its own output changed, and when it is not running (after it crashed).
- To debug an app's backend, start with `acde dev --inspect-backend`: see [Debugging it](backend.md#debugging-it).
- Dev builds of a Vite project come with source maps, so errors in `acde console`, the terminal and DevTools point at your files (`src/App.tsx:7:47`); `acde build` makes none.
- A failed build keeps the last good build running (windows opened or reloaded after it get that build too) and says so in three places: the terminal prints the error; `acde console` gets a `BUILD` entry at level error for each app of that project (and the desktop, if it is the one shown) with the whole error, so `acde console --level errors`, `acde timeline`, the MCP `console` tool and test evidence see it; and the window shows a red banner at its top with the first lines of the error (`Build failed: <app> still runs its last good build`). The next good build adds an info `BUILD` entry (`built again after a failed build`) and removes the banner. The banner is drawn by acdev-win over the window, not in the page, so the page's DOM is not touched; `acde shot` of the window and `acde screen` include it, in headless sessions too. In a session with a desktop, an app's entry is in that app's console (`acde console --web <app>`), or in the desktop's when no window of the app is open.
- Changes in `node_modules`, `.acde`, `.git`, framework output directories such as `dist` / `build` / `.next`, `*.e2e.*` test files, and `__screenshots__` do not trigger a build.

## Build output

By default the build goes into the project's `.acde/`. Each build is written beside it first (`.acde.next/`) and replaces `.acde/` only when it succeeded, so a failed build leaves the last good one in place; a build that was killed midway can leave `.acde.next/` behind until the next build. `--out DIR` changes that: an absolute path is used as is, and a relative path is resolved against **the project being built**. Dev session builds reach acdev-win only through `ACDE_PATH`; they are **not** installed into the local package directory.

## Stopping

`acde dev` ends on Ctrl+C, when you close the window, or when acdev-win exits. Its exit code is the same as acdev-win's. A session with a window keeps running through mistakes: when acdev-win crashes it starts it again (up to three times within a minute; the fourth crash ends the session), and when the first build fails it prints the error and waits for the next change instead of exiting. With `--headless` (and in `acde test`) either one ends the session, so scripts and agents see it. To end one running in the background, run `acde stop` from the project directory (or `acde stop --session <pid>`): it asks acdev-win to quit, waits for `acde dev` to exit, and prints `acde: stopped acde dev <pid>`.

## Logs

The terminal shows builds and reloads, the pages' `console.*` output (lines such as `6975.356 I acde js: …`) and uncaught errors (`[<app>#<window>] page error: …`), backend output (`[<app>#backend] …`), what happens to an app (its backend started or stopped, its state restored after a reload, an `alert()`, a permission prompt waiting for an answer), and the runtime's warnings and errors (lines such as `14.383 W main …`). The runtime's own info log (startup timings, GPU and the like: `14.382 I main …`) is left out; `acde dev --verbose` shows it too.

To watch them from another terminal, or to read them from a script, use `acde console` / `acde network` from the [debugging tools](tools.md).

## DevTools

Press **F12** in the host window (fn+F12 on a Mac keyboard) to open the DevTools of Chrome or Edge on the page in that window: Elements, Console, Network, and Sources with breakpoints. The terminal says `acde: opened DevTools for <page> in <browser>`; F12 again brings that DevTools window to the front. `acde devtools [web]` does the same from another terminal (see [DevTools](tools.md#devtools)). The page never sees that F12; F12 with Ctrl, Shift, Alt or Cmd still reaches it.

DevTools open in a browser profile of acdev's own, not your everyday one. `acde dev --browser PATH` names another browser; without Chrome or Edge, or with `--browser none`, the terminal prints the address to paste into one instead.

## Runtime

`acde dev` runs the acdev-win given by `--acdev-win PATH`, otherwise the one in the platform package `@dopame/acdev-win-<platform>` next to acde. It asks the binary for its `--version` line first and stops with an error, before it builds anything, when the binary is missing, is of another version (from a package), speaks another protocol, does not run the app's contract level, or is built for another machine; the error says how to install or pass the right one. `acde --version` shows which one it finds, and `acde doctor` checks that it runs here; see [The runtime](../start/install.md#the-runtime) and [Check the setup](doctor.md).

When the runtime (`acdev-win`) exits before the session is ready (for example because it cannot use the GPU), `acde dev` prints its log line (and the reason the runtime gave, as `acde: acdev-win: <reason>`), then `acde: acdev-win exited (1) before it was ready; acde doctor checks the runtime, the GPU and this setup`, and exits with that code.
