# Web compatibility

The runtime has its own renderer (it is not Chromium), and page JS runs in its embedded V8. The rule is that **standard APIs are fully browser-compatible**: behavior, signatures, events, and errors all follow the spec. Anything that can't be done that way is a gap; it is not filled with a look-alike proprietary version. Below are the things worth knowing.

## Origin

Every app page has the origin `http://acde.local`. Each app's storage is a separate partition, invisible to other apps.

## Storage

| API | Notes |
| --- | --- |
| `localStorage` | Shared by all windows of the same app; 5 MiB quota; other windows get a `storage` event on changes |
| `sessionStorage` | Per window, in memory only; **not** kept across `location.reload()` (unlike browsers) |
| IndexedDB | Fully implemented, stored in SQLite; promise-wrapper libraries (idb and others) behave as in browsers |
| Cache API | `caches` is supported |
| cookie | Stored and sent as usual for same-origin requests (your own backend); cross-origin requests neither send nor store cookies; session cookies (no `Expires` / `Max-Age`) last until the app's last window closes, across reloads and navigations |
| `navigator.storage` | `estimate()`; `persist()` is always `true`; `getDirectory()` is the origin private file system (OPFS) |

Data lives in `$XDG_DATA_HOME/acde/storage/app-<id>/`.

## Network

- `fetch`, `XMLHttpRequest`, `WebSocket`, and `EventSource` are all supported.
- Same-origin paths and `localhost` go to the app's own backend; see [Backend](../guide/backend.md).
- Requests to other hosts use the system's DNS and network, with normal certificate validation, and go through a proxy the way the system says: with `http_proxy`, `https_proxy` or `all_proxy` set in the session, only those variables (and `no_proxy`) count; otherwise the system's proxy settings (Windows: the user's Internet settings, including a configuration script and automatic detection; macOS: the network settings; Linux has no other source). `localhost`, loopback addresses and the app's own backend are always reached directly. Proxy authentication and `https://` proxies are not supported. Responses are not decompressed automatically (no `Accept-Encoding` is sent).
- Cross-origin requests follow browser rules: `Origin` header, CORS preflight, response header filtering, opaque responses for `no-cors`.
- Forbidden request headers (`Host`, `Cookie`, `Origin`, `Referer`, `Sec-*`, ...) are not sent even if you set them.
- Synchronous XHR can only read the app's own files.

## External resources

Images (`<img>` and images in CSS), stylesheets (`<link rel="stylesheet">`) and fonts load from other hosts as they do in a browser: images and stylesheets without CORS, fonts only with an `Access-Control-Allow-Origin` that allows the page, a stylesheet only from a 2xx `text/css` response. They show up in `acdev network` with the kinds `image`, `stylesheet` and `font`, and a failed one is a console error `Failed to load resource: <url>: <reason>`. A `<link rel="stylesheet">` fires `load` once its sheet is fetched and applied and `error` when it cannot be had (also when a sheet it `@import`s cannot); `link.sheet` and `document.styleSheets` have the sheet from then on. The rules of a sheet from another host (`sheet.cssRules`) throw `SecurityError` unless the link has `crossorigin` and the host allows the page with `Access-Control-Allow-Origin`; its `@font-face` faces are still in `document.fonts`. Fonts made in script work as in a browser: `document.fonts.add(new FontFace(family, bytesOrUrl, descriptors))` makes the face's font usable by text and canvas text in that family (bytes that hold no font give the face status `error`), `document.fonts.delete` / `clear` take it away again, and `document.fonts.check(font, text)` / `load(font, text)` look at the faces of the font's families whose `unicodeRange` covers the text (faces are not picked by weight or style). **ES modules can't be `import`ed from other hosts** (`module … is not a local file`): bundle the code you depend on into the app. `blob:` and `data:` modules can be imported when their type is a JavaScript MIME type (`text/javascript`). (Classic `<script src>` can load from other hosts.) An app that should work without a network bundles its images, styles and fonts too.

## Scripts

Classic `<script>`, `type="module"`, and `type="importmap"` are supported.

## File pickers

`showOpenFilePicker`, `showSaveFilePicker`, `showDirectoryPicker`, and `<input type="file">` open the system dialog; see [Files and folders](../guide/files.md).

Files and folders dropped into a window arrive the standard way: `dataTransfer.files`, and a read-only handle from `dataTransfer.items[i].getAsFileSystemHandle()`. Folders and files over 64 MiB are not in `files`; use the handle. See [Dropped files](../guide/files.md#dropped-files).

## Media

`Audio` / `AudioContext` are supported, and so are `OfflineAudioContext` (one or two channels, no `suspend()`), the effect nodes (biquad, delay, wave shaper, compressor, convolver, analyser) and custom `PeriodicWave`s; `ChannelSplitterNode`, `ChannelMergerNode`, `IIRFilterNode` and `AudioWorklet` are not there yet. WebGPU is currently available only on Linux.

`<video>` plays what the system's own decoders can open, so formats differ by platform: on macOS, MP4 / QuickTime plays and WebM does not. Ask `canPlayType()` before choosing a source.

`navigator.mediaDevices.getUserMedia()` needs the `camera` / `microphone` capability in the config and the user's answer the first time (see [Capabilities](../guide/capabilities.md#camera-and-microphone)). Not available on Windows.

- A required capability is asked for on first use, and a denial only fails the calls. An [optional](../guide/capabilities.md#optional-capabilities) one that was not asked for yet is asked for by `getUserMedia()` itself, with the prompt `request('camera')` raises; a call that wants both asks for the microphone first, then the camera. The call resolves once the user allows and rejects with `NotAllowedError` (`Permission denied`) when the user denies; later calls do not ask again.
- `navigator.permissions.query({ name: 'camera' })` (or `'microphone'`) answers `prompt` until the user has answered and `denied` after a denial or after the approval was taken back; its `change` event fires on the answer. Once the user has allowed it, the answer is the host system's own permission for the device (`granted` when the system allows it too).
- In an app that does not declare the capability, the query answers `denied` and `getUserMedia()` rejects with `NotAllowedError`, without a prompt.
- Constraints are judged first: a request that no device can meet rejects with `OverconstrainedError` and asks nobody.
- `enumerateDevices()` lists one entry without a label for a kind that is not allowed yet.
- To try a page without a real camera or microphone, start the session with `ACDE_CAPTURE=fake`: the devices are then `Fake camera` and `Fake microphone`.

## Rendering and canvas

Styles are computed by Stylo, the style engine of Firefox; layout and painting are libacde's own. What does not work yet:

- Canvas 2D: `drawImage()` draws only an `<img>` or a `<canvas>`; any other source (a `<video>`, an `ImageBitmap`) draws nothing and throws nothing. `createConicGradient()` does not draw a conic gradient. `ctx.filter` takes `blur()`, `brightness()`, `contrast()`, `grayscale()`, `hue-rotate()`, `invert()`, `opacity()`, `saturate()`, `sepia()` and `drop-shadow()`, but not `url()`.
- Canvas 2D size: a canvas can be as large as the GPU's 2D texture limit on a side (16384 on Apple GPUs; 32767 at most) and 268,435,456 pixels in all (16384 × 16384). Past that it has no bitmap: `getContext('2d')` returns `null` and warns in the console (an existing context warns when the canvas is resized past it, then draws nothing), reads are transparent, `toDataURL()` gives `data:,` and `toBlob()` calls back with `null`. `ctx.filter` and `shadowBlur` apply only while what they cover is at most 4096 × 4096 pixels.
- WebGL: transform feedback (`beginTransformFeedback` fails with `INVALID_OPERATION`), uploads and reads through `PIXEL_PACK_BUFFER` / `PIXEL_UNPACK_BUFFER`, `EXT_disjoint_timer_query`, and uploading data to `DEPTH_COMPONENT24` / `DEPTH32F` textures (only 16-bit depth takes data). Images from other hosts can be read back (no origin-clean check, as in 2D canvas), and a lost context is not restored (`restoreContext()` does nothing).
- SVG geometry: `getTotalLength()` and `getPointAtLength()` are estimates from the element's box, not its path; `isPointInFill()` and `isPointInStroke()` are always `false`.

These work as in browsers:

- WebGL 1 and 2: `getContext('webgl')` and `getContext('webgl2')` give a context on every system, drawn with the same GPU as the page (three.js and pixi work), with the exceptions above.
- Inside an inline `<svg>`, shapes, text and groups have their boxes (`getBBox()`, `getBoundingClientRect()`), and `getComputedTextLength()` measures text.
- Canvas 2D draws SVG images.
- `<use href="#id">` and `url(#id)` that point into another `<svg>` of the page (a sprite sheet, a shared gradient) work.
- On macOS, `font-family: monospace` is Menlo, as in Safari and Chrome. The system supplies a font for symbols that no font in the stack has (`✕` `✔` `❤`), and `font-weight: 700` of a font with only a regular face is synthesized.
- `:has()` selectors (Tailwind's `has-*` variants).
- `animationstart`, `animationiteration`, `animationend`, `animationcancel`, `transitionrun`, `transitionstart`, `transitionend` and `transitioncancel` (dialogs and menus that wait for `animationend` before they unmount).
- A `<textarea>`'s `scrollHeight` covers its text, and `field-sizing: content` grows the box with it.
- `new Image()` with a `src` loads (and fires `load` / `error`) without being in the document.
- Inline SVG colors given as `oklch()`, `lab()` or `color-mix()` (Tailwind 4's palette) are painted.
- In SVG images and inline SVG, a `<mask>` made of one filled path clips to it (other masks clip to their region), and a group `filter` made of blurs, drop shadows and color matrices is applied (the glow of icons exported from Figma).
- An element with an `id` is reachable as a global (`window.wave`).
- `pointer-events: all` and the other SVG values (`visible`, `painted`, `fill`, `stroke` …) are understood and act as `auto`.
- An SVG image used as a `background-image` or `mask-image` is drawn.
- An inline `<svg>` without a `viewBox` draws its content in CSS pixels from its top left, and clips it to its box, as browsers do.
- `<input>` and `<textarea>` have undo and redo: `Ctrl+Z`, and `Ctrl+Shift+Z` or `Ctrl+Y`.

## Not yet supported

`<datalist>`, `appearance: base-select` on `<select>`, `SharedWorker`, a `MessagePort` sent to a worker and `SharedArrayBuffer` (dedicated workers work), `crypto.subtle`, OffscreenCanvas / `createImageBitmap`, the Fullscreen API (`requestFullscreen()` rejects with `NotSupportedError`; an app window goes full screen with `requestState('fullscreen')` from [`acde:window`](../guide/window.md#window-state)), `:target`, Storage Buckets, and Service Workers.

## Differences from browsers

- `alert()` is drawn inside the window; `confirm()` returns `false` and `prompt()` returns `null`.
- There is no top layer: an open popover and a modal `<dialog>` get the highest `z-index` instead, so an ancestor's `transform`, `filter` or `contain` still clips them, and they have no `::backdrop`.
- `navigator.userAgent` and `navigator.platform` say Linux on every system (`Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) acde/<version>` and `Linux x86_64`), and editing shortcuts use Ctrl everywhere, so an app behaves the same on every host. To know the real system, read `platform` from [`acde:capabilities`](../guide/capabilities.md#acdecapabilities).
- In acdev 1.x, besides the [debugging tools](../guide/tools.md) and [MCP](../guide/mcp.md), `acdev dev` opened the DevTools of Chrome or Edge on a page (F12 in the window, or `acdev devtools`); see [acdev dev](../guide/dev.md#devtools). 2.x has none of these.
- Pages have no security sandbox (there is no syscall-level isolation yet): don't run code you don't trust.
