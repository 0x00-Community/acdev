import type { ChildProcess, StdioOptions } from 'node:child_process'
import type { EventEmitter as NodeEmitter } from 'node:events'
import type { Readable } from 'node:stream'
import type { ShimConfig } from './config.ts'
import { MessagePortMain, type PortLink, type PortRouter } from './ports.ts'
import { note } from './report.ts'
import { Codec } from '../codec.ts'
import { UTILITY_ENV, type FromChild, type ToChild, type UtilitySetup } from '../protocol.ts'

const { EventEmitter } = process.getBuiltinModule('node:events')
const { fork } = process.getBuiltinModule('node:child_process')
const { constants } = process.getBuiltinModule('node:os')
const path = process.getBuiltinModule('node:path')

export interface ForkOptions {
  readonly env?: Record<string, string | undefined>
  readonly execArgv?: readonly string[]
  readonly cwd?: string
  readonly stdio?: string | readonly string[]
  readonly serviceName?: string
  readonly allowLoadingUnsignedLibraries?: boolean
  readonly respondToAuthRequestsFromMainProcess?: boolean
}

type Stdio = 'pipe' | 'ignore' | 'inherit'

export interface GoneDetails {
  readonly type: 'Utility'
  readonly reason: 'killed' | 'crashed' | 'abnormal-exit' | 'launch-failed'
  readonly exitCode: number
  readonly serviceName: string
  readonly name: string
}

type Gone = (details: GoneDetails) => void

const children = new Set<UtilityProcess>()
let serial = 1
let watching = false

function stdioOf(given: ForkOptions['stdio']): [Stdio, Stdio] {
  const one = (value: unknown): Stdio => (value === 'pipe' || value === 'ignore' ? value : 'inherit')
  if (Array.isArray(given)) return [one(given[1]), one(given[2])]
  return [one(given), one(given)]
}

export class UtilityProcess extends (EventEmitter as unknown as new () => NodeEmitter) {
  readonly stdout: Readable | null
  readonly stderr: Readable | null
  readonly #child: ChildProcess
  readonly #router: PortRouter
  readonly #link: PortLink
  readonly #prefix: string
  #pid: number | undefined
  #exited = false
  #killed = false
  #ready = false
  readonly #pending: ToChild[] = []

  constructor(router: PortRouter, shim: string, config: ShimConfig, modulePath: string, args: readonly string[], options: ForkOptions, gone: Gone) {
    super()
    this.#router = router
    this.#prefix = `u${serial++}.`
    const serviceName = String(options.serviceName ?? 'Node Utility Process')
    const setup: UtilitySetup = {
      module: path.resolve(modulePath), prefix: this.#prefix, serviceName, electron: config.electron, chrome: config.chrome, appPath: config.appPath,
      resourcesPath: config.resourcesPath,
    }
    const env = { ...(options.env ?? process.env), [UTILITY_ENV]: JSON.stringify(setup) }
    const [out, err] = stdioOf(options.stdio)
    const execArgv = process.versions['bun'] ? [] : [...(options.execArgv ?? [])]
    if (process.versions['bun'] && (options.execArgv?.length ?? 0) > 0) note(`utilityProcess.fork(${serviceName}): execArgv ${JSON.stringify(options.execArgv)} are Node flags; the bun backend runs the child without them`)
    this.#child = fork(shim, [...args].map(String), {
      cwd: options.cwd, env, execArgv, stdio: ['ignore', out, err, 'ipc'] as StdioOptions, serialization: 'advanced',
    })
    this.stdout = this.#child.stdout ?? null
    this.stderr = this.#child.stderr ?? null
    const child = this.#child
    this.#link = {
      name: this.#prefix,
      deliver: (id, data, ports) => this.#send({ t: 'port', id, data, ports: [...ports] }),
      closed: (id) => this.#send({ t: 'portclose', id }),
    }
    children.add(this)
    UtilityProcess.#watchExit()
    child.on('spawn', () => {
      this.#pid = child.pid
      this.emit('spawn')
    })
    child.on('message', (message: unknown) => this.#received(message as FromChild))
    child.on('error', (error: Error) => {
      if (this.#pid !== undefined || this.#exited) return
      this.emit('error', 'FatalError', setup.module, String(error.stack ?? error))
      gone({ type: 'Utility', reason: 'launch-failed', exitCode: 1, serviceName, name: serviceName })
    })
    child.on('exit', (code, signal) => {
      if (this.#exited) return
      this.#exited = true
      this.#pid = undefined
      children.delete(this)
      this.#router.forget(this.#link)
      const signalCode = signal ? (constants.signals as Record<string, number>)[signal] : undefined
      const exitCode = code ?? (signalCode === undefined ? 1 : 128 + signalCode)
      this.emit('exit', exitCode)
      if (exitCode !== 0 && !this.#killed) {
        const reason = signal === 'SIGKILL' ? 'killed' : signal ? 'crashed' : 'abnormal-exit'
        gone({ type: 'Utility', reason, exitCode, serviceName, name: serviceName })
      }
    })
  }

  static #watchExit(): void {
    if (watching) return
    watching = true
    process.on('exit', () => {
      for (const child of children) child.kill()
    })
  }

  get pid(): number | undefined {
    return this.#pid
  }

  postMessage(message: unknown, transfer: readonly unknown[] = []): void {
    if (this.#exited) return
    const ports = (Array.isArray(transfer) ? transfer : []).map((port) => {
      if (!(port instanceof MessagePortMain)) throw new TypeError('UtilityProcess.postMessage: transfer lists MessagePortMain objects')
      return port
    })
    const ids = ports.map((port) => this.#router.detach(port))
    this.#send({ t: 'parent', data: this.#router.codec.pack(message), ports: ids })
    this.#router.give(this.#link, ids)
  }

  kill(): boolean {
    if (this.#exited || this.#child.exitCode !== null) return false
    this.#killed = true
    return this.#child.kill('SIGTERM')
  }

  #send(message: ToChild): void {
    if (this.#exited) return
    if (!this.#ready) return void this.#pending.push(message)
    if (!this.#child.connected) return
    try {
      this.#child.send(message)
    } catch (error) {
      note(`utilityProcess: a message to the child was lost: ${(error as Error).message}`)
    }
  }

  #received(message: FromChild): void {
    if (!message || typeof message !== 'object') return
    switch (message.t) {
      case 'ready':
        this.#ready = true
        for (const queued of this.#pending.splice(0)) this.#send(queued)
        return
      case 'parent':
        this.emit('message', this.#router.codec.unpack(Codec.packed(message.data)))
        return
      case 'port': {
        const id = String(message.id)
        if (!this.#router.owns(this.#link, id)) return
        const given = Array.isArray(message.ports) ? message.ports.map(String) : []
        const ports = given.filter((port) => port.startsWith(this.#prefix) && !this.#router.known(port)).map((port) => this.#router.bridged(this.#link, port))
        this.#router.send(id, Codec.packed(message.data), ports)
        return
      }
      case 'portclose': {
        const id = String(message.id)
        if (this.#router.owns(this.#link, id)) this.#router.close(id)
        return
      }
    }
  }
}

export function utilityProcessModule(router: () => PortRouter, config: ShimConfig, gone: Gone): object {
  return {
    fork(modulePath: string, args: readonly string[] = [], options: ForkOptions = {}) {
      if (typeof modulePath !== 'string' || modulePath.length === 0) throw new TypeError('utilityProcess.fork: modulePath must be a path')
      if (!config.utility) throw new Error('utilityProcess.fork: this build has no utility process shim')
      return new UtilityProcess(router(), config.utility, config, modulePath, Array.isArray(args) ? args : [], options ?? {}, gone)
    },
  }
}
