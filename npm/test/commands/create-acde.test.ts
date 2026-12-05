import { afterAll, describe, expect, test } from 'bun:test'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { which } from 'acde/launcher'
import { cleanup, collect, env, tmp, WINDOWS } from '../helpers.ts'

const CREATE = join(import.meta.dir, '../../create-acde')
const ACDE = JSON.parse(readFileSync(join(import.meta.dir, '../../package.json'), 'utf8')) as { version: string }

afterAll(cleanup)

interface Placed {
  readonly create: string
  readonly log: string
  readonly path: string
}

function place(acde: 'installed' | 'missing' | 'no bin' = 'installed'): Placed {
  const root = tmp()
  const log = join(root, 'ran.log')
  const modules = join(root, 'node_modules')
  const create = join(modules, 'create-acde', 'index.mjs')
  mkdirSync(join(modules, 'create-acde'), { recursive: true })
  copyFileSync(join(CREATE, 'index.mjs'), create)
  copyFileSync(join(CREATE, 'package.json'), join(modules, 'create-acde', 'package.json'))
  if (acde !== 'missing') {
    mkdirSync(join(modules, 'acde', 'bin'), { recursive: true })
    const bin = acde === 'installed' ? { acde: './bin/acde-cli.js' } : {}
    writeFileSync(join(modules, 'acde', 'package.json'), JSON.stringify({
      name: 'acde', version: ACDE.version, type: 'module', bin, exports: { './package.json': './package.json' },
    }))
    writeFileSync(join(modules, 'acde', 'bin', 'acde-cli.js'), [
      "import { appendFileSync } from 'node:fs'",
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ from: 'package', argv: process.argv.slice(2), agent: process.env.npm_config_user_agent ?? null }) + '\\n')`,
      "if (process.env.FAKE_ACDE_SIGNAL) process.kill(process.pid, process.env.FAKE_ACDE_SIGNAL)",
      "else process.exit(Number(process.env.FAKE_ACDE_CODE ?? 0))",
      "await new Promise(() => {})",
    ].join('\n'))
  }
  const path = join(root, 'path')
  mkdirSync(path)
  const elsewhere = `${JSON.stringify(process.execPath)} -e "require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ from: 'PATH' }) + '\\\\n')"`
  writeFileSync(join(path, WINDOWS ? 'acde.cmd' : 'acde'), WINDOWS ? `@echo off\r\n${elsewhere}\r\n` : `#!/bin/sh\n${elsewhere}\n`, { mode: 0o755 })
  writeFileSync(log, '')
  return { create, log, path }
}

function ran(log: string): Record<string, unknown>[] {
  return readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
}

function create(placed: Placed, args: string[], extra: Record<string, string> = {}, runtime = process.execPath) {
  const PATH = [placed.path, ...(env({})['PATH'] ?? '').split(WINDOWS ? ';' : ':')].join(WINDOWS ? ';' : ':')
  return collect([runtime, placed.create, ...args], { cwd: tmp(), env: env({ PATH, npm_config_user_agent: 'npm/11.0.0 node/v24.0.0', ...extra }) })
}

describe('create-acde runs acde new from the acde it depends on', () => {
  test('it depends on acde at exactly acde\'s version, and ships only index.mjs', () => {
    const pkg = JSON.parse(readFileSync(join(CREATE, 'package.json'), 'utf8')) as Record<string, unknown>
    expect(pkg['dependencies']).toEqual({ acde: ACDE.version })
    expect(pkg['files']).toEqual(['index.mjs'])
    expect(pkg['bin']).toEqual({ 'create-acde': './index.mjs' })
  })

  test('the arguments reach acde new unchanged, never an acde on PATH, and then it points at npx acde dev', async () => {
    const placed = place()
    const args = ['my app', '--template', 'html', '--label', 'My "App"', '--yes', '--', '-x']
    const done = await create(placed, args)
    expect(done.code).toBe(0)
    expect(ran(placed.log)).toEqual([{ from: 'package', argv: ['new', ...args], agent: 'npm/11.0.0 node/v24.0.0' }])
    expect(done.stdout).toBe('create-acde: to run the project, go into its directory and run npx acde dev\n')
  })

  test('the exit code of acde new passes through, and only success points at acde dev', async () => {
    for (const code of [1, 2, 7]) {
      const placed = place()
      const failed = await create(placed, ['x'], { FAKE_ACDE_CODE: String(code) })
      expect(failed.code).toBe(code)
      expect(failed.stdout).toBe('')
    }
  })

  test.skipIf(WINDOWS)('acde new ended by Ctrl+C exits 3, by another signal 1', async () => {
    expect((await create(place(), ['x'], { FAKE_ACDE_SIGNAL: 'SIGINT' })).code).toBe(3)
    expect((await create(place(), ['x'], { FAKE_ACDE_SIGNAL: 'SIGTERM' })).code).toBe(1)
  })

  test('without its acde it says so and exits 1, offering no installer and looking nowhere else', async () => {
    const missing = place('missing')
    const none = await create(missing, ['x'])
    expect(none.code).toBe(1)
    expect(none.stderr).toBe('create-acde: the acde package it depends on is not installed next to it: run npm create acde@latest again\n')
    expect(ran(missing.log)).toEqual([])
    const broken = place('no bin')
    const hollow = await create(broken, ['x'])
    expect(hollow.code).toBe(1)
    expect(hollow.stderr).toContain('has no acde command: run npm create acde@latest again')
  })

  test.skipIf(!which('node'))('it runs on Node.js too', async () => {
    const placed = place()
    const done = await create(placed, ['x', '--yes'], {}, which('node')!)
    expect(done.code).toBe(0)
    expect(ran(placed.log)).toEqual([{ from: 'package', argv: ['new', 'x', '--yes'], agent: 'npm/11.0.0 node/v24.0.0' }])
  })
})
