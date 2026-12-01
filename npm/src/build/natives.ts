import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

interface PackageJson {
  readonly dependencies?: Readonly<Record<string, string>>
  readonly optionalDependencies?: Readonly<Record<string, string>>
}

export const NATIVE_REPLACEMENTS: Readonly<Record<string, string>> = {
  'better-sqlite3': 'bun:sqlite or node:sqlite',
  sqlite3: 'bun:sqlite or node:sqlite',
  '@louislam/sqlite3': 'bun:sqlite or node:sqlite',
  bcrypt: 'bcryptjs',
}
const NAPI = Buffer.from('napi_register_module_v1')
const ADDON_DEPTH = 4

export function unloadableAddons(project: string): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  const visit = (from: string, name: string, via: readonly string[]) => {
    const dir = find(from, name)
    if (!dir || seen.has(dir)) return
    seen.add(dir)
    const json = packageJson(dir)
    if (Object.hasOwn(NATIVE_REPLACEMENTS, name) || v8Addon(dir, json)) errors.push(message(name, via))
    for (const dep of dependencies(json)) visit(dir, dep, [...via, name])
  }
  for (const dep of dependencies(packageJson(project))) visit(project, dep, [])
  return errors
}

function message(name: string, via: readonly string[]): string {
  const through = via.length ? ` (through ${via.join(' > ')})` : ''
  const instead = NATIVE_REPLACEMENTS[name] ?? 'a pure JavaScript, WebAssembly or N-API package'
  return `backend dependency ${name}${through} is a native addon Bun cannot load; use ${instead} instead`
}

function v8Addon(dir: string, json: PackageJson): boolean {
  if (json.dependencies && Object.hasOwn(json.dependencies, 'nan')) return true
  const found = addons(dir, ADDON_DEPTH)
  return found.length > 0 && !found.some((file) => readFileSync(file).includes(NAPI))
}

function addons(dir: string, depth: number): string[] {
  if (depth < 0) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : addons(at, depth - 1)
    return entry.isFile() && entry.name.endsWith('.node') ? [at] : []
  })
}

function find(from: string, name: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return candidate
    if (dirname(dir) === dir) return null
  }
}

function packageJson(dir: string): PackageJson {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson
  } catch {
    return {}
  }
}

function dependencies(json: PackageJson): string[] {
  return [...Object.keys(json.dependencies ?? {}), ...Object.keys(json.optionalDependencies ?? {})]
}
