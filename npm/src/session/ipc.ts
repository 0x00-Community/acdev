import { rmSync } from 'node:fs'
import net from 'node:net'
import { dirname } from 'node:path'
import type { Duplex } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { Sessions } from './sessions.ts'

export type Message = Readonly<Record<string, unknown>>

export interface RequestOptions {
  readonly update?: (update: unknown) => void
  readonly timeoutMs?: number | null
}

interface Waiting {
  readonly op: string
  readonly resolve: (value: unknown) => void
  readonly reject: (error: Error) => void
  readonly update: ((update: unknown) => void) | undefined
  readonly timer: ReturnType<typeof setTimeout> | undefined
}

export class Lines {
  static read(socket: Duplex, line: (message: Message) => void, bad: (text: string) => void = () => undefined): void {
    socket.setEncoding('utf8')
    let parts: string[] = []
    socket.on('data', (chunk: string) => {
      let start = 0
      for (let end = chunk.indexOf('\n'); end >= 0; end = chunk.indexOf('\n', start)) {
        parts.push(chunk.slice(start, end))
        const text = parts.join('')
        parts = []
        start = end + 1
        if (!text.trim()) continue
        let message: unknown
        try {
          message = JSON.parse(text)
        } catch {
          bad(text)
          continue
        }
        if (typeof message === 'object' && message !== null && !Array.isArray(message)) line(message as Message)
        else bad(text)
      }
      if (start < chunk.length) parts.push(chunk.slice(start))
    })
  }

  static write(socket: Duplex, message: Message): void {
    if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(message)}\n`)
  }
}

export class DevClient {
  static readonly TIMEOUT_MS = 30_000
  static readonly RETRY_MS = 50
  static readonly CLOSE_MS = 1_000

  readonly closed: Promise<void>
  readonly #socket: Duplex
  readonly #timeoutMs: number
  readonly #waiting = new Map<number, Waiting>()
  #next = 1
  #closed: Error | null = null
  #ended = false
  /** Events acdert sends on its own (`{ type: 'event', event, ... }`), only to the connection that said hello as acde dev. */
  onEvent: (message: Message) => void = () => undefined

  private constructor(socket: Duplex, timeoutMs: number) {
    this.#socket = socket
    this.#timeoutMs = timeoutMs
    this.closed = new Promise((resolve) => socket.once('close', () => resolve()))
    Lines.read(socket, (message) => this.#response(message))
    socket.on('close', () => {
      this.#ended = true
      this.#fail(this.#closed ?? new Error('acdev runtime closed the connection'))
    })
    socket.on('error', (error) => {
      this.#closed = error
    })
  }

  static endpoint(pid = process.pid): string {
    return process.platform === 'win32' ? `\\\\.\\pipe\\acde-dev-${pid}` : Sessions.socket(pid)
  }

  static prepare(endpoint: string): void {
    if (process.platform === 'win32') return
    Sessions.prepare(dirname(endpoint))
    rmSync(endpoint, { force: true })
  }

  static connect(endpoint: string, timeoutMs = DevClient.TIMEOUT_MS): Promise<DevClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(endpoint)
      socket.once('error', reject)
      socket.once('connect', () => {
        socket.off('error', reject)
        resolve(new DevClient(socket, timeoutMs))
      })
    })
  }

  static over(stream: Duplex, timeoutMs = DevClient.TIMEOUT_MS): DevClient {
    return new DevClient(stream, timeoutMs)
  }

  static async reach(endpoint: string, alive: () => boolean, waiting?: () => void, waitMs = 10_000): Promise<DevClient | null> {
    const started = Date.now()
    let told = false
    while (alive()) {
      try {
        return await DevClient.connect(endpoint)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'ENOENT' && code !== 'ECONNREFUSED') throw error
      }
      if (!told && waiting && Date.now() - started >= waitMs) {
        told = true
        waiting()
      }
      await sleep(DevClient.RETRY_MS)
    }
    return null
  }

  get ended(): boolean {
    return this.#ended || this.#socket.destroyed
  }

  send(message: Message): void {
    Lines.write(this.#socket, message)
  }

  request(op: string, args: Readonly<Record<string, unknown>> = {}, options: RequestOptions = {}): Promise<unknown> {
    if (this.#closed || this.#socket.destroyed)
      return Promise.reject(this.#closed ?? new Error('acdev runtime closed the connection'))
    const id = this.#next++
    const caller = new Error()
    const timeoutMs = options.timeoutMs === undefined ? this.#timeoutMs : options.timeoutMs
    return new Promise((resolve, reject) => {
      const fail = (error: Error) => reject(DevClient.#calledFrom(error, caller))
      const late = () => {
        this.#waiting.delete(id)
        fail(new Error(`timed out: acdev runtime did not answer "${op}" within ${Math.round(timeoutMs! / 1000)} s`))
      }
      const timer = timeoutMs === null ? undefined : setTimeout(late, timeoutMs)
      this.#waiting.set(id, { op, resolve, reject: fail, update: options.update, timer })
      Lines.write(this.#socket, { ...args, type: 'request', id, op })
    })
  }

  close(): void {
    this.#closed ??= new Error('the connection to acdev runtime was closed')
    this.#fail(this.#closed)
    const socket = this.#socket
    socket.end(() => socket.destroy())
    setTimeout(() => socket.destroy(), DevClient.CLOSE_MS).unref()
    if (socket instanceof net.Socket) socket.unref()
  }

  #response(message: Message): void {
    if (message['type'] === 'event' && typeof message['event'] === 'string') return this.onEvent(message)
    const id = message['id']
    const waiting = typeof id === 'number' ? this.#waiting.get(id) : undefined
    if (message['type'] === 'update') {
      waiting?.update?.(message['update'])
      return
    }
    if (message['type'] !== 'response' || !waiting) return
    clearTimeout(waiting.timer)
    this.#waiting.delete(id as number)
    if (waiting.op === 'open' && !Object.hasOwn(message, 'result') && !Object.hasOwn(message, 'error')
        && typeof message['ok'] === 'boolean' && typeof message['text'] === 'string') {
      waiting.resolve({ ok: message['ok'], text: message['text'] })
    } else if (message['ok'] === true) waiting.resolve(message['result'] ?? null)
    else waiting.reject(RequestError.of(message))
  }

  #fail(error: Error): void {
    for (const [id, waiting] of this.#waiting) {
      clearTimeout(waiting.timer)
      this.#waiting.delete(id)
      waiting.reject(new Error(error.message))
    }
  }

  static #calledFrom(error: Error, caller: Error): Error {
    const stack = caller.stack ?? ''
    const frames = stack.includes('\n') ? stack.slice(stack.indexOf('\n')) : ''
    error.stack = `${error.name}: ${error.message}${frames}`
    return error
  }
}

export class RequestError extends Error {
  readonly code: string | null

  constructor(message: string, code: string | null) {
    super(message)
    this.code = code
  }

  static of(message: Message): RequestError {
    const said = typeof message['error'] === 'string' ? message['error'] : 'failed without saying why'
    return new RequestError(said, typeof message['code'] === 'string' ? message['code'] : null)
  }
}
