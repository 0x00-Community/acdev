import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export class Special {
  readonly kind: 'link' | 'unpacked' | 'executable'
  readonly text: string
  constructor(kind: Special['kind'], text: string) {
    this.kind = kind
    this.text = text
  }
}
export type Tree = { [name: string]: string | Special | Tree }
export const link = (target: string) => new Special('link', target)
export const unpacked = (text: string) => new Special('unpacked', text)
export const executable = (text: string) => new Special('executable', text)

/** Writes an archive the way @electron/asar does: a pickled size, a pickled JSON header, then the file data. */
export function archive(file: string, tree: Tree): void {
  const blobs: Buffer[] = []
  let offset = 0
  const header = (node: Tree): object => {
    const files: Record<string, object> = {}
    for (const [name, value] of Object.entries(node)) {
      const leaf = value instanceof Special ? value : null
      if (typeof value === 'string' || leaf?.kind === 'executable') {
        const data = Buffer.from(typeof value === 'string' ? value : leaf!.text)
        files[name] = { size: data.length, offset: String(offset), ...(leaf && { executable: true }) }
        blobs.push(data)
        offset += data.length
      } else if (leaf?.kind === 'link') files[name] = { link: leaf.text }
      else if (leaf?.kind === 'unpacked') files[name] = { size: Buffer.byteLength(leaf.text), unpacked: true }
      else files[name] = header(value as Tree)
    }
    return { files }
  }
  const json = Buffer.from(JSON.stringify(header(tree)))
  const padded = (json.length + 3) & ~3
  const pickle = Buffer.alloc(8 + padded)
  pickle.writeUInt32LE(4 + padded, 0)
  pickle.writeUInt32LE(json.length, 4)
  json.copy(pickle, 8)
  const sizes = Buffer.alloc(8)
  sizes.writeUInt32LE(4, 0)
  sizes.writeUInt32LE(pickle.length, 4)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, Buffer.concat([sizes, pickle, ...blobs]))
}

export function rawArchive(file: string, header: unknown, data: Uint8Array = new Uint8Array(0)): void {
  const json = Buffer.from(JSON.stringify(header))
  const padded = (json.length + 3) & ~3
  const pickle = Buffer.alloc(8 + padded)
  pickle.writeUInt32LE(4 + padded, 0)
  pickle.writeUInt32LE(json.length, 4)
  json.copy(pickle, 8)
  const sizes = Buffer.alloc(8)
  sizes.writeUInt32LE(4, 0)
  sizes.writeUInt32LE(pickle.length, 4)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, Buffer.concat([sizes, pickle, data]))
}
