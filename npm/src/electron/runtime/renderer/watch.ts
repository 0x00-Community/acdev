import { Buffer } from 'buffer'
import { EventEmitter } from 'events'
type Module = 'fs' | 'original-fs'
type Sink = (event: 'change' | 'error' | 'stat', args: unknown[]) => void

export type WatchSink = (id: string, event: 'change' | 'error' | 'stat', args: unknown[]) => void

export interface WatchTransport {
  watched(sink: WatchSink): void
  nodeSync(module: string, member: string, args: unknown[]): unknown
  node(module: string, member: string, args: unknown[]): Promise<unknown>
}
type Listener = (...args: unknown[]) => void

export interface WatchOptions {
  readonly persistent?: boolean
  readonly recursive?: boolean
  readonly encoding?: string
  readonly signal?: AbortSignal
}

export interface WatchFileOptions {
  readonly persistent?: boolean
  readonly interval?: number
  readonly bigint?: boolean
}

export function abortError(reason: unknown): Error {
  return Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR', cause: reason })
}

function pathOf(given: unknown): string | Uint8Array {
  if (typeof given === 'string' || given instanceof Uint8Array) return given
  if (given instanceof URL) {
    if (given.protocol !== 'file:') throw Object.assign(new TypeError('The URL must be of scheme file'), { code: 'ERR_INVALID_URL_SCHEME' })
    return decodeURIComponent(given.pathname)
  }
  throw Object.assign(new TypeError(`The "filename" argument must be of type string or an instance of Buffer or URL. Received ${typeof given}`), { code: 'ERR_INVALID_ARG_TYPE' })
}

export class FSWatcher extends EventEmitter {
  #stop: (() => void) | null

  constructor(stop: () => void) {
    super()
    this.#stop = stop
  }

  close(): void {
    const stop = this.#stop
    if (!stop) return
    this.#stop = null
    stop()
    queueMicrotask(() => this.emit('close'))
  }

  ref(): this {
    return this
  }

  unref(): this {
    return this
  }

  get closed(): boolean {
    return this.#stop === null
  }

  failed(error: unknown): void {
    if (!this.#stop) return
    this.#stop = null
    this.emit('error', error)
  }
}

export class StatWatcher extends EventEmitter {
  ref(): this {
    return this
  }

  unref(): this {
    return this
  }
}

export class PageWatches {
  readonly #transport: WatchTransport
  readonly #stats: (value: unknown) => unknown
  readonly #live = new Map<string, Sink>()
  readonly #files = new Map<string, { id: string; watcher: StatWatcher }>()
  #next = 1

  constructor(transport: WatchTransport, stats: (value: unknown) => unknown) {
    this.#transport = transport
    this.#stats = stats
    transport.watched((id, event, args) => this.#live.get(id)?.(event, args))
  }

  #open(module: Module, member: 'watch' | 'watchFile', path: string | Uint8Array, options: object, sink: Sink): string {
    const id = `w${this.#next++}`
    this.#live.set(id, sink)
    try {
      this.#transport.nodeSync(module, member, [id, path, options])
    } catch (error) {
      this.#live.delete(id)
      throw error
    }
    return id
  }

  #close(module: Module, id: string): void {
    if (!this.#live.delete(id)) return
    void this.#transport.node(module, 'unwatch', [id]).catch(() => undefined)
  }

  watch(module: Module, filename: unknown, given?: WatchOptions | string | Listener, listener?: Listener): FSWatcher {
    const options: WatchOptions = typeof given === 'string' ? { encoding: given } : typeof given === 'object' && given !== null ? given : {}
    const onChange = typeof given === 'function' ? given : listener
    const path = pathOf(filename)
    const encoding = options.encoding ?? 'utf8'
    let id = ''
    const watcher = new FSWatcher(() => this.#close(module, id))
    if (onChange) watcher.on('change', onChange)
    id = this.#open(module, 'watch', path, { recursive: options.recursive === true, encoding }, (event, args) => {
      if (event === 'error') {
        this.#live.delete(id)
        return watcher.failed(args[0])
      }
      if (event !== 'change' || watcher.closed) return
      const [type, name] = args
      watcher.emit('change', type, encoding === 'buffer' && name instanceof Uint8Array ? Buffer.from(name) : name)
    })
    const signal = options.signal
    if (signal) {
      if (signal.aborted) queueMicrotask(() => watcher.close())
      else signal.addEventListener('abort', () => watcher.close(), { once: true })
    }
    return watcher
  }

  watchFile(module: Module, filename: unknown, given?: WatchFileOptions | Listener, listener?: Listener): StatWatcher {
    const options: WatchFileOptions = typeof given === 'object' && given !== null ? given : {}
    const onChange = typeof given === 'function' ? given : listener
    if (typeof onChange !== 'function') throw Object.assign(new TypeError('The "listener" argument must be of type function'), { code: 'ERR_INVALID_ARG_TYPE' })
    const key = PageWatches.#key(filename)
    let entry = this.#files.get(key)
    if (!entry) {
      const watcher = new StatWatcher()
      const id = this.#open(module, 'watchFile', pathOf(filename), { interval: options.interval, bigint: options.bigint === true }, (event, args) => {
        if (event !== 'stat') return
        watcher.emit('change', this.#stats(args[0]), this.#stats(args[1]))
      })
      this.#files.set(key, (entry = { id, watcher }))
    }
    entry.watcher.on('change', onChange)
    return entry.watcher
  }

  unwatchFile(module: Module, filename: unknown, listener?: Listener): void {
    const key = PageWatches.#key(filename)
    const entry = this.#files.get(key)
    if (!entry) return
    if (typeof listener === 'function') entry.watcher.removeListener('change', listener)
    else entry.watcher.removeAllListeners('change')
    if (entry.watcher.listenerCount('change') > 0) return
    this.#files.delete(key)
    this.#close(module, entry.id)
    entry.watcher.emit('stop')
  }

  watchAsync(module: Module, filename: unknown, given: WatchOptions | string = {}): AsyncIterableIterator<{ eventType: string; filename: unknown }> {
    const options: WatchOptions = typeof given === 'string' ? { encoding: given } : given
    const { signal, ...rest } = options
    const queue: ({ eventType: string; filename: unknown } | { error: unknown })[] = []
    let wake: (() => void) | null = null
    const push = (item: (typeof queue)[number]) => {
      queue.push(item)
      const woken = wake
      wake = null
      woken?.()
    }
    const watches = this
    return (async function* () {
      if (signal?.aborted) throw abortError(signal.reason)
      const watcher = watches.watch(module, filename, rest)
      watcher.on('change', (eventType: string, name: unknown) => push({ eventType, filename: name }))
      watcher.on('error', (error: unknown) => push({ error }))
      const aborted = () => push({ error: abortError(signal?.reason) })
      signal?.addEventListener('abort', aborted, { once: true })
      try {
        for (;;) {
          while (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve))
          const next = queue.shift()!
          if ('error' in next) throw next.error
          yield next
        }
      } finally {
        signal?.removeEventListener('abort', aborted)
        watcher.close()
      }
    })()
  }

  static #key(filename: unknown): string {
    const path = pathOf(filename)
    return typeof path === 'string' ? path : Buffer.from(path).toString()
  }
}
