import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { join } from 'node:path'
import { Channel, GuestAgent, NotThisVm, type Endpoint } from '../../src/vm/channel.ts'
import { chardevServer, portTaken, qmpServer, tlsArgs } from '../../src/vm/host.ts'
import { makeCredentials, userOnly, userSid, VALID_DAYS, type Ran } from '../../src/vm/tls.ts'
import { cleanup, skipping, tmp } from '../helpers.ts'

const started: number[] = []
afterAll(() => {
  for (const pid of started) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  cleanup()
})

function credentials(): string {
  const dir = join(tmp(), 'tls')
  makeCredentials(dir)
  return dir
}

async function greeting(endpoint: Endpoint): Promise<unknown> {
  const channel = await Channel.open(endpoint)
  try {
    return JSON.parse(await channel.line(10_000))
  } finally {
    channel.close()
  }
}

function freePort(): Promise<number> {
  return new Promise((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => done(port))
    })
  })
}

describe('the certificates acde makes for a Windows guest\'s QMP and guest agent', () => {
  test('a CA of its own signs a server certificate for 127.0.0.1 and a client certificate; the CA key is not kept', () => {
    const dir = credentials()
    const read = (name: string) => readFileSync(join(dir, name), 'utf8')
    const ca = new X509Certificate(read('ca-cert.pem'))
    const server = new X509Certificate(read('server-cert.pem'))
    const client = new X509Certificate(read('client-cert.pem'))
    expect(ca.ca).toBe(true)
    expect(ca.verify(ca.publicKey)).toBe(true)
    expect(server.ca).toBe(false)
    expect(client.ca).toBe(false)
    expect(server.verify(ca.publicKey)).toBe(true)
    expect(client.verify(ca.publicKey)).toBe(true)
    expect(server.checkIssued(ca)).toBe(true)
    expect(client.checkIssued(ca)).toBe(true)
    expect(server.checkIP('127.0.0.1')).toBe('127.0.0.1')
    expect(client.checkIP('127.0.0.1')).toBeUndefined()
    expect(server.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1'])
    expect(client.keyUsage).toEqual(['1.3.6.1.5.5.7.3.2'])
    const from = Date.parse(server.validFrom)
    const to = Date.parse(server.validTo)
    expect(from).toBeLessThan(Date.now())
    expect(Math.round((to - from) / 86_400_000)).toBe(VALID_DAYS)
    const another = new X509Certificate(readFileSync(join(credentials(), 'ca-cert.pem'), 'utf8'))
    expect(server.verify(another.publicKey)).toBe(false)
    expect(readdirSync(dir).sort()).toEqual(['ca-cert.pem', 'client-cert.pem', 'client-key.pem', 'server-cert.pem', 'server-key.pem'])
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(join(dir, 'client-key.pem')).mode & 0o777).toBe(0o600)
    }
  })

  test('on Windows the directory is narrowed to this user\'s SID with icacls before the keys go in', () => {
    const ran: string[][] = []
    const run = (file: string, args: readonly string[]): Ran => {
      ran.push([file, ...args])
      if (file === 'whoami') return { status: 0, stdout: '"desk\\\\ann","S-1-5-21-1-2-3-1001"\r\n', stderr: '' }
      return { status: 0, stdout: 'processed 1 files', stderr: '' }
    }
    userOnly('C:\\vm\\run\\tls', run)
    expect(ran).toEqual([
      ['whoami', '/user', '/fo', 'csv', '/nh'],
      ['icacls', 'C:\\vm\\run\\tls', '/inheritance:r', '/grant:r', '*S-1-5-21-1-2-3-1001:(OI)(CI)F'],
    ])
    expect(() => userSid(() => ({ status: 1, stdout: '', stderr: 'no' }))).toThrow('whoami /user did not give this user\'s SID: no')
    const refused = (file: string): Ran => (file === 'whoami'
      ? { status: 0, stdout: '"a","S-1-5-18"', stderr: '' } : { status: 5, stdout: '', stderr: 'Access is denied.' })
    expect(() => userOnly('C:\\x', refused)).toThrow('icacls C:\\x /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F failed: Access is denied.')
    const order: string[] = []
    makeCredentials(join(tmp(), 'tls'), new Date(), (dir) => order.push(`restrict ${readdirSync(dir).length} files`))
    expect(order).toEqual(['restrict 0 files'])
  })

  test('QEMU options: one TLS object for both endpoints, tls-creds on the TCP ones; a port taken under QEMU is told apart', () => {
    const tls: Endpoint = { kind: 'tls', port: 4100, dir: 'C:\\vm\\run\\tls' }
    expect(qmpServer(tls)).toBe('tcp:127.0.0.1:4100,server=on,wait=off,tls-creds=acde-tls')
    expect(chardevServer({ ...tls, port: 4101 }, 'qga0')).toBe('socket,host=127.0.0.1,port=4101,tls-creds=acde-tls,server=on,wait=off,id=qga0')
    expect(qmpServer({ kind: 'unix', path: '/r/qmp.sock' })).toBe('unix:/r/qmp.sock,server=on,wait=off')
    expect(tlsArgs([tls, { ...tls, port: 4101 }])).toEqual(['-object', 'tls-creds-x509,id=acde-tls,endpoint=server,dir=C:\\vm\\run\\tls,verify-peer=on'])
    expect(tlsArgs([{ kind: 'unix', path: '/r/qmp.sock' }])).toEqual([])
    expect(() => tlsArgs([tls, { ...tls, dir: 'D:\\other' }])).toThrow('QEMU gets one')
    expect(portTaken('qemu-system-x86_64.exe: -qmp tcp:127.0.0.1:4100,server=on: Failed to find an available port: Address already in use')).toBe(true)
    expect(portTaken('qemu-system-x86_64: -chardev socket,...: Failed to bind socket: Address already in use')).toBe(true)
    expect(portTaken('qemu-system-x86_64: WHPX: No accelerator found')).toBe(false)
  })
})

const QEMU = spawnSync('qemu-system-x86_64', ['--version'], { encoding: 'utf8' }).status === 0
const noQemu = skipping(!QEMU, 'the TLS contract with QEMU: qemu-system-x86_64 is not on PATH')

describe('QEMU itself behind the TLS endpoints (-machine none, no guest)', () => {
  test.skipIf(noQemu)('acde\'s client gets the QMP greeting, another VM\'s certificates and a plain squatter are refused at once', async () => {
    const dir = credentials()
    const [qmpPort, qgaPort] = [await freePort(), await freePort()]
    const qmp: Endpoint = { kind: 'tls', port: qmpPort, dir }
    const qga: Endpoint = { kind: 'tls', port: qgaPort, dir }
    const pidfile = join(tmp(), 'qemu.pid')
    const ran = spawnSync('qemu-system-x86_64', ['-machine', 'none', '-nodefaults', '-display', 'none', ...tlsArgs([qmp, qga]),
      '-qmp', qmpServer(qmp), '-chardev', chardevServer(qga, 'qga0'), '-pidfile', pidfile, '-daemonize'], { encoding: 'utf8', timeout: 30_000 })
    expect(ran.stderr).toBe('')
    expect(ran.status).toBe(0)
    const pid = Number(readFileSync(pidfile, 'utf8').trim())
    started.push(pid)

    expect(await greeting(qmp)).toHaveProperty('QMP')
    await expect(greeting({ ...qmp, dir: credentials() })).rejects.toThrow(NotThisVm)
    expect(await greeting(qmp)).toHaveProperty('QMP')

    const plain: Server = createServer((socket) => socket.end('{"QMP": {"version": {}}}\n'))
    await new Promise<void>((done) => plain.listen(0, '127.0.0.1', done))
    const squatter: Endpoint = { kind: 'tls', port: (plain.address() as { port: number }).port, dir }
    try {
      const asked = Date.now()
      await expect(GuestAgent.ping(squatter, 60)).rejects.toThrow('is not this VM\'s QEMU')
      expect(Date.now() - asked).toBeLessThan(5_000)
    } finally {
      plain.close()
    }
  }, 60_000)
})
