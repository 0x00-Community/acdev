import type { Packed } from './codec.ts'

/** One message on a document's socket: a head (plain JSON) and, for most kinds, a value the codec packed. */
export interface Item<Head> {
  readonly head: Head
  readonly value: Packed | null
}

// the page's preload keeps its own copies: the page's scripts may replace the globals later (an engine without an isolated world)
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const utf8 = TextEncoder.prototype.encode
const text = TextDecoder.prototype.decode
const apply = Reflect.apply
const stringify = JSON.stringify
const parse = JSON.parse

const NONE = 0xffff_ffff

/**
 * The framing of a document's socket. Items queued in one task go out as one batch:
 *
 *     u32 count, then per item: u32 length + head JSON, u32 length + value JSON (0xffffffff: none),
 *     u32 count of bins, then per bin: u32 length + bytes          (lengths big-endian, JSON as UTF-8)
 *
 * A batch travels as one or more socket messages of at most `CHUNK` bytes, each led by one byte: 1 when more of the
 * batch follows, 0 on its last part (the runtime's WebSocket takes messages of a few MiB; a batch can be larger).
 */
export class Wire {
  static readonly CHUNK = 1 << 20
  /** the largest batch the main process takes from a socket before it said hello (a hello is far smaller) */
  static readonly GREETING = 1 << 20
  /** the largest batch the main process takes from a document; a page cannot send one item larger than this */
  static readonly PAGE_LIMIT = 128 << 20
  /** the largest batch a page takes from the main process (which it trusts) */
  static readonly MAIN_LIMIT = 1 << 30

  /** the bytes a packed value takes in a batch (its JSON as UTF-8, its bins and their lengths) */
  static size(value: Packed | null): number {
    return value ? 4 + Wire.#utf8(value.json) + value.bins.reduce((sum, bin) => sum + 4 + bin.length, 0) : 0
  }

  static #utf8(text: string): number {
    let bytes = 0
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      if (code < 0x80) bytes += 1
      else if (code < 0x800) bytes += 2
      else if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
        bytes += 4
        i++
      } else bytes += 3
    }
    return bytes
  }

  static encode(items: readonly Item<unknown>[]): Uint8Array[] {
    const parts: Uint8Array[] = []
    let size = 4
    for (const item of items) {
      const head = apply(utf8, encoder, [stringify(item.head)]) as Uint8Array
      const value = item.value ? (apply(utf8, encoder, [item.value.json]) as Uint8Array) : null
      const bins = item.value?.bins ?? []
      parts.push(head)
      if (value) parts.push(value)
      for (const bin of bins) parts.push(bin)
      size += 12 + head.length + (value?.length ?? 0) + bins.length * 4 + bins.reduce((sum, bin) => sum + bin.length, 0)
    }
    const batch = new Uint8Array(1 + size)
    let at = 1
    const u32 = (n: number) => {
      batch[at++] = n >>> 24
      batch[at++] = (n >>> 16) & 255
      batch[at++] = (n >>> 8) & 255
      batch[at++] = n & 255
    }
    const put = (bytes: Uint8Array) => {
      u32(bytes.length)
      batch.set(bytes, at)
      at += bytes.length
    }
    u32(items.length)
    let next = 0
    for (const item of items) {
      put(parts[next++]!)
      if (item.value) put(parts[next++]!)
      else u32(NONE)
      const bins = item.value?.bins ?? []
      u32(bins.length)
      for (let i = 0; i < bins.length; i++) put(parts[next++]!)
    }
    if (batch.length <= Wire.CHUNK + 1) return [batch]
    const messages: Uint8Array[] = []
    for (let from = 1; from < batch.length; from += Wire.CHUNK) {
      const piece = batch.subarray(from, Math.min(batch.length, from + Wire.CHUNK))
      const message = new Uint8Array(1 + piece.length)
      message[0] = from + Wire.CHUNK < batch.length ? 1 : 0
      message.set(piece, 1)
      messages.push(message)
    }
    return messages
  }

  /**
   * The items of one whole batch, read across its parts as they arrived (no copy of the batch); throws on anything
   * malformed. A bin is a view into its part unless it spans two (then a copy); the codec copies it again when it revives it.
   */
  static decode<Head>(batch: Uint8Array | readonly Uint8Array[]): Item<Head>[] {
    const reader = new Reader(batch instanceof Uint8Array ? [batch] : batch)
    const count = reader.u32()
    const items: Item<Head>[] = []
    for (let i = 0; i < count; i++) {
      const head = parse(apply(text, decoder, [reader.take(reader.u32())]) as string) as Head
      if (typeof head !== 'object' || head === null || Array.isArray(head)) throw new TypeError('an item\'s head is an object')
      const length = reader.u32()
      const json = length === NONE ? null : (apply(text, decoder, [reader.take(length)]) as string)
      const bins: Uint8Array[] = []
      for (let n = reader.u32(); n > 0; n--) bins.push(reader.take(reader.u32()))
      if (json === null && bins.length > 0) throw new TypeError('bins belong to a value')
      items.push({ head, value: json === null ? null : { json, bins } })
    }
    if (!reader.done) throw new RangeError('a batch has bytes after its items')
    return items
  }
}

/** reads a batch across the parts it came in */
class Reader {
  readonly #parts: readonly Uint8Array[]
  #part = 0
  #at = 0
  #left: number

  constructor(parts: readonly Uint8Array[]) {
    this.#parts = parts.filter((part) => part.length > 0)
    this.#left = this.#parts.reduce((sum, part) => sum + part.length, 0)
  }

  get done(): boolean {
    return this.#left === 0
  }

  u32(): number {
    const bytes = this.take(4)
    return ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0
  }

  take(length: number): Uint8Array {
    if (length > this.#left) throw new RangeError('a batch ended early')
    this.#left -= length
    const part = this.#parts[this.#part]
    if (part && this.#at + length <= part.length) {
      const view = part.subarray(this.#at, this.#at + length)
      this.#step(length)
      return view
    }
    const out = new Uint8Array(length)
    for (let filled = 0; filled < length; ) {
      const from = this.#parts[this.#part]!
      const n = Math.min(length - filled, from.length - this.#at)
      out.set(from.subarray(this.#at, this.#at + n), filled)
      filled += n
      this.#step(n)
    }
    return out
  }

  #step(n: number): void {
    this.#at += n
    while (this.#part < this.#parts.length && this.#at >= this.#parts[this.#part]!.length) {
      this.#at -= this.#parts[this.#part]!.length
      this.#part++
    }
  }
}

/** Puts the parts of each batch back together, up to `limit` bytes a batch. */
export class Reassembly {
  limit: number
  #parts: Uint8Array[] = []
  #size = 0

  constructor(limit: number) {
    this.limit = limit
  }

  /** the parts of the whole batch once its last part arrived, else null; throws on a message that breaks the framing or the limit */
  push(message: Uint8Array): Uint8Array[] | null {
    if (message.length < 1 || message[0]! > 1) throw new TypeError('a socket message starts with 0 or 1')
    const piece = message.subarray(1)
    this.#size += piece.length
    if (this.#size > this.limit) throw new RangeError(`a batch is larger than ${this.limit} bytes`)
    this.#parts.push(piece)
    if (message[0] === 1) return null
    const parts = this.#parts
    this.#parts = []
    this.#size = 0
    return parts
  }
}
