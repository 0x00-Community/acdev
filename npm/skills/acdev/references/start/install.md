# Install

acde is the npm package `acde`. Installing it also installs acdev-win, the runtime that runs your apps, as the npm platform package for your machine. The install scripts below do only that: they run `npm install -g acde`, and install Node.js first if it is missing. They download no other files, need no root, and change no shell startup file. See [The runtime](#the-runtime).

## With a coding agent

Give your agent this prompt:

```text
Read https://dl.0x00.community/agentcomputer/acdev/install.md and follow it to set up acde on this machine.
```

The page it reads tells it to run the install script below, install the acdev skill for itself, and report what is ready. See [Coding agents](../guide/agents.md).

## Requirements

acde runs on [Node.js](https://nodejs.org) 22.3 or later, which brings npm. [Bun](https://bun.sh) 1.4 or later runs it too (`bunx acde`). `acde dev`, `acde build` and `acde install` run again on the project's own runtime when it is the other one: Bun when the project's package manager is bun, else Node.js. `acde test` (end-to-end tests) runs on Bun only. With only Node.js, every other command works.

## Supported platforms

| System | CPU | Platform package |
| --- | --- | --- |
| macOS | Apple silicon (arm64), Intel (x86_64) | `@dopame/acdev-win-darwin-arm64`, `@dopame/acdev-win-darwin-x64` |
| Linux | x86_64, arm64 | `@dopame/acdev-win-linux-x64`, `@dopame/acdev-win-linux-arm64` |
| Windows | x64 | `@dopame/acdev-win-win32-x64` |

acde itself is JavaScript and installs anywhere Node.js runs; acdev-win is built for these platforms, and npm installs only the package for yours. What the runtime can do differs somewhat between them; see [Platform support](../reference/platforms.md).

## With npm

With Node.js 22.3 or later:

```sh
npm install -g acde
```

`npm install -g acde@X.Y.Z` installs a specific version; running it again upgrades acde and acdev-win together. acde is wherever npm puts global commands (`npm prefix -g`). In a project you can also add it as a dev dependency (`npm install -D acde`) and run it as `npx acde`.

The packages `@dopame/acdev` and `@dopame/acde` are older releases of this command line and are deprecated. Both install a command named `acde` too, so npm refuses to install acde over them: remove them first with `npm uninstall -g @dopame/acdev @dopame/acde`.

## macOS / Linux

```sh
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
```

The script:

1. checks for npm with Node.js 22.3 or later;
2. if there is none, asks `Install Node.js 22.3 or newer now? (Y/n)` (on the terminal, also under `curl | sh`) and installs it: on macOS with Homebrew (`brew install node`; it does not install Homebrew), else, and when that fails, the Node.js LTS with [fnm](https://github.com/Schniz/fnm) in `~/.local/share/fnm`. On Linux it never uses sudo; when fnm cannot be installed it prints your distribution's command for you to run;
3. runs `npm install -g acde`. If npm's global directory is not writable (EACCES or EPERM, for example a system npm under `/usr`), it installs into `~/.local` instead (`npm install -g --prefix ~/.local acde`), without asking; any other npm error is shown as it is;
4. runs `acde --version` to check, and says which line to add to your shell's startup file when acde's directory (or fnm's Node.js) is not on PATH yet.

Each step prints one line beginning `acde-install:`. Without a terminal (a coding agent, CI) it asks nothing: with no Node.js it says what to install and exits with code 1, unless given `--yes`. Options, after `sh -s --`:

| Option | What it does |
| --- | --- |
| `-y`, `--yes` | Install Node.js without asking when it is missing |
| `--version X.Y.Z` | Install that version of acde instead of the latest |

```sh
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh -s -- --yes --version X.Y.Z
```

Exit codes: 0 installed; 1 nothing or not everything was installed (Node.js missing and not installed, a step failed); 2 a wrong option.

## Windows

In PowerShell:

```powershell
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex
```

It does the same as the macOS / Linux script: Node.js with winget (`winget install OpenJS.NodeJS.LTS`; without winget it points at the installer on nodejs.org), then `npm install -g acde`, into `%LOCALAPPDATA%\npm` when npm's global directory is not writable. `irm | iex` cannot pass parameters; to pass `-Yes` or `-Version`, run it as a script block:

```powershell
& ([scriptblock]::Create((irm https://dl.0x00.community/agentcomputer/acdev/install.ps1))) -Yes -Version X.Y.Z
```

In the classic Windows console (powershell.exe or cmd.exe started on their own), the boxes and frames that `acde new` and other prompts draw use ASCII characters (`+`, `-`, `|`); Windows Terminal and the VS Code terminal show line-drawing ones. Both work the same; Windows Terminal is recommended.

## Verify

> **Open a new terminal first** when the script installed Node.js or said to add a line to your startup file: until then, `acde` may be `command not found` in the terminal you installed from.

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

To upgrade, run `npm install -g acde` (or the install command) again; it upgrades acdev-win too, since the platform package has acde's version. `acde doctor --online` says when a newer acde is out.

`acde uninstall` removes installed apps and desktops, not acde itself (see [Local install](../guide/install.md#uninstall)). To uninstall acde, run `acde skills remove` if you installed the skill, then `npm uninstall -g acde` (add `--prefix ~/.local` if the install script put it there), and remove a PATH line you added for it.

acde and the runtime keep data outside the npm package. Delete these too to remove everything; otherwise a later install finds the old apps, desktops and their data again. The same paths are used on macOS; on Windows, without `XDG_*` variables, they are under `%USERPROFILE%` with the same names (`%USERPROFILE%\.local\share\acde` and so on):

| Directory | What is in it |
| --- | --- |
| `$XDG_DATA_HOME/acde` (`~/.local/share/acde`) | Installed apps and desktops (`packages/`), the apps' backend data (`apps/<id>/`), storage (`storage/app-<id>/`, `storage/desktop-<id>/`) and private files (`files/<id>/`), the skill install record (`skills.json`) |
| `$XDG_STATE_HOME/acde` (`~/.local/state/acde`) | Window positions, folder grants (`grants/<id>.json`), the last desktop, and other session state |
| `$XDG_CONFIG_HOME/acde` (`~/.config/acde`) | Approval decisions (`permissions.json`) |
| `$XDG_CONFIG_HOME/acde-mimeapps.list` and `$XDG_CONFIG_HOME/acde-extensions.list` (`~/.config/…`) | The default app chosen for a file type or extension |
| `$XDG_CACHE_HOME/acde` (`~/.cache/acde`) | Caches (only when `XDG_RUNTIME_DIR` is not set) |
| `acde/devtools` under `~/Library/Caches` (macOS), `%LOCALAPPDATA%` (Windows) or `$XDG_CACHE_HOME` (`~/.cache`, Linux) | The browser profile that `acde devtools` and F12 open DevTools in |
