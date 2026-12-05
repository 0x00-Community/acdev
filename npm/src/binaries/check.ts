import { spawnSync } from 'node:child_process'
import { accessSync, constants, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { cacheDir } from '../paths.ts'
import { Runtime } from '../session/runtime.ts'
import { Finder, type Found, type Lookup } from './find.ts'
import { exe, KINDS, type Kind } from './kinds.ts'

export interface VersionLine {
  readonly name: Kind
  readonly version: string
  readonly level: number
  readonly minLevel: number
  readonly protocol: number
  readonly target: string
}

export interface Checked extends Found, VersionLine {
  readonly said: string
}

export interface Machine {
  readonly platform: NodeJS.Platform
  readonly arch: string
  readonly rosetta: boolean
}

export interface CheckOptions extends Lookup {
  readonly machine?: Machine
  readonly cache?: VersionCache | null
  readonly timeout?: number
}

export class BinaryProblem extends Error {
  readonly kind: Kind
  readonly reason: string
  readonly fix: string

  constructor(kind: Kind, reason: string, fix: string) {
    super(`${reason}: ${fix}`)
    this.kind = kind
    this.reason = reason
    this.fix = fix
  }
}

export class VersionCache {
  readonly file: string

  constructor(file: string = VersionCache.FILE()) {
    this.file = file
  }

  static FILE(): string {
    return join(cacheDir({ platform: process.platform, env: process.env, home: homedir() }), 'acde', 'binaries.json')
  }

  static key(stat: Stats): string {
    return `${stat.mtimeMs}:${stat.size}`
  }

  #read(): Record<string, { readonly stamp: string; readonly said: string }> {
    try {
      const read = JSON.parse(readFileSync(this.file, 'utf8')) as unknown
      return read !== null && typeof read === 'object' && !Array.isArray(read) ? (read as Record<string, { stamp: string; said: string }>) : {}
    } catch {
      return {}
    }
  }

  get(path: string, stat: Stats): string | null {
    const entry = this.#read()[path]
    return entry && entry.stamp === VersionCache.key(stat) && typeof entry.said === 'string' ? entry.said : null
  }

  put(path: string, stat: Stats, said: string): void {
    const kept = Object.fromEntries(Object.entries(this.#read()).filter(([at]) => at !== path && VersionCache.#exists(at)))
    const fresh = `${this.file}.${process.pid}.tmp`
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(fresh, `${JSON.stringify({ ...kept, [path]: { stamp: VersionCache.key(stat), said } })}\n`)
      renameSync(fresh, this.file)
    } catch {
      rmSync(fresh, { force: true })
    }
  }

  static #exists(path: string): boolean {
    try {
      return statSync(path).isFile()
    } catch {
      return false
    }
  }
}

export class Binary {
  static readonly VERSION_MS = 10_000
  static readonly LINE = /^(acdev-win|acdev-vm) (\d+\.\d+\.\d+\S*) \(contract level (\d+), min level (\d+), protocol (\d+), target (\S+)\)$/

  static parse(said: string): VersionLine | null {
    const first = said.split(/\r?\n/, 1)[0]!.trim()
    const m = Binary.LINE.exec(first)
    if (!m) return null
    return { name: m[1] as Kind, version: m[2]!, level: Number(m[3]), minLevel: Number(m[4]), protocol: Number(m[5]), target: m[6]! }
  }

  static machine(platform: NodeJS.Platform = process.platform, arch: string = process.arch): Machine {
    const rosetta = platform === 'darwin' && arch === 'x64'
      && spawnSync('sysctl', ['-n', 'sysctl.proc_translated'], { encoding: 'utf8' }).stdout?.trim() === '1'
    return { platform, arch, rosetta }
  }

  static targetOf(triple: string): { readonly platform: string; readonly arch: string } | null {
    const arch = /^(x86_64|amd64)-/.test(triple) ? 'x64' : /^(aarch64|arm64)-/.test(triple) ? 'arm64' : null
    const platform = /-apple-darwin$/.test(triple) ? 'darwin' : /-linux(-|$)/.test(triple) ? 'linux' : /-windows(-|$)/.test(triple) ? 'win32' : null
    return arch && platform ? { platform, arch } : null
  }

  static async check(found: Found, options: CheckOptions): Promise<Checked> {
    const { kind, path, source } = found
    const where = `${kind} (${KINDS[kind].what}) at ${path}`
    const fix = (repair: string) => (source === 'argument' ? `change the --${KINDS[kind].flag} argument, or ${repair}` : Finder.install(kind, options))
    const problem = (reason: string, repair: string) => new BinaryProblem(kind, reason, repair)
    let stat: Stats
    try {
      stat = statSync(path)
    } catch {
      const reason = source === 'argument' ? `--${KINDS[kind].flag} ${path}: no such file`
        : `${found.from} is installed without its ${exe(kind)} (${path})`
      throw problem(reason, source === 'argument' ? `pass the path of an ${kind} binary` : Finder.install(kind, options))
    }
    if (!stat.isFile()) throw problem(`${where} is not a file`, fix(`pass the path of an ${kind} binary`))
    if (process.platform !== 'win32') {
      try {
        accessSync(path, constants.X_OK)
      } catch {
        throw problem(`${where} is not executable`, source === 'argument' ? `chmod +x ${path}` : Finder.install(kind, options))
      }
    }
    const cache = options.cache === undefined ? new VersionCache() : options.cache
    let said = cache?.get(path, stat) ?? null
    if (said === null) {
      const timeout = options.timeout ?? Binary.VERSION_MS
      const ran = await Runtime.capture([path, '--version'], { timeout })
      const last = ran.stderr.trim().split(/\r?\n/).at(-1) ?? ''
      if (ran.error !== null) throw problem(`${where} does not start: ${ran.error}`, Binary.#startFix(kind, path, ran.error, source, options))
      if (ran.timedOut) throw problem(`${where} did not answer --version within ${timeout / 1000} s`, fix('restart the machine if it hangs'))
      if (ran.code !== 0) {
        throw problem(`${where} does not start: --version exited with code ${ran.code}${last ? `: ${last}` : ''}`,
          Binary.#startFix(kind, path, last, source, options))
      }
      said = ran.stdout.trim()
      if (Binary.parse(said) !== null) cache?.put(path, stat, said)
    }
    const line = Binary.parse(said)
    const first = said.split(/\r?\n/, 1)[0]!.trim()
    if (line === null) {
      const told = first ? `says ${JSON.stringify(first.slice(0, 200))}` : 'printed nothing'
      throw problem(`${where}: --version ${told}, not an ${kind} version line (an older or another program)`,
        fix(`use ${kind} ${options.version}`))
    }
    if (line.name !== kind) throw problem(`${where} is ${line.name}, not ${kind}`, fix(`pass an ${kind} binary`))
    if (source === 'package' && line.version !== options.version) {
      throw problem(`${where} is ${line.version}, and acde ${options.version} runs ${kind} ${options.version} only`, Finder.install(kind, options))
    }
    if (line.protocol !== KINDS[kind].protocol) {
      throw problem(`${where} speaks protocol ${line.protocol}, and acde ${options.version} speaks ${KINDS[kind].protocol}`,
        fix(`use ${kind} ${options.version}`))
    }
    const machine = options.machine ?? Binary.machine()
    const target = Binary.targetOf(line.target)
    const arch = machine.rosetta ? 'arm64' : machine.arch
    const rosetta = machine.rosetta && source === 'argument' && target?.platform === 'darwin' && target.arch === 'x64'
    if (target === null || target.platform !== machine.platform || (target.arch !== arch && !rosetta)) {
      const here = `${machine.platform}-${arch}${machine.rosetta ? ', with this Node.js under Rosetta' : ''}`
      const repair = machine.rosetta && source === 'package'
        ? `use a Node.js for arm64 (this one runs under Rosetta, so npm installed the x64 package), then install again`
        : fix(`use the ${kind} built for ${machine.platform}-${arch}`)
      throw problem(`${where} is built for ${line.target}, not for this machine (${here})`, repair)
    }
    return { ...found, ...line, said: first }
  }

  static #startFix(kind: Kind, path: string, why: string, source: Found['source'], options: CheckOptions): string {
    if (process.platform === 'darwin' && spawnSync('xattr', ['-p', 'com.apple.quarantine', path], { stdio: 'ignore' }).status === 0)
      return `macOS keeps it in quarantine: xattr -d com.apple.quarantine ${path}`
    if (/error while loading shared libraries|cannot open shared object file|Library not loaded/.test(why))
      return 'install the system library named above'
    if (/ENOEXEC|exec format error|bad CPU type/i.test(why)) {
      return source === 'argument' ? `change the --${KINDS[kind].flag} argument to an ${kind} built for this machine`
        : Finder.install(kind, options)
    }
    return source === 'argument' ? `change the --${KINDS[kind].flag} argument, or rebuild ${kind}` : Finder.install(kind, options)
  }
}
