import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import type { Readable } from 'node:stream'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { API_LEVEL } from './manifest/index.ts'
import { BUN_MINIMUM, cliFile, cliRuntime, NODE_MINIMUM, packageRoot, runtimes, which } from 'acde/launcher'
import { Binaries, Finder, type Checked, type Probed } from './binaries/index.ts'
import { Agents } from './agents.ts'
import { Color, type Palette } from './color.ts'
import { Project } from './app.ts'
import { Creator } from './create.ts'
import { Help } from './help.ts'
import type { PermissionPrompt } from './driver/acde.ts'
import { Sdk } from './sdk.ts'
import { Acde } from './driver/acde.ts'
import { AppPackage } from './package.ts'
import { up } from './paths.ts'
import { PackageManager } from './pm.ts'
import { Runtime, type SpawnOptions } from './session/runtime.ts'
import { Serve, type Ready } from './session/serve.ts'
import { Sessions, type Session } from './session/sessions.ts'
import { Skills } from './skills.ts'
import { Versions } from './versions.ts'

export type Status = 'ok' | 'warn' | 'error' | 'skip'

export type RepairAction = 'sessions-dir' | 'stop' | 'dependencies' | 'skill' | 'gitignore'

export interface Repair {
  readonly action: RepairAction
  readonly target: string
  readonly ask: boolean
  readonly does: string
}

export interface Check {
  readonly id: string
  readonly title: string
  readonly status: Status
  readonly summary: string
  readonly fix?: string
  readonly repair?: Repair
}

export type Output = 'inherit' | 'stderr' | 'capture'

export interface Fixed {
  readonly repair: Repair
  readonly result: 'fixed' | 'failed' | 'skipped'
  readonly said: string
}

export interface FixOptions {
  readonly yes: boolean
  readonly output: Output
  readonly say: (line: string) => void
  readonly confirm: ((repair: Repair) => Promise<boolean>) | null
  readonly allowing: string
}

export interface DoctorOptions {
  readonly dir?: string
  readonly online?: boolean
  readonly acdevWin?: string
  readonly acdevVm?: string
}

type Available = Readonly<Record<'bun' | 'node', string | null>>

export class Doctor {
  static readonly REGISTRY = 'https://registry.npmjs.org'
  static readonly RUNTIME_MS = 60_000
  static readonly SESSION_MS = 3_000
  static readonly ONLINE_MS = 5_000
  static readonly ACDE_MS = 60_000
  static readonly INSTALL_MS = 15 * 60_000
  static readonly KEEP_LINES = 20
  static readonly ANSWER = 'acde allow (or acde deny): approving is the user\'s decision'
  static readonly PLATFORMS: Readonly<Record<string, string>> = { darwin: 'macos', win32: 'windows', linux: 'linux' }
  static readonly STATUSES: readonly Status[] = ['ok', 'warn', 'error', 'skip']

  static async run(options: DoctorOptions = {}): Promise<Check[]> {
    const win = await Binaries.probe('acdev-win', options.acdevWin)
    const vm = await Binaries.probe('acdev-vm', options.acdevVm)
    const available = runtimes()
    return [
      Doctor.acde(),
      Doctor.onPath(),
      Doctor.runtimes(available),
      Doctor.binary(win),
      Doctor.binary(vm),
      win.checked ? Doctor.contract(win.checked) : Doctor.skip('contract', 'contract level', 'needs an acdev-win that runs'),
      ...(win.checked ? await Doctor.selfCheck(win.checked.path)
        : [Doctor.skip('runtime.gpu', 'gpu', 'needs an acdev-win that runs')]),
      ...(await Doctor.sessions()),
      ...Doctor.project(resolve(options.dir ?? '.'), options.dir !== undefined, available),
      Doctor.skill(),
      ...(options.online ? [await Doctor.latest()] : []),
    ]
  }

  static failed(checks: readonly Check[]): boolean {
    return checks.some((check) => check.status === 'error')
  }

  static format(checks: readonly Check[], c: Palette = Color.palette(), width = Help.terminal()): string {
    const lines: string[] = []
    const paint = { ok: c.ok, warn: c.warn, error: c.error, skip: c.dim }
    const indent = ''.padEnd(7)
    for (const check of checks) {
      const status = `${paint[check.status](check.status.padEnd(6))} `
      lines.push(...Help.block(Help.unbroken(`${check.title}: ${check.summary}`), width, indent, status))
      if (check.fix) lines.push(`${indent}fix: ${check.fix}`)
    }
    const count = (status: Status) => checks.filter((check) => check.status === status).length
    const [errors, warnings] = [count('error'), count('warn')]
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
    const label = (errors > 0 ? c.error : warnings > 0 ? c.warn : c.ok)('acde doctor:')
    if (errors > 0) lines.push(`${label} ${plural(errors, 'error')}, ${plural(warnings, 'warning')}`)
    else if (warnings > 0) lines.push(`${label} no errors, ${plural(warnings, 'warning')}`)
    else lines.push(`${label} everything acde needs is here`)
    return lines.join('\n')
  }

  static json(checks: readonly Check[], fixed?: readonly Fixed[]): string {
    return JSON.stringify({ ok: !Doctor.failed(checks), ...(fixed && { fixed }), checks }, null, 2)
  }

  static acde(): Check {
    const runtime = Runtime.bun ? `Bun ${process.versions['bun']}` : `Node.js ${process.versions.node}`
    return Doctor.ok('acde', 'acde', `${Versions.acde()} on ${runtime} (${Doctor.home()})`)
  }

  static onPath(env: NodeJS.ProcessEnv = process.env): Check {
    const home = Doctor.home()
    const found = which('acde', env)
    if (!found) return Doctor.warn('path', 'PATH', `no acde on PATH (this one is in ${home})`, Doctor.pathFix(home))
    if (Doctor.runs(found, home))
      return Doctor.ok('path', 'PATH', `acde on PATH is this one (${found})`)
    return Doctor.warn('path', 'PATH', `acde on PATH is another one (${found}), not this one (${home})`,
      'remove the other acde from PATH, or put this one first')
  }

  static runtimes(available: Available): Check {
    const { bun, node } = available
    const bunText = bun ? `Bun ${BUN_MINIMUM.join('.')}+ at ${bun}` : `no Bun ${BUN_MINIMUM.join('.')}+ on PATH`
    const nodeText = node ? `Node.js ${NODE_MINIMUM.join('.')}+ at ${node}` : `no Node.js ${NODE_MINIMUM.join('.')}+ on PATH`
    const summary = `${bunText}; ${nodeText}`
    if (!bun) return Doctor.warn('runtimes', 'Bun and Node.js', `${summary}: acde test and projects that use bun need Bun`,
      'install Bun (https://bun.sh)')
    return Doctor.ok('runtimes', 'Bun and Node.js', summary)
  }

  static binary(probed: Probed): Check {
    const { kind } = probed.found
    const { found, checked, problem } = probed
    if (!checked && kind === 'acdev-vm' && found.path === null && found.source === 'package')
      return Doctor.skip(kind, kind, `${problem!.reason}; only acde vm uses it (to add it: ${problem!.fix})`)
    if (!checked) return Doctor.error(kind, kind, problem!.reason, problem!.fix)
    const source = checked.source === 'argument' ? `given by ${checked.from}` : `from the package ${checked.from}`
    return Doctor.ok(kind, kind, `${checked.version}, contract level ${checked.level} (min ${checked.minLevel}), protocol `
      + `${checked.protocol}, ${source} (${checked.path})`)
  }

  static contract(checked: Checked): Check {
    const runs = checked.minLevel === checked.level ? `level ${checked.level}` : `levels ${checked.minLevel}–${checked.level}`
    const summary = `acde builds level ${API_LEVEL} apps; acdev-win ${checked.version} runs ${runs}`
    if (API_LEVEL < checked.minLevel || API_LEVEL > checked.level) {
      return Doctor.error('contract', 'contract level', `${summary}: acde dev refuses to start it`,
        `use the acdev-win of acde ${Versions.acde()}`)
    }
    return Doctor.ok('contract', 'contract level', `${summary} (acde ${Versions.acde()}, SDK ${Versions.sdk()})`)
  }

  static async selfCheck(acdevWin: string): Promise<Check[]> {
    return [...Doctor.display(), await Doctor.gpu(acdevWin)]
  }

  static display(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Check[] {
    if (platform !== 'linux') return []
    if (Runtime.noDisplay(env, platform)) {
      return [Doctor.warn('runtime.display', 'display', 'neither WAYLAND_DISPLAY nor DISPLAY is set, so acde dev cannot open a host '
        + 'window here', 'run acde dev --headless, or run it inside a graphical session')]
    }
    const place = env['WAYLAND_DISPLAY'] ? `WAYLAND_DISPLAY=${env['WAYLAND_DISPLAY']}` : `DISPLAY=${env['DISPLAY']}`
    return [Doctor.ok('runtime.display', 'display', `host windows can open here (${place})`)]
  }

  static readonly GPU_APIS: Readonly<Record<string, string>> = { metal: 'Metal', vulkan: 'Vulkan', dx12: 'Direct3D 12', gl: 'OpenGL' }
  static readonly GPU_KINDS: Readonly<Record<string, string>> = {
    IntegratedGpu: 'integrated GPU', DiscreteGpu: 'discrete GPU', VirtualGpu: 'virtual GPU', Cpu: 'CPU', Other: 'GPU',
  }

  static readonly FULL_TIER = 'WebGPU features'
  static readonly FLOOR_TIER = "vello's minimum limits"
  static readonly CPU_SAYS = 'a software adapter: acdev-win draws pages here, but on the CPU, so animation is slow'
  static readonly CPU_FIX = 'for smooth animation, run on a machine with a GPU and its driver (on Linux its Vulkan driver); '
    + 'acde dev, acde shot and acde test work here'
  static readonly LEGACY_CPU_SAYS = 'a software adapter: pages render on the CPU and animate slowly; this acdev-win does not report '
    + 'whether its renderer fits the device, so a white preview here may be the machine'
  static readonly LEGACY_CPU_FIX = `use the acdev-win of acde ${Versions.acde()}, which reports it, or install the GPU's driver `
    + '(on Linux its Vulkan driver)'
  static readonly WSL_FIX = 'on WSL, WGPU_ALLOW_UNDERLYING_NONCOMPLIANT_ADAPTER=1 uses the GPU through Dozen (Vulkan on Direct3D 12, not a conformant driver)'
  static readonly NOT_READY_FIX = 'update the GPU driver (on Linux its Vulkan driver), or run on a machine with a GPU'

  static async gpu(acdevWin: string, timeout = Doctor.RUNTIME_MS): Promise<Check> {
    const { argv } = Serve.args({ target: null, headless: true }, process.env)
    const child = Runtime.spawn([acdevWin, ...argv], { env: Serve.env(process.env), stdio: ['ignore', 'ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.process.stderr!.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk))
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), timeout)))
    try {
      const control = child.process.stdio[Serve.CONTROL_FD] as Readable
      const said = await Promise.race([Serve.ready(control), late])
      if (said === 'late') {
        return Doctor.error('runtime.gpu', 'gpu', `acdev-win serve --headless did not say it was ready within ${timeout / 1000} s`,
          'update the GPU driver, or restart the machine if the GPU hangs')
      }
      if (said === null) {
        const code = await child.exited.catch(() => null)
        const last = stderr.trim().split(/\r?\n/).at(-1)
        return Doctor.error('runtime.gpu', 'gpu', `acdev-win serve --headless exited (${code}) before it was ready${last ? `: ${last}` : ''}`)
      }
      if (!said.ready) return Doctor.error('runtime.gpu', 'gpu', said.error, Doctor.NOT_READY_FIX)
      return Doctor.gpuCheck(said)
    } finally {
      clearTimeout(timer)
      Runtime.killTree(child)
      await Promise.race([child.exited.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, Runtime.KILL_MS))])
    }
  }

  static gpuCheck(ready: Ready, wsl = Doctor.wsl()): Check {
    const { gpu } = ready
    const api = Doctor.GPU_APIS[gpu.backend] ?? gpu.backend
    const kind = Doctor.GPU_KINDS[gpu.type] ?? 'GPU'
    const driver = [gpu.driver, gpu.driverInfo].filter(Boolean).join(' ')
    const name = `${gpu.name} (${api}, ${kind}${driver ? `, driver ${driver}` : ''})`
    const reports = gpu.tier !== undefined
    const less = gpu.tier === Doctor.FLOOR_TIER ? "none of the adapter's optional features and only the lowest limits"
      : "none of the adapter's optional features"
    const tier = gpu.tier && gpu.tier !== Doctor.FULL_TIER ? ` (its device opened with ${gpu.tier}, so WebGPU pages get ${less})` : ''
    if (!(gpu.cpu ?? gpu.type === 'Cpu')) {
      return Doctor.ok('runtime.gpu', 'gpu', reports ? `${name}: acdev-win draws pages on it${tier}` : `${name}: acdev-win serve started on it`)
    }
    if (!reports) return Doctor.warn('runtime.gpu', 'gpu', `${name}: ${Doctor.LEGACY_CPU_SAYS}`, wsl ? Doctor.WSL_FIX : Doctor.LEGACY_CPU_FIX)
    return Doctor.warn('runtime.gpu', 'gpu', `${name}: ${Doctor.CPU_SAYS}${tier}`, wsl ? Doctor.WSL_FIX : Doctor.CPU_FIX)
  }

  static wsl(): boolean {
    try {
      return readFileSync('/proc/sys/kernel/osrelease', 'utf8').toLowerCase().includes('microsoft')
    } catch {
      return false
    }
  }

  static async sessions(): Promise<Check[]> {
    const dir = Sessions.dir()
    const problem = Sessions.problem(dir)
    if (problem) {
      const info = lstatSync(dir)
      const replaceable = info.isSymbolicLink() || !info.isDirectory()
      const failing = Doctor.error('sessions', 'acde dev sessions', problem, `remove ${dir}`)
      return [replaceable ? Doctor.mend(failing, { action: 'sessions-dir', target: dir, ask: false,
        does: `remove ${dir}, which is not a plain directory, and make it again` }) : failing]
    }
    const running = Sessions.list(dir)
    if (running.length === 0) return [Doctor.ok('sessions', 'acde dev sessions', 'none running')]
    const checks = [Doctor.ok('sessions', 'acde dev sessions', `${running.length} running: ` +
      running.map((session) => Sessions.describe(session)).join('; '))]
    for (const session of running) checks.push(...(await Doctor.waiting(session)))
    return checks
  }

  static async waiting(session: Session): Promise<Check[]> {
    let prompts: readonly PermissionPrompt[]
    try {
      prompts = await Doctor.#within(Doctor.#pending(session), Doctor.SESSION_MS)
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      const stuck = Doctor.warn('sessions', 'acde dev sessions', `acde dev ${session.pid} does not answer: ${why}`,
        `acde stop --session ${session.pid}`)
      return [Doctor.mend(stuck, { action: 'stop', target: String(session.pid), ask: true,
        does: `stop acde dev ${session.pid}, which does not answer (acde stop --session ${session.pid})` })]
    }
    return prompts.map((prompt) => Doctor.warn('approval', 'approval', `${prompt.app} waits for approval of ${prompt.capability} ` +
      `in acde dev ${session.pid}, so its getUserMedia waits until the prompt is answered`, Doctor.ANSWER))
  }

  static project(dir: string, named: boolean, available: Available): Check[] {
    if (named && !existsSync(dir)) {
      return [Doctor.error('project', 'project', `${dir} does not exist: pass the directory of an acde project, `
        + 'or leave it out to check this machine only')]
    }
    if (!Doctor.isProject(dir)) {
      const summary = `no acde project in ${dir} (no ${Project.CONFIGS[0]}, no acde field in package.json)`
      return [named ? Doctor.error('project', 'project', summary)
        : Doctor.skip('project', 'project', `${summary}: run acde doctor in a project, or pass its directory, to check it too`)]
    }
    const pkg = new AppPackage(dir)
    const fix = Doctor.sdkFix(dir, named)
    const deps = Doctor.dependencies(dir, available, fix)
    const checks = [Doctor.findings(pkg, deps?.fix === fix, fix)]
    const platform = Doctor.PLATFORMS[process.platform]
    if (platform) checks.push(Doctor.platform(pkg, platform))
    if (deps) checks.push(deps)
    const ignored = Doctor.ignored(dir)
    if (ignored) checks.push(ignored)
    return checks
  }

  static isProject(dir: string): boolean {
    if (Project.CONFIGS.some((name) => existsSync(join(dir, name)))) return true
    const manifest = Doctor.#json(join(dir, 'package.json'))
    return manifest !== null && typeof manifest['acde'] === 'object' && manifest['acde'] !== null
  }

  static findings(pkg: AppPackage, sdkElsewhere = false, sdkFix = Doctor.SDK_FIX): Check {
    let errors: readonly string[]
    let warnings: readonly string[]
    let sdk: string | null = null
    try {
      ;({ errors, warnings } = pkg.check())
      sdk = pkg.sdkWarning()
    } catch (error) {
      errors = [error instanceof Error ? error.message : String(error)]
      warnings = []
    }
    if (sdk !== null && sdkElsewhere) warnings = warnings.filter((warning) => warning !== sdk)
    else if (sdk !== null && errors.length === 0 && warnings.length === 1 && warnings[0] === sdk)
      return Doctor.warn('project', 'project', `${pkg.name}: ${sdk}`, sdkFix)
    const more = (list: readonly string[]) => (list.length > 1 ? ` (and ${list.length - 1} more)` : '')
    if (errors.length > 0) return Doctor.error('project', 'project', `${pkg.name}: ${errors[0]}${more(errors)}`, 'acde check lists them')
    if (warnings.length > 0) return Doctor.warn('project', 'project', `${pkg.name}: ${warnings[0]}${more(warnings)}`, 'acde check lists them')
    return Doctor.ok('project', 'project', `${pkg.name}, ${pkg.kind}: acde check finds nothing wrong`)
  }

  static platform(pkg: AppPackage, platform: string): Check {
    let report: ReturnType<AppPackage['platform']>
    try {
      report = pkg.platform(platform)
    } catch (error) {
      return Doctor.skip('platform', 'platform', error instanceof Error ? error.message : String(error))
    }
    const notes = report.notes.length > 0 ? `; ${report.notes.join('; ')}` : ''
    if (report.errors.length > 0) {
      return Doctor.error('platform', 'platform', `${report.errors.join('; ')}${notes}`,
        'list the capability under optional in acde.config.jsonc, or run the app on a platform that has it')
    }
    return Doctor.ok('platform', 'platform', `${platform} (${report.modes.join(', ')}) has every required capability${notes}`)
  }

  static dependencies(dir: string, available: Available, sdkFix = Doctor.SDK_FIX): Check | null {
    const manifest = Doctor.#json(join(dir, 'package.json'))
    if (!manifest) return null
    let pm: PackageManager
    try {
      pm = PackageManager.of(dir)
    } catch (error) {
      return Doctor.error('dependencies', 'dependencies', error instanceof Error ? error.message : String(error),
        'make that package.json valid JSON')
    }
    const declared = { ...Doctor.#record(manifest['dependencies']), ...Doctor.#record(manifest['devDependencies']) }
    const runtime = pm.runtime === 'bun' ? `Bun ${BUN_MINIMUM.join('.')}+` : `Node.js ${NODE_MINIMUM.join('.')}+`
    if (!available[pm.runtime]) {
      return Doctor.warn('dependencies', 'dependencies', `this project uses ${pm.name}, so it runs on ${runtime}, which is not on ` +
        `PATH: acde builds it on ${Runtime.bun ? 'Bun' : 'Node.js'} instead`,
        pm.runtime === 'bun' ? 'install Bun (https://bun.sh)' : 'install Node.js (https://nodejs.org)')
    }
    const sdkCheck = Doctor.#sdk(dir, manifest, sdkFix)
    if (sdkCheck) return sdkCheck
    const missing = Object.keys(declared).filter((name) => Doctor.installedPackage(dir, name) === null)
    if (missing.length > 0) {
      const named = missing.length > 3 ? `${missing.slice(0, 3).join(', ')} and ${missing.length - 3} more` : missing.join(', ')
      return Doctor.mend(Doctor.warn('dependencies', 'dependencies', `not installed: ${named}`, `${pm.name} install`),
        { action: 'dependencies', target: dir, ask: true, does: `install the project's dependencies (${pm.name} install in ${dir})` })
    }
    const apiAt = Doctor.installedPackage(dir, '@acde/api')
    const api = apiAt === null ? null : Doctor.#json(apiAt)
    const theirs = typeof api?.['version'] === 'string' ? api['version'] : null
    const sdkText = theirs ? `, @acde/api ${theirs}` : ''
    return Doctor.ok('dependencies', 'dependencies', `installed with ${pm.name} (runs on ${runtime})${sdkText}`)
  }

  static #sdk(dir: string, manifest: Readonly<Record<string, unknown>>, fix: string): Check | null {
    const sdk = Versions.sdk()
    if (sdk === 'unknown') return null
    const state = Sdk.state(dir, manifest)
    if (state.spec === null) return null
    const apiAt = Doctor.installedPackage(dir, Sdk.NAME)
    const api = apiAt === null ? null : Doctor.#json(apiAt)
    const installed = typeof api?.['version'] === 'string' ? api['version'] : null
    const named = state.version
    if ((named === null || named === sdk) && (installed === null || installed === sdk)) return null
    const has = named !== null && installed !== null && named !== installed
      ? `package.json names ${named}, ${installed} is installed`
      : `the project has ${installed ?? named ?? state.spec}`
    return Doctor.warn('dependencies', 'dependencies', `${Sdk.NAME}: ${has}; this acde pairs with ${sdk} `
      + `(acde sdk update sets it to ${Sdk.spec()} and reinstalls)`, fix)
  }

  static installedPackage(dir: string, name: string): string | null {
    return up(dir, (at) => {
      const file = join(at, 'node_modules', name, 'package.json')
      return existsSync(file) ? file : null
    })
  }

  static ignored(dir: string): Check | null {
    const git = which('git')
    if (!git) return null
    const inside = spawnSync(git, ['rev-parse', '--is-inside-work-tree'], { cwd: dir, encoding: 'utf8' })
    if (inside.status !== 0 || inside.stdout.trim() !== 'true') return null
    const checked = spawnSync(git, ['check-ignore', '-q', '.acde/'], { cwd: dir })
    if (checked.status === 0) return Doctor.ok('gitignore', 'git', '.acde/ (the build output) is ignored')
    if (checked.status === 1) {
      return Doctor.mend(Doctor.warn('gitignore', 'git', '.acde/ (the build output) is not ignored by git', 'add .acde/ to .gitignore'),
        { action: 'gitignore', target: dir, ask: false, does: `add .acde/ to ${join(dir, '.gitignore')}` })
    }
    return null
  }

  static skill(): Check {
    if (!existsSync(join(Skills.SOURCE, 'SKILL.md')))
      return Doctor.warn('skill', 'agent skill', `the acdev skill is not in this install (${Skills.SOURCE})`, 'install acde again')
    const source = Skills.stable()
    const seen = Skills.places(Agents.all()).map((place) => ({ place, state: Skills.look(source, place).state }))
    const placed = seen.filter(({ state }) => state === 'current' || state === 'outdated' || state === 'broken')
    const install: Repair = { action: 'skill', target: '', ask: false,
      does: 'install the acdev skill for the coding agents found here (acde skills install)' }
    if (placed.length === 0) {
      return Doctor.mend(Doctor.warn('skill', 'agent skill', 'the acdev skill is not installed for any coding agent',
        'acde skills install'), install)
    }
    const stale = placed.filter(({ state }) => state !== 'current')
    if (stale.length > 0) {
      return Doctor.mend(Doctor.warn('skill', 'agent skill', stale.map(({ place, state }) => `${Skills.at(place)} is ${state}`)
        .join('; '), 'acde skills install'), install)
    }
    return Doctor.ok('skill', 'agent skill', `current in ${placed.map(({ place }) => Skills.at(place)).join(', ')}`)
  }

  static async latest(env: NodeJS.ProcessEnv = process.env): Promise<Check> {
    const registry = (env['npm_config_registry'] || Doctor.REGISTRY).replace(/\/+$/, '')
    const url = `${registry}/acde/latest`
    const current = Versions.acde()
    let latest: string
    try {
      const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(Doctor.ONLINE_MS) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const said = Doctor.#record(await response.json())['version']
      if (typeof said !== 'string' || !/^\d+\.\d+\.\d+/.test(said)) throw new Error(`it names no version (${JSON.stringify(said)})`)
      latest = said
    } catch (error) {
      return Doctor.warn('latest', 'latest release', `could not read ${url}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (Versions.newer(latest, current))
      return Doctor.warn('latest', 'latest release', `acde ${latest} is out; this is ${current}`, Doctor.upgrade(latest))
    const relation = latest === current ? 'the latest release' : `newer than the latest release (${latest})`
    return Doctor.ok('latest', 'latest release', `acde ${current} is ${relation}`)
  }

  static upgrade(version: string, root: string = packageRoot()): string {
    const place = Finder.place(root)
    if (place.kind === 'checkout') return `git pull in ${place.root}`
    if (place.kind === 'project') return `in ${place.dir}: ${Finder.adds(place.dir)} acde@${version}`
    return `npm install -g acde@${version}`
  }

  static runs(found: string, home: string): boolean {
    if (Doctor.inside(Doctor.real(found), Doctor.real(home))) return true
    return /\.(?:cmd|ps1)$/i.test(found) && Doctor.real(join(dirname(found), 'node_modules', 'acde')) === Doctor.real(home)
  }

  static mend(check: Check, repair: Repair | null): Check {
    return repair ? { ...check, repair } : check
  }

  static repairs(checks: readonly Check[]): Repair[] {
    const seen = new Map<string, Repair>()
    for (const check of checks) {
      if (!check.repair || (check.status !== 'warn' && check.status !== 'error')) continue
      const key = `${check.repair.action}:${check.repair.target}`
      if (!seen.has(key)) seen.set(key, check.repair)
    }
    return [...seen.values()]
  }

  static async fix(checks: readonly Check[], options: FixOptions): Promise<Fixed[]> {
    const repairs = Doctor.repairs(checks)
    if (repairs.length === 0) {
      options.say('acde doctor: nothing here it can fix; the fix lines say what to do')
      return []
    }
    const done: Fixed[] = []
    for (const repair of repairs) {
      if (repair.ask && !options.yes) {
        const agreed = options.confirm ? await options.confirm(repair) : false
        if (!agreed) {
          const how = options.confirm ? '' : ` (it asks first: ${options.allowing})`
          options.say(`skipped: ${repair.does}${how}`)
          done.push({ repair, result: 'skipped', said: '' })
          continue
        }
      }
      options.say(`fixing: ${repair.does}`)
      try {
        const said = await Doctor.apply(repair, options.output)
        if (said) options.say(said)
        options.say(`fixed: ${repair.does}`)
        done.push({ repair, result: 'fixed', said })
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        options.say(`failed: ${repair.does}: ${why}`)
        done.push({ repair, result: 'failed', said: why })
      }
    }
    return done
  }

  static async apply(repair: Repair, output: Output): Promise<string> {
    switch (repair.action) {
      case 'skill':
        return await Doctor.#run([cliRuntime(), cliFile(), 'skills', 'install'], {}, output, Doctor.ACDE_MS)
      case 'stop':
        return await Doctor.#run([cliRuntime(), cliFile(), 'stop', '--session', repair.target], {}, output, Doctor.ACDE_MS)
      case 'gitignore':
        return `added .acde/ to ${Creator.ignoreBuild(repair.target)}`
      case 'sessions-dir':
        rmSync(repair.target, { force: true })
        Sessions.prepare(repair.target)
        return `made ${repair.target} again`
      case 'dependencies':
        return await Doctor.#run(PackageManager.of(repair.target).install, { cwd: repair.target }, output, Doctor.INSTALL_MS)
    }
  }

  static async #run(argv: readonly string[], options: SpawnOptions, output: Output, timeout: number): Promise<string> {
    const shown = argv.slice(argv[1] === cliFile() ? 2 : 0).join(' ')
    if (output === 'capture') {
      const ran = await Runtime.capture(argv, { ...options, timeout })
      const said = `${ran.stdout}${ran.stderr}`.trim().split(/\r?\n/).slice(-Doctor.KEEP_LINES).join('\n')
      if (ran.error) throw new Error(ran.error)
      if (ran.timedOut) throw new Error(`${shown} did not finish within ${timeout / 1000} s`)
      if (ran.code !== 0) throw new Error(`${shown} exited with code ${ran.code}${said ? `:\n${said}` : ''}`)
      return said
    }
    const child = Runtime.spawn(argv, { ...options, stdio: ['ignore', output === 'inherit' ? 'inherit' : 2, 'inherit'] })
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout)
    try {
      const code = await child.exited
      if (code !== 0) throw new Error(`${shown} exited with code ${code}`)
      return ''
    } finally {
      clearTimeout(timer)
    }
  }

  static home(): string {
    return packageRoot()
  }

  static pathFix(home: string, root: string = packageRoot()): string {
    const place = Finder.place(root)
    if (place.kind === 'checkout') return `bun link (in ${home}) puts this checkout's acde on PATH`
    if (place.kind === 'project') return `acde is a dependency of ${place.dir}: run it there as npx acde (bunx acde with bun)`
    const bin = process.platform === 'win32' ? 'npm prefix -g' : '$(npm prefix -g)/bin'
    return `add npm's global bin directory (${bin}) to PATH`
  }

  static inside(path: string, dir: string): boolean {
    const rel = relative(dir, path)
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  }

  static real(path: string): string {
    try {
      return realpathSync(path)
    } catch {
      return resolve(path)
    }
  }

  static ok(id: string, title: string, summary: string): Check {
    return { id, title, status: 'ok', summary }
  }

  static readonly SDK_FIX = 'run acde sdk update'

  static sdkFix(dir: string, named: boolean, cwd = process.cwd()): string {
    const [at, here] = [Doctor.real(dir), Doctor.real(cwd)]
    if (!named || at === here) return Doctor.SDK_FIX
    const shown = Doctor.inside(at, here) ? relative(here, at) : at
    return `${Doctor.SDK_FIX} ${/\s/.test(shown) ? `"${shown}"` : shown}`
  }

  static warn(id: string, title: string, summary: string, fix?: string): Check {
    return { id, title, status: 'warn', summary, ...(fix && { fix }) }
  }

  static error(id: string, title: string, summary: string, fix?: string): Check {
    return { id, title, status: 'error', summary, ...(fix && { fix }) }
  }

  static skip(id: string, title: string, summary: string): Check {
    return { id, title, status: 'skip', summary }
  }

  static async #pending(session: Session): Promise<readonly PermissionPrompt[]> {
    const acde = await Acde.attach({ session: session.pid, timeout: Doctor.SESSION_MS })
    try {
      return (await acde.permissions()).pending
    } finally {
      await acde.close()
    }
  }

  static async #within<T>(work: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${ms / 1000} s`)), ms)
    })
    try {
      return await Promise.race([work, late])
    } finally {
      clearTimeout(timer)
    }
  }

  static #json(file: string): Record<string, unknown> | null {
    try {
      const value: unknown = JSON.parse(readFileSync(file, 'utf8'))
      return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  static #record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  }
}
