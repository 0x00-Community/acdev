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

export const STOP_SECONDS = { orderly: 30, acpi: 10, ask: 15, kill: 5 } as const

export async function shutdown(ways: StopWays): Promise<Stopped> {
  const steps: readonly [Stopped, () => Promise<boolean>, number][] = [
    ['devd', ways.devd, STOP_SECONDS.orderly],
    ['agent', ways.agent, STOP_SECONDS.orderly],
    ['acpi', ways.acpi, STOP_SECONDS.acpi],
  ]
  const patience = ways.askSeconds ?? STOP_SECONDS.ask
  for (const [how, ask, seconds] of steps) {
    if (!(await within(ask(), patience))) continue
    if (await ways.exited(seconds)) return how
    if (how === 'devd' && ways.diagnose) await within(ways.diagnose().then(() => true), patience)
  }
  ways.kill(false)
  if (!(await ways.exited(STOP_SECONDS.kill))) ways.kill(true)
  return 'killed'
}

async function within(asked: Promise<boolean>, seconds: number): Promise<boolean> {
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
