export interface ShimConfig {
  readonly appId: string
  readonly appPath: string
  readonly main: string
  readonly module: boolean
  readonly name: string
  readonly productName: string
  readonly version: string
  readonly electron: string
  readonly chrome: string
  readonly utility?: string
}

const path = process.getBuiltinModule('node:path')
const { fileURLToPath, pathToFileURL } = process.getBuiltinModule('node:url')

export const ORIGIN = 'http://acde.local'

export class Places {
  readonly #root: string
  readonly #handles: (scheme: string) => boolean

  /** `handles` says whether the app serves a scheme with protocol.handle; only those name a page by that scheme's URL */
  constructor(root: string, handles: (scheme: string) => boolean = () => false) {
    this.#root = path.resolve(root)
    this.#handles = handles
  }

  get root(): string {
    return this.#root
  }

  urlOfFile(file: string, options: { query?: Record<string, string>; search?: string; hash?: string } = {}): string | null {
    const absolute = path.resolve(this.#root, file)
    const inside = path.relative(this.#root, absolute)
    if (inside.startsWith('..') || path.isAbsolute(inside)) return null
    const url = new URL(`${ORIGIN}/${inside.split(path.sep).map(encodeURIComponent).join('/')}`)
    if (options.query) for (const [key, value] of Object.entries(options.query)) url.searchParams.set(key, value)
    else if (options.search) url.search = options.search
    if (options.hash) url.hash = options.hash
    return url.href
  }

  pageUrl(given: string): string | null {
    let url: URL
    try {
      url = new URL(given)
    } catch {
      return this.urlOfFile(given)
    }
    if (url.protocol === 'file:') {
      const page = this.urlOfFile(fileURLToPath(url))
      if (!page) return null
      const mapped = new URL(page)
      mapped.search = url.search
      mapped.hash = url.hash
      return mapped.href
    }
    if (url.origin === ORIGIN) return url.href
    return null
  }

  static originOf(url: string): string {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'file:') return 'file://'
      return parsed.origin !== 'null' ? parsed.origin : `${parsed.protocol}//${parsed.host}`
    } catch {
      return ''
    }
  }

  fileUrl(page: string): string {
    let url: URL
    try {
      url = new URL(page)
    } catch {
      return page
    }
    if (url.origin !== ORIGIN) return page
    const served = /^\/__acde_electron\/protocol\/([a-z][a-z0-9+.-]*)\/([^/]*)(\/.*)?$/i.exec(url.pathname)
    if (served) return this.#handles(served[1]!) ? `${served[1]}://${served[2]}${served[3] ?? '/'}${url.search}${url.hash}` : page
    const file = pathToFileURL(path.join(this.#root, decodeURIComponent(url.pathname)))
    file.search = url.search
    file.hash = url.hash
    return file.href
  }
}
