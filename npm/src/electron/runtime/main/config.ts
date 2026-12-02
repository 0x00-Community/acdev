import { PROTOCOL_PREFIX } from '../protocol.ts'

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
}

const path = process.getBuiltinModule('node:path')
const { fileURLToPath, pathToFileURL } = process.getBuiltinModule('node:url')

export const ORIGIN = 'http://acde.local'
/** Where a page of a scheme the app handles (`protocol.handle`) is served: `<scheme>/~<host><path>` follows it (the `~` keeps an
 * empty host or a `.` host, as in `app://./index.html`, a path segment of its own). */
export const PROTOCOL_PATH = PROTOCOL_PREFIX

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

  /** The page that serves `given`, a URL of a scheme the app handles. */
  static protocolPage(given: URL): string {
    return `${ORIGIN}${PROTOCOL_PATH}${given.protocol.slice(0, -1)}/~${given.host}${given.pathname}${given.search}${given.hash}`
  }

  /** The URL of the app's scheme a page path under PROTOCOL_PATH stands for, and its scheme; null for other paths. */
  static protocolTarget(pathname: string, search = '', hash = ''): { readonly scheme: string; readonly url: string } | null {
    if (!pathname.startsWith(PROTOCOL_PATH)) return null
    const [scheme = '', host = '', ...rest] = pathname.slice(PROTOCOL_PATH.length).split('/')
    if (!scheme || !host.startsWith('~')) return null
    return { scheme, url: `${scheme}://${host.slice(1)}/${rest.join('/')}${search}${hash}` }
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
    const target = Places.protocolTarget(url.pathname, url.search, url.hash)
    if (target) return this.#handles(target.scheme) ? target.url : page
    const file = pathToFileURL(path.join(this.#root, decodeURIComponent(url.pathname)))
    file.search = url.search
    file.hash = url.hash
    return file.href
  }
}
