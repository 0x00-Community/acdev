# Screenshots, logs and diagnosis

> acdev 1.x only. acdev 2.x (2.1.1) has no dev session and none of the commands on this page (`shot`, `console`, `network`, …). For the runtime's own checks run `acdev runtime doctor`.

Synced with docs/agents on 2026-11-24

When something looks wrong or a test fails, these commands show what the session is doing: pictures, the pages' console and network, what lies under a point, how a page is drawn, one merged timeline, and a folder of evidence to keep. They all take `--session` like the commands in [Looking at and driving a session](drive.md).

## Pictures

- `acdev shot <web>` writes a PNG of one window (default `./<web>.png`). The desktop's page alone has no panels it pinned (Dock, menu bar); use `screen` to see them.
- `acdev screen` writes the whole screen with every window composed (default `./screen.png`).
- Both take `--ref w3.12` (only that element or window) or `--rect X,Y,W,H` (logical pixels); an element out of view, or a rectangle past the edge, is an error. In the guest the picture comes back over the debug channel and is written on your machine.

## Console and network

- `acdev console`: the pages' `console.*` lines and uncaught errors. `--level` (`log`, `info`, `warn`, `error`, `debug`, or `errors`), `--web` for one page, `--follow` to keep printing. `--since reload` starts at the last reload of `acdev dev`; `--since N` from entry N. Without `--since` only the newest 500 entries of each page come, with a line saying how many older ones are not shown.
- `acdev network`: the pages' fetch, XHR, WebSocket and EventSource requests and the images, stylesheets and fonts they load, with status, size, time and how they ended. `--failed` keeps failures and status 400 and above.
- In the guest without `--web`, every page process answers (the desktop, its panels, the lock page, every app including sandboxed ones) and the entries come in time order. The end of the output prints a cursor (`next: key=seq,…`) to pass to `--since`; a process that does not answer is named.

## What is under a point

`acdev hit X Y` prints the topmost window there and which part of it (page, title bar, desktop panel, native window), the point inside it, and on a page the element a click would reach (after `pointer-events: none`), its parents, and the `pointer-events: none` elements it passed through, as refs. Good for "my click does nothing": it shows what is actually on top.

## How a page is drawn

`acdev render` shows, for every page (or `--web`, `--window`): whether it rasters on the GPU (and which adapter) or the CPU, who composes its glass, and one row per layer with a `backdrop-filter`: glass or frost, its glass group, the element, how it is drawn (`gpu-glass`, `cpu-glass`, `cpu-glass-frosted`, `frost`, `compositor`) and why it is degraded (`no-gpu`, `cpu-cannot-refract`, `group-full`).

## Waiting for a condition

`acdev wait` waits until something holds, instead of a fixed sleep:

| Condition | Holds when |
| --- | --- |
| `page <web>` | the page answers (one that is not there yet is waited for) |
| `window <w3\|app\|title>` | the window is there (`--focused`, or `--gone`) |
| `element <text>` | an element with that text is shown (`--gone` for gone) |
| `stable` | the element tree (or one element: `--ref`, `--selector`) did not change for the quiet time |
| `network-idle` | no request was open for the quiet time |
| `eval <web> <expression>` | the expression turns true |
| `service <name>` | a desktop service is up |

It asks every 100 to 500 ms, prints the value it ended on as JSON and how long it took. Past `--timeout` (default 30 s) it prints what it last saw, keeps evidence (below) and exits 1.

## Evidence

`acdev evidence [label]` keeps what the session shows right now in a new folder `./.acde/evidence/<UTC time>-<label>` (never overwriting): the screen, the webs, the element tree with every window, the console and the network requests; in the guest also the journal from `--since` (default the last 2 minutes) for the session manager, the compositor, the desktop backend and every other unit, in one time order. What could not be taken is named in an `.error.txt` and in `manifest.json`; a session that does not answer still leaves the journal and the reason. Tokens and secrets are masked as they are collected. Failing tests and timed-out waits leave the same kind of folder.

## One timeline

`acdev timeline` merges, by time: in the guest, the journal (session manager, compositor, desktop backend, page processes), the pages' console and network, and acdev's own steps (`act`, `input`, `wait`, from this and earlier commands). The guest's clock is aligned with yours by one round trip, shown in the header. Default: the last two minutes; `--since`/`--until`, `--source host,console,network,journal`, `--kind call,act,…`, `--window`, `--json`.

## DevTools

`acdev devtools [web]` opens the DevTools of Chrome or Edge on a page (by name, app id, `desktop`, a window title, or `services` for the background services); it prints the address, and only the address when there is no Chrome or Edge (`ACDEV_BROWSER` names the browser, `none` opens nothing). F12 in a window does the same and brings open DevTools to the front. In the guest each page process has its own port, forwarded to your machine.

## Guest-only diagnosis

Three commands work only in an acdev guest (`--session vm`), because they reach the Dopame session manager, the Dopame backend and the system agent:

- `acdev call manager|desktop <method> [json]`: one call through the session manager's debug connection. `manager` allows only what reads state and what tests need (`apps.list`, `windows.screenshot`, `lock.status`, `approvals.pending`, `approvals.show`, the state methods of `session`); `desktop` calls the Dopame backend, which refuses the sensitive methods (answering confirmations, grants, secrets).
- `acdev approvals [show <id>]`: lists the system confirmations waiting for the person, or puts one on the screen. acdev does not answer them: the confirm page is a window, and allowing, denying and typing the password are `act` steps, as the person would do. An Agent's request never shows by itself, and input from acdev does not count as the person being there.
- `acdev explain <audit id>`: the system agent works out why it decided an audit record as it did: the facts, every rule of the policy in order with whether it hit and why, the action taken and the rule that chose it, and the model's review when a model decided. A production system has no acdev key and refuses.

## For developers

[devtools-driver-mcp.md](../../../agents/devtools-driver-mcp.md).
