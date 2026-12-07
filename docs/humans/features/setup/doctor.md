# Checking the machine: acde doctor

Synced with docs/agents on 2026-12-07

`acde doctor` answers "why does `acde dev` not start here?" in one command. It runs the same code `acde dev` runs (finding and checking acdev-win, checking the project), so what it reports is what `acde dev` would run into. Every check prints one line, `ok`, `warn`, `error` or `skip`, and a `fix:` line under it when there is something to do.

```sh
acde doctor              # this machine and the project in this directory
acde doctor ../notes     # another project
acde doctor --online     # also ask whether a newer acde is out
acde doctor --json       # one JSON object: {ok, checks: [{id, title, status, summary, fix?}]}
acde doctor --fix        # then fix what acde may fix by itself
```

It exits with 1 when any check is an error. The last line sums up: `everything acde needs is here`, or how many errors and warnings there are.

## What it checks, in order

| Check | What it looks at |
| --- | --- |
| acde | its version, which JavaScript runtime (Bun or Node.js) it runs on, where it is installed |
| PATH | whether the first `acde` on PATH is this one (a different install, or none, is a warning); the fix depends on how acde was installed |
| Bun and Node.js | which are there and new enough; no Bun is a warning, since `acde test` and Bun projects need it |
| acdev-win | the acdev-win `acde dev` would run (`--acdev-win PATH`, else the platform package next to acde) and its `--version` line: missing, not starting (a missing shared library shows here), the wrong version or protocol, or built for another machine is an error |
| acdev-vm | the same for acdev-vm; skipped when no package brings it, since only `acde vm` uses it |
| contract level | whether that acdev-win runs the contract level this acde builds apps for; different is an error (`acde dev` would refuse) |
| gpu, display | the GPU acdev-win draws on (below), and on Linux whether a host window can open |
| acde dev sessions | the sessions folder is usable; the running sessions; a session that does not answer in 3 s is a warning; each camera or microphone prompt that waits for an answer is a warning (the app's window does not open until someone answers) |
| project, platform, dependencies, git | `acde check`'s findings; capabilities this platform lacks; whether the dependencies are installed and the project's package manager is on PATH; whether the SDK the project uses matches this acde (the fix is `acde sdk update`); whether `.acde/` is ignored by git |
| agent skill | whether the acdev skill is installed for your coding agents, outdated or broken |
| latest release | with `--online`: whether the npm registry has a newer acde |

A directory that is not an acde project skips the project checks (it is an error only when you named the directory).

## How it checks the runtime

acdev-win has no checks of its own (it knows only `serve` and `--version`); acde doctor checks it from outside:

- **GPU**: acde doctor starts `acdev-win serve --headless` once and reads the GPU adapter acdev-win reports when it is ready (its headless screen and its compositor are up on that GPU), then ends it. So when the line is `ok` or `warn`, pages are drawn. If only a software adapter is there (lavapipe or llvmpipe on Linux, WARP on Windows), that is a warning: pages draw on the CPU and full-screen animation gets a few frames a second. On WSL the fix names `WGPU_ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER=1`, which lets wgpu use WSL's Vulkan driver. A runtime that cannot draw (no driver, or one that offers less than the renderer needs) is an error with the same reason `acde dev` would log; one that never says it is ready is reported after 60 seconds.
- **Display** (Linux): whether there is a Wayland or X display; without one, `acde dev` needs `--headless`.

## --fix

`--fix` does the things acde may do without asking: install the agent skill, add `.acde/` to `.gitignore`, make the sessions folder again when it is not a folder. What downloads or stops something (the project's dependency install, stopping a session that does not answer) asks first in a terminal; without a terminal it is skipped unless you add `--yes`. It never touches GPU drivers, approvals, a missing acdev-win or your code: those keep their `fix:` line, which for acdev-win names the one install command. After fixing it prints the checks again.

## For developers

[acde-doctor.md](../../../agents/acde-doctor.md), [acde-binaries.md](../../../agents/acde-binaries.md).
