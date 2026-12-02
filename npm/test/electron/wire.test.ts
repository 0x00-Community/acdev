import { describe, expect, test } from 'bun:test'
import { Codec } from '../../src/electron/runtime/codec.ts'
import { Reassembly, Wire, type Item } from '../../src/electron/runtime/wire.ts'

const codec = new Codec({ buffer: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) })

function through(items: Item<unknown>[]): Item<Record<string, unknown>>[] {
  const reassembly = new Reassembly()
  let batch: Uint8Array | null = null
  for (const message of Wire.encode(items)) batch = reassembly.push(message)
  return Wire.decode<Record<string, unknown>>(batch!)
}

describe('packed values: bytes beside the JSON', () => {
  test('byte views travel as bins, copied when packed, and come back as the same kinds', () => {
    const bytes = new Uint8Array([1, 2, 3])
    const value = { bytes, buffer: Buffer.from('hi'), f64: new Float64Array([1.5]), raw: new Uint16Array([7]).buffer, view: new DataView(new ArrayBuffer(2)), same: bytes }
    const packed = codec.pack(value)
    bytes[0] = 9
    expect(packed.json).not.toMatch(/"\$":"bytes","k":"[A-Za-z0-9]+","v"/)
    expect(packed.bins.map((bin) => bin.length)).toEqual([3, 2, 8, 2, 2])
    const back = codec.unpack(packed) as Record<string, unknown>
    expect(back['bytes']).toEqual(new Uint8Array([1, 2, 3]))
    expect(back['same']).toBe(back['bytes'])
    expect(Buffer.isBuffer(back['buffer'])).toBe(true)
    expect([...(back['f64'] as Float64Array)]).toEqual([1.5])
    expect(new Uint16Array(back['raw'] as ArrayBuffer)[0]).toBe(7)
    expect(back['view']).toBeInstanceOf(DataView)
  })

  test('bytes revived from a view into a larger buffer (a pooled Buffer, a batch) are exactly those bytes, in a buffer of their own', () => {
    const pool = Buffer.alloc(64, 0xee)
    pool.set([1, 2, 3, 4, 5, 6, 7, 8], 16)
    const bin = pool.subarray(16, 24)
    const kinds = ['ArrayBuffer', 'Uint8Array', 'Buffer', 'Float64Array', 'Uint16Array', 'DataView']
    for (const k of kinds) {
      const back = codec.unpack({ json: JSON.stringify({ $: 'bytes', k, i: 0 }), bins: [bin] }) as ArrayBuffer | ArrayBufferView
      const buffer = back instanceof ArrayBuffer ? back : back.buffer
      const offset = back instanceof ArrayBuffer ? 0 : back.byteOffset
      expect([k, buffer.byteLength, offset, [...new Uint8Array(buffer)]]).toEqual([k, 8, 0, [1, 2, 3, 4, 5, 6, 7, 8]])
    }
    const viaWire = through([{ head: { t: 'ipc' }, value: codec.pack(new Uint8Array([9, 9, 9])) }])[0]!.value!
    const revived = codec.unpack(viaWire) as Uint8Array
    expect([revived.byteOffset, revived.buffer.byteLength]).toEqual([0, 3])
  })

  test('a bad bin index is empty; a kind that is not a typed array is never constructed; text-only form still reads', () => {
    expect(codec.unpack({ json: JSON.stringify({ $: 'bytes', k: 'Uint8Array', i: 4 }), bins: [] })).toEqual(new Uint8Array(0))
    const odd = codec.unpack({ json: JSON.stringify({ $: 'bytes', k: 'Function', i: 0 }), bins: [new Uint8Array([65])] })
    expect(odd).toEqual(new Uint8Array([65]))
    expect(codec.unpack({ json: JSON.stringify({ $: 'bytes', k: 'Float64Array', i: 0 }), bins: [new Uint8Array(3)] })).toEqual(new Uint8Array(3))
    expect(codec.decode(codec.encode(new Uint8Array([4, 5])))).toEqual(new Uint8Array([4, 5]))
    expect(Codec.packed({ json: 1 })).toEqual({ json: '{"$":"u"}', bins: [] })
  })
})

describe('the framing of a document socket', () => {
  test('items keep their order, heads and values; bins stay bytes', () => {
    const items = [
      { head: { op: 'ipc', seq: 1, channel: 'a' }, value: codec.packArgs([1, 'two']) },
      { head: { op: 'portclose', seq: 2, id: 'x-1.1' }, value: null },
      { head: { op: 'port', seq: 3, id: 'x-1.1', ports: ['x-1.2'] }, value: codec.pack({ data: new Uint8Array([5, 6]) }) },
    ]
    const back = through(items)
    expect(back.map((item) => item.head)).toEqual(items.map((item) => item.head))
    expect(back[1]!.value).toBeNull()
    expect(codec.unpackArgs(back[0]!.value!)).toEqual([1, 'two'])
    expect(codec.unpack(back[2]!.value!)).toEqual({ data: new Uint8Array([5, 6]) })
  })

  test('a batch larger than a socket message travels in parts and comes back whole', () => {
    const big = new Uint8Array(Wire.CHUNK * 2 + 17).map((_, i) => i & 255)
    const messages = Wire.encode([{ head: { t: 'ipc' }, value: codec.pack(big) }])
    expect(messages.map((message) => message[0])).toEqual([1, 1, 0])
    expect(messages.every((message) => message.length <= Wire.CHUNK + 1)).toBe(true)
    const reassembly = new Reassembly()
    expect(reassembly.push(messages[0]!)).toBeNull()
    expect(reassembly.push(messages[1]!)).toBeNull()
    const [item] = Wire.decode<Record<string, unknown>>(reassembly.push(messages[2]!)!)
    expect(codec.unpack(item!.value!)).toEqual(big)
  })

  test('anything malformed throws: a cut batch, bytes after the items, a head that is not an object, bins without a value, bad text, a bad lead byte', () => {
    const [good] = Wire.encode([{ head: { op: 'menu', item: 'x' }, value: null }])
    const batch = good!.subarray(1)
    expect(() => Wire.decode(batch.subarray(0, batch.length - 2))).toThrow('ended early')
    expect(() => Wire.decode(new Uint8Array([...batch, 0]))).toThrow('after its items')
    const item = (head: string, tail: number[]) => {
      const text = new TextEncoder().encode(head)
      return new Uint8Array([0, 0, 0, 1, 0, 0, 0, text.length, ...text, ...tail])
    }
    expect(() => Wire.decode(item('[1]', [255, 255, 255, 255, 0, 0, 0, 0]))).toThrow('an object')
    expect(() => Wire.decode(item('{}', [255, 255, 255, 255, 0, 0, 0, 1, 0, 0, 0, 0]))).toThrow('bins belong to a value')
    expect(() => Wire.decode(new Uint8Array([0, 0, 0, 1, 0, 0, 0, 2, 0xc3, 0x28]))).toThrow()
    expect(() => new Reassembly().push(new Uint8Array([2, 0]))).toThrow('starts with 0 or 1')
    expect(() => new Reassembly().push(new Uint8Array(0))).toThrow()
  })
})
