import { AsarFs, originalCopy } from './fs.ts'
import { originalFs } from '../original-fs.ts'
import { GLOBAL } from '../protocol.ts'

type Fs = typeof import('node:fs')

interface HookContext {
  readonly parentURL?: string
  readonly conditions?: readonly string[]
  readonly format?: string
}

type Next = (specifier: string, context: HookContext) => unknown

interface Hooks {
  registerHooks?: (hooks: {
    resolve(specifier: string, context: HookContext, next: Next): unknown
    load(url: string, context: HookContext, next: Next): unknown
  }) => void
  isBuiltin(name: string): boolean
}

const path = process.getBuiltinModule('node:path')
const { fileURLToPath, pathToFileURL } = process.getBuiltinModule('node:url')
const moduleApi = process.getBuiltinModule('node:module') as unknown as Hooks

const EXTENSIONS = ['.js', '.json', '.node', '.cjs', '.mjs']
const ELECTRON = /^electron(\/(main|common|renderer))?$/
const ELECTRON_URL = 'node:electron'
const NAMED = /^[A-Za-z_$][\w$]*$/

function notFound(specifier: string, from: string | null): Error {
  return Object.assign(new Error(`Cannot find module '${specifier}'${from ? `\nRequire stack:\n- ${from}` : ''}`), { code: 'MODULE_NOT_FOUND' })
}

function notExported(subpath: string, dir: string): Error {
  return Object.assign(new Error(`Package subpath '${subpath}' is not defined by "exports" in ${path.join(dir, 'package.json')}`), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
}

export class AsarResolver {
  readonly #fs: Fs
  readonly #asar: AsarFs

  constructor(fs: Fs, asar: AsarFs) {
    this.#fs = fs
    this.#asar = asar
  }

  inArchive(file: string): boolean {
    return this.#asar.split(file) !== null
  }

  #kind(file: string): 'file' | 'dir' | null {
    const stat = this.#fs.statSync(file, { throwIfNoEntry: false })
    return stat ? (stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : null) : null
  }

  #json(file: string): Record<string, unknown> | null {
    if (this.#kind(file) !== 'file') return null
    const value = JSON.parse(this.#fs.readFileSync(file, 'utf8') as string) as unknown
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  }

  #asFile(file: string): string | null {
    if (this.#kind(file) === 'file') return file
    for (const extension of EXTENSIONS) if (this.#kind(file + extension) === 'file') return file + extension
    return null
  }

  #asDirectory(dir: string): string | null {
    if (this.#kind(dir) !== 'dir') return null
    const main = this.#json(path.join(dir, 'package.json'))?.['main']
    if (typeof main === 'string' && main) {
      const at = path.resolve(dir, main)
      const found = this.#asFile(at) ?? this.#index(at)
      if (found) return found
    }
    return this.#index(dir)
  }

  #index(dir: string): string | null {
    for (const name of ['index.js', 'index.json', 'index.node']) if (this.#kind(path.join(dir, name)) === 'file') return path.join(dir, name)
    return null
  }

  #path(file: string): string | null {
    return this.#asFile(file) ?? this.#asDirectory(file)
  }

  #target(dir: string, target: unknown, match: string, conditions: readonly string[], internal: boolean): string | null | undefined {
    if (typeof target === 'string') {
      if (!target.startsWith('./')) {
        if (!internal || target.startsWith('../') || target.startsWith('/')) return undefined
        return this.#bare(target.replaceAll('*', match), path.join(dir, 'package.json'), conditions)
      }
      const parts = target.replaceAll('*', match).slice(2).split(/[/\\]/)
      if (parts.some((part) => part === '..' || part === '.' || part === 'node_modules')) return undefined
      return path.join(dir, ...parts)
    }
    if (Array.isArray(target)) {
      for (const each of target) {
        const found = this.#target(dir, each, match, conditions, internal)
        if (found) return found
      }
      return target.length === 0 ? null : undefined
    }
    if (target && typeof target === 'object') {
      for (const [key, value] of Object.entries(target)) {
        if (key !== 'default' && !conditions.includes(key)) continue
        const found = this.#target(dir, value, match, conditions, internal)
        if (found !== undefined) return found
      }
      return undefined
    }
    return target === null ? null : undefined
  }

  #mapped(dir: string, map: unknown, subpath: string, conditions: readonly string[], internal: boolean): string | null | undefined {
    if (!map || typeof map !== 'object' || Array.isArray(map)) return undefined
    const entries = map as Record<string, unknown>
    if (Object.hasOwn(entries, subpath) && !subpath.includes('*')) return this.#target(dir, entries[subpath], '', conditions, internal)
    let best: { key: string; match: string } | null = null
    for (const key of Object.keys(entries)) {
      const star = key.indexOf('*')
      if (star < 0 || star !== key.lastIndexOf('*')) continue
      const before = key.slice(0, star)
      const after = key.slice(star + 1)
      if (!subpath.startsWith(before) || subpath.length < key.length || !subpath.endsWith(after)) continue
      if (!best || before.length > best.key.indexOf('*') || (before.length === best.key.indexOf('*') && key.length > best.key.length))
        best = { key, match: subpath.slice(before.length, subpath.length - after.length) }
    }
    return best ? this.#target(dir, entries[best.key], best.match, conditions, internal) : undefined
  }

  #exported(dir: string, exports: unknown, subpath: string, conditions: readonly string[]): string {
    const sugar = typeof exports === 'string' || Array.isArray(exports) ||
      (typeof exports === 'object' && exports !== null && !Object.keys(exports).some((key) => key.startsWith('.')))
    const map = sugar ? { '.': exports } : exports
    const found = this.#mapped(dir, map, subpath, conditions, false)
    if (!found) throw notExported(subpath, dir)
    return found
  }

  #bare(specifier: string, from: string, conditions: readonly string[]): string | null {
    const segments = specifier.split('/')
    const name = specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]!
    const rest = specifier.slice(name.length)
    for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
      if (path.basename(dir) !== 'node_modules') {
        const pkg = path.join(dir, 'node_modules', ...name.split('/'))
        if (this.#kind(pkg) === 'dir') {
          const manifest = this.#json(path.join(pkg, 'package.json'))
          if (manifest && manifest['exports'] !== undefined && manifest['exports'] !== null) {
            const file = this.#exported(pkg, manifest['exports'], `.${rest}`, conditions)
            return this.#kind(file) === 'file' ? file : null
          }
          const found = this.#path(path.join(pkg, ...rest.split('/').filter(Boolean)))
          if (found) return found
        }
      }
      if (path.dirname(dir) === dir) return null
    }
  }

  #imports(specifier: string, from: string, conditions: readonly string[]): string | null {
    for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
      const manifest = this.#json(path.join(dir, 'package.json'))
      if (manifest) {
        const found = this.#mapped(dir, manifest['imports'], specifier, conditions, true)
        return found ?? null
      }
      if (path.dirname(dir) === dir) return null
    }
  }

  resolve(specifier: string, parent: string | null, conditions: readonly string[]): string | null {
    let target: string | null = null
    if (specifier.startsWith('file:')) target = fileURLToPath(specifier)
    else if (path.isAbsolute(specifier)) target = specifier
    else if (specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../'))
      target = path.resolve(parent ? path.dirname(parent) : process.cwd(), specifier)
    if (target !== null) return this.#path(target)
    if (!parent) return null
    if (specifier.startsWith('#')) return this.#imports(specifier, parent, conditions)
    return this.#bare(specifier, parent, conditions)
  }

  format(file: string): string {
    const extension = path.extname(file)
    if (extension === '.json') return 'json'
    if (extension === '.mjs') return 'module'
    if (extension === '.cjs') return 'commonjs'
    if (extension === '.node') return 'addon'
    if (extension !== '.js') return 'commonjs'
    for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
      const manifest = this.#json(path.join(dir, 'package.json'))
      if (manifest) return manifest['type'] === 'module' ? 'module' : 'commonjs'
      if (path.dirname(dir) === dir) return 'commonjs'
    }
  }
}

function electronSource(context: HookContext): object {
  const read = `globalThis[Symbol.for(${JSON.stringify(GLOBAL)})]`
  if (context.conditions?.includes('require')) return { format: 'commonjs', source: `module.exports = ${read}`, shortCircuit: true }
  const names = Object.keys(((globalThis as Record<symbol, unknown>)[Symbol.for(GLOBAL)] ?? {}) as object).filter((name) => NAMED.test(name) && name !== 'default')
  return { format: 'module', source: `const electron = ${read}\nexport default electron\nexport const { ${names.join(', ')} } = electron\n`, shortCircuit: true }
}

export interface AsarSupport {
  readonly asar: AsarFs
  readonly modules: boolean
}

export function asarSupport(fs: Fs = process.getBuiltinModule('node:fs')): AsarSupport {
  const original = originalCopy(fs)
  const asar = new AsarFs(original)
  asar.install(fs)
  const dlopen = process.dlopen
  process.dlopen = function (this: unknown, module: { exports: unknown }, filename: string, flags?: number) {
    const at = asar.split(filename)
    return dlopen.call(this, module, at ? asar.realFile(at) : filename, flags)
  } as typeof process.dlopen
  if (!moduleApi.registerHooks) {
    originalFs(original)
    return { asar, modules: false }
  }
  const resolver = new AsarResolver(fs, asar)
  const fileOf = (url: string | undefined) => (url?.startsWith('file:') ? fileURLToPath(url) : null)
  moduleApi.registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('node:') || moduleApi.isBuiltin(specifier)) return next(specifier, context)
      const parent = fileOf(context.parentURL)
      const relative = /^(file:|\.\.?(\/|$)|\/)/.test(specifier) || path.isAbsolute(specifier)
      const target = relative ? (specifier.startsWith('file:') ? fileURLToPath(specifier) : path.resolve(parent ? path.dirname(parent) : process.cwd(), specifier)) : null
      if (!(target !== null ? resolver.inArchive(target) : parent !== null && resolver.inArchive(parent))) return next(specifier, context)
      if (ELECTRON.test(specifier)) return { url: ELECTRON_URL, shortCircuit: true }
      const found = resolver.resolve(specifier, parent, context.conditions ?? ['node', 'require'])
      if (!found) throw notFound(specifier, parent)
      return { url: pathToFileURL(found).href, format: resolver.format(found), shortCircuit: true }
    },
    load(url, context, next) {
      if (url === ELECTRON_URL) return electronSource(context)
      const file = fileOf(url)
      if (!file || !resolver.inArchive(file)) return next(url, context)
      const format = context.format ?? resolver.format(file)
      if (format === 'addon') return next(url, context)
      return { format, source: fs.readFileSync(file, 'utf8'), shortCircuit: true }
    },
  })
  originalFs(original)
  return { asar, modules: true }
}
