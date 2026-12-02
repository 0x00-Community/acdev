import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { TOKEN_SHAPES } from '../src/redaction/index.ts'
import { scanLeaks } from './shipped-rules.mjs'

export { compression, CSS_WASM } from './shipped-rules.mjs'

export interface Entry {
  readonly path: string
  readonly link: boolean
  readonly file: string
}

export function listFiles(root: string): Entry[] {
  const found: Entry[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name)
      const stat = lstatSync(file)
      const path = relative(root, file).split(sep).join('/')
      if (stat.isSymbolicLink()) found.push({ path, link: true, file })
      else if (stat.isDirectory()) walk(file)
      else found.push({ path, link: false, file })
    }
  }
  walk(root)
  return found
}

export function shipLeaks(root: string): string[] {
  return scanLeaks(root, {
    exists: existsSync, listFiles, tokenShapes: TOKEN_SHAPES,
    readLatin1: (file: string) => readFileSync(file).toString('latin1'),
  })
}

export function systemTar(args: string[]) {
  const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows'
  const exe = process.platform === 'win32' ? join(systemRoot, 'System32', 'tar.exe') : 'tar'
  return spawnSync(exe, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}
