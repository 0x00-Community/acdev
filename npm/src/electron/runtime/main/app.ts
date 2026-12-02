import type { EventEmitter as NodeEmitter } from 'node:events'
import type { ShimConfig } from './config.ts'
import { unsupported } from './report.ts'
import { PreventableEvent, type AppHost, type Windows } from './windows.ts'

const { EventEmitter } = process.getBuiltinModule('node:events')
const os = process.getBuiltinModule('node:os')
const path = process.getBuiltinModule('node:path')
const fs = process.getBuiltinModule('node:fs')

export class App extends (EventEmitter as unknown as new () => NodeEmitter) implements AppHost {
  readonly #config: ShimConfig
  #windows: Windows | null = null
  #ready = false
  #readyWaiters: (() => void)[] = []
  #name: string
  #quitting = false
  #paths = new Map<string, string>()
  readonly commandLine = {
    appendSwitch: () => {},
    appendArgument: () => {},
    hasSwitch: () => false,
    getSwitchValue: () => '',
    removeSwitch: () => {},
  }
  readonly dock = {
    bounce: () => 0, cancelBounce() {}, downloadFinished() {}, setBadge() {}, getBadge: () => '', hide() {}, show: () => Promise.resolve(),
    isVisible: () => true, setMenu() {}, getMenu: () => null, setIcon() {},
  }
  userAgentFallback = ''
  allowRendererProcessReuse = true
  accessibilitySupportEnabled = false
  applicationMenu: unknown = null
  badgeCount = 0
  runningUnderARM64Translation = false

  constructor(config: ShimConfig) {
    super()
    this.#config = config
    this.#name = config.productName || config.name
  }

  attach(windows: Windows): void {
    this.#windows = windows
  }

  get ready(): boolean {
    return this.#ready
  }

  get name(): string {
    return this.#name
  }

  set name(name: string) {
    this.#name = name
  }

  get isPackaged(): boolean {
    return true
  }

  start(): void {
    setImmediate(() => {
      this.emit('will-finish-launching')
      this.#ready = true
      this.emit('ready', new PreventableEvent(), {})
      for (const waiter of this.#readyWaiters.splice(0)) waiter()
    })
  }

  emitApp(name: string, ...args: unknown[]): boolean {
    if (name === 'theme') return false
    if (name === 'menu-item') return false
    return this.emit(name, ...args)
  }

  allClosed(): void {
    if (this.#quitting) return
    if (this.listenerCount('window-all-closed') > 0) this.emit('window-all-closed')
    else this.quit()
  }

  whenReady(): Promise<void> {
    if (this.#ready) return Promise.resolve()
    return new Promise((resolve) => this.#readyWaiters.push(resolve))
  }

  isReady(): boolean {
    return this.#ready
  }

  quit(): void {
    if (this.#quitting) return
    const before = new PreventableEvent()
    this.emit('before-quit', before)
    if (before.defaultPrevented) return
    this.#quitting = true
    const will = new PreventableEvent()
    this.emit('will-quit', will)
    if (will.defaultPrevented) {
      this.#quitting = false
      return
    }
    this.emit('quit', new PreventableEvent(), 0)
    this.#windows?.closeAll()
  }

  exit(_code = 0): void {
    this.#quitting = true
    this.#windows?.closeAll()
  }

  relaunch(): void {
    unsupported('app.relaunch')
  }

  focus(): void {
    this.#windows?.focused?.focus() ?? this.#windows?.all()[0]?.focus()
  }

  hide(): void {
    unsupported('app.hide')
  }

  show(): void {
    this.focus()
  }

  isHidden(): boolean {
    return false
  }

  getAppPath(): string {
    return this.#config.appPath
  }

  getPath(name: string): string {
    const set = this.#paths.get(name)
    if (set) return set
    const home = os.homedir()
    const data = process.env['ACDE_APP_DATA'] ?? path.join(home, '.config', this.#config.name)
    const known: Record<string, string> = {
      home,
      appData: path.dirname(data),
      userData: data,
      sessionData: data,
      temp: os.tmpdir(),
      exe: process.execPath,
      module: process.execPath,
      desktop: path.join(home, 'Desktop'),
      documents: path.join(home, 'Documents'),
      downloads: path.join(home, 'Downloads'),
      music: path.join(home, 'Music'),
      pictures: path.join(home, 'Pictures'),
      videos: path.join(home, 'Videos'),
      recent: path.join(data, 'Recent'),
      logs: path.join(data, 'logs'),
      crashDumps: path.join(data, 'Crashpad'),
      cache: path.join(data, 'Cache'),
    }
    const found = known[name]
    if (!found) throw new Error(`Failed to get '${name}' path`)
    if (name === 'userData' || name === 'logs' || name === 'sessionData') fs.mkdirSync(found, { recursive: true })
    return found
  }

  setPath(name: string, value: string): void {
    this.#paths.set(name, value)
  }

  setAppLogsPath(value?: string): void {
    if (value) this.#paths.set('logs', value)
  }

  getVersion(): string {
    return this.#config.version
  }

  getName(): string {
    return this.#name
  }

  setName(name: string): void {
    this.#name = name
  }

  getLocale(): string {
    return (process.env['LANG'] ?? 'en-US').split('.')[0]!.replace('_', '-') || 'en-US'
  }

  getSystemLocale(): string {
    return this.getLocale()
  }

  getPreferredSystemLanguages(): string[] {
    return [this.getLocale()]
  }

  getLocaleCountryCode(): string {
    return this.getLocale().split('-')[1] ?? 'US'
  }

  requestSingleInstanceLock(): boolean {
    return true
  }

  hasSingleInstanceLock(): boolean {
    return true
  }

  releaseSingleInstanceLock(): void {}

  setAppUserModelId(): void {}

  setAsDefaultProtocolClient(): boolean {
    unsupported('app.setAsDefaultProtocolClient')
    return false
  }

  removeAsDefaultProtocolClient(): boolean {
    return false
  }

  isDefaultProtocolClient(): boolean {
    return false
  }

  getApplicationNameForProtocol(): string {
    return ''
  }

  setUserTasks(): boolean {
    return false
  }

  setJumpList(): string {
    return 'ok'
  }

  getJumpListSettings(): object {
    return { minItems: 0, removedItems: [] }
  }

  addRecentDocument(): void {}

  clearRecentDocuments(): void {}

  setLoginItemSettings(): void {
    unsupported('app.setLoginItemSettings')
  }

  getLoginItemSettings(): object {
    return { openAtLogin: false, openAsHidden: false, wasOpenedAtLogin: false, wasOpenedAsHidden: false, restoreState: false, status: 'not-registered' }
  }

  setAboutPanelOptions(): void {}

  showAboutPanel(): void {
    const windows = this.#windows
    const doc = windows?.anyDoc()
    if (windows && doc)
      void windows.hub.call(doc, 'messageBox', [{ type: 'info', message: this.#name, detail: `Version ${this.#config.version}`, buttons: ['OK'] }])
  }

  disableHardwareAcceleration(): void {}

  disableDomainBlockingFor3DAPIs(): void {}

  isAccessibilitySupportEnabled(): boolean {
    return false
  }

  setAccessibilitySupportEnabled(): void {}

  getGPUFeatureStatus(): object {
    return {}
  }

  getGPUInfo(): Promise<object> {
    return Promise.resolve({})
  }

  getAppMetrics(): object[] {
    return [{ pid: process.pid, type: 'Browser', cpu: { percentCPUUsage: 0, idleWakeupsPerSecond: 0 }, memory: { workingSetSize: 0, peakWorkingSetSize: 0 }, creationTime: Date.now() }]
  }

  setBadgeCount(count?: number): boolean {
    this.badgeCount = count ?? 0
    return true
  }

  getBadgeCount(): number {
    return this.badgeCount
  }

  isInApplicationsFolder(): boolean {
    return true
  }

  moveToApplicationsFolder(): boolean {
    return false
  }

  isEmojiPanelSupported(): boolean {
    return false
  }

  showEmojiPanel(): void {}

  setSecureKeyboardEntryEnabled(): void {}

  isSecureKeyboardEntryEnabled(): boolean {
    return false
  }

  setActivationPolicy(): void {}

  setProxy(): Promise<void> {
    return Promise.resolve()
  }

  resolveProxy(): Promise<string> {
    return Promise.resolve('DIRECT')
  }

  getFileIcon(): Promise<unknown> {
    unsupported('app.getFileIcon')
    return Promise.reject(new Error('app.getFileIcon is not supported on acde'))
  }

  importCertificate(): void {
    unsupported('app.importCertificate')
  }

  configureHostResolver(): void {}

  enableSandbox(): void {}

  startAccessingSecurityScopedResource(): () => void {
    return () => {}
  }
}
