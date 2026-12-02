import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

export const SKIPPED = new Set(['.acde', '.acde-pm', '.acde-sdk', 'node_modules', '.git', 'dist', 'build', 'out', '.next', '.output', '.nuxt', '.svelte-kit', '.astro', '.turbo', '.cache', '__screenshots__', '__snapshots__'])
export const E2E_FILE = /\.e2e\.[cm]?[jt]sx?$/

export function contains(dir: string, path: string): boolean {
  const rel = relative(dir, path)
  return rel === '' || (!isAbsolute(rel) && rel.split(sep)[0] !== '..')
}

export function up<T>(from: string, found: (dir: string) => T | null | undefined | false): T | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const value = found(dir)
    if (value !== null && value !== undefined && value !== false) return value
    if (dirname(dir) === dir) return null
  }
}

export interface CacheLookup {
  readonly platform: NodeJS.Platform
  readonly env: Readonly<Record<string, string | undefined>>
  readonly home: string
}

export function cacheDir({ platform, env, home }: CacheLookup): string {
  if (platform === 'win32') return env['LOCALAPPDATA'] || join(home, 'AppData', 'Local')
  if (platform === 'darwin') return join(home, 'Library', 'Caches')
  const set = env['XDG_CACHE_HOME']
  return set && isAbsolute(set) ? set : join(home, '.cache')
}

export function devOut(project: string, lookup: CacheLookup = { platform: process.platform, env: process.env, home: homedir() }): string {
  const id = createHash('sha256').update(project).digest('hex').slice(0, 12)
  return join(cacheDir(lookup), 'acdev', 'dev', `${slug(basename(project)) || 'project'}-${id}`)
}

export function slug(text: string): string {
  return text.replace(/[<>:"/\\|?*\s]+/g, '-').replace(/^-+|-+$/g, '')
}
