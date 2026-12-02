import { AsarArchive, asarError, type AsarFile, type AsarNode } from './archive.ts'

type Fs = typeof import('node:fs')
type Any = (...args: unknown[]) => unknown
type Callback = (error: unknown, ...results: unknown[]) => void

const path = process.getBuiltinModule('node:path')
const os = process.getBuiltinModule('node:os')
const { fileURLToPath } = process.getBuiltinModule('node:url')

export interface AsarPath {
  readonly archive: AsarArchive
  readonly asarPath: string
  readonly inside: readonly string[]
}

interface Located {
  readonly at: AsarPath
  readonly node: AsarNode
  readonly parts: readonly string[]
}

const ARCHIVE_IN_PATH = /\.asar(?:[\\/]|$)/i
const WRITES = /[wa+]/

export function originalCopy(fs: Fs): Fs {
  const copy = { ...fs, promises: { ...fs.promises } } as Fs & Record<string, unknown>
  copy.createReadStream = ((file: unknown, options?: unknown) => fs.createReadStream(file as string, withFs(options, copy))) as Fs['createReadStream']
  copy.createWriteStream = ((file: unknown, options?: unknown) => fs.createWriteStream(file as string, withFs(options, copy))) as Fs['createWriteStream']
  return copy
}

function withFs(options: unknown, fs: Fs): object {
  if (typeof options === 'string') return { encoding: options, fs }
  return { ...(options as object | undefined), fs }
}

function pathOf(given: unknown): string | null {
  if (typeof given === 'string') return given
  if (Buffer.isBuffer(given)) return given.toString()
  if (given instanceof URL) return given.protocol === 'file:' ? fileURLToPath(given) : null
  return null
}

function encodingOf(options: unknown): BufferEncoding | 'buffer' | null {
  if (typeof options === 'string') return options as BufferEncoding
  const encoding = (options as { encoding?: unknown } | null | undefined)?.encoding
  return typeof encoding === 'string' ? (encoding as BufferEncoding) : null
}

function flagsWrite(flags: unknown, constants: Fs['constants']): boolean {
  if (flags === undefined || flags === null) return false
  if (typeof flags === 'number') return (flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND)) !== 0
  return WRITES.test(String(flags))
}

export class AsarFs {
  readonly original: Fs
  readonly #archives = new Map<string, AsarArchive | Error>()
  readonly #folders = new Set<string>()
  readonly #copies = new Map<string, string>()
  readonly #disabled: () => boolean
  readonly #inodes = new Map<AsarNode, number>()
  #nextInode = 1
  #temp: string | null = null

  constructor(original: Fs, disabled: () => boolean = () => Boolean((process as { noAsar?: unknown }).noAsar) || Boolean(process.env['ELECTRON_NO_ASAR'])) {
    this.original = original
    this.#disabled = disabled
  }

  split(given: unknown): AsarPath | null {
    const raw = pathOf(given)
    if (raw === null || raw.includes('\0') || !ARCHIVE_IN_PATH.test(raw) || this.#disabled()) return null
    const full = path.resolve(raw)
    const parts = full.split(path.sep)
    for (let end = parts.length; end > 0; end--) {
      if (!parts[end - 1]!.toLowerCase().endsWith('.asar')) continue
      const candidate = parts.slice(0, end).join(path.sep) || path.sep
      const archive = this.#archive(candidate)
      if (archive === undefined) continue
      if (archive instanceof Error) throw Object.assign(new Error(`Invalid package ${candidate}`), { cause: archive })
      return { archive, asarPath: candidate, inside: parts.slice(end).filter((part) => part !== '') }
    }
    return null
  }

  #archive(candidate: string): AsarArchive | Error | undefined {
    const known = this.#archives.get(candidate)
    if (known) return known
    if (this.#folders.has(candidate)) return undefined
    const stat = this.original.statSync(candidate, { throwIfNoEntry: false })
    if (!stat) return undefined
    if (stat.isDirectory()) {
      this.#folders.add(candidate)
      return undefined
    }
    if (!stat.isFile()) return undefined
    let archive: AsarArchive | Error
    try {
      archive = AsarArchive.open(this.original, candidate)
    } catch (error) {
      archive = error as Error
    }
    this.#archives.set(candidate, archive)
    return archive
  }

  #locate(at: AsarPath, follow: boolean): Located | null {
    const found = at.archive.find(at.inside, follow)
    return found ? { at, node: found.node, parts: found.parts } : null
  }

  #needed(at: AsarPath, follow: boolean): Located {
    const found = this.#locate(at, follow)
    if (!found) throw asarError('ENOENT', `ENOENT, ${at.inside.join(path.sep)} not found in ${at.asarPath}`, path.join(at.asarPath, ...at.inside))
    return found
  }

  #file(at: AsarPath): Located & { node: AsarFile } {
    const found = this.#needed(at, true)
    if (found.node.kind === 'dir') throw asarError('EISDIR', 'EISDIR, illegal operation on a directory', path.join(at.asarPath, ...at.inside))
    return found as Located & { node: AsarFile }
  }

  stats(found: Located, bigint: boolean): import('node:fs').Stats {
    const archive = this.original.statSync(found.at.asarPath, { bigint }) as unknown as Record<string, unknown>
    const out = Object.create(Object.getPrototypeOf(archive)) as Record<string, unknown>
    for (const key of Object.keys(archive)) out[key] = archive[key]
    const { constants } = this.original
    const node = found.node
    const type = node.kind === 'file' ? constants.S_IFREG : node.kind === 'dir' ? constants.S_IFDIR : constants.S_IFLNK
    const size = node.kind === 'file' ? node.size : 0
    let inode = this.#inodes.get(node)
    if (inode === undefined) this.#inodes.set(node, (inode = this.#nextInode++))
    const number = (value: number) => (bigint ? BigInt(value) : value)
    out['mode'] = number(type | 0o644 | (node.kind === 'file' && node.executable ? 0o111 : 0))
    out['nlink'] = number(1)
    out['ino'] = number(inode)
    out['size'] = number(size)
    out['blocks'] = number(Math.ceil(size / 512))
    return out as unknown as import('node:fs').Stats
  }

  #dirent(name: string, node: AsarNode, parent: string): unknown {
    const { constants } = this.original as Fs & { constants: Record<string, number> }
    const type = node.kind === 'file' ? constants['UV_DIRENT_FILE'] : node.kind === 'dir' ? constants['UV_DIRENT_DIR'] : constants['UV_DIRENT_LINK']
    const Dirent = this.original.Dirent as unknown as new (name: string, type: number | undefined, path: string) => unknown
    return new Dirent(name, type, parent)
  }

  #list(at: AsarPath, options: unknown): unknown[] {
    const found = this.#needed(at, true)
    if (found.node.kind !== 'dir') throw asarError('ENOTDIR', 'ENOTDIR, not a directory', path.join(at.asarPath, ...at.inside))
    const opts = (typeof options === 'object' && options !== null ? options : {}) as { withFileTypes?: boolean; recursive?: boolean }
    const encoding = encodingOf(options)
    const base = path.join(at.asarPath, ...at.inside)
    const out: unknown[] = []
    const walk = (dir: ReadonlyMap<string, AsarNode>, prefix: string) => {
      for (const [name, node] of dir) {
        const relative = prefix ? path.join(prefix, name) : name
        if (opts.withFileTypes) out.push(this.#dirent(name, node, prefix ? path.join(base, prefix) : base))
        else out.push(encoding === 'buffer' ? Buffer.from(relative) : relative)
        if (opts.recursive && node.kind === 'dir') walk(node.entries, relative)
      }
    }
    walk(found.node.entries, '')
    return out
  }

  #unpackedPath(found: Located): string {
    const top = `${found.at.asarPath}.unpacked`
    const real = path.join(top, ...found.parts)
    const where = path.join(found.at.asarPath, ...found.at.inside)
    const stat = this.original.lstatSync(real, { throwIfNoEntry: false })
    if (!stat) throw asarError('ENOENT', `ENOENT, ${where} is unpacked, but ${real} is missing`, where)
    let topReal: string
    try {
      topReal = this.original.realpathSync(top)
    } catch {
      throw asarError('ENOENT', `ENOENT, ${where} is unpacked, but ${top} is missing`, where)
    }
    const dir = this.original.realpathSync(path.dirname(real))
    if (!stat.isFile() || !(dir === topReal || dir.startsWith(`${topReal}${path.sep}`)))
      throw asarError('EACCES', `EACCES, the unpacked ${where} is not a regular file inside ${top}`, where)
    return real
  }

  realFile(at: AsarPath): string {
    const found = this.#file(at)
    if (found.node.unpacked) return this.#unpackedPath(found)
    const key = `${at.asarPath}\0${found.parts.join('/')}`
    const known = this.#copies.get(key)
    if (known) return known
    const temp = this.#tempDir()
    const dir = path.join(temp, String(this.#copies.size))
    this.original.mkdirSync(dir, { mode: 0o700 })
    const file = path.join(dir, found.parts[found.parts.length - 1]!)
    this.original.writeFileSync(file, at.archive.readSync(found.node), { flag: 'wx', mode: found.node.executable ? 0o700 : 0o600 })
    this.#copies.set(key, file)
    return file
  }

  #tempDir(): string {
    if (this.#temp) return this.#temp
    const dir = this.original.mkdtempSync(path.join(os.tmpdir(), 'acde-asar-'))
    this.original.chmodSync(dir, 0o700)
    this.#temp = dir
    process.once('exit', () => this.original.rmSync(dir, { recursive: true, force: true }))
    return dir
  }

  readSync(at: AsarPath, options: unknown): Buffer | string {
    const found = this.#file(at)
    const data = found.node.unpacked ? this.original.readFileSync(this.#unpackedPath(found)) : at.archive.readSync(found.node)
    const encoding = encodingOf(options)
    return encoding && encoding !== 'buffer' ? data.toString(encoding) : data
  }

  async read(at: AsarPath, options: unknown): Promise<Buffer | string> {
    const found = this.#file(at)
    const data = found.node.unpacked ? await this.original.promises.readFile(this.#unpackedPath(found)) : await at.archive.read(found.node)
    const encoding = encodingOf(options)
    return encoding && encoding !== 'buffer' ? data.toString(encoding) : data
  }

  #realpath(at: AsarPath, options: unknown): string | Buffer {
    const found = this.#needed(at, true)
    const real = path.join(this.original.realpathSync(at.asarPath), ...found.parts)
    return encodingOf(options) === 'buffer' ? Buffer.from(real) : real
  }

  #access(at: AsarPath, mode: unknown): void {
    const found = this.#needed(at, true)
    const { constants } = this.original
    if (typeof mode === 'number' && mode & constants.W_OK) throw asarError('EACCES', `EACCES: permission denied, access '${path.join(at.asarPath, ...at.inside)}'`)
    if (typeof mode === 'number' && mode & constants.X_OK && !(found.node.kind === 'dir' || (found.node.kind === 'file' && found.node.executable)))
      throw asarError('EACCES', `EACCES: permission denied, access '${path.join(at.asarPath, ...at.inside)}'`)
  }

  #openable(at: AsarPath, flags: unknown): string {
    if (flagsWrite(flags, this.original.constants)) throw asarError('EACCES', `EACCES: permission denied, open '${path.join(at.asarPath, ...at.inside)}' (asar archives are read-only)`)
    return this.realFile(at)
  }

  install(fs: Fs): void {
    const target = fs as unknown as Record<string, Any>
    const promises = fs.promises as unknown as Record<string, Any>
    const asar = this
    const sync = (name: string, run: (at: AsarPath, args: unknown[]) => unknown) => {
      const old = target[name]!
      target[name] = function (this: unknown, ...args: unknown[]) {
        const at = asar.split(args[0])
        return at ? run(at, args) : old.apply(this, args)
      }
    }
    const later = (name: string, run: (at: AsarPath, args: unknown[]) => unknown) => {
      const old = target[name]!
      target[name] = function (this: unknown, ...args: unknown[]) {
        const callback = args[args.length - 1]
        let at: AsarPath | null
        try {
          at = typeof callback === 'function' ? asar.split(args[0]) : null
        } catch (error) {
          process.nextTick(() => (callback as Callback)(error))
          return
        }
        if (!at) return old.apply(this, args)
        Promise.resolve()
          .then(() => run(at, args.slice(0, -1)))
          .then((value) => (callback as Callback)(null, value), (error) => (callback as Callback)(error))
      }
    }
    const promised = (name: string, run: (at: AsarPath, args: unknown[]) => unknown) => {
      const old = promises[name]!
      promises[name] = async function (this: unknown, ...args: unknown[]) {
        const at = asar.split(args[0])
        return at ? run(at, args) : old.apply(this, args)
      }
    }
    const each = (name: string, run: (at: AsarPath, args: unknown[]) => unknown) => {
      sync(`${name}Sync`, run)
      later(name, run)
      promised(name, run)
    }
    const statOf = (follow: boolean) => (at: AsarPath, args: unknown[]) => {
      const options = (args[1] ?? {}) as { bigint?: boolean; throwIfNoEntry?: boolean }
      const found = this.#locate(at, follow)
      if (!found) {
        if (options.throwIfNoEntry === false) return undefined
        this.#needed(at, follow)
      }
      return this.stats(found!, options.bigint === true)
    }
    each('stat', statOf(true))
    each('lstat', statOf(false))
    each('access', (at, args) => this.#access(at, args[1]))
    each('readdir', (at, args) => this.#list(at, args[1]))
    each('copyFile', (at, args) => this.original.copyFileSync(this.realFile(at), args[1] as string, args[2] as number | undefined))
    sync('readFileSync', (at, args) => this.readSync(at, args[1]))
    later('readFile', (at, args) => this.read(at, args[1]))
    promised('readFile', (at, args) => this.read(at, args[1]))
    sync('openSync', (at, args) => this.original.openSync(this.#openable(at, args[1]), 'r'))
    later('open', (at, args) => this.original.openSync(this.#openable(at, args[1]), 'r'))
    promised('open', (at, args) => this.original.promises.open(this.#openable(at, args[1]), 'r'))
    const existsSync = target['existsSync']!
    target['existsSync'] = function (this: unknown, ...args: unknown[]) {
      try {
        const at = asar.split(args[0])
        return at ? asar.#locate(at, true) !== null : existsSync.apply(this, args)
      } catch {
        return false
      }
    }
    const exists = target['exists']!
    target['exists'] = function (this: unknown, ...args: unknown[]) {
      let at: AsarPath | null = null
      try {
        at = asar.split(args[0])
      } catch {
        if (typeof args[1] === 'function') process.nextTick(() => (args[1] as (found: boolean) => void)(false))
        return
      }
      if (!at) return exists.apply(this, args)
      const found = (target['existsSync'] as (given: unknown) => boolean)(args[0])
      if (typeof args[1] === 'function') process.nextTick(() => (args[1] as (found: boolean) => void)(found))
    }
    const native = (name: 'realpathSync' | 'realpath', wrapped: Any, old: Any & { native?: Any }) => {
      const oldNative = old.native
      ;(wrapped as Any & { native?: Any }).native = oldNative
        ? function (this: unknown, ...args: unknown[]) {
            return (asar.split(args[0]) ? wrapped : oldNative).apply(this, args)
          }
        : wrapped
      target[name] = wrapped
    }
    const realpathSync = target['realpathSync']!
    sync('realpathSync', (at, args) => this.#realpath(at, args[1]))
    native('realpathSync', target['realpathSync']!, realpathSync)
    const realpath = target['realpath']!
    later('realpath', (at, args) => this.#realpath(at, args[1]))
    native('realpath', target['realpath']!, realpath)
    promised('realpath', (at, args) => this.#realpath(at, args[1]))
  }
}
