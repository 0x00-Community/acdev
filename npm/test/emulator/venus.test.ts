import { describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  graphicsOf, HOSTMEM, lesserGraphics, libraryIn, qemuVersion, renderServer, venusChoice, versionOf, type VenusFacts,
} from '../../src/vm/gl.ts'
import { accelArgs } from '../../src/vm/host.ts'
import { Machine } from '../../src/vm/machine.ts'
import { tmp } from '../helpers.ts'

const SERVER = '/usr/libexec/virgl_render_server'

const READY: VenusFacts = {
  qemu: '10.1.2', kernel: '6.18.54.1-microsoft-standard-WSL2', renderServer: () => ({ path: SERVER, installed: true }),
}

describe('acdev vm start: venus (Vulkan) beside virgl on Linux hosts', () => {
  test('is on when QEMU, the host kernel and virglrenderer all have it, and says so', () => {
    const choice = venusChoice(READY)
    expect(choice.venus).toEqual({ hostmem: HOSTMEM, honorGuestPat: false })
    expect(choice.note).toBe(`3D: venus (Vulkan) and virgl (OpenGL): QEMU 10.1.2, host kernel 6.18.54.1-microsoft-standard-WSL2, render server ${SERVER}`)
    expect(venusChoice({ ...READY, qemu: '11.0.0' }).venus?.honorGuestPat).toBe(true)
  })

  test('falls back to virgl with the reason when one of them is too old or missing', () => {
    const virgl = (facts: Partial<VenusFacts>, said: string) => {
      const choice = venusChoice({ ...READY, ...facts })
      expect(choice.venus).toBeNull()
      expect(choice.note).toStartWith('3D: virgl (OpenGL), no venus (Vulkan) in the guest: ')
      expect(choice.note).toContain(said)
    }
    virgl({ qemu: '8.2.2' }, 'QEMU 8.2.2 is older than 9.2')
    virgl({ qemu: '9.1.3' }, 'QEMU 9.1.3 is older than 9.2')
    virgl({ qemu: null }, 'gives no version')
    virgl({ kernel: '6.8.0-49-generic' }, 'host kernel 6.8.0-49-generic is older than 6.13')
    virgl({ renderServer: () => ({ path: SERVER, installed: false }) }, `${SERVER}, which is not installed`)
    virgl({ renderServer: () => ({ path: null, why: 'built without venus' }) }, 'built without venus')
    const untouched = () => { throw new Error('virglrenderer is not looked at when QEMU already rules venus out') }
    expect(venusChoice({ ...READY, qemu: '9.1.0', renderServer: untouched }).venus).toBeNull()
  })

  test('versions, the library QEMU loads and the render server compiled into it', () => {
    expect(versionOf('9.2')).toEqual([9, 2, 0])
    expect(versionOf('6.18.54.1-microsoft')).toEqual([6, 18, 54])
    const fake = join(tmp(), 'qemu')
    writeFileSync(fake, '#!/bin/sh\necho "QEMU emulator version 8.2.2 (Debian 1:8.2.2+ds-0ubuntu1.18)"\n', { mode: 0o755 })
    expect(qemuVersion(fake)).toBe('8.2.2')
    expect(libraryIn('\tlibvirglrenderer.so.1 => /lib/x86_64-linux-gnu/libvirglrenderer.so.1 (0x0000748abb267000)\n'))
      .toBe('/lib/x86_64-linux-gnu/libvirglrenderer.so.1')
    expect(libraryIn('\tlibvirglrenderer.so.1 (libc6,x86-64) => /usr/lib/libvirglrenderer.so.1\n')).toBe('/usr/lib/libvirglrenderer.so.1')
    expect(libraryIn('\tlibepoxy.so.0 => /usr/lib/libepoxy.so.0\n')).toBeNull()
    const lib = join(tmp(), 'libvirglrenderer.so.1')
    writeFileSync(lib, Buffer.concat([Buffer.from('\x7fELF\0RENDER_SERVER_EXEC_PATH\0'), Buffer.from(`${SERVER}\0VK_MESA_venus_protocol\0`)]))
    expect(renderServer(lib, {}, (path) => path === SERVER)).toEqual({ path: SERVER, installed: true })
    expect(renderServer(lib, {}, () => false)).toEqual({ path: SERVER, installed: false })
    expect(renderServer(lib, { RENDER_SERVER_EXEC_PATH: '/opt/vr/server' }, () => true)).toEqual({ path: '/opt/vr/server', installed: true })
    const plain = join(tmp(), 'libvirglrenderer.so.1')
    writeFileSync(plain, '\x7fELF\0virgl\0')
    expect(renderServer(plain, {}, () => true)).toEqual({ path: null, why: `${plain} is built without venus (no render server)` })
    expect(renderServer(null, {}).path).toBeNull()
  })

  test('the QEMU arguments: blob, hostmem and venus on the GL GPU; KVM honours the guest PAT on QEMU 11', () => {
    const machine = new Machine({ ACDEV_VM_DIR: tmp(), OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, { platform: 'linux', arch: 'x64' })
    const venus = { hostmem: '4G', honorGuestPat: false }
    expect(machine.args({ display: 'sdl', gl: true, venus }, 'kvm').join(' '))
      .toContain(`-device virtio-vga-gl,id=gpu0,blob=true,hostmem=4G,venus=true -display sdl,gl=on`)
    expect(machine.args({ display: 'sdl', gl: true, venus: null }, 'kvm').join(' ')).toContain('-device virtio-vga-gl,id=gpu0 -display sdl,gl=on')
    expect(machine.args({ display: 'sdl', gl: true, venus }, 'kvm').join(' ')).toContain('-accel kvm -cpu host')
    expect(accelArgs('kvm', 'x86_64', { ...venus, honorGuestPat: true })).toEqual(['-accel', 'kvm,honor-guest-pat=auto', '-cpu', 'host'])
    expect(accelArgs('kvm', 'aarch64', { ...venus, honorGuestPat: true })).toEqual(['-accel', 'kvm', '-cpu', 'host'])
    expect(accelArgs('tcg', 'x86_64', { ...venus, honorGuestPat: true })).toEqual(['-accel', 'tcg,thread=multi', '-cpu', 'max'])
  })

  test('when QEMU does not start venus it starts again with virgl only, then without 3D', () => {
    const venus = { hostmem: '4G', honorGuestPat: false }
    const old = lesserGraphics({ gl: true, venus }, 'qemu-system-x86_64: -device virtio-vga-gl,venus=true: old virglrenderer, venus unsupported')
    expect(old?.graphics).toEqual({ gl: true, venus: null })
    expect(old?.status).toContain('QEMU did not start venus (qemu-system-x86_64: -device virtio-vga-gl,venus=true: old virglrenderer')
    const egl = lesserGraphics({ gl: true, venus: null }, 'qemu-system-x86_64: egl: no drm render node available')
    expect(egl?.graphics).toEqual({ gl: false, venus: null })
    expect(egl?.status).toStartWith('3D: off: QEMU did not start 3D (qemu-system-x86_64: egl: no drm render node available)')
    expect(lesserGraphics({ gl: true, venus }, '')).toBeNull()
    expect(lesserGraphics({ gl: false, venus: null }, 'egl failed')).toBeNull()
    expect([graphicsOf({}), graphicsOf({ gl: true }), graphicsOf({ gl: true, venus })]).toEqual(['off', 'virgl', 'venus'])
  })

  test('vm status reads back what started: the 3D way and why, and treats it as GL for screenshots', () => {
    const machine = new Machine({ ACDEV_VM_DIR: tmp() }, { platform: 'linux', arch: 'x64' })
    expect(machine.gl()).toBe(false)
    expect(machine.graphics()).toContain('3D: unknown')
    const run = join(machine.dir, 'run')
    mkdirSync(run, { recursive: true })
    writeFileSync(join(run, 'gl'), 'venus\n3D: venus (Vulkan) and virgl (OpenGL): QEMU 10.1.2\n')
    expect(machine.gl()).toBe(true)
    expect(machine.graphics()).toBe('3D: venus (Vulkan) and virgl (OpenGL): QEMU 10.1.2')
    writeFileSync(join(run, 'gl'), 'off\n3D: off\n')
    expect(machine.gl()).toBe(false)
  })
})
