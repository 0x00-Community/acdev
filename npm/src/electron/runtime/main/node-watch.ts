import type { Doc, Hub } from './hub.ts'
import { NodeBridge, wire } from './node-bridge.ts'

type Fs = NonNullable<ReturnType<typeof NodeBridge.fs>>
type Stopper = () => void

export type WatchMember = 'watch' | 'watchFile' | 'unwatch'

export class NodeWatches {
  static readonly MEMBERS: ReadonlySet<string> = new Set<WatchMember>(['watch', 'watchFile', 'unwatch'])
  static readonly REFUSED: ReadonlySet<string> = new Set(['unwatchFile', 'promises.watch'])
  static readonly ID = /^w[1-9]\d{0,8}$/
  static readonly STAT_INTERVAL_MS = 5007

  readonly #hub: Hub
  readonly #docs = new Map<Doc, Map<string, Stopper>>()

  constructor(hub: Hub) {
    this.#hub = hub
  }

  call(doc: Doc, module: string, member: WatchMember, args: readonly unknown[]): null {
    const target = NodeBridge.fs(module)
    if (!target) throw new TypeError(`${module}.${member} is not given to windows`)
    const id = args[0]
    if (typeof id !== 'string' || !NodeWatches.ID.test(id)) throw new TypeError(`${module}.${member}: ${String(id)} is not a watcher id`)
    if (member === 'unwatch') return this.#stop(doc, id)
    if (doc.gone) throw new Error('the window is gone')
    const own = this.#own(doc)
    if (own.has(id)) throw new Error(`${module}.${member}: watcher ${id} is in use`)
    const options = (args[2] && typeof args[2] === 'object' ? args[2] : {}) as Record<string, unknown>
    own.set(id, member === 'watch' ? this.#watch(target, doc, id, args[1], options) : this.#watchFile(target, doc, id, args[1], options))
    return null
  }

  forget(doc: Doc): void {
    const own = this.#docs.get(doc)
    if (!own) return
    this.#docs.delete(doc)
    for (const stop of own.values()) stop()
  }

  get size(): number {
    let size = 0
    for (const own of this.#docs.values()) size += own.size
    return size
  }

  #own(doc: Doc): Map<string, Stopper> {
    let own = this.#docs.get(doc)
    if (!own) this.#docs.set(doc, (own = new Map()))
    return own
  }

  #stop(doc: Doc, id: string): null {
    const own = this.#docs.get(doc)
    const stop = own?.get(id)
    if (!own || !stop) return null
    own.delete(id)
    if (own.size === 0) this.#docs.delete(doc)
    stop()
    return null
  }

  #send(doc: Doc, id: string, event: 'change' | 'error' | 'stat', args: readonly unknown[]): void {
    this.#hub.send(doc, { t: 'watch', id, event }, this.#hub.codec.packArgs(args))
  }

  #watch(target: Fs, doc: Doc, id: string, file: unknown, options: Record<string, unknown>): Stopper {
    const encoding = typeof options['encoding'] === 'string' ? (options['encoding'] as BufferEncoding) : 'utf8'
    const watcher = target.watch(file as string, { persistent: false, recursive: options['recursive'] === true, encoding })
    watcher.on('change', (type, name) => this.#send(doc, id, 'change', [type, name]))
    watcher.on('error', (error) => {
      this.#send(doc, id, 'error', [error])
      this.#stop(doc, id)
    })
    return () => watcher.close()
  }

  #watchFile(target: Fs, doc: Doc, id: string, file: unknown, options: Record<string, unknown>): Stopper {
    const interval = typeof options['interval'] === 'number' && options['interval'] > 0 ? options['interval'] : NodeWatches.STAT_INTERVAL_MS
    const listener = (current: unknown, previous: unknown) => this.#send(doc, id, 'stat', [wire(current), wire(previous)])
    const path = file as string
    if (options['bigint'] === true) target.watchFile(path, { persistent: false, interval, bigint: true }, listener)
    else target.watchFile(path, { persistent: false, interval }, listener)
    return () => target.unwatchFile(path, listener)
  }
}
