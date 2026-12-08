import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')

describe('the CES install commands in the READMEs', () => {
  test("name this CES release's installers, not the global channel's", () => {
    const version = (JSON.parse(readFileSync(join(ROOT, 'npm', 'package.json'), 'utf8')) as { version: string }).version
    const ces = /^\d+\.\d+\.\d+-ces\.(\d+)$/.exec(version)
    expect(ces, `${version} is a CES version`).not.toBeNull()
    const base = `https://dl.0x00.community/ces/acdev/ces-${ces![1]}`
    for (const readme of ['README.md', 'README.zh-CN.md', 'docs/humans/features/setup/install.md']) {
      const text = readFileSync(join(ROOT, readme), 'utf8')
      expect(text, readme).toContain(`curl -fsSL ${base}/install.sh | sh`)
      expect(text, readme).toContain(`irm ${base}/install.ps1 | iex`)
      expect(text, readme).not.toMatch(/(curl -fsSL|irm) https:\/\/dl\.0x00\.community\/acdev\/install/)
    }
  })
})
