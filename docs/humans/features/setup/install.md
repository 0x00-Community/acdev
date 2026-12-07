# Installing acde

Synced with docs/agents on 2026-12-07

acde is one npm package, `acde`: the whole command line, the driver and test library, the templates and the agent skill. The runtime that runs your app or desktop in a window, the window emulator `acdev-win`, comes as an npm platform package of the same version, `@dopame/acdev-win-<platform>`, which npm installs together with acde. acde checks the acdev-win it finds before every start, so the two always fit.

## Install

```sh
npm install -g acde                                                              # with Node.js 22.3 or newer
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh        # Linux, macOS
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex             # Windows (PowerShell)
```

The install scripts do only what the first line does, `npm install -g acde`, and install Node.js first when it is missing. They download no other files, create no install folder of their own, need no root and change no shell start-up file. What they do:

1. Look for npm with Node.js 22.3 or newer. An older Node.js counts as none.
2. If there is none, ask `Install Node.js 22.3 or newer now? (Y/n)` (also under `curl | sh`, through the terminal) and install it: on macOS with Homebrew (it does not install Homebrew itself), else, and when that fails, the Node.js LTS with fnm in your home folder; on Windows with winget. On Linux it never uses sudo; when fnm cannot be installed it prints your distribution's command for you to run.
3. Run `npm install -g acde`. When npm's global folder is not writable (a system npm under `/usr`, for example) it installs into `~/.local` instead (Windows: `%LOCALAPPDATA%\npm`), without asking.
4. Run `acde --version` to check, and say which line to add to your shell's start-up file when acde's folder (or the Node.js it installed) is not on PATH yet.

Each step prints one line beginning `acde-install:`. Without a terminal (a coding agent, CI) the scripts ask nothing: with no Node.js they say what to install and exit with 1, unless given `--yes`. Options, after `sh -s --` (in PowerShell `-Yes`, `-Version`, through a script block, see the skill's install page):

- `--yes`: install Node.js without asking when it is missing.
- `--version X.Y.Z`: that version of acde instead of the newest.

Exit codes: 0 installed; 1 not installed (declined, no terminal, a step failed; it says which step and how to finish by hand); 2 a wrong option.

**Requirements**: acde runs on **Node.js 22.3 or newer**, or **Bun 1.4 or newer**: the installed `acde` runs on Node.js, `bunx acde` on Bun, and `acde dev`, `acde build` and `acde install` switch to the project's own runtime when it is the other one. `acde test` needs Bun; every other command works with Node.js alone. acdev-win is built for macOS (Apple silicon and Intel), Linux (x86_64 and arm64) and Windows (x64), and wants a GPU with Metal, DirectX 12 or Vulkan.

In a project you can also add acde as a dev dependency (`npm install -D acde`, `bun add -d acde`) and run it with `npx acde`; npm then puts acdev-win into the project's `node_modules`.

## Where acde finds the runtime

`acde dev` and `acde test` run acdev-win. acde looks for it in this order:

1. `--acdev-win PATH` on the command (for example one you built yourself, `target/release/acdev-win` of an acdev checkout);
2. the platform package next to acde: in the project's `node_modules` when acde is a dependency of the project, else next to the global acde.

Before it starts the binary, acde asks for its `--version` line: a binary from the package must be acde's own version, one given by `--acdev-win` may be any version that speaks acde's protocol, and both must run your app's contract level and be built for this machine. When it is missing or does not fit, acde stops before building and prints the one command that installs it. acde running from its own source checkout has no platform packages, so there it always needs `--acdev-win`.

`acde vm` does not use acdev-win; it runs QEMU with acdev-vm, the VM emulator, and puts the acdev-vm guest build of the same version into the guest, where it runs as the device daemon (acdevd) and the guest agent, see [The emulator](../guest/emulator.md).

## Other ways to start

- **`npm create acde`** (or `bun create acde`, `pnpm create acde`, `yarn create acde`): a small public npm package that depends on acde and runs `acde new` with your arguments.

## Updating, checking and removing

Run `npm install -g acde` (or the install script) again for the newest version; acdev-win is upgraded with it, since its package has acde's version. `acde doctor --online` says when a newer acde is out, and `acde -v` prints the versions of acde and the SDK, and the acdev-win (and acdev-vm) it finds with where each came from. If `acde` is not found after installing, open a new terminal first, then see [Checking the machine](doctor.md).

To remove it: `acde skills remove` if you installed the skill, then `npm uninstall -g acde` (with `--prefix ~/.local` if the script installed it there). Installed apps, their data and settings stay in `~/.local/share/acde` and the other folders the skill's install page lists.

## For developers

The npm packages, the install scripts and the release workflow: [release-distribution.md](../../../agents/release-distribution.md); how acde finds and checks the binaries: [acde-binaries.md](../../../agents/acde-binaries.md).
