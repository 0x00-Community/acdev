import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { packageRoot, which } from 'acdev/launcher'

const ROOT = packageRoot()
const EXE = process.platform === 'win32' ? '.exe' : ''
export const NODE_MINIMUM = [22, 3]
export const BUN_MINIMUM = [1, 4]

export function atLeast(version, minimum) {
  const [major, minor] = version.split('.').map(Number)
  const [needMajor, needMinor] = minimum
  return major > needMajor || (major === needMajor && minor >= needMinor)
}

function probe(name, args, minimum, env) {
  const found = which(`${name}${EXE}`, env)
  const out = found ? spawnSync(found, args, { encoding: 'utf8' }) : null
  return out?.status === 0 && atLeast(out.stdout.trim(), minimum) ? found : null
}

export function runtimes(env = process.env) {
  if (process.versions.bun) {
    const node = probe('node', ['-p', "process.versions.bun ? '' : process.versions.node"], NODE_MINIMUM, env)
    return { bun: process.execPath, node }
  }
  return { bun: probe('bun', ['--version'], BUN_MINIMUM, env), node: process.execPath }
}

export function cliFile(root = ROOT) {
  return [join(root, 'dist', 'cli.js'), join(root, 'src', 'cli.ts')].find((file) => existsSync(file))
}

export function cliRuntime(root = ROOT) {
  if (process.versions.bun) return process.execPath
  if (cliFile(root)?.endsWith('.ts')) return which('bun') ?? process.execPath
  return process.execPath
}

export function cliEnv(exe, env = process.env, platform = process.platform) {
  const out = { ...env }
  const isPath = (name) => (platform === 'win32' ? name.toUpperCase() === 'PATH' : name === 'PATH')
  const names = Object.keys(out).filter(isPath)
  const path = names.length > 0 ? out[names.at(-1)] : undefined
  for (const name of names) delete out[name]
  return {
    ...out,
    PATH: `${dirname(exe)}${delimiter}${path || ''}`,
    ACDEV_HOST_RUNTIME: env.ACDEV_HOST_RUNTIME || (process.versions.bun ? 'bun' : 'node'),
  }
}
