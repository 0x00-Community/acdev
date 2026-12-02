import type { EventEmitter as NodeEmitter } from 'node:events'
import { Codec, type Packed } from '../codec.ts'
import { note } from './report.ts'

const { EventEmitter } = process.getBuiltinModule('node:events')

export interface PortLink {
  readonly name: string
  deliver(id: string, data: Packed, ports: readonly string[]): void
  closed(id: string): void
}

type Place = { readonly kind: 'main'; readonly port: MessagePortMain } | { readonly kind: 'link'; readonly link: PortLink }

interface Endpoint {
  readonly id: string
  readonly peer: string
  at: Place | null
  readonly queue: { data: Packed; ports: string[] }[]
  closed: boolean
}

export class PortRouter {
  readonly codec: Codec
  readonly #prefix: string
  readonly #endpoints = new Map<string, Endpoint>()
  #next = 1

  constructor(codec: Codec, prefix = 'm') {
    this.codec = codec
    this.#prefix = prefix
  }

  #id(): string {
    return `${this.#prefix}${this.#next++}`
  }

  #add(id: string, peer: string): Endpoint {
    const endpoint: Endpoint = { id, peer, at: null, queue: [], closed: false }
    this.#endpoints.set(id, endpoint)
    return endpoint
  }

  channel(): { port1: MessagePortMain; port2: MessagePortMain } {
    const [a, b] = [this.#id(), this.#id()]
    this.#add(a, b)
    this.#add(b, a)
    return { port1: this.main(a), port2: this.main(b) }
  }

  bridged(link: PortLink, given: string): string {
    if (this.#endpoints.has(given)) throw new Error(`port ${given} exists already`)
    const other = this.#id()
    this.#add(given, other).at = { kind: 'link', link }
    this.#add(other, given)
    return other
  }

  paired(link: PortLink, a: string, b: string): void {
    if (this.#endpoints.has(a) || this.#endpoints.has(b)) throw new Error(`port ${a} or ${b} exists already`)
    this.#add(a, b).at = { kind: 'link', link }
    this.#add(b, a).at = { kind: 'link', link }
  }

  known(id: string): boolean {
    return this.#endpoints.has(id)
  }

  owns(link: PortLink, id: string): boolean {
    const at = this.#endpoints.get(id)?.at
    return at?.kind === 'link' && at.link === link
  }

  main(id: string): MessagePortMain {
    const endpoint = this.#endpoints.get(id)
    if (!endpoint) throw new Error(`no port ${id}`)
    if (endpoint.at?.kind === 'main') return endpoint.at.port
    const port = new MessagePortMain(this, id)
    this.#move(endpoint, { kind: 'main', port })
    return port
  }

  give(link: PortLink, ids: readonly string[]): void {
    for (const id of ids) {
      const endpoint = this.#endpoints.get(id)
      if (endpoint) this.#move(endpoint, { kind: 'link', link })
    }
  }

  detach(port: MessagePortMain): string {
    const endpoint = this.#endpoints.get(port.id)
    if (!endpoint || endpoint.at?.kind !== 'main' || endpoint.at.port !== port) throw new Error('the port was transferred already')
    endpoint.at = null
    port.detached()
    return endpoint.id
  }

  #move(endpoint: Endpoint, at: Place): void {
    endpoint.at = at
    if (endpoint.closed) return this.#tellClosed(endpoint)
    if (at.kind === 'main' && !at.port.started) return
    this.#flush(endpoint)
  }

  #flush(endpoint: Endpoint): void {
    for (const queued of endpoint.queue.splice(0)) this.#hand(endpoint, queued.data, queued.ports)
  }

  started(port: MessagePortMain): void {
    const endpoint = this.#endpoints.get(port.id)
    if (endpoint?.at?.kind === 'main' && endpoint.at.port === port) this.#flush(endpoint)
  }

  send(from: string, data: Packed, ports: readonly string[]): void {
    const sender = this.#endpoints.get(from)
    if (!sender || sender.closed) return
    const target = this.#endpoints.get(sender.peer)
    if (!target || target.closed) return
    const ready = target.at && (target.at.kind !== 'main' || target.at.port.started)
    if (ready) this.#hand(target, data, [...ports])
    else target.queue.push({ data, ports: [...ports] })
  }

  #hand(target: Endpoint, data: Packed, ports: string[]): void {
    const at = target.at!
    if (at.kind === 'link') {
      at.link.deliver(target.id, data, ports)
      this.give(at.link, ports)
      return
    }
    let value: unknown
    try {
      value = this.codec.unpack(data)
    } catch (error) {
      // a value that is not even JSON comes from a peer that does not speak the codec: the message is dropped, the receiver never sees it
      note(`a message for port ${target.id} does not decode (${(error as Error)?.message ?? error}); it is dropped`)
      for (const id of ports) this.close(id)
      return
    }
    at.port.received(value, ports.map((id) => this.main(id)))
  }

  close(id: string): void {
    const endpoint = this.#endpoints.get(id)
    if (!endpoint || endpoint.closed) return
    endpoint.closed = true
    const peer = this.#endpoints.get(endpoint.peer)
    this.#endpoints.delete(id)
    if (!peer || peer.closed) {
      this.#endpoints.delete(endpoint.peer)
      return
    }
    peer.closed = true
    this.#tellClosed(peer)
  }

  #tellClosed(endpoint: Endpoint): void {
    const at = endpoint.at
    if (!at) return
    this.#endpoints.delete(endpoint.id)
    if (at.kind === 'link') at.link.closed(endpoint.id)
    else at.port.peerClosed()
  }

  forget(link: PortLink): void {
    for (const endpoint of [...this.#endpoints.values()]) {
      if (endpoint.at?.kind === 'link' && endpoint.at.link === link) this.close(endpoint.id)
    }
  }
}

export class MessagePortMain extends (EventEmitter as unknown as new () => NodeEmitter) {
  readonly id: string
  readonly #router: PortRouter
  #started = false
  #detached = false
  #closed = false

  constructor(router: PortRouter, id: string) {
    super()
    this.#router = router
    this.id = id
  }

  get started(): boolean {
    return this.#started
  }

  postMessage(message: unknown, transfer: readonly unknown[] = []): void {
    if (this.#detached || this.#closed) return
    const ports = (Array.isArray(transfer) ? transfer : []).map((port) => {
      if (!(port instanceof MessagePortMain)) throw new TypeError('MessagePortMain.postMessage: transfer lists MessagePortMain objects')
      if (port === this) throw new Error('MessagePortMain.postMessage: a port cannot transfer itself')
      return this.#router.detach(port)
    })
    this.#router.send(this.id, this.#router.codec.pack(message), ports)
  }

  start(): void {
    if (this.#started) return
    this.#started = true
    this.#router.started(this)
  }

  close(): void {
    if (this.#closed || this.#detached) return
    this.#closed = true
    setImmediate(() => this.emit('close'))
    this.#router.close(this.id)
  }

  received(data: unknown, ports: MessagePortMain[]): void {
    setImmediate(() => this.emit('message', { data, ports }))
  }

  peerClosed(): void {
    if (this.#closed) return
    this.#closed = true
    setImmediate(() => this.emit('close'))
  }

  detached(): void {
    this.#detached = true
  }
}

export function channelClass(router: () => PortRouter): new () => { port1: MessagePortMain; port2: MessagePortMain } {
  return class MessageChannelMain {
    readonly port1: MessagePortMain
    readonly port2: MessagePortMain

    constructor() {
      const { port1, port2 } = router().channel()
      this.port1 = port1
      this.port2 = port2
    }
  }
}
