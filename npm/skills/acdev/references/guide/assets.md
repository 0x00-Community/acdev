# Assets and icons

## public/

The project's `public/` directory (rename it with the `public` config field) is copied as is into the app's `web/`.

References in your pages that start with `/` and point to a file in public:

- In HTML: bundled as usual.
- `url(/x)` in CSS: kept as is when the project is an app whose entry is HTML, because the runtime also serves the app's directory at `/`. Elsewhere (a desktop, or the apps it bundles) it is bundled as usual.
- If the file can't be found anywhere and the app has a backend, the URL is kept as is: at run time a path at the app root that is no file goes to the backend (`<script src="/b/sync.js">` served by it). With Vite this prints `didn't resolve at build time, it will remain unchanged to be resolved at runtime` for CSS; that is expected.
- If the file can't be found anywhere and there is no backend, the build fails and tells you which URL in which file, and what's missing from public.

## Files your scripts refer to

A file that only your JavaScript names is bundled one of these ways:

- `import logo from './logo.png'`: `logo` is its URL in the built app.
- `new URL('./logo.png', import.meta.url)`: the file is copied and the URL points at it (with Node.js, Vite does this; with Bun, acdev does it). The path must be a literal that starts with `./` or `../` and names a file that exists; a module (`.js`, `.ts`, …) is left alone.
- `new Worker(new URL('./worker.js', import.meta.url))` (or `{ type: 'module' }` as the second argument): the worker script and what it imports are bundled into a file of their own, and the URL points at it (Vite and Bun alike). The path must be a literal that starts with `./` or `../`.
- A path in a string (`img.src = 'img/logo.png'`) is not seen by any bundler: put the file in `public/` and refer to it as `/img/logo.png`.

## Pages in frames

A page of the project that an `<iframe src="child.html">` names (a relative path) is built as a page of its own, with its scripts and styles, at the same path beside the app's page; the frames in it are followed too. The page must be in the app page's folder or below.

A frame shows only the app's own packaged files or a `srcdoc`: the desktop gives it no backend route and no network, so any other `src` shows "Failed to fetch". `acdev check` (on the entry page and the pages in `public/`) and `acdev build` (on every page it packaged) warn about each `<iframe src>`, and each literal `frame.src = '…'` in a page's scripts, that names another origin or a path no packaged file answers: `warning: index.html: <iframe src="https://example.com/"> will show "Failed to fetch": an iframe loads only the app's own files or srcdoc (no backend, no network)`. `srcdoc`, `about:blank`, `data:` and `blob:` frames are fine. The warning never fails the check or the build.

## URLs

App pages have the origin `http://acde.local`. An app's files are served both under `/app/<id>/` and at `/`, so `/logo.png` and relative paths both work.

## Icons

Set `icon` to a [freedesktop icon name](https://specifications.freedesktop.org/icon-naming-spec/latest/) or to an image in the project:

```jsonc
{ "icon": "accessories-calculator" } // icon name
{ "icon": "assets/logo.svg" }         // image in the project
```

**Icon names** are the standard names of the freedesktop Icon Naming Specification, the same as `Icon=` in a `.desktop` file: `accessories-text-editor`, `utilities-terminal`, `internet-web-browser`, `system-file-manager`, `multimedia-audio-player`, and so on. The desktop draws them in its icon theme, so the icon follows the theme the user picks. If omitted, it's `application-x-executable`.

Dopame's old icon names (`files`, `term`, `chart`, `calc`, ...) still work for one version: `acdev check` warns and names the standard name to write instead, and the system maps them. Write the standard name; the old names will be refused later.

**Images**: a value that contains `/` or `\`, or has an extension, is treated as a path relative to the project directory, and must be a `.svg` or `.png`. At build time it's copied to the app's `web/icon.<ext>`, and the manifest gets `/app/<id>/icon.<ext>`. `acdev check` warns about any other value.
