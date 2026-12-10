import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { Lines, type Message } from '../../src/session/ipc.ts'
import { Channel, GuestAgent, monitor } from '../../src/vm/channel.ts'
import { Devd, encode, Frames, Kind, SocketTransport } from '../../src/vm/devd.ts'
import { DEVD_LOGS, LineFilter, logCommand } from '../../src/vm/logs.ts'
import { BIN, executables, profileFor, snapshot, startCommand } from '../../src/vm/loop.ts'
import { Machine } from '../../src/vm/machine.ts'
import { cleanup, collect, env, tmp } from '../helpers.ts'
import { CLI, serve, reply, Scripted, frame, u32 } from './helpers.ts'

afterAll(cleanup)

const NOT_SUSPENDED = { class: 'GenericError', desc: 'Unable to wake up: guest is not in suspended state' }

async function guestTool(args: readonly string[], answer: (request: Message) => Message, tcpError?: string) {
  const dir = tmp()
  const machine = new Machine({ ACDEV_VM_DIR: dir })
  mkdirSync(machine.run, { recursive: true })
  writeFileSync(machine.key, 'fixture-key\n')
  const frames: string[] = []
  const requests: Message[] = []
  const server = createServer((socket) => {
    const decoder = new Frames()
    const handshake = (chunk: Buffer) => {
      for (const got of decoder.push(chunk)) {
        frames.push(`${got.kind}:${got.body.toString()}`)
        if (got.kind === Kind.TCP && tcpError) socket.end(encode(Kind.ERROR, Buffer.from(tcpError)))
        if (got.kind !== Kind.SOCKET) continue
        socket.off('data', handshake)
        Lines.read(socket, (request) => {
          if (request['type'] !== 'request') return
          requests.push(request)
          Lines.write(socket, { type: 'response', id: request['id'], ...answer(request) })
        })
        socket.write(encode(Kind.OK))
      }
    }
    socket.on('data', handshake)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  writeFileSync(machine.linkFile, JSON.stringify({ kind: 'tcp', port: (server.address() as AddressInfo).port }))
  try {
    const result = await collect([process.execPath, CLI, ...args, '--session', 'vm'], {
      env: env({ ACDEV_VM_DIR: dir, ACDEV_BROWSER: 'none' }),
    })
    return { ...result, frames, requests }
  } finally {
    server.close()
  }
}

describe('the guest agent and QMP over their sockets', () => {
  test.each([false, true])('daemon installation prepares the writable upload directory (NixOS: %p)', async (nix) => {
    const dir = tmp()
    const binary = join(dir, 'acdevd')
    writeFileSync(binary, 'guest daemon fixture')
    const machine = new Machine({ ACDEV_VM_DIR: dir, ACDEV_DEVD: binary }, { platform: 'linux', arch: 'x64' })
    mkdirSync(machine.sockets, { recursive: true })
    if (nix) writeFileSync(machine.linkFile, JSON.stringify({ kind: 'tcp', port: 5252 }))
    const source = spyOn(machine, 'devdBinary').mockReturnValue(binary)
    const daemon = spyOn(machine, 'devd').mockReturnValue(new Devd(new Scripted(() => [frame(Kind.OK, Buffer.from('0.5.0'))])))
    const opened: string[] = []
    const commands: string[] = []
    let prepared = false
    let command = ''
    const qga = serve(machine.qga, (socket, request) => {
      const args = request['arguments'] as { id?: number; arg?: string[]; path?: string }
      switch (request['execute']) {
        case 'guest-sync': return reply(socket, args.id)
        case 'guest-exec': {
          command = args.arg?.at(-1) ?? ''
          commands.push(command)
          prepared ||= command === (nix ? 'mkdir -p /run/acdev' : 'mkdir -p /usr/local/bin')
          return reply(socket, { pid: 1 })
        }
        case 'guest-exec-status': return reply(socket, { exited: true, exitcode: command.includes('/etc/os-release') && !nix ? 1 : 0 })
        case 'guest-file-open':
          if (!prepared) return socket.write('{"error":{"class":"GenericError","desc":"No such file or directory"}}\n')
          opened.push(args.path ?? '')
          return reply(socket, 1)
        default: return reply(socket, {})
      }
    })
    try {
      expect(await machine.installDevd(() => undefined)).toBe('0.5.0')
      expect(opened).toEqual(nix ? ['/run/acdev/acdevd.new'] : ['/usr/local/bin/acdevd.new', '/etc/systemd/system/acdevd.service'])
      // before the daemon starts, NixOS or not, boxed apps (acdes-proxy) stop reaching this machine's loopback via 10.0.2.2
      const block = commands.indexOf(`export PATH=/run/current-system/sw/bin:/run/wrappers/bin:$PATH; ${Machine.HOST_LOOPBACK}`)
      expect(block).toBeGreaterThan(0)
      expect(block).toBeLessThan(commands.findIndex((line) => line.includes('chmod 755')))
      if (nix) {
        expect(commands.some((line) => line.includes('systemd-run --quiet --unit=acdev-ces-daemon.service'))).toBe(true)
        expect(commands.at(-1)).toContain('-s 10.0.2.2/32 -d 10.0.2.15/32 -p tcp --dport 5252 -j ACCEPT')
      }
    } finally {
      source.mockRestore()
      daemon.mockRestore()
      qga.close()
    }
  })

  test.each([
    ['builtin', 'tcp'],
    ['module', 'unix'],
    ['missing', 'tcp'],
    ['missing', 'unix'],
    ['probe error', 'tcp'],
    ['daemon error', 'tcp'],
    ['missing', 'vsock'],
  ])('daemon startup handles %s firmware over %s', async (mode, kind) => {
    const dir = tmp()
    const binary = join(dir, 'acdevd')
    const bytes = 'guest daemon fixture'
    writeFileSync(binary, bytes)
    const machine = new Machine({ ACDEV_VM_DIR: dir }, { platform: 'linux', arch: 'arm64' })
    mkdirSync(machine.sockets, { recursive: true })
    writeFileSync(machine.linkFile, JSON.stringify({ kind, port: 5252, path: join(dir, 'devd.sock') }))
    const source = spyOn(machine, 'devdBinary').mockReturnValue(binary)
    const daemon = spyOn(machine, 'devd').mockReturnValue(new Devd(new Scripted(() => [frame(Kind.OK, Buffer.from('0.5.0'))])))
    const key = '/sys/firmware/qemu_fw_cfg/by_name/opt/acdev/key/raw'
    const sum = createHash('sha256').update(bytes).digest('hex')
    const commands: string[] = []
    let command = ''
    const qga = serve(machine.qga, (socket, request) => {
      const args = request['arguments'] as { id?: number; arg?: string[] }
      switch (request['execute']) {
        case 'guest-sync': return reply(socket, args.id)
        case 'guest-exec':
          command = args.arg?.at(-1) ?? ''
          commands.push(command)
          return reply(socket, { pid: 1 })
        case 'guest-exec-status': {
          const result = (exitcode: number, stdout = '', stderr = '') => reply(socket, {
            exited: true, exitcode, 'out-data': Buffer.from(stdout).toString('base64'), 'err-data': Buffer.from(stderr).toString('base64'),
          })
          if (command.includes('/etc/os-release')) return result(1)
          if (command.startsWith('sha256sum ')) return result(1, `${sum}  /usr/bin/acdevd\n`)
          if (command.startsWith('systemctl') && mode === 'daemon error') return result(3, '', 'acdevd unit failed')
          if (command.includes(key)) {
            if (mode === 'probe error') return result(126, '', 'could not run the guest shell')
            if (mode === 'missing' || (mode === 'module' && !command.includes('modprobe'))) return result(1)
          }
          return result(0)
        }
        default: return socket.write('{"error":{"class":"Unexpected","desc":"unexpected request"}}\n')
      }
    })
    try {
      const result = machine.installDevd(() => undefined)
      if (kind !== 'vsock' && mode === 'missing') {
        await expect(result).rejects.toThrow('CONFIG_FW_CFG_SYSFS')
        expect(commands.some((line) => line.includes('systemctl'))).toBe(false)
        expect(daemon).not.toHaveBeenCalled()
      } else if (mode === 'probe error') {
        await expect(result).rejects.toThrow('could not run the guest shell')
        expect(daemon).not.toHaveBeenCalled()
      } else if (mode === 'daemon error') {
        await expect(result).rejects.toThrow('acdevd unit failed')
        expect(daemon).not.toHaveBeenCalled()
      } else {
        expect(await result).toBe('0.5.0')
        expect(daemon).toHaveBeenCalledTimes(1)
      }
      const probes = commands.filter((line) => line.includes(key))
      expect(probes).toHaveLength(kind === 'vsock' ? 0 : mode === 'module' || mode === 'missing' ? 2 : 1)
      for (const probe of probes) expect(probe).toContain(`test -r ${key}`)
      const load = commands.filter((line) => line.includes('modprobe qemu_fw_cfg'))
      expect(load).toHaveLength(kind !== 'vsock' && (mode === 'module' || mode === 'missing') ? 1 : 0)
      if (mode === 'module') expect(commands.at(-1)).toBe('systemctl restart acdevd')
    } finally {
      source.mockRestore()
      daemon.mockRestore()
      qga.close()
    }
  })

  test('guest-sync skips what an earlier client left; exec gives the exit code and output; write sends chunks', async () => {
    const dir = tmp()
    const written: Buffer[] = []
    const server = serve(join(dir, 'qga.sock'), (socket, message) => {
      const args = (message['arguments'] ?? {}) as Record<string, unknown>
      switch (message['execute']) {
        case 'guest-sync': return reply(socket, args['id'])
        case 'guest-exec': return reply(socket, { pid: 7 })
        case 'guest-exec-status':
          return reply(socket, { exited: true, exitcode: 3, 'out-data': Buffer.from('out\n').toString('base64') })
        case 'guest-file-open': return reply(socket, 9)
        case 'guest-file-write':
          written.push(Buffer.from(args['buf-b64'] as string, 'base64'))
          return reply(socket, { count: 1 })
        default: return reply(socket, {})
      }
    }, '{"return": 12345}\nnot json\n')
    try {
      const agent = await GuestAgent.open(join(dir, 'qga.sock'))
      const done = await agent.exec('exit 3', 5_000)
      expect(done.code).toBe(3)
      expect(done.stdout.toString()).toBe('out\n')
      const data = Buffer.alloc(GuestAgent.CHUNK * 2 + 5, 7)
      await agent.write('/opt/x', data)
      expect(written.length).toBe(3)
      expect(Buffer.concat(written).equals(data)).toBe(true)
      agent.close()
      expect(await GuestAgent.ping(join(dir, 'qga.sock'), 0)).toBe(true)
      expect(await GuestAgent.ping(join(dir, 'nothing.sock'), 0)).toBe(false)
    } finally {
      server.close()
    }
  })

  test('QMP: the greeting, capabilities, events skipped, the answer', async () => {
    const dir = tmp()
    const server = serve(join(dir, 'qmp.sock'), (socket, message) => {
      socket.write('{"event": "SOMETHING"}\n')
      reply(socket, message['execute'] === 'qmp_capabilities' ? {} : { got: message['execute'], args: message['arguments'] })
    }, '{"QMP": {"version": {}}}\n')
    try {
      expect(await monitor(join(dir, 'qmp.sock'), 'screendump', { filename: '/x.png' }))
        .toEqual({ got: 'screendump', args: { filename: '/x.png' } })
    } finally {
      server.close()
    }
  })

  test.each([
    ['already awake', { return: { running: true, status: 'running' } }, [], 0, 'already awake'],
    ['suspended', { return: { running: false, status: 'suspended' } }, [{ return: {} }], 0, 'sent the wake-up'],
    ['paused', { return: { running: false, status: 'paused' } }, [], 1, 'QEMU reports paused'],
    ['query failure', { error: { class: 'GenericError', desc: 'status failed' } }, [], 1, 'status failed'],
    ['wake failure', { return: { running: false, status: 'suspended' } },
      [{ error: { class: 'GenericError', desc: 'wakeup is not supported' } }], 1, 'wakeup is not supported'],
    ['guest wakes on its own', [{ return: { running: false, status: 'suspended' } }, { return: { running: true, status: 'running' } }],
      [{ error: NOT_SUSPENDED }], 0, 'already awake'],
  ] as const)('acdev vm wake handles %s', async (_label, status, wake, code, detail) => {
    const dir = tmp()
    const machine = new Machine({ ACDEV_VM_DIR: dir })
    mkdirSync(machine.run, { recursive: true })
    mkdirSync(machine.sockets, { recursive: true })
    writeFileSync(join(machine.run, 'qemu.pid'), `${process.pid}\n`)
    const commands: string[] = []
    let queried = 0
    const qmp = serve(machine.qmp, (socket, request) => {
      if (request['execute'] === 'qmp_capabilities') return reply(socket, {})
      const command = String(request['execute'])
      commands.push(command)
      const outcome = command === 'query-status' ? (Array.isArray(status) ? status[queried++] : status) : wake[0] ?? { error: NOT_SUSPENDED }
      socket.write(`${JSON.stringify(outcome)}\n`)
    }, '{"QMP":{"version":{}}}\n')
    try {
      const result = await collect([process.execPath, CLI, 'vm', 'wake'], { env: env({ ACDEV_VM_DIR: dir }) })
      expect(result.code, result.out).toBe(code)
      expect(result.out).toContain(detail)
      const expected = wake.length ? ['query-status', 'system_wakeup'] : ['query-status']
      if (Array.isArray(status)) expected.push('query-status')
      expect(commands).toEqual(expected)
    } finally {
      qmp.close()
    }
  })

  test('QMP events: other events are skipped, the asked one gives its data, a closed socket gives null', async () => {
    const dir = tmp()
    const server = serve(join(dir, 'qmp.sock'), (socket) => {
      socket.write('{"event": "RESET", "data": {"guest": true}}\n')
      socket.end('{"event": "SHUTDOWN", "data": {"guest": true, "reason": "guest-reset"}}\n')
    })
    try {
      const channel = await Channel.open(join(dir, 'qmp.sock'))
      channel.send('qmp_capabilities')
      expect(await channel.event('SHUTDOWN')).toEqual({ guest: true, reason: 'guest-reset' })
      expect(await channel.event('SHUTDOWN')).toBeNull()
      channel.close()
    } finally {
      server.close()
    }
  })
})

describe('waiting for the guest agent', () => {
  test('says every so often what it waits for and the last failure, and stops when qemu has ended', async () => {
    const dir = tmp()
    const told: [number, string][] = []
    const tell = (waited: number, last: string) => told.push([waited, last])
    expect(await GuestAgent.ping(join(dir, 'nothing.sock'), 1, { every: 0, tell })).toBe(false)
    expect(told.length).toBe(1)
    expect(told[0]![1]).not.toBe('')
    const gone = () => 'vm: qemu (pid 7) ended while waiting for the guest agent'
    await expect(GuestAgent.ping(join(dir, 'nothing.sock'), 60, { gone })).rejects.toThrow('qemu (pid 7) ended')
  })
})

describe('the acdevd protocol, host side', () => {
  test('frames split and join across chunks', () => {
    const decoder = new Frames()
    const bytes = Buffer.concat([encode(Kind.VERSION), encode(Kind.DATA, Buffer.from('hello'))])
    expect(decoder.push(bytes.subarray(0, 7))).toEqual([frame(Kind.VERSION)])
    expect(decoder.push(bytes.subarray(7)).map((f) => [f.kind, f.body.toString()])).toEqual([[Kind.DATA, 'hello']])
  })

  test('run sends the argv, streams the output and returns the exit code', async () => {
    const exit = Buffer.alloc(4)
    exit.writeInt32LE(3, 0)
    const transport = new Scripted(() => [frame(Kind.PID, u32(42)), frame(Kind.STDOUT, Buffer.from('out')),
      frame(Kind.STDERR, Buffer.from('err')), frame(Kind.EXIT, exit)])
    const seen: string[] = []
    const code = await new Devd(transport).run(['/bin/sh', '-c', 'x'], {
      pid: (pid) => seen.push(`pid ${pid}`), stdout: (b) => seen.push(`out ${b}`), stderr: (b) => seen.push(`err ${b}`),
    })
    expect(code).toBe(3)
    expect(seen).toEqual(['pid 42', 'out out', 'err err'])
    expect(transport.sent[0]!.body.toString()).toBe('\0/bin/sh\0-c\0x\0')
  })

  test('shell sends the size, TERM and argv, then input and resizes; returns the exit code', async () => {
    const exit = Buffer.alloc(4)
    exit.writeInt32LE(4, 0)
    const transport = new Scripted((sent) => (sent.length < 4 ? [] : [frame(Kind.PID, u32(9)), frame(Kind.STDOUT, Buffer.from('$ ')), frame(Kind.EXIT, exit)]))
    const seen: string[] = []
    const session = new Devd(transport).shell({ argv: ['/bin/sh'], rows: 30, cols: 100, term: 'xterm' }, (b) => seen.push(b.toString()))
    session.input(Buffer.from('ls\r'))
    session.resize(40, 120)
    session.input(Buffer.from([4]))
    expect(await session.exit).toBe(4)
    expect(seen).toEqual(['$ '])
    const [open, typed, resized] = transport.sent
    expect([open!.kind, open!.body.readUInt16LE(0), open!.body.readUInt16LE(2), open!.body.subarray(4).toString()])
      .toEqual([Kind.SHELL, 30, 100, 'xterm\0/bin/sh\0'])
    expect([typed!.kind, typed!.body.toString()]).toEqual([Kind.DATA, 'ls\r'])
    expect([resized!.kind, resized!.body.readUInt16LE(0), resized!.body.readUInt16LE(2)]).toEqual([Kind.RESIZE, 40, 120])
  })

  test('push sends each file with its mode, then Z; an error comes back as an Error', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'a.txt'), 'A')
    const ok = new Scripted((sent) => (sent.at(-1)?.kind === Kind.DONE ? [frame(Kind.OK, u32(1))] : []))
    expect(await new Devd(ok).push(Devd.files(join(dir, 'a.txt'), '/opt/a.txt'))).toBe(1)
    expect(ok.sent.map((f) => f.kind)).toEqual([Kind.PUSH, Kind.DATA, Kind.END, Kind.DONE])
    expect(ok.sent[0]!.body.readUInt32LE(0)).toBe(0o644)
    expect(ok.sent[0]!.body.subarray(4).toString()).toBe('/opt/a.txt')
    const refused = new Scripted(() => [frame(Kind.ERROR, Buffer.from('no room'))])
    await expect(new Devd(refused).kill(7)).rejects.toThrow('acdevd: no room')
  })

  test('push modes: the execute bits on unix; on Windows, which has none, ELF files and #! scripts are 755', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'tool'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]), { mode: 0o644 })
    writeFileSync(join(dir, 'run.sh'), '#!/bin/sh\necho hi\n', { mode: 0o644 })
    writeFileSync(join(dir, 'notes.txt'), 'ELF #!', { mode: 0o755 })
    const modes = (platform: NodeJS.Platform) => Object.fromEntries(Devd.files(dir, '/opt/d', platform).map((f) => [f.path, f.mode]))
    expect(modes('win32')).toEqual({ '/opt/d/tool': 0o755, '/opt/d/run.sh': 0o755, '/opt/d/notes.txt': 0o644 })
    expect(modes('linux')).toEqual({ '/opt/d/tool': 0o644, '/opt/d/run.sh': 0o644, '/opt/d/notes.txt': 0o755 })
  })

  test('push sends a symlink as a link, its target as the data', () => {
    const dir = tmp()
    mkdirSync(join(dir, 'lib'))
    writeFileSync(join(dir, 'lib', 'libpq.so.5.17'), 'elf', { mode: 0o755 })
    symlinkSync('libpq.so.5.17', join(dir, 'lib', 'libpq.so.5'))
    const link = Devd.files(dir, '/opt/d', 'linux').find((f) => f.path === '/opt/d/lib/libpq.so.5')!
    expect([link.mode, link.data.toString()]).toEqual([Devd.SYMLINK, 'libpq.so.5.17'])
  })

  test('pull writes each file under LOCAL with its mode; a single file lands at LOCAL; .. is refused', async () => {
    const dir = tmp()
    const header = (mode: number, name: string) => Buffer.concat([u32(mode), Buffer.from(name)])
    const tree = new Scripted(() => [frame(Kind.PUSH, header(0o755, 'sub/run.sh')), frame(Kind.DATA, Buffer.from('echo ')),
      frame(Kind.DATA, Buffer.from('hi')), frame(Kind.END), frame(Kind.PUSH, header(0o600, 'b.txt')), frame(Kind.END), frame(Kind.OK, u32(2))])
    expect(await new Devd(tree).pull('/srv/out', join(dir, 'out'))).toBe(2)
    expect([tree.sent[0]!.kind, tree.sent[0]!.body.toString()]).toEqual([Kind.PULL, '/srv/out'])
    expect(readFileSync(join(dir, 'out', 'sub', 'run.sh'), 'utf8')).toBe('echo hi')
    expect(statSync(join(dir, 'out', 'sub', 'run.sh')).mode & 0o777).toBe(0o755)
    expect(statSync(join(dir, 'out', 'b.txt')).mode & 0o777).toBe(0o600)
    const one = new Scripted(() => [frame(Kind.PUSH, header(0o644, '')), frame(Kind.DATA, Buffer.from('png')), frame(Kind.END), frame(Kind.OK, u32(1))])
    expect(await new Devd(one).pull('/tmp/shot.png', join(dir, 'shot.png'))).toBe(1)
    expect(readFileSync(join(dir, 'shot.png'), 'utf8')).toBe('png')
    const climbing = new Scripted(() => [frame(Kind.PUSH, header(0o644, '../evil')), frame(Kind.END), frame(Kind.OK, u32(1))])
    await expect(new Devd(climbing).pull('/srv', join(dir, 'in'))).rejects.toThrow('outside the pulled directory')
    expect(existsSync(join(dir, 'evil'))).toBe(false)
  })

  test('pull keeps only the permission bits, and an error midway leaves no half file', async () => {
    const dir = tmp()
    const header = (mode: number, name: string) => Buffer.concat([u32(mode), Buffer.from(name)])
    const setuid = new Scripted(() => [frame(Kind.PUSH, header(0o4755, '')), frame(Kind.END), frame(Kind.OK, u32(1))])
    expect(await new Devd(setuid).pull('/usr/bin/su', join(dir, 'su'))).toBe(1)
    expect(statSync(join(dir, 'su')).mode & 0o7777).toBe(0o755)
    const broken = new Scripted(() => [frame(Kind.PUSH, header(0o644, '')), frame(Kind.DATA, Buffer.from('half')),
      frame(Kind.ERROR, Buffer.from('read failed'))])
    await expect(new Devd(broken).pull('/var/big', join(dir, 'big'))).rejects.toThrow('acdevd: read failed')
    expect([existsSync(join(dir, 'big')), existsSync(join(dir, 'big.acdev-part'))]).toEqual([false, false])
  })

  test('a socket that does not connect gives an error, not a crash', async () => {
    const devd = new Devd(new SocketTransport({ path: join(tmp(), 'nobody.sock') }), Buffer.from('k'))
    await expect(devd.version()).rejects.toThrow(/ENOENT|ECONNREFUSED|no such/i)
  })

  test('with a key every connection starts with it', async () => {
    const transport = new Scripted((sent) => (sent.length < 2 ? [] : [frame(Kind.OK, Buffer.from('0.3.0'))]))
    expect(await new Devd(transport, Buffer.from('k3y')).version()).toBe('0.3.0')
    expect(transport.sent.map((f) => [f.kind, f.body.toString()])).toEqual([[Kind.AUTH, 'k3y'], [Kind.VERSION, '']])
  })

  test('a tunnel answers OK, then carries raw bytes both ways, including bytes sent along with the OK', async () => {
    const path = join(tmp(), 'tunnel.sock')
    const asked: string[] = []
    const server = createServer((socket) => {
      const decoder = new Frames()
      socket.on('data', (chunk) => {
        if (asked.length >= 2) return void socket.write((chunk as Buffer).toString().toUpperCase())
        for (const got of decoder.push(chunk as Buffer)) {
          asked.push(`${got.kind} ${got.body.toString()}`)
          if (got.kind === Kind.SOCKET) socket.write(Buffer.concat([encode(Kind.OK), Buffer.from('hello ')]))
        }
      })
    })
    await new Promise<void>((done) => server.listen(path, done))
    try {
      const tunnel = await new Devd(new SocketTransport({ path }), Buffer.from('k')).socket('/run/user/1000/acde/dev.sock')
      let seen = ''
      const heard = new Promise<void>((done) => tunnel.on('data', (chunk: Buffer) => {
        seen += chunk.toString()
        if (seen === 'hello PING') done()
      }))
      tunnel.write('ping')
      await heard
      tunnel.destroy()
      expect(asked).toEqual([`${Kind.AUTH} k`, `${Kind.SOCKET} /run/user/1000/acde/dev.sock`])
    } finally {
      server.close()
    }
  })

  test('a refused tunnel rejects with what acdevd said', async () => {
    const port = Buffer.alloc(2)
    port.writeUInt16LE(9222, 0)
    const refused = new Scripted(() => [frame(Kind.ERROR, Buffer.from('a tunnel needs a key'))])
    await expect(new Devd(refused).tcp(9222)).rejects.toThrow('acdevd: a tunnel needs a key')
    expect(refused.sent).toEqual([frame(Kind.TCP, port)])
  })

  test.each([
    ['CES success', { ok: true, text: 'opened pomodoro', app: 'pomodoro' }, 0, 'opened pomodoro'],
    ['CES refusal', { ok: false, text: 'open: nothing named pomodoro' }, 1, 'open: nothing named pomodoro'],
    ['structured success', { ok: true, result: { ok: true, text: 'opened pomodoro' } }, 0, 'opened pomodoro'],
    ['structured refusal', { ok: true, result: { ok: false, text: 'open: refused' } }, 1, 'open: refused'],
    ['protocol error', { ok: false, error: 'permission denied', text: 'opened pomodoro' }, 1, 'permission denied'],
    ['null result', { ok: true, result: null }, 1, 'acdev runtime answered with null'],
    ['unconfirmed result', { ok: true }, 1, 'acdev runtime answered with null'],
  ] as const)('acdev open --session vm handles %s and only submits once', async (_case, response, code, detail) => {
    const opened = await guestTool(['open', 'pomodoro'], () => response)
    expect(opened.code, opened.out).toBe(code)
    expect(opened.out).toContain(detail)
    expect(opened.frames).toEqual([`${Kind.AUTH}:fixture-key`, `${Kind.SOCKET}:`])
    expect(opened.requests).toEqual([{ type: 'request', id: 1, op: 'open', name: 'pomodoro' }])
  })

  test('acdev query --session vm can follow the focused app across guest processes', async () => {
    const window = 'w4278190081'
    const wrongPage = `the page of ${window} runs in another process: look at ${window} or act on its refs by themselves`
    const query = await guestTool(['query', '#rest'], (request) =>
      request['window'] === window
        ? { ok: true, result: { window, count: 1, nodes: [{ ref: `${window}.3`, tag: 'button' }] } }
        : { ok: false, error: wrongPage })
    expect(query.code, query.out).toBe(0)
    expect(query.stdout).toContain(`${window}.3`)
    expect(query.requests.map((r) => [r['op'], r['window']])).toEqual([['query', undefined], ['query', window]])

    const explicit = await guestTool(['query', '#rest', '--window', 'w9'], () => ({ ok: false, error: wrongPage }))
    expect(explicit.code).toBe(1)
    expect(explicit.stderr).toContain(wrongPage)
    expect(explicit.requests.map((r) => r['window'])).toEqual(['w9'])
  })

  test('acdev devtools --session vm reports when the app CDP socket is unreachable from acdevd', async () => {
    const devtools = await guestTool(['devtools', 'pomodoro'], (request) => {
      if (request['op'] === 'devtools') return { ok: true, result: { ports: [{ port: 45243, web: 'pomodoro', app: 'pomodoro' }] } }
      return { ok: true, result: { webs: [{ name: 'pomodoro', app: 'pomodoro', window: 42 }] } }
    }, '127.0.0.1:45243: Connection refused (os error 111)')
    expect(devtools.code).toBe(1)
    expect(devtools.stderr).toContain('cannot reach DevTools for pomodoro on guest port 45243')
    expect(devtools.stderr).toContain('Connection refused (os error 111)')
    expect(devtools.stderr).toContain('network namespace')
  })

  test('a socket transport speaks the frames over a Unix socket', async () => {
    const path = join(tmp(), 'devd.sock')
    const seen: string[] = []
    const server = createServer((socket) => {
      const decoder = new Frames()
      socket.on('data', (chunk) => {
        for (const got of decoder.push(chunk as Buffer)) {
          seen.push(got.kind)
          if (got.kind === Kind.VERSION) socket.end(encode(Kind.OK, Buffer.from('9.9.9')))
        }
      })
    })
    await new Promise<void>((done) => server.listen(path, done))
    try {
      expect(await new Devd(new SocketTransport({ path }), Buffer.from('k')).version()).toBe('9.9.9')
      expect(seen).toEqual([Kind.AUTH, Kind.VERSION])
    } finally {
      server.close()
    }
  })
})

describe('acdev vm logs', () => {
  test('a process group id or a path is a file, a name a unit, nothing the whole journal', () => {
    expect(logCommand('42', { follow: true, lines: 10 })).toBe(`exec tail -n 10 -F '${DEVD_LOGS}/42.log'`)
    expect(logCommand("/var/log/it's.log", { follow: false, lines: 5 })).toBe("exec tail -n 5 '/var/log/it'\\''s.log'")
    expect(logCommand('greetd', { follow: true, lines: 50 })).toBe("exec journalctl --no-pager -o short-precise -n 50 -f -u 'greetd'")
    expect(logCommand(undefined, { follow: false, lines: 0 })).toBe('exec journalctl --no-pager -o short-precise -n 0')
  })

  test('the filter keeps whole matching lines across chunks, ignoring case', () => {
    const seen: string[] = []
    const filter = new LineFilter('frame', (text) => seen.push(text))
    filter.push(Buffer.from('acompositor: Frame 1\nother\nacompositor: fra'))
    filter.push(Buffer.from('me 2\nlast frame'))
    filter.end()
    expect(seen).toEqual(['acompositor: Frame 1\n', 'acompositor: frame 2\n', 'last frame\n'])
    const all: string[] = []
    new LineFilter(undefined, (text) => all.push(text)).push(Buffer.from('as is'))
    expect(all).toEqual(['as is'])
  })
})

describe('acdev vm dev', () => {
  const artifact = (name: string, kind: string, executable: string | null) =>
    JSON.stringify({ reason: 'compiler-artifact', target: { name, kind: [kind] }, executable })

  test('the binaries come from cargo\'s artifacts, only those asked for; a missing one is an error', () => {
    const lines = [artifact('detour', 'lib', null), artifact('acompositor', 'bin', '/t/acompositor'), 'Compiling ...',
      artifact('acompositor-test-client', 'bin', '/t/acompositor-test-client'), JSON.stringify({ reason: 'build-finished', success: true })]
    expect(executables(lines, [])).toEqual([{ name: 'acompositor', path: '/t/acompositor' },
      { name: 'acompositor-test-client', path: '/t/acompositor-test-client' }])
    expect(executables(lines, ['acompositor-test-client'])).toEqual([{ name: 'acompositor-test-client', path: '/t/acompositor-test-client' }])
    expect(() => executables(lines, ['nope'])).toThrow('cargo built no binary nope')
  })

  test('the guest profile when the project has one, else release', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "a"\n\n[profile.release]\ndebug = 1\n')
    expect(profileFor(dir)).toBe('release')
    writeFileSync(join(dir, 'Cargo.toml'), '[package]\nname = "a"\n\n[profile.guest]\ninherits = "release"\n')
    expect(profileFor(dir)).toBe('guest')
  })

  test('a change to a source file shows, one under target does not; the program runs from the pushed binaries', () => {
    const dir = tmp()
    mkdirSync(join(dir, 'src'))
    mkdirSync(join(dir, 'target'))
    writeFileSync(join(dir, 'src', 'main.rs'), 'fn main() {}')
    const before = snapshot(dir)
    writeFileSync(join(dir, 'target', 'out'), 'x')
    expect(snapshot(dir)).toBe(before)
    utimesSync(join(dir, 'src', 'main.rs'), new Date(), new Date(Date.now() + 5000))
    expect(snapshot(dir)).not.toBe(before)
    const built = [{ name: 'acompositor', path: '/t/acompositor' }]
    expect(startCommand({ dir, bins: [], run: null }, built)).toBe(`export PATH=${BIN}:$PATH; acompositor`)
    expect(startCommand({ dir, bins: [], run: 'acompositor --card /dev/dri/card1 acompositor-test-client' }, built))
      .toBe(`export PATH=${BIN}:$PATH; acompositor --card /dev/dri/card1 acompositor-test-client`)
  })
})
