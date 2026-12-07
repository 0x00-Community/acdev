# acdev

English · [简体中文](README.zh-CN.md)

acdev builds, runs and tests apps for Dopame. An acde app is a web app (HTML, CSS, JavaScript, any framework) plus a
manifest. The `acde` command line builds it, and the window emulator acdev-win runs it in a native window with its own
runtime: V8 for JavaScript, a fork of Blitz for layout and painting on the GPU, and no browser engine underneath. `acde`
and acdev-win relate as wrangler and workerd do.

Documentation: [docs.dopame.ai](https://docs.dopame.ai) (guides, the `acde:` modules, the CLI reference).

## What is in it

- **`acde`** (TypeScript, `npm/`, the npm package `acde`): the whole command line: projects, templates, builds, dev
  sessions, end-to-end tests, and the tools that let a shell or a coding agent drive a running app. It runs on Node.js
  or Bun.
- **`acdev-win`** (Rust, `src/`, `crates/hostwin`): the window emulator. It runs a desktop or one app in a native window
  on Linux, macOS and Windows, and knows only `serve` and `--version`; `acde dev` starts it and reloads the app when the
  project changes. It ships as the npm platform package `@dopame/acdev-win-<platform>`, which npm installs with acde.
- **`acde vm`** (`npm/src/vm/`, with `crates/acdevd`, `crates/acdev-agent` and `crates/acdevtool`): boots a Dopame OS
  guest under QEMU (KVM on Linux, WHPX on Windows, HVF on macOS) and runs your app there.

The runtime itself (V8, the DOM and renderer, the `acde:` modules) is the library
[libacde](https://github.com/0x00-Community/libacde), checked out as the submodule `vendor/libacde-next`.

## Quick start

```sh
# install (Linux, macOS)
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
# install (Windows, PowerShell)
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex
# or, with Node.js 22.3 or newer
npm install -g acde

acde new my-app --template react   # or: bun create acde / npm create acde
cd my-app
acde dev                           # run it; rebuilds and reloads on every save
acde test                          # end-to-end tests, each in its own runtime
acde install                       # build and install the package on this machine
```

The install scripts only install the npm package `acde`, and Node.js first when it is missing (in a terminal they ask
before that). npm installs the acdev-win for this machine along with acde.

Templates: `html` (default), `react`, `vue`, `svelte`, `solid`, `preact`, `vanilla`, `next`, `nuxt`, `sveltekit`,
`astro`, `desktop`. An existing Electron project builds as an acde app without code changes; the Electron APIs
it does not cover yet are listed in [docs/agents/electron.md](docs/agents/electron.md).

`acde doctor` checks what `acde dev` and `acde test` need on this machine; `acde doctor --fix` fixes what it can.

### Requirements

| | Needed for | Version |
| --- | --- | --- |
| bun or Node.js | the CLI | bun ≥ 1.4, Node.js ≥ 22.3 |
| bun | `acde test` | ≥ 1.4 |
| A GPU with DX12, Metal or Vulkan | acdev-win | |
| QEMU | `acde vm` | |

## Commands

`acde --help` lists every command; `acde <command> --help` shows its options and examples. They fall into groups:

- **Project:** `new`, `check`, `build`, `install`, `uninstall`, `sdk`
- **Develop:** `dev`, `test`, `doctor`, `push`
- **Inspect a running session:** `webs`, `inspect`, `query`, `act`, `eval`, `shot`, `console`, `network`, `wait`,
  `devtools`, `stop` and more
- **Emulator:** `vm`
- **Agents:** `mcp`, `skills`

## Coding agents

- `acde mcp` serves the session tools to any MCP client, for example `claude mcp add acde -- acde mcp`.
- The same tools are plain commands (`acde eval`, `acde shot`, `acde query`, `acde act` …), so a shell is enough.
- `acde skills install` installs the acdev skill for the coding agents it finds on this machine.

## Building from source

```sh
git clone --recurse-submodules https://github.com/0x00-Community/acdev.git
cd acdev
cargo build -p acdev                              # acdev-win: target/debug/acdev-win
cd npm && bun install && bun run acde -- --help   # acde from source
```

acde running from its checkout has no platform packages, so it runs the acdev-win you name:
`acde dev --acdev-win <checkout>/target/debug/acdev-win`.

libacde depends on a Blitz fork and on acde-scene, which are private GitHub repositories fetched over ssh. Without access
to them a build from source does not resolve; installing acde from npm brings a ready-made acdev-win. Details:
[docs/agents/runtime-build.md](docs/agents/runtime-build.md).

## Docs

- New here: [docs/humans.md](docs/humans.md).
- The authoritative notes, kept in step with the code: [docs/agents.md](docs/agents.md).

## License

[AGPL-3.0-only](LICENSE).
