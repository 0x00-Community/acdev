import { Buffer } from 'buffer'
import * as events from 'events'
import { APP_ORIGIN, appFileUrl, BOOT_PAGE, REQUEST_KIND, START, type MenuNode, type Welcome, type WindowInfo } from '../protocol.ts'
import { CjsLoader } from './cjs.ts'
import { ElectronBindings } from '../bindings.ts'
import { IpcRenderer, contextBridge, pathModule, processObject, unsupported, webFrame, webUtils } from './electron.ts'
import { nodeModules } from './node.ts'
import { PagePorts } from './ports.ts'
import type { Transport } from './transport.ts'
import * as util from 'util'
import * as assert from 'assert'
import * as stream from 'stream-browserify'
import * as stringDecoder from 'string_decoder'
import { appMenus, shortcutOf } from '../menus.ts'
import { MenuPopup, messageBox, type MessageBox } from './ui.ts'

interface AcdeWindow {
  readonly id: number
  readonly state: string
  readonly bounds?: { x: number; y: number; width: number; height: number }
  readonly visible?: boolean
  setBounds?(bounds: Partial<{ x: number; y: number; width: number; height: number }>): void
  readonly zoom?: number
  setZoom?(factor: number): void
  setSizeLimits?(limits: { minWidth?: number; minHeight?: number; maxWidth?: number; maxHeight?: number }): void
  center?(): void
  setFrame?(frame: boolean | 'overlay', controls?: object): void
  show?(): void
  hide?(): void
  setTitle(title: string): void
  setMenus(menus: readonly unknown[]): void
  serveScheme(name: string, options?: { standard?: boolean }): void
  load(url: string, options?: { history?: 'push' | 'replace' }): void
  reload(): void
  close(): Promise<boolean>
  minimize(): Promise<void>
  requestAttention(): Promise<void>
  requestState(state: string): void
  requestMode(mode: string): void
  requestActivate(): void
  shortcut(combo: string): Promise<void>
  unshortcut(combo: string): Promise<void>
  on(name: string, handler: (...args: never[]) => unknown): () => boolean
}

type OpenFn = (app: string | object, request?: object | null, options?: object) => Promise<{ window?: number }>

export interface IsolatedWorld {
  readonly mode: 'isolated' | 'shared'
  exposeInMainWorld(key: string, value: unknown): void
  executeInMainWorld(script: { func: (...args: never[]) => unknown; args?: unknown[] }): unknown
  importInMainWorld(url: string): Promise<void>
}

export async function start(world: IsolatedWorld | null, transport: Transport): Promise<void> {
  const page = window as unknown as Window & Record<string, unknown>
  const acde = ((await import('acde:window')) as { window: AcdeWindow }).window
  // the boot page; an older runtime shows it at the entry
  const boot = location.pathname === BOOT_PAGE || location.pathname === START

  async function openModule(): Promise<OpenFn> {
    return ((await import('acde:open')) as { open: OpenFn }).open
  }

  function zoom(): number {
    return acde.zoom ?? 1
  }

  function info(): WindowInfo {
    return {
      x: acde.bounds?.x ?? 0,
      y: acde.bounds?.y ?? 0,
      width: innerWidth * zoom(),
      height: innerHeight * zoom(),
      visible: acde.visible !== false,
      screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight },
      scale: (devicePixelRatio || 1) / zoom(),
      dark: matchMedia('(prefers-color-scheme: dark)').matches,
      state: acde.state,
      focused: document.hasFocus(),
      title: document.title,
    }
  }

  async function requestedWindow(): Promise<number | null> {
    let bw: number | null = null
    acde.on('request', ((request: { kind?: string; bw?: unknown }) => {
      if (request.kind === REQUEST_KIND && typeof request.bw === 'number') bw = request.bw
    }) as never)
    await new Promise((resolve) => setTimeout(resolve, 0))
    return bw
  }

  const bw = boot ? await requestedWindow() : null
  const welcome = await transport.hello({ window: acde.id, url: location.href, boot, bw, info: info() })
  // the page's own vscode-file:// (or other app scheme) URLs load from the main process's handler, as Electron loads them
  if (welcome.userAgent) {
    const report = (userAgent: string) =>
      Object.defineProperty(Object.getPrototypeOf(navigator), 'userAgent', { get: () => userAgent, configurable: true, enumerable: true })
    // the page's navigator (the preload's world reaches it through the page)
    if (world) world.executeInMainWorld({ func: report, args: [welcome.userAgent] })
    else report(welcome.userAgent)
  }
  const serveScheme = (scheme: string, standard: boolean) => {
    try {
      acde.serveScheme(scheme, { standard })
    } catch (error) {
      console.warn(`[electron] ${scheme}: URLs of this scheme will not load: ${(error as Error).message}`)
    }
  }
  for (const { scheme, standard } of welcome.schemes ?? []) serveScheme(scheme, standard)
  const popup = new MenuPopup()
  const ports = new PagePorts(transport)
  const ipcRenderer = new IpcRenderer(transport, ports)
  const inserted = new Map<string, HTMLStyleElement>()
  const shortcuts = new Map<string, string>()
  let closingFromMain = false
  let bound = welcome.bw !== null
  const BOOT_SHOW_MS = 10_000
  let nextCss = 1

  function geometry(what: string, run: () => void): void {
    try {
      run()
    } catch (error) {
      if ((error as Error).name !== 'NotSupportedError' && typeof (acde as unknown as Record<string, unknown>)[what] === 'function') throw error
      unsupported(`BrowserWindow ${what}`, 'this window system cannot do it')
    }
  }

  function setZoom(factor: number): void {
    geometry('setZoom', () => acde.setZoom!(factor))
    transport.event('zoom', { factor: acde.zoom ?? 1 })
  }

  function navigate(url: string, replace: boolean): void {
    transport.event('navigating', { url })
    acde.load(url, { history: replace ? 'replace' : 'push' })
  }

  function setMenus(nodes: readonly MenuNode[]): void {
    acde.setMenus(appMenus(nodes, document.title || welcome.appId, (id, accelerator) => transport.menu(id, accelerator)))
  }

  function edit(command: string): unknown {
    if (command === 'unselect') return getSelection()?.removeAllRanges()
    if (command === 'paste') {
      return navigator.clipboard.readText().then((text) => document.execCommand('insertText', false, text))
    }
    if ((command === 'copy' || command === 'cut') && !document.execCommand(command)) {
      const text = getSelection()?.toString() ?? ''
      if (text) void navigator.clipboard.writeText(text)
      if (command === 'cut') document.execCommand('delete')
      return true
    }
    return document.execCommand(command)
  }

  const opening = new Set<Promise<unknown>>()
  const calls: Record<string, (...args: never[]) => unknown> = {
    navigate: (url: string) => navigate(url, boot || welcome.bw === null),
    bound: (_bw: number, title: string, url: string | null) => {
      bound = true
      if (title) acde.setTitle(title)
      if (url) navigate(url, true)
    },
    reload: () => acde.reload(),
    title: (title: string) => acde.setTitle(title),
    close: () => acde.close(),
    destroy: async () => {
      closingFromMain = true
      await Promise.allSettled([...opening])
      return acde.close()
    },
    activate: () => acde.requestActivate(),
    minimize: () => acde.minimize(),
    state: (state: string) => acde.requestState(state),
    mode: (mode: string) => acde.requestMode(mode),
    bounds: (x: number, y: number, width: number, height: number) => {
      const given = Object.fromEntries(Object.entries({ x, y, width, height }).filter(([, n]) => Number.isFinite(n)))
      geometry('setBounds', () => acde.setBounds!(given))
    },
    limits: (minWidth: number, minHeight: number, maxWidth: number, maxHeight: number) =>
      geometry('setSizeLimits', () => acde.setSizeLimits!({ minWidth, minHeight, maxWidth, maxHeight })),
    center: () => geometry('center', () => acde.center!()),
    frame: (choice: { frame: boolean | 'overlay'; controls?: object }) => geometry('setFrame', () => acde.setFrame!(choice.frame, choice.controls)),
    visible: (on: boolean) => geometry(on ? 'show' : 'hide', () => (on ? acde.show!() : acde.hide!())),
    attention: () => acde.requestAttention(),
    menus: (nodes: MenuNode[]) => setMenus(nodes),
    popup: (nodes: MenuNode[], x: number | null, y: number | null) => popup.show(nodes, x, y),
    unpopup: () => popup.close(),
    exec: async (code: string) => await (0, eval)(code),
    css: (css: string) => {
      const key = `acde-electron-${nextCss++}`
      const style = document.createElement('style')
      style.textContent = css
      document.head.append(style)
      inserted.set(key, style)
      return key
    },
    uncss: (key: string) => {
      inserted.get(key)?.remove()
      inserted.delete(key)
    },
    zoom: (factor: number) => setZoom(factor),
    scheme: (scheme: string, standard: boolean) => serveScheme(String(scheme), standard === true),
    edit: (command: string) => edit(command),
    messageBox: (options: MessageBox) => messageBox(options),
    notify: (options: { title: string; body: string; silent: boolean }) =>
      new Promise((resolve) => {
        const shown = new Notification(options.title, { body: options.body, silent: options.silent })
        shown.onclick = () => resolve('click')
        shown.onclose = () => resolve('close')
        shown.onerror = () => resolve('error')
        setTimeout(() => resolve('shown'), 10_000)
      }),
    external: async (url: string) => {
      const open = await openModule()
      await open(url.startsWith('file:') ? { kind: 'open-file', url } : { kind: 'open-link', url })
    },
    open: async (id: number, size: [number, number], parent: number | null, modal: boolean) => {
      const open = await openModule()
      const request = { kind: REQUEST_KIND, bw: id }
      const options = { newWindow: true, size, hidden: true, ...(parent !== null && { parent, modal }) }
      // the window opens at the entry, which names its BrowserWindow, and goes straight on to its page
      const opened = open(welcome.appId, request, { ...options, path: `${START}?bw=${id}` }).catch((error: { status?: number }) => {
        // a runtime that knows no options.path: the window opens at the entry as it is, and its boot page claims it (the request names it)
        if (error?.status === 400) return open(welcome.appId, request, options)
        throw error
      })
      // a destroy that arrives meanwhile closes this page only once the open settled (Zettlr destroys its splash as it opens the main window)
      opening.add(opened)
      try {
        return { window: (await opened).window ?? null }
      } finally {
        opening.delete(opened)
      }
    },
    clipboardWrite: (text: string) => navigator.clipboard.writeText(text),
    choose: async (options: object) => {
      const fs = ((await import('acde:fs')) as unknown as { fs: { choose(options: object): Promise<{ paths: string[] } | null> } }).fs
      return fs.choose(options)
    },
    shortcut: (accelerator: string) => {
      const combo = shortcutOf(accelerator)
      if (!combo) return undefined
      shortcuts.set(combo, accelerator)
      return acde.shortcut(combo).catch(() => undefined)
    },
    unshortcut: (accelerator: string) => {
      const combo = shortcutOf(accelerator)
      if (!combo) return undefined
      shortcuts.delete(combo)
      return acde.unshortcut(combo).catch(() => undefined)
    },
    download: (url: string) => {
      const link = document.createElement('a')
      link.href = url
      link.download = ''
      link.click()
    },
  }

  transport.listen(
    (op, args) => {
      const call = calls[op]
      if (!call) throw new Error(`unknown window call ${op}`)
      return (call as (...args: unknown[]) => unknown)(...args)
    },
    (channel, args, given) => ipcRenderer.deliver(channel, args, given),
    ports,
  )

  acde.on('activate', () => transport.event('focus', { on: true }))
  acde.on('deactivate', () => transport.event('focus', { on: false }))
  acde.on('state', ((change: { state: string; previous: string }) => transport.event('state', change)) as never)
  acde.on('shortcut', ((event: { key?: string }) => {
    const accelerator = shortcuts.get(event.key ?? '')
    if (accelerator) transport.event('shortcut', { accelerator })
  }) as never)
  acde.on('beforeclose', async () => {
    if (closingFromMain) return true
    return transport.askClose().catch(() => true)
  })
  addEventListener('resize', () => transport.event('resize', { width: innerWidth * zoom(), height: innerHeight * zoom() }))
  acde.on('bounds', ((bounds: { x: number; y: number; width: number; height: number }) => transport.event('bounds', bounds)) as never)
  if (boot && welcome.bw === null) {
    setTimeout(() => {
      if (acde.visible === false && !bound) geometry('show', () => acde.show!())
    }, BOOT_SHOW_MS)
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (event) => transport.event('dark', { on: event.matches }))

  if (welcome.navigate) navigate(welcome.navigate, true)
  else if (!boot && welcome.bw !== null && welcome.prefs) {
    const prefs = welcome.prefs
    if (prefs.zoomFactor !== 1) setZoom(prefs.zoomFactor)
    const bindings = new ElectronBindings()
    const contextId = `${welcome.bw}-${transport.doc.replace('-', '')}`
    const process = processObject(welcome, prefs.sandbox, prefs.contextIsolation, prefs.additionalArguments, contextId, bindings)
    bindings.v8Util.setHiddenValue(page, 'contextId', contextId)
    if ((globalThis as object) !== page) bindings.v8Util.setHiddenValue(globalThis, 'contextId', contextId)
    addEventListener('pagehide', () => process.emit('exit', 0))
    const electron = {
      ipcRenderer,
      contextBridge: contextBridge(page, world),
      webFrame: webFrame({ get: () => acde.zoom ?? 1, set: setZoom }),
      webUtils: webUtils(),
      crashReporter: { start() {}, addExtraParameter() {}, removeExtraParameter() {}, getParameters: () => ({}) },
      nativeImage: undefined,
      clipboard: {
        readText: () => {
          unsupported('clipboard.readText in a window', 'read with navigator.clipboard.readText')
          return ''
        },
        writeText: (text: string) => void navigator.clipboard.writeText(String(text)),
      },
      shell: { openExternal: (url: string) => calls['external']!(url as never) },
    }
    const setImmediate = (callback: (...args: unknown[]) => void, ...args: unknown[]) => setTimeout(() => callback(...args), 0)
    const clearImmediate = (id: number) => clearTimeout(id)
    const sandboxed: Record<string, () => unknown> = {
      electron: () => electron,
      'electron/renderer': () => electron,
      'electron/common': () => electron,
      events: () => events,
      timers: () => ({ setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate }),
      url: () => ({ URL, URLSearchParams, fileURLToPath: (url: string) => decodeURIComponent(new URL(url).pathname), pathToFileURL: (path: string) => new URL(`file://${encodeURI(path)}`) }),
      buffer: () => ({ Buffer }),
      process: () => process,
    }
    let node: Record<string, () => unknown> | null = null
    const fromMain = (name: string) => () => (node ??= nodeModules(transport, welcome.platform))[name]!()
    const path = pathModule()
    const full: Record<string, () => unknown> = prefs.sandbox
      ? sandboxed
      : {
          ...sandboxed,
          path: () => path,
          'path/posix': () => path,
          util: () => util,
          assert: () => assert,
          stream: () => stream,
          string_decoder: () => stringDecoder,
          fs: fromMain('fs'),
          'fs/promises': fromMain('fs/promises'),
          'original-fs': fromMain('original-fs'),
          os: fromMain('os'),
          crypto: fromMain('crypto'),
          child_process: fromMain('child_process'),
        }
    const loader = new CjsLoader(full, { process, Buffer, global: page, setImmediate, clearImmediate }, welcome.appPath, (url) => appFileUrl(url, location.origin, transport.doc))
    if (!world && (!prefs.contextIsolation || prefs.nodeIntegration)) {
      page['process'] ??= process
      page['Buffer'] ??= Buffer
      page['global'] ??= page
      page['setImmediate'] ??= setImmediate
      page['clearImmediate'] ??= clearImmediate
    }
    if (!world && prefs.nodeIntegration) page['require'] = loader.requireFrom(location.origin === APP_ORIGIN ? location.href : `${APP_ORIGIN}/`)
    if (prefs.preload) {
      try {
        loader.run(prefs.preload)
      } catch (error) {
        console.error(`Unable to load preload script: ${loader.filenameOf(prefs.preload)}`)
        console.error(error)
      }
    }
    const opened = (url?: string | URL, target?: string, features?: string): null => {
      transport.event('open', { url: new URL(String(url ?? ''), location.href).href, name: String(target ?? ''), features: String(features ?? '') })
      return null
    }
    if (world) {
      world.executeInMainWorld({
        func: (send: (url: unknown, target: unknown, features: unknown) => null) => {
          window.open = ((url?: string | URL, target?: string, features?: string) => send(String(url ?? ''), target ?? '', features ?? '')) as typeof window.open
        },
        args: [opened],
      })
    } else page['open'] = opened
    document.addEventListener('click', (event) => {
      const link = (event.target as Element | null)?.closest?.('a[target="_blank"]') as HTMLAnchorElement | null
      if (!link || event.defaultPrevented) return
      event.preventDefault()
      transport.event('open', { url: link.href, name: '_blank', features: '' })
    })
    let title = document.title
    const titled = () => {
      if (document.title === title) return
      title = document.title
      transport.event('title', { title })
    }
    new MutationObserver(titled).observe(document.documentElement, { subtree: true, childList: true, characterData: true })
    addEventListener('load', () => {
      title = document.title
      transport.event('loaded', { url: location.href, title })
    })
    if (Array.isArray(welcome.menu)) queueMicrotask(() => setMenus(welcome.menu as MenuNode[]))
  }
}
