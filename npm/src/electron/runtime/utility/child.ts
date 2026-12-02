import type { EventEmitter as NodeEmitter } from 'node:events'
import { Codec } from '../codec.ts'
import { ElectronBindings } from '../bindings.ts'
import { asarSupport } from '../asar/modules.ts'
import { netRequest } from '../net-request.ts'
import { PortRouter, type PortLink } from '../main/ports.ts'
import { GLOBAL, UTILITY_ENV, type FromChild, type ToChild, type UtilitySetup } from '../protocol.ts'

const NODE_BINDING = (process as unknown as { _linkedBinding?: (name: string) => unknown })._linkedBinding?.bind(process)
const { EventEmitter } = process.getBuiltinModule('node:events')
const { pathToFileURL } = process.getBuiltinModule('node:url')

function send(message: FromChild): void {
  if (!process.connected) return
  try {
    process.send!(message)
  } catch {}
}

function setProcess(setup: UtilitySetup, parentPort: NodeEmitter): void {
  const versions = process.versions as Record<string, string>
  for (const [key, value] of Object.entries({ electron: setup.electron, chrome: setup.chrome })) {
    try {
      Object.defineProperty(versions, key, { value, enumerable: true, configurable: true, writable: false })
    } catch {
      versions[key] = value
    }
  }
  const extra = process as unknown as Record<string, unknown>
  extra['type'] = 'utility'
  extra['parentPort'] = parentPort
  extra['resourcesPath'] = setup.resourcesPath
  new ElectronBindings().install(extra, NODE_BINDING)
  extra['sandboxed'] = false
  extra['contextIsolated'] = false
  extra['getCreationTime'] = () => Date.now()
  extra['getProcessMemoryInfo'] = async () => ({ private: 0, shared: 0, residentSet: 0 })
  extra['getSystemMemoryInfo'] = () => ({ total: 0, free: 0 })
  extra['getHeapStatistics'] = () => ({})
  extra['crash'] = () => process.abort()
  extra['title'] = setup.serviceName
  process.argv.splice(1, 1, setup.module)
}

class ParentPort extends (EventEmitter as unknown as new () => NodeEmitter) {
  readonly #queue: object[] = []
  #started = false

  constructor() {
    super()
    this.on('newListener', (name: string) => {
      if (name === 'message' && this.listenerCount('message') === 0) setImmediate(() => this.#start())
    })
    this.on('removeListener', (name: string) => {
      if (name === 'message' && this.listenerCount('message') === 0) this.#started = false
    })
  }

  #start(): void {
    if (this.listenerCount('message') === 0) return
    this.#started = true
    while (this.#started && this.#queue.length > 0) this.emit('message', this.#queue.shift())
  }

  received(event: object): void {
    if (this.#started) this.emit('message', event)
    else this.#queue.push(event)
  }

  postMessage(message: unknown): void {
    send({ t: 'parent', data: codec.pack(message) })
  }
}

const setup = JSON.parse(process.env[UTILITY_ENV] ?? 'null') as UtilitySetup | null
if (!setup || typeof process.send !== 'function') throw new Error('this module runs as an Electron utility process forked by the acde Electron shim')
delete process.env[UTILITY_ENV]
const codec = new Codec({ buffer: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) })
const router = new PortRouter(codec, `${setup.prefix}m`)
const parent: PortLink = {
  name: 'parent',
  deliver: (id, data, ports) => send({ t: 'port', id, data, ports: [...ports] }),
  closed: (id) => send({ t: 'portclose', id }),
}
const parentPort = new ParentPort()
const bridged = (ids: unknown): string[] =>
  (Array.isArray(ids) ? ids.map(String) : []).filter((id) => !id.startsWith(setup.prefix) && !router.known(id)).map((id) => router.bridged(parent, id))

process.on('message', (raw: unknown) => {
  const message = raw as ToChild
  if (!message || typeof message !== 'object') return
  switch (message.t) {
    case 'parent':
      parentPort.received({ data: codec.unpack(Codec.packed(message.data)), ports: bridged(message.ports).map((id) => router.main(id)) })
      return
    case 'port': {
      const id = String(message.id)
      if (router.owns(parent, id)) router.send(id, Codec.packed(message.data), bridged(message.ports))
      return
    }
    case 'portclose': {
      const id = String(message.id)
      if (router.owns(parent, id)) router.close(id)
      return
    }
  }
})
process.on('disconnect', () => process.exit(0))
send({ t: 'ready' })
const support = asarSupport()
setProcess(setup, parentPort)
;(globalThis as Record<symbol, unknown>)[Symbol.for(GLOBAL)] = {
  parentPort,
  net: {
    fetch: (input: Parameters<typeof fetch>[0], init?: RequestInit) => fetch(input, init),
    request: netRequest({ first: (request) => fetch(request), network: (request) => fetch(request) }),
    isOnline: () => true,
    online: true,
  },
  systemPreferences: {
    getUserDefault: () => undefined,
    getMediaAccessStatus: () => 'granted',
    isTrustedAccessibilityClient: () => false,
  },
}
if (!support.modules && support.asar.split(setup.module))
  throw new Error(`[electron] utilityProcess ${setup.module} is in an asar archive; loading modules from an archive needs Node.js 22.15 or later (module.registerHooks)`)
await import(pathToFileURL(setup.module).href)
