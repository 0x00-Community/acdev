import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, openSync, readSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize, relative, sep } from 'node:path'

interface Entry {
  readonly files?: Record<string, Entry>
  readonly offset?: string
  readonly size?: number
  readonly unpacked?: boolean
  readonly executable?: boolean
  readonly link?: string
}

export interface Extracted {
  readonly files: number
  readonly unpacked: number
}

export class Asar {
  static header(archive: string): { readonly root: Entry; readonly base: number } {
    const fd = openSync(archive, 'r')
    try {
      const sizes = Buffer.alloc(8)
      if (readSync(fd, sizes, 0, 8, 0) !== 8) throw new Error(`${archive}: not an asar archive (too short)`)
      if (sizes.readUInt32LE(0) !== 4) throw new Error(`${archive}: not an asar archive (header pickle size is not 4)`)
      const headerSize = sizes.readUInt32LE(4)
      const header = Buffer.alloc(headerSize)
      if (readSync(fd, header, 0, headerSize, 8) !== headerSize) throw new Error(`${archive}: the header is cut short`)
      const length = header.readUInt32LE(4)
      const json = header.subarray(8, 8 + length).toString('utf8')
      return { root: JSON.parse(json) as Entry, base: 8 + headerSize }
    } finally {
      closeSync(fd)
    }
  }

  static extract(archive: string, into: string, unpackedDir = `${archive}.unpacked`): Extracted {
    const { root, base } = Asar.header(archive)
    const fd = openSync(archive, 'r')
    let files = 0
    let unpacked = 0
    const walk = (entry: Entry, at: string, inside: string) => {
      if (entry.files) {
        mkdirSync(at, { recursive: true })
        for (const [name, child] of Object.entries(entry.files)) {
          if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) throw new Error(`${archive}: bad entry name ${JSON.stringify(name)}`)
          walk(child, join(at, name), inside ? `${inside}/${name}` : name)
        }
        return
      }
      mkdirSync(dirname(at), { recursive: true })
      if (entry.link !== undefined) {
        const target = normalize(entry.link)
        if (target.startsWith('..') || target.startsWith(sep)) throw new Error(`${archive}: link ${inside} leaves the archive`)
        symlinkSync(relative(dirname(at), join(into, target)), at)
        return
      }
      if (entry.unpacked) {
        const from = join(unpackedDir, ...inside.split('/'))
        if (!existsSync(from)) throw new Error(`${archive}: ${inside} is unpacked, but ${from} is missing`)
        cpSync(from, at)
        unpacked++
        return
      }
      const size = entry.size ?? 0
      const data = Buffer.alloc(size)
      const offset = base + Number(entry.offset ?? '0')
      if (size > 0 && readSync(fd, data, 0, size, offset) !== size) throw new Error(`${archive}: ${inside} is cut short`)
      writeFileSync(at, data)
      if (entry.executable) chmodSync(at, 0o755)
      files++
    }
    try {
      walk(root, into, '')
    } finally {
      closeSync(fd)
    }
    return { files, unpacked }
  }
}
