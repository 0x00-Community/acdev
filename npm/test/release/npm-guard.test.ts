import { afterAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, collect, env } from '../helpers.ts'
import { executable, npmProblems } from '../../../scripts/release/npm-guard.ts'
import { tarballName, TARGETS } from '../../../scripts/release/npm-packages.ts'
import { fakeExecutable, inputs, release, rewrite, VERSION, write } from './npm-fixtures.ts'

afterAll(cleanup)

describe('executable', () => {
  test('reads the format and machine of ELF, Mach-O and PE headers', () => {
    expect(executable(fakeExecutable({ os: 'linux', cpu: 'arm64' }, false))).toEqual({ format: 'elf', machine: { os: 'linux', cpu: 'arm64' }, interpreter: false })
    expect(executable(fakeExecutable({ os: 'linux', cpu: 'x64' }))?.interpreter).toBe(true)
    expect(executable(fakeExecutable({ os: 'darwin', cpu: 'arm64' }))?.machine).toEqual({ os: 'darwin', cpu: 'arm64' })
    expect(executable(fakeExecutable({ os: 'win32', cpu: 'x64' }))?.machine).toEqual({ os: 'win32', cpu: 'x64' })
    expect(executable(new TextEncoder().encode('#!/bin/sh\necho hi\n'))).toBeNull()
  })
})

describe('npm release guard', () => {
  test('a whole release passes, all 14 packages checked', () => {
    const result = npmProblems(release(), VERSION)
    expect(result.problems).toEqual([])
    expect(result.checked).toBe(14)
  })

  test('placeholders are refused, and accepted only when allowed', () => {
    const out = release(inputs({ vm: true }), true)
    const result = npmProblems(out, VERSION)
    expect(result.problems).toHaveLength(7)
    expect(result.problems.every((problem) => problem.includes('placeholder from a dry run'))).toBe(true)
    const allowed = npmProblems(out, VERSION, { allowPlaceholders: true })
    expect(allowed.problems).toEqual([])
    expect(allowed.placeholders).toContain('@dopame/acdev-vm-guest bin/acdev-vm-x86_64')
  })

  test('the guard fails when one platform lacks the window emulation package', () => {
    const out = release()
    rmSync(join(out, tarballName('@dopame/acdev-win-win32-x64', VERSION)))
    expect(npmProblems(out, VERSION).problems).toEqual([
      '@dopame/acdev-win-win32-x64: missing (acdev-win for win32-x64; no dopame-acdev-win-win32-x64-1.3.0.tgz)',
    ])
  })

  test('the guard fails when one platform lacks the VM emulation package, or the guest package is gone', () => {
    const out = release()
    rmSync(join(out, tarballName('@dopame/acdev-vm-darwin-x64', VERSION)))
    rmSync(join(out, tarballName('@dopame/acdev-vm-guest', VERSION)))
    expect(npmProblems(out, VERSION).problems).toEqual([
      '@dopame/acdev-vm-darwin-x64: missing (acdev-vm for darwin-x64; no dopame-acdev-vm-darwin-x64-1.3.0.tgz)',
      '@dopame/acdev-vm-guest: missing (the acdev-vm guest builds; no dopame-acdev-vm-guest-1.3.0.tgz)',
    ])
  })

  test('the guard fails when versions differ', () => {
    const out = release()
    rewrite(out, '@dopame/acdev-win-linux-x64', (manifest) => { manifest['version'] = '1.2.9' })
    rewrite(out, '@dopame/acdev-vm', (manifest) => {
      manifest['optionalDependencies'] = { ...(manifest['optionalDependencies'] as object), '@dopame/acdev-vm-linux-x64': '1.2.9' }
    })
    rewrite(out, 'acde', (manifest) => {
      manifest['optionalDependencies'] = { ...(manifest['optionalDependencies'] as object), '@dopame/acdev-win-darwin-arm64': '^1.3.0' }
    })
    expect(npmProblems(out, VERSION).problems).toEqual([
      'dopame-acdev-win-linux-x64-1.3.0.tgz: version 1.2.9, the release is 1.3.0',
      'dopame-acdev-vm-1.3.0.tgz: optionalDependencies are not the five acdev-vm platform packages at 1.3.0',
      'acde-1.3.0.tgz: optionalDependencies are not the five acdev-win platform packages at 1.3.0',
    ])
    expect(npmProblems(out, '1.3.1').problems.filter((problem) => problem.includes('missing'))).toHaveLength(14)
  })

  test('the guard checks os and cpu, the machine of each binary, static guest builds and install scripts', () => {
    const given = inputs()
    write(join(given.built, TARGETS['linux-arm64'], 'acdev-win'), fakeExecutable({ os: 'linux', cpu: 'x64' }), 0o755)
    write(join(given.built, 'vm', 'acdev-vm-aarch64'), fakeExecutable({ os: 'linux', cpu: 'arm64' }, true), 0o755)
    const out = release(given)
    rewrite(out, '@dopame/acdev-win-darwin-x64', (manifest) => { manifest['cpu'] = ['arm64'] })
    rewrite(out, '@dopame/acdev-win', (manifest) => { manifest['scripts'] = { postinstall: 'node download.js' } })
    expect(npmProblems(out, VERSION).problems).toEqual([
      'dopame-acdev-win-darwin-x64-1.3.0.tgz: os ["darwin"] cpu ["arm64"], not ["darwin"] ["x64"]',
      'dopame-acdev-win-linux-arm64-1.3.0.tgz: bin/acdev-win is built for linux-x64, not linux-arm64',
      'dopame-acdev-vm-guest-1.3.0.tgz: bin/acdev-vm-aarch64 is dynamically linked; the guest builds are static',
      'dopame-acdev-win-1.3.0.tgz: runs a postinstall script',
    ])
  })

  test('release-guard.ts --npm exits 0 on a whole release and 1 when a package is gone', async () => {
    const root = join(import.meta.dir, '..', '..')
    const guard = (...args: string[]) => collect([process.execPath, '../scripts/release/release-guard.ts', ...args], { cwd: root, env: env({}) })
    const out = release()
    const whole = await guard('--npm', out, '--version', VERSION)
    expect(whole.code, whole.out).toBe(0)
    expect(whole.out).toContain('npm: 14 packages at 1.3.0')
    rmSync(join(out, tarballName('@dopame/acdev-vm-linux-arm64', VERSION)))
    const gone = await guard('--npm', out, '--version', VERSION)
    expect(gone.code).toBe(1)
    expect(gone.out).toContain('npm: @dopame/acdev-vm-linux-arm64: missing (acdev-vm for linux-arm64')
    const neither = await guard('--version', VERSION)
    expect(neither.code).toBe(1)
    expect(neither.out).toContain('--dir (the dist.ts release directory) or --npm')
  }, 60_000)
})
