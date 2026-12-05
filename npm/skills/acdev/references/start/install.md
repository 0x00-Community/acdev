# Install

The installer sets up acde (the CLI, the project templates, and the SDK) together with the runtime it pairs with, which runs your apps. The installer needs no npm and no root. See [The runtime](#the-runtime).

## With a coding agent

Give your agent this prompt:

```text
Read https://dl.0x00.community/agentcomputer/acdev/install.md and follow it to set up acde on this machine.
```

The page it reads tells it to check for Bun or Node.js, run the installer below, install the acdev skill for itself, and report what is ready. See [Coding agents](../guide/agents.md).

## Requirements

acde runs on a JavaScript runtime you already have. Either one works:

- [Bun](https://bun.sh) 1.4 or later
- [Node.js](https://nodejs.org) 22.3 or later

If you have both, acde uses Bun. The install script doesn't install either of them for you.

`acde test` (end-to-end tests) runs on Bun only. With only Node.js, every other command works.

## Supported platforms

| System | CPU |
| --- | --- |
| macOS | Apple silicon (arm64), Intel (x86_64) |
| Linux | x86_64 |
| Windows | x64 |

acde itself is JavaScript; these are the platforms the runtime is built for (`aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-unknown-linux-gnu`, `x86_64-pc-windows-msvc`), and the installer stops with this list on any other. The Windows installer is x64 only. What the runtime can do differs somewhat between them; see [Platform support](../reference/platforms.md).

## macOS / Linux

```sh
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
```

This installs into `~/.acdev` (change it with `ACDEV_INSTALL`) and adds `~/.acdev/bin` to PATH in the startup files of every shell on the machine, once each, and lists them: `~/.profile` (sh, dash, ksh and login shells), `~/.bashrc` and an existing `~/.bash_profile` or `~/.bash_login` (bash), `~/.zshrc` and `~/.zprofile` (zsh), `~/.config/fish/conf.d/acdev.fish` (fish), `~/.cshrc` and an existing `~/.tcshrc` (csh, tcsh), and nushell's `env.nu`. In the sh-family files the line adds `~/.acdev/bin` only when PATH doesn't have it yet, so a shell that reads several of them (a login zsh reads `.zprofile` and `.zshrc`) has it once; an unguarded line from an earlier install is replaced in place. Before each download it prints the file's name and size; in a terminal it shows a progress bar; after each one, and also when its output is captured (a coding agent, CI), it prints the file's size and that its SHA-256 matches. A download that stalls (under 1 KB/s for 30 seconds) is retried twice, then the installer stops and installs nothing.

To leave your startup files alone:

```sh
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh -s -- --no-modify-path
```

To install a specific version: `sh -s -- --version X.Y.Z`.

## Windows

In PowerShell:

```powershell
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex
```

This installs into `%USERPROFILE%\.acdev` and adds it to your user `Path`. Like the macOS / Linux installer, it shows each download's progress (size, speed, time left) in a terminal, prints the size and SHA-256 check of each file, and gives up on a download that receives nothing for 30 seconds after three tries. If you turned progress off (`$ProgressPreference = 'SilentlyContinue'`), it stays off.

In the classic Windows console (powershell.exe or cmd.exe started on their own), the boxes and frames that `acde new` and other prompts draw use ASCII characters (`+`, `-`, `|`); Windows Terminal and the VS Code terminal show line-drawing ones. Both work the same; Windows Terminal is recommended.

`irm | iex` cannot pass parameters. Set environment variables before it, or run the script as a script block to pass its parameters `-Version` and `-NoModifyPath`:

```powershell
$env:ACDEV_VERSION = 'X.Y.Z'; $env:ACDEV_NO_MODIFY_PATH = '1'
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex

& ([scriptblock]::Create((irm https://dl.0x00.community/agentcomputer/acdev/install.ps1))) -Version X.Y.Z -NoModifyPath
```

## With npm

Where tools are installed with npm (a CI image, a container, a machine set up by a script that already uses npm), install acde from the npm registry instead of running the installer:

```sh
npm install -g @dopame/acdev
```

This needs Node.js 22.3 or later: the `acde` command npm puts on PATH starts with Node.js. It installs `@dopame/acdev` and, through it, the package for this platform (`@dopame/acdev-linux-x64`, `@dopame/acdev-darwin-arm64`, `@dopame/acdev-darwin-x64` or `@dopame/acdev-win32-x64`), which holds acde and the runtime binary laid out as the installer lays them out, so acde finds the runtime next to it and `acde doctor` checks it the same way. The platforms are the ones above; npm skips the packages of the others. The versions are those of the installer's releases: `npm install -g @dopame/acdev@X.Y.Z` installs that one, and running the command again upgrades acde and the runtime together. No shell startup file is changed; acde is wherever npm puts global commands (`npm prefix -g`). To remove it: `npm uninstall -g @dopame/acdev`.

The installer below is still the way for a machine without npm, and the one the rest of these pages assume (`~/.acdev`, the PATH lines, the upgrade notes).

## Installer options

Both installers take the same options, each in its own form:

| Option | `install.sh` | `install.ps1` |
| --- | --- | --- |
| Install a specific version (and its runtime) | `--version X.Y.Z` | `-Version X.Y.Z` or `ACDEV_VERSION` |
| Leave startup files / the user `Path` alone | `--no-modify-path` | `-NoModifyPath` or `ACDEV_NO_MODIFY_PATH` set to any value |
| Install somewhere else than `~/.acdev` | `ACDEV_INSTALL` | `ACDEV_INSTALL` |

In PowerShell, environment variables set this way stay set in that terminal; remove them afterwards (`Remove-Item Env:ACDEV_VERSION`) if a later install should take the defaults.

## Verify

> **Open a new terminal first.** The installer changes `PATH` only for terminals opened after it, so in the terminal you installed from, `acde` is `command not found`. To use that terminal anyway, run the last line the installer printed (`export PATH=…`, or `$env:Path = …` in PowerShell).

In the new terminal, run:

```sh
acde doctor
```

It checks what `acde dev` and `acde test` need: acde on PATH, Bun and Node.js, acdev-win and acdev-vm (where each comes from, its version and contract level), the GPU acdev-win picks, and more. Each line begins `ok`, `warn`, `error` or `skip`, a line beginning `fix:` follows each problem, and the last line says whether everything is there. See [Check the setup](../guide/doctor.md).

`acde --version` prints just the versions: acde, the SDK and contract level it was built with, and the acdev-win and acdev-vm it finds, each with its version line and where it came from, or why it found none.

## The runtime

`acde dev` and `acde test` run your app in acdev-win, the window emulator. It is a binary that ships in an npm platform package, `@dopame/acdev-win-<platform>` (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64` or `win32-x64`), of the same version as acde; installing acde installs the one for your machine. `acde vm` uses the VM emulator, acdev-vm, from `@dopame/acdev-vm-<platform>`, which you add only when you use the VM.

acde finds each binary in this order:

1. the argument: `--acdev-win PATH` (or `--acdev-vm PATH`) on the command that runs it; the path is not looked up on PATH;
2. the platform package next to acde: in the project's `node_modules` when acde is a dependency of the project, else next to the global acde.

Before it starts a binary, acde asks it for its `--version` line and checks it: a binary from a package must be acde's own version; one given by argument may be any version that speaks acde's protocol; both must run the app's contract level and be built for this machine. The answer is kept per binary (its path, modification time and size), so a binary that does not change is asked once. When a binary is missing or does not pass, acde stops before it builds anything and says what to do, naming only the kind that is missing, for example `npm install -D @dopame/acdev-win-darwin-arm64@1.3.0` in a project, or `npm install -g acde@1.3.0 @dopame/acdev-win-darwin-arm64@1.3.0` for a global acde. `acde --version` shows which binary of each kind it finds, and `acde doctor` checks that they run here.

To run a binary you built yourself (`cargo build --release` in an acdev checkout makes `target/release/acdev-win`), pass it: `acde dev --acdev-win ~/acdev/target/release/acdev-win`. acde running from its own source checkout has no platform packages, so there it always needs `--acdev-win`.

The runtime renders pages on the GPU and wants a working one (Metal on macOS, DirectX 12 on Windows, Vulkan on Linux). On Linux that means the hardware Vulkan driver of the machine's GPU (Mesa: `vulkan-intel` or `vulkan-radeon` on Arch, `mesa-vulkan-drivers` on Debian, Ubuntu and Fedora; NVIDIA: the vendor's driver). A software Vulkan driver (lavapipe, `llvmpipe` in `vulkaninfo`) is used only when no GPU driver is there: pages then render on the CPU and animate slowly, one without 16-bit float shaders may show the preview blank, and `acde doctor` warns about it (a warning, not an error). On such a machine, test the DOM and APIs (`acde inspect`, `acde eval`, `acde test` without screenshots) and take screenshots on a machine with a GPU. In WSL the GPU's Vulkan driver is Dozen (Vulkan on Direct3D 12), which is not a conformant driver, so it is passed over for the software one unless `WGPU_ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER=1` is set. With no driver at all `acde dev` fails at startup with a log line that begins `web layer unavailable:` and says `no usable Vulkan driver was found: install the GPU's Vulkan driver …`: install the driver and check that `vulkaninfo --summary` lists the GPU. `acde doctor` shows the same line as an error of its `gpu` check before you start anything.

### Install the Dopame desktop

On its own, `acde dev` runs only your app. To run it inside Dopame's desktop (`acde dev --desktop dopame`, `acde test --desktop dopame`), acde needs the `dopame` desktop package. acde does not download it, and it is not published on the download site. `--desktop` takes either the id of an installed desktop package or a desktop project directory:

- with a Dopame checkout, install it once with `acde install` in that checkout; it goes into the package directory `$XDG_DATA_HOME/acde/packages` (by default `~/.local/share/acde/packages`; on Windows `%USERPROFILE%\.local\share\acde\packages`), and `--desktop dopame` finds it there;
- or pass the checkout itself: `acde dev --desktop <path to the Dopame checkout>`;
- if you were given a built `dopame/` package directory, copy it into the package directory as `dopame/`.

Then, in your project:

```sh
acde dev --desktop dopame
```

Your app is in the desktop's app list; open it from there. The desktop's assistant needs a program that is not part of this download, so the output has a warning about it (`no assistant`); everything else works. For where the runtime looks for packages, see [Local install](../guide/install.md#package-lookup).

## Upgrade and uninstall

To upgrade, run the install command again; it upgrades the runtime too. Each version is installed in `~/.acdev/versions/<version>`, with its runtime in its `libexec`, and `~/.acdev/current` points to the one in use. The installer keeps the version it installs and the one it replaces, and removes older ones (about 100 MB each); a version a running program still uses (an `acde dev` started from it) stays until the next install.

`acde uninstall` removes installed apps and desktops, not acde itself (see [Local install](../guide/install.md#uninstall)). To uninstall acde, run `acde skills remove` if you installed the skill, delete `~/.acdev`, and remove the `# acde` lines the installer added to your shells' startup files (it listed them); on Windows remove `%USERPROFILE%\.acdev\current\bin` from your user `Path` and the user variable `ACDEV_INSTALL`.

acde and the runtime keep data outside the install directory. Delete these too to remove everything; otherwise a later install finds the old apps, desktops and their data again. The same paths are used on macOS; on Windows, without `XDG_*` variables, they are under `%USERPROFILE%` with the same names (`%USERPROFILE%\.local\share\acde` and so on):

| Directory | What is in it |
| --- | --- |
| `$XDG_DATA_HOME/acde` (`~/.local/share/acde`) | Installed apps and desktops (`packages/`), the apps' backend data (`apps/<id>/`), storage (`storage/app-<id>/`, `storage/desktop-<id>/`) and private files (`files/<id>/`), the skill install record (`skills.json`) |
| `$XDG_STATE_HOME/acde` (`~/.local/state/acde`) | Window positions, folder grants (`grants/<id>.json`), the last desktop, and other session state |
| `$XDG_CONFIG_HOME/acde` (`~/.config/acde`) | Approval decisions (`permissions.json`) |
| `$XDG_CONFIG_HOME/acde-mimeapps.list` and `$XDG_CONFIG_HOME/acde-extensions.list` (`~/.config/…`) | The default app chosen for a file type or extension |
| `$XDG_CACHE_HOME/acde` (`~/.cache/acde`) | Caches (only when `XDG_RUNTIME_DIR` is not set) |
| `acde/devtools` under `~/Library/Caches` (macOS), `%LOCALAPPDATA%` (Windows) or `$XDG_CACHE_HOME` (`~/.cache`, Linux) | The browser profile that `acde devtools` and F12 open DevTools in |

On Windows, reinstalling the same version while `acde dev` runs moves the files in use aside (`versions/<version>.old-…`); the installer says so, and removes them the next time it runs.
