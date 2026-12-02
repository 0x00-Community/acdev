import {
  chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeSync,
} from 'node:fs'
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'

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

const CHUNK = 1 << 20

/**
 * Electron's asar archive, extracted to real files. The archive is untrusted input: every name is one plain path
 * component, nothing is written through an existing path or outside the folder made for it, unpacked files are
 * copied only when they are regular files inside the `.unpacked` folder, and links are made last, only when they
 * resolve inside the folder.
 */
export class Asar {
  static header(archive: string): { readonly root: Entry; readonly base: number } {
    const fd = openSync(archive, 'r')
    try {
      const sizes = Buffer.alloc(8)
      if (readSync(fd, sizes, 0, 8, 0) !== 8) throw new Error(`${archive}: not an asar archive (too short)`)
      if (sizes.readUInt32LE(0) !== 4) throw new Error(`${archive}: not an asar archive (header pickle size is not 4)`)
      const headerSize = sizes.readUInt32LE(4)
      if (headerSize < 8) throw new Error(`${archive}: not an asar archive (header too short)`)
      const header = Buffer.alloc(headerSize)
      if (readSync(fd, header, 0, headerSize, 8) !== headerSize) throw new Error(`${archive}: the header is cut short`)
      const length = header.readUInt32LE(4)
      if (8 + length > headerSize) throw new Error(`${archive}: the header's JSON runs past the header`)
      const root = JSON.parse(header.subarray(8, 8 + length).toString('utf8')) as Entry
      if (!root || typeof root !== 'object' || !root.files) throw new Error(`${archive}: the header has no root folder`)
      return { root, base: 8 + headerSize }
    } finally {
      closeSync(fd)
    }
  }

  /** One path component an archive may name: not empty, `.` or `..`, and no separator or NUL. */
  static validName(name: string): boolean {
    return name !== '' && name !== '.' && name !== '..' && !/[/\\\0]/.test(name)
  }

  /** Whether `dir`'s file system treats names that differ only in case as the same (macOS and Windows by default). */
  static caseInsensitive(dir: string): boolean {
    const probe = join(dir, `.acde-case-${process.pid}-Probe`)
    closeSync(openSync(probe, 'wx'))
    try {
      return existsSync(join(dir, `.acde-case-${process.pid}-probe`))
    } finally {
      unlinkSync(probe)
    }
  }

  /** Extracts `archive` into `into`, which must not exist yet. */
  static extract(archive: string, into: string, unpackedDir = `${archive}.unpacked`): Extracted {
    const { root, base } = Asar.header(archive)
    mkdirSync(dirname(into), { recursive: true })
    mkdirSync(into)
    try {
      return Asar.#extract(archive, root, base, into, unpackedDir)
    } catch (error) {
      rmSync(into, { recursive: true, force: true })
      throw error
    }
  }

  static #extract(archive: string, root: Entry, base: number, into: string, unpackedDir: string): Extracted {
    const top = realpathSync(into)
    const unpackedTop = existsSync(unpackedDir) ? realpathSync(unpackedDir) : null
    const folded = Asar.caseInsensitive(top)
    const key = (name: string) => (folded ? name.normalize('NFC').toLowerCase() : name)
    const links: { at: string; inside: string; target: string }[] = []
    const fd = openSync(archive, 'r')
    let files = 0
    let unpacked = 0
    const within = (path: string, of: string) => path === of || path.startsWith(`${of}${sep}`)
    const guard = (at: string, inside: string) => {
      if (!within(realpathSync(dirname(at)), top)) throw new Error(`${archive}: ${inside} would land outside ${into}`)
    }
    const write = (at: string, inside: string, read: (buffer: Buffer, length: number, position: number) => number, size: number) => {
      guard(at, inside)
      const out = openSync(at, 'wx')
      try {
        const buffer = Buffer.alloc(Math.min(CHUNK, Math.max(size, 1)))
        for (let done = 0; done < size; ) {
          const want = Math.min(buffer.length, size - done)
          const got = read(buffer, want, done)
          if (got !== want) throw new Error(`${archive}: ${inside} is cut short`)
          writeSync(out, buffer, 0, got)
          done += got
        }
      } finally {
        closeSync(out)
      }
    }
    const walk = (entry: Entry, at: string, inside: string) => {
      const children = entry.files
      if (children) {
        if (at !== into) {
          guard(at, inside)
          mkdirSync(at)
        }
        const seen = new Map<string, string>()
        for (const [name, child] of Object.entries(children)) {
          if (!Asar.validName(name)) throw new Error(`${archive}: bad entry name ${JSON.stringify(name)} in ${inside || '/'}`)
          const other = seen.get(key(name))
          if (other !== undefined) throw new Error(`${archive}: ${JSON.stringify(name)} and ${JSON.stringify(other)} in ${inside || '/'} are the same name here`)
          seen.set(key(name), name)
        }
        for (const [name, child] of Object.entries(children)) walk(child, join(at, name), inside ? `${inside}/${name}` : name)
        return
      }
      if (entry.link !== undefined) {
        if (typeof entry.link !== 'string') throw new Error(`${archive}: link ${inside} has no target`)
        links.push({ at, inside, target: entry.link })
        return
      }
      const size = entry.size ?? 0
      if (!Number.isSafeInteger(size) || size < 0) throw new Error(`${archive}: ${inside} has a bad size`)
      if (entry.unpacked) {
        if (!unpackedTop) throw new Error(`${archive}: ${inside} is unpacked, but ${unpackedDir} is missing`)
        const from = join(unpackedTop, ...inside.split('/'))
        const stat = lstatSync(from, { throwIfNoEntry: false })
        if (!stat) throw new Error(`${archive}: ${inside} is unpacked, but ${from} is missing`)
        if (!stat.isFile() || !within(realpathSync(dirname(from)), unpackedTop))
          throw new Error(`${archive}: the unpacked ${inside} is not a regular file inside ${unpackedDir}`)
        const source = openSync(from, 'r')
        try {
          write(at, inside, (buffer, length, position) => readSync(source, buffer, 0, length, position), stat.size)
        } finally {
          closeSync(source)
        }
        if (stat.mode & 0o111) chmodSync(at, 0o755)
        unpacked++
        return
      }
      const offset = Number(entry.offset ?? '0')
      if (!Number.isSafeInteger(offset) || offset < 0) throw new Error(`${archive}: ${inside} has a bad offset`)
      write(at, inside, (buffer, length, position) => readSync(fd, buffer, 0, length, base + offset + position), size)
      if (entry.executable) chmodSync(at, 0o755)
      files++
    }
    try {
      walk(root, into, '')
    } finally {
      closeSync(fd)
    }
    // Links last, so none is ever written through; each one must resolve inside the folder.
    for (const { at, inside, target } of links) {
      const plain = normalize(target)
      if (isAbsolute(target) || plain === '..' || plain.startsWith(`..${sep}`)) throw new Error(`${archive}: link ${inside} leaves the archive`)
      guard(at, inside)
      symlinkSync(relative(realpathSync(dirname(at)), join(top, plain)), at)
    }
    for (const { at, inside } of links) {
      let real: string | null = null
      try {
        real = realpathSync(at)
      } catch {
        // a link to nothing in the archive points nowhere outside it either
      }
      if (real !== null && !within(real, top)) throw new Error(`${archive}: link ${inside} leaves the archive`)
    }
    return { files, unpacked }
  }
}
