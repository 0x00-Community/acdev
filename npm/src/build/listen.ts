import type { Socket as UdpSocket } from 'node:dgram'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Server as NetServer } from 'node:net'
import type * as Ffi from 'bun:ffi'
import { CHANNEL_MARK, channelMode, controlMode, serveChannel, serveControl, unserveChannel } from '../session/channel.ts'
import { watchParent } from '../session/lifeline.ts'
import { socketPath } from '../session/sockets.ts'

const dgram = process.getBuiltinModule('node:dgram')
const { chmodSync, lstatSync, mkdirSync, statSync, unlinkSync } = process.getBuiltinModule('node:fs')
const http = process.getBuiltinModule('node:http')
const https = process.getBuiltinModule('node:https')
const net = process.getBuiltinModule('node:net')
const { dirname } = process.getBuiltinModule('node:path')
const { Readable } = process.getBuiltinModule('node:stream')
const tls = process.getBuiltinModule('node:tls')

type Fn = (...args: unknown[]) => unknown
type Options = Record<PropertyKey, unknown>

const SEND_BUFFER = 1 << 20
const FD_SCAN = 4096
const SOL_SOCKET = 0xffff
const SO_SNDBUF = 0x1001
const AF_UNIX = 1
const SOCKADDR_UN = 106

const INSTALLED = Symbol.for('acde.listen')
const SERVE = Symbol.for('acde.serve')
const live = new Set<string>()

function toPort(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const port = typeof value === 'string' ? Number(value) : value
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`acde: bad port ${String(value)}`)
  }
  return port
}

function envPort(): number {
  const env = process.env
  return toPort(env['BUN_PORT']) ?? toPort(env['PORT']) ?? toPort(env['NODE_PORT']) ?? 3000
}

function refuse(what: string): never {
  throw Object.assign(new Error(`acde: ${what}: an acde app listens on unix sockets only`), { code: 'EACCES' })
}

function prepare(port: number): string {
  const path = socketPath(port)
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') chmodSync(dir, 0o700)
  if (!live.has(path)) {
    try {
      if (lstatSync(path).isSocket()) unlinkSync(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return path
}

const EPHEMERAL = [49152, 65535] as const

/**
 * The port a listen on port 0 gets, as the system would pick one from the ephemeral range: one no socket of this app is
 * at. Every such listen gets its own port (and socket), address() reports it, and the app can hand it to its pages or its
 * other processes, which reach it at localhost:<port> like any other port of the app.
 */
function ephemeralPort(): number {
  const [low, high] = EPHEMERAL
  for (let tries = 0; tries < 64; tries++) {
    const port = low + Math.floor(Math.random() * (high - low + 1))
    try {
      lstatSync(socketPath(port))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return port
    }
  }
  throw Object.assign(new Error('acde: listen on port 0: no free port in the ephemeral range'), { code: 'EADDRINUSE' })
}

type Libc = {
  getsockname(fd: number, address: Uint8Array, length: Uint32Array): number
  setsockopt(fd: number, level: number, name: number, value: Int32Array, length: number): number
}

let libc: Libc | null | undefined

function darwinLibc(): Libc | null {
  if (libc !== undefined) return libc
  libc = null
  if (typeof Bun === 'undefined' || process.platform !== 'darwin') return libc
  try {
    const ffi = process.getBuiltinModule('bun:ffi') as typeof Ffi
    libc = ffi.dlopen('/usr/lib/libSystem.B.dylib', {
      getsockname: { args: ['i32', 'ptr', 'ptr'], returns: 'i32' },
      setsockopt: { args: ['i32', 'i32', 'i32', 'ptr', 'u32'], returns: 'i32' },
    }).symbols as unknown as Libc
  } catch {}
  return libc
}

function widenSendBuffer(path: string): void {
  const c = darwinLibc()
  if (!c) return
  let bound: { dev: number; ino: number }
  try {
    bound = statSync(path)
  } catch {
    return
  }
  const address = new Uint8Array(SOCKADDR_UN)
  const length = new Uint32Array(1)
  const size = new Int32Array([SEND_BUFFER])
  for (let fd = 0; fd < FD_SCAN; fd++) {
    length[0] = SOCKADDR_UN
    if (c.getsockname(fd, address, length) !== 0 || address[1] !== AF_UNIX || length[0] <= 2) continue
    const name = address.subarray(2, Math.min(length[0], SOCKADDR_UN))
    const end = name.indexOf(0)
    try {
      const found = statSync(Buffer.from(end < 0 ? name : name.subarray(0, end)).toString())
      if (found.dev !== bound.dev || found.ino !== bound.ino) continue
    } catch {
      continue
    }
    c.setsockopt(fd, SOL_SOCKET, SO_SNDBUF, size, 4)
    return
  }
}

function controlled(stop: () => unknown): () => void {
  return controlMode(process.env, typeof Bun !== 'undefined') ? serveControl(stop) : () => undefined
}

function onSocket(options: object, path: string): Options {
  const mapped: Options = Object.create(options)
  for (const key of ['port', 'hostname', 'host', 'reusePort', 'ipv6Only']) mapped[key] = undefined
  mapped['unix'] = path
  return mapped
}

const announced = new Set<number>()

function announce(port: number): void {
  if (announced.has(port)) return
  announced.add(port)
  console.log(`acde: port ${port} is served through acde, not over TCP: the app's pages reach it `
    + `(a relative URL such as /api/…, or localhost:${port}); other programs on this machine cannot`)
}

function looksBound<T extends object>(server: T, port: number, hostname?: string): T {
  const host = hostname && hostname !== '0.0.0.0' && hostname !== '::' ? hostname : 'localhost'
  const shown = host.includes(':') ? `[${host}]` : host
  Object.defineProperties(server, {
    port: { configurable: true, value: port },
    hostname: { configurable: true, value: host },
    url: { configurable: true, value: new URL(`http://${shown}:${port}/`) },
  })
  return server
}

interface Mapping {
  readonly fallback: () => number
  readonly options?: (mapped: Options) => void
  readonly server?: (server: Options) => void
}

function onUnix(original: Fn, mapping: Mapping): Fn {
  return function (this: unknown, ...args: unknown[]) {
    const options = args[0] as Options | null
    if (options === null || typeof options !== 'object' || options['unix'] != null) return original.apply(Bun, args)
    const asked = toPort(options['port']) ?? mapping.fallback()
    const port = asked === 0 ? ephemeralPort() : asked
    const path = prepare(port)
    const mapped = onSocket(options, path)
    mapping.options?.(mapped)
    const server = original.call(Bun, mapped, ...args.slice(1)) as Options
    live.add(path)
    widenSendBuffer(path)
    announce(port)
    const stop = server['stop'] as Fn
    const release = controlled(() => (server['stop'] as Fn)())
    server['stop'] = function (...rest: unknown[]) {
      live.delete(path)
      release()
      return stop.apply(server, rest)
    }
    mapping.server?.(server)
    return looksBound(server, port, options['hostname'] as string | undefined)
  }
}

const PEER = { address: '127.0.0.1', family: 'IPv4' } as const

function fromLoopback(socket: { remoteAddress?: unknown }): void {
  if (socket.remoteAddress) return
  Object.defineProperties(socket, {
    remoteAddress: { configurable: true, value: PEER.address },
    remoteFamily: { configurable: true, value: PEER.family },
  })
}

function serveQuietly(mapped: Options): void {
  if (mapped['idleTimeout'] === undefined) mapped['idleTimeout'] = 0
}

function served(server: Options): void {
  const requestIP = server['requestIP'] as Fn
  server['requestIP'] = function (request: unknown) {
    return requestIP.call(server, request) ?? { ...PEER, port: 0 }
  }
}

function listenedFromLoopback(mapped: Options): void {
  const handlers = mapped['socket'] as Options | null | undefined
  if (handlers === null || typeof handlers !== 'object') return
  const open = handlers['open'] as Fn | undefined
  const wrapped: Options = Object.create(handlers)
  wrapped['open'] = function (socket: { remoteAddress?: unknown }, ...rest: unknown[]) {
    fromLoopback(socket)
    return open?.call(handlers, socket, ...rest)
  }
  mapped['socket'] = wrapped
}

function patchBun(): void {
  if (typeof Bun === 'undefined') return
  const bun = Bun as unknown as Record<string, Fn>
  bun['serve'] = onUnix(bun['serve']!, { fallback: envPort, options: serveQuietly, server: served })
  bun['listen'] = onUnix(bun['listen']!, { fallback: () => 0, options: listenedFromLoopback })

  const udp = bun['udpSocket']
  if (udp) {
    bun['udpSocket'] = function (this: unknown, ...args: unknown[]) {
      const options = args[0] as Options | null
      if (options && typeof options === 'object' && toPort(options['port'])) {
        refuse(`UDP socket on port ${String(options['port'])}`)
      }
      return udp.apply(Bun, args)
    }
  }
}

function nodeArgs(args: unknown[]): { port: number; host: string | undefined; options: Options; cb: unknown[] } | null {
  const rest = [...args]
  const cb = typeof rest.at(-1) === 'function' ? [rest.pop()] : []
  const first = rest[0]
  if (first !== null && typeof first === 'object') {
    const o = first as Options
    if (o['path'] != null) return null
    if ('fd' in o || '_handle' in o || first instanceof net.Server || first instanceof net.Socket) {
      refuse('listen on a handle or file descriptor')
    }
    const options: Options = {}
    for (const key of ['backlog', 'exclusive', 'readableAll', 'writableAll', 'signal']) {
      if (o[key] !== undefined) options[key] = o[key]
    }
    return { port: toPort(o['port']) ?? 0, host: typeof o['host'] === 'string' ? o['host'] : undefined, options, cb }
  }
  if (typeof first === 'string' && !(Number(first) >= 0)) return null
  const options: Options = {}
  const backlog = rest.slice(1).find((arg) => typeof arg === 'number')
  if (backlog !== undefined) options['backlog'] = backlog
  return { port: toPort(first) ?? 0, host: typeof rest[1] === 'string' ? rest[1] : undefined, options, cb }
}

type Mapped = NonNullable<ReturnType<typeof nodeArgs>>

function listenChannel(server: NetServer, mapped: Mapped): NetServer {
  const { port } = mapped
  const host = mapped.host && net.isIP(mapped.host) ? mapped.host : '::'
  for (const cb of mapped.cb) server.once('listening', cb as () => void)
  if (!serveChannel(port, (socket) => void server.emit('connection', socket), () => server.close())) {
    const message = `acde: listen EADDRINUSE: port ${port} is already served`
    const taken = Object.assign(new Error(message), { code: 'EADDRINUSE' })
    process.nextTick(() => server.emit('error', taken))
    return server
  }
  let listening = true
  const close = (Object.getPrototypeOf(server) as { close: Fn }).close
  const stop = () => {
    if (!listening) return false
    listening = false
    unserveChannel(port)
    return true
  }
  Object.defineProperties(server, {
    listening: { configurable: true, get: () => listening },
    address: {
      configurable: true,
      writable: true,
      value: () => (listening ? { address: host, family: net.isIPv6(host) ? 'IPv6' : 'IPv4', port } : null),
    },
    close: {
      configurable: true,
      writable: true,
      value: function (this: NetServer, cb?: (error?: Error) => void) {
        const was = stop()
        if (typeof cb === 'function') {
          const notRunning = Object.assign(new Error('Server is not running.'), { code: 'ERR_SERVER_NOT_RUNNING' })
          this.once('close', () => (was ? cb() : cb(notRunning)))
        }
        return close.call(this)
      },
    },
  })
  const signal = mapped.options['signal'] as AbortSignal | undefined
  if (signal?.aborted) stop()
  else signal?.addEventListener('abort', () => server.close(), { once: true })
  process.nextTick(() => (listening ? server.emit('listening') : undefined))
  return server
}

const patched = new WeakSet<object>()

function patchListen(proto: object): void {
  if (!Object.hasOwn(proto, 'listen') || patched.has(proto)) return
  patched.add(proto)
  const target = proto as { listen: Fn }
  const listen = target.listen
  target.listen = function (this: NetServer, ...args: unknown[]) {
    const mapped = nodeArgs(args)
    if (!mapped) return listen.apply(this, args)
    if (channelMode(process.env, typeof Bun !== 'undefined')) {
      announce(mapped.port)
      return listenChannel(this, mapped)
    }
    if (mapped.port === 0) mapped.port = ephemeralPort()
    const path = prepare(mapped.port)
    const server = this as NetServer & { address: Fn }
    delete (server as Partial<typeof server>).address
    const address = server.address
    const host = mapped.host && net.isIP(mapped.host) ? mapped.host : '::'
    Object.defineProperty(server, 'address', {
      configurable: true,
      writable: true,
      value: function (this: NetServer) {
        const real = address.call(this)
        return real == null ? real : { address: host, family: net.isIPv6(host) ? 'IPv6' : 'IPv4', port: mapped.port }
      },
    })
    const peers = server instanceof tls.Server ? ['connection', 'secureConnection'] : ['connection']
    for (const event of peers) server.prependListener(event, fromLoopback)
    server.once('close', () => {
      for (const event of peers) server.off(event, fromLoopback)
    })
    server.once('listening', () => {
      live.add(path)
      widenSendBuffer(path)
      announce(mapped.port)
      const release = controlled(() => new Promise((done) => server.close(done)))
      server.once('close', release)
    })
    server.once('close', () => live.delete(path))
    return listen.call(this, { ...mapped.options, path }, ...mapped.cb)
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0', '::'])

/**
 * The socket this app serves a loopback port on, if it does: a connection from the app's own processes to
 * 127.0.0.1:<port> (a worker's health check, one backend process calling another) goes where the listen went, since the
 * port itself is not bound. Ports no process of the app serves stay TCP, so local services of the machine still answer.
 */
function servedSocket(host: unknown, port: unknown): string | null {
  const name = typeof host === 'string' && host ? host.toLowerCase() : 'localhost'
  if (!LOOPBACK.has(name)) return null
  let number: number | undefined
  try {
    number = toPort(port)
  } catch {
    return null
  }
  if (!number) return null
  try {
    const path = socketPath(number)
    return lstatSync(path).isSocket() ? path : null
  } catch {
    return null
  }
}

/** net.Socket#connect, which net.connect, http's agents, tls.connect and Node's fetch all end in, in its three forms. */
function patchConnect(): void {
  const proto = net.Socket.prototype as unknown as { connect: Fn }
  const connect = proto.connect
  proto.connect = function (this: unknown, ...args: unknown[]) {
    // net.connect hands over its arguments already normalized, as one array [options, cb]
    const list = Array.isArray(args[0]) ? (args[0] as unknown[]) : args
    const first = list[0]
    const cb = list.find((arg) => typeof arg === 'function')
    let path: string | null = null
    let options: Options | null = null
    if (first !== null && typeof first === 'object') {
      const o = first as Options
      if (o['path'] == null) {
        path = servedSocket(o['host'] ?? o['hostname'], o['port'])
        if (path) {
          options = { ...o, path }
          for (const key of ['host', 'hostname', 'port', 'family', 'localAddress', 'localPort', 'lookup', 'autoSelectFamily']) delete options[key]
        }
      }
    } else if (typeof first === 'number' || (typeof first === 'string' && first !== '' && Number(first) >= 0)) {
      path = servedSocket(typeof list[1] === 'string' ? list[1] : undefined, first)
      if (path) options = { path }
    }
    if (!options) return connect.apply(this, args)
    return connect.apply(this, cb ? [options, cb] : [options])
  }
}

function servedUrl(input: unknown): string | null {
  const href = input instanceof Request ? input.url : input instanceof URL ? input.href : typeof input === 'string' ? input : null
  if (href === null || !URL.canParse(href)) return null
  const url = new URL(href)
  return url.protocol === 'http:' ? servedSocket(url.hostname, url.port || 80) : null
}

function routedFetch(original: typeof fetch): typeof fetch {
  const routed = function (this: unknown, input: unknown, init?: Options) {
    const path = init?.['unix'] == null ? servedUrl(input) : null
    return original.call(this, input as Parameters<typeof fetch>[0], (path ? { ...init, unix: path } : init) as RequestInit)
  }
  return Object.assign(routed, original) as typeof fetch
}

function patchFetch(): void {
  if (typeof Bun !== 'undefined') globalThis.fetch = routedFetch(globalThis.fetch)
}

function patchUdp(): void {
  const proto = dgram.Socket.prototype as unknown as { bind: Fn }
  const bind = proto.bind
  proto.bind = function (this: UdpSocket, ...args: unknown[]) {
    const first = args[0]
    const port =
      first !== null && typeof first === 'object' ? (first as Options)['port'] : typeof first === 'function' ? 0 : first
    if (toPort(port)) refuse(`UDP bind to port ${String(port)}`)
    return bind.apply(this, args)
  }
}

interface FetchApp {
  fetch(this: FetchApp, request: Request, server: object): unknown
  error?(this: FetchApp, error: unknown): unknown
  port?: unknown
  hostname?: unknown
  unix?: unknown
}

const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'http2-settings', 'proxy-connection'])

function toRequest(req: IncomingMessage, signal: AbortSignal): Request {
  const headers = new Headers()
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i]!
    if (name.startsWith(':') || HOP.has(name.toLowerCase())) continue
    try {
      headers.append(name, req.rawHeaders[i + 1]!)
    } catch {}
  }
  const method = req.method ?? 'GET'
  const body = method === 'GET' || method === 'HEAD' ? null : (Readable.toWeb(req) as ReadableStream<Uint8Array>)
  const init: RequestInit & { duplex?: 'half' } = { method, headers, signal, ...(body && { body, duplex: 'half' }) }
  return new Request(new URL(req.url ?? '/', `http://${req.headers.host || 'localhost'}`).href, init)
}

async function send(response: Response, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const head: string[] = []
  for (const [name, value] of response.headers) if (name !== 'set-cookie') head.push(name, value)
  for (const cookie of response.headers.getSetCookie()) head.push('set-cookie', cookie)
  res.writeHead(response.status, response.statusText || undefined, head)
  if (!response.body || req.method === 'HEAD') {
    res.end()
    await response.body?.cancel().catch(() => undefined)
    return
  }
  const reader = response.body.getReader()
  res.once('close', () => {
    if (!res.writableFinished) reader.cancel().catch(() => undefined)
  })
  const writable = () =>
    new Promise<void>((resolve) => {
      const done = () => {
        res.off('drain', done)
        res.off('close', done)
        resolve()
      }
      res.on('drain', done)
      res.on('close', done)
    })
  for (;;) {
    const { done, value } = await reader.read()
    if (done || res.destroyed) break
    if (!res.write(value)) await writable()
  }
  if (!res.destroyed) res.end()
}

async function respond(
  app: FetchApp,
  server: object,
  req: IncomingMessage,
  res: ServerResponse,
  peers: WeakMap<Request, IncomingMessage['socket']>,
): Promise<void> {
  const aborted = new AbortController()
  res.once('close', () => {
    if (!res.writableFinished) aborted.abort()
  })
  try {
    let response: unknown
    try {
      const request = toRequest(req, aborted.signal)
      peers.set(request, req.socket)
      response = await app.fetch(request, server)
    } catch (error) {
      if (typeof app.error !== 'function') throw error
      response = await app.error(error)
    }
    if (res.destroyed) return
    if (!(response instanceof Response)) {
      const got = response === undefined ? 'nothing' : typeof response
      throw new TypeError(`acde: the fetch handler returned ${got}, not a Response`)
    }
    await send(response, req, res)
  } catch (error) {
    console.error(error)
    if (res.headersSent) res.destroy()
    else res.writeHead(500, { 'content-type': 'text/plain' }).end('Internal Server Error')
  }
}

function serve(app: FetchApp): object | undefined {
  if (!app || typeof app.fetch !== 'function') return undefined
  const port = toPort(app.port) ?? envPort()
  const hostname = typeof app.hostname === 'string' ? app.hostname : 'localhost'
  const peers = new WeakMap<Request, IncomingMessage['socket']>()
  const requestIP = (request: Request) => {
    const socket = peers.get(request)
    if (!socket?.remoteAddress) return null
    return { address: socket.remoteAddress, family: socket.remoteFamily, port: socket.remotePort ?? 0 }
  }
  const facade = { upgrade: () => false, requestIP, port, hostname }
  const server = http.createServer((req, res) => void respond(app, facade, req, res, peers))
  if (typeof app.unix === 'string' && app.unix) server.listen(app.unix)
  else if (typeof app.hostname === 'string' && app.hostname) server.listen(port, app.hostname)
  else server.listen(port)
  return server
}

const global = globalThis as Record<symbol, unknown>
if (!global[INSTALLED]) {
  global[INSTALLED] = CHANNEL_MARK
  if (typeof Bun === 'undefined') global[SERVE] = serve
  patchBun()
  if (typeof Bun === 'undefined') process.setSourceMapsEnabled?.(true)
  for (const Server of [net.Server, http.Server, https.Server, tls.Server]) patchListen(Server.prototype)
  if (!channelMode(process.env, typeof Bun !== 'undefined')) {
    patchConnect()
    patchFetch()
  }
  patchUdp()
  watchParent()
}
