# Docs for people

Details live in `docs/agents/` (listed in [agents.md](agents.md)), the authoritative, up-to-date version. Suggested order: the overview, then the two tutorials, then the feature pages as you need them, and the how-to guide.

## Tutorials

- [humans/tutorials/first-app.md](humans/tutorials/first-app.md): create an app, run it, debug it from the command line, test and install it.
- [humans/tutorials/guest.md](humans/tutorials/guest.md): run Dopame OS in a guest and debug your app there.

## How-to guides

- [humans/how-to/combine-commands.md](humans/how-to/combine-commands.md): find and click elements, chase a wrong look, keep evidence.

## Features

What each part of acdev does, what you see, its options, defaults and limits. Start with "Installing acdev" and "The dev session", then read the rest as you need it.

### Setup

- [humans/features/setup/install.md](humans/features/setup/install.md): the installer, what it puts where, requirements, other ways to get acdev.
- [humans/features/setup/doctor.md](humans/features/setup/doctor.md): `acdev runtime doctor` in 2.x; the 1.x `acdev doctor`, every check, `--fix`.

### Projects

- [humans/features/projects/new.md](humans/features/projects/new.md): `acdev new`, the templates, package managers, the SDK in the project and `acdev sdk`.
- [humans/features/projects/build-and-install.md](humans/features/projects/build-and-install.md): `acdev check`, `build`, frameworks, backends; the 1.x `install`, `uninstall`, `push` into the guest.

### Developing

- [humans/features/develop/dev-session.md](humans/features/develop/dev-session.md): running a project in 2.x (`acdev runtime app`); the 1.x `acdev dev`, the runtime window and headless mode, rebuild and hot reload, resilience, shared places, one session per project, the lock page preview.
- [humans/features/develop/drive.md](humans/features/develop/drive.md): 1.x only: picking a session, `webs`, `inspect`, `query`, refs, `act`, `input`, `eval`, `open`, pickers, drops, camera and microphone prompts, appearance.
- [humans/features/develop/observe.md](humans/features/develop/observe.md): 1.x only: `shot`, `screen`, `console`, `network`, `hit`, `render`, `wait`, `evidence`, `timeline`, `devtools`, and the guest-only `call`, `approvals`, `explain`.
- [humans/features/develop/testing.md](humans/features/develop/testing.md): tests in 2.x with `acdev run`; the 1.x `acdev test`, writing tests, isolation, options, screenshots, failures, `--vm`, the driver alone.
- [humans/features/develop/agents.md](humans/features/develop/agents.md): the acdev skill; the 1.x `acdev skills` and MCP server.

### The guest

- [humans/features/guest/emulator.md](humans/features/guest/emulator.md): `acdev vm` requirements, fetching the system (also from the ISO), starting and stopping, windows and displays, run, shell, logs, push, pull, the build-push-run loop.
- [humans/features/guest/guest-sessions.md](humans/features/guest/guest-sessions.md): `provision`, `login`, `--session vm` and what differs there, why the debug channel is safe.
- [humans/features/guest/hardware.md](humans/features/guest/hardware.md): sound, USB sticks, sleep, several screens, Wi-Fi, Bluetooth, battery.

## Explanation

- [humans/explanation/overview.md](humans/explanation/overview.md): the three parts of acdev and how they fit with libacde and acdes.
