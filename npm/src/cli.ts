#!/usr/bin/env bun
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { run, runtimes } from 'acde/launcher'
import { flagsOf } from './binaries/table.ts'
import { ACTIONS } from './driver/types.ts'
import { Color } from './color.ts'
import { Help } from './help.ts'
import { Exit, Output } from './output.ts'
import type { AppPackage, Built } from './package.ts'
import { Runtime } from './session/runtime.ts'
import { Settings } from './session/settings.ts'
import { STARTERS } from './starters.ts'
import { Versions } from './versions.ts'

interface Spec {
  readonly args: readonly [number, number]
  readonly flags?: readonly string[]
  readonly switches?: readonly string[]
  readonly repeats?: readonly string[]
}

interface Args {
  readonly command: string
  readonly args: readonly string[]
  readonly flags: ReadonlyMap<string, string>
  readonly lists: ReadonlyMap<string, readonly string[]>
}

const SESSION = ['session', 'vm-dir']

class Cli {
  static readonly SPECS: Readonly<Record<string, Spec>> = {
    new: {
      args: [0, 1],
      flags: ['id', 'label', 'template', 'pm', 'sdk'],
      switches: ['backend', 'install', 'no-install', 'git', 'yes'],
    },
    check: { args: [0, 1], flags: ['platform'] },
    build: { args: [0, 1], flags: ['out', ...Settings.flags(Settings.BUILD)], switches: Settings.switches(Settings.BUILD) },
    install: { args: [0, 1], flags: ['out', ...Settings.flags(Settings.BUILD)], switches: Settings.switches(Settings.BUILD) },
    uninstall: { args: [0, 1], flags: ['storage'], switches: ['yes', 'data', 'keep-data'] },
    sdk: { args: [0, 2], flags: ['sdk'] },
    dev: {
      args: [0, Infinity],
      flags: ['out', 'app', 'desktop', 'inspect-backend', 'browser', ...Settings.flags(Settings.BUILD), ...Settings.flags(Settings.RUNTIME)],
      switches: [
        'headless', 'verbose', 'force', 'lock', 'inspect-backend', 'test-session', ...Settings.switches(Settings.BUILD),
        ...Settings.switches(Settings.RUNTIME),
      ],
      repeats: Settings.repeats(Settings.RUNTIME),
    },
    doctor: { args: [0, 1], switches: ['json', 'online', 'fix', 'yes'] },
    webs: { args: [0, 0], flags: [...SESSION] },
    eval: { args: [2, 2], flags: [...SESSION] },
    shot: { args: [1, 1], flags: [...SESSION, 'output', 'ref', 'rect'] },
    inspect: { args: [0, 0], flags: [...SESSION, 'window', 'find'], switches: ['all', 'offscreen'] },
    query: { args: [1, 1], flags: [...SESSION, 'window', 'ref', 'limit'] },
    act: { args: [2, 3], flags: [...SESSION] },
    input: { args: [2, 2], flags: [...SESSION] },
    console: { args: [0, 0], flags: [...SESSION, 'web', 'level', 'since'], switches: ['follow'] },
    network: { args: [0, 0], flags: [...SESSION, 'web', 'since'], switches: ['follow', 'failed'] },
    screen: { args: [0, 0], flags: [...SESSION, 'output', 'ref', 'rect'] },
    open: { args: [1, 2], flags: [...SESSION] },
    appearance: { args: [0, 0], flags: [...SESSION, 'reduced-transparency', 'glass-level'], switches: ['dark', 'light'] },
    pointer: { args: [2, 2], flags: [...SESSION] },
    render: { args: [0, 0], flags: [...SESSION, 'web', 'window'], switches: ['json'] },
    hit: { args: [2, 2], flags: [...SESSION], switches: ['json'] },
    explain: { args: [1, 1], flags: [...SESSION], switches: ['json'] },
    push: { args: [0, 1], flags: [...SESSION], switches: ['reset'] },
    timeline: { args: [0, 0], flags: [...SESSION, 'since', 'until', 'source', 'kind', 'window'], switches: ['json'] },
    choose: { args: [1, Infinity], flags: [...SESSION], switches: ['cancel', 'checked'] },
    drop: { args: [2, Infinity], flags: [...SESSION, 'at'] },
    permissions: { args: [0, 0], flags: [...SESSION] },
    allow: { args: [0, 2], flags: [...SESSION], switches: ['all'] },
    deny: { args: [0, 2], flags: [...SESSION], switches: ['all'] },
    revoke: { args: [2, 2], flags: [...SESSION] },
    action: { args: [2, 3], flags: [...SESSION] },
    call: { args: [2, 3], flags: [...SESSION] },
    approvals: { args: [0, 2], flags: [...SESSION] },
    evidence: { args: [0, 1], flags: [...SESSION, 'output', 'since', 'stuck'] },
    wait: { args: [1, 3], flags: [...SESSION, 'timeout', 'window', 'web', 'quiet', 'app', 'ref', 'selector'], switches: ['focused', 'gone'] },
    stop: { args: [0, 0], flags: [...SESSION] },
    devtools: { args: [0, 1], flags: [...SESSION, 'browser'] },
    mcp: {
      args: [0, 0],
      flags: [...SESSION, ...Settings.flags(Settings.BUILD), ...Settings.flags(Settings.RUNTIME)],
      switches: [...Settings.switches(Settings.BUILD), ...Settings.switches(Settings.RUNTIME)],
      repeats: Settings.repeats(Settings.RUNTIME),
    },
    skills: { args: [0, 1], flags: ['agent', 'dir'], switches: ['copy'] },
    vm: {
      args: [1, Infinity],
      flags: [
        'image', 'share', 'wait', 'grep', 'lines', 'bin', 'run', 'profile', 'outputs', 'output',
        'acdes', 'acdes-bin', 'acdes-bins', 'system-agent-bin', 'manager-node', 'proxy-bin', 'libacde', 'dopame', 'harness', 'user',
        'audio', 'size', 'vga', 'resolution', '3d', 'btvirt', 'kernel-pkgs', 'pkgs', 'guest', 'arch', 'cpus', 'memory', 'transport',
        'dist', 'password', 'vm-dir',
      ],
      switches: [
        'fresh', 'from-iso', 'qcow2', 'headless', 'vnc', 'viewer', 'sdl', 'gtk', 'detach', 'force', 'follow', 'no-restart',
        'wifi', 'bluetooth', 'battery', 'no-wifi', 'no-bluetooth', 'no-battery', 'close', 'tpm',
      ],
    },
    test: {
      args: [0, Infinity],
      flags: [
        'desktop', 'test-name-pattern', 'timeout', 'workers', 'retries', 'video', 'password', 'vm-dir', ...Settings.flags(Settings.BUILD),
        ...Settings.flags(Settings.TEST),
      ],
      switches: [
        'headed', 'bail', 'trace', 'update-screenshots', 'video', 'vm', 'last-failed', ...Settings.switches(Settings.BUILD),
        ...Settings.switches(Settings.TEST),
      ],
      repeats: Settings.repeats(Settings.TEST),
    },
  }
  static readonly SHORT: Readonly<Record<string, string>> = {
    o: 'output', t: 'test-name-pattern', u: 'update-screenshots',
  }

  static parse(argv: readonly string[]): Args {
    const [command = '', ...rest] = argv
    const spec = Object.hasOwn(Cli.SPECS, command) ? Cli.SPECS[command]! : null
    if (!command) throw new Error('a command (acde --help lists them)')
    if (!spec) throw new Error(`unknown command ${JSON.stringify(command)} (acde --help lists the commands)`)
    const hint = `(acde ${command} --help)`
    const valued = [...(spec.flags ?? []), ...flagsOf(command)]
    const flags = new Map<string, string>()
    const lists = new Map<string, string[]>()
    const args: string[] = []
    let positional = false
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!
      const unknownShort = /^-[^-]/.test(arg) && !Object.hasOwn(Cli.SHORT, arg.slice(1))
      if (positional || arg === '-' || !arg.startsWith('-') || unknownShort) {
        args.push(arg)
        continue
      }
      if (arg === '--') {
        positional = i > 0
        continue
      }
      const [flag, inline] = arg.startsWith('--')
        ? (arg.slice(2).split(/=(.*)/s, 2) as [string, string | undefined])
        : [Cli.SHORT[arg.slice(1)]!, undefined]
      let value: string
      if (spec.switches?.includes(flag) && inline === undefined) value = ''
      else if (!valued.includes(flag)) throw new Error(`${command}: unknown argument ${arg} ${hint}`)
      else if (inline !== undefined) value = inline
      else if (rest[i + 1] !== undefined) value = rest[++i]!
      else throw new Error(`${command}: --${flag} needs a value ${hint}`)
      flags.set(flag, value)
      if (spec.repeats?.includes(flag)) lists.set(flag, [...(lists.get(flag) ?? []), value])
    }
    const [min, max] = spec.args
    if (args.length < min || args.length > max) {
      const count = min === max ? min : max === Infinity ? `${min} or more` : `${min} to ${max}`
      throw new Error(`${command}: ${count} arguments, not ${args.length} ${hint}`)
    }
    return { command, args, flags, lists }
  }

  static readonly HELP = Help.commands(STARTERS.map((s) => s.name), ACTIONS)

  static usage(command: string): string {
    if (!command) return Help.overview(Cli.HELP, Versions.acde())
    const found = Cli.HELP.find((item) => item.name === command)
    if (!found) throw new Error(`help: unknown command ${JSON.stringify(command)} (acde --help lists the commands)`)
    return Help.command(found)
  }

  static async versions(given: ReadonlyMap<string, string>): Promise<string[]> {
    const [{ API_LEVEL }, { Binaries, KINDS }] = await Promise.all([import('./manifest/index.ts'), import('./binaries/index.ts')])
    const lines = [Versions.acde(), `sdk ${Versions.sdk()} (contract level ${API_LEVEL})`]
    for (const kind of Object.values(KINDS)) {
      const { checked, problem } = await Binaries.probe(kind.name, given.get(kind.flag))
      lines.push(checked ? `${checked.said}: ${checked.path} (${checked.from})` : `${kind.name}: ${problem!.reason} (${problem!.fix})`)
    }
    return lines
  }

  static versionArgs(argv: readonly string[]): Map<string, string> {
    const given = new Map<string, string>()
    const kinds = ['acdev-win', 'acdev-vm']
    for (let i = 1; i < argv.length; i++) {
      const [flag, inline] = argv[i]!.startsWith('--') ? (argv[i]!.slice(2).split(/=(.*)/s, 2) as [string, string | undefined]) : ['', undefined]
      if (!kinds.includes(flag)) throw new Error(`--version: unknown argument ${argv[i]} (it takes --acdev-win PATH and --acdev-vm PATH)`)
      const value = inline ?? argv[++i]
      if (value === undefined) throw new Error(`--version: --${flag} needs a value`)
      given.set(flag, value)
    }
    return given
  }

  static async binary(kind: 'acdev-win' | 'acdev-vm', flags: ReadonlyMap<string, string>) {
    const { Binaries } = await import('./binaries/index.ts')
    return await Binaries.require(kind, flags.get(kind))
  }

  static global(argv: readonly string[]): { argv: string[]; debug: boolean } {
    const end = argv.indexOf('--')
    const before = end < 0 ? argv : argv.slice(0, end)
    const after = end < 0 ? [] : argv.slice(end)
    return { argv: [...before.filter((arg) => arg !== '--debug'), ...after], debug: before.includes('--debug') }
  }

  static async main(given: readonly string[]): Promise<number> {
    const { argv } = Cli.global(given)
    const [first = ''] = argv
    if (argv.length === 0) {
      const c = Color.palette()
      console.log(`acde ${Versions.acde()}: build, run and test apps for Dopame`)
      console.log(`  ${c.name('acde new my-app')}   then   ${c.name('cd my-app')}   then   ${c.name('acde dev')}`)
      console.log(`Run ${c.name('acde --help')} for every command.`)
      return 0
    }
    if (['--version', '-v', 'version'].includes(first)) {
      for (const line of await Cli.versions(Cli.versionArgs(argv))) console.log(line)
      return 0
    }
    const end = argv.indexOf('--')
    const asked = (end < 0 ? argv : argv.slice(0, end)).some((arg) => arg === '--help' || arg === '-h')
    if (first === 'help' || (asked && (first.startsWith('-') || Object.hasOwn(Cli.SPECS, first)))) {
      const topic = first === 'help' ? (argv[1] ?? '') : first.startsWith('-') ? '' : first
      console.log(Cli.usage(topic))
      return 0
    }
    const { command, args, flags, lists } = Cli.parse(argv)
    const followed = await Cli.follow(command, args[0] ?? '.', given)
    if (followed !== null) return followed
    const { RetiredEnv } = await import('./env/retired.ts')
    for (const warning of RetiredEnv.warnings(command)) console.error(`acde: warning: ${warning}`)
    if (flags.has('vm-dir')) {
      if (!flags.get('vm-dir')) throw new Error(`${command}: --vm-dir needs the folder of the acde vm guest (acde ${command} --help)`)
      const guest = command === 'vm' || (command === 'test' ? flags.has('vm') : flags.get('session') === 'vm')
      if (!guest) {
        throw new Error(`${command}: --vm-dir is the folder of the acde vm guest; it goes with ${command === 'test' ? '--vm' : '--session vm'} `
          + `(acde ${command} --help)`)
      }
    }
    if (flags.has('sdk')) {
      const sdk = resolve(flags.get('sdk')!)
      if (!existsSync(join(sdk, 'package.json')))
        throw new Error(`${command}: --sdk ${flags.get('sdk')}: no package.json there; it names a copy of @acde/api (acde ${command} --help)`)
      const { Sdk } = await import('./sdk.ts')
      Sdk.use(sdk)
    }
    if (flags.get('browser') === '')
      throw new Error(`${command}: --browser needs a browser to run, or none (acde ${command} --help)`)
    const { Tools } = await import('./tools.ts')
    if (Tools.COMMANDS.has(command)) return await Tools.run(command, args, flags)
    if (command === 'devtools') {
      const session = Tools.pid(flags.get('session'), command)
      const say = (line: string) => console.error(line)
      const window = args[0] !== undefined ? { window: args[0] } : {}
      const { Devtools } = await import('./devtools.ts')
      return await Devtools.run({
        ...window, ...(session !== undefined && { session }), ...(flags.has('browser') && { browser: flags.get('browser')! }),
        ...(flags.has('vm-dir') && { vmDir: flags.get('vm-dir')! }), say,
      })
    }
    if (command === 'test') {
      const timeout = flags.has('timeout') ? Number(flags.get('timeout')) : undefined
      if (timeout !== undefined && !(Number.isInteger(timeout) && timeout > 0))
        throw Output.option('test', 'timeout', flags.get('timeout')!, 'milliseconds per test, 1 or more')
      const workers = flags.has('workers') ? Number(flags.get('workers')) : undefined
      if (workers !== undefined && !(Number.isInteger(workers) && workers > 0))
        throw Output.option('test', 'workers', flags.get('workers')!, 'how many test files run at once, 1 or more')
      const retries = flags.has('retries') ? Number(flags.get('retries')) : undefined
      if (retries !== undefined && !(Number.isInteger(retries) && retries >= 0))
        throw Output.option('test', 'retries', flags.get('retries')!, 'how often to run a failing test again, '
          + '0 or more')
      const video = flags.has('video') ? flags.get('video') || 'failed' : undefined
      if (video !== undefined && video !== 'on' && video !== 'failed' && video !== 'off')
        throw Output.option('test', 'video', video, 'failed (the default: only for failing tests), on or off')
      if (flags.has('password') && !flags.has('vm'))
        throw new Error('test: --password is the guest test user\'s, for --vm; leave it out (acde test --help)')
      if (flags.has('vm') && flags.has('acdev-win'))
        throw new Error('test: --acdev-win is for window emulation, and --vm runs the tests in the VM; leave one out (acde test --help)')
      const settings = [...Settings.argv(command, Settings.BUILD, { flags, lists }), ...Settings.argv(command, Settings.TEST, { flags, lists })]
      if (flags.has('vm') && settings.length > 0)
        throw new Error(`test: ${settings[0]} is a setting of the acde dev each test starts, and --vm starts none; leave it out (acde test --help)`)
      const { TestRunner } = await import('./e2e/runner.ts')
      const binary = flags.has('vm') ? null : await Cli.binary('acdev-win', flags)
      const acdevWin = binary?.source === 'argument' ? binary.path : undefined
      return await TestRunner.run({
        targets: args,
        ...(acdevWin !== undefined && { acdevWin }),
        ...(flags.has('desktop') && { desktop: flags.get('desktop')! }),
        ...(flags.has('headed') && { headed: true }),
        ...(flags.has('vm') && { vm: true }),
        ...(flags.has('password') && { password: flags.get('password')! }),
        ...(flags.has('vm-dir') && { vmDir: flags.get('vm-dir')! }),
        ...(flags.has('bail') && { bail: true }),
        ...(flags.has('last-failed') && { lastFailed: true }),
        ...(flags.has('trace') && { trace: true }),
        ...(flags.has('update-screenshots') && { update: true }),
        ...(flags.has('test-name-pattern') && { pattern: flags.get('test-name-pattern')! }),
        ...(timeout !== undefined && { timeout }),
        ...(workers !== undefined && { workers }),
        ...(retries !== undefined && { retries }),
        ...(video !== undefined && { video }),
        settings,
      })
    }
    if (command === 'skills') return (await import('./skills.ts')).Skills.run(args, flags)
    if (command === 'vm') return (await import('./vm/command.ts')).runVm(args, flags)
    if (command === 'push') return (await import('./push/index.ts')).run(args, flags)
    if (command === 'uninstall') {
      const { Uninstall } = await import('./uninstall.ts')
      const interactive = !flags.has('yes') && process.stdin.isTTY === true && process.stdout.isTTY === true
      const confirm = interactive ? Uninstall.ask : null
      if (flags.has('data') && flags.has('keep-data'))
        throw new Error('uninstall: --data or --keep-data, not both (acde uninstall --help)')
      const data = flags.has('data') ? true : flags.has('keep-data') ? false : undefined
      const say = (line: string) => console.log(line)
      if (flags.get('storage') === '') throw new Error('uninstall: --storage needs the directory acde dev --storage used (acde uninstall --help)')
      const storage = flags.has('storage') ? { storage: resolve(flags.get('storage')!) } : {}
      return await Uninstall.run(args[0], { yes: flags.has('yes'), confirm, say, ...(data !== undefined && { data }), ...storage })
    }
    if (command === 'doctor') return await Cli.doctor(args[0], flags)
    if (command === 'mcp') {
      const { Mcp } = await import('./mcp.ts')
      return await Mcp.serve({
        ...(flags.has('session') && { session: Tools.pid(flags.get('session')!, command) }),
        ...(flags.has('vm-dir') && { vmDir: flags.get('vm-dir')! }),
        ...(flags.has('acdev-win') && { acdevWin: resolve(flags.get('acdev-win')!) }),
        settings: [...Settings.argv(command, Settings.BUILD, { flags, lists }), ...Settings.argv(command, Settings.RUNTIME, { flags, lists })],
      })
    }
    if (command === 'new') return await Cli.create(args[0] ?? '', flags)
    if (command === 'dev') {
      const { DevSession } = await import('./dev.ts')
      const session = new DevSession({
        dirs: args,
        ...(flags.has('out') && { out: flags.get('out')! }),
        ...(flags.has('app') && { app: flags.get('app')! }),
        ...(flags.has('desktop') && { desktop: flags.get('desktop')! }),
        ...(flags.has('headless') && { headless: true }),
        ...(flags.has('verbose') && { verbose: true }),
        ...(flags.has('force') && { force: true }),
        ...(flags.has('lock') && { lock: true }),
        ...(flags.has('inspect-backend') && { inspectBackend: DevSession.inspectPort(flags.get('inspect-backend')!) }),
        ...(flags.has('test-session') && { test: true }),
        ...(flags.has('browser') && { browser: flags.get('browser')! }),
        build: Settings.building(command, { flags, lists }),
        settings: Settings.argv(command, Settings.RUNTIME, { flags, lists }),
        binary: await Cli.binary('acdev-win', flags),
      })
      return await session.run()
    }
    if (command === 'sdk') {
      const { Sdk, SdkInterrupted } = await import('./sdk.ts')
      const update = args[0] === 'update'
      const dir = resolve((update ? args[1] : args[0]) ?? '.')
      if (!update && args[0] !== undefined && !existsSync(dir)) {
        throw new Error(`sdk: ${args[0]} is not a subcommand or a directory: the only subcommand is update `
          + '(acde sdk update [dir]); acde sdk [dir] shows the SDK of a project')
      }
      if (update) {
        try {
          console.log(await Sdk.update(dir))
        } catch (error) {
          if (!(error instanceof SdkInterrupted)) throw error
          Output.fail(error)
          return Exit.DECLINED
        }
      } else {
        const file = join(dir, 'package.json')
        if (!existsSync(file)) {
          throw new Error(`sdk: no package.json in ${dir}: run it in a project directory, or pass one `
            + '(acde new <name> creates a project)')
        }
        for (const line of Sdk.show(dir, JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>))
          console.log(line)
      }
      return 0
    }
    const started = performance.now()
    const { AppPackage } = await import('./package.ts')
    const platform = flags.get('platform')
    if (platform !== undefined) AppPackage.platformKey(platform)
    const pkg = new AppPackage(args[0] ?? '.')
    if (command === 'check') return Cli.report(pkg, flags.get('platform') ?? AppPackage.here()) ? 0 : 1
    const built = await pkg.build(resolve(pkg.dir, flags.get('out') ?? '.acde'), { command, ...Settings.building(command, { flags, lists }) })
    const what = [...built.desktops.map((id) => `desktop ${id}`), ...built.apps.map((id) => `app ${id}`)].join(', ')
    const into = pkg.project ? `built ${what} into ${Cli.shown(built.dir)}` : `ok: ${pkg.name} (${what})`
    const done = Color.palette().ok('acde:')
    if (command === 'build') {
      console.log(`${done} ${into} (${Cli.took(started)})`)
      return 0
    }
    console.log(`${done} ${into}`)
    console.log(`${done} installed ${built.id} in ${pkg.install(built)} (${Cli.took(started)})`)
    console.log(`acde: ${Cli.opening(built)}`)
    return 0
  }

  static opening(built: Pick<Built, 'desktops' | 'apps'>, env = process.env): string {
    const [desktop] = built.desktops
    if (desktop && built.apps.length === 0) return `to try it: acde dev --desktop ${desktop}`
    if (process.platform === 'linux' && (env['XDG_CURRENT_DESKTOP'] ?? '').split(':').includes('acde'))
      return 'open it from the app launcher of this Dopame session'
    return 'to open it in the Dopame desktop: acde dev --desktop dopame (with the Dopame desktop package installed)'
  }

  static async follow(command: string, dir: string, argv: readonly string[]): Promise<number | null> {
    const bundled = import.meta.url.endsWith('.js')
    if (!['dev', 'build', 'install'].includes(command) || !bundled) return null
    const current = Runtime.bun ? 'bun' : 'node'
    let wanted: 'bun' | 'node'
    try {
      const { PackageManager } = await import('./pm.ts')
      wanted = PackageManager.of(resolve(dir)).runtime
    } catch (error) {
      console.error(`acde: ${Output.message(error)}: going on with ${current === 'bun' ? 'Bun' : 'Node.js'}`)
      return null
    }
    if (wanted === current) return null
    const exe = runtimes()[wanted]
    if (exe) return await run(argv, exe)
    const needed = wanted === 'bun' ? 'Bun 1.4+' : 'Node.js 22.3+'
    const using = current === 'bun' ? 'Bun' : 'Node.js'
    console.error(`acde: this project runs on ${needed}, which is not on PATH: going on with ${using}`)
    return null
  }

  static async doctor(dir: string | undefined, flags: ReadonlyMap<string, string>): Promise<number> {
    if (flags.has('yes') && !flags.has('fix')) throw new Error('doctor: --yes is for --fix (acde doctor --help)')
    const options = {
      ...(dir !== undefined && { dir }),
      online: flags.has('online'),
      ...(flags.has('acdev-win') && { acdevWin: flags.get('acdev-win')! }),
      ...(flags.has('acdev-vm') && { acdevVm: flags.get('acdev-vm')! }),
    }
    const json = flags.has('json')
    const [{ Doctor }, { confirm: ask }] = await Promise.all([import('./doctor.ts'), import('@clack/prompts')])
    const checks = await Doctor.run(options)
    if (!flags.has('fix')) {
      console.log(json ? Doctor.json(checks) : Doctor.format(checks))
      return Doctor.failed(checks) ? 1 : 0
    }
    if (!json) console.log(Doctor.format(checks))
    const interactive = !json && !flags.has('yes') && process.stdin.isTTY === true && process.stdout.isTTY === true
    const fixed = await Doctor.fix(checks, {
      yes: flags.has('yes'),
      output: json ? 'stderr' : 'inherit',
      say: (line) => (json ? console.error(line) : console.log(line)),
      confirm: interactive
        ? async (repair) => (await ask({ message: `${repair.does}?`, initialValue: false })) === true
        : null,
      allowing: 'pass --yes to allow it',
    })
    const after = fixed.some((done) => done.result === 'fixed') ? await Doctor.run(options) : checks
    if (json) console.log(Doctor.json(after, fixed))
    else if (after !== checks) console.log(`acde doctor: after fixing:\n${Doctor.format(after)}`)
    return Doctor.failed(after) ? 1 : 0
  }

  static shown(path: string): string {
    const real = existsSync(path) ? realpathSync(path) : path
    const inside = relative(realpathSync(process.cwd()), real)
    return inside && !inside.startsWith('..') && !isAbsolute(inside) ? inside : path
  }

  static took(started: number): string {
    const ms = performance.now() - started
    return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
  }

  static async create(dir: string, flags: ReadonlyMap<string, string>): Promise<number> {
    const started = performance.now()
    const [{ Creator }, { PackageManager }, { AppPackage }, p] = await Promise.all([
      import('./create.ts'), import('./pm.ts'), import('./package.ts'), import('@clack/prompts'),
    ])
    const interactive = !flags.has('yes') && process.stdin.isTTY === true && process.stdout.isTTY === true
    const given = {
      ...(dir && { dir }),
      ...(flags.has('template') && { template: flags.get('template')! }),
      ...(flags.has('id') && { id: flags.get('id')! }),
      ...(flags.has('label') && { label: flags.get('label')! }),
      ...(flags.has('backend') && { backend: true }),
      ...(flags.has('install') && { install: true }),
      ...(flags.has('no-install') && { install: false }),
      ...(flags.has('git') && { git: true }),
      ...(flags.has('pm') && { pm: PackageManager.named(flags.get('pm')!).name }),
    }
    if (given.template !== undefined) Creator.checkBackend(Creator.starter(given.template), given.backend)
    if (!interactive) {
      if (!given.dir) throw new Error('new: a directory (or run it in a terminal to be asked) (acde new --help)')
      const created = await Creator.create(given, false)
      Cli.report(created.pkg, AppPackage.here())
      const made = `${created.starter.label} in ${Cli.shown(created.pkg.dir)} (${Cli.took(started)})`
      console.log(`acde: ${made}. next: ${Creator.next(created).join(' && ')}`)
      const width = Help.terminal()
      console.log(['acde: then:', ...Creator.LATER.flatMap((step) => Help.block(step, width, '    ', '  '))].join('\n'))
      return 0
    }
    const options = await Creator.ask(given)
    if (!options) return Exit.DECLINED
    const answered = performance.now()
    const created = await Creator.create(options, true)
    const { errors, warnings, notes } = created.pkg.check()
    for (const warning of warnings) p.log.warn(warning)
    for (const note of notes) p.log.info(note)
    for (const error of errors) p.log.error(error)
    p.note(Creator.next(created).join('\n'), 'Next')
    p.note(Creator.LATER.join('\n'), 'Then')
    const kind = created.starter.kind === 'desktop' ? 'Desktop' : `${created.starter.label} app`
    p.outro(`${kind} ${JSON.stringify(created.pkg.name)} is ready (${Cli.took(answered)})`)
    return errors.length === 0 ? 0 : 1
  }

  static report(pkg: AppPackage, platform: string | null): boolean {
    const target = platform === null ? null : pkg.platform(platform)
    const { errors, warnings, notes } = pkg.check()
    const [out, err] = [Color.palette(), Color.palette(Color.enabled(process.stderr))]
    for (const warning of warnings) console.error(`${err.warn('warning:')} ${warning}`)
    for (const note of notes) console.error(`${err.dim('note:')} ${note}`)
    for (const error of errors) console.error(`${err.error('error:')} ${error}`)
    if (errors.length === 0) console.log(`${out.ok('ok:')} ${pkg.name}, ${pkg.kind}`)
    if (!target) return errors.length === 0
    for (const note of target.notes) console.error(`${err.dim('note:')} ${note}`)
    for (const error of target.errors) console.error(`${err.error('error:')} ${error}`)
    if (target.errors.length > 0) {
      console.error(`hint: to run on ${platform} without it, list the capability in "optional" and import it `
        + `dynamically: await import('acde:<name>') rejects where the platform lacks it`)
    }
    const modes = `${platform} (${target.modes.join(', ')})`
    if (target.errors.length === 0) console.log(`${out.ok('ok:')} ${modes}: every required capability is there`)
    return errors.length === 0 && target.errors.length === 0
  }
}

Output.install()
try {
  process.exitCode = await Cli.main(process.argv.slice(2))
} catch (error) {
  Output.fail(error, process.stderr, process.env, Cli.global(process.argv.slice(2)).debug)
  process.exitCode = 1
}
