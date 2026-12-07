# Tutorial: your first app, run and debugged

Synced with docs/agents on 2026-12-07

By the end you will have a new app running in acdev-win, the window emulator, looked at it and clicked it from the command line, and run an end-to-end test. You need acde installed (`npm install -g acde`, see [Installing acde](../features/setup/install.md)), which runs on Node.js ≥ 22.3 or Bun ≥ 1.4; the test step needs Bun. If `acde dev` cannot start, run `acde doctor` first.

## 1. Create the project

```sh
acde new my-app
cd my-app
```

`acde new` asks what it needs in a terminal; `--template react` (or vue, svelte, …) picks a framework, `--yes` takes the defaults. Templates and options: [acde-new.md](../../agents/acde-new.md).

## 2. Run it

```sh
acde dev
```

A window opens with your app. Edit a source file and save: acde rebuilds and reloads. How the dev session works: [acde-dev.md](../../agents/acde-dev.md).

## 3. Look at it from another terminal

Leave `acde dev` running. In a second terminal, in the same project directory:

```sh
acde webs                 # the pages the session runs
acde inspect              # the screen as text; each element has a ref like w1.12
acde act w1.12 click      # click that element (use a ref inspect printed)
acde eval my-app 'document.title'
acde shot my-app          # a PNG of the window; prints its path
acde console              # the page's console output and errors
```

Every session command and its options: [devtools-driver-mcp.md](../../agents/devtools-driver-mcp.md).

## 4. Write and run a test

Put a file ending in `.e2e.ts` in the project (the acdev skill's `npm/skills/acdev/references/guide/testing.md` has "A first test"), then:

```sh
acde test
```

Each test gets its own isolated session, headless unless you pass `--headed`.

## 5. Build and install

```sh
acde build      # a package in .acde/
acde install    # build, then install it on this machine's desktop
```

Next: run the real Dopame OS in a guest, see [the guest tutorial](guest.md).
