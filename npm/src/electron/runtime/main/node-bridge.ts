const fs = process.getBuiltinModule('node:fs')
const os = process.getBuiltinModule('node:os')
const crypto = process.getBuiltinModule('node:crypto')
const childProcess = process.getBuiltinModule('node:child_process')

const ORIGINAL_FS = Symbol.for('acde.electron.original-fs')

const MODULES: Record<string, Record<string, unknown>> = {
  fs: fs as unknown as Record<string, unknown>,
  get 'original-fs'(): Record<string, unknown> {
    return ((globalThis as Record<symbol, unknown>)[ORIGINAL_FS] ?? fs) as Record<string, unknown>
  },
  os: os as unknown as Record<string, unknown>,
  child_process: childProcess as unknown as Record<string, unknown>,
}

const STATS = ['isFile', 'isDirectory', 'isSymbolicLink', 'isBlockDevice', 'isCharacterDevice', 'isFIFO', 'isSocket'] as const

export interface StatsWire {
  readonly $stats: Record<string, unknown>
}

export function wire(value: unknown): unknown {
  if (value && typeof value === 'object' && typeof (value as { isFile?: unknown }).isFile === 'function') {
    const fields: Record<string, unknown> = {}
    for (const [key, field] of Object.entries(value)) if (typeof field !== 'function') fields[key] = field
    for (const name of STATS) fields[name] = (value as Record<string, () => boolean>)[name]!()
    if ('name' in (value as object)) fields['name'] = (value as { name: string }).name
    return { $stats: fields } satisfies StatsWire
  }
  if (Array.isArray(value)) return value.map(wire)
  return value
}

export class NodeBridge {
  static readonly WATCHES: ReadonlySet<string> = new Set(['watch', 'watchFile', 'unwatchFile', 'promises.watch'])

  static fs(module: string): typeof fs | null {
    return module === 'fs' || module === 'original-fs' ? (MODULES[module] as unknown as typeof fs) : null
  }

  async call(module: string, member: string, args: unknown[]): Promise<unknown> {
    if (module === 'crypto') return NodeBridge.#crypto(member, args)
    if ((module === 'fs' || module === 'original-fs') && member === 'readInto') {
      const [fd, length, position] = args as [number, number, number | bigint | null]
      const bytes = Buffer.alloc(length)
      const bytesRead = fs.readSync(fd, bytes, 0, length, position)
      return { bytesRead, bytes: bytes.subarray(0, bytesRead) }
    }
    const target = MODULES[module]
    if (!target) throw new Error(`${module} is not given to windows`)
    if (NodeBridge.fs(module) && NodeBridge.WATCHES.has(member)) throw new TypeError(`${module}.${member} is per window: the page's own watchers ask for it`)
    const path = member.split('.')
    let owner: Record<string, unknown> = target
    for (const part of path.slice(0, -1)) {
      const next = owner[part]
      if (!next || typeof next !== 'object') throw new TypeError(`${module}.${member} is not a function`)
      owner = next as Record<string, unknown>
    }
    const name = path[path.length - 1]!
    const fn = owner[name]
    if (typeof fn !== 'function') {
      if (args.length === 0 && name in owner) return wire(owner[name])
      throw new TypeError(`${module}.${member} is not a function`)
    }
    if (module === 'child_process' && (name === 'exec' || name === 'execFile')) return NodeBridge.#run(name, args)
    return wire(await (fn as (...given: unknown[]) => unknown).apply(owner, args))
  }

  static #run(name: 'exec' | 'execFile', args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const done = (error: Error | null, stdout: unknown, stderr: unknown) => {
        if (error) reject(Object.assign(error, { stdout, stderr }))
        else resolve({ stdout, stderr })
      }
      if (name === 'exec') childProcess.exec(String(args[0]), (args[1] ?? {}) as object, done)
      else childProcess.execFile(String(args[0]), (args[1] ?? []) as string[], (args[2] ?? {}) as object, done)
    })
  }

  static #crypto(member: string, args: unknown[]): unknown {
    switch (member) {
      case 'hash': {
        const [algorithm, data, encoding] = args as [string, Uint8Array[], string | undefined]
        const hash = crypto.createHash(algorithm)
        for (const chunk of data) hash.update(chunk)
        return encoding ? hash.digest(encoding as 'hex') : hash.digest()
      }
      case 'hmac': {
        const [algorithm, key, data, encoding] = args as [string, Uint8Array | string, Uint8Array[], string | undefined]
        const hmac = crypto.createHmac(algorithm, key)
        for (const chunk of data) hmac.update(chunk)
        return encoding ? hmac.digest(encoding as 'hex') : hmac.digest()
      }
      case 'getHashes':
        return crypto.getHashes()
      default:
        throw new TypeError(`crypto.${member} is not given to windows`)
    }
  }
}
