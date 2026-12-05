import { gunzipSync, gzipSync } from 'node:zlib'

export interface TarFile {
  readonly path: string
  readonly data: Uint8Array
  readonly mode: number
}

export interface TarEntry extends TarFile {
  readonly type: string
}

const BLOCK = 512
const MTIME = 499162500
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function split(path: string): { name: string; prefix: string } {
  if (encoder.encode(path).length <= 100) return { name: path, prefix: '' }
  for (let at = path.indexOf('/'); at > 0; at = path.indexOf('/', at + 1)) {
    const prefix = path.slice(0, at)
    const name = path.slice(at + 1)
    if (encoder.encode(prefix).length <= 155 && encoder.encode(name).length <= 100) return { name, prefix }
  }
  throw new Error(`tar: ${path} is too long for a ustar header`)
}

function field(header: Uint8Array, offset: number, length: number, text: string): void {
  const bytes = encoder.encode(text)
  if (bytes.length > length) throw new Error(`tar: ${text} does not fit ${length} bytes`)
  header.set(bytes, offset)
}

function octal(header: Uint8Array, offset: number, length: number, value: number): void {
  field(header, offset, length, `${value.toString(8).padStart(length - 1, '0')}\0`)
}

function header(file: TarFile): Uint8Array {
  const { name, prefix } = split(file.path)
  const block = new Uint8Array(BLOCK)
  field(block, 0, 100, name)
  octal(block, 100, 8, file.mode & 0o7777)
  octal(block, 108, 8, 0)
  octal(block, 116, 8, 0)
  octal(block, 124, 12, file.data.length)
  octal(block, 136, 12, MTIME)
  block.fill(0x20, 148, 156)
  block[156] = 0x30
  field(block, 257, 6, 'ustar\0')
  field(block, 263, 2, '00')
  field(block, 345, 155, prefix)
  const sum = block.reduce((total, byte) => total + byte, 0)
  field(block, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `)
  return block
}

export function writeTgz(files: readonly TarFile[]): Uint8Array {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const seen = new Set<string>()
  const parts: Uint8Array[] = []
  for (const file of sorted) {
    if (seen.has(file.path)) throw new Error(`tar: ${file.path} twice`)
    seen.add(file.path)
    parts.push(header(file), file.data)
    const pad = (BLOCK - (file.data.length % BLOCK)) % BLOCK
    if (pad > 0) parts.push(new Uint8Array(pad))
  }
  parts.push(new Uint8Array(BLOCK * 2))
  return gzipSync(Buffer.concat(parts), { level: 9 })
}

function text(block: Uint8Array, offset: number, length: number): string {
  const slice = block.subarray(offset, offset + length)
  const end = slice.indexOf(0)
  return decoder.decode(end < 0 ? slice : slice.subarray(0, end))
}

function number(block: Uint8Array, offset: number, length: number): number {
  const value = text(block, offset, length).trim()
  if (!/^[0-7]*$/.test(value)) throw new Error(`tar: unreadable number ${JSON.stringify(value)}`)
  return value === '' ? 0 : parseInt(value, 8)
}

export function readTgz(tgz: Uint8Array): TarEntry[] {
  const tar = gunzipSync(tgz)
  const entries: TarEntry[] = []
  let offset = 0
  while (offset + BLOCK <= tar.length) {
    const block = tar.subarray(offset, offset + BLOCK)
    if (block.every((byte) => byte === 0)) return entries
    const stored = number(block, 148, 8)
    const sum = block.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 0x20 : byte), 0)
    if (stored !== sum) throw new Error(`tar: bad header checksum at byte ${offset}`)
    const name = text(block, 0, 100)
    const prefix = text(block, 345, 155)
    const size = number(block, 124, 12)
    const flag = block[156] === 0 ? '0' : String.fromCharCode(block[156]!)
    offset += BLOCK
    if (offset + size > tar.length) throw new Error(`tar: ${name} is cut short`)
    entries.push({
      path: prefix === '' ? name : `${prefix}/${name}`,
      type: flag,
      mode: number(block, 100, 8),
      data: tar.subarray(offset, offset + size),
    })
    offset += Math.ceil(size / BLOCK) * BLOCK
  }
  throw new Error('tar: no end-of-archive marker')
}
