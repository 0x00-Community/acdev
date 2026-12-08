import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { AGENT as PUSH_AGENT } from '../../src/push/index.ts'
import { AGENT as STUCK_AGENT } from '../../src/evidence/guest.ts'

const SRC = join(import.meta.dir, '..', '..', 'src')

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : [])
}

// NixOS guests have /bin/sh and nothing else in /bin or /usr/bin; acdevd finds a command by name on its PATH.
describe('commands run in the guest', () => {
  test('are named, not given as /bin or /usr/bin paths (other than /bin/sh)', () => {
    const found: string[] = []
    for (const file of sources(SRC)) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/(?:\.(?:run|detach)\(|\bargv = )\[\s*'(\/[^']*)'/g)) {
        if (match[1] !== '/bin/sh') found.push(`${relative(SRC, file)}: ${match[1]}`)
      }
    }
    expect(found).toEqual([])
    expect(PUSH_AGENT).toBe('acdev-agent')
    expect(STUCK_AGENT).toBe('acdev-agent')
  })
})
