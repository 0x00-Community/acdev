import { compression } from '../../npm/scripts/shipped-rules.mjs'

const join = (...parts) => parts.join('/')

export async function checkRelease(values, io) {
  const { exists, readText, readDir, sha256, systemTar, makeScratch, mkdir, remove, listFiles, shipLeaks, baseUrl } = io
  const problems = []
  const dir = values.dir
  const version = values.version ?? ''

  function fail(message) {
    throw new Error(message)
  }

  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) fail(`--version ${version || '(missing)'}: x.y.z`)
  if (!exists(dir)) fail(`${dir}: no such directory`)

  const TARGETS = ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu', 'aarch64-apple-darwin', 'x86_64-apple-darwin', 'x86_64-pc-windows-msvc']
  const targets = values.targets.split(',').filter(Boolean)
  if (targets.length === 0) fail('--targets: the triples this release ships, comma-separated')
  for (const target of targets) if (!TARGETS.includes(target)) fail(`--targets: unknown target ${target} (one of ${TARGETS.join(', ')})`)
  const archives = [`acdev-${version}.tar.gz`]
  const windows = (target) => target.endsWith('-windows-msvc')
  const packed = (target) => (windows(target) ? '.tar.gz' : target.includes('-linux-') ? '.tar.zst' : '.tar.xz')
  const archive = (name, target) => `${name}-${target}${packed(target)}`
  const exe = (name, target) => (windows(target) ? `${name}.exe` : name)
  const runtimes = targets.map((target) => archive('acdevrt', target))
  const guest = `acdev-guest-${version}.tar.gz`
  const sdk = `acde-api-${version}.tar.gz`
  const checked = [...archives, ...runtimes, guest, sdk]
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
    const latest = readText(join(dir, 'latest')).trim()
    if (latest !== version) problems.push(`latest says ${latest}, the release is ${version}`)

    const manifest = JSON.parse(readText(join(dir, 'latest.json')))
    if (manifest.version !== version) problems.push(`latest.json says ${manifest.version}, the release is ${version}`)
    if (manifest.tag !== `v${version}`) problems.push(`latest.json: tag ${manifest.tag}, not v${version}`)
    if (!/^[0-9a-f]{40}$/.test(manifest.commit ?? '')) problems.push(`latest.json: commit ${manifest.commit} is not a full sha`)
    const base = `${baseUrl}/${version}/`
    if (manifest.base !== base) problems.push(`latest.json: base ${manifest.base}, not ${base}`)
    const shipped = readDir(join(dir, version)).sort()
    if (JSON.stringify([...(manifest.files ?? [])].sort()) !== JSON.stringify(shipped)) {
      problems.push('latest.json does not list exactly the files of the version directory')
    }
    const installers = manifest.installers ?? {}
    if (JSON.stringify(Object.keys(installers).sort()) !== JSON.stringify(['install.ps1', 'install.sh'])) {
      problems.push('latest.json: installers must give the SHA-256 of install.sh and install.ps1, and nothing else')
    } else {
      for (const name of ['install.sh', 'install.ps1']) {
        if (installers[name] !== await sha256(join(dir, name))) problems.push(`latest.json: installers gives a SHA-256 for ${name} that is not the file's`)
      }
    }

    const sums = readText(join(dir, version, 'SHA256SUMS')).split('\n').filter(Boolean)
    const listed = new Map()
    for (const line of sums) {
      const match = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line)
      if (!match) problems.push(`SHA256SUMS: unreadable line ${JSON.stringify(line)}`)
      else listed.set(match[2], match[1])
    }
    for (const file of checked) {
      const path = join(dir, version, file)
      const hash = await sha256(path)
      if (listed.get(file) !== hash) problems.push(`${file}: not the checksum SHA256SUMS lists`)
    }
    if (listed.size !== checked.length) {
      problems.push(`SHA256SUMS lists ${listed.size} files, expected ${checked.length}`)
    }
    const programs = (archive, wanted) => {
      const listing = systemTar([...compression(archive), '-tvf', join(dir, version, archive)])
      const rows = listing.status === 0 ? listing.stdout.split('\n').filter(Boolean) : []
      const plain = rows.every((row) => row[0] === '-')
      const names = rows.map((row) => row.split(/\s+/).at(-1)).sort()
      if (!plain || JSON.stringify(names) !== JSON.stringify([...wanted].sort())) {
        problems.push(`${archive}: not exactly the files ${wanted.join(', ')}`)
      }
    }
    for (const [index, runtime] of runtimes.entries()) programs(runtime, [exe('acde', targets[index]), exe('acdev', targets[index])])
    programs(guest, ['guest/x86_64/acdev', 'guest/aarch64/acdev'])
    const sdkNames = systemTar(['-tzf', join(dir, version, sdk)])
    const sdkList = sdkNames.status === 0 ? sdkNames.stdout.split('\n').filter(Boolean) : []
    if (!sdkList.includes('package/package.json')) problems.push(`${sdk}: no package/package.json`)
    for (const name of sdkList) if (name !== 'package' && !name.startsWith('package/')) problems.push(`${sdk}: entry ${name} outside package/`)

    const scratch = makeScratch()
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
        const before = problems.length
        if (rows.length !== names.length) problems.push(`${archive}: listings disagree`)
        rows.forEach((row, index) => {
          const type = row[0]
          if (type !== '-' && type !== 'd') problems.push(`${archive}: ${type === 'l' ? 'symbolic link' : type} entry ${names[index]}`)
        })
        for (const name of names) {
          if (name.startsWith('/') || name.split('/').includes('..')) problems.push(`${archive}: unsafe entry ${name}`)
          if (name !== top && !name.startsWith(`${top}/`)) problems.push(`${archive}: entry ${name} outside ${top}/`)
        }
        if (problems.length !== before) continue
        const target = join(scratch, String(index))
        mkdir(target)
        const extracted = systemTar(['-xzf', file, '-C', target, '--no-same-owner'])
        if (extracted.status !== 0) {
          problems.push(`${archive}: cannot be unpacked`)
          continue
        }
        const leaks = shipLeaks(join(target, top))
        for (const leak of leaks) problems.push(`${archive}: ${leak}`)
      }
    } finally {
      remove(scratch)
    }
  }

  if (problems.length > 0) {
    fail([`${problems.length} problem${problems.length === 1 ? '' : 's'}`, ...problems.map(problem => `  ${problem}`)].join('\n'))
  }
  return 'release guard: the CLI archive, the acde runtime builds, the static guest CLI, the SDK, SHA256SUMS, '
    + 'latest, latest.json, '
    + 'the installers and install.md are listed'
}
