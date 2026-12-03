import { NODE_ENV, type NodeSetup } from '../protocol.ts'

type Env = Readonly<Record<string, string | undefined>>
type Args = readonly string[]
type Options = { env?: Env; execArgv?: Args } & Record<string, unknown>

const cp = process.getBuiltinModule('node:child_process') as unknown as Record<'spawn' | 'spawnSync' | 'execFile' | 'execFileSync' | 'fork', (...args: unknown[]) => unknown>
const moduleApi = process.getBuiltinModule('node:module') as { syncBuiltinESMExports?: () => void }
const { realpathSync } = process.getBuiltinModule('node:fs')
const { pathToFileURL } = process.getBuiltinModule('node:url')

/**
 * Children the main process starts as Node.js get what Electron's executable would give them: archive support and
 * Electron's version keys (`node/child.ts`). That is `child_process.fork` (Electron's fork runs Node.js), and the app's
 * executable, `process.execPath`, run with ELECTRON_RUN_AS_NODE by spawn, spawnSync, execFile or execFileSync. Without
 * it, a worker script inside app.asar (Logseq's graph worker) is a missing file to plain Node.js and the child exits.
 * Any other command is left as it is.
 */
export class RunAsNode {
  readonly #preloads: readonly string[]
  readonly #setup: NodeSetup

  /** `preloads`: the files the child loads before its script, in order (the runtime's listen hook, then node/child.ts). */
  constructor(preloads: readonly string[], setup: NodeSetup) {
    this.#preloads = preloads
    this.#setup = setup
  }

  /** The flags that load the preloads before the script, for the runtime the child runs on. */
  flags(): string[] {
    return this.#preloads.flatMap((file) => (process.versions['bun'] ? ['--preload', file] : ['--import', pathToFileURL(file).href]))
  }

  isNode(file: unknown, env: Env | undefined): boolean {
    if (typeof file !== 'string' || !RunAsNode.#truthy((env ?? process.env)['ELECTRON_RUN_AS_NODE'])) return false
    return RunAsNode.#same(file, process.execPath)
  }

  /** spawn-style arguments, rewritten when they start the app's executable as Node.js. */
  spawnArgs(file: unknown, args: unknown, options: unknown): [unknown, unknown, unknown] {
    const [list, opts] = Array.isArray(args) ? [args as Args, options as Options | undefined] : [[] as Args, args as Options | undefined]
    if (!this.isNode(file, opts?.env)) return [file, args, options]
    const env = { ...(opts?.env ?? process.env), [NODE_ENV]: JSON.stringify(this.#setup) }
    return [file, [...this.flags(), ...list], { ...opts, env }]
  }

  /** fork-style arguments: the child always runs Node.js. */
  forkArgs(module: unknown, args: unknown, options: unknown): [unknown, unknown, unknown] {
    const [list, opts] = Array.isArray(args) ? [args as Args, options as Options | undefined] : [[] as Args, args as Options | undefined]
    const execArgv = opts?.execArgv ?? process.execArgv
    const flags = this.flags()
    if (flags.length === 0 || execArgv.some((flag, i) => (flag === '--import' || flag === '--preload') && execArgv[i + 1] === flags.at(-1))) return [module, args, options]
    const env = { ...(opts?.env ?? process.env), [NODE_ENV]: JSON.stringify(this.#setup) }
    return [module, list, { ...opts, env, execArgv: [...flags, ...execArgv] }]
  }

  install(): void {
    const wrap = (name: 'spawn' | 'spawnSync' | 'execFile' | 'execFileSync' | 'fork', rewrite: (a: unknown, b: unknown, c: unknown) => [unknown, unknown, unknown]) => {
      const original = cp[name]
      cp[name] = function (this: unknown, file: unknown, args?: unknown, options?: unknown, ...rest: unknown[]) {
        return original.call(this, ...rewrite(file, args, options), ...rest)
      }
    }
    for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync'] as const) wrap(name, (a, b, c) => this.spawnArgs(a, b, c))
    wrap('fork', (a, b, c) => this.forkArgs(a, b, c))
    moduleApi.syncBuiltinESMExports?.()
  }

  static #truthy(value: string | undefined): boolean {
    return value !== undefined && value !== '' && value !== '0'
  }

  static #same(a: string, b: string): boolean {
    if (a === b) return true
    try {
      return realpathSync(a) === realpathSync(b)
    } catch {
      return false
    }
  }
}
