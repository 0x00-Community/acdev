# Install

The installer sets up acdev (the CLI, the project templates, and the SDK) together with the runtime it pairs with, which runs your apps. The installer needs no npm and no root. See [The runtime](#the-runtime).

## With a coding agent

Give your agent this prompt:

```text
Read https://dl.0x00.community/agentcomputer/acdev/install.md and follow it to set up acdev on this machine.
```

The agent installs the native CLI and paired runtime, checks their versions and runs a script.

## Requirements

The installer requires the normal operating system tools. On Linux, install zstd or use tar with zstd support.

## Supported platforms

macOS on Apple silicon and Intel, Linux on x86_64 and ARM64, and Windows x64.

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

In the classic Windows console (powershell.exe or cmd.exe started on their own), the boxes and frames that `acdev new` and other prompts draw use ASCII characters (`+`, `-`, `|`); Windows Terminal and the VS Code terminal show line-drawing ones. Both work the same; Windows Terminal is recommended.

`irm | iex` cannot pass parameters. Set environment variables before it, or run the script as a script block to pass its parameters `-Version` and `-NoModifyPath`:

```powershell
$env:ACDEV_VERSION = 'X.Y.Z'; $env:ACDEV_NO_MODIFY_PATH = '1'
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex

& ([scriptblock]::Create((irm https://dl.0x00.community/agentcomputer/acdev/install.ps1))) -Version X.Y.Z -NoModifyPath
```

## Installer options

Both installers take the same options, each in its own form:

| Option | `install.sh` | `install.ps1` |
| --- | --- | --- |
| Install a specific version (and its runtime) | `--version X.Y.Z` | `-Version X.Y.Z` or `ACDEV_VERSION` |
| Leave startup files / the user `Path` alone | `--no-modify-path` | `-NoModifyPath` or `ACDEV_NO_MODIFY_PATH` set to any value |
| Install somewhere else than `~/.acdev` | `ACDEV_INSTALL` | `ACDEV_INSTALL` |

In PowerShell, environment variables set this way stay set in that terminal; remove them afterwards (`Remove-Item Env:ACDEV_VERSION`) if a later install should take the defaults.

## Verify

Run `acdev help` and `acde --version`. To check the graphics environment, use `acdev runtime doctor`.

## The runtime

`acdev runtime` runs your app in the runtime (`acdev runtime app ./.acde` after `acdev build`). The installer puts the runtime release that this acdev pairs with next to it, as the binary `libexec/acde` (`acde.exe` on Windows), checked against the release's `SHA256SUMS`. The pairing is recorded with each acdev release, so installing a specific version of acdev (the installer's `--version X.Y.Z`, or `-Version X.Y.Z` on Windows) installs the runtime that version pairs with. If the runtime cannot be installed (no build for your platform, a failed download or checksum), the installer installs nothing and keeps what you had.

acdev looks for the runtime in this order:

1. `ACDEV_RUNTIME`: the path of a runtime binary; it is not looked up on PATH, and when the file is not there acdev stops with an error;
2. the runtime the installer put next to acdev, `libexec/acde` of the install.

There is no other place: acdev does not look for a runtime built in a source checkout next to it, even when acdev itself runs from source; set `ACDEV_RUNTIME` to use one.

If the paired runtime is missing, rerun the installer or set `ACDEV_RUNTIME` to the matching executable.

The runtime renders pages on the GPU and wants a working one (Metal on macOS, DirectX 12 on Windows, Vulkan on Linux). On Linux that means the hardware Vulkan driver of the machine's GPU (Mesa: `vulkan-intel` or `vulkan-radeon` on Arch, `mesa-vulkan-drivers` on Debian, Ubuntu and Fedora; NVIDIA: the vendor's driver). A software Vulkan driver (lavapipe, `llvmpipe` in `vulkaninfo`) is used only when no GPU driver is there: pages then render on the CPU and animate slowly, and `acdev runtime doctor` warns about it. In WSL the GPU's Vulkan driver is Dozen (Vulkan on Direct3D 12), which is not a conformant driver, so it is passed over for the software one unless `WGPU_ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER=1` is set. With no driver at all the runtime fails at startup with a log line that begins `web layer unavailable:` and says `no usable Vulkan driver was found: install the GPU's Vulkan driver …`: install the driver and check that `vulkaninfo --summary` lists the GPU. `acdev runtime doctor` shows the same line as an error of its `gpu` check before you start anything. When the Vulkan loader itself (`libvulkan.so.1`) does not load, the `gpu` error carries a fix that says so: install it (`vulkan-icd-loader` on Arch, `libvulkan1` on Debian and Ubuntu) or add its directory to `LD_LIBRARY_PATH`, and set `VK_DRIVER_FILES` to the driver's ICD file when the driver is outside the system paths too. On Linux a host window also needs keyboard layout data (xkeyboard-config); without it the runtime stops before it opens the window, with an error that names xkeyboard-config and `XKB_CONFIG_ROOT`, and `acdev runtime doctor` reports it as an error of its `keyboard` check.

### Install the runtime by hand

Use this only when the installer cannot set up the runtime, for example without access to `https://dl.0x00.community/` from the machine. The result is the runtime binary, `acde` (`acde.exe` on Windows); set `ACDEV_RUNTIME` to its path (`~/.acdev-runtime/acde` in the commands below). The runtime is released together with acdev, in `https://dl.0x00.community/agentcomputer/acdev/<version>/`, and `https://dl.0x00.community/agentcomputer/acdev/latest` names the latest version. A release has:

| File | What it is |
| --- | --- |
| `acdevrt-aarch64-apple-darwin.tar.xz` | The runtime for macOS on Apple silicon |
| `acdevrt-x86_64-apple-darwin.tar.xz` | The runtime for macOS on Intel |
| `acdevrt-x86_64-unknown-linux-gnu.tar.zst` | The runtime for Linux x86_64 |
| `acdevrt-aarch64-unknown-linux-gnu.tar.zst` | The runtime for Linux ARM64 |
| `acdevrt-x86_64-pc-windows-msvc.tar.gz` | The runtime for Windows x64 |
| `acdev-guest-<version>.tar.gz` | Static guest `acdev` builds for x86_64 and aarch64, with `daemon` and `agent` |
| `acdev-<version>.tar.gz` | CLI resources and SDK (the installer adds the native programs from the platform archive) |
| `acde-api-<version>.tar.gz` | The SDK, `@acde/api`, that projects install as a dev dependency (see [Project layout](project.md#sdk)); not needed to run the runtime |
| `SHA256SUMS` | Checksums of the files above |

The installer also puts `acde` on PATH alongside `acdev`. Run a script with `acde run <file> [args...]`.

Each runtime archive holds the CLI and runtime, `acdev` and `acde` (both `.exe` on Windows). Keep the two files in the same directory.

Download the archive for your platform and `SHA256SUMS`, check it and extract it. On Linux, extracting the `.tar.zst` needs `zstd` (the `zstd` package).

On macOS or Linux, paste the lines below, with `target` set for your platform (the parentheses keep your terminal in its current directory): `aarch64-apple-darwin` on Apple silicon, `x86_64-apple-darwin` on an Intel Mac, `x86_64-unknown-linux-gnu` on Linux; on Linux also set `ext=zst`.

```sh
(
target=aarch64-apple-darwin
ext=xz
base=https://dl.0x00.community/agentcomputer/acdev
version=$(curl -fsSL "$base/latest" | tr -d ' \r\n')
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
mkdir -p ~/.acdev-runtime && cd ~/.acdev-runtime
curl -fsSLO "$base/$version/acdevrt-$target.tar.$ext" -O "$base/$version/SHA256SUMS"
grep -E " acdevrt-$target\.tar\.$ext\$" SHA256SUMS | sha256 -c - &&
  if [ "$ext" = zst ]; then zstd -dc "acdevrt-$target.tar.zst" | tar -xf -; else tar -xJf "acdevrt-$target.tar.xz"; fi
)
```

The check (`sha256sum` on Linux, `shasum -a 256` on macOS, which has no `sha256sum`) prints `OK`; if it doesn't, nothing is extracted. Then point acdev at it: add this line to your shell's startup file, and run it in the current terminal too:

```sh
export ACDEV_RUNTIME="$HOME/.acdev-runtime/acde"
```

On Windows, in PowerShell:

```powershell
& {
  $ProgressPreference = 'SilentlyContinue'
  $base = 'https://dl.0x00.community/agentcomputer/acdev'
  $version = (Invoke-RestMethod "$base/latest").Trim()
  $dir = "$env:USERPROFILE\.acdev-runtime"
  New-Item -ItemType Directory -Force $dir | Out-Null
  $files = @('acdevrt-x86_64-pc-windows-msvc.tar.gz')
  foreach ($f in $files + 'SHA256SUMS') { Invoke-WebRequest "$base/$version/$f" -OutFile "$dir\$f" }
  $sums = Get-Content "$dir\SHA256SUMS"
  foreach ($f in $files) {
    $want = (($sums | Where-Object { $_ -like "* $f" }) -split ' ')[0]
    if ((Get-FileHash "$dir\$f").Hash -ne $want) { throw "checksum mismatch: $f" }
  }
  tar -xzf "$dir\acdevrt-x86_64-pc-windows-msvc.tar.gz" -C $dir
  [Environment]::SetEnvironmentVariable('ACDEV_RUNTIME', "$dir\acde.exe", 'User')
  $env:ACDEV_RUNTIME = "$dir\acde.exe"
}
```

This sets `ACDEV_RUNTIME` for your user and for the current terminal.

To upgrade the runtime, run the same commands again. Check that it works with a new project:

```sh
acdev new hello --template html --yes
cd hello
acdev build
acdev runtime app ./.acde
```

### Install the Dopame desktop

On its own, `acdev runtime app` runs only your app. To run it inside Dopame's desktop, you need the `dopame` desktop package. acdev does not download it, and it is not published on the download site. In acdev 2.x (2.1.1) packages are installed by copying them into the package directory `$XDG_DATA_HOME/acde/packages` (by default `~/.local/share/acde/packages`; on Windows `%USERPROFILE%\.local\share\acde\packages`). If you were given a built `dopame/` package directory, copy it there as `dopame/` and run `acdev runtime desktop dopame` (the argument is an installed desktop's id, or a path to a built desktop that starts with `.` or `/`). Copy your app's built `.acde/` there too, as a directory named after the app's id.

In acdev 1.x, `acdev install` in the Dopame checkout installed the desktop there, and `acdev dev --desktop dopame` (or `--desktop <path to the checkout>`) ran your project inside it.

Your app is in the desktop's app list; open it from there. The desktop's assistant needs a program that is not part of this download, so the output has a warning about it (`no assistant`); everything else works. For where the runtime looks for packages, see [Local install](../guide/install.md#package-lookup).

## Upgrade and uninstall

To upgrade, run the install command again; it upgrades the runtime too. Each version is installed in `~/.acdev/versions/<version>`, with its runtime in its `libexec`, and `~/.acdev/current` points to the one in use. The installer keeps the version it installs and the one it replaces, and removes older ones (about 100 MB each); a version a running program still uses (a runtime started from it) stays until the next install.

To uninstall acdev (acdev 1.x: run `acdev skills remove` first if you installed the skill), delete `~/.acdev`, and remove the `# acdev` lines the installer added to your shells' startup files (it listed them); on Windows remove `%USERPROFILE%\.acdev\current\bin` from your user `Path` and the user variable `ACDEV_INSTALL`. If you installed the runtime by hand or the desktop as above, also delete `~/.acdev-runtime` and remove the `ACDEV_RUNTIME` line.

acdev and the runtime keep data outside the install directory. Delete these too to remove everything; otherwise a later install finds the old apps, desktops and their data again. The same paths are used on macOS; on Windows, without `XDG_*` variables, they are under `%USERPROFILE%` with the same names (`%USERPROFILE%\.local\share\acdev` and so on):

| Directory | What is in it |
| --- | --- |
| `$XDG_DATA_HOME/acde` (`~/.local/share/acde`) | Installed apps and desktops (`packages/`), the apps' backend data (`apps/<id>/`), storage (`storage/app-<id>/`, `storage/desktop-<id>/`) and private files (`files/<id>/`), the skill install record (`skills.json`) |
| `$XDG_STATE_HOME/acde` (`~/.local/state/acde`) | Window positions, folder grants (`grants/<id>.json`), the last desktop, and other session state |
| `$XDG_CONFIG_HOME/acde` (`~/.config/acde`) | Approval decisions (`permissions.json`) |
| `$XDG_CONFIG_HOME/acde-mimeapps.list` and `$XDG_CONFIG_HOME/acde-extensions.list` (`~/.config/…`) | The default app chosen for a file type or extension |
| `$XDG_CACHE_HOME/acde` (`~/.cache/acde`) | Caches (only when `XDG_RUNTIME_DIR` is not set) |
| `acde/devtools` under `~/Library/Caches` (macOS), `%LOCALAPPDATA%` (Windows) or `$XDG_CACHE_HOME` (`~/.cache`, Linux) | The browser profile that 1.x `acdev devtools` and F12 opened DevTools in |

On Windows, reinstalling the same version while the runtime runs moves the files in use aside (`versions/<version>.old-…`); the installer says so, and removes them the next time it runs.
