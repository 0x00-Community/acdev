# Tutorial: your first app, built and run

Synced with docs/agents on 2026-12-07

By the end you will have a new app built and running in acdev runtime, with a dependency added and a test script run. You need acdev 2.x installed; neither Bun nor Node.js is needed. If the runtime cannot start, run `acdev runtime doctor` first.

## 1. Create the project

```sh
acdev new my-app --yes
cd my-app
```

`acdev new` asks what it needs in a terminal; `--yes` takes the defaults. The templates are `html` (the default) and `desktop` (`--template desktop`); `--backend` adds a `server.ts` backend to an HTML app. `acdev new` also runs `acdev pm lock` and `acdev pm install`. Templates and options: `acdev new --help` and [acde-new.md](../../agents/acde-new.md).

## 2. Build and run it

```sh
acdev check
acdev build                  # a package in .acde/
acdev runtime app ./.acde    # a desktop project: acdev runtime desktop ./.acde
```

A window opens with your app. This is what the generated `dev` script runs. It does not watch your files: after an edit, build and start it again.

## 3. Add a dependency

Write the package into `dependencies` in `package.json`, then:

```sh
acdev pm lock       # resolve it and update acde.lock
acdev pm install    # install it into node_modules
```

Commit `acde.lock`. In CI use `acdev pm install --frozen-lockfile`.

## 4. The backend

With `--backend`, `server.ts` exports a `fetch` handler that runs in acde, and the page calls it with `fetch('/api/hello')`. It does not listen on a port. `acdev build` bundles it, and refuses `bun:` and `node:` imports.

## 5. Write and run a test

acdev 2.x has no `acdev test`. Write a script that throws when a check fails, bundle it with esbuild, and run it with `acdev run`; the exit status is 1 when a check failed. See [Testing](../features/develop/testing.md#tests-in-acdev-2x).

Next: run the real Dopame OS in a guest, see [the guest tutorial](guest.md).
