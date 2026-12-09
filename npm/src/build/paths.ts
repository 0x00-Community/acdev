import { cpSync, existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'

/**
 * Build-machine paths in a backend bundle. Bun gives a bundled CommonJS module its own `__dirname` and `__filename`
 * as string literals of where the file was when it was built (`__dirname = "/home/me/app/node_modules/svg-captcha"`),
 * and bakes `require.resolve("./worker.js")` into `require.resolve("/home/me/app/node_modules/jsdom/…/worker.js")`.
 * Installed elsewhere, those paths do not exist: a font read from `__dirname` is ENOENT (puter's svg-captcha) and a
 * module that resolves a file as it loads throws at once (jsdom in etherpad).
 *
 * `fix` rewrites each such literal that lies in the project into the same path below the backend at run time,
 * reckoned from the bundle file's own `import.meta.url`, and copies the npm package it points into there (its files,
 * not its own node_modules). The backend mirrors the project: backend.files keep their project-relative paths, so
 * `root` (the backend directory) stands for the project directory. Any build-machine path still left in the output is
 * an error: the package would fail only once installed, far from the build that caused it.
 */
export interface PathFix {
  /** project-relative packages copied into the backend */
  readonly copied: readonly string[]
  /** project-relative places of the app's own code the bundle reads relative to, that backend.files do not ship */
  readonly unshipped: readonly string[]
}

export class BuildPaths {
  /** `__dirname = "…"`, `__filename = "…"` and `require.resolve("…")` / `__require.resolve("…")` with a literal */
  static readonly LITERAL =
    /\b(__dirname|__filename)(\s*=\s*)("(?:[^"\\\n]|\\.)*")|\b((?:__)?require\.resolve\(\s*)("(?:[^"\\\n]|\\.)*")/g

  /**
   * Prisma's generated client (prisma-client-js) keeps its generator's settings in its config:
   * `output: { value: "/…/client" }` and `sourceFilePath: "/…/schema.prisma"`. Its runtime never reads sourceFilePath
   * and tries output.value only as one more place to look for its engine, after the client's own directory; neither
   * fails when the path is missing. Within the project both become the same place below the backend at run time, as
   * __dirname does, and nothing is copied for them.
   */
  static readonly PRISMA =
    /((?:"output"|\boutput)\s*:\s*\{\s*(?:"value"|\bvalue)\s*:\s*)("(?:[^"\\\n]|\\.)*")|((?:"sourceFilePath"|\bsourceFilePath)\s*:\s*)("(?:[^"\\\n]|\\.)*")/g

  /**
   * Rewrites the bundle files (`.js`/`.mjs` below `out`, not the addons or copied files) in place. `dir` is the
   * project, `root` the directory that stands for it at run time (`out` when not given), `files` the backend.files.
   * Throws when the output still names a path on the build machine.
   */
  static fix(out: string, given: string, root: string = out, files: readonly string[] = []): PathFix {
    // the bundler writes real paths: a project reached through a symlink (macOS /var is /private/var) is both
    const dirs = [...new Set([given, existsSync(given) ? realpathSync(given) : given])]
    const dir = given
    const copied = new Set<string>()
    const unshipped = new Set<string>()
    const outside: string[] = []
    const bundles = BuildPaths.bundles(out)
    for (const file of bundles) {
      const text = readFileSync(file, 'utf8')
      const settings = text.replace(BuildPaths.PRISMA, (whole, output, lit, source, lit2) => {
        const path = BuildPaths.#decode((lit ?? lit2) as string)
        if (path === null || !isAbsolute(path)) return whole
        const base = dirs.find((d) => BuildPaths.within(d, path))
        if (base === undefined) return whole
        return `${output ?? source}${BuildPaths.runtime(relative(dirname(file), join(root, relative(base, path))))}`
      })
      const fixed = settings.replace(BuildPaths.LITERAL, (whole, name, eq, lit, resolve, lit2) => {
        const literal = (lit ?? lit2) as string
        const path = BuildPaths.#decode(literal)
        if (path === null || !isAbsolute(path)) return whole
        const base = dirs.find((d) => BuildPaths.within(d, path))
        if (base === undefined) {
          outside.push(`${relative(out, file)}: ${name ?? 'require.resolve'} ${path}`)
          return whole
        }
        const rel = relative(base, path)
        const pkg = BuildPaths.packageOf(base, path)
        if (pkg !== null) copied.add(pkg)
        else if (rel !== '' && !BuildPaths.shipped(rel, files)) unshipped.add(rel.split(sep).join('/'))
        const at = BuildPaths.runtime(relative(dirname(file), join(root, rel)))
        return name !== undefined ? `${name}${eq}${at}` : `${resolve}${at}`
      })
      if (fixed !== text) writeFileSync(file, fixed)
    }
    for (const pkg of copied) BuildPaths.copy(join(dir, pkg), join(root, pkg))
    const left = bundles.flatMap((file) => dirs.flatMap((d) => BuildPaths.mentions(readFileSync(file, 'utf8'), d))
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

  /** the JavaScript files a bundler wrote: server.js and chunks/, not package.json, addons or copied packages */
  static bundles(out: string): string[] {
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

  /**
   * An expression for `rel` (a path relative to the bundle file's directory) at run time: the file's URL resolved
   * against `import.meta.url`, as a platform path without a trailing separator.
   */
  static runtime(rel: string): string {
    const url = rel === '' ? '.' : rel.split(sep).map(encodeURIComponent).join('/')
    return `((u) => { const p = decodeURIComponent(u.pathname); ` +
      `return (process.platform === "win32" ? p.slice(1).replaceAll("/", "\\\\") : p).replace(/(?<=.)[\\\\/]$/, ""); })` +
      `(new URL(${JSON.stringify(url)}, import.meta.url))`
  }

  /** the project-relative directory of the npm package `path` lies in (node_modules/x, node_modules/@s/x), or null */
  static packageOf(dir: string, path: string): string | null {
    const parts = relative(dir, path).split(sep)
    const at = parts.lastIndexOf('node_modules')
    if (at < 0 || at + 1 >= parts.length) return null
    const end = parts[at + 1]!.startsWith('@') ? at + 3 : at + 2
    if (end > parts.length) return null
    const pkg = parts.slice(0, end).join(sep)
    // a file named for the package (node_modules/x.js) is no package directory
    return existsSync(join(dir, pkg)) && statSync(join(dir, pkg)).isDirectory() ? pkg : null
  }

  /** copies a package's own files: not its nested node_modules, source maps or type declarations */
  static copy(from: string, to: string): void {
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

  /**
   * whether backend.files ship anything at `rel` (a project-relative path): `rel` itself, a directory holding it, or
   * a path below it (code in src/db that reads ./migrations, with src/db/migrations shipped)
   */
  static shipped(rel: string, files: readonly string[]): boolean {
    const norm = (p: string) => p.split(/[\\/]+/).filter((s) => s !== '' && s !== '.').join('/')
    const want = norm(rel)
    return files.some((f) => {
      const have = norm(f)
      return have === '' || want === have || want.startsWith(`${have}/`) || have.startsWith(`${want}/`)
    })
  }

  /** string literals in `text` that name `dir` or a path below it */
  static mentions(text: string, dir: string): string[] {
    const found = new Set<string>()
    const escaped = dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(["'\`])(${escaped}(?:[\\\\/][^"'\`\\n]*)?)\\1`, 'g')
    for (const m of text.matchAll(re)) found.add(m[2]!)
    return [...found].sort()
  }

  static within(dir: string, path: string): boolean {
    const rel = relative(dir, path)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  }

  static #decode(literal: string): string | null {
    try {
      return JSON.parse(literal) as string
    } catch {
      return null
    }
  }
}
