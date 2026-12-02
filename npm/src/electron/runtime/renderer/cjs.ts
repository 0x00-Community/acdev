import { APP_ORIGIN as ORIGIN } from '../protocol.ts'

export interface CjsModule {
  exports: unknown
  readonly id: string
  readonly filename: string
  loaded: boolean
  readonly children: CjsModule[]
  readonly paths: string[]
  readonly require: (specifier: string) => unknown
  readonly parent: CjsModule | null
}

type Builtins = Record<string, () => unknown>


export class CjsLoader {
  readonly #builtins: Builtins
  readonly #globals: Record<string, unknown>
  readonly #cache = new Map<string, CjsModule>()
  readonly #sources = new Map<string, string | null>()
  readonly #root: string

  readonly #where: (url: string) => string

  constructor(builtins: Builtins, globals: Record<string, unknown>, root: string, where: (url: string) => string = (url) => url) {
    this.#where = where
    this.#builtins = builtins
    this.#globals = globals
    this.#root = root.replace(/\/+$/, '')
  }

  filenameOf(url: string): string {
    const path = decodeURIComponent(new URL(url).pathname)
    return `${this.#root}${path}`
  }

  requireFrom(base: string, parent: CjsModule | null = null): (specifier: string) => unknown {
    const require = (specifier: string) => this.load(String(specifier), base, parent)
    return Object.assign(require, {
      resolve: (specifier: string) => {
        const name = specifier.replace(/^node:/, '')
        if (name in this.#builtins) return name
        const found = this.#resolve(specifier, base)
        if (!found) throw this.#notFound(specifier, base)
        return this.filenameOf(found)
      },
      cache: this.#cache,
      main: undefined,
    })
  }

  load(specifier: string, base: string, parent: CjsModule | null): unknown {
    const name = specifier.replace(/^node:/, '')
    const builtin = this.#builtins[name]
    if (builtin) return builtin()
    const url = this.#resolve(specifier, base)
    if (!url) throw this.#notFound(specifier, base)
    return this.run(url, parent).exports
  }

  run(url: string, parent: CjsModule | null = null, source?: string): CjsModule {
    const cached = this.#cache.get(url)
    if (cached) return cached
    const text = source ?? this.#read(url)
    if (text === null) throw new Error(`Cannot find module '${url}'`)
    const filename = this.filenameOf(url)
    const module: CjsModule = {
      exports: {},
      id: filename,
      filename,
      loaded: false,
      children: [],
      paths: [],
      parent,
      require: this.requireFrom(url, null),
    }
    Object.defineProperty(module, 'require', { value: this.requireFrom(url, module) })
    this.#cache.set(url, module)
    parent?.children.push(module)
    if (url.endsWith('.json')) {
      module.exports = JSON.parse(text)
      module.loaded = true
      return module
    }
    const names = Object.keys(this.#globals)
    const wrapper = `(function (exports, require, module, __filename, __dirname${names.map((n) => `, ${n}`).join('')}) {${text}\n})\n//# sourceURL=${url}`
    const run = (0, eval)(wrapper) as (...args: unknown[]) => void
    const dirname = filename.replace(/\/[^/]*$/, '') || '/'
    try {
      run.call(module.exports, module.exports, module.require, module, filename, dirname, ...names.map((n) => this.#globals[n]))
    } catch (error) {
      this.#cache.delete(url)
      throw error
    }
    module.loaded = true
    return module
  }

  #notFound(specifier: string, base: string): Error {
    const error = new Error(`Cannot find module '${specifier}' (from ${this.filenameOf(base)})`) as Error & { code: string }
    error.code = 'MODULE_NOT_FOUND'
    return error
  }

  #read(url: string): string | null {
    if (this.#sources.has(url)) return this.#sources.get(url)!
    let text: string | null = null
    try {
      const request = new XMLHttpRequest()
      request.open('GET', this.#where(url), false)
      request.send()
      text = request.status >= 200 && request.status < 300 ? request.responseText : null
    } catch {
      text = null
    }
    this.#sources.set(url, text)
    return text
  }

  #resolve(specifier: string, base: string): string | null {
    if (specifier.startsWith('file://')) return this.#file(new URL(`${ORIGIN}${decodeURIComponent(new URL(specifier).pathname).slice(this.#root.length)}`).href)
    if (specifier.startsWith('/')) {
      const inside = specifier.startsWith(this.#root) ? specifier.slice(this.#root.length) : specifier
      return this.#file(new URL(inside, `${ORIGIN}/`).href)
    }
    if (specifier.startsWith('./') || specifier.startsWith('../') || specifier === '.' || specifier === '..') {
      return this.#file(new URL(specifier, base).href)
    }
    let dir = new URL('./', base)
    for (;;) {
      const found = this.#file(new URL(`node_modules/${specifier}`, dir).href)
      if (found) return found
      if (dir.pathname === '/') return null
      dir = new URL('../', dir)
    }
  }

  #file(url: string): string | null {
    const clean = url.replace(/[?#].*$/, '').replace(/\/+$/, '')
    for (const candidate of [clean, `${clean}.js`, `${clean}.cjs`, `${clean}.json`]) {
      if (this.#read(candidate) !== null) return candidate
    }
    const manifest = this.#read(`${clean}/package.json`)
    if (manifest !== null) {
      let main: unknown
      try {
        const pkg = JSON.parse(manifest) as Record<string, unknown>
        main = this.#exportsMain(pkg['exports']) ?? pkg['main']
      } catch {
        main = undefined
      }
      if (typeof main === 'string' && main) {
        const found = this.#file(new URL(main, `${clean}/`).href)
        if (found) return found
      }
    }
    for (const index of ['index.js', 'index.cjs', 'index.json']) if (this.#read(`${clean}/${index}`) !== null) return `${clean}/${index}`
    return null
  }

  #exportsMain(exports: unknown): string | null {
    if (typeof exports === 'string') return exports
    if (!exports || typeof exports !== 'object') return null
    const record = exports as Record<string, unknown>
    const dot = '.' in record ? record['.'] : record
    if (typeof dot === 'string') return dot
    if (!dot || typeof dot !== 'object') return null
    for (const condition of ['require', 'node', 'default']) {
      const value = (dot as Record<string, unknown>)[condition]
      if (typeof value === 'string') return value
      if (value && typeof value === 'object') {
        const nested = this.#exportsMain(value)
        if (nested) return nested
      }
    }
    return null
  }
}
