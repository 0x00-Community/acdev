import type { Transport } from './transport.ts'

const NativeChannel = globalThis.MessageChannel
const NativePort = globalThis.MessagePort
const clone = globalThis.structuredClone

export class PagePorts {
  readonly #transport: Transport
  readonly #ports = new Map<string, MessagePort>()
  #next = 1

  constructor(transport: Transport) {
    this.#transport = transport
  }

  adopt(ids: readonly string[]): MessagePort[] {
    return ids.map((id) => {
      const channel = new NativeChannel()
      this.#bind(id, channel.port2)
      return channel.port1
    })
  }

  bridge(transfer: readonly unknown[]): string[] {
    const ports = transfer.map((port, i) => {
      if (!(port instanceof NativePort)) throw new TypeError(`Failed to execute 'postMessage': the transfer list holds MessagePorts only (item ${i} is not one).`)
      return port
    })
    const owned = clone(ports, { transfer: ports }) as MessagePort[]
    return owned.map((port) => {
      const id = `${this.#transport.doc}.${this.#next++}`
      this.#bind(id, port)
      return id
    })
  }

  deliver(id: string, data: unknown, ids: readonly string[]): void {
    const port = this.#ports.get(id)
    const adopted = this.adopt(ids)
    if (!port) {
      for (const other of adopted) other.close()
      return
    }
    port.postMessage(data, adopted)
  }

  closed(id: string): void {
    const port = this.#ports.get(id)
    if (!port) return
    this.#ports.delete(id)
    port.close()
  }

  #bind(id: string, port: MessagePort): void {
    this.#ports.set(id, port)
    port.onmessage = (event) => {
      if (this.#ports.get(id) !== port) return
      this.#transport.port(id, event.data, this.bridge(event.ports))
    }
    port.addEventListener('close', () => {
      if (this.#ports.get(id) !== port) return
      this.#ports.delete(id)
      this.#transport.portClose(id)
    })
  }
}
