import { afterEach, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { Subprocess } from 'bun'
import { type Lifeline, PARENT_GRACE_MS, PARENT_POLL_MS, watchParent } from '../../src/session/lifeline.ts'
import { env, skipping, WINDOWS } from '../helpers.ts'

const LISTEN = join(import.meta.dir, '../../src/build/listen.ts')
const FIXTURES = join(import.meta.dir, '../fixtures/listen')
const leftovers: number[] = []

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

afterEach(() => {
  for (const pid of leftovers.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
})

interface Fake {
  readonly life: Lifeline
  readonly kills: [number, NodeJS.Signals][]
  readonly warned: string[]
  tick(): void
  grace(): void
  parent: number
}

function fake(parent: number): Fake {
  const kills: [number, NodeJS.Signals][] = []
  const warned: string[] = []
  let poll: (() => void) | null = null
  let late: (() => void) | null = null
  const timer = { unref: () => undefined }
  const state: Fake = {
    parent,
    kills,
    warned,
    tick: () => poll?.(),
    grace: () => late?.(),
    life: {
      parent: () => state.parent,
      pid: 4242,
      kill: (pid, signal) => void kills.push([pid, signal]),
      warn: (line) => void warned.push(line),
      every: (run, ms) => {
        expect(ms).toBe(PARENT_POLL_MS)
        poll = run
        return timer
      },
      stop: () => {
        poll = null
      },
      after: (run, ms) => {
        expect(ms).toBe(PARENT_GRACE_MS)
        late = run
        return timer
      },
    },
  }
  return state
}

describe('a backend ends when the runtime that started it is gone', () => {
  test('a new parent: SIGTERM to its process group, SIGKILL after the grace', () => {
    const f = fake(700)
    expect(watchParent({ ACDE_APP_ID: 'app' }, 'darwin', f.life)).toBe(true)
    f.tick()
    expect(f.kills).toEqual([])
    f.parent = 1
    f.tick()
    f.tick()
    expect(f.kills).toEqual([[-4242, 'SIGTERM']])
    expect(f.warned.join('')).toContain('the runtime (pid 700) is gone')
    f.grace()
    expect(f.kills).toEqual([
      [-4242, 'SIGTERM'],
      [-4242, 'SIGKILL'],
    ])
  })

  test('not started by a runtime, on Windows, or already orphaned: no watch', () => {
    expect(watchParent({}, 'darwin', fake(700).life)).toBe(false)
    expect(watchParent({ ACDE_APP_ID: 'app' }, 'win32', fake(700).life)).toBe(false)
    expect(watchParent({ ACDE_APP_ID: 'app' }, 'linux', fake(1).life)).toBe(false)
  })

  test.skipIf(skipping(WINDOWS, 'process groups are unix'))('the parent killed: the backend and its child exit', async () => {
    const parent: Subprocess<'ignore', 'pipe', 'pipe'> = Bun.spawn(
      [process.execPath, join(FIXTURES, 'orphaned-parent.ts'), LISTEN],
      { env: env({ ACDE_APP_ID: 'lifeline-test' }), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
    )
    leftovers.push(parent.pid)
    const reader = parent.stdout.getReader()
    const decoder = new TextDecoder()
    let text = ''
    const pids = () => [...text.matchAll(/^(backend|child) (\d+)$/gm)].map((m) => Number(m[2]))
    const deadline = Date.now() + 10_000
    while (pids().length < 2 && Date.now() < deadline) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    reader.releaseLock()
    const [backend, child] = pids()
    expect(backend).toBeGreaterThan(0)
    expect(child).toBeGreaterThan(0)
    leftovers.push(backend!, child!)
    expect(alive(backend!) && alive(child!)).toBe(true)
    parent.kill('SIGKILL')
    await parent.exited
    const gone = Date.now() + PARENT_POLL_MS * 2 + PARENT_GRACE_MS + 2_000
    while ((alive(backend!) || alive(child!)) && Date.now() < gone) await Bun.sleep(100)
    expect([alive(backend!), alive(child!)]).toEqual([false, false])
  }, 15_000)
})
