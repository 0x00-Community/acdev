import type { IncomingMessage, ServerResponse } from 'node:http'
import { Codec } from '../codec.ts'
import { BASE, WINDOW_HEADER, type FromPage, type Hello, type ToPage, type Welcome } from '../protocol.ts'
import { Places } from './config.ts'

const http = process.getBuiltinModule('node:http')

export interface Doc {
  readonly id: string
  readonly window: number
  boot: boolean
  url: string
  stream: ServerResponse | null
  closing: boolean
  leaving: boolean
  gone: boolean
  readonly queue: string[]
  expected: number
  readonly held: Map<number, () => void>
  readonly done: Set<number>
}

export interface HubOwner {
  hello(doc: Doc, hello: Hello): Promise<Welcome>
  ipc(doc: Doc, channel: string, args: unknown[], ports: readonly string[]): void
  port(doc: Doc, id: string, data: string, ports: readonly string[]): void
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
}

export class Hub {
  readonly codec: Codec
  readonly docs = new Map<string, Doc>()
  readonly #owner: HubOwner
  readonly #greeting = new Set<number>()
  readonly #calls = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void; doc: Doc }>()
  #next = 1

  constructor(owner: HubOwner) {
    this.#owner = owner
    this.codec = new Codec({ buffer: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) })
  }

  listen(port: number): Promise<number> {
    const server = http.createServer((request, response) => void this.#serve(request, response))
    server.keepAliveTimeout = 0
    return new Promise((resolve) => {
      server.listen(port, () => {
        const address = server.address()
        resolve(typeof address === 'object' && address ? address.port : port)
      })
    })
  }

  send(doc: Doc, message: ToPage): boolean {
    if (doc.gone) return false
    const line = `data: ${JSON.stringify(message)}\n\n`
    if (doc.stream) doc.stream.write(line)
    else doc.queue.push(line)
    return true
  }

  call(doc: Doc, op: string, args: readonly unknown[] = []): Promise<unknown> {
    const id = this.#next++
    return new Promise((resolve, reject) => {
      this.#calls.set(id, { resolve, reject, doc })
      if (!this.send(doc, { t: 'call', id, op, args: this.codec.encodeArgs(args) })) {
        this.#calls.delete(id)
        reject(new Error(`the window of ${doc.url} is gone`))
      }
    })
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://acde.local')
    try {
      if (url.pathname === `${BASE}/events`) return this.#events(url, request, response)
      if (url.pathname === `${BASE}/rpc` && request.method === 'POST') return await this.#rpc(request, response)
      if (url.pathname.startsWith(`${BASE}/protocol/`)) return await this.#protocol(url, request, response)
      response.writeHead(404, { 'content-type': 'text/plain' }).end(`${url.pathname}: not an Electron endpoint`)
    } catch (error) {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: false, value: this.codec.encode(error) }))
    }
  }

  async #protocol(url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const found = Places.protocolTarget(url.pathname, url.search)
    if (!found) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('not a page of an app scheme')
      return
    }
    const { scheme, url: target } = found
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const headers = new Headers()
    for (const [key, value] of Object.entries(request.headers)) if (typeof value === 'string') headers.set(key, value)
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

  static readonly LEAVE_MS = 3000
  static readonly CONNECT_MS = 10_000
  /**
   * a page's document id: no dots, so `${id}.` names that document's MessagePorts and no other's,
   * and a dash, so it is never a utility process's `u<n>` port prefix
   */
  static readonly DOC_ID = /^[0-9a-z]+-[0-9a-z]+$/

  #inOrder(doc: Doc, seq: number, run: () => void, blocking = false): void {
    if (blocking && seq > doc.expected) {
      doc.done.add(seq)
      run()
      return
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
  }

  static #ids(given: unknown): string[] {
    return Array.isArray(given) ? given.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length < 200) : []
  }

  static sender(request: IncomingMessage): number | null {
    const given = request.headers[WINDOW_HEADER]
    const window = typeof given === 'string' && /^\d+$/.test(given) ? Number(given) : NaN
    return Number.isSafeInteger(window) ? window : null
  }

  #events(url: URL, request: IncomingMessage, response: ServerResponse): void {
    const doc = this.docs.get(url.searchParams.get('doc') ?? '')
    if (!doc || doc.window !== Hub.sender(request)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
    response.write(': open\n\n')
    doc.stream = response
    for (const line of doc.queue.splice(0)) response.write(line)
    response.on('close', () => {
      if (doc.stream !== response) return
      doc.stream = null
      this.#gone(doc)
    })
  }

  #gone(doc: Doc): void {
    if (doc.gone) return
    doc.gone = true
    this.docs.delete(doc.id)
    for (const [id, call] of this.#calls) {
      if (call.doc !== doc) continue
      this.#calls.delete(id)
      call.reject(new Error(`the window of ${doc.url} closed`))
    }
    this.#owner.disconnected(doc)
  }

  async #rpc(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const message = JSON.parse(Buffer.concat(chunks).toString('utf8')) as FromPage
    const answer = (ok: boolean, value: unknown): void => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok, value: this.codec.encode(value) }))
    }
    const sender = Hub.sender(request)
    if (sender === null) return answer(false, new Error('the request names no window (the runtime sets acde-window)'))
    if (message.op === 'prefs') {
      if (message.window !== sender) return answer(false, new Error(`the page says window ${message.window}, the runtime says ${sender}`))
      return answer(true, this.#owner.prefs(sender))
    }
    if (message.op === 'hello') {
      if (typeof message.doc !== 'string' || !Hub.DOC_ID.test(message.doc))
        return answer(false, new Error(`a document id is two dash-joined runs of [0-9a-z], not ${JSON.stringify(message.doc)}`))
      if (this.docs.has(message.doc)) return answer(false, new Error(`document ${message.doc} said hello already`))
      if (message.window !== sender) return answer(false, new Error(`the page says window ${message.window}, the runtime says ${sender}`))
      if (this.#greeting.has(sender)) return answer(false, new Error(`window ${sender} is already saying hello`))
      this.#greeting.add(sender)
      let left: boolean
      try {
        left = await this.#leaving(sender)
      } finally {
        this.#greeting.delete(sender)
      }
      if (!left || this.docs.has(message.doc))
        return answer(false, new Error(`window ${sender} already has a document; a document says hello once, before its scripts`))
      const doc: Doc = {
        id: message.doc, window: sender, boot: message.boot, url: message.url,
        stream: null, closing: false, leaving: false, gone: false, queue: [], expected: 1, held: new Map(), done: new Set(),
      }
      this.docs.set(doc.id, doc)
      setTimeout(() => {
        if (!doc.stream && !doc.gone) this.#gone(doc)
      }, Hub.CONNECT_MS)
      return answer(true, await this.#owner.hello(doc, message))
    }
    const doc = this.docs.get(message.doc)
    if (!doc || doc.window !== sender) return answer(false, new Error(`unknown document ${message.doc}`))
    switch (message.op) {
      case 'ipc':
        answer(true, null)
        return this.#inOrder(doc, message.seq, () => this.#owner.ipc(doc, message.channel, this.codec.decodeArgs(message.args), Hub.#ids(message.ports)))
      case 'port':
        answer(true, null)
        return this.#inOrder(doc, message.seq, () => this.#owner.port(doc, String(message.id), String(message.data), Hub.#ids(message.ports)))
      case 'portclose':
        answer(true, null)
        return this.#inOrder(doc, message.seq, () => this.#owner.portClose(doc, String(message.id)))
      case 'invoke': {
        const started = new Promise<unknown>((resolve) =>
          this.#inOrder(doc, message.seq, () => resolve(this.#owner.invoke(doc, message.channel, this.codec.decodeArgs(message.args)))),
        )
        try {
          return answer(true, await started)
        } catch (error) {
          return answer(false, error)
        }
      }
      case 'sync': {
        const done = new Promise<unknown>((resolve, reject) =>
          this.#inOrder(doc, message.seq, () => {
            try {
              resolve(this.#owner.sync(doc, message.channel, this.codec.decodeArgs(message.args)))
            } catch (error) {
              reject(error)
            }
          }, true),
        )
        try {
          return answer(true, await done)
        } catch (error) {
          return answer(false, error)
        }
      }
      case 'node': {
        const done = new Promise<unknown>((resolve) =>
          this.#inOrder(doc, message.seq, () => resolve(this.#owner.node(doc, message.module, message.member, this.codec.decodeArgs(message.args))), message.blocking === true),
        )
        try {
          return answer(true, await done)
        } catch (error) {
          return answer(false, error)
        }
      }
      case 'reply': {
        const call = this.#calls.get(message.id)
        this.#calls.delete(message.id)
        answer(true, null)
        const value = this.codec.decode(message.value)
        if (call) message.ok ? call.resolve(value) : call.reject(value)
        return
      }
      case 'event':
        answer(true, null)
        return this.#owner.event(doc, message.name, this.codec.decode(message.data))
      case 'close':
        return answer(true, await this.#owner.close(doc))
      case 'menu':
        answer(true, null)
        return this.#owner.menu(doc, message.item, message.accelerator === true)
    }
  }
}
