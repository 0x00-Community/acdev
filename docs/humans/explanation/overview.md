# acdev overview

Synced with docs/agents on 2026-12-07

acdev is where developers meet Dopame. It is heading towards a multi-platform emulator: the real Dopame OS in a virtual machine, with the developer tools built in.

## Three parts

- **`acde`, the command line** (`npm/`, the npm package `acde`): every command lives here. It creates projects, builds packages, runs dev sessions and end-to-end tests, offers the driver and MCP tools for agents, and starts the emulators. It runs on Node.js or Bun. See [cli-overview.md](../../agents/cli-overview.md).
- **`acdev-win`, the window emulator** (`src/`, `crates/hostwin`): runs a desktop or one app in a native window on Linux, Windows and macOS. It has no commands of its own beyond `serve` and `--version`; `acde dev` writes its settings and starts it. It ships as the npm platform package `@dopame/acdev-win-<platform>`, installed with acde. See [serve.md](../../agents/serve.md), [acde-binaries.md](../../agents/acde-binaries.md) and [hostwin.md](../../agents/hostwin.md).
- **The guest** (`npm/src/vm/`, `crates/acdevd`, `crates/acdev-agent`, `crates/acdevtool`): `acde vm` boots Dopame OS under QEMU and installs the session from your checkouts. See [vm.md](../../agents/vm.md).

acde and acdev-win split the work the way wrangler and workerd do: the binary only runs, and everything that can be JavaScript (projects, builds, checks, policy, error messages) is in acde.

## Where the runtime lives

The runtime itself (V8, DOM, rendering, the `acde:` modules) is the library libacde, the submodule `vendor/libacde-next`. On Dopame OS the same library runs inside acdes. acdev only adds the host window, the command line and the emulator.

## Where to read next

- Building from source: [runtime-build.md](../../agents/runtime-build.md).
- How releases are built and shipped: [release-distribution.md](../../agents/release-distribution.md).
