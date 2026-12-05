import { delimiter, isAbsolute } from 'node:path'
import type { Readable } from 'node:stream'
import type { Env } from './sockets.ts'

export interface ServeTarget {
  readonly kind: 'app' | 'desktop' | 'lock'
  readonly id: string
}

export interface ServeOptions {
  readonly target: ServeTarget | null
  readonly packageDirs?: readonly string[]
  readonly dev?: string
  readonly headless?: boolean
  readonly places?: string
  readonly backendRuntime?: 'bun' | 'node'
  readonly inspectBackend?: number
}

export interface ReadyRenderer {
  readonly computeShaders: boolean
  readonly storageBuffersPerStage: number
  readonly workgroupInvocations: number
}

export interface ReadyGpu {
  readonly name: string
  readonly backend: string
  readonly type: string
  readonly driver: string
  readonly driverInfo: string
  readonly vendor: number
  readonly device: number
  readonly cpu?: boolean
  readonly tier?: string | null
  readonly renderer?: ReadyRenderer
}

export interface Ready {
  readonly ready: true
  readonly pid: number
  readonly version: string
  readonly protocol: number
  readonly dev: string | null
  readonly cdp: number | null
  readonly headless: boolean
  readonly screen: { readonly width: number; readonly height: number; readonly scale: number }
  readonly gpu: ReadyGpu
}

export interface NotReady {
  readonly ready: false
  readonly pid?: number
  readonly error: string
}

type Bridge = (value: string) => readonly string[] | string

const number = (flag: string, ok: (n: number) => boolean, what: string): Bridge => (value) => {
  const n = Number(value.trim())
  return value.trim() !== '' && Number.isFinite(n) && ok(n) ? [flag, String(n)] : what
}
const folder = (flag: string): Bridge => (value) => (value ? [flag, value] : [])
const absolute = (flag: string): Bridge => (value) => (isAbsolute(value) ? [flag, value] : 'not an absolute folder')
const switched = (flag: string, on: (value: string) => boolean): Bridge => (value) => (on(value) ? [flag] : [])
const oneOf = (flag: string, values: readonly string[]): Bridge => (value) =>
  values.includes(value) ? [flag, value] : `neither ${values.join(' nor ')}`

export class Serve {
  static readonly CONTROL_FD = 3
  static readonly PROTOCOL = 1
  static readonly OURS = /^ACDEV?_/i

  static readonly FROM_ENV: Readonly<Record<string, Bridge>> = {
    ACDE_PATH: (value) => value.split(delimiter).filter(Boolean).flatMap((dir) => ['--package-dir', dir]),
    ACDE_HEADLESS: switched('--headless', (value) => value !== '' && value !== '0'),
    ACDE_SIZE: (value) => (/^\s*\d+\s*x\s*\d+\s*$/.test(value) ? ['--size', value.replace(/\s/g, '')] : 'not WxH'),
    ACDE_SCALE: number('--scale', (n) => n >= 0.5 && n <= 4, 'not a scale from 0.5 to 4'),
    ACDE_STORAGE: (value) => (value === '' ? ['--memory-storage'] : ['--storage', value]),
    ACDE_COLOR_SCHEME: oneOf('--color-scheme', ['light', 'dark']),
    ACDE_AUDIO: switched('--null-audio', (value) => value === 'null'),
    ACDE_CAPTURE: switched('--fake-capture', (value) => value === 'fake'),
    ACDE_FRAME_STYLE: oneOf('--frame-style', ['mac', 'windows']),
    ACDE_HUD: switched('--hud', (value) => value !== '' && value !== '0'),
    ACDE_NO_VSYNC: switched('--no-vsync', () => true),
    ACDE_HOST_DUMP: folder('--host-dump'),
    ACDE_HOST_FAULT: (value) => (value ? ['--host-fault', value] : []),
    ACDE_GPU_ALLOW_CPU: switched('--gpu-allow-cpu', (value) => value === '1'),
    ACDE_GPU_CACHE_DIR: absolute('--gpu-cache-dir'),
    ACDE_CODE_CACHE: switched('--no-code-cache', (value) => value === 'off' || value === '0'),
    ACDE_CODE_CACHE_DIR: absolute('--code-cache-dir'),
    ACDE_PAINT_VERIFY: switched('--paint-verify', (value) => value === '1'),
    ACDE_CANVAS_MAX_COMMANDS: number('--canvas-max-commands', (n) => Number.isInteger(n) && n >= 0, 'not a whole number'),
    ACDE_WEB_FPS: number('--web-fps', (n) => n > 0, 'not more than 0'),
    ACDE_PROFILE_DIR: folder('--profile-dir'),
    ACDE_PROFILE_SECONDS: number('--profile-seconds', (n) => Number.isInteger(n) && n > 0, 'not a whole number above 0'),
    ACDE_DEBUG_DIR: folder('--debug-dir'),
    ACDEV_JS_DIR: folder('--js-dir'),
  }

  static fromEnv(env: Env): { readonly args: string[]; readonly warnings: string[] } {
    const args: string[] = []
    const warnings: string[] = []
    for (const [name, bridge] of Object.entries(Serve.FROM_ENV)) {
      const value = env[name]
      if (value === undefined) continue
      const made = bridge(value)
      if (typeof made === 'string') warnings.push(`${name}=${value} is ${made}; left out`)
      else args.push(...made)
    }
    return { args, warnings }
  }

  static args(options: ServeOptions, env: Env = {}): { readonly argv: string[]; readonly warnings: string[] } {
    const argv = ['serve', '--control-fd', String(Serve.CONTROL_FD)]
    if (options.target) argv.push(`--${options.target.kind}`, options.target.id)
    for (const dir of options.packageDirs ?? []) argv.push('--package-dir', dir)
    const { args, warnings } = Serve.fromEnv(env)
    argv.push(...args)
    if (options.headless && !argv.includes('--headless')) argv.push('--headless')
    if (options.dev !== undefined) argv.push('--dev', options.dev)
    if (options.places !== undefined) argv.push('--places', options.places)
    if (options.backendRuntime !== undefined) argv.push('--backend-runtime', options.backendRuntime)
    if (options.inspectBackend !== undefined) argv.push('--inspect-backend', String(options.inspectBackend))
    return { argv, warnings }
  }

  static env(env: Env): NodeJS.ProcessEnv {
    const out: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(env)) if (value !== undefined && !Serve.OURS.test(key)) out[key] = value
    return out
  }

  static ready(control: Readable): Promise<Ready | NotReady | null> {
    return new Promise((resolve) => {
      let text = ''
      let done = false
      const finish = (value: Ready | NotReady | null) => {
        if (done) return
        done = true
        control.removeAllListeners('data')
        control.destroy()
        resolve(value)
      }
      control.setEncoding('utf8')
      control.on('data', (chunk: string) => {
        text += chunk
        const end = text.indexOf('\n')
        if (end >= 0) finish(Serve.parse(text.slice(0, end)))
      })
      control.once('end', () => finish(text.trim() ? Serve.parse(text) : null))
      control.once('close', () => finish(text.trim() ? Serve.parse(text) : null))
      control.once('error', () => finish(null))
    })
  }

  static parse(line: string): Ready | NotReady {
    let said: unknown
    try {
      said = JSON.parse(line)
    } catch {
      return { ready: false, error: `the control line is not JSON: ${line.slice(0, 200)}` }
    }
    if (typeof said !== 'object' || said === null || typeof (said as { ready?: unknown }).ready !== 'boolean') {
      return { ready: false, error: `the control line says no "ready": ${line.slice(0, 200)}` }
    }
    const message = said as Ready | NotReady
    if (!message.ready && typeof message.error !== 'string') return { ...message, error: 'not ready, and it does not say why' }
    return message
  }
}
