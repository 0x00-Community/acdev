import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, posix, resolve } from 'node:path'
import { libexecBeside } from 'acdev/launcher'
import { Pkgs } from '../pkgs.ts'
import { GuestAgent, monitor, type ExecResult } from './channel.ts'
import { stopDiagnostics } from './logs.ts'
import {
  accelArgs, bundledFirmware, clearSockets, findQemu, guestArch, guestDevices, HOST, Keeper, missingFeatures, preferredAccel, spawnDetached,
  SYSTEM_FIRMWARE, type Accel, type Guest, type Host, type Kept, type Qemu,
} from './host.ts'
import { CHECKOUT, TOOL, crateBinary, crateDir, crateVersion } from './binary.ts'
import { Devd, PORT, RelayTransport, SocketTransport, type Transport } from './devd.ts'
import { AGENT, devdUnit } from './guesttools/index.ts'
import { audioDriver, gpuArgs, hardwareArgs, type Audio, type AudioDriver, type Resolution, type Vga } from './hardware.ts'
import { Usb } from './usb.ts'
import { cesX86Image, getImage, imageName, newestImage, pinnedImage, type FetchFrom } from './image/fetch.ts'
import {
  chooseGraphics, firstLine, hostVenus, lesserGraphics, notedGraphics, noteGraphics, qemuDevices, renderNode, type GraphicsAsked, type Venus,
} from './gl.ts'

export interface StartOptions {
  readonly image?: string
  readonly fresh?: boolean
  readonly share?: string
  readonly display?: 'window' | 'sdl' | 'gtk' | 'none' | 'vnc' | 'viewer'
  readonly graphics?: GraphicsAsked
  readonly gl?: boolean
  readonly venus?: Venus | null
  readonly outputs?: number
  readonly audio?: Audio
  readonly audioDriver?: AudioDriver
  readonly vga?: Vga
  readonly resolution?: Resolution | null
}

export type Stopped = 'devd' | 'agent' | 'acpi' | 'killed' | 'not running'

export interface StopWays {
  readonly devd: () => Promise<boolean>
  readonly agent: () => Promise<boolean>
  readonly acpi: () => Promise<boolean>
  readonly exited: (seconds: number) => Promise<boolean>
  readonly kill: (force: boolean) => void
  readonly diagnose?: () => Promise<void>
  readonly askSeconds?: number
}

export type Link = { readonly kind: 'vsock' } | { readonly kind: 'unix'; readonly path: string } | { readonly kind: 'tcp'; readonly port: number }

const LINKS = ['vsock', 'unix', 'tcp'] as const
const FW_CFG_KEY = '/sys/firmware/qemu_fw_cfg/by_name/opt/acdev/key/raw'
const NIX_PATH = 'export PATH=/run/current-system/sw/bin:/run/wrappers/bin:$PATH; '

export function defaultLink(platform: NodeJS.Platform): Link['kind'] {
  return platform === 'linux' ? 'vsock' : 'tcp'
}

export class Machine {
  static readonly CES_IMAGES = `${Pkgs.BASE}/ces/iso`
  static readonly ISO = `${Machine.CES_IMAGES}/47510311070-1/dopameos-47510311070-1-x86_64.iso`
  static readonly ISO_ARM64 = `${Machine.CES_IMAGES}/23-1/dopameos-23-1-aarch64.iso`
  static readonly MOUNT_TAG = 'acdev'
  static readonly SHARE = '/mnt/acdev'
  readonly dir: string
  readonly env: NodeJS.ProcessEnv
  readonly host: Host
  readonly guest: Guest
  static readonly ROOT = CHECKOUT
  static readonly DEVD = '/usr/local/bin/acdevd'
  static readonly PACKAGED = '/usr/bin/acdevd'
  static readonly NIX_DEVD = '/run/acdev/acdevd'
  static readonly NIX_PACKAGED = '/run/current-system/sw/bin/acdevd'
  static readonly NIX_UNIT = 'acdev-ces-daemon.service'
  static readonly HOTPLUG = ['rp1', 'rp2'] as const
  static readonly GPU = 'gpu0'
  static readonly MAX_OUTPUTS = 16
  static readonly UNIT = '/etc/systemd/system/acdevd.service'

  constructor(env: NodeJS.ProcessEnv = process.env, host: Host = HOST) {
    this.env = env
    this.host = host
    this.guest = guestArch(host, env)
    const local = host.platform === 'win32' ? env['LOCALAPPDATA'] : undefined
    const data = env['XDG_DATA_HOME'] || local || join(homedir(), '.local', 'share')
    this.dir = resolve(env['ACDEV_VM_DIR'] || join(data, 'acdev', 'vm'))
  }

  get images(): string {
    return join(this.dir, 'images')
  }

  get run(): string {
    return join(this.dir, 'run')
  }

  get logs(): string {
    return join(this.dir, 'logs')
  }

  get serial(): string {
    return join(this.logs, 'serial.log')
  }

  static readonly SOCKET_PATH_MOST = 100

  get #chosenSockets(): string {
    return join(this.run, 'sockets')
  }

  get sockets(): string {
    if (existsSync(this.#chosenSockets)) return readFileSync(this.#chosenSockets, 'utf8').trim()
    if (this.host.platform !== 'win32' && join(this.run, 'devd.sock').length <= Machine.SOCKET_PATH_MOST) return this.run
    const temp = this.host.platform === 'win32' ? this.env['TEMP'] || this.env['TMP'] || tmpdir() : this.env['XDG_RUNTIME_DIR'] || tmpdir()
    return join(temp, `acdev-${createHash('sha256').update(this.dir).digest('hex').slice(0, 12)}`)
  }

  get qmp(): string {
    return join(this.sockets, 'qmp.sock')
  }

  get qga(): string {
    return join(this.sockets, 'qga.sock')
  }

  get #keeper(): Keeper {
    return new Keeper(this)
  }

  qemu(): Qemu {
    return findQemu({ host: this.host, env: this.env }, this.guest)
  }

  get key(): string {
    return join(this.run, 'key')
  }

  get linkFile(): string {
    return join(this.run, 'link.json')
  }

  linkKind(): Link['kind'] {
    const given = this.env['ACDEV_VM_TRANSPORT']
    if (given) {
      if (!(LINKS as readonly string[]).includes(given)) throw new Error(`vm: ACDEV_VM_TRANSPORT=${given}: ${LINKS.join(', ')}`)
      return given as Link['kind']
    }
    return defaultLink(this.host.platform)
  }

  async newLink(): Promise<Link> {
    const kind = this.linkKind()
    if (kind === 'vsock') return { kind }
    if (kind === 'unix') return { kind, path: join(this.sockets, 'devd.sock') }
    return { kind, port: await Machine.#freePort() }
  }

  static #freePort(): Promise<number> {
    return new Promise((done, fail) => {
      const probe = createServer().once('error', fail).listen(0, '127.0.0.1', () => {
        const address = probe.address()
        probe.close(() => (typeof address === 'object' && address ? done(address.port) : fail(new Error('vm: no free port'))))
      })
    })
  }

  link(): Link {
    if (!existsSync(this.linkFile)) return { kind: 'vsock' }
    return JSON.parse(readFileSync(this.linkFile, 'utf8')) as Link
  }

  describeLink(link: Link = this.link()): string {
    if (link.kind === 'vsock') return `vsock (cid ${this.cid()})`
    return link.kind === 'unix' ? `a forwarded socket (${link.path})` : `a forwarded port (127.0.0.1:${link.port})`
  }

  pid(): number | null {
    const file = join(this.run, 'qemu.pid')
    let pid: number
    try {
      pid = Number(readFileSync(file, 'utf8').trim())
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    try {
      process.kill(pid, 0)
      return pid
    } catch {
      return null
    }
  }

  running(): number {
    const pid = this.pid()
    if (pid === null) throw new Error(`vm: no guest is running from ${this.dir} (acdev vm start)`)
    return pid
  }

  async fetch(say: (line: string) => void, from: FetchFrom = 'newest'): Promise<string> {
    const dist = this.env['ACDEV_VM_DIST']?.replace(/\/+$/, '')
    mkdirSync(this.images, { recursive: true })
    const release = !dist && this.guest === 'x86_64' ? await cesX86Image(Machine.CES_IMAGES, from) : null
    const iso = this.guest === 'aarch64' ? Machine.ISO_ARM64 : Machine.ISO
    const url = dist ? await newestImage(this, Machine.latestName(this.guest), dist, from, say)
      : release?.url ?? pinnedImage(this.guest, iso, from)
    const name = imageName(url)
    const file = join(this.images, name)
    const work = () => new Machine({ ...this.env, ACDEV_VM_DIR: join(this.images, `.install-${name}`) }, this.host)
    if (existsSync(file)) say(`${name} is already here`)
    else await getImage({ machine: this, work, kvm: Machine.kvm() }, url, file, say, release?.sha256)
    writeFileSync(join(this.images, this.#latestFile()), `${name}\n`)
    if (this.guest !== 'x86_64' || this.host.platform === 'win32') return file
    const latest = join(this.images, 'latest.qcow2')
    rmSync(latest, { force: true })
    symlinkSync(name, latest)
    return file
  }

  firmware(): readonly [string, string] {
    const code = this.env['OVMF_CODE']
    const vars = this.env['OVMF_VARS']
    if (code && vars) return [code, vars]
    const system = this.host.platform === 'linux' ? SYSTEM_FIRMWARE[this.guest] : []
    const found = system.find(([c, v]) => existsSync(c) && existsSync(v))
    if (found) return found
    const bundled = bundledFirmware(this.host, this.qemu(), this.guest)
    if (bundled.every((file) => existsSync(file))) return bundled
    throw new Error(`vm: no UEFI firmware: install OVMF (ovmf / edk2-ovmf), or QEMU's own ${bundled.join(' and ')}, or set OVMF_CODE and OVMF_VARS`)
  }

  static directory(path: string): string {
    if (!existsSync(path) || !statSync(path).isDirectory()) throw new Error(`vm: ${path} is not a directory`)
    return realpathSync(path)
  }

  cid(): number {
    const digest = createHash('sha256').update(this.dir).digest()
    return 3 + (digest.readUInt32LE(0) % 0xffff0)
  }

  devd(): Devd {
    const key = existsSync(this.key) ? Buffer.from(readFileSync(this.key, 'utf8').trim()) : null
    return new Devd(this.#transport(this.link()), key)
  }

  #transport(link: Link): Transport {
    if (link.kind === 'unix') return new SocketTransport({ path: link.path })
    if (link.kind === 'tcp') return new SocketTransport({ host: '127.0.0.1', port: link.port })
    return new RelayTransport(Devd.binary(Machine.ROOT, this.env, this.guest), this.cid())
  }

  static kvm(): boolean {
    if (process.platform !== 'linux') return false
    try {
      openSync('/dev/kvm', 'r+')
      return true
    } catch {
      return false
    }
  }

  overlay(image: string, fresh: boolean, img = 'qemu-img'): boolean {
    const disk = join(this.dir, 'disk.qcow2')
    const base = join(this.dir, 'disk.base')
    const same = existsSync(disk) && existsSync(base) && readFileSync(base, 'utf8').trim() === image
    if (same && !fresh) return false
    rmSync(disk, { force: true })
    rmSync(join(this.dir, 'vars.fd'), { force: true })
    const made = spawnSync(img, ['create', '-q', '-f', 'qcow2', '-b', image, '-F', 'qcow2', disk], { encoding: 'utf8' })
    if (made.status !== 0) throw new Error(`vm: qemu-img create: ${made.stderr.trim()}`)
    writeFileSync(base, `${image}\n`)
    return true
  }

  args(options: StartOptions, accel: Accel, link: Link = { kind: 'vsock' }): string[] {
    const [code] = this.firmware()
    const display = options.display ?? 'window'
    const devices = guestDevices(this.guest, accel)
    const venus = options.venus ?? null
    const choice = { vga: options.vga ?? 'virtio', gl: options.gl ?? false, venus, outputs: options.outputs ?? 1, resolution: options.resolution ?? null }
    const gpu = gpuArgs(devices, Machine.GPU, choice)
    const shown = ['-display', this.#display(display, options.gl ?? false, options.outputs ?? 1)]
    const share = options.share
      ? ['-virtfs', `local,path=${options.share},mount_tag=${Machine.MOUNT_TAG},security_model=none,id=share0`] : []
    return [
      '-name', 'acdev', '-machine', devices.machine, ...accelArgs(accel, this.guest, venus),
      '-smp', this.env['ACDEV_VM_CPUS'] || '4', '-m', this.env['ACDEV_VM_MEMORY'] || '8G',
      '-drive', `if=pflash,format=raw,readonly=on,file=${code}`,
      '-drive', `if=pflash,format=raw,file=${join(this.dir, 'vars.fd')}`,
      '-drive', `file=${join(this.dir, 'disk.qcow2')},format=qcow2,if=none,id=hd0`,
      '-device', 'virtio-blk-pci,drive=hd0,bootindex=1',
      '-device', 'virtio-keyboard-pci', '-device', 'virtio-tablet-pci',
      '-nic', `user,model=virtio-net-pci${Machine.#forward(link)}`,
      '-fw_cfg', `name=opt/acdev/key,file=${this.key}`,
      '-chardev', `socket,path=${this.qga},server=on,wait=off,id=qga0`,
      '-device', 'virtio-serial', '-device', 'virtserialport,chardev=qga0,name=org.qemu.guest_agent.0',
      '-qmp', `unix:${this.qmp},server=on,wait=off`,
      ...(Keeper.needed(accel) ? ['-qmp', `unix:${this.#keeper.qmp},server=on,wait=off`] : []),
      ...(link.kind === 'vsock' ? ['-device', `vhost-vsock-pci,guest-cid=${this.cid()}`] : []),
      '-chardev', `file,id=serial0,path=${this.serial},append=on`, '-serial', 'chardev:serial0',
      '-parallel', 'none',
      '-pidfile', join(this.run, 'qemu.pid'),
      ...Machine.HOTPLUG.flatMap((port, i) => ['-device', `pcie-root-port,id=${port},bus=pcie.0,chassis=${11 + i},slot=${11 + i}`]),
      ...hardwareArgs(this.guest, options.audioDriver ?? 'none', this.logs),
      ...gpu, ...shown, ...share,
    ]
  }

  #display(display: NonNullable<StartOptions['display']>, gl: boolean, outputs: number): string {
    if (display === 'none') return outputs > 1 ? 'dbus,p2p=yes' : gl ? 'egl-headless' : 'none'
    if (display === 'vnc') return 'vnc=127.0.0.1:0'
    if (display === 'viewer') return 'dbus,p2p=yes'
    if (display === 'sdl') return gl ? 'sdl,gl=on' : 'sdl'
    if (display === 'gtk') return gl ? 'gtk,gl=on' : 'gtk'
    if (this.host.platform === 'darwin') return 'cocoa'
    return gl ? 'gtk,gl=on' : 'gtk'
  }

  static #forward(link: Link): string {
    if (link.kind === 'unix') return `,hostfwd=unix:${link.path}-:${PORT}`
    return link.kind === 'tcp' ? `,hostfwd=tcp:127.0.0.1:${link.port}-:${PORT}` : ''
  }

  async #freshRun(): Promise<Link> {
    for (const name of ['qemu.pid', 'keeper.pid', 'key', 'accel', 'usb.json']) rmSync(join(this.run, name), { force: true })
    rmSync(this.#chosenSockets, { force: true })
    mkdirSync(this.sockets, { recursive: true })
    if (!clearSockets(this.sockets, ['qga.sock', 'qmp.sock', 'keeper.sock', 'devd.sock'])) {
      const fresh = `${this.sockets}-${randomBytes(3).toString('hex')}`
      mkdirSync(fresh, { recursive: true })
      writeFileSync(this.#chosenSockets, fresh)
    }
    const link = await this.newLink()
    writeFileSync(this.linkFile, `${JSON.stringify(link)}\n`)
    writeFileSync(this.key, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 })
    return link
  }

  refuse(options: StartOptions): void {
    if (options.vga === 'std' && (options.outputs ?? 1) > 1) {
      throw new Error(`vm: --vga std has one display: leave out --outputs ${options.outputs} (more displays need the virtio GPU)`)
    }
    if (options.display === 'sdl' && this.host.platform !== 'linux') throw new Error('vm: --sdl (QEMU\'s SDL window) is Linux only')
    if (options.display === 'gtk' && this.host.platform !== 'linux') throw new Error('vm: --gtk is for Linux, where SDL is the default window')
    if (this.host.platform === 'darwin' && this.host.arch === 'arm64' && this.guest !== 'aarch64') {
      throw new Error('vm: Apple silicon runs only an aarch64 guest (unset ACDEV_VM_ARCH)')
    }
    if (this.host.platform === 'win32' && options.share) throw new Error('vm: --share needs 9p, which QEMU on Windows does not have; use acdev vm push')
    const viewer = options.display === 'viewer' || (options.display === 'none' && (options.outputs ?? 1) > 1)
    if (this.host.platform !== 'linux' && viewer) throw new Error('vm: acdevtool view (--viewer, or --headless with --outputs) is Linux only for now')
  }

  static listed(system: string, option: '-display' | '-audiodev'): string[] {
    const listed = spawnSync(system, [option, 'help'], { encoding: 'utf8', timeout: 30_000 })
    return (listed.stdout ?? '').split('\n').map((line) => line.trim()).filter((line) => /^[a-z][a-z0-9-]*$/.test(line))
  }

  window(
    display: NonNullable<StartOptions['display']>, available: readonly string[], say: (line: string) => void, outputs = 1,
  ): NonNullable<StartOptions['display']> {
    if (this.host.platform !== 'linux') return display
    if (display === 'sdl' && !available.includes('sdl')) {
      throw new Error('vm: --sdl: this QEMU has no SDL display (qemu-system -display help); install QEMU with SDL, or use --gtk')
    }
    if (display === 'sdl' && outputs > 1) {
      throw new Error(`vm: --sdl with --outputs ${outputs}: SDL never reports a size for displays 1 and up, so the guest sees them `
        + 'disconnected; use the GTK window (--gtk, one tab per display) or --headless')
    }
    if (display !== 'window') return display
    if (outputs > 1) {
      say(`--outputs ${outputs}: the window is GTK, one tab per display (SDL cannot show displays 1 and up)`)
      return 'gtk'
    }
    if (available.includes('sdl')) return 'sdl'
    say('this QEMU has no SDL display (qemu-system -display help lists none): the window is GTK, where the guest starts at the '
      + 'small first window size; install QEMU with SDL for a 1280x800 start')
    return 'gtk'
  }

  async start(given: StartOptions, say: (line: string) => void): Promise<number> {
    const already = this.pid()
    if (already !== null) throw new Error(`vm: a guest is already running from ${this.dir} (pid ${already})`)
    this.refuse(given)
    const qemu = this.qemu()
    const displays = Machine.listed(qemu.system, '-display')
    const display = this.window(given.display ?? 'window', displays, say, given.outputs ?? 1)
    const devices = guestDevices(this.guest, 'kvm')
    const asked = given.graphics ?? 'auto'
    const graphics = chooseGraphics(asked, {
      platform: this.host.platform, vga: given.vga ?? 'virtio', display, outputs: given.outputs ?? 1, device: devices.gpuGl,
      devices: () => qemuDevices(qemu.system), displays: () => displays, renderNode: () => renderNode(), wslg: Machine.wslg(this.env),
    }, () => hostVenus(qemu.system, this.env), say)
    const audio = audioDriver(given.audio ?? 'host', this.host.platform, () => Machine.listed(qemu.system, '-audiodev'))
    if (audio.note) say(audio.note)
    let options: StartOptions = { ...given, display, gl: graphics.gl, venus: graphics.venus, audioDriver: audio.driver }
    const image = realpathSync(options.image ?? this.image() ?? join(this.images, 'latest.qcow2'))
    mkdirSync(this.run, { recursive: true })
    mkdirSync(this.logs, { recursive: true })
    if (this.overlay(image, options.fresh ?? false, qemu.img)) say(`new overlay disk on ${image}`)
    const vars = join(this.dir, 'vars.fd')
    if (!existsSync(vars)) copyFileSync(this.firmware()[1], vars)
    writeFileSync(join(this.run, 'share'), `${options.share ?? ''}\n`)
    writeFileSync(join(this.run, 'display'), `${options.display ?? 'window'}\n`)
    writeFileSync(join(this.run, 'outputs'), `${options.outputs ?? 1}\n`)
    noteGraphics(this.run, options, graphics.status)
    const preferred = preferredAccel(this.host, Machine.kvm())
    if (preferred === 'tcg') say('no hardware acceleration (/dev/kvm does not open): emulating (TCG), much slower')
    let tried = await this.#boot(qemu, options, preferred)
    const lesser = lesserGraphics(asked, options, tried.log)
    if (lesser) {
      say(lesser.status)
      options = { ...options, ...lesser.graphics }
      noteGraphics(this.run, options, lesser.status)
      tried = await this.#boot(qemu, options, preferred)
    }
    if (tried.pid !== null) return tried.pid
    if (preferred === 'tcg' || !new RegExp(preferred, 'i').test(tried.log)) throw new Error(`vm: qemu did not start: ${tried.log}`)
    say(`${preferred.toUpperCase()} did not start (${firstLine(tried.log, new RegExp(preferred, 'i'))}): emulating (TCG), much slower`)
    const fallback = await this.#boot(qemu, options, 'tcg')
    if (fallback.pid !== null) return fallback.pid
    throw new Error(`vm: qemu did not start: ${fallback.log}`)
  }

  static wslg(env: NodeJS.ProcessEnv): boolean {
    return Boolean(env['WSL_DISTRO_NAME']) && Boolean(env['DISPLAY'])
  }

  static qemuEnv(env: NodeJS.ProcessEnv, display: string): NodeJS.ProcessEnv {
    if (!Machine.wslg(env) || env['GDK_BACKEND'] || !display.startsWith('gtk')) return env
    return { ...env, GDK_BACKEND: 'x11' }
  }

  static windowed(display: StartOptions['display']): boolean {
    return display !== 'none' && display !== 'vnc' && display !== 'viewer'
  }

  async #boot(qemu: Qemu, options: StartOptions, accel: Accel): Promise<{ pid: number | null; log: string }> {
    const args = this.args(options, accel, await this.#freshRun())
    const kept: Kept = { argv: [qemu.system, ...args], windowed: Machine.windowed(options.display) }
    writeFileSync(join(this.run, 'accel'), `${accel}\n`)
    writeFileSync(join(this.logs, 'qemu.cmd'), `${kept.argv.join(' ')}\n`)
    writeFileSync(this.serial, '')
    const logFile = join(this.logs, 'qemu.log')
    const env = Machine.qemuEnv(this.env, args[args.indexOf('-display') + 1] ?? '')
    const child = Keeper.needed(accel) ? this.#keeper.start(kept, env) : spawnDetached(kept.argv, openSync(logFile, 'w'), env, kept.windowed)
    for (let i = 0; i < 100; i++) {
      const pid = this.pid()
      if (pid !== null) return { pid, log: '' }
      if (child.exited()) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (!child.exited()) Machine.#end(child.pid)
    this.#keeper.end()
    return { pid: null, log: readFileSync(logFile, 'utf8').trim() }
  }

  static #end(pid: number): void {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }

  abandon(pid: number): void {
    Machine.#end(pid)
    rmSync(join(this.run, 'qemu.pid'), { force: true })
  }

  static readonly ORDERLY_SECONDS = 30
  static readonly ACPI_SECONDS = 10
  static readonly ASK_SECONDS = 15
  static readonly KILL_SECONDS = 5
  static readonly POWEROFF = ['systemctl', 'poweroff', '--check-inhibitors=no']

  async stop(say: (line: string) => void = () => undefined): Promise<Stopped> {
    this.#keeper.end()
    const pid = this.pid()
    if (pid === null) return 'not running'
    return await Machine.shutdown({ ...this.#stopWays(pid), diagnose: () => stopDiagnostics(this.qga, this.logs, Machine.ORDERLY_SECONDS, say) })
  }

  static async shutdown(ways: StopWays): Promise<Stopped> {
    const steps: readonly [Stopped, () => Promise<boolean>, number][] = [
      ['devd', ways.devd, Machine.ORDERLY_SECONDS],
      ['agent', ways.agent, Machine.ORDERLY_SECONDS],
      ['acpi', ways.acpi, Machine.ACPI_SECONDS],
    ]
    const patience = ways.askSeconds ?? Machine.ASK_SECONDS
    for (const [how, ask, seconds] of steps) {
      if (!(await Machine.#within(ask(), patience))) continue
      if (await ways.exited(seconds)) return how
      if (how === 'devd' && ways.diagnose) await Machine.#within(ways.diagnose().then(() => true), patience)
    }
    ways.kill(false)
    if (!(await ways.exited(Machine.KILL_SECONDS))) ways.kill(true)
    return 'killed'
  }

  static async #within(asked: Promise<boolean>, seconds: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<boolean>((done) => {
      timer = setTimeout(() => done(false), seconds * 1000)
    })
    try {
      return await Promise.race([asked.catch(() => false), late])
    } finally {
      clearTimeout(timer)
    }
  }

  #stopWays(pid: number): StopWays {
    return {
      devd: async () => {
        const devd = this.devd()
        await devd.version()
        const code = await devd.run(Machine.POWEROFF).catch(() => 0)
        return code === 0
      },
      agent: async () => {
        const agent = await GuestAgent.open(this.qga, 5_000)
        await agent.shutdown()
        return true
      },
      acpi: async () => {
        await monitor(this.qmp, 'system_powerdown')
        return true
      },
      exited: async (seconds) => {
        for (const until = Date.now() + seconds * 1000; Date.now() < until;) {
          if (this.pid() === null) return true
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
        return this.pid() === null
      },
      kill: (force) => process.kill(pid, force ? 'SIGKILL' : 'SIGTERM'),
    }
  }

  #viewer(): string {
    return crateBinary(Machine.ROOT, TOOL, this.env)
  }

  async switchOnOutputs(): Promise<void> {
    const outputs = this.outputs()
    if (outputs < 2) return
    const viewer = this.#viewer()
    let failed = ''
    for (let attempt = 0; attempt < 20; attempt++) {
      const ran = spawnSync(viewer, ['view', '--qmp', this.qmp, '--outputs', String(outputs)], { encoding: 'utf8', env: this.env, timeout: 30_000 })
      if (ran.status === 0) return
      failed = (ran.stderr || ran.error?.message || `exit ${ran.status}`).trim()
      await new Promise((done) => setTimeout(done, 500))
    }
    throw new Error(`vm: switching on displays 1 to ${outputs - 1} failed: ${failed}`)
  }

  view(): number {
    this.running()
    const display = join(this.run, 'display')
    if (!existsSync(display) || readFileSync(display, 'utf8').trim() !== 'viewer') {
      throw new Error('vm: the guest was started without --viewer (its screen is in QEMU\'s own window or none)')
    }
    const viewer = this.#viewer()
    const log = openSync(join(this.logs, 'viewer.log'), 'a')
    const title = `acdev: ${basename(this.dir)}`
    return spawnDetached([viewer, 'view', '--qmp', this.qmp, '--title', title], log, this.env, true).pid
  }

  async ready(seconds: number, say?: (line: string) => void): Promise<boolean> {
    const pid = this.running()
    const qemuLog = join(this.logs, 'qemu.log')
    return GuestAgent.ping(this.qga, seconds, {
      gone: () => (this.pid() === null ? `vm: qemu (pid ${pid}) ended while waiting for the guest agent; see ${qemuLog} and ${this.serial}` : null),
      ...(say && { tell: (waited: number, last: string) => say(Machine.waitingLine(waited, seconds, last, this.serial)) }),
    })
  }

  static waitingLine(waited: number, seconds: number, last: string, serial: string): string {
    return `still waiting for the guest agent: ${waited} s of ${seconds} s (last try: ${last}); serial log ${serial}`
  }

  notReadyLine(seconds: number): string {
    return `the guest agent did not answer in ${seconds} s; the guest still runs. Look at ${this.serial} `
      + `(firmware and boot loader; acdev vm console adds the kernel's) and ${join(this.logs, 'qemu.log')}, `
      + 'then acdev vm status, acdev vm wait (keep waiting) or acdev vm stop'
  }

  outputs(): number {
    const file = join(this.run, 'outputs')
    return existsSync(file) ? Number(readFileSync(file, 'utf8').trim()) || 1 : 1
  }

  gl(): boolean {
    return notedGraphics(this.run).graphics !== 'off'
  }

  graphics(): string {
    return notedGraphics(this.run).status
  }

  static readonly GL_SCREENSHOT = 'vm screenshot: the guest runs with 3D (virgl), where QMP screendump has no display surface to read '
    + '(the picture lives in a GL texture), so it gives no picture; take it inside the guest instead: acdev screen --session vm -o FILE.png '
    + '(the session on the screen, through acompositor), or start with --3d off (or --headless, which is without 3D unless --3d virgl or venus)'

  async wake(): Promise<boolean> {
    this.running()
    const state = async () => (await monitor(this.qmp, 'query-status') as { status?: unknown } | null)?.status
    const before = await state()
    if (before === 'running') return false
    if (before !== 'suspended') throw new Error(`vm wake: QEMU reports ${typeof before === 'string' ? before : 'no run state'}`)
    try {
      await monitor(this.qmp, 'system_wakeup')
      return true
    } catch (error) {
      if (error instanceof Error && error.message === 'GenericError: Unable to wake up: guest is not in suspended state'
          && await state().catch(() => null) === 'running') return false
      throw error
    }
  }

  usb(): Usb {
    this.running()
    return new Usb(this.run, this.qmp)
  }

  async screenshot(file: string, output = 0): Promise<string> {
    this.running()
    if (this.gl()) throw new Error(Machine.GL_SCREENSHOT)
    const outputs = this.outputs()
    if (!Number.isInteger(output) || output < 0 || output >= outputs) {
      throw new Error(`vm: --output ${output}: the guest has ${outputs} output${outputs === 1 ? '' : 's'}, 0 to ${outputs - 1}`)
    }
    const target = resolve(file)
    mkdirSync(dirname(target), { recursive: true })
    const head = output > 0 ? { device: Machine.GPU, head: output } : {}
    await monitor(this.qmp, 'screendump', { filename: target, format: 'png', ...head })
    return target
  }

  async exec(command: string, timeoutMs = 600_000): Promise<ExecResult> {
    this.running()
    const agent = await GuestAgent.open(this.qga)
    try {
      return await agent.exec(command, timeoutMs)
    } finally {
      agent.close()
    }
  }

  async push(local: string, remote: string | undefined): Promise<string> {
    this.running()
    const from = resolve(local)
    if (!existsSync(from)) throw new Error(`vm: no ${local}`)
    const devd = this.devd()
    const into = remote !== undefined && !statSync(from).isDirectory()
      && (remote.endsWith('/') || await devd.run(['test', '-d', remote]) === 0)
    const to = remote === undefined ? posix.join('/opt/acdev', basename(from)) : into ? posix.join(remote, basename(from)) : remote
    await devd.push(Devd.files(from, to))
    return to
  }

  async pull(remote: string, local: string | undefined): Promise<{ target: string; files: number }> {
    this.running()
    const name = posix.basename(remote)
    const given = resolve(local ?? name)
    const target = local !== undefined && existsSync(given) && statSync(given).isDirectory() ? join(given, name) : given
    return { target, files: await this.devd().pull(remote, target) }
  }

  #native(): boolean {
    return this.host.platform === 'linux' && guestArch(this.host) === this.guest
  }

  agentBinary(): string | null {
    const wanted = { ...AGENT, installed: `${AGENT.name}-${this.guest}` }
    if (this.#native()) {
      const libacde = join(Machine.ROOT, '..', 'vendor', 'libacde-next')
      if (!this.env[AGENT.variable] && existsSync(crateDir(Machine.ROOT, 'acdev-agent')) && !existsSync(join(libacde, 'wire'))) {
        throw new Error(`vm: acdev-agent builds against ${libacde}, which has no wire/: git submodule update --init, or set ${AGENT.variable}`)
      }
      return crateBinary(Machine.ROOT, wanted, this.env)
    }
    const given = this.env[AGENT.variable] || libexecBeside(wanted.installed)
    return given && existsSync(given) ? given : null
  }

  devdBinary(): string {
    if (this.#native()) {
      const binary = Devd.binary(Machine.ROOT, this.env, this.guest)
      Devd.checkVersion(binary, Machine.ROOT)
      return binary
    }
    const shipped = libexecBeside(Devd.shipped(this.guest))
    const given = this.env['ACDEV_DEVD'] || (shipped !== null && existsSync(shipped) ? shipped : '')
    if (!given || !existsSync(given)) {
      throw new Error(`vm: no acdevd for the guest (Linux ${this.guest}) in the install's libexec: set ACDEV_DEVD to one; `
        + 'on Linux, cargo build --release '
        + `in crates/acdevd (or --target ${this.guest}-unknown-linux-musl elsewhere); this host cannot run or build it for the guest`)
    }
    return given
  }

  async checkCpu(): Promise<void> {
    if (this.guest !== 'x86_64') return
    const cpuinfo = await this.exec('cat /proc/cpuinfo', 60_000)
    const missing = missingFeatures(cpuinfo.stdout.toString())
    if (missing.length > 0) {
      throw new Error(`vm: the guest CPU lacks ${missing.join(', ')}, which the guest kernel (x86-64-v3) needs; `
        + 'see docs/agents/vm/host.md "CPU features" (WHPX: QEMU 8.2 cannot set CPUID leaf 7, so these come from the host CPU)')
    }
  }

  async installDevd(say: (line: string) => void, seconds = 30): Promise<string> {
    const binary = this.devdBinary()
    const data = readFileSync(binary)
    const sum = createHash('sha256').update(data).digest('hex')
    const agent = await GuestAgent.open(this.qga)
    try {
      const link = this.link()
      const forwarded = link.kind !== 'vsock'
      const loadedFirmware = forwarded && await this.#requireFirmwareKey(agent, link)
      const start = loadedFirmware ? 'systemctl restart acdevd' : 'systemctl is-active -q acdevd || systemctl restart acdevd'
      const nix = (await agent.exec('test -r /etc/os-release && . /etc/os-release && '
        + 'case " ${ID:-} ${ID_LIKE:-} " in *" nixos "*) exit 0 ;; *) exit 1 ;; esac', 30_000)).code === 0
      const paths = nix ? [Machine.NIX_DEVD, Machine.NIX_PACKAGED, Machine.PACKAGED] : [Machine.DEVD, Machine.PACKAGED]
      const blocked = await agent.exec(`${NIX_PATH}${Machine.HOST_LOOPBACK}`, 30_000)
      if (blocked.code !== 0) {
        say(`warning: boxed apps in the guest can still reach this machine's loopback services through 10.0.2.2: ${Machine.HOST_LOOPBACK_RULES} `
          + `failed (exit ${blocked.code}: ${blocked.stderr.toString().trim()})`)
      }
      const there = (await agent.exec(`sha256sum ${paths.join(' ')} 2>/dev/null`, 30_000)).stdout.toString().split('\n')
      const has = (path: string, same: boolean) => there.some((line) => line.endsWith(` ${path}`) && line.startsWith(sum) === same)
      if (nix) {
        const stop = (unit: string) => `if systemctl is-active -q ${unit}; then systemctl stop ${unit}; fi`
        if (has(Machine.NIX_PACKAGED, true) || has(Machine.PACKAGED, true)) {
          await Machine.#check(agent, `${NIX_PATH}${stop(Machine.NIX_UNIT)} && (${start})`)
        } else {
          if (!has(Machine.NIX_DEVD, true)) {
            say('installing acdevd in the guest')
            await Machine.#check(agent, `mkdir -p ${posix.dirname(Machine.NIX_DEVD)}`)
            await agent.write(`${Machine.NIX_DEVD}.new`, data)
            await Machine.#check(agent, `chmod 755 ${Machine.NIX_DEVD}.new && mv ${Machine.NIX_DEVD}.new ${Machine.NIX_DEVD}`)
          }
          const load = forwarded ? '' : '(modprobe qemu_fw_cfg || true) && '
          await Machine.#check(agent, `${NIX_PATH}${load}${stop('acdevd')} && ${stop(Machine.NIX_UNIT)} && `
            + `systemd-run --quiet --unit=${Machine.NIX_UNIT} --property=Restart=always `
            + `--setenv=PATH=/run/current-system/sw/bin:/run/wrappers/bin:/usr/bin:/bin ${Machine.NIX_DEVD} serve`)
        }
        if (forwarded) {
          const rule = `-s 10.0.2.2/32 -d 10.0.2.15/32 -p tcp --dport ${PORT} -j ACCEPT`
          await Machine.#check(agent, `${NIX_PATH}if systemctl is-active -q firewall && iptables -S nixos-fw >/dev/null 2>&1 `
            + `&& ip -o -4 addr show | grep -q ' 10\.0\.2\.15/'; then `
            + `iptables -C nixos-fw ${rule} 2>/dev/null || iptables -I nixos-fw 1 ${rule}; fi`)
        }
      } else if (has(Machine.PACKAGED, true)) {
        const loose = there.some((line) => line.endsWith(` ${Machine.DEVD}`))
        await Machine.#check(agent, loose ? `rm -f ${Machine.DEVD} ${Machine.UNIT} && systemctl daemon-reload && systemctl restart acdevd`
          : start)
      } else if (!has(Machine.DEVD, true)) {
        say('installing acdevd in the guest')
        await Machine.#check(agent, `mkdir -p ${posix.dirname(Machine.DEVD)}`)
        await agent.write(`${Machine.DEVD}.new`, data)
        await agent.write(Machine.UNIT, Buffer.from(devdUnit(Machine.DEVD)))
        await Machine.#check(agent, `chmod 755 ${Machine.DEVD}.new && mv ${Machine.DEVD}.new ${Machine.DEVD} && `
          + 'systemctl daemon-reload && systemctl enable acdevd >/dev/null 2>&1 && systemctl restart acdevd')
      } else {
        await Machine.#check(agent, start)
      }
    } finally {
      agent.close()
    }
    return Machine.#sameVersion(await this.#devdVersion(seconds))
  }

  /**
   * QEMU's user network has no `restrict` here and `-netdev user` cannot turn off libslirp's host loopback, so the
   * guest's 10.0.2.2 (and fec0::2) is this machine's 127.0.0.1 (::1): a boxed app under test would reach every
   * service listening on the user's loopback through acdes-proxy, which allows it as a private address. The guest
   * rejects new connections from acdes-proxy (the boxes' only way out) to those addresses. Everything else in the
   * guest still reaches them: the desktop's own back end calls the model service or proxy the user set in Settings,
   * often a relay or proxy on this machine's loopback (acdev#118). acdev itself needs none: its dev channel comes in
   * through hostfwd, whose replies are established connections; the internet and DNS (10.0.2.3) are unaffected.
   * acdev 1.2.3-ces.11 rejected them for every user: that rule is removed (every copy) before this one is added once.
   * Only on the user network (the guest is 10.0.2.15) and where acdes-proxy exists; a guest without iptables is
   * left as it is.
   */
  static readonly HOST_LOOPBACK_RULES =
    'OUTPUT -d 10.0.2.2/32 (fec0::2/128) -m owner --uid-owner acdes-proxy -m conntrack --ctstate NEW -j REJECT'
  static readonly HOST_LOOPBACK = "if ip -o -4 addr show | grep -q ' 10\\.0\\.2\\.15/'; then "
    + [['iptables', '10.0.2.2/32'], ['ip6tables', 'fec0::2/128']].map(([tool, to]) => {
      const every = `-d ${to} -m conntrack --ctstate NEW -j REJECT`
      const proxy = `-d ${to} -m owner --uid-owner acdes-proxy -m conntrack --ctstate NEW -j REJECT`
      return `if command -v ${tool} >/dev/null 2>&1; then `
        + `while ${tool} -D OUTPUT ${every} 2>/dev/null; do :; done; `
        + `if id -u acdes-proxy >/dev/null 2>&1; then `
        + `${tool} -C OUTPUT ${proxy} 2>/dev/null || ${tool} -I OUTPUT 1 ${proxy} || exit 1; fi; fi`
    }).join('; ')
    + '; fi'

  async #requireFirmwareKey(agent: GuestAgent, link: Link): Promise<boolean> {
    const probe = `test -r ${FW_CFG_KEY}`
    let result = await agent.exec(probe, 30_000)
    if (result.code === 0) return false
    if (result.code === 1) {
      result = await agent.exec(`${NIX_PATH}modprobe qemu_fw_cfg >/dev/null 2>&1; ${probe}`, 30_000)
      if (result.code === 0) return true
      if (result.code === 1) {
        throw new Error(`vm: acdevd over ${this.describeLink(link)} requires a readable QEMU firmware key at ${FW_CFG_KEY}. `
          + 'Boot a guest image with CONFIG_FW_CFG_SYSFS built in (y), or with the qemu_fw_cfg module installed (m).')
      }
    }
    throw new Error(`vm: could not check the guest firmware key: exit ${result.code}: ${result.stderr.toString().trim()}`)
  }

  async #devdVersion(seconds: number): Promise<string> {
    const devd = this.devd()
    const deadline = Date.now() + seconds * 1000
    for (;;) {
      try {
        return await devd.version()
      } catch (error) {
        if (Date.now() > deadline) throw new Error(`vm: acdevd does not answer over ${this.describeLink()}: ${(error as Error).message}`)
        await new Promise((done) => setTimeout(done, 1_000))
      }
    }
  }

  static #sameVersion(running: string): string {
    const want = crateVersion(Machine.ROOT, 'acdevd')
    if (want !== null && running !== want) {
      throw new Error(`vm: the guest runs acdevd ${running}, this acdev needs ${want}. ${Devd.rebuild(Machine.ROOT, want)}; `
        + 'acdev vm start then installs it in the guest')
    }
    return running
  }

  static async #check(agent: GuestAgent, command: string): Promise<void> {
    const done = await agent.exec(command, 120_000)
    if (done.code !== 0) throw new Error(`vm: ${command}: exit ${done.code}: ${done.stderr.toString().trim()}`)
  }

  async mount(): Promise<string> {
    this.running()
    const share = readFileSync(join(this.run, 'share'), 'utf8').trim()
    if (!share) throw new Error('vm: the guest was started without --share')
    const options = 'trans=virtio,version=9p2000.L,msize=1048576'
    const done = await this.exec(`${NIX_PATH}modprobe 9pnet_virtio 9p 2>/dev/null; mkdir -p ${Machine.SHARE} && `
      + `{ mountpoint -q ${Machine.SHARE} || mount -t 9p -o ${options} ${Machine.MOUNT_TAG} ${Machine.SHARE}; }`, 60_000)
    if (done.code !== 0) throw new Error(`vm: mount: ${done.stderr.toString().trim()}`)
    return share
  }

  async console(): Promise<string[]> {
    const entries = '/boot/loader/entries/*.conf /efi/loader/entries/*.conf /boot/efi/loader/entries/*.conf'
    const done = await this.exec(`for f in ${entries}; do [ -f "$f" ] || continue; `
      + 'sed -i -e "/^options /s/ console=[^ ]*//g" -e "/^options /s/ loglevel=6//g" '
      + `-e "s/^options .*/& console=tty0 console=${guestDevices(this.guest, 'tcg').console},115200 loglevel=6/" "$f"; echo "$f"; done`, 60_000)
    if (done.code !== 0) throw new Error(`vm: console: ${done.stderr.toString().trim()}`)
    return done.stdout.toString().trim().split('\n').filter(Boolean)
  }

  accelerator(): string {
    const used = join(this.run, 'accel')
    if (this.pid() !== null && existsSync(used)) return `${readFileSync(used, 'utf8').trim().toUpperCase()} (this guest)`
    const preferred = preferredAccel(this.host, Machine.kvm())
    if (preferred === 'kvm') return 'KVM'
    if (preferred === 'tcg') return this.host.platform === 'linux' ? 'TCG (/dev/kvm does not open)' : 'TCG'
    const name = preferred === 'whpx' ? 'WHPX (the Windows Hypervisor Platform feature)' : 'HVF (Hypervisor.framework)'
    return `${name}; TCG if it does not start`
  }

  overlayBase(): string | null {
    const base = join(this.dir, 'disk.base')
    return existsSync(base) ? readFileSync(base, 'utf8').trim() || null : null
  }

  static latestName(guest: Guest): string {
    return guest === 'x86_64' ? 'latest-qcow2' : `latest-qcow2-${guest}`
  }

  #latestFile(): string {
    return this.guest === 'x86_64' ? 'latest' : `latest-${this.guest}`
  }

  image(): string | null {
    const named = join(this.images, this.#latestFile())
    if (existsSync(named)) return join(this.images, readFileSync(named, 'utf8').trim())
    const latest = join(this.images, 'latest.qcow2')
    return this.guest === 'x86_64' && existsSync(latest) ? join(this.images, readlinkSync(latest)) : null
  }
}
