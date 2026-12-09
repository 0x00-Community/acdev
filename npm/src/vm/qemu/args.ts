import { join } from 'node:path'
import type { Endpoints, Link, StartOptions } from '../machine.ts'
import { PORT } from '../devd.ts'
import { gpuArgs, hardwareArgs } from '../devices/hardware.ts'
import { Tpm } from '../devices/tpm.ts'
import { accelArgs, chardevServer, guestDevices, qmpServer, tlsArgs, type Accel, type Guest } from '../host.ts'

export const MOUNT_TAG = 'acdev'
export const HOTPLUG = ['rp1', 'rp2'] as const
export const GPU = 'gpu0'

export interface QemuMachine {
  readonly dir: string
  readonly guest: Guest
  readonly cpus: number
  readonly memory: string
  readonly code: string
  readonly key: string
  readonly serial: string
  readonly run: string
  readonly logs: string
  readonly cid: number
  readonly platform: NodeJS.Platform
  readonly tpm: string
}

export function qemuArgs(machine: QemuMachine, options: StartOptions, accel: Accel, link: Link, endpoints: Endpoints): string[] {
  const display = options.display ?? 'window'
  const devices = guestDevices(machine.guest, accel)
  const venus = options.venus ?? null
  const choice = { vga: options.vga ?? 'virtio', gl: options.gl ?? false, venus, outputs: options.outputs ?? 1, resolution: options.resolution ?? null }
  const gpu = gpuArgs(devices, GPU, choice)
  const shown = ['-display', displayArg(machine.platform, display, options.gl ?? false, options.outputs ?? 1)]
  const share = options.share
    ? ['-virtfs', `local,path=${options.share},mount_tag=${MOUNT_TAG},security_model=none,id=share0`] : []
  return [
    '-name', 'acdev', '-machine', devices.machine, ...accelArgs(accel, machine.guest, venus),
    '-smp', String(machine.cpus), '-m', machine.memory,
    '-drive', `if=pflash,format=raw,readonly=on,file=${machine.code}`,
    '-drive', `if=pflash,format=raw,file=${join(machine.dir, 'vars.fd')}`,
    '-drive', `file=${join(machine.dir, 'disk.qcow2')},format=qcow2,if=none,id=hd0`,
    '-device', 'virtio-blk-pci,drive=hd0,bootindex=1',
    '-device', 'virtio-keyboard-pci', '-device', 'virtio-tablet-pci',
    '-nic', `user,model=virtio-net-pci${forward(link)}`,
    '-fw_cfg', `name=opt/acdev/key,file=${machine.key}`,
    ...tlsArgs([endpoints.qmp, endpoints.qga]),
    '-chardev', chardevServer(endpoints.qga, 'qga0'),
    '-device', 'virtio-serial', '-device', 'virtserialport,chardev=qga0,name=org.qemu.guest_agent.0',
    '-qmp', qmpServer(endpoints.qmp),
    '-qmp', qmpServer(endpoints.keeper),
    ...(link.kind === 'vsock' ? ['-device', `vhost-vsock-pci,guest-cid=${machine.cid}`] : []),
    '-chardev', `file,id=serial0,path=${machine.serial},append=on`, '-serial', 'chardev:serial0',
    '-parallel', 'none',
    '-pidfile', join(machine.run, 'qemu.pid'),
    ...HOTPLUG.flatMap((port, i) => ['-device', `pcie-root-port,id=${port},bus=pcie.0,chassis=${11 + i},slot=${11 + i}`]),
    ...hardwareArgs(machine.guest, options.audioDriver ?? 'none', machine.logs),
    ...gpu, ...shown, ...share,
    ...(options.tpm ? Tpm.args(machine.tpm, machine.guest) : []),
  ]
}

function displayArg(platform: NodeJS.Platform, display: NonNullable<StartOptions['display']>, gl: boolean, outputs: number): string {
  if (display === 'none') return outputs > 1 ? 'dbus,p2p=yes' : gl ? 'egl-headless' : 'none'
  if (display === 'vnc') return 'vnc=127.0.0.1:0'
  if (display === 'viewer') return 'dbus,p2p=yes'
  if (display === 'sdl') return gl ? 'sdl,gl=on' : 'sdl'
  if (display === 'gtk') return gl ? 'gtk,gl=on' : 'gtk'
  if (platform === 'darwin') return 'cocoa'
  return gl ? 'gtk,gl=on' : 'gtk'
}

function forward(link: Link): string {
  if (link.kind === 'unix') return `,hostfwd=unix:${link.path}-:${PORT}`
  return link.kind === 'tcp' ? `,hostfwd=tcp:127.0.0.1:${link.port}-:${PORT}` : ''
}
