import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import type { PackageManifest } from './manifest/index.ts'
import type { StdioOptions } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import { Devtools } from './devtools.ts'
import * as Changes from './build/changes.ts'
import type { Reload, Snapshot } from './build/changes.ts'
import { DevClient, type Message } from './session/ipc.ts'
import { AppPackage, type Built } from './package.ts'
import { unhandledActions } from './manifest/actions.ts'
import { Project } from './app.ts'
import { contains, devOut, E2E_FILE, SKIPPED } from './paths.ts'
import { Runtime, type Child, type RuntimeProbe } from './session/runtime.ts'
import { Serve } from './session/serve.ts'
import { Claims, Sessions, type Reloaded } from './session/sessions.ts'
import { TreeWatch, type Watching } from './watch.ts'

const SETTLE_MS = 150
const MARK_MS = 2_000

export interface Places {
  readonly dir: string
  readonly temporary: boolean
}

export interface Target {
  readonly kind: 'app' | 'desktop' | 'lock'
  readonly id: string
}

export interface DevOptions {
  readonly dirs: readonly string[]
  readonly out?: string
  readonly app?: string
  readonly desktop?: string
  readonly headless?: boolean
  readonly verbose?: boolean
  readonly force?: boolean
  readonly lock?: boolean
  readonly test?: boolean
  readonly inspectBackend?: number
  readonly acdert: string
  readonly runtimeFromEnv?: boolean
}

interface Unit {
  pkg: AppPackage
  readonly out: string
  built: Built | null
  served?: Served
  timer?: ReturnType<typeof setTimeout>
  watcher?: Watching
  broken?: Broken
}

interface Broken {
  readonly targets: readonly (string | null)[]
  readonly error: string
}

interface Running {
  child: Child | null
  running: boolean
  stopping: boolean
}

interface Served {
  readonly snapshot: Snapshot
  readonly fixed: readonly string[]
}

export type { RuntimeProbe }

export class DevSession {
  static readonly DEFAULT_DESKTOP = 'dopame'
  static readonly INTERRUPT_MS = 2_000
  static readonly SAME_INTERRUPT_MS = 500
  static readonly REVIVE_MS = 1_000
  static readonly READY_WARN_MS = 10_000
  static readonly CRASHES = 3
  static readonly CRASH_WINDOW_MS = 60_000
  static readonly RECORD = /^\d+\.\d{3} ([EWIDT]) \S+ (\S+): (.*)$/
  static readonly PAGE = 'js'
  static readonly HOST = 'acde_host'
  static readonly PROCESSES: ReadonlySet<string> = new Set(['acde::host::child', 'acde::host::backends'])
  static readonly LIFECYCLE = /^(?:startup: |broker started \(|(?:ended \(.*\)|session \S+), exit -?\d+$)/

  static keeps(line: string): boolean {
    const [, level, target = '', message = ''] = DevSession.RECORD.exec(line) ?? []
    if (level === undefined || level === 'E' || level === 'W' || target === DevSession.PAGE) return true
    if (level !== 'I') return false
    if (target === DevSession.HOST) return !DevSession.LIFECYCLE.test(message)
    return DevSession.PROCESSES.has(target) && message.startsWith('[')
  }

  static quiet(from: Readable, to: Writable, all = false): void {
    const debuggers = new Debuggers()
    createInterface({ input: from, crlfDelay: Infinity }).on('line', (line) => {
      if (all || DevSession.keeps(line)) to.write(`${line}\n`)
      const told = debuggers.heard(line)
      if (told !== null) to.write(`${told}\n`)
    })
  }

  static inspectPort(given: string): number {
    if (given === '') return 0
    const port = /^\d{1,5}$/.test(given) ? Number(given) : NaN
    if (port >= 1 && port <= 65535) return port
    throw new Error(`--inspect-backend=${given}: the port is a number from 1 to 65535 (leave it out for a free port per backend)`)
  }

  static inspectRefusal(port: number | undefined, target: Target): string | null {
    if (port === undefined || port === 0 || target.kind === 'app') return null
    return `--inspect-backend=${port}: one port is for a session of one app; this one runs ${target.kind} ${target.id}, `
      + 'where every app with a backend needs its own: leave out the port (acdev dev --inspect-backend) and each backend gets a free one'
  }

  readonly #units: Unit[]
  readonly #desktop: Unit | string | null
  readonly #app: string | undefined
  readonly #acdert: string
  readonly #runtimeFromEnv: boolean
  #probe: RuntimeProbe | null = null
  readonly #headless: boolean
  readonly #verbose: boolean
  readonly #force: boolean
  readonly #lock: boolean
  readonly #test: boolean
  readonly #inspectBackend: number | undefined
  readonly #endpoint = DevClient.endpoint()
  #link: DevClient | null = null
  readonly #dirty = new Set<Unit>()
  readonly #started = Date.now()
  #building = false
  #shown: string | null = null
  #level: number | null = null
  #reloaded: Reloaded | null = null
  #presses: Promise<void> = Promise.resolve()

  constructor(options: DevOptions) {
    const packages = (options.dirs.length ? options.dirs : ['.']).map((dir) => new AppPackage(dir))
    if (options.out !== undefined && packages.length > 1)
      throw new Error('--out is for one project; with several, each builds into its own directory')
    this.#units = []
    for (const pkg of packages) {
      if (this.#units.some((u) => u.pkg.dir === pkg.dir)) continue
      this.#units.push({ pkg, out: options.out === undefined ? devOut(pkg.dir) : resolve(pkg.dir, options.out), built: null })
    }
    this.#desktop = options.desktop === undefined ? null : this.#desktopOf(options.desktop)
    if (options.app !== undefined && this.multiple) {
      throw new Error(
        '--app picks the window of one project; with several projects or --desktop, every app runs in the desktop',
      )
    }
    this.#app = options.app
    this.#acdert = options.acdert
    this.#runtimeFromEnv = options.runtimeFromEnv === true
    this.#headless = options.headless === true
    this.#verbose = options.verbose === true
    this.#force = options.force === true
    this.#lock = options.lock === true
    if (this.#lock && (options.app !== undefined || this.multiple)) {
      throw new Error('--lock opens the lock page of one desktop project; leave out --app and other projects')
    }
    this.#test = options.test === true
    this.#inspectBackend = options.inspectBackend
  }

  get multiple(): boolean {
    return this.#units.length > 1 || this.#desktop !== null
  }

  static target(built: Built, app: string | undefined): Target {
    if (app !== undefined) {
      if (!built.apps.includes(app)) throw new Error(DevSession.#notApp(app, built.apps))
      return { kind: 'app', id: app }
    }
    const desktop = built.desktops[0]
    if (desktop !== undefined) return { kind: 'desktop', id: desktop }
    const first = built.apps[0]
    if (first === undefined) throw new Error('nothing to run: no desktop and no app')
    return { kind: 'app', id: first }
  }

  static lockTarget(built: Built): Target {
    const desktop = built.desktops[0]
    if (desktop === undefined) throw new Error(`--lock: ${built.dir} has no desktop, so no lock page`)
    return { kind: 'lock', id: desktop }
  }

  static #notApp(app: string, apps: readonly string[]): string {
    const listed = apps.length ? `its apps: ${apps.join(', ')}` : 'it has no apps'
    const pathy = /[\\/]/.test(app) || app === '.' || app === '..' || DevSession.#isDirectory(resolve(app))
    const hint = pathy ? `; give a directory as the first argument: acdev dev ${app}` : ''
    return `--app ${app}: not an app id of this project (${listed}); --app takes an app id${hint}`
  }

  static #isDirectory(path: string): boolean {
    try {
      return statSync(path).isDirectory()
    } catch {
      return false
    }
  }

  #desktopOf(value: string): Unit | string {
    const dir = Sessions.desktopProject(value)
    if (dir === null && Sessions.pathy(value))
      throw new Error(`--desktop ${value}: no project or package there (no package.json or ${Project.CONFIGS[0]})`)
    if (dir === null) {
      if (!/^[\w-]+$/.test(value)) throw new Error(`--desktop ${value}: not a desktop id or a directory`)
      return value
    }
    const pkg = new AppPackage(dir)
    const known = this.#units.find((u) => u.pkg.dir === pkg.dir)
    if (known) return known
    const unit: Unit = { pkg, out: devOut(pkg.dir), built: null }
    this.#units.push(unit)
    return unit
  }

  #plan(): Target {
    const built = this.#units.map((u) => u.built!)
    if (this.#lock) return DevSession.lockTarget(built[0]!)
    if (!this.multiple) return DevSession.target(built[0]!, this.#app)
    const owners = new Map<string, string>()
    for (const unit of this.#units) {
      const ids = [...unit.built!.apps.map((a) => `app ${a}`), ...unit.built!.desktops.map((d) => `desktop ${d}`)]
      for (const id of ids) {
        const other = owners.get(id)
        if (other !== undefined) throw new Error(`${id} is in both ${other} and ${unit.pkg.dir}`)
        owners.set(id, unit.pkg.dir)
      }
    }
    if (typeof this.#desktop === 'string') return { kind: 'desktop', id: this.#desktop }
    if (this.#desktop) {
      const ids = this.#desktop.built!.desktops
      if (ids.length === 1) return { kind: 'desktop', id: ids[0]! }
      const dir = this.#desktop.pkg.dir
      if (ids.length === 0)
        throw new Error(`--desktop ${dir}: it has no desktop (apps ${this.#desktop.built!.apps.join(', ')})`)
      throw new Error(
        `--desktop ${dir} has several desktops (${ids.join(', ')}): pass the directory as a project and --desktop <id>`,
      )
    }
    const desktops = built.flatMap((b) => b.desktops)
    if (desktops.length > 1) throw new Error(`several desktops (${desktops.join(', ')}): pick one with --desktop <id>`)
    return { kind: 'desktop', id: desktops[0] ?? DevSession.DEFAULT_DESKTOP }
  }

  static readonly WINDOW_HINT =
    'if acdev runtime could not open a window here (no display, e.g. over ssh), run acdev dev --headless'

  static runtimeLevel(acdert: string): Promise<RuntimeProbe> {
    return Runtime.level(acdert)
  }

  static refusal(unit: { readonly pkg: AppPackage; readonly built: Built | null }, runtime: number): string | null {
    const level = unit.built?.level ?? null
    if (level === null || level === runtime) return null
    return `${unit.pkg.name}: needs level ${level}, runtime is level ${runtime}`
  }

  async #checkLevels(): Promise<void> {
    if (this.#units.every((u) => u.built?.level === null)) return
    const { level, said, failed } = this.#probe ?? await DevSession.runtimeLevel(this.#acdert)
    this.#level = level
    const refused = this.#units.map((u) => DevSession.refusal(u, level)).filter((r) => r !== null)
    if (refused.length === 0) return
    const told = said ? `says ${JSON.stringify(said)}` : 'printed nothing'
    const why = failed ? `\n${this.#acdert} --version: ${failed} (acdev doctor checks the whole setup)`
      : level === 0 ? `\n${this.#acdert} --version ${told}, no contract level: ` +
        'it is older than contract levels; use an acdev runtime that has them' : ''
    throw new Error(`${refused.join('\n')}${why}`)
  }

  static #refusal(pid: number, dir: string): Error {
    return new Error(`acdev dev ${pid} already runs ${dir}; stop it first (acdev stop --session ${pid}), `
      + 'or pass --force to start another')
  }

  async #claim(): Promise<Claims | null> {
    if (this.#force) return null
    const dirs = this.#units.map((u) => u.pkg.dir)
    const claims = this.#test ? null : await Claims.take(dirs, this.#started)
    if (claims !== null && !(claims instanceof Claims)) throw DevSession.#refusal(claims.pid, claims.dir)
    try {
      const [other] = await Sessions.live(Sessions.running(Sessions.list(), dirs))
      if (!other) return claims
      const dir = other.dirs.find((d) => dirs.some((mine) => Sessions.sameDir(d, mine)))!
      throw DevSession.#refusal(other.pid, dir)
    } catch (error) {
      claims?.release()
      throw error
    }
  }

  async run(): Promise<number> {
    const display = this.#headless ? null : Runtime.noDisplay()
    if (display) throw new Error(`${display}: run acdev dev --headless`)
    this.#probe = await DevSession.runtimeLevel(this.#acdert)
    const old = Runtime.preServeMessage(this.#acdert, this.#probe, this.#runtimeFromEnv)
    if (old) throw new Error(old)
    const claims = await this.#claim()
    try {
      return await this.#run()
    } finally {
      claims?.release()
    }
  }

  get #resilient(): boolean {
    return !this.#headless && !this.#test
  }

  async #run(): Promise<number> {
    for (const unit of this.#units) {
      const sdk = unit.pkg.sdkWarning()
      if (sdk) console.error(`acdev: warning: ${sdk}`)
    }
    await this.#firstBuild()
    const target = this.#plan()
    const refused = DevSession.inspectRefusal(this.#inspectBackend, target)
    if (refused) throw new Error(refused)
    await this.#checkLevels()
    this.#shown = target.kind === 'app' ? null : target.id
    DevClient.prepare(this.#endpoint)
    const watchers: Watching[] = []
    const signals: [NodeJS.Signals, () => void][] = []
    const runtime: Running = { child: null, running: false, stopping: false }
    let places: Places | null = null
    try {
      places = DevSession.places()
      const packageDirs = [...new Set(this.#units.map((u) => u.built!.dir))]
      const what = this.#units.map((u) => `${u.pkg.name} (${u.built!.dir})`).join(', ')
      const headless = this.#headless ? ' (headless)' : ''
      console.log(`acdev: dev ${target.kind} ${target.id}${headless}: ${what}; rebuilding and reloading on change`)
      if (!places.temporary) console.log(`acdev: Documents, Downloads and the other shared places are folders in ${places.dir}; they stay between sessions`)
      const env: NodeJS.ProcessEnv = { ...Serve.env(process.env), ...DevSession.placesEnv(places.dir) }
      const { argv, warnings } = Serve.args({
        target, packageDirs, dev: this.#endpoint, headless: this.#headless, places: places.dir, backendRuntime: Runtime.bun ? 'bun' : 'node',
        ...(this.#inspectBackend !== undefined && { inspectBackend: this.#inspectBackend }),
      }, process.env)
      for (const warning of warnings) console.error(`acdev: warning: ${warning}`)
      let interrupted = 0
      let counted = -Infinity
      signals.push(['SIGINT', () => {
        const now = performance.now()
        if (process.platform !== 'win32' && now - counted < DevSession.SAME_INTERRUPT_MS) return
        counted = now
        interrupted++
        runtime.stopping = true
        if (process.platform !== 'win32') runtime.child?.kill(interrupted > 1 ? 'SIGKILL' : 'SIGTERM')
        else if (interrupted > 1) runtime.child?.kill()
        else setTimeout(() => runtime.child?.kill(), DevSession.INTERRUPT_MS).unref()
      }])
      if (process.platform !== 'win32') {
        for (const signal of ['SIGTERM', 'SIGHUP'] as const) {
          signals.push([signal, () => {
            runtime.stopping = true
            runtime.child?.kill(signal)
          }])
        }
      }
      for (const [signal, handler] of signals) process.on(signal, handler)
      const crashes: number[] = []
      for (let first = true; ; first = false) {
        const started = this.#spawn(argv, env, runtime)
        this.#link = await this.#reach(started)
        if (!this.#link && first) {
          const code = await started.exited
          if (code !== 0)
            console.error(`acdev: acdev-win exited (${code}) before it was ready; ` +
              'acdev doctor checks the runtime, the GPU and this setup')
          this.#hint(code)
          return code
        }
        if (this.#link) {
          this.#link.onEvent = (message) => this.#event(message)
          this.#link.send({ type: 'hello', role: 'dev' })
          for (const unit of this.#units) {
            if (unit.broken) this.#tell(DevSession.buildMessages(unit.broken.targets, unit.broken.error))
          }
          this.#publish()
        }
        if (first) {
          for (const unit of this.#units) {
            const skip = (dir: string) => DevSession.#skipped(unit, basename(dir), dir) || DevSession.output(unit.out, dir)
            unit.watcher = TreeWatch.start(unit.pkg.dir, skip, (file) => this.#changed(unit, file))
          }
          watchers.push(...this.#units.map((u) => u.watcher!))
        }
        const code = await started.exited
        this.#link?.close()
        this.#link = null
        if (!this.#revives(code, runtime.stopping, crashes)) {
          this.#hint(code)
          return code
        }
        console.error(`acdev: acdev runtime exited (${code}); starting it again (acdev dev keeps a window session running)`)
        await new Promise((done) => setTimeout(done, DevSession.REVIVE_MS))
        if (runtime.stopping) return code
        DevClient.prepare(this.#endpoint)
      }
    } finally {
      if (runtime.running) runtime.child?.kill('SIGTERM')
      for (const [signal, handler] of signals) process.off(signal, handler)
      for (const watcher of watchers) watcher.close()
      for (const unit of this.#units) clearTimeout(unit.timer)
      Sessions.remove(process.pid)
      this.#link?.close()
      this.#link = null
      if (process.platform !== 'win32') rmSync(this.#endpoint, { force: true })
      if (places?.temporary) rmSync(places.dir, { recursive: true, force: true })
    }
  }

  static readonly PLACES = { desktop: 'DESKTOP', documents: 'DOCUMENTS', downloads: 'DOWNLOAD', music: 'MUSIC', pictures: 'PICTURES', videos: 'VIDEOS' }

  static places(env: NodeJS.ProcessEnv = process.env): Places {
    const temporary = env['ACDE_STORAGE'] === ''
    const data = env['XDG_DATA_HOME']
    const dir = temporary
      ? mkdtempSync(join(tmpdir(), 'acdev-places-'))
      : join(data && isAbsolute(data) ? data : join(env['HOME'] || homedir(), '.local', 'share'), 'acdev', 'places')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') chmodSync(dir, 0o700)
    for (const name of Object.keys(DevSession.PLACES)) mkdirSync(join(dir, name), { recursive: true })
    return { dir, temporary }
  }

  static placesEnv(dir: string): Record<string, string> {
    const env: Record<string, string> = {}
    for (const [name, key] of Object.entries(DevSession.PLACES)) env[`XDG_${key}_DIR`] = join(dir, name)
    return env
  }

  #spawn(argv: readonly string[], env: NodeJS.ProcessEnv, runtime: Running): Child {
    const piped = !this.#verbose || this.#inspectBackend !== undefined
    const stdio: StdioOptions = ['inherit', 'inherit', piped ? 'pipe' : 'inherit', 'pipe']
    const started = Runtime.spawn([this.#acdert, ...argv], { env, stdio })
    if (piped) DevSession.quiet(started.process.stderr!, process.stderr, this.#verbose)
    runtime.child = started
    runtime.running = true
    void started.exited.finally(() => {
      if (runtime.child === started) runtime.running = false
    })
    return started
  }

  async #reach(started: Child): Promise<DevClient | null> {
    const control = started.process.stdio[Serve.CONTROL_FD] as Readable | null | undefined
    if (!control) return null
    const late = setTimeout(() => console.error(`acdev: acdev-win has not said it is ready after ${DevSession.READY_WARN_MS / 1000} s`),
      DevSession.READY_WARN_MS)
    const said = await Serve.ready(control).finally(() => clearTimeout(late))
    if (!said) return null
    if (!said.ready) {
      console.error(`acdev: acdev-win: ${said.error}`)
      return null
    }
    try {
      return await DevClient.connect(said.dev ?? this.#endpoint)
    } catch (error) {
      console.error(`acdev: acdev-win is ready, but its dev channel ${said.dev ?? this.#endpoint} does not answer: ${(error as Error).message}`)
      return null
    }
  }

  #revives(code: number, stopping: boolean, crashes: number[]): boolean {
    if (!this.#resilient || stopping || code === 0) return false
    const now = performance.now()
    crashes.push(now)
    while (crashes.length && now - crashes[0]! > DevSession.CRASH_WINDOW_MS) crashes.shift()
    if (crashes.length <= DevSession.CRASHES) return true
    const within = DevSession.CRASH_WINDOW_MS / 1000
    console.error(`acdev: acdev runtime exited ${crashes.length} times within ${within} s; giving up`)
    return false
  }

  async #firstBuild(): Promise<void> {
    for (;;) {
      try {
        for (const unit of this.#units) {
          unit.built = await unit.pkg.build(unit.out, { dev: true })
          DevSession.#warnUnhandled(unit.built)
          unit.served = DevSession.#served(unit.pkg, unit.built)
        }
        return
      } catch (error) {
        if (!this.#resilient) throw error
        const message = error instanceof Error ? error.message : String(error)
        console.error(`acdev: build failed: ${message}\nacdev: waiting for a change to build again`)
        await this.#nextChange()
      }
    }
  }

  static #warnUnhandled(built: Built): void {
    for (const line of unhandledActions(built.dir)) console.error(`acdev: warning: ${line}`)
  }

  async #nextChange(): Promise<void> {
    const watchers: Watching[] = []
    try {
      await new Promise<void>((done) => {
        let timer: ReturnType<typeof setTimeout> | undefined
        for (const unit of this.#units) {
          const skip = (dir: string) => DevSession.#skipped(unit, basename(dir), dir) || DevSession.output(unit.out, dir)
          watchers.push(TreeWatch.start(unit.pkg.dir, skip, (file) => {
            const path = resolve(unit.pkg.dir, file)
            const skipped = file.split(/[\\/]/).some((part) => DevSession.#skipped(unit, part, path))
            if (skipped || DevSession.output(unit.out, path)) return
            clearTimeout(timer)
            timer = setTimeout(done, SETTLE_MS)
          }))
        }
      })
    } finally {
      for (const watcher of watchers) watcher.close()
    }
  }

  #event(message: Message): void {
    if (message['event'] === 'devtools') this.#presses = this.#presses.then(() => this.#devtools(message))
  }

  /**
   * F12 in a host window: open DevTools on the page acdert names, as acde devtools <page> does. Presses run one after
   * another, so a second press finds the window the first opened and brings it to the front.
   */
  async #devtools(message: Message): Promise<void> {
    const link = this.#link
    const web = message['web']
    if (!link || typeof web !== 'string') return
    try {
      const endpoint = Devtools.endpoint(await link.request('devtools'))
      const wanted = [web, ...(Number.isInteger(message['window']) ? [String(message['window'])] : [])]
      const target = Devtools.pick(await Devtools.targets(endpoint), wanted, web)
      await Devtools.present(target, endpoint, { address: 'fallback' })
    } catch (error) {
      console.error(`acdev: F12: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  #hint(code: number): void {
    if (!this.#headless && code !== 0 && code < 128) console.error(`acdev: ${DevSession.WINDOW_HINT}`)
  }

  #publish(): void {
    try {
      Sessions.write({
        pid: process.pid,
        endpoint: this.#endpoint,
        dirs: this.#units.map((u) => u.pkg.dir),
        apps: [...new Set(this.#units.flatMap((u) => u.built?.apps ?? []))],
        desktop: this.#shown,
        headless: this.#headless,
        ...(this.#test && { test: true }),
        options: {
          desktop: this.#desktop === null || typeof this.#desktop === 'string' ? this.#desktop : this.#desktop.pkg.dir,
          app: this.#app ?? null,
        },
        started: this.#started,
        ...(this.#reloaded && { reloaded: this.#reloaded }),
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      console.error(`acdev: acdev webs / eval / shot / inspect / act will not find this session: ${reason}`)
    }
  }

  #changed(unit: Unit, file: string | null): void {
    if (file === null) return
    const path = resolve(unit.pkg.dir, file)
    if (file.split(/[\\/]/).some((part) => DevSession.#skipped(unit, part, path)) || E2E_FILE.test(file)) return
    if (DevSession.#directory(path)) return
    if (DevSession.output(unit.out, path)) return
    const nested = (other: Unit) =>
      other !== unit && contains(unit.pkg.dir, other.pkg.dir) && contains(other.pkg.dir, path)
    if (this.#units.some(nested)) return
    clearTimeout(unit.timer)
    unit.timer = setTimeout(() => {
      this.#dirty.add(unit)
      void this.#drain()
    }, SETTLE_MS)
  }

  static output(out: string, path: string): boolean {
    return contains(out, path) || contains(Project.stage(out), path)
  }

  static reload(pkg: AppPackage, before: Served | undefined, after: Served | undefined): Reload {
    if (!before || !after) return 'full'
    const reload = Changes.reload(before.snapshot, after.snapshot, after.fixed)
    return reload === 'none' && !pkg.manifest ? 'full' : reload
  }

  static backendChanged(before: Served | undefined, after: Served | undefined): boolean {
    if (!before || !after) return true
    return Changes.touches(before.snapshot, after.snapshot, [...before.fixed, ...after.fixed])
  }

  static #served(pkg: AppPackage, built: Built): Served | undefined {
    try {
      const manifest = pkg.manifest
        ?? (JSON.parse(readFileSync(join(built.dir, 'package.json'), 'utf8')) as { acde: PackageManifest }).acde
      const { roots, fixed } = Changes.served(built.dir, manifest, !pkg.manifest)
      return { snapshot: Changes.snapshot(built.dir, roots), fixed }
    } catch {
      return undefined
    }
  }

  static #skipped(unit: Unit, name: string, path: string): boolean {
    if (Changes.IGNORED.has(name)) return true
    if (!SKIPPED.has(name)) return false
    const manifest = unit.pkg.manifest
    if (!manifest) return true
    const { roots } = Changes.served(unit.pkg.dir, manifest, false)
    return !roots.some((root) => contains(join(unit.pkg.dir, root), path))
  }

  async #marks(): Promise<Reloaded | null> {
    const link = this.#link
    if (!link) return null
    const next = async (op: string) => {
      const page = (await link.request(op, { limit: 1 })) as { next?: unknown } | null
      return typeof page?.next === 'number' ? page.next : 0
    }
    const asked = Promise.all([next('console'), next('network')])
      .then(([logs, requests]) => ({ console: logs, network: requests }), () => null)
    return await Promise.race([asked, new Promise<null>((done) => setTimeout(() => done(null), MARK_MS).unref())])
  }

  static #directory(path: string): boolean {
    try {
      return statSync(path).isDirectory()
    } catch {
      return false
    }
  }

  async #drain(): Promise<void> {
    if (this.#building) return
    this.#building = true
    try {
      for (let unit = this.#next(); unit; unit = this.#next()) await this.#rebuild(unit)
    } finally {
      this.#building = false
    }
  }

  #next(): Unit | undefined {
    const unit = this.#dirty.values().next().value
    if (unit) this.#dirty.delete(unit)
    return unit
  }

  static buildTargets(built: Built | null, shown: string | null): (string | null)[] {
    if (!built) return []
    return [...built.apps, ...(shown !== null && built.desktops.includes(shown) ? [null] : [])]
  }

  static buildMessages(targets: readonly (string | null)[], error: string | null): Message[] {
    const result = error === null ? { ok: true } : { ok: false, error }
    return targets.map((app) => ({ type: 'build', ...(app !== null && { app }), ...result }))
  }

  static buildError(error: unknown): string {
    return stripVTControlCharacters(error instanceof Error ? error.message : String(error))
  }

  #tell(messages: readonly Message[]): void {
    for (const message of messages) this.#link?.send(message)
  }

  #fixed(unit: Unit): void {
    const broken = unit.broken
    if (!broken) return
    unit.broken = undefined
    this.#tell(DevSession.buildMessages(broken.targets, null))
  }

  #broke(unit: Unit, error: string): void {
    const targets = unit.broken?.targets ?? DevSession.buildTargets(unit.built, this.#shown)
    unit.broken = { targets, error }
    this.#tell(DevSession.buildMessages(targets, error))
  }

  async #rebuild(unit: Unit): Promise<void> {
    const started = performance.now()
    const who = this.#units.length > 1 ? `${unit.pkg.name}: ` : ''
    try {
      unit.pkg = new AppPackage(unit.pkg.dir)
      const built = await unit.pkg.build(unit.out, { dev: true })
      const refused = this.#level === null ? null : DevSession.refusal({ pkg: unit.pkg, built }, this.#level)
      if (refused) throw new Error(refused)
      unit.built = built
      DevSession.#warnUnhandled(built)
      this.#fixed(unit)
      const served = DevSession.#served(unit.pkg, built)
      const reload = DevSession.reload(unit.pkg, unit.served, served)
      const backend = DevSession.backendChanged(unit.served, served)
      unit.served = served
      const took = `${who}rebuilt (${Math.round(performance.now() - started)} ms)`
      if (reload === 'none') {
        console.log(`acdev: ${took}; nothing the runtime loads changed, so no reload`)
        return
      }
      console.log(`acdev: ${took}, ${reload === 'hot' ? 'swapping its styles and scripts in place' : 'reloading'}`)
      this.#reloaded = (await this.#marks()) ?? this.#reloaded
      const hot = reload === 'hot' ? { hot: true } : {}
      const kept = backend ? {} : { backend: false }
      for (const app of built.apps) this.#link?.send({ type: 'reload', app, ...hot, ...kept })
      if (this.#shown !== null && built.desktops.includes(this.#shown)) this.#link?.send({ type: 'reload', ...hot })
      if (this.#link) this.#publish()
    } catch (error) {
      console.error(`acdev: ${who}build failed: ${error instanceof Error ? error.message : String(error)}`)
      this.#broke(unit, DevSession.buildError(error))
    }
  }
}

export class Debuggers {
  static readonly BACKEND = /^\[(.+)#backend\] (.*)$/
  static readonly NODE = /^Debugger listening on (ws:\/\/\S+)$/
  static readonly SOCKET = /^ws:\/\/\S+$/
  static readonly BUN = /^https:\/\/debug\.bun\.sh\/#\S+$/
  readonly #sockets = new Map<string, string>()

  heard(line: string): string | null {
    const [, , target = '', message = ''] = DevSession.RECORD.exec(line) ?? []
    if (!DevSession.PROCESSES.has(target)) return null
    const [, app, said = ''] = Debuggers.BACKEND.exec(message) ?? []
    if (app === undefined) return null
    const text = said.trim()
    const node = Debuggers.NODE.exec(text)?.[1]
    if (node) {
      const at = new URL(node).host
      return `acdev: ${app} backend: debugger at ${node} (Node, Chrome DevTools protocol; in chrome://inspect, Configure ${at})`
    }
    if (Debuggers.SOCKET.test(text)) this.#sockets.set(app, text)
    if (!Debuggers.BUN.test(text)) return null
    const socket = this.#sockets.get(app)
    const at = socket ? ` (Bun, WebKit inspector protocol at ${socket})` : ' (Bun, WebKit inspector protocol)'
    return `acdev: ${app} backend: debugger at ${text}${at}`
  }
}
