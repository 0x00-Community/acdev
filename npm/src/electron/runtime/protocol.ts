import type { Packed } from './codec.ts'

export const ELECTRON_VERSION = '39.2.0'
export const CHROME_VERSION = '142.0.7444.59'
export const BASE = '/__acde_electron'
/**
 * the entry of every window (the package's entry is server-rendered): the hub answers it with a redirect to the
 * page of the window's BrowserWindow, or the boot page when none takes the window (or the runtime does not take a
 * redirect's address); `?bw=<id>` names the BrowserWindow a new window is for
 */
export const START = '/'
/** the page a window shows until a BrowserWindow takes it, which says hello and navigates later (the hub serves it) */
export const BOOT_PAGE = `${BASE}/boot.html`
/** a page of a scheme the main process serves: `<scheme>/~<host><path>` follows */
export const PROTOCOL_PREFIX = `${BASE}/protocol/`
export const PRELOAD_MODULE = `${BASE}/renderer.js`
export const REQUEST_KIND = 'electron-window'
export const PORT = 39_517
export const GLOBAL = 'acde.electron'
export const WINDOW_HEADER = 'acde-window'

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
  /** the schemes the main process serves (`protocol.handle` and the older register*Protocol): the page loads their URLs from the hub */
  readonly schemes: readonly string[]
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
