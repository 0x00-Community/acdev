import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { PackageManager } from '../pm.ts'
import { exe, KINDS, type Kind, PLATFORMS, platformKey, platformPackage } from './kinds.ts'

export type Source = 'argument' | 'package'

export interface Found {
  readonly kind: Kind
  readonly path: string
  readonly source: Source
  readonly from: string
}

export interface Missing {
  readonly kind: Kind
  readonly path: null
  readonly source: Source
  readonly reason: string
  readonly fix: string
}

export type Place =
  | { readonly kind: 'checkout'; readonly root: string }
  | { readonly kind: 'project'; readonly dir: string }
  | { readonly kind: 'global' }

export interface Lookup {
  readonly root: string
  readonly version: string
  readonly key?: string
  readonly cwd?: string
}

export class Finder {
  static find(kind: Kind, given: string | undefined, lookup: Lookup): Found | Missing {
    if (given !== undefined) {
      if (given === '') return Finder.missing(kind, 'argument', `--${KINDS[kind].flag} needs the path of an ${kind} binary`, lookup)
      return { kind, path: resolve(lookup.cwd ?? process.cwd(), given), source: 'argument', from: `--${KINDS[kind].flag}` }
    }
    const key = lookup.key ?? platformKey()
    if (!(PLATFORMS as readonly string[]).includes(key)) {
      return Finder.missing(kind, 'package', `${kind} (${KINDS[kind].what}) has no package for ${key}`, lookup)
    }
    const name = platformPackage(kind, key)
    const dir = Finder.resolve(name, join(lookup.root, 'package.json'))
      ?? Finder.through(KINDS[kind].umbrella, name, join(lookup.root, 'package.json'))
    if (dir === null) return Finder.missing(kind, 'package', `${kind} (${KINDS[kind].what}) is not installed: no ${name}`, lookup)
    return { kind, path: join(dir, 'bin', exe(kind, key.split('-')[0])), source: 'package', from: name }
  }

  static resolve(name: string, from: string): string | null {
    try {
      return dirname(createRequire(from).resolve(`${name}/package.json`))
    } catch {
      return null
    }
  }

  static through(umbrella: string, name: string, from: string): string | null {
    const top = Finder.resolve(umbrella, from)
    return top === null ? null : Finder.resolve(name, join(top, 'package.json'))
  }

  static missing(kind: Kind, source: Source, reason: string, lookup: Lookup): Missing {
    return { kind, path: null, source, reason, fix: Finder.install(kind, lookup) }
  }

  static place(root: string): Place {
    const parts = root.split(sep)
    const at = parts.lastIndexOf('node_modules')
    if (at < 0) return existsSync(join(root, 'src', 'cli.ts')) ? { kind: 'checkout', root: resolve(root, '..') } : { kind: 'global' }
    const above = parts.slice(0, at).join(sep) || sep
    if (/^(?:_npx|bunx-.*)$/.test(basename(dirname(above))) || /^bunx-/.test(basename(above))) return { kind: 'global' }
    return Finder.declares(join(above, 'package.json')) ? { kind: 'project', dir: above } : { kind: 'global' }
  }

  static declares(file: string): boolean {
    try {
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      return ['dependencies', 'devDependencies', 'optionalDependencies'].some((field) => {
        const deps = pkg[field]
        return deps !== null && typeof deps === 'object' && Object.hasOwn(deps, 'acde')
      })
    } catch {
      return false
    }
  }

  static package(kind: Kind, version: string, key: string = platformKey()): string {
    return kind === 'acdev-win' ? `${platformPackage(kind, key)}@${version}` : `${KINDS[kind].umbrella}@${version}`
  }

  static adds(dir: string): string {
    const pm = PackageManager.of(dir).name
    return pm === 'npm' ? 'npm install -D' : pm === 'bun' ? 'bun add -d' : `${pm} add -D`
  }

  static install(kind: Kind, lookup: Lookup): string {
    const key = lookup.key ?? platformKey()
    const flag = `--${KINDS[kind].flag}`
    if (!(PLATFORMS as readonly string[]).includes(key)) return `pass ${flag} <path> with an ${kind} built for this machine`
    const place = Finder.place(lookup.root)
    const wanted = Finder.package(kind, lookup.version, key)
    if (place.kind === 'checkout') {
      const built = kind === 'acdev-win' ? ` (cargo build --release in ${place.root} makes target/release/${exe(kind)})` : ''
      return `this acde runs from its checkout, which has no packages: pass ${flag} <path of an ${kind} build>${built}`
    }
    if (place.kind === 'project') return `install it into ${place.dir}: ${Finder.adds(place.dir)} ${wanted}`
    return `install it next to acde: npm install -g acde@${lookup.version} ${wanted}`
  }
}
