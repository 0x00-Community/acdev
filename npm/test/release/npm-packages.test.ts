import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { cleanup, tmp, WINDOWS } from '../helpers.ts'
import { systemTar } from '../../scripts/shipped.ts'
import { Finder } from '../../src/binaries/find.ts'
import { PLATFORMS, platformKey } from '../../src/binaries/kinds.ts'
import { assemble, PLACEHOLDER, tarballName, wanted } from '../../../scripts/release/npm-packages.ts'
import { readTgz, writeTgz } from '../../../scripts/release/tarball.ts'
import { inputs, release, unpack, VERSION, write } from './npm-fixtures.ts'

afterAll(cleanup)

describe('tarball', () => {
  test('round-trips files, modes and paths longer than a ustar name', () => {
    const long = `package/${'deep/'.repeat(30)}file.d.ts`
    const files = [
      { path: 'package/package.json', data: new TextEncoder().encode('{}'), mode: 0o644 },
      { path: 'package/bin/tool', data: new Uint8Array(1000).fill(7), mode: 0o755 },
      { path: long, data: new TextEncoder().encode('x'), mode: 0o644 },
    ]
    const tgz = writeTgz(files)
    const back = readTgz(tgz)
    expect(back.map((entry) => [entry.path, entry.mode, entry.data.length])).toEqual([
      ['package/bin/tool', 0o755, 1000],
      [long, 0o644, 1],
      ['package/package.json', 0o644, 2],
    ])
    expect(writeTgz(files)).toEqual(tgz)
    const file = join(tmp(), 'a.tgz')
    writeFileSync(file, tgz)
    const listed = systemTar(['-tzf', file])
    expect(listed.status).toBe(0)
    expect(listed.stdout.split('\n').filter(Boolean).sort()).toEqual([long, 'package/bin/tool', 'package/package.json'].sort())
  })

  test('refuses a corrupt header', () => {
    const tgz = writeTgz([{ path: 'package/a', data: new Uint8Array(1), mode: 0o644 }])
    const tar = gunzipSync(tgz)
    tar[0] = 0x41
    expect(() => readTgz(gzipSync(tar))).toThrow(/checksum/)
  })
})

describe('npm packages', () => {
  test('a release has acde, both umbrellas, both kinds for all five platforms and the guest, all at one version', () => {
    const out = release()
    const names = wanted().map((pkg) => tarballName(pkg.name, VERSION))
    expect(readdirSync(out).sort()).toEqual([...names].sort())
    expect(names).toHaveLength(14)
    const manifests = names.map((file) => {
      const entry = readTgz(readFileSync(join(out, file))).find((item) => item.path === 'package/package.json')!
      return JSON.parse(new TextDecoder().decode(entry.data)) as Record<string, unknown>
    })
    expect(new Set(manifests.map((manifest) => manifest['version']))).toEqual(new Set([VERSION]))
    const linux = manifests.find((manifest) => manifest['name'] === '@dopame/acdev-vm-linux-arm64')!
    expect([linux['os'], linux['cpu']]).toEqual([['linux'], ['arm64']])
    const umbrella = manifests.find((manifest) => manifest['name'] === '@dopame/acdev-vm')!
    expect(umbrella['dependencies']).toEqual({ '@dopame/acdev-vm-guest': VERSION })
    expect(Object.keys(umbrella['optionalDependencies'] as object)).toEqual(PLATFORMS.map((platform) => `@dopame/acdev-vm-${platform}`))
    const guest = manifests.find((manifest) => manifest['name'] === '@dopame/acdev-vm-guest')!
    expect([guest['os'], guest['cpu']]).toEqual([undefined, undefined])
  })

  test('the publish order is the platform and guest packages, then the umbrellas, then acde', () => {
    const order = wanted().map((pkg) => pkg.role)
    expect(order.slice(0, 11).every((role) => role === 'platform' || role === 'guest')).toBe(true)
    expect(order.slice(11)).toEqual(['umbrella', 'umbrella', 'acde'])
  })

  test('without --placeholders a missing build stops the assembly and names the build script', () => {
    expect(() => release(inputs({ vm: true }))).toThrow(/acdev-vm.*build-target\.sh builds it/)
    expect(() => release(inputs({ platform: 'linux-arm64' }))).toThrow(/acdev-win-linux-arm64/)
  })

  test('placeholders are labelled scripts that exit 1, and executable', () => {
    const out = release(inputs({ vm: true }), true)
    const entry = readTgz(readFileSync(join(out, tarballName('@dopame/acdev-vm-linux-x64', VERSION))))
      .find((item) => item.path === 'package/bin/acdev-vm')!
    expect(new TextDecoder().decode(entry.data)).toContain(PLACEHOLDER)
    expect(new TextDecoder().decode(entry.data)).toContain('exit 1')
    expect(entry.mode).toBe(0o755)
    const real = readTgz(readFileSync(join(out, tarballName('@dopame/acdev-vm-linux-x64', VERSION))))
      .find((item) => item.path === 'package/bin/acdevtool')!
    expect(new TextDecoder().decode(real.data)).not.toContain(PLACEHOLDER)
  })

  test('assembly refuses an output directory with other files in it', () => {
    const out = join(tmp(), 'npm')
    write(join(out, 'notes.txt'), 'x')
    const given = inputs()
    expect(() => assemble({ version: VERSION, built: given.built, acde: given.acde, out })).toThrow(/notes\.txt/)
  })

  test('installed side by side, acde finds the platform package and the umbrella exports the same binary', async () => {
    const key = platformKey()
    if (!(PLATFORMS as readonly string[]).includes(key)) return
    const out = release()
    const modules = join(realpathSync(tmp()), 'node_modules')
    unpack(join(out, tarballName('acde', VERSION)), join(modules, 'acde'))
    unpack(join(out, tarballName('@dopame/acdev-win', VERSION)), join(modules, '@dopame', 'acdev-win'))
    unpack(join(out, tarballName(`@dopame/acdev-win-${key}`, VERSION)), join(modules, '@dopame', `acdev-win-${key}`))
    const found = Finder.find('acdev-win', undefined, { root: join(modules, 'acde'), version: VERSION })
    const binary = join(modules, '@dopame', `acdev-win-${key}`, 'bin', WINDOWS ? 'acdev-win.exe' : 'acdev-win')
    expect(found).toEqual({ kind: 'acdev-win', path: binary, source: 'package', from: `@dopame/acdev-win-${key}` })
    expect(existsSync(binary)).toBe(true)
    const umbrella = await import(join(modules, '@dopame', 'acdev-win', 'index.js')) as { default: string; path: string; version: string }
    expect([umbrella.default, umbrella.path, umbrella.version]).toEqual([binary, binary, VERSION])
    const vm = Finder.find('acdev-vm', undefined, { root: join(modules, 'acde'), version: VERSION })
    expect(vm.path).toBeNull()
  })

  test('the vm umbrella exports the host binary, acdevtool and both guest builds', async () => {
    const key = platformKey()
    if (!(PLATFORMS as readonly string[]).includes(key)) return
    const out = release()
    const modules = join(realpathSync(tmp()), 'node_modules')
    for (const name of ['@dopame/acdev-vm', `@dopame/acdev-vm-${key}`, '@dopame/acdev-vm-guest']) {
      unpack(join(out, tarballName(name, VERSION)), join(modules, ...name.split('/')))
    }
    const vm = await import(join(modules, '@dopame', 'acdev-vm', 'index.js')) as {
      path: string; tool: string; guests: Record<string, string>
    }
    const exe = WINDOWS ? '.exe' : ''
    expect(vm.path).toBe(join(modules, '@dopame', `acdev-vm-${key}`, 'bin', `acdev-vm${exe}`))
    expect(vm.tool).toBe(join(modules, '@dopame', `acdev-vm-${key}`, 'bin', `acdevtool${exe}`))
    expect(vm.guests).toEqual({
      x86_64: join(modules, '@dopame', 'acdev-vm-guest', 'bin', 'acdev-vm-x86_64'),
      aarch64: join(modules, '@dopame', 'acdev-vm-guest', 'bin', 'acdev-vm-aarch64'),
    })
  })
})
