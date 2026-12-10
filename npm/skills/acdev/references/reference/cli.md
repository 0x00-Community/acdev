# CLI

```text
acde <command> [args]
```

On error, acde prints one line, `acde: <reason>`, and exits with code 1. A wrong argument (an action `act` does not know, a level `console` does not know, …) is answered with one line that names what is wrong and the `acde <command> --help` to read, such as `acde: console: --level loud: one of log, info, warn, error, debug, errors (acde console --help)`; a wrong option value always reads `acde: <command>: --<option> <value>: <what it takes> (acde <command> --help)`. The full usage is printed only by `acde --help`.

Exit codes are the same for every command:

| Exit code | Meaning |
| --- | --- |
| 0 | Done (also an empty list, such as `acde console` with no entries) |
| 1 | An error: a wrong argument, something that failed, or something that stops it (a package in use) |
| 2 | Nothing done, but not an error: nothing matched (`acde query`, `acde inspect --find`) or nothing to remove (`acde uninstall`) |
| 3 | Cancelled or not confirmed: Ctrl+C in a question of `acde new` or during `acde sdk update`, a declined `acde uninstall`, or no terminal to ask in and no `--yes` |

What a command found goes to stdout; "nothing found", errors and notes go to stderr with the `acde:` prefix.

`acde --version` (or `-v`, or `acde version`) prints the version of acde on the first line, then the SDK version and contract level it was built with, then one line for each binary, acdev-win and acdev-vm: the version line of the one it finds (`--acdev-win PATH` / `--acdev-vm PATH` after `--version`, else the platform package next to acde) and where it came from, or why it found none and how to install it. `acde --help` (or `-h`, or `acde help`) prints the usage of every command; `acde <command> --help` and `acde help <command>` print that command only. `acde` with no arguments prints only its version, the three commands that start a project, and a pointer to `acde --help`. An unknown command or argument prints one line that says what is wrong and which `--help` to read, and exits with code 1. Output is colored when it goes to a terminal; `NO_COLOR` (set and not empty) turns color off, and `FORCE_COLOR` (set and not `0` or `false`) turns it on. Only labels are colored: `acde:`, `error:`, `warning:`, the statuses of `acde doctor` and the headings of the help. An error is one line, `acde: <what went wrong>`; with `--debug` anywhere among the arguments (before a `--`) its stack trace follows.

## Setup

### acde doctor

```text
acde doctor [dir] [--json] [--online] [--fix [--yes]] [--acdev-win PATH] [--acdev-vm PATH]
```

Checks what `acde dev` and `acde test` need on this machine: acde on PATH, Bun and Node.js, acdev-win and acdev-vm (`--acdev-win PATH` / `--acdev-vm PATH`, else the platform packages next to acde: where each comes from, its version and contract level, of acde's version or protocol, built for this machine; acdev-vm is skipped when no package brings it), whether acdev-win runs the contract level this acde builds, the GPU the runtime picks (from one headless `acdev-win serve`) and on Linux the display, running `acde dev` sessions and the approvals they wait for, the project in `dir` (default: the current directory; `acde check`, this platform, its dependencies, `.acde/` in `.gitignore`), and the acdev skill for coding agents. See [Check the setup](../guide/doctor.md).

| Option | Description |
| --- | --- |
| `--json` | One JSON object instead of lines: `{"ok": …, "checks": [{"id", "title", "status", "summary", "fix", "repair"}]}`; with `--fix` also `"fixed"` |
| `--online` | Also ask the npm registry (`npm_config_registry`, else registry.npmjs.org) whether a newer acde is out |
| `--acdev-win`, `--acdev-vm` | Check these binaries instead of the ones in the platform packages next to acde |
| `--fix` | After the checks, fix what acde can: some fixes right away, the others after asking; then check again. See [Fix what it can](../guide/doctor.md#fix-what-it-can) |
| `--yes` | With `--fix`: do the fixes that ask first without asking |

It prints one line per check, `<status> <check>: <what it found>`, with `fix: …` on the next line for a problem, and a last line that counts errors and warnings. The status is `ok`, `warn`, `error` or `skip` (not checked: no project here, or an earlier check failed). It exits with code 1 when a check is an error, else 0. A `dir` that holds no acde project is an error.

With `--fix`, after the report it prints `fixing: <what>`, the output of what it runs, and `fixed: <what>` or `failed: <what>: <why>` for each fix, `skipped: <what>` for one that was not allowed, and then `acde doctor: after fixing:` and the checks again; the exit code follows the second run. When nothing can be fixed it says `acde doctor: nothing here it can fix; the fix lines say what to do`. `--yes` without `--fix` is an error.

## Projects

### acde new

```text
acde new [dir] [--template T] [--id ID] [--label NAME] [--backend] [--install|--no-install] [--git] [--pm PM] [--yes] [--sdk DIR]
```

Creates a project. In a terminal, it asks for whatever is missing; with `--yes`, or outside a terminal, it asks nothing (then `dir` is required, the template defaults to `html`, the dependencies are installed unless `--no-install` is given, and no repository is created unless `--git` is given).

| Option | Description |
| --- | --- |
| `--template` | `html` `desktop` `react` `vue` `svelte` `solid` `preact` `vanilla` `next` `nuxt` `sveltekit` `astro` |
| `--id` / `--label` | App id (default: from the directory name; a name with letters or digits outside ASCII needs `--id`) and display name (default: the directory name) |
| `--backend` | Add `server.ts`, a backend. For `html` and the Vite templates; `next`, `nuxt`, `sveltekit`, `astro` (which have their own server) and `desktop` (which has none) refuse it |
| `--install` / `--no-install` | Install the dependencies, the SDK included, with the package manager, or do not; without either, `acde new` asks in a terminal and installs them otherwise |
| `--git` | `git init` and make the first commit (if a git user name and email are configured) |
| `--pm` | `bun` `npm` `pnpm` `yarn`; decides whether the project runs on Bun or Node.js (default: `bun` when acde runs on Bun, else `npm`; in a terminal with both installed, it asks) |
| `--sdk DIR` | Copy that `@acde/api` into the project's `.acde-sdk/` instead of the one that comes with acde, such as a checkout of your own |

### acde check

```text
acde check [dir] [--platform windows|macos|linux]
```

Checks the config (id, entry, icon, service modules, framework) and the manifest rules of the SDK, or the manifest and entry files of a handwritten package, and the `acde:` imports against the manifest. It prints `error:`, `warning:` and `note:` lines on stderr and exits with code 1 only when there is an error. A `note:` marks an import that the check lets pass but cannot verify, the namespace of a [desktop service](../guide/services.md#call-it) that is not the service's own name: `note: src/main.js:1: app "notes": acde:timer resolves only if the service Notes lists ("clock") provides the "timer" namespace`.

It also checks the app's declared capabilities against what a platform has, once for each way of running an app there (`desktop` and `standalone`, on Linux also `session`). That platform is the one `acde check` runs on, or the one `--platform` names:

- A required capability that the platform lacks is an error: `error: windows (desktop): app "notes" requires network, which this mode lacks`, followed by a hint on making it optional.
- An optional capability that it lacks is a note, and no error: `note: windows (desktop): app "notes" runs without optional camera, which this mode lacks`.
- When no required capability is missing, the last line is `ok: linux (session, desktop, standalone): every required capability is there`.

### acde build

```text
acde build [dir] [--out DIR] [--bundler vite|bun] [--load-addons]
```

Builds into `DIR` (default `.acde`). A relative `--out` is resolved against the project being built. `--bundler` picks the bundler: `bun` (the default when acde runs on Bun, only there) or `vite` (the default on Node.js). `--load-addons` also loads each native addon of an Electron app once in the runtime, which catches a missing system library that reading its symbols cannot. `acde install`, `acde dev`, `acde test` and `acde mcp` take both too. The `acde:` imports are checked first, as in `acde check` (an error stops the build, a `note:` is printed), and the manifest of the output is checked again.

### acde install

```text
acde install [dir] [--out DIR] [--bundler vite|bun] [--load-addons]
```

Builds, then installs into `$XDG_DATA_HOME/acde/packages/<id>`; without `XDG_DATA_HOME`, `~/.local/share/acde/packages/<id>` (on Windows `%USERPROFILE%\.local\share\acde\packages\<id>`). Its last line says how to open what it installed: in a Dopame session (on Linux, `XDG_CURRENT_DESKTOP` has `acde`) from the app launcher, which picks the new package up by itself; elsewhere with `acde dev --desktop dopame`, which needs the Dopame desktop package installed; for a desktop package, `acde dev --desktop <id>`. See [Local install](../guide/install.md).

### acde uninstall

```text
acde uninstall [id|dir] [--yes] [--data | --keep-data] [--storage DIR]
```

Removes a package that `acde install` put into the packages directory, found by its id (its directory name there) or by the project directory it was installed from. For a handwritten package, installed as a link, it removes only the link; the project it points at stays. Before removing, it prints what it removes (`acde: removes <id>: <path> ...`) and, in a terminal, asks; `--yes` removes without asking, and outside a terminal nothing is removed without `--yes`. When an `acde dev` session runs the package's desktop or one of its apps, or runs a desktop while the package has apps, it removes nothing and names the session to stop first (`acde stop --session <pid>`). With no argument it lists the installed packages, one per line: the id and the path (for a link, `-> <project>`).

The data of the package's apps and desktops (`storage/app-<id>/`, `storage/desktop-<id>/` and `apps/<id>/` under `$XDG_DATA_HOME/acde`; the storage under `--storage DIR` instead, for apps that ran with `acde dev --storage DIR`) is removed with `--data` and kept with `--keep-data`; with neither, a terminal is asked and `--yes` keeps it, printing `acde: kept its data (…): <paths>`. Both together is a wrong argument (exit code 1).

| Exit code | Meaning |
| --- | --- |
| 0 | Removed, or listed |
| 1 | In use by an `acde dev` session, or a wrong argument |
| 2 | Not installed |
| 3 | Not confirmed (the question was declined, or no terminal and no `--yes`) |

### acde sdk

```text
acde sdk [update] [dir] [--sdk DIR]
```

Shows the project's `@acde/api` and the SDK version this acde pairs with (with `--sdk DIR`, that copy's version). `acde sdk update` copies this acde's SDK (or the one `--sdk DIR` names) into the project's `.acde-sdk/`, points the dependency at it (`file:./.acde-sdk`; also for projects that named an absolute path on one machine) and reinstalls with the project's package manager (from its lock file or `packageManager`). If the package manager is not on PATH it changes nothing. If the install fails or is interrupted (Ctrl+C), it puts `package.json`, the lock file, `.npmrc` and `.acde-sdk/` back as they were and says so, naming any file it could not put back; run the install again to bring `node_modules` back in line. `acde check` also warns when `node_modules` holds another SDK version than `package.json` names. `acde check` and `acde dev` warn when the two differ, for example after upgrading acde.

### acde dev

```text
acde dev [dir...] [--out DIR] [--app ID] [--desktop ID|DIR] [--headless] [--verbose] [--force] [--lock] [--inspect-backend[=PORT]]
         [--browser PATH|none] [--bundler vite|bun] [--load-addons] [--acdev-win PATH] [runtime settings]
```

Builds, starts acdev-win, and rebuilds and reloads on changes. `--acdev-win PATH` runs that acdev-win instead of the one in the platform package next to acde; either is checked before anything is built (see [The runtime](../start/install.md#the-runtime)). `--headless` opens no window; use it on a machine without a display. `--verbose` also prints the runtime's own info log; by default the terminal shows what the pages and backends print, what happens to each app, and the runtime's warnings and errors. On Linux without `WAYLAND_DISPLAY` or `DISPLAY`, `acde dev` without `--headless` stops with `acde: no display here (no WAYLAND_DISPLAY or DISPLAY): run acde dev --headless` and exits with code 1. Only one `acde dev` runs a project at a time, even when two start at the same moment: a second one exits with code 1 before it builds and names the running one (`acde: acde dev <pid> already runs <dir>; stop it first (acde stop --session <pid>), or pass --force to start another`); `--force` starts it anyway. The shared places an app declares in `fs.roots` (Documents, Downloads and the others) are not your own folders but `$XDG_DATA_HOME/acdev/places/<name>` (default `~/.local/share/acdev/places`), which stay between sessions; `acde dev` prints where they are when it starts, and deleting the folder starts empty. With `--memory-storage` the session gets empty ones instead, removed when it ends. `--inspect-backend` starts the apps' backends with their debugger on `127.0.0.1` (each on a free port; `--inspect-backend=PORT` on that port, only in a session of one app, else it exits with code 1 before starting) and prints where to attach (`acde: <app> backend: debugger at …`); see [Debugging it](../guide/backend.md#debugging-it). `--browser` is the browser F12 opens DevTools in, as in [`acde devtools`](#running-sessions). `--lock` opens the lock page of a desktop project (`lock` in its manifest) alone, with a stand-in `acde:lock`: `user()` is a fixed user without an avatar, `unlock('right-password')` unlocks, `wrong-password` fails with code `auth`, `busy-password` with `busy`, `throttled-password` with `throttled` and `retryAfter` 3, any other password with `auth`. Ctrl+C, SIGINT and SIGTERM end the session and its runtime, and remove its files; files left by a session that was killed are removed by the next `acde dev` or session command. See [acde dev](../guide/dev.md) and [Without a display](../guide/tools.md#without-a-display).

The runtime settings go to acdev-win as they are. acde checks each value first and stops with one line naming the argument (`acde: dev: --scale 9: a scale from 0.5 to 4 (acde dev --help)`, exit code 1) before it builds. Relative folders are taken from the current directory.

| Argument | Effect |
| --- | --- |
| `--package-dir DIR` | Another package directory the runtime loads after the builds, such as an installed desktop; repeat it for more |
| `--size WxH` | The screen size in CSS pixels, such as `1280x800` |
| `--scale N` | The scale factor when headless, 0.5 to 4 |
| `--storage DIR` | Where web storage (`localStorage`, IndexedDB, cookies) lives; default the user's data directory |
| `--memory-storage` | Web storage in memory only: every session starts empty, and the shared places are temporary folders removed when it ends; not with `--storage` |
| `--color-scheme light\|dark` | The color scheme pages see |
| `--frame-style mac\|windows` | The title bar style: `mac` (traffic lights) or `windows` (Windows buttons); default `windows` in the host window on Windows, else `mac` |
| `--null-audio` | No sound |
| `--fake-capture` | A fake camera and microphone (`Fake camera`, `Fake microphone`) in place of the system's devices, for `getUserMedia()` |
| `--hud` | The frame meter is on from the start |
| `--no-vsync` | Do not wait for the display's refresh (macOS) |
| `--host-dump DIR` | Write the composited frames to `DIR` |
| `--host-fault FAULT[:MS]` | Inject a compositor fault, such as a lost GPU device, for testing recovery |
| `--gpu-cache-dir DIR` | Where the GPU pipeline cache lives |
| `--no-code-cache` / `--code-cache-dir DIR` | Do not keep compiled JavaScript between runs / where it is kept |
| `--paint-verify`, `--canvas-max-commands N`, `--web-fps N` | Rendering diagnostics: check every painted frame, at most N canvas commands per frame, draw the pages at N frames a second |
| `--profile-dir DIR`, `--profile-seconds N` | Write V8 sampling profiles of the pages to `DIR`, each sampling N seconds |
| `--debug-dir DIR` | The directory the pages' `debug` service serves |
| `--js-dir DIR` | A debug acdev-win reads its built-in JavaScript from `DIR` |

acde reads no environment variable of its own; the ones it used to read are listed in [Environment variables](env.md#retired).

### acde push

```text
acde push [dir] --session vm [--vm-dir DIR]
acde push --reset --session vm
```

Puts a package's new build into the guest acde started without installing it. It builds the project in `dir` (default `.`) as `acde build` does, sends the files that changed since the last push (compared by size and time) to `/var/lib/acdev/overlay/<package>` in the guest, and the guest agent (`acdev-vm agent`) binds that folder over the installed package (a package the guest does not have yet goes to `/usr/local/share/acde/packages/<package>`), then reloads the package's apps and its desktop. Files pacman installed are never written. A manifest that changed (the `acde` part of `package.json`) is refused with exit code 2: install the package instead. A changed backend (`backend/`, `services/`, `apps/<id>/backend/`) is sent, but runs only after the session restarts; push says so. `push.json` in the overlay folder records the commit the files came from, whether the checkout had uncommitted changes, and when. `--reset` takes every pushed package away so the installed ones show again; `acde vm provision` does that by itself before it installs packages. Needs a guest provisioned with `acdev-guest-tools` (it carries acdev-agent).

## Running sessions

These work with a running `acde dev` session, and all of them accept `--session <pid>`, or `--session vm` for the session on the screen of the [`acde vm`](#acde-vm) guest (`--vm-dir DIR` names that guest's folder when it is not the default one): the login page until someone logs in (its web is `greeter`), then that user's session, with its lock page (`lock`) when it is locked. A `<web>` is one page: a web name from `acde webs`, an app id, or `desktop`; a `<ref>` is an element id from `acde inspect` or `acde query`, such as `w1.12`, a window, such as `w1`, or a menu on a window's title bar, such as `w1.m1`, or an item of it, `w1.m1.2`. See [Debugging](../guide/tools.md).

| Command | Description |
| --- | --- |
| `acde webs` | Lists pages |
| `acde eval <web> <code\|->` | Runs code in a page and prints JSON |
| `acde shot <web> [-o, --output FILE] [--ref REF \| --rect X,Y,W,H]` | Window screenshot, default `./<web>.png`; `--ref` keeps only that element of the window, `--rect` only that area (logical pixels from the window's top left) |
| `acde screen [-o, --output FILE] [--ref REF \| --rect X,Y,W,H]` | Full-screen screenshot, default `./screen.png`; `--ref` keeps only that element or window, `--rect` only that area (the screen's logical pixels); works with `--session vm` too |
| `acde appearance [--dark \| --light] [--glass-level N] [--reduced-transparency on\|off]` | Prints the appearance, or sets it: in a guest session (`--session vm`) the system setting (desktop, apps and lock page follow; the login page follows the time of day), in a host session only this session |
| `acde open <app\|path\|url> [path\|url]` | Opens an app, or a file, folder or http(s) link with its default app or the app named first, as `acde:open` does; in a guest session paths are the guest's and absolute |
| `acde pointer <x> <y>` | Moves the pointer to screen coordinates, as a real move |
| `acde inspect [--window W] [--find TEXT] [--all] [--offscreen]` | The screen as text |
| `acde query <selector> [--window W] [--ref REF] [--limit N]` | The elements a CSS selector matches, each with a ref |
| `acde act <ref> <action> [arg]` | Performs an action on a ref; on a window ref also `move X,Y`, `resize WxH`, `raise` |
| `acde input <web> <events\|->` | Sends a JSON array of raw mouse and keyboard events to a page, in its CSS pixels: `move` / `down` / `up` (`x`, `y`, `button`, `pen`: `pressure`, `tiltX`, `tiltY`, `twist`, `tangentialPressure`, `eraser` for a tablet pen), `wheel` (`x`, `y`, `dx`, `dy`), `keydown` / `keyup` (`key`; a single character types that character, so `"A"`, `"!"` and `" "` need no Shift), `text` (`text`, delivered in order with the keys around it, like a committed input method), `wait` (`ms`, up to 10000). Moves are a frame apart, so moves with the button down draw a path; `keydown`, `wait`, `keyup` holds a key. `down`, `up` and `wheel` move the pointer to their `x` and `y`. A `move` right after a `down` waits 150 ms first and an `up` right after a `move` waits a frame, unless a `wait` is already there. While a scripted button is down the real mouse is ignored; see [input](../guide/tools.md#input) |
| `acde console [--web W] [--level L] [--since S] [--follow]` | Page logs and errors; `--since reload`, `--since N`, or in a guest session without `--web` the printed cursor `key=seq,...` (every page process is merged in time order) |
| `acde network [--web W] [--failed] [--since S] [--follow]` | Page requests; `--since reload` or `--since N` (or the cursor, as for console). With nothing to show, `console` and `network` print `acde: no console entries` / `acde: no requests` on stderr and exit 0 |
| `acde choose <folder\|open\|save> [path...] [--cancel]` | Answers the next folder, file or save picker the page opens: one folder, one or more files, or the file to write; `--cancel` answers it as cancelled. Prints `the next folder picker answers <path>`. A headless session shows no picker, so answer it before the action that opens it |
| `acde choose button <index> [--checked]` / `acde choose button --cancel` | Answers the next message box the runtime shows for an app's backend (an Electron app's `dialog.showMessageBox` / `showMessageBoxSync`): the button at that index (0 is the first), with its checkbox checked or not; `--cancel` answers its cancel button. Prints `the next message box answers button <index>` |
| `acde drop <web> <file...> [--at X,Y]` | Drops files onto a page as a drag from the system would (`dragenter`, `dragover`, `drop` with the files), at `X,Y` in its CSS pixels or in the middle. Prints `dropped N files onto <web>` |
| `acde permissions` | The camera and microphone prompts that wait and the decisions made |
| `acde allow [<prompt id> \| <app> <capability>] [--all]` | Allows a waiting camera or microphone prompt |
| `acde deny [<prompt id> \| <app> <capability>] [--all]` | Denies a waiting camera or microphone prompt |
| `acde revoke <app> <capability>` | Takes back a decision |
| `acde action <app> <action> [args\|-]` | Calls an action the app declares, as an agent does: pending and progress lines on stderr, the answer as JSON on stdout, exit code 1 on an error; Ctrl-C cancels it. In a session on this machine the answer has `approved: false`; in the guest (`--session vm`, developer mode only) the system agent decides; see [action](../guide/tools.md#action) |
| `acde call <manager\|desktop> <method> [params\|-]` | Calls the session manager or the Dopame backend of a session in the guest and prints the result as JSON; see [call](../guide/tools.md#call) |
| `acde approvals [show <id>]` | Lists the system confirms that wait in a session in the guest, or puts one on the screen; see [System confirms](../guide/tools.md#system-confirms) |
| `acde hit <x> <y> [--json]` | What lies under a screen point: the window, its part, and on a page the element a click reaches; see [Hit and render](../guide/tools.md#hit-and-render) |
| `acde render [--web W] [--window W] [--json]` | The path each page draws on, and how each glass or frost layer is drawn; see [Hit and render](../guide/tools.md#hit-and-render) |
| `acde explain <audit id> [--json]` | Why the system agent decided that audit record as it did (only in a guest started by acde); see [Explain](../guide/tools.md#explain) |
| `acde timeline [--since T] [--until T] [--source S] [--kind K] [--window W] [--json]` | The guest journal, the pages' console and network, and acde's own steps in one time order; see [Timeline](../guide/tools.md#timeline) |
| `acde wait <condition> [args] [--timeout MS] [--quiet MS] [--web W] [--app ID] [--window W] [--ref R] [--selector S] [--focused] [--gone]` | Waits until a condition holds and prints the value it ended on as JSON; see [Waiting](../guide/tools.md#waiting) |
| `acde evidence [label] [--since T] [--output DIR] [--stuck NAMES]` | Keeps what the session shows now (screen, webs, element tree, console, network, the guest journal, the stacks of pages that do not answer) in a new folder; see [Evidence](../guide/tools.md#evidence) |
| `acde stop` | Ends the session and its acdev-win; see [Stopping](../guide/dev.md#stopping) |
| `acde devtools [web] [--browser PATH\|none]` | Opens the DevTools of Chrome or Edge on a page of the session (a web name, an app id, `desktop`, a window title, or `services` or a service name for the services; default: the focused page) and prints the DevTools address. It looks for Edge, then Chrome on Windows; the Chrome app, then the Edge app on macOS; `google-chrome`, `chrome`, `chromium`, `microsoft-edge` on `PATH` on Linux. The browser runs with a profile of its own in acdev's cache directory (`acde/devtools/` under `%LOCALAPPDATA%`, `~/Library/Caches` or `~/.cache`), never your everyday one; it opens no window of its own and no sync prompt, only the DevTools window, and stays running for the next `acde devtools`. `--browser PATH` names another browser; `--browser none` opens nothing (for F12, give `acde dev` the same argument). Without a browser, or when it cannot be started or reached, it prints the address and why, to paste into the address bar of Chrome or Edge, and exits 0. Asked again for a page whose DevTools are open, it brings them to the front. F12 in a window of `acde dev` (fn+F12 on a Mac keyboard) does the same for the page in that window, and the page never sees that F12; F12 with a modifier still reaches the page |
| `acde mcp [--session PID\|vm [--vm-dir DIR]] [--acdev-win PATH] [runtime settings]` | MCP server over stdio; its `start` tool runs `acde dev` with `--acdev-win PATH` and the [runtime settings](#acde-dev) when given, and its `doctor` tools check that acdev-win; see [MCP](../guide/mcp.md) |

| Option | Description |
| --- | --- |
| `--window` | `inspect`, `query`: this window (`w1`) instead of the focused one |
| `--ref` | `query`: search only under this element (`w1.12`) |
| `--limit` | `query`: list at most this many elements (1 to 3000, default 600) |
| `--all` | `inspect`: every window that is not marked `[minimized]`, and elements hidden by `opacity: 0` or `visibility`. `allow`, `deny`: every waiting prompt |
| `--cancel` | `choose`: answer the picker as cancelled |
| `--at` | `drop`: where to drop, `X,Y` in the page's CSS pixels |

`acde query` prints `N in <window>:` and one line per element (exit code 0), or `acde: nothing in <window> matches "<selector>"` on stderr (exit code 2). `acde inspect --find TEXT` exits with code 2 when no element's name or value contains TEXT. Exit code 2 always means the command worked and found nothing; 1 means an error, such as a window or element that does not exist. `acde act` prints what it did and what changed (`acde act w1 move 100,80` and `acde act w1 resize 800x600` print the window's new rectangle, in screen logical pixels; `acde act w1 raise` brings it to the front; only a normal window moves or resizes, see [inspect and act](../guide/tools.md#inspect-and-act)); when the action was not done it prints the reason on stderr (`acde: act <ref>: <reason>`) and exits with code 1. A ref that no longer exists says `there is no such element (any more); acde inspect --find TEXT gives the current refs`.

`acde permissions` prints two blocks and exits with code 0:

```text
pending:
  2  recorder  microphone  (request)
decisions:
  recorder  camera  granted
```

A pending line is `<prompt id>  <app>  <capability>  (<reason>)`; the reason is always `request` (the running app asked: its `getUserMedia()` or `request()` waits for the answer); a decision line is `<app>  <capability>  <granted|denied>`. An empty block is `pending: none` or `decisions: none`.

`acde allow` and `acde deny` answer prompts that wait now. Without arguments they answer the only waiting prompt; when several wait they answer none, list them, and exit with code 1. `<prompt id>` names one prompt, `<app> <capability>` the prompt of that app for that capability, and `--all` every waiting prompt. Each answered prompt prints `allowed <app> <capability> (prompt <id>)` or `denied <app> <capability> (prompt <id>)`. When nothing waits, or nothing matches, they print one line that says so (`acde: no approval prompt is waiting`, `acde: no approval prompt 5 is waiting (waiting: 2)`) and exit with code 1.

`acde revoke <app> <capability>` prints `revoked <app> <capability>`; when there is no such decision it says so and exits with code 1.

`acde call` works only with `--session vm` (a session in the guest started by `acde vm`, or a machine with the dev packages): it sends one call through the session manager's dev connection and prints the result as JSON, exit code 0. `params` is JSON; `-` reads it from stdin. An error prints as it came, with its code: `acde: call desktop secrets.get: <error> (code <code>)`, exit code 1. A session on this machine has no session manager and no Dopame backend, so `call` refuses there: `acde: call: only in a session in the guest (--session vm): …`.

`acde approvals` (only with `--session vm`) prints one line per system confirm that waits, `<id>  <op>  (from an agent|from the person)`, or `no system confirm waits`, exit code 0. `acde approvals show <id>` prints `the system confirm page shows <id>: …`, or `<id> shows once the confirm on the screen now is answered` when another one is showing; an id that does not wait is an error (exit code 1). It never answers: allow, deny and the password are `act` steps on the confirm window.

While a camera or microphone prompt waits, `acde webs` prints one line per prompt after the table (the app's window is open; its `getUserMedia()` waits): `<app> waits for approval of <capability>: acde allow (or acde deny)`. See [Camera and microphone](../guide/tools.md#camera-and-microphone).

## Coding agents

```text
acde skills [install|remove|path] [--agent ID,...] [--dir DIR] [--copy]
```

| Command | Description |
| --- | --- |
| `acde skills` | Where the acdev skill is installed, and whether each place is current |
| `acde skills install` | Links the skill into `~/.agents/skills` and the skills directory of every agent found |
| `acde skills remove` | Removes it from those places, and the directories `install` created that are now empty |
| `acde skills path` | Prints the skill's directory inside the acde install |

| Option | Description |
| --- | --- |
| `--agent` | These agents (comma-separated ids such as `claude-code`, `codex`, `cursor`) instead of the ones found |
| `--dir` | This skills directory instead; the skill goes into `DIR/acde` |
| `--copy` | Copy instead of link (`install` only) |

See [Coding agents](../guide/agents.md).

## Emulator

### acde vm

`acde vm start` and `acde vm provision` need acdev-vm, the VM emulation binary: `--acdev-vm PATH`, else the platform package next to acde; acde checks its `--version` line before anything else, and the other subcommands check it only when `--acdev-vm` is given. The guest gets the acdev-vm guest build (a static musl program for the guest's architecture) of exactly the host acdev-vm's version: `--guest PATH`, else the `@dopame/acdev-vm-guest` package (the `@dopame/acdev-vm` package brings it). acde reads the guest build's version line from the file, and a build of another version, architecture or protocol is refused before QEMU starts (`start`) or before anything goes into the guest (`provision`). A Dopame OS guest under QEMU: KVM on Linux, WHPX on Windows (enable the Windows Hypervisor Platform feature first), HVF on macOS; without them it emulates (TCG). On Windows `--share` and `--viewer` are not available; on macOS QEMU's own window is Cocoa (without 3D), and on Apple silicon (any arm64 host) the guest is aarch64 (`--arch x86_64|aarch64` on `start` and `fetch` picks one; `fetch` then takes that image; the VM folder keeps the arch of its last start, so later commands and a bare `start` stay with it, and `acde vm status` has an `arch:` line saying where it came from). `acde vm fetch [--arch x86_64|aarch64] [--dist URL]` gets the newest disk image (from `--dist`, default the Dopame OS release folder): the published image, or, when the published ISO is newer, the ISO installed into an image in a VM of its own (once per ISO, minutes, with progress lines; `--from-iso` / `--qcow2` force one way; there is no aarch64 ISO yet, so on Apple silicon it says so: start with `--image FILE` instead); `acde vm start [--headless | --vnc | --viewer | --sdl | --gtk] [--outputs N] [--vga virtio|std] [--resolution WxH] [--audio host|none|wav] [--share DIR] [--image FILE] [--fresh] [--wait SECONDS] [--3d auto|venus|virgl|off] [--cpus N] [--memory SIZE] [--transport vsock|unix|tcp]` boots it (4 CPUs and `8G` by default) in the background under an overlay disk (the image is not changed), opens the keeper (`acdev-vm keep`: it logs QEMU's events to `logs/keeper.log` and, under WHPX, starts QEMU again when the guest reboots) and waits until the guest is ready. QEMU is detached and outlives acde; the keeper, the viewer and `acde vm dev` are its peers: closing or killing one leaves the guest and the others running, and each ends by itself when the VM ends. `acde vm keep` opens the keeper again, `acde vm keep --close` closes it (refused under WHPX while the guest runs, since a reboot there needs it); `acde vm view --close` closes the viewer. `acde vm status` says `running`, `restarting` (under WHPX, while the keeper starts QEMU again after a reboot; other commands say so too and `acde vm wait` waits it out) or `not running`, and has a `keeper:` line and, for a `--viewer` guest, a `viewer:` line. While it waits it prints a line every 15 s (what it waits for, for how long, why the last try failed, where the serial log is); if QEMU ends meanwhile it stops at once and names `qemu.log`; after the `--wait` seconds the guest keeps running and the message says what to look at next (`serial.log`, `qemu.log`, `acde vm status`, `acde vm wait`). Ctrl-C stops only the waiting: QEMU keeps running and `acde vm wait` waits on. Sockets a previous run left behind that Windows will not let it delete do not stop a new start (it takes a fresh socket directory). `--3d` picks how the guest gets 3D. `auto` (the default): in a window the guest has 3D, venus where the host has it (see below) and otherwise virgl (OpenGL): the virtio GPU with GL (`virtio-vga-gl`) in an OpenGL window (on Windows QEMU's GTK window with OpenGL, `gtk,gl=on`, one display only); `--headless` is without 3D, since QEMU cannot read a 3D screen back for `vm screenshot`. `--3d venus` insists on Vulkan in the guest (venus, which acdes needs to render on the GPU); it needs QEMU 9.2 or newer, host kernel 6.13 or newer and a virglrenderer built with venus whose render server is installed, Linux hosts only; `auto` turns it on when all of these are there. `--3d virgl` forces virgl, `--3d off` turns 3D off. With `venus` or `virgl`, `--headless` renders off screen (`egl-headless`), and when the host or the display cannot have the asked way, start stops with the reason instead of falling back. `start` prints a line `3D: …` with the way it took and why (in `auto`, why it is not venus when it is virgl), and `acde vm status` shows the same line. In `auto` acde turns 3D off by itself, with a note, where it is not wired up or cannot work: on macOS hosts (not wired up yet), on Windows with `--outputs` above 1 or a QEMU without GTK, with `--vnc`, `--viewer` or `--headless --outputs` above 1, with `--vga std`, when QEMU has no GL GPU or the host no GPU render node (`/dev/dri/renderD*`), or when QEMU fails to start GL (then it starts again without it). `acde vm stop` powers it off; `acde vm status`, `acde vm wait [SECONDS]`. `acde vm screenshot FILE.png [--output K]` takes the guest screen, also without a window; with 3D (a window, or `--headless` with `--3d virgl` or `venus`) QEMU cannot read the screen back, so it says to use `acde screen --session vm -o FILE.png` (the session on the screen), `--3d off`, or `--headless` in `auto`. `--outputs N` (1 to 16) gives the guest N displays: QEMU's window shows one tab each; with `--headless` QEMU gets its D-Bus display instead of none and `acdevtool view` switches the other displays on (without that they stay disconnected); `screenshot --output K` takes display K (from 0); `--vnc` and `--viewer` show only the first, so they refuse `--outputs` above 1. `acde vm start` also installs acdevd, the device daemon (`acdev-vm devd` of the guest build), in the guest; when the guest's acdevd answers with another version than the host acdev-vm's, start stops and says to run `acde vm provision`. It reaches acdevd over vsock on Linux, elsewhere over a QEMU port forward on 127.0.0.1 (`start --transport vsock|unix|tcp` forces one; `unix` is a forwarded Unix socket in the VM folder, and needs a QEMU with `hostfwd=unix` support (merged upstream in October 2025; the first release with it is probably 10.2, not verified), libslirp 4.7.0 or newer, no Windows host, and no `-` in the socket path unless QEMU also has the June 2026 fix that splits the rule at the last dash; QEMU 8.2.2 says `Bad protocol name`), with a fresh key each start: `acde vm run -- COMMAND` runs a command as root in the guest, streams its output and exits with its exit code (`--detach`: in the background, output in `/var/log/acdevd/<pid>.log`; `acde vm kill PID [--force]` stops it); `acde vm shell [-- COMMAND]` opens an interactive terminal on a pty that follows the window size and exits with the shell's exit code (no command: root's login shell); `acde vm logs [SOURCE] [--follow] [--grep REGEX] [--lines N]` shows the guest journal, or a systemd unit's, a guest file, or the log of a `--detach` program by its process group id, the last 50 lines first, following with `--follow`, keeping only the lines that match `--grep` (ignoring case); `acde vm dev [DIR] [--bin A,B] [--run COMMAND] [--profile NAME]` builds the Cargo project in DIR (default `.`) with `cargo build --profile NAME` (default: `guest` when the project defines that profile, else `release`), pushes its binaries to `/opt/acdev/bin`, runs `--run` (default: the first binary) in the background with that directory on `PATH` and shows its output, then on every source change builds again, and if that works stops the program, pushes and starts it again; Ctrl+C stops it (it has no `--close`: it is not resident); it ends by itself when the VM ends and, after a WHPX restart, waits for acdevd and runs the program again; `acde vm push LOCAL [REMOTE]` copies a file or a directory in, executable files as 755 and the rest 644 (on Windows, whose files have no execute bit, ELF programs and `#!` scripts count as executable) (default `/opt/acdev/<name>`; a file goes into `REMOTE/<name>` when REMOTE ends with `/` or is a guest directory, as with `cp`); `acde vm pull REMOTE [LOCAL]` copies a guest file or directory out with its rwx permission bits (no setuid, setgid or sticky bit) (default `./<name>`; into `LOCAL/<name>` when LOCAL is a directory); `acde vm start --viewer` shows the guest in acdev's own window (QEMU's D-Bus display, Linux for now) instead of QEMU's, and `acde vm view` opens that window again after it was closed; `acde vm mount` mounts the `--share` directory at `/mnt/acdev`; `acde vm console` makes the guest kernel log to the serial port from the next boot. `start`'s window on Linux is QEMU's SDL window by default (`--sdl`): the guest starts at 1280x800 and follows the window when you resize it; a QEMU built without SDL falls back to GTK. `--gtk` picks QEMU's GTK window, which hands its first, small size to the guest, so the guest starts small until you enlarge the window; with `--outputs` above 1 the window is GTK, one tab each. `--vga virtio` (the default) is the virtio GPU: it resizes with the window, has more displays and 3D; `--vga std` is the standard VGA (bochs-drm in the guest; one display of a fixed size), for sleep and wake, which the virtio GPU does not survive. `--resolution WxH` is the display size the guest starts with (default 1280x800). `--audio host` (the default) connects the guest sound card to the host's speakers and microphone (DirectSound on Windows, Core Audio on macOS, PipeWire on Linux or PulseAudio when QEMU has no PipeWire driver; with neither it stays silent and `start` says so), which speech input in the guest needs (on Windows allow desktop apps the microphone in the privacy settings first); `--audio none` plays it nowhere and records silence, `--audio wav` plays into `audio.wav` in the logs directory. `--fresh` also drops the UEFI variables; run `provision` again after it. `acde vm usb add IMAGE [--size SIZE]` plugs a disk image in as a USB stick (a new image is made, `--size` like `256M` or `2G`, default `256M`, and formatted FAT, which needs `mkfs.vfat` or `mkfs.exfat`); `acde vm usb remove [IMAGE|ID]` pulls one out (default: the last one plugged in); `acde vm usb list` shows them. `acde vm wake` wakes a guest that went to sleep (S3). `acde vm login [USER]` logs USER (default `tester`, password `--password`, default `dopame-dev`) in at the guest's login page, with no keys typed (acdes `greeter login`, guests acde started only); `acde test --vm` does it first by itself. `acde vm smoke` checks in a few minutes that the login page answers, `tester` logs in (a first try turned down and a second that goes in passes, as the known first login after a guest restart; already logged in skips both), the desktop page has loaded and every page answers within 5 s; one line per step, and the first failing step keeps evidence in `.acde/evidence` and exits 1. `acde vm provision` sets the guest up for testing and can be run again: the test user (`--user NAME`, default `tester`; its password is `--password PASSWORD`, default `dopame-dev`; `vm login` and `vm smoke` take the same `--password`), greetd on the acdes login screen, acdes (its compositor included) laid out by the acdes PKGBUILD (`--acdes DIR`, the acdes checkout, with `--acdes-bin FILE`, its guest build, or `--acdes-bins DIR`, every program of that build (what the acdes PKGBUILD installs from `target/release`), `--system-agent-bin FILE` when the acdes PKGBUILD also installs `system-agent`; and `--manager-node FILE`, the `libacde_manager_node.so` build, when it installs the manager's Node-API module as `/usr/lib/acdes/manager.node`; and `--proxy-bin FILE`, the `acde-proxy` build, when it installs the system proxy as `/usr/lib/acdes/proxy`), `--libacde DIR` (the libacde checkout, for its LICENSE) and `--harness FILE` (the dopame-harness build); `--pkgs DIR` installs every `*.pkg.tar.zst` in DIR (for example acdes and dopame from the artifact site) with `pacman -U` after syncing the package database, removing the old `acdebin-system` and `acde-dopame` first; the Dopame desktop goes in this way, as its own package. In this development guest it first installs from the repositories what the packages depend on and is missing (`pacman -T`), leaving out the acdes provision lays out without pacman and the packages of the batch, then installs the batch with `pacman -U --nodeps --nodeps --overwrite '*'`, so an acdes not known to pacman is no missing dependency and files an earlier layout left are replaced. `--dopame DIR` is removed (it laid out only part of the dopame package): given, provision stops with exit code 1 and says to use `--pkgs DIR` with the dopame `.pkg.tar.zst`. It installs `acdev-guest-tools`, the package acde puts only into its own guests (acdev-vm, which runs as acdevd and as the guest agent, the simulated hardware), replacing an older one and the loose files guests provisioned before it had. It also gives the test user passwordless sudo for exactly the five commands the dopame guest checks use to swap the environment of its session agent unit (`/etc/sudoers.d/acdev-dev`, checked with `visudo`; development guests only). Either way, once acdes is in, provision enables and starts its `acdes-system-agent` (the system agent) and `acdes-proxy` (the system proxy) services, which the acdes package leaves off. A step that failed but did not stop provision (a package that would not install, btvirt that did not build, a unit that did not start) prints a warning, and provision then exits 4 listing them. By default it restarts greetd and starts a simulated Wi-Fi (two access points over mac80211_hwsim), simulated Bluetooth controllers (btvirt) and a simulated battery (100%, charging); `--no-restart`, `--no-wifi`, `--no-bluetooth` and `--no-battery` leave each out, and `--btvirt FILE` gives a btvirt build for the guest (without it, provision builds one in the guest). `--wifi`, `--bluetooth` and `--battery` are accepted and change nothing, since all three are on by default. The guest's driver pruning removes `mac80211_hwsim` (and can remove `bochs`) with their module packages; provision tries to install them back with `pacman -S` (only a warning when no repository has them), and `--kernel-pkgs DIR` installs them from a host directory instead (the `linux-ackernel-<group>-*.pkg.tar.zst` of the kernel build that matches the guest's `linux-ackernel` version; another version stops provision with both versions named). One folder holds one guest: everything lives in `--vm-dir DIR` (default `~/.local/share/acdev/vm`; on Windows `%LOCALAPPDATA%\acdev\vm`), which every `acde vm` subcommand takes, as do the commands that reach the guest (with `--session vm`; `acde test` with `--vm`): the images, the overlay disk, the sockets and `logs/serial.log`. Needs `qemu-system-x86_64`, `qemu-img` and OVMF; without access to `/dev/kvm` it emulates, much slower.

If an ISO or qcow2 download is interrupted, rerun the same `acde vm fetch` command. It resumes when the image server supports HTTP ranges and verifies the SHA-256 of the entire file before using it.

`acde vm wake` succeeds at once when the guest is already awake; a paused guest or a failed QMP command is an error.

In a guest, DevTools reaches the pages whose debug port acdevd can reach. When an isolated app's port cannot be reached, use `acde inspect --session vm` or `acde eval WEB CODE --session vm` for that app; to debug the desktop, use `acde devtools desktop --session vm`.

## Testing

```text
acde test [dir|file...] [--headed] [-t PATTERN] [--desktop ID|DIR] [--vm] [--timeout MS] [--bail] [--trace] [-u]
          [--workers N] [--retries N] [--last-failed] [--video[=on|failed|off]] [--acdev-win PATH] [runtime settings]
```

| Option | Description |
| --- | --- |
| `--headed` | Open windows (headless by default) |
| `--acdev-win` | Run the tests' sessions in this acdev-win instead of the one in the platform package next to acde; checked once before any test starts. Not with `--vm` |
| `-t`, `--test-name-pattern` | Run only tests whose names match |
| `--desktop` | Run the app in this desktop |
| `--vm` | Run in the logged-in session in the guest of [`acde vm`](#acde-vm) (`--vm-dir DIR` for a guest in another folder): one file at a time, every test in the same session, home is that user's `HOME`; the user's password is set to `--password PASSWORD` (default `dopame-dev`) and its failed-login lock reset first |
| `--timeout` | Timeout per test, including the start of its session (milliseconds, default 60000) |
| `--bail` | Stop at the first failure |
| `--trace` | Leave a `trace.html` for every test |
| `-u`, `--update-screenshots` | Rewrite screenshot baselines |
| `--workers` | How many test files run at once (default: half the cores, at most 4; 1 with `--headed` or `--bail`) |
| `--retries` | Run a failing test again this many times, each on a fresh session; a test that passes later is reported as flaky (default 0) |
| `--last-failed` | Run only the tests that failed in the last run |
| `--video` | Keep `video.png`, an animated PNG of the screen, for failing tests (the same as `--video=failed`); `--video=on` keeps it for every test, `--video=off` for none (the default) |
| Runtime settings | The [runtime settings of `acde dev`](#acde-dev), such as `--package-dir DIR` or `--null-audio`, go to the session of every test; not `--size`, `--color-scheme`, `--storage` and `--memory-storage`, which every test fixes (1280x800, light, empty storage). Not with `--vm` |

The run ends with one line that counts tests and files and names the failing files (`acde test: 5 tests in 2 files: 4 passed, 1 failed; failed: e2e/notes.e2e.ts`); see [Testing](../guide/testing.md#commands).
