# Set up acdev

You are a coding agent, and the user asked you to set up acdev on this machine. acdev is the command line tool for building apps and desktops for Dopame OS. Do the steps below in order and run the commands yourself. Ask the user only where a step says to. End with the report in the last step.

Everything you need comes from `https://dl.0x00.community/agentcomputer/acdev/`. Do not fetch installers for acdev from anywhere else.

## 1. Install acdev

macOS and Linux:

```sh
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex
```

Run the plain command unless the user asked for something else. The installers take options: a version (`sh -s -- --version X.Y.Z`; in PowerShell `ACDEV_VERSION`), leaving the shell startup files or the user `Path` alone (`sh -s -- --no-modify-path`; in PowerShell `ACDEV_NO_MODIFY_PATH=1`), and another install directory (`ACDEV_INSTALL`, both). `irm | iex` cannot pass parameters, so in PowerShell set the environment variables first, or run `& ([scriptblock]::Create((irm https://dl.0x00.community/agentcomputer/acdev/install.ps1))) -Version X.Y.Z -NoModifyPath`.

The installer downloads the acdev archive and the Dopame runtime it pairs with (the binary for this platform and its host files), checks every SHA-256, and unpacks them into `~/.acdev` (`%USERPROFILE%\.acdev` on Windows): `acdev` goes into `bin`, the runtime into `libexec/acde` (`libexec\acde.exe` on Windows) next to it. The installer links the runtime into the same bin directory as the CLI (a relative symlink on Unix, a hard link on Windows). Run scripts with `acde run <file> [args...]`. It adds the bin directory to PATH: on macOS and Linux in the startup files of every shell installed (bash, zsh, fish, sh, csh/tcsh, nushell; login shells included), on Windows in front of the user `Path`. It needs no root. On Linux it unpacks the runtime with `zstd`; if `zstd` is missing it stops before installing anything and says so: install the `zstd` package and run it again. If any download or check fails, it installs nothing and an earlier install stays as it was. Running it again upgrades an existing install, runtime included.

The PATH change reaches new shells only. When the shell you are in does not have it yet, the installer's last line is the command that puts it on PATH there; run it, or call acdev by its path, `~/.acdev/bin/acdev` (Windows: `%USERPROFILE%\.acdev\current\bin\acdev.cmd`).

## 2. Check that it runs

```sh
acdev --help
acde --version
```

The runtime prints its version and contract level. The CLI prints its usage, a line beginning `Usage: acdev <command>`, then the commands in groups, and exits with code 0.

## 3. Verify script execution

In a temporary directory, create a file named `probe.mjs` containing:

```js
acde_sys.stdout(acde_sys.argv[0])
```

Run `acde run probe.mjs "setup complete"`. It should print `setup complete` and exit successfully. Remove your temporary directory afterwards.

## 4. Report

Report the installed version, the paths of both commands, whether a new terminal is needed for PATH, and the results of the CLI and script checks. If a check fails, include its command and error message.
