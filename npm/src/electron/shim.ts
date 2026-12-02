import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASE, BOOT_PAGE, CHROME_VERSION, GLOBAL, PRELOAD_MODULE } from './runtime/protocol.ts'

export interface ShimBundles {
  readonly main: string
  readonly renderer: string
  readonly utility: string
}

export interface ShimPlacement {
  readonly appId: string
  readonly main: string
  readonly module: boolean
  readonly name: string
  readonly productName: string
  readonly version: string
  readonly electron: string
  readonly layout?: 'source' | 'folder' | 'archive'
}

const EXPORTS = [
  'app', 'autoUpdater', 'BaseWindow', 'BrowserView', 'BrowserWindow', 'clipboard', 'contentTracing', 'crashReporter',
  'desktopCapturer', 'dialog', 'globalShortcut', 'inAppPurchase', 'ImageView', 'ipcMain', 'Menu', 'MenuItem', 'MessageChannelMain',
  'nativeImage', 'nativeTheme', 'net', 'netLog', 'Notification', 'parentPort', 'powerMonitor', 'powerSaveBlocker', 'protocol',
  'pushNotifications', 'safeStorage', 'screen', 'session', 'ShareMenu', 'shell', 'systemPreferences', 'TouchBar', 'Tray',
  'utilityProcess', 'View', 'webContents', 'WebContents', 'WebContentsView', 'webFrameMain', 'contextBridge', 'ipcRenderer',
  'webFrame', 'webUtils',
] as const

export class ElectronShim {
  static readonly EXPORTS = EXPORTS

  static async bundles(): Promise<ShimBundles> {
    if (!import.meta.url.endsWith('.ts')) return (await import('./shim-bundle.ts')).SHIM
    return ElectronShim.build()
  }

  static async build(): Promise<ShimBundles> {
    const here = dirname(fileURLToPath(import.meta.url))
    const npm: Record<string, string> = {
      util: 'util/util.js', events: 'events/events.js', buffer: 'buffer/index.js', assert: 'assert/build/assert.js',
      stream: 'stream-browserify/index.js', string_decoder: 'string_decoder/lib/string_decoder.js',
    }
    const browserNode: import('bun').BunPlugin = {
      name: 'acde-electron-node-polyfills',
      setup(build) {
        build.onResolve({ filter: /^(node:)?(util|events|buffer|assert|stream|string_decoder)\/?$/ }, (args) => {
          const name = args.path.replace(/^node:/, '').replace(/\/$/, '')
          return { path: Bun.resolveSync(npm[name]!, here) }
        })
      },
    }
    const one = async (entry: string, target: 'node' | 'browser', external: string[]) => {
      const built = await Bun.build({
        entrypoints: [join(here, 'runtime', entry)], target, format: 'esm', external, minify: { syntax: true, whitespace: true },
        plugins: target === 'browser' ? [browserNode] : [],
        define: target === 'browser' ? { process: 'globalThis.__acdeElectronProcess' } : {},
      })
      const [output] = built.outputs
      if (!built.success || !output) throw new Error(`bundling the Electron ${entry} failed: ${built.logs.join('\n')}`)
      return output.text()
    }
    return {
      main: await one('main/index.ts', 'node', []),
      renderer: await one('renderer/index.ts', 'browser', ['acde:*']),
      utility: await one('utility/child.ts', 'node', []),
    }
  }

  static place(web: string, backend: string, bundles: ShimBundles, placement: ShimPlacement): void {
    const write = (file: string, text: string) => {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, text)
    }
    write(join(web, BOOT_PAGE), ElectronShim.#boot(placement.productName))
    write(join(web, PRELOAD_MODULE), bundles.renderer)
    const pkg = join(web, 'node_modules', 'electron')
    const exportsMap = { types: './index.d.ts', import: './index.mjs', require: './index.js', default: './index.js' }
    write(join(pkg, 'package.json'), `${JSON.stringify({
      name: 'electron', version: placement.electron, main: 'index.js',
      exports: { '.': exportsMap, './main': exportsMap, './common': exportsMap, './renderer': exportsMap, './package.json': './package.json' },
    }, null, 2)}\n`)
    write(join(pkg, 'index.js'), `module.exports = globalThis[Symbol.for(${JSON.stringify(GLOBAL)})]\n`)
    write(join(pkg, 'index.mjs'), [
      `const electron = globalThis[Symbol.for(${JSON.stringify(GLOBAL)})]`,
      'export default electron',
      ...EXPORTS.map((name) => `export const ${name} = electron.${name}`),
      '',
    ].join('\n'))
    write(join(pkg, 'index.d.ts'), 'declare const electron: any\nexport = electron\n')
    write(join(backend, 'package.json'), '{ "type": "module" }\n')
    write(join(backend, 'electron-main.js'), bundles.main)
    write(join(backend, 'electron-utility.js'), bundles.utility)
    const config = {
      appId: placement.appId,
      main: placement.main,
      module: placement.module,
      name: placement.name,
      productName: placement.productName,
      version: placement.version,
      electron: placement.electron,
      chrome: CHROME_VERSION,
    }
    const layout = placement.layout ?? 'source'
    const webDir = "fileURLToPath(new URL('../web/', import.meta.url))"
    const resources = "fileURLToPath(new URL('../resources', import.meta.url))"
    const appPath = layout === 'archive' ? "fileURLToPath(new URL('../resources/app.asar', import.meta.url))" : webDir
    write(join(backend, 'server.js'), [
      "import { fileURLToPath } from 'node:url'",
      "import { start } from './electron-main.js'",
      `await start({ ...${JSON.stringify(config)}, appPath: ${appPath}, resourcesPath: ${layout === 'source' ? webDir : resources}, utility: fileURLToPath(new URL('./electron-utility.js', import.meta.url)) })`,
      '',
    ].join('\n'))
  }

  static #boot(title: string): string {
    const escaped = title.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
    return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escaped}</title>
<style>html,body{margin:0;height:100%;background:Canvas;color:CanvasText;font:13px system-ui,sans-serif}
body{display:flex;align-items:center;justify-content:center}p{opacity:.5}</style>
</head><body data-acde-electron-boot="${BASE}"><p>${escaped}</p></body></html>
`
  }
}
