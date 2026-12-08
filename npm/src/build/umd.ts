import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

/**
 * Packages whose `main` is TypeScript's UMD output: `(function (factory) { … var v = factory(require, exports) … })
 * (function (require, exports) { var format = require("./impl/format") … })`. `require` there is a parameter, so a
 * bundler cannot follow those requires: the bundle keeps them, and installed they fail ("Cannot find module
 * './impl/format'", jsonc-parser in etherpad). Such a package usually also has an ES module build (`module`), which
 * bundles; a backend importing it gets that one.
 */
export class UmdMains {
  static readonly FACTORY = /\bfactory\(\s*require\s*,\s*exports\s*\)/
  static readonly AMD = /\bdefine\.amd\b/
  readonly #seen = new Map<string, string | null>()

  /** the `module` file to use instead when `file` (what `spec` resolved to) is a package's UMD `main`; else null */
  instead(file: string): string | null {
    if (this.#seen.has(file)) return this.#seen.get(file)!
    const found = UmdMains.#module(file)
    this.#seen.set(file, found)
    return found
  }

  static #module(file: string): string | null {
    const pkgDir = UmdMains.packageDir(file)
    if (pkgDir === null) return null
    let pkg: { main?: unknown; module?: unknown; exports?: unknown }
    try {
      pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
    } catch {
      return null
    }
    // with exports the package says itself what node gets; main/module are only the fallback
    if (pkg.exports !== undefined || typeof pkg.main !== 'string' || typeof pkg.module !== 'string') return null
    if (UmdMains.#file(resolve(pkgDir, pkg.main)) !== file) return null
    const head = readFileSync(file, 'utf8').slice(0, 4096)
    if (!UmdMains.FACTORY.test(head) || !UmdMains.AMD.test(head)) return null
    return UmdMains.#file(resolve(pkgDir, pkg.module))
  }

  /** the directory of the package.json nearest above `file` that names a package */
  static packageDir(file: string): string | null {
    for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
      const json = join(dir, 'package.json')
      if (!existsSync(json)) continue
      try {
        if (typeof (JSON.parse(readFileSync(json, 'utf8')) as { name?: unknown }).name === 'string') return dir
      } catch {
        return null
      }
    }
    return null
  }

  /** `path` as node resolves a package entry: the file itself, with .js added, or the directory's index.js */
  static #file(path: string): string | null {
    for (const candidate of [path, `${path}.js`, join(path, 'index.js')]) {
      try {
        if (statSync(candidate).isFile()) return candidate
      } catch {
        // not there: try the next candidate
      }
    }
    return null
  }

  /** the Bun plugin: bare imports that resolve to a UMD main go to the package's ES module build */
  static plugin(): Bun.BunPlugin {
    const umd = new UmdMains()
    return {
      name: 'acde-umd-main',
      setup: (build) => {
        build.onResolve({ filter: /^(?![./]|node:|bun:|acde:)[^:]/ }, (args) => {
          if (!args.importer) return undefined
          let file: string
          try {
            file = Bun.resolveSync(args.path, dirname(args.importer))
          } catch {
            return undefined
          }
          const instead = umd.instead(file)
          return instead === null ? undefined : { path: instead }
        })
      },
    }
  }
}
