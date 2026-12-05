import { dirname, join } from 'node:path'

const REGISTRY = 'registry+https://github.com/rust-lang/crates.io-index'

type Libacde = { name: 'libacde'; version: string; source: string; checksum: string; sdkCommit: string }
type Package = { name: string; version: string; source: string; manifest_path: string; metadata?: { ces?: { 'source-commit'?: string } } }
type Build = { target: string; acdevCommit: string; lockChecksum: string; runtimeChecksum: string; libacde: Libacde }

function output(args: string[]) {
  const result = Bun.spawnSync(args, { stderr: 'inherit' })
  if (result.exitCode !== 0) throw new Error(`${args.join(' ')} failed`)
  return result.stdout.toString().trim()
}

async function digest(path: string) {
  const hash = new Bun.CryptoHasher('sha256')
  for await (const chunk of Bun.file(path).stream()) hash.update(chunk)
  return hash.digest('hex')
}

const sha256 = (value: string) => /^[0-9a-f]{64}$/.test(value)
const runtime = (target: string) => join('built', target, target.endsWith('-windows-msvc') ? 'acdev.exe' : 'acdev')
const recordPath = (target: string) => join('built', target, 'libacde-source.json')

function valid(lib: Libacde) {
  return lib?.name === 'libacde' && /^1\.1\.1-ces\.[1-9][0-9]*$/.test(lib.version)
    && lib.source === REGISTRY && sha256(lib.checksum) && /^[0-9a-f]{40}$/.test(lib.sdkCommit)
}

async function record(target: string) {
  const graph: { packages: Package[] } =
    JSON.parse(output(['cargo', 'metadata', '--locked', '--format-version', '1', '--filter-platform', target]))
  const packages = graph.packages.filter((pkg) => pkg.name === 'libacde')
  if (packages.length !== 1) throw new Error(`${target}: expected one libacde in the Cargo build graph`)
  const pkg = packages[0]!
  const lock = Bun.TOML.parse(await Bun.file('Cargo.lock').text()) as { package: Libacde[] }
  const locked = lock.package.filter((entry) => entry.name === 'libacde')
  if (locked.length !== 1 || locked[0]!.version !== pkg.version || locked[0]!.source !== pkg.source) {
    throw new Error(`${target}: libacde resolution does not match the build lock`)
  }

  const libacde = {
    name: 'libacde' as const,
    version: pkg.version,
    source: pkg.source,
    checksum: locked[0]!.checksum,
    sdkCommit: output(['git', '-C', 'vendor/libacde-next', 'rev-parse', 'HEAD']),
  }
  if (!valid(libacde)) throw new Error(`${target}: libacde must be a pinned crates.io CES package`)
  const registered = (await fetch('https://index.crates.io/li/ba/libacde', { signal: AbortSignal.timeout(20_000) }))
  if (!registered.ok) throw new Error(`libacde crates.io index: HTTP ${registered.status}`)
  const entry = (await registered.text()).trim().split('\n').map((line) => JSON.parse(line))
    .find((row) => row.vers === libacde.version)
  if (entry?.yanked !== false || entry.cksum !== libacde.checksum) {
    throw new Error(`${target}: libacde is missing, yanked or differs from the crates.io index`)
  }

  const published = dirname(pkg.manifest_path)
  const vcsFile = Bun.file(join(published, '.cargo_vcs_info.json'))
  const vcs = await vcsFile.exists() ? (await vcsFile.json()).git : undefined
  const provenance = pkg.metadata?.ces?.['source-commit'] ?? vcs?.sha1
  const pin = output(['git', 'rev-parse', 'HEAD:vendor/libacde-next'])
  if (vcs?.dirty || (vcs?.sha1 && vcs.sha1 !== provenance) || provenance !== libacde.sdkCommit || pin !== libacde.sdkCommit
      || output(['git', '-C', 'vendor/libacde-next', 'status', '--porcelain', '--untracked-files=normal'])) {
    throw new Error(`${target}: packaged libacde and the checked-out SDK must come from the same clean Git commit`)
  }
  const sdk = 'vendor/libacde-next/acde-api/src'
  const packagedSdk = join(published, 'acde-api/src')
  const files = (path: string) => Array.from(new Bun.Glob('**/*').scanSync({ cwd: path, dot: true })).sort()
  const sdkFiles = files(sdk)
  if (sdkFiles.length === 0 || JSON.stringify(sdkFiles) !== JSON.stringify(files(packagedSdk))) {
    throw new Error(`${target}: the registry crate must contain the same SDK declaration files`)
  }
  for (const path of sdkFiles) {
    if (await digest(join(sdk, path)) !== await digest(join(packagedSdk, path))) {
      throw new Error(`${target}: SDK file differs from the registry crate: ${path}`)
    }
  }

  const build: Build = {
    target,
    acdevCommit: output(['git', 'rev-parse', 'HEAD']),
    lockChecksum: await digest('Cargo.lock'),
    runtimeChecksum: await digest(runtime(target)),
    libacde,
  }
  await Bun.write(recordPath(target), JSON.stringify(build, null, 2) + '\n')
}

async function attach(manifestPath: string, targets: string[]) {
  const manifest = await Bun.file(manifestPath).json()
  const builds: Build[] = []
  for (const target of targets) {
    const build: Build = await Bun.file(recordPath(target)).json()
    if (build.target !== target || build.acdevCommit !== manifest.commit || !sha256(build.lockChecksum)
        || !valid(build.libacde) || build.runtimeChecksum !== await digest(runtime(target))) {
      throw new Error(`${target}: build provenance is missing or does not match the packaged runtime`)
    }
    builds.push(build)
  }
  const libacde = builds[0]?.libacde
  if (!libacde || builds.some((item) => JSON.stringify(item.libacde) !== JSON.stringify(libacde))) {
    throw new Error('mixed libacde build sources in the CES matrix')
  }
  const artifacts: Record<string, string> = {}
  for (const target of targets) {
    const suffix = target.endsWith('-windows-msvc') ? 'gz' : target.includes('-linux-') ? 'zst' : 'xz'
    const archive = `acdevrt-${target}.tar.${suffix}`
    artifacts[archive] = await digest(join(dirname(manifestPath), manifest.version, archive))
  }
  await Bun.write(manifestPath, JSON.stringify({ ...manifest, libacde: { ...libacde, artifacts } }, null, 2) + '\n')
}

const [operation, subject, ...targets] = Bun.argv.slice(2)
if (operation === 'record' && subject && targets.length === 0) await record(subject)
else if (operation === 'attach' && subject && targets.length > 0) await attach(subject, targets)
else throw new Error('usage: ces-provenance.ts record TARGET | attach MANIFEST TARGET...')
