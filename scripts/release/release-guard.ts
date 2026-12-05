import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { compression, listFiles, shipLeaks, systemTar } from '../../npm/scripts/shipped.ts'
import { Pkgs } from '../../npm/src/pkgs.ts'
import { npmProblems } from './npm-guard.ts'

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    version: { type: 'string' },
    targets: { type: 'string', default: '' },
    npm: { type: 'string' },
    'allow-placeholders': { type: 'boolean', default: false },
  },
})

const problems: string[] = []
const version = values.version ?? ''
const passed: string[] = []

function fail(message: string): never {
  console.error(`release guard: ${message}`)
  process.exit(1)
}

function finish(): never {
  if (problems.length > 0) {
    console.error(`release guard: ${problems.length} problem${problems.length === 1 ? '' : 's'}`)
    for (const problem of problems) console.error(`  ${problem}`)
    process.exit(1)
  }
  for (const line of passed) console.log(`release guard: ${line}`)
  process.exit(0)
}

if (values.dir === undefined && values.npm === undefined) fail('--dir (the dist.ts release directory) or --npm (the npm package tarballs), or both')
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) fail(`--version ${version || '(missing)'}: x.y.z`)
if (values.npm !== undefined) {
  const npm = npmProblems(resolve(values.npm), version, { allowPlaceholders: values['allow-placeholders'] })
  problems.push(...npm.problems.map((problem) => `npm: ${problem}`))
  for (const placeholder of npm.placeholders) console.warn(`release guard: PLACEHOLDER (dry run only): ${placeholder}`)
  passed.push(`npm: ${npm.checked} packages at ${version}: acde, both umbrella packages, acdev-win and acdev-vm for every platform, the guest builds`)
}
if (values.dir === undefined) finish()
const dir = resolve(values.dir)
if (!existsSync(dir)) fail(`${dir}: no such directory`)

const TARGETS = ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu', 'aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc']
const targets = values.targets!.split(',').filter(Boolean)
if (targets.length === 0) fail('--targets: the triples this release ships, comma-separated')
for (const target of targets) if (!TARGETS.includes(target)) fail(`--targets: unknown target ${target} (one of ${TARGETS.join(', ')})`)
const archives = [`acdev-${version}.tar.gz`]
const windows = (target: string) => target.endsWith('-windows-msvc')
const packed = (target: string) => (windows(target) ? '.tar.gz' : target.includes('-linux-') ? '.tar.zst' : '.tar.xz')
const archive = (name: string, target: string) => `${name}-${target}${packed(target)}`
const exe = (name: string, target: string) => (windows(target) ? `${name}.exe` : name)
const runtimes = targets.map((target) => archive('acdevrt', target))
const guest = `acdev-guest-${version}.tar.gz`
const tools = targets.map((target) => ({ file: archive('acdevtools', target), programs: [exe('acdevtool', target)] }))
const sdk = `acde-api-${version}.tar.gz`
const checked = [...archives, ...runtimes, guest, ...tools.map((tool) => tool.file), sdk]
const allowed = new Set([
  'latest',
  'latest.json',
  'install.sh',
  'install.ps1',
  'install.md',
  `${version}/SHA256SUMS`,
  ...checked.map((file) => `${version}/${file}`),
])

const present = listFiles(dir)
for (const entry of present) {
  if (entry.link) problems.push(`${entry.path}: symbolic link in the release`)
  else if (!allowed.has(entry.path)) problems.push(`${entry.path}: not on the allow-list`)
}
for (const path of allowed) {
  if (!present.some((entry) => entry.path === path)) problems.push(`${path}: missing from the release`)
}

if (problems.length === 0) {
  const latest = readFileSync(join(dir, 'latest'), 'utf8').trim()
  if (latest !== version) problems.push(`latest says ${latest}, the release is ${version}`)

  const manifest = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8')) as {
    version?: string
    tag?: string
    commit?: string
    sdk?: string
    base?: string
    files?: string[]
  }
  if (manifest.version !== version) problems.push(`latest.json says ${manifest.version}, the release is ${version}`)
  if (manifest.tag !== `v${version}`) problems.push(`latest.json: tag ${manifest.tag}, not v${version}`)
  if (!/^[0-9a-f]{40}$/.test(manifest.commit ?? '')) problems.push(`latest.json: commit ${manifest.commit} is not a full sha`)
  const base = `${Pkgs.ACDEV}/${version}/`
  if (manifest.base !== base) problems.push(`latest.json: base ${manifest.base}, not ${base}`)
  const shipped = readdirSync(join(dir, version)).sort()
  if (JSON.stringify([...(manifest.files ?? [])].sort()) !== JSON.stringify(shipped)) {
    problems.push('latest.json does not list exactly the files of the version directory')
  }

  const sums = readFileSync(join(dir, version, 'SHA256SUMS'), 'utf8').split('\n').filter(Boolean)
  const listed = new Map<string, string>()
  for (const line of sums) {
    const match = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line)
    if (!match) problems.push(`SHA256SUMS: unreadable line ${JSON.stringify(line)}`)
    else listed.set(match[2]!, match[1]!)
  }
  for (const file of checked) {
    const path = join(dir, version, file)
    const hash = createHash('sha256').update(readFileSync(path)).digest('hex')
    if (listed.get(file) !== hash) problems.push(`${file}: not the checksum SHA256SUMS lists`)
  }
  if (listed.size !== checked.length) {
    problems.push(`SHA256SUMS lists ${listed.size} files, expected ${checked.length}`)
  }
  const programs = (archive: string, wanted: string[]) => {
    const listing = systemTar([...compression(archive), '-tvf', join(dir, version, archive)])
    const rows = listing.status === 0 ? listing.stdout.split('\n').filter(Boolean) : []
    const plain = rows.every((row) => row[0] === '-')
    const names = rows.map((row) => row.split(/\s+/).at(-1)).sort()
    if (!plain || JSON.stringify(names) !== JSON.stringify([...wanted].sort())) {
      problems.push(`${archive}: not exactly the files ${wanted.join(', ')}`)
    }
  }
  for (const [index, runtime] of runtimes.entries()) programs(runtime, [exe('acdev-win', targets[index]!)])
  programs(guest, ['acdevd-x86_64', 'acdevd-aarch64', 'acdev-agent-x86_64', 'acdev-agent-aarch64'])
  for (const tool of tools) programs(tool.file, tool.programs)
  const sdkNames = systemTar(['-tzf', join(dir, version, sdk)])
  const sdkList = sdkNames.status === 0 ? sdkNames.stdout.split('\n').filter(Boolean) : []
  if (!sdkList.includes('package/package.json')) problems.push(`${sdk}: no package/package.json`)
  for (const name of sdkList) if (name !== 'package' && !name.startsWith('package/')) problems.push(`${sdk}: entry ${name} outside package/`)

  const scratch = mkdtempSync(join(tmpdir(), 'acde-release-guard-'))
  try {
    for (const [index, archive] of archives.entries()) {
      const top = archive.replace(/\.tar\.gz$/, '')
      const file = join(dir, version, archive)
      const verbose = systemTar(['-tvzf', file])
      const plain = systemTar(['-tzf', file])
      if (verbose.status !== 0 || plain.status !== 0) {
        problems.push(`${archive}: cannot be listed`)
        continue
      }
      const rows = verbose.stdout.split('\n').filter(Boolean)
      const names = plain.stdout.split('\n').filter(Boolean)
      if (rows.length !== names.length) problems.push(`${archive}: listings disagree`)
      rows.forEach((row, index) => {
        const type = row[0]
        if (type !== '-' && type !== 'd') problems.push(`${archive}: ${type} entry ${names[index]}`)
      })
      for (const name of names) {
        if (name.startsWith('/') || name.split('/').includes('..')) problems.push(`${archive}: unsafe entry ${name}`)
        if (name !== top && !name.startsWith(`${top}/`)) problems.push(`${archive}: entry ${name} outside ${top}/`)
      }
      const target = join(scratch, String(index))
      mkdirSync(target, { recursive: true })
      const extracted = systemTar(['-xzf', file, '-C', target, '--no-same-owner'])
      if (extracted.status !== 0) {
        problems.push(`${archive}: cannot be unpacked`)
        continue
      }
      const leaks = shipLeaks(join(target, top))
      for (const leak of leaks) problems.push(`${archive}: ${leak}`)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

passed.push('the CLI archive, the acdev runtime builds, the guest daemons, acdevtool, the SDK, SHA256SUMS, '
  + 'latest, latest.json, '
  + 'the installers and install.md are listed')
finish()
