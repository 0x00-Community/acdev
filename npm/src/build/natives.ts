import { cpSync, existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { NativeBinary } from '../electron/addons.ts'

interface PackageJson {
  readonly dependencies?: Readonly<Record<string, string>>
  readonly optionalDependencies?: Readonly<Record<string, string>>
}

const NO_SQLITE = 'acde backends have no SQLite module yet'
export const NATIVE_REPLACEMENTS: Readonly<Record<string, string>> = {
  'better-sqlite3': NO_SQLITE,
  sqlite3: NO_SQLITE,
  '@louislam/sqlite3': NO_SQLITE,
  bcrypt: 'acde backends have no bcrypt module yet (a pure JavaScript bcrypt that uses Web Crypto runs, but slowly)',
}
const OTHERWISE = 'use a package of plain JavaScript ES modules instead'
/** The two ways an N-API addon registers: exporting napi_register_module_v1, or calling napi_module_register from a
 * constructor (node-addon-api's NAPI_MODULE with older headers, e.g. keytar 7). */
const NAPI_MARKS = [Buffer.from('napi_register_module_v1'), Buffer.from('napi_module_register')]
const ADDON_DEPTH = 4
const PLATFORM = /(?:^|[-/])(?:linux|darwin|win32|android|freebsd|wasm32)(?:-|$)/

export function unloadableAddons(project: string): string[] {
  const errors: string[] = []
  const seen = new Set<string>()
  const visit = (from: string, name: string, via: readonly string[]) => {
    const dir = find(from, name)
    if (!dir || seen.has(dir)) return
    seen.add(dir)
    const json = packageJson(dir)
    const v8 = v8Addon(dir, json)
    if (Object.hasOwn(NATIVE_REPLACEMENTS, name) || v8) errors.push(message(name, via, v8))
    for (const dep of dependencies(json)) visit(dir, dep, [...via, name])
  }
  for (const dep of dependencies(packageJson(project))) visit(project, dep, [])
  return errors
}

export function napiAddons(project: string): Map<string, string> {
  const found = new Map<string, string>()
  const seen = new Set<string>()
  const visit = (from: string, name: string) => {
    const dir = find(from, name)
    if (!dir || seen.has(dir)) return
    seen.add(dir)
    const json = packageJson(dir)
    if (!PLATFORM.test(name) && !Object.hasOwn(NATIVE_REPLACEMENTS, name) && !v8Addon(dir, json) && napiAddon(dir, json)) found.set(name, dir)
    for (const dep of dependencies(json)) visit(dir, dep)
  }
  for (const dep of dependencies(packageJson(project))) visit(project, dep)
  return found
}

export function shipAddons(addons: ReadonlyMap<string, string>, out: string): void {
  const copied = new Set<string>()
  const copy = (name: string, dir: string) => {
    if (copied.has(name)) return
    copied.add(name)
    cpSync(realpathSync(dir), join(out, 'node_modules', name), { recursive: true, verbatimSymlinks: true })
    const json = packageJson(dir)
    for (const dep of dependencies(json).filter(forDopame)) {
      const at = find(dir, dep)
      if (at) copy(dep, at)
    }
  }
  for (const [name, dir] of addons) copy(name, dir)
}

function napiAddon(dir: string, json: PackageJson): boolean {
  return Object.keys(json.optionalDependencies ?? {}).some((dep) => PLATFORM.test(dep)) || addons(dir, ADDON_DEPTH).some(isNapi)
}

/** Whether a `.node` file is an N-API addon: read from its symbol tables (NativeBinary), or, for a file that is not a
 * Mach-O, ELF or PE library it can read, from the registration names in its bytes. */
function isNapi(file: string): boolean {
  try {
    return NativeBinary.read(file).abi === 'napi'
  } catch {
    const bytes = readFileSync(file)
    return NAPI_MARKS.some((mark) => bytes.includes(mark))
  }
}

function forDopame(dep: string): boolean {
  return !PLATFORM.test(dep) || (/linux/.test(dep) && !/musl/.test(dep))
}

function message(name: string, via: readonly string[], v8: boolean): string {
  const through = via.length ? ` (through ${via.join(' > ')})` : ''
  const abi = v8 ? " built against one runtime's V8 ABI" : ''
  return `backend dependency ${name}${through} is a native addon${abi}, which acde backends cannot load; ${NATIVE_REPLACEMENTS[name] ?? OTHERWISE}`
}

function v8Addon(dir: string, json: PackageJson): boolean {
  if (json.dependencies && Object.hasOwn(json.dependencies, 'nan')) return true
  const found = addons(dir, ADDON_DEPTH)
  return found.length > 0 && !found.some(isNapi)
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
