type Tagged =
  | { $: 'u' }
  | { $: 'n'; v: 'NaN' | 'Infinity' | '-Infinity' | '-0' }
  | { $: 'big'; v: string }
  | { $: 'date'; v: number }
  | { $: 're'; s: string; f: string }
  | { $: 'bytes'; k: string; v?: string; i?: number }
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

/** A value packed for a binary channel: its JSON, whose byte views name their bytes by index into `bins` */
export interface Packed {
  readonly json: string
  readonly bins: readonly Uint8Array[]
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

  /** the text form (bytes as base64), for channels that carry text only */
  encode(value: unknown): string {
    return JSON.stringify(this.#out(value, new Map(), null))
  }

  decode(text: string): unknown {
    return this.#in(JSON.parse(text), [], null)
  }

  /** bytes stay bytes: each byte view's contents are copied into `bins` as they are now (the sender may change it after) */
  pack(value: unknown): Packed {
    const bins: Uint8Array[] = []
    return { json: JSON.stringify(this.#out(value, new Map(), bins)), bins }
  }

  unpack(packed: Packed): unknown {
    return this.#in(JSON.parse(packed.json), [], packed.bins)
  }

  /** `given` as a packed value, if it has the shape of one (from another process); else the packed `undefined` */
  static packed(given: unknown): Packed {
    const value = given as { json?: unknown; bins?: unknown } | null
    if (typeof value?.json === 'string' && Array.isArray(value.bins) && value.bins.every((bin) => bin instanceof Uint8Array)) {
      return { json: value.json, bins: value.bins as Uint8Array[] }
    }
    return { json: JSON.stringify({ $: 'u' }), bins: [] }
  }

  packArgs(args: readonly unknown[]): Packed {
    return this.pack([...args])
  }

  unpackArgs(packed: Packed): unknown[] {
    const value = this.unpack(packed)
    return Array.isArray(value) ? value : []
  }

  encodeArgs(args: readonly unknown[]): string {
    return this.encode([...args])
  }

  decodeArgs(text: string): unknown[] {
    const value = this.decode(text)
    return Array.isArray(value) ? value : []
  }

  #out(value: unknown, seen: Map<object, number>, bins: Uint8Array[] | null): unknown {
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
    if (kind) {
      const bytes = bytesOf(object as ArrayBufferView)
      return bins ? { $: 'bytes', k: kind, i: bins.push(bytes.slice()) - 1 } : { $: 'bytes', k: kind, v: toBase64(bytes) }
    }
    if (object instanceof Map) return { $: 'map', v: [...object].map(([k, v]) => [this.#out(k, seen, bins), this.#out(v, seen, bins)]) }
    if (object instanceof Set) return { $: 'set', v: [...object].map((v) => this.#out(v, seen, bins)) }
    if (isError(object)) {
      const props: Record<string, unknown> = {}
      for (const key of Object.keys(object)) props[key] = this.#out((object as unknown as Record<string, unknown>)[key], seen, bins)
      return { $: 'err', name: String(object.name), message: String(object.message), ...(typeof object.stack === 'string' && { stack: object.stack }), props }
    }
    if (Array.isArray(object)) return object.map((v) => this.#out(v, seen, bins))
    const plain: Record<string, unknown> = {}
    for (const key of Object.keys(object)) {
      const field = (object as Record<string, unknown>)[key]
      if (typeof field === 'function' || typeof field === 'symbol') continue
      plain[key] = this.#out(field, seen, bins)
    }
    return { $: 'obj', v: plain }
  }

  /**
   * Total over whatever the other side sends: a tagged value of the wrong shape decodes to undefined (or what of it
   * makes sense), never an exception, and still takes its place among the references so later `ref`s stay right.
   * Keys are defined, not assigned, so a `__proto__` key is an own property, as structured clone makes it.
   */
  #in(value: unknown, refs: unknown[], bins: readonly Uint8Array[] | null): unknown {
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) {
      const list: unknown[] = []
      refs.push(list)
      for (const item of value) list.push(this.#in(item, refs, bins))
      return list
    }
    const tagged = value as Tagged
    const take = <T>(made: T): T => {
      refs.push(made)
      return made
    }
    const fields = (from: unknown, into: object) => {
      if (typeof from !== 'object' || from === null || Array.isArray(from)) return
      for (const [key, field] of Object.entries(from)) {
        Object.defineProperty(into, key, { value: this.#in(field, refs, bins), enumerable: true, writable: true, configurable: true })
      }
    }
    switch (tagged.$) {
      case 'u':
        return undefined
      case 'n':
        return tagged.v === 'NaN' ? NaN : tagged.v === 'Infinity' ? Infinity : tagged.v === '-Infinity' ? -Infinity : -0
      case 'big':
        try {
          return BigInt(tagged.v)
        } catch {
          return undefined
        }
      case 'ref':
        return Number.isInteger(tagged.i) ? refs[tagged.i] : undefined
      case 'date':
        return take(new Date(typeof tagged.v === 'number' ? tagged.v : NaN))
      case 're': {
        let re: RegExp | undefined
        try {
          re = new RegExp(String(tagged.s), String(tagged.f))
        } catch {
          re = undefined
        }
        return take(re)
      }
      case 'bytes':
        return take(this.#bytes(String(tagged.k), Codec.#bin(tagged, bins)))
      case 'map': {
        const map = take(new Map())
        for (const pair of Array.isArray(tagged.v) ? (tagged.v as unknown[]) : []) {
          if (Array.isArray(pair)) map.set(this.#in(pair[0], refs, bins), this.#in(pair[1], refs, bins))
        }
        return map
      }
      case 'set': {
        const set = take(new Set())
        for (const item of Array.isArray(tagged.v) ? tagged.v : []) set.add(this.#in(item, refs, bins))
        return set
      }
      case 'err': {
        const error = take(new Error(String(tagged.message ?? '')))
        error.name = String(tagged.name ?? 'Error')
        if (typeof tagged.stack === 'string') error.stack = tagged.stack
        fields(tagged.props, error)
        return error
      }
      case 'obj': {
        const object = take({} as Record<string, unknown>)
        fields(tagged.v, object)
        return object
      }
      default:
        return value
    }
  }


  /** a byte view's contents, always a copy of its own (offset 0, its whole buffer): by index into the packed bins, or
   * inline base64; a bad index is empty */
  static #bin(tagged: { v?: string; i?: number }, bins: readonly Uint8Array[] | null): Uint8Array {
    if (typeof tagged.i === 'number') {
      const from = bins?.[tagged.i]
      if (!from) return new Uint8Array(0)
      // a copy of exactly these bytes into a buffer of their own: `from` may be a view into a larger buffer (a socket's
      // batch, Node's Buffer pool; Buffer#slice is a view too), which an ArrayBuffer or typed array made from it would expose
      const copy = new Uint8Array(from.byteLength)
      copy.set(from)
      return copy
    }
    return typeof tagged.v === 'string' ? fromBase64(tagged.v) : new Uint8Array(0)
  }

  /** `bytes` is the codec's own exact copy (`#bin`); the views below still take only its range, never its whole buffer */
  #bytes(kind: string, bytes: Uint8Array): unknown {
    const exact = (): ArrayBuffer =>
      (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? bytes.buffer
        : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) as ArrayBuffer
    switch (kind) {
      case 'ArrayBuffer':
        return exact()
      case 'Buffer':
        return this.#host.buffer ? this.#host.buffer(bytes) : bytes
      case 'DataView':
        return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      case 'Uint8Array':
        return bytes
      default: {
        // only the typed arrays: the kind comes from the other side, which must not name any other constructor
        if (!(BYTE_KINDS as readonly string[]).includes(kind)) return bytes
        const View = (globalThis as unknown as Record<string, new (buffer: ArrayBuffer) => unknown>)[kind]
        try {
          return View ? new View(exact()) : bytes
        } catch {
          return bytes
        }
      }
    }
  }
}

/**
 * An Error of any realm: the isolated world's preload, the page and a vm context each have their own Error, so an error
 * the acde modules throw into the preload is no `instanceof Error` there (and would lose its message, which is not an own
 * enumerable property). The brand check tells them all apart from plain objects.
 */
export function isError(value: object): value is Error {
  return value instanceof Error || Object.prototype.toString.call(value) === '[object Error]'
}
