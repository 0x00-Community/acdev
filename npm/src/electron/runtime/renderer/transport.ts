import { Codec } from '../codec.ts'
import { BASE, type FromPage, type Hello, type ToPage, type Welcome } from '../protocol.ts'

type Call = (op: string, args: unknown[]) => unknown

export interface PortSink {
  deliver(id: string, data: unknown, ports: readonly string[]): void
  closed(id: string): void
}

const nativeFetch = globalThis.fetch.bind(globalThis)
const NativeEventSource = globalThis.EventSource
const NativeXhr = globalThis.XMLHttpRequest
const xhrOpen = NativeXhr.prototype.open
const xhrSend = NativeXhr.prototype.send
const xhrHeader = NativeXhr.prototype.setRequestHeader
const xhrText = Object.getOwnPropertyDescriptor(NativeXhr.prototype, 'responseText')!.get!
const stringify = JSON.stringify
const parse = JSON.parse

function postSync(body: string): string {
  const request = new NativeXhr()
  xhrOpen.call(request, 'POST', `${BASE}/rpc`, false)
  xhrHeader.call(request, 'content-type', 'application/json')
  xhrSend.call(request, body)
  return xhrText.call(request) as string
}

export class Transport {
  readonly doc: string
  readonly codec: Codec
  #seq = 1
  #source: EventSource | null = null
  #calls: Call = () => undefined
  #ipc: (channel: string, args: unknown[], ports: readonly string[]) => void = () => {}
  #ports: PortSink = { deliver: () => {}, closed: () => {} }

  constructor(codec: Codec) {
    this.codec = codec
    this.doc = `${Date.now().toString(36)}-${globalThis.crypto.randomUUID().replaceAll('-', '')}`
  }

  async hello(hello: Omit<Hello, 'op' | 'doc'>): Promise<Welcome> {
    return (await this.#post({ op: 'hello', doc: this.doc, ...hello })) as Welcome
  }

  listen(calls: Call, ipc: (channel: string, args: unknown[], ports: readonly string[]) => void, ports: PortSink): void {
    this.#calls = calls
    this.#ipc = ipc
    this.#ports = ports
    const source = new NativeEventSource(`${BASE}/events?doc=${encodeURIComponent(this.doc)}`)
    source.onmessage = (event) => this.#message(parse(String(event.data)) as ToPage)
    this.#source = source
  }

  close(): void {
    this.#source?.close()
    this.#source = null
  }

  #message(message: ToPage): void {
    if (message.t === 'ipc') return this.#ipc(message.channel, this.codec.decodeArgs(message.args), message.ports ?? [])
    if (message.t === 'port') return this.#ports.deliver(message.id, this.codec.decode(message.data), message.ports)
    if (message.t === 'portclose') return this.#ports.closed(message.id)
    const id = message.id
    let result: unknown
    try {
      result = this.#calls(message.op, this.codec.decodeArgs(message.args))
    } catch (error) {
      void this.#reply(id, false, error)
      return
    }
    Promise.resolve(result).then(
      (value) => this.#reply(id, true, value),
      (error) => this.#reply(id, false, error),
    )
  }

  #reply(id: number, ok: boolean, value: unknown): Promise<unknown> {
    return this.#post({ op: 'reply', doc: this.doc, id, ok, value: this.codec.encode(value) }).catch(() => undefined)
  }

  send(channel: string, args: unknown[], ports: readonly string[] = []): void {
    const message: FromPage = { op: 'ipc', doc: this.doc, seq: this.#seq++, channel, args: this.codec.encodeArgs(args), ...(ports.length > 0 && { ports }) }
    void this.#post(message).catch(() => undefined)
  }

  port(id: string, data: unknown, ports: readonly string[]): void {
    void this.#post({ op: 'port', doc: this.doc, seq: this.#seq++, id, data: this.codec.encode(data), ...(ports.length > 0 && { ports }) }).catch(() => undefined)
  }

  portClose(id: string): void {
    void this.#post({ op: 'portclose', doc: this.doc, seq: this.#seq++, id }).catch(() => undefined)
  }

  invoke(channel: string, args: unknown[]): Promise<unknown> {
    return this.#post({ op: 'invoke', doc: this.doc, seq: this.#seq++, channel, args: this.codec.encodeArgs(args) })
  }

  node(module: string, member: string, args: unknown[]): Promise<unknown> {
    return this.#post({ op: 'node', doc: this.doc, seq: this.#seq++, module, member, args: this.codec.encodeArgs(args) })
  }

  nodeSync(module: string, member: string, args: unknown[]): unknown {
    const message: FromPage = { op: 'node', doc: this.doc, seq: this.#seq++, module, member, args: this.codec.encodeArgs(args), blocking: true }
    let text: string
    try {
      text = postSync(stringify(message))
    } catch (error) {
      void this.#post(message).catch(() => undefined)
      throw error
    }
    return this.#answer(text)
  }

  sendSync(channel: string, args: unknown[]): unknown {
    const message: FromPage = { op: 'sync', doc: this.doc, seq: this.#seq++, channel, args: this.codec.encodeArgs(args) }
    let text: string
    try {
      text = postSync(stringify(message))
    } catch (error) {
      void this.#post(message).catch(() => undefined)
      console.warn(`[electron] ipcRenderer.sendSync(${JSON.stringify(channel)}): ${(error as Error).message}; sent without waiting, the answer is undefined`)
      return undefined
    }
    return this.#answer(text)
  }

  event(name: string, data: unknown = null): void {
    void this.#post({ op: 'event', doc: this.doc, name, data: this.codec.encode(data) }).catch(() => undefined)
  }

  async prefs(window: number): Promise<{ readonly contextIsolation: boolean } | null> {
    return (await this.#post({ op: 'prefs', doc: this.doc, window })) as { readonly contextIsolation: boolean } | null
  }

  async askClose(): Promise<boolean> {
    return (await this.#post({ op: 'close', doc: this.doc })) === true
  }

  menu(item: string, accelerator: boolean): void {
    void this.#post({ op: 'menu', doc: this.doc, item, accelerator }).catch(() => undefined)
  }

  async #post(message: FromPage): Promise<unknown> {
    const response = await nativeFetch(`${BASE}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: stringify(message) })
    return this.#answer(await response.text())
  }

  #answer(text: string): unknown {
    const { ok, value } = parse(text) as { ok: boolean; value: string }
    const decoded = this.codec.decode(value)
    if (!ok) throw decoded instanceof Error ? decoded : new Error(String(decoded))
    return decoded
  }
}
