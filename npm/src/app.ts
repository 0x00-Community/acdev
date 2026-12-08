import { createHash } from 'node:crypto'
import {
  cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  AcdeConfig, AppFrame, AppManifest as AppEntry, DesktopConfig, DesktopManifest, PackageManifest, ServiceManifest,
  WindowAppConfig,
} from '@acde/api'
import { API_LEVEL, Manifest, type ConfiguredService } from './manifest/index.ts'
import { localPortsProblems } from './manifest/localports.ts'
import { Bundler, type PublicRules } from './build/bundler.ts'
import { CONFIGS, idOf } from './configs.ts'
import { Frameworks, type Output } from './build/frameworks.ts'
import { Iframes, type Page } from './build/iframes.ts'
import { unloadableAddons, unloadableTraced } from './build/natives.ts'
import { contains } from './paths.ts'
import { Output as CliOutput } from './output.ts'
import { Jsonc } from './session/runtime.ts'

interface BuiltApp {
  readonly id: string
  readonly label: string
  readonly icon: string
  readonly entry: string
  readonly capabilities?: Readonly<Record<string, unknown>>
  readonly optional?: readonly string[]
  readonly services?: readonly string[]
  readonly heapMb?: number
  readonly size?: readonly [number, number]
  readonly multiple?: boolean
  readonly frame?: AppFrame
  readonly window?: AppEntry['window']
  readonly lifecycle?: AppEntry['lifecycle']
  readonly actions?: AppEntry['actions']
  readonly mimeTypes?: readonly string[]
  readonly schemes?: readonly string[]
  readonly requests?: readonly string[]
  readonly backend?: { readonly entry: string; readonly port: number }
}

type AppConfig = WindowAppConfig & Pick<AppEntry, 'schemes' | 'requests'>

interface BuiltPackage {
  readonly name: string
  readonly version: string
  readonly private: true
  readonly acde: PackageManifest & {
    readonly apps: readonly BuiltApp[]
    readonly assets: Readonly<Record<string, readonly string[]>>
  }
}

const BACKENDS = [
  'server.ts', 'server.js', 'src/server.ts', 'src/server.js',
  'server/index.ts', 'server/index.js', 'backend/index.ts', 'backend/index.js',
]
const DEFAULT_PORT = 3000
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export interface BuildOptions {
  readonly dev?: boolean
  readonly command?: string
  readonly verify?: (dir: string, acde: BuiltPackage['acde']) => void
}

export class Project {
  static readonly CONFIGS = CONFIGS
  static readonly ID = /^[a-z0-9][a-z0-9-]*$/
  static readonly LARGE_BACKEND = 100 * 2 ** 20
  static readonly ICON = 'application-x-executable'

  readonly dir: string
  readonly name: string
  readonly version: string
  readonly from: string
  readonly config: AcdeConfig
  readonly pkg: Readonly<Record<string, unknown>>
  readonly entryGiven: boolean
  readonly #bundler: Bundler
  #dev = false

  constructor(dir: string) {
    this.dir = realpathSync(resolve(dir))
    const file = join(this.dir, 'package.json')
    const pkg = existsSync(file)
      ? (Jsonc.parse(readFileSync(file, 'utf8'), 'package.json') as Record<string, unknown>)
      : {}
    this.pkg = pkg
    const found = Project.CONFIGS.map((name) => join(this.dir, name)).find((path) => existsSync(path))
    if (!found && !existsSync(file)) {
      throw new Error(`no ${Project.CONFIGS[0]} or package.json in ${this.dir}: not an acde project; `
        + 'run this in a project directory (or pass it), or create one with acdev new <name>')
    }
    const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
    if (found) {
      const config = Jsonc.parse(readFileSync(found, 'utf8'), basename(found)) as AcdeConfig
      if (typeof config !== 'object' || config === null || (config.type !== 'app' && config.type !== 'desktop')) {
        throw new Error(`${basename(found)}: "type" is "app" (a window app) or "desktop"`)
      }
      if (config.type === 'desktop') Project.#checkApps(basename(found), (config as { apps?: unknown }).apps)
      this.config = config
      this.from = basename(found)
    } else {
      const label = text(pkg['displayName']) ?? text(pkg['productName'])
      this.config = { type: 'app', ...(label !== undefined && { label }) }
      this.from = 'package.json'
    }
    this.entryGiven = this.config.entry !== undefined
    this.name = text(this.config.name) ?? text(pkg['name']) ?? basename(this.dir)
    this.version = text(this.config.version) ?? text(pkg['version']) ?? '0.0.0'
    this.#bundler = Bundler.for(this.dir)
  }

  get framework(): string | null {
    const config = this.config
    if (config.type !== 'app') return null
    return Frameworks.detect(this.#detecting, config.framework)?.name ?? null
  }

  get #detecting(): { pkg: Readonly<Record<string, unknown>>; entry: boolean } {
    return { pkg: this.pkg, entry: this.entryGiven }
  }

  static #checkApps(file: string, apps: unknown): void {
    if (apps === undefined) return
    if (!Array.isArray(apps)) throw new Error(`${file}: "apps" is a list of app objects, each with an "id"`)
    apps.forEach((app, i) => {
      if (typeof app !== 'object' || app === null || Array.isArray(app)) {
        throw new Error(`${file}: apps[${i}] is ${JSON.stringify(app)}: each app is an object with an "id" ` +
          '(like { "id": "notes", "label": "Notes", "entry": "apps/notes/index.html" })')
      }
      if (typeof (app as { id?: unknown }).id !== 'string')
        throw new Error(`${file}: apps[${i}] has no "id" (a string)`)
    })
  }

  static rendered(entry: string | undefined): boolean {
    return entry !== undefined && entry.endsWith('/')
  }

  static idOf(name: string): string | null {
    return idOf(name)
  }

  static idProblem(id: string): string | null {
    return Project.ID.test(id) ? Manifest.idTooLong(id) : 'lowercase letters, digits and -'
  }

  get id(): string {
    const id = this.config.id ?? Project.idOf(this.name)
    if (!id) throw new Error(`no usable id (${String(id)}): set "id" in ${this.from}`)
    const problem = Project.idProblem(id)
    if (problem) throw new Error(`no usable id (${id}): ${problem}; set "id" in ${this.from}`)
    return id
  }

  check(): string[] {
    return this.findings('build').errors
  }

  // What acdev check reports ('check') and what stops a build ('build'). They differ in one thing: a backend.files path
  // that is not there yet is often made by the project's own build step (a vendor tree, a runtime, archives), so
  // acdev check only warns about it; acdev build, install and dev still stop on it.
  findings(at: 'check' | 'build'): { errors: string[]; warnings: string[] } {
    const errors: string[] = []
    const warnings: string[] = []
    const need = (path: string | undefined, what: string) => {
      if (path !== undefined && !existsSync(resolve(this.dir, path)))
        errors.push(`no ${path} (${what} in ${this.from})`)
    }
    const icon = (value: string | undefined, what: string) => {
      const problem = value !== undefined && Project.isIconPath(value) ? this.#iconProblem(value) : null
      if (problem) errors.push(`${what} ${JSON.stringify(value)} in ${this.from}: ${problem}`)
    }
    try {
      this.id
    } catch (error) {
      errors.push((error as Error).message)
    }
    const config = this.config
    if (config.type === 'app') {
      icon(config.icon, 'icon')
      try {
        // next build traces what its server loads into .next/standalone; acdev build checks that, not every dependency
        const framework = this.framework
        if (framework) return { errors: framework === 'next' ? errors : [...errors, ...unloadableAddons(this.dir)], warnings }
      } catch (error) {
        return { errors: [...errors, (error as Error).message], warnings }
      }
      if (this.#server(config.backend)) errors.push(...unloadableAddons(this.dir))
      if (config.backend) {
        need(config.backend.entry, 'backend.entry')
        const own = config.backend.port ?? DEFAULT_PORT
        for (const problem of localPortsProblems(Project.localPortsOf(config.backend), own))
          errors.push(`backend.localPorts in ${this.from}: ${problem}`)
        for (const file of config.backend.files ?? []) {
          if (!contains(this.dir, resolve(this.dir, file))) errors.push(`backend.files in ${this.from}: ${file} is outside the project`)
          else if (at === 'build' || existsSync(resolve(this.dir, file))) need(file, 'backend.files')
          else warnings.push(`no ${file} yet (backend.files in ${this.from}): acdev build fails unless it is there by then`)
        }
      }
      if (!Project.rendered(config.entry)) need(config.entry ?? 'index.html', 'entry')
      else if (config.entry !== '/')
        errors.push(`entry ${JSON.stringify(config.entry)} in ${this.from}: an entry ending in / means the backend renders the pages, and it is "/"`)
      else if (!this.#server(config.backend))
        errors.push(`entry "/" in ${this.from} means the backend renders the pages, but there is no backend (server.ts, or "backend": { "entry": … })`)
      return { errors, warnings }
    }
    need(config.entry ?? 'index.html', 'entry')
    const services = Manifest.configServices(config.services)
    if (typeof services === 'string') errors.push(`services in ${this.from}: ${services}`)
    else for (const { name, module } of services) need(module, `services.${name}`)
    for (const app of config.apps ?? []) {
      need(app.entry, `apps ${app.id}: entry`)
      icon(app.icon, `apps ${app.id}: icon`)
    }
    return { errors, warnings }
  }

  async build(out: string, options: BuildOptions = {}): Promise<BuiltPackage> {
    this.#dev = options.dev === true
    out = resolve(out)
    const errors = this.check()
    if (errors.length > 0) throw new Error(errors.join('\n'))
    const up = relative(out, this.dir)
    if (up === '' || (!up.startsWith('..') && !isAbsolute(up))) {
      throw CliOutput.option(options.command ?? (this.#dev ? 'dev' : 'build'), 'out', out,
        'a directory that does not hold the project (acdev replaces it with each build)')
    }
    const stage = Project.stage(out)
    rmSync(stage, { recursive: true, force: true })
    mkdirSync(stage, { recursive: true })
    try {
      const built = await this.#build(stage)
      options.verify?.(stage, built.acde)
      rmSync(out, { recursive: true, force: true })
      renameSync(stage, out)
      return built
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }

  // The apps of the project known before a build to have a backend (their own server, or a backend that renders the
  // pages), with the heapMb they ask for: on a Dopame desktop it also sizes the backend's box (AppPackage.memoryNotes).
  // A framework's own server is known only once it is built; acdev build notes those from what it built.
  backendMemory(): { id: string; heapMb: unknown }[] {
    try {
      const config = this.config
      if (config.type === 'app') {
        const backend = this.#server(config.backend) !== undefined || Project.rendered(config.entry)
        return backend && config.backend !== false ? [{ id: this.id, heapMb: config.heapMb }] : []
      }
      return (config.apps ?? [])
        .filter((app) => this.#server(app.backend) !== undefined)
        .map((app) => ({ id: app.id, heapMb: app.heapMb }))
    } catch {
      return []
    }
  }

  // The iframes acdev check can see before a build: those in each entry page and in the public directory's pages,
  // which the build copies beside it. A path counts as packaged when public or the entry's own directory has that file
  // (the bundler may carry it); acdev build checks again against the files it really packaged.
  iframeWarnings(): string[] {
    let roots: { base: string; entry: string | null; public: string | null }[]
    try {
      roots = this.#webRoots()
    } catch {
      return []
    }
    const isFile = (path: string) => existsSync(path) && statSync(path).isFile()
    const pages: Page[] = roots.flatMap((root) => [
      ...(root.entry ? [Iframes.page(this.dir, root.entry, root.base, basename(root.entry))] : []),
      ...(root.public && existsSync(root.public) ? Iframes.pages(this.dir, root.public, root.base) : []),
    ])
    const packaged = (path: string) => roots.some((root) => {
      if (!path.startsWith(root.base)) return false
      const at = path.slice(root.base.length)
      return (root.public !== null && isFile(join(root.public, at)))
        || (root.entry !== null && isFile(join(dirname(root.entry), at)))
    })
    return Iframes.warnings(pages, packaged)
  }

  #webRoots(): { base: string; entry: string | null; public: string | null }[] {
    const config = this.config
    const publicDir = join(this.dir, config.public ?? 'public')
    const page = (entry: string | undefined) => {
      const file = resolve(this.dir, entry ?? 'index.html')
      return Bundler.isHtml(file) && existsSync(file) && statSync(file).isFile() ? file : null
    }
    if (config.type === 'app')
      return [{ base: `/app/${this.id}/`, entry: Project.rendered(config.entry) ? null : page(config.entry), public: publicDir }]
    return [
      { base: `/desktop/${this.id}/`, entry: page(config.entry), public: publicDir },
      ...(config.apps ?? []).map((app) => ({ base: `/app/${app.id}/`, entry: page(app.entry), public: null })),
    ]
  }

  static stage(out: string): string {
    return `${out}.next`
  }

  async #build(out: string): Promise<BuiltPackage> {
    const assets: Record<string, string[]> = {}
    const config = this.config
    const manifest: { apps: BuiltApp[]; desktops?: DesktopManifest[]; services?: ServiceManifest[] } = { apps: [] }
    if (config.type === 'app') {
      manifest.apps.push(await this.#app({ ...config, id: this.id }, out, '', assets, true))
    } else {
      const services = Project.services(config)
      manifest.desktops = [await this.#desktop(config, services, out, assets)]
      for (const app of config.apps ?? [])
        manifest.apps.push(await this.#app(app, out, `apps/${app.id}/`, assets, false))
      if (services.length > 0) {
        manifest.services = []
        for (const { name, module } of services) manifest.services.push(await this.#service(name, module, out))
      }
    }
    const acde = { apiLevel: API_LEVEL, ...manifest, assets }
    const built: BuiltPackage = { name: this.name, version: this.version, private: true, acde }
    writeFileSync(join(out, 'package.json'), JSON.stringify(built, null, 2) + '\n')
    return built
  }

  async #app(
    config: WindowAppConfig, out: string, dir: string, assets: Record<string, string[]>, own: boolean,
  ): Promise<BuiltApp> {
    const id = config.id!
    const base = `/app/${id}/`
    const framework =
      own && this.config.type === 'app' ? Frameworks.detect(this.#detecting, this.config.framework) : null
    if (framework) {
      console.log(`acdev: ${framework.label}: building with its own tools`)
      await Frameworks.install(this.dir)
      const scratch = mkdtempSync(join(tmpdir(), 'acde-'))
      try {
        const built = await framework.build({ id, dir: this.dir, pkg: this.pkg, scratch, bundler: this.#bundler, dev: this.#dev })
        const unloadable = framework.name === 'next' && built.server ? unloadableTraced(built.server.dir) : []
        if (unloadable.length) throw new Error(unloadable.join('\n'))
        const placed = await this.#place(built, config, out, base, assets)
        const extra = built.app ?? {}
        const merged: AppConfig = {
          ...config,
          ...(extra.label && config.label === undefined && { label: extra.label }),
          ...(extra.requests && { requests: [...new Set([...((config as AppConfig).requests ?? []), ...extra.requests])] }),
          ...(extra.multiple !== undefined && config.multiple === undefined && { multiple: extra.multiple }),
          ...((extra.opensItself || extra.hostPaths) && {
            capabilities: Project.#widened(config.capabilities, id, extra.opensItself === true, extra.hostPaths === true),
          }),
          ...((extra.port !== undefined || extra.lifetime !== undefined) && {
            backend: {
              ...(config.backend || {}),
              ...(extra.port !== undefined && { port: extra.port }),
              ...(extra.lifetime !== undefined && { lifetime: extra.lifetime }),
            } as WindowAppConfig['backend'],
          }),
        }
        const manifest = Project.#manifestOf(merged, id, { ...placed, icon: this.#icon(config.icon, join(out, 'web'), base) })
        const window = {
          ...manifest.window,
          ...(extra.preload && { preload: base + extra.preload }),
          ...(extra.preload && extra.world && { world: extra.world }),
          ...(extra.hidden && { hidden: true }),
        }
        return extra.preload || extra.hidden ? { ...manifest, window } : manifest
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
    }
    if (own && Project.rendered(config.entry)) {
      const backend = await this.#ownBackend(config, out, dir, base, assets)
      if (!backend) throw new Error(`app ${id}: entry "/" means the backend renders the pages, but there is no backend`)
      const web = join(out, `${dir}web`)
      mkdirSync(web, { recursive: true })
      const publicDir = join(this.dir, this.config.public ?? 'public')
      if (existsSync(publicDir)) cpSync(publicDir, web, { recursive: true })
      assets[base] = [`${dir}web`]
      return Project.#manifestOf(config, id, { entry: base, backend, icon: this.#icon(config.icon, web, base) })
    }
    const page = await this.#web(resolve(this.dir, config.entry ?? 'index.html'), join(out, `${dir}web`), base, own)
    const backend = await this.#ownBackend(config, out, dir, base, assets)
    assets[base] = [`${dir}web`]
    const icon = this.#icon(config.icon, join(out, `${dir}web`), base)
    return Project.#manifestOf(config, id, { entry: base + page, backend, icon })
  }

  async #place(
    built: Output, config: WindowAppConfig, out: string, base: string, assets: Record<string, string[]>,
  ): Promise<{ entry: string; backend: string | null }> {
    const web = join(out, 'web')
    mkdirSync(web, { recursive: true })
    if (built.web) cpSync(built.web, web, { recursive: true, verbatimSymlinks: true })
    assets[base] = ['web']
    if (!built.server)
      return { entry: base + built.page!, backend: await this.#ownBackend(config, out, '', base, assets) }
    const backend = join(out, 'backend')
    cpSync(built.server.dir, backend, { recursive: true, verbatimSymlinks: true })
    await this.#bundler.preload(dirname(join(backend, built.server.entry)))
    assets[`${base}backend/`] = ['backend']
    return { entry: built.page ? base + built.page : base, backend: `${base}backend/${built.server.entry}` }
  }

  async #ownBackend(
    config: WindowAppConfig, out: string, dir: string, base: string, assets: Record<string, string[]>,
  ): Promise<string | null> {
    const server = this.#server(config.backend)
    if (!server) return null
    const backend = join(out, `${dir}backend`)
    const at = contains(this.dir, server) ? relative(this.dir, dirname(server)) : ''
    const files = (config.backend || null)?.files ?? []
    await this.#bundler.backend({
      entry: server, out: join(backend, at), dir: this.dir, splitting: false, dev: this.#dev, root: backend, files,
    })
    await this.#bundler.preload(join(backend, at))
    for (const file of (config.backend || null)?.files ?? []) {
      cpSync(resolve(this.dir, file), join(backend, relative(this.dir, resolve(this.dir, file))), { recursive: true, verbatimSymlinks: true })
    }
    const size = Project.#size(backend)
    if (size > Project.LARGE_BACKEND)
      console.error(`warning: app ${config.id ?? this.id}: its backend is ${Math.round(size / 2 ** 20)} MB; is backend.files carrying only what it uses?`)
    assets[`${base}backend/`] = [`${dir}backend`]
    return `${base}backend/${[...at.split(sep).filter(Boolean), 'server.js'].join('/')}`
  }

  static #widened(
    capabilities: WindowAppConfig['capabilities'], id: string, opensItself: boolean, hostPaths: boolean,
  ): NonNullable<WindowAppConfig['capabilities']> {
    const out: Record<string, unknown> = { ...capabilities }
    const open = capabilities?.open
    if (opensItself && open !== true) out['open'] = [...new Set([...(Array.isArray(open) ? open : []), id])]
    if (hostPaths) {
      const fs = capabilities?.fs
      out['fs'] = { ...(typeof fs === 'object' && fs !== null ? fs : {}), paths: true }
    }
    return out as NonNullable<WindowAppConfig['capabilities']>
  }

  static #size(path: string): number {
    const stat = lstatSync(path)
    if (!stat.isDirectory()) return stat.size
    return readdirSync(path).reduce((sum, name) => sum + Project.#size(join(path, name)), 0)
  }

  static #manifestOf(
    config: AppConfig, id: string, placed: { entry: string; backend: string | null; icon: string },
  ): BuiltApp {
    const port = (config.backend ? config.backend.port : undefined) ?? DEFAULT_PORT
    if (!Number.isInteger(port) || port < 0 || port > 65535)
      throw new Error(`app ${id}: backend.port must be a port number, not ${String(port)}`)
    const given = Project.localPortsOf(config.backend)
    const problems = localPortsProblems(given, port)
    if (problems.length > 0) throw new Error(`app ${id}: backend.localPorts: ${problems.join('; ')}`)
    const local = (given ?? []) as readonly number[]
    return {
      id,
      label: config.label ?? id,
      icon: placed.icon,
      entry: placed.entry,
      ...(config.capabilities && { capabilities: config.capabilities }),
      ...(config.optional && config.optional.length > 0 && { optional: config.optional }),
      ...(config.services && config.services.length > 0 && { services: config.services }),
      ...(config.heapMb !== undefined && { heapMb: config.heapMb }),
      ...(config.size && { size: config.size }),
      ...(config.multiple !== undefined && { multiple: config.multiple }),
      ...(config.frame !== undefined && { frame: config.frame }),
      ...(config.window?.material !== undefined && { window: config.window }),
      ...(config.lifecycle && { lifecycle: config.lifecycle }),
      ...(config.actions && config.actions.length > 0 && { actions: config.actions }),
      ...(config.mimeTypes && { mimeTypes: config.mimeTypes }),
      ...(config.schemes && config.schemes.length > 0 && { schemes: config.schemes }),
      ...(config.requests && config.requests.length > 0 && { requests: config.requests }),
      ...(placed.backend && {
        backend: {
          entry: placed.backend,
          port,
          ...(config.backend && config.backend.lifetime && { lifetime: config.backend.lifetime }),
          ...(local.length > 0 && { localPorts: local }),
        },
      }),
    }
  }

  /** backend.localPorts as the config gives it (the SDK's BackendConfig does not name it yet), checked by check(). */
  static localPortsOf(backend: WindowAppConfig['backend']): unknown {
    return backend ? (backend as { readonly localPorts?: unknown }).localPorts : undefined
  }

  static isIconPath(icon: string): boolean {
    return /[\\/]|\.[a-z0-9]+$/i.test(icon)
  }

  #iconProblem(icon: string): string | null {
    const file = resolve(this.dir, icon)
    if (!existsSync(file) || !statSync(file).isFile()) return 'no such file'
    const ext = extname(file).toLowerCase()
    if (ext !== '.svg' && ext !== '.png') return 'an icon image is .svg or .png'
    const data = readFileSync(file)
    if (ext === '.png' && !data.subarray(0, PNG.length).equals(PNG)) return 'not a PNG image'
    if (ext === '.svg' && (data.includes(0) || !/<svg[\s>]/i.test(data.toString('utf8')))) return 'not an SVG image'
    return null
  }

  #icon(icon: string | undefined, web: string, base: string): string {
    if (icon === undefined) return Project.ICON
    if (!Project.isIconPath(icon)) return icon
    const data = readFileSync(resolve(this.dir, icon))
    const ext = extname(icon).toLowerCase()
    const taken = (name: string) => existsSync(join(web, name)) && !readFileSync(join(web, name)).equals(data)
    const hash = () => createHash('sha256').update(data).digest('hex').slice(0, 8)
    const name = taken(`icon${ext}`) ? `icon-${hash()}${ext}` : `icon${ext}`
    mkdirSync(web, { recursive: true })
    writeFileSync(join(web, name), data)
    return base + name
  }

  static services(config: DesktopConfig): ConfiguredService[] {
    const services = Manifest.configServices(config.services)
    if (typeof services === 'string') throw new Error(services)
    return services
  }

  static grants(services: readonly ConfiguredService[]): NonNullable<DesktopManifest['services']> {
    return services.map(({ name, modules }) => (modules.length > 0 ? { name, modules } : name))
  }

  async #desktop(
    config: DesktopConfig, services: readonly ConfiguredService[], out: string, assets: Record<string, string[]>,
  ): Promise<DesktopManifest> {
    const id = this.id
    const base = `/desktop/${id}/`
    const page = await this.#web(resolve(this.dir, config.entry ?? 'index.html'), join(out, 'desktop'), base, true)
    assets[base] = ['desktop']
    return {
      id,
      name: config.label ?? id,
      ...(config.description !== undefined && { description: config.description }),
      entry: `desktop/${page}`,
      ...(services.length > 0 && { services: Project.grants(services) }),
      ...(config.heapMb !== undefined && { heapMb: config.heapMb }),
    }
  }

  async #service(name: string, module: string, out: string): Promise<ServiceManifest> {
    await this.#bundler.service(name, resolve(this.dir, module), join(out, 'services'), this.dir)
    return { name, module: `services/${name}.js` }
  }

  #server(backend: WindowAppConfig['backend']): string | undefined {
    if (backend === false) return undefined
    if (backend?.entry !== undefined) return resolve(this.dir, backend.entry)
    return BACKENDS.map((file) => join(this.dir, file)).find((file) => existsSync(file))
  }

  async #web(entry: string, out: string, base: string, own: boolean): Promise<string> {
    const config = this.config
    const rooted = own && Bundler.isHtml(entry) && config.type === 'app'
    const rules: PublicRules = {
      dir: this.dir,
      publicDir: join(this.dir, config.public ?? 'public'),
      own,
      rooted,
      backend: rooted && config.type === 'app' && this.#server(config.backend) !== undefined,
    }
    const page = await this.#bundler.web({ entry, out, base, rules, dev: this.#dev })
    if (own && existsSync(rules.publicDir))
      cpSync(rules.publicDir, out, { recursive: true, force: false, errorOnExist: false })
    return page
  }
}
