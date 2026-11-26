import { describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  chooseGraphics, graphicsAskedOf, graphicsOf, HOSTMEM, lesserGraphics, libraryIn, qemuVersion, renderServer, venusChoice, versionOf,
  type GlFacts, type GraphicsAsked, type VenusFacts,
} from '../../src/vm/gl.ts'
import { accelArgs } from '../../src/vm/host.ts'
import { Machine } from '../../src/vm/machine.ts'
import { tmp } from '../helpers.ts'

const SERVER = '/usr/libexec/virgl_render_server'

const READY: VenusFacts = {
  qemu: '10.1.2', kernel: '6.18.54.1-microsoft-standard-WSL2', renderServer: () => ({ path: SERVER, installed: true }),
}

const WINDOW: Omit<GlFacts, 'asked'> = {
  platform: 'linux', vga: 'virtio', display: 'sdl', outputs: 1, device: 'virtio-vga-gl', devices: () => ['virtio-vga-gl'],
  displays: () => ['gtk', 'sdl'], renderNode: () => true,
}

const OLD: VenusFacts = { ...READY, qemu: '8.2.2' }

function choose(asked: GraphicsAsked, facts: Partial<Omit<GlFacts, 'asked'>> = {}, venus: VenusFacts = READY) {
  const said: string[] = []
  const chosen = chooseGraphics(asked, { ...WINDOW, ...facts }, () => venus, (line) => said.push(line))
  return { ...chosen, said }
}

describe('acdev vm start --3d auto|venus|virgl|off', () => {
  test('auto is venus where the host has it, else virgl with the reason', () => {
    const auto = choose('auto')
    expect([auto.gl, auto.venus]).toEqual([true, { hostmem: HOSTMEM, honorGuestPat: false }])
    expect(auto.status).toBe(`3D: venus (Vulkan) and virgl (OpenGL): QEMU 10.1.2, host kernel 6.18.54.1-microsoft-standard-WSL2, render server ${SERVER}`)
    expect(auto.said).toEqual([auto.status])
    const old = choose('auto', {}, OLD)
    expect([old.gl, old.venus]).toEqual([true, null])
    expect(old.status).toBe('3D: virgl (OpenGL), no venus (Vulkan) in the guest: QEMU 8.2.2 is older than 9.2, the first with venus')
    expect(choose('auto', { display: 'none' })).toEqual({ gl: false, venus: null, status: '3D: off', said: [] })
    expect(choose('auto', { display: 'vnc' }).said).toEqual(['3D: off: --vnc has no GL display'])
  })

  test('venus, virgl and off do what they say, or stop with the reason', () => {
    const venus = choose('venus')
    expect(venus.venus).toEqual({ hostmem: HOSTMEM, honorGuestPat: false })
    expect(venus.status).toStartWith('3D: venus (Vulkan) and virgl (OpenGL): QEMU 10.1.2')
    expect(choose('virgl')).toMatchObject({ gl: true, venus: null, status: '3D: virgl (OpenGL), no venus (Vulkan) in the guest: --3d virgl' })
    expect(choose('virgl', { display: 'none' }).said[0]).toContain('egl-headless')
    expect(choose('off')).toMatchObject({ gl: false, venus: null, status: '3D: off' })
    expect(() => choose('venus', {}, OLD)).toThrow('vm start: --3d venus: QEMU 8.2.2 is older than 9.2, the first with venus')
    expect(() => choose('virgl', { display: 'vnc' })).toThrow('vm start: --3d virgl: --vnc has no GL display')
    expect(() => choose('venus', { platform: 'darwin' })).toThrow('vm start: --3d venus: acdev turns 3D on only on Linux and Windows hosts')
    const windows = { platform: 'win32', display: 'window' }
    expect(choose('auto', windows)).toMatchObject({
      gl: true, venus: null, status: '3D: virgl (OpenGL), no venus (Vulkan) in the guest: QEMU forwards Vulkan (venus) only on Linux hosts',
    })
    expect(() => choose('venus', windows)).toThrow('vm start: --3d venus: QEMU forwards Vulkan (venus) only on Linux hosts')
    expect(() => choose('virgl', { ...windows, outputs: 2 }))
      .toThrow("vm start: --3d virgl: --outputs 2: on Windows, QEMU's GTK GL window connects only the first display")
    expect(() => choose('virgl', { ...windows, display: 'none' })).toThrow('vm start: --3d virgl: on Windows there is no off-screen 3D')
    expect(() => choose('virgl', { vga: 'std' })).toThrow('--vga std (the standard VGA) has no 3D')
    expect(graphicsAskedOf(undefined)).toBe('auto')
    expect(graphicsAskedOf('venus')).toBe('venus')
    expect(() => graphicsAskedOf('vulkan')).toThrow('vm start: --3d vulkan: one of auto, venus, virgl, off')
  })
})

describe('acdev vm start: venus (Vulkan) beside virgl on Linux hosts', () => {
  test('is on when QEMU, the host kernel and virglrenderer all have it, and says so', () => {
    const choice = venusChoice(READY)
    expect(choice.venus).toEqual({ hostmem: HOSTMEM, honorGuestPat: false })
    expect(choice.why).toBe(`QEMU 10.1.2, host kernel 6.18.54.1-microsoft-standard-WSL2, render server ${SERVER}`)
    expect(venusChoice({ ...READY, qemu: '11.0.0' }).venus?.honorGuestPat).toBe(true)
  })

  test('falls back to virgl with the reason when one of them is too old or missing', () => {
    const virgl = (facts: Partial<VenusFacts>, said: string) => {
      const choice = venusChoice({ ...READY, ...facts })
      expect(choice.venus).toBeNull()
      expect(choice.why).toContain(said)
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

  test('when QEMU does not start 3D, auto starts again without it; an asked way does not fall back', () => {
    const venus = { hostmem: '4G', honorGuestPat: false }
    const egl = lesserGraphics('auto', { gl: true, venus: null }, 'qemu-system-x86_64: egl: no drm render node available')
    expect(egl?.graphics).toEqual({ gl: false, venus: null })
    expect(egl?.status).toStartWith('3D: off: QEMU did not start 3D (qemu-system-x86_64: egl: no drm render node available)')
    expect(lesserGraphics('auto', { gl: true, venus: null }, '')).toBeNull()
    expect(lesserGraphics('auto', { gl: false, venus: null }, 'egl failed')).toBeNull()
    expect(lesserGraphics('virgl', { gl: true, venus: null }, 'egl failed')).toBeNull()
    expect(lesserGraphics('venus', { gl: true, venus }, 'old virglrenderer, venus unsupported')).toBeNull()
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
