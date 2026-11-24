import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Format } from '../driver/format.ts'
import { slug } from '../paths.ts'
import type { ConsoleEntry, DevPage, QueryOptions, QueryResult, RequestEntry, Shot, Snapshot, SnapshotOptions, WebList } from '../driver/types.ts'
import type { StuckReport } from './guest.ts'
import * as Redact from './redact.ts'

export const BUDGET_MS = 30_000
export const ITEM_MS = 10_000
export const DEFAULT_ROOT = '.acde/evidence'
export const RECENT_S = 120
export const STUCK_MS = 45_000
export const STUCK_DIR = 'stuck'
const ENTRIES = 5000

export interface Scene {
  readonly closed: boolean
  screen(options: { readonly path?: string }): Promise<Shot>
  webList(): Promise<WebList>
  snapshot(options: SnapshotOptions): Promise<Snapshot>
  query(options: QueryOptions): Promise<QueryResult>
  console(options: { readonly limit: number }): Promise<DevPage<ConsoleEntry>>
  network(options: { readonly limit: number }): Promise<DevPage<RequestEntry>>
}

export interface Capture {
  readonly label: string
  readonly since: Date
  readonly error?: unknown
  readonly output?: string | null
  readonly journal?: ((since: Date) => Promise<string>) | null
  readonly timeline?: ((since: Date) => Promise<string>) | null
  readonly stuck?: ((wanted: readonly string[], seconds: number) => Promise<StuckReport>) | null
  readonly stuckOf?: readonly string[]
  readonly budgetMs?: number
  readonly now?: () => Date
}

export interface Item {
  readonly file: string
  readonly ok: boolean
  readonly late?: boolean
  readonly ms: number
  readonly error?: string
}

export interface Kept {
  readonly dir: string
  readonly items: readonly Item[]
}

type Step = readonly [file: string, write: (path: string) => Promise<void>]

export function stamp(at: Date): string {
  return at.toISOString().replace(/[-:]/g, '').replace(/\.(\d{3})Z$/, '.$1Z')
}

export function folder(root: string, label: string, at: Date): string {
  mkdirSync(root, { recursive: true })
  const base = join(root, `${stamp(at)}-${slug(label) || 'evidence'}`)
  for (let n = 1; ; n++) {
    const dir = n === 1 ? base : `${base}-${n}`
    try {
      mkdirSync(dir)
      return dir
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

export function since(given: string | undefined, now: Date): Date {
  if (given === undefined) return new Date(now.getTime() - RECENT_S * 1000)
  const ago = /^(\d+)(s|m)$/.exec(given)
  if (ago) return new Date(now.getTime() - Number(ago[1]) * (ago[2] === 'm' ? 60_000 : 1000))
  const epoch = /^@(\d+(?:\.\d+)?)$/.exec(given)
  if (epoch) return new Date(Number(epoch[1]) * 1000)
  const at = new Date(given)
  if (Number.isNaN(at.getTime())) throw new Error(`--since ${given}: @<unix seconds>, an ISO time, or <n>s / <n>m ago`)
  return at
}

function text(path: string, body: string): void {
  writeFileSync(path, body.endsWith('\n') || body === '' ? body : `${body}\n`)
}

function said(error: unknown): string {
  return error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : String(error)
}

function steps(scene: Scene | null, capture: Capture, tally: Redact.Tally): Step[] {
  const all = { limit: ENTRIES }
  const put = (path: string, body: string) => text(path, Redact.text(body, tally))
  let seen: Promise<Redact.Private> | null = null
  const privacy = () => {
    seen ??= Redact.gather(scene!)
    return seen
  }
  const plain: Step[] = [
    ...(capture.error !== undefined ? [['error.txt', async (p: string) => put(p, said(capture.error))] as const] : []),
    ...(capture.output ? [['output.log', async (p: string) => put(p, capture.output!)] as const] : []),
  ]
  const live = scene && !scene.closed
  const first: Step[] = live
    ? [
      ['webs.txt', async (p) => {
        const { webs, locked } = await scene.webList()
        put(p, Format.webs(webs, locked))
      }],
      ['snapshot.txt', async (p) => {
        const private_ = await privacy()
        put(p, Redact.snapshot(private_, tally))
        put(p.replace(/snapshot\.txt$/, 'windows.json'), JSON.stringify(private_.snapshot.windows, null, 2))
      }],
    ]
    : []
  const journal = capture.journal
  const guest: Step[] = journal ? [['journal.txt', async (p) => put(p, await journal(capture.since))]] : []
  const timeline = capture.timeline
  const merged: Step[] = timeline ? [['timeline.txt', async (p) => put(p, await timeline(capture.since))]] : []
  const rest: Step[] = live
    ? [
      ['console.txt', async (p) => put(p, (await scene.console(all)).entries.map(Format.console).join('\n'))],
      ['network.txt', async (p) => put(p, (await scene.network(all)).entries.map(Format.request).join('\n'))],
      ['screen.png', async (p) => {
        const [shot, private_] = await Promise.all([scene.screen({}), privacy()])
        writeFileSync(p, Redact.cover(shot.png, Redact.regions(private_, tally), private_.snapshot.windows))
      }],
    ]
    : []
  return [...plain, ...first, ...guest, ...merged, ...rest]
}

export function stuckFiles(report: StuckReport): { readonly file: string; readonly body: string }[] {
  const used = new Set<string>()
  const files = report.targets.map((target) => {
    const base = slug(target.pid === undefined ? target.name : `${target.name}-${target.pid}`) || 'page'
    let file = `${base}.txt`
    for (let n = 2; used.has(file); n++) file = `${base}-${n}.txt`
    used.add(file)
    return { file, body: target.text ?? `no process state: ${target.error ?? 'no pid'}` }
  })
  const rows = report.targets.map((target, i) => `${target.name}\t${target.pid ?? '-'}\t${files[i]!.file}${target.error ? `\t${target.error}` : ''}`)
  const index = rows.length ? rows.join('\n') : 'no page asked for and none marked not answering'
  return [{ file: 'index.txt', body: index }, ...files]
}

async function keepStuck(
  dir: string, stuck: NonNullable<Capture['stuck']>, wanted: readonly string[], tally: Redact.Tally,
): Promise<void> {
  mkdirSync(dir, { recursive: true })
  const report = await stuck(wanted, STUCK_MS / 1000 - 5)
  for (const { file, body } of stuckFiles(report)) text(join(dir, file), Redact.text(body, tally))
}

async function within(ms: number, work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('not saved: no answer within the time left for the evidence')), Math.max(0, ms))
  })
  work.catch(() => undefined)
  try {
    await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

export async function keep(scene: Scene | null, capture: Capture & { readonly root: string }): Promise<Kept> {
  const at = (capture.now ?? (() => new Date()))()
  return await write(scene, capture, folder(capture.root, capture.label, at), at)
}

export async function write(scene: Scene | null, capture: Capture, dir: string, at = new Date()): Promise<Kept> {
  mkdirSync(dir, { recursive: true })
  const items: Item[] = []
  const tally = new Redact.Tally()
  const take = async (file: string, limit: number, work: (path: string) => Promise<void>) => {
    const started = Date.now()
    try {
      await within(limit, work(join(dir, file)))
      items.push({ file, ok: true, ms: Date.now() - started })
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error)
      text(join(dir, `${file.replace(/\/$/, '')}.error.txt`), Redact.text(why, tally))
      items.push({ file, ok: false, ms: Date.now() - started, error: why })
    }
  }
  const stuck = capture.stuck
  if (stuck) await take(`${STUCK_DIR}/`, STUCK_MS, (path) => keepStuck(path, stuck, capture.stuckOf ?? [], tally))
  const until = Date.now() + (capture.budgetMs ?? BUDGET_MS)
  for (const [file, work] of steps(scene, capture, tally)) await take(file, Math.min(ITEM_MS, until - Date.now()), work)
  const written = items.map((item) => {
    if (item.ok || !present(join(dir, item.file))) return item
    rmSync(join(dir, `${item.file.replace(/\/$/, '')}.error.txt`), { force: true })
    return { file: item.file, ok: true, ms: item.ms, late: true }
  })
  text(join(dir, 'redacted.json'), JSON.stringify(tally.counts, null, 2))
  const manifest = { label: capture.label, at: at.toISOString(), since: capture.since.toISOString(), items: written }
  text(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  return { dir, items: written }
}

function present(path: string): boolean {
  if (!existsSync(path)) return false
  return !statSync(path).isDirectory() || readdirSync(path).length > 0
}

export function summary(kept: Kept): string {
  const saved = kept.items.filter((i) => i.ok).map((i) => (i.late ? `${i.file} (after its time ran out)` : i.file))
  const missed = kept.items.filter((i) => !i.ok).map((i) => `${i.file} (${i.error})`)
  return `saved ${saved.join(', ') || 'nothing'} in ${kept.dir}${missed.length ? `; not saved: ${missed.join('; ')}` : ''}`
}
