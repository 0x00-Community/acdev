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
import { Bundler, type PublicRules } from './build/bundler.ts'
import { CONFIGS } from './configs.ts'
import { Frameworks, type Output } from './build/frameworks.ts'
import { unloadableAddons } from './build/natives.ts'
import { VerifiedBinaries } from './build/verified.ts'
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
  'server.mjs', 'server.js', 'server.ts', 'src/server.mjs', 'src/server.js', 'src/server.ts',
  'server/index.mjs', 'server/index.js', 'server/index.ts', 'backend/index.mjs', 'backend/index.js', 'backend/index.ts',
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
  #selectedBundler?: Bundler
  get #bundler(): Bundler { return this.#selectedBundler ??= Bundler.for(this.dir) }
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
      Project.checkBackendFields((config as { backend?: unknown }).backend, true)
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
  }

  get framework(): string | null {
    const config = this.config
    if (config.type !== 'app') return null
    return Frameworks.detect(this.#detecting, config.framework)?.name ?? null
  }

  /** The folder is a framework's build output (a packaged app): its code is not ours to bundle or check */
  get prebuilt(): boolean {
    const config = this.config
    if (config.type !== 'app') return false
    return Frameworks.detect(this.#detecting, config.framework)?.built?.(this.dir, this.pkg) === true
  }

  get #detecting(): { pkg: Readonly<Record<string, unknown>>; entry: boolean; dir: string } {
    return { pkg: this.pkg, entry: this.entryGiven, dir: this.dir }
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
      Project.checkBackendFields((app as { backend?: unknown }).backend, true)
    })
  }

  static checkBackendFields(backend: unknown, project: boolean): void {
    if (typeof backend !== 'object' || backend === null || Array.isArray(backend)) return
    const fields = ['entry', 'port', 'lifetime', 'env']
    if (project) fields.push('files')
    const unknown = Object.keys(backend).find(key => !fields.includes(key))
    if (unknown !== undefined) throw new Error(`unknown backend field ${JSON.stringify(unknown)}`)
  }

  static portProblem(port: unknown): string | null {
    if (typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535) return null
    return 'a port number is an integer from 1 to 65535'
  }

  static rendered(entry: string | undefined): boolean {
    return entry !== undefined && entry.endsWith('/')
  }

  static idOf(name: string): string | null {
    const id = name
      .replace(/^@[^/]*\//, '')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
    return id || null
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

  check(webRoot?: string): string[] {
    const errors: string[] = []
    const need = (path: string | undefined, what: string, root = this.dir) => {
      if (path !== undefined && !existsSync(resolve(root, path)))
        errors.push(`no ${path} (${what} in ${this.from})`)
    }
    const icon = (value: string | undefined, what: string, root = this.dir) => {
      const problem = value !== undefined && Project.isIconPath(value) ? this.#iconProblem(value, root) : null
      if (problem) errors.push(`${what} ${JSON.stringify(value)} in ${this.from}: ${problem}`)
    }
    const port = (backend: unknown, what: string) => {
      if (typeof backend !== 'object' || backend === null || !('port' in backend) || backend.port === undefined) return
      const problem = Project.portProblem(backend.port)
      if (problem) errors.push(`${what} ${JSON.stringify(backend.port)} in ${this.from}: ${problem}`)
    }
    try {
      this.id
    } catch (error) {
      errors.push((error as Error).message)
    }
    const config = this.config
    if (config.type === 'app') {
      icon(config.icon, 'icon', webRoot ?? this.dir)
      port(config.backend, 'backend.port')
      if (config.backend) {
        need(config.backend.entry, 'backend.entry')
        errors.push(...this.#backendFiles(config.backend))
      }
      try {
        // a packaged app's addons are what its packager shipped; the framework judges them (Electron warns per addon)
        if (!webRoot && this.framework) return this.prebuilt ? errors : [...errors, ...unloadableAddons(this.dir)]
      } catch (error) {
        return [...errors, (error as Error).message]
      }
      if (this.#server(config.backend)) errors.push(...unloadableAddons(this.dir))
      if (!Project.rendered(config.entry)) need(config.entry ?? 'index.html', 'entry', webRoot)
      else if (config.entry !== '/')
        errors.push(`entry ${JSON.stringify(config.entry)} in ${this.from}: an entry ending in / means the backend renders the pages, and it is "/"`)
      else if (!this.#server(config.backend))
        errors.push(`entry "/" in ${this.from} means the backend renders the pages, but there is no backend (server.ts, or "backend": { "entry": … })`)
      return errors
    }
    need(config.entry ?? 'index.html', 'entry', webRoot)
    const services = Manifest.configServices(config.services)
    if (typeof services === 'string') errors.push(`services in ${this.from}: ${services}`)
    else for (const { name, module } of services) need(module, `services.${name}`)
    for (const app of config.apps ?? []) {
      need(app.entry, `apps ${app.id}: entry`)
      icon(app.icon, `apps ${app.id}: icon`)
      port(app.backend, `apps ${app.id}: backend.port`)
    }
    return errors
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
      if (existsSync(out)) VerifiedBinaries.keep(out, stage)
      rmSync(out, { recursive: true, force: true })
      renameSync(stage, out)
      return built
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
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
      if (framework.built?.(this.dir, this.pkg)) console.log(`acdev: ${framework.label}: a built app, packaged as it is`)
      else {
        console.log(`acdev: ${framework.label}: building with its own tools`)
        await Frameworks.install(this.dir)
      }
      const scratch = mkdtempSync(join(tmpdir(), 'acde-'))
      try {
        const built = await framework.build({ id, dir: this.dir, pkg: this.pkg, scratch, bundler: this.#bundler, dev: this.#dev })
        const placed = await this.#place(built, config, out, base, assets, scratch)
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
    built: Output, config: WindowAppConfig, out: string, base: string, assets: Record<string, string[]>, scratch: string,
  ): Promise<{ entry: string; backend: string | null }> {
    const web = join(out, 'web')
    const outputs = [built.web, built.server?.dir, built.resources].filter((dir): dir is string => typeof dir === 'string')
    if (built.web) Project.#take(built.web, web, scratch, outputs)
    if (built.resources) Project.#take(built.resources, join(out, 'resources'), scratch, outputs)
    mkdirSync(web, { recursive: true })
    assets[base] = ['web']
    // the runtime serves no path with a dot segment under a prefix (no .env or .git by accident); the dot folders the
    // framework says it built (Electron Forge's .webpack or .vite) each get a prefix of their own
    for (const name of built.dotDirs ?? [])
      if (/^\.[^/\\]+$/.test(name) && name !== '..' && statSync(join(web, name), { throwIfNoEntry: false })?.isDirectory())
        assets[`${base}${name}/`] = [`web/${name}`]
    if (!built.server)
      return { entry: base + built.page!, backend: await this.#ownBackend(config, out, '', base, assets) }
    const backend = join(out, 'backend')
    Project.#take(built.server.dir, backend, scratch, outputs)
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
    await this.#bundler.backend({ entry: server, out: join(backend, at), dir: this.dir, splitting: false, dev: this.#dev })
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

  static #take(from: string, to: string, scratch: string, outputs: readonly string[]): void {
    const apart = outputs.every((other) => other === from || (!contains(from, other) && !contains(other, from)))
    if (contains(scratch, from) && from !== scratch && apart && existsSync(from) && !existsSync(to)) {
      try {
        renameSync(from, to)
        return
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      }
    }
    cpSync(from, to, { recursive: true, verbatimSymlinks: true })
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
    const problem = Project.portProblem(port)
    if (problem) throw new Error(`app ${id}: backend.port ${JSON.stringify(port)}: ${problem}`)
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
          entry: placed.backend, port,
          ...(config.backend && config.backend.lifetime && { lifetime: config.backend.lifetime }),
          ...(config.backend && config.backend.env && Object.keys(config.backend.env).length > 0 && { env: config.backend.env }),
        },
      }),
    }
  }

  static isIconPath(icon: string): boolean {
    return /[\\/]|\.[a-z0-9]+$/i.test(icon)
  }

  #iconProblem(icon: string, root: string): string | null {
    const path = Project.assetPath(icon)
    if (path === null) return 'not a path in the project (no leading /, no empty, . or .. parts, no hidden names, \\ or :)'
    const file = join(root, path)
    const missing = root === this.dir ? 'no such file'
      : `no such file in ${relative(this.dir, root)} (with --web-root, an icon image is relative to that directory)`
    if (!existsSync(file)) return missing
    if (lstatSync(file).isSymbolicLink()) return 'a symbolic link, which acdev build does not package; copy the image instead'
    if (!contains(root, realpathSync(file)))
      return `resolves outside the ${root === this.dir ? 'project' : 'web root'} (a directory on its path is a symbolic link)`
    if (!statSync(file).isFile()) return missing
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

  static assetPath(path: unknown): string | null {
    if (typeof path !== 'string') return null
    const clean = path.replace(/^\.\//, '')
    if (!clean || /[\\:\x00-\x1f]/.test(clean) || clean.split('/').some((part) => !part || part.startsWith('.'))) return null
    return clean
  }

  static #packaged(name: string): boolean {
    return !name.startsWith('.') && name !== 'node_modules' && name !== 'package.json' && !name.endsWith('.map')
  }

  #backendFiles(backend: Exclude<WindowAppConfig['backend'], false | undefined>): string[] {
    const at = `backend.files in ${this.from}`
    const files: unknown = backend.files
    if (files === undefined) return []
    if (!Array.isArray(files)) return [`${at}: a list of paths relative to the project`]
    const server = this.#server(backend)
    const problems: string[] = []
    const walk = (path: string, listed: boolean): void => {
      const full = join(this.dir, path)
      if (server !== undefined && contains(server, full)) return
      let info: ReturnType<typeof lstatSync> | null
      try {
        info = lstatSync(full)
      } catch {
        info = null
      }
      if (!info || !existsSync(full)) {
        if (listed || info?.isSymbolicLink()) problems.push(`${at}: ${path} is a symbolic link to nothing, which acdev build does not package; remove it`)
        else problems.push(`no ${path} (backend.files in ${this.from})`)
      } else if (info.isSymbolicLink()) {
        problems.push(`${at}: ${path} is a symbolic link, which acdev build does not package; copy what it points to instead`)
      } else if (!contains(this.dir, realpathSync(full))) {
        problems.push(`${at}: ${path} resolves outside the project (a directory on its path is a symbolic link)`)
      } else if (info.isDirectory()) {
        for (const name of readdirSync(full).sort()) {
          if (!Project.#packaged(name)) continue
          if (Project.assetPath(name) === null) problems.push(`${at}: ${path}/${name} has a name acdev build cannot package (\\, : or a control character)`)
          else walk(`${path}/${name}`, true)
        }
      } else if (!info.isFile()) {
        problems.push(`${at}: ${path} is neither a file nor a directory`)
      }
    }
    for (const file of files) {
      const path = Project.assetPath(file)
      if (path === null) {
        problems.push(`${at}: ${JSON.stringify(file)} is not a path in the project (no leading /, no empty, . or .. parts, no hidden names, \\ or :)`)
      } else walk(path, false)
    }
    return problems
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
