# Checking, building and installing

Synced with docs/agents on 2026-11-24

The runtime reads only **packages**: a folder whose `package.json` carries the manifest in its `acde` field. `acde.config.jsonc` is read only when building, and becomes that manifest. These commands turn a project into a package and put it where a session finds it.

## acdev check

```sh
acdev check
acdev check --platform linux    # windows, macos or linux (default: this one)
```

Checks the config (or a hand-written package's manifest) with the same rules the runtime uses, and the `acde:` imports in your code. It also says, for each way of running on that platform, which capabilities the platform lacks: a missing **required** capability is an error (the app would not start there), a missing **optional** one is a note (`import('acde:<name>')` rejects there and the app should cope). It warns when the project's SDK is not this acdev's.

## acdev build

```sh
acdev build              # into .acde
acdev build --out dist-acde
```

What gets built:

- **An app**: its pages in `web/` (served at `/app/<id>/`) and, if it has one, its backend in `backend/`.
- **A desktop**: its page in `desktop/` (at `/desktop/<id>/`), each background service as one `services/<name>.js`, and the apps it contains under `apps/<id>/`.
- The manifest gets `apiLevel`, the contract level of the SDK used to build. The runtime refuses a package whose level it does not speak.
- **Icon**: a freedesktop icon name is written as is (default `application-x-executable`); an `.svg` or `.png` file in the project is copied into the app as `icon.<ext>`.

**Frameworks are built by their own tools**, without touching your config; acdev recognises them from the dependencies (`"framework"` in the config overrides, `"none"` turns it off):

| Framework | Build | Result |
| --- | --- | --- |
| Next.js | `next build` (standalone) | the server is the backend; `output: 'export'` is static |
| Nuxt | `nuxt build` (node-server) | server and public files |
| SvelteKit | `vite build` | server wrapped as a backend, client files |
| Astro | `astro build` | static, or with a backend when it has a server entry |
| React Router, Remix | their build | with a backend when there is a server build |
| Angular | `ng build` | browser files, a backend when there is a server |
| Vite | your `vite.config`, plus the SDK's plugin | static pages |
| Create React App | `react-scripts build` | `build/` |
| a `build` script | run it | the first of `dist`, `build`, `out`, `www`, `.output/public` with HTML |

Otherwise acdev bundles itself (with Bun's bundler on Bun, Vite on Node): HTML entries get the right base path, `acde:` imports stay external, `import.meta.env` works as in Vite. Some rules worth knowing:

- **`public/`** is copied into the app's and the desktop page's output. A `/x` reference that is in neither the bundle nor `public/` fails the build with the file and URL named.
- `url()` in inline `<style>` and `style` attributes is resolved and copied too; a missing file fails the build.
- **Desktop services** must not `import` an `acde:` module: in the runtime a service gets shell modules from `ctx.import('acde:<name>')`, granted by the `modules` list of that service in the config. The build fails with a message that shows where to list it.

## Backends

A backend is a Bun or Node server (`server.ts` or similar). It gets **no TCP port**: acdev puts a small preload in front of it that turns `listen(port)` (Bun.serve, `node:http`, `net`, …) into a Unix socket of the app's own, and the page reaches it with a same-origin `fetch('/api/…')`. `export default { fetch }` works on Node too. UDP on a fixed port is refused. On Windows the same preload uses Unix sockets on Bun, and a pipe-based channel on Node; a shutdown request from the runtime stops the servers gracefully (requests in flight finish).

A backend's network goes only through the system proxy, so it cannot reach a service on the user's machine (its own database, say) unless it names the port. `backend.localPorts` lists them:

```jsonc
"backend": { "entry": "server.ts", "localPorts": [27017] }
```

Inside the backend, `127.0.0.1:27017` then reaches the user's machine's `127.0.0.1:27017`, and nothing else on the machine. At most 8 ports, each 1024 or higher, not 3128, 3129 or 5252, not the backend's own port, and not in the ephemeral range 32768–60999, where the system's own services listen. `acdev check` and `acdev build` name a port that breaks these rules. The runtime drops such a port with a warning and installs the app anyway.

## acdev install and uninstall

```sh
acdev install               # build, then install
acdev uninstall             # list what acdev install put there
acdev uninstall com.example.app --yes --data
```

`install` builds and copies the package into `~/.local/share/acde/packages` (on Windows `%USERPROFILE%\.local\share\acde\packages`), where sessions on this machine find it; its last line says how to open it (from the app launcher in a Dopame session, else `acdev dev --desktop dopame`). A hand-written package is linked instead of copied.

`uninstall` removes what `install` put there (for a link, only the link). It says what it will remove and asks; it stops if a running `acdev dev` uses the package. The apps' data (storage, backend data) stays unless you pass `--data` (in a terminal it asks; `--keep-data` keeps it without asking). Exit codes: 1 an `acdev dev` uses it or a wrong argument, 2 not installed, 3 not confirmed.

## acdev push (into the emulator)

```sh
acdev push --session vm            # this project into the running acdev vm guest
acdev push ../notes --session vm
acdev push --reset --session vm    # take every pushed package away
```

For trying a change on the real Dopame OS without building a pacman package: acdev builds the project, sends only the files changed since the last push (by size and time) to `/var/lib/acdev/overlay/<package>` in the guest, and the guest agent lays that folder over the installed package (a new package goes to `/usr/local/share/acde/packages`) and reloads its apps and desktop. What pacman installed is untouched. A changed manifest is refused (install the package instead); a changed backend or service is sent but runs only after the session restarts. `push.json` in the folder records the commit and whether the checkout had changes. `acdev vm provision` resets pushes first.

## For developers

[acde-build.md](../../../agents/acde-build.md) (bundling, frameworks, the preload and the Windows backend channel), [contract-with-libacde.md](../../../agents/contract-with-libacde.md).
