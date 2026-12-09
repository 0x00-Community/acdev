import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { spawnDetached } from '../host.ts'
import { alive, pidIn } from '../keeper.ts'

export interface ViewerPlace {
  readonly dir: string
  readonly run: string
  readonly logs: string
  readonly env: NodeJS.ProcessEnv
  readonly tool: () => string
  readonly qmp: () => string
}

export class Viewer {
  static readonly OPEN_MS = 10_000
  readonly #place: ViewerPlace

  constructor(place: ViewerPlace) {
    this.#place = place
  }

  get #pidFile(): string {
    return join(this.#place.run, 'viewer.pid')
  }

  get log(): string {
    return join(this.#place.logs, 'viewer.log')
  }

  #shown(): boolean {
    const display = join(this.#place.run, 'display')
    return existsSync(display) && readFileSync(display, 'utf8').trim() === 'viewer'
  }

  pid(): number | null {
    const pid = pidIn(this.#pidFile)
    return pid !== null && alive(pid) ? pid : null
  }

  async open(): Promise<number> {
    if (!this.#shown()) throw new Error('vm: the guest was started without --viewer (its screen is in QEMU\'s own window or none)')
    const open = this.pid()
    if (open !== null) throw new Error(`vm: acdevtool view already shows this guest (pid ${open})`)
    rmSync(this.#pidFile, { force: true })
    const title = `acde: ${basename(this.#place.dir)}`
    const argv = [this.#place.tool(), 'view', '--qmp', this.#place.qmp(), '--title', title, '--pid-file', this.#pidFile]
    const log = openSync(this.log, 'a')
    const child = spawnDetached(argv, log, this.#place.env, true)
    closeSync(log)
    for (const until = Date.now() + Viewer.OPEN_MS; Date.now() < until && !child.exited();) {
      if (this.pid() === child.pid) return child.pid
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if (this.pid() === child.pid) return child.pid
    const said = readFileSync(this.log, 'utf8').trim().split('\n').slice(-3).join('\n')
    throw new Error(`vm: acdevtool view did not open${said ? `: ${said}` : ''} (${this.log})`)
  }

  async close(): Promise<number | null> {
    const pid = this.pid()
    if (pid !== null) {
      process.kill(pid, 'SIGTERM')
      for (const until = Date.now() + Viewer.OPEN_MS; alive(pid) && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50))
      if (alive(pid)) throw new Error(`vm: acdevtool view (pid ${pid}) did not end on SIGTERM`)
    }
    rmSync(this.#pidFile, { force: true })
    return pid
  }

  line(): string | null {
    if (!this.#shown()) return null
    const pid = this.pid()
    return pid === null ? 'viewer: closed' : `viewer: open (pid ${pid}; log ${this.log})`
  }

  async switchOn(outputs: number): Promise<void> {
    if (outputs < 2) return
    const tool = this.#place.tool()
    let failed = ''
    for (let attempt = 0; attempt < 20; attempt++) {
      const argv = ['view', '--qmp', this.#place.qmp(), '--outputs', String(outputs)]
      const ran = spawnSync(tool, argv, { encoding: 'utf8', env: this.#place.env, timeout: 30_000 })
      if (ran.status === 0) return
      failed = (ran.stderr || ran.error?.message || `exit ${ran.status}`).trim()
      await new Promise((done) => setTimeout(done, 500))
    }
    throw new Error(`vm: switching on displays 1 to ${outputs - 1} failed: ${failed}`)
  }
}
