import type { Kind } from './kinds.ts'

export type How = 'starts' | 'later' | 'probes' | 'talks' | 'none'

export interface Row {
  readonly uses: readonly Kind[]
  readonly how: How
}

const none: Row = { uses: [], how: 'none' }
const starts = (...uses: Kind[]): Row => ({ uses, how: 'starts' })
const later = (...uses: Kind[]): Row => ({ uses, how: 'later' })
const probes = (...uses: Kind[]): Row => ({ uses, how: 'probes' })
const talks = (...uses: Kind[]): Row => ({ uses, how: 'talks' })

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
  mcp: later('acdev-win'),
  vm: later('acdev-vm'),
  doctor: probes('acdev-win', 'acdev-vm'),
  devtools: talks('acdev-win'),
  push: talks('acdev-vm'),
  ...Object.fromEntries(SESSION_COMMANDS.map((name) => [name, talks('acdev-win')])),
}

export function row(command: string, flags: ReadonlyMap<string, string> = new Map()): Row {
  const variant = command === 'test' && flags.has('vm') ? 'test --vm' : command
  const found = Object.hasOwn(TABLE, variant) ? TABLE[variant] : undefined
  if (!found) throw new Error(`acde has no row for ${JSON.stringify(variant)} in its binary table`)
  return found
}

export function flagsOf(command: string): string[] {
  const rows = Object.entries(TABLE).filter(([name]) => name === command || name.startsWith(`${command} `)).map(([, r]) => r)
  return [...new Set(rows.filter((r) => r.how !== 'talks' && r.how !== 'none').flatMap((r) => r.uses))]
}
