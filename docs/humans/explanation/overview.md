# acdev overview

Synced with docs/agents on 2026-11-24

acdev is where developers meet Dopame. It is heading towards a multi-platform emulator: the real Dopame OS in a virtual machine, with the developer tools built in.

## Three parts

- **`acdev` CLI** (`npm/`): creates projects, builds packages, runs dev sessions and end-to-end tests, and offers the driver and MCP tools for agents. See [cli-overview.md](../../agents/cli-overview.md).
- **`acdev runtime`** (`src/`, `crates/hostwin`): runs a desktop or one app in a native window on Linux, Windows and macOS. `acdev runtime app` and `acdev runtime desktop` start it (in 1.x, `acdev dev` did). See [architecture.md](../../agents/architecture.md) and [hostwin.md](../../agents/hostwin.md).
- **The guest** (`npm/src/vm/`, `crates/acdevd`, `crates/acdev-agent`, `crates/acdevtool`): `acdev vm` boots Dopame OS under QEMU and installs the session from your checkouts. See [vm.md](../../agents/vm.md).

## Where the runtime lives

The runtime itself (V8, DOM, rendering, the `acde:` modules) is the library libacde, the submodule `vendor/libacde-next`. On Dopame OS the same library runs inside acdes. acdev only adds the host window, the CLI and the emulator.

## Where to read next

- Building from source: [runtime-build.md](../../agents/runtime-build.md).
- How releases are built and shipped: [release-distribution.md](../../agents/release-distribution.md).
