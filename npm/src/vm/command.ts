import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { CHECKOUT, TOOL, crateBinary } from './binary.ts'
import { LineFilter, logCommand } from './logs.ts'
import { DevLoop } from './loop.ts'
import { audioOf, resolutionOf, vgaOf, type Resolution } from './devices/hardware.ts'
import { graphicsAskedOf } from './devices/gl.ts'
import { Usb } from './devices/usb.ts'
import { describeEndpoint, WAIT_EVERY } from './channel.ts'
import { Keeper } from './keeper.ts'
import { LINKS, Machine, type Link, type StartOptions, type VmSettings } from './machine.ts'
import { windowed } from './qemu/display.ts'
import type { Stopped } from './qemu/stop.ts'
import { guestOf } from './host.ts'
import { PROVISION_DIR, provisionOptions, provisionSources, stageProvision } from './provision.ts'
import { guestHardware } from './devices/guesthw.ts'
import { Versions } from '../versions.ts'
import { Binaries, GuestBuilds, type GuestChecked } from '../binaries/index.ts'
import { guestPassword, LOGIN_USER, LoginRefused, loginGuest } from './guest.ts'
import * as Smoke from './smoke/index.ts'
import { Acde } from '../driver/acde.ts'
import * as Evidence from '../evidence/index.ts'
import { guestCapture } from '../evidence/guest.ts'
import * as Timeline from '../timeline/index.ts'

type Flags = ReadonlyMap<string, string>
type Handler = (machine: Machine, rest: readonly string[], flags: Flags) => Promise<number>

const WAIT = 300

function say(line: string): void {
  console.error(`acde vm: ${line}`)
}

function seconds(text: string | undefined): number {
  if (text === undefined) return WAIT
  const value = Number(text)
  if (!Number.isInteger(value) || value < 0) throw new Error(`vm: --wait ${text}: seconds, 0 or more`)
  return value
}

function whole(flag: string, text: string | undefined, min: number, max: number, fallback: number): number {
  if (text === undefined) return fallback
  const value = Number(text)
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`vm: --${flag} ${text}: a whole number from ${min} to ${max}`)
  return value
}

function outputsFor(flags: Flags, display: StartOptions['display']): number {
  const outputs = whole('outputs', flags.get('outputs'), 1, Machine.MAX_OUTPUTS, 1)
  if (outputs > 1 && (display === 'viewer' || display === 'vnc')) {
    throw new Error(`vm start: --outputs ${outputs} needs QEMU's window or --headless; --${display} shows only the first output`)
  }
  return outputs
}

const DISPLAYS: readonly [string, NonNullable<StartOptions['display']>][] = [
  ['headless', 'none'], ['vnc', 'vnc'], ['viewer', 'viewer'], ['sdl', 'sdl'], ['gtk', 'gtk'],
]

export function displayOf(flags: Flags): NonNullable<StartOptions['display']> {
  const shown = DISPLAYS.filter(([flag]) => flags.has(flag))
  if (shown.length > 1) {
    throw new Error(`vm start: one of --headless, --vnc, --viewer, --sdl, --gtk, not ${shown.map(([flag]) => `--${flag}`).join(' and ')}`)
  }
  return shown[0]?.[1] ?? 'window'
}

function count(sub: string, rest: readonly string[], min: number, max: number, usage: string): void {
  if (rest.length < min || rest.length > max) throw new Error(`vm ${sub}: ${usage} (acde vm --help)`)
}

async function start(machine: Machine, rest: readonly string[], flags: Flags): Promise<number> {
  count('start', rest, 0, 0, 'options only')
  const display = displayOf(flags)
  const options: StartOptions = {
    ...(flags.has('image') && { image: flags.get('image')! }),
    ...(flags.has('share') && { share: Machine.directory(flags.get('share')!) }),
    ...(flags.has('fresh') && { fresh: true }),
    graphics: graphicsAskedOf(flags.get('3d')),
    display,
    outputs: outputsFor(flags, display),
    audio: audioOf(flags.get('audio')),
    vga: vgaOf(flags.get('vga')),
    resolution: resolutionOf(flags.get('resolution')),
    ...(flags.has('tpm') && { tpm: true }),
  }
  const wait = seconds(flags.get('wait'))
  await useHost(machine, flags)
  const guest = wait === 0 ? null : guestBuild(machine, flags)
  const pid = await machine.start(options, say)
  say(`qemu is running (pid ${pid}); serial log ${machine.serial}`)
  const interrupted = () => {
    say(interruptedLine(pid))
    process.exit(130)
  }
  process.once('SIGINT', interrupted)
  try {
    return await afterStart(machine, options, wait, guest)
  } catch (error) {
    machine.abandon(pid)
    say(`stopped qemu (pid ${pid}): the start did not finish`)
    throw error
  } finally {
    process.off('SIGINT', interrupted)
  }
}

async function useHost(machine: Machine, flags: Flags): Promise<void> {
  machine.useHost(await Binaries.require('acdev-vm', flags.get('acdev-vm')), true)
}

function guestBuild(machine: Machine, flags: Flags): GuestChecked {
  const lookup = Binaries.options()
  return GuestBuilds.check(GuestBuilds.find(machine.guest, flags.get(GuestBuilds.FLAG), lookup), machine.hostVm(), lookup)
}

export function interruptedLine(pid: number): string {
  return `stopped waiting; qemu (pid ${pid}) keeps running: acde vm wait to wait on, acde vm status, acde vm stop`
}

async function afterStart(machine: Machine, options: StartOptions, wait: number, guest: GuestChecked | null): Promise<number> {
  const outputs = options.outputs ?? 1
  if (options.display === 'none' && outputs > 1) {
    await machine.viewer.switchOn(machine.outputs())
    say(`displays 1 to ${outputs - 1} are switched on (QEMU's D-Bus display, no window)`)
  }
  if (options.display === 'viewer') say(`acdevtool view shows the guest (pid ${await machine.view()}; log ${machine.logs}/viewer.log)`)
  if (wait === 0 || guest === null) return 0
  say(`waiting up to ${wait} s for the guest agent (${describeEndpoint(machine.qga)}); a line every ${WAIT_EVERY} s`)
  if (await machine.ready(wait, say)) {
    await machine.checkCpu()
    say(`the guest is ready; acdevd ${await machine.installDevd(guest, say)} answers over ${machine.describeLink()}`)
    fitWindow(machine, options)
    return 0
  }
  say(machine.notReadyLine(wait))
  return 1
}

export const FIT_SIZE: Resolution = [1280, 800]

export function fitsWindow(platform: NodeJS.Platform, display: StartOptions['display']): boolean {
  return platform === 'win32' && windowed(display)
}

function fitWindow(machine: Machine, options: StartOptions): void {
  const pid = machine.pid()
  if (pid === null || !fitsWindow(machine.host.platform, options.display)) return
  const [width, height] = options.resolution ?? FIT_SIZE
  const tool = crateBinary(CHECKOUT, TOOL, machine.env)
  const fitted = spawnSync(tool, ['fit', String(pid), `${width}x${height}`], { encoding: 'utf8', timeout: 10_000 })
  if (fitted.status === 0) say(`the guest display follows QEMU's window (${fitted.stdout.trim()})`)
  else say(`acdevtool fit: ${(fitted.stderr || fitted.error?.message || 'failed').trim()}; drag QEMU's window once and the guest follows it`)
}

async function status(machine: Machine, rest: readonly string[]): Promise<number> {
  count('status', rest, 0, 0, 'no arguments')
  const pid = machine.pid()
  console.log(`dir: ${machine.dir}`)
  const base = machine.overlayBase()
  const fetched = machine.image()
  const image = base ? `${base} (under the overlay disk)` : fetched ? `${fetched} (the newest fetched)` : 'none (acde vm fetch, or start --image)'
  console.log(`image: ${image}`)
  console.log(machine.archLine())
  console.log(`accelerator: ${machine.accelerator()}`)
  if (pid === null) {
    const keeper = machine.keeper.restarting()
    console.log(keeper === null ? 'guest: not running' : `guest: restarting (it rebooted; the keeper, pid ${keeper}, starts QEMU again)`)
    return 0
  }
  console.log(`guest: running (pid ${pid}), ${(await machine.ready(0)) ? 'ready' : 'not ready yet'}`)
  console.log(machine.keeperLine())
  const viewer = machine.viewer.line()
  if (viewer !== null) console.log(viewer)
  console.log(machine.graphics())
  const devd = await machine.devd().version().catch((error: Error) => `not answering (${error.message})`)
  console.log(`acdevd (over ${machine.describeLink()}): ${devd}`)
  console.log(`serial log: ${machine.serial}`)
  return 0
}

async function shell(machine: Machine, rest: readonly string[]): Promise<number> {
  machine.running()
  const { stdin, stdout } = process
  const area = () => ({ rows: stdout.rows || 24, cols: stdout.columns || 80 })
  const argv = rest.length ? ['/bin/sh', '-c', rest.join(' ')] : []
  const session = machine.devd().shell({ argv, term: process.env['TERM'] || 'xterm-256color', ...area() }, (chunk) => stdout.write(chunk))
  const input = (data: Buffer) => session.input(data)
  const ended = () => session.input(Buffer.from([4]))
  const resized = () => session.resize(area().rows, area().cols)
  if (stdin.isTTY) stdin.setRawMode(true)
  stdin.on('data', input).on('end', ended)
  stdout.on('resize', resized)
  try {
    return await session.exit
  } finally {
    stdin.off('data', input).off('end', ended)
    stdout.off('resize', resized)
    if (stdin.isTTY) stdin.setRawMode(false)
    stdin.pause()
  }
}

async function logs(machine: Machine, rest: readonly string[], flags: Flags): Promise<number> {
  count('logs', rest, 0, 1, 'at most one SOURCE: a process group id, a guest file or a systemd unit')
  machine.running()
  const lines = Number(flags.get('lines') ?? 50)
  if (!Number.isInteger(lines) || lines < 0) throw new Error(`vm logs: --lines ${flags.get('lines')}: a count, 0 or more`)
  const filter = new LineFilter(flags.get('grep'), (text) => process.stdout.write(text))
  const command = logCommand(rest[0], { follow: flags.has('follow'), lines })
  const code = await machine.devd().run(['/bin/sh', '-c', command], {
    stdout: (chunk) => filter.push(chunk),
    stderr: (chunk) => process.stderr.write(chunk),
  })
  filter.end()
  return code
}

async function dev(machine: Machine, rest: readonly string[], flags: Flags): Promise<number> {
  count('dev', rest, 0, 1, 'at most the Cargo project DIR')
  if (flags.has('close')) {
    throw new Error('vm dev --close: the debugger is not resident and keeps no pid file (#17): Ctrl+C in the acde vm dev that runs, '
      + 'or SIGTERM to it, stops its program in the guest and ends it')
  }
  machine.running()
  const bins = (flags.get('bin') ?? '').split(',').map((bin) => bin.trim()).filter(Boolean)
  const options = { dir: rest[0] ?? '.', bins, run: flags.get('run') ?? null, ...(flags.has('profile') && { profile: flags.get('profile')! }) }
  const loop = new DevLoop(machine.devd(), options, say)
  const stopped = new AbortController()
  const stop = () => stopped.abort()
  process.on('SIGINT', stop).on('SIGTERM', stop)
  say(`watching ${loop.dir}; Ctrl+C stops the program and ends`)
  try {
    await loop.watch(stopped.signal, () => machine.state())
  } finally {
    process.off('SIGINT', stop).off('SIGTERM', stop)
  }
  return 0
}

async function keep(machine: Machine, rest: readonly string[], flags: Flags): Promise<number> {
  count('keep', rest, 0, 0, 'no arguments')
  if (flags.has('close')) {
    if (Keeper.needed(machine.usedAccel() ?? 'tcg') && (machine.pid() !== null || machine.keeper.restarting() !== null)) {
      throw new Error('vm keep --close: this guest runs under WHPX, where the keeper is required: without it a guest reboot ends QEMU '
        + 'instead of starting it again')
    }
    const closed = await machine.keeper.close()
    say(closed === null ? 'no keeper was open' : `closed the keeper (pid ${closed}); the guest keeps running`)
    return 0
  }
  machine.running()
  const open = machine.keeper.pid()
  if (open !== null) {
    say(`the keeper is already open (pid ${open}; log ${machine.keeper.log})`)
    return 0
  }
  say(`the keeper (acdev-vm keep, pid ${await machine.keeper.open(machine.acdevVm(), machine.env)}) watches the guest; log ${machine.keeper.log}`)
  return 0
}

const STOPPED: Readonly<Record<Stopped, string>> = {
  'not running': 'not running',
  devd: 'powered off: acdevd ran systemctl poweroff',
  agent: 'powered off by the guest agent (acdevd did not answer or could not run systemctl poweroff)',
  acpi: 'powered off by the ACPI power button (neither acdevd nor the guest agent did it)',
  killed: 'the guest did not power off: killed qemu (SIGTERM)',
}

const HANDLERS: Readonly<Record<string, Handler>> = {
  async fetch(machine, rest, flags) {
    count('fetch', rest, 0, 0, 'no arguments')
    if (flags.has('from-iso') && flags.has('qcow2')) throw new Error('vm fetch: --from-iso or --qcow2, not both')
    console.log(await machine.fetch(say, flags.has('from-iso') ? 'iso' : flags.has('qcow2') ? 'qcow2' : 'newest'))
    return 0
  },
  start,
  async stop(machine, rest) {
    count('stop', rest, 0, 0, 'no arguments')
    say(STOPPED[await machine.stop(say)])
    return 0
  },
  status,
  async wait(machine, rest) {
    count('wait', rest, 0, 1, 'at most SECONDS')
    const wait = seconds(rest[0])
    const ready = await machine.ready(wait, say)
    if (!ready) say(machine.notReadyLine(wait))
    return ready ? 0 : 1
  },
  async screenshot(machine, rest, flags) {
    count('screenshot', rest, 1, 1, 'FILE.png')
    console.log(await machine.screenshot(rest[0]!, whole('output', flags.get('output'), 0, Machine.MAX_OUTPUTS - 1, 0)))
    return 0
  },
  async login(machine, rest, flags) {
    count('login', rest, 0, 1, '[USER]')
    machine.running()
    console.log(await loginGuest(machine.devd(), rest[0] ?? LOGIN_USER, guestPassword(flags.get('password'))))
    return 0
  },
  async smoke(machine, rest, flags) {
    count('smoke', rest, 0, 0, 'no arguments')
    const password = guestPassword(flags.get('password'))
    const since = new Date()
    const root = Evidence.DEFAULT_ROOT
    const result = await Smoke.smoke({
      ready: (wait) => machine.ready(wait, say),
      attach: () => Acde.attachGuest(machine),
      login: () => loginGuest(machine.devd(), LOGIN_USER, password),
      loginCode: (error) => (error instanceof LoginRefused ? error.code : null),
      evidence: async (label, error) => {
        const acde = await Acde.attachGuest(machine).catch(() => null)
        try {
          const capture = { root, label, since, error, ...guestCapture(machine), timeline: acde ? Timeline.since(acde) : null }
          return Evidence.summary(await Evidence.keep(acde, capture))
        } finally {
          await acde?.close()
        }
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      say: (line) => console.log(line),
    })
    const taken = ((Date.now() - since.getTime()) / 1000).toFixed(1)
    if (result.evidence) say(result.evidence)
    console.log(result.ok ? `smoke passed in ${taken} s` : `smoke failed after ${taken} s`)
    return result.ok ? 0 : 1
  },
  async run(machine, rest, flags) {
    count('run', rest, 1, Infinity, 'a command')
    machine.running()
    const argv = ['/bin/sh', '-c', rest.join(' ')]
    if (flags.has('detach')) {
      const { pid, log } = await machine.devd().detach(argv)
      console.log(pid)
      say(`running in the background as process group ${pid}; its output goes to guest:${log} (acde vm logs ${pid} --follow, acde vm kill ${pid})`)
      return 0
    }
    return machine.devd().run(argv, {
      stdout: (chunk) => process.stdout.write(chunk),
      stderr: (chunk) => process.stderr.write(chunk),
    })
  },
  shell,
  logs,
  dev,
  async kill(machine, rest, flags) {
    count('kill', rest, 1, 1, 'PID')
    machine.running()
    const pid = Number(rest[0])
    if (!Number.isInteger(pid) || pid <= 0) throw new Error(`vm kill: ${rest[0]} is not a process id`)
    await machine.devd().kill(pid, flags.has('force'))
    say(`stopped process group ${pid}`)
    return 0
  },
  async push(machine, rest) {
    count('push', rest, 1, 2, 'LOCAL [REMOTE]')
    say(`${rest[0]} -> guest:${await machine.push(rest[0]!, rest[1])}`)
    return 0
  },
  async provision(machine, rest, flags) {
    count('provision', rest, 0, 0, 'no arguments')
    const sources = provisionSources(flags)
    machine.running()
    const options = provisionOptions(flags)
    await useHost(machine, flags)
    const guest = guestBuild(machine, flags)
    say(`the package carries ${guest.said} (${guest.path})`)
    const binaries = { guest: guest.path }
    const build = { version: Versions.acde(), arch: machine.guest, builddate: Math.floor(Date.now() / 1000) }
    const stage = stageProvision(sources, guestHardware(flags), { binaries, build })
    try {
      const devd = machine.devd()
      await devd.run(['/bin/rm', '-rf', PROVISION_DIR])
      await machine.push(stage, PROVISION_DIR)
      const argv = ['/bin/bash', `${PROVISION_DIR}/provision.sh`, options.user, options.password, options.restart ? '1' : '0']
      return await devd.run(argv, { stdout: (chunk) => process.stdout.write(chunk), stderr: (chunk) => process.stderr.write(chunk) })
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  },
  async pull(machine, rest) {
    count('pull', rest, 1, 2, 'REMOTE [LOCAL]')
    const { target, files } = await machine.pull(rest[0]!, rest[1])
    say(`guest:${rest[0]} -> ${target} (${files} file${files === 1 ? '' : 's'})`)
    return 0
  },
  async view(machine, rest, flags) {
    count('view', rest, 0, 0, 'no arguments')
    if (flags.has('close')) {
      const closed = await machine.viewer.close()
      say(closed === null ? 'acdevtool view was not open' : `closed acdevtool view (pid ${closed}); the guest keeps running`)
      return 0
    }
    say(`acdevtool view shows the guest (pid ${await machine.view()}; log ${machine.logs}/viewer.log)`)
    return 0
  },
  keep,
  async mount(machine, rest) {
    count('mount', rest, 0, 0, 'no arguments')
    say(`guest:${Machine.SHARE} is ${await machine.mount()}`)
    return 0
  },
  async usb(machine, rest, flags) {
    const [action, ...more] = rest
    if (action === 'add') {
      count('usb add', more, 1, 1, 'IMAGE [--size SIZE]')
      const stick = await machine.usb().add(more[0]!, Usb.size(flags.get('size')))
      say(`${stick.image} is plugged in as ${stick.id} (a USB stick on the guest's xHCI controller)`)
      return 0
    }
    if (action === 'remove') {
      count('usb remove', more, 0, 1, '[IMAGE or ID]')
      const stick = await machine.usb().remove(more[0])
      say(`${stick.id} (${stick.image}) is unplugged`)
      return 0
    }
    if (action === 'list' || action === undefined) {
      for (const stick of machine.usb().list()) console.log(`${stick.id}\t${stick.image}`)
      return 0
    }
    throw new Error(`vm usb: ${action}: add, remove or list (acde vm --help)`)
  },
  async wake(machine, rest) {
    count('wake', rest, 0, 0, 'no arguments')
    await machine.wake()
    say('sent the wake-up (QMP system_wakeup); a guest that is not asleep ignores it')
    return 0
  },
  async console(machine, rest) {
    count('console', rest, 0, 0, 'no arguments')
    for (const entry of await machine.console()) console.log(entry)
    say('from the next boot the guest kernel logs to the serial port too')
    return 0
  },
}

const RECORDS_HOST: ReadonlySet<string> = new Set(['start', 'provision'])

const ONLY: Readonly<Record<string, readonly string[]>> = {
  arch: ['start', 'fetch'],
  cpus: ['start'],
  memory: ['start'],
  transport: ['start'],
  dist: ['fetch'],
  password: ['provision', 'login', 'smoke'],
}

export function vmSettings(sub: string, flags: Flags): VmSettings {
  for (const [flag, subs] of Object.entries(ONLY)) {
    if (flags.has(flag) && !subs.includes(sub)) throw new Error(`vm ${sub}: --${flag} is for vm ${subs.join(', ')} (acde vm --help)`)
  }
  const memory = flags.get('memory')
  if (memory !== undefined && !/^[1-9][0-9]*[MG]?$/.test(memory)) {
    throw new Error(`vm: --memory ${memory}: the guest's memory, like 8G or 4096M (default ${Machine.MEMORY})`)
  }
  const transport = flags.get('transport')
  if (transport !== undefined && !(LINKS as readonly string[]).includes(transport)) throw new Error(`vm: --transport ${transport}: ${LINKS.join(', ')}`)
  const dist = flags.get('dist')
  if (dist !== undefined && !/^https?:\/\/[^\s/]+/.test(dist)) {
    throw new Error(`vm: --dist ${dist}: the http(s) URL of a Dopame OS release folder (default ${Machine.DIST})`)
  }
  return {
    ...(flags.has('vm-dir') && { dir: flags.get('vm-dir')! }),
    ...(flags.has('arch') && { arch: guestOf(flags.get('arch')!) }),
    ...(flags.has('cpus') && { cpus: whole('cpus', flags.get('cpus'), 1, 1024, Machine.CPUS) }),
    ...(memory !== undefined && { memory }),
    ...(transport !== undefined && { transport: transport as Link['kind'] }),
    ...(dist !== undefined && { dist }),
  }
}

export async function runVm(args: readonly string[], flags: Flags, machine?: Machine): Promise<number> {
  const [sub = '', ...rest] = args
  const handler = Object.hasOwn(HANDLERS, sub) ? HANDLERS[sub]! : null
  if (!handler) {
    throw new Error(`vm: ${sub ? `unknown subcommand ${JSON.stringify(sub)}` : 'a subcommand'}: `
      + `${Object.keys(HANDLERS).join(', ')} (acde vm --help)`)
  }
  const settings = vmSettings(sub, flags)
  const target = machine ?? new Machine(settings)
  if (flags.has('acdev-vm') && !RECORDS_HOST.has(sub)) target.useHost(await Binaries.require('acdev-vm', flags.get('acdev-vm')), false)
  return await handler(target, rest, flags)
}
