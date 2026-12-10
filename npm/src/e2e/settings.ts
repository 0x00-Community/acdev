import { appendFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Project } from '../app.ts'
import { CONFIGS } from '../configs.ts'
import { devOut, slug, up } from '../paths.ts'

export interface E2eSettings {
  readonly dirs: readonly string[]
  readonly desktop: string | null
  readonly headless: boolean
  readonly results: string
  readonly file: string | null
  readonly timeout: number
  readonly trace: boolean
  readonly update: boolean
  readonly retries: number
  readonly video: VideoMode
  readonly out: string
  readonly guest: E2eGuest | null
  readonly acdevWin: string | null
  readonly dev: readonly string[]
}

export type VideoMode = 'off' | 'on' | 'failed'

export interface E2eGuest {
  readonly home: string
  readonly vmDir: string
}

export interface E2eGiven {
  readonly settings: E2eSettings
  readonly marks: string | null
  readonly pattern: string | null
}

export class E2e {
  static readonly KEY = Symbol.for('acde.test')
  static readonly TIMEOUT_MS = 60_000
  static readonly SIZE = '1280x800'

  static build(project: string, slot = 0): string {
    return join(devOut(project), slot === 0 ? 'test' : `test-${slot + 1}`)
  }

  static preload(given: E2eGiven): string {
    return `globalThis[Symbol.for('acde.test')] = ${JSON.stringify(given)}\n`
  }

  static given(): E2eGiven | null {
    return ((globalThis as Record<symbol, unknown>)[E2e.KEY] as E2eGiven | undefined) ?? null
  }

  static read(given: E2eGiven | null = E2e.given(), cwd = process.cwd()): E2eSettings {
    if (given) return given.settings
    const dir = E2e.project(cwd) ?? cwd
    return {
      dirs: [dir],
      desktop: null,
      headless: true,
      results: join(dir, '.acde', 'test-results'),
      file: null,
      timeout: E2e.TIMEOUT_MS,
      trace: false,
      update: false,
      retries: 0,
      video: 'off',
      out: E2e.build(dir),
      guest: null,
      acdevWin: null,
      dev: [],
    }
  }

  static mark(kind: 'registered' | 'ran', name: string, given: E2eGiven | null = E2e.given()): void {
    if (!given?.marks) return
    const selected = kind === 'registered' && E2e.selects(given.pattern ?? undefined, name)
    appendFileSync(given.marks, selected ? 'registered\nselected\n' : `${kind}\n`)
  }

  static selects(pattern: string | undefined, name: string): boolean {
    if (!pattern) return true
    try {
      return new RegExp(pattern).test(name)
    } catch {
      return true
    }
  }

  static unselected(marks: string): boolean {
    const lines = existsSync(marks) ? readFileSync(marks, 'utf8').split('\n') : []
    const count = (kind: string) => lines.filter((line) => line === kind).length
    return count('registered') > 0 && count('selected') === 0 && count('ran') === 0
  }

  static appOf(dir: string): string | null {
    try {
      const project = new Project(dir)
      return project.config.type === 'app' ? project.id : null
    } catch {
      return null
    }
  }

  static project(from: string): string | null {
    const holds = (dir: string) =>
      existsSync(dir) && statSync(dir).isDirectory() && CONFIGS.some((name) => existsSync(join(dir, name)))
    return up(resolve(from), (dir) => holds(dir) && dir)
  }

  static slug(text: string): string {
    return slug(text).slice(0, 80) || 'test'
  }
}
