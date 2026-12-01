import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'

const CODE = new Set(['.js', '.mjs', '.cjs', '.html'])
const MOST_BYTES = 32 * 1024 * 1024

export interface DeclaringApp {
  readonly id: string
  readonly actions?: readonly { readonly name: string }[]
}

export function unhandled(apps: readonly DeclaringApp[], code: string): string[] {
  const named = (name: string) => ['\'', '"', '`'].some((quote) => code.includes(`${quote}${name}${quote}`))
  return apps.flatMap((app) => (app.actions ?? []).filter((action) => !named(action.name)).map((action) =>
    `app ${app.id} declares the action ${action.name}, but its built code never names it, so no handler can be `
      + `registered for it (acde:actions handle) and a call answers no_handler`))
}

function codeOf(dir: string): string | null {
  const parts: string[] = []
  let bytes = 0
  const walk = (at: string): boolean => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const path = join(at, entry.name)
      if (entry.isDirectory()) {
        if (!walk(path)) return false
        continue
      }
      if (!entry.isFile() || !CODE.has(extname(entry.name))) continue
      bytes += statSync(path).size
      if (bytes > MOST_BYTES) return false
      parts.push(readFileSync(path, 'utf8'))
    }
    return true
  }
  return walk(dir) ? parts.join('\n') : null
}

export function unhandledActions(dir: string): string[] {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { acde?: { apps?: readonly DeclaringApp[] } }
  const apps = (manifest.acde?.apps ?? []).filter((app) => (app.actions ?? []).length > 0)
  if (apps.length === 0) return []
  const code = codeOf(dir)
  return code === null ? [] : unhandled(apps, code)
}
