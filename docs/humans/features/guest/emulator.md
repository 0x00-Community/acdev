# The emulator: acde vm

Synced with docs/agents on 2026-12-07

`acde vm` runs the real Dopame OS in QEMU on your machine: the same kernel, login page, acdes session and Dopame desktop a user gets. You use it to see your app on the real system, to test the parts only the system has (the lock screen, the system agent's confirmations, sandboxing, Wi-Fi settings), and to run the session's own programs built from your checkouts. Hardware acceleration is KVM on Linux, WHPX on Windows and HVF on macOS; without any of them QEMU emulates, much more slowly.

## What you need

- `qemu-system-x86_64`, `qemu-img` and UEFI firmware. acde looks in `ACDEV_QEMU_DIR`, then PATH, then the usual places per platform: on Linux only PATH (Debian/Ubuntu `qemu-system-x86 qemu-utils`; Arch `qemu-full`, or `qemu-base` plus the virtio display packages), with OVMF or QEMU's own firmware; on Windows the QEMU installer's folder or MSYS2, and it must be built with GnuTLS (acde checks), because there QEMU's control and guest-agent ports are loopback TCP that only acde's per-VM certificate can open; on macOS Homebrew or MacPorts.
- For acceleration: on Linux read/write access to `/dev/kvm`. If WHPX or HVF fails to start, acde says why and falls back to emulation.
- Intel Macs run the same x86_64 image with HVF. Apple silicon runs it emulated (TCG), which is much slower; an aarch64 image (`acde vm start --arch aarch64`, not published yet, pass one with `--image`) runs with HVF. A guest of the other architecture than the host is always emulated. The VM folder remembers the architecture of its last start, so later commands, and a `start` without `--arch`, stay with that guest; `acde vm status` shows it.
- acdev-vm, the VM emulator: its host build (`--acdev-vm PATH`, or the `@dopame/acdev-vm` package, which also brings the guest builds) and its guest build for the guest's architecture (`--guest PATH`, or `@dopame/acdev-vm-guest`), of the same version. In the guest it runs as acdevd (the device daemon) and the guest agent. From an acdev checkout, build both in `crates/acdev-vm` (the guest build with `--target x86_64-unknown-linux-musl` or `aarch64-unknown-linux-musl`). On the host acdevtool too, on Windows and for `--viewer` / `acde vm view` (`ACDEVTOOL`).

## Getting the system

```sh
acde vm fetch
```

Downloads the newest published Dopame OS disk image (about 1.7 GB) and checks it. When the newest published ISO is newer than the newest image, it downloads the ISO instead and **installs it into an image in a VM of its own** with the real installer (minutes, once per ISO), then checks that the result boots. `--from-iso` and `--qcow2` force one way. Everything lives in `~/.local/share/acdev/vm` (on Windows `%LOCALAPPDATA%\acdev\vm`; `--vm-dir DIR` on any `acde vm` command picks another folder, and the commands that reach the guest with `--session vm` take it too): images, the guest's overlay disk, UEFI variables, sockets and logs. One folder holds one guest.

## Starting and stopping

```sh
acde vm start                 # in a window, and wait until the guest is ready
acde vm start --headless      # no window; screenshots still work
acde vm status                # what is there, whether the guest runs, restarts or is off, and whether the keeper and viewer are open
acde vm keep --close          # close the keeper (acde vm keep opens it again); the guest keeps running
acde vm stop
```

- `start` boots the image under an **overlay disk**: the image itself never changes, and everything done in the guest lives in the overlay. `--fresh` throws the overlay and UEFI variables away to start clean (then run `acde vm provision` again, see [Debugging inside the guest](guest-sessions.md)).
- It waits until the guest's agent and acdev's device daemon answer (`--wait`, default 300 s), printing a line every 15 seconds with how long it has waited and why the last attempt failed. If QEMU dies meanwhile it says so at once and points at `qemu.log` and `serial.log`. Ctrl+C stops only the waiting; the guest keeps running (`acde vm wait` waits again).
- CPUs and memory: `--cpus N` (default 4) and `--memory SIZE` (default `8G`).
- `--tpm` gives the guest a TPM 2.0, for testing what seals secrets to it (`systemd-creds`, for one). It is a software TPM, `swtpm`, which acdev runs beside QEMU: install it first (Debian and Ubuntu: `swtpm` and `swtpm-tools`; Arch: `swtpm`; Fedora: `swtpm`). Its state lives in the VM folder (`tpm/`), so a later `start --tpm` gets the same TPM; `--fresh` clears it with the overlay. Linux hosts only for now: on Windows and macOS `--tpm` stops with that message.
- `stop` asks the guest to power off (bypassing the desktop's "what should the power button do" question), and if that does not finish in 30 seconds it saves diagnostics (`systemctl list-jobs`, the end of the journal) to a log and tries the next way: the guest agent, the ACPI power button, and last a signal to QEMU. It says which way it took.

## Windows and displays

| Option | What you get |
| --- | --- |
| (default on Linux) | QEMU's SDL window; the guest starts at 1280×800 and follows the window when you resize it |
| `--gtk` | QEMU's GTK window (Linux); the guest starts at the small first window size until you enlarge it |
| `--viewer` | acdev's own window over QEMU's D-Bus display (Linux); `acde vm view` opens it again |
| `--vnc` | a VNC display on `127.0.0.1:5900` |
| `--headless` | no display at all |
| `--outputs N` | N displays (1–16), for multi-screen tests; with a window it is GTK, one tab per display; `--headless --outputs N` switches the extra displays on without a window |
| `--resolution WxH` | the size the guest starts at (default 1280×800) |
| `--vga std` | the standard VGA instead of virtio: one display at a fixed size, but it survives sleep and wake |

`--3d auto|venus|virgl|off` picks how the guest gets 3D. `auto` (the default) is 3D in a window and none with `--headless`: venus (Vulkan, which acdes renders with) plus virgl (OpenGL) where the host has venus, else virgl alone; on Windows it is always virgl, in QEMU's GTK window with OpenGL (`gtk,gl=on`), one display. `--3d venus` insists on Vulkan (venus); it needs QEMU 9.2 or newer, kernel 6.13 or newer and a virglrenderer with venus, and stops with the reason when the host lacks one (Windows hosts never have it). `--3d virgl` forces virgl, also with `--headless` (then `acde vm screenshot` cannot read the screen; use `acde screen --session vm`); `--3d off` turns 3D off. `acde vm start` prints a `3D: …` line with the way and why, and `acde vm status` repeats it. `acde vm screenshot FILE.png [--output N]` takes a display through QEMU, with or without a window.

## Working in the guest

All of these go through acdevd, a small daemon acde puts in the guest, over vsock on Linux or a forwarded local port elsewhere, with a fresh key each start:

```sh
acde vm run -- 'uname -a'         # as root; streams output; exits with the command's code
acde vm run --detach -- cmd       # in the background; prints its process group; output in a log
acde vm kill PID [--force]        # stop that process group
acde vm shell                     # an interactive root shell (follows your terminal's size)
acde vm logs                      # the journal; a unit name, a guest file, or a --detach PID
acde vm logs 1234 --follow --grep error
acde vm push target/release/x     # into /opt/acdev/x (folders too)
acde vm pull /tmp/shots ./shots
acde vm start --share DIR && acde vm mount    # DIR at /mnt/acdev over 9p
acde vm console                   # kernel log to the serial port from the next boot
```

**Build, push, run in a loop**: `acde vm dev [DIR]` builds the Cargo project in DIR on your machine (with its fast `guest` profile when it has one), pushes the programs to `/opt/acdev/bin`, runs them in the guest and shows their output; whenever a source file changes it builds again and, if the build passes, restarts them (a failed build leaves the old program running). `--bin` limits the programs, `--run` says what to run.

## For developers

[vm.md](../../../agents/vm.md), [vm/host.md](../../../agents/vm/host.md) (per-platform details), [vm/image.md](../../../agents/vm/image.md) (images, `--fresh`, installing from the ISO), [devd.md](../../../agents/devd.md) (acdevd), [viewer.md](../../../agents/viewer.md) (acdev's own window).
