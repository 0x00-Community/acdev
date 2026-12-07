import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, tmp, WINDOWS } from '../helpers.ts'
import { command, covered, DeprecateError, deprecate, isBelow, OLD_PLATFORMS, retired, spec } from '../../../scripts/release/npm-deprecate.ts'

afterAll(cleanup)

const OLD: Readonly<Record<string, readonly string[]>> = {
  '@dopame/acdev': ['0.0.0-stage', '0.1.0', '0.1.1', '0.1.3'],
  ...Object.fromEntries(OLD_PLATFORMS.map((platform) => [`@dopame/acdev-${platform}`, ['0.0.0-stage', '0.1.0', '0.1.1', '0.1.3']])),
  '@dopame/acde': ['0.0.0-stage', '0.0.10', '0.0.11', '1.3.0'],
  ...Object.fromEntries(OLD_PLATFORMS.map((platform) => [`@dopame/acde-${platform}`, ['0.0.0-stage', '0.0.10', '0.0.11']])),
}

const NEW = ['acde', ...['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64']
  .flatMap((platform) => [`@dopame/acdev-win-${platform}`, `@dopame/acdev-vm-${platform}`])]

describe('npm deprecate', () => {
  function registry(published: readonly string[] = NEW) {
    const store = new Map<string, Map<string, { deprecated?: string }>>()
    for (const [name, versions] of Object.entries(OLD)) store.set(name, new Map(versions.map((version) => [version, {}])))
    for (const name of published) store.set(name, new Map([['1.3.0', {}]]))
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname
        if (path === '/-/deprecate') {
          const { spec, message } = await request.json() as { spec: string; message: string }
          const at = spec.lastIndexOf('@')
          const [name, range] = [spec.slice(0, at), spec.slice(at + 1)]
          for (const [version, entry] of store.get(name) ?? []) {
            if (range === '*' || (range === '<1.3.0' && version !== '1.3.0')) entry.deprecated = message
          }
          return new Response('ok')
        }
        const name = decodeURIComponent(path.slice(1))
        const versions = store.get(name)
        if (versions === undefined) return new Response('{}', { status: 404 })
        return Response.json({ name, versions: Object.fromEntries(versions) })
      },
    })
    return { store, server, url: `http://127.0.0.1:${server.port}` }
  }

  function fakeNpm(log: string, url: string): string {
    const script = join(tmp(), 'npm.mjs')
    writeFileSync(script, [
      "import { appendFileSync } from 'node:fs'",
      'const args = process.argv.slice(2)',
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')`,
      `await fetch(${JSON.stringify(`${url}/-/deprecate`)}, { method: 'POST', body: JSON.stringify({ spec: args[1], message: args[2] }) })`,
    ].join('\n'))
    const shim = join(tmp(), WINDOWS ? 'npm.cmd' : 'npm')
    writeFileSync(shim, WINDOWS ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
    chmodSync(shim, 0o755)
    return shim
  }

  function deprecating(published?: readonly string[]) {
    const fake = registry(published)
    const log = join(tmp(), 'npm.log')
    const userconfig = join(tmp(), 'npmrc')
    writeFileSync(userconfig, '//127.0.0.1/:_authToken=test\n')
    return { ...fake, log, userconfig, npm: fakeNpm(log, fake.url) }
  }

  test('the ten old packages, each pointing at what replaces it', () => {
    const all = retired()
    expect(all.map((old) => old.name).sort()).toEqual(Object.keys(OLD).sort())
    expect(all.every((old) => old.replacements.includes('acde') && old.message.includes('acde'))).toBe(true)
    const acdev = all.find((old) => old.name === '@dopame/acdev-linux-x64')!
    expect(acdev.message).toContain('@dopame/acdev-win-linux-x64')
    expect(acdev.message).toContain('@dopame/acdev-vm-linux-x64')
    expect(all.find((old) => old.name === '@dopame/acde-win32-x64')!.message).toContain('@dopame/acdev-win-win32-x64')
    expect(all.find((old) => old.name === '@dopame/acdev')!.message).toContain('npm uninstall -g @dopame/acdev')
    expect(all.every((old) => old.message.length <= 300)).toBe(true)
  })

  test('@dopame/acde is deprecated below 1.3.0 only, prereleases included; the others in every version', () => {
    const acde = retired().find((old) => old.name === '@dopame/acde')!
    expect(spec(acde)).toBe('@dopame/acde@<1.3.0')
    expect(covered(acde, OLD['@dopame/acde']!)).toEqual(['0.0.0-stage', '0.0.10', '0.0.11'])
    expect(spec(retired()[0]!)).toBe('@dopame/acdev@*')
    expect(isBelow('1.3.0-rc.1', '1.3.0')).toBe(true)
    expect(isBelow('1.3.0', '1.3.0')).toBe(false)
    expect(isBelow('0.10.0', '0.9.9')).toBe(false)
    expect(command(acde)).toStartWith(`npm deprecate '@dopame/acde@<1.3.0' 'Replaced by the npm package acde.`)
  })

  test('deprecates every old package and reads each message back; a second run changes nothing', async () => {
    const fake = deprecating()
    try {
      const lines: string[] = []
      const done = await deprecate({ registry: fake.url, userconfig: fake.userconfig, npm: fake.npm, readBackDelayMs: 10, log: (line) => lines.push(line) })
      expect(done).toEqual(retired().map(spec))
      const calls = readFileSync(fake.log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[])
      const first = retired()[0]!
      expect(calls[0]).toEqual(['deprecate', '@dopame/acdev@*', first.message, '--registry', `${fake.url}/`, '--userconfig', fake.userconfig])
      expect(calls).toHaveLength(10)
      for (const old of retired()) {
        for (const [version, entry] of fake.store.get(old.name)!) {
          expect(entry.deprecated).toBe(version === '1.3.0' ? undefined : old.message)
        }
      }
      for (const name of NEW) expect(fake.store.get(name)!.get('1.3.0')!.deprecated).toBeUndefined()

      const again: string[] = []
      await deprecate({ registry: fake.url, userconfig: fake.userconfig, npm: fake.npm, log: (line) => again.push(line) })
      expect(again.every((line) => line.includes('already deprecated'))).toBe(true)
      expect(readFileSync(fake.log, 'utf8').trim().split('\n')).toHaveLength(10)
    } finally {
      fake.server.stop(true)
    }
  })

  test('until the new packages are published it deprecates nothing and names the missing ones', async () => {
    const fake = deprecating(NEW.filter((name) => name !== 'acde' && name !== '@dopame/acdev-vm-win32-x64'))
    try {
      const run = deprecate({ registry: fake.url, userconfig: fake.userconfig, npm: fake.npm, log: () => {} })
      await expect(run).rejects.toThrow(/not published yet: acde, @dopame\/acdev-vm-win32-x64; publish them first/)
      expect(existsSync(fake.log)).toBe(false)
    } finally {
      fake.server.stop(true)
    }
  })

  test('a dry run runs no npm and names every command; a token file is required otherwise', async () => {
    const fake = deprecating([])
    try {
      const lines: string[] = []
      await deprecate({ registry: fake.url, dryRun: true, npm: fake.npm, log: (line) => lines.push(line) })
      expect(existsSync(fake.log)).toBe(false)
      expect(lines[0]).toStartWith('not yet: the new packages are not published yet: acde, ')
      expect(lines.filter((line) => line.includes('would deprecate') && line.includes('npm deprecate'))).toHaveLength(10)
      await expect(deprecate({ registry: fake.url, npm: fake.npm, log: () => {} })).rejects.toThrow(DeprecateError)
    } finally {
      fake.server.stop(true)
    }
  })
})
