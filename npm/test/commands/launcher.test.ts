import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { cliEnv, cliFile, cliRuntime } from '../../launcher.mjs'
import { cleanup, tmp, WINDOWS } from '../helpers.ts'

afterAll(cleanup)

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

describe('launcher: what runs the CLI', () => {
  test('the bundled cli.js when there is one, else cli.ts; on bun, this bun', () => {
    expect(cliFile(checkout())).toEndWith(join('src', 'cli.ts'))
    expect(cliFile(install().root)).toEndWith(join('dist', 'cli.js'))
    expect(cliRuntime(checkout())).toBe(process.execPath)
  })
})

describe('launcher: the environment of the CLI', () => {
  const bin = join('opt', 'bun')
  const exe = join(bin, 'bun')
  const pathKeys = (env: Record<string, string | undefined>) =>
    Object.keys(env).filter((k) => k.toUpperCase() === 'PATH')

  test('Windows: PATH is found under any case and left as one PATH key, the runtime first', () => {
    const one = cliEnv(exe, { Path: 'C:a;C:\b', ACDEV_HOST_RUNTIME: 'bun' }, 'win32')
    expect(pathKeys(one)).toEqual(['PATH'])
    expect(one['PATH']).toBe(`${bin}${delimiter}C:\a;C:\b`)
  })

  test('Windows: of several spellings the one given last wins, as a later spread does', () => {
    const both = cliEnv(exe, { Path: 'system', ACDEV_HOST_RUNTIME: 'bun', PATH: 'given' }, 'win32')
    expect(pathKeys(both)).toEqual(['PATH'])
    expect(both['PATH']).toBe(`${bin}${delimiter}given`)
  })

  test('no PATH at all: just the runtime directory', () => {
    expect(cliEnv(exe, { ACDEV_HOST_RUNTIME: 'bun' }, 'win32')['PATH']).toBe(`${bin}${delimiter}`)
  })

  test('elsewhere names are case-sensitive: only PATH is PATH', () => {
    const env = cliEnv(exe, { PATH: '/usr/bin', Path: 'other', ACDEV_HOST_RUNTIME: 'bun' }, 'linux')
    expect(env['PATH']).toBe(`${bin}${delimiter}/usr/bin`)
    expect(env['Path']).toBe('other')
  })
})

describe('bin/acde-cli.js', () => {
  const ENTRY = join(import.meta.dir, '../../bin/acde-cli.js')
  const older = (name: string, version: string) => {
    const file = join(tmp(), 'older.mjs')
    writeFileSync(file, `Object.defineProperty(process.versions, ${JSON.stringify(name)}, { value: ${JSON.stringify(version)} })\n`)
    return file
  }

  test('an older Bun is refused before anything is loaded, with the version package.json asks for', () => {
    const ran = Bun.spawnSync([process.execPath, '--preload', older('bun', '1.3.9'), ENTRY, '--help'])
    expect(ran.exitCode).toBe(1)
    expect(ran.stderr.toString()).toBe('acde: needs Bun 1.4 or newer (this is 1.3.9): update it (bun upgrade, or https://bun.sh)\n')
    expect(ran.stdout.toString()).toBe('')
  })

  test.skipIf(!Bun.which('node'))('an older Node.js is refused the same way', () => {
    const ran = Bun.spawnSync([Bun.which('node')!, '--import', older('node', '20.11.0'), ENTRY, '--help'])
    expect(ran.exitCode).toBe(1)
    expect(ran.stderr.toString()).toBe('acde: needs Node.js 22.3 or newer (this is 20.11.0): update it (https://nodejs.org)\n')
  })

  test('a new enough one hands over to the CLI, and its exit code comes back', () => {
    const help = Bun.spawnSync([process.execPath, ENTRY, '--help'])
    expect(help.exitCode).toBe(0)
    expect(help.stdout.toString()).toContain('Usage: ')
    expect(Bun.spawnSync([process.execPath, ENTRY, 'no-such-command']).exitCode).toBe(1)
  })
})

describe('start-up', () => {
  test('cli.ts imports only light modules up front; the rest loads when a command needs it', () => {
    const source = readFileSync(join(import.meta.dir, '../../src/cli.ts'), 'utf8')
    const imported = [...source.matchAll(/^import (?!type )[^\n]* from '([^']+)'/gm)].map((m) => m[1]).sort()
    expect(imported).toEqual([
      './binaries/table.ts', './color.ts', './driver/types.ts', './help.ts', './output.ts', './session/runtime.ts', './session/settings.ts',
      './starters.ts', './versions.ts',
      'acde/launcher',
      'node:fs', 'node:path',
    ])
  })

  test.skipIf(WINDOWS)('bin/acdev (sh) asks bun for its version once, then again only when bun changes', () => {
    const top = join(tmp(), 'versions', '0.0.5')
    mkdirSync(join(top, 'bin'), { recursive: true })
    mkdirSync(join(top, 'lib', 'acdev', 'dist'), { recursive: true })
    copyFileSync(join(import.meta.dir, '../../bin/acdev.sh'), join(top, 'bin', 'acde'))
    chmodSync(join(top, 'bin', 'acde'), 0o755)
    writeFileSync(join(top, 'lib', 'acdev', 'dist', 'cli.js'), "console.log('cli', process.argv.slice(2).join(' '))\n")
    const fake = join(tmp(), 'fake')
    mkdirSync(fake)
    const log = join(fake, 'calls')
    const bun = join(fake, 'bun')
    writeFileSync(bun, `#!/bin/sh\necho "$*" >>${JSON.stringify(log)}\n`
      + `if [ "$1" = --version ]; then echo 1.4.4; exit 0; fi\nexec ${JSON.stringify(process.execPath)} "$@"\n`)
    chmodSync(bun, 0o755)
    const env = { PATH: `${fake}:/usr/bin:/bin`, HOME: fake }
    const run = () => Bun.spawnSync([join(top, 'bin', 'acde'), '-v'], { env }).stdout.toString()
    const probes = () => readFileSync(log, 'utf8').split('\n').filter((line) => line === '--version').length
    for (let i = 0; i < 3; i++) expect(run()).toBe('cli -v\n')
    expect(probes()).toBe(1)
    expect(existsSync(join(top, 'lib', 'runtime-cache'))).toBe(true)
    const later = new Date(Date.now() + 10_000)
    utimesSync(bun, later, later)
    expect(run()).toBe('cli -v\n')
    expect(probes()).toBe(2)
  })
})
