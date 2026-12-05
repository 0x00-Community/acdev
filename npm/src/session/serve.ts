import type { Readable } from 'node:stream'
import type { Env } from './sockets.ts'

export interface ServeTarget {
  readonly kind: 'app' | 'desktop' | 'lock'
  readonly id: string
}

export interface ServeOptions {
  readonly target: ServeTarget | null
  readonly packageDirs?: readonly string[]
  readonly settings?: readonly string[]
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

export class Serve {
  static readonly CONTROL_FD = 3
  static readonly PROTOCOL = 1
  static readonly OURS = /^ACDEV?_/i

  static args(options: ServeOptions): string[] {
    const argv = ['serve', '--control-fd', String(Serve.CONTROL_FD)]
    if (options.target) argv.push(`--${options.target.kind}`, options.target.id)
    for (const dir of options.packageDirs ?? []) argv.push('--package-dir', dir)
    argv.push(...(options.settings ?? []))
    if (options.headless) argv.push('--headless')
    if (options.dev !== undefined) argv.push('--dev', options.dev)
    if (options.places !== undefined) argv.push('--places', options.places)
    if (options.backendRuntime !== undefined) argv.push('--backend-runtime', options.backendRuntime)
    if (options.inspectBackend !== undefined) argv.push('--inspect-backend', String(options.inspectBackend))
    return argv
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
