import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Devd } from './devd.ts'

export const BIN = '/opt/acdev/bin'
const SKIPPED = new Set(['target', '.git', 'node_modules'])
const POLL = 1000

export interface Executable {
  readonly name: string
  readonly path: string
}

export type VmState = 'running' | 'restarting' | 'ended'

export interface LoopOptions {
  readonly dir: string
  readonly bins: readonly string[]
  readonly run: string | null
  readonly profile?: string
}

export function profileFor(dir: string): string {
  const manifest = join(dir, 'Cargo.toml')
  return existsSync(manifest) && /^\[profile\.guest\]/m.test(readFileSync(manifest, 'utf8')) ? 'guest' : 'release'
}

interface CargoMessage {
  readonly reason?: string
  readonly target?: { readonly name?: string; readonly kind?: readonly string[] }
  readonly executable?: string | null
}

export function executables(lines: readonly string[], bins: readonly string[]): Executable[] {
  const found = new Map<string, string>()
  for (const line of lines) {
    if (!line.startsWith('{')) continue
    const message = JSON.parse(line) as CargoMessage
    const name = message.target?.name
    if (message.reason !== 'compiler-artifact' || !message.executable || !name) continue
    if (message.target?.kind?.includes('bin') && (bins.length === 0 || bins.includes(name))) found.set(name, message.executable)
  }
  const missing = bins.filter((bin) => !found.has(bin))
  if (missing.length) throw new Error(`vm dev: cargo built no binary ${missing.join(', ')}`)
  return [...found].map(([name, path]) => ({ name, path }))
}

export function snapshot(dir: string): string {
  const parts: string[] = []
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (SKIPPED.has(entry.name)) continue
      const path = join(at, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) {
        const stat = statSync(path)
        parts.push(`${path}:${stat.mtimeMs}:${stat.size}`)
      }
    }
  }
  walk(dir)
  return parts.sort().join('\n')
}

export function startCommand(options: LoopOptions, built: readonly Executable[]): string {
  return `export PATH=${BIN}:$PATH; ${options.run ?? built[0]!.name}`
}

function cargo(dir: string, bins: readonly string[], profile: string): Promise<Executable[]> {
  const args = ['build', '--profile', profile, '--message-format', 'json-render-diagnostics', '--manifest-path', join(dir, 'Cargo.toml'),
    ...bins.flatMap((bin) => ['--bin', bin])]
  const child = spawn('cargo', args, { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] })
  const lines: string[] = []
  createInterface({ input: child.stdout! }).on('line', (line) => lines.push(line))
  return new Promise((done, failed) => {
    child.on('error', failed)
    child.on('close', (code) => {
      if (code === 0) done(executables(lines, bins))
      else failed(new Error(`vm dev: cargo build exited ${code}`))
    })
  })
}

export class DevLoop {
  #pid: number | null = null
  readonly dir: string

  readonly devd: Devd
  readonly options: LoopOptions
  readonly say: (line: string) => void

  constructor(devd: Devd, options: LoopOptions, say: (line: string) => void) {
    this.devd = devd
    this.options = options
    this.say = say
    this.dir = resolve(options.dir)
  }

  async cycle(stopped?: AbortSignal): Promise<void> {
    let built: Executable[]
    try {
      built = await cargo(this.dir, this.options.bins, this.options.profile ?? profileFor(this.dir))
    } catch (error) {
      this.say(`${(error as Error).message}; ${this.#pid === null ? 'nothing runs' : `process group ${this.#pid} keeps running`}`)
      return
    }
    if (stopped?.aborted) return
    await this.stop()
    const files = built.flatMap((exe) => Devd.files(exe.path, `${BIN}/${exe.name}`))
    await this.devd.push(files)
    const { pid, log } = await this.devd.detach(['/bin/sh', '-c', startCommand(this.options, built)])
    this.#pid = pid
    this.say(`pushed ${built.map((exe) => exe.name).join(', ')} to guest:${BIN}; running as process group ${pid} (guest:${log})`)
    void this.devd.run(['/bin/sh', '-c', `exec tail -n +1 -F --pid=${pid} ${log} 2>/dev/null`], {
      stdout: (chunk) => process.stdout.write(chunk),
    }).catch(() => undefined)
  }

  async stop(): Promise<void> {
    if (this.#pid === null) return
    const pid = this.#pid
    this.#pid = null
    await this.devd.kill(pid).then(() => this.say(`stopped process group ${pid}`), () => undefined)
  }

  async watch(stopped: AbortSignal, vm: () => VmState = () => 'running', poll = POLL): Promise<void> {
    let seen = snapshot(this.dir)
    await this.cycle(stopped)
    let away = false
    while (!stopped.aborted) {
      await new Promise((tick) => setTimeout(tick, poll))
      const state = vm()
      if (state === 'ended') {
        this.#pid = null
        this.say('the VM ended: acde vm dev ends with it')
        return
      }
      if (state === 'restarting') {
        if (!away) this.say('the guest is restarting (a new QEMU under WHPX): building and running again once acdevd answers')
        away = true
        continue
      }
      if (away) {
        away = false
        this.#pid = null
        if (!(await this.#answers(stopped, vm, poll))) continue
        seen = snapshot(this.dir)
        await this.cycle(stopped)
        continue
      }
      const now = snapshot(this.dir)
      if (now === seen || stopped.aborted) continue
      seen = now
      this.say('the source changed: building again')
      await this.cycle(stopped)
    }
    await this.stop()
  }

  async #answers(stopped: AbortSignal, vm: () => VmState, poll: number): Promise<boolean> {
    while (!stopped.aborted && vm() === 'running') {
      if (await this.devd.version().then(() => true, () => false)) return true
      await new Promise((tick) => setTimeout(tick, poll))
    }
    return false
  }
}
