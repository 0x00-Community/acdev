# acdev

English · [简体中文](README.zh-CN.md)

acdev builds, runs and tests apps for Dopame. An acde app is a web app (HTML, CSS, JavaScript, any framework) plus a
manifest. acdev runs it in a native window with its own runtime: V8 for JavaScript, a fork of Blitz for layout and painting
on the GPU, and no browser engine underneath.

Documentation: [docs.dopame.ai](https://docs.dopame.ai) (guides, the `acde:` modules, the CLI reference).

## Breaking changes in 2.0

Keep using `acdev` for developer commands. Scripts that invoke the runtime binary directly must use `libexec/acde` (`libexec/acde.exe` on Windows), or invoke it through `acdev runtime`. Update any `ACDEV_RUNTIME` override to the new binary. `acdev --version` identifies the CLI and `acdev runtime --version` identifies `acde`.

The installed launcher requires the paired native runtime. The 1.x JavaScript CLI fallback has been removed. Use `acdev help` for the commands implemented in this release. Native `new` currently ships HTML and desktop templates.

## What is in it

- **`acdev`** is the developer CLI. In 2.0 its launcher calls the native `acde cli` shipped with the release.
- **`acde`** is the Rust runtime for scripts, apps and desktops on Linux, macOS and Windows.

The runtime itself (V8, the DOM and renderer, the `acde:` modules) is the library
[libacde](https://github.com/0x00-Community/libacde), checked out as the submodule `vendor/libacde-next`.

## Quick start

```sh
# install (Linux, macOS)
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
# install (Windows, PowerShell)
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex

acdev new my-app --template html --yes
acdev sdk show my-app
acdev help
```

The 2.0 release retires the 1.x JavaScript launcher, driver and E2E package exports. Run `acdev help` for the native command list.

## Building from source

```sh
git clone --recurse-submodules https://github.com/0x00-Community/acdev.git
cd acdev
export ACDEV_ESBUILD="$(bash scripts/release/bootstrap-esbuild.sh vendor/libacde-next/js)"
cargo build -p acdev --bin acde                              # runtime: target/debug/acde
target/debug/acde cli --help
```

libacde depends on a Blitz fork and on acde-scene, which are private GitHub repositories fetched over ssh. Without access
to them a build from source does not resolve; the installers above ship ready-made builds. Details:
[docs/agents/runtime-build.md](docs/agents/runtime-build.md).

### Packaging a release

With Python 3 on PATH, run the native runtime from the repository root.

```sh
target/debug/acde run npm/scripts/dist.ts
```

The CLI and SDK archives are written to `npm/.dist/<version>/`. See the [release packaging instructions](docs/agents/release-distribution.md).

### Branches

| Branch | JavaScript engine | Pins libacde |
| --- | --- | --- |
| `main` | V8 | `main` |
| `for-j8` | [j8](https://github.com/0x00-Community/j8) only; the branch for Windows on Arm | `for-j8` |

`for-j8` is `main` plus the j8 commits; `main` is merged into it after each push.

## Docs

- New here: [docs/humans.md](docs/humans.md).
- The authoritative notes, kept in step with the code: [docs/agents.md](docs/agents.md).

## License

[AGPL-3.0-only](LICENSE).
