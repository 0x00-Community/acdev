# Assets and icons

## public/

The project's `public/` directory (rename it with the `public` config field) is copied as is into the app's `web/`.

References in your pages that start with `/` and point to a file in public:

- In HTML: bundled as usual.
- `url(/x)` in CSS: kept as is when the project is an app whose entry is HTML, because the runtime also serves the app's directory at `/`. Elsewhere (a desktop, or the apps it bundles) it is bundled as usual.
- If the file can't be found anywhere and the app has a backend, the URL is kept as is: at run time a path at the app root that is no file goes to the backend (`<script src="/b/sync.js">` served by it). With Vite this prints `didn't resolve at build time, it will remain unchanged to be resolved at runtime` for CSS; that is expected.
- If the file can't be found anywhere and there is no backend, the build fails and tells you which URL in which file, and what's missing from public.

## What goes into the package

The package holds what the build makes, `public/` and the files listed in `backend.files` (see [Backend](backend.md)); nothing else in the project is copied, whatever its folder is called (`vendor/`, `bin/`, `tools/`). Programs your app runs belong in `backend.files`, so they travel beside the backend; files the page fetches belong in `public/`.

`acde build` (and `acde install`) warns, without failing, when the project has native programs (Mach-O, ELF or PE files: executables and shared libraries) that are not in the package, one line for each top folder:

```
warning: vendor/: 2 native programs are not in the package (vendor/ffmpeg/ffmpeg, vendor/ffmpeg/ffprobe); acde packages public/, what the build makes and backend.files, nothing else: list them in backend.files to run them from the backend, or put them under public/
```

It does not look in `node_modules`, in folders whose name starts with `.`, or in the build output, and `acde dev` does not look on each rebuild. A program counts as packaged when a file with the same contents is anywhere in the package.

## Files your scripts refer to

A file that only your JavaScript names is bundled one of these ways:

- `import logo from './logo.png'`: `logo` is its URL in the built app.
- `new URL('./logo.png', import.meta.url)`: the file is copied and the URL points at it (with Node.js, Vite does this; with Bun, acde does it). The path must be a literal that starts with `./` or `../` and names a file that exists; a module (`.js`, `.ts`, …) is left alone.
- `new Worker(new URL('./worker.js', import.meta.url))` (or `{ type: 'module' }` as the second argument): the worker script and what it imports are bundled into a file of their own, and the URL points at it (Vite and Bun alike). The path must be a literal that starts with `./` or `../`.
- A path in a string (`img.src = 'img/logo.png'`) is not seen by any bundler: put the file in `public/` and refer to it as `/img/logo.png`.

## Pages in frames

A page of the project that an `<iframe src="child.html">` names (a relative path) is built as a page of its own, with its scripts and styles, at the same path beside the app's page; the frames in it are followed too. The page must be in the app page's folder or below.

## URLs

App pages have the origin `http://acde.local`. An app's files are served both under `/app/<id>/` and at `/`, so `/logo.png` and relative paths both work.

## Icons

Set `icon` to a [freedesktop icon name](https://specifications.freedesktop.org/icon-naming-spec/latest/) or to an image in the project:

```jsonc
{ "icon": "accessories-calculator" } // icon name
{ "icon": "assets/logo.svg" }         // image in the project
```

**Icon names** are the standard names of the freedesktop Icon Naming Specification, the same as `Icon=` in a `.desktop` file: `accessories-text-editor`, `utilities-terminal`, `internet-web-browser`, `system-file-manager`, `multimedia-audio-player`, and so on. The desktop draws them in its icon theme, so the icon follows the theme the user picks. If omitted, it's `application-x-executable`.

Dopame's old icon names (`files`, `term`, `chart`, `calc`, ...) still work for one version: `acde check` warns and names the standard name to write instead, and the system maps them. Write the standard name; the old names will be refused later.

**Images**: a value that contains `/` or `\`, or has an extension, is treated as a path relative to the project directory, and must be a `.svg` or `.png`. At build time it's copied to the app's `web/icon.<ext>`, and the manifest gets `/app/<id>/icon.<ext>`. `acde check` warns about any other value.
