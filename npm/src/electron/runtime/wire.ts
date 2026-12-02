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
 * batch follows, 0 on its last part (the runtime's WebSocket takes messages of a few MiB; a batch has no such limit).
 */
export class Wire {
  static readonly CHUNK = 1 << 20
  /** the largest batch one end puts together; a peer that sends more is cut off */
  static readonly LIMIT = 1 << 30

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

  /** the items of one whole batch; throws on anything malformed. Bins are views into `batch` (the codec copies them). */
  static decode<Head>(batch: Uint8Array): Item<Head>[] {
    let at = 0
    const u32 = (): number => {
      if (at + 4 > batch.length) throw new RangeError('a batch ended early')
      const n = ((batch[at]! << 24) | (batch[at + 1]! << 16) | (batch[at + 2]! << 8) | batch[at + 3]!) >>> 0
      at += 4
      return n
    }
    const take = (length: number): Uint8Array => {
      if (length > batch.length - at) throw new RangeError('a batch ended early')
      const bytes = batch.subarray(at, at + length)
      at += length
      return bytes
    }
    const count = u32()
    const items: Item<Head>[] = []
    for (let i = 0; i < count; i++) {
      const head = parse(apply(text, decoder, [take(u32())]) as string) as Head
      if (typeof head !== 'object' || head === null || Array.isArray(head)) throw new TypeError('an item\'s head is an object')
      const length = u32()
      const json = length === NONE ? null : (apply(text, decoder, [take(length)]) as string)
      const bins: Uint8Array[] = []
      for (let n = u32(); n > 0; n--) bins.push(take(u32()))
      if (json === null && bins.length > 0) throw new TypeError('bins belong to a value')
      items.push({ head, value: json === null ? null : { json, bins } })
    }
    if (at !== batch.length) throw new RangeError('a batch has bytes after its items')
    return items
  }
}

/** Puts the parts of each batch back together. */
export class Reassembly {
  #parts: Uint8Array[] = []
  #size = 0

  /** the whole batch once its last part arrived, else null; throws on a message that breaks the framing */
  push(message: Uint8Array): Uint8Array | null {
    if (message.length < 1 || message[0]! > 1) throw new TypeError('a socket message starts with 0 or 1')
    const piece = message.subarray(1)
    this.#size += piece.length
    if (this.#size > Wire.LIMIT) throw new RangeError(`a batch is larger than ${Wire.LIMIT} bytes`)
    if (message[0] === 1) {
      this.#parts.push(piece)
      return null
    }
    if (this.#parts.length === 0) {
      this.#size = 0
      return piece
    }
    const whole = new Uint8Array(this.#size)
    let at = 0
    for (const part of [...this.#parts, piece]) {
      whole.set(part, at)
      at += part.length
    }
    this.#parts = []
    this.#size = 0
    return whole
  }
}
