import { Buffer } from 'buffer'
import { EventEmitter } from 'events'
import { Readable, Writable } from 'stream-browserify'
import { unsupported } from './electron.ts'
import type { Transport } from './transport.ts'
import { PageWatches } from './watch.ts'

type Callback = (error: unknown, ...results: unknown[]) => void

const FS_CALLS = [
  'access', 'appendFile', 'chmod', 'chown', 'copyFile', 'cp', 'lchown', 'link', 'lstat', 'lutimes', 'mkdir', 'mkdtemp',
  'readdir', 'readFile', 'readlink', 'realpath', 'rename', 'rm', 'rmdir', 'stat', 'statfs', 'symlink', 'truncate', 'unlink', 'utimes', 'writeFile',
] as const

const FS_SYNC_ONLY = ['existsSync'] as const

const FS_FD_CALLS = ['open', 'close', 'fsync', 'fdatasync', 'fstat', 'ftruncate', 'futimes', 'fchmod', 'fchown'] as const

const OS_CALLS = [
  'arch', 'availableParallelism', 'cpus', 'endianness', 'freemem', 'getPriority', 'homedir', 'hostname', 'loadavg', 'machine',
  'networkInterfaces', 'platform', 'release', 'tmpdir', 'totalmem', 'type', 'uptime', 'userInfo', 'version',
] as const

function stats(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stats)
  if (!value || typeof value !== 'object' || !('$stats' in value)) return value
  const fields = { ...(value as { $stats: Record<string, unknown> }).$stats }
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(fields)) {
    if (/^is[A-Z]/.test(key)) out[key] = () => field === true
    else out[key] = field
  }
  for (const key of ['atime', 'mtime', 'ctime', 'birthtime']) {
    const ms = fields[`${key}Ms`]
    if (typeof ms === 'number' && !(out[key] instanceof Date)) out[key] = new Date(ms)
  }
  return out
}

function splitCallback(args: unknown[]): [unknown[], Callback | null] {
  const last = args[args.length - 1]
  return typeof last === 'function' ? [args.slice(0, -1), last as Callback] : [args, null]
}

export function nodeModules(transport: Transport, platform: string): Record<string, () => unknown> {
  const sync = (module: string, member: string, args: unknown[]) => stats(transport.nodeSync(module, member, args))
  const later = async (module: string, member: string, args: unknown[]) => stats(await transport.node(module, member, args))
  const watches = new PageWatches(transport, stats)

  const fsModule = (module: 'fs' | 'original-fs') => {
    const fs: Record<string, unknown> = {}
    const promises: Record<string, unknown> = {}
    for (const name of FS_CALLS) {
      fs[`${name}Sync`] = (...args: unknown[]) => sync(module, `${name}Sync`, args)
      promises[name] = (...args: unknown[]) => later(module, `promises.${name}`, args)
      fs[name] = (...given: unknown[]) => {
        const [args, callback] = splitCallback(given)
        later(module, `promises.${name}`, args).then(
          (result) => callback?.(null, result),
          (error) => callback?.(error),
        )
      }
    }
    for (const name of FS_SYNC_ONLY) fs[name] = (...args: unknown[]) => sync(module, name, args)
    for (const name of FS_FD_CALLS) {
      fs[`${name}Sync`] = (...args: unknown[]) => sync(module, `${name}Sync`, args)
      fs[name] = (...given: unknown[]) => {
        const [args, callback] = splitCallback(given)
        later(module, `${name}Sync`, args).then(
          (result) => callback?.(null, result),
          (error) => callback?.(error),
        )
      }
    }
    const readArgs = (args: unknown[]): [Uint8Array, number, number, number | bigint | null] => {
      const [buffer, offsetOrOptions, length, position] = args as [Uint8Array, unknown, number | undefined, number | bigint | null | undefined]
      if (offsetOrOptions && typeof offsetOrOptions === 'object') {
        const options = offsetOrOptions as { offset?: number; length?: number; position?: number | bigint | null }
        const offset = options.offset ?? 0
        return [buffer, offset, options.length ?? buffer.byteLength - offset, options.position ?? null]
      }
      const offset = typeof offsetOrOptions === 'number' ? offsetOrOptions : 0
      return [buffer, offset, length ?? buffer.byteLength - offset, position ?? null]
    }
    const readInto = (fd: number, args: unknown[], answer: unknown) => {
      const [buffer, offset] = readArgs(args)
      const { bytesRead, bytes } = answer as { bytesRead: number; bytes: Uint8Array }
      buffer.set(bytes, offset)
      return bytesRead
    }
    fs['readSync'] = (fd: number, ...args: unknown[]) => {
      const [, , length, position] = readArgs(args)
      return readInto(fd, args, sync(module, 'readInto', [fd, length, position]))
    }
    fs['read'] = (fd: number, ...given: unknown[]) => {
      const [args, callback] = splitCallback(given)
      const [buffer, , length, position] = readArgs(args)
      later(module, 'readInto', [fd, length, position]).then(
        (answer) => callback?.(null, readInto(fd, args, answer), buffer),
        (error) => callback?.(error),
      )
    }
    fs['writeSync'] = (...args: unknown[]) => sync(module, 'writeSync', args)
    fs['write'] = (fd: number, ...given: unknown[]) => {
      const [args, callback] = splitCallback(given)
      later(module, 'writeSync', [fd, ...args]).then(
        (written) => callback?.(null, written, args[0]),
        (error) => callback?.(error),
      )
    }
    fs['exists'] = (path: string, callback: (found: boolean) => void) => {
      later(module, 'existsSync', [path]).then((found) => callback(found === true), () => callback(false))
    }
    fs['promises'] = promises
    fs['constants'] = sync(module, 'constants', [])
    fs['watch'] = (filename: unknown, options?: never, listener?: never) => watches.watch(module, filename, options, listener)
    fs['watchFile'] = (filename: unknown, options?: never, listener?: never) => watches.watchFile(module, filename, options, listener)
    fs['unwatchFile'] = (filename: unknown, listener?: never) => watches.unwatchFile(module, filename, listener)
    promises['watch'] = (filename: unknown, options?: never) => watches.watchAsync(module, filename, options)
    fs['createReadStream'] = (path: string, options?: unknown) => {
      const stream = new Readable({ read() {} })
      later(module, 'promises.readFile', [path, options]).then(
        (data) => {
          stream.push(data)
          stream.push(null)
        },
        (error) => stream.destroy(error as Error),
      )
      return stream
    }
    fs['createWriteStream'] = (path: string, options?: { flags?: string }) => {
      let first = options?.flags !== 'a'
      return new Writable({
        write(chunk: unknown, _encoding: string, done: (error?: Error | null) => void) {
          const member = first ? 'promises.writeFile' : 'promises.appendFile'
          first = false
          later(module, member, [path, chunk]).then(() => done(), (error) => done(error as Error))
        },
      })
    }

    return { fs, promises }
  }
  const fs = fsModule('fs')
  const originalFs = fsModule('original-fs')

  const os: Record<string, unknown> = { EOL: platform === 'win32' ? '\r\n' : '\n', devNull: platform === 'win32' ? '\\\\.\\nul' : '/dev/null' }
  for (const name of OS_CALLS) os[name] = (...args: unknown[]) => sync('os', name, args)
  os['constants'] = sync('os', 'constants', [])

  const digest = (kind: 'hash' | 'hmac', algorithm: string, key?: unknown) => {
    const chunks: Uint8Array[] = []
    const object = {
      update(data: string | Uint8Array, encoding?: string) {
        chunks.push(typeof data === 'string' ? Buffer.from(data, encoding as BufferEncoding) : data)
        return object
      },
      digest(encoding?: string) {
        const args = kind === 'hash' ? [algorithm, chunks, encoding] : [algorithm, key, chunks, encoding]
        return sync('crypto', kind, args)
      },
    }
    return object
  }
  const crypto = {
    randomBytes: (size: number, callback?: Callback) => {
      const bytes = Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(size)))
      if (callback) queueMicrotask(() => callback(null, bytes))
      return bytes
    },
    randomUUID: () => globalThis.crypto.randomUUID(),
    randomInt: (min: number, max?: number) => {
      const [low, high] = max === undefined ? [0, min] : [min, max]
      return low + Math.floor((globalThis.crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32) * (high - low))
    },
    getRandomValues: <T extends ArrayBufferView<ArrayBuffer>>(array: T) => globalThis.crypto.getRandomValues(array),
    createHash: (algorithm: string) => digest('hash', algorithm),
    createHmac: (algorithm: string, key: unknown) => digest('hmac', algorithm, key),
    getHashes: () => sync('crypto', 'getHashes', []),
    webcrypto: globalThis.crypto,
    subtle: globalThis.crypto.subtle,
  }

  const childProcess = {
    execSync: (...args: unknown[]) => sync('child_process', 'execSync', args),
    execFileSync: (...args: unknown[]) => sync('child_process', 'execFileSync', args),
    spawnSync: (...args: unknown[]) => sync('child_process', 'spawnSync', args),
    exec: (...given: unknown[]) => {
      const [args, callback] = splitCallback(given)
      later('child_process', 'exec', args).then(
        (result) => {
          const { stdout, stderr } = result as { stdout: unknown; stderr: unknown }
          callback?.(null, stdout, stderr)
        },
        (error) => callback?.(error, (error as { stdout?: unknown }).stdout, (error as { stderr?: unknown }).stderr),
      )
      return new EventEmitter()
    },
    execFile: (...given: unknown[]) => {
      const [args, callback] = splitCallback(given)
      later('child_process', 'execFile', args).then(
        (result) => {
          const { stdout, stderr } = result as { stdout: unknown; stderr: unknown }
          callback?.(null, stdout, stderr)
        },
        (error) => callback?.(error, (error as { stdout?: unknown }).stdout, (error as { stderr?: unknown }).stderr),
      )
      return new EventEmitter()
    },
    spawn: () => {
      unsupported('child_process.spawn in a window', 'use it in the main process')
      throw new Error('child_process.spawn is not supported in a window on acde')
    },
    fork: () => {
      unsupported('child_process.fork in a window', 'use it in the main process')
      throw new Error('child_process.fork is not supported in a window on acde')
    },
  }

  return {
    fs: () => fs.fs,
    'fs/promises': () => fs.promises,
    'original-fs': () => originalFs.fs,
    os: () => os,
    crypto: () => crypto,
    child_process: () => childProcess,
  }
}
