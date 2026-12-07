# The dev session: acde dev and the runtime window

Synced with docs/agents on 2026-12-07

`acde dev` builds your project, runs it in **acdev-win**, the window emulator (the same libacde as Dopame OS, but in an ordinary window on Linux, Windows or macOS), and rebuilds and reloads what you change. Every inspection and test command then talks to this running session.

## What runs

```sh
acde dev                    # one project: its app, or its desktop
acde dev --headless         # no window (CI, a machine without a display)
acde dev ./app ./desk       # several projects, all in one desktop
acde dev --desktop dopame   # the projects inside that desktop
acde dev --lock             # the desktop project's lock page alone
```

`acde dev` builds into a folder of its own outside the project (in your cache folder), so your backend finds packages the way an installed app does: a package that is not bundled into the backend, such as a native addon, fails in `acde dev` just as it would once installed, instead of being found in the project's `node_modules`.

- **One app project**: the app runs alone, in its own window. With several apps in one project, `--app ID` picks one.
- **One desktop project**: the desktop runs, with its apps and services.
- **Several projects, or `--desktop`**: everything is built and run inside one desktop: the one named by `--desktop` (an id, or a project folder), else the only desktop project among them, else `dopame`.

Before it builds anything, acde finds acdev-win: the one `--acdev-win PATH` names, else the platform package installed with acde (see [Installing acde](../setup/install.md#where-acde-finds-the-runtime)), and asks the binary for its `--version` line and refuses one that does not fit. Before starting it, acde compares the **contract level** each project was built for with the levels acdev-win runs; if one does not fit, it says `<name>: needs level N, runtime is level M` and stops, instead of starting something that would fail strangely. acde dev passes every runtime setting (`--size`, `--headless`, `--storage`, `--scale` …) to acdev-win as arguments; `acde dev --help` lists them.

## The runtime window

- **An app alone** uses the host's own window controls (title bar, buttons, minimize and maximize act on the real window), and the window carries the app's title in the Dock, ⌘Tab or the task bar.
- **A desktop** is one host window that holds the whole desktop: the desktop page, the app windows inside it with their runtime title bars, panels such as a Dock or a menu bar, and frosted glass between windows. Its size is `--size`, else 90% × 85% of the main display, at most 1440 × 900.
- Frames follow the display's refresh (on macOS through the display link), and an idle window draws nothing.
- **F12** (fn+F12 on a Mac keyboard) opens Chrome or Edge DevTools for the page in that window; **Shift+F12** toggles a frame-rate overlay.
- An app alone, with no desktop to show its menus, shows them in its title bar.
- File pickers, notifications, the clipboard and drag and drop go through the host system (portal on Linux, the native dialogs on macOS and Windows).
- Some capabilities exist only on some hosts (for example the network and WebGPU modules only on Linux); `acde check --platform` lists them.

**Headless** (`--headless`) runs the same pages without a window: the screen is `--size` (default 1440 × 900), screenshots and input work as usual, the clipboard is the session's own (your system clipboard is untouched), notifications only go to the log, and file pickers must be answered beforehand with `acde choose`. On Linux without `WAYLAND_DISPLAY` or `DISPLAY`, `acde dev` refuses to start without `--headless` and says so.

## Rebuild and reload

acde watches every project. When a file changes (saves are merged for 150 ms), it rebuilds only that project and reloads its apps (and the desktop, if it is the running one):

- If only CSS or JS that the page loads changed (not the backend, not a service), the reload is **hot**: the runtime swaps what it can in place and reloads the page only when it cannot.
- Otherwise the page reloads. Form values, scroll positions, focus and selection are restored by the runtime; component state is lost (there is no module hot replacement).
- A failed build prints one line; the window keeps the last good build.
- Hand-written packages (built by their own scripts, like Dopame's) reload when their built output changes, not when their sources do.

Watching works with editors that save atomically (write a temporary file, then rename), with `git checkout` and coding agents. Dependency folders, `.acde`, e2e test files and screenshot baselines are not watched, so `acde test` writing a baseline does not reload your app.

## When things go wrong

- **With a window**, the session is resilient: if the runtime crashes it says so and starts it again after a second (giving up after the fourth exit in 60 seconds); if the first build fails it waits for a change and builds again.
- **Headless and test sessions** end when the runtime ends, so scripts, agents and `acde test` see the failure.
- Ctrl+C (or SIGINT/SIGTERM from a task runner) stops the runtime; a second one kills it.

## What the log shows

By default `acde dev` prints what your code prints (the pages' `console.*`, the backend's and services' output), what happens to your app (backend started or stopped, waiting for a camera prompt, an `alert`), and every warning and error. `--verbose` adds the runtime's own info log.

## Your files stay out of it

Desktop, Documents, Downloads, Music, Pictures and Videos are folders of their own, so an app that asks for them does not touch your real ones: `$XDG_DATA_HOME/acdev/places/<name>` (by default `~/.local/share/acdev/places`). They stay between sessions, like the app's storage, so files your app wrote are still there after a restart; `acde dev` prints where they are when it starts. Delete the folder to start empty. With `--memory-storage`, as in a session for a coding agent and in `acde test`, the session gets empty ones of its own instead, removed when it ends. The app's private folder is the runtime's usual one.

Two sessions share some state under your user folders (web storage, window positions, folder grants, camera/microphone decisions). An agent's headless session can be separated the way `acde test` does it (`--memory-storage` keeps storage in memory).

## One session per project

A second `acde dev` on the same project refuses (`acde dev <pid> already runs <folder>; stop it first …`); `--force` starts another anyway. Sessions started at the same moment cannot both claim a project. A window session and a headless one can run side by side on different folders (for example your checkout and an agent's worktree), each with its own socket and DevTools port.

`acde stop` ends a session started in the background, the same as closing its last window.

## Lock page preview

`acde dev --lock` opens a desktop project's lock page alone, with a stand-in `acde:lock`: the password `right-password` unlocks, `wrong-password` is refused, `busy-password` reports a password still being checked, `throttled-password` asks to wait 3 seconds. Good for designing a lock page without a real session.

## For developers

[acde-dev.md](../../../agents/acde-dev.md) (watching, reload, sessions, the dev connection), [hostwin.md](../../../agents/hostwin.md) (the host window), [runtime-build.md](../../../agents/runtime-build.md) (building the runtime yourself).
