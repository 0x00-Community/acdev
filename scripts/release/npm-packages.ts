import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  exe, GUEST, GUEST_ARCHES, guestProgram, KINDS, type Kind, PLATFORMS, type Platform, platformPackage, programs,
} from '../../npm/src/binaries/kinds.ts'
import { listFiles } from '../../npm/scripts/shipped.ts'
import { type TarFile, writeTgz } from './tarball.ts'

export type Role = 'platform' | 'guest' | 'umbrella' | 'acde'

export interface Machine {
  readonly os: 'darwin' | 'linux' | 'win32'
  readonly cpu: 'x64' | 'arm64'
}

export interface Program {
  readonly file: string
  readonly built: string
  readonly machine: Machine
  readonly guest: boolean
}

export interface Wanted {
  readonly name: string
  readonly role: Role
  readonly kind?: Kind
  readonly platform?: Platform
  readonly programs: readonly Program[]
}

export const KIND_NAMES: readonly Kind[] = ['acdev-win', 'acdev-vm']

export const TARGETS: Readonly<Record<Platform, string>> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'win32-x64': 'x86_64-pc-windows-msvc',
}

export const PLACEHOLDER = 'ACDEV-RELEASE-PLACEHOLDER'

const ROOT = resolve(import.meta.dirname, '..', '..')
const SELF = JSON.parse(readFileSync(join(ROOT, 'npm', 'package.json'), 'utf8')) as { license: string; repository: { url: string } }
const REPOSITORY = { type: 'git', url: SELF.repository.url }
const ACDE_BIN = 'bin/acde-cli.js'

export function machineOf(platform: Platform): Machine {
  const [os, cpu] = platform.split('-') as [Machine['os'], Machine['cpu']]
  return { os, cpu }
}

export function tarballName(name: string, version: string): string {
  return `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`
}

export function wanted(): Wanted[] {
  const list: Wanted[] = []
  for (const kind of KIND_NAMES) {
    for (const platform of PLATFORMS) {
      const machine = machineOf(platform)
      list.push({
        name: platformPackage(kind, platform),
        role: 'platform',
        kind,
        platform,
        programs: programs(kind).map((program) => ({
          file: `bin/${exe(program, machine.os)}`,
          built: `${TARGETS[platform]}/${exe(program, machine.os)}`,
          machine,
          guest: false,
        })),
      })
    }
  }
  list.push({
    name: GUEST,
    role: 'guest',
    kind: 'acdev-vm',
    programs: GUEST_ARCHES.map((arch) => ({
      file: `bin/${guestProgram(arch)}`,
      built: `vm/${guestProgram(arch)}`,
      machine: { os: 'linux', cpu: arch === 'x86_64' ? 'x64' : 'arm64' },
      guest: true,
    })),
  })
  for (const kind of KIND_NAMES) list.push({ name: KINDS[kind].umbrella, role: 'umbrella', kind, programs: [] })
  list.push({ name: 'acde', role: 'acde', programs: [] })
  return list
}

export function pinned(kind: Kind, version: string): Record<string, string> {
  return Object.fromEntries(PLATFORMS.map((platform) => [platformPackage(kind, platform), version]))
}

export function manifest(pkg: Wanted, version: string): Record<string, unknown> {
  const common = { name: pkg.name, version, license: SELF.license, repository: REPOSITORY, publishConfig: { access: 'public' } }
  if (pkg.role === 'platform') {
    const { os, cpu } = machineOf(pkg.platform!)
    return {
      ...common,
      description: `${pkg.kind} (${KINDS[pkg.kind!].what}) for ${pkg.platform}, the binary acde starts`,
      os: [os],
      cpu: [cpu],
      preferUnplugged: true,
    }
  }
  if (pkg.role === 'guest') {
    return {
      ...common,
      description: `acdev-vm guest builds (${GUEST_ARCHES.join(', ')}, static musl) that acde installs into the VM`,
      preferUnplugged: true,
    }
  }
  if (pkg.role === 'umbrella') {
    return {
      ...common,
      description: `${pkg.kind} (${KINDS[pkg.kind!].what}): installs the build for this machine and exports its path and version`,
      type: 'module',
      exports: { '.': { types: './index.d.ts', default: './index.js' }, './package.json': './package.json' },
      ...(pkg.kind === 'acdev-vm' ? { dependencies: { [GUEST]: version } } : {}),
      optionalDependencies: pinned(pkg.kind!, version),
    }
  }
  throw new Error(`${pkg.name}: acde's package.json comes from dist.ts --npm`)
}

export function umbrellaSource(kind: Kind, version: string): { js: string; dts: string } {
  const lines = [
    "import { createRequire } from 'node:module'",
    "import { dirname, join } from 'node:path'",
    '',
    'const require = createRequire(import.meta.url)',
    `export const version = ${JSON.stringify(version)}`,
    'export const platform = `${process.platform}-${process.arch}`',
    "const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name)",
    'const root = (name) => {',
    '  try {',
    '    return dirname(require.resolve(`${name}/package.json`))',
    '  } catch {',
    '    return null',
    '  }',
    '}',
    `const host = root(${JSON.stringify(`${KINDS[kind].umbrella}-`)} + platform)`,
    `export const path = host === null ? null : join(host, 'bin', exe(${JSON.stringify(kind)}))`,
  ]
  const types = [
    'export declare const version: string',
    'export declare const platform: string',
    'export declare const path: string | null',
  ]
  if (kind === 'acdev-vm') {
    const arches = GUEST_ARCHES.map((arch) => `  ${arch}: guest === null ? null : join(guest, 'bin', ${JSON.stringify(guestProgram(arch))}),`)
    lines.push(
      `export const tool = host === null ? null : join(host, 'bin', exe(${JSON.stringify(programs(kind)[1])}))`,
      `const guest = root(${JSON.stringify(GUEST)})`,
      'export const guests = {',
      ...arches,
      '}',
    )
    types.push(
      'export declare const tool: string | null',
      `export declare const guests: { readonly ${GUEST_ARCHES.map((arch) => `${arch}: string | null`).join('; readonly ')} }`,
    )
  }
  lines.push('export default path', '')
  types.push('declare const binary: string | null', 'export default binary', '')
  return { js: lines.join('\n'), dts: types.join('\n') }
}

export function placeholder(program: Program, name: string): Uint8Array {
  const what = program.guest ? `the ${program.machine.cpu} guest` : program.built.split('/')[0]
  return new TextEncoder().encode([
    '#!/bin/sh',
    `echo "${PLACEHOLDER}: ${name} ${program.file} for ${what} is a placeholder from a release dry run, not a build" >&2`,
    'exit 1',
    '',
  ].join('\n'))
}

const text = (path: string, value: string, mode = 0o644): TarFile => ({ path: `package/${path}`, data: new TextEncoder().encode(value), mode })
const json = (path: string, value: unknown): TarFile => text(path, `${JSON.stringify(value, null, 2)}\n`)

export interface AssembleOptions {
  readonly version: string
  readonly built: string
  readonly acde: string
  readonly out: string
  readonly placeholders?: boolean
}

export interface Assembled {
  readonly name: string
  readonly file: string
  readonly bytes: number
  readonly placeholders: readonly string[]
}

export function assemble(options: AssembleOptions): Assembled[] {
  const { version, built, acde, out } = options
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`--version ${version}: x.y.z`)
  if (!existsSync(join(acde, 'package.json'))) throw new Error(`--acde ${acde}: no package.json (the directory dist.ts --npm writes)`)
  const list = wanted()
  const names = new Set(list.map((pkg) => tarballName(pkg.name, version)))
  if (existsSync(out)) {
    const strangers = readdirSync(out).filter((file) => !names.has(file))
    if (strangers.length > 0) throw new Error(`--out ${out} holds files that are not this release's packages: ${strangers.join(', ')}`)
  }
  mkdirSync(out, { recursive: true })
  const license = readFileSync(join(ROOT, 'npm', 'LICENSE'))
  const made: Assembled[] = []
  for (const pkg of list) {
    const files: TarFile[] = []
    const placeholders: string[] = []
    if (pkg.role === 'acde') {
      for (const entry of listFiles(acde)) {
        if (entry.link) throw new Error(`--acde ${acde}: ${entry.path} is a symbolic link`)
        files.push({ path: `package/${entry.path}`, data: readFileSync(entry.file), mode: entry.path === ACDE_BIN ? 0o755 : 0o644 })
      }
    } else {
      files.push(json('package.json', manifest(pkg, version)), { path: 'package/LICENSE', data: license, mode: 0o644 })
      if (pkg.role === 'umbrella') {
        const source = umbrellaSource(pkg.kind!, version)
        files.push(text('index.js', source.js), text('index.d.ts', source.dts))
      }
      for (const program of pkg.programs) {
        const from = join(built, program.built)
        if (existsSync(from)) {
          files.push({ path: `package/${program.file}`, data: readFileSync(from), mode: 0o755 })
        } else if (options.placeholders) {
          files.push({ path: `package/${program.file}`, data: placeholder(program, pkg.name), mode: 0o755 })
          placeholders.push(`${program.file} (no ${program.built} in --built)`)
        } else {
          throw new Error(`${pkg.name}: no ${from}${pkg.kind === 'acdev-vm' ? ' (acdev-vm is built once crates/acdev-vm exists, #21)' : ''}`)
        }
      }
    }
    const file = tarballName(pkg.name, version)
    const tgz = writeTgz(files)
    writeFileSync(join(out, file), tgz)
    made.push({ name: pkg.name, file, bytes: tgz.length, placeholders })
  }
  return made
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      built: { type: 'string' },
      acde: { type: 'string' },
      out: { type: 'string' },
      placeholders: { type: 'boolean', default: false },
    },
  })
  for (const option of ['version', 'built', 'acde', 'out'] as const) {
    if (!values[option]) {
      console.error(`npm-packages: --${option} is required
usage: bun scripts/release/npm-packages.ts --version X.Y.Z --built DIR --acde DIR --out DIR [--placeholders]
  --built         the build-target.sh output: <triple>/acdev-win[.exe], acdevtool[.exe], acdev-vm[.exe]; vm/acdev-vm-<arch>
  --acde          the acde package directory dist.ts --npm writes
  --placeholders  a dry run: a missing build becomes a labelled placeholder script, which the release guard refuses`)
      process.exit(2)
    }
  }
  try {
    const made = assemble({
      version: values.version!,
      built: resolve(values.built!),
      acde: resolve(values.acde!),
      out: resolve(values.out!),
      placeholders: values.placeholders,
    })
    for (const pkg of made) {
      console.log(`${pkg.file}  ${(pkg.bytes / 1e6).toFixed(1)} MB${pkg.placeholders.length > 0 ? `  PLACEHOLDER: ${pkg.placeholders.join(', ')}` : ''}`)
    }
  } catch (error) {
    console.error(`npm-packages: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
