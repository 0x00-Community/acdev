export const ELECTRON_VERSION = '39.2.0'
export const CHROME_VERSION = '142.0.7444.59'
export const BASE = '/__acde_electron'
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

export interface Hello {
  readonly op: 'hello'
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

export type FromPage =
  | Hello
  | { readonly op: 'prefs'; readonly doc: string; readonly window: number }
  | { readonly op: 'ipc'; readonly doc: string; readonly seq: number; readonly channel: string; readonly args: string; readonly ports?: readonly string[] }
  | { readonly op: 'port'; readonly doc: string; readonly seq: number; readonly id: string; readonly data: string; readonly ports?: readonly string[] }
  | { readonly op: 'portclose'; readonly doc: string; readonly seq: number; readonly id: string }
  | { readonly op: 'invoke'; readonly doc: string; readonly seq: number; readonly channel: string; readonly args: string }
  | { readonly op: 'sync'; readonly doc: string; readonly seq: number; readonly channel: string; readonly args: string }
  | { readonly op: 'reply'; readonly doc: string; readonly id: number; readonly ok: boolean; readonly value: string }
  | { readonly op: 'event'; readonly doc: string; readonly name: string; readonly data: string }
  | { readonly op: 'close'; readonly doc: string }
  | { readonly op: 'menu'; readonly doc: string; readonly item: string; readonly accelerator?: boolean }
  | { readonly op: 'node'; readonly doc: string; readonly seq: number; readonly module: string; readonly member: string; readonly args: string; readonly blocking?: true }

export type ToPage =
  | { readonly t: 'ipc'; readonly channel: string; readonly args: string; readonly ports?: readonly string[] }
  | { readonly t: 'port'; readonly id: string; readonly data: string; readonly ports: readonly string[] }
  | { readonly t: 'portclose'; readonly id: string }
  | { readonly t: 'call'; readonly id: number; readonly op: string; readonly args: string }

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

export type ToChild =
  | { readonly t: 'parent'; readonly data: string; readonly ports: readonly string[] }
  | { readonly t: 'port'; readonly id: string; readonly data: string; readonly ports: readonly string[] }
  | { readonly t: 'portclose'; readonly id: string }

export type FromChild =
  | { readonly t: 'ready' }
  | { readonly t: 'parent'; readonly data: string }
  | { readonly t: 'port'; readonly id: string; readonly data: string; readonly ports: readonly string[] }
  | { readonly t: 'portclose'; readonly id: string }
