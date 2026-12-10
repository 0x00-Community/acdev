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

Omit `--web-root` for a plain HTML project. When you pass it, `entry` is relative to that directory and `backend.entry` is relative to the project. For a page rendered by its backend, use `"entry": "/"`.

acdev compiles the backend and its relative imports to an ES module under `backend/`. For example, `api/server.ts` becomes `backend/api/server.mjs`. acde built-in imports stay external. If the module imports npm packages, acdev installs from `acde.lock` and includes the imported packages and their transitive dependencies under `backend/.acde-pm/`. Choose packages that provide ES modules compatible with acde.

A backend loads JavaScript modules only. CommonJS packages (`require`, `module.exports`), Node.js and Bun built-ins (`node:*`, `bun:*`), native addons (`.node` files) and WebAssembly do not load. `acdev check` stops on `better-sqlite3`, `sqlite3`, `@louislam/sqlite3` and `bcrypt`, and on addons built against V8's own ABI. acde backends have no SQLite module yet. A bcrypt written in plain JavaScript that uses Web Crypto (such as `bcrypt-ts/browser`) runs, but slowly.

List files the backend opens at runtime in `backend.files`. acdev copies them under `backend/` at the same project-relative paths, preserving file modes on Unix. Build each native worker for the target OS and architecture and list that target's binary. Place workers outside the prebuilt frontend's asset tree. Resolve worker paths relative to `import.meta.url` so they are anchored to the installed backend module. For the example above that is `new URL('./workers/linux-arm64/editor-worker', import.meta.url)`.

Each `backend.files` entry is a file or directory inside the project, written without `..` or hidden (`.`) parts. Inside a listed directory acdev leaves out hidden names, `node_modules`, `package.json` and `*.map` files. Symbolic links are refused, whether listed or inside a listed directory, and so is a path whose real location is outside the project (through a linked parent directory); copy what they point to instead. `acdev check` reports these with the same rules `acdev build` applies, for example:

```text
error: backend.files in acde.config.jsonc: files/data.db is a symbolic link, which acdev build does not package; copy what it points to instead
```
