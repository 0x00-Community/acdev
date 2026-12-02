import { Codec } from '../../src/electron/runtime/codec.ts'
import type { Down, Welcome } from '../../src/electron/runtime/protocol.ts'
import { Reassembly, Wire, type Item } from '../../src/electron/runtime/wire.ts'

export const info = {
  x: 0, y: 0, visible: false, width: 800, height: 600, screen: { width: 1440, height: 900, availWidth: 1440, availHeight: 860 },
  scale: 2, dark: false, state: 'normal', focused: true, title: '',
}

/** A page's end of its document socket, as the preload speaks it (over Bun's WebSocket, which can send the runtime's header). */
export class TestPage {
  static base = ''
  readonly codec = new Codec({ buffer: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) })
  readonly batches: Item<Down>[][] = []
  /** every call the main process made on this page, in order (also kept in the queue `next` reads) */
  readonly made: { head: Extract<Down, { t: 'call' }>; args: unknown[] }[] = []
  readonly closed: Promise<{ code: number; reason: string }>
  readonly #socket: WebSocket
  readonly #reassembly = new Reassembly(Wire.MAIN_LIMIT)
  readonly #items: Item<Down>[] = []
  readonly #wake: (() => void)[] = []
  readonly #asked = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>()
  #req = 1
  prefs: boolean | null | undefined = undefined

  private constructor(socket: WebSocket) {
    this.#socket = socket
    socket.binaryType = 'arraybuffer'
    socket.onmessage = (event) => {
      const batch = this.#reassembly.push(new Uint8Array(event.data as ArrayBuffer))
      if (!batch) return
      const items = Wire.decode<Down>(batch)
      this.batches.push(items)
      for (const item of items) {
        if (item.head.t === 'prefs') this.prefs = item.head.contextIsolation
        else if (item.head.t === 'answer') {
          const asked = this.#asked.get(item.head.req)
          this.#asked.delete(item.head.req)
          const value = item.value ? this.codec.unpack(item.value) : undefined
          if (item.head.ok) asked?.resolve(value)
          else asked?.reject(value)
        } else {
          if (item.head.t === 'call') {
            const value = item.value ? this.codec.unpack(item.value) : []
            this.made.push({ head: item.head, args: Array.isArray(value) ? value : [] })
          }
          this.#items.push(item)
        }
      }
      for (const wake of this.#wake.splice(0)) wake()
    }
    this.closed = new Promise((resolve) => {
      socket.onclose = (event) => {
        for (const asked of this.#asked.values()) asked.reject(new Error(`closed ${event.code}`))
        this.#asked.clear()
        resolve({ code: event.code, reason: event.reason })
      }
    })
  }

  static async open(window: number | null, path = '/__acde_electron/socket'): Promise<TestPage> {
    const headers: Record<string, string> = window === null ? {} : { 'acde-window': String(window) }
    const socket = new WebSocket(`${TestPage.base.replace('http', 'ws')}${path}`, { headers } as never)
    const page = new TestPage(socket)
    await new Promise((resolve, reject) => {
      socket.onopen = resolve
      socket.onerror = () => reject(new Error('the hub refused the socket'))
    })
    for (let i = 0; i < 100 && page.prefs === undefined; i++) await new Promise((resolve) => setTimeout(resolve, 5))
    return page
  }

  send(...items: [Record<string, unknown>, unknown?][]): void {
    const wired = items.map(([head, value]) => ({ head, value: value === undefined ? null : this.codec.pack(value) }))
    for (const message of Wire.encode(wired)) this.#socket.send(message)
  }

  raw(message: Uint8Array): void {
    this.#socket.send(message)
  }

  request(head: Record<string, unknown>, value?: unknown): Promise<unknown> {
    const req = this.#req++
    return new Promise((resolve, reject) => {
      this.#asked.set(req, { resolve, reject })
      this.send([{ ...head, req }, value])
    })
  }

  hello(doc: string, window: number, url: string, more: { boot?: boolean; bw?: number | null; info?: typeof info } = {}): Promise<Welcome> {
    return this.request({ op: 'hello', doc, window, url, boot: more.boot ?? false, bw: more.bw ?? null, info: more.info ?? info }) as Promise<Welcome>
  }

  async next(): Promise<Item<Down>> {
    while (this.#items.length === 0) await new Promise<void>((resolve) => this.#wake.push(resolve))
    return this.#items.shift()!
  }

  async until<T extends Down['t']>(t: T): Promise<{ head: Extract<Down, { t: T }>; value: unknown; args: unknown[] }> {
    for (;;) {
      const item = await this.next()
      if (item.head.t !== t) continue
      const value = item.value ? this.codec.unpack(item.value) : undefined
      return { head: item.head as Extract<Down, { t: T }>, value, args: Array.isArray(value) ? value : [] }
    }
  }

  async calls(count: number): Promise<unknown[][]> {
    const calls: unknown[][] = []
    while (calls.length < count) {
      const { head, args } = await this.until('call')
      calls.push([head.op, ...args])
    }
    return calls
  }

  ops(): string[] {
    return this.made.map((call) => call.head.op)
  }

  /** the first call `op` the main process made, waiting up to `ms` for it; null if none came */
  async call(op: string, ms = 2000): Promise<{ head: Extract<Down, { t: 'call' }>; args: unknown[] } | null> {
    const end = Date.now() + ms
    for (;;) {
      const found = this.made.find((call) => call.head.op === op)
      if (found || Date.now() > end) return found ?? null
      await new Promise<void>((resolve) => {
        this.#wake.push(resolve)
        setTimeout(resolve, 20)
      })
    }
  }

  answer(call: { head: { id: number } }, value: unknown): void {
    this.send([{ op: 'reply', id: call.head.id, ok: true }, value])
  }

  close(): void {
    this.#socket.close()
  }
}

