import type { Socket as UdpSocket } from 'node:dgram'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Server as NetServer } from 'node:net'
import type * as Ffi from 'bun:ffi'
import { EPHEMERAL_PORTS } from '../manifest/localports.ts'
import { CHANNEL_MARK, channelMode, controlMode, serveChannel, serveControl, unserveChannel } from '../session/channel.ts'
import { socketPath } from '../session/sockets.ts'

const dgram = process.getBuiltinModule('node:dgram')
const { chmodSync, lstatSync, mkdirSync, readFileSync, statSync, unlinkSync } = process.getBuiltinModule('node:fs')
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
    throw new RangeError(`acdev: bad port ${String(value)}`)
  }
  return port
}

function envPort(): number {
  const env = process.env
  return toPort(env['BUN_PORT']) ?? toPort(env['PORT']) ?? toPort(env['NODE_PORT']) ?? 3000
}

/**
 * An explicit port 0 asks the system for a free port, which the app reads back and often hands to another
 * program: affine's and langfuse's freePort() listen on 0, close, and give the port to PostgreSQL, Redis or
 * ClickHouse, which bind it over TCP. A socket file cannot be that port (0.sock reports port 0, and a loop that
 * wants several different ports never ends), so it gets a real port on loopback: an installed app's box has a
 * network of its own, and loopback keeps it off the network in development. Only when 0 is the app's own port
 * (PORT=0, backend.port 0), the one the launcher connects to, does it stay <dir>/0.sock.
 */
function ephemeral(port: number): boolean {
  return port === 0 && envPort() !== 0
}

function loopback(host: unknown): string {
  const local = host === '::1' || host === 'localhost' || (typeof host === 'string' && host.startsWith('127.'))
  return local ? host : '127.0.0.1'
}

/** Ports in use this many times over are given up on with the last EADDRINUSE. */
const FREE_TRIES = 64
const handedOut = new Set<number>()
let range: readonly [number, number] | undefined
let cursor: number | undefined

/** The kernel's ephemeral range: backend.localPorts, the box's forwards and system services all lie outside it. */
function ephemeralRange(): readonly [number, number] {
  try {
    const [low, high] = readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/).map(Number)
    if (Number.isInteger(low) && Number.isInteger(high) && low! >= 1024 && low! <= high! && high! <= 65535) {
      return [low!, high!]
    }
  } catch {}
  return EPHEMERAL_PORTS
}

/**
 * The port for the next listen on 0: a port of the ephemeral range this process has not given out before, so a
 * freePort() loop gets a different one every time (the kernel may hand a closed port straight back), from a
 * random start so that processes of one box seldom meet. Not the app's own port, nor one it serves on a socket.
 */
function freePort(): number {
  const [low, high] = (range ??= ephemeralRange())
  const size = high - low + 1
  cursor ??= low + Math.floor(Math.random() * size)
  for (let seen = 0; seen < size; seen++) {
    const port = cursor
    cursor = cursor >= high ? low : cursor + 1
    if (handedOut.has(port) || announced.has(port) || port === envPort()) continue
    handedOut.add(port)
    return port
  }
  const message = `acdev: listen EADDRINUSE: every port of ${low}-${high} was given out already`
  throw Object.assign(new Error(message), { code: 'EADDRINUSE' })
}

function inUse(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'EADDRINUSE'
}

/** Set while listenFree() calls the real listen, which in Bun goes through Bun.listen. */
let passThrough = false

/** Listen on loopback on freePort(), on the next one while a port is taken; the server sees no EADDRINUSE. */
function listenFree(server: NetServer, listen: Fn, mapped: Mapped): NetServer {
  for (const cb of mapped.cb) server.once('listening', cb as () => void)
  const host = loopback(mapped.host)
  const own = Object.hasOwn(server, 'emit')
  const emit = server.emit
  let tries = 0
  const attempt = () => {
    const port = freePort()
    passThrough = true
    try {
      listen.call(server, { ...mapped.options, port, host })
    } finally {
      passThrough = false
    }
  }
  const restore = () => {
    if (own) server.emit = emit
    else delete (server as Partial<NetServer>).emit
  }
  server.emit = function (this: NetServer, event: string | symbol, ...rest: unknown[]) {
    if (event === 'error' && inUse(rest[0]) && ++tries < FREE_TRIES) {
      process.nextTick(() => {
        try {
          attempt()
        } catch (error) {
          restore()
          server.emit('error', error)
        }
      })
      return true
    }
    if (event === 'listening' || event === 'error') restore()
    return emit.call(this, event, ...rest)
  } as NetServer['emit']
  try {
    attempt()
  } catch (error) {
    restore()
    throw error
  }
  return server
}

/** Bun.serve or Bun.listen on loopback on freePort(), on the next one while a port is taken. */
function serveFree(original: Fn, options: Options, rest: unknown[]): unknown {
  const hostname = loopback(options['hostname'])
  for (let tries = 1; ; tries++) {
    try {
      return original.call(Bun, { ...options, port: freePort(), hostname }, ...rest)
    } catch (error) {
      if (!inUse(error) || tries >= FREE_TRIES) throw error
    }
  }
}

function refuse(what: string): never {
  throw Object.assign(new Error(`acdev: ${what}: an acde app listens on unix sockets only`), { code: 'EACCES' })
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
  console.log(`acdev: port ${port} is served through acde, not over TCP: the app's pages reach it `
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

function onUnix(original: Fn, fallback: () => number): Fn {
  return function (this: unknown, ...args: unknown[]) {
    const options = args[0] as Options | null
    if (passThrough || options === null || typeof options !== 'object' || options['unix'] != null) {
      return original.apply(Bun, args)
    }
    const port = toPort(options['port']) ?? fallback()
    if (ephemeral(port)) return serveFree(original, options, args.slice(1))
    const path = prepare(port)
    const server = original.call(Bun, onSocket(options, path), ...args.slice(1)) as Options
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
    return looksBound(server, port, options['hostname'] as string | undefined)
  }
}

function patchBun(): void {
  if (typeof Bun === 'undefined') return
  const bun = Bun as unknown as Record<string, Fn>
  bun['serve'] = onUnix(bun['serve']!, envPort)
  bun['listen'] = onUnix(bun['listen']!, () => 0)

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
    const message = `acdev: listen EADDRINUSE: port ${port} is already served`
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
    const mapped = passThrough ? null : nodeArgs(args)
    if (!mapped) return listen.apply(this, args)
    if (ephemeral(mapped.port)) return listenFree(this, listen, mapped)
    if (channelMode(process.env, typeof Bun !== 'undefined')) {
      announce(mapped.port)
      return listenChannel(this, mapped)
    }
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

async function respond(app: FetchApp, server: object, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const aborted = new AbortController()
  res.once('close', () => {
    if (!res.writableFinished) aborted.abort()
  })
  try {
    let response: unknown
    try {
      response = await app.fetch(toRequest(req, aborted.signal), server)
    } catch (error) {
      if (typeof app.error !== 'function') throw error
      response = await app.error(error)
    }
    if (res.destroyed) return
    if (!(response instanceof Response)) {
      const got = response === undefined ? 'nothing' : typeof response
      throw new TypeError(`acdev: the fetch handler returned ${got}, not a Response`)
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
  const facade = { upgrade: () => false, requestIP: () => null, port, hostname }
  const server = http.createServer((req, res) => void respond(app, facade, req, res))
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
  patchUdp()
}
