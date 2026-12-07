import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { findRuntime, libexecBeside, which } from 'acdev/launcher'

export const CHECKOUT = realpathSync(join(import.meta.dirname, '..', '..'))

export function crateDir(root: string, crate: string): string {
  return join(root, '..', 'crates', crate)
}

export function crateVersion(root: string, crate: string): string | null {
  const manifest = join(crateDir(root, crate), 'Cargo.toml')
  if (!existsSync(manifest)) return null
  return /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(manifest, 'utf8'))?.[1] ?? null
}

export function hostCli(env: NodeJS.ProcessEnv = process.env): string {
  const exe = process.platform === 'win32' ? 'acdev.exe' : 'acdev'
  const runtime = findRuntime(undefined, env).path
  const candidates = [env.ACDEV_CLI_BIN, runtime && join(runtime, '..', exe), which(exe, env)]
  const chosen = candidates.find((path) => path && existsSync(path))
  if (chosen) return chosen
  throw new Error('vm: no acdev host executable; set ACDEV_CLI_BIN or install acdev next to acde')
}

export function guestCli(root: string, arch: string, env: NodeJS.ProcessEnv = process.env): string {
  const target = `${arch}-unknown-linux-musl`
  const candidates = env.ACDEV_GUEST_BIN ? [env.ACDEV_GUEST_BIN] : [
    libexecBeside(`guest/${arch}/acdev`),
    join(env.CARGO_TARGET_DIR || join(crateDir(root, 'cli'), 'target'), target, 'release', 'acdev'),
  ]
  const chosen = candidates.find((path) => path && existsSync(path))
  if (chosen) return chosen
  throw new Error(`vm: no static Linux ${arch} acdev; set ACDEV_GUEST_BIN or build the guest variant in crates/cli for ${target}`)
}
