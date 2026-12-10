import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { download } from '../../src/vm/image/fetch.ts'
import { cleanup, tmp } from '../helpers.ts'

afterAll(cleanup)

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex')

const servers: ReturnType<typeof Bun.serve>[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

describe('resuming an image download', () => {
  test('a saved prefix is asked for with a range and the whole file is verified', async () => {
    const file = join(tmp(), 'system.iso')
    const part = `${file}.part`
    writeFileSync(part, 'the ')
    const ranges: (string | null)[] = []
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        if (request.url.endsWith('.sha256')) return new Response(sha256('the system'))
        ranges.push(request.headers.get('range'))
        return new Response('system', { status: 206, headers: { 'Content-Range': 'bytes 4-9/10' } })
      },
    })
    servers.push(server)
    await download(`http://127.0.0.1:${server.port}/system.iso`, file, () => undefined)
    expect(ranges).toEqual(['bytes=4-'])
    expect(readFileSync(file, 'utf8')).toBe('the system')
    expect(existsSync(part)).toBe(false)
  })

  test('the entire file is verified even if the origin returns the correct suffix', async () => {
    const file = join(tmp(), 'system.iso')
    const part = `${file}.part`
    writeFileSync(part, 'bad ')
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        if (request.url.endsWith('.sha256')) return new Response(sha256('the system'))
        expect(request.headers.get('range')).toBe('bytes=4-')
        expect(request.headers.get('accept-encoding')).toBe('identity')
        return new Response('system', { status: 206, headers: { 'Content-Range': 'bytes 4-9/10' } })
      },
    })
    servers.push(server)
    await expect(download(`http://127.0.0.1:${server.port}/system.iso`, file, () => undefined))
      .rejects.toThrow(`SHA-256 is ${sha256('bad system')}`)
    expect(existsSync(file)).toBe(false)
    expect(existsSync(part)).toBe(false)
  })

  test.each([
    ['bytes 3-9/10', ' system', 'invalid HTTP 206'],
    ['bytes 4-9/10', 'syste', 'response size does not match Content-Range'],
  ])('does not extend the saved prefix on a malformed response (%s, %s)', async (range, body, error) => {
    const file = join(tmp(), 'system.iso')
    const part = `${file}.part`
    writeFileSync(part, 'the ')
    const server = createServer((request, response) => {
      if (request.url?.endsWith('.sha256')) {
        response.end(sha256('the system'))
      } else {
        response.writeHead(206, { 'Content-Range': range, 'Transfer-Encoding': 'chunked' })
        response.write(body)
        response.end()
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const port = (server.address() as AddressInfo).port
      await expect(download(`http://127.0.0.1:${port}/system.iso`, file, () => undefined)).rejects.toThrow(error)
      expect(existsSync(file)).toBe(false)
      expect(readFileSync(part, 'utf8')).toBe('the ')
    } finally {
      server.close()
      server.closeAllConnections()
    }
  })

  test.each([
    ['the system', ['bytes=10-']],
    ['stale file', ['bytes=10-', null]],
    ['an older system', ['bytes=15-', null]],
  ] as const)('handles HTTP 416 for saved bytes %s by verifying or restarting', async (saved, asked) => {
    const file = join(tmp(), 'system.iso')
    const part = `${file}.part`
    writeFileSync(part, saved)
    const ranges: (string | null)[] = []
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request) {
        if (request.url.endsWith('.sha256')) return new Response(sha256('the system'))
        const range = request.headers.get('range')
        ranges.push(range)
        if (range !== null) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */10' } })
        return new Response('the system')
      },
    })
    servers.push(server)
    await download(`http://127.0.0.1:${server.port}/system.iso`, file, () => undefined)
    expect(ranges).toEqual([...asked])
    expect(readFileSync(file, 'utf8')).toBe('the system')
    expect(existsSync(part)).toBe(false)
  })
})
