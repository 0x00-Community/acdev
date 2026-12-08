import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { packageRoot } from 'acdev/launcher'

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

  // Semantic versioning's order: a prerelease (1.2.3-ces.5) comes before its release (1.2.3); build metadata (+…) does
  // not count.
  static newer(a: string, b: string): boolean {
    return Versions.compare(a, b) > 0
  }

  static compare(a: string, b: string): number {
    const parse = (v: string) => {
      const [core = '', ...pre] = v.split('+', 1)[0]!.split('-')
      const prerelease = pre.join('-')
      return { core: core.split('.').slice(0, 3).map((part) => Number.parseInt(part, 10) || 0), pre: prerelease ? prerelease.split('.') : [] }
    }
    const [x, y] = [parse(a), parse(b)]
    for (let i = 0; i < 3; i++) if ((x.core[i] ?? 0) !== (y.core[i] ?? 0)) return (x.core[i] ?? 0) - (y.core[i] ?? 0)
    if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length
    for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
      const [p, q] = [x.pre[i]!, y.pre[i]!]
      if (p === q) continue
      const [m, n] = [/^\d+$/.test(p), /^\d+$/.test(q)]
      if (m && n) return Number(p) - Number(q)
      if (m !== n) return m ? -1 : 1
      return p < q ? -1 : 1
    }
    return x.pre.length - y.pre.length
  }
}
