import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, tmp, WINDOWS } from '../helpers.ts'
import { tarballName, wanted } from '../../../scripts/release/npm-packages.ts'
import { integrity, publish, PUBLIC_REGISTRY, PublishError } from '../../../scripts/release/npm-publish.ts'
import { inputs, release, VERSION } from './npm-fixtures.ts'

afterAll(cleanup)

describe('npm publish', () => {
  function registry() {
    const store = new Map<string, Map<string, string>>()
    const byFile = new Map(wanted().map((pkg) => [tarballName(pkg.name, VERSION), pkg.name]))
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname
        if (path === '/-/publish') {
          const { file, sum } = await request.json() as { file: string; sum: string }
          store.set(byFile.get(file.split(/[\\/]/).pop()!)!, new Map([[VERSION, sum]]))
          return new Response('ok')
        }
        const name = decodeURIComponent(path.slice(1))
        const versions = store.get(name)
        if (versions === undefined) return new Response('{}', { status: 404 })
        return Response.json({ name, versions: Object.fromEntries([...versions].map(([version, sum]) => [version, { dist: { integrity: sum } }])) })
      },
    })
    return { store, server, url: `http://127.0.0.1:${server.port}` }
  }

  function fakeNpm(log: string, url: string): string {
    const script = join(tmp(), 'npm.mjs')
    writeFileSync(script, [
      "import { appendFileSync, readFileSync } from 'node:fs'",
      "import { createHash } from 'node:crypto'",
      'const args = process.argv.slice(2)',
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n')`,
      "const sum = 'sha512-' + createHash('sha512').update(readFileSync(args[1])).digest('base64')",
      `await fetch(${JSON.stringify(`${url}/-/publish`)}, { method: 'POST', body: JSON.stringify({ file: args[1], sum }) })`,
    ].join('\n'))
    const shim = join(tmp(), WINDOWS ? 'npm.cmd' : 'npm')
    writeFileSync(shim, WINDOWS ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
    chmodSync(shim, 0o755)
    return shim
  }

  function publishing() {
    const fake = registry()
    const log = join(tmp(), 'npm.log')
    const userconfig = join(tmp(), 'npmrc')
    writeFileSync(userconfig, '//127.0.0.1/:_authToken=test\n')
    return { ...fake, log, userconfig, npm: fakeNpm(log, fake.url) }
  }

  test('publishes the platform and guest packages first and acde last, each read back', async () => {
    const out = release()
    const fake = publishing()
    try {
      const lines: string[] = []
      const done = await publish({ dir: out, version: VERSION, registry: fake.url, userconfig: fake.userconfig, npm: fake.npm, readBackDelayMs: 10, log: (line) => lines.push(line) })
      expect(done).toEqual(wanted().map((pkg) => `${pkg.name}@${VERSION}`))
      const calls = readFileSync(fake.log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[])
      expect(calls.map((args) => args[1]!.split(/[\\/]/).pop())).toEqual(wanted().map((pkg) => tarballName(pkg.name, VERSION)))
      expect(calls[0]).toEqual(['publish', join(out, tarballName('@dopame/acdev-win-darwin-arm64', VERSION)), '--registry', `${fake.url}/`,
        '--userconfig', fake.userconfig, '--access', 'public', '--tag', 'latest'])
      expect(lines.at(-1)).toBe(`acde@${VERSION}: published (tag latest)`)

      const again: string[] = []
      await publish({ dir: out, version: VERSION, registry: fake.url, userconfig: fake.userconfig, npm: fake.npm, log: (line) => again.push(line) })
      expect(again.every((line) => line.endsWith('already published, same tarball'))).toBe(true)
      expect(readFileSync(fake.log, 'utf8').trim().split('\n')).toHaveLength(14)
    } finally {
      fake.server.stop(true)
    }
  })

  test('a version already published with another tarball is refused before anything else is published', async () => {
    const out = release()
    const fake = publishing()
    try {
      fake.store.set('@dopame/acdev-win-darwin-arm64', new Map([[VERSION, integrity(new Uint8Array([1]))]]))
      const run = publish({ dir: out, version: VERSION, registry: fake.url, userconfig: fake.userconfig, npm: fake.npm, log: () => {} })
      await expect(run).rejects.toThrow(/already published with another tarball/)
      expect(existsSync(fake.log)).toBe(false)
    } finally {
      fake.server.stop(true)
    }
  })

  test('the guard runs first; placeholders never reach the public registry; a token file is required', async () => {
    const out = release(inputs({ vm: true }), true)
    const quiet = { log: () => {} }
    await expect(publish({ dir: out, version: VERSION, registry: 'http://127.0.0.1:9', userconfig: '/dev/null', ...quiet })).rejects.toThrow(/release guard refuses/)
    await expect(publish({ dir: out, version: VERSION, registry: PUBLIC_REGISTRY, userconfig: '/dev/null', allowPlaceholders: true, ...quiet }))
      .rejects.toThrow(/placeholders never go to/)
    await expect(publish({ dir: out, version: VERSION, registry: 'http://127.0.0.1:9', ...quiet })).rejects.toThrow(PublishError)
  })

  test('a dry run publishes nothing and names every package in order', async () => {
    const out = release(inputs({ vm: true }), true)
    const fake = publishing()
    try {
      const lines: string[] = []
      await publish({ dir: out, version: VERSION, registry: fake.url, dryRun: true, allowPlaceholders: true, npm: fake.npm, log: (line) => lines.push(line) })
      expect(existsSync(fake.log)).toBe(false)
      expect(lines.filter((line) => line.includes('would publish'))).toHaveLength(14)
      expect(lines.filter((line) => line.startsWith('PLACEHOLDER'))).toHaveLength(7)
    } finally {
      fake.server.stop(true)
    }
  })
})
