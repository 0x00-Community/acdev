import { cpSync, existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { contains } from '../paths.ts'

export interface PathFix {
  readonly copied: readonly string[]
  readonly unshipped: readonly string[]
}

const LITERAL =
  /\b(__dirname|__filename)(\s*=\s*)("(?:[^"\\\n]|\\.)*")|\b((?:__)?require\.resolve\(\s*)("(?:[^"\\\n]|\\.)*")/g

const PRISMA =
  /((?:"output"|\boutput)\s*:\s*\{\s*(?:"value"|\bvalue)\s*:\s*)("(?:[^"\\\n]|\\.)*")|((?:"sourceFilePath"|\bsourceFilePath)\s*:\s*)("(?:[^"\\\n]|\\.)*")/g

export function fix(out: string, dir: string, root: string = out, files: readonly string[] = []): PathFix {
  const dirs = [...new Set([dir, existsSync(dir) ? realpathSync(dir) : dir])]
  const copied = new Set<string>()
  const unshipped = new Set<string>()
  const outside: string[] = []
  const located = (literal: string) => {
    const path = decode(literal)
    if (path === null || !isAbsolute(path)) return null
    return { path, base: dirs.find((d) => contains(d, path)) }
  }
  const written = bundles(out)
  for (const file of written) {
    const atRun = (rel: string) => runtime(relative(dirname(file), join(root, rel)))
    const text = readFileSync(file, 'utf8')
    const settings = text.replace(PRISMA, (whole, output, lit, source, lit2) => {
      const at = located((lit ?? lit2) as string)
      return at?.base === undefined ? whole : `${output ?? source}${atRun(relative(at.base, at.path))}`
    })
    const fixed = settings.replace(LITERAL, (whole, name, eq, lit, resolve, lit2) => {
      const at = located((lit ?? lit2) as string)
      if (at === null) return whole
      if (at.base === undefined) {
        outside.push(`${relative(out, file)}: ${name ?? 'require.resolve'} ${at.path}`)
        return whole
      }
      const rel = relative(at.base, at.path)
      const pkg = packageOf(at.base, at.path)
      if (pkg !== null) copied.add(pkg)
      else if (rel !== '' && !shipped(rel, files)) unshipped.add(rel.split(sep).join('/'))
      return name !== undefined ? `${name}${eq}${atRun(rel)}` : `${resolve}${atRun(rel)}`
    })
    if (fixed !== text) writeFileSync(file, fixed)
  }
  for (const pkg of copied) copy(join(dir, pkg), join(root, pkg))
  const left = written.flatMap((file) => dirs.flatMap((d) => mentions(readFileSync(file, 'utf8'), d))
    .map((at) => `${relative(out, file)}: ${at}`))
  const all = [...outside, ...left]
  if (all.length > 0) {
    throw new Error(`the backend bundle names paths on this machine, which do not exist where it is installed:\n` +
      all.slice(0, 10).map((line) => `  ${line}`).join('\n') +
      (all.length > 10 ? `\n  … ${all.length - 10} more` : '') +
      '\n(a dependency reads a file next to itself; keep it external or read it from backend.files)')
  }
  return { copied: [...copied].sort(), unshipped: [...unshipped].sort() }
}

function bundles(out: string): string[] {
  const found: string[] = []
  const walk = (at: string): void => {
    if (!existsSync(at)) return
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.m?js$/.test(name)) found.push(path)
    }
  }
  for (const name of existsSync(out) ? readdirSync(out).sort() : []) {
    const path = join(out, name)
    if (/^server\.m?js$/.test(name)) found.push(path)
    else if (name === 'chunks' && statSync(path).isDirectory()) walk(path)
  }
  return found
}

export function runtime(rel: string): string {
  const url = rel === '' ? '.' : rel.split(sep).map(encodeURIComponent).join('/')
  return `((u) => { const p = decodeURIComponent(u.pathname); ` +
    `return (process.platform === "win32" ? p.slice(1).replaceAll("/", "\\\\") : p).replace(/(?<=.)[\\\\/]$/, ""); })` +
    `(new URL(${JSON.stringify(url)}, import.meta.url))`
}

export function packageOf(dir: string, path: string): string | null {
  const parts = relative(dir, path).split(sep)
  const at = parts.lastIndexOf('node_modules')
  if (at < 0 || at + 1 >= parts.length) return null
  const end = parts[at + 1]!.startsWith('@') ? at + 3 : at + 2
  if (end > parts.length) return null
  const pkg = parts.slice(0, end).join(sep)
  return existsSync(join(dir, pkg)) && statSync(join(dir, pkg)).isDirectory() ? pkg : null
}

function copy(from: string, to: string): void {
  cpSync(from, to, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => {
      if (src === from) return true
      const name = basename(src)
      return name !== 'node_modules' && !name.endsWith('.map') && !/\.d\.[cm]?ts$/.test(name)
    },
  })
}

export function shipped(rel: string, files: readonly string[]): boolean {
  const norm = (p: string) => p.split(/[\\/]+/).filter((s) => s !== '' && s !== '.').join('/')
  const want = norm(rel)
  return files.some((f) => {
    const have = norm(f)
    return have === '' || want === have || want.startsWith(`${have}/`) || have.startsWith(`${want}/`)
  })
}

export function mentions(text: string, dir: string): string[] {
  const found = new Set<string>()
  const escaped = dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(["'\`])(${escaped}(?:[\\\\/][^"'\`\\n]*)?)\\1`, 'g')
  for (const m of text.matchAll(re)) found.add(m[2]!)
  return [...found].sort()
}

function decode(literal: string): string | null {
  try {
    return JSON.parse(literal) as string
  } catch {
    return null
  }
}
