import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { findRuntime, requireRuntime } from '../../launcher.mjs'
import { cleanup, tmp, WINDOWS } from '../helpers.ts'

afterAll(cleanup)

const EXE = WINDOWS ? '.exe' : ''

function binary(path: string): string {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, '')
  chmodSync(path, 0o755)
  return path
}

function failure(): string | null {
  try {
    requireRuntime()
    return null
  } catch (error) {
    return (error as Error).message
  }
}

function checkout(): string {
  const root = join(tmp(), 'acdev')
  mkdirSync(join(root, 'src'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'acde', version: '0.0.5' }))
  writeFileSync(join(root, 'src', 'cli.ts'), '')
  return root
}

function install(): { root: string } {
  const root = join(tmp(), 'versions', '0.0.5', 'lib', 'acdev')
  mkdirSync(join(root, 'dist'), { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'acde', version: '0.0.5' }))
  writeFileSync(join(root, 'dist', 'cli.js'), '')
  return { root }
}

describe('launcher: where acde comes from', () => {
  const saved = {
    ACDEV_RUNTIME: process.env['ACDEV_RUNTIME'],
    PATH: process.env['PATH'],
    PATHEXT: process.env['PATHEXT'],
  }

  beforeEach(() => {
    delete process.env['ACDEV_RUNTIME']
    process.env['PATH'] = ''
    if (WINDOWS) process.env['PATHEXT'] = '.EXE'
  })

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  test('ACDEV_RUNTIME wins; one that does not exist is an error, not a silent fallback', () => {
    const mine = binary(join(tmp(), 'mine', `acdert${EXE}`))
    process.env['ACDEV_RUNTIME'] = mine
    expect(requireRuntime()).toBe(mine)
    process.env['ACDEV_RUNTIME'] = join(tmp(), 'gone')
    expect(failure()).toMatch(/^ACDEV_RUNTIME=.*gone: no such file/)
  })

  test('a runtime on PATH is not looked for: PATH has the CLI acdev', () => {
    const dir = tmp()
    binary(join(dir, `acdev${EXE}`))
    process.env['PATH'] = dir
    expect(() => requireRuntime()).toThrow('acdev needs the acde runtime')
  })

  test('an installed acdev takes the runtime the installer put in libexec; ACDEV_RUNTIME still wins', () => {
    const { root } = install()
    binary(join(root, '..', 'acde-api', 'package.json'))
    const beside = binary(join(root, '..', '..', 'libexec', `acde${EXE}`))
    const env = { PATH: tmp(), PATHEXT: '.EXE' }
    expect(requireRuntime(root, env)).toBe(beside)
    const mine = binary(join(tmp(), `acdev${EXE}`))
    expect(requireRuntime(root, { ...env, ACDEV_RUNTIME: mine })).toBe(mine)
  })

  test('nothing found: an English error names where the installer puts it and ACDEV_RUNTIME', () => {
    expect(failure()).toBe(
      'acdev needs the acde runtime (libexec/acde of an install) and found none: '
        + 'set ACDEV_RUNTIME to the runtime binary (target/release/acde of an acdev checkout)',
    )
    const { root } = install()
    binary(join(root, '..', 'acde-api', 'package.json'))
    let message = ''
    try {
      requireRuntime(root, { PATH: '' })
    } catch (error) {
      message = (error as Error).message
    }
    const beside = join(root, '..', '..', 'libexec', `acde${EXE}`)
    expect(message).toBe(
      `acdev needs the acde runtime (libexec/acde of an install) and found none: no ${beside}, `
        + 'which the acdev installer puts there: run the installer again, or set ACDEV_RUNTIME to the runtime binary '
        + '(target/release/acde of an acdev checkout)',
    )
  })

  test('findRuntime says where the runtime came from, and what is wrong when it found none', () => {
    const { root } = install()
    binary(join(root, '..', 'acde-api', 'package.json'))
    const beside = binary(join(root, '..', '..', 'libexec', `acde${EXE}`))
    const mine = binary(join(tmp(), `acdev${EXE}`))
    expect(findRuntime(root, { ACDEV_RUNTIME: mine })).toEqual({ path: mine, from: 'ACDEV_RUNTIME' })
    expect(findRuntime(root, {})).toEqual({ path: beside, from: 'install' })
    const gone = findRuntime(root, { ACDEV_RUNTIME: join(tmp(), 'gone') })
    expect(gone.path).toBeNull()
    expect(gone.from).toBe('ACDEV_RUNTIME')
    expect(gone.problem).toMatch(/^ACDEV_RUNTIME=.*gone: no such file; point ACDEV_RUNTIME at the runtime binary, or unset it$/)
    expect(findRuntime(checkout(), { PATH: '' })).toEqual({
      path: null,
      from: null,
      problem: 'acdev needs the acde runtime (libexec/acde of an install) and found none: '
        + 'set ACDEV_RUNTIME to the runtime binary (target/release/acde of an acdev checkout)',
    })
  })
})

describe('native CLI launchers', () => {
  test.skipIf(WINDOWS)('both package entries forward every argument to libexec/acde cli and preserve its exit code', () => {
    const { root } = install()
    const top = join(root, '../..')
    const exe = binary(join(top, 'libexec/acde'))
    writeFileSync(exe, '#!/bin/sh\nprintf "<%s>\\n" "$@"\nexit 37\n')
    mkdirSync(join(top, 'bin'), { recursive: true })
    mkdirSync(join(root, 'bin'), { recursive: true })
    const shell = join(top, 'bin/acdev')
    const js = join(root, 'bin/acdev.mjs')
    copyFileSync(join(import.meta.dir, '../../bin/acdev.sh'), shell)
    copyFileSync(join(import.meta.dir, '../../bin/acdev.mjs'), js)
    copyFileSync(join(import.meta.dir, '../../launcher.mjs'), join(root, 'launcher.mjs'))
    const env = { PATH: '/usr/bin:/bin', ACDEV_RUNTIME: '' }
    for (const entry of [['/bin/sh', shell], [process.execPath, js]]) {
      const args = ['run', 'two words', '', '--', '测']
      const result = Bun.spawnSync([...entry, ...args], { env })
      expect(result.exitCode).toBe(37)
      expect(result.stdout.toString()).toBe(['cli', ...args].map(arg => '<' + arg + '>\n').join(''))
    }
    renameSync(exe, join(top, 'libexec/acdev'))
    for (const entry of [['/bin/sh', shell], [process.execPath, js]]) {
      const result = Bun.spawnSync([...entry, 'dev'], { env })
      expect(result.exitCode).toBe(1)
      expect(result.stderr.toString()).toContain('libexec/acde')
      expect(result.stdout.toString()).toBe('')
    }
    expect(existsSync(join(top, 'lib/runtime-cache'))).toBe(false)
  })
})
