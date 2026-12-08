# Coding agents: the skill and MCP

> acdev 2.x (2.1.1) has no `acdev mcp` or `acdev skills`; the skill ships with the install in `lib/acdev/skills/acdev/`. The rest of this page describes acdev 1.x.

Synced with docs/agents on 2026-11-24

acdev is built to be used by coding agents (Claude Code, Codex, Cline, Zed and others) as much as by people. Two things make that work: a **skill** that tells the agent how to build, run, inspect and test with acdev, and an **MCP server** that gives the agent the session tools directly.

## The acdev skill

The skill is a folder in the [Agent Skills](https://agentskills.io/specification) format, shipped inside acdev and describing exactly the version it came with. Its main page tells the agent to check the environment with `acdev doctor` first, what in the runtime is not like a browser (no modules from a CDN, missing APIs, system access only through `acde:` modules, backends without TCP ports), and the work loop: create, run, look, test. One reference page per topic covers the config, capabilities, backends, services, desktops, testing, the CLI, platforms and web compatibility. The public documentation at docs.dopame.ai is generated from the same pages.

```sh
acdev skills              # where it is installed, and in what state
acdev skills install      # install it for every agent found here
acdev skills install --agent claude-code,codex
acdev skills install --dir ./.agents/skills    # into one folder (a project's own)
acdev skills remove
acdev skills path         # print the skill's folder
```

- `install` always puts it in `~/.agents/skills` (the folder Codex, Cline, Zed and others share), and in the skills folder of every other agent it detects on this machine. By default it is a **link** to the installed copy, so it follows acdev upgrades; `--copy` copies instead.
- `acdev skills` reports each place as `current`, `outdated`, `broken` (a link whose target is gone), `not installed` for a detected agent, or `another skill` when something else has the name.
- `remove` removes only what it recognises as the acdev skill (and broken links). Folders that `install` had to create are remembered and removed again only when empty.
- `acdev doctor` warns when the skill is missing or outdated, and `acdev doctor --fix` installs it.

When the skill and the CLI disagree, the CLI is right: `acdev --help` and `acdev <command> --help` are always current.

## The MCP server

```sh
claude mcp add acdev -- acdev mcp
acdev mcp --session vm     # the tools against the session in the acdev guest
```

`acdev mcp` is an MCP server on standard input and output with over forty tools:

- **sessions**: list and pick sessions, `start` (runs `acdev dev` itself; if one already runs exactly what was asked, it attaches to that instead), `stop`, `logs`, `webs`, `doctor` and `doctor_fix`;
- **looking and acting**: `snapshot` (the text screen with refs), `query`, `act`, `run` (several act steps in order), `open`, `wait_for`, `input`, `pointer`, `resize`;
- **pictures and logs**: `screenshot`, `console`, `network`, `hit`, `render`, `wait`, `evidence`, `timeline`;
- **app actions**: `action` calls an action an app declares, as an agent would (in a session on this machine nothing approves it);
- **guest-only**: `call`, `approvals`, `explain` (see [Screenshots, logs and diagnosis](observe.md));
- **page control**: `eval`, `route`/`unroute` (fake a page's fetch), `clock`, `dialog`, `emulate` (colour scheme), `appearance`, `clipboard`;
- **answers**: `permissions`, `answer`, `revoke`, and the three pickers (`choose_files`, `choose_folder`, `choose_save_file`).

Guard rails, so an agent does not silently act for the person:

- `answer` and `revoke` are marked destructive, and allowing a prompt must name the app and the capability in the call, so the client can show the person what is being allowed.
- `clipboard` in a host session with a window touches your **system** clipboard and needs `system: true` (a headless or guest session has its own clipboard and does not).
- When the session the agent uses stops, the next call says so (with the last output of a session it started) and then picks another session if one runs.
- Closing the server's input, or a signal, stops the session `start` started.

## Agents and sessions side by side

Run your own session with a window on your checkout, and let the agent use a headless session on its own worktree: different folders need no `--force`, their file watching does not trigger each other, and half-finished work never appears on your screen. See [The dev session](dev-session.md).

## For developers

[skills.md](../../../agents/skills.md) (the skill's sources and `acdev skills`), [devtools-driver-mcp.md](../../../agents/devtools-driver-mcp.md) (the MCP tools).
