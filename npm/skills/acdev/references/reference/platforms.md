# Platform support

The host window used for development (`acdev runtime app` and `acdev runtime desktop`) runs on macOS, Windows, and Linux; Dopame OS itself is Linux. The runtime is built for macOS on Apple silicon and Intel, Linux on x86_64, and Windows on x64; see [Install](../start/install.md#supported-platforms).

| | macOS | Windows | Linux (development) | Dopame OS |
| --- | --- | --- | --- | --- |
| Page rendering (requires a GPU) | Metal | DX12 | Vulkan (a hardware driver) | Vulkan |
| `acde:fs`, file pickers | ✓ | ✓ | ✓ | ✓ |
| Sound, clipboard | ✓ | ✓ | ✓ | ✓ |
| System notifications | ✓ | Only in a desktop, which shows them | ✓ | Shown by the desktop |
| App backends | ✓ | ✓ | ✓ | ✓ |
| `acde:terminal` (`terminal`) | ✓ | ✓ | ✓ | ✓ |
| Camera and microphone (`camera`, `microphone`) | ✓ | | ✓ | Not yet: `getUserMedia()` rejects with `NotAllowedError` |
| `acde:network` (`network`) | ✓ (Wi-Fi names need Location; wired connections are switched in macOS settings) | | ✓ | ✓ |
| `acde:office` (`office`) | | | ✓ | ✓ |
| `acde:system`, `acde:bluetooth`, `acde:audio`, `acde:devices`, `acde:power`, `acde:input` (capabilities of the same names) | | | ✓ | ✓ |
| `acde:display` (`display`) | In a desktop: the host window as one display | | ✓ | ✓ |
| Idle detection (`idleDetection`) | | | ✓ | ✓ |
| Native programs embedded in a window (`slots`) | | | | ✓ |
| WebGPU, voice input | | | ✓ | ✓ |
| Native programs (`.desktop`) | | | ✓ | ✓ |
| Headless (1.x `acdev dev --headless`, `acdev test`) | ✓ | ✓ | ✓ (requires a GPU) | |

- Capabilities a platform lacks are not faked. An app that **requires** one does not start there (`Notes needs "network" (unsupported on this platform)`) and is left out of the app list; one that lists it in `optional` starts, `import('acde:<name>')` rejects for the module, and `acde:capabilities` reports `state: 'unsupported'`. See [Capabilities](../guide/capabilities.md#optional-capabilities).
- `acdev check --platform windows` (or `macos`, `linux`) tells you before you run there: `error: macos (standalone): app "notes" requires network, which this mode lacks`, or a `note:` when the capability is optional. The data is `PLATFORM_SUPPORT` in `@acde/api`, per platform and way of running: `session` (Dopame OS), `desktop` (a desktop in the host window), `standalone` (a single app in the host window). A page reads its own from `acde:capabilities` (`platform`, `mode`).
- The runtime draws pages on the GPU. On Linux without one it falls back to the software Vulkan driver (lavapipe, in `mesa-vulkan-drivers` on Debian, Ubuntu and Fedora, `vulkan-swrast` on Arch), which draws on the CPU and animates slowly, so Linux CI without a GPU can run headless once that driver is installed. macOS CI runners use their GPU.
- On Linux the runtime wants the **hardware Vulkan driver** of the machine's GPU; the software one (lavapipe / llvmpipe) is used only when no other is there, and `acdev runtime doctor` warns about it. With no Vulkan driver at all, the runtime fails at startup with a log line that says so and names the GPU the system has: `web layer unavailable: the system has a GPU (card0, kernel driver i915) but no usable Vulkan driver was found: install the GPU's Vulkan driver (for example vulkan-intel, vulkan-radeon, nvidia-utils) or point VK_DRIVER_FILES at its ICD (…)`. The fix is to install the driver, then check that `vulkaninfo --summary` lists the GPU: for Mesa, `vulkan-intel` or `vulkan-radeon` on Arch, `mesa-vulkan-drivers` on Debian, Ubuntu and Fedora; for NVIDIA, the vendor's driver.

## Linux system libraries

On Linux the runtime is linked against these libraries, so they must be installed where it runs:

- GLib: `libglib-2.0`, `libgobject-2.0`, `libgio-2.0`
- GStreamer 1.0: `libgstreamer-1.0` and `libgstbase-1.0`, plus `libgstapp-1.0`, `libgstaudio-1.0` and `libgstvideo-1.0` from gst-plugins-base
- PipeWire: `libpipewire-0.3`
- Fontconfig: `libfontconfig`

It opens these at run time when they are there: the Vulkan loader (`libvulkan.so.1`) and a Vulkan driver, `libEGL`, and for the host window `libwayland-client` and `libxkbcommon` on Wayland, or `libX11` and its extensions on X11. Sound plays through the session's PipeWire server; without one the log says `no PipeWire (…): sound plays nowhere`. ALSA is not used directly.

Media goes through GStreamer elements, looked up when a page needs them:

| Package | Elements the runtime uses |
| --- | --- |
| GStreamer core | `capsfilter`, `multiqueue` |
| gst-plugins-base | `audioconvert`, `audioresample`, `videoconvert`, `decodebin`, `decodebin3`, `giostreamsrc`, `oggdemux`, `opusenc` |
| gst-plugins-good | `videoflip`, `qtdemux` (MP4), `matroskademux` (WebM), `vp8enc`, `vp9enc` |
| gst-plugins-bad | `h264parse`, `h265parse`, `av1parse` |
| gst-plugins-ugly | `x264enc` |
| gst-libav | `avenc_aac` |

When a playback element (`giostreamsrc`, a demuxer, `decodebin3` / `decodebin`, `multiqueue` or a converter) is missing, the error says `the GStreamer element … is missing (install gst-plugins-base / gst-plugins-good)`. Encoders and decoders are picked from what is installed (decoders by rank, never `openh264dec` or `faad`), and WebCodecs reports a codec with none installed as not supported; the parsers are used when they are there. Decoding H.264 or AAC needs a decoder such as gst-libav's.

Building acdev from source (`cargo install acdev`) also needs the development files and a C toolchain. On Debian and Ubuntu, the release build installs:

```sh
sudo apt-get install clang lld libclang-dev pkg-config libglib2.0-dev libgstreamer1.0-dev \
  libgstreamer-plugins-base1.0-dev libpipewire-0.3-dev libspa-0.2-dev libfontconfig-dev zstd
```
