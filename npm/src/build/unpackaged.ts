import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { NativeBinary } from '../electron/addons.ts'

interface Program {
  readonly path: string
  readonly size: number
}

export class Unpackaged {
  static readonly MAX_FILES = 50_000
  static readonly MIN_SIZE = 64
  static readonly SHOWN = 3
  static readonly HOW = 'acde packages public/, what the build makes and backend.files, nothing else: '
    + 'list them in backend.files to run them from the backend, or put them under public/'

  static find(dir: string, out: string, leftOut: readonly string[] = [], limit = Unpackaged.MAX_FILES): string[] {
    const root = resolve(dir)
    const skip = new Set([resolve(out), ...leftOut.map((path) => resolve(path))])
    const found = Unpackaged.#programs(root, limit, (path, name) => name === 'node_modules' || name.startsWith('.') || skip.has(path))
    if (!found || found.length === 0) return []
    const inPackage = Unpackaged.#programs(resolve(out), limit, () => false)
    if (!inPackage) return []
    const packaged = new Map<number, string[]>()
    for (const program of inPackage) packaged.set(program.size, [...(packaged.get(program.size) ?? []), program.path])
    const hashes = new Map<string, string>()
    const hash = (path: string) => {
      let known = hashes.get(path)
      if (known === undefined) hashes.set(path, (known = createHash('sha256').update(readFileSync(path)).digest('hex')))
      return known
    }
    const left = found.filter((program) => !(packaged.get(program.size) ?? []).some((copy) => hash(copy) === hash(program.path)))
    const groups = new Map<string, string[]>()
    for (const program of left) {
      const parts = relative(root, program.path).split(sep)
      const key = parts.length > 1 ? `${parts[0]}/` : parts[0]!
      groups.set(key, [...(groups.get(key) ?? []), parts.join('/')])
    }
    return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, paths]) => Unpackaged.#line(key, paths.sort()))
  }

  static #line(key: string, paths: readonly string[]): string {
    if (!key.endsWith('/')) return `${key}: a native program is not in the package; ${Unpackaged.HOW}`
    const shown = paths.slice(0, Unpackaged.SHOWN).join(', ')
    const more = paths.length > Unpackaged.SHOWN ? ` and ${paths.length - Unpackaged.SHOWN} more` : ''
    const what = paths.length === 1 ? 'a native program is' : `${paths.length} native programs are`
    return `${key}: ${what} not in the package (${shown}${more}); ${Unpackaged.HOW}`
  }

  static #programs(root: string, limit: number, skipped: (path: string, name: string) => boolean): Program[] | null {
    const programs: Program[] = []
    const pending = [root]
    let seen = 0
    while (pending.length > 0) {
      const at = pending.pop()!
      let names: string[]
      try {
        names = readdirSync(at)
      } catch {
        continue
      }
      for (const name of names) {
        const path = join(at, name)
        if (skipped(path, name)) continue
        const stat = lstatSync(path, { throwIfNoEntry: false })
        if (!stat) continue
        if (stat.isDirectory()) pending.push(path)
        if (!stat.isFile()) continue
        if (++seen > limit) return null
        if (stat.size >= Unpackaged.MIN_SIZE && Unpackaged.#native(path)) programs.push({ path, size: stat.size })
      }
    }
    return programs
  }

  static #native(path: string): boolean {
    let fd: number
    try {
      fd = openSync(path, 'r')
    } catch {
      return false
    }
    try {
      const head = Buffer.alloc(NativeBinary.HEAD)
      return NativeBinary.format(head.subarray(0, readSync(fd, head, 0, head.length, 0))) !== null
    } finally {
      closeSync(fd)
    }
  }
}
