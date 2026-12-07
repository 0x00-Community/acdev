import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import { cliFile, cliRuntime } from 'acde/launcher'
import { Channel, type Endpoint } from './channel.ts'
import type { Venus } from './gl.ts'

export interface Host {
  readonly platform: NodeJS.Platform
  readonly arch: string
}

export const HOST: Host = { platform: process.platform, arch: process.arch }

export type Accel = 'kvm' | 'whpx' | 'hvf' | 'tcg'

export type Guest = 'x86_64' | 'aarch64'

export function nativeGuest(host: Host): Guest {
  return host.arch === 'arm64' ? 'aarch64' : 'x86_64'
}

export function guestArch(host: Host, env: NodeJS.ProcessEnv = {}): Guest {
  const given = env['ACDEV_VM_ARCH']
  if (given !== undefined && given !== '') {
    if (given !== 'x86_64' && given !== 'aarch64') throw new Error(`vm: ACDEV_VM_ARCH=${given}: x86_64 or aarch64`)
    return given
  }
  return nativeGuest(host)
}

export const SYSTEM_FIRMWARE: Readonly<Record<Guest, readonly (readonly [string, string])[]>> = {
  x86_64: [
    ['/usr/share/OVMF/OVMF_CODE_4M.fd', '/usr/share/OVMF/OVMF_VARS_4M.fd'],
    ['/usr/share/edk2/x64/OVMF_CODE.4m.fd', '/usr/share/edk2/x64/OVMF_VARS.4m.fd'],
    ['/usr/share/edk2/ovmf/OVMF_CODE.fd', '/usr/share/edk2/ovmf/OVMF_VARS.fd'],
    ['/usr/share/OVMF/OVMF_CODE.fd', '/usr/share/OVMF/OVMF_VARS.fd'],
    ['/usr/share/qemu/edk2-x86_64-code.fd', '/usr/share/qemu/edk2-i386-vars.fd'],
  ],
  aarch64: [
    ['/usr/share/AAVMF/AAVMF_CODE.fd', '/usr/share/AAVMF/AAVMF_VARS.fd'],
    ['/usr/share/edk2/aarch64/QEMU_CODE.fd', '/usr/share/edk2/aarch64/QEMU_VARS.fd'],
    ['/usr/share/edk2/aarch64/QEMU_EFI-pflash.raw', '/usr/share/edk2/aarch64/vars-template-pflash.raw'],
    ['/usr/share/qemu/edk2-aarch64-code.fd', '/usr/share/qemu/edk2-arm-vars.fd'],
  ],
}

export interface GuestDevices {
  readonly machine: string
  readonly gpu: string
  readonly gpuGl: string
  readonly gpuStd: string
  readonly console: string
}

export function guestDevices(guest: Guest, accel: Accel): GuestDevices {
  if (guest === 'x86_64') return { machine: 'q35', gpu: 'virtio-vga', gpuGl: 'virtio-vga-gl', gpuStd: 'VGA', console: 'ttyS0' }
  const gic = accel === 'kvm' ? 'host' : 'max'
  return { machine: `virt,gic-version=${gic}`, gpu: 'virtio-gpu-pci', gpuGl: 'virtio-gpu-gl-pci', gpuStd: 'bochs-display', console: 'ttyAMA0' }
}

export interface Qemu {
  readonly system: string
  readonly img: string
}

export const X86_64_V3 = ['avx', 'avx2', 'bmi1', 'bmi2', 'f16c', 'fma', 'abm', 'movbe', 'xsave'] as const

export function preferredAccel(host: Host, kvmOpens: boolean, guest: Guest = nativeGuest(host)): Accel {
  if (guest !== nativeGuest(host)) return 'tcg'
  if (host.platform === 'linux') return kvmOpens ? 'kvm' : 'tcg'
  if (host.platform === 'win32') return 'whpx'
  if (host.platform === 'darwin') return 'hvf'
  return 'tcg'
}

export function emulatedWhy(host: Host, guest: Guest): string {
  if (guest !== nativeGuest(host)) return `an ${guest} guest on an ${host.arch} host`
  return host.platform === 'linux' ? '/dev/kvm does not open' : 'no hardware acceleration'
}

export function accelArgs(accel: Accel, guest: Guest = 'x86_64', venus: Venus | null = null): string[] {
  if (accel === 'kvm' && guest === 'x86_64' && venus?.honorGuestPat) return ['-accel', 'kvm,honor-guest-pat=auto', '-cpu', 'host']
  if (accel === 'kvm' || accel === 'hvf') return ['-accel', accel, '-cpu', 'host']
  if (accel === 'whpx') return ['-accel', 'whpx', '-cpu', guest === 'aarch64' ? 'host' : 'max', '-action', 'reboot=shutdown']
  return ['-accel', 'tcg,thread=multi', '-cpu', 'max']
}

export function qmpServer(endpoint: Endpoint): string {
  return endpoint.kind === 'unix' ? `unix:${endpoint.path},server=on,wait=off` : `tcp:127.0.0.1:${endpoint.port},server=on,wait=off`
}

export function chardevServer(endpoint: Endpoint, id: string): string {
  const at = endpoint.kind === 'unix' ? `path=${endpoint.path}` : `host=127.0.0.1,port=${endpoint.port}`
  return `socket,${at},server=on,wait=off,id=${id}`
}

export function exe(host: Host, name: string): string {
  return host.platform === 'win32' ? `${name}.exe` : name
}

function registryQemuDir(): string | null {
  const ran = spawnSync('reg', ['query', 'HKLM\\SOFTWARE\\QEMU', '/v', 'Install_Dir'], { encoding: 'utf8', windowsHide: true })
  const line = (ran.stdout ?? '').split(/\r?\n/).find((text) => /Install_Dir/i.test(text))
  return line?.split(/\s+REG_\w+\s+/)[1]?.trim() || null
}

export interface QemuSearch {
  readonly host: Host
  readonly env: NodeJS.ProcessEnv
  readonly exists?: (path: string) => boolean
  readonly registry?: () => string | null
}

export function qemuDirs(search: QemuSearch): string[] {
  const { host, env } = search
  const given = env['ACDEV_QEMU_DIR'] ? [env['ACDEV_QEMU_DIR']] : []
  const path = (env['PATH'] || env['Path'] || '').split(host.platform === 'win32' ? win32.delimiter : posix.delimiter).filter(Boolean)
  if (host.platform === 'win32') {
    const programFiles = env['ProgramFiles'] || 'C:\\Program Files'
    const registered = (search.registry ?? registryQemuDir)()
    return [...given, ...path, ...(registered ? [registered] : []), `${programFiles}\\qemu`, 'C:\\msys64\\ucrt64\\bin', 'C:\\msys64\\mingw64\\bin']
  }
  if (host.platform === 'darwin') return [...given, ...path, '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin']
  return [...given, ...path]
}

function paths(host: Host): typeof posix {
  return host.platform === 'win32' ? win32 : posix
}

function joinFor(host: Host, dir: string, name: string): string {
  return paths(host).join(dir, name)
}

export function findQemu(search: QemuSearch, guest: string): Qemu {
  const exists = search.exists ?? existsSync
  const system = exe(search.host, `qemu-system-${guest}`)
  const img = exe(search.host, 'qemu-img')
  const dirs = qemuDirs(search)
  const dir = dirs.find((candidate) => exists(joinFor(search.host, candidate, system)) && exists(joinFor(search.host, candidate, img)))
  if (dir === undefined) throw new Error(`vm: no ${system} and ${img} together in ${dirs.join(', ')}: ${installHint(search.host, guest)}`)
  return { system: joinFor(search.host, dir, system), img: joinFor(search.host, dir, img) }
}

function installHint(host: Host, guest: string): string {
  if (host.platform === 'win32') {
    return 'install QEMU from https://qemu.weilnetz.de/w64/ (or winget install SoftwareFreedomConservancy.QEMU), or set ACDEV_QEMU_DIR'
  }
  if (host.platform === 'darwin') return 'brew install qemu, or set ACDEV_QEMU_DIR'
  return `install ${guest === 'x86_64' ? 'qemu-system-x86' : 'qemu-system-arm'} and qemu-utils, or set ACDEV_QEMU_DIR`
}

export function bundledFirmware(host: Host, qemu: Qemu, guest: string): readonly [string, string] {
  const code = guest === 'aarch64' ? 'edk2-aarch64-code.fd' : 'edk2-x86_64-code.fd'
  const vars = guest === 'aarch64' ? 'edk2-arm-vars.fd' : 'edk2-i386-vars.fd'
  const bin = paths(host).dirname(qemu.system)
  const share = host.platform === 'win32' ? joinFor(host, bin, 'share') : posix.join(bin, '..', 'share', 'qemu')
  return [joinFor(host, share, code), joinFor(host, share, vars)]
}

export function missingFeatures(cpuinfo: string, wanted: readonly string[] = X86_64_V3): string[] {
  const flags = new Set((/^flags\s*:\s*(.*)$/m.exec(cpuinfo)?.[1] ?? '').split(/\s+/))
  return wanted.filter((flag) => !flags.has(flag))
}

export function spawnDetached(
  argv: readonly string[], log: number, env: NodeJS.ProcessEnv, windowed = false,
): { pid: number; exited: () => boolean } {
  const [file, ...args] = argv
  if (!file) throw new Error('nothing to run')
  const child = spawn(file, args, { detached: true, stdio: ['ignore', log, log], env, windowsHide: !windowed })
  child.unref()
  return { pid: child.pid ?? 0, exited: () => child.exitCode !== null || child.signalCode !== null }
}

export function clearSockets(dir: string, names: readonly string[], unlink: (path: string) => void = unlinkSync): boolean {
  let clear = true
  for (const name of names) {
    try {
      unlink(join(dir, name))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') clear = false
    }
  }
  return clear
}

export interface Kept {
  readonly argv: readonly string[]
  readonly windowed: boolean
}

export type Shutdown = Readonly<Record<string, unknown>>

export class Keeper {
  readonly #run: string
  readonly #logs: string
  readonly qmp: Endpoint

  constructor(dirs: { readonly run: string; readonly logs: string }, qmp: Endpoint) {
    this.#run = dirs.run
    this.#logs = dirs.logs
    this.qmp = qmp
  }

  static needed(accel: Accel): boolean {
    return accel === 'whpx'
  }

  static restarts(shutdown: Shutdown | null): boolean {
    return shutdown?.['reason'] === 'guest-reset'
  }

  get #pidFile(): string {
    return join(this.#run, 'keeper.pid')
  }

  get #keptFile(): string {
    return join(this.#run, 'qemu.json')
  }

  get #qemuLog(): string {
    return join(this.#logs, 'qemu.log')
  }

  start(kept: Kept, env: NodeJS.ProcessEnv): ReturnType<typeof spawnDetached> {
    writeFileSync(this.#keptFile, `${JSON.stringify(kept)}\n`)
    writeFileSync(this.#qemuLog, '')
    const keeper = spawnDetached([cliRuntime(), cliFile(), 'vm', 'keep'], openSync(join(this.#logs, 'keeper.log'), 'w'), env)
    writeFileSync(this.#pidFile, `${keeper.pid}\n`)
    return keeper
  }

  end(): void {
    if (!existsSync(this.#pidFile)) return
    try {
      process.kill(Number(readFileSync(this.#pidFile, 'utf8').trim()), 'SIGKILL')
    } catch {}
    rmSync(this.#pidFile, { force: true })
  }

  async keep(env: NodeJS.ProcessEnv, say: (line: string) => void): Promise<void> {
    const kept = JSON.parse(readFileSync(this.#keptFile, 'utf8')) as Kept
    try {
      for (;;) {
        const log = openSync(this.#qemuLog, 'a')
        const qemu = spawnDetached(kept.argv, log, env, kept.windowed)
        closeSync(log)
        say(`started qemu (pid ${qemu.pid})`)
        const shutdown = await this.#shutdownOf(qemu)
        while (!qemu.exited()) await new Promise((resolve) => setTimeout(resolve, 500))
        if (!Keeper.restarts(shutdown)) {
          say(`qemu ended (${shutdown ? `SHUTDOWN ${String(shutdown['reason'])}` : 'no SHUTDOWN event'}); nothing more to keep`)
          return
        }
        say('the guest rebooted (SHUTDOWN guest-reset): starting qemu again')
      }
    } finally {
      rmSync(this.#pidFile, { force: true })
    }
  }

  async #shutdownOf(qemu: { exited: () => boolean }): Promise<Shutdown | null> {
    while (!qemu.exited()) {
      const channel = await Channel.open(this.qmp).catch(() => null)
      const heard = channel && (await Keeper.#shutdownOn(channel).catch(() => undefined).finally(() => channel.close()))
      if (heard) return heard
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return null
  }

  static async #shutdownOn(channel: Channel): Promise<Shutdown | null> {
    await channel.line(10_000)
    await channel.call('qmp_capabilities')
    return channel.event('SHUTDOWN')
  }
}
