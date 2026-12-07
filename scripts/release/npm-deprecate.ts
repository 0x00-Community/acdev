import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { platformPackage } from '../../npm/src/binaries/kinds.ts'
import { PUBLIC_REGISTRY } from './npm-publish.ts'

export const OLD_PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'win32-x64'] as const

export interface Retired {
  readonly name: string
  readonly below: string | null
  readonly replacements: readonly string[]
  readonly message: string
}

export interface DeprecateOptions {
  readonly registry: string
  readonly userconfig?: string
  readonly npm?: string
  readonly otp?: string
  readonly dryRun?: boolean
  readonly readBackTries?: number
  readonly readBackDelayMs?: number
  readonly log?: (line: string) => void
}

export class DeprecateError extends Error {}

type Versions = Record<string, { deprecated?: string }>

function cli(name: string, below: string | null): Retired {
  return {
    name,
    below,
    replacements: ['acde'],
    message: `Replaced by the npm package acde. Its acde command clashes with this one: npm uninstall -g ${name}, then npm install -g acde (or run npx acde).`,
  }
}

function binaries(name: string, platform: string, vm: boolean): Retired {
  const win = platformPackage('acdev-win', platform)
  const replaced = vm ? `${win} (window emulator) and ${platformPackage('acdev-vm', platform)} (VM emulator)` : win
  return {
    name,
    below: null,
    replacements: ['acde', win, ...(vm ? [platformPackage('acdev-vm', platform)] : [])],
    message: `Replaced by ${replaced}. Install the npm package acde (npm install -g acde); it brings the window emulator for this machine.`,
  }
}

export function retired(): Retired[] {
  return [
    cli('@dopame/acdev', null),
    ...OLD_PLATFORMS.map((platform) => binaries(`@dopame/acdev-${platform}`, platform, true)),
    cli('@dopame/acde', '1.3.0'),
    ...OLD_PLATFORMS.map((platform) => binaries(`@dopame/acde-${platform}`, platform, false)),
  ]
}

export function spec(old: Retired): string {
  return `${old.name}@${old.below === null ? '*' : `<${old.below}`}`
}

function core(version: string): { readonly numbers: readonly number[]; readonly pre: boolean } {
  const match = /^(\d+)\.(\d+)\.(\d+)(-[^+]*)?(?:\+.*)?$/.exec(version)
  if (match === null) throw new DeprecateError(`${version}: not a version`)
  return { numbers: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] !== undefined }
}

export function isBelow(version: string, limit: string): boolean {
  const a = core(version)
  const b = core(limit)
  for (let i = 0; i < 3; i++) if (a.numbers[i] !== b.numbers[i]) return a.numbers[i]! < b.numbers[i]!
  return a.pre && !b.pre
}

export function covered(old: Retired, versions: readonly string[]): string[] {
  return versions.filter((version) => old.below === null || isBelow(version, old.below))
}

async function versionsOf(registry: string, name: string): Promise<Versions | null> {
  const response = await fetch(`${registry}/${name.replace('/', '%2f')}`, { headers: { accept: 'application/json' } })
  if (response.status === 404) return null
  if (!response.ok) throw new DeprecateError(`${name}: the registry answered ${response.status} ${response.statusText}`)
  const body = (await response.json()) as { versions?: Versions }
  return body.versions ?? {}
}

function npm(command: string, args: string[]): Promise<{ code: number | null; output: string; error?: string }> {
  return new Promise((done) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.on('error', (error) => done({ code: null, output, error: error.message }))
    child.on('close', (code) => done({ code, output }))
  })
}

function quoted(text: string): string {
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`
}

export function command(old: Retired, registry = PUBLIC_REGISTRY): string {
  return ['npm', 'deprecate', spec(old), old.message, '--registry', `${registry}/`].map(quoted).join(' ')
}

export async function deprecate(options: DeprecateOptions): Promise<string[]> {
  const log = options.log ?? ((line: string) => console.log(line))
  const registry = options.registry.replace(/\/+$/, '')
  if (!/^https?:\/\//.test(registry)) throw new DeprecateError(`--registry ${options.registry}: an http(s) URL`)
  if (!options.dryRun && (options.userconfig === undefined || !existsSync(options.userconfig))) {
    throw new DeprecateError('--userconfig: the npmrc holding the token for --registry (no fallback to ~/.npmrc)')
  }
  const all = retired()
  const wanted = [...new Set(all.flatMap((old) => old.replacements))]
  const missing: string[] = []
  for (const name of wanted) {
    const versions = await versionsOf(registry, name)
    if (versions === null || Object.keys(versions).length === 0) missing.push(name)
  }
  if (missing.length > 0) {
    const why = `the new packages are not published yet: ${missing.join(', ')}`
    if (!options.dryRun) throw new DeprecateError(`${why}; publish them first (npm-publish.ts), then deprecate the old ones`)
    log(`not yet: ${why}`)
  }
  const done: string[] = []
  for (const old of all) {
    const versions = await versionsOf(registry, old.name)
    const hit = versions === null ? [] : covered(old, Object.keys(versions))
    if (versions === null || hit.length === 0) {
      log(`${spec(old)}: ${versions === null ? 'not on the registry' : 'no version in range'}, nothing to deprecate`)
      continue
    }
    if (hit.every((version) => versions[version]?.deprecated === old.message)) {
      log(`${spec(old)}: already deprecated (${hit.join(', ')})`)
      done.push(spec(old))
      continue
    }
    if (options.dryRun) {
      log(`${spec(old)}: would deprecate ${hit.join(', ')}: ${command(old, registry)}`)
      done.push(spec(old))
      continue
    }
    const args = ['deprecate', spec(old), old.message, '--registry', `${registry}/`, '--userconfig', options.userconfig!]
    if (options.otp) args.push('--otp', options.otp)
    const run = await npm(options.npm ?? 'npm', args)
    if (run.code !== 0) {
      const tail = run.output.trim().split('\n').slice(-20).join('\n')
      throw new DeprecateError(`npm deprecate ${spec(old)} failed (${run.error ?? `exit ${run.code}`}):\n${tail}`)
    }
    let left = hit
    for (let attempt = 0; attempt < (options.readBackTries ?? 10) && left.length > 0; attempt++) {
      if (attempt > 0) await new Promise((wait) => setTimeout(wait, options.readBackDelayMs ?? 3000))
      const seen = (await versionsOf(registry, old.name)) ?? {}
      left = hit.filter((version) => seen[version]?.deprecated !== old.message)
    }
    if (left.length > 0) throw new DeprecateError(`${spec(old)}: the registry does not show the message on ${left.join(', ')} after deprecating`)
    log(`${spec(old)}: deprecated ${hit.join(', ')}`)
    done.push(spec(old))
  }
  return done
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      registry: { type: 'string', default: PUBLIC_REGISTRY },
      userconfig: { type: 'string' },
      npm: { type: 'string' },
      otp: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      print: { type: 'boolean', default: false },
    },
  })
  if (values.print) {
    for (const old of retired()) console.log(command(old, values.registry))
    process.exit(0)
  }
  if (!values['dry-run'] && !values.userconfig) {
    console.error(`usage: bun scripts/release/npm-deprecate.ts --userconfig NPMRC [--registry URL] [--npm PATH] [--otp CODE]
       bun scripts/release/npm-deprecate.ts --dry-run [--registry URL]
       bun scripts/release/npm-deprecate.ts --print [--registry URL]
  marks the old @dopame/acdev*, @dopame/acde and @dopame/acde-<platform> packages deprecated, each message naming
  what replaces it; refuses until acde and the acdev-win / acdev-vm platform packages are on the registry, and reads
  every message back. --dry-run deprecates nothing; --print prints the npm deprecate commands it runs.`)
    process.exit(2)
  }
  try {
    const done = await deprecate({
      registry: values.registry,
      userconfig: values.userconfig === undefined ? undefined : resolve(values.userconfig),
      npm: values.npm,
      otp: values.otp,
      dryRun: values['dry-run'],
    })
    console.log(`npm-deprecate: ${done.length} packages${values['dry-run'] ? ' (dry run, nothing deprecated)' : ''}`)
  } catch (error) {
    console.error(`npm-deprecate: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
