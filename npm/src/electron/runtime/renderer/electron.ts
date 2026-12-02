import { EventEmitter } from 'events'
import type { PagePorts } from './ports.ts'
import type { Transport } from './transport.ts'
import type { Welcome } from '../protocol.ts'
import type { ElectronBindings } from '../bindings.ts'

const told = new Set<string>()

export function unsupported(what: string, why = 'not supported on acde yet'): void {
  if (told.has(what)) return
  told.add(what)
  console.warn(`[electron] ${what}: ${why}`)
}

export class IpcRenderer extends EventEmitter {
  readonly #transport: Transport
  readonly #ports: PagePorts

  constructor(transport: Transport, ports: PagePorts) {
    super()
    this.#transport = transport
    this.#ports = ports
  }

  send(channel: string, ...args: unknown[]): void {
    this.#transport.send(String(channel), args)
  }

  invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    return this.#transport.invoke(String(channel), args)
  }

  sendSync(channel: string, ...args: unknown[]): unknown {
    return this.#transport.sendSync(String(channel), args)
  }

  postMessage(channel: string, message: unknown, transfer?: unknown[]): void {
    const ports = transfer === undefined || transfer === null ? [] : this.#ports.bridge([...transfer])
    this.#transport.send(String(channel), [message], ports)
  }

  sendTo(): void {
    unsupported('ipcRenderer.sendTo')
  }

  sendToHost(): void {
    unsupported('ipcRenderer.sendToHost')
  }

  deliver(channel: string, args: unknown[], ports: readonly string[]): void {
    this.emit(channel, { sender: this, senderId: 0, ports: this.#ports.adopt(ports) }, ...args)
  }
}

export interface WorldBridge {
  exposeInMainWorld(key: string, value: unknown): void
  executeInMainWorld(script: { func: (...args: never[]) => unknown; args?: unknown[] }): unknown
}

export function contextBridge(target: Record<string, unknown>, world: WorldBridge | null): object {
  const expose = (key: string, api: unknown) => {
    if (world) return world.exposeInMainWorld(key, api)
    if (Object.hasOwn(target, key)) throw new Error(`Cannot bind an API on top of an existing property on the window object`)
    Object.defineProperty(target, key, { value: api, enumerable: true, configurable: false, writable: false })
  }
  return {
    exposeInMainWorld: (key: string, api: unknown) => expose(String(key), api),
    exposeInIsolatedWorld: (_world: number, key: string, api: unknown) => expose(String(key), api),
    executeInMainWorld: ({ func, args = [] }: { func: (...args: unknown[]) => unknown; args?: unknown[] }) =>
      world ? world.executeInMainWorld({ func, args }) : func(...args),
  }
}

export function webFrame(zoom: { get(): number; set(factor: number): void }): object {
  const styles = new Map<string, HTMLStyleElement>()
  let next = 1
  const setZoom = (factor: number) => {
    if (typeof factor !== 'number' || !(factor > 0)) throw new Error('Argument "factor" must be a number greater than 0.0')
    zoom.set(factor)
  }
  return {
    routingId: 1,
    frameToken: 'main',
    top: null,
    parent: null,
    firstChild: null,
    nextSibling: null,
    opener: null,
    getZoomFactor: () => zoom.get(),
    setZoomFactor: (factor: number) => setZoom(factor),
    getZoomLevel: () => Math.log(zoom.get()) / Math.log(1.2),
    setZoomLevel: (level: number) => setZoom(1.2 ** level),
    setVisualZoomLevelLimits() {},
    setSpellCheckProvider() {},
    isWordMisspelled: () => false,
    getWordSuggestions: () => [],
    insertCSS(css: string) {
      const key = `css-${next++}`
      const style = document.createElement('style')
      style.textContent = css
      document.head.append(style)
      styles.set(key, style)
      return key
    },
    removeInsertedCSS(key: string) {
      styles.get(key)?.remove()
      styles.delete(key)
    },
    insertText(text: string) {
      document.execCommand('insertText', false, text)
    },
    executeJavaScript: async (code: string) => (0, eval)(code),
    executeJavaScriptInIsolatedWorld: async (_world: number, scripts: { code: string }[]) => {
      let last: unknown
      for (const script of scripts) last = await (0, eval)(script.code)
      return last
    },
    setIsolatedWorldInfo() {},
    getResourceUsage: () => ({}),
    clearCache() {},
    getFrameForSelector: () => null,
    findFrameByName: () => null,
    findFrameByRoutingId: () => null,
    findFrameByToken: () => null,
  }
}

export function webUtils(): object {
  return {
    getPathForFile(_file: File): string {
      unsupported('webUtils.getPathForFile', 'acde never hands file paths to pages; the answer is empty')
      return ''
    },
  }
}

export function processObject(
  welcome: Welcome, sandboxed: boolean, contextIsolated: boolean, argv: readonly string[], contextId: string, bindings: ElectronBindings,
): EventEmitter & Record<string, unknown> {
  const emitter = new EventEmitter() as EventEmitter & Record<string, unknown>
  const started = performance.now()
  bindings.install(emitter)
  return Object.assign(emitter, {
    type: 'renderer',
    platform: welcome.platform,
    arch: welcome.arch,
    versions: { ...welcome.versions },
    version: `v${welcome.versions['node'] ?? '22.0.0'}`,
    env: {},
    argv: ['', '', ...argv],
    execArgv: [],
    pid: 1,
    ppid: 0,
    title: 'renderer',
    release: { name: 'node' },
    sandboxed,
    contextIsolated,
    contextId,
    resourcesPath: welcome.resourcesPath,
    execPath: '',
    browser: false,
    noDeprecation: false,
    throwDeprecation: false,
    traceDeprecation: false,
    cwd: () => welcome.appPath,
    chdir: () => unsupported('process.chdir'),
    umask: () => 0o22,
    exit: () => unsupported('process.exit in a window'),
    abort: () => unsupported('process.abort in a window'),
    kill: () => false,
    nextTick: (callback: (...args: unknown[]) => void, ...args: unknown[]) => queueMicrotask(() => callback(...args)),
    hrtime: Object.assign(
      (previous?: [number, number]) => {
        const now = performance.now() * 1e6
        const seconds = Math.floor(now / 1e9)
        const nanos = Math.floor(now % 1e9)
        if (!previous) return [seconds, nanos]
        let ds = seconds - previous[0]
        let dn = nanos - previous[1]
        if (dn < 0) {
          ds--
          dn += 1e9
        }
        return [ds, dn]
      },
      { bigint: () => BigInt(Math.floor(performance.now() * 1e6)) },
    ),
    uptime: () => (performance.now() - started) / 1000,
    memoryUsage: () => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 }),
    cpuUsage: () => ({ user: 0, system: 0 }),
    getCreationTime: () => Date.now(),
    getHeapStatistics: () => ({}),
    getBlinkMemoryInfo: () => ({ allocated: 0, total: 0 }),
    getProcessMemoryInfo: async () => ({ private: 0, shared: 0, residentSet: 0 }),
    getSystemMemoryInfo: () => ({ total: 0, free: 0 }),
    getSystemVersion: () => '',
    getCPUUsage: () => ({ percentCPUUsage: 0, idleWakeupsPerSecond: 0 }),
    emitWarning: (warning: unknown) => console.warn(warning),
    binding: () => {
      throw new Error('process.binding is not supported')
    },
    stdout: { write: (text: string) => console.log(String(text).replace(/\n$/, '')), isTTY: false },
    stderr: { write: (text: string) => console.error(String(text).replace(/\n$/, '')), isTTY: false },
  })
}

export function pathModule(): object {
  const normalizeParts = (parts: string[], absolute: boolean) => {
    const out: string[] = []
    for (const part of parts) {
      if (!part || part === '.') continue
      if (part === '..') {
        if (out.length > 0 && out[out.length - 1] !== '..') out.pop()
        else if (!absolute) out.push('..')
      } else out.push(part)
    }
    return out
  }
  const normalize = (path: string) => {
    const absolute = path.startsWith('/')
    const trailing = path.endsWith('/')
    const joined = normalizeParts(path.split('/'), absolute).join('/')
    return (absolute ? '/' : '') + (joined || (absolute ? '' : '.')) + (trailing && joined ? '/' : '')
  }
  const join = (...parts: string[]) => normalize(parts.filter(Boolean).join('/') || '.')
  const resolve = (...parts: string[]) => {
    let path = ''
    for (let i = parts.length - 1; i >= 0 && !path.startsWith('/'); i--) path = parts[i] ? `${parts[i]}/${path}` : path
    return normalize(path.startsWith('/') ? path : `/${path}`).replace(/\/$/, '') || '/'
  }
  const dirname = (path: string) => {
    const clean = path.replace(/\/+$/, '')
    const at = clean.lastIndexOf('/')
    return at < 0 ? '.' : at === 0 ? '/' : clean.slice(0, at)
  }
  const basename = (path: string, ext?: string) => {
    const base = path.replace(/\/+$/, '').split('/').pop() ?? ''
    return ext && base.endsWith(ext) ? base.slice(0, -ext.length) : base
  }
  const extname = (path: string) => {
    const base = basename(path)
    const at = base.lastIndexOf('.')
    return at <= 0 ? '' : base.slice(at)
  }
  const relative = (from: string, to: string) => {
    const a = resolve(from).split('/').filter(Boolean)
    const b = resolve(to).split('/').filter(Boolean)
    let i = 0
    while (i < a.length && i < b.length && a[i] === b[i]) i++
    return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/')
  }
  const posix = {
    sep: '/', delimiter: ':', normalize, join, resolve, dirname, basename, extname, relative,
    isAbsolute: (path: string) => path.startsWith('/'),
    parse: (path: string) => {
      const base = basename(path)
      const ext = extname(path)
      return { root: path.startsWith('/') ? '/' : '', dir: dirname(path), base, ext, name: ext ? base.slice(0, -ext.length) : base }
    },
    format: (parts: { dir?: string; root?: string; base?: string; name?: string; ext?: string }) =>
      join(parts.dir ?? parts.root ?? '', parts.base ?? `${parts.name ?? ''}${parts.ext ?? ''}`),
    toNamespacedPath: (path: string) => path,
  }
  return Object.assign(posix, { posix, win32: posix })
}
