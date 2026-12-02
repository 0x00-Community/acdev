const sys = globalThis.acde_sys
const [level, ...args] = sys.argv
const usage = 'usage: acdev build [project] [--out directory] [--web-root directory]'

function options() {
  let project
  let out
  let webRoot
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--out' && !out) out = args[++i] || fail('--out needs a directory')
    else if (arg === '--web-root' && !webRoot) webRoot = args[++i] || fail('--web-root needs a directory')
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

function posix(path) {
  return path.replaceAll('\\', '/')
}

function dirname(path) {
  return path.slice(0, path.lastIndexOf('/')) || '/'
}

const extensions = /\.(?:html?|[cm]?js|css|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|wasm|mp[34]|webm|ogg|wav|json|txt|webmanifest)$/i

function copy(source, target, root, explicit) {
  const info = sys.stat(source)
  if (!info || info.isSymbolicLink || !posix(sys.realpath(source)).startsWith(root + '/')) fail('invalid asset ' + source)
  if (info.isDirectory) {
    sys.mkdir(target)
    for (const name of sys.readDir(source).sort()) {
      if (name.startsWith('.') || name === 'node_modules' || name === 'package.json' || name.endsWith('.map')) continue
      copy(source + '/' + relative(name), target + '/' + name, root, explicit)
    }
  } else if (info.isFile && (explicit || extensions.test(source))) {
    if (sys.exists(target)) fail('asset collision at ' + target)
    sys.mkdir(dirname(target))
    sys.writeFile(target, sys.readFile(source))
  } else if (!info.isFile || /\.(?:[cm]?tsx?|jsx|vue|svelte)$/i.test(source) && !source.endsWith('.d.ts')) {
    fail('asset needs compilation: ' + source + '; use --web-root with built browser assets')
  }
}

function build() {
  const opt = options()
  const project = posix(opt.project)
  const cfg = ['acde.config.jsonc','acde.config.json'].find(file => sys.exists(project + '/' + file))
  const config = cfg ? readConfig(project + '/' + cfg) : { type: 'app' }
  const pkg = sys.exists(project + '/package.json') ? readConfig(project + '/package.json') : {}
  const id = config.id || (pkg.name || project.split('/').at(-1)).replace(/^@[^/]+\//, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) fail('invalid application id')
  const desktop = config.type === 'desktop'
  if (!desktop && config.type !== 'app') fail('expected app or desktop')
  if (config.backend || config.framework && !opt.webRoot || config.apps?.length || desktop && Object.keys(config.services || {}).length) {
    fail('build requires a static app or desktop; use --web-root for a prebuilt frontend')
  }
  const web = opt.webRoot ? posix(sys.realpath(project + '/' + relative(opt.webRoot))) : project
  if (web !== project && !web.startsWith(project + '/')) fail('web root must be in the project')
  const entry = relative(config.entry || 'index.html')
  if (!/\.html?$/i.test(entry) || !sys.stat(web + '/' + entry)?.isFile) fail('missing HTML entry ' + entry)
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
    const name = desktop ? 'desktop' : 'web'
    const target = stage + '/' + name
    sys.mkdir(target)
    if (opt.webRoot) {
      for (const file of sys.readDir(web)) {
        if (!file.startsWith('.') && file !== 'package.json' && file !== 'node_modules') copy(web + '/' + relative(file), target + '/' + file, web, true)
      }
    } else {
      copy(web + '/' + entry, target + '/' + entry, web, true)
      if (sys.exists(project + '/src')) copy(project + '/src', target + '/src', project, false)
      if (sys.exists(project + '/' + publicDir)) {
        const publicRoot = project + '/' + publicDir
        if (sys.stat(publicRoot).isSymbolicLink) fail('invalid public directory')
        for (const file of sys.readDir(publicRoot)) {
          if (!file.startsWith('.')) copy(publicRoot + '/' + relative(file), target + '/' + file, project, true)
        }
      }
    }
    const prefix = '/' + (desktop ? 'desktop' : 'app') + '/' + id + '/'
    const acde = { apiLevel: Number(level), apps: [], assets: { [prefix]: [name] } }
    if (desktop) {
      const item = { id, name: config.label || id, entry: name + '/' + entry }
      for (const key of ['description','heapMb']) if (config[key] !== undefined) item[key] = config[key]
      acde.desktops = [item]
    } else {
      let icon = config.icon || 'application-x-executable'
      if (/\.(?:svg|png)$/i.test(icon)) {
        icon = relative(icon)
        if (!sys.exists(target + '/' + icon)) copy(web + '/' + icon, target + '/' + icon, web, true)
        icon = prefix + icon
      }
      const item = { id, label: config.label || id, icon, entry: prefix + entry }
      for (const key of ['capabilities','optional','services','heapMb','size','multiple','frame','window','lifecycle','actions','mimeTypes','schemes','requests']) {
        if (config[key] !== undefined) item[key] = config[key]
      }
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
  else build()
} catch (error) {
  sys.stderr('acdev build: ' + error.message + '\n')
  sys.exit(1)
}
