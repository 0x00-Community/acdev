# Checking the machine: acdev doctor

> acdev 2.x (2.1.1) has no `acdev doctor`. Run `acdev runtime doctor` (add `--json` for machine-readable output); it checks the runtime and the GPU, the part described under "acdev runtime doctor" below. The rest of this page describes the 1.x `acdev doctor`.

Synced with docs/agents on 2026-11-24

`acdev doctor` answers "why does `acdev dev` not start here?" in one command. It runs the same code `acdev dev` runs (finding the runtime, probing it, checking the project), so what it reports is what `acdev dev` would run into. Every check prints one line, `ok`, `warn`, `error` or `skip`, and a `fix:` line under it when there is something to do.

```sh
acdev doctor              # this machine and the project in this directory
acdev doctor ../notes     # another project
acdev doctor --online     # also ask whether a newer acdev is out
acdev doctor --json       # one JSON object: {ok, checks: [{id, title, status, summary, fix?}]}
acdev doctor --fix        # then fix what acdev may fix by itself
```

It exits with 1 when any check is an error. The last line sums up: `everything acdev needs is here`, or how many errors and warnings there are.

## What it checks, in order

| Check | What it looks at |
| --- | --- |
| acdev | its version, which runtime (Bun or Node) it runs on, where it is installed |
| PATH | whether the first `acdev` on PATH is this one (a different install, or none, is a warning) |
| Bun and Node.js | which are there and new enough; no Bun is a warning, since `acdev test` and Bun projects need it |
| acdev runtime | found or not, where from (`ACDEV_RUNTIME` or the install), whether `--version` runs (a missing shared library shows here) |
| contract level | the runtime's contract level against the SDK's: different is an error (`acdev dev` would refuse); same level but a different runtime version is a warning |
| runtime self-check | the runtime's own checks (below) |
| acdev dev sessions | the sessions folder is usable; the running sessions; a session that does not answer in 3 s is a warning; each camera or microphone prompt that waits for an answer is a warning (the app's window does not open until someone answers) |
| project | `acdev check`'s first problem and how many more; capabilities this platform lacks; whether the dependencies are installed and the project's package manager is on PATH; whether the SDK the project uses matches this acdev (the fix is `acdev sdk update`); whether `.acde/` is ignored by git |
| agent skill | whether the acdev skill is installed for your coding agents, outdated or broken |
| latest release | with `--online`: whether a newer acdev is published |

A directory that is not an acde project skips the project checks (it is an error only when you named the directory).

## The runtime's self-check

`acdev runtime doctor` is part of the runtime; acdev doctor runs it and shows its lines as `runtime.*`. It checks:

- **GPU**: opens the GPU the way the host window does, draws a 16×16 picture and reads it back, so shader compilation (Metal, DXC, Vulkan), submission and readback have all run once. If only a CPU adapter is there (lavapipe), that is a warning: pages draw on the CPU and full-screen animation gets a few frames a second. On WSL the fix names `WGPU_ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER=1`, which lets wgpu use WSL's Vulkan driver. A driver that hangs is reported after 30 seconds instead of hanging the check.
- **Display** (Linux): whether there is a Wayland or X display; without one, `acdev dev` needs `--headless`.

## --fix

`--fix` does the things acdev may do without asking: install the agent skill, add `.acde/` to `.gitignore`, create the sessions folder. What downloads or stops something (running the installer again for a missing or mismatched runtime, the project's dependency install, stopping a session that does not answer) is only named; add `--yes` to do those too. It never touches GPU drivers, approvals or your code. After fixing it prints the checks again.

## For developers

[acde-doctor.md](../../../agents/acde-doctor.md).
