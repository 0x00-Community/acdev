# Backend

An application backend runs on acde. Export a default object with a `fetch` method. The method receives a web `Request` and returns a `Response` or a promise for one. The window can reach its backend with a same-origin request such as `fetch('/api/hello')`.

```ts
export default {
  fetch(request: Request): Response {
    if (new URL(request.url).pathname === '/api/hello') return Response.json({ hello: 'world' })
    return new Response('not found', { status: 404 })
  },
}
```

Top-level code may take its time (opening a database, running migrations). Until the module has finished and exported its `fetch`, the window's requests and a document it asks the backend for wait, up to 5 minutes; the log says `the backend of <app> is not ready after 10 s` once. They also wait while a crashed backend starts again. They fail at once when it is not started again (the fourth stop within a minute, or the window closed), and the console names how it stopped (`exited with code 1`).

Request bodies are streamed, with no size limit. A large `File` (from a picker or the origin private file system), a `FormData` holding one, or a `ReadableStream` reaches `fetch(request)` as `request.body`, a stream the page sends as fast as the backend reads it. Read big uploads with `request.body.getReader()` and write them out piece by piece: `await request.arrayBuffer()` holds the whole body in memory. In the page, `xhr.upload` fires `progress` events while the body is sent.

`acdev new my-app --backend` creates a `server.ts` with this shape. Without a `backend` field, acdev looks for `server.mjs`, `server.js` or `server.ts` at the project root or under `src/`, then `index.mjs`, `index.js` or `index.ts` under `server/` or `backend/`. Use `"backend": false` to opt out.

## Build

Declare an entry explicitly when the backend source lives elsewhere.

```jsonc
{
  "type": "app",
  "id": "my-app",
  "entry": "index.html",
  "backend": {
    "entry": "server.ts",
    "files": ["workers/linux-arm64/editor-worker"]
  }
}
```

```sh
acdev pm lock                       # when the backend imports npm packages and the lock needs updating
acdev check --web-root dist
acdev build --web-root dist --out package
acdev check package
```

Omit `--web-root` for a plain HTML project. When you pass it, `entry` and an image `icon` are relative to that directory and `backend.entry` is relative to the project. For a page rendered by its backend, use `"entry": "/"`.

acdev compiles the backend and its relative imports to an ES module under `backend/`. For example, `api/server.ts` becomes `backend/api/server.mjs`. acde built-in imports stay external. If the module imports npm packages, acdev installs from `acde.lock` and includes the imported packages and their transitive dependencies under `backend/.acde-pm/`. Choose packages that provide ES modules compatible with acde.

A backend loads JavaScript modules only. CommonJS packages (`require`, `module.exports`), Node.js and Bun built-ins (`node:*`, `bun:*`), native addons (`.node` files) and WebAssembly do not load. `acdev check` stops on `better-sqlite3`, `sqlite3`, `@louislam/sqlite3` and `bcrypt`, and on addons built against V8's own ABI. acde backends have no SQLite module yet. A bcrypt written in plain JavaScript that uses Web Crypto (such as `bcrypt-ts/browser`) runs, but slowly.

List files the backend opens at runtime in `backend.files`. acdev copies them under `backend/` at the same project-relative paths, preserving file modes on Unix. Build each native worker for the target OS and architecture and list that target's binary. Place workers outside the prebuilt frontend's asset tree. Resolve worker paths relative to `import.meta.url` so they are anchored to the installed backend module. For the example above that is `new URL('./workers/linux-arm64/editor-worker', import.meta.url)`.

Each `backend.files` entry is a file or directory inside the project, written without `..` or hidden (`.`) parts. Inside a listed directory acdev leaves out hidden names, `node_modules`, `package.json` and `*.map` files. Symbolic links are refused, whether listed or inside a listed directory, and so is a path whose real location is outside the project (through a linked parent directory); copy what they point to instead. `acdev check` reports these with the same rules `acdev build` applies, for example:

```text
error: backend.files in acde.config.jsonc: files/data.db is a symbolic link, which acdev build does not package; copy what it points to instead
```

`backend.port` is the port in the URLs of the requests the backend gets (`http://localhost:<port>/…`, also `info.port`). It defaults to 3000 and is an integer from 1 to 65535. Port 0 is refused as well: to a socket it means "any free port", not one a client can connect to. `acdev check` and `acdev build` refuse the same values:

```text
error: backend.port 0 in acde.config.jsonc: a port number is an integer from 1 to 65535
```

## The acde:backend module

The backend has `Request`, `Response`, `Headers`, streams, `Blob`, `URL`, `TextEncoder` / `TextDecoder`, `crypto`, `structuredClone`, `AbortController` and timers. It has no `fetch`, `WebSocket` or `FormData`, so the backend has no network API of its own. Everything else comes from one built-in module:

```ts
import { info, data, spawnWorker, call, signal, exit } from 'acde:backend'
```

- `info`: `id` (the app), `entry` (this module's URL), `port` (the port in the URLs of the requests it gets, `http://localhost:<port>/…`), `os` (`darwin`, `linux` or `win32`), `arch` (`arm64` or `x64`), `pid` (the runtime's process), `packageRoot` (the installed package), `dataDir` (the app's data folder) and `env` (`backend.env`, with `${ACDE_APP_DATA}` replaced by the data folder).
- `data`: `readFile(path)`, `writeFile(path, bytes)`, `mkdir(path)` and `list(path?)`, with paths relative to the data folder. Bytes are `Uint8Array`.
- `spawnWorker(url, args, { stdout, stderr?, error? })` starts a native program packaged with the backend and returns `{ pid, exited, write(bytes), closeStdin(), terminate() }`. The program is a file listed in `backend.files` under a top-level `workers/` folder, built for the platform (an ELF, Mach-O or `.exe` file); pass `new URL('./workers/…', import.meta.url)` from a module at the top of `backend/`. It starts in the data folder with an empty environment (on Windows it keeps `SystemRoot`, `SystemDrive`, `windir`, `TEMP` and `TMP`).
- `call(name, args)` asks the host session for one of three things and returns a promise: `choose` (the host's file chooser, for an app with `fs.paths`, otherwise it rejects with status 403), `messageBox`, or `open` (a new window). A session that cannot do it rejects with status 501 and code `unsupported`.
- `signal` aborts when the backend is being stopped. A `shutdown()` method next to `fetch` in the default export is called then; the runtime ends the backend 3 seconds later if it is still running. `exit(code)` stops the backend itself the same way.

## Files the app writes

Treat the installed package (`info.packageRoot`) as read-only. Keep what the app writes at run time (databases, uploads, caches, settings) in its data folder: use `data` from `acde:backend`, `info.dataDir`, or `${ACDE_APP_DATA}` in a `backend.env` value. `data` reaches nothing outside that folder (`data.writeFile('../x', bytes)` rejects with `data paths must be relative to the application directory`), and workers start in it.

A package is replaced as a whole: `acdev build` writes the new one next to the old and swaps it in, so a file written into the old package is gone. Switch off an app's own updater, plugin installer, or anything else that rewrites its install directory, or point it at the data folder. A new version of the app is a new package.

## Coming from acdev 1.x

In acdev 1.2.3 and 1.3, a backend was a Bun or Node.js process: the first of `bun` and `node` found on `PATH` ran it (1.3 also read `backend.runtime`), it could call `listen()` with `node:http`, Express and the like, and it could use `node:*` modules, CommonJS packages and N-API addons. In 2.x the backend runs inside acde and none of that is there:

| In 1.x | In 2.x |
| --- | --- |
| A server that calls `listen(port)` | `export default { fetch(request) { … } }`; `info.port` is the port the request URLs carry |
| `node:*` and `bun:*` imports | Not available: `acdev build` stops with `acdev build: backend cannot import node:http; backends run on acde` |
| `"backend": { "runtime": "node" }` | Refused: `unknown backend field "runtime"` |
| `process.env` | `info.env` (from `backend.env`) |
| `fetch` or a WebSocket to another server | Not available yet |
| `fs` writes | `data` from `acde:backend`, in the app's data folder |
| `child_process` | `spawnWorker` with a native program listed in `backend.files` |
| `acdev dev`, `acdev test`, `acdev install` | Not in 2.x: `acdev build`, then `acdev runtime app .acde` |
