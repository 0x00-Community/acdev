type Fs = typeof import('node:fs')

export interface AsarDir {
  readonly kind: 'dir'
  readonly entries: ReadonlyMap<string, AsarNode>
}

export interface AsarFile {
  readonly kind: 'file'
  readonly size: number
  readonly offset: number
  readonly unpacked: boolean
  readonly executable: boolean
}

export interface AsarLink {
  readonly kind: 'link'
  readonly target: readonly string[]
}

export type AsarNode = AsarDir | AsarFile | AsarLink

export interface AsarHeader {
  readonly json: unknown
  readonly base: number
  readonly size: number
}

export interface Found {
  readonly node: AsarNode
  readonly parts: readonly string[]
}

const MAX_LINKS = 40

export function validName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && !/[/\\\0]/.test(name)
}

export function asarError(code: 'ENOENT' | 'ENOTDIR' | 'EISDIR' | 'EACCES' | 'ELOOP', message: string, path?: string): NodeJS.ErrnoException {
  const errno = { ENOENT: -2, ENOTDIR: -20, EISDIR: -21, EACCES: -13, ELOOP: -62 }[code]
  return Object.assign(new Error(message), { code, errno, ...(path !== undefined && { path }) })
}

export function readHeader(fs: Pick<Fs, 'readSync' | 'fstatSync'>, fd: number, label: string): AsarHeader {
  const size = fs.fstatSync(fd).size
  const sizes = Buffer.alloc(8)
  if (fs.readSync(fd, sizes, 0, 8, 0) !== 8) throw new Error(`${label}: not an asar archive (too short)`)
  if (sizes.readUInt32LE(0) !== 4) throw new Error(`${label}: not an asar archive (header pickle size is not 4)`)
  const headerSize = sizes.readUInt32LE(4)
  if (headerSize < 8) throw new Error(`${label}: not an asar archive (header too short)`)
  if (8 + headerSize > size) throw new Error(`${label}: the header runs past the end of the file`)
  const header = Buffer.alloc(headerSize)
  if (fs.readSync(fd, header, 0, headerSize, 8) !== headerSize) throw new Error(`${label}: the header is cut short`)
  const length = header.readUInt32LE(4)
  if (8 + length > headerSize) throw new Error(`${label}: the header's JSON runs past the header`)
  return { json: JSON.parse(header.subarray(8, 8 + length).toString('utf8')), base: 8 + headerSize, size }
}

export function linkParts(target: string): string[] | null {
  if (target.startsWith('/') || target.startsWith('\\') || /^[A-Za-z]:/.test(target) || target.includes('\0')) return null
  const out: string[] = []
  for (const part of target.split(/[/\\]/)) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length === 0) return null
      out.pop()
    } else out.push(part)
  }
  return out
}

export function parseTree(json: unknown, label: string, dataSize: number): AsarDir {
  const bad = (inside: string, why: string) => new Error(`${label}: ${inside || '/'} ${why}`)
  const plain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
  if (!plain(json) || !plain(json['files'])) throw new Error(`${label}: the header has no root folder`)
  const root = new Map<string, AsarNode>()
  const queue: { files: Record<string, unknown>; into: Map<string, AsarNode>; inside: string }[] = [{ files: json['files'], into: root, inside: '' }]
  while (queue.length > 0) {
    const { files, into, inside } = queue.pop()!
    for (const name of Object.keys(files)) {
      const at = inside ? `${inside}/${name}` : name
      if (!validName(name)) throw new Error(`${label}: bad entry name ${JSON.stringify(name)} in ${inside || '/'}`)
      const entry = files[name]
      if (!plain(entry)) throw bad(at, 'is not an entry')
      if (entry['files'] !== undefined) {
        if (!plain(entry['files'])) throw bad(at, 'has a bad folder')
        const entries = new Map<string, AsarNode>()
        into.set(name, { kind: 'dir', entries })
        queue.push({ files: entry['files'], into: entries, inside: at })
        continue
      }
      if (entry['link'] !== undefined) {
        const target = typeof entry['link'] === 'string' ? linkParts(entry['link']) : null
        if (!target || !target.every(validName)) throw bad(at, 'is a link that leaves the archive')
        into.set(name, { kind: 'link', target })
        continue
      }
      const size = entry['size'] ?? 0
      if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw bad(at, 'has a bad size')
      const unpacked = entry['unpacked'] === true
      let offset = 0
      if (!unpacked) {
        const given = entry['offset'] ?? '0'
        offset = typeof given === 'string' && /^\d+$/.test(given) ? Number(given) : NaN
        if (!Number.isSafeInteger(offset) || offset + size > dataSize) throw bad(at, 'has data outside the archive')
      }
      into.set(name, { kind: 'file', size, offset, unpacked, executable: entry['executable'] === true })
    }
  }
  return { kind: 'dir', entries: root }
}

export class AsarArchive {
  readonly path: string
  readonly root: AsarDir
  readonly #fs: Pick<Fs, 'readSync' | 'read'>
  readonly #fd: number
  readonly #base: number

  private constructor(path: string, fs: Pick<Fs, 'readSync' | 'read'>, fd: number, base: number, root: AsarDir) {
    this.path = path
    this.#fs = fs
    this.#fd = fd
    this.#base = base
    this.root = root
  }

  static open(fs: Pick<Fs, 'openSync' | 'closeSync' | 'readSync' | 'read' | 'fstatSync'>, path: string): AsarArchive {
    const fd = fs.openSync(path, 'r')
    try {
      const header = readHeader(fs, fd, path)
      return new AsarArchive(path, fs, fd, header.base, parseTree(header.json, path, header.size - header.base))
    } catch (error) {
      fs.closeSync(fd)
      throw error
    }
  }

  find(parts: readonly string[], follow: boolean): Found | null {
    let hops = 0
    let pending = [...parts]
    let done: string[] = []
    let node: AsarNode = this.root
    while (pending.length > 0) {
      if (node.kind === 'link') {
        if (++hops > MAX_LINKS) throw asarError('ELOOP', `ELOOP, too many links in ${this.path}`)
        pending = [...node.target, ...pending]
        done = []
        node = this.root
        continue
      }
      if (node.kind !== 'dir') throw asarError('ENOTDIR', 'ENOTDIR, not a directory')
      const name = pending.shift()!
      const child = node.entries.get(name)
      if (!child) return null
      done.push(name)
      node = child
    }
    while (follow && node.kind === 'link') {
      if (++hops > MAX_LINKS) throw asarError('ELOOP', `ELOOP, too many links in ${this.path}`)
      const found = this.find(node.target, false)
      if (!found) return null
      node = found.node
      done = [...found.parts]
    }
    return { node, parts: done }
  }

  readSync(file: AsarFile): Buffer {
    const data = Buffer.allocUnsafe(file.size)
    for (let got = 0; got < file.size; ) {
      const read = this.#fs.readSync(this.#fd, data, got, file.size - got, this.#base + file.offset + got)
      if (read === 0) throw new Error(`${this.path}: the archive is cut short`)
      got += read
    }
    return data
  }

  read(file: AsarFile): Promise<Buffer> {
    const data = Buffer.allocUnsafe(file.size)
    return new Promise((resolve, reject) => {
      const step = (got: number) => {
        if (got >= file.size) return resolve(data)
        this.#fs.read(this.#fd, data, got, file.size - got, this.#base + file.offset + got, (error, read) => {
          if (error) reject(error)
          else if (read === 0) reject(new Error(`${this.path}: the archive is cut short`))
          else step(got + read)
        })
      }
      step(0)
    })
  }
}
