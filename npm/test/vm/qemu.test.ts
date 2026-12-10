import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Devd } from '../../src/vm/devd.ts'
import { TOOL, crateBinary } from '../../src/vm/binary.ts'
import {
  accelArgs, bundledFirmware, clearSockets, emulatedWhy, findQemu, guestDevices, guestOf, missingFeatures, preferredAccel, qemuDirs,
} from '../../src/vm/host.ts'
import { defaultLink, Machine } from '../../src/vm/machine.ts'
import { Keeper } from '../../src/vm/keeper.ts'
import { displayOf, FIT_SIZE, fitsWindow, interruptedLine, runVm, vmSettings } from '../../src/vm/command.ts'
import { audioDriver, audioOf, gpuArgs, hardwareArgs, resolutionOf, vgaOf } from '../../src/vm/devices/hardware.ts'
import { Usb } from '../../src/vm/devices/usb.ts'
import { Tpm } from '../../src/vm/devices/tpm.ts'
import { DROP_IN, placeDevd, sameVersion, STAGED_UNIT } from '../../src/vm/guesttools/devd.ts'
import { HOST_LOOPBACK } from '../../src/vm/guesttools/index.ts'
import { qemuEnv, qemuListed, windowed } from '../../src/vm/qemu/display.ts'
import { DevLoop, type VmState } from '../../src/vm/loop.ts'
import { cleanup, collect, env, tmp, WINDOWS } from '../helpers.ts'
import { CLI, reply, serve } from './helpers.ts'
import type { GuestChecked } from '../../src/binaries/index.ts'
import { fakeBinary, versionLine } from '../binaries/fake.ts'
import { Versions } from '../../src/versions.ts'

afterAll(cleanup)

const LINUX_X64 = { platform: 'linux', arch: 'x64' } as const

function hostVm(dir: string): string {
  return fakeBinary(join(dir, 'host', 'acdev-vm'), { said: versionLine('acdev-vm', Versions.acde()) })
}

describe('the QEMU command line', () => {
  test('--tpm adds swtpm\'s socket, the emulator tpmdev and a TIS device; without it there is no TPM', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, LINUX_X64)
    const args = machine.args({ display: 'none', tpm: true }, 'kvm').join(' ')
    expect(args).toContain(`-chardev socket,id=chrtpm,path=${machine.tpm.socket} -tpmdev emulator,id=tpm0,chardev=chrtpm -device tpm-tis,tpmdev=tpm0`)
    expect(machine.args({ display: 'none' }, 'kvm').join(' ')).not.toContain('tpm')
    expect(Tpm.args('/s', 'aarch64')).toContain('tpm-tis-device,tpmdev=tpm0')
    expect(machine.tpm.state).toBe(join(machine.dir, 'tpm'))
    const argv = machine.tpm.argv().join(' ')
    for (const part of ['swtpm socket --tpm2', `--tpmstate dir=${machine.tpm.state}`, `--ctrl type=unixio,path=${machine.tpm.socket}`, '--terminate']) {
      expect(argv).toContain(part)
    }
  })

  test('--tpm is refused on other hosts than Linux, and without swtpm with how to install it', () => {
    expect(() => Tpm.refuse('darwin', () => true)).toThrow('--tpm is Linux only for now')
    expect(() => Tpm.refuse('win32', () => true)).toThrow('--tpm is Linux only for now')
    expect(() => Tpm.refuse('linux', () => false)).toThrow('apt install swtpm swtpm-tools')
    expect(() => Tpm.refuse('linux', () => true)).not.toThrow()
  })

  test('a fresh overlay clears the TPM state with the UEFI variables', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, LINUX_X64)
    mkdirSync(machine.tpm.state, { recursive: true })
    writeFileSync(join(machine.tpm.state, 'tpm2-00.permall'), 'state')
    const image = join(machine.dir, 'base.qcow2')
    writeFileSync(image, '')
    machine.overlay(image, true, 'true')
    expect(existsSync(machine.tpm.state)).toBe(false)
  })

  test('KVM, virtio display, keyboard and tablet, the serial log, the share', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, LINUX_X64)
    const args = machine.args({ display: 'none', share: '/srv/out' }, 'kvm').join(' ')
    for (const part of ['-accel kvm', '-device virtio-vga', '-device virtio-keyboard-pci', '-device virtio-tablet-pci',
      '-display none', `path=${machine.serial}`, `vhost-vsock-pci,guest-cid=${machine.cid()}`, 'local,path=/srv/out,mount_tag=acdev', 'file=/c.fd']) {
      expect(args).toContain(part)
    }
    expect(machine.args({}, 'tcg').join(' ')).toContain('-accel tcg,thread=multi -cpu max -smp')
    expect(machine.args({ gl: true }, 'kvm').join(' ')).toContain('-device virtio-vga-gl,id=gpu0 -display gtk,gl=on')
    expect(args).toContain(`-fw_cfg name=opt/acdev/key,file=${machine.key}`)
    expect(args).toContain('-serial chardev:serial0 -parallel none')
    expect(args).toContain(`-qmp unix:${join(machine.sockets, 'qmp.sock')},server=on,wait=off -qmp unix:${join(machine.sockets, 'keeper.sock')},server=on,wait=off`)
    expect(args).toContain(`path=${machine.serial},append=on`)
  })

  test('every guest has a QMP for a keeper; only a WHPX guest needs one', () => {
    expect(Keeper.needed('whpx')).toBe(true)
    for (const accel of ['kvm', 'hvf', 'tcg'] as const) expect(Keeper.needed(accel)).toBe(false)
  })

  const NOT_SUSPENDED = { class: 'GenericError', desc: 'Unable to wake up: guest is not in suspended state' }

  test.skipIf(WINDOWS).each([
    ['already awake', [{ return: { status: 'running' } }], [], false],
    ['suspended', [{ return: { status: 'suspended' } }], [{ return: {} }], true],
    ['paused', [{ return: { status: 'paused' } }], [], 'QEMU reports paused'],
    ['a failed query', [{ error: { class: 'GenericError', desc: 'status failed' } }], [], 'status failed'],
    ['a failed wake-up', [{ return: { status: 'suspended' } }], [{ error: { class: 'GenericError', desc: 'wakeup is not supported' } }],
      'wakeup is not supported'],
    ['a guest that wakes on its own', [{ return: { status: 'suspended' } }, { return: { status: 'running' } }], [{ error: NOT_SUSPENDED }], false],
  ] as const)('vm wake checks the run state first: %s', async (_label, states, wakes, outcome) => {
    const machine = new Machine({ dir: tmp() })
    mkdirSync(machine.sockets, { recursive: true })
    writeFileSync(join(machine.run, 'qemu.pid'), `${process.pid}\n`)
    const commands: string[] = []
    let queried = 0
    const qmp = serve((machine.qmp as { path: string }).path, (socket, request) => {
      if (request['execute'] === 'qmp_capabilities') return reply(socket, {})
      const command = String(request['execute'])
      commands.push(command)
      const answer = command === 'query-status' ? states[queried++] : wakes[0] ?? { error: NOT_SUSPENDED }
      socket.write(`${JSON.stringify(answer)}\n`)
    }, '{"QMP":{"version":{}}}\n')
    try {
      if (typeof outcome === 'string') await expect(machine.wake()).rejects.toThrow(outcome)
      else expect(await machine.wake()).toBe(outcome)
      expect(commands).toEqual([
        'query-status', ...(wakes.length ? ['system_wakeup'] : []), ...(states.length > 1 ? ['query-status'] : []),
      ])
    } finally {
      qmp.close()
    }
  })

  test('QEMU can remove its pid file as it exits, but other file errors are reported', () => {
    const machine = new Machine({ dir: tmp() })
    const file = join(machine.run, 'qemu.pid')
    mkdirSync(machine.run, { recursive: true })
    writeFileSync(file, `${process.pid}\n`)
    expect(machine.pid()).toBe(process.pid)

    const read = fs.readFileSync
    const fault = spyOn(fs, 'readFileSync').mockImplementation(((path: fs.PathOrFileDescriptor, options: BufferEncoding) => {
      if (path === file) rmSync(file)
      return read(path, options)
    }) as typeof fs.readFileSync)
    try {
      expect(machine.pid()).toBeNull()
      expect(fault).toHaveBeenCalledWith(file, 'utf8')
      fault.mockImplementation(() => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }) })
      expect(() => machine.pid()).toThrow('permission denied')
    } finally {
      fault.mockRestore()
    }
  })

  test('vm screenshot under --gl says why it cannot and what to use instead', async () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' })
    mkdirSync(join(machine.dir, 'run'), { recursive: true })
    writeFileSync(join(machine.dir, 'run', 'qemu.pid'), `${process.pid}\n`)
    writeFileSync(join(machine.dir, 'run', 'gl'), 'on\n')
    expect(machine.gl()).toBe(true)
    await expect(machine.screenshot(join(tmp(), 'shot.png'))).rejects.toThrow('acde screen --session vm -o FILE.png')
  })

  test('QEMU starts with its window shown (windowsHide off) unless it has none: --headless, --vnc, --viewer', () => {
    expect([undefined, 'window', 'sdl', 'gtk'].map((d) => windowed(d as never))).toEqual([true, true, true, true])
    expect(['none', 'vnc', 'viewer'].map((d) => windowed(d as never))).toEqual([false, false, false])
  })

  test('on WSLg a GTK window goes through X11, with or without GL (on Wayland the GL one never shows)', () => {
    const wsl = { WSL_DISTRO_NAME: 'Arch', DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' }
    expect(qemuEnv(wsl, 'gtk,gl=on')).toEqual({ GDK_BACKEND: 'x11' })
    expect(qemuEnv(wsl, 'gtk')).toEqual({ GDK_BACKEND: 'x11' })
    expect(qemuEnv({ ...wsl, GDK_BACKEND: 'wayland' }, 'gtk,gl=on')).toEqual({})
    expect(qemuEnv({ DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' }, 'gtk,gl=on')).toEqual({})
  })

  test('start says what it waits for, what to look at after a timeout, and that qemu keeps running when interrupted', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, { platform: 'linux', arch: 'x64' })
    expect(Machine.waitingLine(45, 300, 'connection refused', '/vm/logs/serial.log'))
      .toBe('still waiting for the guest agent: 45 s of 300 s (last try: connection refused); serial log /vm/logs/serial.log')
    const late = machine.notReadyLine(300)
    const parts = ['did not answer in 300 s', machine.serial, join(machine.logs, 'qemu.log'), 'acde vm status', 'acde vm wait']
    for (const part of parts) expect(late).toContain(part)
    expect(interruptedLine(42)).toBe('stopped waiting; qemu (pid 42) keeps running: acde vm wait to wait on, acde vm status, acde vm stop')
  })

  test('old sockets that cannot be removed (EACCES on Windows) are reported, a missing one is not', () => {
    const refused = Object.assign(new Error('EACCES: permission denied, lstat'), { code: 'EACCES' })
    const missing = Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    const tried: string[] = []
    const unlink = (fail: Error | null) => (path: string) => {
      tried.push(path)
      if (fail) throw fail
    }
    expect(clearSockets('/s', ['qga.sock', 'qmp.sock'], unlink(null))).toBe(true)
    expect(tried).toEqual([join('/s', 'qga.sock'), join('/s', 'qmp.sock')])
    expect(clearSockets('/s', ['qga.sock'], unlink(missing))).toBe(true)
    expect(clearSockets('/s', ['qga.sock'], unlink(refused))).toBe(false)
  })

  test('--sdl gives QEMU its SDL window (with GL when --gl), alone and on Linux only; --gtk the GTK one', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, { platform: 'linux', arch: 'x64' })
    expect(machine.args({ display: 'sdl' }, 'kvm').join(' ')).toContain('-device virtio-vga,id=gpu0 -display sdl')
    expect(machine.args({ display: 'sdl', gl: true }, 'kvm').join(' ')).toContain('-device virtio-vga-gl,id=gpu0 -display sdl,gl=on')
    expect(machine.args({}, 'kvm').join(' ')).toContain('-display gtk')
    expect(() => machine.refuse({ display: 'sdl', gl: true })).not.toThrow()
    const mac = new Machine({ dir: tmp(), arch: 'aarch64' }, {}, { platform: 'darwin', arch: 'arm64' })
    expect(() => mac.refuse({ display: 'sdl' })).toThrow('--sdl (QEMU\'s SDL window) is Linux only')
    expect(() => mac.refuse({ display: 'gtk' })).toThrow('--gtk is for Linux')
    expect(machine.args({ display: 'gtk', gl: true }, 'kvm').join(' ')).toContain('-display gtk,gl=on')
    expect(displayOf(new Map([['gtk', '']]))).toBe('gtk')
    expect(displayOf(new Map([['sdl', '']]))).toBe('sdl')
    expect(displayOf(new Map())).toBe('window')
    expect(() => displayOf(new Map([['sdl', ''], ['viewer', '']]))).toThrow('one of --headless, --vnc, --viewer, --sdl, --gtk, not --viewer and --sdl')
  })

  test('on Linux the default window is SDL when QEMU has it, else GTK with a note; other hosts keep their window', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, { platform: 'linux', arch: 'x64' })
    const said: string[] = []
    const say = (line: string) => void said.push(line)
    expect(machine.window('window', ['none', 'gtk', 'sdl', 'dbus'], say)).toBe('sdl')
    expect(machine.window('gtk', ['gtk', 'sdl'], say)).toBe('gtk')
    expect(said).toEqual([])
    expect(machine.window('window', ['none', 'gtk', 'dbus'], say)).toBe('gtk')
    expect(said[0]).toContain('this QEMU has no SDL display')
    expect(() => machine.window('sdl', ['gtk'], say)).toThrow('--sdl: this QEMU has no SDL display')
    const mac = new Machine({ dir: tmp(), arch: 'aarch64' }, {}, { platform: 'darwin', arch: 'arm64' })
    expect(mac.window('window', [], say)).toBe('window')
  })

  test('the displays a QEMU has come from -display help', () => {
    const fake = join(tmp(), 'qemu-system-x86_64')
    writeFileSync(fake, '#!/bin/sh\nprintf "Available display backend types:\\nnone\\ngtk\\nsdl\\negl-headless\\n"\n', { mode: 0o755 })
    expect(qemuListed(fake, '-display')).toEqual(['none', 'gtk', 'sdl', 'egl-headless'])
  })

  test('--viewer gives QEMU a peer-to-peer D-Bus display; acdevtool comes from ACDEVTOOL', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' })
    expect(machine.args({ display: 'viewer' }, 'kvm').join(' ')).toContain('-display dbus,p2p=yes')
    expect(crateBinary(Machine.ROOT, TOOL, { ACDEVTOOL: CLI })).toBe(CLI)
    expect(() => crateBinary(Machine.ROOT, TOOL, { ACDEVTOOL: '/no/such/tool' })).toThrow('ACDEVTOOL=/no/such/tool: no such file')
  })

  test('acde vm view starts acdevtool view detached with --pid-file run/viewer.pid, waits for it, and status tells open from closed', async () => {
    const dir = tmp()
    const tool = join(tmp(), 'acdevtool')
    writeFileSync(tool, '#!/bin/sh\nwhile [ "$1" != --pid-file ]; do shift; done\necho $$ > "$2"\nexec sleep 30\n', { mode: 0o755 })
    const quits = join(tmp(), 'acdevtool-quits')
    writeFileSync(quits, '#!/bin/sh\necho "acdevtool view: no D-Bus display" >&2\nexit 1\n', { mode: 0o755 })
    const machine = new Machine({ dir }, { ACDEVTOOL: tool }, LINUX_X64)
    mkdirSync(machine.run, { recursive: true })
    mkdirSync(machine.logs, { recursive: true })
    writeFileSync(join(machine.run, 'qemu.pid'), `${process.pid}\n`)
    writeFileSync(join(machine.run, 'display'), 'window\n')
    await expect(machine.view()).rejects.toThrow('started without --viewer')
    expect(machine.viewer.line()).toBeNull()
    writeFileSync(join(machine.run, 'display'), 'viewer\n')
    expect(machine.viewer.line()).toBe('viewer: closed')
    const pid = await machine.view()
    try {
      expect(readFileSync(join(machine.run, 'viewer.pid'), 'utf8').trim()).toBe(String(pid))
      expect(machine.viewer.line()).toBe(`viewer: open (pid ${pid}; log ${join(machine.logs, 'viewer.log')})`)
      await expect(machine.view()).rejects.toThrow(`acdevtool view already shows this guest (pid ${pid})`)
    } finally {
      process.kill(pid, 'SIGKILL')
    }
    for (let i = 0; i < 100 && machine.viewer.pid() !== null; i++) await new Promise((resolve) => setTimeout(resolve, 20))
    expect(machine.viewer.line()).toBe('viewer: closed')
    const failing = new Machine({ dir }, { ACDEVTOOL: quits }, LINUX_X64)
    await expect(failing.view()).rejects.toThrow('acdevtool view did not open: acdevtool view: no D-Bus display')
  })

  test('--outputs N gives the display device N heads; one is the default', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, LINUX_X64)
    const one = machine.args({}, 'kvm').join(' ')
    expect(one).toContain('-device virtio-vga,id=gpu0 ')
    expect(one).not.toContain('max_outputs')
    expect(machine.args({ outputs: 2 }, 'kvm').join(' ')).toContain('-device virtio-vga,id=gpu0,max_outputs=2 ')
    expect(machine.args({ outputs: 3, gl: true }, 'kvm').join(' ')).toContain('-device virtio-vga-gl,id=gpu0,max_outputs=3 ')
    expect(machine.args({ display: 'none' }, 'kvm').join(' ')).toContain('-display none')
    expect(machine.args({ display: 'none', outputs: 2 }, 'kvm').join(' ')).toContain('-display dbus,p2p=yes')
  })

  test('two PCIe root ports, rp1 and rp2, take hot-plugged devices', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' })
    const args = machine.args({}, 'kvm').join(' ')
    expect(args).toContain('-device pcie-root-port,id=rp1,bus=pcie.0,chassis=11,slot=11')
    expect(args).toContain('-device pcie-root-port,id=rp2,bus=pcie.0,chassis=12,slot=12')
  })

  test('an install\'s libexec comes right after ACDEVTOOL for acdevtool', () => {
    const base = tmp()
    const root = join(base, 'repo', 'npm')
    const libexec = join(base, 'install', 'libexec')
    mkdirSync(libexec, { recursive: true })
    writeFileSync(join(libexec, 'acdevtool'), '')
    const beside = (name: string) => join(libexec, name)
    expect(crateBinary(root, TOOL, {}, beside)).toBe(join(libexec, 'acdevtool'))
    expect(crateBinary(root, TOOL, { ACDEVTOOL: CLI }, beside)).toBe(CLI)
    rmSync(join(libexec, 'acdevtool'))
    expect(() => crateBinary(root, TOOL, {}, beside)).toThrow('vm: no acdevtool')
  })

  test('a guest acdevd of another version than the host acdev-vm is refused, with the way to put the current one in', () => {
    expect(sameVersion('1.3.0', '1.3.0')).toBe('1.3.0')
    expect(() => sameVersion('1.2.9', '1.3.0')).toThrow("the guest's acdevd is acdev-vm 1.2.9, and this acde's acdev-vm is 1.3.0")
    expect(() => sameVersion('1.2.9', '1.3.0')).toThrow('acde vm provision puts the current one in')
  })

  test('the bootstrap acdevd goes in through the guest agent, into /usr/local/bin even where the image has none', async () => {
    const dir = tmp()
    const machine = new Machine({ dir })
    mkdirSync(machine.run, { recursive: true })
    writeFileSync(machine.linkFile, `${JSON.stringify({ kind: 'tcp', port: 9 })}\n`)
    const binary = join(dir, 'acdev-vm')
    writeFileSync(binary, 'guest build')
    const asked: string[] = []
    const qga = machine.qga
    if (qga.kind !== 'unix') throw new Error('a Unix socket on this host')
    const server = serve(qga.path, (socket, message) => {
      const args = (message['arguments'] ?? {}) as Record<string, unknown>
      switch (message['execute']) {
        case 'guest-sync': return reply(socket, args['id'])
        case 'guest-exec':
          asked.push((args['arg'] as string[])[1]!)
          return reply(socket, { pid: 7 })
        case 'guest-exec-status': return reply(socket, { exited: true, exitcode: 0 })
        case 'guest-file-open':
          asked.push(`open ${String(args['path'])}`)
          return reply(socket, 9)
        default: return reply(socket, {})
      }
    })
    try {
      const guest = { path: binary, said: 'acdev-vm 1.3.0', version: '1.3.0' } as GuestChecked
      await expect(machine.installDevd(guest, () => undefined, 0)).rejects.toThrow('acdevd does not answer')
    } finally {
      server.close()
    }
    expect(asked[0]).toBe(HOST_LOOPBACK)
    expect(asked.slice(2, 6)).toEqual(['mkdir -p /usr/local/bin', 'open /usr/local/bin/acdev-vm.new', `open ${STAGED_UNIT}`, placeDevd(true)])
  })

  test('the bootstrap unit goes to /etc where it is writable, else (an image-managed /etc, as on NixOS) a runtime drop-in takes ExecStart', () => {
    const fresh = placeDevd(true)
    expect(fresh).toContain('mv /usr/local/bin/acdev-vm.new /usr/local/bin/acdev-vm')
    expect(fresh).toContain('if [ -w /etc/systemd/system ]; then')
    expect(fresh).toContain('mv /run/acdevd.service.acde /etc/systemd/system/acdevd.service')
    expect(fresh).toContain(`printf '[Service]\nExecStart=\nExecStart=/usr/local/bin/acdev-vm devd\n' > ${DROP_IN}.new`)
    expect(fresh.split('\n').at(-1)).toBe('if [ -n "$changed" ]; then systemctl restart acdevd; else systemctl is-active -q acdevd || systemctl restart acdevd; fi')
    expect(fresh.split('\n')[1]).toBe('changed=1')
    const kept = placeDevd(false)
    expect(kept).not.toContain('acdev-vm.new')
    expect(kept.split('\n')[1]).toBe('changed=')
  })

  test('a start that fails after QEMU is up stops that QEMU', async () => {
    const dir = tmp()
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    const script = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    const started = join(dir, 'started')
    script('qemu-system-x86_64', [
      'if [ "${2:-}" = help ]; then exit 0; fi',
      'printf "%s\\n" "$$" > "$STARTED"',
      'while [ $# -gt 0 ]; do [ "$1" = -pidfile ] && printf "%s\\n" "$$" > "$2"; shift; done',
      'exec sleep 60',
    ].join('\n'))
    script('qemu-img', 'exit 0')
    const image = join(dir, 'image.qcow2')
    writeFileSync(image, '')
    const vm = join(dir, 'vm')
    const machine = new Machine({ dir: vm, arch: 'x86_64' }, env({
      ACDEV_QEMU_DIR: bin, ACDEVTOOL: join(dir, 'no-tool'), OVMF_CODE: image, OVMF_VARS: image, STARTED: started,
    }), LINUX_X64)
    const host = hostVm(dir)
    const messages = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const flags = new Map([['viewer', ''], ['wait', '0'], ['image', image], ['acdev-vm', host]])
      await expect(runVm(['start'], flags, machine)).rejects.toThrow('ACDEVTOOL=')
      expect(readFileSync(join(vm, 'run', 'acdev-vm'), 'utf8')).toBe(`${host}\n`)
      expect(readFileSync(join(vm, 'arch'), 'utf8')).toBe('x86_64\n')
      const pid = Number(readFileSync(started, 'utf8').trim())
      expect(messages).toHaveBeenCalledWith(`acde vm: stopped qemu (pid ${pid}): the start did not finish`)
      await new Promise((done) => setTimeout(done, 200))
      expect(() => process.kill(pid, 0)).toThrow()
      expect(existsSync(join(vm, 'run', 'qemu.pid'))).toBe(false)
    } finally {
      messages.mockRestore()
      const leftover = machine.pid()
      if (leftover !== null) machine.abandon(leftover)
    }
  }, 60_000)

  test('start checks the guest build against the host acdev-vm before it starts QEMU', async () => {
    const dir = tmp()
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    const script = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    script('qemu-system-x86_64', 'touch "$QEMU_RAN"')
    script('qemu-img', 'exit 0')
    const image = join(dir, 'image.qcow2')
    writeFileSync(image, '')
    const machine = new Machine({ dir: join(dir, 'vm'), arch: 'x86_64' }, env({
      ACDEV_QEMU_DIR: bin, OVMF_CODE: image, OVMF_VARS: image, QEMU_RAN: join(dir, 'qemu-ran'),
    }), LINUX_X64)
    const guest = join(dir, 'acdev-vm-old')
    writeFileSync(guest, Buffer.concat([Buffer.alloc(64), Buffer.from(versionLine('acdev-vm', '1.2.0', { target: 'x86_64-unknown-linux-musl' }))]))
    const flags = new Map([['headless', ''], ['image', image], ['acdev-vm', hostVm(dir)], ['guest', guest]])
    await expect(runVm(['start'], flags, machine)).rejects.toThrow('is acdev-vm 1.2.0, and the host\'s acdev-vm')
    expect(existsSync(join(dir, 'qemu-ran'))).toBe(false)
    await expect(runVm(['start'], new Map([['headless', ''], ['image', image], ['acdev-vm', join(dir, 'none')]]), machine))
      .rejects.toThrow('acdev-vm')
    expect(existsSync(join(dir, 'qemu-ran'))).toBe(false)
  })

  test('a forwarded link replaces vsock with a hostfwd to acdevd\'s port', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' })
    const unix = machine.args({}, 'kvm', { kind: 'unix', path: '/r/devd.sock' }).join(' ')
    expect(unix).toContain('user,model=virtio-net-pci,hostfwd=unix:/r/devd.sock-:5252')
    expect(unix).not.toContain('vhost-vsock')
    expect(machine.args({}, 'kvm', { kind: 'tcp', port: 4321 }).join(' ')).toContain(',hostfwd=tcp:127.0.0.1:4321-:5252')
    expect(new Machine({ transport: 'unix' }).linkKind()).toBe('unix')
    expect(['linux', 'darwin', 'win32', 'freebsd'].map((p) => defaultLink(p as NodeJS.Platform))).toEqual(['vsock', 'tcp', 'tcp', 'tcp'])
    expect(() => vmSettings('start', new Map([['transport', 'usb']]))).toThrow('vm: --transport usb: vsock, unix, tcp')
  })

  test('the VM settings are arguments, each for the subcommands that use it', () => {
    const start = new Map([['arch', 'aarch64'], ['cpus', '2'], ['memory', '4096M'], ['transport', 'tcp']])
    expect(vmSettings('start', start)).toEqual({ arch: 'aarch64', cpus: 2, memory: '4096M', transport: 'tcp' })
    expect(vmSettings('fetch', new Map([['arch', 'x86_64'], ['dist', 'https://mirror.example/dopameos/']])))
      .toEqual({ arch: 'x86_64', dist: 'https://mirror.example/dopameos/' })
    expect(vmSettings('status', new Map())).toEqual({})
    expect(vmSettings('provision', new Map([['password', 'pw']]))).toEqual({})
    expect(() => vmSettings('status', new Map([['arch', 'aarch64']]))).toThrow('vm status: --arch is for vm start, fetch (acde vm --help)')
    expect(() => vmSettings('fetch', new Map([['cpus', '2']]))).toThrow('vm fetch: --cpus is for vm start')
    expect(() => vmSettings('start', new Map([['dist', 'https://x']]))).toThrow('vm start: --dist is for vm fetch')
    expect(() => vmSettings('start', new Map([['password', 'pw']]))).toThrow('vm start: --password is for vm provision, login, smoke')
    expect(() => vmSettings('start', new Map([['arch', 'riscv64']]))).toThrow('vm: --arch riscv64: x86_64 or aarch64')
    expect(() => vmSettings('start', new Map([['cpus', '0']]))).toThrow('vm: --cpus 0: a whole number from 1 to 1024')
    expect(() => vmSettings('start', new Map([['memory', '8 GB']]))).toThrow('vm: --memory 8 GB: the guest\'s memory, like 8G or 4096M')
    expect(() => vmSettings('fetch', new Map([['dist', 'mirror/dopameos']]))).toThrow('vm: --dist mirror/dopameos: the http(s) URL')
    const machine = new Machine({ dir: tmp(), cpus: 2, memory: '4096M' }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, LINUX_X64)
    expect(machine.args({}, 'kvm').join(' ')).toContain('-smp 2 -m 4096M')
    const plain = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, LINUX_X64)
    expect(plain.args({}, 'kvm').join(' ')).toContain('-smp 4 -m 8G')
  })

  test('acde vm: an unknown subcommand, and stop or status with no guest', async () => {
    const dir = tmp()
    const run = (args: string[]) => collect([process.execPath, CLI, 'vm', '--vm-dir', dir, ...args], { cwd: dir, env: env({}) })
    const unknown = await run(['bogus'])
    expect(unknown.code).toBe(1)
    expect(unknown.stderr).toContain('unknown subcommand "bogus": fetch, start, stop')
    expect((await run(['stop'])).stderr).toBe('acde vm: not running\n')
    expect((await run(['status'])).stdout).toContain('guest: not running')
    expect((await run(['run', 'true'])).stderr).toContain(`no guest is running from ${dir}`)
    expect((await run(['view'])).stderr).toContain(`no guest is running from ${dir}`)
    expect((await run(['view', '--close'])).stderr).toBe('acde vm: acdevtool view was not open\n')
    expect((await run(['keep'])).stderr).toContain(`no guest is running from ${dir}`)
    expect((await run(['keep', '--close'])).stderr).toBe('acde vm: no keeper was open\n')
    expect((await run(['dev', '--close'])).stderr).toContain('vm dev --close: the debugger is not resident and keeps no pid file')
    expect((await run(['start', '--outputs', '0'])).stderr).toContain('--outputs 0: a whole number from 1 to 16')
    expect((await run(['start', '--outputs', '2.5'])).stderr).toContain('--outputs 2.5: a whole number from 1 to 16')
    expect((await run(['start', '--outputs', '2', '--viewer'])).stderr).toContain('--viewer shows only the first output')
    expect((await run(['screenshot', 'x.png', '--output', '1.5'])).stderr).toContain('--output 1.5: a whole number from 0 to 15')
    expect((await run(['start', '--headless', '--viewer'])).stderr).toContain('one of --headless, --vnc, --viewer, --sdl, --gtk, not --headless and --viewer')
  })

  test('--vm-dir names the guest for acde vm and for the commands that reach it, and only with them', async () => {
    const dir = tmp()
    const cli = (args: string[]) => collect([process.execPath, CLI, ...args], { cwd: dir, env: env({}) })
    expect((await cli(['vm', 'status', '--vm-dir', dir])).stdout).toContain(`dir: ${dir}\n`)
    expect((await cli(['vm', 'status', '--vm-dir='])).stderr).toContain('vm: --vm-dir needs the folder of the acde vm guest')
    expect((await cli(['webs', '--session', 'vm', '--vm-dir', dir])).stderr).toContain(`no session in the guest of acde vm (${dir}) answers`)
    expect((await cli(['push', '--session', 'vm', '--vm-dir', dir])).stderr).toContain(`no guest is running from ${dir}`)
    expect((await cli(['shot', 'a.png', '--vm-dir', dir])).stderr).toContain('shot: --vm-dir is the folder of the acde vm guest; it goes with --session vm')
    expect((await cli(['test', '--vm-dir', dir])).stderr).toContain('test: --vm-dir is the folder of the acde vm guest; it goes with --vm')
    expect((await cli(['dev', '--vm-dir', dir])).stderr).toContain('dev: unknown argument --vm-dir')
  })
})

describe('the peers of a VM', () => {
  test('under WHPX the keeper cannot be closed while the guest runs or restarts; elsewhere and once the VM ended it can', async () => {
    const dir = tmp()
    const machine = new Machine({ dir }, {}, LINUX_X64)
    mkdirSync(machine.run, { recursive: true })
    writeFileSync(join(machine.run, 'qemu.pid'), `${process.pid}\n`)
    writeFileSync(join(machine.run, 'accel'), 'whpx\n')
    expect(machine.state()).toBe('running')
    await expect(runVm(['keep'], new Map([['close', '']]), machine)).rejects.toThrow('this guest runs under WHPX, where the keeper is required')
    expect(machine.keeperLine()).toBe('keeper: missing: under WHPX a guest reboot now ends QEMU instead of starting it again')
    rmSync(join(machine.run, 'qemu.pid'))
    writeFileSync(join(machine.run, 'restarting'), `${process.pid}\n`)
    expect(machine.state()).toBe('restarting')
    await expect(runVm(['keep'], new Map([['close', '']]), machine)).rejects.toThrow('where the keeper is required')
    rmSync(join(machine.run, 'restarting'))
    expect(machine.state()).toBe('ended')
    expect(await runVm(['keep'], new Map([['close', '']]), machine)).toBe(0)
    writeFileSync(join(machine.run, 'qemu.pid'), `${process.pid}\n`)
    writeFileSync(join(machine.run, 'accel'), 'kvm\n')
    expect(await runVm(['keep'], new Map([['close', '']]), machine)).toBe(0)
    expect(machine.keeperLine()).toBe('keeper: not open (QEMU itself handles guest reboots here)')
  })

  test('acde vm dev ends when the VM ends, and after a restart waits for acdevd and runs again', async () => {
    const said: string[] = []
    let asked = 0
    const devd = { version: async () => (++asked < 3 ? Promise.reject(new Error('refused')) : '1.3.0'), kill: async () => undefined }
    const loop = new DevLoop(devd as unknown as Devd, { dir: tmp(), bins: [], run: null }, (line) => said.push(line))
    const states: VmState[] = ['running', 'restarting', 'restarting', 'running', 'running', 'running', 'running', 'ended']
    await loop.watch(new AbortController().signal, () => states.shift() ?? 'ended', 5)
    const plain = said.map((line) => (line.includes('nothing runs') ? 'build failed' : line))
    expect(plain).toEqual([
      'build failed',
      'the guest is restarting (a new QEMU under WHPX): building and running again once acdevd answers',
      'build failed',
      'the VM ended: acde vm dev ends with it',
    ])
    expect(asked).toBe(3)
  })
})

describe('hosts other than Linux (only the parts that run here)', () => {
  const windows = { platform: 'win32', arch: 'x64' } as const
  const mac = { platform: 'darwin', arch: 'x64' } as const

  test('the accelerator: KVM when /dev/kvm opens, WHPX on Windows, HVF on macOS, else TCG; WHPX takes -cpu max and exits on a guest reboot', () => {
    expect(preferredAccel({ platform: 'linux', arch: 'x64' }, true)).toBe('kvm')
    expect(preferredAccel({ platform: 'linux', arch: 'x64' }, false)).toBe('tcg')
    expect(preferredAccel(windows, false)).toBe('whpx')
    expect(preferredAccel(mac, false)).toBe('hvf')
    expect(emulatedWhy({ platform: 'linux', arch: 'x64' }, 'x86_64')).toBe('/dev/kvm does not open')
    expect(accelArgs('whpx')).toEqual(['-accel', 'whpx', '-cpu', 'max', '-action', 'reboot=shutdown'])
    expect(accelArgs('hvf')).toEqual(['-accel', 'hvf', '-cpu', 'host'])
    expect(accelArgs('tcg')).toEqual(['-accel', 'tcg,thread=multi', '-cpu', 'max'])
  })

  test('QEMU on Windows: ACDEV_QEMU_DIR, PATH, the registry, Program Files, MSYS2, in that order', () => {
    const env = { PATH: 'C:\\tools;C:\\bin', ProgramFiles: 'D:\\Programs' }
    expect(qemuDirs({ host: windows, env, registry: () => 'E:\\qemu' }))
      .toEqual(['C:\\tools', 'C:\\bin', 'E:\\qemu', 'D:\\Programs\\qemu', 'C:\\msys64\\ucrt64\\bin', 'C:\\msys64\\mingw64\\bin'])
    const there = new Set(['D:\\Programs\\qemu\\qemu-system-x86_64.exe', 'D:\\Programs\\qemu\\qemu-img.exe'])
    const qemu = findQemu({ host: windows, env, registry: () => null, exists: (path) => there.has(path) }, 'x86_64')
    expect(qemu).toEqual({ system: 'D:\\Programs\\qemu\\qemu-system-x86_64.exe', img: 'D:\\Programs\\qemu\\qemu-img.exe' })
    expect(bundledFirmware(windows, qemu, 'x86_64'))
      .toEqual(['D:\\Programs\\qemu\\share\\edk2-x86_64-code.fd', 'D:\\Programs\\qemu\\share\\edk2-i386-vars.fd'])
    const given = qemuDirs({ host: windows, env: { ...env, ACDEV_QEMU_DIR: 'F:\\q' }, registry: () => null })
    expect(given[0]).toBe('F:\\q')
    expect(() => findQemu({ host: windows, env, registry: () => null, exists: () => false }, 'x86_64')).toThrow('qemu.weilnetz.de')
  })

  test('QEMU on macOS: PATH, then Homebrew on Apple silicon and Intel, then MacPorts; its share/qemu firmware', () => {
    expect(qemuDirs({ host: mac, env: { PATH: '/usr/bin' } })).toEqual(['/usr/bin', '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'])
    expect(bundledFirmware(mac, { system: '/usr/local/bin/qemu-system-x86_64', img: '/usr/local/bin/qemu-img' }, 'x86_64'))
      .toEqual(['/usr/local/share/qemu/edk2-x86_64-code.fd', '/usr/local/share/qemu/edk2-i386-vars.fd'])
  })

  test('on Windows QMP and the guest agent are loopback TLS that only acde\'s certificates open, the keeper\'s QMP an AF_UNIX socket, all kept in run/endpoints.json; --share and the viewer are refused', async () => {
    const dir = tmp()
    const machine = new Machine({ dir }, { TEMP: tmp(), OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, windows)
    expect(() => machine.qmp).toThrow('endpoints.json is missing')
    const endpoints = await machine.newEndpoints()
    const tls = join(machine.run, 'tls')
    expect(endpoints.qmp.kind).toBe('tls')
    expect(endpoints.qga.kind).toBe('tls')
    const ports = [endpoints.qmp, endpoints.qga].map((endpoint) => (endpoint.kind === 'tls' && endpoint.dir === tls ? endpoint.port : 0))
    expect(new Set(ports).size).toBe(2)
    expect(ports.every((port) => port > 0)).toBe(true)
    expect(endpoints.keeper).toEqual({ kind: 'unix', path: join(machine.sockets, 'keeper.sock') })
    for (const file of ['ca-cert.pem', 'server-cert.pem', 'server-key.pem', 'client-cert.pem', 'client-key.pem']) expect(existsSync(join(tls, file))).toBe(true)
    expect(JSON.parse(readFileSync(join(machine.run, 'endpoints.json'), 'utf8'))).toEqual(endpoints)
    expect(machine.qmp).toEqual(endpoints.qmp)
    const args = machine.args({}, 'whpx', { kind: 'tcp', port: 4003 }).join(' ')
    expect(machine.accelerator()).toBe('WHPX (the Windows Hypervisor Platform feature); TCG if it does not start')
    expect(args).toContain('-accel whpx -cpu max -action reboot=shutdown')
    expect(args).toContain(`-object tls-creds-x509,id=acde-tls,endpoint=server,dir=${tls},verify-peer=on`)
    expect(args).toContain(`-chardev socket,host=127.0.0.1,port=${ports[1]},tls-creds=acde-tls,server=on,wait=off,id=qga0`)
    expect(args).toContain(`-qmp tcp:127.0.0.1:${ports[0]},server=on,wait=off,tls-creds=acde-tls -qmp unix:${join(machine.sockets, 'keeper.sock')},server=on,wait=off`)
    expect(args).toContain('hostfwd=tcp:127.0.0.1:4003-:5252')
    expect(machine.linkKind()).toBe('tcp')
    expect(() => new Machine({ dir, transport: 'unix' }, {}, windows).linkKind()).toThrow('not on Windows')
    await expect(machine.start({ share: 'C:\\src' }, () => undefined)).rejects.toThrow('use acde vm push')
    await expect(machine.start({ display: 'viewer' }, () => undefined)).rejects.toThrow('Linux only for now')
  })

  test('acdevtool: ACDEVTOOL, then CARGO_TARGET_DIR, then the crate\'s target', () => {
    const base = tmp()
    const root = join(base, 'repo', 'npm')
    const wanted = TOOL
    const place = (dir: string) => {
      mkdirSync(join(dir, 'release'), { recursive: true })
      writeFileSync(join(dir, 'release', 'acdevtool'), '')
      return join(dir, 'release', 'acdevtool')
    }
    const own = place(join(base, 'repo', 'crates', 'acdevtool', 'target'))
    expect(crateBinary(root, wanted, {})).toBe(own)
    const configured = place(join(base, 'elsewhere'))
    expect(crateBinary(root, wanted, { CARGO_TARGET_DIR: join(base, 'elsewhere') })).toBe(configured)
    expect(crateBinary(root, wanted, { CARGO_TARGET_DIR: join(base, 'elsewhere'), ACDEVTOOL: own })).toBe(own)
  })

  test('on an Intel Mac: HVF with the host CPU, QEMU\'s Cocoa window, a forwarded TCP port', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, mac)
    const args = machine.args({}, 'hvf', { kind: 'tcp', port: 4005 }).join(' ')
    expect(args).toContain('-machine q35 -accel hvf -cpu host')
    expect(args).toContain('-display cocoa')
    expect(args).toContain('-qmp unix:')
    expect(args).not.toContain('vhost-vsock')
    expect(machine.linkKind()).toBe('tcp')
  })

  test('a guest of the other architecture is emulated (TCG) wherever it runs, and says why', () => {
    const silicon = { platform: 'darwin', arch: 'arm64' } as const
    expect(preferredAccel(silicon, false, 'x86_64')).toBe('tcg')
    expect(preferredAccel(silicon, false, 'aarch64')).toBe('hvf')
    expect(preferredAccel({ platform: 'linux', arch: 'x64' }, true, 'aarch64')).toBe('tcg')
    expect(preferredAccel(windows, false, 'aarch64')).toBe('tcg')
    expect(emulatedWhy(silicon, 'x86_64')).toBe('an x86_64 guest on an arm64 host')
    const emulated = new Machine({ dir: tmp(), arch: 'x86_64' }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, silicon)
    expect(() => emulated.refuse({})).not.toThrow()
    expect(emulated.accelerator()).toBe('TCG (an x86_64 guest on an arm64 host)')
    expect(emulated.args({}, 'tcg', { kind: 'tcp', port: 4005 }).join(' ')).toContain('-machine q35 -accel tcg,thread=multi -cpu max')
  })

  test('aarch64 guests: on arm64 hosts or --arch; a folder keeps the arch of its last start; virt, the GIC, virtio-gpu-pci, PL011', () => {
    const arm = { platform: 'darwin', arch: 'arm64' } as const
    const dir = tmp()
    expect(new Machine({ dir }, {}, arm).guest).toBe('aarch64')
    expect(new Machine({ dir }, {}, arm).archLine()).toBe('arch: aarch64 (the host\'s own; start --arch aarch64 or x86_64 for the other)')
    expect(new Machine({ dir }, {}, LINUX_X64).guest).toBe('x86_64')
    expect(new Machine({ dir, arch: 'aarch64' }, {}, LINUX_X64).guest).toBe('aarch64')
    expect(new Machine({ dir, arch: 'aarch64' }, {}, LINUX_X64).archLine()).toBe('arch: aarch64 (--arch)')
    writeFileSync(join(dir, 'arch'), 'x86_64\n')
    expect(new Machine({ dir }, {}, arm).guest).toBe('x86_64')
    expect(new Machine({ dir }, {}, arm).archLine()).toBe('arch: x86_64 (this folder\'s guest, from its last start; start --arch changes it)')
    expect(new Machine({ dir, arch: 'aarch64' }, {}, arm).guest).toBe('aarch64')
    expect(guestOf('x86_64')).toBe('x86_64')
    expect(() => guestOf('riscv64')).toThrow('x86_64 or aarch64')
    expect(guestDevices('aarch64', 'kvm').machine).toBe('virt,gic-version=host')
    expect(guestDevices('aarch64', 'hvf')).toEqual({
      machine: 'virt,gic-version=max', gpu: 'virtio-gpu-pci', gpuGl: 'virtio-gpu-gl-pci', gpuStd: 'bochs-display', console: 'ttyAMA0',
    })
    expect(accelArgs('whpx', 'aarch64')).toEqual(['-accel', 'whpx', '-cpu', 'host', '-action', 'reboot=shutdown'])
    const silicon = { platform: 'darwin', arch: 'arm64' } as const
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/a.fd', OVMF_VARS: '/b.fd' }, silicon)
    const args = machine.args({ outputs: 2 }, 'hvf', { kind: 'tcp', port: 4006 }).join(' ')
    expect(args).toContain('-machine virt,gic-version=max -accel hvf -cpu host')
    expect(args).toContain('-device virtio-gpu-pci,id=gpu0,max_outputs=2 ')
    expect(args).toContain('-fw_cfg name=opt/acdev/key')
    expect(args).not.toContain('virtio-vga')
    expect(bundledFirmware(silicon, { system: '/opt/homebrew/bin/qemu-system-aarch64', img: '/opt/homebrew/bin/qemu-img' }, 'aarch64'))
      .toEqual(['/opt/homebrew/share/qemu/edk2-aarch64-code.fd', '/opt/homebrew/share/qemu/edk2-arm-vars.fd'])
    expect(Machine.latestName('aarch64')).toBe('latest-qcow2-aarch64')
    expect(Machine.latestName('x86_64')).toBe('latest-qcow2')
    expect(Machine.DIST).toBe('https://dl.0x00.community/agentcomputer/dopameos')
  })

  test('the guest CPU must have the x86-64-v3 features', () => {
    const flags = 'flags\t\t: fpu sse4_2 avx avx2 bmi1 bmi2 f16c fma abm movbe xsave\n'
    expect(missingFeatures(flags)).toEqual([])
    expect(missingFeatures('flags\t: fpu sse4_2 avx xsave\n')).toEqual(['avx2', 'bmi1', 'bmi2', 'f16c', 'fma', 'abm', 'movbe'])
  })
})

describe('emulated hardware', () => {
  test('--vga std is the standard VGA at a fixed size; virtio keeps its heads and takes a size only when given', () => {
    const x86 = guestDevices('x86_64', 'kvm')
    const choice = { vga: 'virtio' as const, gl: false, venus: null, outputs: 1, resolution: null }
    expect(gpuArgs(x86, 'gpu0', choice)).toEqual(['-device', 'virtio-vga,id=gpu0'])
    expect(gpuArgs(x86, 'gpu0', { ...choice, outputs: 2, resolution: [1920, 1080] }))
      .toEqual(['-device', 'virtio-vga,id=gpu0,max_outputs=2,xres=1920,yres=1080'])
    expect(gpuArgs(x86, 'gpu0', { ...choice, vga: 'std' })).toEqual(['-device', 'VGA,id=gpu0,xres=1280,yres=800'])
    expect(gpuArgs(guestDevices('aarch64', 'kvm'), 'gpu0', { ...choice, vga: 'std', resolution: [1024, 768] }))
      .toEqual(['-device', 'bochs-display,id=gpu0,xres=1024,yres=768'])
    expect([vgaOf(undefined), vgaOf('std'), resolutionOf('1600x900'), resolutionOf(undefined)]).toEqual(['virtio', 'std', [1600, 900], null])
    expect(() => vgaOf('cirrus')).toThrow('--vga cirrus: one of virtio, std')
    expect(() => resolutionOf('big')).toThrow('--resolution big')
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, { platform: 'linux', arch: 'x64' })
    expect(machine.args({ display: 'none', vga: 'std' }, 'kvm').join(' ')).toContain('-device VGA,id=gpu0,xres=1280,yres=800 -display none')
    expect(() => machine.refuse({ vga: 'std', gl: true })).not.toThrow()
    expect(() => machine.refuse({ vga: 'std', outputs: 2 })).toThrow('--vga std has one display')
  })

  test('a sound card with a silent or wav backend, an xHCI controller and S3 on x86_64', () => {
    expect(hardwareArgs('x86_64', 'none', '/l')).toEqual([
      '-audiodev', 'none,id=snd0', '-device', 'ich9-intel-hda,id=sound0', '-device', 'hda-duplex,bus=sound0.0,audiodev=snd0',
      '-device', 'qemu-xhci,id=xhci', '-global', 'ICH9-LPC.disable_s3=0',
    ])
    expect(hardwareArgs('aarch64', 'wav', '/l')).toEqual([
      '-audiodev', 'wav,id=snd0,path=/l/audio.wav', '-device', 'ich9-intel-hda,id=sound0', '-device', 'hda-duplex,bus=sound0.0,audiodev=snd0',
      '-device', 'qemu-xhci,id=xhci',
    ])
    expect(audioOf(undefined)).toBe('host')
    expect(() => audioOf('pa')).toThrow('--audio pa: one of host, none, wav')
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, LINUX_X64)
    const args = machine.args({ display: 'none', audioDriver: 'wav' }, 'kvm').join(' ')
    expect(args).toContain(`-audiodev wav,id=snd0,path=${join(machine.logs, 'audio.wav')}`)
    expect(args).toContain('-device qemu-xhci,id=xhci -global ICH9-LPC.disable_s3=0')
  })

  test('--audio host takes the host platform\'s sound driver, pipewire before pa on Linux', () => {
    const none = () => ['none', 'wav']
    expect(audioDriver('host', 'win32', none)).toEqual({ driver: 'dsound' })
    expect(audioDriver('host', 'darwin', none)).toEqual({ driver: 'coreaudio' })
    expect(audioDriver('host', 'linux', () => ['none', 'alsa', 'pa', 'pipewire'])).toEqual({ driver: 'pipewire' })
    expect(audioDriver('host', 'linux', () => ['none', 'pa'])).toEqual({ driver: 'pa' })
    const silent = audioDriver('host', 'linux', none)
    expect(silent.driver).toBe('none')
    expect(silent.note).toContain('neither the pipewire nor the pa audio driver')
    expect(audioDriver('wav', 'win32', none)).toEqual({ driver: 'wav' })
    expect(hardwareArgs('x86_64', 'pipewire', '/l').slice(0, 2)).toEqual(['-audiodev', 'pipewire,id=snd0'])
  })

  test('usb add plugs an image in over QMP and remove pulls it, waiting until the guest lets go', async () => {
    const run = tmp()
    const image = join(tmp(), 'stick.img')
    writeFileSync(image, 'x')
    const sent: [string, unknown][] = []
    let busy = 1
    const qmp = async (command: string, args?: unknown) => {
      sent.push([command, args])
      if (command === 'blockdev-del' && busy-- > 0) throw new Error('Node usb0-disk is in use')
      return {}
    }
    const usb = new Usb(run, qmp)
    expect(await usb.add(image, Usb.SIZE, null)).toEqual({ id: 'usb0', image })
    expect(sent.slice(0, 2)).toEqual([
      ['blockdev-add', { 'node-name': 'usb0-disk', driver: 'raw', file: { driver: 'file', filename: image } }],
      ['device_add', { driver: 'usb-storage', bus: 'xhci.0', drive: 'usb0-disk', id: 'usb0', removable: true }],
    ])
    await expect(usb.add(image, Usb.SIZE, null)).rejects.toThrow('is already plugged in')
    expect(await usb.remove(undefined, async () => undefined)).toEqual({ id: 'usb0', image })
    expect(sent.slice(2).map(([command]) => command)).toEqual(['device_del', 'blockdev-del', 'blockdev-del'])
    expect(usb.list()).toEqual([])
    await expect(usb.remove('usb3')).rejects.toThrow('no USB stick usb3 (plugged: none)')
  })

  test('a new image needs mkfs.vfat or mkfs.exfat, and sizes read like 256M', async () => {
    const usb = new Usb(tmp(), async () => ({}))
    await expect(usb.add(join(tmp(), 'new.img'), Usb.SIZE, null)).rejects.toThrow('install dosfstools (mkfs.vfat) or exfatprogs (mkfs.exfat)')
    expect([Usb.size(undefined), Usb.size('2G'), Usb.size('512m')]).toEqual([256 * 1024 ** 2, 2 * 1024 ** 3, 512 * 1024 ** 2])
    expect(() => Usb.size('lots')).toThrow('--size lots')
    const bin = tmp()
    writeFileSync(join(bin, 'mkfs.exfat'), '#!/bin/sh\n', { mode: 0o755 })
    expect(Usb.formatter([bin])?.tool).toBe(join(bin, 'mkfs.exfat'))
    expect(Usb.searched(`${bin}:/opt/bin`)).toEqual([bin, '/opt/bin', '/usr/sbin', '/sbin'])
  })

  test('more than one display with a window takes GTK; --sdl refuses it', () => {
    const machine = new Machine({ dir: tmp() }, { OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, { platform: 'linux', arch: 'x64' })
    const said: string[] = []
    expect(machine.window('window', ['gtk', 'sdl'], (line) => void said.push(line), 2)).toBe('gtk')
    expect(said[0]).toContain('--outputs 2: the window is GTK')
    expect(() => machine.window('sdl', ['gtk', 'sdl'], () => undefined, 2)).toThrow('--sdl with --outputs 2')
    expect(machine.window('none', ['sdl'], () => undefined, 2)).toBe('none')
    expect(machine.args({ display: 'gtk', outputs: 2 }, 'kvm').join(' ')).toContain('virtio-vga,id=gpu0,max_outputs=2 -display gtk')
  })
})

test('only a QEMU window on Windows is fitted once the guest is up', () => {
  expect(fitsWindow('win32', 'window')).toBe(true)
  expect(fitsWindow('win32', 'none')).toBe(false)
  expect(fitsWindow('linux', 'window')).toBe(false)
  expect(FIT_SIZE).toEqual([1280, 800])
})
