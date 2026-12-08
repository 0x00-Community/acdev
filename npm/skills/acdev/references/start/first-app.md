# First app

## Create

```sh
acdev new my-app
```

In a terminal, `acdev new` asks for project settings. To create a plain HTML app with an acde backend without prompts:

```sh
acdev new my-app --template html --backend --yes
```

Omit `--backend` for a static app, or use `--template desktop` to create a desktop. Use `--no-install` to skip installing project dependencies.

## Run

Build the package and open it with acde:

```sh
cd my-app
acdev build
ACDE_PATH="$PWD/.acde" acde app my-app
```

Close the window or press Ctrl+C to stop. Rebuild the package after changing the project's files.

## Add a capability

Let's have the app keep a file of its own. This example uses the `html` template; in a framework template, add only the `capabilities` line to its `acde.config.jsonc` (it has no `entry`, and should not get one) and put the code in one of the framework's source files.

First, request the `fs` capability in `acde.config.jsonc`:

```jsonc
{
  "type": "app",
  "id": "my-app",
  "label": "My App",
  "icon": "files",
  "entry": "index.html",
  "capabilities": { "fs": true }
}
```

Then in `src/main.js`:

```js
import { fs } from 'acde:fs'

const status = document.querySelector('#status')
await fs.writeFile('private', 'hello.txt', 'Hello from my app')
const { text } = await fs.readText('private', 'hello.txt')
const roots = await fs.roots()
status.textContent = `${text} (roots: ${roots.map((r) => r.id).join(', ')})`
```

Build and open the app again to see `Hello from my app (roots: private)`. With `"fs": true` an app gets a private folder of its own (the root `private`) and whatever folder the user picks for it. See [Files and folders](../guide/files.md) for shared folders and approvals.

## Build and check

```sh
acdev check   # check the config and entry
acdev build   # build into .acde/
```

`.acde/` is the **package** the runtime understands: a directory with a `package.json` whose `acde` field is the **manifest** (what the package contains), plus the build output for the web pages and backend. To have the Dopame desktop on your machine list the app, copy `.acde/` into the package directory as a folder named after the app id; see [Install](install.md#install-the-dopame-desktop). (acdev 1.x had `acdev install` for this; 2.x has no such command.)

## Next steps

- [Project layout](project.md)
- [Configuration](../guide/config.md)
- [Backend](../guide/backend.md)
