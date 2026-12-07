import { packageRoot } from 'acde/launcher'
import { Versions } from '../versions.ts'
import { Binary, BinaryProblem, type Checked, type CheckOptions } from './check.ts'
import { Finder, type Found, type Missing } from './find.ts'
import type { Kind } from './kinds.ts'

export { Binary, BinaryProblem, VersionCache, type Checked, type CheckOptions, type Machine, type VersionLine } from './check.ts'
export { Finder, type Found, type Missing, type Place, type Source } from './find.ts'
export { GuestBuilds, type GuestChecked, type GuestFound } from './guest.ts'
export { KINDS, PLATFORMS, platformKey, platformPackage, type Kind } from './kinds.ts'
export { flagsOf, row, SESSION_COMMANDS, TABLE, type How, type Row } from './table.ts'

export interface Probed {
  readonly found: Found | Missing
  readonly checked: Checked | null
  readonly problem: BinaryProblem | null
}

export class Binaries {
  static options(extra: Partial<CheckOptions> = {}): CheckOptions {
    return { root: packageRoot(), version: Versions.acde(), ...extra }
  }

  static async require(kind: Kind, given: string | undefined, options: CheckOptions = Binaries.options()): Promise<Checked> {
    const found = Finder.find(kind, given, options)
    if (found.path === null) throw new BinaryProblem(kind, found.reason, found.fix)
    return await Binary.check(found, options)
  }

  static async probe(kind: Kind, given: string | undefined, options: CheckOptions = Binaries.options()): Promise<Probed> {
    const found = Finder.find(kind, given, options)
    if (found.path === null) return { found, checked: null, problem: new BinaryProblem(kind, found.reason, found.fix) }
    try {
      return { found, checked: await Binary.check(found, options), problem: null }
    } catch (error) {
      if (error instanceof BinaryProblem) return { found, checked: null, problem: error }
      throw error
    }
  }
}
