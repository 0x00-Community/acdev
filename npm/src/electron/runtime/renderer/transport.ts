import type { Codec, Packed } from '../codec.ts'
import { BASE, SOCKET_URL, type Blocking, type Down, type Hello, type Up, type Welcome } from '../protocol.ts'
import { Reassembly, Wire, type Item } from '../wire.ts'
import type { WatchSink } from './watch.ts'

type Call = (op: string, args: unknown[]) => unknown

export interface PortSink {
  deliver(id: string, data: unknown, ports: readonly string[]): void
  closed(id: string): void
}

// kept as the preload found them: the page's scripts may replace the globals later (an engine without an isolated world)
const nativeFetch = globalThis.fetch.bind(globalThis)
const NativeSocket = globalThis.WebSocket
const socketSend = NativeSocket.prototype.send
const socketClose = NativeSocket.prototype.close
const NativeXhr = globalThis.XMLHttpRequest
const xhrOpen = NativeXhr.prototype.open
const xhrSend = NativeXhr.prototype.send
const xhrHeader = NativeXhr.prototype.setRequestHeader
const xhrText = Object.getOwnPropertyDescriptor(NativeXhr.prototype, 'responseText')!.get!
const apply = Reflect.apply
const stringify = JSON.stringify
const parse = JSON.parse
const microtask = globalThis.queueMicrotask

function postSync(body: string): string {
  const request = new NativeXhr()
  apply(xhrOpen, request, ['POST', `${BASE}/rpc`, false])
  apply(xhrHeader, request, ['content-type', 'application/json'])
  apply(xhrSend, request, [body])
  return apply(xhrText, request, []) as string
}

type UpHead = Up extends infer U ? (U extends { readonly req: number } ? Omit<U, 'req'> : U) : never

/**
 * The document's channel to the main process: one WebSocket (the runtime stamps its upgrade with the window), binary
 * batches (`wire.ts`). What the page says in one task leaves as one batch, in order; the calls that block the page's
 * thread (`sendSync`, the `*Sync` Node calls) go as a synchronous XHR after the batch so far.
 */
export class Transport {
  readonly doc: string
  readonly codec: Codec
  /** the window's `webPreferences.contextIsolation`, which the main process says first; null: not one of its windows yet */
  readonly contextIsolation: boolean | null
  readonly #socket: WebSocket
  readonly #reassembly: Reassembly
  readonly #asked = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>()
  #out: (Item<Up> & { readonly size: number })[] = []
  #early: Item<Down>[] | null = []
  #open = true
  #seq = 1
  #req = 1
  #calls: Call = () => undefined
  #ipc: (channel: string, args: unknown[], ports: readonly string[]) => void = () => {}
  #ports: PortSink = { deliver: () => {}, closed: () => {} }
  #watch: WatchSink = () => {}

  private constructor(codec: Codec, socket: WebSocket, reassembly: Reassembly, contextIsolation: boolean | null) {
    this.codec = codec
    this.#socket = socket
    this.#reassembly = reassembly
    this.contextIsolation = contextIsolation
    this.doc = `${Date.now().toString(36)}-${globalThis.crypto.randomUUID().replaceAll('-', '')}`
  }

  static connect(codec: Codec): Promise<Transport> {
    return new Promise((resolve, reject) => {
      const socket = new NativeSocket(SOCKET_URL)
      socket.binaryType = 'arraybuffer'
      const reassembly = new Reassembly(Wire.MAIN_LIMIT)
      let transport: Transport | null = null
      socket.onmessage = (event) => {
        let items: Item<Down>[]
        try {
          if (!(event.data instanceof ArrayBuffer)) throw new TypeError('the main process sends binary batches')
          const batch = reassembly.push(new Uint8Array(event.data))
          items = batch ? Wire.decode<Down>(batch) : []
        } catch (error) {
          apply(socketClose, socket, [])
          return reject(error)
        }
        for (const item of items) {
          if (transport) transport.#received(item)
          else if (item.head.t === 'prefs') resolve((transport = new Transport(codec, socket, reassembly, item.head.contextIsolation)))
        }
      }
      socket.onclose = () => {
        if (!transport) return reject(new Error('the main process closed the socket before it said anything'))
        transport.#closed()
      }
    })
  }

  async hello(hello: Omit<Hello, 'op' | 'doc' | 'req'>): Promise<Welcome> {
    return (await this.#request({ op: 'hello', doc: this.doc, ...hello }, null)) as Welcome
  }

  listen(calls: Call, ipc: (channel: string, args: unknown[], ports: readonly string[]) => void, ports: PortSink): void {
    this.#calls = calls
    this.#ipc = ipc
    this.#ports = ports
    const early = this.#early ?? []
    this.#early = null
    for (const item of early) this.#received(item)
  }

  watched(sink: WatchSink): void {
    this.#watch = sink
  }

  close(): void {
    this.#flush()
    apply(socketClose, this.#socket, [])
  }

  #closed(): void {
    this.#open = false
    this.#out = []
    for (const asked of this.#asked.values()) asked.reject(new Error('the main process is gone'))
    this.#asked.clear()
  }

  #received(item: Item<Down>): void {
    const { head } = item
    if (head.t === 'answer') {
      const asked = this.#asked.get(head.req)
      if (!asked) return
      this.#asked.delete(head.req)
      const value = item.value ? this.codec.unpack(item.value) : undefined
      return head.ok ? asked.resolve(value) : asked.reject(value instanceof Error ? value : new Error(String(value)))
    }
    if (this.#early) return void this.#early.push(item)
    const value = (): unknown => (item.value ? this.codec.unpack(item.value) : undefined)
    const args = (): unknown[] => (item.value ? this.codec.unpackArgs(item.value) : [])
    if (head.t === 'ipc') return this.#ipc(head.channel, args(), head.ports ?? [])
    if (head.t === 'port') return this.#ports.deliver(head.id, value(), head.ports ?? [])
    if (head.t === 'portclose') return this.#ports.closed(head.id)
    if (head.t === 'watch') return this.#watch(head.id, head.event, args())
    if (head.t !== 'call') return
    const id = head.id
    let result: unknown
    try {
      result = this.#calls(head.op, args())
    } catch (error) {
      this.#reply(id, false, error)
      return
    }
    Promise.resolve(result).then(
      (answer) => this.#reply(id, true, answer),
      (error) => this.#reply(id, false, error),
    )
  }

  #reply(id: number, ok: boolean, value: unknown): void {
    try {
      this.#queue({ op: 'reply', id, ok }, this.#pack(value))
    } catch (error) {
      this.#queue({ op: 'reply', id, ok: false }, this.#pack(error))
    }
  }

  /** the value, packed; one the codec cannot pack (it throws) goes as the error that says why */
  #pack(value: unknown): Packed {
    try {
      return this.codec.pack(value)
    } catch (error) {
      return this.codec.pack(error)
    }
  }

  /** a message larger than the main process takes in one batch (`Wire.PAGE_LIMIT`) is refused here, where the page can hear why */
  #queue(head: Up, value: Packed | null): void {
    const size = Wire.size(value)
    if (size > Transport.#ITEM_LIMIT) throw new RangeError(`[electron] a message of about ${size} bytes is more than a page sends at once (${Wire.PAGE_LIMIT})`)
    if (!this.#open) return
    this.#out.push({ head, value, size })
    if (this.#out.length === 1) microtask(() => this.#flush())
  }

  static readonly #ITEM_LIMIT = Wire.PAGE_LIMIT - (64 << 10)

  #flush(): void {
    const items = this.#out
    this.#out = []
    if (!this.#open || items.length === 0) return
    // batches the main process takes: a new one before the items so far would make it too large
    let batch: Item<Up>[] = []
    let size = 0
    const send = () => {
      for (const message of Wire.encode(batch)) apply(socketSend, this.#socket, [message])
      batch = []
      size = 0
    }
    for (const item of items) {
      const more = item.size + 1024
      if (batch.length > 0 && size + more > Transport.#ITEM_LIMIT) send()
      batch.push(item)
      size += more
    }
    send()
  }

  #request(head: UpHead, value: Packed | null): Promise<unknown> {
    if (!this.#open) return Promise.reject(new Error('the main process is gone'))
    const req = this.#req++
    return new Promise((resolve, reject) => {
      this.#asked.set(req, { resolve, reject })
      this.#queue({ ...head, req } as Up, value)
    })
  }

  send(channel: string, args: unknown[], ports: readonly string[] = []): void {
    this.#queue({ op: 'ipc', seq: this.#seq++, channel, ...(ports.length > 0 && { ports }) }, this.codec.packArgs(args))
  }

  port(id: string, data: unknown, ports: readonly string[]): void {
    this.#queue({ op: 'port', seq: this.#seq++, id, ...(ports.length > 0 && { ports }) }, this.codec.pack(data))
  }

  portClose(id: string): void {
    this.#queue({ op: 'portclose', seq: this.#seq++, id }, null)
  }

  invoke(channel: string, args: unknown[]): Promise<unknown> {
    return this.#request({ op: 'invoke', seq: this.#seq++, channel }, this.codec.packArgs(args))
  }

  node(module: string, member: string, args: unknown[]): Promise<unknown> {
    return this.#request({ op: 'node', seq: this.#seq++, module, member }, this.codec.packArgs(args))
  }

  /** what the page said before goes first: the main process starts this call without waiting for it, but it is on its way */
  #blocking(message: Blocking): string {
    this.#flush()
    const body = stringify(message)
    try {
      return postSync(body)
    } catch (error) {
      // the call still takes its place in the order (and still happens), or what the page says next would wait for it
      void nativeFetch(`${BASE}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).catch(() => undefined)
      throw error
    }
  }

  nodeSync(module: string, member: string, args: unknown[]): unknown {
    return this.#answer(this.#blocking({ op: 'node', doc: this.doc, seq: this.#seq++, module, member, args: this.codec.encodeArgs(args) }))
  }

  sendSync(channel: string, args: unknown[]): unknown {
    let text: string
    try {
      text = this.#blocking({ op: 'sync', doc: this.doc, seq: this.#seq++, channel, args: this.codec.encodeArgs(args) })
    } catch (error) {
      console.warn(`[electron] ipcRenderer.sendSync(${JSON.stringify(channel)}): ${(error as Error).message}; sent without waiting, the answer is undefined`)
      return undefined
    }
    return this.#answer(text)
  }

  event(name: string, data: unknown = null): void {
    this.#queue({ op: 'event', name }, this.#pack(data))
  }

  async askClose(): Promise<boolean> {
    return (await this.#request({ op: 'close' }, null)) === true
  }

  menu(item: string, accelerator: boolean): void {
    this.#queue({ op: 'menu', item, accelerator }, null)
  }

  #answer(text: string): unknown {
    const { ok, value } = parse(text) as { ok: boolean; value: string }
    const decoded = this.codec.decode(value)
    if (!ok) throw decoded instanceof Error ? decoded : new Error(String(decoded))
    return decoded
  }
}
