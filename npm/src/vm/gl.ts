import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { join } from 'node:path'

export type Graphics = 'off' | 'virgl' | 'venus'

export type GraphicsAsked = 'auto' | Graphics

export const GRAPHICS: readonly GraphicsAsked[] = ['auto', 'venus', 'virgl', 'off']

export function graphicsAskedOf(text: string | undefined): GraphicsAsked {
  if (text === undefined || text === '') return 'auto'
  const found = GRAPHICS.find((graphics) => graphics === text)
  if (!found) throw new Error(`vm start: --3d ${text}: one of ${GRAPHICS.join(', ')}`)
  return found
}

export interface GlFacts {
  readonly asked: boolean | undefined
  readonly platform: string
  readonly vga: 'virtio' | 'std'
  readonly display: string
  readonly outputs: number
  readonly device: string
  readonly devices: () => readonly string[]
  readonly displays: () => readonly string[]
  readonly renderNode: () => boolean
  readonly wslg?: boolean
}

export interface GlChoice {
  readonly gl: boolean
  readonly note: string | null
}

export const HEADLESS_GL = '--headless with 3D: 3D rendered off screen (egl-headless); acdev vm screenshot cannot read it (QEMU has no '
  + 'surface for a GL scanout): use acdev screen --session vm -o FILE.png'

const OFF = (note: string): GlChoice => ({ gl: false, note })

export function glChoice(facts: GlFacts): GlChoice {
  if (facts.asked === false) return { gl: false, note: null }
  if (facts.vga === 'std') return facts.asked ? OFF('--vga std (the standard VGA) has no 3D') : { gl: false, note: null }
  if (facts.display === 'none' && facts.asked !== true) return { gl: false, note: null }
  if (facts.platform !== 'linux' && facts.platform !== 'win32') {
    return OFF(`acdev turns 3D on only on Linux and Windows hosts so far (QEMU's GL displays on ${facts.platform} are not wired up or tried)`)
  }
  if (facts.display === 'vnc') return OFF('--vnc has no GL display')
  if (facts.display === 'viewer') return OFF('--viewer (acdevtool view) shows no GL scanouts')
  if (facts.wslg && facts.display === 'gtk' && facts.asked !== true) {
    return OFF('on WSLg the GTK window with GL does not redraw what a resize adds (it stays black); --3d virgl turns 3D on anyway')
  }
  if (facts.display === 'none' && facts.outputs > 1) return OFF(`--headless with --outputs ${facts.outputs} uses the D-Bus display, without GL`)
  if (facts.platform === 'win32') {
    const windows = windowsGl(facts)
    if (windows) return OFF(windows)
  }
  if (!facts.devices().includes(facts.device)) return OFF(`this QEMU has no ${facts.device} device (qemu-system -device help)`)
  if (facts.platform === 'linux' && !facts.renderNode()) return OFF('no GPU render node here (/dev/dri/renderD*)')
  if (facts.display === 'none') return { gl: true, note: HEADLESS_GL }
  return { gl: true, note: null }
}

function windowsGl(facts: GlFacts): string | null {
  if (facts.display === 'none') return 'on Windows there is no off-screen 3D (egl-headless needs a Linux GPU render node)'
  if (facts.outputs > 1) return `--outputs ${facts.outputs}: 3D on Windows is QEMU's SDL window (sdl,gl=es), which shows only the first display`
  if (!facts.displays().includes('sdl')) return 'this QEMU has no SDL display (qemu-system -display help), which 3D on Windows needs (sdl,gl=es)'
  return null
}

export function qemuDevices(system: string): string[] {
  const listed = spawnSync(system, ['-device', 'help'], { encoding: 'utf8', timeout: 30_000 })
  return [...(listed.stdout ?? '').matchAll(/^name "([^"]+)"/gm)].map((found) => found[1]!)
}

export function renderNode(dir = '/dev/dri'): boolean {
  try {
    return readdirSync(dir).some((name) => name.startsWith('renderD'))
  } catch {
    return false
  }
}

export const GL_FAILED = /egl|opengl|virgl|render ?node|gbm|epoxy|gl=on/i

export interface Venus {
  readonly hostmem: string
  readonly honorGuestPat: boolean
}

export interface VenusFacts {
  readonly qemu: string | null
  readonly kernel: string
  readonly renderServer: () => RenderServer
}

export type RenderServer = { readonly path: string; readonly installed: boolean } | { readonly path: null; readonly why: string }

export interface VenusChoice {
  readonly venus: Venus | null
  readonly why: string
}

export const HOSTMEM = '4G'

const QEMU_VENUS = [9, 2] as const
const QEMU_GUEST_PAT = [11, 0] as const
const KERNEL_VENUS = [6, 13] as const

export function versionOf(text: string): readonly number[] | null {
  const found = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text)
  return found ? [Number(found[1]), Number(found[2]), Number(found[3] ?? 0)] : null
}

function atLeast(version: readonly number[], wanted: readonly number[]): boolean {
  for (const [i, part] of wanted.entries()) {
    const have = version[i] ?? 0
    if (have !== part) return have > part
  }
  return true
}

const VIRGL_ONLY = (why: string): VenusChoice => ({ venus: null, why })

export function venusChoice(facts: VenusFacts): VenusChoice {
  const qemu = facts.qemu === null ? null : versionOf(facts.qemu)
  if (qemu === null) return VIRGL_ONLY('qemu-system --version gives no version')
  if (!atLeast(qemu, QEMU_VENUS)) return VIRGL_ONLY(`QEMU ${facts.qemu} is older than ${QEMU_VENUS.join('.')}, the first with venus`)
  const kernel = versionOf(facts.kernel) ?? [0, 0]
  if (!atLeast(kernel, KERNEL_VENUS)) {
    return VIRGL_ONLY(`the host kernel ${facts.kernel} is older than ${KERNEL_VENUS.join('.')}, which venus needs to map GPU memory into the guest`)
  }
  const server = facts.renderServer()
  if (server.path === null) return VIRGL_ONLY(server.why)
  if (!server.installed) return VIRGL_ONLY(`virglrenderer runs venus in ${server.path}, which is not installed`)
  const venus = { hostmem: HOSTMEM, honorGuestPat: atLeast(qemu, QEMU_GUEST_PAT) }
  return { venus, why: `QEMU ${facts.qemu}, host kernel ${facts.kernel}, render server ${server.path}` }
}

export function qemuVersion(system: string): string | null {
  const ran = spawnSync(system, ['--version'], { encoding: 'utf8', timeout: 30_000 })
  return /version (\S+)/.exec(ran.stdout ?? '')?.[1] ?? null
}

export function libraryIn(listing: string): string | null {
  return /libvirglrenderer\.so\.1\b[^\n]*=>\s*(\/\S+)/.exec(listing)?.[1] ?? null
}

export function virglLibrary(system: string): string | null {
  for (const [file, ...args] of [['ldd', system], ['ldconfig', '-p']] as const) {
    const found = libraryIn(spawnSync(file, args, { encoding: 'utf8', timeout: 30_000 }).stdout ?? '')
    if (found !== null) return found
  }
  return null
}

export function renderServer(library: string | null, env: NodeJS.ProcessEnv, exists = existsSync): RenderServer {
  const given = env['RENDER_SERVER_EXEC_PATH']
  if (given) return { path: given, installed: exists(given) }
  if (library === null) return { path: null, why: 'no libvirglrenderer.so.1 found (ldd on QEMU, ldconfig -p)' }
  const path = /\/[\w.+/-]*\/virgl_render_server(?=\0)/.exec(readFileSync(library, 'latin1'))?.[0]
  if (path === undefined) return { path: null, why: `${library} is built without venus (no render server)` }
  return { path, installed: exists(path) }
}

interface Graphical {
  readonly gl?: boolean
  readonly venus?: Venus | null
}

export function graphicsOf(options: Graphical): Graphics {
  if (!options.gl) return 'off'
  return options.venus ? 'venus' : 'virgl'
}

export function firstLine(log: string, pattern: RegExp): string {
  return log.split(/\r?\n/).find((line) => pattern.test(line))?.trim() ?? log.trim()
}

export function lesserGraphics(asked: GraphicsAsked, options: Graphical, log: string): { graphics: Required<Graphical>; status: string } | null {
  if (asked !== 'auto' || !options.gl || !GL_FAILED.test(log)) return null
  const status = `3D: off: QEMU did not start 3D (${firstLine(log, GL_FAILED)}), so acdev started it again without 3D (--3d off)`
  return { graphics: { gl: false, venus: null }, status }
}

export interface Chosen extends Required<Graphical> {
  readonly status: string
}

const VIRGL = '3D: virgl (OpenGL), no venus (Vulkan) in the guest'

const VENUS_LINUX_ONLY: VenusChoice = { venus: null, why: 'QEMU forwards Vulkan (venus) only on Linux hosts' }

function resolved(asked: GraphicsAsked, choice: GlChoice, venus: () => VenusChoice): Chosen {
  if (!choice.gl) {
    if (asked === 'virgl' || asked === 'venus') throw new Error(`vm start: --3d ${asked}: ${choice.note}`)
    return { gl: false, venus: null, status: choice.note ? `3D: off: ${choice.note}` : '3D: off' }
  }
  if (asked === 'virgl') return { gl: true, venus: null, status: `${VIRGL}: --3d virgl` }
  const probed = venus()
  if (asked === 'venus') {
    if (!probed.venus) throw new Error(`vm start: --3d venus: ${probed.why}`)
    return { gl: true, venus: probed.venus, status: `3D: venus (Vulkan) and virgl (OpenGL): ${probed.why}` }
  }
  const why = probed.venus ? `only with --3d venus (this host has it: ${probed.why})` : probed.why
  return { gl: true, venus: null, status: `${VIRGL}: ${why}` }
}

export function chooseGraphics(
  asked: GraphicsAsked, gl: Omit<GlFacts, 'asked'>, venus: () => VenusFacts, say: (line: string) => void,
): Chosen {
  const choice = glChoice({ ...gl, asked: asked === 'auto' ? undefined : asked !== 'off' })
  const chosen = resolved(asked, choice, () => (gl.platform === 'linux' ? venusChoice(venus()) : VENUS_LINUX_ONLY))
  if (chosen.gl && choice.note) say(choice.note)
  if (chosen.status !== '3D: off') say(chosen.status)
  return chosen
}

export function hostVenus(system: string, env: NodeJS.ProcessEnv): VenusFacts {
  return { qemu: qemuVersion(system), kernel: release(), renderServer: () => renderServer(virglLibrary(system), env) }
}

export function noteGraphics(run: string, options: Graphical, status: string): void {
  writeFileSync(join(run, 'gl'), `${graphicsOf(options)}\n${status}\n`)
}

export function notedGraphics(run: string): { readonly graphics: string; readonly status: string } {
  const file = join(run, 'gl')
  const [graphics = 'off', status = ''] = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []
  return { graphics, status: status || '3D: unknown (the guest was started by an older acdev)' }
}
