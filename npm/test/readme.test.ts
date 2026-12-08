import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dir, '..', '..')

describe('the CES install commands in the READMEs and the skill', () => {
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

  test("the skill's install, agents and doctor pages name this CES release's channel only", () => {
    const version = (JSON.parse(readFileSync(join(ROOT, 'npm', 'package.json'), 'utf8')) as { version: string }).version
    const base = `https://dl.0x00.community/ces/acdev/ces-${/-ces\.(\d+)$/.exec(version)![1]}`
    const references = join(ROOT, 'npm', 'skills', 'acdev', 'references')
    const pages = { 'start/install.md': ['curl', 'irm', 'base='], 'guide/agents.md': ['curl', 'irm'], 'guide/doctor.md': ['curl'] }
    for (const [page, uses] of Object.entries(pages)) {
      const text = readFileSync(join(references, page), 'utf8')
      if (uses.includes('curl')) expect(text, page).toContain(`curl -fsSL ${base}/install.sh | sh`)
      if (uses.includes('irm')) expect(text, page).toContain(`irm ${base}/install.ps1 | iex`)
      if (uses.includes('base=')) expect(text, page).toContain(`base=${base}\n`)
      expect(text, page).not.toMatch(/(curl -fsSL|irm|base=|\$base = ')['"]?https:\/\/dl\.0x00\.community\/acdev\b/)
      expect(text, page).not.toContain('https://dl.0x00.community/acdev/install.md')
    }
  })
})
