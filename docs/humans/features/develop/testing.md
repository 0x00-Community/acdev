# Testing

## Tests in acdev 2.x

acdev 2.x (2.1.1) has no `acdev test` command; running it prints `"test" is not implemented in the native CLI`. The 1.x end-to-end test kit (`acdev/test`, `acdev/driver`, `*.e2e.ts` files) ran only on Bun and does not ship with 2.x. Nothing in 2.x drives an app's window from a test yet.

What works now is a test script that acde runs:

- `acdev run <file> [args...]` runs one JavaScript module in acde. Its exit status is the result: 1 when the module throws or a promise rejects without a handler, 0 when it finishes.
- `acdev run` loads plain JavaScript. Bundle a TypeScript test, and the project code it imports, into one module with esbuild first. acdev tests itself this way (`npm/test/native/run.sh` in the acdev repository).
- The script runs without a window or a page: it has no DOM and no browser or Node.js APIs. It suits the logic of an app, not its screens. Report a failure by throwing.

```ts
// test/cart.test.ts
import { total } from '../src/cart'

function check(ok: boolean, what: string): void {
  if (!ok) throw new Error(`failed: ${what}`)
}

check(total([]) === 0, 'an empty cart costs nothing')
check(total([{ price: 2, count: 3 }]) === 6, 'price times count')
```

```sh
esbuild test/cart.test.ts --bundle --format=esm --platform=neutral --outfile=.acde-test/cart.mjs
acdev run .acde-test/cart.mjs && echo passed
```

Use a native esbuild executable: esbuild's own builds need neither Node.js nor Bun. When the bundle imports npm packages, add `--main-fields=module,main`. Keep the output directory (here `.acde-test/`) out of git.

## acdev 1.x: acdev test and the driver

This section documents the 1.x tools. They need a 1.x installation of acdev and Bun, and none of these commands exists in 2.x.

Synced with docs/agents on 2026-11-24

`acdev test` runs end-to-end tests that drive your app or desktop the way a person does: find elements, click, type, check what the screen says, compare screenshots. Tests use a Playwright-like API from `acdev/test`, and each test gets a fresh, isolated session, so tests do not depend on each other or on your own data.

### Writing a test

Test files are named `*.e2e.ts` (also `.tsx`, `.js`, `.mjs`, `.mts`) and can live anywhere in the project. Plain `bun test` does not match them, so unit tests and end-to-end tests stay apart.

```ts
import { test, expect } from 'acdev/test'

test('adds a task', async ({ app }) => {
  await app!.getByRole('textbox', { name: 'New task' }).fill('Buy milk')
  await app!.getByRole('button', { name: 'Add' }).click()
  await expect(app!.getByRole('listitem')).toHaveCount(1)
})
```

`acdev test` resolves `acdev/test` and `acdev/driver` to the acdev running it, so the project installs nothing for it. What a test gets:

| Fixture | What it is |
| --- | --- |
| `app` | the app's window (for a desktop project, `null`) |
| `acdev` | the whole session: open apps, take screenshots, emulate, fake requests |
| `home` | this test's temporary home folder |
| `settings` | the run's settings |

The API covers: **locators** by role, text, label and more, matched against the accessibility tree; **actions** (click, fill, type, press, select, check, drag); **assertions** that retry until they hold (`toBeVisible`, `toHaveText`, `toHaveCount`, …); **screenshots** with baselines; **network** fakes (`route`) and waiting for requests; **file pickers** and the **clipboard**; **time** control (`clock.install`, `fastForward`, `runFor`, `pauseAt`), dialogs and page setup; camera and microphone **approvals**. The agent skill's testing guide has the full list.

### Isolation

Each test gets a new `acdev dev`:

- temporary home and `XDG_*` folders, storage in memory only;
- a 1280 × 800 screen, light mode, reduced motion, no autostart items;
- headless unless `--headed`;
- its own build folder, outside the project like `acdev dev`'s (see [the dev session](dev-session.md)).

A test's session does not count as the project's `acdev dev`: one you run yourself keeps running, and `acdev eval` and the MCP tools never pick a test's session (only `--session <pid>` reaches it).

### Running

```sh
acdev test                                   # every *.e2e.* in the project
acdev test e2e/notes.e2e.ts -t saves --headed
acdev test --last-failed
```

| Option | Meaning | Default |
| --- | --- | --- |
| `-t PATTERN` | only tests whose names match | |
| `--headed` | show the windows | headless |
| `--desktop ID\|DIR` | run the app inside that desktop | the app alone |
| `--vm` | run in the logged-in session of the acdev guest (below) | |
| `--timeout MS` | per test, including the time the session takes to start | 60000 |
| `--bail` | stop at the first failure | |
| `--workers N` | files at once | half the cores, at most 4 (1 when headed or with `--bail`) |
| `--retries N` | run a failing test again; passing later means flaky | 0 |
| `--trace` | a screenshot after every step and a `trace.html` per test | |
| `--video[=on]` | an animated PNG of the screen of failing tests (`=on`: of every test) | |
| `-u`, `--update-screenshots` | rewrite the screenshot baselines | |
| `--last-failed` | only the tests that failed last time | |

The run ends with one line: `acdev test: N tests in M files: P passed, F failed`, then the failing files, files that could not be counted (a file that did not load), and files skipped because no test matched `-t`. If no test matches `-t` at all, it says so and exits 1.

### Screenshots

`await expect(app).toHaveScreenshot()` takes shots until two in a row are the same, then compares with the baseline (pixel differences counted like pixelmatch, anti-aliased edges ignored; `maxDiffPixels`, `maxDiffPixelRatio`, `threshold` and `mask` adjust it). The first run writes the baseline next to the test file in `__screenshots__/<file>/<name>-<platform>.png`; with `CI` set, a missing baseline is an error instead. A failed comparison writes `-actual`, `-expected` and `-diff` images.

### When a test fails

Everything a failing test left goes to `.acde/test-results/<time>-run/<file>/<test>/`: the error, the session's output, the screen, the webs, the element tree with every window, the console and network, a trace, and the screenshot diffs. The newest 20 runs are kept; a run where everything passed leaves nothing. If the session itself did not start, the error says why (the build failed, the runtime refused the app, no window appeared) with the last lines of output.

### Testing inside the guest

`acdev test --vm` runs the tests in the session that is logged in on the screen of the `acdev vm` guest, against what is installed there; it does not start `acdev dev`. Before starting it sets that user's password to `ACDEV_VM_PASSWORD` (default `dopame-dev`, for tests of the lock page) and resets failed-login counters. One file at a time, every test in the same session; `home` is that user's home, and tests clear their own state. The tests do not need to be inside an acde project on your machine. Not with `--desktop` or `--headed`.

### The driver in your own scripts

`acdev/driver` works in any Node.js or Bun script: `Acde.launch({dirs, headless})` starts a session, `Acde.attach()` connects to a running one (`{session: 'vm'}` for the guest). Link the installed acdev into the script's project once (`bun link` in `~/.acdev/current/lib/acdev`, then `bun link acdev`), and again after upgrading.

### For developers

[devtools-driver-mcp.md](../../../agents/devtools-driver-mcp.md) (the driver, screenshots, traces, e2e), [cli-tests.md](../../../agents/cli-tests.md) (acdev's own tests).
