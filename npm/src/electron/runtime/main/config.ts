export interface ShimConfig {
  readonly appId: string
  readonly appPath: string
  readonly resourcesPath: string
  readonly main: string
  readonly module: boolean
  readonly name: string
  readonly productName: string
  readonly version: string
  readonly electron: string
  readonly chrome: string
  readonly utility?: string
  /** The bootstrap file of children started as Node.js (fork, ELECTRON_RUN_AS_NODE): see run-as-node.ts */
  readonly node?: string
  /** The runtime's own backend preload beside server.js (acde-listen.js: a listen() on a port becomes the socket the runtime
   * routes the app's loopback requests to); children that serve the pages (Logseq's graph worker) need it too. */
  readonly listen?: string
}

const path = process.getBuiltinModule('node:path')
const fs = process.getBuiltinModule('node:fs')
const { fileURLToPath, pathToFileURL } = process.getBuiltinModule('node:url')

export const ORIGIN = 'http://acde.local'

export class Places {
  readonly #root: string

  constructor(root: string) {
    this.#root = path.resolve(root)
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

  /** A file of the app's package at `pathname` (`/…`, percent-encoded) under `root`: null outside it (`..`, a link that leads out),
   * for a dot segment (`.env`, `.git`; the runtime serves none either) and for anything not a file. */
  static async packageFile(root: string, pathname: string): Promise<Uint8Array | null> {
    let inside: string
    try {
      inside = decodeURIComponent(pathname)
    } catch {
      return null
    }
    const segments = inside.split('/').filter((s) => s !== '')
    if (!segments.length || segments.some((s) => s.startsWith('.') || s.includes('\\') || s.includes('\0'))) return null
    const file = path.resolve(root, ...segments)
    const within = (base: string, target: string) => {
      const relative = path.relative(base, target)
      return !!relative && !relative.startsWith('..') && !path.isAbsolute(relative)
    }
    if (!within(path.resolve(root), file)) return null
    try {
      const [realRoot, real] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(file)])
      if (!within(realRoot, real) || !(await fs.promises.stat(real)).isFile()) return null
      return new Uint8Array(await fs.promises.readFile(real))
    } catch {
      return null
    }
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

  /** The URL the app knows for a page of its window: a `file:` URL of its files, or the URL of its own scheme the page came from. */
  fileUrl(page: string): string {
    let url: URL
    try {
      url = new URL(page)
    } catch {
      return page
    }
    if (url.origin !== ORIGIN) return page
    const file = pathToFileURL(path.join(this.#root, decodeURIComponent(url.pathname)))
    file.search = url.search
    file.hash = url.hash
    return file.href
  }
}
