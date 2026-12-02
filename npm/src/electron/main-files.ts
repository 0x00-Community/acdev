import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const SPECIFIER = /(?:\brequire\s*\(\s*|\bimport\s*\(\s*|\bfrom\s+|\bimport\s+)(['"`])(\.{1,2}\/[^'"`]+)\1/g
const EXTENSIONS = ['', '.js', '.cjs', '.mjs', '.json', '/index.js', '/index.cjs', '/index.mjs']

export class MainFiles {
  static closure(root: string, entry: string): string[] {
    const seen = new Set<string>()
    const queue = [MainFiles.#resolve(resolve(root, entry))].filter((file): file is string => file !== null)
    while (queue.length > 0) {
      const file = queue.pop()!
      if (seen.has(file)) continue
      seen.add(file)
      if (file.endsWith('.json')) continue
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(SPECIFIER)) {
        const found = MainFiles.#resolve(resolve(dirname(file), match[2]!))
        if (found && !relative(root, found).split(sep).includes('node_modules')) queue.push(found)
      }
    }
    return [...seen].map((file) => relative(root, file).split(sep).join('/')).sort()
  }

  static digest(root: string, entry: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const file of MainFiles.closure(root, entry)) out[file] = createHash('sha256').update(readFileSync(join(root, file))).digest('hex')
    return out
  }

  static #resolve(path: string): string | null {
    for (const extension of EXTENSIONS) {
      const file = path + extension
      if (existsSync(file) && statSync(file).isFile()) return file
    }
    return null
  }
}
