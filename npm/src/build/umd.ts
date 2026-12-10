import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export class UmdMains {
  static readonly FACTORY = /\bfactory\(\s*require\s*,\s*exports\s*\)/
  static readonly AMD = /\bdefine\.amd\b/
  readonly #seen = new Map<string, string | null>()

  instead(file: string): string | null {
    if (this.#seen.has(file)) return this.#seen.get(file)!
    const found = UmdMains.#module(file)
    this.#seen.set(file, found)
    return found
  }

  static #module(file: string): string | null {
    const pkgDir = UmdMains.#packageDir(file)
    if (pkgDir === null) return null
    let pkg: { main?: unknown; module?: unknown; exports?: unknown }
    try {
      pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
    } catch {
      return null
    }
    if (pkg.exports !== undefined || typeof pkg.main !== 'string' || typeof pkg.module !== 'string') return null
    if (UmdMains.#file(resolve(pkgDir, pkg.main)) !== file) return null
    const head = readFileSync(file, 'utf8').slice(0, 4096)
    if (!UmdMains.FACTORY.test(head) || !UmdMains.AMD.test(head)) return null
    return UmdMains.#file(resolve(pkgDir, pkg.module))
  }

  static #packageDir(file: string): string | null {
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

  static #file(path: string): string | null {
    return [path, `${path}.js`, join(path, 'index.js')].find((candidate) => statSync(candidate, { throwIfNoEntry: false })?.isFile()) ?? null
  }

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
