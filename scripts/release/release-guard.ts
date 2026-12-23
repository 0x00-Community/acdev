import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { compression, listFiles, shipLeaks, systemTar } from '../../npm/scripts/shipped.ts'
import { Pkgs } from '../../npm/src/pkgs.ts'

const { values } = parseArgs({
  options: {
    dir: { type: 'string', default: 'out' },
    ces: { type: 'boolean', default: false },
    version: { type: 'string' },
    targets: { type: 'string', default: '' },
  },
})

const problems: string[] = []
const dir = resolve(values.dir!)
const version = values.version ?? ''

function fail(message: string): never {
  console.error(`release guard: ${message}`)
  process.exit(1)
}

function lines(text: string): string[] {
  return text.split('\n').map((line) => line.replace(/\r$/, '')).filter(Boolean)
}

if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) fail(`--version ${version || '(missing)'}: x.y.z`)
if (values.ces && !/^1\.2\.3-ces\.[1-9][0-9]*$/.test(version)) fail('expected a CES prerelease version')
if (!existsSync(dir)) fail(`${dir}: no such directory`)

const TARGETS = ['x86_64-unknown-linux-gnu', 'aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc']
if (values.ces) TARGETS.push('aarch64-unknown-linux-gnu')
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
    installers?: Record<string, string>
    libacde?: Record<string, unknown> & { artifacts?: Record<string, string> }
  }
  if (manifest.version !== version) problems.push(`latest.json says ${manifest.version}, the release is ${version}`)
  const tag = values.ces ? `ces-${version.slice('1.2.3-ces.'.length)}` : `v${version}`
  if (manifest.tag !== tag) problems.push(`latest.json: tag ${manifest.tag}, not ${tag}`)
  if (!/^[0-9a-f]{40}$/.test(manifest.commit ?? '')) problems.push(`latest.json: commit ${manifest.commit} is not a full sha`)
  const base = `${values.ces ? `${Pkgs.BASE}/ces/acdev/${tag}` : `${Pkgs.ACDEV}/${version}`}/`
  if (manifest.base !== base) problems.push(`latest.json: base ${manifest.base}, not ${base}`)
  const installers = ['install.sh', 'install.ps1']
  if (JSON.stringify(Object.keys(manifest.installers ?? {}).sort()) !== JSON.stringify([...installers].sort())) {
    problems.push(`latest.json: installers names not exactly ${installers.join(' and ')}`)
  }
  for (const file of installers) {
    const hash = createHash('sha256').update(readFileSync(join(dir, file))).digest('hex')
    if (manifest.installers?.[file] !== hash) problems.push(`${file}: not the checksum latest.json's installers names`)
  }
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
    const rows = listing.status === 0 ? lines(listing.stdout) : []
    const plain = rows.every((row) => row[0] === '-')
    const names = rows.map((row) => row.split(/\s+/).at(-1)).sort()
    if (!plain || JSON.stringify(names) !== JSON.stringify([...wanted].sort())) {
      problems.push(`${archive}: not exactly the files ${wanted.join(', ')}`)
    }
  }
  const libacde = manifest.libacde
  if (values.ces && JSON.stringify(Object.keys(libacde?.artifacts ?? {}).sort()) !== JSON.stringify([...runtimes].sort())) {
    problems.push('latest.json: libacde.artifacts does not identify every CES runtime')
  }
  const identity = ['name', 'version', 'source', 'checksum', 'sdkCommit']
  for (const [index, runtime] of runtimes.entries()) {
    const members = [exe('acdev', targets[index]!)]
    if (!values.ces) {
      programs(runtime, members)
      continue
    }
    programs(runtime, [...members, 'libacde.json'])
    if (libacde?.artifacts?.[runtime] !== listed.get(runtime)) {
      problems.push(`${runtime}: libacde provenance is attached to a different archive checksum`)
    }
    const embedded = systemTar([...compression(runtime), '-xOf', join(dir, version, runtime), 'libacde.json'])
    try {
      if (embedded.status !== 0) throw new Error()
      const actual = JSON.parse(embedded.stdout)
      if (identity.some((key) => typeof actual[key] !== 'string' || actual[key] !== libacde?.[key])) throw new Error()
    } catch {
      problems.push(`${runtime}: embedded libacde provenance does not match latest.json`)
    }
  }
  programs(guest, ['acdevd-x86_64', 'acdevd-aarch64', 'acdev-agent-x86_64', 'acdev-agent-aarch64'])
  for (const tool of tools) programs(tool.file, tool.programs)
  const sdkNames = systemTar(['-tzf', join(dir, version, sdk)])
  const sdkList = sdkNames.status === 0 ? lines(sdkNames.stdout) : []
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
      const rows = lines(verbose.stdout)
      const names = lines(plain.stdout)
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

if (problems.length > 0) {
  console.error(`release guard: ${problems.length} problem${problems.length === 1 ? '' : 's'}`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log('release guard: the CLI archive, the acdev runtime builds, the guest daemons, acdevtool, the SDK, SHA256SUMS, '
  + 'latest, latest.json, '
  + 'the installers and install.md are listed')
