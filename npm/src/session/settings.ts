import { resolve } from 'node:path'
import type { BundlerName } from '../build/bundler.ts'

export interface Setting {
  readonly flag: string
  readonly value?: string
  readonly about: string
  readonly expect?: (value: string) => string | null
  readonly path?: boolean
  readonly repeats?: boolean
}

export interface Given {
  readonly flags: ReadonlyMap<string, string>
  readonly lists: ReadonlyMap<string, readonly string[]>
}

export interface Building {
  readonly bundler?: BundlerName
  readonly loadAddons?: boolean
}

const number = (ok: (n: number) => boolean, expected: string) => (value: string) =>
  value.trim() !== '' && Number.isFinite(Number(value)) && ok(Number(value)) ? null : expected
const oneOf = (...values: string[]) => (value: string) => (values.includes(value) ? null : values.join(' or '))

export class Settings {
  static readonly RUNTIME: readonly Setting[] = [
    { flag: 'package-dir', value: 'DIR', path: true, repeats: true, about: 'Another package directory acdev-win loads after the builds (an installed desktop or app); repeat it for more' },
    { flag: 'size', value: 'WxH', expect: (v) => (/^\d+x\d+$/.test(v) ? null : 'a screen size such as 1280x800'), about: 'The screen size in CSS pixels' },
    { flag: 'scale', value: 'N', expect: number((n) => n >= 0.5 && n <= 4, 'a scale from 0.5 to 4'), about: 'The scale factor when headless (0.5 to 4)' },
    { flag: 'storage', value: 'DIR', path: true, about: 'Where web storage (localStorage, IndexedDB, cookies) lives (default: the user\'s data directory)' },
    { flag: 'memory-storage', about: 'Keep web storage in memory only: every session starts empty, and the shared places are temporary folders' },
    { flag: 'color-scheme', value: 'light|dark', expect: oneOf('light', 'dark'), about: 'The color scheme pages see' },
    { flag: 'frame-style', value: 'mac|windows', expect: oneOf('mac', 'windows'), about: 'The title bar style (default: windows on Windows, else mac)' },
    { flag: 'null-audio', about: 'No sound' },
    { flag: 'fake-capture', about: 'A fake camera and microphone (Fake camera, Fake microphone) in place of the system\'s, for getUserMedia()' },
    { flag: 'hud', about: 'The frame meter is on from the start' },
    { flag: 'no-vsync', about: 'Do not wait for the display\'s refresh (macOS)' },
    { flag: 'host-dump', value: 'DIR', path: true, about: 'Write the composited frames to DIR' },
    { flag: 'host-fault', value: 'FAULT[:MS]', about: 'Inject a compositor fault, such as a lost GPU device, for testing recovery' },
    { flag: 'gpu-cache-dir', value: 'DIR', path: true, about: 'Where the GPU pipeline cache lives' },
    { flag: 'no-code-cache', about: 'Do not keep compiled JavaScript between runs' },
    { flag: 'code-cache-dir', value: 'DIR', path: true, about: 'Where compiled JavaScript is kept' },
    { flag: 'paint-verify', about: 'Check every painted frame (rendering diagnostics)' },
    { flag: 'canvas-max-commands', value: 'N', expect: number((n) => Number.isInteger(n) && n >= 0, 'a whole number'), about: 'At most N canvas commands per frame (rendering diagnostics)' },
    { flag: 'web-fps', value: 'N', expect: number((n) => n > 0, 'more than 0'), about: 'Draw the pages at N frames a second (rendering diagnostics)' },
    { flag: 'profile-dir', value: 'DIR', path: true, about: 'Write V8 sampling profiles of the pages to DIR' },
    { flag: 'profile-seconds', value: 'N', expect: number((n) => Number.isInteger(n) && n > 0, 'a whole number above 0'), about: 'How long each profile samples' },
    { flag: 'debug-dir', value: 'DIR', path: true, about: 'The directory the pages\' debug service serves' },
    { flag: 'js-dir', value: 'DIR', path: true, about: 'A debug acdev-win reads its built-in JavaScript from DIR' },
  ]

  static readonly BUILD: readonly Setting[] = [
    { flag: 'bundler', value: 'vite|bun', expect: oneOf('vite', 'bun'), about: 'The bundler (default: bun when acde runs on Bun, else vite)' },
    { flag: 'load-addons', about: 'Electron apps: also load each native addon once in the runtime, which catches a missing system library' },
  ]

  static readonly FIXED_BY_TEST: readonly string[] = ['size', 'color-scheme', 'storage', 'memory-storage']
  static readonly TEST: readonly Setting[] = Settings.RUNTIME.filter((s) => !Settings.FIXED_BY_TEST.includes(s.flag))

  static building(command: string, given: Given): Building {
    Settings.argv(command, Settings.BUILD, given)
    const bundler = given.flags.get('bundler') as BundlerName | undefined
    return { ...(bundler !== undefined && { bundler }), ...(given.flags.has('load-addons') && { loadAddons: true }) }
  }

  static flags(table: readonly Setting[]): string[] {
    return table.filter((s) => s.value !== undefined).map((s) => s.flag)
  }

  static switches(table: readonly Setting[]): string[] {
    return table.filter((s) => s.value === undefined).map((s) => s.flag)
  }

  static repeats(table: readonly Setting[]): string[] {
    return table.filter((s) => s.repeats).map((s) => s.flag)
  }

  static usage(setting: Setting): string {
    return `--${setting.flag}${setting.value === undefined ? '' : ` ${setting.value}`}`
  }

  static argv(command: string, table: readonly Setting[], given: Given, cwd = process.cwd()): string[] {
    if (given.flags.has('storage') && given.flags.has('memory-storage'))
      throw new Error(`${command}: --storage or --memory-storage, not both (acde ${command} --help)`)
    const argv: string[] = []
    for (const setting of table) {
      const values = setting.repeats ? (given.lists.get(setting.flag) ?? []) : given.flags.has(setting.flag) ? [given.flags.get(setting.flag)!] : []
      for (const value of values) {
        if (setting.value === undefined) {
          argv.push(`--${setting.flag}`)
          continue
        }
        const wrong = value === '' ? `${setting.value}, not empty` : (setting.expect?.(value) ?? null)
        if (wrong) throw new Error(`${command}: --${setting.flag} ${value}: ${wrong} (acde ${command} --help)`)
        argv.push(`--${setting.flag}`, setting.path ? resolve(cwd, value) : value)
      }
    }
    return argv
  }
}
