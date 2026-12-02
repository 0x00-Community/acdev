import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { PackageManager } from '../pm.ts'
import { ElectronShim } from './shim.ts'
import { MainFiles } from './main-files.ts'
import { BOOT_PAGE, ELECTRON_VERSION, PORT, PRELOAD_MODULE, REQUEST_KIND } from './runtime/protocol.ts'

export interface ElectronBuild {
  readonly dir: string
  readonly pkg: Readonly<Record<string, unknown>>
  readonly scratch: string
  readonly appId: string
}

export interface ElectronTools {
  tool(name: string, args: readonly string[]): Promise<void>
  script(name: string): Promise<void>
  shell(command: string): Promise<void>
}

export interface ElectronOutput {
  readonly web: string
  readonly page: string
  readonly server: { readonly dir: string; readonly entry: string }
  readonly app: {
    readonly preload: string
    readonly world: 'isolated'
    readonly requests: readonly string[]
    readonly port: number
    readonly lifetime: 'app'
    readonly multiple: true
    readonly opensItself: true
    readonly hostPaths: true
    readonly hidden: true
    readonly label: string
  }
}

const SKIPPED = new Set(['node_modules', '.git', '.hg', '.svn', '.acde', '.cache', '.turbo', '.idea', '.vscode', '.github', 'coverage'])
const PACKAGERS = /\b(electron-builder|electron-forge|electron-packager|@electron\/packager|forge (make|package|publish))\b/

export class ElectronApp {
  static detect(deps: ReadonlySet<string>): boolean {
    return deps.has('electron') || deps.has('electron-nightly')
  }

  static async build(b: ElectronBuild, tools: ElectronTools): Promise<ElectronOutput> {
    const deps = ElectronApp.#deps(b.pkg)
    const build = (b.pkg['scripts'] as Record<string, unknown> | undefined)?.['build']
    const bytecode = ElectronApp.#bytecode(b.dir)
    if (bytecode) {
      throw new Error(
        `Electron: ${bytecode} compiles the main process to V8 bytecode (bytecodePlugin), which only Electron's own V8 runs; ` +
          'acde runs the JavaScript, so build without bytecodePlugin',
      )
    }
    if (deps.has('electron-vite')) await tools.tool('electron-vite', ['build'])
    else if (typeof build === 'string') {
      const steps = ElectronApp.beforePackaging(build)
      if (steps.length === build.split('&&').length) await tools.script('build')
      else if (steps.length > 0) await tools.shell(steps.join(' && '))
    }
    if (!ElectronApp.#hasMain(b) && typeof build !== 'string')
      throw new Error(`Electron: the main script ${ElectronApp.#main(b.pkg)} is missing and there is no build script to make it`)
    if (!ElectronApp.#hasMain(b)) throw new Error(`Electron: the build left no main script at ${ElectronApp.#main(b.pkg)}`)
    const web = join(b.scratch, 'electron-web')
    const backend = join(b.scratch, 'electron-backend')
    ElectronApp.#copyApp(b.dir, web, b.pkg)
    ElectronApp.#copyDependencies(b.dir, web, b.pkg)
    const main = ElectronApp.#main(b.pkg)
    const productName = typeof b.pkg['productName'] === 'string' ? b.pkg['productName'] : String(b.pkg['name'] ?? b.appId)
    ElectronShim.place(web, backend, await ElectronShim.bundles(), {
      appId: b.appId,
      main,
      module: main.endsWith('.mjs') || (b.pkg['type'] === 'module' && !main.endsWith('.cjs')),
      name: String(b.pkg['name'] ?? b.appId),
      productName,
      version: String(b.pkg['version'] ?? '0.0.0'),
      electron: ElectronApp.#electronVersion(b.dir, b.pkg),
    })
    writeFileSync(join(backend, 'main-files.json'), `${JSON.stringify(MainFiles.digest(web, main), null, 2)}\n`)
    return {
      web,
      page: BOOT_PAGE.slice(1),
      server: { dir: backend, entry: 'server.js' },
      app: {
        preload: PRELOAD_MODULE.slice(1), world: 'isolated', requests: [REQUEST_KIND], port: PORT, lifetime: 'app', multiple: true,
        opensItself: true, hostPaths: true, hidden: true, label: productName,
      },
    }
  }

  static #bytecode(dir: string): string | null {
    for (const name of readdirSync(dir)) {
      if (!/^electron\.vite\.config\.[cm]?[jt]s$/.test(name)) continue
      const text = readFileSync(join(dir, name), 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '')
      if (/\bbytecodePlugin\s*\(/.test(text)) return name
    }
    return null
  }

  static beforePackaging(script: string): string[] {
    const steps = script.split('&&').map((step) => step.trim()).filter(Boolean)
    const packager = steps.findIndex((step) => PACKAGERS.test(step))
    return packager < 0 ? steps : steps.slice(0, packager)
  }

  static #main(pkg: Readonly<Record<string, unknown>>): string {
    const main = typeof pkg['main'] === 'string' && pkg['main'] ? pkg['main'] : 'index.js'
    return main.replace(/^\.\//, '')
  }

  static #hasMain(b: ElectronBuild): boolean {
    const main = join(b.dir, ElectronApp.#main(b.pkg))
    for (const file of [main, `${main}.js`, join(main, 'index.js')]) if (existsSync(file) && statSync(file).isFile()) return true
    return false
  }

  static #deps(pkg: Readonly<Record<string, unknown>>): Set<string> {
    const names = new Set<string>()
    for (const key of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const group = pkg[key]
      if (group && typeof group === 'object') for (const name of Object.keys(group)) names.add(name)
    }
    return names
  }

  static #electronVersion(dir: string, pkg: Readonly<Record<string, unknown>>): string {
    const manifest = PackageManager.manifest(dir, 'electron')
    if (manifest) {
      const version = (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }).version
      if (typeof version === 'string') return version
    }
    for (const key of ['devDependencies', 'dependencies']) {
      const spec = (pkg[key] as Record<string, unknown> | undefined)?.['electron']
      const found = typeof spec === 'string' ? /\d+\.\d+\.\d+/.exec(spec) : null
      if (found) return found[0]
    }
    return ELECTRON_VERSION
  }

  static #packagerOutput(dir: string, pkg: Readonly<Record<string, unknown>>): Set<string> {
    const out = new Set<string>()
    const builder = (pkg['build'] as { directories?: { output?: unknown } } | undefined)?.directories?.output
    for (const name of [typeof builder === 'string' ? builder : 'dist', 'release', 'out/make']) {
      const path = join(dir, name)
      if (!existsSync(path)) continue
      const entries = readdirSync(path)
      const packaged = entries.some((entry) => entry === 'builder-effective-config.yaml' || /^(mac|win|linux)(-[a-z0-9]+)?(-unpacked)?$/.test(entry) || /\.(dmg|exe|AppImage|deb|rpm|snap|zip|blockmap)$/.test(entry))
      if (packaged || name === 'out/make') out.add(name.split('/').join(sep))
    }
    return out
  }

  static #copyApp(dir: string, web: string, pkg: Readonly<Record<string, unknown>>): void {
    const packaged = ElectronApp.#packagerOutput(dir, pkg)
    mkdirSync(web, { recursive: true })
    cpSync(dir, web, {
      recursive: true,
      dereference: false,
      verbatimSymlinks: true,
      filter: (from) => {
        const inside = relative(dir, from)
        if (!inside) return true
        const top = inside.split(sep)[0]!
        if (SKIPPED.has(top)) return false
        if (packaged.has(inside)) return false
        return !(top.startsWith('.') && lstatSync(from).isDirectory())
      },
    })
  }

  static #copyDependencies(dir: string, web: string, pkg: Readonly<Record<string, unknown>>): void {
    const placed = new Map<string, string>()
    const queue: { name: string; from: string; into: string }[] = []
    const push = (manifest: Readonly<Record<string, unknown>>, from: string, into: string) => {
      for (const key of ['dependencies', 'optionalDependencies']) {
        const group = manifest[key]
        if (group && typeof group === 'object') for (const name of Object.keys(group)) queue.push({ name, from, into })
      }
    }
    push(pkg, dir, web)
    while (queue.length > 0) {
      const { name, from, into } = queue.shift()!
      if (name === 'electron' || name === 'electron-nightly') continue
      const source = ElectronApp.#resolve(name, from)
      if (!source) continue
      const real = realpathSync(source)
      const top = join(web, 'node_modules', name)
      const already = placed.get(top)
      if (already === real) continue
      const target = already === undefined ? top : join(into, 'node_modules', name)
      if (placed.get(target) === real) continue
      placed.set(target, real)
      cpSync(real, target, {
        recursive: true,
        dereference: true,
        filter: (path) => relative(real, path).split(sep)[0] !== 'node_modules',
      })
      const manifest = JSON.parse(readFileSync(join(real, 'package.json'), 'utf8')) as Record<string, unknown>
      push(manifest, real, target)
    }
  }

  static #resolve(name: string, from: string): string | null {
    let dir = from
    for (;;) {
      const candidate = join(dir, 'node_modules', name)
      if (existsSync(join(candidate, 'package.json'))) return candidate
      const parent = dirname(dir)
      if (parent === dir) return null
      dir = parent
    }
  }
}
