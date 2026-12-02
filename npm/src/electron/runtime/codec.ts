type Tagged =
  | { $: 'u' }
  | { $: 'n'; v: 'NaN' | 'Infinity' | '-Infinity' | '-0' }
  | { $: 'big'; v: string }
  | { $: 'date'; v: number }
  | { $: 're'; s: string; f: string }
  | { $: 'bytes'; k: string; v: string }
  | { $: 'map'; v: unknown[] }
  | { $: 'set'; v: unknown[] }
  | { $: 'err'; name: string; message: string; stack?: string; props: Record<string, unknown> }
  | { $: 'obj'; v: Record<string, unknown> }
  | { $: 'ref'; i: number }

const BYTE_KINDS = [
  'Uint8Array', 'Int8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array',
  'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'DataView', 'ArrayBuffer', 'Buffer',
] as const

type ByteKind = (typeof BYTE_KINDS)[number]

export interface CodecHost {
  readonly buffer?: (bytes: Uint8Array) => Uint8Array
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const LOOKUP = new Uint8Array(128)
for (let i = 0; i < BASE64.length; i++) LOOKUP[BASE64.charCodeAt(i)] = i

export function toBase64(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    out += BASE64[n >> 18]! + BASE64[(n >> 12) & 63]! + BASE64[(n >> 6) & 63]! + BASE64[n & 63]!
  }
  if (i < bytes.length) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8)
    out += BASE64[n >> 18]! + BASE64[(n >> 12) & 63]!
    out += i + 1 < bytes.length ? `${BASE64[(n >> 6) & 63]!}=` : '=='
  }
  return out
}

export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/=+$/, '')
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4))
  let o = 0
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (LOOKUP[clean.charCodeAt(i)]! << 18) |
      (LOOKUP[clean.charCodeAt(i + 1)]! << 12) |
      ((LOOKUP[clean.charCodeAt(i + 2)] ?? 0) << 6) |
      (LOOKUP[clean.charCodeAt(i + 3)] ?? 0)
    if (o < out.length) out[o++] = (n >> 16) & 255
    if (o < out.length) out[o++] = (n >> 8) & 255
    if (o < out.length) out[o++] = n & 255
  }
  return out
}

function byteKind(value: object): ByteKind | null {
  if (value instanceof ArrayBuffer) return 'ArrayBuffer'
  if (!ArrayBuffer.isView(value)) return null
  const name = value.constructor?.name
  if (name === 'Buffer' || (typeof (value as { readUInt8?: unknown }).readUInt8 === 'function' && value instanceof Uint8Array)) return 'Buffer'
  return (BYTE_KINDS as readonly string[]).includes(name) ? (name as ByteKind) : 'Uint8Array'
}

function bytesOf(value: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
}

export class Codec {
  readonly #host: CodecHost

  constructor(host: CodecHost = {}) {
    this.#host = host
  }

  encode(value: unknown): string {
    return JSON.stringify(this.#out(value, new Map()))
  }

  decode(text: string): unknown {
    return this.#in(JSON.parse(text), [])
  }

  encodeArgs(args: readonly unknown[]): string {
    return this.encode([...args])
  }

  decodeArgs(text: string): unknown[] {
    const value = this.decode(text)
    return Array.isArray(value) ? value : []
  }

  #out(value: unknown, seen: Map<object, number>): unknown {
    if (value === undefined) return { $: 'u' }
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
    if (typeof value === 'number') {
      if (Number.isNaN(value)) return { $: 'n', v: 'NaN' }
      if (value === Infinity) return { $: 'n', v: 'Infinity' }
      if (value === -Infinity) return { $: 'n', v: '-Infinity' }
      if (Object.is(value, -0)) return { $: 'n', v: '-0' }
      return value
    }
    if (typeof value === 'bigint') return { $: 'big', v: value.toString() }
    if (typeof value === 'function' || typeof value === 'symbol') return { $: 'u' }
    const object = value as object
    const known = seen.get(object)
    if (known !== undefined) return { $: 'ref', i: known }
    seen.set(object, seen.size)
    if (object instanceof Date) return { $: 'date', v: object.getTime() }
    if (object instanceof RegExp) return { $: 're', s: object.source, f: object.flags }
    const kind = byteKind(object)
    if (kind) return { $: 'bytes', k: kind, v: toBase64(bytesOf(object as ArrayBufferView)) }
    if (object instanceof Map) return { $: 'map', v: [...object].map(([k, v]) => [this.#out(k, seen), this.#out(v, seen)]) }
    if (object instanceof Set) return { $: 'set', v: [...object].map((v) => this.#out(v, seen)) }
    if (object instanceof Error) {
      const props: Record<string, unknown> = {}
      for (const key of Object.keys(object)) props[key] = this.#out((object as unknown as Record<string, unknown>)[key], seen)
      return { $: 'err', name: object.name, message: object.message, ...(object.stack && { stack: object.stack }), props }
    }
    if (Array.isArray(object)) return object.map((v) => this.#out(v, seen))
    const plain: Record<string, unknown> = {}
    for (const key of Object.keys(object)) {
      const field = (object as Record<string, unknown>)[key]
      if (typeof field === 'function' || typeof field === 'symbol') continue
      plain[key] = this.#out(field, seen)
    }
    return { $: 'obj', v: plain }
  }

  #in(value: unknown, refs: unknown[]): unknown {
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) {
      const list: unknown[] = []
      refs.push(list)
      for (const item of value) list.push(this.#in(item, refs))
      return list
    }
    const tagged = value as Tagged
    switch (tagged.$) {
      case 'u':
        return undefined
      case 'n':
        return tagged.v === 'NaN' ? NaN : tagged.v === 'Infinity' ? Infinity : tagged.v === '-Infinity' ? -Infinity : -0
      case 'big':
        return BigInt(tagged.v)
      case 'ref':
        return refs[tagged.i]
      case 'date': {
        const date = new Date(tagged.v)
        refs.push(date)
        return date
      }
      case 're': {
        const re = new RegExp(tagged.s, tagged.f)
        refs.push(re)
        return re
      }
      case 'bytes': {
        const bytes = this.#bytes(tagged.k, fromBase64(tagged.v))
        refs.push(bytes)
        return bytes
      }
      case 'map': {
        const map = new Map()
        refs.push(map)
        for (const pair of tagged.v as [unknown, unknown][]) map.set(this.#in(pair[0], refs), this.#in(pair[1], refs))
        return map
      }
      case 'set': {
        const set = new Set()
        refs.push(set)
        for (const item of tagged.v) set.add(this.#in(item, refs))
        return set
      }
      case 'err': {
        const error = new Error(tagged.message)
        refs.push(error)
        error.name = tagged.name
        if (tagged.stack) error.stack = tagged.stack
        for (const [key, field] of Object.entries(tagged.props)) (error as unknown as Record<string, unknown>)[key] = this.#in(field, refs)
        return error
      }
      case 'obj': {
        const object: Record<string, unknown> = {}
        refs.push(object)
        for (const [key, field] of Object.entries(tagged.v)) object[key] = this.#in(field, refs)
        return object
      }
      default:
        return value
    }
  }

  #bytes(kind: string, bytes: Uint8Array): unknown {
    switch (kind) {
      case 'ArrayBuffer':
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      case 'Buffer':
        return this.#host.buffer ? this.#host.buffer(bytes) : bytes
      case 'DataView':
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      case 'Uint8Array':
        return bytes
      default: {
        const View = (globalThis as unknown as Record<string, new (buffer: ArrayBuffer) => unknown>)[kind]
        const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
        return View ? new View(copy) : bytes
      }
    }
  }
}
