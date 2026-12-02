export const CSS_WASM = 'lib/acdev/dist/lightningcss_node.wasm'
const THIRD_PARTY_BUILDS = new Set([CSS_WASM])
const SOURCE_DIRECTORIES = ['lib/acdev/src', 'lib/acdev/test', 'lib/acde-api/test', 'libexec/app/src']
const FORBIDDEN_SEGMENTS = new Set([
  'fixtures', '__fixtures__', '__snapshots__', '__screenshots__', 'test-results', 'test', 'tests', 'logs', 'coverage',
])
const FORBIDDEN_NAME = /\.(map|pdb|dwp|debug|dbg|log)$/i
const DECLARATION = /\.d\.[cm]?ts$/
const TYPESCRIPT = /\.[cm]?tsx?$/
const SHIPPED_TYPESCRIPT = ['lib/acdev/templates/', 'lib/acde-api/vendor/']
const CONTENT_RULES = [
  [/sourcesContent/, 'sourcesContent'],
  [/sourceMappingURL/, 'source map reference'],
  [/sourceURL=(?!\$\{)/, 'sourceURL naming a file'],
  [/[A-Za-z]:[\\/]Projects[\\/]|\/d\/Projects\/|home\/runner\/work/, 'local build path'],
]

export function scanLeaks(root, { exists, listFiles, readLatin1, tokenShapes }) {
  const found = SOURCE_DIRECTORIES
    .filter((dir) => exists(`${root}/${dir}`))
    .map((dir) => `${dir}: source directory`)
  for (const entry of listFiles(root)) {
    const { path } = entry
    const segments = path.split('/')
    if (entry.link) {
      found.push(`${path}: symbolic link`)
      continue
    }
    if (segments.some((segment) => segment.startsWith('.') || segment.endsWith('.dSYM'))) {
      found.push(`${path}: dotfile or symbol bundle`)
    }
    if (segments.some((segment) => FORBIDDEN_SEGMENTS.has(segment))) {
      found.push(`${path}: test, fixture or log directory`)
    }
    if (FORBIDDEN_NAME.test(path)) found.push(`${path}: source map, symbol or log file`)
    if (TYPESCRIPT.test(path) && !DECLARATION.test(path) && !SHIPPED_TYPESCRIPT.some((dir) => path.startsWith(dir))) {
      found.push(`${path}: TypeScript source`)
    }
    if (THIRD_PARTY_BUILDS.has(path)) continue
    const text = readLatin1(entry.file)
    for (const [pattern, what] of [...CONTENT_RULES, ...tokenShapes]) if (pattern.test(text)) found.push(`${path}: ${what}`)
  }
  return found
}

export function compression(file) {
  if (file.endsWith('.zst')) return ['--zstd']
  return file.endsWith('.xz') ? ['-J'] : ['-z']
}
