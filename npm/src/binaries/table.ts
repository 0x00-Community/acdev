import type { Kind } from './kinds.ts'

export interface Row {
  readonly uses: readonly Kind[]
  readonly starts: boolean
}

const none: Row = { uses: [], starts: false }
const starts = (...uses: Kind[]): Row => ({ uses, starts: true })
const talks = (...uses: Kind[]): Row => ({ uses, starts: false })

export const SESSION_COMMANDS = [
  'webs', 'eval', 'shot', 'inspect', 'query', 'act', 'input', 'console', 'network', 'screen', 'open', 'appearance', 'pointer',
  'render', 'hit', 'explain', 'timeline', 'choose', 'drop', 'permissions', 'allow', 'deny', 'revoke', 'action', 'call',
  'approvals', 'evidence', 'wait', 'stop',
] as const

export const TABLE: Readonly<Record<string, Row>> = {
  new: none,
  check: none,
  build: none,
  install: none,
  uninstall: none,
  sdk: none,
  skills: none,
  help: none,
  version: none,
  dev: starts('acdev-win'),
  test: starts('acdev-win'),
  'test --vm': talks('acdev-vm'),
  mcp: starts('acdev-win'),
  devtools: talks('acdev-win'),
  ...Object.fromEntries(SESSION_COMMANDS.map((name) => [name, talks('acdev-win')])),
  doctor: starts('acdev-win', 'acdev-vm'),
  vm: starts('acdev-vm'),
  push: talks('acdev-vm'),
}

export function row(command: string, flags: ReadonlyMap<string, string> = new Map()): Row {
  const variant = command === 'test' && flags.has('vm') ? 'test --vm' : command
  const found = TABLE[variant]
  if (!found) throw new Error(`acde has no row for ${JSON.stringify(variant)} in its binary table`)
  return found
}

export function flagsOf(command: string): string[] {
  const rows = Object.entries(TABLE).filter(([name]) => name === command || name.startsWith(`${command} `)).map(([, r]) => r)
  return [...new Set(rows.filter((r) => r.starts).flatMap((r) => r.uses))]
}
