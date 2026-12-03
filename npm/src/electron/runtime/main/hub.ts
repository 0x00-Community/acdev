import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import { Codec, type Packed } from '../codec.ts'
import { APP_FILES, APP_ORIGIN, BASE, BOOT_PAGE, SCHEME_HEADER, SCHEME_URL_HEADER, SOCKET, START, WINDOW_HEADER, type Blocking, type Down, type Hello, type Up, type Welcome } from '../protocol.ts'
import { Reassembly, Wire, type Item } from '../wire.ts'
import { note } from './report.ts'

const http = process.getBuiltinModule('node:http')

/** a page's document: it said hello on its own socket, which carries everything else it says and hears */
export interface Doc {
  readonly id: string
  readonly window: number
  boot: boolean
  url: string
  closing: boolean
  /** told to go elsewhere (navigate, reload, a boot page given its URL): no page to open a window through */
  leaving: boolean
  gone: boolean
  expected: number
  readonly held: Map<number, () => void>
  readonly done: Set<number>
}

export interface HubOwner {
  hello(doc: Doc, hello: Hello): Promise<Welcome>
  ipc(doc: Doc, channel: string, args: unknown[], ports: readonly string[]): void
  port(doc: Doc, id: string, data: Packed, ports: readonly string[]): void
  portClose(doc: Doc, id: string): void
  invoke(doc: Doc, channel: string, args: unknown[]): Promise<unknown>
  sync(doc: Doc, channel: string, args: unknown[]): unknown
  event(doc: Doc, name: string, data: unknown): void
  close(doc: Doc): Promise<boolean>
  menu(doc: Doc, item: string, accelerator: boolean): void
  disconnected(doc: Doc): void
  protocol(scheme: string, request: Request): Promise<Response> | null
  node(doc: Doc, module: string, member: string, args: unknown[]): Promise<unknown>
  prefs(window: number): { readonly contextIsolation: boolean } | null
  /** the page a window that asks for the entry opens at, once it has one; null: the boot page */
  start(window: number, bw: number | null, left: AbortSignal): Promise<string | null>
  bootPage(): string
  appFile(pathname: string): Promise<Uint8Array | null>
}

interface Socket {
  readonly ws: WebSocket
  readonly window: number
  readonly reassembly: Reassembly
  doc: Doc | null
  greeting: boolean
  /** it said hello or closed: it no longer counts against its window's sockets that have not said hello (once) */
  readonly greeted: () => void
  closed: boolean
  out: Item<Down>[]
}

export class Hub {
  readonly codec: Codec
  readonly docs = new Map<string, Doc>()
  readonly #owner: HubOwner
  readonly #greeting = new Set<number>()
  /** per window, its sockets that have not said hello yet */
  readonly #ungreeted = new Map<number, number>()
  readonly #sockets = new Map<Doc, Socket>()
  readonly #calls = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void; doc: Doc }>()
  readonly #wss = new WebSocketServer({ noServer: true, maxPayload: Wire.CHUNK + 1, perMessageDeflate: false })
  #next = 1

  constructor(owner: HubOwner) {
    this.#owner = owner
    this.codec = new Codec({ buffer: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) })
  }

  listen(port: number): Promise<number> {
    const server = http.createServer((request, response) => void this.#serve(request, response))
    server.keepAliveTimeout = 0
    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => this.#upgrade(request, socket, head))
    return new Promise((resolve) => {
      server.listen(port, () => {
        const address = server.address()
        resolve(typeof address === 'object' && address ? address.port : port)
      })
    })
  }

  /** queues a message for the document; the messages queued in one task leave together, in order */
  send(doc: Doc, head: Down, value: Packed | null = null): boolean {
    const socket = this.#sockets.get(doc)
    if (doc.gone || !socket) return false
    Hub.#queue(socket, head, value)
    return true
  }

  call(doc: Doc, op: string, args: readonly unknown[] = []): Promise<unknown> {
    const id = this.#next++
    return new Promise((resolve, reject) => {
      this.#calls.set(id, { resolve, reject, doc })
      if (!this.send(doc, { t: 'call', id, op }, this.codec.packArgs(args))) {
        this.#calls.delete(id)
        reject(new Error(`the window of ${doc.url} is gone`))
      }
    })
  }

  static #queue(socket: Socket, head: Down, value: Packed | null): void {
    if (socket.closed) return
    socket.out.push({ head, value })
    if (socket.out.length === 1) queueMicrotask(() => Hub.#flush(socket))
  }

  static #flush(socket: Socket): void {
    const items = socket.out
    socket.out = []
    if (socket.closed || items.length === 0) return
    for (const message of Wire.encode(items)) socket.ws.send(message, { binary: true })
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://acde.local')
    const scheme = request.headers[SCHEME_HEADER]
    try {
      if (url.pathname === `${BASE}/rpc` && request.method === 'POST') return await this.#rpc(request, response)
      const reading = request.method === 'GET' || request.method === 'HEAD'
      if (url.pathname.startsWith(APP_FILES) && reading) return await this.#appFile(url, request, response)
      const asked = request.headers[SCHEME_URL_HEADER]
      if (typeof scheme === 'string' && scheme && typeof asked === 'string') return await this.#protocol(scheme, asked, request, response)
      if (url.pathname === START && reading) return await this.#start(url, request, response)
      if (url.pathname === BOOT_PAGE && reading) return this.#boot(response)
      response.writeHead(404, { 'content-type': 'text/plain' }).end(`${url.pathname}: not an Electron endpoint`)
    } catch (error) {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: false, value: this.codec.encode(error) }))
    }
  }

  /**
   * The entry of every window. A runtime that takes the address a redirect lands on (`acde-document: 1`) is sent to
   * the page its BrowserWindow loads, as soon as there is one: the window opens straight at it, or to the boot page
   * when no BrowserWindow takes it. An older runtime gets the boot page here. The boot page says hello and navigates later.
   */
  async #start(url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const sender = Hub.sender(request)
    if (sender === null) {
      response.writeHead(403, { 'content-type': 'text/plain' }).end('the request names no window (the runtime sets acde-window)')
      return
    }
    const given = url.searchParams.get('bw')
    const bw = given !== null && /^\d{1,15}$/.test(given) ? Number(given) : null
    const left = new AbortController()
    response.on('close', () => left.abort())
    if (request.headers['acde-document'] !== '1') return this.#boot(response)
    const target = await this.#owner.start(sender, bw, left.signal)
    if (left.signal.aborted) return
    // the entry itself is not a page a window can show (a BrowserWindow that loads the app's folder): no redirect to it; a page of
    // the app's own scheme opens through the boot page, whose hello registers the app's schemes with the window first
    const home = target !== null && target.startsWith(`${APP_ORIGIN}/`)
    const page = home && new URL(target).pathname !== START ? target : `${APP_ORIGIN}${BOOT_PAGE}`
    response.writeHead(302, { location: page, 'cache-control': 'no-store' }).end()
  }

  #boot(response: ServerResponse): void {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(this.#owner.bootPage())
  }

  async #appFile(url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const doc = this.docs.get(url.searchParams.get('doc') ?? '')
    if (!doc || doc.gone || doc.window !== Hub.sender(request)) {
      response.writeHead(403, { 'content-type': 'text/plain' }).end('the app\'s files are for its windows\' own documents')
      return
    }
    const found = await this.#owner.appFile(url.pathname.slice(APP_FILES.length - 1))
    if (!found) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('no such file in the app')
      return
    }
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(found.length) })
    response.end(request.method === 'HEAD' ? undefined : found)
  }

  async #protocol(scheme: string, target: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const headers = new Headers()
    for (const [key, value] of Object.entries(request.headers)) if (typeof value === 'string' && !Hub.RUNTIME_HEADERS.has(key)) headers.set(key, value)
    const method = request.method ?? 'GET'
    const body = method === 'GET' || method === 'HEAD' ? null : Buffer.concat(chunks)
    const answer = this.#owner.protocol(scheme, new Request(target, { method, headers, body }))
    if (!answer) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end(`no handler for ${scheme}:`)
      return
    }
    const result = await answer
    if (result.type === 'error' || result.status === 0) {
      // Response.error(): the page sees a failed request (net::ERR_FAILED in Electron), not an answer
      response.destroy()
      return
    }
    const out: Record<string, string> = {}
    result.headers.forEach((value, key) => (out[key] = value))
    response.writeHead(result.status, out)
    response.end(Buffer.from(await result.arrayBuffer()))
  }

  async #leaving(window: number): Promise<boolean> {
    const live = () => [...this.docs.values()].filter((doc) => doc.window === window && !doc.gone)
    for (const until = Date.now() + Hub.LEAVE_MS; Date.now() < until; ) {
      if (live().length === 0) return true
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    return live().length === 0
  }

  static readonly RUNTIME_HEADERS: ReadonlySet<string> = new Set([WINDOW_HEADER, SCHEME_HEADER, SCHEME_URL_HEADER, 'host'])
  static readonly LEAVE_MS = 3000
  /**
   * a page's document id: no dots, so `${id}.` names that document's MessagePorts and no other's,
   * and a dash, so it is never a utility process's `u<n>` port prefix
   */
  static readonly DOC_ID = /^[0-9a-z]+-[0-9a-z]+$/

  /** starts `run` when every lower `seq` of the document has started; false (and never runs) for a number it had already */
  #inOrder(doc: Doc, seq: number, run: () => void, blocking = false): boolean {
    if (!Number.isSafeInteger(seq) || seq < doc.expected || doc.held.has(seq) || doc.done.has(seq)) return false
    if (blocking && seq > doc.expected) {
      doc.done.add(seq)
      run()
      return true
    }
    doc.held.set(seq, run)
    for (;;) {
      if (doc.done.delete(doc.expected)) {
        doc.expected++
        continue
      }
      const next = doc.held.get(doc.expected)
      if (!next) break
      doc.held.delete(doc.expected)
      doc.expected++
      next()
    }
    return true
  }

  static #ids(given: unknown): string[] {
    return Array.isArray(given) ? given.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length < 200) : []
  }

  static sender(request: IncomingMessage): number | null {
    const given = request.headers[WINDOW_HEADER]
    const window = typeof given === 'string' && /^\d+$/.test(given) ? Number(given) : NaN
    return Number.isSafeInteger(window) ? window : null
  }

  #upgrade(request: IncomingMessage, raw: Duplex, head: Buffer): void {
    const url = new URL(request.url ?? '/', 'http://acde.local')
    const window = Hub.sender(request)
    const refuse = (why: string): void => void raw.end(`HTTP/1.1 ${why}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`)
    if (url.pathname !== SOCKET) return refuse('404 Not Found')
    if (window === null) return refuse('403 Forbidden')
    // a window's document opens one socket (two while a contextIsolation: false preload moves to the page's world)
    if ((this.#ungreeted.get(window) ?? 0) >= Hub.UNGREETED) return refuse('429 Too Many Requests')
    this.#ungreeted.set(window, (this.#ungreeted.get(window) ?? 0) + 1)
    let counted = true
    const greeted = () => {
      if (!counted) return
      counted = false
      const left = (this.#ungreeted.get(window) ?? 1) - 1
      if (left > 0) this.#ungreeted.set(window, left)
      else this.#ungreeted.delete(window)
    }
    raw.once('close', greeted)
    this.#wss.handleUpgrade(request, raw, head, (ws) => {
      const socket: Socket = {
        ws, window, reassembly: new Reassembly(Wire.GREETING), doc: null, greeting: false, greeted, closed: false, out: [],
      }
      const quiet = setTimeout(() => {
        if (!socket.doc) this.#cut(socket, 1008, `no hello in ${Hub.GREETING_MS} ms`)
      }, Hub.GREETING_MS)
      quiet.unref?.()
      ws.on('message', (data, binary) => {
        if (socket.closed) return
        let items: Item<Up>[]
        try {
          if (!binary) throw new TypeError('a document\'s socket carries binary batches')
          const batch = socket.reassembly.push(Hub.#bytes(data))
          if (!batch) return
          items = Wire.decode<Up>(batch)
        } catch (error) {
          return this.#cut(socket, 1007, (error as Error).message)
        }
        for (const item of items) {
          if (socket.closed) return
          try {
            this.#item(socket, item)
          } catch (error) {
            // the shim's own fault, not the page's nor the app's: this document's socket goes, the main process stays
            note(`the hub failed on an item of window ${socket.window}: ${(error as Error)?.stack ?? error}`)
            return this.#cut(socket, 1011, 'the main process failed on an item')
          }
        }
      })
      ws.on('error', () => this.#cut(socket, 1011, 'socket error'))
      ws.on('close', () => {
        clearTimeout(quiet)
        this.#closed(socket)
      })
      Hub.#queue(socket, { t: 'prefs', contextIsolation: this.#owner.prefs(window)?.contextIsolation ?? null }, null)
    })
  }

  /** how many sockets of one window may be open without having said hello */
  static readonly UNGREETED = 4
  /** how long a socket may stay open without saying hello */
  static readonly GREETING_MS = 10_000

  /**
   * an app's listener that throws is the main process's uncaught exception, as in Electron: its `uncaughtException`
   * listeners hear it (as Node hands them one), or with none it is thrown again outside; it does not cut the page's socket
   */
  static #guarded(run: () => void): void {
    try {
      run()
    } catch (error) {
      if (process.listenerCount('uncaughtException') > 0) process.emit('uncaughtException', error as Error, 'uncaughtException')
      else
        queueMicrotask(() => {
          throw error
        })
    }
  }

  static #bytes(data: Buffer | ArrayBuffer | Buffer[]): Uint8Array {
    if (Array.isArray(data)) return Buffer.concat(data)
    return data instanceof ArrayBuffer ? new Uint8Array(data) : data
  }

  #cut(socket: Socket, code: number, why: string): void {
    if (socket.closed) return
    Hub.#flush(socket)
    socket.ws.close(code, why.slice(0, 120))
    this.#closed(socket)
  }

  #closed(socket: Socket): void {
    if (socket.closed) return
    socket.closed = true
    socket.out = []
    if (socket.doc) this.#gone(socket.doc)
  }

  #gone(doc: Doc): void {
    if (doc.gone) return
    doc.gone = true
    this.docs.delete(doc.id)
    this.#sockets.delete(doc)
    for (const [id, call] of this.#calls) {
      if (call.doc !== doc) continue
      this.#calls.delete(id)
      call.reject(new Error(`the window of ${doc.url} closed`))
    }
    this.#owner.disconnected(doc)
  }

  #answer(socket: Socket, req: number, ok: boolean, value: unknown): void {
    Hub.#queue(socket, { t: 'answer', req, ok }, this.codec.pack(value))
  }

  #settle(socket: Socket, req: number, run: () => unknown): void {
    let result: Promise<unknown>
    try {
      result = Promise.resolve(run())
    } catch (error) {
      result = Promise.reject(error)
    }
    result.then(
      (value) => this.#answer(socket, req, true, value),
      (error) => this.#answer(socket, req, false, error),
    )
  }

  #item(socket: Socket, { head, value }: Item<Up>): void {
    if (head.op === 'hello') {
      if (socket.doc || socket.greeting) return this.#cut(socket, 1008, 'a document says hello once')
      socket.greeting = true
      void this.#hello(socket, head)
      return
    }
    const doc = socket.doc
    if (!doc) return this.#cut(socket, 1008, 'a document says hello first')
    // the page's value is decoded as it arrives: one that does not decode is the page's fault and costs it its socket,
    // never an exception in the main process; only what the app's own listeners throw is (`#guarded`)
    let input: unknown
    try {
      input = this.#input(head.op, value)
    } catch (error) {
      note(`window ${socket.window} sent a value that does not decode (${(error as Error)?.message ?? error}); its document is dropped`)
      return this.#cut(socket, 1007, 'a value that does not decode')
    }
    const args = input as unknown[]
    const ordered = (run: () => void) => {
      const seq = (head as { seq?: unknown }).seq as number
      if (!this.#inOrder(doc, seq, run)) this.#cut(socket, 1008, `item ${String(seq)} is out of sequence`)
    }
    switch (head.op) {
      case 'ipc':
        return ordered(() => Hub.#guarded(() => this.#owner.ipc(doc, String(head.channel), args, Hub.#ids(head.ports))))
      case 'port':
        return ordered(() => Hub.#guarded(() => this.#owner.port(doc, String(head.id), value ?? this.codec.pack(undefined), Hub.#ids(head.ports))))
      case 'portclose':
        return ordered(() => Hub.#guarded(() => this.#owner.portClose(doc, String(head.id))))
      case 'invoke':
        return ordered(() => this.#settle(socket, head.req, () => this.#owner.invoke(doc, String(head.channel), args)))
      case 'node':
        return ordered(() => this.#settle(socket, head.req, () => this.#owner.node(doc, String(head.module), String(head.member), args)))
      case 'reply': {
        const call = this.#calls.get(head.id)
        if (!call || call.doc !== doc) return
        this.#calls.delete(head.id)
        return head.ok ? call.resolve(input) : call.reject(input)
      }
      case 'event':
        return Hub.#guarded(() => this.#owner.event(doc, String(head.name), input))
      case 'close':
        return this.#settle(socket, head.req, () => this.#owner.close(doc))
      case 'menu':
        return Hub.#guarded(() => this.#owner.menu(doc, String(head.item), head.accelerator === true))
      default:
        return this.#cut(socket, 1008, `no operation ${String((head as { op?: unknown }).op)}`)
    }
  }

  /** the page's value of an item: the arguments of a call, the data of an event or a reply (a port's value stays packed) */
  #input(op: string, value: Packed | null): unknown {
    if (op === 'ipc' || op === 'invoke' || op === 'node') return value ? this.codec.unpackArgs(value) : []
    if (op === 'reply' || op === 'event') return value ? this.codec.unpack(value) : undefined
    return undefined
  }

  async #hello(socket: Socket, hello: Hello): Promise<void> {
    const refuse = (message: string) => {
      this.#answer(socket, hello.req, false, new Error(message))
      this.#cut(socket, 1008, message)
    }
    const sender = socket.window
    if (typeof hello.doc !== 'string' || !Hub.DOC_ID.test(hello.doc))
      return refuse(`a document id is two dash-joined runs of [0-9a-z], not ${JSON.stringify(hello.doc)}`)
    if (this.docs.has(hello.doc)) return refuse(`document ${hello.doc} said hello already`)
    if (hello.window !== sender) return refuse(`the page says window ${hello.window}, the runtime says ${sender}`)
    if (this.#greeting.has(sender)) return refuse(`window ${sender} is already saying hello`)
    this.#greeting.add(sender)
    let left: boolean
    try {
      left = await this.#leaving(sender)
    } finally {
      this.#greeting.delete(sender)
    }
    if (!left || this.docs.has(hello.doc)) return refuse(`window ${sender} already has a document; a document says hello once, before its scripts`)
    if (socket.closed) return
    const doc: Doc = {
      id: hello.doc, window: sender, boot: hello.boot === true, url: String(hello.url),
      closing: false, leaving: false, gone: false, expected: 1, held: new Map(), done: new Set(),
    }
    this.docs.set(doc.id, doc)
    this.#sockets.set(doc, socket)
    socket.doc = doc
    socket.reassembly.limit = Wire.PAGE_LIMIT
    socket.greeted()
    try {
      this.#answer(socket, hello.req, true, await this.#owner.hello(doc, hello))
    } catch (error) {
      this.#answer(socket, hello.req, false, error)
    }
  }

  /** the calls that block the page's thread: a synchronous XHR, which cannot wait for the socket */
  async #rpc(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const message = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Blocking
    const answer = (ok: boolean, value: unknown): void => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok, value: this.codec.encode(value) }))
    }
    const sender = Hub.sender(request)
    if (sender === null) return answer(false, new Error('the request names no window (the runtime sets acde-window)'))
    const doc = this.docs.get(message.doc)
    if (!doc || doc.window !== sender) return answer(false, new Error(`unknown document ${message.doc}`))
    const done = new Promise<unknown>((resolve, reject) => {
      const run = (): unknown => {
        if (message.op === 'sync') return this.#owner.sync(doc, String(message.channel), this.codec.decodeArgs(message.args))
        if (message.op === 'node') return this.#owner.node(doc, String(message.module), String(message.member), this.codec.decodeArgs(message.args))
        throw new Error(`no blocking operation ${String((message as { op?: unknown }).op)}`)
      }
      const started = this.#inOrder(doc, message.seq, () => {
        try {
          resolve(run())
        } catch (error) {
          reject(error)
        }
      }, true)
      if (!started) reject(new Error(`call ${String(message.seq)} is out of sequence`))
    })
    try {
      return answer(true, await done)
    } catch (error) {
      return answer(false, error)
    }
  }
}
