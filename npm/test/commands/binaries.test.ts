import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { platformKey, row, TABLE } from '../../src/binaries/index.ts'
import { API_LEVEL } from '../../src/manifest/index.ts'
import { fakeBinary, versionLine } from '../binaries/fake.ts'
import { cleanup, collect, env, standIn, tmp } from '../helpers.ts'

const CLI = join(import.meta.dir, '../../src/cli.ts')

afterAll(cleanup)

function home(): Record<string, string> {
  const dir = tmp()
  return { HOME: dir, USERPROFILE: dir, XDG_CACHE_HOME: join(dir, 'cache'), LOCALAPPDATA: join(dir, 'local') }
}

function cli(args: string[], cwd: string, extra: Record<string, string> = {}) {
  return collect([process.execPath, CLI, ...args], { cwd, env: env(extra) })
}

function asked(log: string): string[][] {
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : []
}

describe('acde checks the binary before it starts it', () => {
  test('an acdev-win that speaks another protocol is refused before building, and is never asked to serve', async () => {
    const s = standIn()
    const log = join(s.root, 'asked.log')
    const other = fakeBinary(join(s.root, 'other', 'acdev-win'), {
      said: versionLine('acdev-win', '9.0.0', { level: API_LEVEL, min: API_LEVEL, protocol: 2 }), log,
    })
    const out = join(s.root, 'out')
    const ran = await cli(['dev', '--out', out, '--acdev-win', other], s.project, { ...s.env, ...home() })
    expect(ran.code).toBe(1)
    expect(ran.stderr).toContain(`acdev-win (window emulation) at ${other} speaks protocol 2, and acde `)
    expect(ran.stderr).toContain('change the --acdev-win argument, or use acdev-win ')
    expect(asked(log)).toEqual([['--version']])
    expect(existsSync(out)).toBe(false)
  }, 30_000)

  test('given by argument, any version that speaks the protocol and runs the app\'s level is accepted', async () => {
    const s = standIn()
    const ran = await cli(['--version', '--acdev-win', s.acdevWin], s.project, { ...s.env, ...home() })
    expect(ran.code).toBe(0)
    expect(ran.stdout.split('\n')[2]).toStartWith('acdev-win 0.0.0 (contract level ')
  }, 30_000)

  test('the --version answer is kept by path, modification time and size, so a second start asks nothing', async () => {
    const s = standIn()
    const log = join(s.root, 'asked.log')
    const win = fakeBinary(join(s.root, 'own', 'acdev-win'), {
      said: versionLine('acdev-win', '9.0.0', { level: API_LEVEL, min: API_LEVEL }), log,
    })
    const vars = { ...s.env, ...home() }
    expect((await cli(['--version', '--acdev-win', win], s.project, vars)).code).toBe(0)
    expect((await cli(['--version', '--acdev-win', win], s.project, vars)).code).toBe(0)
    expect(asked(log)).toEqual([['--version']])
    const cache = JSON.parse(readFileSync(join(vars['HOME']!, process.platform === 'darwin' ? 'Library/Caches' : 'cache', 'acde', 'binaries.json'), 'utf8')) as Record<string, { said: string }>
    expect(Object.values(cache).map((entry) => entry.said)).toEqual([versionLine('acdev-win', '9.0.0', { level: API_LEVEL, min: API_LEVEL })])
  }, 30_000)

  test('a missing binary is named with the way to get only that kind', async () => {
    const s = standIn()
    const ran = await cli(['dev'], s.project, { ...s.env, ...home() })
    expect(ran.code).toBe(1)
    expect(ran.stderr).toContain(`acdev-win (window emulation) is not installed: no @dopame/acdev-win-${platformKey()}`)
    expect(ran.stderr).toContain('pass --acdev-win <path of an acdev-win build>')
    expect(ran.stderr).not.toContain('acdev-vm')
  }, 30_000)

  test('acde vm checks an --acdev-vm it is given before the subcommand runs; start needs one', async () => {
    const s = standIn()
    const env = { ...s.env, ...home() }
    const at = ['--vm-dir', join(s.root, 'vm-state')]
    const log = join(s.root, 'asked.log')
    const old = fakeBinary(join(s.root, 'vm', 'acdev-vm'), { said: versionLine('acdev-vm', '1.0.0', { protocol: 7 }), log })
    const refused = await cli(['vm', 'status', ...at, '--acdev-vm', old], s.project, env)
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain(`acdev-vm (VM emulation) at ${old} speaks protocol 7`)
    expect(asked(log)).toEqual([['--version']])
    const plain = await cli(['vm', 'status', ...at], s.project, env)
    expect(plain.stdout).toContain('guest: not running')
    expect(plain.stderr).not.toContain('acdev-vm (VM emulation)')
    const start = await cli(['vm', 'start', ...at, '--headless'], s.project, env)
    expect(start.code).toBe(1)
    expect(start.stderr).toContain('acdev-vm (VM emulation) is not installed')
  }, 30_000)
})

describe('one table says which binary each command uses', () => {
  test('acde --help lists every command, and every command has a row', async () => {
    const ran = await cli(['--help'], tmp())
    expect(ran.code).toBe(0)
    const listed = [...ran.stdout.split('Options:')[0]!.matchAll(/^ {2}([a-z]+) {2,}/gm)].map((m) => m[1]!)
    expect(listed).toEqual(expect.arrayContaining(['new', 'check', 'build', 'dev', 'test', 'doctor', 'vm', 'mcp', 'push', 'devtools', 'stop']))
    expect(listed.filter((name) => !Object.hasOwn(TABLE, name))).toEqual([])
    for (const name of listed) expect(() => row(name)).not.toThrow()
  })

  test('only commands that start or probe a binary take its path; the others refuse it', async () => {
    const cwd = tmp()
    expect((await cli(['check', '--acdev-win', 'x'], cwd)).stderr).toBe('acde: check: unknown argument --acdev-win (acde check --help)\n')
    expect((await cli(['dev', '--acdev-vm', 'x'], cwd)).stderr).toBe('acde: dev: unknown argument --acdev-vm (acde dev --help)\n')
    expect((await cli(['eval', 'a', 'b', '--acdev-win', 'x'], cwd)).stderr).toBe('acde: eval: unknown argument --acdev-win (acde eval --help)\n')
    expect((await cli(['test', '--vm', '--acdev-win', 'x'], cwd)).stderr)
      .toBe('acde: test: --acdev-win is for window emulation, and --vm runs the tests in the VM; leave one out (acde test --help)\n')
  })
})
