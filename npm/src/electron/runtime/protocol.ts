import type { Packed } from './codec.ts'

export const ELECTRON_VERSION = '39.2.0'
export const CHROME_VERSION = '142.0.7444.59'
export const BASE = '/__acde_electron'
/** where the app's files are for its windows (file: URLs of the app map here) */
export const APP_ORIGIN = 'http://acde.local'
/**
 * the entry of every window (the package's entry is server-rendered): the hub answers it with a redirect to the
 * page of the window's BrowserWindow, or the boot page when none takes the window (or the runtime does not take a
 * redirect's address); `?bw=<id>` names the BrowserWindow a new window is for
 */
export const START = '/'
/** the page a window shows until a BrowserWindow takes it, which says hello and navigates later (the hub serves it) */
export const BOOT_PAGE = `${BASE}/boot.html`
/** the app's package files, which the hub serves to its windows on every origin of the app: `<path in the app>` follows */
export const APP_FILES = `${BASE}/app/`

/** Where the preload of document `doc` on a page of origin `origin` reads `url`, a file of the app: itself on the app's origin; on a page
 * of the app's own scheme, which may not read `http://acde.local` (another origin), the hub's package files for that document. */
export function appFileUrl(url: string, origin: string, doc: string): string {
  if (origin === APP_ORIGIN || !url.startsWith(`${APP_ORIGIN}/`)) return url
  const file = new URL(url)
  return `${APP_FILES}${file.pathname.slice(1)}?doc=${encodeURIComponent(doc)}`
}
export const PRELOAD_MODULE = `${BASE}/renderer.js`
export const REQUEST_KIND = 'electron-window'
export const PORT = 39_517
export const GLOBAL = 'acde.electron'
export const WINDOW_HEADER = 'acde-window'
/** the scheme of the app's own a request is for, which the runtime writes (with the URL's host in Host) and a page cannot */
export const SCHEME_HEADER = 'acde-scheme'
/** The runtime's header with the URL a page asked for of an app scheme, as it was (also without a host: safe-file:///path) */
export const SCHEME_URL_HEADER = 'acde-scheme-url'

export interface WindowInfo {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly visible: boolean
  readonly screen: { readonly width: number; readonly height: number; readonly availWidth: number; readonly availHeight: number }
  readonly scale: number
  readonly dark: boolean
  readonly state: string
  readonly focused: boolean
  readonly title: string
}

/** a document's socket to the main process (WebSocket, binary batches: `wire.ts`); the runtime stamps the upgrade with `acde-window` */
export const SOCKET = `${BASE}/socket`
/** the socket's whole URL: the app's home origin from every page of the app, as a page of its own scheme cannot name a ws: URL relatively */
export const SOCKET_URL = `ws://acde.local${SOCKET}`

export interface Hello {
  readonly op: 'hello'
  readonly req: number
  readonly window: number
  readonly doc: string
  readonly url: string
  readonly boot: boolean
  readonly bw: number | null
  readonly info: WindowInfo
}

export interface ServedScheme {
  readonly scheme: string
  readonly standard: boolean
}

export interface Prefs {
  readonly preload: string | null
  readonly sandbox: boolean
  readonly nodeIntegration: boolean
  readonly contextIsolation: boolean
  readonly additionalArguments: readonly string[]
  readonly zoomFactor: number
}

export interface Welcome {
  readonly bw: number | null
  readonly navigate: string | null
  readonly webContents: number | null
  readonly prefs: Prefs | null
  readonly appId: string
  readonly platform: string
  readonly arch: string
  readonly versions: Record<string, string>
  readonly appPath: string
  readonly resourcesPath: string
  readonly title: string | null
  readonly menu: unknown
  /** the schemes the main process serves (`protocol.handle` and the older register*Protocol), and whether each is standard
   * (`registerSchemesAsPrivileged`): the window serves their URLs from the hub (acde:window serveScheme) */
  readonly schemes: readonly ServedScheme[]
  /** the window's webContents user agent, which the page's navigator (and its workers) report */
  readonly userAgent: string | null
}

/**
 * Page to main process, on the document's socket. The first item is `hello`, once; every other item is about that
 * document. `seq` orders what the main process starts (`Hub.#inOrder`); `req` is answered by an `answer` item.
 * The value (args, data, a reply) is the codec's, packed.
 */
export type Up =
  | Hello
  | { readonly op: 'ipc'; readonly seq: number; readonly channel: string; readonly ports?: readonly string[] }
  | { readonly op: 'port'; readonly seq: number; readonly id: string; readonly ports?: readonly string[] }
  | { readonly op: 'portclose'; readonly seq: number; readonly id: string }
  | { readonly op: 'invoke'; readonly seq: number; readonly req: number; readonly channel: string }
  | { readonly op: 'node'; readonly seq: number; readonly req: number; readonly module: string; readonly member: string }
  | { readonly op: 'reply'; readonly id: number; readonly ok: boolean }
  | { readonly op: 'event'; readonly name: string }
  | { readonly op: 'close'; readonly req: number }
  | { readonly op: 'menu'; readonly item: string; readonly accelerator?: boolean }

/** Main process to page, on the document's socket: `prefs` first (before hello), then answers, messages and calls in order. */
export type Down =
  | { readonly t: 'prefs'; readonly contextIsolation: boolean | null }
  | { readonly t: 'answer'; readonly req: number; readonly ok: boolean }
  | { readonly t: 'ipc'; readonly channel: string; readonly ports?: readonly string[] }
  | { readonly t: 'port'; readonly id: string; readonly ports: readonly string[] }
  | { readonly t: 'portclose'; readonly id: string }
  | { readonly t: 'call'; readonly id: number; readonly op: string }
  | { readonly t: 'watch'; readonly id: string; readonly event: 'change' | 'error' | 'stat' }

/** A call that blocks the page's thread (a synchronous XHR to `/rpc`, JSON with the codec's text form): it cannot wait for the socket. */
export type Blocking =
  | { readonly op: 'sync'; readonly doc: string; readonly seq: number; readonly channel: string; readonly args: string }
  | { readonly op: 'node'; readonly doc: string; readonly seq: number; readonly module: string; readonly member: string; readonly args: string }

export interface MenuNode {
  readonly id: string
  readonly label: string
  readonly type: 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio'
  readonly accelerator: string | null
  readonly registerAccelerator: boolean
  readonly enabled: boolean
  readonly visible: boolean
  readonly checked: boolean
  readonly role: string | null
  readonly submenu: readonly MenuNode[] | null
}

export const UTILITY_ENV = 'ACDE_ELECTRON_UTILITY'
/** The environment variable that hands a run-as-node child (see node/child.ts) the Electron and Chrome versions it reports. */
export const NODE_ENV = 'ACDE_ELECTRON_NODE'

/** What a child started as Node.js from the main process (ELECTRON_RUN_AS_NODE, child_process.fork) is told. */
export interface NodeSetup {
  readonly electron: string
  readonly chrome: string
}

export interface UtilitySetup {
  readonly module: string
  readonly prefix: string
  readonly serviceName: string
  readonly electron: string
  readonly chrome: string
  readonly appPath: string
  readonly resourcesPath: string
}

/** messages to and from a utility process: Node's IPC with advanced serialization, so a packed value's bins stay bytes */
export type ToChild =
  | { readonly t: 'parent'; readonly data: Packed; readonly ports: readonly string[] }
  | { readonly t: 'port'; readonly id: string; readonly data: Packed; readonly ports: readonly string[] }
  | { readonly t: 'portclose'; readonly id: string }

export type FromChild =
  | { readonly t: 'ready' }
  | { readonly t: 'parent'; readonly data: Packed }
  | { readonly t: 'port'; readonly id: string; readonly data: Packed; readonly ports: readonly string[] }
  | { readonly t: 'portclose'; readonly id: string }
