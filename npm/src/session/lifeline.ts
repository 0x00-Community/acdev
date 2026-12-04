import type { Env } from './sockets.ts'

export const PARENT_POLL_MS = 1_000
export const PARENT_GRACE_MS = 3_000

export interface Lifeline {
  readonly parent: () => number
  readonly pid: number
  readonly kill: (pid: number, signal: NodeJS.Signals) => void
  readonly warn: (line: string) => void
  readonly every: (run: () => void, ms: number) => { unref(): unknown }
  readonly stop: (timer: { unref(): unknown }) => void
  readonly after: (run: () => void, ms: number) => { unref(): unknown }
}

const own: Lifeline = {
  parent: () => process.ppid,
  pid: process.pid,
  kill: (pid, signal) => void process.kill(pid, signal),
  warn: (line) => void process.stderr.write(line),
  every: (run, ms) => setInterval(run, ms),
  stop: (timer) => clearInterval(timer as ReturnType<typeof setInterval>),
  after: (run, ms) => setTimeout(run, ms),
}

function signalGroup(life: Lifeline, signal: NodeJS.Signals): void {
  try {
    life.kill(-life.pid, signal)
  } catch {
    try {
      life.kill(life.pid, signal)
    } catch {}
  }
}

export function watchParent(env: Env = process.env, platform: string = process.platform, life: Lifeline = own): boolean {
  if (platform === 'win32' || !env['ACDE_APP_ID']) return false
  const parent = life.parent()
  if (parent <= 1) return false
  const timer = life.every(() => {
    if (life.parent() === parent) return
    life.stop(timer)
    life.warn(`acdev: the runtime (pid ${parent}) is gone; ending this backend and the processes it started\n`)
    signalGroup(life, 'SIGTERM')
    life.after(() => signalGroup(life, 'SIGKILL'), PARENT_GRACE_MS).unref()
  }, PARENT_POLL_MS)
  timer.unref()
  return true
}
