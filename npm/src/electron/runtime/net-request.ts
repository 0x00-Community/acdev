const { Readable, Writable } = process.getBuiltinModule('node:stream') as typeof import('node:stream')
const { Buffer } = process.getBuiltinModule('node:buffer') as typeof import('node:buffer')

export type Fetcher = (request: Request) => Promise<Response>

export interface Fetchers {
  readonly first: Fetcher
  readonly network: Fetcher
}

type RedirectMode = 'follow' | 'error' | 'manual'

export interface ClientRequestOptions {
  readonly method?: string
  readonly url?: string
  readonly headers?: Record<string, string | number | readonly string[]>
  readonly protocol?: string
  readonly host?: string
  readonly hostname?: string
  readonly port?: number | string
  readonly path?: string
  readonly redirect?: RedirectMode
  readonly cache?: string
}

const REDIRECTS = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 20
const WEB = new Set(['http:', 'https:'])
const CREDENTIALS = ['authorization', 'cookie', 'proxy-authorization']
const BODY_HEADERS = ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']

export class IncomingMessage extends Readable {
  readonly statusCode: number
  readonly statusMessage: string
  readonly headers: Record<string, string | string[]>
  readonly rawHeaders: string[]
  readonly httpVersion = '1.1'
  readonly httpVersionMajor = 1
  readonly httpVersionMinor = 1
  readonly #body: ReadableStreamDefaultReader<Uint8Array> | null
  #reading = false

  constructor(response: Response) {
    super()
    this.statusCode = response.status
    this.statusMessage = response.statusText
    this.headers = {}
    this.rawHeaders = []
    for (const [name, value] of response.headers) {
      if (name === 'set-cookie') continue
      this.rawHeaders.push(name, value)
      this.headers[name] = value
    }
    const cookies = response.headers.getSetCookie()
    if (cookies.length) {
      this.headers['set-cookie'] = cookies
      for (const cookie of cookies) this.rawHeaders.push('set-cookie', cookie)
    }
    this.#body = (response.body?.getReader() as ReadableStreamDefaultReader<Uint8Array> | undefined) ?? null
  }

  override _read(): void {
    if (this.#reading) return
    if (!this.#body) return void this.push(null)
    this.#reading = true
    void this.#pump(this.#body)
  }

  async #pump(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return void this.push(null)
        if (!this.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))) {
          this.#reading = false
          return
        }
      }
    } catch (error) {
      this.emit('aborted')
      this.destroy(error as Error)
    }
  }

  abandon(): void {
    void this.#body?.cancel().catch(() => undefined)
  }
}

export class ClientRequest extends Writable {
  readonly #fetch: Fetchers
  readonly #method: string
  readonly #url: URL
  readonly #redirect: RedirectMode
  readonly #headers = new Map<string, { name: string; value: string | string[] }>()
  readonly #chunks: Buffer[] = []
  readonly #abort = new AbortController()
  #written = false
  #sent = false
  #aborted = false
  #follow = false
  #response: IncomingMessage | null = null
  chunkedEncoding = false

  constructor(options: string | URL | ClientRequestOptions, callback: ((response: IncomingMessage) => void) | undefined, fetcher: Fetchers) {
    super({ emitClose: false })
    this.#fetch = fetcher
    const given: ClientRequestOptions = typeof options === 'string' || options instanceof URL ? { url: String(options) } : (options ?? {})
    this.#method = (given.method ?? 'GET').toUpperCase()
    this.#url = ClientRequest.#target(given)
    this.#redirect = given.redirect ?? 'follow'
    if (!['follow', 'error', 'manual'].includes(this.#redirect)) throw new TypeError(`net.request: redirect is follow, error or manual, not ${this.#redirect}`)
    for (const [name, value] of Object.entries(given.headers ?? {})) this.setHeader(name, value)
    if (callback) this.once('response', callback)
  }

  static #target(given: ClientRequestOptions): URL {
    if (given.url) return new URL(given.url)
    const protocol = given.protocol ?? 'http:'
    const host = given.host ?? `${given.hostname ?? 'localhost'}${given.port !== undefined && given.port !== '' ? `:${given.port}` : ''}`
    return new URL(`${protocol}//${host}${given.path ?? '/'}`)
  }

  setHeader(name: string, value: string | number | readonly string[]): void {
    if (typeof name !== 'string' || !name) throw new TypeError('`name` should be a non-empty string')
    if (this.#written) throw new Error('Can\'t set headers after they are sent.')
    this.#headers.set(name.toLowerCase(), { name, value: Array.isArray(value) ? value.map(String) : String(value) })
  }

  getHeader(name: string): string | string[] | undefined {
    return this.#headers.get(String(name).toLowerCase())?.value
  }

  removeHeader(name: string): void {
    if (this.#written) throw new Error('Can\'t remove headers after they are sent.')
    this.#headers.delete(String(name).toLowerCase())
  }

  followRedirect(): void {
    this.#follow = true
  }

  getUploadProgress(): { active: boolean; started: boolean; current: number; total: number } {
    const total = this.#chunks.reduce((sum, chunk) => sum + chunk.length, 0)
    return { active: this.#sent && !this.#aborted, started: this.#sent, current: this.#sent ? total : 0, total }
  }

  abort(): void {
    if (this.#aborted) return
    this.#aborted = true
    this.#abort.abort()
    this.#response?.abandon()
    this.emit('abort')
    this.emit('close')
  }

  override _write(chunk: Buffer | string, encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    this.#written = true
    this.#chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, encoding) : Buffer.from(chunk))
    done()
  }

  override _final(done: (error?: Error | null) => void): void {
    this.#written = true
    done()
    void this.#send()
  }

  static #headersInit(given: Map<string, { name: string; value: string | string[] }>): Headers {
    const headers = new Headers()
    for (const { name, value } of given.values()) {
      if (Array.isArray(value)) for (const one of value) headers.append(name, one)
      else headers.set(name, value)
    }
    return headers
  }

  async #send(): Promise<void> {
    this.#sent = true
    let url = this.#url
    let method = this.#method
    let body: Buffer | null = this.#chunks.length ? Buffer.concat(this.#chunks) : null
    const headers = new Map(this.#headers)
    try {
      for (let hops = 0; ; hops++) {
        if (this.#aborted) return
        const request = new Request(url.href, {
          method,
          headers: ClientRequest.#headersInit(headers),
          ...(body && method !== 'GET' && method !== 'HEAD' && { body: new Uint8Array(body) }),
          redirect: 'manual',
          signal: this.#abort.signal,
        })
        const response = await (hops === 0 ? this.#fetch.first : this.#fetch.network)(request)
        if (this.#aborted) return void response.body?.cancel().catch(() => undefined)
        const location = response.headers.get('location')
        if (!REDIRECTS.has(response.status) || location === null) {
          this.#response = new IncomingMessage(response)
          this.#response.once('end', () => this.emit('close'))
          this.emit('response', this.#response)
          return
        }
        void response.body?.cancel().catch(() => undefined)
        if (this.#redirect === 'error') throw new Error("Attempted to redirect, but redirect policy was 'error'")
        if (hops >= MAX_REDIRECTS) throw new Error('net::ERR_TOO_MANY_REDIRECTS')
        const next = new URL(location, url)
        if (!WEB.has(url.protocol) || !WEB.has(next.protocol)) throw new Error(`net::ERR_UNSAFE_REDIRECT (${url.protocol} to ${next.protocol})`)
        if (next.origin !== url.origin) {
          next.username = ''
          next.password = ''
          for (const name of CREDENTIALS) headers.delete(name)
        }
        const toGet = response.status === 303 ? method !== 'GET' && method !== 'HEAD' : (response.status === 301 || response.status === 302) && method === 'POST'
        const nextMethod = toGet ? 'GET' : method
        let follow = this.#redirect === 'follow'
        this.#follow = false
        this.emit('redirect', response.status, nextMethod, next.href, new IncomingMessage(response).headers)
        follow ||= this.#follow
        if (!follow) throw new Error('Redirect was cancelled')
        if (toGet) {
          body = null
          for (const name of BODY_HEADERS) headers.delete(name)
        }
        url = next
        method = nextMethod
      }
    } catch (error) {
      if (this.#aborted) return
      this.emit('error', error instanceof Error ? error : new Error(String(error)))
      this.emit('close')
    }
  }
}

export function netRequest(fetchers: Fetchers): (options: string | URL | ClientRequestOptions, callback?: (response: IncomingMessage) => void) => ClientRequest {
  return (options, callback) => new ClientRequest(options, callback, fetchers)
}
