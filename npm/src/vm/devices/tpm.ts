import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spawnDetached, type Guest } from '../host.ts'
import { alive, pidIn } from '../keeper.ts'

export interface TpmPaths {
  readonly dir: string
  readonly run: string
  readonly logs: string
  readonly sockets: string
}

export class Tpm {
  static readonly PROGRAM = 'swtpm'
  static readonly READY_MS = 5_000
  static readonly INSTALL = 'install swtpm (Debian and Ubuntu: apt install swtpm swtpm-tools; Arch: pacman -S swtpm; Fedora: dnf install swtpm)'

  readonly paths: TpmPaths

  constructor(paths: TpmPaths) {
    this.paths = paths
  }

  get state(): string {
    return join(this.paths.dir, 'tpm')
  }

  get socket(): string {
    return join(this.paths.sockets, 'swtpm.sock')
  }

  get log(): string {
    return join(this.paths.logs, 'swtpm.log')
  }

  get #pidFile(): string {
    return join(this.paths.run, 'swtpm.pid')
  }

  static found(env: NodeJS.ProcessEnv): boolean {
    return spawnSync(Tpm.PROGRAM, ['--version'], { env, encoding: 'utf8', timeout: 10_000 }).status === 0
  }

  static refuse(platform: NodeJS.Platform, found: () => boolean): void {
    if (platform !== 'linux') throw new Error('vm: --tpm is Linux only for now (the software TPM swtpm runs beside QEMU on Linux hosts)')
    if (!found()) throw new Error(`vm: --tpm needs ${Tpm.PROGRAM} on PATH: ${Tpm.INSTALL}`)
  }

  static args(socket: string, guest: Guest): string[] {
    const device = guest === 'x86_64' ? 'tpm-tis' : 'tpm-tis-device'
    return ['-chardev', `socket,id=chrtpm,path=${socket}`, '-tpmdev', 'emulator,id=tpm0,chardev=chrtpm', '-device', `${device},tpmdev=tpm0`]
  }

  argv(): string[] {
    return [
      Tpm.PROGRAM, 'socket', '--tpm2', '--tpmstate', `dir=${this.state}`, '--ctrl', `type=unixio,path=${this.socket}`,
      '--terminate', '--pid', `file=${this.#pidFile}`, '--log', `file=${this.log},level=1`,
    ]
  }

  async start(env: NodeJS.ProcessEnv): Promise<number> {
    this.stop()
    mkdirSync(this.state, { recursive: true })
    rmSync(this.socket, { force: true })
    const log = openSync(this.log, 'a')
    const child = spawnDetached(this.argv(), log, env)
    closeSync(log)
    for (const until = Date.now() + Tpm.READY_MS; !existsSync(this.socket) && !child.exited() && Date.now() < until;) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if (existsSync(this.socket)) return child.pid
    if (!child.exited()) process.kill(child.pid, 'SIGKILL')
    const said = existsSync(this.log) ? readFileSync(this.log, 'utf8').trim().split('\n').slice(-5).join('; ') : ''
    throw new Error(`vm: ${Tpm.PROGRAM} did not open ${this.socket}${said ? `: ${said}` : ''} (log ${this.log})`)
  }

  stop(): void {
    const pid = pidIn(this.#pidFile)
    if (pid !== null && alive(pid)) process.kill(pid, 'SIGTERM')
    rmSync(this.#pidFile, { force: true })
  }
}
