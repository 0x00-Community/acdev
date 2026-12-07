import { closeSync, existsSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Endpoint } from './channel.ts'
import { spawnDetached, type Accel } from './host.ts'

export interface KeepConfig {
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly run: string
  readonly log: string
  readonly qmp: Endpoint
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function pidIn(file: string): number | null {
  if (!existsSync(file)) return null
  const pid = Number(readFileSync(file, 'utf8').trim())
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

export class Keeper {
  static readonly OPEN_MS = 10_000
  readonly #run: string
  readonly #logs: string

  constructor(dirs: { readonly run: string; readonly logs: string }) {
    this.#run = dirs.run
    this.#logs = dirs.logs
  }

  static needed(accel: Accel): boolean {
    return accel === 'whpx'
  }

  get config(): string {
    return join(this.#run, 'keep.json')
  }

  get log(): string {
    return join(this.#logs, 'keeper.log')
  }

  get #pidFile(): string {
    return join(this.#run, 'keeper.pid')
  }

  get #marker(): string {
    return join(this.#run, 'restarting')
  }

  write(config: KeepConfig): void {
    writeFileSync(this.config, `${JSON.stringify(config)}\n`)
  }

  pid(): number | null {
    const pid = pidIn(this.#pidFile)
    return pid !== null && alive(pid) ? pid : null
  }

  restarting(): number | null {
    const keeper = pidIn(this.#marker)
    return keeper !== null && alive(keeper) ? keeper : null
  }

  async open(binary: string, env: NodeJS.ProcessEnv): Promise<number> {
    const running = this.pid()
    if (running !== null) throw new Error(`vm: a keeper already keeps this VM (pid ${running})`)
    if (!existsSync(this.config)) throw new Error(`vm: no ${this.config}: the VM was not started by this acde (acde vm start)`)
    const log = openSync(this.log, 'a')
    const keeper = spawnDetached([binary, 'keep', this.config], log, env)
    closeSync(log)
    for (const until = Date.now() + Keeper.OPEN_MS; Date.now() < until;) {
      if (this.pid() === keeper.pid) return keeper.pid
      if (keeper.exited()) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if (!keeper.exited()) Keeper.#kill(keeper.pid)
    const said = existsSync(this.log) ? readFileSync(this.log, 'utf8').trim().split('\n').slice(-5).join('\n') : ''
    throw new Error(`vm: acdev-vm keep did not start${said ? `: ${said}` : ''} (${this.log})`)
  }

  async close(): Promise<number | null> {
    const pid = this.pid()
    if (pid === null) {
      rmSync(this.#pidFile, { force: true })
      return null
    }
    Keeper.#kill(pid)
    for (const until = Date.now() + Keeper.OPEN_MS; alive(pid) && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50))
    if (alive(pid)) throw new Error(`vm: the keeper (pid ${pid}) did not end`)
    rmSync(this.#pidFile, { force: true })
    rmSync(this.#marker, { force: true })
    return pid
  }

  static #kill(pid: number): void {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {}
  }
}
