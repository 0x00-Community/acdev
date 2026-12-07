import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join, posix, resolve } from 'node:path'
import { Pkgs } from '../pkgs.ts'
import { describeEndpoint, GuestAgent, monitor, type Endpoint, type ExecResult } from './channel.ts'
import { stopDiagnostics } from './logs.ts'
import {
  accelArgs, bundledFirmware, chardevServer, clearSockets, emulatedWhy, findQemu, guestDevices, guestOf, HOST, nativeGuest, missingFeatures, portTaken, preferredAccel, qmpServer,
  spawnDetached, tlsArgs,
  SYSTEM_FIRMWARE, type Accel, type Guest, type Host, type Qemu,
} from './host.ts'
import { alive, Keeper, pidIn } from './keeper.ts'
import type { VmState } from './loop.ts'
import { makeCredentials, userOnly } from './tls.ts'
import { CHECKOUT, TOOL, crateBinary } from './binary.ts'
import { Devd, PORT, RelayTransport, SocketTransport, type Transport } from './devd.ts'
import { GUEST_BINARY, devdUnit } from './guesttools/index.ts'
import { Binaries, Finder, type Checked, type GuestChecked } from '../binaries/index.ts'
import { audioDriver, gpuArgs, hardwareArgs, type Audio, type AudioDriver, type Resolution, type Vga } from './hardware.ts'
import { Usb } from './usb.ts'
import { getImage, newestImage, type FetchFrom } from './image/fetch.ts'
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

export type Link =
  | { readonly kind: 'vsock' }
  | { readonly kind: 'unix'; readonly path: string }
  | { readonly kind: 'tcp'; readonly port: number }

export interface Endpoints {
  readonly qmp: Endpoint
  readonly qga: Endpoint
  readonly keeper: Endpoint
}

export const LINKS = ['vsock', 'unix', 'tcp'] as const

export interface VmSettings {
  readonly dir?: string
  readonly arch?: Guest
  readonly cpus?: number
  readonly memory?: string
  readonly transport?: Link['kind']
  readonly dist?: string
}

export type ArchFrom = 'argument' | 'recorded' | 'host'

export function defaultLink(platform: NodeJS.Platform): Link['kind'] {
  return platform === 'linux' ? 'vsock' : 'tcp'
}

export class Machine {
  static readonly DIST = `${Pkgs.BASE}/agentcomputer/dopameos`
  static readonly MOUNT_TAG = 'acdev'
  static readonly SHARE = '/mnt/acdev'
  readonly dir: string
  readonly settings: VmSettings
  readonly env: NodeJS.ProcessEnv
  readonly host: Host
  static readonly ROOT = CHECKOUT
  static readonly DEVD = '/usr/local/bin/acdev-vm'
  static readonly PACKAGED = GUEST_BINARY
  static readonly LEGACY_DEVD = '/usr/local/bin/acdevd'
  static readonly HOTPLUG = ['rp1', 'rp2'] as const
  static readonly GPU = 'gpu0'
  static readonly MAX_OUTPUTS = 16
  static readonly UNIT = '/etc/systemd/system/acdevd.service'
  static readonly STAGED_UNIT = '/run/acdevd.service.acde'
  static readonly DROP_IN = '/run/systemd/system/acdevd.service.d/acde.conf'

  static readonly CPUS = 4
  static readonly MEMORY = '8G'

  constructor(settings: VmSettings = {}, env: NodeJS.ProcessEnv = process.env, host: Host = HOST) {
    this.settings = settings
    this.env = env
    this.host = host
    const local = host.platform === 'win32' ? env['LOCALAPPDATA'] : undefined
    const data = env['XDG_DATA_HOME'] || local || join(homedir(), '.local', 'share')
    this.dir = resolve(settings.dir || env['ACDEV_VM_DIR'] || join(data, 'acdev', 'vm'))
  }

  get #archFile(): string {
    return join(this.dir, 'arch')
  }

  archFrom(): ArchFrom {
    if (this.settings.arch !== undefined) return 'argument'
    return existsSync(this.#archFile) ? 'recorded' : 'host'
  }

  get guest(): Guest {
    const from = this.archFrom()
    if (from === 'argument') return this.settings.arch!
    if (from === 'recorded') return guestOf(readFileSync(this.#archFile, 'utf8').trim())
    return nativeGuest(this.host)
  }

  archLine(): string {
    const why: Record<ArchFrom, string> = {
      argument: '--arch',
      recorded: `this folder's guest, from its last start; start --arch changes it`,
      host: 'the host\'s own; start --arch aarch64 or x86_64 for the other',
    }
    return `arch: ${this.guest} (${why[this.archFrom()]})`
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

  get #endpointsFile(): string {
    return join(this.run, 'endpoints.json')
  }

  endpoints(): Endpoints {
    if (existsSync(this.#endpointsFile)) return JSON.parse(readFileSync(this.#endpointsFile, 'utf8')) as Endpoints
    if (this.host.platform === 'win32') throw new Error(`vm: no guest was started from ${this.dir} (${this.#endpointsFile} is missing)`)
    return this.#socketEndpoints()
  }

  #socketEndpoints(): Endpoints {
    const at = (name: string): Endpoint => ({ kind: 'unix', path: join(this.sockets, name) })
    return { qmp: at('qmp.sock'), qga: at('qga.sock'), keeper: at('keeper.sock') }
  }

  get tls(): string {
    return join(this.run, 'tls')
  }

  async newEndpoints(): Promise<Endpoints> {
    let endpoints = this.#socketEndpoints()
    mkdirSync(this.run, { recursive: true })
    if (this.host.platform === 'win32') {
      mkdirSync(this.sockets, { recursive: true })
      if (HOST.platform === 'win32') userOnly(this.sockets)
      makeCredentials(this.tls, new Date(), HOST.platform === 'win32' ? userOnly : undefined)
      const ports = new Set<number>()
      while (ports.size < 2) ports.add(await Machine.#freePort())
      const [qmp, qga] = [...ports].map((port): Endpoint => ({ kind: 'tls', port, dir: this.tls }))
      endpoints = { ...endpoints, qmp: qmp!, qga: qga! }
    }
    writeFileSync(this.#endpointsFile, `${JSON.stringify(endpoints)}\n`)
    return endpoints
  }

  get qmp(): Endpoint {
    return this.endpoints().qmp
  }

  get qga(): Endpoint {
    return this.endpoints().qga
  }

  #qmpSocket(): string {
    const qmp = this.qmp
    if (qmp.kind !== 'unix') throw new Error(`vm: acdevtool view needs QMP on a Unix socket, and this guest has it on ${describeEndpoint(qmp)}`)
    return qmp.path
  }

  get keeper(): Keeper {
    return new Keeper({ run: this.run, logs: this.logs })
  }

  qemu(): Qemu {
    return findQemu({ host: this.host, env: this.env }, this.guest)
  }

  get key(): string {
    return join(this.run, 'key')
  }

  get #hostFile(): string {
    return join(this.run, 'acdev-vm')
  }

  #hostVm: Checked | null = null

  useHost(host: Checked, record: boolean): void {
    this.#hostVm = host
    if (!record) return
    mkdirSync(this.run, { recursive: true })
    writeFileSync(this.#hostFile, `${host.path}\n`)
  }

  hostVm(): Checked {
    if (this.#hostVm === null) throw new Error('vm: acde checked no host acdev-vm for this command')
    return this.#hostVm
  }

  acdevVm(): string {
    if (this.#hostVm !== null) return this.#hostVm.path
    if (existsSync(this.#hostFile)) {
      const recorded = readFileSync(this.#hostFile, 'utf8').trim()
      if (recorded && existsSync(recorded)) return recorded
    }
    const found = Finder.find('acdev-vm', undefined, Binaries.options())
    if (found.path !== null) return found.path
    throw new Error(`vm: no acdev-vm for the vsock link (${this.dir} records none that still exists): ${found.reason}: ${found.fix}`)
  }

  get linkFile(): string {
    return join(this.run, 'link.json')
  }

  linkKind(): Link['kind'] {
    const given = this.settings.transport
    if (given === undefined) return defaultLink(this.host.platform)
    if (given === 'unix' && this.host.platform === 'win32') throw new Error('vm: --transport unix: not on Windows, where Node.js cannot open a Unix socket; tcp')
    return given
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
    if (!existsSync(file)) return null
    const pid = Number(readFileSync(file, 'utf8').trim())
    try {
      process.kill(pid, 0)
      return pid
    } catch {
      return null
    }
  }

  running(): number {
    const pid = this.pid()
    if (pid !== null) return pid
    const keeper = this.keeper.restarting()
    if (keeper !== null) throw new Error(Machine.restartingLine(this.dir, keeper))
    throw new Error(`vm: no guest is running from ${this.dir} (acde vm start)`)
  }

  state(): VmState {
    if (this.pid() !== null) return 'running'
    return this.keeper.restarting() === null ? 'ended' : 'restarting'
  }

  static restartingLine(dir: string, keeper: number): string {
    return `vm: the guest from ${dir} is restarting: it rebooted, and the keeper (pid ${keeper}) starts QEMU again; `
      + 'try again in a moment (acde vm wait waits for it)'
  }

  static readonly RESTART_SECONDS = 60

  async #afterRestart(seconds: number, say: (line: string) => void): Promise<number | null> {
    const keeper = this.keeper.restarting()
    if (keeper === null) return null
    say(`the guest is restarting: waiting up to ${seconds} s for the keeper (pid ${keeper}) to start QEMU again`)
    for (const until = Date.now() + seconds * 1000; Date.now() < until;) {
      const pid = this.pid()
      if (pid !== null && (await monitor(this.qmp, 'query-status', undefined, 5_000).then(() => true, () => false))) return pid
      if (pid === null && this.keeper.restarting() === null) return null
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw new Error(`vm: the keeper (pid ${keeper}) did not start QEMU again within ${seconds} s; see ${this.keeper.log}`)
  }

  async fetch(say: (line: string) => void, from: FetchFrom = 'newest'): Promise<string> {
    const dist = (this.settings.dist ?? Machine.DIST).replace(/\/+$/, '')
    mkdirSync(this.images, { recursive: true })
    const name = await newestImage(this, Machine.latestName(this.guest), dist, from, say)
    const file = join(this.images, name)
    const work = () => new Machine({ dir: join(this.images, `.install-${name}`), arch: this.guest }, this.env, this.host)
    if (existsSync(file)) say(`${name} is already here`)
    else await getImage({ machine: this, work, kvm: Machine.kvm() }, dist, name, file, say)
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
    return new RelayTransport(this.acdevVm(), this.cid())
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

  args(options: StartOptions, accel: Accel, link: Link = { kind: 'vsock' }, endpoints: Endpoints = this.endpoints()): string[] {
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
      '-smp', String(this.settings.cpus ?? Machine.CPUS), '-m', this.settings.memory ?? Machine.MEMORY,
      '-drive', `if=pflash,format=raw,readonly=on,file=${code}`,
      '-drive', `if=pflash,format=raw,file=${join(this.dir, 'vars.fd')}`,
      '-drive', `file=${join(this.dir, 'disk.qcow2')},format=qcow2,if=none,id=hd0`,
      '-device', 'virtio-blk-pci,drive=hd0,bootindex=1',
      '-device', 'virtio-keyboard-pci', '-device', 'virtio-tablet-pci',
      '-nic', `user,model=virtio-net-pci${Machine.#forward(link)}`,
      '-fw_cfg', `name=opt/acdev/key,file=${this.key}`,
      ...tlsArgs([endpoints.qmp, endpoints.qga]),
      '-chardev', chardevServer(endpoints.qga, 'qga0'),
      '-device', 'virtio-serial', '-device', 'virtserialport,chardev=qga0,name=org.qemu.guest_agent.0',
      '-qmp', qmpServer(endpoints.qmp),
      '-qmp', qmpServer(endpoints.keeper),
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

  async #freshRun(): Promise<{ link: Link; endpoints: Endpoints }> {
    for (const name of ['qemu.pid', 'keeper.pid', 'restarting', 'keep.json', 'key', 'accel', 'usb.json', 'endpoints.json']) rmSync(join(this.run, name), { force: true })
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
    return { link, endpoints: await this.newEndpoints() }
  }

  refuse(options: StartOptions): void {
    if (options.vga === 'std' && (options.outputs ?? 1) > 1) {
      throw new Error(`vm: --vga std has one display: leave out --outputs ${options.outputs} (more displays need the virtio GPU)`)
    }
    if (options.display === 'sdl' && this.host.platform !== 'linux') throw new Error('vm: --sdl (QEMU\'s SDL window) is Linux only')
    if (options.display === 'gtk' && this.host.platform !== 'linux') throw new Error('vm: --gtk is for Linux, where SDL is the default window')
    if (this.host.platform === 'win32' && options.share) throw new Error('vm: --share needs 9p, which QEMU on Windows does not have; use acde vm push')
    const viewer = options.display === 'viewer' || (options.display === 'none' && (options.outputs ?? 1) > 1)
    if (this.host.platform !== 'linux' && viewer) throw new Error('vm: acdevtool view (--viewer, or --headless with --outputs) is Linux only for now')
  }

  static listed(system: string, option: '-display' | '-audiodev' | '-object'): string[] {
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
    const keeper = this.keeper.pid()
    if (keeper !== null) {
      throw new Error(this.keeper.restarting() === null
        ? `vm: the keeper (pid ${keeper}) of the last guest from ${this.dir} has not ended yet; try again in a moment`
        : Machine.restartingLine(this.dir, keeper))
    }
    this.refuse(given)
    const qemu = this.qemu()
    if (this.host.platform === 'win32' && !Machine.listed(qemu.system, '-object').includes('tls-creds-x509')) {
      throw new Error(`vm: ${qemu.system} has no TLS (tls-creds-x509 is not in -object help); on Windows QMP and the guest agent `
        + 'are loopback TCP that only acde\'s certificate opens, so this QEMU cannot run the guest: install a QEMU built with GnuTLS')
    }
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
    writeFileSync(this.#archFile, `${this.guest}\n`)
    if (this.overlay(image, options.fresh ?? false, qemu.img)) say(`new overlay disk on ${image}`)
    const vars = join(this.dir, 'vars.fd')
    if (!existsSync(vars)) copyFileSync(this.firmware()[1], vars)
    writeFileSync(join(this.run, 'share'), `${options.share ?? ''}\n`)
    writeFileSync(join(this.run, 'display'), `${options.display ?? 'window'}\n`)
    writeFileSync(join(this.run, 'outputs'), `${options.outputs ?? 1}\n`)
    noteGraphics(this.run, options, graphics.status)
    const preferred = preferredAccel(this.host, Machine.kvm(), this.guest)
    if (preferred === 'tcg') say(`${emulatedWhy(this.host, this.guest)}: emulating (TCG), much slower`)
    let tried = await this.#boot(qemu, options, preferred)
    const lesser = lesserGraphics(asked, options, tried.log)
    if (lesser) {
      say(lesser.status)
      options = { ...options, ...lesser.graphics }
      noteGraphics(this.run, options, lesser.status)
      tried = await this.#boot(qemu, options, preferred)
    }
    let accel = preferred
    if (tried.pid === null) {
      if (preferred === 'tcg' || !new RegExp(preferred, 'i').test(tried.log)) throw new Error(`vm: qemu did not start: ${tried.log}`)
      say(`${preferred.toUpperCase()} did not start (${firstLine(tried.log, new RegExp(preferred, 'i'))}): emulating (TCG), much slower`)
      accel = 'tcg'
      tried = await this.#boot(qemu, options, accel)
      if (tried.pid === null) throw new Error(`vm: qemu did not start: ${tried.log}`)
    }
    await this.#openKeeper(tried.pid, accel, say)
    return tried.pid
  }

  async #openKeeper(pid: number, accel: Accel, say: (line: string) => void): Promise<void> {
    try {
      say(`the keeper (acdev-vm keep, pid ${await this.keeper.open(this.acdevVm(), this.env)}) watches the guest; log ${this.keeper.log}`)
    } catch (error) {
      if (Keeper.needed(accel)) {
        this.abandon(pid)
        throw error
      }
      say(`${(error as Error).message.replace(/^vm: /, '')}; the guest runs without a keeper (acde vm keep opens one)`)
    }
  }

  async closeView(): Promise<number | null> {
    const pid = this.viewerPid()
    if (pid !== null) {
      process.kill(pid, 'SIGTERM')
      for (const until = Date.now() + Machine.VIEWER_OPEN_MS; alive(pid) && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50))
      if (alive(pid)) throw new Error(`vm: acdevtool view (pid ${pid}) did not end on SIGTERM`)
    }
    rmSync(this.#viewerPidFile, { force: true })
    return pid
  }

  static wslg(env: NodeJS.ProcessEnv): boolean {
    return Boolean(env['WSL_DISTRO_NAME']) && Boolean(env['DISPLAY'])
  }

  static qemuEnv(env: NodeJS.ProcessEnv, display: string): Record<string, string> {
    if (!Machine.wslg(env) || env['GDK_BACKEND'] || !display.startsWith('gtk')) return {}
    return { GDK_BACKEND: 'x11' }
  }

  static windowed(display: StartOptions['display']): boolean {
    return display !== 'none' && display !== 'vnc' && display !== 'viewer'
  }

  static readonly BIND_TRIES = 3

  async #boot(qemu: Qemu, options: StartOptions, accel: Accel): Promise<{ pid: number | null; log: string }> {
    for (let attempt = 1; ; attempt++) {
      const tried = await this.#bootOnce(qemu, options, accel)
      if (tried.pid !== null || attempt === Machine.BIND_TRIES || !portTaken(tried.log)) return tried
    }
  }

  async #bootOnce(qemu: Qemu, options: StartOptions, accel: Accel): Promise<{ pid: number | null; log: string }> {
    const { link, endpoints } = await this.#freshRun()
    const args = this.args(options, accel, link, endpoints)
    const argv = [qemu.system, ...args]
    writeFileSync(join(this.run, 'accel'), `${accel}\n`)
    writeFileSync(join(this.logs, 'qemu.cmd'), `${argv.join(' ')}\n`)
    writeFileSync(this.serial, '')
    const logFile = join(this.logs, 'qemu.log')
    const env = Machine.qemuEnv(this.env, args[args.indexOf('-display') + 1] ?? '')
    this.keeper.write({ argv, env, run: this.run, log: logFile, qmp: endpoints.keeper })
    const log = openSync(logFile, 'w')
    const child = spawnDetached(argv, log, { ...this.env, ...env }, Machine.windowed(options.display))
    closeSync(log)
    let pid: number | null = null
    for (let i = 0; i < 100 && pid === null && !child.exited(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      pid = this.pid()
    }
    if (pid === null) {
      if (!child.exited()) Machine.#end(child.pid)
      return { pid: null, log: readFileSync(logFile, 'utf8').trim() }
    }
    return { pid, log: '' }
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
    const pid = this.pid() ?? (await this.#afterRestart(Machine.RESTART_SECONDS, say))
    if (pid === null) return 'not running'
    return await Machine.shutdown({ ...this.#stopWays(), diagnose: () => stopDiagnostics(this.qga, this.logs, Machine.ORDERLY_SECONDS, say) })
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

  #stopWays(): StopWays {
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
        const ended = () => this.pid() === null && this.keeper.restarting() === null
        for (const until = Date.now() + seconds * 1000; Date.now() < until;) {
          if (ended()) return true
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
        return ended()
      },
      kill: (force) => {
        const now = this.pid()
        if (now !== null) process.kill(now, force ? 'SIGKILL' : 'SIGTERM')
      },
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
      const ran = spawnSync(viewer, ['view', '--qmp', this.#qmpSocket(), '--outputs', String(outputs)], { encoding: 'utf8', env: this.env, timeout: 30_000 })
      if (ran.status === 0) return
      failed = (ran.stderr || ran.error?.message || `exit ${ran.status}`).trim()
      await new Promise((done) => setTimeout(done, 500))
    }
    throw new Error(`vm: switching on displays 1 to ${outputs - 1} failed: ${failed}`)
  }

  get #viewerPidFile(): string {
    return join(this.run, 'viewer.pid')
  }

  viewerPid(): number | null {
    const pid = pidIn(this.#viewerPidFile)
    return pid !== null && alive(pid) ? pid : null
  }

  static readonly VIEWER_OPEN_MS = 10_000

  async view(): Promise<number> {
    this.running()
    const display = join(this.run, 'display')
    if (!existsSync(display) || readFileSync(display, 'utf8').trim() !== 'viewer') {
      throw new Error('vm: the guest was started without --viewer (its screen is in QEMU\'s own window or none)')
    }
    const open = this.viewerPid()
    if (open !== null) throw new Error(`vm: acdevtool view already shows this guest (pid ${open})`)
    rmSync(this.#viewerPidFile, { force: true })
    const viewer = this.#viewer()
    const logFile = join(this.logs, 'viewer.log')
    const log = openSync(logFile, 'a')
    const title = `acde: ${basename(this.dir)}`
    const child = spawnDetached([viewer, 'view', '--qmp', this.#qmpSocket(), '--title', title, '--pid-file', this.#viewerPidFile], log, this.env, true)
    closeSync(log)
    for (const until = Date.now() + Machine.VIEWER_OPEN_MS; Date.now() < until && !child.exited();) {
      if (this.viewerPid() === child.pid) return child.pid
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    if (this.viewerPid() === child.pid) return child.pid
    const said = readFileSync(logFile, 'utf8').trim().split('\n').slice(-3).join('\n')
    throw new Error(`vm: acdevtool view did not open${said ? `: ${said}` : ''} (${logFile})`)
  }

  viewerLine(): string | null {
    const display = join(this.run, 'display')
    if (!existsSync(display) || readFileSync(display, 'utf8').trim() !== 'viewer') return null
    const pid = this.viewerPid()
    return pid === null ? 'viewer: closed' : `viewer: open (pid ${pid}; log ${join(this.logs, 'viewer.log')})`
  }

  async ready(seconds: number, say?: (line: string) => void): Promise<boolean> {
    const pid = this.pid() ?? (this.keeper.restarting() === null ? this.running() : null)
    const qemuLog = join(this.logs, 'qemu.log')
    const ended = pid === null ? 'qemu' : `qemu (pid ${pid})`
    return GuestAgent.ping(this.qga, seconds, {
      gone: () => (this.pid() === null && this.keeper.restarting() === null
        ? `vm: ${ended} ended while waiting for the guest agent; see ${qemuLog} and ${this.serial}` : null),
      ...(say && { tell: (waited: number, last: string) => say(Machine.waitingLine(waited, seconds, last, this.serial)) }),
    })
  }

  static waitingLine(waited: number, seconds: number, last: string, serial: string): string {
    return `still waiting for the guest agent: ${waited} s of ${seconds} s (last try: ${last}); serial log ${serial}`
  }

  notReadyLine(seconds: number): string {
    return `the guest agent did not answer in ${seconds} s; the guest still runs. Look at ${this.serial} `
      + `(firmware and boot loader; acde vm console adds the kernel's) and ${join(this.logs, 'qemu.log')}, `
      + 'then acde vm status, acde vm wait (keep waiting) or acde vm stop'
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
    + '(the picture lives in a GL texture), so it gives no picture; take it inside the guest instead: acde screen --session vm -o FILE.png '
    + '(the session on the screen, through acompositor), or start with --3d off (or --headless, which is without 3D unless --3d virgl or venus)'

  async wake(): Promise<void> {
    this.running()
    await monitor(this.qmp, 'system_wakeup')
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

  async checkCpu(): Promise<void> {
    if (this.guest !== 'x86_64') return
    const cpuinfo = await this.exec('cat /proc/cpuinfo', 60_000)
    const missing = missingFeatures(cpuinfo.stdout.toString())
    if (missing.length > 0) {
      throw new Error(`vm: the guest CPU lacks ${missing.join(', ')}, which the guest kernel (x86-64-v3) needs; `
        + 'see docs/agents/vm/host.md "CPU features" (WHPX: QEMU 8.2 cannot set CPUID leaf 7, so these come from the host CPU)')
    }
  }

  async installDevd(guest: GuestChecked, say: (line: string) => void, seconds = 30): Promise<string> {
    const data = readFileSync(guest.path)
    const sum = createHash('sha256').update(data).digest('hex')
    const loose = `${Machine.DEVD} ${Machine.LEGACY_DEVD}`
    const agent = await GuestAgent.open(this.qga)
    try {
      const there = (await agent.exec(`sha256sum ${Machine.DEVD} ${Machine.PACKAGED} ${Machine.LEGACY_DEVD} 2>/dev/null`, 30_000)).stdout.toString().split('\n')
      const has = (path: string, same: boolean) => there.some((line) => line.endsWith(` ${path}`) && line.startsWith(sum) === same)
      if (has(Machine.PACKAGED, true)) {
        const stray = there.some((line) => line.endsWith(` ${Machine.DEVD}`) || line.endsWith(` ${Machine.LEGACY_DEVD}`))
        await Machine.#check(agent, stray ? `rm -f ${loose} ${Machine.UNIT} && systemctl daemon-reload && systemctl restart acdevd`
          : 'systemctl is-active -q acdevd || systemctl restart acdevd')
      } else {
        const fresh = !has(Machine.DEVD, true)
        if (fresh) {
          say(`installing ${guest.said} in the guest as acdevd`)
          await Machine.#check(agent, `mkdir -p ${posix.dirname(Machine.DEVD)}`)
          await agent.write(`${Machine.DEVD}.new`, data)
        }
        await agent.write(Machine.STAGED_UNIT, Buffer.from(devdUnit(Machine.DEVD)))
        await Machine.#check(agent, Machine.placeDevd(fresh))
      }
    } finally {
      agent.close()
    }
    return Machine.sameVersion(await this.#devdVersion(seconds), guest.version)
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

  static placeDevd(fresh: boolean): string {
    const same = (a: string, b: string) => `[ "$(cat ${a})" = "$(cat ${b} 2>/dev/null)" ]`
    const dropIn = `[Service]\nExecStart=\nExecStart=${Machine.DEVD} devd\n`
    return [
      'set -e',
      `changed=${fresh ? 1 : ''}`,
      ...(fresh ? [`chmod 755 ${Machine.DEVD}.new`, `mv ${Machine.DEVD}.new ${Machine.DEVD}`, `rm -f ${Machine.LEGACY_DEVD}`] : []),
      `if [ -w ${posix.dirname(Machine.UNIT)} ]; then`,
      `  if ${same(Machine.STAGED_UNIT, Machine.UNIT)}; then rm -f ${Machine.STAGED_UNIT}; else mv ${Machine.STAGED_UNIT} ${Machine.UNIT}; changed=1; fi`,
      '  systemctl daemon-reload',
      '  systemctl enable acdevd >/dev/null 2>&1',
      'else',
      `  rm -f ${Machine.STAGED_UNIT}`,
      `  mkdir -p ${posix.dirname(Machine.DROP_IN)}`,
      `  printf '${dropIn}' > ${Machine.DROP_IN}.new`,
      `  if ${same(`${Machine.DROP_IN}.new`, Machine.DROP_IN)}; then rm -f ${Machine.DROP_IN}.new; else mv ${Machine.DROP_IN}.new ${Machine.DROP_IN}; changed=1; fi`,
      '  systemctl daemon-reload',
      'fi',
      'if [ -n "$changed" ]; then systemctl restart acdevd; else systemctl is-active -q acdevd || systemctl restart acdevd; fi',
    ].join('\n')
  }

  static sameVersion(running: string, want: string): string {
    if (running !== want) {
      throw new Error(`vm: the guest's acdevd is acdev-vm ${running}, and this acde's acdev-vm is ${want} (an older acdev-guest-tools `
        + 'package in the guest answers first): acde vm provision puts the current one in')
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
    const done = await this.exec(`modprobe 9pnet_virtio 9p 2>/dev/null; mkdir -p ${Machine.SHARE} && `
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

  usedAccel(): Accel | null {
    const used = join(this.run, 'accel')
    return existsSync(used) ? (readFileSync(used, 'utf8').trim() as Accel) || null : null
  }

  keeperLine(): string {
    const pid = this.keeper.pid()
    if (pid !== null) return `keeper: open (pid ${pid}; log ${this.keeper.log})`
    if (Keeper.needed(this.usedAccel() ?? 'tcg')) return 'keeper: missing: under WHPX a guest reboot now ends QEMU instead of starting it again'
    return 'keeper: not open (QEMU itself handles guest reboots here)'
  }

  accelerator(): string {
    const used = this.usedAccel()
    if (this.pid() !== null && used !== null) return `${used.toUpperCase()} (this guest)`
    const preferred = preferredAccel(this.host, Machine.kvm(), this.guest)
    if (preferred === 'kvm') return 'KVM'
    if (preferred === 'tcg') return `TCG (${emulatedWhy(this.host, this.guest)})`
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
