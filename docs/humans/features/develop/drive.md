# Looking at and driving a session

> acdev 1.x only. acdev 2.x (2.1.1) has no dev session and none of the session commands on this page (`webs`, `inspect`, `act`, `eval`, …); they print "is not implemented in the native CLI".

Synced with docs/agents on 2026-11-24

While a session runs, the session commands let you (or a coding agent) see the screen as text, click and type, run code in a page and answer the system's questions, all from the command line. The same tools exist as MCP tools and as the test library, so what you try by hand is what a test or an agent does.

## Which session

Every session command takes `--session`:

- not given: the `acdev dev` whose projects contain the current folder (the deepest one); if you are in none and only one session runs, that one (it says which);
- `--session <pid>`: that `acdev dev`;
- `--session vm`: the session on the screen of the `acdev vm` guest, which is the login page until someone logs in (see [Debugging inside the guest](../guest/guest-sessions.md)).

A session that went away is cleaned up and reported as `acdev dev <pid> is gone`.

## Pages, windows and refs

- `acdev webs` lists the **webs** (each window's page) with their names, and the camera or microphone prompts that wait.
- `acdev inspect` prints the windows (`w0` is the desktop, `w1`, `w2` … the others), then the focused window's elements, one per line with a **ref** like `w1.12`: role, name, value, state. `--find TEXT` keeps only matching elements (exit 2 if none), `--window` picks a window, `--all` shows every window that is not minimized, `--offscreen` adds elements scrolled out of view.
- `acdev query "<css selector>"` finds elements by selector, including what inspect leaves out (not rendered ones are marked `[hidden]`).

A ref stays the same while its element lives (moved, restyled or with new text). When the page replaces the element, it gets a new ref and the old one answers that it is gone; `inspect --find` gives current refs.

## Acting

```sh
acdev act w1.12 click
acdev act w1.3 type "hello"
acdev act w1.3 key "ctrl+a backspace"
acdev act w1 move 100,80
acdev act w1 resize 800x600
```

Element actions: `click`, `double`, `right`, `hover`, `drag` (onto another ref), `type` (appends through the input method), `settext` (replaces the value), `select` (an option of a `<select>`), `key`, `scroll` (pixels), `focus`. Window actions on a window ref: `close`, `minimize`, `restore`, `fill`, `fullscreen`, `move`, `resize`, `raise`, `topmost` (`off` lets it go). Only a normal window moves or resizes; a refused action says why. A drag presses, holds 150 ms and moves in steps a frame apart, like a hand; use `move` to put a window at an exact place.

The answer waits for the page to settle and lists what changed in the window, so another `inspect` is rarely needed. Exit code 1 means the action was not done or the ref does not exist.

## Raw input

`acdev input <web> '<json events>'` sends mouse and keyboard events in the page's CSS pixels: `move`, `down`/`up` with a button, `wheel`, `keydown`/`keyup`, `text`, and `wait` (up to 10 s, to hold a key). Moves are a frame apart, so a run of moves with the button down draws a path. The runtime paces it like a hand (a move right after a press waits 150 ms), because a window follows a title-bar drag only while the button is still down. `acdev pointer x y` moves the real pointer to a screen point (hover effects, screen-edge behaviour).

## Running code and opening things

- `acdev eval <web> "<code>"` runs JavaScript in a page and prints the result as JSON (`-` reads the code from stdin).
- `acdev open` opens like the desktop does: an app by id or name, a file or folder with its default app (or the app named first), an `http(s)` link. In a single-app session the app gets the file or link as its request.

## Answering the system

- **File pickers**: `acdev choose folder|open|save <paths>` answers the next picker of that kind; `--cancel` answers as cancelled. A headless session shows no picker, so answer before the action that opens one.
- **Drag and drop**: `acdev drop <web> <files>` drops files onto a page as a drag from the system would (`dragenter`, `dragover`, `drop`), at `--at X,Y` or the middle.
- **Camera and microphone**: other capabilities are granted when declared; these two ask the person. `acdev permissions` lists waiting prompts and past decisions; `acdev allow`, `acdev deny` (the only prompt, one by id, or one by app and capability, or `--all`) and `acdev revoke <app> <capability>` answer and take back. These stand in for the person's own answer.
- **Appearance**: `acdev appearance` prints dark/light, the glass level and reduced transparency; `--dark`, `--light`, `--glass-level 0|1|2`, `--reduced-transparency on|off` set them. In a host session this changes only that session; in the guest it changes the system setting itself, as the Settings app would.

## For developers

[devtools-driver-mcp.md](../../../agents/devtools-driver-mcp.md) (the commands and the approval commands); the dev requests themselves are in libacde's `docs/agents/dev/dev-ipc.md`.
