# Install

The installer sets up acdev (the CLI, the project templates, and the SDK) together with the runtime it pairs with, which runs your apps. The installer needs no npm and no root. See [The runtime](#the-runtime).

## With a coding agent

Give your agent this prompt:

```text
Install acdev CES 1.2.3-ces.11 on this machine with `curl -fsSL https://dl.0x00.community/ces/acdev/ces-11/install.sh | sh` (on Windows, in PowerShell: `irm https://dl.0x00.community/ces/acdev/ces-11/install.ps1 | iex`), then run `acdev skills install` for yourself and `acdev doctor`, and report what is ready and what is missing.
```

The installer is this CES release's own (each CES release has its own under `https://dl.0x00.community/ces/acdev/ces-N/`); `https://dl.0x00.community/acdev/install.sh` installs the newest acdev release, which is not a CES build. See [Coding agents](../guide/agents.md).

## Requirements

acdev runs on a JavaScript runtime you already have. Either one works:

- [Bun](https://bun.sh) 1.4 or later
- [Node.js](https://nodejs.org) 22.3 or later

If you have both, acdev uses Bun. The install script doesn't install either of them for you.

`acdev test` (end-to-end tests) runs on Bun only. With only Node.js, every other command works.

## Supported platforms

| System | CPU |
| --- | --- |
| macOS | Apple silicon (arm64), Intel (x86_64) |
| Linux | x86_64 |
| Windows | x64 |

acdev itself is JavaScript; these are the platforms the runtime is built for (`aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-unknown-linux-gnu`, `x86_64-pc-windows-msvc`), and the installer stops with this list on any other. The Windows installer is x64 only. What the runtime can do differs somewhat between them; see [Platform support](../reference/platforms.md).

## macOS / Linux

```sh
curl -fsSL https://dl.0x00.community/ces/acdev/ces-11/install.sh | sh
```

This installs into `~/.acdev` (change it with `ACDEV_INSTALL`) and adds `~/.acdev/bin` to PATH in the startup files of every shell on the machine, once each, and lists them: `~/.profile` (sh, dash, ksh and login shells), `~/.bashrc` and an existing `~/.bash_profile` or `~/.bash_login` (bash), `~/.zshrc` and `~/.zprofile` (zsh), `~/.config/fish/conf.d/acdev.fish` (fish), `~/.cshrc` and an existing `~/.tcshrc` (csh, tcsh), and nushell's `env.nu`. In the sh-family files the line adds `~/.acdev/bin` only when PATH doesn't have it yet, so a shell that reads several of them (a login zsh reads `.zprofile` and `.zshrc`) has it once; an unguarded line from an earlier install is replaced in place. Before each download it prints the file's name and size; in a terminal it shows a progress bar; after each one, and also when its output is captured (a coding agent, CI), it prints the file's size and that its SHA-256 matches. A download that stalls (under 1 KB/s for 30 seconds) is retried twice, then the installer stops and installs nothing.

To leave your startup files alone:

```sh
curl -fsSL https://dl.0x00.community/ces/acdev/ces-11/install.sh | sh -s -- --no-modify-path
```

To install a specific version: `sh -s -- --version X.Y.Z`.

## Windows

In PowerShell:

```powershell
irm https://dl.0x00.community/ces/acdev/ces-11/install.ps1 | iex
```

This installs into `%USERPROFILE%\.acdev` and adds it to your user `Path`. Like the macOS / Linux installer, it shows each download's progress (size, speed, time left) in a terminal, prints the size and SHA-256 check of each file, and gives up on a download that receives nothing for 30 seconds after three tries. If you turned progress off (`$ProgressPreference = 'SilentlyContinue'`), it stays off.

In the classic Windows console (powershell.exe or cmd.exe started on their own), the boxes and frames that `acdev new` and other prompts draw use ASCII characters (`+`, `-`, `|`); Windows Terminal and the VS Code terminal show line-drawing ones. Both work the same; Windows Terminal is recommended.

`irm | iex` cannot pass parameters. Set environment variables before it, or run the script as a script block to pass its parameters `-Version` and `-NoModifyPath`:

```powershell
$env:ACDEV_VERSION = 'X.Y.Z'; $env:ACDEV_NO_MODIFY_PATH = '1'
irm https://dl.0x00.community/ces/acdev/ces-11/install.ps1 | iex

& ([scriptblock]::Create((irm https://dl.0x00.community/ces/acdev/ces-11/install.ps1))) -Version X.Y.Z -NoModifyPath
```

## With npm

Where tools are installed with npm (a CI image, a container, a machine set up by a script that already uses npm), install acdev from the npm registry instead of running the installer:

```sh
npm install -g @dopame/acdev
```

This needs Node.js 22.3 or later: the `acdev` command npm puts on PATH starts with Node.js. It installs `@dopame/acdev` and, through it, the package for this platform (`@dopame/acdev-linux-x64`, `@dopame/acdev-darwin-arm64`, `@dopame/acdev-darwin-x64` or `@dopame/acdev-win32-x64`), which holds acdev and the runtime binary laid out as the installer lays them out, so acdev finds the runtime next to it and `acdev doctor` checks it the same way. The platforms are the ones above; npm skips the packages of the others. The versions are those of the installer's releases: `npm install -g @dopame/acdev@X.Y.Z` installs that one, and running the command again upgrades acdev and the runtime together. No shell startup file is changed; acdev is wherever npm puts global commands (`npm prefix -g`). To remove it: `npm uninstall -g @dopame/acdev`.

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

> **Open a new terminal first.** The installer changes `PATH` only for terminals opened after it, so in the terminal you installed from, `acdev` is `command not found`. To use that terminal anyway, run the last line the installer printed (`export PATH=…`, or `$env:Path = …` in PowerShell).

In the new terminal, run:

```sh
acdev doctor
```

It checks what `acdev dev` and `acdev test` need: acdev on PATH, Bun and Node.js, the runtime (found, runs, pairs with this acdev, and its own check of its files and the GPU, on which it draws a test frame), and more. Each line begins `ok`, `warn`, `error` or `skip`, a line beginning `fix:` follows each problem, and the last line says whether everything is there. See [Check the setup](../guide/doctor.md).

`acdev --version` prints just the versions: acdev, the SDK and contract level it was built with, and the runtime it found with its version and contract level.

## The runtime

`acdev dev` and `acdev test` run your app in the runtime. The installer puts the runtime release that this acdev pairs with next to it, as the binary `libexec/acdev` (`acdev.exe` on Windows), checked against the release's `SHA256SUMS`. The pairing is recorded with each acdev release, so installing a specific version of acdev (the installer's `--version X.Y.Z`, or `-Version X.Y.Z` on Windows) installs the runtime that version pairs with. If the runtime cannot be installed (no build for your platform, a failed download or checksum), the installer installs nothing and keeps what you had.

acdev looks for the runtime in this order:

1. `ACDEV_RUNTIME`: the path of a runtime binary; it is not looked up on PATH, and when the file is not there acdev stops with an error;
2. the runtime the installer put next to acdev, `libexec/acdev` of the install.

There is no other place: acdev does not look for a runtime built in a source checkout next to it, even when acdev itself runs from source; set `ACDEV_RUNTIME` to use one.

When neither is there, `acdev dev` stops and says so (`acdev dev needs the Dopame runtime (libexec/acdev of an install) and found none: …`), and `acdev doctor` says where it looked and what to do.

The runtime renders pages on the GPU and wants a working one (Metal on macOS, DirectX 12 on Windows, Vulkan on Linux). On Linux that means the hardware Vulkan driver of the machine's GPU (Mesa: `vulkan-intel` or `vulkan-radeon` on Arch, `mesa-vulkan-drivers` on Debian, Ubuntu and Fedora; NVIDIA: the vendor's driver). A software Vulkan driver (lavapipe, `llvmpipe` in `vulkaninfo`) is used only when no GPU driver is there: pages then render on the CPU and animate slowly, and `acdev doctor` warns about it. In WSL the GPU's Vulkan driver is Dozen (Vulkan on Direct3D 12), which is not a conformant driver, so it is passed over for the software one unless `WGPU_ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER=1` is set. With no driver at all `acdev dev` fails at startup with a log line that begins `web layer unavailable:` and says `no usable Vulkan driver was found: install the GPU's Vulkan driver …`: install the driver and check that `vulkaninfo --summary` lists the GPU. `acdev doctor` shows the same line as an error of its `gpu` check before you start anything.

### Install the runtime by hand

Use this only when the installer cannot set up the runtime, for example without access to `https://dl.0x00.community/` from the machine. The result is the runtime binary, `acdev` (`acdev.exe` on Windows); set `ACDEV_RUNTIME` to its path (`~/.acdev-runtime/acdev` in the commands below). The runtime is released together with acdev; this CES release's files are in `https://dl.0x00.community/ces/acdev/ces-11/`. A release has:

| File | What it is |
| --- | --- |
| `acdevrt-aarch64-apple-darwin.tar.xz` | The runtime for macOS on Apple silicon |
| `acdevrt-x86_64-apple-darwin.tar.xz` | The runtime for macOS on Intel |
| `acdevrt-x86_64-unknown-linux-gnu.tar.zst` | The runtime for Linux x86_64 |
| `acdevrt-x86_64-pc-windows-msvc.tar.gz` | The runtime for Windows x64 |
| `acdevtools-<triple>.tar.zst` on Linux (`.tar.xz` on macOS, `.tar.gz` on Windows) | `acdevtool`, a helper of `acdev vm` |
| `acdev-guest-<version>.tar.gz` | acdevd, the device daemon `acdev vm` puts in the guest, for x86_64 and aarch64 |
| `acdev-<version>.tar.gz` | acdev itself (what the installer puts in `~/.acdev`) |
| `acde-api-<version>.tar.gz` | The SDK, `@acde/api`, that projects install as a dev dependency (see [Project layout](project.md#sdk)); not needed to run the runtime |
| `SHA256SUMS` | Checksums of the files above |

Each runtime archive holds only the runtime binary, `acdev` (`acdev.exe` on Windows).

Download the archive for your platform and `SHA256SUMS`, check it and extract it. On Linux, extracting the `.tar.zst` needs `zstd` (the `zstd` package).

On macOS or Linux, paste the lines below, with `target` set for your platform (the parentheses keep your terminal in its current directory): `aarch64-apple-darwin` on Apple silicon, `x86_64-apple-darwin` on an Intel Mac, `x86_64-unknown-linux-gnu` on Linux; on Linux also set `ext=zst`.

```sh
(
target=aarch64-apple-darwin
ext=xz
base=https://dl.0x00.community/ces/acdev/ces-11
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
mkdir -p ~/.acdev-runtime && cd ~/.acdev-runtime
curl -fsSLO "$base/acdevrt-$target.tar.$ext" -O "$base/SHA256SUMS"
grep -E " acdevrt-$target\.tar\.$ext\$" SHA256SUMS | sha256 -c - &&
  if [ "$ext" = zst ]; then zstd -dc "acdevrt-$target.tar.zst" | tar -xf -; else tar -xJf "acdevrt-$target.tar.xz"; fi
)
```

The check (`sha256sum` on Linux, `shasum -a 256` on macOS, which has no `sha256sum`) prints `OK`; if it doesn't, nothing is extracted. Then point acdev at it: add this line to your shell's startup file, and run it in the current terminal too:

```sh
export ACDEV_RUNTIME="$HOME/.acdev-runtime/acdev"
```

On Windows, in PowerShell:

```powershell
& {
  $ProgressPreference = 'SilentlyContinue'
  $base = 'https://dl.0x00.community/ces/acdev/ces-11'
  $dir = "$env:USERPROFILE\.acdev-runtime"
  New-Item -ItemType Directory -Force $dir | Out-Null
  $files = @('acdevrt-x86_64-pc-windows-msvc.tar.gz')
  foreach ($f in $files + 'SHA256SUMS') { Invoke-WebRequest "$base/$f" -OutFile "$dir\$f" }
  $sums = Get-Content "$dir\SHA256SUMS"
  foreach ($f in $files) {
    $want = (($sums | Where-Object { $_ -like "* $f" }) -split ' ')[0]
    if ((Get-FileHash "$dir\$f").Hash -ne $want) { throw "checksum mismatch: $f" }
  }
  tar -xzf "$dir\acdevrt-x86_64-pc-windows-msvc.tar.gz" -C $dir
  [Environment]::SetEnvironmentVariable('ACDEV_RUNTIME', "$dir\acdev.exe", 'User')
  $env:ACDEV_RUNTIME = "$dir\acdev.exe"
}
```

This sets `ACDEV_RUNTIME` for your user and for the current terminal.

To upgrade the runtime, run the same commands again. Check that it works with a new project:

```sh
acdev new hello --template html --yes
cd hello
acdev dev
```

### Install the Dopame desktop

On its own, `acdev dev` runs only your app. To run it inside Dopame's desktop (`acdev dev --desktop dopame`, `acdev test --desktop dopame`), acdev needs the `dopame` desktop package. acdev does not download it, and it is not published on the download site. `--desktop` takes either the id of an installed desktop package or a desktop project directory:

- with a Dopame checkout, install it once with `acdev install` in that checkout; it goes into the package directory `$XDG_DATA_HOME/acde/packages` (by default `~/.local/share/acde/packages`; on Windows `%USERPROFILE%\.local\share\acde\packages`), and `--desktop dopame` finds it there;
- or pass the checkout itself: `acdev dev --desktop <path to the Dopame checkout>`;
- if you were given a built `dopame/` package directory, copy it into the package directory as `dopame/`.

Then, in your project:

```sh
acdev dev --desktop dopame
```

Your app is in the desktop's app list; open it from there. The desktop's assistant needs a program that is not part of this download, so the output has a warning about it (`no assistant`); everything else works. For where the runtime looks for packages, see [Local install](../guide/install.md#package-lookup).

## Upgrade and uninstall

To upgrade, run `acdev update`. It finds the newest release of this acdev's channel (a CES build `1.2.3-ces.N` looks for `ces-N+1`, `ces-N+2`, … until one is not there; any other build reads the download site's `latest.json`), downloads that release's installer, checks it against the checksum the release's manifest names, and runs it only when they match; it asks first unless `--yes` is given, and without a terminal and without `--yes` it does nothing (exit code 3). `acdev update --check` only says whether a newer release is out: exit code 4 when one is, 0 when this is the newest. `acdev update ces-N` (or `X.Y.Z` outside CES) installs that release; it never moves a CES build to a release that is not CES, or the other way. An acdev installed with npm is updated with `npm install -g @dopame/acdev@<version>`; one run from a checkout, or with `ACDEV_RUNTIME` set, is not changed (update the checkout with git).

Releases before ces-9 name no installer checksum, so `acdev update` does not update to them, and the first update it makes is from ces-9 to a later release. From ces-8 or older, install ces-9 by hand once with its install command.

`acdev dev`, `acdev build` and `acdev install` print one line on stderr, at most once a day, when a newer acdev is out (`acdev: acdev <version> (<tag>) is out; this is <version>. run acdev update`); they never install anything. They do not check under CI (`CI` set), with `ACDEV_NO_UPDATE_CHECK=1`, or when stderr is not a terminal; when they last checked is in `$XDG_DATA_HOME/acdev/update-check.json` (`~/.local/share/acdev/`).

Running the install command again also upgrades; it upgrades the runtime too. Each version is installed in `~/.acdev/versions/<version>`, with its runtime in its `libexec`, and `~/.acdev/current` points to the one in use. The installer keeps the version it installs and the one it replaces, and removes older ones (about 100 MB each); a version a running program still uses (an `acdev dev` started from it) stays until the next install.

`acdev uninstall` removes installed apps and desktops, not acdev itself (see [Local install](../guide/install.md#uninstall)). To uninstall acdev, run `acdev skills remove` if you installed the skill, delete `~/.acdev`, and remove the `# acdev` lines the installer added to your shells' startup files (it listed them); on Windows remove `%USERPROFILE%\.acdev\current\bin` from your user `Path` and the user variable `ACDEV_INSTALL`. If you installed the runtime by hand or the desktop as above, also delete `~/.acdev-runtime` and remove the `ACDEV_RUNTIME` line.

acdev and the runtime keep data outside the install directory. Delete these too to remove everything; otherwise a later install finds the old apps, desktops and their data again. The same paths are used on macOS; on Windows, without `XDG_*` variables, they are under `%USERPROFILE%` with the same names (`%USERPROFILE%\.local\share\acdev` and so on):

| Directory | What is in it |
| --- | --- |
| `$XDG_DATA_HOME/acde` (`~/.local/share/acde`) | Installed apps and desktops (`packages/`), the apps' backend data (`apps/<id>/`), storage (`storage/app-<id>/`, `storage/desktop-<id>/`) and private files (`files/<id>/`), the skill install record (`skills.json`) |
| `$XDG_STATE_HOME/acde` (`~/.local/state/acde`) | Window positions, folder grants (`grants/<id>.json`), the last desktop, and other session state |
| `$XDG_CONFIG_HOME/acde` (`~/.config/acde`) | Approval decisions (`permissions.json`) |
| `$XDG_CONFIG_HOME/acde-mimeapps.list` and `$XDG_CONFIG_HOME/acde-extensions.list` (`~/.config/…`) | The default app chosen for a file type or extension |
| `$XDG_CACHE_HOME/acde` (`~/.cache/acde`) | Caches (only when `XDG_RUNTIME_DIR` is not set) |
| `acde/devtools` under `~/Library/Caches` (macOS), `%LOCALAPPDATA%` (Windows) or `$XDG_CACHE_HOME` (`~/.cache`, Linux) | The browser profile that `acdev devtools` and F12 open DevTools in |

On Windows, reinstalling the same version while `acdev dev` runs moves the files in use aside (`versions/<version>.old-…`); the installer says so, and removes them the next time it runs.
