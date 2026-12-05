import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Pkgs } from '../../src/pkgs.ts'

const ROOT = join(import.meta.dir, '../..')
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8')
const INSTALLERS = '../scripts/release'

describe('the install scripts', () => {
  test('the install scripts only install the npm package acde', () => {
    const [sh, ps1] = [read(`${INSTALLERS}/install.sh`), read(`${INSTALLERS}/install.ps1`)]
    expect(Pkgs.scriptProblems(sh, ps1)).toEqual([])
    expect(Pkgs.scriptProblems(`${sh}\nmkdir -p "$HOME/.acdev"\n`, ps1.replaceAll('install -g', 'ci')))
      .toEqual([
        'install.sh: names an ~/.acdev install (.acdev); the installers only install the npm package acde',
        'install.ps1: does not install acde with npm install -g',
      ])
  })

  test('install.md, AGENTS.md, docs/ and the skill name no other address for acde or acdert', () => {
    const skill = join('skills', 'acdev')
    const markdown = (dir: string) => readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.md')).map((file) => join(dir, file))
    const pages = [`${INSTALLERS}/install.md`, '../AGENTS.md', join(skill, 'SKILL.md'),
      ...markdown(join(skill, 'references')), ...markdown('../docs')]
    const stale = pages.filter((page) => /https?:\/\/[^\s`'"]+\/(?:acde|acdert)\/install\.(?:sh|ps1|md)/.test(
      read(page).replaceAll(`${Pkgs.ACDEV}/install.`, '')))
    expect(stale).toEqual([])
    expect(read(`${INSTALLERS}/install.md`)).toContain(`curl -fsSL ${Pkgs.ACDEV}/install.sh | sh`)
    expect(read(`${INSTALLERS}/install.md`)).toContain(`irm ${Pkgs.ACDEV}/install.ps1 | iex`)
  })
})
