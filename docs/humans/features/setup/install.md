# Installing acdev

Synced with docs/agents on 2026-11-24

acdev ships as one release: the `acdev` CLI, the debug runtime `acdev runtime` that runs your app or desktop in a window, the SDK (`@acde/api`, type declarations only), the guest tools for the emulator, and a small host helper. They share one version number and one `SHA256SUMS`, so the CLI always finds the runtime it was built with.

## Install

```sh
curl -fsSL https://dl.0x00.community/ces/acdev/ces-12/install.sh | sh        # Linux, macOS
irm https://dl.0x00.community/ces/acdev/ces-12/install.ps1 | iex             # Windows (PowerShell 5.1 or 7.2+, x64)
```

These are the installers of the CES release 1.2.3-ces.12; each CES release has its own under `https://dl.0x00.community/ces/acdev/ces-N/`. `https://dl.0x00.community/acdev/install.sh` installs the newest acdev release, which is not a CES build.

The `https://dopame.ai/install.*` addresses point to the global ones. Options (also as environment variables on Windows, `ACDEV_VERSION`, `ACDEV_NO_MODIFY_PATH`):

- `--version X.Y.Z`: that version instead of the newest.
- `--no-modify-path`: do not touch your shell's start-up files.

What the installer does:

1. Works out the platform (on a Mac under Rosetta it picks the Apple silicon build; musl systems are recognised). If there is no build for this platform it says which platforms there are and stops.
2. Downloads the CLI archive, the runtime for this platform, the guest tools and the host tools, checks every file against `SHA256SUMS`, and puts the whole version together in a temporary folder. **Nothing in your install changes until all of it has downloaded and checked**; a failed download leaves the version you had working.
3. Moves it into `~/.acdev/versions/<version>` (`ACDEV_INSTALL` changes the place) and switches `~/.acdev/current` to it in one step. Old versions are removed except the new one and the one `current` pointed to before; a version a running program still uses is kept until the next install.
4. Adds `~/.acdev/bin` to your PATH once (zsh, bash, fish or `.profile`; on Windows the user's `Path` in the registry). If the terminal you ran it in does not have it yet, the last line of the output is the command to type there.

On a slow or stuck network, downloads give up after 30 seconds below 1 KB/s and retry twice. Progress bars show only when the output is a terminal; agents and CI get quiet output with one line per checked file.

**Requirements**: no root, and no bundled Bun or Node: the `acdev` command runs on **Bun 1.4 or newer**, else **Node.js 22.3 or newer**, whichever is on PATH (the choice is remembered between runs, which matters on Windows where probing takes over a second). If neither is new enough it tells you which to update. `acdev test` needs Bun. Unpacking the Linux runtime needs `zstd` (or a `tar` built with it); the installer checks this before downloading the runtime.

## What is installed

```
~/.acdev/
  bin -> current/bin
  current -> versions/<version>
  versions/<version>/
    bin/acdev, bin/acdev.cmd       the launchers
    libexec/acdev                  acdev runtime for this platform
    libexec/acdevd-*, acdev-agent-*   the device daemon and agent put into guests (x86_64 and aarch64)
    libexec/acdevtool              host helper (relay on Windows, the guest viewer on Linux)
    lib/acdev/                     the CLI, the driver and test library, templates, the agent skill
    lib/acde-api/                  the SDK
```

`ACDEV_RUNTIME` points acdev at another runtime build (for example one you compiled yourself); `ACDEV_DEVD`, `ACDEV_AGENT` and `ACDEVTOOL` do the same for the guest programs.

## Other ways to get it

- **`bun create acde`** (or `npm create acde`, `pnpm create acde`, `yarn create acde`): a tiny public npm package that finds `acdev` (PATH, then `~/.acdev/bin`) and runs `acdev new` with your arguments. If acdev is missing it offers to run the installer (in a terminal), or prints the install command.
- **npm**: `@dopame/acdev` with one package per platform still exists for older instructions; its command is named `acde`.

## Updating and checking

`acdev update` moves acdev to the newest release of its channel: a CES build (`1.2.3-ces.N`) to the newest CES release, any other build to the newest release. It runs that release's installer after checking it against the checksum the release names, asks first (`--yes` does not ask), and `acdev update --check` only says whether a newer one is out (exit code 4 when it is). An acdev installed with npm is updated with npm; an acdev run from a checkout is updated with git. Releases before ces-9 name no installer checksum, so the first update `acdev update` makes is from ces-9 to a later release: from ces-8 or older, run the ces-9 installer by hand once. `acdev dev`, `build` and `install` say once a day when a newer acdev is out, and never install it themselves (not under CI, nor with `ACDEV_NO_UPDATE_CHECK=1`). Running the installer again still works too. `acdev doctor --online` says when a newer acdev is out, and `acdev -v` prints the versions of acdev, the SDK and the runtime it finds. If `acdev` is not found after installing, see [Checking the machine](doctor.md).

## For developers

Release layout, the installers and the CI that builds and publishes them: [release-distribution.md](../../../agents/release-distribution.md).
