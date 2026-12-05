# Check the setup

`acde doctor` checks what `acde dev` and `acde test` need on this machine and says how to fix what is wrong; `acde doctor --fix` fixes what acde may fix itself. Run it after installing, in a project you are about to work on, and whenever `acde dev`, `acde test` or the MCP `start` does not come up.

```sh
acde doctor
```

```text
ok     acde: X.Y.Z on Node.js 24.11.1 (/opt/homebrew/lib/node_modules/acde)
ok     PATH: acde on PATH is this one (/opt/homebrew/bin/acde)
ok     Bun and Node.js: Bun 1.4+ at /Users/me/.bun/bin/bun; Node.js 22.3+ at /opt/homebrew/bin/node
ok     acdev-win: X.Y.Z, contract level 1 (min 1), protocol 1, from the package @dopame/acdev-win-darwin-arm64 (/opt/homebrew/lib/node_modules/acde/node_modules/@dopame/acdev-win-darwin-arm64/bin/acdev-win)
skip   acdev-vm: acdev-vm (VM emulation) is not installed: no @dopame/acdev-vm-darwin-arm64; only acde vm uses it (to add it: install it next to acde: npm install -g acde@X.Y.Z @dopame/acdev-vm@X.Y.Z)
ok     contract level: acde builds level 1 apps; acdev-win X.Y.Z runs level 1 (acde X.Y.Z, SDK X.Y.Z)
ok     gpu: Apple M3 Pro (Metal, integrated GPU): acdev-win draws pages on it
ok     acde dev sessions: none running
ok     project: notes, app (acde.config.jsonc): acde check finds nothing wrong
ok     platform: macos (desktop, standalone) has every required capability
ok     dependencies: installed with bun (runs on Bun 1.4+), @acde/api X.Y.Z
ok     git: .acde/ (the build output) is ignored
ok     agent skill: current in /Users/me/.agents/skills/acdev, /Users/me/.claude/skills/acdev
acde doctor: everything acde needs is here
```

Each line is `<status> <check>: <what it found>`:

| Status | Meaning |
| --- | --- |
| `ok` | Fine |
| `warn` | Works, but something will get in the way; a `fix:` line follows |
| `error` | `acde dev` or `acde test` will not work; a `fix:` line follows when there is one |
| `skip` | Not checked: there is no project here, or the check needs one that failed |

The last line counts errors and warnings. The exit code is 1 when any check is an error, else 0. `acde doctor <dir>` checks the project in `<dir>` instead of the current directory (a directory with no acde project is then an error), and `--online` adds whether a newer acde is out.

## What it checks

| Check | What it looks at |
| --- | --- |
| `acde` | The version of acde, the JavaScript runtime it runs on, and where it is installed |
| `PATH` | Whether the `acde` on PATH is this one, not another install or checkout; the fix depends on how acde was installed (globally with npm, as a project dependency, or a checkout) |
| `Bun and Node.js` | Bun 1.4+ and Node.js 22.3+ on PATH; `acde test` and projects that use bun need Bun |
| `acdev-win` | The acdev-win `acde dev` would run (`--acdev-win PATH`, else the platform package next to acde) and its `--version` line: a package of acde's own version, or a given binary of any version that speaks acde's protocol, built for this machine |
| `acdev-vm` | The same for acdev-vm (`--acdev-vm PATH`, else its platform package); when no package brings it, it is skipped, since only `acde vm` uses it |
| `contract level` | Whether that acdev-win runs the contract level this acde builds apps for |
| `gpu`, `display` | The GPU the runtime picks: `acde doctor` starts `acdev-win serve --headless` once and reads the adapter it reports when it is ready (a software adapter is a warning, see below); and on Linux whether a host window can open (`WAYLAND_DISPLAY` or `DISPLAY`) |
| `acde dev sessions`, `approval` | The running `acde dev` sessions, and every camera or microphone prompt that waits for an answer |
| `project` | `acde check` of the project |
| `platform` | Whether this platform has every capability the project's apps require |
| `dependencies` | The project's dependencies are installed (also when a workspace keeps them in a parent directory), its runtime is on PATH, and its `@acde/api` (in `package.json` and installed) is the version this acde is built with; an older SDK is reported here once, fixed by `acde sdk update` (followed by the directory when `acde doctor` was given one) |
| `git` | Whether git ignores `.acde/` |
| `agent skill` | Whether the acdev skill is installed for coding agents and current |
| `latest release` | With `--online`: whether the npm registry (`npm_config_registry`, else registry.npmjs.org) has a newer acde |

## Common findings

No acdev-win (here in a project that has acde as a dev dependency):

```text
error  acdev-win: acdev-win (window emulation) is not installed: no @dopame/acdev-win-darwin-arm64
       fix: install it into /Users/me/notes: npm install -D @dopame/acdev-win-darwin-arm64@X.Y.Z
```

One of another version from a package, or one given by `--acdev-win` that speaks another protocol, is an error of the same check that says which and how to fix it; `acde dev` refuses to start either.

A runtime that does not start reports why: a missing system library (`it exited with code 127: … error while loading shared libraries: …`), a file that is not executable (`EACCES`), or on macOS a binary that a download left in quarantine, with `xattr -d com.apple.quarantine <path>` as the fix.

A runtime that cannot draw is an error of the `gpu` check, with the same reason `acde dev` would log at startup after `web layer unavailable:`. On Linux without the GPU's Vulkan driver:

```text
error  gpu: the system has a GPU (card0, kernel driver xe) but no usable Vulkan driver was found: install the GPU's Vulkan driver (for example vulkan-intel, vulkan-radeon, nvidia-utils) or point VK_DRIVER_FILES at its ICD (wgpu: No suitable graphics adapter found; …)
```

Install the driver (see [The runtime](../start/install.md#the-runtime)). The runtime also refuses a GPU whose driver offers less than its renderer needs, and says so in the same error (`… vello cannot draw on it: 4 storage buffers per shader stage, vello needs 8`); it tries the machine's other adapters first. So when `gpu` is `ok` or `warn`, pages are drawn.

With only a software adapter (llvmpipe or lavapipe on Linux, WARP on Windows, for example on a cloud machine or a CI runner without a GPU), `gpu` is a warning, not an error. Pages are drawn, and `acde shot` and screenshots in `acde test` work (on lavapipe they match a GPU's, apart from text, which uses the machine's fonts), but drawing happens on the CPU, so a page that animates the whole screen shows only a few frames a second. No setting is needed for it:

```text
warn   gpu: llvmpipe (LLVM X.Y.Z, 256 bits) (Vulkan, CPU, driver llvmpipe Mesa X.Y.Z): a software adapter: acdev-win draws pages here, but on the CPU, so animation is slow
       fix: for smooth animation, run on a machine with a GPU and its driver (on Linux its Vulkan driver); acde dev, acde shot and acde test work here
```

When it works on a GPU, the line names the GPU, the graphics API and the driver, such as `ok     gpu: Intel(R) Graphics (PTL) (Vulkan, integrated GPU, driver Intel open-source Mesa driver Mesa 26.2.5-arch3.1): acdev-win draws pages on it`. If the device had to open without the adapter's optional features, the line adds `(its device opened with no optional features, so WebGPU pages get none of the adapter's optional features)`, or for the last fallback `(its device opened with vello's minimum limits, so WebGPU pages get none of the adapter's optional features and only the lowest limits)`: pages still draw, but a WebGPU page that requests such a feature or a higher limit gets an error. An acdev-win older than this acde does not report whether its renderer fits the device; for a software adapter doctor then says a white preview may be the machine and suggests the acdev-win of this acde.

On Linux in a shell with no graphical session (over SSH, for example):

```text
warn   display: neither WAYLAND_DISPLAY nor DISPLAY is set, so acde app and acde desktop cannot open a host window here: they would try to start a session on the screen (DRM) instead
       fix: run acde dev --headless, or run it inside a graphical session
```

A camera or microphone prompt that waits:

```text
warn   approval: recorder waits for approval of microphone in acde dev 4242, so its getUserMedia waits until the prompt is answered
       fix: acde allow (or acde deny): approving is the user's decision
```

## Fix what it can

`acde doctor --fix` runs the checks, prints them, then fixes what it can and checks again:

| Fix | When | Asks first |
| --- | --- | --- |
| `acde skills install` | The acdev skill is not installed for any coding agent, or an installed one is outdated or broken | No |
| Add `.acde/` to the project's `.gitignore` | git does not ignore the build output | No |
| Remove and make again the sessions directory | It is a link or a file, not a directory | No |
| The project's install (`bun install`, `npm install`, …) | Its dependencies are not installed | Yes: it downloads packages and runs their install scripts |
| `acde stop --session <pid>` | A running `acde dev` does not answer | Yes: it ends a process you started |

In a terminal it asks about each fix in the last column. Without a terminal (a script, a coding agent) it skips them and says so, `skipped: … (it asks first: pass --yes to allow it)`, unless it is given `--yes`. A coding agent passes `--yes` only when the user agreed.

It never touches what is the user's to decide: a camera or microphone prompt, a GPU driver or a system library, a binary in macOS quarantine, another acde on PATH, the project's code and config. Those keep their `fix:` line.

```text
fixing: install the acdev skill for the coding agents found here (acde skills install)
acde: skill linked to /Users/me/.agents/skills/acdev (Cline, Codex, …)
fixed: install the acdev skill for the coding agents found here (acde skills install)
skipped: install the project's dependencies (bun install in /Users/me/notes) (it asks first: pass --yes to allow it)
acde doctor: after fixing:
ok     acde: X.Y.Z on Node.js 24.11.1 (/opt/homebrew/lib/node_modules/acde)
…
```

## acde dev points here

A binary whose `--version` line is not an acdev-win line (a stale `target/release/acdev` after a pull, or another program) is an error of `acdev-win`, and `acde dev` refuses to start it: `<path>: --version says "…", not an acdev-win version line (an older or another program)`, with the fix to change the `--acdev-win` argument or to use the acdev-win of acde's version. `acde dev` checks the binary before it builds anything. When the runtime exits before the session is ready, `acde dev` prints the runtime's log line and then:

```text
acde: acdev-win exited (1) before it was ready; acde doctor checks the runtime, the GPU and this setup
```

## In scripts and agents

`acde doctor --json` prints one object:

```json
{
  "ok": false,
  "checks": [
    { "id": "runtime.binary", "title": "runtime", "status": "error", "summary": "…", "fix": "…" }
  ]
}
```

`ok` is false when a check is an error. A check that `--fix` can repair carries `"repair": {"action", "target", "ask", "does"}` (`ask` is true for the fixes that ask first), and with `--fix` the object also has `"fixed": [{"repair", "result", "said"}]`, `result` being `fixed`, `failed` or `skipped`; the progress lines then go to stderr. The ids are `acde`, `path`, `runtimes`, `acdev-win`, `acdev-vm`, `contract`, `runtime.gpu`, `runtime.display`, `sessions`, `approval`, `project`, `platform`, `dependencies`, `gitignore`, `skill` and `latest`; `fix` is left out when there is none. The MCP server has the same check as its `doctor` tool, and the fixes that do not ask as `doctor_fix` (it names the others and leaves them to the user); see [MCP](mcp.md).

acdev-win and acdev-vm have no checks of their own: everything here runs in `acde doctor`.
