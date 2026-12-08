import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { Machine } from '../../src/vm/machine.ts'
import { download, imageName, newestImage, pinnedImage } from '../../src/vm/image/fetch.ts'
import { isoIsNewer } from '../../src/vm/image/install.ts'
import { cleanup, collect, env, tmp, until, WINDOWS } from '../helpers.ts'
import { CLI } from './helpers.ts'

afterAll(cleanup)

const LINUX = { platform: 'linux', arch: 'x64' } as const
const PINNED = 'dopameos-47510311070-1-x86_64'
const CES = 'https://dl.0x00.community/ces/iso'
const CES_BATCH = '47800000000-1'
const CES_X86 = `dopameos-${CES_BATCH}-x86_64`
const CES_POINTER = `${CES}/latest-x86_64.json`
const sha256 = (data: string) => createHash('sha256').update(data).digest('hex')

function serve(root: string): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const file = join(root, decodeURIComponent(new URL(request.url).pathname))
      if (!existsSync(file) || !lstatSync(file).isFile()) return new Response('not found', { status: 404 })
      return new Response(Bun.file(file))
    },
  })
}

function publish(root: string, path: string, data: string, sum = sha256(data)): void {
  const file = join(root, path)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, data)
  writeFileSync(`${file}.sha256`, `${sum}  ${path.slice(path.lastIndexOf('/') + 1)}\n`)
}

function serveCes(root: string): string[] {
  const server = serve(root)
  servers.push(server)
  const asked: string[] = []
  globalThis.fetch = ((input, options) => {
    const url = String(input)
    asked.push(url)
    if (!url.startsWith(`${CES}/`)) throw new Error(`unexpected URL: ${url}`)
    return realFetch(`http://127.0.0.1:${server.port}${url.slice(CES.length)}`, options)
  }) as typeof fetch
  return asked
}

function cesPointer(root: string, qcow2 = { name: `${CES_X86}.qcow2`, sha256: sha256('x86 disk') }): void {
  writeFileSync(join(root, 'latest-x86_64.json'), JSON.stringify({
    batch: CES_BATCH,
    images: { x86_64: { iso: { name: `${CES_X86}.iso`, sha256: sha256('x86 iso') }, qcow2 } },
  }))
}

const servers: ReturnType<typeof Bun.serve>[] = []
const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  for (const server of servers.splice(0)) server.stop(true)
})

describe('acdev vm fetch: the official CES channel', () => {
  test('the fallback x86 ISO is installed into an image of its own name', () => {
    expect(Machine.ISO).toBe(`https://dl.0x00.community/ces/iso/47510311070-1/${PINNED}.iso`)
    expect(pinnedImage('x86_64', Machine.ISO, 'newest')).toBe(Machine.ISO)
    expect(pinnedImage('x86_64', Machine.ISO, 'iso')).toBe(Machine.ISO)
    expect(imageName(Machine.ISO)).toBe(`${PINNED}.from-iso.qcow2`)
    expect(isoIsNewer(`${PINNED}.iso`, 'dopameos-20261205T020004Z-x86_64.qcow2')).toBe(false)
  })

  test('ARM64 retains its pinned installer and does not consult the x86 pointer', async () => {
    expect(pinnedImage('aarch64', Machine.ISO_ARM64, 'iso')).toBe(Machine.ISO_ARM64)
    expect(imageName(Machine.ISO_ARM64)).toBe('dopameos-23-1-aarch64.from-iso.qcow2')
    const asked = serveCes(tmp())
    const machine = new Machine({ ACDEV_VM_DIR: tmp() }, { platform: 'darwin', arch: 'arm64' })
    const file = join(machine.images, imageName(Machine.ISO_ARM64))
    mkdirSync(machine.images, { recursive: true })
    writeFileSync(file, 'installed')
    expect(await machine.fetch(() => undefined)).toBe(file)
    await expect(machine.fetch(() => undefined, 'qcow2')).rejects.toThrow(/set ACDEV_VM_DIST/)
    expect(asked).toEqual([])
  })

  test('before the x86 pointer is published, the pinned ISO remains available', async () => {
    const asked = serveCes(tmp())
    const machine = new Machine({ ACDEV_VM_DIR: tmp() }, LINUX)
    mkdirSync(machine.images, { recursive: true })
    writeFileSync(join(machine.images, `${PINNED}.from-iso.qcow2`), 'installed')
    const lines: string[] = []
    expect(await machine.fetch((line) => lines.push(line))).toBe(join(machine.images, `${PINNED}.from-iso.qcow2`))
    expect(asked).toEqual([CES_POINTER])
    expect(lines).toEqual([`${PINNED}.from-iso.qcow2 is already here`])
    expect(readFileSync(join(machine.images, 'latest'), 'utf8')).toBe(`${PINNED}.from-iso.qcow2\n`)
    expect(readlinkSync(join(machine.images, 'latest.qcow2'))).toBe(`${PINNED}.from-iso.qcow2`)
    expect(machine.image()).toBe(join(machine.images, `${PINNED}.from-iso.qcow2`))
    await expect(machine.fetch(() => undefined, 'qcow2')).rejects.toThrow(/no published x86_64 qcow2/)
    expect(asked).toEqual([CES_POINTER, CES_POINTER])
  })

  test.each(['newest', 'qcow2'] as const)('%s takes the x86 disk from the same CES batch and verifies it', async (from) => {
    const root = tmp()
    cesPointer(root)
    const path = `${CES_BATCH}/${CES_X86}.qcow2`
    publish(root, path, 'x86 disk')
    const asked = serveCes(root)
    const machine = new Machine({ ACDEV_VM_DIR: tmp() }, LINUX)
    const lines: string[] = []
    const file = join(machine.images, `${CES_X86}.qcow2`)
    expect(await machine.fetch((line) => lines.push(line), from)).toBe(file)
    expect(readFileSync(file, 'utf8')).toBe('x86 disk')
    expect(lines).toContain(`${CES_X86}.qcow2: SHA-256 matches`)
    expect(machine.image()).toBe(file)
    expect(asked).toEqual([CES_POINTER, `${CES}/${path}.sha256`, `${CES}/${path}`])
  })

  test('--from-iso picks the new x86 installer even when there is a published disk', async () => {
    const root = tmp()
    cesPointer(root)
    const asked = serveCes(root)
    const machine = new Machine({ ACDEV_VM_DIR: tmp() }, LINUX)
    const installed = join(machine.images, `${CES_X86}.from-iso.qcow2`)
    mkdirSync(machine.images, { recursive: true })
    writeFileSync(installed, 'installed from ISO')
    expect(await machine.fetch(() => undefined, 'iso')).toBe(installed)
    expect(machine.image()).toBe(installed)
    expect(asked).toEqual([CES_POINTER])
  })

  test('refuses an x86 pointer naming a different batch or architecture', async () => {
    const root = tmp()
    const asked = serveCes(root)
    const machine = new Machine({ ACDEV_VM_DIR: tmp() }, LINUX)
    for (const name of [`dopameos-${CES_BATCH}-aarch64.qcow2`, '../another-batch-x86_64.qcow2']) {
      cesPointer(root, { name, sha256: sha256('x86 disk') })
      await expect(machine.fetch(() => undefined)).rejects.toThrow(/invalid x86_64 qcow2/)
    }
    expect(asked).toEqual([CES_POINTER, CES_POINTER])
    expect(machine.image()).toBeNull()
  })

  test('a sidecar or body mismatch leaves the last fetched image selected', async () => {
    const root = tmp()
    cesPointer(root)
    const path = `${CES_BATCH}/${CES_X86}.qcow2`
    const asked = serveCes(root)
    const machine = new Machine({ ACDEV_VM_DIR: tmp() }, LINUX)
    mkdirSync(machine.images, { recursive: true })
    const last = 'previous-x86_64.qcow2'
    writeFileSync(join(machine.images, 'latest'), `${last}\n`)
    publish(root, path, 'unexpected data')
    await expect(machine.fetch(() => undefined)).rejects.toThrow(/SHA-256 sidecar.*CES manifest/)
    expect(asked).toEqual([CES_POINTER, `${CES}/${path}.sha256`])

    publish(root, path, 'unexpected data', sha256('x86 disk'))
    await expect(machine.fetch(() => undefined)).rejects.toThrow(/SHA-256 is /)
    expect(existsSync(join(machine.images, `${CES_X86}.qcow2`))).toBe(false)
    expect(existsSync(join(machine.images, `${CES_X86}.qcow2.part`))).toBe(false)
    expect(machine.image()).toBe(join(machine.images, last))
  })
})

describe('acdev vm fetch: an image server in ACDEV_VM_DIST', () => {
  test('ARM fetch reads the ARM ISO pointer and still accepts a qcow2-only server', async () => {
    const root = tmp()
    const qcow2 = 'dopameos-20261114T054429Z-aarch64.qcow2'
    const iso = 'dopameos-20261122T062717Z-aarch64.iso'
    writeFileSync(join(root, 'latest-qcow2-aarch64'), `${qcow2}\n`)
    writeFileSync(join(root, 'latest'), 'dopameos-20261123T000000Z-x86_64.iso\n')
    const server = serve(root)
    servers.push(server)
    const dist = `http://127.0.0.1:${server.port}`
    const machine = new Machine({ ACDEV_VM_DIR: tmp() }, { platform: 'darwin', arch: 'arm64' })
    expect(await newestImage(machine, 'latest-qcow2-aarch64', dist, 'newest', () => undefined)).toBe(`${dist}/${qcow2}`)
    writeFileSync(join(root, 'latest-aarch64'), `${iso}\n`)
    expect(await newestImage(machine, 'latest-qcow2-aarch64', dist, 'iso', () => undefined)).toBe(`${dist}/${iso}`)
    expect(await newestImage(machine, 'latest-qcow2-aarch64', dist, 'newest', () => undefined)).toBe(`${dist}/${iso}`)
  })

  test('the pointers still pick the newer of the published image and the ISO', async () => {
    const root = tmp()
    const qcow2 = 'dopameos-20261114T054429Z-x86_64.qcow2'
    publish(root, `iso/${qcow2}`, 'image bytes')
    writeFileSync(join(root, 'iso/latest-qcow2'), `${qcow2}\n`)
    writeFileSync(join(root, 'iso/latest'), 'dopameos-20261122T062717Z-x86_64.iso\n')
    const server = serve(root)
    servers.push(server)
    const dist = `http://127.0.0.1:${server.port}/iso`
    const machine = new Machine({ ACDEV_VM_DIR: tmp(), ACDEV_VM_DIST: `${dist}/` }, LINUX)
    const lines: string[] = []
    expect(await newestImage(machine, 'latest-qcow2', dist, 'newest', (line) => lines.push(line)))
      .toBe(`${dist}/dopameos-20261122T062717Z-x86_64.iso`)
    expect(lines[0]).toContain(`the newest system on ${dist} is the ISO dopameos-20261122T062717Z-x86_64.iso`)
    expect(await newestImage(machine, 'latest-qcow2', dist, 'qcow2', () => undefined)).toBe(`${dist}/${qcow2}`)

    writeFileSync(join(root, 'iso/latest'), 'dopameos-20261101T000000Z-x86_64.iso\n')
    expect(await machine.fetch(() => undefined)).toBe(join(machine.images, qcow2))
    expect(readFileSync(join(machine.images, qcow2), 'utf8')).toBe('image bytes')
    expect(readFileSync(join(machine.images, 'latest'), 'utf8')).toBe(`${qcow2}\n`)
  })
})

describe('downloading an image', () => {
  test.each(['iso', 'qcow2'])('vm fetch resumes an interrupted %s on the next invocation', async (format) => {
    const dir = tmp()
    const images = join(dir, 'images')
    const name = `dopameos-test-x86_64.${format}`
    const file = join(images, name)
    const part = `${file}.part`
    const data = 'first\n'.repeat(80_000) + 'second\n'.repeat(80_000)
    const ranges: (string | undefined)[] = []
    const qemu = tmp()
    const suffix = WINDOWS ? '.exe' : ''
    writeFileSync(join(qemu, `qemu-system-x86_64${suffix}`), '')
    writeFileSync(join(qemu, `qemu-img${suffix}`), '')
    const server = createServer((request, response) => {
      if (request.url === (format === 'iso' ? '/latest' : '/latest-qcow2')) {
        response.end(name)
      } else if (request.url === `/${name}.sha256`) {
        response.end(sha256(data))
      } else if (request.url === `/${name}`) {
        ranges.push(request.headers.range)
        if (ranges.length === 1) {
          response.writeHead(200, { 'Content-Length': data.length })
          response.write(data.slice(0, 480_000))
          const disconnect = () => response.destroy()
          void until('the first chunk on disk', () => existsSync(part) && statSync(part).size > 0)
            .then(disconnect, disconnect)
          return
        }
        const match = /^bytes=(\d+)-$/.exec(request.headers.range ?? '')
        if (!match) {
          response.writeHead(400).end('retry did not request the remaining bytes')
          return
        }
        const start = Number(match[1])
        response.writeHead(206, {
          'Content-Length': data.length - start,
          'Content-Range': `bytes ${start}-${data.length - 1}/${data.length}`,
        }).end(data.slice(start))
      } else {
        response.writeHead(404).end()
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const vars = env({
      ACDEV_VM_DIR: dir,
      ACDEV_VM_ARCH: 'x86_64',
      ACDEV_VM_DIST: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      ACDEV_QEMU_DIR: qemu,
      OVMF_CODE: qemu,
      OVMF_VARS: qemu,
    })
    const run = () => collect([process.execPath, CLI, 'vm', 'fetch', format === 'iso' ? '--from-iso' : '--qcow2'], { env: vars })
    const latest = join(images, 'latest')
    try {
      const first = await run()
      expect(first.code, first.out).toBe(1)
      expect(first.out).not.toContain('SHA-256 matches')
      expect(existsSync(file)).toBe(false)
      expect(existsSync(latest)).toBe(false)
      const prefix = readFileSync(part, 'utf8')
      expect(prefix.length).toBeGreaterThan(0)
      expect(prefix.length).toBeLessThan(data.length)
      expect(prefix).toBe(data.slice(0, prefix.length))

      const retry = await run()
      expect(ranges).toEqual([undefined, `bytes=${prefix.length}-`])
      expect(retry.out).toContain(`${name}: SHA-256 matches`)
      expect(readFileSync(file, 'utf8')).toBe(data)
      expect(existsSync(part)).toBe(false)
      if (format === 'iso') {
        expect(retry.code, retry.out).toBe(1)
        expect(retry.out).toContain('qemu-img create failed')
        expect(existsSync(join(images, 'dopameos-test-x86_64.from-iso.qcow2'))).toBe(false)
        expect(existsSync(latest)).toBe(false)
      } else {
        expect(retry.code, retry.out).toBe(0)
        expect(readFileSync(latest, 'utf8')).toBe(`${name}\n`)
      }
    } finally {
      server.close()
      server.closeAllConnections()
    }
  }, 20_000)

  test('a wrong SHA-256 leaves nothing behind; a retry starts over a stale .part', async () => {
    const root = tmp()
    publish(root, 'ces/iso/1/system.iso', 'the real system', sha256('another system'))
    const server = serve(root)
    servers.push(server)
    const url = `http://127.0.0.1:${server.port}/ces/iso/1/system.iso`
    const file = join(tmp(), 'system.iso')
    await expect(download(url, file, () => undefined)).rejects.toThrow(`system.iso: SHA-256 is ${sha256('the real system')}`)
    expect(existsSync(file)).toBe(false)
    expect(existsSync(`${file}.part`)).toBe(false)

    publish(root, 'ces/iso/1/system.iso', 'the real system')
    writeFileSync(`${file}.part`, 'bytes an interrupted download left, longer than the system')
    const lines: string[] = []
    await download(url, file, (line) => lines.push(line))
    expect(readFileSync(file, 'utf8')).toBe('the real system')
    expect(existsSync(`${file}.part`)).toBe(false)
    expect(lines).toEqual([`downloading ${url}`, 'system.iso: SHA-256 matches'])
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
