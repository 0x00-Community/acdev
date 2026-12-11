const sys = globalThis.acde_sys
const [level, executable, hostTarget, ...args] = sys.argv
const usage = 'usage: acdev build [project] [--out directory] [--web-root directory]'

function options() {
  let project
  let out
  let webRoot
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--out' && !out) {
      out = args[++i]
      if (!out || out.startsWith('-')) fail('--out needs a directory')
    } else if (arg === '--web-root' && !webRoot) {
      webRoot = args[++i]
      if (!webRoot || webRoot.startsWith('-')) fail('--web-root needs a directory')
    }
    else if (!arg.startsWith('-') && !project) project = arg
    else fail(usage)
  }
  return { project: sys.realpath(project || '.'), out, webRoot }
}

function fail(message) {
  throw new Error(message)
}

function readConfig(file) {
  const text = sys.readText(file)
  const tokens = /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g
  const json = text.replace(tokens, token => token.startsWith('/') ? ' ' : token)
    .replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, token => token === ',' ? '' : token)
  return JSON.parse(json)
}

function relative(path) {
  if (typeof path !== 'string') fail('expected a relative path')
  path = path.replace(/^\.\//, '')
  if (!path || /[\\:\x00-\x1f]/.test(path) || path.split('/').some(part => !part || part.startsWith('.'))) fail('invalid asset path ' + path)
  return path
}

function packageIcon(icon, project, web, target, privateSources) {
  const problem = reason => fail(`icon ${JSON.stringify(icon)}: ${reason}`)
  let path
  try { path = relative(icon) }
  catch { problem('not a path in the project (no leading /, no empty, . or .. parts, no hidden names, \\ or :)') }
  if (!sys.exists(target + '/' + path)) addIcon(path, project, web, target, privateSources, problem)
  if (!/\.(?:svg|png)$/i.test(path)) problem('an icon image is .svg or .png')
  return path
}

function addIcon(path, project, web, target, privateSources, problem) {
  const source = web + '/' + path
  const missing = web === project ? 'no such file'
    : `no such file in ${web.slice(project.length + 1)} (with --web-root, an icon image is relative to that directory)`
  const info = sys.stat(source)
  if (!info) problem(missing)
  if (info.isSymbolicLink) problem('a symbolic link, which acdev build does not package; copy the image instead')
  if (!posix(sys.realpath(source)).startsWith(web + '/')) {
    problem(`resolves outside the ${web === project ? 'project' : 'web root'} (a directory on its path is a symbolic link)`)
  }
  if (!info.isFile) problem(missing)
  copy(source, target + '/' + path, web, true, privateSources)
  if (!sys.exists(target + '/' + path)) fail('icon overlaps backend inputs: ' + path)
}

function posix(path) {
  return path.replaceAll('\\', '/')
}

function dirname(path) {
  return path.slice(0, path.lastIndexOf('/')) || '/'
}

const extensions = /\.(?:html?|[cm]?js|css|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|wasm|mp[34]|webm|ogg|wav|json|txt|webmanifest)$/i
const backendEntries = ['server.mjs','server.js','server.ts','src/server.mjs','src/server.js','src/server.ts',
  'server/index.mjs','server/index.js','server/index.ts','backend/index.mjs','backend/index.js','backend/index.ts']

function checkBackendFields(backend) {
  if (!backend || typeof backend !== 'object' || Array.isArray(backend)) return
  const unknown = Object.keys(backend).find(key => !['entry', 'port', 'lifetime', 'env', 'files'].includes(key))
  if (unknown !== undefined) fail(`unknown backend field ${JSON.stringify(unknown)}`)
}

function backendOf(config, project) {
  const raw = config.backend
  if (raw === false) return null
  if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw))) fail('backend must be an object or false')
  const { entry = backendEntries.find(path => sys.exists(project + '/' + path)), files = [], ...options } = raw || {}
  if (options.port !== undefined && !(Number.isInteger(options.port) && options.port >= 1 && options.port <= 65535)) {
    fail(`backend.port ${JSON.stringify(options.port)}: a port number is an integer from 1 to 65535`)
  }
  if (options.lifetime !== undefined && !['window', 'app', 'self'].includes(options.lifetime)) fail('backend.lifetime must be window, app or self')
  if (entry === undefined) {
    if (raw) fail('missing backend.entry; specify a JavaScript module or add server.mjs')
    return null
  }
  const module = relative(entry)
  if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(module)) fail('backend.entry must be a JavaScript or TypeScript module')
  if (!sys.stat(project + '/' + module)?.isFile) fail('missing backend.entry ' + module)
  if (!Array.isArray(files)) fail('backend.files must list paths relative to the project')
  return { module, files: [...new Set(files.map(relative))], options }
}

function copy(source, target, root, explicit, privateSources = [], mode = 'web') {
  if (privateSources.some(path => source === path || source.startsWith(path + '/'))) return
  const info = sys.stat(source)
  if (!info || info.isSymbolicLink || !posix(sys.realpath(source)).startsWith(root + '/')) fail('invalid asset ' + source)
  if (info.isDirectory) {
    sys.mkdir(target)
    for (const name of sys.readDir(source).sort()) {
      if (mode !== 'package' && (name.startsWith('.') || name === 'node_modules' || name === 'package.json' || name.endsWith('.map'))) continue
      copy(source + '/' + (mode === 'package' ? name : relative(name)), target + '/' + name, root, explicit, privateSources, mode)
    }
  } else if (info.isFile && (explicit || extensions.test(source))) {
    if (sys.exists(target)) fail('asset collision at ' + target)
    sys.mkdir(dirname(target))
    sys.writeFile(target, sys.readFile(source))
    if (mode !== 'web' && sys.platform !== 'win32') sys.chmod(target, info.mode & 0o777)
  } else if (!info.isFile || /\.(?:[cm]?tsx?|jsx|vue|svelte)$/i.test(source) && !source.endsWith('.d.ts')) {
    fail('asset needs compilation: ' + source + '; use --web-root with built browser assets')
  }
}

function heapOf(value) {
  const mb = Number(value)
  return value !== undefined && Number.isFinite(mb) && mb >= 32 ? mb : undefined
}

function run(program, ...args) {
  const { status, stdout, stderr } = sys.run([program, ...args], 180_000)
  if (status !== 0) fail(stderr.trim() || `${program} failed (${status})`)
  return stdout.trim()
}

async function packageImports(project, root, imports) {
  const names = imports.filter(item => item.external && !item.path.startsWith('acde:'))
    .map(item => {
      if (/^(?:bun|node):/.test(item.path)) fail(`backend cannot import ${item.path}; backends run on acde`)
      const parts = item.path.split('/')
      return parts.slice(0, item.path.startsWith('@') ? 2 : 1).join('/')
    })
  if (!names.length) return
  run(executable, 'cli', 'pm', 'install', project, '--frozen-lockfile')
  const graphRoot = project + '/.acde-pm'
  const key = sys.readText(graphRoot + '/current').trim()
  if (!/^[a-f0-9]{64}$/.test(key)) fail('invalid backend dependency graph')
  const from = graphRoot + '/graphs/' + key
  const graph = readConfig(from + '/graph.json')
  const dependencies = Object.fromEntries([...new Set(names)].map(name => {
    if (!Object.hasOwn(graph.dependencies, name)) fail(`backend dependency ${name} is not installed by acdev pm`)
    return [name, graph.dependencies[name]]
  }))
  const selected = new Map()
  const pending = Object.values(dependencies)
  while (pending.length) {
    const id = pending.pop()
    if (selected.has(id)) continue
    const pkg = graph.packages[id]
    if (!/^p[0-9]+$/.test(id) || !pkg) fail('invalid backend dependency locator ' + id)
    selected.set(id, pkg)
    pending.push(...Object.values(pkg.dependencies))
  }
  const manifest = JSON.stringify({ dependencies, packages: Object.fromEntries(selected) })
  const hash = new Uint8Array(await acde_host.digest('SHA-256', acde_host.encodeUtf8(manifest)))
  const generation = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
  const destination = root + '/.acde-pm/graphs/' + generation
  sys.mkdir(destination)
  for (const id of selected.keys()) {
    copy(from + '/' + id, destination + '/' + id, from, true, [], 'package')
  }
  sys.writeFile(destination + '/graph.json', manifest)
  sys.writeFile(root + '/.acde-pm/current', generation)
}

async function buildBackend(backend, project, stage, inputs) {
  const root = stage + '/backend'
  const source = project + '/' + backend.module
  if (sys.stat(source).isSymbolicLink || !posix(sys.realpath(source)).startsWith(project + '/')) fail('invalid backend.entry ' + backend.module)
  const module = backend.module.replace(/\.(?:[cm]?[jt]s|[jt]sx)$/, '.mjs')
  const toolRoot = stage + '/.backend-build'
  sys.mkdir(toolRoot)
  let compiler = sys.env().ACDEV_ESBUILD
  if (!compiler) {
    sys.writeFile(toolRoot + '/acde.lock', esbuildLock)
    compiler = run(executable, 'cli', 'pm', 'install', toolRoot, '--target', hostTarget)
  }
  const metafile = toolRoot + '/inputs.json'
  run(compiler, source, '--bundle', '--format=esm', '--platform=neutral', '--packages=external',
    '--external:acde:*', '--external:node:*', '--external:bun:*', '--metafile=' + metafile, '--outfile=' + root + '/' + module)
  const metadata = readConfig(metafile)
  for (const name of Object.keys(metadata.inputs)) {
    const path = posix(sys.realpath(name))
    if (!path.startsWith(project + '/')) fail('backend module is outside the project: ' + name)
    inputs.push(path)
  }
  for (const file of backend.files) copy(project + '/' + file, root + '/' + file, project, true, [source], 'backend')
  await packageImports(project, root, Object.values(metadata.outputs).flatMap(output => output.imports))
  sys.remove(toolRoot, true)
  return module
}

async function build() {
  const opt = options()
  const project = posix(opt.project)
  const cfg = ['acde.config.jsonc','acde.config.json'].find(file => sys.exists(project + '/' + file))
  const config = cfg ? readConfig(project + '/' + cfg) : { type: 'app' }
  checkBackendFields(config.backend)
  if (Array.isArray(config.apps)) for (const app of config.apps) checkBackendFields(app?.backend)
  const pkg = sys.exists(project + '/package.json') ? readConfig(project + '/package.json') : {}
  const id = config.id || (pkg.name || project.split('/').at(-1)).replace(/^@[^/]+\//, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) fail('invalid application id')
  const desktop = config.type === 'desktop'
  if (!desktop && config.type !== 'app') fail('expected app or desktop')
  if (desktop && config.backend !== undefined) fail('backends belong to window apps')
  if (config.framework && !opt.webRoot || config.apps?.length || desktop && Object.keys(config.services || {}).length) {
    fail('build requires an app or desktop with built browser assets; use --web-root for a prebuilt frontend')
  }
  const backend = desktop ? null : backendOf(config, project)
  const backendInputs = backend ? [backend.module, ...backend.files].map(path => project + '/' + path) : []
  const web = opt.webRoot ? posix(sys.realpath(project + '/' + relative(opt.webRoot))) : project
  if (web !== project && !web.startsWith(project + '/')) fail('web root must be in the project')
  const rendered = config.entry === '/' && backend !== null
  const entry = rendered ? '' : relative(config.entry || 'index.html')
  if (!rendered && (!/\.html?$/i.test(entry) || !sys.stat(web + '/' + entry)?.isFile ||
    backendInputs.some(path => web + '/' + entry === path || (web + '/' + entry).startsWith(path + '/')))) fail('missing HTML entry ' + entry)
  const raw = posix(opt.out || '.acde').replace(/\/+$/, '')
  const full = /^(?:\/|[a-z]:\/)/i.test(raw) ? raw : project + '/' + raw
  const leaf = full.split('/').at(-1)
  if (!leaf || leaf === '.' || leaf === '..') fail('invalid output ' + full)
  const parent = dirname(full)
  sys.mkdir(parent)
  const base = posix(sys.realpath(parent))
  const out = base + '/' + leaf
  if (out === project || project.startsWith(out + '/') || (web !== project && (out === web || out.startsWith(web + '/')))) fail('output overlaps the source project')
  if (out === project + '/src' || out.startsWith(project + '/src/') || out.startsWith(project + '/.acde-pm')) fail('output overlaps project inputs')
  if (backendInputs.some(path => out === path || out.startsWith(path + '/') || path.startsWith(out + '/'))) fail('output overlaps backend inputs')
  const publicDir = relative(config.public || 'public')
  if (out === project + '/' + publicDir || out.startsWith(project + '/' + publicDir + '/')) fail('output overlaps public assets')
  if (sys.exists(out)) {
    const info = sys.stat(out)
    if (!info.isDirectory || info.isSymbolicLink || !sys.exists(out + '/package.json') || !readConfig(out + '/package.json').acde) fail('output already exists and is not an acde package: ' + out)
  }
  const stage = base + '/.acdev-build-' + acde_host.randomUUID()
  const backup = stage + '-previous'
  sys.mkdir(stage, false)
  try {
    const backendModule = backend ? await buildBackend(backend, project, stage, backendInputs) : null
    const name = desktop ? 'desktop' : 'web'
    const target = stage + '/' + name
    sys.mkdir(target)
    if (opt.webRoot) {
      for (const file of sys.readDir(web)) {
        if (!file.startsWith('.') && file !== 'package.json' && file !== 'node_modules') copy(web + '/' + relative(file), target + '/' + file, web, true, backendInputs)
      }
    } else {
      if (!rendered) copy(web + '/' + entry, target + '/' + entry, web, true)
      if (sys.exists(project + '/src')) copy(project + '/src', target + '/src', project, false, backendInputs)
      if (sys.exists(project + '/' + publicDir)) {
        const publicRoot = project + '/' + publicDir
        if (sys.stat(publicRoot).isSymbolicLink) fail('invalid public directory')
        for (const file of sys.readDir(publicRoot)) {
          if (!file.startsWith('.')) copy(publicRoot + '/' + relative(file), target + '/' + file, project, true, backendInputs)
        }
      }
    }
    const prefix = desktop ? '/' : '/app/' + id + '/'
    const acde = { apiLevel: Number(level), apps: [], assets: { [prefix]: [name] } }
    if (desktop) {
      const item = { id, name: config.label || id, entry: name + '/' + entry }
      if (config.description !== undefined) item.description = config.description
      const heapMb = heapOf(config.heapMb)
      if (heapMb !== undefined) item.heapMb = heapMb
      acde.desktops = [item]
    } else {
      let icon = config.icon || 'application-x-executable'
      if (/\.(?:svg|png)$|[\\/]/i.test(icon)) {
        icon = prefix + packageIcon(icon, project, web, target, backendInputs)
      }
      const item = { id, label: config.label || id, icon, entry: prefix + entry }
      if (config.fallback !== undefined) {
        if (rendered) fail('fallback is for an HTML entry; the backend renders every page of this app')
        const fallback = relative(config.fallback)
        if (!/\.html?$/i.test(fallback) || !sys.stat(target + '/' + fallback)?.isFile) fail('missing HTML fallback ' + fallback)
        item.fallback = prefix + fallback
      }
      if (backendModule) {
        acde.assets[prefix + 'backend/'] = ['backend']
        item.backend = { ...backend.options, entry: prefix + 'backend/' + backendModule }
      }
      for (const key of ['capabilities','optional','services','size','multiple','frame','window','lifecycle','actions','mimeTypes','schemes','requests']) {
        if (config[key] !== undefined) item[key] = config[key]
      }
      const heapMb = heapOf(config.heapMb)
      if (heapMb !== undefined) item.heapMb = heapMb
      acde.apps.push(item)
    }
    sys.writeFile(stage + '/package.json', JSON.stringify({ name: config.name || pkg.name || id, version: config.version || pkg.version || '0.0.0', private: true, acde }, null, 2) + '\n')
    const previous = sys.exists(out)
    if (previous) sys.rename(out, backup)
    try { sys.rename(stage, out) }
    catch (error) { if (previous) sys.rename(backup, out); throw error }
    if (previous) sys.remove(backup, true)
    sys.stdout('acdev: built ' + config.type + ' ' + id + ' into ' + out + '\n')
  } finally {
    if (sys.exists(stage)) sys.remove(stage, true)
  }
}

try {
  if (args.includes('--help') || args.includes('-h')) sys.stdout(usage + '\n')
  else await build()
} catch (error) {
  sys.stderr('acdev build: ' + error.message + '\n')
  sys.exit(1)
}
