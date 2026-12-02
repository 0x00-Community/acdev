import type { EventEmitter as NodeEmitter } from 'node:events'
import { Hub, type Doc, type HubOwner } from './hub.ts'
import { Places, type ShimConfig } from './config.ts'
import { note, unsupported } from './report.ts'
import { NodeBridge } from './node-bridge.ts'
import { NodeWatches, type WatchMember } from './node-watch.ts'
import { AppPaths } from './paths.ts'
import type { RuntimeLink } from './runtime-link.ts'
import { IpcMain, DELIVER, INVOKE, HANDLES } from './ipc-main.ts'
import { MessagePortMain, PortRouter, type PortLink } from './ports.ts'
import { WindowChrome } from './chrome.ts'
import type { Packed } from '../codec.ts'
import { BOOT_PAGE, REQUEST_KIND, START, type Hello, type MenuNode, type Prefs, type ServedScheme, type WindowInfo, type Welcome } from '../protocol.ts'

const { EventEmitter } = process.getBuiltinModule('node:events')
const os = process.getBuiltinModule('node:os')
const path = process.getBuiltinModule('node:path')
const fs = process.getBuiltinModule('node:fs')

type Listener = (...args: unknown[]) => unknown
type OpenHandler = (details: { url: string; frameName: string; features: string; disposition: string }) => { action: string }

export interface IpcHandlers {
  deliver(channel: string, event: object, args: unknown[]): boolean
  invoke(channel: string, event: object, args: unknown[]): Promise<unknown>
}

export interface MenuHost {
  applicationMenu(): { nodes(): MenuNode[]; click(id: string, window: BrowserWindow | null, accelerator?: boolean): boolean } | null
}

export interface AppHost {
  readonly ready: boolean
  emitApp(name: string, ...args: unknown[]): boolean
  allClosed(): void
}

export class PreventableEvent {
  defaultPrevented = false
  preventDefault(): void {
    this.defaultPrevented = true
  }
}

interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export class WebContents extends (EventEmitter as unknown as new () => NodeEmitter) {
  readonly id: number
  readonly #window: BrowserWindow
  readonly #windows: Windows
  #url = ''
  #title = ''
  #userAgent: string | null = null
  #loading = false
  #zoom = 1
  #openHandler: OpenHandler | null = null
  #queue: [string, unknown[], MessagePortMain[]][] = []
  readonly ipc = new IpcMain()
  readonly session: unknown
  readonly debugger: unknown
  readonly mainFrame: unknown

  constructor(window: BrowserWindow, windows: Windows) {
    super()
    this.id = window.id
    this.#window = window
    this.#windows = windows
    this.#zoom = window.prefs.zoomFactor
    this.session = windows.session
    this.debugger = { attach: () => unsupported('webContents.debugger'), isAttached: () => false, detach() {}, sendCommand: async () => unsupported('webContents.debugger') }
    const contents = this
    this.mainFrame = {
      get url() { return contents.getURL() },
      get origin() { return Places.originOf(contents.getURL()) },
      get top() { return contents.mainFrame },
      get framesInSubtree() { return [contents.mainFrame] },
      routingId: 1, processId: window.id, frameTreeNodeId: 1, frameToken: 'main', name: '', parent: null, frames: [], detached: false,
      send: (channel: string, ...args: unknown[]) => contents.send(channel, ...args),
      postMessage: (channel: string, message: unknown, transfer?: unknown[]) => contents.postMessage(channel, message, transfer),
      executeJavaScript: (code: string) => contents.executeJavaScript(code),
      isDestroyed: () => contents.isDestroyed(),
    }
  }

  get browserWindow(): BrowserWindow {
    return this.#window
  }

  getOwnerBrowserWindow(): BrowserWindow | null {
    return this.#window.isDestroyed() ? null : this.#window
  }

  getLastWebPreferences(): Prefs | null {
    return this.#window.isDestroyed() ? null : this.#window.prefs
  }

  get zoomFactor(): number {
    return this.getZoomFactor()
  }

  set zoomFactor(factor: number) {
    this.setZoomFactor(factor)
  }

  get zoomLevel(): number {
    return this.getZoomLevel()
  }

  set zoomLevel(level: number) {
    this.setZoomLevel(level)
  }

  getURL(): string {
    return this.#url ? this.#windows.places.fileUrl(this.#url) : ''
  }

  get pageUrl(): string | null {
    return this.#url || null
  }

  getTitle(): string {
    return this.#title
  }

  isLoading(): boolean {
    return this.#loading
  }

  isLoadingMainFrame(): boolean {
    return this.#loading
  }

  isDestroyed(): boolean {
    return this.#window.isDestroyed()
  }

  isCrashed(): boolean {
    return false
  }

  getType(): string {
    return 'window'
  }

  getOSProcessId(): number {
    return process.pid
  }

  getProcessId(): number {
    return this.id
  }

  loadURL(url: string): Promise<void> {
    return this.#window.loadURL(url)
  }

  loadFile(file: string, options?: { query?: Record<string, string>; search?: string; hash?: string }): Promise<void> {
    return this.#window.loadFile(file, options)
  }

  reload(): void {
    if (this.#window.doc) this.#window.doc.leaving = true
    this.#window.tell('reload')
  }

  reloadIgnoringCache(): void {
    this.reload()
  }

  stop(): void {}

  canGoBack(): boolean {
    return false
  }

  canGoForward(): boolean {
    return false
  }

  goBack(): void {
    void this.executeJavaScript('history.back()')
  }

  goForward(): void {
    void this.executeJavaScript('history.forward()')
  }

  get navigationHistory(): object {
    return {
      canGoBack: () => false, canGoForward: () => false, goBack: () => this.goBack(), goForward: () => this.goForward(),
      clear() {}, length: () => 1, getActiveIndex: () => 0, getEntryAtIndex: () => ({ url: this.getURL(), title: this.#title }),
    }
  }

  send(channel: string, ...args: unknown[]): void {
    if (this.isDestroyed()) throw new Error('Object has been destroyed')
    this.#post(channel, args, [])
  }

  #post(channel: string, args: unknown[], ports: MessagePortMain[]): void {
    const doc = this.#window.doc
    if (!doc || doc.boot) {
      this.#queue.push([channel, args, ports])
      return
    }
    const ids = ports.map((port) => port.id)
    this.#windows.hub.send(doc, { t: 'ipc', channel, ...(ids.length > 0 && { ports: ids }) }, this.#windows.hub.codec.packArgs(args))
    this.#windows.handPorts(doc, ids)
  }

  postMessage(channel: string, message: unknown, transfer: unknown[] = []): void {
    if (this.isDestroyed()) throw new Error('Object has been destroyed')
    const ports = (Array.isArray(transfer) ? transfer : []).map((port) => {
      if (!(port instanceof MessagePortMain)) throw new TypeError('webContents.postMessage: transfer lists MessagePortMain objects')
      return port
    })
    for (const port of ports) this.#windows.ports.detach(port)
    this.#post(channel, [message], ports)
  }

  sendToFrame(_frame: unknown, channel: string, ...args: unknown[]): void {
    this.send(channel, ...args)
  }

  flush(): void {
    const doc = this.#window.doc
    if (!doc || doc.boot) return
    for (const [channel, args, ports] of this.#queue.splice(0)) this.#post(channel, args, ports)
  }

  async executeJavaScript(code: string, _userGesture?: boolean): Promise<unknown> {
    return this.#window.call('exec', String(code))
  }

  async executeJavaScriptInIsolatedWorld(_world: number, scripts: { code: string }[]): Promise<unknown> {
    let last: unknown
    for (const script of scripts) last = await this.executeJavaScript(script.code)
    return last
  }

  async insertCSS(css: string): Promise<string> {
    return String(await this.#window.call('css', css))
  }

  async removeInsertedCSS(key: string): Promise<void> {
    await this.#window.call('uncss', key)
  }

  setWindowOpenHandler(handler: OpenHandler | null): void {
    this.#openHandler = handler
  }

  windowOpen(url: string, frameName: string, features: string): void {
    const answer = this.#openHandler?.({ url, frameName, features, disposition: 'new-window' }) ?? { action: 'allow' }
    if (answer.action === 'deny') return
    const page = this.#windows.places.pageUrl(url)
    if (!page) {
      void this.#windows.openExternal(url)
      return
    }
    const options = (answer as { overrideBrowserWindowOptions?: Record<string, unknown> }).overrideBrowserWindowOptions ?? {}
    const child = this.#windows.create({ ...options })
    void child.loadURL(page)
  }

  openDevTools(): void {
    note('openDevTools: use acdev devtools for this window')
  }

  closeDevTools(): void {}

  isDevToolsOpened(): boolean {
    return false
  }

  isDevToolsFocused(): boolean {
    return false
  }

  toggleDevTools(): void {
    this.openDevTools()
  }

  setZoomFactor(factor: number): void {
    if (typeof factor !== 'number' || !(factor > 0)) throw new Error('Argument "factor" must be a number greater than 0.0')
    this.#zoom = factor
    this.#window.tell('zoom', factor)
  }

  zoomedTo(factor: number): void {
    if (Number.isFinite(factor) && factor > 0) this.#zoom = factor
  }

  getZoomFactor(): number {
    return this.#zoom
  }

  setZoomLevel(level: number): void {
    this.setZoomFactor(1.2 ** level)
  }

  getZoomLevel(): number {
    return Math.log(this.#zoom) / Math.log(1.2)
  }

  setVisualZoomLevelLimits(): Promise<void> {
    return Promise.resolve()
  }

  undo(): void { this.#window.tell('edit', 'undo') }
  redo(): void { this.#window.tell('edit', 'redo') }
  cut(): void { this.#window.tell('edit', 'cut') }
  copy(): void { this.#window.tell('edit', 'copy') }
  paste(): void { this.#window.tell('edit', 'paste') }
  pasteAndMatchStyle(): void { this.#window.tell('edit', 'paste') }
  delete(): void { this.#window.tell('edit', 'delete') }
  selectAll(): void { this.#window.tell('edit', 'selectAll') }
  unselect(): void { this.#window.tell('edit', 'unselect') }

  focus(): void {
    this.#window.focus()
  }

  isFocused(): boolean {
    return this.#window.isFocused()
  }

  setAudioMuted(): void {}

  isAudioMuted(): boolean {
    return false
  }

  /** acde draws every window on screen: no offscreen rendering */
  isOffscreen(): boolean {
    return false
  }

  /** takes effect from the next page the window loads (the page reads it when it starts) */
  setUserAgent(userAgent: string): void {
    this.#userAgent = String(userAgent)
  }

  /** Electron's: the app's name and version, Chrome and Electron (pages and their workers tell Electron apart by it) */
  getUserAgent(): string {
    const { config } = this.#windows
    return this.#userAgent ?? `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ${config.name}/${config.version} Chrome/${config.chrome} Electron/${config.electron} Safari/537.36`
  }

  print(): void {
    unsupported('webContents.print')
  }

  async printToPDF(): Promise<Buffer> {
    unsupported('webContents.printToPDF')
    throw new Error('printToPDF is not supported on acde')
  }

  async capturePage(): Promise<unknown> {
    unsupported('webContents.capturePage')
    return this.#windows.nativeImage.createEmpty()
  }

  setBackgroundThrottling(): void {}

  setIgnoreMenuShortcuts(): void {}

  downloadURL(url: string): void {
    this.#window.tell('download', url)
  }

  loaded(url: string, title: string): void {
    this.#url = url
    this.#title = title
    this.#loading = false
  }

  loading(url: string): void {
    this.#url = url
    this.#loading = true
  }

  titled(title: string): void {
    this.#title = title
  }
}

export class BrowserWindow extends (EventEmitter as unknown as new () => NodeEmitter) {
  readonly id: number
  readonly webContents: WebContents
  readonly prefs: Prefs
  readonly options: Record<string, unknown>
  window: number | null = null
  doc: Doc | null = null
  #windows: Windows
  #pending: string | null = null
  #loads: { resolve(): void; reject(error: Error): void }[] = []
  #awaiting: ((url: string | null) => void)[] = []
  #destroyed = false
  #destroying = false
  #title: string
  #state = 'normal'
  #focused = false
  #visible: boolean
  #shown = false
  #showing = false
  #placed = false
  #bounds: Bounds
  #parent: BrowserWindow | null
  #menu: unknown = undefined
  #menuBarVisible = true
  #representedFilename = ''
  #edited = false
  #opacity = 1
  #alwaysOnTop = false
  #minSize: [number, number] = [0, 0]
  #maxSize: [number, number] = [0, 0]
  #resizable = true

  constructor(given: Record<string, unknown> = {}) {
    super()
    const windows = Windows.current
    if (!windows) throw new Error('Electron is not running')
    if (!windows.ready) throw new Error('Cannot create BrowserWindow before app is ready')
    const options = given ?? {}
    this.id = windows.nextId()
    this.options = options
    this.#windows = windows
    this.#title = typeof options['title'] === 'string' ? options['title'] : windows.config.productName
    this.#visible = options['show'] !== false
    const width = Number(options['width'] ?? 800)
    const height = Number(options['height'] ?? 600)
    this.#bounds = { x: Number(options['x'] ?? 0), y: Number(options['y'] ?? 0), width, height }
    this.#parent = options['parent'] instanceof BrowserWindow ? options['parent'] : null
    this.#resizable = options['resizable'] !== false
    if (typeof options['minWidth'] === 'number' || typeof options['minHeight'] === 'number')
      this.#minSize = [Number(options['minWidth'] ?? 0), Number(options['minHeight'] ?? 0)]
    if (typeof options['maxWidth'] === 'number' || typeof options['maxHeight'] === 'number')
      this.#maxSize = [Number(options['maxWidth'] ?? 0), Number(options['maxHeight'] ?? 0)]
    const web = (options['webPreferences'] ?? {}) as Record<string, unknown>
    const nodeIntegration = web['nodeIntegration'] === true
    this.prefs = {
      preload: typeof web['preload'] === 'string' ? web['preload'] : null,
      nodeIntegration,
      sandbox: web['sandbox'] === undefined ? !nodeIntegration : web['sandbox'] === true,
      contextIsolation: web['contextIsolation'] !== false,
      additionalArguments: Array.isArray(web['additionalArguments']) ? web['additionalArguments'].map(String) : [],
      zoomFactor: typeof web['zoomFactor'] === 'number' ? web['zoomFactor'] : 1,
    }
    this.chrome = new WindowChrome(options, process.platform, os.release())
    this.webContents = new WebContents(this, windows)
    windows.register(this)
  }

  readonly chrome: WindowChrome

  static readonly TOUCH_BAR = class TouchBar {}

  get title(): string {
    return this.#title
  }

  set title(title: string) {
    this.setTitle(title)
  }

  call(op: string, ...args: unknown[]): Promise<unknown> {
    if (!this.doc) return Promise.reject(new Error(`window ${this.id} has no page yet`))
    return this.#windows.hub.call(this.doc, op, args)
  }

  bind(window: number): void {
    this.window = window
  }

  attach(doc: Doc, info: WindowInfo): void {
    this.doc = doc
    this.#state = info.state
    this.focused(info.focused)
    this.#bounds = { x: info.x, y: info.y, width: info.width, height: info.height }
    this.#showing = info.visible
    if (!doc.boot) this.webContents.flush()
    if (!doc.boot) this.#frame()
    if (!this.#placed && !doc.boot) {
      this.#placed = true
      this.#placeFirst()
    }
    if (doc.boot && this.#visible && !this.#showing && this.#pending === null && !this.webContents.pageUrl) this.#reveal(true)
  }

  #placeFirst(): void {
    const options = this.options
    const number = (key: string) => (typeof options[key] === 'number' && Number.isFinite(options[key]) ? (options[key] as number) : NaN)
    if (this.#minSize.some((n) => n > 0) || this.#maxSize.some((n) => n > 0)) this.#limits()
    const width = number('width')
    const height = number('height')
    const [x, y] = [number('x'), number('y')]
    if (Number.isFinite(width) || Number.isFinite(height)) this.#ask('bounds', NaN, NaN, Number.isFinite(width) ? width : 800, Number.isFinite(height) ? height : 600)
    if (Number.isFinite(x) || Number.isFinite(y)) this.#ask('bounds', x, y, NaN, NaN)
    else this.#ask('center')
    if (!this.#resizable) this.#ask('mode', 'fixed')
  }

  /** a call on the page that nobody waits for: a page that goes away meanwhile just does not do it */
  tell(op: string, ...args: unknown[]): void {
    if (this.doc) void this.call(op, ...args).catch(() => undefined)
  }

  #ask(op: string, ...args: unknown[]): void {
    this.tell(op, ...args)
  }

  #frame(): void {
    this.#ask('frame', this.chrome.choice())
  }

  #limits(): void {
    this.#ask('limits', this.#minSize[0], this.#minSize[1], this.#maxSize[0], this.#maxSize[1])
  }

  pendingUrl(): string | null {
    return this.#pending
  }

  shownUrl(): string | null {
    return this.#pending ?? this.webContents.pageUrl
  }

  /** the page the window shows or is going to, as soon as it has one; null if it closes first */
  whenUrl(): Promise<string | null> {
    const now = this.shownUrl()
    if (now !== null || this.#destroyed) return Promise.resolve(now)
    return new Promise((resolve) => this.#awaiting.push(resolve))
  }

  loadFile(file: string, options: { query?: Record<string, string>; search?: string; hash?: string } = {}): Promise<void> {
    const url = this.#windows.places.urlOfFile(file, options)
    if (!url) return this.#fail(file, `${file} is outside the app (${this.#windows.places.root})`)
    return this.#navigate(url)
  }

  loadURL(given: string, _options?: unknown): Promise<void> {
    const page = this.#windows.places.pageUrl(given) ?? this.#windows.protocolUrl(given)
    if (!page) {
      unsupported(`loadURL(${JSON.stringify(given)})`, 'a window shows the app\'s own files only (no remote pages)')
      return this.#fail(given, 'ERR_BLOCKED_BY_CLIENT')
    }
    return this.#navigate(page)
  }

  #fail(url: string, why: string): Promise<void> {
    queueMicrotask(() => this.webContents.emit('did-fail-load', new PreventableEvent(), -20, why, url, true, 0, 0))
    return Promise.reject(new Error(`ERR_FAILED (-2) loading '${url}': ${why}`))
  }

  #navigate(url: string): Promise<void> {
    this.#pending = url
    this.webContents.loading(url)
    for (const awaiting of this.#awaiting.splice(0)) awaiting(url)
    const loaded = new Promise<void>((resolve, reject) => this.#loads.push({ resolve, reject }))
    if (this.doc) {
      this.doc.leaving = true
      void this.call('navigate', url).catch(() => undefined)
    }
    this.webContents.emit('did-start-loading')
    return loaded
  }

  arrived(url: string, title: string): void {
    this.#pending = null
    this.webContents.loaded(url, title)
    this.webContents.emit('dom-ready', new PreventableEvent())
    this.webContents.emit('did-finish-load', new PreventableEvent())
    this.webContents.emit('did-stop-loading', new PreventableEvent())
    this.webContents.emit('did-frame-finish-load', new PreventableEvent(), true, 0, 0)
    for (const load of this.#loads.splice(0)) load.resolve()
    if (!this.#shown) {
      this.#shown = true
      this.emit('ready-to-show')
      if (this.#visible && !this.#showing) this.show()
    }
  }

  left(): void {
    for (const load of this.#loads.splice(0)) load.reject(new Error('ERR_ABORTED (-3) loading the page: the window closed'))
  }

  setTitle(title: string): void {
    this.#title = String(title)
    if (this.doc) void this.call('title', this.#title).catch(() => undefined)
  }

  getTitle(): string {
    return this.#title
  }

  titled(title: string): void {
    const event = new PreventableEvent()
    this.emit('page-title-updated', event, title, false)
    this.webContents.titled(title)
    this.webContents.emit('page-title-updated', event, title, false)
    if (!event.defaultPrevented) this.#title = title
    else if (this.doc) void this.call('title', this.#title).catch(() => undefined)
  }

  close(): void {
    if (this.#destroyed) return
    const event = new PreventableEvent()
    this.emit('close', event)
    if (!event.defaultPrevented) this.destroy()
  }

  destroy(): void {
    if (this.#destroyed) return
    this.#destroying = true
    const doc = this.doc
    if (doc && !doc.gone) {
      doc.closing = true
      if (!doc.leaving) setImmediate(() => void this.#windows.hub.call(doc, 'destroy').catch(() => undefined))
      return
    }
    this.closed()
  }

  get destroying(): boolean {
    return this.#destroying
  }

  closed(): void {
    if (this.#destroyed) return
    this.#destroyed = true
    for (const awaiting of this.#awaiting.splice(0)) awaiting(null)
    this.left()
    this.emit('closed')
    this.webContents.emit('render-view-deleted', new PreventableEvent(), this.id)
    this.webContents.emit('destroyed')
    this.#windows.forget(this)
  }

  isDestroyed(): boolean {
    return this.#destroyed
  }

  show(): void {
    this.#visible = true
    if (this.#showing) this.#ask('activate')
    else this.#reveal(true)
  }

  showInactive(): void {
    this.#reveal(false)
  }

  hide(): void {
    if (!this.#showing) return
    this.#visible = false
    this.#showing = false
    this.#ask('visible', false)
    this.emit('hide')
  }

  #reveal(focus: boolean): void {
    this.#visible = true
    if (this.#showing) return
    this.#showing = true
    this.#ask('visible', true)
    if (focus) this.#ask('activate')
    this.emit('show')
  }

  isVisible(): boolean {
    return this.#visible && this.#state !== 'minimized'
  }

  focus(): void {
    if (this.doc) void this.call('activate').catch(() => undefined)
  }

  blur(): void {}

  isFocused(): boolean {
    return this.#focused
  }

  moveTop(): void {
    this.focus()
  }

  minimize(): void {
    if (this.doc) void this.call('minimize').catch(() => undefined)
  }

  restore(): void {
    if (this.doc) void this.call('state', 'normal').catch(() => undefined)
  }

  isMinimized(): boolean {
    return this.#state === 'minimized'
  }

  maximize(): void {
    if (this.doc) void this.call('state', 'filled').catch(() => undefined)
  }

  unmaximize(): void {
    if (this.#state === 'filled') this.restore()
  }

  isMaximized(): boolean {
    return this.#state === 'filled'
  }

  setFullScreen(on: boolean): void {
    if (this.doc) void this.call('state', on ? 'fullscreen' : 'normal').catch(() => undefined)
  }

  isFullScreen(): boolean {
    return this.#state === 'fullscreen'
  }

  setSimpleFullScreen(on: boolean): void {
    this.setFullScreen(on)
  }

  isSimpleFullScreen(): boolean {
    return this.isFullScreen()
  }

  isNormal(): boolean {
    return this.#state === 'normal'
  }

  isFullScreenable(): boolean {
    return true
  }

  isModal(): boolean {
    return this.options['modal'] === true
  }

  stated(state: string, previous: string): void {
    this.#state = state
    if (state === 'minimized') this.emit('minimize')
    else if (previous === 'minimized') this.emit('restore')
    if (state === 'filled') this.emit('maximize')
    else if (previous === 'filled') this.emit('unmaximize')
    if (state === 'fullscreen') this.emit('enter-full-screen')
    else if (previous === 'fullscreen') this.emit('leave-full-screen')
  }

  focused(on: boolean): void {
    if (this.#focused === on) return
    this.#focused = on
    this.emit(on ? 'focus' : 'blur')
    this.#windows.focusChanged(this, on)
  }

  resized(width: number, height: number): void {
    this.placedAt({ ...this.#bounds, width, height })
  }

  placedAt(bounds: Bounds): void {
    const before = this.#bounds
    this.#bounds = { ...bounds }
    if (before.width !== bounds.width || before.height !== bounds.height) {
      this.emit('resize')
      this.emit('resized')
    }
    if (before.x !== bounds.x || before.y !== bounds.y) {
      this.emit('move')
      this.emit('moved')
    }
  }

  getBounds(): Bounds {
    return { ...this.#bounds }
  }

  getContentBounds(): Bounds {
    return this.getBounds()
  }

  getNormalBounds(): Bounds {
    return this.getBounds()
  }

  getSize(): [number, number] {
    return [this.#bounds.width, this.#bounds.height]
  }

  getContentSize(): [number, number] {
    return this.getSize()
  }

  getPosition(): [number, number] {
    return [this.#bounds.x, this.#bounds.y]
  }

  setBounds(bounds: Partial<Bounds>): void {
    const pick = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : NaN)
    this.#ask('bounds', pick(bounds.x), pick(bounds.y), pick(bounds.width), pick(bounds.height))
  }

  setContentBounds(bounds: Partial<Bounds>): void {
    this.setBounds(bounds)
  }

  setSize(width: number, height: number): void {
    this.setBounds({ width, height })
  }

  setContentSize(width: number, height: number): void {
    this.setBounds({ width, height })
  }

  setPosition(x: number, y: number): void {
    this.setBounds({ x, y })
  }

  center(): void {
    this.#ask('center')
  }

  setMinimumSize(width: number, height: number): void {
    this.#minSize = [width, height]
    this.#limits()
  }

  getMinimumSize(): [number, number] {
    return [...this.#minSize]
  }

  setMaximumSize(width: number, height: number): void {
    this.#maxSize = [width, height]
    this.#limits()
  }

  getMaximumSize(): [number, number] {
    return [...this.#maxSize]
  }

  setResizable(on: boolean): void {
    this.#resizable = on
    if (this.doc) void this.call('mode', on ? 'free' : 'fixed').catch(() => undefined)
  }

  isResizable(): boolean {
    return this.#resizable
  }

  setMovable(): void {}
  isMovable(): boolean { return true }
  setMinimizable(): void {}
  isMinimizable(): boolean { return true }
  setMaximizable(): void {}
  isMaximizable(): boolean { return true }
  setFullScreenable(): void {}
  setClosable(): void {}
  isClosable(): boolean { return true }
  setFocusable(): void {}
  isFocusable(): boolean { return true }

  setAlwaysOnTop(on: boolean): void {
    this.#alwaysOnTop = on
    unsupported('BrowserWindow.setAlwaysOnTop')
  }

  isAlwaysOnTop(): boolean {
    return this.#alwaysOnTop
  }

  setSkipTaskbar(): void {}
  setKiosk(on: boolean): void { this.setFullScreen(on) }
  isKiosk(): boolean { return this.isFullScreen() }
  setBackgroundColor(): void {}
  getBackgroundColor(): string { return String(this.options['backgroundColor'] ?? '#FFFFFF') }
  setHasShadow(): void {}
  hasShadow(): boolean { return true }
  setOpacity(opacity: number): void { this.#opacity = opacity }
  getOpacity(): number { return this.#opacity }
  setShape(): void {}
  setIcon(): void {}
  setOverlayIcon(): void {}
  setThumbarButtons(): boolean { return false }
  setThumbnailClip(): void {}
  setThumbnailToolTip(): void {}
  setAppDetails(): void {}
  setProgressBar(): void {}
  setVibrancy(): void {}
  setBackgroundMaterial(): void {}
  setWindowButtonVisibility(visible: boolean): void {
    this.chrome.setButtonsVisible(visible !== false)
    if (this.doc && !this.doc.boot) this.#frame()
  }

  setWindowButtonPosition(position: { x: number; y: number } | null): void {
    this.chrome.setPosition(position)
    if (this.doc && !this.doc.boot) this.#frame()
  }

  getWindowButtonPosition(): { x: number; y: number } | null {
    return this.chrome.position
  }

  setTrafficLightPosition(position: { x: number; y: number }): void {
    this.setWindowButtonPosition(position)
  }

  getTrafficLightPosition(): { x: number; y: number } {
    return this.chrome.position ?? { x: 0, y: 0 }
  }

  setTitleBarOverlay(options: { color?: string; symbolColor?: string; height?: number }): void {
    this.chrome.setOverlay(options)
    if (this.doc && !this.doc.boot) this.#frame()
  }
  setTouchBar(): void {}
  setSheetOffset(): void {}
  setVisibleOnAllWorkspaces(): void {}
  isVisibleOnAllWorkspaces(): boolean { return false }
  setIgnoreMouseEvents(): void { unsupported('BrowserWindow.setIgnoreMouseEvents') }
  setContentProtection(): void {}
  setAspectRatio(): void {}
  previewFile(): void {}
  closeFilePreview(): void {}
  invalidateShadow(): void {}
  addTabbedWindow(): void {}
  mergeAllWindows(): void {}
  selectNextTab(): void {}
  selectPreviousTab(): void {}
  toggleTabBar(): void {}
  moveTabToNewWindow(): void {}
  setAutoHideCursor(): void {}
  setEnabled(): void {}
  isEnabled(): boolean { return true }
  getNativeWindowHandle(): Buffer { return Buffer.alloc(8) }
  getMediaSourceId(): string { return `window:${this.id}:0` }
  hookWindowMessage(): void {}
  isWindowMessageHooked(): boolean { return false }
  unhookWindowMessage(): void {}
  unhookAllWindowMessages(): void {}

  flashFrame(on: boolean): void {
    if (on && this.doc) void this.call('attention').catch(() => undefined)
  }

  setRepresentedFilename(filename: string): void {
    this.#representedFilename = filename
  }

  getRepresentedFilename(): string {
    return this.#representedFilename
  }

  setDocumentEdited(edited: boolean): void {
    this.#edited = edited
  }

  isDocumentEdited(): boolean {
    return this.#edited
  }

  setMenu(menu: unknown): void {
    this.#menu = menu
    this.pushMenu()
  }

  removeMenu(): void {
    this.setMenu(null)
  }

  setMenuBarVisibility(visible: boolean): void {
    this.#menuBarVisible = visible
    this.pushMenu()
  }

  isMenuBarVisible(): boolean {
    return this.#menuBarVisible
  }

  setAutoHideMenuBar(): void {}

  isMenuBarAutoHide(): boolean {
    return this.options['autoHideMenuBar'] === true
  }

  menuNodes(): MenuNode[] {
    if (!this.#menuBarVisible) return []
    const own = this.#menu as { nodes(): MenuNode[] } | null | undefined
    if (own === null) return []
    if (own) return own.nodes()
    return this.#windows.menus.applicationMenu()?.nodes() ?? []
  }

  menuClick(id: string, accelerator = false): boolean {
    const own = this.#menu as { click(id: string, window: BrowserWindow | null, accelerator?: boolean): boolean } | null | undefined
    if (own) return own.click(id, this, accelerator)
    return this.#windows.menus.applicationMenu()?.click(id, this, accelerator) ?? false
  }

  pushMenu(): void {
    if (this.doc && !this.doc.boot) void this.call('menus', this.menuNodes()).catch(() => undefined)
  }

  setParentWindow(parent: BrowserWindow | null): void {
    this.#parent = parent
  }

  getParentWindow(): BrowserWindow | null {
    return this.#parent
  }

  getChildWindows(): BrowserWindow[] {
    return BrowserWindow.getAllWindows().filter((window) => window.getParentWindow() === this)
  }

  static getAllWindows(): BrowserWindow[] {
    return Windows.current?.all() ?? []
  }

  static getFocusedWindow(): BrowserWindow | null {
    return Windows.current?.focused ?? null
  }

  static fromWebContents(contents: unknown): BrowserWindow | null {
    return contents instanceof WebContents ? contents.browserWindow : null
  }

  static fromBrowserView(): null {
    return null
  }

  static fromId(id: number): BrowserWindow | null {
    return Windows.current?.byId(id) ?? null
  }
}

export class Windows implements HubOwner {
  static current: Windows | null = null
  readonly hub: Hub
  readonly places: Places
  readonly config: ShimConfig
  readonly session: unknown
  readonly nativeImage: { createEmpty(): unknown }
  readonly #ipc: IpcHandlers
  readonly menus: MenuHost
  readonly #app: AppHost
  readonly #windows = new Map<number, BrowserWindow>()
  readonly #byWindow = new Map<number, BrowserWindow>()
  readonly #waiting: BrowserWindow[] = []
  readonly #opening = new Set<BrowserWindow>()
  readonly #unbound: { doc: Doc; since: number }[] = []
  /** the app's launch window, asking for its entry before the app made any BrowserWindow: the first one takes it */
  readonly #launching: { window: number; take(window: BrowserWindow | null): void }[] = []
  /** launch windows no BrowserWindow took (the app made fewer windows than it had, a reload of the main process): they close */
  readonly #spare = new Set<number>()
  readonly #protocols = new Map<string, unknown>()
  readonly #standard = new Set<string>()
  static readonly WEB_SCHEMES: ReadonlySet<string> = new Set(['file', 'http', 'https'])
  readonly #node = new NodeBridge()
  readonly #watches: NodeWatches
  readonly #links = new Map<Doc, PortLink>()
  readonly ports: PortRouter
  readonly #serveProtocol: (record: unknown, request: Request, root: string) => Promise<Response>
  #focused: BrowserWindow | null = null
  #next = 1
  #info: WindowInfo | null = null
  #everOpened = false
  readonly link: RuntimeLink | null
  #greeted = false

  constructor(options: {
    config: ShimConfig; ipc: IpcHandlers; menus: MenuHost; app: AppHost; session: unknown; nativeImage: { createEmpty(): unknown }
    serveProtocol: (record: unknown, request: Request, root: string) => Promise<Response>
    link?: RuntimeLink | null
  }) {
    this.link = options.link ?? null
    this.#serveProtocol = options.serveProtocol
    this.config = options.config
    this.places = new Places(options.config.appPath)
    this.#ipc = options.ipc
    this.menus = options.menus
    this.#app = options.app
    this.session = options.session
    this.nativeImage = options.nativeImage
    this.hub = new Hub(this)
    this.#watches = new NodeWatches(this.hub)
    this.ports = new PortRouter(this.hub.codec)
    Windows.current = this
  }

  get focused(): BrowserWindow | null {
    return this.#focused
  }

  get info(): WindowInfo | null {
    return this.#info
  }

  all(): BrowserWindow[] {
    return [...this.#windows.values()]
  }

  byId(id: number): BrowserWindow | null {
    return this.#windows.get(id) ?? null
  }

  get ready(): boolean {
    return this.#app.ready
  }

  nextId(): number {
    return this.#next++
  }

  create(options: Record<string, unknown>): BrowserWindow {
    return new BrowserWindow(options)
  }

  register(window: BrowserWindow): void {
    this.#windows.set(window.id, window)
    this.#everOpened = true
    queueMicrotask(() => this.#app.emitApp('browser-window-created', new PreventableEvent(), window))
    queueMicrotask(() => this.#app.emitApp('web-contents-created', new PreventableEvent(), window.webContents))
    queueMicrotask(() => {
      if (window.isDestroyed()) return
      const starting = this.#launching.shift()
      if (starting) {
        starting.take(this.#bindStart(window, starting.window))
        return this.#spareLater()
      }
      const launch = this.#unbound.shift()
      if (launch) this.#adopt(window, launch.doc)
      else this.#open(window)
      this.#sweepLater()
    })
  }

  #adopt(window: BrowserWindow, doc: Doc): void {
    window.bind(doc.window)
    this.#byWindow.set(doc.window, window)
    window.attach(doc, this.#info ?? Windows.#blank)
    if (window.pendingUrl() !== null) doc.leaving = true
    void window.call('bound', window.id, window.title, window.pendingUrl()).catch(() => undefined)
  }

  #open(window: BrowserWindow): void {
    const opener = this.#opener()
    if (!opener && this.link && this.#greeted) return this.#openAlone(window, this.link)
    if (!opener) {
      this.#waiting.push(window)
      return
    }
    const parent = window.getParentWindow()
    const size = window.getSize()
    this.#opening.add(window)
    void this.hub
      .call(opener, 'open', [window.id, size, parent?.window ?? null, window.options['modal'] === true])
      .catch((error) => {
        if (!this.#opening.delete(window) || window.isDestroyed()) return
        if (opener.gone) {
          this.#open(window)
          return
        }
        note(`opening window ${window.id} failed: ${(error as Error).message}`)
        window.closed()
      })
  }

  #openAlone(window: BrowserWindow, link: RuntimeLink): void {
    const parent = window.getParentWindow()?.window ?? null
    const options = {
      size: window.getSize(), hidden: true, path: `${START}?bw=${window.id}`, ...(parent !== null && { parent, modal: window.options['modal'] === true }),
    }
    this.#opening.add(window)
    link.call('open', { request: { kind: REQUEST_KIND, bw: window.id }, options }).catch((error: Error) => {
      if (!this.#opening.delete(window) || window.isDestroyed()) return
      note(`opening window ${window.id} without a page to open it from failed: ${error.message}`)
      window.closed()
    })
  }

  #opener(): Doc | null {
    const usable = (doc: Doc | null | undefined): doc is Doc => !!doc && !doc.gone && !doc.leaving
    const focused = this.#focused && !this.#focused.isDestroyed() ? this.#focused.doc : null
    if (usable(focused) && !focused.closing) return focused
    const docs = [...this.#windows.values()].filter((window) => !window.isDestroyed()).map((window) => window.doc).filter(usable)
    return docs.find((doc) => !doc.closing) ?? docs[0] ?? null
  }

  static readonly #blank: WindowInfo = {
    x: 0, y: 0, width: 800, height: 600, visible: true, screen: { width: 1440, height: 900, availWidth: 1440, availHeight: 900 },
    scale: 1, dark: false, state: 'normal', focused: true, title: '',
  }

  #secondInstance(doc: Doc): void {
    if (!Windows.isBoot(doc.url)) return
    queueMicrotask(() => {
      this.#app.emitApp('second-instance', new PreventableEvent(), [process.execPath], this.config.appPath, {})
      this.#app.emitApp('activate', new PreventableEvent(), this.all().some((window) => window.isVisible()))
    })
  }

  #activated(doc: Doc): void {
    if (doc.url.endsWith('/__acde_electron/boot.html') === false) return
    queueMicrotask(() => this.#app.emitApp('activate', new PreventableEvent(), false))
  }

  #sweepLater(): void {
    setTimeout(() => {
      if (!this.#everOpened) return
      for (const left of this.#unbound.filter((entry) => Date.now() - entry.since >= Windows.SPARE_MS)) {
        this.#unbound.splice(this.#unbound.indexOf(left), 1)
        left.doc.closing = true
        void this.hub.call(left.doc, 'destroy').catch(() => undefined)
      }
    }, Windows.SPARE_MS + 100)
  }

  static readonly SPARE_MS = 2000

  /** what still waits as a launch window SPARE_MS after a BrowserWindow took one is a spare (as `#sweepLater` does for boot pages) */
  #spareLater(): void {
    setTimeout(() => {
      for (const entry of this.#launching.splice(0)) {
        this.#spare.add(entry.window)
        entry.take(null)
      }
    }, Windows.SPARE_MS).unref?.()
  }
  /** how long a window that asked for the entry waits for the app's first BrowserWindow, or a hidden one for its first page */
  static readonly START_MS = 10_000
  /** …and a BrowserWindow that is to be shown, before the boot page shows it empty (Electron shows a blank window at once) */
  static readonly START_SHOWN_MS = 1_000
  /** how long a BrowserWindow whose window left before its page arrived waits for it to come back (a reload) */
  static readonly RETURN_MS = 15_000

  /** the boot page, or the entry where an older runtime shows it */
  static isBoot(url: string): boolean {
    try {
      const { pathname } = new URL(url)
      return pathname === BOOT_PAGE || pathname === START
    } catch {
      return false
    }
  }

  /**
   * A window asks for the entry (`START`, its first request): which page it opens at. A window a BrowserWindow
   * already has goes back to its page (a reload of the entry); a new window the main process is opening names it
   * (`?bw=`: the window's own request, as the boot page's hello did); the app's launch window is taken by the
   * first BrowserWindow (one waiting for a window, or the next one made). Then the answer is that BrowserWindow's
   * page, once it has one. null: the boot page (no BrowserWindow takes the window, another instance, a window
   * opened by a runtime that cannot say `bw`, or no page in time).
   */
  async start(window: number, bw: number | null, left: AbortSignal): Promise<string | null> {
    let target = this.#unbind(window)
    // a window is only taken while it shows no document (as a boot page's hello is only taken once the window's last document went)
    if (!target && !(await this.#quiet(window, left))) return null
    target ??= this.#unbind(window)
    if (!target && bw !== null) {
      const asked = this.#claimable(bw)
      if (!asked) return null
      target = this.#bindStart(asked, window)
    }
    if (!target) {
      const waiting = this.#waiting.shift()
      if (waiting) target = this.#bindStart(waiting, window)
      else if (this.#windows.size === 0 && this.#everOpened) target = await this.#activatedWith(window, left)
      else if (this.#windows.size === 0) target = await this.#firstWindow(window, left)
      if (!target) return null
    }
    const url = await Windows.#within(target.whenUrl(), target.options['show'] === false ? Windows.START_MS : Windows.START_SHOWN_MS, left)
    if (left.aborted && !target.doc) this.#returnLater(target, window)
    return url
  }

  /** the BrowserWindow of acde window `window`, unless it was destroyed while its page was on the way: then it closes, and the window is free */
  #unbind(window: number): BrowserWindow | null {
    const bound = this.#byWindow.get(window) ?? null
    if (!bound?.destroying) return bound
    this.#byWindow.delete(window)
    bound.closed()
    return null
  }

  /** the BrowserWindow `bw` names, if it is being opened or waits for a page to open it through, and has no window yet (taken off those lists) */
  #claimable(bw: number): BrowserWindow | null {
    const asked = this.#windows.get(bw) ?? null
    if (!asked || asked.window !== null) return null
    const queued = this.#waiting.indexOf(asked)
    if (!this.#opening.delete(asked) && queued < 0) return null
    if (queued >= 0) this.#waiting.splice(queued, 1)
    return asked
  }

  async #quiet(window: number, left: AbortSignal): Promise<boolean> {
    const live = () => [...this.hub.docs.values()].some((doc) => doc.window === window && !doc.gone)
    for (const until = Date.now() + Hub.LEAVE_MS; live(); await new Promise((resolve) => setTimeout(resolve, 25))) {
      if (Date.now() >= until || left.aborted) return false
    }
    return true
  }

  /** the page a window is going to when its document is not that page (a loadURL after the entry sent it on, before its hello) */
  static #elsewhere(pending: string | null, url: string): string | null {
    const bare = (given: string) => {
      try {
        const parsed = new URL(given)
        parsed.hash = ''
        return parsed.href
      } catch {
        return given
      }
    }
    return pending !== null && bare(pending) !== bare(url) ? pending : null
  }

  #bindStart(target: BrowserWindow, window: number): BrowserWindow {
    target.bind(window)
    this.#byWindow.set(window, target)
    return target
  }

  async #activatedWith(window: number, left: AbortSignal): Promise<BrowserWindow | null> {
    queueMicrotask(() => this.#app.emitApp('activate', new PreventableEvent(), false))
    const target = await this.#firstWindow(window, left, Windows.SPARE_MS)
    if (!target) this.#spare.add(window)
    return target
  }

  #firstWindow(window: number, left: AbortSignal, ms = Windows.START_MS): Promise<BrowserWindow | null> {
    return new Promise((take) => {
      const entry = { window, take }
      this.#launching.push(entry)
      const drop = () => {
        const at = this.#launching.indexOf(entry)
        if (at < 0) return
        this.#launching.splice(at, 1)
        take(null)
      }
      left.addEventListener('abort', drop)
      setTimeout(drop, ms).unref?.()
    })
  }

  static #within<T>(promise: Promise<T | null>, ms: number, left: AbortSignal): Promise<T | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms)
      timer.unref?.()
      left.addEventListener('abort', () => resolve(null))
      void promise.then((value) => {
        clearTimeout(timer)
        resolve(value)
      })
    })
  }

  /** a BrowserWindow's window left while it asked for its page (closed, or reloading): it is gone unless a page of it says hello */
  #returnLater(target: BrowserWindow, window: number): void {
    setTimeout(() => {
      if (target.doc || target.isDestroyed() || this.#byWindow.get(window) !== target) return
      this.#byWindow.delete(window)
      target.closed()
    }, Windows.RETURN_MS).unref?.()
  }

  bootPage(): string {
    const escaped = this.config.productName.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
    return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escaped}</title>
<style>html,body{margin:0;height:100%;background:Canvas;color:CanvasText;font:13px system-ui,sans-serif}
body{display:flex;align-items:center;justify-content:center}p{opacity:.5}</style>
</head><body data-acde-electron-boot><p>${escaped}</p></body></html>
`
  }

  async hello(doc: Doc, hello: Hello): Promise<Welcome> {
    this.#greeted = true
    this.#info = hello.info
    let window = this.#unbind(doc.window)
    if (!window && doc.boot && hello.bw !== null) {
      const asked = this.#claimable(hello.bw)
      if (asked) {
        window = asked
        window.bind(doc.window)
        this.#byWindow.set(doc.window, window)
      } else {
        this.#unbound.push({ doc, since: Date.now() })
        this.#sweepLater()
      }
    }
    if (!window && hello.bw === null) {
      doc.boot = true
      const waiting = this.#waiting.shift()
      if (waiting) {
        window = waiting
        window.bind(doc.window)
        this.#byWindow.set(doc.window, window)
      } else if (this.#spare.delete(doc.window)) {
        // a launch window no BrowserWindow took: it goes, as an unclaimed boot page does, without telling the app of another instance
        doc.closing = true
        void this.hub.call(doc, 'destroy').catch(() => undefined)
      } else {
        this.#unbound.push({ doc, since: Date.now() })
        if (this.#windows.size > 0) this.#secondInstance(doc)
        else if (this.#everOpened) this.#activated(doc)
        if (this.#everOpened) this.#sweepLater()
      }
    }
    if (window) this.#sweepLater()
    if (window) {
      const previous = window.doc
      if (previous && previous !== doc) previous.closing = false
      window.attach(doc, hello.info)
      if (doc.boot && window.shownUrl() !== null) doc.leaving = true
      for (const waiting of this.#waiting.splice(0)) this.#open(waiting)
    }
    const elsewhere = window && !doc.boot ? Windows.#elsewhere(window.pendingUrl(), doc.url) : null
    // a page sent on at once is leaving: no page to open a window through
    if (elsewhere !== null) doc.leaving = true
    return {
      bw: window?.id ?? null,
      webContents: window?.webContents.id ?? null,
      navigate: window ? (doc.boot ? window.shownUrl() : elsewhere) : null,
      prefs: window
        ? { ...window.prefs, zoomFactor: window.webContents.getZoomFactor(), preload: window.prefs.preload ? this.places.urlOfFile(window.prefs.preload) : null }
        : null,
      appId: this.config.appId,
      platform: process.platform,
      arch: process.arch,
      versions: { ...process.versions, electron: this.config.electron, chrome: this.config.chrome } as Record<string, string>,
      appPath: this.config.appPath,
      resourcesPath: this.config.resourcesPath,
      title: window?.title ?? null,
      menu: window && !doc.boot ? window.menuNodes() : null,
      schemes: this.servedSchemes(),
      userAgent: window?.webContents.getUserAgent() ?? null,
    }
  }

  ipc(doc: Doc, channel: string, args: unknown[], ports: readonly string[]): void {
    const window = this.#of(doc)
    if (!window) return
    const link = this.#link(doc)
    const event = { ...this.#event(window, doc), ports: this.#bridged(doc, link, ports).map((id) => this.ports.main(id)) }
    window.webContents.ipc[DELIVER](channel, event, args)
    this.#ipc.deliver(channel, event, args)
    window.webContents.emit('ipc-message', event, channel, ...args)
  }

  invoke(doc: Doc, channel: string, args: unknown[]): Promise<unknown> {
    const window = this.#of(doc)
    if (!window) return Promise.reject(new Error('the window is gone'))
    const event = this.#event(window, doc)
    const own = window.webContents.ipc
    return own[HANDLES](channel) ? own[INVOKE](channel, event, args) : this.#ipc.invoke(channel, event, args)
  }

  sync(doc: Doc, channel: string, args: unknown[]): unknown {
    const window = this.#of(doc)
    if (!window) throw new Error('the window is gone')
    const event = this.#event(window, doc) as { returnValue: unknown }
    window.webContents.ipc[DELIVER](channel, event, args)
    this.#ipc.deliver(channel, event, args)
    window.webContents.emit('ipc-message-sync', event, channel, ...args)
    return event.returnValue
  }

  port(doc: Doc, id: string, data: Packed, ports: readonly string[]): void {
    const link = this.#link(doc)
    if (!this.ports.owns(link, id)) return
    this.ports.send(id, data, this.#bridged(doc, link, ports))
  }

  portClose(doc: Doc, id: string): void {
    if (this.ports.owns(this.#link(doc), id)) this.ports.close(id)
  }

  #bridged(doc: Doc, link: PortLink, ids: readonly string[]): string[] {
    return ids.filter((id) => id.startsWith(`${doc.id}.`) && !this.ports.known(id)).map((id) => this.ports.bridged(link, id))
  }

  #link(doc: Doc): PortLink {
    let link = this.#links.get(doc)
    if (!link) {
      const hub = this.hub
      link = {
        name: doc.id,
        deliver: (id, data, ports) => void hub.send(doc, { t: 'port', id, ports: [...ports] }, data),
        closed: (id) => void hub.send(doc, { t: 'portclose', id }),
      }
      this.#links.set(doc, link)
    }
    return link
  }

  handPorts(doc: Doc, ids: readonly string[]): void {
    this.ports.give(this.#link(doc), ids)
  }

  #event(window: BrowserWindow, doc: Doc): object {
    const contents = window.webContents
    return {
      sender: contents,
      senderFrame: this.#frame(window, doc),
      frameId: 1,
      processId: window.id,
      ports: [],
      returnValue: undefined,
      reply: (channel: string, ...args: unknown[]) => contents.send(channel, ...args),
      preventDefault() {},
      defaultPrevented: false,
    }
  }

  #frame(window: BrowserWindow, doc: Doc): object {
    const url = this.places.fileUrl(doc.url)
    const contents = window.webContents
    const frame = {
      url,
      origin: Places.originOf(url),
      processId: window.id,
      routingId: 1,
      frameTreeNodeId: 1,
      frameToken: 'main',
      name: '',
      top: null as unknown,
      parent: null,
      frames: [],
      framesInSubtree: [] as unknown[],
      detached: false,
      visibilityState: 'visible',
      isDestroyed: () => contents.isDestroyed(),
      send: (channel: string, ...args: unknown[]) => contents.send(channel, ...args),
      postMessage: (channel: string, message: unknown, transfer?: unknown[]) => contents.postMessage(channel, message, transfer),
      executeJavaScript: (code: string) => contents.executeJavaScript(code),
    }
    frame.top = frame
    frame.framesInSubtree = [frame]
    return frame
  }

  #of(doc: Doc): BrowserWindow | null {
    return this.#byWindow.get(doc.window) ?? null
  }

  event(doc: Doc, name: string, data: unknown): void {
    const window = this.#of(doc)
    if (!window) return
    const value = (data ?? {}) as Record<string, unknown>
    switch (name) {
      case 'loaded': {
        const url = String(value['url'] ?? doc.url)
        if (url !== doc.url && Places.originOf(this.places.fileUrl(url)) !== Places.originOf(this.places.fileUrl(doc.url)))
          note(`a document of window ${window.id} reported ${url}, outside its origin ${Places.originOf(this.places.fileUrl(doc.url))}; it keeps ${doc.url}`)
        else doc.url = url
        if (doc.leaving && window.pendingUrl() === url) doc.leaving = false
        window.arrived(doc.url, String(value['title'] ?? ''))
        return
      }
      case 'title':
        window.titled(String(value['title'] ?? ''))
        return
      case 'focus':
        window.focused(value['on'] === true)
        return
      case 'state':
        window.stated(String(value['state']), String(value['previous']))
        return
      case 'resize':
        window.resized(Number(value['width']), Number(value['height']))
        return
      case 'zoom':
        window.webContents.zoomedTo(Number(value['factor']))
        return
      case 'bounds':
        window.placedAt({ x: Number(value['x']), y: Number(value['y']), width: Number(value['width']), height: Number(value['height']) })
        return
      case 'navigating':
        doc.leaving = true
        if (!window.destroying) doc.closing = false
        // the page leaves for a URL the main process gave (loadURL, loadFile, a reload): Electron says did-start-navigation
        // for those, and will-navigate only for navigations the page starts itself (which it could prevent)
        window.webContents.emit('did-start-navigation', new PreventableEvent(), this.places.fileUrl(String(value['url'] ?? '')), false, true, 1, 1)
        return
      case 'open':
        window.webContents.windowOpen(String(value['url'] ?? ''), String(value['name'] ?? ''), String(value['features'] ?? ''))
        return
      case 'dark':
        this.#info = this.#info ? { ...this.#info, dark: value['on'] === true } : this.#info
        this.#app.emitApp('theme', value['on'] === true)
        return
      case 'shortcut':
        this.#app.emitApp('global-shortcut', String(value['accelerator'] ?? ''))
        return
      case 'console':
        window.webContents.emit('console-message', new PreventableEvent(), Number(value['level'] ?? 1), String(value['message'] ?? ''), 0, '')
        return
    }
  }

  async close(doc: Doc): Promise<boolean> {
    const window = this.#of(doc)
    if (!window) return true
    const event = new PreventableEvent()
    window.emit('close', event)
    if (event.defaultPrevented) return false
    doc.closing = true
    return true
  }

  menu(doc: Doc, item: string, accelerator: boolean): void {
    const window = this.#of(doc)
    if (!window) return
    window.focused(true)
    if (!window.menuClick(item, accelerator)) this.#app.emitApp('menu-item', item, window)
  }

  disconnected(doc: Doc): void {
    this.#watches.forget(doc)
    const link = this.#links.get(doc)
    if (link) {
      this.#links.delete(doc)
      this.ports.forget(link)
    }
    const unbound = this.#unbound.findIndex((entry) => entry.doc === doc)
    if (unbound >= 0) this.#unbound.splice(unbound, 1)
    const window = this.#of(doc)
    if (!window || window.doc !== doc) return
    if (doc.closing) {
      this.#byWindow.delete(doc.window)
      window.closed()
      return
    }
    setTimeout(() => {
      if (window.doc === doc && !window.isDestroyed()) {
        this.#byWindow.delete(doc.window)
        window.webContents.emit('render-process-gone', new PreventableEvent(), { reason: 'crashed', exitCode: 0 })
        window.closed()
      }
    }, 15_000)
  }

  focusChanged(window: BrowserWindow, on: boolean): void {
    if (on) {
      const previous = this.#focused
      if (previous && previous !== window) previous.focused(false)
      this.#focused = window
      this.#app.emitApp('browser-window-focus', new PreventableEvent(), window)
    } else if (this.#focused === window) {
      this.#focused = null
      this.#app.emitApp('browser-window-blur', new PreventableEvent(), window)
    }
  }

  forget(window: BrowserWindow): void {
    this.#windows.delete(window.id)
    if (window.window !== null) this.#byWindow.delete(window.window)
    if (this.#focused === window) this.#focused = null
    const waiting = this.#waiting.indexOf(window)
    if (waiting >= 0) this.#waiting.splice(waiting, 1)
    this.#opening.delete(window)
    if (this.#windows.size === 0 && this.#everOpened) this.#app.allClosed()
  }

  closeAll(): void {
    for (const window of this.#windows.values()) window.destroy()
  }

  registerProtocol(scheme: string, handler: unknown): void {
    const fresh = !this.#protocols.has(scheme)
    this.#protocols.set(scheme, handler)
    if (!fresh || Windows.WEB_SCHEMES.has(scheme)) return
    const standard = this.#standard.has(scheme)
    for (const doc of this.hub.docs.values()) if (!doc.gone) void this.hub.call(doc, 'scheme', [scheme, standard]).catch(() => undefined)
  }

  /** `protocol.registerSchemesAsPrivileged`: which schemes are standard (their URLs have an origin of their own, like http's) */
  privileged(schemes: readonly { scheme?: unknown; privileges?: { standard?: unknown } }[]): void {
    for (const { scheme, privileges } of schemes) if (typeof scheme === 'string' && privileges?.standard === true) this.#standard.add(scheme)
  }

  servedSchemes(): ServedScheme[] {
    return [...this.#protocols.keys()].filter((scheme) => !Windows.WEB_SCHEMES.has(scheme)).map((scheme) => ({ scheme, standard: this.#standard.has(scheme) }))
  }

  unregisterProtocol(scheme: string): void {
    this.#protocols.delete(scheme)
  }

  protocolUrl(given: string): string | null {
    let url: URL
    try {
      url = new URL(given)
    } catch {
      return null
    }
    const scheme = url.protocol.slice(0, -1)
    if (!this.#protocols.has(scheme) || Windows.WEB_SCHEMES.has(scheme)) return null
    return url.href
  }

  prefs(window: number): { readonly contextIsolation: boolean } | null {
    const found = this.#byWindow.get(window)
    return found ? { contextIsolation: found.prefs.contextIsolation } : null
  }

  /** A file of the app's package, for a window's preload and `require` on a page of the app's own scheme, which may not read
   * `http://acde.local` itself (another origin); null outside the package. */
  async appFile(pathname: string): Promise<Uint8Array | null> {
    let inside: string
    try {
      inside = decodeURIComponent(pathname)
    } catch {
      return null
    }
    const root = this.places.root
    const file = path.resolve(root, `.${path.posix.normalize(`/${inside}`)}`)
    const relative = path.relative(root, file)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null
    try {
      const [realRoot, real] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(file)])
      const within = path.relative(realRoot, real)
      if (!within || within.startsWith('..') || path.isAbsolute(within)) return null
      return new Uint8Array(await fs.promises.readFile(real))
    } catch {
      return null
    }
  }

  node(doc: Doc, module: string, member: string, args: unknown[]): Promise<unknown> {
    const window = this.#of(doc)
    if (!window) return Promise.reject(new Error('the window is gone'))
    if (window.prefs.sandbox) return Promise.reject(new Error(`${module}.${member}: a sandboxed window has no Node.js (webPreferences.sandbox)`))
    if (NodeWatches.MEMBERS.has(member)) {
      try {
        return Promise.resolve(this.#watches.call(doc, module, member as WatchMember, args))
      } catch (error) {
        return Promise.reject(error)
      }
    }
    return this.#node.call(module, member, args)
  }

  protocol(scheme: string, request: Request): Promise<Response> | null {
    const record = this.#protocols.get(scheme)
    return record ? this.#serveProtocol(record, request, this.config.appPath) : null
  }

  protocolHandler(scheme: string): unknown {
    return this.#protocols.get(scheme) ?? null
  }

  async openExternal(url: string): Promise<void> {
    const doc = this.#opener()
    if (!doc) throw new Error('no window to open the link from')
    await this.hub.call(doc, 'external', [url])
  }

  get watching(): number {
    return this.#watches.size
  }

  anyDoc(): Doc | null {
    return this.#opener()
  }

  userPath(...parts: string[]): string {
    return path.join(new AppPaths(this.config.name).data, ...parts)
  }
}

export type { Listener }
