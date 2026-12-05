import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GUEST, type Kind } from '../../npm/src/binaries/kinds.ts'
import { type Machine, machineOf, PLACEHOLDER, pinned, type Program, tarballName, type Wanted, wanted } from './npm-packages.ts'
import { readTgz, type TarEntry } from './tarball.ts'

export interface NpmGuardOptions {
  readonly allowPlaceholders?: boolean
}

export interface NpmGuardResult {
  readonly problems: string[]
  readonly placeholders: string[]
  checked: number
}

export interface Executable {
  readonly format: 'elf' | 'mach-o' | 'pe'
  readonly machine: Machine
  readonly interpreter: boolean
}

const LICENSE = 'AGPL-3.0-only'
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall']
const ACDE_BIN = './bin/acde-cli.js'
const ACDE_FILES = ['package/bin/acde-cli.js', 'package/launcher.mjs', 'package/dist/cli.js', 'package/LICENSE']

function describe(pkg: Wanted): string {
  if (pkg.role === 'platform') return `${pkg.kind} for ${pkg.platform}`
  if (pkg.role === 'guest') return 'the acdev-vm guest builds'
  if (pkg.role === 'umbrella') return `the ${pkg.kind} umbrella package`
  return 'the acde command line'
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function executable(data: Uint8Array): Executable | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (data.length >= 64 && data[0] === 0x7f && data[1] === 0x45 && data[2] === 0x4c && data[3] === 0x46) {
    if (data[4] !== 2 || data[5] !== 1) return null
    const cpu = { 0x3e: 'x64', 0xb7: 'arm64' }[view.getUint16(18, true)] as Machine['cpu'] | undefined
    if (cpu === undefined) return null
    const phoff = Number(view.getBigUint64(32, true))
    const size = view.getUint16(54, true)
    const count = view.getUint16(56, true)
    let interpreter = false
    for (let index = 0; index < count; index++) {
      const at = phoff + index * size
      if (at + 4 > data.length) return null
      if (view.getUint32(at, true) === 3) interpreter = true
    }
    return { format: 'elf', machine: { os: 'linux', cpu }, interpreter }
  }
  if (data.length >= 8 && view.getUint32(0, true) === 0xfeedfacf) {
    const cpu = { 0x01000007: 'x64', 0x0100000c: 'arm64' }[view.getUint32(4, true)] as Machine['cpu'] | undefined
    return cpu === undefined ? null : { format: 'mach-o', machine: { os: 'darwin', cpu }, interpreter: true }
  }
  if (data.length >= 64 && data[0] === 0x4d && data[1] === 0x5a) {
    const at = view.getUint32(0x3c, true)
    if (at + 6 > data.length || view.getUint32(at, true) !== 0x00004550) return null
    const cpu = { 0x8664: 'x64', 0xaa64: 'arm64' }[view.getUint16(at + 4, true)] as Machine['cpu'] | undefined
    return cpu === undefined ? null : { format: 'pe', machine: { os: 'win32', cpu }, interpreter: true }
  }
  return null
}

function program(file: string, pkg: Wanted, wantedProgram: Program, entry: TarEntry | undefined, options: NpmGuardOptions, result: NpmGuardResult): void {
  const where = `${file}: ${wantedProgram.file}`
  if (entry === undefined) {
    result.problems.push(`${where} is missing`)
    return
  }
  if ((entry.mode & 0o111) !== 0o111) result.problems.push(`${where} is not executable (mode ${entry.mode.toString(8)})`)
  const head = new TextDecoder().decode(entry.data.subarray(0, 4096))
  if (head.includes(PLACEHOLDER)) {
    if (options.allowPlaceholders) result.placeholders.push(`${pkg.name} ${wantedProgram.file}`)
    else result.problems.push(`${where} is a placeholder from a dry run, not a build`)
    return
  }
  const found = executable(entry.data)
  const { os, cpu } = wantedProgram.machine
  if (found === null) {
    result.problems.push(`${where} is not a 64-bit executable acdev builds`)
    return
  }
  if (found.machine.os !== os || found.machine.cpu !== cpu) {
    result.problems.push(`${where} is built for ${found.machine.os}-${found.machine.cpu}, not ${os}-${cpu}`)
  }
  if (wantedProgram.guest && found.interpreter) result.problems.push(`${where} is dynamically linked; the guest builds are static`)
}

function check(file: string, pkg: Wanted, entries: TarEntry[], version: string, options: NpmGuardOptions, result: NpmGuardResult): void {
  const problems = result.problems
  const byPath = new Map<string, TarEntry>()
  for (const entry of entries) {
    if (entry.type !== '0' && entry.type !== '5') problems.push(`${file}: ${entry.path} is not a plain file or directory (type ${entry.type})`)
    if (!entry.path.startsWith('package/') || entry.path.split('/').includes('..')) problems.push(`${file}: entry ${entry.path} outside package/`)
    if (entry.type === '0') byPath.set(entry.path, entry)
  }
  const raw = byPath.get('package/package.json')
  if (raw === undefined) {
    problems.push(`${file}: no package/package.json`)
    return
  }
  let manifest: Record<string, unknown>
  try {
    manifest = JSON.parse(new TextDecoder().decode(raw.data)) as Record<string, unknown>
  } catch {
    problems.push(`${file}: package.json is not JSON`)
    return
  }
  if (manifest['name'] !== pkg.name) problems.push(`${file}: package.json names ${String(manifest['name'])}, not ${pkg.name}`)
  if (manifest['version'] !== version) problems.push(`${file}: version ${String(manifest['version'])}, the release is ${version}`)
  if (manifest['license'] !== LICENSE) problems.push(`${file}: license ${String(manifest['license'])}, not ${LICENSE}`)
  if (manifest['private'] === true) problems.push(`${file}: package.json is private`)
  const scripts = (manifest['scripts'] ?? {}) as Record<string, unknown>
  for (const script of INSTALL_SCRIPTS) if (Object.hasOwn(scripts, script)) problems.push(`${file}: runs a ${script} script`)
  if (!byPath.has('package/LICENSE')) problems.push(`${file}: no LICENSE`)
  const restricts = manifest['os'] !== undefined || manifest['cpu'] !== undefined
  const binaries = [...byPath.keys()].filter((path) => path.startsWith('package/bin/'))

  if (pkg.role === 'platform') {
    const { os, cpu } = machineOf(pkg.platform!)
    if (!same(manifest['os'], [os]) || !same(manifest['cpu'], [cpu])) {
      problems.push(`${file}: os ${JSON.stringify(manifest['os'])} cpu ${JSON.stringify(manifest['cpu'])}, not ["${os}"] ["${cpu}"]`)
    }
    for (const field of ['dependencies', 'optionalDependencies']) if (manifest[field] !== undefined) problems.push(`${file}: has ${field}`)
  }
  if (pkg.role === 'guest' && restricts) problems.push(`${file}: the guest package names an os or cpu, but installs on every host`)
  for (const wantedProgram of pkg.programs) program(file, pkg, wantedProgram, byPath.get(`package/${wantedProgram.file}`), options, result)
  const extra = binaries.filter((path) => !pkg.programs.some((wantedProgram) => `package/${wantedProgram.file}` === path))
  if (pkg.role !== 'acde') for (const path of extra) problems.push(`${file}: ${path.slice('package/'.length)} is not a program this package ships`)

  if (pkg.role === 'umbrella') {
    const kind = pkg.kind as Kind
    if (restricts) problems.push(`${file}: the umbrella package names an os or cpu`)
    if (!same(manifest['optionalDependencies'], pinned(kind, version))) {
      problems.push(`${file}: optionalDependencies are not the five ${kind} platform packages at ${version}`)
    }
    const dependencies = kind === 'acdev-vm' ? { [GUEST]: version } : undefined
    if (!same(manifest['dependencies'], dependencies)) {
      problems.push(`${file}: dependencies ${JSON.stringify(manifest['dependencies'])}, not ${JSON.stringify(dependencies)}`)
    }
    for (const path of ['package/index.js', 'package/index.d.ts']) if (!byPath.has(path)) problems.push(`${file}: no ${path.slice(8)}`)
  }
  if (pkg.role === 'acde') {
    if (restricts) problems.push(`${file}: acde names an os or cpu`)
    if (!same(manifest['optionalDependencies'], pinned('acdev-win', version))) {
      problems.push(`${file}: optionalDependencies are not the five acdev-win platform packages at ${version}`)
    }
    if (manifest['dependencies'] !== undefined) problems.push(`${file}: acde ships bundled and has no dependencies`)
    if (!same(manifest['bin'], { acde: ACDE_BIN })) problems.push(`${file}: bin is ${JSON.stringify(manifest['bin'])}, not { acde: ${ACDE_BIN} }`)
    for (const path of ACDE_FILES) if (!byPath.has(path)) problems.push(`${file}: no ${path.slice(8)}`)
  }
}

export function npmProblems(dir: string, version: string, options: NpmGuardOptions = {}): NpmGuardResult {
  const result: NpmGuardResult = { problems: [], placeholders: [], checked: 0 }
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    result.problems.push(`--version ${version || '(missing)'}: x.y.z`)
    return result
  }
  if (!existsSync(dir)) {
    result.problems.push(`${dir}: no such directory`)
    return result
  }
  const list = wanted()
  const present = new Set(readdirSync(dir))
  const expected = new Set(list.map((pkg) => tarballName(pkg.name, version)))
  for (const file of [...present].sort()) if (!expected.has(file)) result.problems.push(`${file}: not a package of release ${version}`)
  for (const pkg of list) {
    const file = tarballName(pkg.name, version)
    if (!present.has(file)) {
      result.problems.push(`${pkg.name}: missing (${describe(pkg)}; no ${file})`)
      continue
    }
    let entries: TarEntry[]
    try {
      entries = readTgz(readFileSync(join(dir, file)))
    } catch (error) {
      result.problems.push(`${file}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    check(file, pkg, entries, version, options, result)
    result.checked++
  }
  return result
}
