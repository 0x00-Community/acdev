import {
  cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { AppManifest as AppEntry, WindowAppConfig } from '@acde/api'
import {
  API_LEVEL, Manifest, platformSupport, RUNNING_MODES,
  type AppManifest, type Capabilities, type Findings, type PackageManifest, type RunningMode,
} from './manifest/index.ts'
import { Project, type BuildOptions } from './app.ts'
import { Iframes } from './build/iframes.ts'
import { Imports, type ImportFindings, type ImportOwner } from './build/imports.ts'
import { Output } from './output.ts'
import { Jsonc } from './session/runtime.ts'
import { Sdk } from './sdk.ts'
import { PackageManager } from './pm.ts'

export interface PlatformReport {
  readonly modes: readonly RunningMode[]
  readonly errors: readonly string[]
  readonly notes: readonly string[]
}

interface Declared {
  readonly id: string
  readonly capabilities: Capabilities
  readonly optional: readonly string[]
}

interface ConfigApp {
  readonly raw: AppEntry
  readonly system: boolean
  readonly entries: readonly string[]
}

export interface Checked extends Findings {
  readonly notes: readonly string[]
}

export interface Built {
  readonly dir: string
  readonly id: string
  readonly desktops: readonly string[]
  readonly apps: readonly string[]
  readonly level: number | null
}

export class AppPackage {
  static readonly PLATFORMS: Readonly<Record<string, string>> = { windows: 'win32', macos: 'darwin', linux: 'linux' }

  static platformKey(name: string): string {
    if (!Object.hasOwn(AppPackage.PLATFORMS, name))
      throw Output.option('check', 'platform', name, Object.keys(AppPackage.PLATFORMS).join(', '))
    return AppPackage.PLATFORMS[name]!
  }

  static here(os: string = process.platform): string | null {
    return Object.entries(AppPackage.PLATFORMS).find(([, key]) => key === os)?.[0] ?? null
  }

  readonly dir: string
  readonly name: string
  readonly manifest: PackageManifest | null
  readonly project: Project | null

  constructor(dir: string) {
    this.dir = realpathSync(resolve(dir))
    const file = join(this.dir, 'package.json')
    const json = existsSync(file)
      ? (Jsonc.parse(readFileSync(file, 'utf8'), 'package.json') as { name?: unknown; acde?: { apps?: unknown } })
      : {}
    const configured = Project.CONFIGS.some((name) => existsSync(join(this.dir, name)))
    this.manifest = !configured && Array.isArray(json.acde?.apps) ? (json.acde as PackageManifest) : null
    this.project = this.manifest ? null : new Project(this.dir)
    this.name = this.project?.name ?? (typeof json.name === 'string' ? json.name : basename(this.dir))
  }

  static packagesDir(): string {
    const set = process.env['XDG_DATA_HOME']
    return join(set && isAbsolute(set) ? set : join(homedir(), '.local', 'share'), 'acde', 'packages')
  }

  static asset(dir: string, manifest: PackageManifest, url: string): string | null {
    const [found] = Object.entries(manifest.assets ?? {})
      .filter(([prefix]) => url.startsWith(prefix))
      .sort(([a], [b]) => b.length - a.length)
    if (!found) return null
    const [prefix, dirs] = found
    const files = dirs.map((d) => join(dir, d, url.slice(prefix.length)))
    return files.find((file) => AppPackage.#isFile(file)) ?? null
  }

  static check(dir: string, manifest: PackageManifest): Findings {
    const resolveUrl = (url: string) => AppPackage.asset(dir, manifest, url) !== null
    const isFile = (path: string) => AppPackage.#isFile(join(dir, path))
    const findings = Manifest.check(manifest, (d) => AppPackage.#isDir(join(dir, d)), resolveUrl, isFile)
    for (const service of manifest.services ?? []) {
      if (!AppPackage.#isFile(join(dir, service.module)))
        findings.errors.push(`service ${JSON.stringify(service.name)}: no module ${service.module}`)
    }
    findings.warnings.push(...AppPackage.iframeWarnings(dir, manifest))
    return findings
  }

  // The pages a package serves are the .html files under each asset prefix that no other prefix holds (an app's
  // backend/ prefix sits inside its own and holds no pages); an iframe there may load only another packaged file.
  static iframeWarnings(dir: string, manifest: PackageManifest): string[] {
    const assets = manifest.assets ?? {}
    const prefixes = Object.keys(assets)
    const pages = prefixes
      .filter((prefix) => !prefixes.some((other) => other !== prefix && prefix.startsWith(other)))
      .flatMap((prefix) => (assets[prefix] ?? []).flatMap((at) => Iframes.pages(dir, join(dir, at), prefix)))
    return Iframes.warnings(pages, (path) => AppPackage.asset(dir, manifest, path) !== null)
  }

  // acdes gives an app's backend box (the backend and the services it starts) 4 × heapMb of memory, at least 512 MiB and
  // at most the app cap of 4 GiB (crates/manager boxed limits; heapMb is 256 when missing or below 32). acdev dev does not.
  static readonly BOX_HEAP_FACTOR = 4
  static readonly BOX_LEAST = 512 * 2 ** 20
  static readonly BOX_MOST = 4 * 2 ** 30

  static memoryNotes(apps: readonly { id: string; heapMb: unknown }[]): string[] {
    const size = (bytes: number) =>
      bytes < 2 ** 30 ? `${bytes / 2 ** 20} MiB` : `${Number((bytes / 2 ** 30).toFixed(2))} GiB`
    return apps.map(({ id, heapMb }) => {
      const heap = Math.floor(Manifest.heapMb(heapMb, Manifest.HEAP_MB))
      const wanted = Math.max(heap * 2 ** 20 * AppPackage.BOX_HEAP_FACTOR, AppPackage.BOX_LEAST)
      const at = `app ${JSON.stringify(id)}: on a Dopame desktop its backend and the services it starts get`
      if (wanted >= AppPackage.BOX_MOST)
        return `${at} ${size(AppPackage.BOX_MOST)} of memory, the most there is (heapMb ${heap}; above 1024 it only raises each window's JS heap)`
      const rule = wanted === AppPackage.BOX_LEAST ? 'at least 512 MiB' : `4 × heapMb ${heap}`
      return `${at} ${size(wanted)} of memory (${rule}); raise heapMb for a backend that needs more. acdev dev does not limit it`
    })
  }

  static #backends(manifest: PackageManifest): { id: string; heapMb: unknown }[] {
    return (manifest.apps ?? [])
      .filter((app) => typeof app === 'object' && app !== null && !!(app as { backend?: unknown }).backend)
      .map((app) => ({ id: String(app.id), heapMb: (app as { heapMb?: unknown }).heapMb }))
  }

  get kind(): string {
    return this.project ? `${this.project.config.type} (${this.project.from})` : 'package'
  }

  check(): Checked {
    const findings = this.manifest ? AppPackage.check(this.dir, this.manifest) : this.#configFindings()
    const imports = this.imports()
    return {
      errors: [...new Set([...findings.errors, ...imports.errors])],
      warnings: [...new Set(findings.warnings)],
      notes: [...imports.notes, ...AppPackage.memoryNotes(this.manifest ? AppPackage.#backends(this.manifest) : this.project!.backendMemory())],
    }
  }

  #configFindings(): Findings {
    const project = this.project!
    const { errors, warnings: pending } = project.findings('check')
    const apps = this.#configApps()
    if (!apps) return { errors, warnings: [...pending, ...project.iframeWarnings()] }
    const config = project.config
    const configured = config.type === 'desktop' ? Manifest.configServices(config.services) : []
    const services = typeof configured === 'string' ? [] : configured
    const manifest: PackageManifest = {
      apiLevel: API_LEVEL,
      apps: apps.map((app) => app.raw),
      ...(config.type === 'desktop' && {
        desktops: [{ id: project.id, name: project.id, entry: 'desktop/index.html', services: Project.grants(services) }],
      }),
      services: services.map(({ name }) => ({ name, module: `services/${name}.js` })),
    }
    const findings = Manifest.check(manifest, () => true, () => true)
    const sdk = this.sdkWarning()
    const iframes = project.iframeWarnings()
    return {
      errors: [...errors, ...findings.errors],
      warnings: [...pending, ...iframes, ...findings.warnings, ...(sdk ? [sdk] : [])],
    }
  }

  sdkWarning(): string | null {
    if (!this.project) return null
    const pm = () => PackageManager.of(this.dir).name
    return Sdk.warning(Sdk.state(this.dir, this.project.pkg), pm, this.dir)
  }

  #configApps(): ConfigApp[] | null {
    const project = this.project!
    const config = project.config
    const raw = (id: string, app: WindowAppConfig): AppEntry =>
      ({ ...app, id, label: app.label ?? id, icon: Project.ICON, entry: `/app/${id}/index.html`, backend: undefined })
    let id: string
    let framework: string | null
    try {
      id = project.id
      framework = project.framework
    } catch {
      return null
    }
    if (config.type === 'desktop') {
      return (config.apps ?? []).map((app) =>
        ({ raw: raw(app.id, app), system: true, entries: [resolve(project.dir, app.entry)] }))
    }
    const entries = framework || Project.rendered(config.entry) ? Imports.sources(project.dir) : [resolve(project.dir, config.entry ?? 'index.html')]
    return [{ raw: raw(id, config), system: false, entries }]
  }

  imports(): ImportFindings {
    const errors: string[] = []
    const owners: ImportOwner[] = []
    const add = (raw: unknown, system: boolean, entries: readonly string[]) => {
      const app = Manifest.app(raw)
      if (typeof app === 'string') errors.push(app)
      else owners.push({ app, system, entries })
    }
    if (this.manifest) {
      const manifest = this.manifest
      const system = (manifest.desktops ?? []).length > 0
      for (const raw of manifest.apps ?? []) {
        const entry = typeof raw?.entry === 'string' ? AppPackage.asset(this.dir, manifest, raw.entry) : null
        add(raw, system, entry ? [entry] : [])
      }
      const found = Imports.check(this.dir, owners, (url) => AppPackage.asset(this.dir, manifest, url))
      return { errors: [...errors, ...found.errors], notes: found.notes }
    }
    const project = this.project!
    for (const app of this.#configApps() ?? []) add(app.raw, app.system, app.entries)
    const found = Imports.check(project.dir, owners, (url) => join(project.dir, url))
    return { errors: [...errors, ...found.errors], notes: found.notes }
  }

  platform(name: string): PlatformReport {
    const key = AppPackage.platformKey(name)
    const rows = RUNNING_MODES.flatMap((mode) => {
      const row = platformSupport(key, mode)
      return row ? [{ mode, unsupported: row.unsupported }] : []
    })
    const errors: string[] = []
    const notes: string[] = []
    for (const app of this.#declarations()) {
      for (const { mode, unsupported } of rows) {
        const at = `${name} (${mode}): app ${JSON.stringify(app.id)}`
        for (const capability of unsupported.filter((c) => !!app.capabilities[c])) {
          if (app.optional.includes(capability))
            notes.push(`${at} runs without optional ${capability}, which this mode lacks`)
          else errors.push(`${at} requires ${capability}, which this mode lacks`)
        }
      }
    }
    return { modes: rows.map((row) => row.mode), errors, notes }
  }

  #declarations(): Declared[] {
    if (this.manifest) {
      return (this.manifest.apps ?? [])
        .map((raw) => Manifest.app(raw))
        .filter((app): app is AppManifest => typeof app !== 'string')
    }
    const project = this.project!
    const config = project.config
    const declared = (id: string, app: WindowAppConfig): Declared =>
      ({ id, capabilities: app.capabilities ?? {}, optional: app.optional ?? [] })
    if (config.type === 'desktop') return (config.apps ?? []).map((app) => declared(app.id, app))
    return [declared(config.id ?? Project.idOf(project.name) ?? project.name, config)]
  }

  async build(out: string, options: BuildOptions = {}): Promise<Built> {
    if (this.manifest) {
      AppPackage.#throw(this.check())
      const apps = (this.manifest.apps ?? []).map((app) => app.id)
      const desktops = (this.manifest.desktops ?? []).map((d) => d.id)
      const level = AppPackage.#level(this.manifest)
      return { dir: this.dir, id: this.name.replace(/^@[^/]*\//, ''), desktops, apps, level }
    }
    AppPackage.#throw({ ...this.imports(), warnings: [] })
    const verify = (dir: string, acde: PackageManifest) => AppPackage.#throw(AppPackage.check(dir, acde))
    const built = await this.project!.build(out, { ...options, verify })
    AppPackage.#throw({ errors: AppPackage.linksLeaving(out), warnings: [] })
    if (!options.dev) AppPackage.#throw({ errors: [], warnings: [], notes: AppPackage.memoryNotes(AppPackage.#backends(built.acde)) })
    const desktops = (built.acde.desktops ?? []).map((d) => d.id)
    const apps = built.acde.apps.map((app) => app.id)
    return { dir: out, id: this.project!.id, desktops, apps, level: AppPackage.#level(built.acde) }
  }

  static #level(manifest: PackageManifest): number | null {
    const level = Manifest.apiLevel(manifest.apiLevel)
    return typeof level === 'number' ? level : null
  }

  install(built: Built): string {
    const dest = join(AppPackage.packagesDir(), built.id)
    mkdirSync(dirname(dest), { recursive: true })
    if (this.manifest) {
      if (existsSync(dest) || AppPackage.#isLink(dest)) {
        if (!AppPackage.#isLink(dest)) throw new Error(`${dest} exists and is not a link`)
        rmSync(dest)
      }
      symlinkSync(this.dir, dest, process.platform === 'win32' ? 'junction' : 'dir')
      return dest
    }
    const next = `${dest}.new-${process.pid}`
    rmSync(next, { recursive: true, force: true })
    cpSync(built.dir, next, { recursive: true, verbatimSymlinks: true })
    rmSync(dest, { recursive: true, force: true })
    renameSync(next, dest)
    return dest
  }

  static linksLeaving(root: string): string[] {
    const out: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const at = join(dir, entry.name)
        if (entry.isDirectory()) walk(at)
        if (!entry.isSymbolicLink()) continue
        const target = readlinkSync(at)
        const inside = relative(root, resolve(dirname(at), target))
        if (isAbsolute(target) || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside))
          out.push(`${relative(root, at)} links outside the package (${target}); copy what it points to instead`)
      }
    }
    walk(root)
    return out
  }

  static #throw(findings: Findings & Partial<Checked>): void {
    for (const warning of findings.warnings) console.error(`warning: ${warning}`)
    for (const note of findings.notes ?? []) console.error(`note: ${note}`)
    if (findings.errors.length > 0) throw new Error(findings.errors.join('\n'))
  }

  static #isFile(path: string): boolean {
    return existsSync(path) && statSync(path).isFile()
  }

  static #isDir(path: string): boolean {
    return existsSync(path) && statSync(path).isDirectory()
  }

  static #isLink(path: string): boolean {
    try {
      return lstatSync(path).isSymbolicLink()
    } catch {
      return false
    }
  }
}
