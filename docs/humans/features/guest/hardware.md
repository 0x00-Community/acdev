# Simulated hardware

Synced with docs/agents on 2026-11-24

Some features of Dopame OS only make sense with hardware: plugging a USB stick, sleeping and waking, two screens, joining a Wi-Fi network with a password, pairing Bluetooth, running on battery. The acdev guest simulates each of these, so they can be tested (by hand, or in acdev 1.x by `acdev test --vm`) without a real laptop. Sound, USB and sleep come from QEMU; Wi-Fi, Bluetooth and the battery are made inside the guest with the kernel's simulation modules, and are on by default after `acdev vm provision`.

## Sound

The guest always has an Intel HDA sound card with one output and one input (a driver every kernel has).

```sh
acdev vm start                  # --audio host (default): the guest plays on the host and records the host's microphone
acdev vm start --audio none     # the guest plays, the sound goes nowhere, and it records silence
acdev vm start --audio wav      # the sound is written to <vm folder>/logs/audio.wav
```

`host` uses the host's own sound system: DirectSound on Windows, Core Audio on macOS, PipeWire on Linux (PulseAudio when this QEMU has no PipeWire driver; with neither, the guest stays silent and `start` says so). Speech input in the guest (`acde:voice`) needs it. On Windows, allow desktop apps to use the microphone (Settings > Privacy & security > Microphone) the first time, or the guest records silence. A changed `--audio` takes effect when the guest starts again.

## USB sticks

The guest always has a USB 3 controller; sticks are plugged and pulled while it runs.

```sh
acdev vm usb add stick.img              # a new image is made (256M, FAT, label ACDEV) when it does not exist
acdev vm usb add photos.img --size 2G
acdev vm usb list
acdev vm usb remove                     # the last one; or give the image or its usbN
```

Making a new image needs `mkfs.vfat` (dosfstools) or `mkfs.exfat` (exfatprogs) on your machine; acdev says which to install when neither is there. The image is one file system without a partition table, as many sticks are. Pulling waits up to 10 seconds for the guest to let go.

## Sleep

Sleep to RAM (S3) is enabled. Put the guest to sleep from its power settings or with `acdev vm run --detach systemctl suspend`, and wake it with `acdev vm wake`.

**Use `--vga std` to test sleep and wake**: the default virtio GPU does not survive it (a known QEMU problem: the screen is black after waking). The standard VGA has one display, a fixed size (`--resolution`, default 1280×800) and no 3D. It needs the guest kernel's `bochs` module; provision installs the driver package that holds it when it is missing.

## Two (or more) screens

`acdev vm start --outputs 2` gives the guest two displays (up to 16). In a window they are tabs of a GTK window (SDL cannot show the extra displays, so acdev switches to GTK and says so); headless, acdev switches the extra displays on through QEMU's D-Bus display so the guest sees them connected. `acdev vm screenshot shot.png --output 1` takes the second one. `--vnc` and `--viewer` show only the first display and refuse more.

## Wi-Fi

Two access points on one simulated radio, served with DHCP (no gateway, so they do not take the wired default route):

| Network | Security | Password | Addresses |
| --- | --- | --- | --- |
| `acdev-open` | open | none | 192.168.240.0/24 |
| `acdev-wpa2` | WPA2-PSK | `acdev-wifi-pass` | 192.168.241.0/24 |

The second radio is left to NetworkManager, so the desktop's Settings and control centre see both networks, and joining `acdev-wpa2` asks for the password. NetworkManager does not join them by itself until you have joined once; to forget, `acdev vm run -- nmcli connection delete acdev-open`.

## Bluetooth

Two virtual controllers that see each other: one is the guest's adapter, the other plays a device named `acdev-peer` (powered, connectable, discoverable), so scanning finds it. Settings shows two adapters (there is no way to hide the second). The emulator program `btvirt` is not in Arch's packages; provision uses one you give with `--btvirt FILE`, one already in the guest, or builds it in the guest from the BlueZ source of the installed version.

## Battery

A simulated battery that UPower sees like a real one. Default: on mains, 100%, charging, so a fresh guest never meets low-battery handling.

```sh
acdev vm run -- acdev-battery 15 discharging    # 15%, on battery
acdev vm run -- acdev-battery 100 charging      # back to the default
```

To try the critically-low countdown, use a percentage above UPower's own action level (default 2%), because at that level UPower shuts the guest down or hibernates it; the battery script refuses those values.

## Turning them off and on

- `acdev vm provision --no-wifi`, `--no-bluetooth`, `--no-battery` leave that one out (its service is disabled; the scripts stay, and run by hand).
- By hand: `acdev vm run -- systemctl stop|start acdev-wifi` (also `acdev-bt`, `acdev-battery`), or the scripts `acdev-wifi up|down`, `acdev-bt up|down`.
- If a kernel module or package is missing, the service still counts as started (so boot is not marked degraded) and the reason is in its journal (`acdev vm logs acdev-wifi`) and in provision's output.
- Dopame OS removes driver packages the machine does not need, which can take the Wi-Fi simulation module (and `bochs`) away; provision puts them back. When the guest has no repository for the kernel's module packages, pass the kernel CI's packages with `--kernel-pkgs DIR`.

## For developers

[vm/hardware.md](../../../agents/vm/hardware.md).
