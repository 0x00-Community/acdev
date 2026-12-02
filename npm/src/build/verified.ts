import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync, renameSync, type Stats } from 'node:fs'
import { extname, join } from 'node:path'

const MAGICS = [
  0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, // Mach-O
  0xcafebabe, 0xbebafeca, // Mach-O universal
  0x7f454c46, // ELF
]
const NATIVE_EXTENSIONS = new Set(['.node', '.dylib', '.so'])

/**
 * Native code the system has checked keeps its file across rebuilds. macOS checks a Mach-O file the first time a
 * process loads or runs it (its code signature; XProtect for a file with provenance) and remembers the answer for
 * that file, not for its bytes: a rebuild that writes the same binary anew makes the next start pay the check again.
 * For VSCodium under `acdev dev` that was 230–450 ms for each `.node` addon its main process loads, four of them on
 * its way to the first window. So where the new output holds a native binary with the same bytes and mode as the
 * previous output at the same path, the previous file moves in (a rename keeps the file the check remembered).
 */
export class VerifiedBinaries {
  /** moves the unchanged native binaries of `previous` into `next`; how many it moved */
  static keep(previous: string, next: string): number {
    let kept = 0
    const visit = (relative: string) => {
      const into = join(next, relative)
      for (const name of readdirSync(into)) {
        const path = join(relative, name)
        const fresh = lstatSync(join(next, path))
        if (fresh.isDirectory()) visit(path)
        else if (fresh.isFile() && VerifiedBinaries.#candidate(name, fresh) && VerifiedBinaries.#same(join(previous, path), join(next, path), fresh)) {
          renameSync(join(previous, path), join(next, path))
          kept++
        }
      }
    }
    visit('')
    return kept
  }

  static #candidate(name: string, stat: Stats): boolean {
    return stat.size >= 4 && (NATIVE_EXTENSIONS.has(extname(name)) || (stat.mode & 0o111) !== 0)
  }

  static #same(old: string, fresh: string, stat: Stats): boolean {
    let before: Stats
    try {
      before = lstatSync(old)
    } catch {
      return false
    }
    if (!before.isFile() || before.size !== stat.size || before.mode !== stat.mode || !VerifiedBinaries.#native(fresh)) return false
    return readFileSync(old).equals(readFileSync(fresh))
  }

  static #native(file: string): boolean {
    const head = Buffer.alloc(4)
    const fd = openSync(file, 'r')
    try {
      if (readSync(fd, head, 0, 4, 0) < 4) return false
    } finally {
      closeSync(fd)
    }
    return MAGICS.includes(head.readUInt32BE(0))
  }
}
