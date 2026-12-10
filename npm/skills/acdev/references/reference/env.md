# Environment variables

## acdev

| Variable | Effect |
| --- | --- |
| `ACDEV_INSTALL` | Install directory, default `~/.acdev` |
| `ACDEV_DIST` | Where the installers download acdev and its runtime from, and where `acdev update` looks for a newer one (the 1.x `acdev doctor --online` looked there too); default `https://dl.0x00.community/agentcomputer/acdev` |
| `ACDEV_NO_UPDATE_CHECK=1` | `acdev new`, `acdev check` and `acdev build` do not look for a newer acdev (see [acdev update](cli.md#acdev-update)) |
| `ACDEV_CRATES_INDEX` | The crates.io index file `acdev update` reads for an acdev installed with `cargo install`; default `https://index.crates.io/ac/de/acdev` |
| `ACDEV_SDK` | The SDK directory `acdev new` and `acdev sdk update` copy into the project's `.acde-sdk/`; default the one that comes with acdev |
| `ACDEV_VM_DIR` | Where `acdev vm` keeps the guest: images, the overlay disk, sockets, logs; default `~/.local/share/acdev/vm` |
| `ACDEV_VM_TRANSPORT` | How `acdev vm start` reaches acdevd in the guest: `vsock` (default on Linux when `/dev/vhost-vsock` opens for reading and writing; otherwise `tcp`, with a note; set explicitly without that access, `start` stops and says so), `tcp` (a forwarded port on 127.0.0.1, default on macOS and Windows) or `unix` (a forwarded Unix socket in the VM directory; only when set, and it needs a QEMU with `hostfwd=unix` support (merged upstream in October 2025; the first release with it is probably 10.2, not verified), libslirp 4.7.0 or newer, no Windows host, and no `-` in the socket path unless QEMU also has the June 2026 fix that splits the rule at the last dash; QEMU 8.2.2 says `Bad protocol name`) |
| `ACDEV_QEMU_DIR` | The directory with `qemu-system-x86_64` and `qemu-img` for `acdev vm` (searched before `PATH`; on Windows the registry and `%ProgramFiles%\qemu` come after `PATH`, on macOS Homebrew and MacPorts) |
| `ACDEV_CLI_BIN` | Path to the host `acdev` executable used for `acdev tool` and the host daemon connector. By default uses the launcher or the executable next to `acde`. |
| `ACDEV_VM_ARCH` | The guest architecture for `acdev vm`: `x86_64` or `aarch64` (default: `aarch64` on arm64 hosts such as Apple silicon, else `x86_64`) |
| `ACDEV_VM_CPUS` | How many CPUs `acdev vm start` gives the guest; default 4 |
| `ACDEV_VM_MEMORY` | How much memory `acdev vm start` gives the guest, in QEMU's form (`8G`, `4096M`); default `8G` |
| `ACDEV_VM_DIST` | Where `acdev vm fetch` downloads the guest disk images from; default acdev's own image server |
| `ACDEV_VM_PASSWORD` | The password `acdev vm provision` (and the 1.x `acdev test --vm`) set for the guest's test user; default `dopame-dev` |
| `ACDEV_GUEST_BIN` | Path to a static Linux `acdev` for the guest architecture. The installer puts it in `libexec/guest/<arch>/acdev`. |
| `ACDEV_RUNTIME` | Runtime executable for the acdev launcher. A relative path is resolved from the working directory. By default acdev starts the acde binary beside it |
| `ACDEV_BUNDLER=vite` | Bundle with Vite on Bun too |
| `ACDEV_DEBUG=1` | An error also prints its stack trace (normally only the one-line message) |
| `ACDEV_BROWSER` | 1.x only. The browser `acdev devtools` and F12 in `acdev dev` opened DevTools in: a path, or `none` to open nothing and only print the address. Unset: Edge, then Chrome on Windows; Chrome, then Edge on macOS; Chrome, Chromium or Edge on `PATH` on Linux |
| `CI` | When set, `toHaveScreenshot` does not write new baselines; a missing baseline fails right away |
| `NO_COLOR` | Set and not empty: no color in acdev's output |
| `FORCE_COLOR` | Set and not `0` or `false`: color even when the output is not a terminal |

## Runtime (acdev runtime)

In 1.x, `acdev dev` and `acdev test` set what is needed for you. To adjust things by hand:

| Variable | Effect |
| --- | --- |
| `ACDE_PATH` | Extra package directories (separated by `;` on Windows) |
| `ACDE_DESKTOP` | Default desktop |
| `ACDE_HEADLESS=1` | Don't open a window |
| `ACDE_SIZE` | Screen size, such as `1280x800` |
| `ACDE_SCALE` | Scale factor when headless (0.5–4) |
| `ACDE_COLOR_SCHEME` | `light` / `dark` |
| `ACDE_STORAGE` | Root directory for web storage; set it to empty to keep storage in memory only |
| `ACDE_AUTOSTART` | Autostart items run by default only in a Dopame OS session: `1` runs them in the host window too, `0` skips them |
| `ACDE_AUDIO=null` | No sound |
| `ACDE_CAPTURE=fake` | A fake camera and microphone (`Fake camera`, `Fake microphone`) in place of the system's devices, for `getUserMedia()` |
| `ACDE_FRAME_STYLE` | Title bar style: `mac` (traffic lights) or `windows` (Windows buttons). Unset: `windows` in the host window on Windows, else `mac` |

## App backends

Read app identity, package paths, data paths and configured values through `info` from `acde:backend`. See [Backend](../guide/backend.md).
