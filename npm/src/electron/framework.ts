import { constants, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { PackageManager } from '../pm.ts'
import { Asar } from './asar.ts'
import { NativeAddons } from './addons.ts'
import { ElectronShim } from './shim.ts'
import { ElectronIcon, type IconImage } from './icon.ts'
import { MainFiles } from './main-files.ts'
import { ELECTRON_VERSION, PORT, PRELOAD_MODULE, REQUEST_KIND } from './runtime/protocol.ts'

export interface ElectronBuild {
  readonly dir: string
  readonly pkg: Readonly<Record<string, unknown>>
  readonly scratch: string
  readonly appId: string
  readonly loadAddons?: boolean
}

export interface ElectronTools {
  tool(name: string, args: readonly string[]): Promise<void>
  script(name: string): Promise<void>
  shell(command: string): Promise<void>
}

export interface ElectronOutput {
  readonly web: string
  readonly page: null
  readonly server: { readonly dir: string; readonly entry: string }
  readonly dotDirs: readonly string[]
  readonly resources?: string
  readonly backendFilesIn: 'web'
  readonly leftOut?: readonly string[]
  readonly app: {
    readonly preload: string
    readonly world: 'isolated'
    readonly requests: readonly string[]
    readonly port: number
    readonly lifetime: 'self'
    readonly multiple: true
    readonly opensItself: true
    readonly hostPaths: true
    /** shell.openExternal and shell.openPath hand links and files to their default apps */
    readonly openFiles: true
    readonly hidden: true
    readonly runtime: 'node'
    readonly label: string
    /** The app's own icon (bundle, executable or packager config), for the Dock and the app list; null when it has none. */
    readonly icon: IconImage | null
  }
}

const SKIPPED = new Set(['node_modules', '.git', '.hg', '.svn', '.acde', '.cache', '.turbo', '.idea', '.vscode', '.github', 'coverage'])
const ELECTRON_OWN = new Set(['default_app.asar', 'electron.asar'])
const PACKAGERS = /\b(electron-builder|electron-forge|electron-packager|@electron\/packager|forge (make|package|publish))\b/

export class ElectronApp {
  static detect(deps: ReadonlySet<string>, pkg: Readonly<Record<string, unknown>> = {}, dir?: string): boolean {
    if (deps.has('electron') || deps.has('electron-nightly')) return true
    return dir !== undefined && typeof pkg['main'] === 'string' && ElectronApp.packaged(dir)
  }

  static packaged(dir: string): boolean {
    if (readdirSync(dir).some((name) => name.endsWith('.asar') || name.endsWith('.asar.unpacked'))) return true
    const resources = dirname(dir)
    if (['electron.asar', 'default_app.asar'].some((name) => existsSync(join(resources, name)))) return true
    return existsSync(join(resources, '..', 'Frameworks', 'Electron Framework.framework'))
  }

  /** A packaged app's `resources/app`: not a project that depends on Electron, but what a packager made of one. */
  static prebuilt(dir: string, pkg: Readonly<Record<string, unknown>>): boolean {
    const deps = ElectronApp.#deps(pkg)
    return !deps.has('electron') && !deps.has('electron-nightly') && ElectronApp.packaged(dir)
  }

  static async build(b: ElectronBuild, tools: ElectronTools): Promise<ElectronOutput> {
    if (ElectronApp.prebuilt(b.dir, b.pkg)) return ElectronApp.#packagedBuild(b)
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
    const packaged = ElectronApp.#packagerOutput(b.dir, b.pkg)
    ElectronApp.#copyApp(b.dir, web, b.pkg, packaged)
    ElectronApp.#copyDependencies(b.dir, web, b.pkg)
    return { ...(await ElectronApp.#package(b, web, ElectronApp.#electronVersion(b.dir, b.pkg))), leftOut: [...packaged] }
  }

  static async #packagedBuild(b: ElectronBuild): Promise<ElectronOutput> {
    if (!ElectronApp.#hasMain(b)) throw new Error(`Electron: the packaged app has no main script at ${ElectronApp.#main(b.pkg)}`)
    const web = join(b.scratch, 'electron-web')
    mkdirSync(web, { recursive: true })
    cpSync(b.dir, web, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (from) => {
        const top = relative(b.dir, from).split(sep)[0]!
        return top === 'node_modules' || (!SKIPPED.has(top) && top !== '.DS_Store')
      },
    })
    for (const name of readdirSync(web)) {
      if (!name.endsWith('.asar') || !statSync(join(web, name)).isFile()) continue
      const archive = join(b.scratch, `${name}.archive`)
      renameSync(join(web, name), archive)
      const unpacked = join(web, `${name}.unpacked`)
      const { files } = Asar.extract(archive, join(web, name), unpacked)
      console.log(`acde: Electron: ${name} extracted (${files} files)`)
    }
    const resources = join(b.scratch, 'electron-resources')
    ElectronApp.#copyResources(b.dir, resources)
    const archived = ElectronApp.archived(b.dir)
    const electron = ElectronApp.#packagedElectron(b.dir) ?? ElectronApp.#electronVersion(b.dir, b.pkg)
    const built = await ElectronApp.#package(b, web, electron, archived ? 'archive' : 'folder')
    const label = typeof b.pkg['productName'] === 'string' ? null : ElectronApp.shownName(b.dir, b.pkg)
    return { ...built, resources, app: { ...built.app, label: label ?? built.app.label } }
  }

  /**
   * The name a packaged app shows in the Dock and the app list when its package.json has no productName (Obsidian's and
   * MarkText's name only "obsidian" and "marktext"): the bundle's CFBundleDisplayName or CFBundleName, or on Windows the
   * product executable's name. Electron's app.name stays the package's, since it names the app's data folder.
   */
  static shownName(dir: string, pkg: Readonly<Record<string, unknown>>): string | null {
    const plist = join(dirname(dir), '..', 'Info.plist')
    if (existsSync(plist)) {
      const text = readFileSync(plist, 'utf8')
      for (const key of ['CFBundleDisplayName', 'CFBundleName']) {
        const found = new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(text)?.[1]?.trim()
        if (found) return found
      }
    }
    const name = typeof pkg['name'] === 'string' ? pkg['name'].toLowerCase() : null
    if (!name) return null
    try {
      const exe = readdirSync(dirname(dirname(dir))).find((file) => file.toLowerCase() === `${name}.exe`)
      return exe ? exe.slice(0, -4) : null
    } catch {
      return null
    }
  }

  static archived(dir: string): boolean {
    return basename(dir) === 'app' && statSync(join(dirname(dir), 'app.asar'), { throwIfNoEntry: false })?.isFile() === true
  }

  static inBundle(dir: string): boolean {
    const resources = dirname(dir)
    if (basename(resources).toLowerCase() !== 'resources') return false
    if ([...ELECTRON_OWN].some((name) => existsSync(join(resources, name)))) return true
    if (existsSync(join(resources, '..', 'Frameworks', 'Electron Framework.framework'))) return true
    return existsSync(join(resources, '..', 'version')) && ['resources.pak', 'icudtl.dat'].some((name) => existsSync(join(resources, '..', name)))
  }

  static #copyResources(dir: string, into: string): void {
    const resources = dirname(dir)
    mkdirSync(into, { recursive: true })
    const bundle = ElectronApp.inBundle(dir)
    const archive = ElectronApp.archived(dir)
    for (const name of readdirSync(resources)) {
      if (name === basename(dir) || ELECTRON_OWN.has(name) || name === '.DS_Store') continue
      if (!bundle && !(archive && (name === 'app.asar' || name === 'app.asar.unpacked'))) continue
      cpSync(join(resources, name), join(into, name), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
    }
  }

  static #packagedElectron(dir: string): string | null {
    const plist = join(dirname(dir), '..', 'Frameworks', 'Electron Framework.framework', 'Resources', 'Info.plist')
    if (existsSync(plist)) {
      const found = /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(plist, 'utf8'))
      if (found) return found[1]!
    }
    const version = join(dirname(dir), '..', 'version')
    return existsSync(version) ? readFileSync(version, 'utf8').trim().replace(/^v/, '') : null
  }

  static async #package(b: ElectronBuild, web: string, electron: string, layout: 'source' | 'folder' | 'archive' = 'source'): Promise<ElectronOutput> {
    const backend = join(b.scratch, 'electron-backend')
    NativeAddons.report(web, b.loadAddons === true)
    const main = ElectronApp.#main(b.pkg)
    const productName = typeof b.pkg['productName'] === 'string' ? b.pkg['productName'] : String(b.pkg['name'] ?? b.appId)
    ElectronShim.place(web, backend, await ElectronShim.bundles(), {
      appId: b.appId,
      main,
      module: main.endsWith('.mjs') || (b.pkg['type'] === 'module' && !main.endsWith('.cjs')),
      name: String(b.pkg['name'] ?? b.appId),
      productName,
      version: String(b.pkg['version'] ?? '0.0.0'),
      electron,
      layout,
    })
    writeFileSync(join(backend, 'main-files.json'), `${JSON.stringify(MainFiles.digest(web, main), null, 2)}\n`)
    const mainTop = main.split('/')[0]!
    return {
      web,
      // server-rendered: the main process answers a window's first request (its hub's `START`) with the window's page
      page: null,
      server: { dir: backend, entry: 'server.js' },
      // Electron Forge builds the main script and the pages into .webpack or .vite
      dotDirs: mainTop.startsWith('.') && main.includes('/') ? [mainTop] : [],
      backendFilesIn: 'web',
      app: {
        preload: PRELOAD_MODULE.slice(1), world: 'isolated', requests: [REQUEST_KIND], port: PORT, lifetime: 'self', multiple: true,
        opensItself: true, hostPaths: true, openFiles: true, hidden: true, runtime: 'node', label: productName,
        icon: ElectronIcon.find(b.dir, b.pkg, layout !== 'source'),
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

  static #copyApp(dir: string, web: string, pkg: Readonly<Record<string, unknown>>, packaged: ReadonlySet<string>): void {
    const mainTop = ElectronApp.#main(pkg).split('/')[0]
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
        // a dot folder is tooling, unless the main script is in it (Electron Forge builds into .webpack or .vite)
        return !(top.startsWith('.') && top !== mainTop && lstatSync(from).isDirectory())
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
