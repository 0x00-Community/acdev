import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { packageRoot } from 'acde/launcher'

declare const ACDEV_SDK_VERSION: string | undefined

export class Versions {
  static acde(): string {
    const file = join(import.meta.dirname, '..', 'package.json')
    return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version
  }

  static sdk(): string {
    if (typeof ACDEV_SDK_VERSION === 'string') return ACDEV_SDK_VERSION
    const file = join(packageRoot(), 'node_modules', '@acde', 'api', 'package.json')
    try {
      return (JSON.parse(readFileSync(file, 'utf8')) as { version: string }).version
    } catch {
      return 'unknown'
    }
  }

  static newer(a: string, b: string): boolean {
    return Versions.#compare(a, b) > 0
  }

  static #compare(a: string, b: string): number {
    const [x, y] = [Versions.#parse(a), Versions.#parse(b)]
    for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!
    if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length
    for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
      const order = Versions.#identifiers(x.pre[i]!, y.pre[i]!)
      if (order !== 0) return order
    }
    return x.pre.length - y.pre.length
  }

  static #parse(version: string): { core: number[]; pre: string[] } {
    const [core = '', ...pre] = version.split('+', 1)[0]!.split('-')
    const prerelease = pre.join('-')
    const parts = core.split('.')
    return { core: [0, 1, 2].map((i) => Number.parseInt(parts[i] ?? '', 10) || 0), pre: prerelease ? prerelease.split('.') : [] }
  }

  static #identifiers(p: string, q: string): number {
    if (p === q) return 0
    const [m, n] = [/^\d+$/.test(p), /^\d+$/.test(q)]
    if (m && n) return Number(p) - Number(q)
    if (m !== n) return m ? -1 : 1
    return p < q ? -1 : 1
  }
}
