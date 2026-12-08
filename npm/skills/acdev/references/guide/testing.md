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

## acdev 1.x: acdev test

This section documents the 1.x tools. They need a 1.x installation of acdev and Bun, and none of these commands exists in 2.x.

`acdev test` tests your app in the real runtime: each test gets a fresh, isolated `acdev dev` session, and a Playwright-like API finds elements, clicks, types, asserts, and compares screenshots. Requires Bun, even when the project itself runs on Node.js.

### A first test

Test files are named `*.e2e.ts` (or `.tsx`, `.js`, `.mjs`, `.mts`) and can live anywhere in the project:

```ts
// e2e/tasks.e2e.ts
import { test, expect } from 'acdev/test'

test('adds a task', async ({ app }) => {
  await app!.getByRole('textbox', { name: 'New task' }).fill('Buy milk')
  await app!.getByRole('button', { name: 'Add' }).click()
  await expect(app!.getByRole('listitem')).toHaveCount(1)
})

test('starts empty again', async ({ app }) => {
  await expect(app!.getByRole('listitem')).toHaveCount(0)
})
```

```sh
acdev test
```

Plain `bun test` does not match `*.e2e.*`, so unit tests and end-to-end tests stay out of each other's way. `acdev test` resolves `acdev/test` and `acdev/driver` to the acdev that is running it, so the project does not need to install anything.

### Fixtures

The test function receives:

| Name | What it is |
| --- | --- |
| `app` | For an app project, its window (`AppWindow`); for a desktop project, `null` |
| `acde` | The whole session (`Acde`): open apps, take screenshots, emulate, fake requests, and more |
| `home` | This test's temporary `HOME` |
| `settings` | The settings for this run |

### Isolation

Each test gets:

- Temporary `HOME` and `XDG_*` directories, and in-memory storage only;
- A 1280 × 800 screen, light mode, and no autostart items;
- Headless by default (`--headed` to watch in a window), with a 60-second timeout per test (`--timeout`); the time the session takes to start counts. On Linux CI without a GPU the runtime draws on the CPU through the software Vulkan driver (lavapipe), which must be installed and is slow; see [Platform support](../reference/platforms.md).

Builds go into `.acde/test`, results into `.acde/test-results`.

A test's session does not count as the project's `acdev dev`: an `acdev dev` you run on the same project while tests run starts and keeps running, and commands such as `acdev eval` and the MCP tools use yours, never a test's (only `--session <pid>` reaches a test's session).

### Locators

The same locators as Playwright, matched against the **semantic tree** (the accessibility tree):

```ts
app.getByRole('button', { name: 'Save' })
app.getByText('Saved')
app.getByLabel('Email')
app.getByPlaceholder('Search')
app.getByTitle('Close')
app.getByAltText('Avatar')
app.getByTestId('submit')          // data-testid
app.locator('ul.tasks > li')       // CSS selector
app.getByRole('listitem').filter({ hasText: 'Milk' }).first()
app.getByRole('listitem').filter({ has: app.getByRole('checkbox', { checked: true }) })
app.getByRole('button', { name: 'Save' }).or(app.getByRole('button', { name: 'Retry' }))
app.locator('li').and(app.getByText('Milk'))
```

Locators are lazy: they are resolved again against the latest tree every time they are used. Actions require **exactly one** match; with several, they fail instead of guessing.

Adjacent text in one element is one name, as written: JSX `{rate}%` is `100%`.

An app run on its own shows its window menus on the title bar ([Windows](window.md#menus)), and they are in the tree: click the menu, then the item.

```ts
await app.getByRole('menuitem', { name: 'File' }).click()
await app.getByRole('menuitem', { name: 'New' }).click()
await app.keyboard.press('Control+N')   // an item's shortcut runs it too
```

`filter` takes `hasText`, `hasNotText`, `has` and `hasNot` (another locator, looked for inside each element). `or` matches what either locator matches, in document order; `and` what both match.

A CSS locator (`locator`, `getByTestId`, `getByPlaceholder`, …) also matches elements that are not rendered, as in Playwright: `toHaveCount` counts them, `toBeVisible` / `toBeHidden` / `isVisible()` / `waitFor({ state })` tell whether an element is rendered, and actions wait until it is. Elements found through the semantic tree (`getByRole`, `getByText`, `getByLabel`) are always rendered ones.

### Actions

```ts
await locator.click()
await locator.dblclick()
await locator.hover()
await locator.fill('text')       // replaces
await locator.type('text')       // appends
await locator.clear()
await locator.press('ctrl+a backspace') // key names: see "Key names" in Debugging
await locator.selectOption('beta')
await locator.check() / uncheck() / setChecked(true)
await locator.dragTo(other)
await locator.scroll(400)
```

`click`, `fill`, and similar actions wait for the element to be enabled (not `disabled`), and retry until the timeout when they fail. The keys `press` takes are listed under [Key names](tools.md#key-names). A `click` is a real pointer click, so the window it lands in takes the keyboard as it would for a person; `press` gives its window the keyboard first when another window has it, the desktop included, so `fill(...)` then `press('Enter')` reaches the field that was filled.

`click`, `dblclick` and `hover` take `modifiers`, the keys held meanwhile: `Shift`, `Control`, `Alt`, `Meta`, or `ControlOrMeta`, which is `Control` on every system because pages see a Linux environment everywhere (see [Web platform support](../reference/web.md)).

```ts
await locator.click({ modifiers: ['Shift'] })
const size = await locator.evaluate((element, unit) => element.getBoundingClientRect().width + unit, 'px')
```

`locator.evaluate(fn, arg)` runs a function in the page with the element and one JSON argument, and returns its JSON result.

For input that is not aimed at one element, `app.mouse` and `app.keyboard` send raw events at page coordinates (CSS pixels, as `getBoundingClientRect()` gives them):

```ts
await app.mouse.move(40, 120)
await app.mouse.down()
await app.mouse.move(240, 120, { steps: 8 })   // a drag, eight moves a frame apart
await app.mouse.up()
await app.mouse.click(300, 200, { button: 'right' })
await app.mouse.wheel(0, 400)

await app.keyboard.press('Control+a')
await app.keyboard.type('Hello')               // key presses; characters without a key go in as text
await app.keyboard.insertText('你好')           // as the input method commits it
await app.keyboard.down('Shift')
await app.keyboard.up('Shift')
```

### Assertions

```ts
await expect(locator).toBeVisible()
await expect(locator).toHaveText('Done')
await expect(locator).toContainText('Done')
await expect(locator).toHaveValue('42')
await expect(locator).toHaveCount(3)
await expect(locator).toBeChecked()
await expect(locator).toBeDisabled()
await expect(locator).toBeFocused()
await expect(locator).toHaveAttribute('aria-expanded', 'true')
await expect(locator).not.toBeVisible()

await expect(locator).toHaveClass(/active/)
await expect(locator).toHaveCSS('color', 'rgb(255, 0, 0)')    // the computed style
await expect(locator).toHaveJSProperty('checked', true)
await expect(locator).toBeEmpty()
await expect(locator).toBeEditable()
await expect(locator).toBeInViewport({ ratio: 0.5 })

await expect(app).toHaveTitle('Notes')
await expect(app).toBeOpen()
```

`toHaveText` and `toContainText` compare the element's text content, as in Playwright: the text inside it, whitespace collapsed, not its accessible name. An `<output aria-label="Display">18</output>` has the text `18`; locators such as `getByText` and `getByRole(…, { name })` match the accessible name (`Display`). `locator.textContent()` reads the text content, `locator.name()` the accessible name.

UI assertions retry until the timeout (5 seconds by default). `expect` on any other value is the `expect` from `bun:test`.

`expect.poll` retries a `bun:test` matcher on a value the test reads itself, until it passes or the timeout runs out. `expect.soft` records a failure and lets the test go on; the test fails at its end with every soft failure listed.

```ts
await expect.poll(() => app.evaluate<number>('window.saved'), { timeout: 2000 }).toBe(3)
await expect.soft(app.getByRole('heading')).toHaveText('Notes')
expect.soft(total).toBe(42)
```

### Screenshots

```ts
await expect(app).toHaveScreenshot()
await expect(app.getByRole('textbox')).toHaveScreenshot('field', { maxDiffPixels: 20, mask: [app.getByTestId('clock')] })
```

- Baselines live next to the test file in `__screenshots__/<file name>/<name>-<platform>.png`. If there is no baseline, one is written; if the `CI` environment variable is set, that is an error instead.
- Screenshots are taken until two in a row are identical, and only then compared; on a mismatch, it keeps retaking until the timeout.
- On failure, three images, `-actual`, `-expected`, and `-diff`, are written to the results directory.
- `acdev test -u` rewrites the baselines.
- Options: `maxDiffPixels`, `maxDiffPixelRatio`, `threshold` (default 0.2), `mask`, `timeout`.

### Network, file pickers, clipboard

```ts
// Fake responses
await app.route('/api/todos', { json: [{ id: 1, title: 'mocked' }] })
await app.route('**/avatar.png', { abort: true })

// Wait for a request or a log entry (call first, then trigger)
const request = app.waitForRequest('/api/save', { method: 'POST' })
await app.getByRole('button', { name: 'Save' }).click()
await request

// Answer file pickers in advance (null: as if the user cancelled)
await acde.chooseFiles(['/tmp/a.txt'])
await acde.chooseFolder('/tmp/project')
await acde.chooseSaveFile('/tmp/out.md')
await acde.chooseButton(1)
await app.getByRole('button', { name: 'Open folder' }).click()

// Dark mode
await acde.emulate({ colorScheme: 'dark' })

// Clipboard (headless sessions have their own)
await acde.setClipboard('hello')
```

Tests run headless unless `acdev test --headed`, and a headless session shows no picker dialog: a picker the page opens without an answer fails and the page sees it as cancelled. So call `chooseFolder`, `chooseFiles` or `chooseSaveFile` before the action that opens the picker; each answer serves the next picker of its kind. `chooseButton(index, checked?)` (or `null` to cancel) answers the next message box the runtime shows for the app's backend (an Electron app's `dialog.showMessageBox`).

To check a style or a box, evaluate in the page: `await app.locator('h1').evaluate((element) => getComputedStyle(element).color)`, or `getBoundingClientRect()` as in [Actions](#actions).

### Time, dialogs and page setup

`app.clock` takes over the page's time, so a test of a timer does not wait for it:

```ts
await app.clock.install({ time: '2026-01-01T09:00:00Z' })   // Date, performance.now, timers and animation frames
await app.clock.fastForward('25:00')                         // jump ahead; each timer that is due fires once
await app.clock.runFor(1000)                                 // step ahead; every timer fires at its own time
await app.clock.pauseAt('2026-01-01T10:00:00Z')
await app.clock.resume()
await app.clock.setFixedTime(0)                              // Date stands still; timers go on
await app.clock.setSystemTime('2030-06-01')                  // moves Date only
```

Times are milliseconds since 1970, a `Date` or a date string; durations are milliseconds, `"mm:ss"` or `"hh:mm:ss"`. An installed clock stays until the page reloads. CSS animations and transitions keep running on real time.

acdev runtime has no dialog for the user to click: an `alert` is drawn in the window, `confirm` answers false and `prompt` null. A test answers the next one in advance:

```ts
await app.answerDialog({ accept: true })              // the next confirm answers true
await app.answerDialog({ text: 'Untitled' })          // the next prompt answers this text
const shown = app.waitForDialog({ type: 'confirm' })  // call first, then trigger
await app.getByRole('button', { name: 'Delete' }).click()
expect((await shown).message).toBe('Delete this note?')
await app.dialogs()                                   // every dialog the page showed, and how it was answered
```

To start a test from a prepared page:

```ts
test('opens the saved draft', { size: [480, 640], localStorage: { draft: 'Hello' } }, async ({ app }) => {
  await expect(app!.getByRole('textbox')).toHaveValue('Hello')
})
```

The options come second or third (`test(name, options, body)` or `test(name, body, options)`): `timeout`, `size` (the page's width and height) and `localStorage` (written before the page loads). They do what these calls do inside a test:

```ts
await app.seedLocalStorage({ draft: 'Hello' })   // writes the entries, then reloads the page
await app.resize(480, 640)                        // the page's size, without the title bar
await app.addInitScript('window.testing = true')  // runs before the page's own scripts, on every load
await app.reload()
```

`size` and `localStorage` need the `app` fixture, so they work in an app project, not with `--desktop`.

### Approvals

Declared capabilities need no answer. Only the camera and the microphone ask the user (see [Capabilities](capabilities.md#camera-and-microphone)), the first time the page calls `getUserMedia()`, and idle detection (`idleDetection`, when the page calls `IdleDetector.requestPermission()`). Every test starts with an empty home, so nothing is decided yet and no prompt is answered by itself: the call waits until the test answers:

```ts
import { expect, test } from 'acdev/test'

test('records once the user allows the microphone', async ({ app, acde }) => {
  await app!.getByRole('button', { name: 'Record' }).click()
  await acde.allow({ capability: 'microphone' })
  await expect(app!.getByText('Recording')).toBeVisible()
})
```

`acde.allow()` and `acde.deny()` wait for a matching prompt (`{ app, capability }`, both optional) and answer it; `acde.permissions()` lists what waits and what was decided; `acde.revoke(app, capability)` takes a decision back. To test how the app behaves when the user says no, `deny` the prompt: `getUserMedia()` then rejects with `NotAllowedError`.

`acde.action(app, action, args?, { update?, signal? })` calls an action the app declares, as `acdev action` does, and returns the answer: `{ ok: true, output }` or `{ error: { code, message } }`, with `approved: false` in a session on this machine and `untrusted: true` in the guest. `update` gets `{ kind: 'pending' }` and `{ kind: 'progress', done, text? }`; aborting `signal` cancels the action.

```ts
const answer = await acde.action('notes', 'export', { format: 'md' })
expect(answer).toMatchObject({ ok: true, output: { path: expect.stringMatching(/\.md$/) } })
```

### Failures

Each run of `acdev test` gets its own folder `.acde/test-results/<UTC time>-run/`; the newest 20 runs are kept, older ones are deleted, and a run in which every test passed leaves no folder. A failed test leaves these in `<run>/<file>/<test>/` (with `--retries`, attempt n in `<test>.attempt-n/`):

`error.txt` `output.log` `screen.png` `webs.txt` `snapshot.txt` `windows.json` `console.txt` `network.txt` `timeline.txt` `redacted.json` `manifest.json` `trace.txt`, and with `--vm` also `journal.txt` (the guest journal from the start of the test). These are the files `acdev evidence` takes, private parts covered the same way (see [Evidence](tools.md#evidence)); what could not be taken is named in `<file>.error.txt` and `manifest.json`.

A test that runs out of time fails with `TimeoutError: the test did not finish within <ms> ms (its timeout: --timeout, or the one given to test())` and leaves the same files, taken at that moment.

A test whose session does not start has no screen to save: it leaves `error.txt` and `output.log`, the whole output of that test's `acdev dev`. The error says how far the start got, then quotes the last 40 lines of that output (an app that cannot start says why there, for example `Notes needs "clock" (service not running)`):

| The error starts with | What happened |
| --- | --- |
| `acdev dev exited (<code>) before it was ready:` | `acdev dev` ended with that exit code: the build failed, or acdev runtime refused the app |
| `acdev dev (pid <pid>) did not register a session within <n> s in <dir>`, then `no session yet: its build did not finish, or acdev runtime did not start listening; last output:` | The build or the start of acdev runtime took longer than the test's timeout allows |
| `acdev dev did not start within <n> s:`, then `acdev runtime runs and answers, but no window appeared (pages: 0, windows: 0) and no approval prompt waits; last output:` | acdev runtime runs, but the app opened no window |

With `--trace`, every test leaves a `trace.html`: each action and assertion, with its duration and result, and a full-screen screenshot after each step.

With `--video`, a failing test also leaves `video.png`, an animated PNG of the screen (four frames a second, the last 600 that differ); `--video=on` keeps one for every test. With `--retries`, the directory holds what the last attempt left.

### Commands

```sh
acdev test                        # all *.e2e.* in the project
acdev test e2e/tasks.e2e.ts       # specific files
acdev test -t "adds"              # only tests whose names match this regular expression
acdev test --headed               # watch in a window
acdev test --desktop dopame       # run the app in the dopame desktop
acdev test --bail --timeout 30000
acdev test --trace
acdev test -u                     # update screenshot baselines
acdev test --workers 2            # two files at a time
acdev test --retries 1 --video    # run a failing test once more; keep a video of failing tests
```

Several files run at once: half the machine's cores, at most 4, and one at a time with `--headed` or `--bail` (`--workers` sets it). Each worker builds into its own directory (`.acde/test`, `.acde/test-2`, …). A test that fails is run again `--retries` times, each time on a fresh session with its own timeout; when a later attempt passes, the test passes and a line says `passed on attempt 2 of 2 (flaky)`.

With `-t`, a file in which no test matches is skipped and does not count as failed (`acdev test: e2e/approval.e2e.ts: no test matches -t "saves", skipped`); if no test matches in any file, `acdev test` prints `acdev test: no test matches -t "<pattern>" in <n> files` and exits with code 1.

Each run writes `.acde/test-results/last-run.json` (`{status, failed: [{file, test}]}`, as Playwright does). `acdev test --last-failed` runs only the tests listed there, each file with a pattern of its failed tests; when the last run left none, it says so and exits 0. It cannot be combined with `-t`.

Each file prints the output of its own `bun test` run as it goes; when several run at once, a file's output is printed in one piece when the file ends. The run ends with one summary line:

```text
acdev test: 5 tests in 2 files: 4 passed, 1 failed, 1 not run (skipped, todo, or not matched by -t); failed: e2e/notes.e2e.ts
  what the failing tests left: /path/to/notes/.acde/test-results/20261123T140506.789Z-run
```

- It counts the tests of the files that ran: how many ran, in how many files, how many passed and failed, and, when there are any, how many did not run (`test.skip`, `test.todo`, and tests that `-t` left out). The numbers come from the report `bun test` writes for each file.
- `failed:` names the files with a failing test (a file passes when all its tests did). A file that left no report (it failed to load, or its run was killed) is named instead of counted: `; not counted: e2e/broken.e2e.ts (bun test left no report: the file did not load, or its run was killed)`. `; <n> files skipped (no test matches -t)` and `; <n> files not run (--bail)` are added when that applies. The indented line under it appears when a failing test left files.

The exit code is 0 when nothing failed and 1 otherwise. A project with no e2e test yet (a new one) is not a failure: `acdev test` says so, points here, and exits with code 0.

### Editor types

`acdev/test` exports the types of everything it hands you, so helpers can be typed: `Fixtures` (the test body's argument), `AppWindow` (the `app` fixture), `Locator`, `Acde`, and the option and result types listed in the [Testing API](../reference/testing.md).

```ts
import { test, expect, type AppWindow, type Locator } from 'acdev/test'

async function enter(app: AppWindow, keys: string[]): Promise<Locator> {
  for (const key of keys) await app.getByRole('button', { name: key }).click()
  return app.locator('#display')
}

test('adds', async ({ app }) => {
  await expect(await enter(app!, ['1', '+', '2', '='])).toHaveText('3')
})
```

`acdev test` resolves `acdev/test` on its own at run time, but your editor does not know where it is. For now, add `paths` to the project's `tsconfig.json` pointing at the type declarations in the install directory, with the absolute path of your home directory (`tsconfig.json` does not expand `~` or `%USERPROFILE%`):

```jsonc
{
  "compilerOptions": {
    "skipLibCheck": true,
    "paths": {
      "acdev/test": ["/home/me/.acdev/current/lib/acdev/dist/types/e2e/index.d.ts"],
      "acdev/driver": ["/home/me/.acdev/current/lib/acdev/dist/types/driver/index.d.ts"]
      // Windows: "C:/Users/me/.acdev/current/lib/acdev/dist/types/e2e/index.d.ts"
    }
  }
}
```

`acdev test` reads the same `paths` and replaces these two entries with its own, so they do not change how tests run. A separate types package will follow.

### The driver alone

`acdev/driver` also works in any Node.js or Bun script. Outside `acdev test` nothing resolves `acdev/driver` by itself: link the installed acdev into the script's project once (it is a package named `acdev`; types come with it):

```sh
cd ~/.acdev/current/lib/acdev && bun link    # npm link with Node.js
cd ~/my-scripts && bun link acdev           # npm link acdev
```

The link points at the version that is installed now; link it again after `acdev` is upgraded.

```ts
import { Acde } from 'acdev/driver'

const acdev = await Acde.launch({ dirs: ['./my-app'], headless: true })
await acde.open('notes')
await acde.window('notes').getByRole('button', { name: 'New' }).click()
await acde.close()
```

`Acde.attach()` connects to an `acdev dev` session that is already running. For the full API, see [Reference: Testing API](../reference/testing.md).
