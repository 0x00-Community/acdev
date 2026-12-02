import type { EventEmitter as NodeEmitter } from 'node:events'
import { inert, note, unsupported } from './report.ts'
import { BrowserWindow, type Windows } from './windows.ts'
import { NativeImage, nativeImage } from './native-image.ts'
import { netRequest } from '../net-request.ts'

const { EventEmitter } = process.getBuiltinModule('node:events')
const path = process.getBuiltinModule('node:path')
const fs = process.getBuiltinModule('node:fs')
const { fileURLToPath, pathToFileURL } = process.getBuiltinModule('node:url')

const Emitter = EventEmitter as unknown as new () => NodeEmitter

function windowAndOptions<T>(windows: Windows, a: unknown, b: unknown): [BrowserWindow | null, T] {
  if (a instanceof BrowserWindow) return [a, (b ?? {}) as T]
  return [windows.focused ?? windows.all()[0] ?? null, (a ?? {}) as T]
}

function pageCall(windows: Windows, window: BrowserWindow | null, op: string, args: unknown[]): Promise<unknown> {
  if (window?.doc && !window.doc.gone) return window.call(op, ...args)
  const doc = windows.anyDoc()
  if (!doc) return Promise.reject(new Error(`no window to show ${op} in`))
  return windows.hub.call(doc, op, args)
}

type Choice = { kind: 'open' | 'save' | 'folder'; title?: string; multiple: boolean; name: string; filters: { name: string; globs: string[] }[] }
type Box = {
  type: string; title: string; message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number; checkboxLabel: string; checkboxChecked: boolean
}
type Chosen = { paths: string[] } | null

function pageFree(windows: Windows, window: BrowserWindow | null): boolean {
  return (window?.doc !== null && window?.doc !== undefined && !window.doc.gone) || windows.anyDoc() !== null
}

function choiceOf(options: Record<string, unknown>, save: boolean): Choice {
  const properties = Array.isArray(options['properties']) ? options['properties'].map(String) : []
  const folder = !save && properties.includes('openDirectory') && !properties.includes('openFile')
  const filters = (Array.isArray(options['filters']) ? options['filters'] : []).flatMap((filter: { name?: unknown; extensions?: unknown }) => {
    const extensions = Array.isArray(filter?.extensions) ? filter.extensions.map(String) : []
    if (extensions.length === 0 || extensions.includes('*')) return []
    return [{ name: String(filter?.name ?? ''), globs: extensions.map((extension: string) => `*.${extension.replace(/^\./, '')}`) }]
  })
  const defaultPath = typeof options['defaultPath'] === 'string' ? options['defaultPath'] : ''
  return {
    kind: save ? 'save' : folder ? 'folder' : 'open',
    ...(typeof options['title'] === 'string' && options['title'] && { title: options['title'] }),
    multiple: properties.includes('multiSelections'),
    name: save ? path.basename(defaultPath) : '',
    filters,
  }
}

function boxOf(options: Record<string, unknown>): Box {
  const buttons = Array.isArray(options['buttons']) && options['buttons'].length > 0 ? options['buttons'].map(String) : ['OK']
  return {
    type: String(options['type'] ?? 'none'),
    title: String(options['title'] ?? ''),
    message: String(options['message'] ?? ''),
    detail: String(options['detail'] ?? ''),
    buttons,
    defaultId: typeof options['defaultId'] === 'number' ? options['defaultId'] : 0,
    cancelId: typeof options['cancelId'] === 'number' ? options['cancelId'] : buttons.length - 1,
    checkboxLabel: typeof options['checkboxLabel'] === 'string' ? options['checkboxLabel'] : '',
    checkboxChecked: options['checkboxChecked'] === true,
  }
}

export function dialogModule(windows: Windows): object {
  const waits = (what: string) => {
    unsupported(`dialog.${what}`, 'the main process cannot wait on a window without the runtime\'s call link; use the promise form, the answer is undefined')
  }
  const chooser = (a: unknown, b: unknown, save: boolean): Promise<Chosen> => {
    const [window, options] = windowAndOptions<Record<string, unknown>>(windows, a, b)
    const choice = choiceOf(options, save)
    if (!pageFree(windows, window) && windows.link) return windows.link.call('choose', choice) as Promise<Chosen>
    return pageCall(windows, window, 'choose', [choice]) as Promise<Chosen>
  }
  const chosenNow = (a: unknown, b: unknown, save: boolean): Chosen | undefined => {
    const [, options] = windowAndOptions<Record<string, unknown>>(windows, a, b)
    if (!windows.link) return undefined
    return windows.link.callSync('choose', choiceOf(options, save)) as Chosen
  }
  return {
    async showMessageBox(a: unknown, b?: unknown) {
      const [window, options] = windowAndOptions<Record<string, unknown>>(windows, a, b)
      const box = boxOf(options)
      if (!pageFree(windows, window) && windows.link) return (await windows.link.call('messageBox', box)) as { response: number; checkboxChecked: boolean }
      return (await pageCall(windows, window, 'messageBox', [box])) as { response: number; checkboxChecked: boolean }
    },
    showMessageBoxSync(a: unknown, b?: unknown) {
      const [, options] = windowAndOptions<Record<string, unknown>>(windows, a, b)
      const box = boxOf(options)
      if (windows.link) {
        try {
          return (windows.link.callSync('messageBox', box) as { response: number }).response
        } catch (error) {
          if ((error as { code?: string }).code !== 'unsupported') throw error
        }
      }
      unsupported('dialog.showMessageBoxSync', 'this runtime shows no message box for the main process; it answers the default button')
      return box.defaultId
    },
    showErrorBox(title: string, content: string) {
      note(`error box: ${title}: ${content}`)
      const box = { type: 'error', title, message: title, detail: content, buttons: ['OK'], defaultId: 0, cancelId: 0, checkboxLabel: '', checkboxChecked: false }
      if (pageFree(windows, windows.focused)) void pageCall(windows, windows.focused, 'messageBox', [box]).catch(() => undefined)
      else if (windows.link) void windows.link.call('messageBox', box).catch(() => undefined)
    },
    async showOpenDialog(a: unknown, b?: unknown) {
      const chosen = await chooser(a, b, false)
      return chosen ? { canceled: false, filePaths: chosen.paths, bookmarks: [] } : { canceled: true, filePaths: [], bookmarks: [] }
    },
    showOpenDialogSync(a: unknown, b?: unknown) {
      const chosen = chosenNow(a, b, false)
      if (chosen === undefined) waits('showOpenDialogSync')
      return chosen?.paths.length ? chosen.paths : undefined
    },
    async showSaveDialog(a: unknown, b?: unknown) {
      const chosen = await chooser(a, b, true)
      const filePath = chosen?.paths[0]
      return filePath ? { canceled: false, filePath, bookmark: '' } : { canceled: true, filePath: '', bookmark: '' }
    },
    showSaveDialogSync(a: unknown, b?: unknown) {
      const chosen = chosenNow(a, b, true)
      if (chosen === undefined) {
        waits('showSaveDialogSync')
        return undefined
      }
      return chosen?.paths[0] ?? ''
    },
    showCertificateTrustDialog() {
      unsupported('dialog.showCertificateTrustDialog')
      return Promise.resolve()
    },
  }
}

export function shellModule(windows: Windows): object {
  return {
    async openExternal(url: string) {
      await windows.openExternal(url)
    },
    async openPath(file: string) {
      try {
        await windows.openExternal(pathToFileURL(path.resolve(file)).href)
        return ''
      } catch (error) {
        return (error as Error).message
      }
    },
    showItemInFolder(file: string) {
      void windows.openExternal(pathToFileURL(path.dirname(path.resolve(file))).href).catch(() => undefined)
    },
    async trashItem(file: string) {
      unsupported('shell.trashItem', 'the file is not moved')
      throw new Error(`trashItem(${file}) is not supported on acde`)
    },
    beep() {},
    writeShortcutLink() {
      return false
    },
    readShortcutLink() {
      throw new Error('readShortcutLink is not supported on acde')
    },
  }
}

export function clipboardModule(windows: Windows): object {
  let text = ''
  const push = (value: string) => {
    text = value
    const doc = windows.anyDoc()
    if (doc) void windows.hub.call(doc, 'clipboardWrite', [value]).catch(() => undefined)
  }
  return {
    readText: () => {
      unsupported('clipboard.readText', 'the main process reads what it last wrote; read the clipboard in the window')
      return text
    },
    writeText: (value: string) => push(String(value)),
    readHTML: () => '',
    writeHTML: (html: string) => push(String(html).replace(/<[^>]*>/g, '')),
    readRTF: () => '',
    writeRTF: () => {},
    readImage: () => nativeImage.createEmpty(),
    writeImage: () => unsupported('clipboard.writeImage'),
    readBookmark: () => ({ title: '', url: '' }),
    writeBookmark: (_title: string, url: string) => push(url),
    readFindText: () => '',
    writeFindText: () => {},
    clear: () => push(''),
    availableFormats: () => (text ? ['text/plain'] : []),
    has: (format: string) => format === 'text/plain' && text !== '',
    read: () => text,
    readBuffer: () => Buffer.from(text),
    writeBuffer: () => unsupported('clipboard.writeBuffer'),
    write: (data: { text?: string; html?: string }) => push(data.text ?? data.html ?? ''),
  }
}

export class NativeTheme extends Emitter {
  #source: 'system' | 'light' | 'dark' = 'system'
  #dark: boolean

  constructor(dark: boolean) {
    super()
    this.#dark = dark
  }

  get shouldUseDarkColors(): boolean {
    return this.#source === 'system' ? this.#dark : this.#source === 'dark'
  }

  get shouldUseHighContrastColors(): boolean {
    return false
  }

  get shouldUseDarkColorsForSystemIntegratedUI(): boolean {
    return this.shouldUseDarkColors
  }

  get shouldUseInvertedColorScheme(): boolean {
    return false
  }

  get inForcedColorsMode(): boolean {
    return false
  }

  get prefersReducedTransparency(): boolean {
    return false
  }

  get themeSource(): 'system' | 'light' | 'dark' {
    return this.#source
  }

  set themeSource(source: 'system' | 'light' | 'dark') {
    if (source !== 'system') unsupported('nativeTheme.themeSource', 'pages follow the system scheme; the value is only reported back')
    const before = this.shouldUseDarkColors
    this.#source = source
    if (before !== this.shouldUseDarkColors) this.emit('updated')
  }

  system(dark: boolean): void {
    if (dark === this.#dark) return
    this.#dark = dark
    if (this.#source === 'system') this.emit('updated')
  }
}

export class Screen extends Emitter {
  readonly #windows: Windows

  constructor(windows: Windows) {
    super()
    this.#windows = windows
  }

  #display(): object {
    const info = this.#windows.info
    const width = info?.screen.width ?? 1440
    const height = info?.screen.height ?? 900
    const availWidth = info?.screen.availWidth ?? width
    const availHeight = info?.screen.availHeight ?? height
    return {
      id: 1, label: 'Display', rotation: 0, scaleFactor: info?.scale ?? 1, touchSupport: 'unknown', monochrome: false,
      accelerometerSupport: 'unknown', colorSpace: '', colorDepth: 24, depthPerComponent: 8, displayFrequency: 60, internal: true,
      bounds: { x: 0, y: 0, width, height }, size: { width, height },
      workArea: { x: 0, y: height - availHeight, width: availWidth, height: availHeight }, workAreaSize: { width: availWidth, height: availHeight },
      detected: true,
    }
  }

  getPrimaryDisplay(): object {
    return this.#display()
  }

  getAllDisplays(): object[] {
    return [this.#display()]
  }

  getDisplayNearestPoint(): object {
    return this.#display()
  }

  getDisplayMatching(): object {
    return this.#display()
  }

  getCursorScreenPoint(): { x: number; y: number } {
    return { x: 0, y: 0 }
  }

  screenToDipPoint(point: object): object {
    return point
  }

  dipToScreenPoint(point: object): object {
    return point
  }

  screenToDipRect(_window: unknown, rect: object): object {
    return rect
  }

  dipToScreenRect(_window: unknown, rect: object): object {
    return rect
  }
}

export function notificationClass(windows: Windows): unknown {
  return class Notification extends Emitter {
    readonly title: string
    readonly body: string
    readonly silent: boolean
    readonly subtitle: string

    constructor(options: Record<string, unknown> = {}) {
      super()
      this.title = String(options['title'] ?? '')
      this.body = String(options['body'] ?? '')
      this.subtitle = String(options['subtitle'] ?? '')
      this.silent = options['silent'] === true
    }

    static isSupported(): boolean {
      return true
    }

    show(): void {
      const doc = windows.anyDoc()
      if (!doc) return unsupported('Notification.show with no window open')
      void windows.hub
        .call(doc, 'notify', [{ title: this.title, body: this.subtitle ? `${this.subtitle}\n${this.body}` : this.body, silent: this.silent }])
        .then((answer) => {
          this.emit('show', {})
          if (answer === 'click') this.emit('click', {})
          this.emit('close', {})
        })
        .catch((error) => this.emit('failed', {}, (error as Error).message))
    }

    close(): void {}
  }
}

export function globalShortcutModule(windows: Windows): object {
  const registered = new Map<string, () => void>()
  const register = (accelerator: string, callback: () => void): boolean => {
    registered.set(accelerator, callback)
    unsupported('globalShortcut.register', 'shortcuts work only while one of the app\'s windows has focus')
    for (const window of windows.all()) if (window.doc) void window.call('shortcut', accelerator).catch(() => undefined)
    return true
  }
  const unregister = (accelerator: string): void => {
    registered.delete(accelerator)
    for (const window of windows.all()) if (window.doc) void window.call('unshortcut', accelerator).catch(() => undefined)
  }
  return {
    register,
    registerAll: (accelerators: string[], callback: () => void) => {
      for (const accelerator of accelerators) register(accelerator, callback)
    },
    isRegistered: (accelerator: string) => registered.has(accelerator),
    unregister,
    unregisterAll: () => {
      for (const accelerator of [...registered.keys()]) unregister(accelerator)
    },
    fire: (accelerator: string): boolean => {
      const callback = registered.get(accelerator)
      callback?.()
      return callback !== undefined
    },
  }
}

export class Tray extends Emitter {
  #title = ''
  #tooltip = ''

  constructor(_image: unknown) {
    super()
    unsupported('Tray', 'acde has no status area for apps; the tray icon is not shown')
  }

  setImage(): void {}
  setPressedImage(): void {}
  setToolTip(tooltip: string): void { this.#tooltip = tooltip }
  setTitle(title: string): void { this.#title = title }
  getTitle(): string { return this.#title }
  setIgnoreDoubleClickEvents(): void {}
  getIgnoreDoubleClickEvents(): boolean { return false }
  displayBalloon(): void {}
  removeBalloon(): void {}
  focus(): void {}
  popUpContextMenu(): void {}
  closeContextMenu(): void {}
  setContextMenu(): void {}
  getBounds(): object { return { x: 0, y: 0, width: 0, height: 0 } }
  getGUID(): null { return null }
  isDestroyed(): boolean { return false }
  destroy(): void {}
  override toString(): string { return this.#tooltip }
}

export function protocolModule(windows: Windows): object {
  const register = (scheme: string, handler: unknown) => {
    windows.registerProtocol(scheme, handler)
    return true
  }
  return {
    registerSchemesAsPrivileged: (schemes: unknown) => windows.privileged(Array.isArray(schemes) ? schemes : []),
    handle: (scheme: string, handler: (request: Request) => Response | Promise<Response>) => register(scheme, { kind: 'handle', handler }),
    unhandle: (scheme: string) => windows.unregisterProtocol(scheme),
    isProtocolHandled: (scheme: string) => windows.protocolHandler(scheme) !== null,
    registerFileProtocol: (scheme: string, handler: unknown) => register(scheme, { kind: 'file', handler }),
    registerBufferProtocol: (scheme: string, handler: unknown) => register(scheme, { kind: 'buffer', handler }),
    registerStringProtocol: (scheme: string, handler: unknown) => register(scheme, { kind: 'string', handler }),
    registerHttpProtocol: (scheme: string) => {
      unsupported('protocol.registerHttpProtocol')
      return false
    },
    registerStreamProtocol: (scheme: string, handler: unknown) => register(scheme, { kind: 'stream', handler }),
    unregisterProtocol: (scheme: string) => windows.unregisterProtocol(scheme),
    isProtocolRegistered: (scheme: string) => windows.protocolHandler(scheme) !== null,
    interceptFileProtocol: () => false,
    interceptStringProtocol: () => false,
    interceptBufferProtocol: () => false,
    interceptHttpProtocol: () => false,
    interceptStreamProtocol: () => false,
    uninterceptProtocol: () => false,
    isProtocolIntercepted: () => false,
  }
}

export function sessionModule(windows: () => Windows | null, protocol: () => object): { defaultSession: object; fromPartition(): object; fromPath(): object } {
  const listeners = () => ({
    onBeforeRequest() {}, onBeforeSendHeaders() {}, onSendHeaders() {}, onHeadersReceived() {}, onResponseStarted() {},
    onBeforeRedirect() {}, onCompleted() {}, onErrorOccurred() {},
  })
  const cookies = Object.assign(new Emitter(), {
    get: async () => [], set: async () => unsupported('session.cookies.set'), remove: async () => {}, flushStore: async () => {},
  })
  const make = (partition: string): object => {
    const session = Object.assign(new Emitter(), {
      partition,
      webRequest: listeners(),
      cookies,
      netLog: { startLogging: async () => {}, stopLogging: async () => '', currentlyLogging: false },
      serviceWorkers: Object.assign(new Emitter(), { getAllRunning: () => ({}), getInfoFromVersionID: () => null }),
      extensions: { loadExtension: async () => unsupported('session.loadExtension'), getAllExtensions: () => [] },
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      setDevicePermissionHandler() {},
      setDisplayMediaRequestHandler() {},
      setCertificateVerifyProc() {},
      setProxy: async () => {},
      resolveProxy: async () => 'DIRECT',
      closeAllConnections: async () => {},
      forceReloadProxyConfig: async () => {},
      setUserAgent() {},
      getUserAgent: () => windows()?.all()[0]?.webContents.getUserAgent() ?? '',
      setSpellCheckerEnabled() {},
      isSpellCheckerEnabled: () => false,
      setSpellCheckerLanguages() {},
      getSpellCheckerLanguages: () => [],
      availableSpellCheckerLanguages: [],
      addWordToSpellCheckerDictionary: () => false,
      listWordsInSpellCheckerDictionary: async () => [],
      getCacheSize: async () => 0,
      clearCache: async () => {},
      clearStorageData: async () => {},
      clearHostResolverCache: async () => {},
      clearAuthCache: async () => {},
      flushStorageData() {},
      setDownloadPath() {},
      getStoragePath: () => windows()?.userPath() ?? null,
      getPreloads: () => [],
      setPreloads: () => unsupported('session.setPreloads'),
      registerPreloadScript: () => unsupported('session.registerPreloadScript'),
      loadExtension: async () => unsupported('session.loadExtension'),
      removeExtension() {},
      getAllExtensions: () => [],
      setSSLConfig() {},
      fetch: electronFetch(windows),
      isPersistent: () => !partition || partition.startsWith('persist:'),
      setCodeCachePath() {},
      clearCodeCaches: async () => {},
      preconnect() {},
    })
    // After Object.assign, which would read a getter once (before the protocol module exists) and keep that value.
    Object.defineProperty(session, 'protocol', { get: protocol, enumerable: true })
    return session
  }
  const defaultSession = make('')
  const partitions = new Map<string, object>()
  return {
    defaultSession,
    fromPartition: (partition = '') => {
      if (!partition) return defaultSession
      let found = partitions.get(partition)
      if (!found) partitions.set(partition, (found = make(partition)))
      return found
    },
    fromPath: () => defaultSession,
  }
}

export class PowerMonitor extends Emitter {
  onBatteryPower = false

  getSystemIdleState(): string {
    return 'active'
  }

  getSystemIdleTime(): number {
    return 0
  }

  getCurrentThermalState(): string {
    return 'nominal'
  }

  isOnBatteryPower(): boolean {
    return false
  }
}

export function powerSaveBlockerModule(): object {
  let next = 1
  const live = new Set<number>()
  return {
    start: () => {
      const id = next++
      live.add(id)
      return id
    },
    stop: (id: number) => live.delete(id),
    isStarted: (id: number) => live.has(id),
  }
}

export function systemPreferencesModule(theme: NativeTheme): object {
  return Object.assign(new Emitter(), {
    isDarkMode: () => theme.shouldUseDarkColors,
    isInvertedColorScheme: () => false,
    isHighContrastColorScheme: () => false,
    isAeroGlassEnabled: () => false,
    isSwipeTrackingFromScrollEventsEnabled: () => false,
    getAccentColor: () => '0a84ffff',
    getColor: () => '#000000',
    getSystemColor: () => '#0a84ff',
    getEffectiveAppearance: () => (theme.shouldUseDarkColors ? 'dark' : 'light'),
    getUserDefault: () => undefined,
    setUserDefault() {},
    removeUserDefault() {},
    registerDefaults() {},
    subscribeNotification: () => 0,
    unsubscribeNotification() {},
    subscribeLocalNotification: () => 0,
    unsubscribeLocalNotification() {},
    subscribeWorkspaceNotification: () => 0,
    unsubscribeWorkspaceNotification() {},
    postNotification() {},
    postLocalNotification() {},
    postWorkspaceNotification() {},
    getMediaAccessStatus: () => 'granted',
    askForMediaAccess: async () => true,
    canPromptTouchID: () => false,
    promptTouchID: async () => { throw new Error('Touch ID is not available on acde') },
    isTrustedAccessibilityClient: () => false,
    getAnimationSettings: () => ({ shouldRenderRichAnimation: true, scrollAnimationsEnabledBySystem: true, prefersReducedMotion: false }),
    appLevelAppearance: null,
    accessibilityDisplayShouldReduceTransparency: false,
  })
}

export function autoUpdaterModule(): object {
  return Object.assign(new Emitter(), {
    setFeedURL() {},
    getFeedURL: () => '',
    checkForUpdates() {
      unsupported('autoUpdater', 'updates come with the package')
    },
    quitAndInstall() {},
  })
}

export function crashReporterModule(): object {
  return {
    start() {},
    getLastCrashReport: () => null,
    getUploadedReports: () => [],
    getUploadToServer: () => false,
    setUploadToServer() {},
    addExtraParameter() {},
    removeExtraParameter() {},
    getParameters: () => ({}),
  }
}

export function safeStorageModule(): object {
  return {
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error('safeStorage: encryption is not available on acde')
    },
    decryptString: () => {
      throw new Error('safeStorage: encryption is not available on acde')
    },
    setUsePlainTextEncryption() {},
    getSelectedStorageBackend: () => 'basic_text',
  }
}

export function desktopCapturerModule(): object {
  return {
    getSources: async () => {
      unsupported('desktopCapturer.getSources')
      return []
    },
  }
}

type ElectronFetchInit = RequestInit & { readonly bypassCustomProtocolHandlers?: boolean }

/** Electron's `net.fetch` / `session.fetch`: the app's own schemes go to their protocol handlers (unless
 * `bypassCustomProtocolHandlers`), `file:` URLs are read from disk, http and https go to the network. */
export function electronFetch(windows: () => Windows | null): (input: string | URL | Request, init?: ElectronFetchInit) => Promise<Response> {
  return async (input, init = {}) => {
    const request = typeof input === 'string' || input instanceof URL ? new Request(String(input), init) : new Request(input, init)
    const url = new URL(request.url)
    const scheme = url.protocol.slice(0, -1)
    if (!init.bypassCustomProtocolHandlers) {
      const answer = windows()?.protocol(scheme, request)
      if (answer) return answer
    }
    if (url.protocol === 'file:') return fileResponse(fileURLToPath(url), request.method)
    if (url.protocol === 'http:' || url.protocol === 'https:') return fetch(request)
    throw new TypeError(`net.fetch: net::ERR_UNKNOWN_URL_SCHEME (${url.protocol})`)
  }
}

async function fileResponse(file: string, method: string): Promise<Response> {
  if (method !== 'GET' && method !== 'HEAD') throw new TypeError(`net.fetch: net::ERR_METHOD_NOT_SUPPORTED (${method} of a file: URL)`)
  let data: Buffer
  try {
    data = await fs.promises.readFile(file)
  } catch (error) {
    const code = (error as { code?: string }).code
    throw new TypeError(`net.fetch: ${code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR' ? 'net::ERR_FILE_NOT_FOUND' : `net::ERR_FAILED (${code})`}: ${file}`)
  }
  const headers = { 'content-type': mimeOf(file), 'content-length': String(data.length) }
  return new Response(method === 'HEAD' ? null : new Uint8Array(data), { status: 200, headers })
}

export function netModule(windows: () => Windows | null): object {
  const fetcher = electronFetch(windows)
  return {
    fetch: fetcher,
    request: netRequest({ first: (request) => fetcher(request), network: (request) => fetch(request) }),
    isOnline: () => true,
    online: true,
    resolveHost: async () => ({ endpoints: [] }),
  }
}

export function contentsViewClasses(): Record<string, unknown> {
  class View extends Emitter {
    constructor() {
      super()
      unsupported('BrowserView/WebContentsView', 'embedded views are not supported on acde')
    }
    setBounds() {}
    getBounds() { return { x: 0, y: 0, width: 0, height: 0 } }
    setAutoResize() {}
    setBackgroundColor() {}
    setVisible() {}
    addChildView() {}
    removeChildView() {}
    get webContents() { return inert('webContents') }
    get children() { return [] }
  }
  return { BrowserView: View, WebContentsView: View, View, ImageView: View }
}

export function shareMenuClass(): unknown {
  return class ShareMenu {
    popup() {
      unsupported('ShareMenu')
    }
    closePopup() {}
  }
}

export function touchBarClass(): unknown {
  const Item = class {
    constructor() {}
  }
  return Object.assign(class TouchBar {
    constructor() {}
  }, {
    TouchBarButton: Item, TouchBarColorPicker: Item, TouchBarGroup: Item, TouchBarLabel: Item, TouchBarPopover: Item,
    TouchBarScrubber: Item, TouchBarSegmentedControl: Item, TouchBarSlider: Item, TouchBarSpacer: Item, TouchBarOtherItemsProxy: Item,
  })
}

export function resolveFile(given: string): string {
  return given.startsWith('file:') ? fileURLToPath(given) : given
}

export function protocolResponse(record: unknown, request: Request, root: string): Promise<Response> {
  const entry = record as { kind: string; handler: (...args: unknown[]) => unknown }
  if (entry.kind === 'handle') return Promise.resolve(entry.handler(request) as Response | Promise<Response>)
  return new Promise((resolve) => {
    const answer = (result: unknown) => {
      const value = (typeof result === 'object' && result !== null && !(result instanceof Uint8Array) ? result : { data: result }) as Record<string, unknown>
      const headers = { 'content-type': String(value['mimeType'] ?? 'application/octet-stream'), ...((value['headers'] ?? {}) as Record<string, string>) }
      const status = Number(value['statusCode'] ?? 200)
      if (entry.kind === 'file') {
        const file = typeof result === 'string' ? result : String(value['path'] ?? '')
        const absolute = path.isAbsolute(file) ? file : path.join(root, file)
        fs.readFile(absolute, (error, data) => resolve(error ? new Response(null, { status: 404 }) : new Response(data, { status, headers: { 'content-type': mimeOf(absolute), ...((value['headers'] ?? {}) as Record<string, string>) } })))
        return
      }
      const data = value['data']
      resolve(new Response((data ?? null) as ConstructorParameters<typeof Response>[0], { status, headers }))
    }
    const headers: Record<string, string> = {}
    request.headers.forEach((value, key) => (headers[key] = value))
    const plain = { url: request.url, method: request.method, headers, referrer: request.referrer }
    entry.handler(plain, answer)
  })
}

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain', '.md': 'text/markdown',
}

export function mimeOf(file: string): string {
  return TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream'
}

export { NativeImage, nativeImage }
