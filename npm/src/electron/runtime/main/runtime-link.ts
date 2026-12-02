import type { Readable } from 'node:stream'

const fs = process.getBuiltinModule('node:fs')
const net = process.getBuiltinModule('node:net')

type Answer = { readonly id: number; readonly ok: boolean; readonly value?: unknown; readonly error?: { readonly message?: string; readonly code?: string; readonly status?: number } }

export interface LinkEnds {
  readonly later: number
  readonly calls: number
  readonly now: number
}

export class RuntimeLink {
  static readonly ENV = 'ACDE_APP_CALLS'
  static readonly ENDS: LinkEnds = { later: 3, calls: 4, now: 5 }
  static readonly LINE_LIMIT = 16 * 1024 * 1024

  static open(env: NodeJS.ProcessEnv = process.env): RuntimeLink | null {
    const given = env[RuntimeLink.ENV]
    delete env[RuntimeLink.ENV]
    return given === 'fd' ? new RuntimeLink(RuntimeLink.ENDS) : null
  }

  readonly #ends: LinkEnds
  readonly #waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  #reader: Readable | null = null
  #text = ''
  #next = 1
  #gone: Error | null = null

  constructor(ends: LinkEnds) {
    this.#ends = ends
  }

  call(name: string, args: Readonly<Record<string, unknown>> = {}): Promise<unknown> {
    if (this.#gone) return Promise.reject(this.#gone)
    this.#listen()
    const id = this.#next++
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject })
      this.#hold()
      try {
        this.#write({ id, call: name, args })
      } catch (error) {
        this.#waiting.delete(id)
        this.#hold()
        reject(error as Error)
      }
    })
  }

  callSync(name: string, args: Readonly<Record<string, unknown>> = {}): unknown {
    if (this.#gone) throw this.#gone
    const id = this.#next++
    this.#write({ id, call: name, args, wait: true })
    const chunk = Buffer.alloc(65536)
    const read: Buffer[] = []
    let size = 0
    for (;;) {
      const count = fs.readSync(this.#ends.now, chunk, 0, chunk.length, null)
      if (count === 0) throw this.#lost(new Error(`[electron] the runtime closed its link while ${name} waited`))
      const end = chunk.subarray(0, count).indexOf(10)
      read.push(Buffer.from(chunk.subarray(0, end < 0 ? count : end)))
      size += end < 0 ? count : end
      if (size > RuntimeLink.LINE_LIMIT) throw new Error(`[electron] the runtime's answer to ${name} is too long`)
      if (end < 0) continue
      const answer = JSON.parse(Buffer.concat(read).toString('utf8')) as Answer
      if (answer.id !== id) throw new Error(`[electron] the runtime answered call ${answer.id} while ${name} (${id}) waited`)
      return RuntimeLink.#settled(answer)
    }
  }

  #write(message: Record<string, unknown>): void {
    const bytes = Buffer.from(`${JSON.stringify(message)}\n`)
    for (let at = 0; at < bytes.length; ) at += fs.writeSync(this.#ends.calls, bytes, at)
  }

  #listen(): void {
    if (this.#reader) return
    const reader = process.versions['bun']
      ? fs.createReadStream('', { fd: this.#ends.later, autoClose: false })
      : new net.Socket({ fd: this.#ends.later, readable: true, writable: false })
    if (reader instanceof net.Socket) reader.unref()
    reader.setEncoding('utf8')
    reader.on('data', (chunk: string) => this.#take(chunk))
    reader.on('end', () => this.#lost(new Error('[electron] the runtime closed its link')))
    reader.on('error', (error: Error) => this.#lost(error))
    this.#reader = reader
  }

  #take(chunk: string): void {
    this.#text += chunk
    for (let at = this.#text.indexOf('\n'); at >= 0; at = this.#text.indexOf('\n')) {
      const line = this.#text.slice(0, at)
      this.#text = this.#text.slice(at + 1)
      let answer: Answer
      try {
        answer = JSON.parse(line) as Answer
      } catch {
        continue
      }
      const waiting = this.#waiting.get(answer.id)
      if (!waiting) continue
      this.#waiting.delete(answer.id)
      this.#hold()
      try {
        waiting.resolve(RuntimeLink.#settled(answer))
      } catch (error) {
        waiting.reject(error as Error)
      }
    }
  }

  #hold(): void {
    const reader = this.#reader
    if (!(reader instanceof net.Socket)) return
    if (this.#waiting.size > 0) reader.ref()
    else reader.unref()
  }

  #lost(error: Error): Error {
    this.#gone ??= error
    for (const waiting of this.#waiting.values()) waiting.reject(error)
    this.#waiting.clear()
    return error
  }

  static #settled(answer: Answer): unknown {
    if (answer.ok) return answer.value ?? null
    const { message = 'the runtime refused the call', code, status } = answer.error ?? {}
    throw Object.assign(new Error(message), { ...(code !== undefined && { code }), ...(status !== undefined && { status }) })
  }
}
