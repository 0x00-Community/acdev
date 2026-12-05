# Platform support

The host window used for development (`acde dev`) runs on macOS, Windows, and Linux; Dopame OS itself is Linux. The runtime is built for macOS on Apple silicon and Intel, Linux on x86_64, and Windows on x64; see [Install](../start/install.md#supported-platforms).

| | macOS | Windows | Linux (development) | Dopame OS |
| --- | --- | --- | --- | --- |
| Page rendering (on the GPU) | Metal | DX12 | Vulkan (the GPU's driver; without a GPU, lavapipe on the CPU) | Vulkan |
| `acde:fs`, file pickers | ✓ | ✓ | ✓ | ✓ |
| Sound, clipboard | ✓ | ✓ | ✓ | ✓ |
| System notifications | ✓ | Only in a desktop, which shows them | ✓ | Shown by the desktop |
| App backends | ✓ | ✓ (see [Backend](../guide/backend.md#on-windows)) | ✓ | ✓ |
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
| Headless (`--headless`, `acde test`) | ✓ | ✓ | ✓ (a Vulkan driver; lavapipe works) | |

- Capabilities a platform lacks are not faked. An app that **requires** one does not start there (`Notes needs "network" (unsupported on this platform)`) and is left out of the app list; one that lists it in `optional` starts, `import('acde:<name>')` rejects for the module, and `acde:capabilities` reports `state: 'unsupported'`. See [Capabilities](../guide/capabilities.md#optional-capabilities).
- `acde check --platform windows` (or `macos`, `linux`) tells you before you run there: `error: macos (standalone): app "notes" requires network, which this mode lacks`, or a `note:` when the capability is optional. The data is `PLATFORM_SUPPORT` in `@acde/api`, per platform and way of running: `session` (Dopame OS), `desktop` (a desktop in the host window), `standalone` (a single app in the host window). A page reads its own from `acde:capabilities` (`platform`, `mode`).
- The runtime draws pages on the GPU. On Linux without one it falls back to the software Vulkan driver (lavapipe, in `mesa-vulkan-drivers` on Debian, Ubuntu and Fedora, `vulkan-swrast` on Arch) with no setting needed. On lavapipe pages come out the same as on a GPU, window and screenshots alike (text aside, which uses the machine's fonts), but they are drawn on the CPU and animate slowly, so Linux CI without a GPU can run headless and take screenshots once that driver is installed. macOS CI runners use their GPU.
- On Linux the runtime wants the **hardware Vulkan driver** of the machine's GPU; the software one (lavapipe / llvmpipe) is used only when no other is there, and `acde doctor` warns that it draws slowly. A driver that offers less than the renderer needs is refused with the reason (`vello cannot draw on it: …`) rather than giving a white window. With no Vulkan driver at all, `acde dev` fails at startup with a log line that says so and names the GPU the system has: `web layer unavailable: the system has a GPU (card0, kernel driver i915) but no usable Vulkan driver was found: install the GPU's Vulkan driver (for example vulkan-intel, vulkan-radeon, nvidia-utils) or point VK_DRIVER_FILES at its ICD (…)`. The fix is to install the driver, then check that `vulkaninfo --summary` lists the GPU: for Mesa, `vulkan-intel` or `vulkan-radeon` on Arch, `mesa-vulkan-drivers` on Debian, Ubuntu and Fedora; for NVIDIA, the vendor's driver.
