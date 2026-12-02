const sys = globalThis.acde_sys
const host = globalThis.acde_host
const [mode = 'install', dir = '.', target = '', offline = '', ...extra] = sys.argv
const env = sys.env()

function cachePath() {
  if (env.ACDE_PACKAGE_CACHE) return env.ACDE_PACKAGE_CACHE
  if (sys.platform === 'win32') return `${env.LOCALAPPDATA || sys.homedir()}/acde/npm`
  return `${env.XDG_CACHE_HOME || `${sys.homedir()}/.cache`}/acde/npm`
}

function privateDir(path) {
  if (sys.platform === 'win32') sys.mkdir(path, false)
  else sys.privateDir(path)
}

function run(program, ...args) {
  const { status, stdout, stderr } = sys.run([program, ...args], 180_000)
  if (status !== 0) throw new Error(`${program}: ${stderr.trim() || `exit ${status}`}`)
  return stdout.trim()
}

function packages(lock, wanted) {
  const parsed = JSON.parse(lock)
  if (parsed.version !== 1 || parsed.registry !== 'https://registry.npmjs.org' || (wanted && !Object.hasOwn(parsed.packages, wanted))) {
    throw new Error('unsupported acde.lock format, registry or esbuild target')
  }
  const pins = []
  for (const [name, { version, integrity }] of Object.entries(parsed.packages)) {
    if (name.startsWith('@esbuild/') && name !== wanted) continue
    if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)
      || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(version) || !/^sha512-[a-z0-9+/]{86}==$/i.test(integrity)) {
      throw new Error(`unrecognized package pin: ${name}`)
    }
    pins.push({ name, version, integrity })
  }
  return pins
}

function installed(path, integrity) {
  const marker = `${path}/.acdev-integrity`
  return sys.exists(marker) && sys.readText(marker).trim() === integrity
}

function extract(archive, dest) {
  const entries = run('tar', '-tzf', archive).split('\n')
  const types = run('tar', '-tvzf', archive).split('\n')
  if (entries.length !== types.length || types.some((entry) => !entry.startsWith('-') && !entry.startsWith('d'))) {
    throw new Error('package archive may contain only regular files and directories')
  }
  for (const name of entries) {
    const path = name.replace(/\/$/, '')
    const parts = path.split('/')
    if (parts[0] !== 'package' || path.includes('\\') || parts.some((part) => part === '..' || part === '.' || !part)) {
      throw new Error(`unsupported package archive path: ${name}`)
    }
  }
  sys.mkdir(dest)
  run('tar', '-xzf', archive, '--no-same-owner', '--no-same-permissions', '--strip-components=1', '-C', dest)
}

function seal(path) {
  for (const name of sys.readDir(path)) {
    const child = `${path}/${name}`
    const info = sys.stat(child)
    if (!info || info.isSymbolicLink) throw new Error(`unsupported archive entry: ${name}`)
    if (info.isDirectory) seal(child)
    else if (info.isFile) sys.chmod(child, info.mode & 0o555)
    else throw new Error(`unsupported archive entry: ${name}`)
  }
}

async function download(cache, pin) {
  const { name, version, integrity } = pin
  const key = integrity.slice(7).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  const path = `${cache}/${key}`
  if (installed(path, integrity)) return { path, fetched: false }
  if (offline) throw new Error(`${name}@${version} is missing from the shared cache (--offline)`)

  const scratch = `${cache}/.stage-${host.randomUUID()}`
  privateDir(scratch)
  try {
    const archive = `${scratch}/package.tgz`
    const unpacked = `${scratch}/unpacked`
    const tail = name.split('/').at(-1)
    const url = `https://registry.npmjs.org/${name}/-/${tail}-${version}.tgz`
    run('curl', '--disable', '--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--proto-redir', '=https', '--output', archive, url)
    const digest = await host.digest('SHA-512', sys.readFile(archive))
    if (`sha512-${new Uint8Array(digest).toBase64()}` !== integrity) throw new Error(`${name}: archive integrity mismatch`)
    extract(archive, unpacked)
    sys.writeFile(`${unpacked}/.acdev-integrity`, `${integrity}\n`)
    if (sys.platform !== 'win32') seal(unpacked)
    try {
      sys.rename(unpacked, path)
    } catch (error) {
      if (!installed(path, integrity)) throw error
    }
    return { path, fetched: true }
  } finally {
    sys.remove(scratch, true)
  }
}

function importPackage(source, dest) {
  if (sys.platform === 'win32') {
    const { status, stderr, stdout } = sys.run(['robocopy', source, dest, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:0', '/W:0'], 180_000)
    if (status === null || status >= 8) throw new Error(`robocopy: ${stderr.trim() || stdout.trim() || status}`)
    return
  }
  const strategies = sys.platform === 'darwin'
    ? [['-cR'], ['-R']]
    : [['-R', '--reflink=always'], ['-al'], ['-R']]
  for (const [index, flags] of strategies.entries()) {
    const { status, stderr } = sys.run(['cp', ...flags, source, dest], 180_000)
    if (status === 0) return
    if (index === strategies.length - 1) throw new Error(`cp: ${stderr.trim() || status}`)
    sys.remove(dest, true)
  }
}

function importPin(root, pin, path) {
  const { name, integrity } = pin
  const dest = `${root}/${name}`
  if (installed(dest, integrity)) return false
  const previous = sys.exists(dest)
  if (previous && !sys.exists(`${dest}/.acdev-integrity`)) throw new Error(`${dest} is not managed by acde`)

  const scratch = `${root}/.stage-${host.randomUUID()}`
  privateDir(scratch)
  try {
    const stage = `${scratch}/package`
    importPackage(path, stage)
    const scope = name.split('/')
    if (scope.length === 2) sys.mkdir(`${root}/${scope[0]}`)
    if (previous) sys.rename(dest, `${scratch}/previous`)
    try {
      sys.rename(stage, dest)
    } catch (error) {
      if (previous && !sys.exists(dest)) sys.rename(`${scratch}/previous`, dest)
      if (!installed(dest, integrity)) throw error
    }
    return true
  } finally {
    sys.remove(scratch, true)
  }
}

try {
  if (mode === 'cache' && !extra.length) {
    sys.stdout(`${cachePath()}\n`)
  } else {
    if (!['install', 'fetch'].includes(mode) || extra.length
      || (offline && offline !== '--offline') || (target && !/^(?:darwin|linux|win32)-(?:x64|arm64)$/.test(target))) {
      throw new Error('usage: acdev pm <install|fetch> [directory] [--target linux-arm64] [--offline]')
    }
    const directory = sys.realpath(dir)
    const root = `${directory}/.acde/packages`
    const tool = target ? `@esbuild/${target}` : null
    const pins = packages(sys.readText(`${directory}/acde.lock`), tool)
    const cache = cachePath()
    sys.mkdir(cache)
    const counts = { fetched: 0, imported: 0, existing: 0 }
    const ready = []
    for (const pin of pins) {
      if (mode === 'install' && installed(`${root}/${pin.name}`, pin.integrity)) {
        counts.existing++
        continue
      }
      const cached = await download(cache, pin)
      ready.push([pin, cached.path])
      if (cached.fetched) counts.fetched++
    }
    if (mode === 'install') {
      sys.mkdir(root)
      for (const [pin, path] of ready) if (importPin(root, pin, path)) counts.imported++
      sys.stderr(`acdev pm: ${counts.fetched} downloaded, ${counts.imported} added from the cache, ${counts.existing} already installed.\n`)
      if (tool) sys.stdout(`${root}/${tool}/${target.startsWith('win32-') ? 'esbuild.exe' : 'bin/esbuild'}\n`)
    } else {
      sys.stderr(`acdev pm: ${counts.fetched} downloaded, ${ready.length - counts.fetched} already cached.\n`)
    }
  }
} catch (error) {
  sys.stderr(`acdev pm: ${error.message}\n`)
  sys.exit(1)
}
