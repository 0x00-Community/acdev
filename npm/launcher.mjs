import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { constants, homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(fileURLToPath(import.meta.url))
const WINDOWS = process.platform === 'win32'
const EXE = WINDOWS ? '.exe' : ''

export function packageRoot() {
  return ROOT
}

export function installDir(env = process.env) {
  return env.ACDEV_INSTALL || join(homedir(), '.acdev')
}

export function installed(root = ROOT) {
  return basename(dirname(root)) === 'lib' && existsSync(join(root, '..', 'acde-api', 'package.json'))
}

export function which(name, env = process.env) {
  const exts = WINDOWS && !/\.[^\\/.]+$/.test(name)
    ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']
  for (const dir of (env.PATH || env.Path || '').split(delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const file = join(dir, name + ext)
      try {
        if (statSync(file).isFile()) return file
      } catch {}
    }
  }
  return null
}

export const RUNTIME = `acde${EXE}`

export function libexecBeside(name, root = ROOT) {
  if (!installed(root)) return null
  return join(root, '..', '..', 'libexec', name)
}

export function runtimeBeside(root = ROOT) {
  return basename(dirname(root)) === 'lib' ? join(root, '..', '..', 'libexec', RUNTIME) : null
}

export function findRuntime(root = ROOT, env = process.env) {
  const set = env.ACDEV_RUNTIME
  if (set) {
    if (existsSync(set)) return { path: set, from: 'ACDEV_RUNTIME' }
    const problem = `ACDEV_RUNTIME=${set}: no such file; point ACDEV_RUNTIME at the runtime binary, or unset it`
    return { path: null, from: 'ACDEV_RUNTIME', problem }
  }
  const beside = runtimeBeside(root)
  if (beside && existsSync(beside)) return { path: beside, from: 'install' }
  const missing = beside ? `no ${beside}, which the acdev installer puts there: run the installer again, or ` : ''
  return {
    path: null,
    from: null,
    problem: `acdev needs the acde runtime (libexec/acde of an install) and found none: ${missing}` +
      'set ACDEV_RUNTIME to the runtime binary (target/release/acde of an acdev checkout)',
  }
}

export function requireRuntime(root = ROOT, env = process.env) {
  const found = findRuntime(root, env)
  if (found.path) return found.path
  throw new Error(found.problem)
}

export async function run(args) {
  const exe = requireRuntime()
  const child = spawn(exe, ['cli', ...args], { stdio: 'inherit', env: { ...process.env, ACDEV_CLI_ROOT: ROOT } })
  const handlers = new Map()
  for (const signal of WINDOWS ? ['SIGINT'] : ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const forward = () => { if (!WINDOWS) child.kill(signal) }
    handlers.set(signal, forward)
    process.on(signal, forward)
  }
  try {
    return await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code, signal) => resolve(code ?? 128 + (constants.signals[signal] ?? 0)))
    })
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler)
  }
}

export const acdertBeside = runtimeBeside
export const findAcdert = findRuntime
export const requireAcdert = requireRuntime
