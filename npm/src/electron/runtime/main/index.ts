import { inspect } from 'node:util'
import { App } from './app.ts'
import type { ShimConfig } from './config.ts'
import { DELIVER, INVOKE, IpcMain } from './ipc-main.ts'
import { Menu, MenuItem, type RoleActions } from './menu.ts'
import { inert, note, unsupported } from './report.ts'
import {
  NativeTheme, PowerMonitor, Screen, Tray, autoUpdaterModule, clipboardModule, contentsViewClasses, crashReporterModule,
  desktopCapturerModule, dialogModule, globalShortcutModule, nativeImage, netModule, notificationClass,
  powerSaveBlockerModule, protocolModule, protocolResponse, safeStorageModule, sessionModule, shareMenuClass, shellModule,
  systemPreferencesModule, touchBarClass,
} from './system.ts'
import { channelClass } from './ports.ts'
import { utilityProcessModule } from './utility.ts'
import { RunAsNode } from './run-as-node.ts'
import { BrowserWindow, PreventableEvent, WebContents, Windows, type BrowserWindow as Window } from './windows.ts'
import { GLOBAL, PORT } from '../protocol.ts'
import { ElectronBindings } from '../bindings.ts'
import { originalFs } from '../original-fs.ts'
import { asarSupport } from '../asar/modules.ts'
import { RuntimeLink } from './runtime-link.ts'

export { originalFs }

export const LISTENING = Symbol('listening')

const NODE_BINDING = (process as unknown as { _linkedBinding?: (name: string) => unknown })._linkedBinding?.bind(process)
const { createRequire } = process.getBuiltinModule('node:module')
const { pathToFileURL } = process.getBuiltinModule('node:url')
const path = process.getBuiltinModule('node:path')

function roles(app: App, windows: Windows): RoleActions {
  return {
    run(role: string, window: Window | null): boolean {
      const target = window ?? windows.focused
      const edit = ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteandmatchstyle', 'delete', 'selectall']
      if (edit.includes(role)) {
        void target?.call('edit', role === 'selectall' ? 'selectAll' : role === 'pasteandmatchstyle' ? 'paste' : role).catch(() => undefined)
        return true
      }
      switch (role) {
        case 'reload':
        case 'forcereload':
          target?.webContents.reload()
          return true
        case 'toggledevtools':
          target?.webContents.toggleDevTools()
          return true
        case 'resetzoom':
          target?.webContents.setZoomFactor(1)
          return true
        case 'zoomin':
          target?.webContents.setZoomFactor((target.webContents.getZoomFactor() || 1) * 1.1)
          return true
        case 'zoomout':
          target?.webContents.setZoomFactor((target.webContents.getZoomFactor() || 1) / 1.1)
          return true
        case 'togglefullscreen':
          target?.setFullScreen(!target.isFullScreen())
          return true
        case 'minimize':
          target?.minimize()
          return true
        case 'zoom':
          if (target?.isMaximized()) target.unmaximize()
          else target?.maximize()
          return true
        case 'close':
          target?.close()
          return true
        case 'quit':
          app.quit()
          return true
        case 'about':
          app.showAboutPanel()
          return true
        case 'front':
          target?.focus()
          return true
        default:
          unsupported(`menu role ${role}`)
          return false
      }
    },
  }
}

function setProcess(config: ShimConfig): void {
  const versions = process.versions as Record<string, string>
  for (const [key, value] of Object.entries({ electron: config.electron, chrome: config.chrome })) {
    try {
      Object.defineProperty(versions, key, { value, enumerable: true, configurable: true, writable: false })
    } catch {
      versions[key] = value
    }
  }
  const extra = process as unknown as Record<string, unknown>
  extra['type'] = 'browser'
  extra['resourcesPath'] = config.resourcesPath
  new ElectronBindings().install(extra, NODE_BINDING)
  extra['contextIsolated'] = false
  extra['sandboxed'] = false
  extra['mas'] = false
  extra['windowsStore'] = false
  extra['getCreationTime'] = () => Date.now()
  extra['getHeapStatistics'] = () => ({})
  extra['getProcessMemoryInfo'] = async () => ({ private: 0, shared: 0, residentSet: 0 })
  extra['getSystemMemoryInfo'] = () => ({ total: 0, free: 0 })
  extra['getSystemVersion'] = () => process.getBuiltinModule('node:os').release()
  extra['crash'] = () => process.abort()
  extra['hang'] = () => {
    for (;;);
  }
  extra['setFdLimit'] = () => {}
  extra['getBlinkMemoryInfo'] = () => ({ allocated: 0, total: 0 })
}

export function electronModule(config: ShimConfig, link: RuntimeLink | null = RuntimeLink.open()): Record<string, unknown> {
  setProcess(config)
  const app = new App(config)
  const ipcMain = new IpcMain()
  const theme = new NativeTheme(false)
  let windowsRef: Windows | null = null
  let protocol: object | null = null
  const session = sessionModule(() => windowsRef, () => protocol ?? {})
  let shortcuts: { fire(accelerator: string): boolean } = { fire: () => false }
  const windows = new Windows({
    config,
    ipc: { deliver: (channel, event, args) => ipcMain[DELIVER](channel, event, args), invoke: (channel, event, args) => ipcMain[INVOKE](channel, event, args) },
    menus: { applicationMenu: () => Menu.getApplicationMenu() },
    app: {
      get ready() {
        return app.ready
      },
      emitApp: (name, ...args) => {
        if (name === 'theme') {
          theme.system(args[0] === true)
          return true
        }
        if (name === 'global-shortcut') return shortcuts.fire(String(args[0]))
        return app.emitApp(name, ...args)
      },
      allClosed: () => app.allClosed(),
    },
    session: session.defaultSession,
    nativeImage,
    serveProtocol: protocolResponse,
    link,
  })
  windowsRef = windows
  protocol = protocolModule(windows)
  app.attach(windows)
  Menu.attach(windows, roles(app, windows))
  const globalShortcut = globalShortcutModule(windows) as { fire(accelerator: string): boolean }
  shortcuts = globalShortcut
  const screen = new Screen(windows)
  const views = contentsViewClasses()
  const electron: Record<string, unknown> = {
    app,
    autoUpdater: autoUpdaterModule(),
    BaseWindow: BrowserWindow,
    BrowserView: views['BrowserView'],
    BrowserWindow,
    clipboard: clipboardModule(windows),
    contentTracing: inert('contentTracing', { getCategories: async () => [], startRecording: async () => {}, stopRecording: async () => '' }),
    crashReporter: crashReporterModule(),
    desktopCapturer: desktopCapturerModule(),
    dialog: dialogModule(windows),
    globalShortcut,
    inAppPurchase: inert('inAppPurchase', { canMakePayments: () => false }),
    ImageView: views['ImageView'],
    ipcMain,
    Menu,
    MenuItem,
    MessageChannelMain: channelClass(() => windows.ports),
    nativeImage,
    nativeTheme: theme,
    net: netModule(() => windows),
    netLog: { startLogging: async () => {}, stopLogging: async () => '', currentlyLogging: false },
    Notification: notificationClass(windows),
    parentPort: undefined,
    powerMonitor: new PowerMonitor(),
    powerSaveBlocker: powerSaveBlockerModule(),
    protocol,
    pushNotifications: inert('pushNotifications'),
    safeStorage: safeStorageModule(),
    screen,
    session,
    ShareMenu: shareMenuClass(),
    shell: shellModule(windows),
    systemPreferences: systemPreferencesModule(theme),
    TouchBar: touchBarClass(),
    Tray,
    utilityProcess: utilityProcessModule(() => windows.ports, config, (details) => app.emit('child-process-gone', new PreventableEvent(), details)),
    View: views['View'],
    webContents: {
      getAllWebContents: () => windows.all().map((window) => window.webContents),
      getFocusedWebContents: () => windows.focused?.webContents ?? null,
      fromId: (id: number) => windows.byId(id)?.webContents ?? null,
      fromFrame: () => null,
      fromDevToolsTargetId: () => null,
    },
    WebContents,
    WebContentsView: views['WebContentsView'],
    webFrameMain: { fromId: () => null, fromFrameToken: () => null },
    contextBridge: undefined,
    ipcRenderer: undefined,
    webFrame: undefined,
    webUtils: { getPathForFile: () => '' },
  }
  const listening = windows.hub.listen(Number(process.env['PORT'] ?? PORT))
  app.start()
  Object.defineProperty(electron, LISTENING, { value: listening })
  return electron
}

/** A packaged Electron app's main process sees `[app executable, ...its arguments]`: no script path, which apps would
 * otherwise take for a file to open (VS Code opens it in an editor). */
export function packagedArgv(argv: readonly string[]): string[] {
  return [argv[0] ?? process.execPath, ...argv.slice(2)]
}

export async function start(config: ShimConfig): Promise<void> {
  const support = asarSupport()
  process.argv = packagedArgv(process.argv)
  const electron = electronModule(config)
  ;(globalThis as Record<symbol, unknown>)[Symbol.for(GLOBAL)] = electron
  // what Node prints for them: an Error's stack, anything else inspected (a refusal is a plain object, not "[object Object]")
  const shown = (value: unknown) => (value instanceof Error && value.stack ? value.stack : inspect(value))
  if (config.node) new RunAsNode([config.listen, config.node].filter((f): f is string => !!f && process.getBuiltinModule('node:fs').existsSync(f)), { electron: config.electron, chrome: config.chrome }).install()
  process.on('uncaughtException', (error) => note(`uncaught exception in the main process: ${shown(error)}`))
  process.on('unhandledRejection', (reason) => note(`unhandled rejection in the main process: ${shown(reason)}`))
  const main = path.resolve(config.appPath, config.main)
  if (!support.modules && support.asar.split(main))
    throw new Error(`[electron] the app is in ${config.appPath}, an asar archive; loading modules from an archive needs Node.js 22.15 or later (module.registerHooks)`)
  if (config.module) await import(pathToFileURL(main).href)
  else createRequire(main)(main)
}
