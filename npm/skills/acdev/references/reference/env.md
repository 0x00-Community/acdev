# Environment variables

## acde

| Variable | Effect |
| --- | --- |
| `ACDEV_INSTALL` | Install directory, default `~/.acdev` |
| `ACDEV_SDK` | The SDK directory `acde new` and `acde sdk update` copy into the project's `.acde-sdk/`; default the one that comes with acde |
| `ACDEV_VM_DIR` | Where `acde vm` keeps the guest: images, the overlay disk, sockets, logs; default `~/.local/share/acdev/vm` |
| `ACDEV_VM_TRANSPORT` | How `acde vm start` reaches acdevd in the guest: `vsock` (default on Linux), `tcp` (a forwarded port on 127.0.0.1, default on macOS and Windows) or `unix` (a forwarded Unix socket in the VM directory; only when set, and it needs a QEMU with `hostfwd=unix` support (merged upstream in October 2025; the first release with it is probably 10.2, not verified), libslirp 4.7.0 or newer, no Windows host, and no `-` in the socket path unless QEMU also has the June 2026 fix that splits the rule at the last dash; QEMU 8.2.2 says `Bad protocol name`) |
| `ACDEV_QEMU_DIR` | The directory with `qemu-system-x86_64` and `qemu-img` for `acde vm` (searched before `PATH`; on Windows the registry and `%ProgramFiles%\qemu` come after `PATH`, on macOS Homebrew and MacPorts) |
| `ACDEVTOOL` | The `acdevtool` binary `acde vm` runs: `acdevtool relay` on Windows to reach QEMU's QMP and guest agent sockets, `acdevtool view` for `acde vm start --viewer` and `acde vm view` (default: the installed `libexec/acdevtool`, else built from the checkout's `crates/acdevtool`) |
| `ACDEV_VM_ARCH` | The guest architecture for `acde vm`: `x86_64` or `aarch64` (default: `aarch64` on arm64 hosts such as Apple silicon, else `x86_64`) |
| `ACDEV_VM_CPUS` | How many CPUs `acde vm start` gives the guest; default 4 |
| `ACDEV_VM_MEMORY` | How much memory `acde vm start` gives the guest, in QEMU's form (`8G`, `4096M`); default `8G` |
| `ACDEV_VM_DIST` | Where `acde vm fetch` downloads the guest disk images from; default `https://dl.0x00.community/agentcomputer/dopameos` |
| `ACDEV_VM_PASSWORD` | The password `acde vm provision` and `acde test --vm` set for the guest's test user; default `dopame-dev` |
| `ACDEV_DEVD` | The acdevd binary (the device daemon) `acde vm start` puts in the guest; when the file is not there, acde stops with an error. Default: the one the installer put next to acde for the guest's architecture (`libexec/acdevd-<arch>`) |
| `ACDEV_BUNDLER=vite` | Bundle with Vite on Bun too |
| `ACDEV_BROWSER` | The browser `acde devtools` and F12 in `acde dev` open DevTools in: a path, or `none` to open nothing and only print the address. Unset: Edge, then Chrome on Windows; Chrome, then Edge on macOS; Chrome, Chromium or Edge on `PATH` on Linux |
| `CI` | When set, `toHaveScreenshot` does not write new baselines; a missing baseline fails right away |
| `NO_COLOR` | Set and not empty: no color in acdev's output |
| `FORCE_COLOR` | Set and not `0` or `false`: color even when the output is not a terminal |

## Retired

acde reads none of these any more; each is an argument now. When one is still set, the commands that used to read it print a warning naming the argument and go on without it (the runtime settings: `acde dev`, `acde test` and `acde mcp`; `acde test` stays silent about `ACDE_HEADLESS`, `ACDE_SIZE`, `ACDE_COLOR_SCHEME` and `ACDE_STORAGE`, which every test sets itself). `acde test` and `acde mcp` take the same arguments as `acde dev` and pass them to the sessions they start.

| Variable | Now |
| --- | --- |
| `ACDE_PATH` | `acde dev --package-dir DIR`, once for each directory |
| `ACDE_HEADLESS=1` | `acde dev --headless`; in `acde mcp`, the `start` tool's `headless: true` |
| `ACDE_SIZE` | `acde dev --size WxH` |
| `ACDE_SCALE` | `acde dev --scale N` |
| `ACDE_COLOR_SCHEME` | `acde dev --color-scheme light\|dark` |
| `ACDE_STORAGE` | `acde dev --storage DIR`; empty: `acde dev --memory-storage` |
| `ACDE_AUDIO=null` | `acde dev --null-audio` |
| `ACDE_CAPTURE=fake` | `acde dev --fake-capture` |
| `ACDE_FRAME_STYLE` | `acde dev --frame-style mac\|windows` |
| `ACDE_HUD=1` | `acde dev --hud` |
| `ACDE_NO_VSYNC`, `ACDE_HOST_DUMP`, `ACDE_HOST_FAULT`, `ACDE_GPU_CACHE_DIR`, `ACDE_CODE_CACHE`, `ACDE_CODE_CACHE_DIR`, `ACDE_PAINT_VERIFY`, `ACDE_CANVAS_MAX_COMMANDS`, `ACDE_WEB_FPS`, `ACDE_PROFILE_DIR`, `ACDE_PROFILE_SECONDS`, `ACDE_DEBUG_DIR`, `ACDEV_JS_DIR` | The `acde dev` argument of the same name: `--no-vsync`, `--host-dump DIR`, `--host-fault FAULT[:MS]`, `--gpu-cache-dir DIR`, `--no-code-cache`, `--code-cache-dir DIR`, `--paint-verify`, `--canvas-max-commands N`, `--web-fps N`, `--profile-dir DIR`, `--profile-seconds N`, `--debug-dir DIR`, `--js-dir DIR` |
| `ACDEV_DEBUG=1` | `--debug` with any command |
| `ACDE_GPU_ALLOW_CPU=1` | Nothing: acdev-win draws on a software adapter (lavapipe, WARP) by itself when the machine has no GPU |

## App backends

| Variable | What it is |
| --- | --- |
| `ACDE_APP_ID` | The app id |
| `ACDE_APP_DATA` | The app's data directory (also its working directory) |
| `ACDE_APP_SOCKETS` | The app's socket directory. Not set for a Node.js backend on Windows, which gets `ACDE_APP_CHANNEL=fd` instead; see [Backend](../guide/backend.md#on-windows) |
| `PORT` | The configured port |
| `NODE_ENV` | `production` |
| `http_proxy`, `https_proxy`, `all_proxy`, `no_proxy` | The session's proxy variables, or else the system's manual proxy (Windows, macOS) with its exceptions plus `localhost,127.0.0.1,::1` in `no_proxy`; upper-case names on Windows, both cases elsewhere. See [Backends](../guide/backend.md#running) |
