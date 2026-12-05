import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { npmProblems } from './npm-guard.ts'
import { tarballName, wanted } from './npm-packages.ts'

export const PUBLIC_REGISTRY = 'https://registry.npmjs.org'

export interface PublishOptions {
  readonly dir: string
  readonly version: string
  readonly registry: string
  readonly userconfig?: string
  readonly npm?: string
  readonly dryRun?: boolean
  readonly allowPlaceholders?: boolean
  readonly readBackTries?: number
  readonly readBackDelayMs?: number
  readonly log?: (line: string) => void
}

export class PublishError extends Error {}

export function integrity(data: Uint8Array): string {
  return `sha512-${createHash('sha512').update(data).digest('base64')}`
}

export function tagOf(version: string): string {
  return version.includes('-') ? 'next' : 'latest'
}

async function published(registry: string, name: string, version: string): Promise<string | null> {
  const response = await fetch(`${registry}/${name.replace('/', '%2f')}`, { headers: { accept: 'application/json' } })
  if (response.status === 404) return null
  if (!response.ok) throw new PublishError(`${name}: the registry answered ${response.status} ${response.statusText}`)
  const body = (await response.json()) as { versions?: Record<string, { dist?: { integrity?: string } }> }
  const entry = body.versions?.[version]
  if (entry === undefined) return null
  return entry.dist?.integrity ?? ''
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

export async function publish(options: PublishOptions): Promise<string[]> {
  const log = options.log ?? ((line: string) => console.log(line))
  const registry = options.registry.replace(/\/+$/, '')
  if (!/^https?:\/\//.test(registry)) throw new PublishError(`--registry ${options.registry}: an http(s) URL`)
  if (!options.dryRun && (options.userconfig === undefined || !existsSync(options.userconfig))) {
    throw new PublishError('--userconfig: the npmrc holding the token for --registry (no fallback to ~/.npmrc)')
  }
  if (options.allowPlaceholders && !options.dryRun && registry === PUBLIC_REGISTRY) {
    throw new PublishError(`placeholders never go to ${PUBLIC_REGISTRY}`)
  }
  const guard = npmProblems(options.dir, options.version, { allowPlaceholders: options.allowPlaceholders })
  if (guard.problems.length > 0) throw new PublishError(`the release guard refuses these packages:\n  ${guard.problems.join('\n  ')}`)
  for (const placeholder of guard.placeholders) log(`PLACEHOLDER (not a build): ${placeholder}`)
  const tag = tagOf(options.version)
  const done: string[] = []
  for (const pkg of wanted()) {
    const file = join(options.dir, tarballName(pkg.name, options.version))
    const local = integrity(readFileSync(file))
    const remote = await published(registry, pkg.name, options.version)
    const spec = `${pkg.name}@${options.version}`
    if (remote !== null) {
      if (remote !== local) {
        throw new PublishError(`${spec} is already published with another tarball; a published version cannot change, release a new version`)
      }
      log(`${spec}: already published, same tarball`)
      done.push(spec)
      continue
    }
    if (options.dryRun) {
      log(`${spec}: would publish ${file} to ${registry} (tag ${tag})`)
      done.push(spec)
      continue
    }
    const args = ['publish', file, '--registry', `${registry}/`, '--userconfig', options.userconfig!, '--access', 'public', '--tag', tag]
    const run = await npm(options.npm ?? 'npm', args)
    if (run.code !== 0) {
      const tail = run.output.trim().split('\n').slice(-20).join('\n')
      throw new PublishError(`npm publish ${spec} failed (${run.error ?? `exit ${run.code}`}):\n${tail}`)
    }
    let seen: string | null = null
    for (let attempt = 0; attempt < (options.readBackTries ?? 10); attempt++) {
      seen = await published(registry, pkg.name, options.version)
      if (seen !== null) break
      await new Promise((done) => setTimeout(done, options.readBackDelayMs ?? 3000))
    }
    if (seen !== local) throw new PublishError(`${spec}: the registry ${seen === null ? 'does not list it' : 'holds another tarball'} after publishing`)
    log(`${spec}: published (tag ${tag})`)
    done.push(spec)
  }
  return done
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string' },
      version: { type: 'string' },
      registry: { type: 'string' },
      userconfig: { type: 'string' },
      npm: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'allow-placeholders': { type: 'boolean', default: false },
    },
  })
  if (!values.dir || !values.version || !values.registry) {
    console.error(`usage: bun scripts/release/npm-publish.ts --dir DIR --version X.Y.Z --registry URL [--userconfig NPMRC] [--npm PATH] [--dry-run] [--allow-placeholders]
  publishes the platform and guest packages, then both umbrella packages, then acde; a version already
  published with the same tarball is skipped, with another tarball refused. --dry-run publishes nothing.`)
    process.exit(2)
  }
  try {
    const done = await publish({
      dir: resolve(values.dir),
      version: values.version,
      registry: values.registry,
      userconfig: values.userconfig === undefined ? undefined : resolve(values.userconfig),
      npm: values.npm,
      dryRun: values['dry-run'],
      allowPlaceholders: values['allow-placeholders'],
    })
    console.log(`npm-publish: ${done.length} packages at ${values.version}${values['dry-run'] ? ' (dry run, nothing published)' : ''}`)
  } catch (error) {
    console.error(`npm-publish: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
