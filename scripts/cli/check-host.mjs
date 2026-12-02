const sys = globalThis.acde_sys
const host = globalThis.acde_host
const windows = sys.platform === 'win32'
const sep = windows ? '\\' : '/'
const slash = path => windows ? path.replaceAll('\\', '/') : path
const native = path => windows ? path.replaceAll('/', '\\') : path
const rootOf = path => (windows && /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/?)/.exec(path)?.[0]) || (path.startsWith('/') ? '/' : '')

function normalize(path) {
  path = slash(path)
  const root = rootOf(path)
  const parts = []
  for (const part of path.slice(root.length).split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (parts.length && parts.at(-1) !== '..') parts.pop()
    else if (!root) parts.push(part)
  }
  return native(root + parts.join('/') || '.')
}

const isAbsolute = path => !!rootOf(slash(path))
function join(...parts) {
  const path = normalize(parts.filter(Boolean).join('/'))
  return installedPath(path) ?? path
}
const resolve = (...paths) => paths.reduce((at, path) => isAbsolute(path) ? normalize(path) : join(at, path), sys.cwd())
function dirname(path) {
  const normal = slash(normalize(path))
  return native(normal.slice(0, Math.max(rootOf(normal).length, normal.lastIndexOf('/'))) || '.')
}
const basename = path => slash(path).split('/').filter(Boolean).at(-1) ?? ''
function relative(from, to) {
  const a = resolve(from).split(sep)
  const b = resolve(to).split(sep)
  let i = 0
  const eq = (x, y) => windows ? x.toLowerCase() === y.toLowerCase() : x === y
  while (i < a.length && i < b.length && eq(a[i], b[i])) i++
  if (windows && i === 0) return resolve(to)
  return [...a.slice(i).filter(Boolean).map(() => '..'), ...b.slice(i)].join(sep)
}

const graphs = new Map()
function installedPath(path) {
  const normal = slash(path)
  const match = /^(.*)\/node_modules\/((?:@[^/]+\/)?[^/]+)(\/.*)?$/.exec(normal)
  if (!match) return path
  const [, parent, name, tail = ''] = match
  const nested = /^(.*\/\.acde-pm\/graphs\/[0-9a-f]{64})\/(p[0-9]+)$/.exec(parent)
  let base
  if (nested) base = nested[1]
  else {
    const current = parent + '/.acde-pm/current'
    if (!sys.exists(current)) return path
    const key = sys.readText(current).trim()
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('invalid .acde-pm/current')
    base = parent + '/.acde-pm/graphs/' + key
  }
  if (!graphs.has(base)) graphs.set(base, JSON.parse(sys.readText(base + '/graph.json')))
  const graph = graphs.get(base)
  const edges = nested ? graph.packages[nested[2]]?.dependencies : graph.dependencies
  const id = edges?.[name]
  if (id === undefined) return null
  if (!/^p[0-9]+$/.test(id) || graph.packages[id]?.name !== name) throw new Error(`invalid .acde-pm dependency: ${name}`)
  return native(base + '/' + id + (tail || ''))
}

export class Buffer extends Uint8Array {
  static alloc(n) { return new Buffer(n) }
  static from(value) { return new Buffer(typeof value === 'string' ? host.encodeUtf8(value) : value) }
  equals(bytes) { return this.length === bytes.length && this.every((v, i) => v === bytes[i]) }
  includes(value) {
    if (typeof value === 'number') return super.includes(value)
    return this.some((_, i) => this.subarray(i, i + value.length).equals(value))
  }
  toString(enc = 'utf8', start = 0, end = this.length) {
    const bytes = this.subarray(start, end)
    if (enc === 'latin1' || enc === 'ascii') return Array.from(bytes, b => String.fromCharCode(b)).join('')
    return host.decode(bytes, 'utf-8', false, true)
  }
}
for (const n of [16, 32, 64]) {
  for (const endian of ['LE', 'BE']) {
    const big = n === 64
    Buffer.prototype[`read${big ? 'Big' : ''}UInt${n}${endian}`] = function (offset = 0) {
      const view = new DataView(this.buffer, this.byteOffset, this.byteLength)
      return view[big ? 'getBigUint64' : 'getUint' + n](offset, endian === 'LE')
    }
  }
}
Buffer.prototype.readUInt8 = function (offset = 0) { return this[offset] }

const realpathSync = path => {
  const mapped = installedPath(path)
  if (!mapped || !sys.exists(mapped)) throw new Error(`ENOENT: no such file or directory, realpath '${path}'`)
  const real = sys.realpath(mapped)
  return windows ? real.replace(/^\\\\\?\\UNC\\/, '\\\\').replace(/^\\\\\?\\/, '') : real
}
function stat(path, follow = true) {
  const mapped = installedPath(path)
  const meta = mapped && sys.stat(mapped)
  const visible = !!meta && (follow || !meta.isSymbolicLink)
  return { size: meta?.size, isFile: () => visible && meta.isFile, isDirectory: () => visible && meta.isDirectory,
    isSymbolicLink: () => !!meta?.isSymbolicLink }
}
const fs = {
  existsSync(path) {
    const mapped = installedPath(path)
    return !!mapped && sys.exists(mapped)
  },
  readFileSync: (path, encoding) => encoding ? sys.readText(installedPath(path)) : Buffer.from(sys.readFile(installedPath(path))),
  readdirSync(path, opts) {
    const names = sys.readDir(installedPath(path))
    return opts?.withFileTypes ? names.map(name => ({ name, ...stat(join(path, name), false) })) : names
  },
  statSync: stat,
  lstatSync: path => stat(path, false),
  realpathSync,
  openSync: path => fs.readFileSync(path),
  fstatSync: bytes => ({ size: bytes.length }),
  readSync(bytes, dest, offset, length, position) {
    const chunk = bytes.subarray(position, position + length)
    dest.set(chunk, offset)
    return chunk.length
  },
  closeSync() {},
}
const env = sys.env()
export const process = { env, platform: sys.platform, versions: {}, cwd: () => sys.cwd(), stdout: { write: s => sys.stdout(s) }, stderr: { write: s => sys.stderr(s) } }
export const CHECK_DIR = join(cliRoot || env.ACDEV_CLI_ROOT || sys.cwd(), 'src')
export const TextEncoder = globalThis.TextEncoder ?? class { encode(s) { return new Uint8Array(host.encodeUtf8(s)) } }
if (!globalThis.TextEncoder) globalThis.TextEncoder = TextEncoder
const pathApi = { sep, dirname, basename, join, resolve, relative, isAbsolute,
  extname: path => /[^/]([.][^./]*)$/.exec(slash(path))?.[1] || '' }
export function require(name) {
  switch (name) {
    case 'node:path': return pathApi
    case 'node:fs': return fs
    case 'node:os': return { homedir: () => sys.homedir() }
    case 'acdev/launcher': return {
      installed: root => basename(dirname(root)) === 'lib' && sys.exists(join(root, '../acde-api/package.json')),
      installDir: () => env.ACDEV_INSTALL || join(sys.homedir(), '.acdev'),
    }
    case 'string-width': return text => [...text].length
    case 'node:url': case 'node:crypto': case 'node:util': case 'node:child_process': return {}
    default: throw new Error(`unexpected check dependency: ${name}`)
  }
}
