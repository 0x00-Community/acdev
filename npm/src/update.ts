import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { installed, packageRoot } from 'acdev/launcher'
import { Exit } from './output.ts'
import { Pkgs } from './pkgs.ts'
import { Versions } from './versions.ts'

// acdev update: move this acdev to the newest release of its own channel, by that release's own installer.
// A CES build (1.2.3-ces.N) follows the CES channel, where each release is ces/acdev/ces-N/ and there is no "latest":
// the newest is the last ces-M/release.json that answers before the first 404. Any other build follows the download
// site's latest.json. The installer runs only when its sha256 is the one its release's manifest names (the installers
// field, in releases from ces-9 on).

export type Channel = 'ces' | 'release'
export type Source = 'installer' | 'npm' | 'checkout' | 'runtime'

export interface Release {
  readonly version: string
  readonly tag: string
  // the directory the installer is served from
  readonly dir: string
  readonly installers: Readonly<Record<string, string>> | null
}

export interface UpdateDeps {
  readonly env: NodeJS.ProcessEnv
  readonly fetch: typeof fetch
  readonly current: string
  readonly platform: NodeJS.Platform
  readonly source: Source
  readonly now: () => number
  // where this acdev runs from: <install>/versions/<version>/lib/acdev for an installed one
  readonly root: string
}

export class UpdateRefused extends Error {}

export class Update {
  static readonly ONLINE_MS = 10_000
  static readonly NOTICE_MS = 3_000
  static readonly NOTICE_EVERY_MS = 24 * 60 * 60 * 1000
  static readonly CES = /^\d+\.\d+\.\d+-ces\.(\d+)(-.+)?$/
  // ces-8 and older name no installers checksum, so nothing updates to them, and nothing before ces-9 updates itself
  static readonly FIRST = 'ces-9'

  readonly #deps: UpdateDeps

  constructor(deps: Partial<UpdateDeps> = {}) {
    this.#deps = {
      env: deps.env ?? process.env,
      fetch: deps.fetch ?? fetch,
      current: deps.current ?? Versions.acde(),
      platform: deps.platform ?? process.platform,
      source: deps.source ?? Update.source(deps.env ?? process.env),
      now: deps.now ?? Date.now,
      root: deps.root ?? packageRoot(),
    }
  }

  static source(env: NodeJS.ProcessEnv = process.env, root: string = packageRoot()): Source {
    if (env['ACDEV_RUNTIME']) return 'runtime'
    if (installed(root)) return 'installer'
    if (basename(dirname(root)) === '@dopame' && basename(root).startsWith('acdev-')) return 'npm'
    return 'checkout'
  }

  get channel(): Channel {
    return Update.CES.test(this.#deps.current) ? 'ces' : 'release'
  }

  get base(): string {
    const { env } = this.#deps
    const base = this.channel === 'ces' ? env['ACDEV_CES_DIST'] || `${Pkgs.BASE}/ces/acdev` : env['ACDEV_DIST'] || Pkgs.ACDEV
    return base.replace(/\/+$/, '')
  }

  get script(): string {
    return this.#deps.platform === 'win32' ? 'install.ps1' : 'install.sh'
  }

  // The newest release of this build's channel, or null when this build is it (or newer).
  async newest(): Promise<Release | null> {
    const { current } = this.#deps
    if (this.channel === 'release') {
      const release = await this.#manifest(`${this.base}/latest.json`, this.base)
      if (!release) throw new Error(`${this.base}/latest.json is not there`)
      return Versions.newer(release.version, current) ? release : null
    }
    const [, n, candidate] = Update.CES.exec(current)!
    let found: Release | null = null
    // a candidate build of ces.N (1.2.3-ces.N-…) is older than ces-N itself
    for (let next = Number(n) + (candidate ? 0 : 1); ; next++) {
      const release = await this.#ces(next)
      if (!release) return found
      found = release
    }
  }

  // The release a version argument names: ces-N or 1.2.3-ces.N on the CES channel, X.Y.Z on the other.
  async named(wanted: string): Promise<Release> {
    const ces = /^ces-([1-9]\d*)$/.exec(wanted)?.[1] ?? /^\d+\.\d+\.\d+-ces\.([1-9]\d*)$/.exec(wanted)?.[1]
    if (this.channel === 'ces') {
      if (!ces) throw new UpdateRefused(`${wanted} is not a CES release: a CES build updates only to CES releases (ces-N)`)
      const release = await this.#ces(Number(ces))
      if (!release) throw new UpdateRefused(`there is no ces-${ces} at ${this.base}/ces-${ces}/`)
      return release
    }
    if (ces || /-ces\./.test(wanted))
      throw new UpdateRefused(`${wanted} is a CES release: this build updates only to releases of ${this.base}`)
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(wanted)) throw new UpdateRefused(`${wanted} is not a version (X.Y.Z)`)
    // the download site's root installer installs any version; its checksum is the one latest.json names
    const latest = await this.#manifest(`${this.base}/latest.json`, this.base)
    if (!latest) throw new Error(`${this.base}/latest.json is not there`)
    return { ...latest, version: wanted, tag: `v${wanted}` }
  }

  async #ces(n: number): Promise<Release | null> {
    return await this.#manifest(`${this.base}/ces-${n}/release.json`, `${this.base}/ces-${n}`)
  }

  async #manifest(url: string, dir: string): Promise<Release | null> {
    const response = await this.#deps.fetch(url, { signal: AbortSignal.timeout(Update.ONLINE_MS) })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
    const json = (await response.json()) as { version?: unknown; tag?: unknown; installers?: unknown }
    if (typeof json.version !== 'string' || !/^\d+\.\d+\.\d+/.test(json.version)) throw new Error(`${url} names no version`)
    const installers = json.installers && typeof json.installers === 'object'
      ? Object.fromEntries(Object.entries(json.installers as Record<string, unknown>)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && /^[0-9a-f]{64}$/.test(entry[1])))
      : null
    const tag = typeof json.tag === 'string' ? json.tag : `v${json.version}`
    return { version: json.version, tag, dir, installers }
  }

  // What to run to install a release, after checking the installer against its release's checksum; npm installs and
  // checkouts are not changed by an installer.
  async plan(release: Release): Promise<{ argv: string[]; env: NodeJS.ProcessEnv; script?: Buffer; does: string }> {
    const { source, env, platform } = this.#deps
    if (source === 'runtime') {
      throw new UpdateRefused('ACDEV_RUNTIME points acdev at a runtime of its own, which an update would not change: '
        + 'unset ACDEV_RUNTIME (or update that runtime yourself)')
    }
    if (source === 'checkout') {
      throw new UpdateRefused(`this acdev runs from a checkout (${this.#deps.root}): update it there `
        + '(git pull, then bun install), not with acdev update')
    }
    if (source === 'npm') {
      const argv = [platform === 'win32' ? 'npm.cmd' : 'npm', 'install', '-g', `@dopame/acdev@${release.version}`]
      return { argv, env, does: argv.join(' ') }
    }
    const expected = release.installers?.[this.script]
    if (!expected) {
      throw new UpdateRefused(`${release.tag} names no checksum for its ${this.script} (no release before ${Update.FIRST} `
        + `does), so acdev update does not run it: releases before ${Update.FIRST} cannot be updated to automatically, and `
        + `the first update acdev update makes is from ${Update.FIRST} to a later release. ${Update.manual(release, this.script)}`)
    }
    const url = `${release.dir}/${this.script}`
    const response = await this.#deps.fetch(url, { signal: AbortSignal.timeout(Update.ONLINE_MS) })
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
    const script = Buffer.from(await response.arrayBuffer())
    const got = createHash('sha256').update(script).digest('hex')
    if (got !== expected) {
      throw new UpdateRefused(`${url} is not the installer ${release.tag} names (sha256 ${got}, expected ${expected}): `
        + 'not running it')
    }
    const file = this.script
    const argv = platform === 'win32'
      ? ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, '-Version', release.version, '-NoModifyPath']
      : ['sh', file, '--version', release.version, '--no-modify-path']
    return {
      argv,
      // into the install this acdev runs from, wherever ACDEV_INSTALL points now
      env: { ...env, ACDEV_DIST: this.base, ACDEV_INSTALL: resolve(this.#deps.root, '..', '..', '..', '..') },
      script,
      does: `run the installer of acdev ${release.version} (${url}, sha256 checked)`,
    }
  }

  static manual(release: Pick<Release, 'dir'>, script: string): string {
    return script === 'install.ps1'
      ? `Install it by hand once: irm ${release.dir}/install.ps1 | iex`
      : `Install it by hand once: curl -fsSL ${release.dir}/install.sh | sh`
  }

  // Runs a plan; an installer runs from a temporary directory it is written to, never from a pipe.
  static async run(plan: { argv: string[]; env: NodeJS.ProcessEnv; script?: Buffer }): Promise<number> {
    const dir = plan.script ? mkdtempSync(join(tmpdir(), 'acdev-update-')) : null
    try {
      if (dir) writeFileSync(join(dir, plan.argv.includes('-File') ? 'install.ps1' : 'install.sh'), plan.script!)
      const child = spawn(plan.argv[0]!, plan.argv.slice(1), { cwd: dir ?? process.cwd(), env: plan.env, stdio: 'inherit' })
      return await new Promise<number>((done, failed) => {
        child.on('error', failed)
        child.on('exit', (code, signal) => done(code ?? (signal ? 1 : 0)))
      })
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  }

  // The passive notice of dev, build and install: at most one check, and so at most one line, a day; never under CI,
  // with ACDEV_NO_UPDATE_CHECK=1, from a checkout or ACDEV_RUNTIME, or when stderr is not a terminal. It only tells:
  // nothing is installed without acdev update.
  async notice(file: string = Update.stateFile(this.#deps.env), tty: boolean = process.stderr.isTTY === true): Promise<string | null> {
    const { env, now, source } = this.#deps
    if (env['CI'] || env['ACDEV_NO_UPDATE_CHECK'] === '1' || !tty) return null
    if (source === 'checkout' || source === 'runtime') return null
    try {
      const last = (JSON.parse(readFileSync(file, 'utf8')) as { checked?: unknown }).checked
      if (typeof last === 'number' && now() - last >= 0 && now() - last < Update.NOTICE_EVERY_MS) return null
    } catch {
      // never checked, or a state file this cannot read: check now
    }
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `${JSON.stringify({ checked: now() })}\n`)
    } catch {
      return null
    }
    try {
      const newest = await this.newest()
      if (!newest) return null
      return `acdev: acdev ${newest.version} (${newest.tag}) is out; this is ${this.#deps.current}. run acdev update`
    } catch {
      return null
    }
  }

  static stateFile(env: NodeJS.ProcessEnv = process.env): string {
    const set = env['XDG_DATA_HOME']
    return join(set && isAbsolute(set) ? set : join(env['HOME'] || homedir(), '.local', 'share'), 'acdev', 'update-check.json')
  }

  // acdev update [--check] [--yes] [version]
  static async command(
    wanted: string | undefined,
    options: { check: boolean; yes: boolean; confirm: ((question: string) => Promise<boolean>) | null; say: (line: string) => void },
    update: Update = new Update(),
  ): Promise<number> {
    const current = update.#deps.current
    try {
      const release = wanted === undefined ? await update.newest() : await update.named(wanted)
      if (!release || (wanted === undefined && Versions.compare(release.version, current) === 0)) {
        const which = update.channel === 'ces' ? 'the newest CES release' : 'the newest release'
        options.say(`acdev ${current} is ${which}`)
        return Exit.DONE
      }
      if (Versions.compare(release.version, current) === 0) {
        options.say(`acdev ${current} is already ${release.tag}`)
        return Exit.DONE
      }
      if (options.check) {
        options.say(`acdev ${release.version} (${release.tag}) is out; this is ${current}. run acdev update`)
        return Exit.OUTDATED
      }
      const plan = await update.plan(release)
      const question = `update acdev ${current} to ${release.version}: ${plan.does}`
      if (!options.yes) {
        if (!options.confirm) {
          options.say(`acdev update: would ${question}; pass --yes to allow it`)
          return Exit.DECLINED
        }
        if (!(await options.confirm(`${question}?`))) return Exit.DECLINED
      }
      options.say(`acdev update: ${question}`)
      const code = await Update.run(plan)
      if (code !== 0) throw new Error(`${plan.argv.slice(0, 2).join(' ')} exited with code ${code}`)
      options.say(`acdev update: acdev ${release.version} is installed`)
      return Exit.DONE
    } catch (error) {
      if (!(error instanceof UpdateRefused)) throw error
      options.say(`acdev update: ${error.message}`)
      return Exit.ERROR
    }
  }
}
