# Installing acdev

Synced with docs/agents on 2026-11-24

acdev ships as one release: the `acdev` CLI, the debug runtime `acde` that runs your app or desktop in a window, the SDK (`@acde/api`, type declarations only), the guest tools for the emulator, and a small host helper. They share one version number and one `SHA256SUMS`, so the CLI always finds the runtime it was built with.

## Install

```sh
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh        # Linux, macOS
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex             # Windows (PowerShell 5.1 or 7.2+, x64)
```

The `https://dopame.ai/install.*` addresses point to the same scripts. Options (also as environment variables on Windows, `ACDEV_VERSION`, `ACDEV_NO_MODIFY_PATH`):

- `--version X.Y.Z`: that version instead of the newest.
- `--no-modify-path`: do not touch your shell's start-up files.

What the installer does:

1. Works out the platform (on a Mac under Rosetta it picks the Apple silicon build; musl systems are recognised). If there is no build for this platform it says which platforms there are and stops.
2. Downloads the CLI archive, the runtime for this platform, the guest tools and the host tools, checks every file against `SHA256SUMS`, and puts the whole version together in a temporary folder. **Nothing in your install changes until all of it has downloaded and checked**; a failed download leaves the version you had working.
3. Moves it into `~/.acdev/versions/<version>` (`ACDEV_INSTALL` changes the place) and switches `~/.acdev/current` to it in one step. Old versions are removed except the new one and the one `current` pointed to before; a version a running program still uses is kept until the next install.
4. Adds `~/.acdev/bin` to your PATH once (zsh, bash, fish or `.profile`; on Windows the user's `Path` in the registry). If the terminal you ran it in does not have it yet, the last line of the output is the command to type there.

On a slow or stuck network, downloads give up after 30 seconds below 1 KB/s and retry twice. Progress bars show only when the output is a terminal; agents and CI get quiet output with one line per checked file.

The installer runs as your user. On Linux, unpacking the runtime requires `zstd` or a tar build with zstd support. In a new shell, run `acdev help` for the developer CLI or `acde run script.mjs` to run a script directly.

## What is installed

```
~/.acdev/
  bin -> current/bin
  current -> versions/<version>
  versions/<version>/
    bin/acdev, bin/acdev.cmd       developer CLI launchers
    bin/acde                       symlink to ../libexec/acde (Windows: bin/acde.exe is a hard link)
    libexec/acde                  acde.exe on Windows
    libexec/acdevd-*, acdev-agent-*   the device daemon and agent put into guests (x86_64 and aarch64)
    libexec/acdevtool              host helper (relay on Windows, the guest viewer on Linux)
    lib/acdev/                     the CLI, the driver and test library, templates, the agent skill
    lib/acde-api/                  the SDK
```

`ACDEV_RUNTIME` points acdev at another runtime build (for example one you compiled yourself); `ACDEV_DEVD`, `ACDEV_AGENT` and `ACDEVTOOL` do the same for the guest programs.

## Updating and checking

Run `acdev update` to move to the newest release: it uses the installer for an install the installer made, and `cargo install` for one cargo made, and asks before it changes anything (`--yes` does not ask; `acdev update --check` only says whether a newer one is out). Releases before `acdev update` came out cannot be updated to with it: run the installer again for those. Use `acdev --version` and `acde --version` to check the installed CLI and runtime.

## For developers

Release layout, the installers and the CI that builds and publishes them: [release-distribution.md](../../../agents/release-distribution.md).
