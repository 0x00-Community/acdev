import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { libexecBeside } from 'acde/launcher'

export const CHECKOUT = realpathSync(join(import.meta.dirname, '..', '..'))

export interface CrateBinary {
  readonly crate: string
  readonly name: string
  readonly variable: string
}

export const TOOL: CrateBinary = { crate: 'acdevtool', name: 'acdevtool', variable: 'ACDEVTOOL' }

export type Beside = (name: string) => string | null

function crateDir(root: string, crate: string): string {
  return join(root, '..', 'crates', crate)
}

export function crateBinary(
  root: string, wanted: CrateBinary, env: NodeJS.ProcessEnv = process.env, beside: Beside = libexecBeside,
): string {
  const given = env[wanted.variable]
  if (given) {
    if (!existsSync(given)) throw new Error(`${wanted.variable}=${given}: no such file`)
    return given
  }
  const file = process.platform === 'win32' ? `${wanted.name}.exe` : wanted.name
  const shipped = beside(file)
  if (shipped !== null && existsSync(shipped)) return shipped
  const crate = crateDir(root, wanted.crate)
  const configured = env['CARGO_TARGET_DIR'] || null
  const targets = [...(configured ? [configured] : []), join(crate, 'target')]
  const found = targets.map((dir) => join(dir, 'release', file)).find((path) => existsSync(path))
  if (found) return found
  if (!existsSync(join(crate, 'Cargo.toml'))) throw new Error(`vm: no ${wanted.name}: set ${wanted.variable} to the ${wanted.name} binary`)
  const made = spawnSync('cargo', ['build', '--release', '--quiet', '--manifest-path', join(crate, 'Cargo.toml')], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env,
  })
  const built = join(configured ?? join(crate, 'target'), 'release', file)
  if (made.status !== 0 || !existsSync(built)) throw new Error(`vm: building ${wanted.name} failed (cargo exited ${made.status})`)
  return built
}
