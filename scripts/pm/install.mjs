const sys = globalThis.acde_sys
const host = globalThis.acde_host
const [mode = 'install', dir = '.', target = '', offline = '', registry = '', ...extra] = sys.argv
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

function packages(parsed, wanted) {
  if (parsed.version !== 1 || (wanted && !Object.hasOwn(parsed.packages, wanted))) {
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

function graphLibc(os) {
  if (os !== 'linux') return ''
  if (env.ACDE_TARGET_LIBC) {
    if (!['glibc', 'musl'].includes(env.ACDE_TARGET_LIBC)) throw new Error('invalid ACDE_TARGET_LIBC')
    return env.ACDE_TARGET_LIBC
  }
  if (sys.platform !== 'linux') return 'glibc'
  const result = sys.run(['ldd', '--version'], 5000)
  const output = `${result.stdout} ${result.stderr}`
  if (/musl/i.test(output)) return 'musl'
  if (/glibc|gnu libc|gnu c library/i.test(output)) return 'glibc'
  throw new Error('unable to identify Linux libc; set ACDE_TARGET_LIBC')
}

async function graphHash(bytes) {
  const digest = new Uint8Array(await host.digest('SHA-256', bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

async function localSnapshot(directory, pin) {
  const root = `${directory}/${pin.local}`
  const info = path => {
    const entry = sys.stat(`${root}/${path}`)
    if (!entry || entry.isSymbolicLink) throw new Error(`invalid local package entry: ${path}`)
    return entry
  }
  const manifestStat = info('package.json')
  if (!manifestStat.isFile) throw new Error('invalid local package.json')
  const manifestBytes = sys.readFile(`${root}/package.json`)
  const manifest = JSON.parse(host.decode(manifestBytes, 'utf-8', true, false))
  if (manifest.name !== pin.name || manifest.version !== pin.version
    || ['dependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies']
      .some(key => manifest[key] && (typeof manifest[key] !== 'object' || Object.keys(manifest[key]).length))) {
    throw new Error(`local package identity or dependencies differ: ${pin.name}`)
  }
  if (manifest.files !== undefined && !Array.isArray(manifest.files)) throw new Error('invalid local files whitelist')
  const names = new Set(['package.json', ...sys.readDir(root).filter(name => /^(?:readme|licen[cs]e|copying)(?:\.|$)/i.test(name))])
  const bins = typeof manifest.bin === 'string' ? [manifest.bin] : Object.values(manifest.bin ?? {})
  const paths = [...(manifest.files ?? []), ...bins]
  if (manifest.main) paths.push(manifest.main)
  for (const item of paths) {
    const path = typeof item === 'string' && item.replace(/^\.\//, '').replace(/\/$/, '')
    if (!path || path.split('/').some(part => !/^[a-z0-9_.@-]+$/i.test(part) || part === '.' || part === '..')) {
      throw new Error(`unsupported local files pattern: ${item}`)
    }
    names.add(path)
  }
  const whitelist = [...names]
  const files = new Map([['package.json', { bytes: manifestBytes, mode: manifestStat.mode & 0o555 }]])
  function visit(parent) {
    const entries = sys.readDir(parent ? `${root}/${parent}` : root).sort()
    if ((parent || !manifest.files) && (entries.includes('.npmignore') || entries.includes('.gitignore'))) {
      throw new Error('local package ignore patterns are unsupported')
    }
    for (const name of entries) {
      if (['node_modules', '.git', '.npmrc', '.acde', '.acde-pm', 'package-lock.json', '.npmignore', '.gitignore', '.DS_Store', 'bun.lockb', 'yarn.lock', 'pnpm-lock.yaml'].includes(name)) continue
      const path = parent ? `${parent}/${name}` : name
      if (path === 'package.json') continue
      const included = !manifest.files || whitelist.some(item => path === item || path.startsWith(`${item}/`))
      if (!included && !whitelist.some(item => item.startsWith(`${path}/`))) continue
      if (/[\\:\x00-\x1f]/.test(name)) throw new Error(`invalid local filename: ${path}`)
      const entry = info(path)
      if (entry.isDirectory) visit(path)
      else if (entry.isFile && included) {
        const bytes = sys.readFile(`${root}/${path}`)
        files.set(path, { bytes, mode: entry.mode & 0o555 })
      } else throw new Error(`unsupported local package entry: ${path}`)
    }
  }
  visit('')
  const index = []
  for (const [path, { bytes, mode }] of files) index.push([path, mode, await graphHash(bytes)])
  return { files, hash: await graphHash(host.encodeUtf8(JSON.stringify(index))) }
}

function writeLocalSnapshot(files, dest) {
  sys.mkdir(dest)
  for (const [path, { bytes, mode }] of files) {
    const slash = path.lastIndexOf('/')
    if (slash >= 0) sys.mkdir(`${dest}/${path.slice(0, slash)}`)
    sys.writeFile(`${dest}/${path}`, bytes)
    if (sys.platform !== 'win32') sys.chmod(`${dest}/${path}`, mode)
  }
}

function graphPins(directory, lock) {
  const record = (v) => v && typeof v === 'object' && !Array.isArray(v)
  const namePattern = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i
  if (!record(lock.packages)) throw new Error('invalid registry packages')
  const checkEdges = (edges) => {
    if (!record(edges)) throw new Error('invalid dependency map')
    for (const [name, id] of Object.entries(edges)) {
      if (!namePattern.test(name) || typeof id !== 'string' || !Object.hasOwn(lock.packages, id)) throw new Error(`invalid dependency edge: ${name}`)
    }
  }
  const checkOptional = (optional, edges) => {
    if (optional !== undefined && (!Array.isArray(optional) || optional.some(name => typeof name !== 'string' || !Object.hasOwn(edges, name)))) {
      throw new Error('invalid optional dependency aliases')
    }
  }
  checkEdges(lock.dependencies)
  checkOptional(lock.optional, lock.dependencies)
  let rootManifest
  for (const [id, pkg] of Object.entries(lock.packages)) {
    if (!/^p[0-9]+$/.test(id) || !record(pkg) || typeof pkg.name !== 'string' || !namePattern.test(pkg.name)
      || typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?(?:\+[a-z0-9.-]+)?$/i.test(pkg.version)) throw new Error(`invalid package locator: ${id}`)
    checkEdges(pkg.dependencies)
    checkOptional(pkg.optional, pkg.dependencies)
    if (Object.hasOwn(pkg, 'local')) {
      rootManifest ??= JSON.parse(sys.readText(`${directory}/package.json`))
      const spec = rootManifest.optionalDependencies?.[pkg.name] ?? rootManifest.dependencies?.[pkg.name] ?? rootManifest.devDependencies?.[pkg.name]
      if (typeof pkg.local !== 'string' || !pkg.local || pkg.local.startsWith('/') || /[\\:\x00-\x1f]/.test(pkg.local)
        || lock.dependencies[pkg.name] !== id || Object.entries(lock.dependencies).some(([alias, dep]) => dep === id && alias !== pkg.name)
        || spec !== `file:${pkg.local}`
        || Object.hasOwn(pkg, 'integrity') || Object.keys(pkg.dependencies).length) throw new Error(`invalid local leaf: ${id}`)
    } else if (typeof pkg.integrity !== 'string' || !/^sha512-[a-z0-9+/]{86}==$/i.test(pkg.integrity)) throw new Error(`invalid integrity: ${id}`)
    for (const key of ['os', 'cpu', 'libc']) {
      if (pkg[key] !== undefined && (!Array.isArray(pkg[key]) || pkg[key].some(value => typeof value !== 'string'))) throw new Error(`invalid ${key}: ${id}`)
    }
  }
  const cpu = sys.platform === 'win32' ? env.PROCESSOR_ARCHITEW6432 || env.PROCESSOR_ARCHITECTURE : run('uname', '-m')
  const arch = ({ aarch64: 'arm64', arm64: 'arm64', amd64: 'x64', x86_64: 'x64' })[cpu?.toLowerCase()] || cpu
  const [os, machine] = target ? target.split('-') : [sys.platform, arch]
  const matches = (list = [], value) => !list.includes(`!${value}`) && (!list.some(item => !item.startsWith('!')) || list.includes(value) || list.includes('any'))
  let libc
  const supported = pkg => matches(pkg.os, os) && matches(pkg.cpu, machine)
    && (!pkg.libc?.length || matches(pkg.libc, libc ??= graphLibc(os)))
  const project = (edges, optional) => Object.fromEntries(Object.entries(edges).filter(([alias, id]) => {
    const pkg = lock.packages[id]
    if (supported(pkg)) return true
    if (optional?.includes(alias)) return false
    throw new Error(`${pkg.name} does not support ${os}-${machine}`)
  }))
  const dependencies = project(lock.dependencies, lock.optional)
  const selected = new Map()
  const pending = Object.values(dependencies)
  while (pending.length) {
    const id = pending.pop()
    if (selected.has(id)) continue
    const pkg = lock.packages[id]
    const edges = project(pkg.dependencies, pkg.optional)
    selected.set(id, { ...pkg, dependencies: edges })
    pending.push(...Object.values(edges))
  }
  return { dependencies, packages: Object.fromEntries(selected) }
}

async function installGraph(directory, lock, cache) {
  const graph = graphPins(directory, lock)
  const pins = Object.entries(graph.packages)
  const local = new Map()
  for (const [id, pin] of pins) {
    if (!pin.local) continue
    const { files, hash } = await localSnapshot(directory, pin)
    pin.snapshot = hash
    local.set(id, files)
  }
  const source = JSON.stringify(graph)
  const key = await graphHash(host.encodeUtf8(source))
  const base = `${directory}/.acde-pm`
  const graphs = `${base}/graphs`
  const dest = `${graphs}/${key}`
  const manifest = `${dest}/graph.json`
  let fetched = 0
  if (mode === 'fetch' || !sys.exists(manifest)) {
    const ready = []
    for (const [id, pin] of pins) {
      if (local.has(id)) continue
      const entry = await download(cache, pin)
      if (entry.fetched) fetched++
      ready.push([id, entry.path])
    }
    if (mode === 'install') {
      sys.mkdir(graphs)
      const stage = `${graphs}/.stage-${host.randomUUID()}`
      privateDir(stage)
      try {
        for (const [id, path] of ready) importPackage(path, `${stage}/${id}`)
        for (const [id, files] of local) writeLocalSnapshot(files, `${stage}/${id}`)
        sys.writeFile(`${stage}/graph.json`, source)
        try { sys.rename(stage, dest) }
        catch (error) { if (!sys.exists(manifest)) throw error }
      } finally { if (sys.exists(stage)) sys.remove(stage, true) }
    }
  }
  if (mode === 'install') {
    const pointer = `${base}/.current-${host.randomUUID()}`
    try {
      sys.writeFile(pointer, key)
      sys.rename(pointer, `${base}/current`)
    } finally { if (sys.exists(pointer)) sys.remove(pointer) }
  }
  sys.stderr(`acdev pm: ${pins.length} package locators, ${fetched} downloaded.\n`)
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
  const root = entries[0].split('/')[0]
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(root)) throw new Error(`unsupported package archive root: ${root}`)
  for (const [index, name] of entries.entries()) {
    const path = name.replace(/\/$/, '')
    const parts = path.split('/')
    if (parts[0] !== root || (parts.length === 1 && !types[index].startsWith('d'))
      || /[\\:\x00-\x1f]/.test(path) || parts.some((part) => part === '..' || part === '.' || !part)) {
      throw new Error(`unsupported package archive path: ${name}`)
    }
  }
  if (!entries.some((name, index) => name === `${root}/package.json` && types[index].startsWith('-'))) {
    throw new Error('package archive has no root manifest')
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
    const url = `${registry}/${name}/-/${tail}-${version}.tgz`
    const result = sys.run(['curl', '--disable', '--fail', '--silent', '--location', '--proto', '=https', '--proto-redir', '=https', '--output', archive, url], 180_000)
    if (result.status !== 0) throw new Error(`${name}@${version}: npm registry download failed (${result.status ?? 'could not start curl'})`)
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
    const source = sys.readText(`${directory}/acde.lock`)
    const lock = JSON.parse(source)
    if (!registry || typeof lock.registry !== 'string' || lock.registry.replace(/\/+$/, '') !== registry) throw new Error('acde.lock registry changed before installation')
    const cache = cachePath()
    sys.mkdir(cache)
    if (lock.version === 2) {
      await installGraph(directory, lock, cache)
      sys.exit(0)
    }
    const pins = packages(lock, tool)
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
