export interface SmokeWeb {
  readonly name: string
  readonly stalled?: boolean
}

export interface SmokeScene {
  webList(): Promise<{ readonly webs: readonly SmokeWeb[] }>
  evaluate(web: string, code: string): Promise<unknown>
  close(): Promise<void>
}

export interface SmokeDeps {
  ready(seconds: number): Promise<boolean>
  attach(): Promise<SmokeScene>
  login(): Promise<string>
  loginCode(error: unknown): number | null
  evidence(label: string, error: string): Promise<string>
  sleep(ms: number): Promise<void>
  now(): number
  say(line: string): void
  readonly pageMs?: number
}

export interface Step {
  readonly name: string
  readonly ok: boolean | null
  readonly ms: number
  readonly text: string
}

export interface SmokeResult {
  readonly ok: boolean
  readonly steps: readonly Step[]
  readonly evidence: string | null
}

export const LIMITS = {
  guestS: 60, greeterMs: 45_000, desktopMs: 60_000, pageMs: 5_000, pollMs: 1_000, retryMs: 3_000, quietMs: 3_000, pagesMs: 20_000,
} as const
export const GREETER = 'greeter'
export const DESKTOP = 'desktop'
const TURNED_DOWN = 1
const NO_LOGIN_PAGE = 3

class Failed extends Error {}

export async function smoke(deps: SmokeDeps): Promise<SmokeResult> {
  const steps: Step[] = []
  const step = async (name: string, run: () => Promise<{ ok: boolean | null; text: string }>) => {
    const started = deps.now()
    const done = await run().catch((error: unknown) => ({ ok: false, text: error instanceof Error ? error.message : String(error) }))
    const taken = { name, ms: deps.now() - started, ...done }
    steps.push(taken)
    deps.say(line(taken))
    if (taken.ok === false) throw new Failed(`${name}: ${taken.text}`)
  }
  try {
    await step('guest', async () => (await deps.ready(LIMITS.guestS))
      ? { ok: true, text: 'acdevd answers' }
      : { ok: false, text: `acdevd did not answer within ${LIMITS.guestS} s (acdev vm start first)` })
    const before = await until(deps, LIMITS.greeterMs, async (scene) => {
      const { webs } = await scene.webList()
      const greeter = webs.find((w) => w.name === GREETER)
      if (greeter && !greeter.stalled && (await answers(scene, GREETER, deps))) return 'greeter'
      if (!greeter && webs.some((w) => w.name === DESKTOP && !w.stalled)) return 'session'
      return null
    })
    if (before === 'session') {
      const skipped = 'someone is already logged in (restart the guest to check the login page and logging in)'
      for (const name of ['login page', 'login']) {
        const left = { name, ok: null, ms: 0, text: skipped }
        steps.push(left)
        deps.say(line(left))
      }
    } else {
      await step('login page', async () => before === 'greeter'
        ? { ok: true, text: 'the greeter page answers' }
        : { ok: false, text: `no answering greeter page within ${LIMITS.greeterMs / 1000} s` })
      await step('login', () => login(deps))
    }
    await step('desktop', async () => {
      const ready = await until(deps, LIMITS.desktopMs, async (scene) => {
        const { webs } = await scene.webList()
        if (!webs.some((w) => w.name === DESKTOP && !w.stalled)) return null
        return (await scene.evaluate(DESKTOP, 'document.readyState').catch(() => null)) === 'complete' ? 'ready' : null
      })
      if (ready) return { ok: true, text: 'the desktop page has loaded and answers' }
      return { ok: false, text: `the desktop page was not ready within ${LIMITS.desktopMs / 1000} s` }
    })
    await step('pages', () => pages(deps))
    return { ok: true, steps, evidence: null }
  } catch (error) {
    if (!(error instanceof Failed)) throw error
    const label = `smoke-${steps.at(-1)?.name.replace(/\s+/g, '-') ?? 'start'}`
    const kept = await deps.evidence(label, error.message).catch((why: Error) => `no evidence: ${why.message}`)
    return { ok: false, steps, evidence: kept }
  }
}

async function login(deps: SmokeDeps): Promise<{ ok: boolean; text: string }> {
  try {
    return { ok: true, text: await deps.login() }
  } catch (first) {
    if (deps.loginCode(first) !== TURNED_DOWN) throw first
    await deps.sleep(LIMITS.retryMs)
    try {
      const said = await deps.login()
      return { ok: true, text: `${said} (the first try was turned down and the second went in: the known first login after a guest restart)` }
    } catch (second) {
      const code = deps.loginCode(second)
      const why = second instanceof Error ? second.message : String(second)
      return { ok: false, text: code === NO_LOGIN_PAGE ? why : `turned down twice: ${why}` }
    }
  }
}

async function settled(deps: SmokeDeps): Promise<readonly SmokeWeb[]> {
  const end = deps.now() + LIMITS.pagesMs
  let names = ''
  let since = deps.now()
  let webs: readonly SmokeWeb[] = []
  for (;;) {
    const scene = await deps.attach().catch(() => null)
    const listed = scene ? await scene.webList().catch(() => null) : null
    await scene?.close().catch(() => undefined)
    if (listed) {
      const now = listed.webs.map((w) => w.name).sort().join('\n')
      if (now !== names) [names, since] = [now, deps.now()]
      webs = listed.webs
    }
    if (deps.now() - since >= LIMITS.quietMs || deps.now() >= end) return webs
    await deps.sleep(LIMITS.pollMs)
  }
}

async function pages(deps: SmokeDeps): Promise<{ ok: boolean; text: string }> {
  await settled(deps)
  const scene = await deps.attach()
  try {
    const { webs } = await scene.webList()
    const checked = await Promise.all(webs.map(async (web) => ({ web: web.name, ok: !web.stalled && (await answers(scene, web.name, deps)) })))
    const silent = checked.filter((c) => !c.ok).map((c) => c.web)
    const named = checked.map((c) => c.web).join(', ')
    return silent.length
      ? { ok: false, text: `not answering: ${silent.join(', ')} (of ${named})` }
      : { ok: true, text: `${checked.length} pages answer: ${named}` }
  } finally {
    await scene.close().catch(() => undefined)
  }
}

async function answers(scene: SmokeScene, web: string, deps: SmokeDeps): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, deps.pageMs ?? LIMITS.pageMs, false)
  })
  try {
    return await Promise.race([scene.evaluate(web, '1').then((value) => value === 1, () => false), late])
  } finally {
    clearTimeout(timer)
  }
}

async function until<T>(deps: SmokeDeps, ms: number, look: (scene: SmokeScene) => Promise<T | null>): Promise<T | null> {
  const end = deps.now() + ms
  while (deps.now() < end) {
    const scene = await deps.attach().catch(() => null)
    const seen = scene ? await look(scene).catch(() => null) : null
    await scene?.close().catch(() => undefined)
    if (seen !== null) return seen
    await deps.sleep(LIMITS.pollMs)
  }
  return null
}

export function line(step: Step): string {
  const mark = step.ok === null ? 'skip' : step.ok ? 'ok' : 'FAIL'
  return `${mark.padEnd(4)} ${step.name} (${(step.ms / 1000).toFixed(1)} s): ${step.text}`
}
