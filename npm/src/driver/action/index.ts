import { randomUUID } from 'node:crypto'

export type ActionResult = { readonly ok: true; readonly output?: unknown } | { readonly error: { readonly code: string; readonly message: string } }

export type ActionAnswer = ActionResult & { readonly approved?: boolean; readonly untrusted?: boolean }

export type ActionUpdate = { readonly kind: 'pending' } | { readonly kind: 'progress'; readonly done: number; readonly text?: string }

export interface ActionOptions {
  readonly update?: (update: ActionUpdate) => void
  readonly signal?: AbortSignal
}

export interface ActionHost {
  readonly cancelWaitMs?: number
  readonly trace: { step<T>(title: string, run: () => Promise<T>): Promise<T> }
  request(body: Readonly<Record<string, unknown>>, update: (update: unknown) => void): Promise<unknown>
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function args(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined || text.trim() === '') return undefined
  let given: unknown
  try {
    given = JSON.parse(text)
  } catch (error) {
    throw new Error(`action: the arguments are not JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isObject(given)) throw new Error('action: the arguments are a JSON object, like {"format": "md"}')
  return given
}

export function updateOf(given: unknown): ActionUpdate | null {
  if (!isObject(given)) return null
  if (given['kind'] === 'pending') return { kind: 'pending' }
  if (given['kind'] !== 'progress' || typeof given['done'] !== 'number') return null
  return { kind: 'progress', done: given['done'], ...(typeof given['text'] === 'string' && { text: given['text'] }) }
}

export function answerOf(given: unknown): ActionAnswer {
  const flag = (key: 'approved' | 'untrusted') => (isObject(given) && typeof given[key] === 'boolean' ? { [key]: given[key] } : {})
  const approved = { ...flag('approved'), ...flag('untrusted') }
  if (isObject(given) && given['ok'] === true) return { ok: true, ...('output' in given && { output: given['output'] }), ...approved }
  const error = isObject(given) ? given['error'] : undefined
  if (isObject(error) && typeof error['code'] === 'string' && typeof error['message'] === 'string') {
    return { error: { code: error['code'], message: error['message'] }, ...approved }
  }
  return { error: { code: 'bad_result', message: `the session answered ${JSON.stringify(given)}` }, ...approved }
}

export function updateLine(update: ActionUpdate): string {
  if (update.kind === 'pending') return 'pending'
  const share = `${Math.round(Math.min(1, Math.max(0, update.done)) * 100)}%`
  return update.text ? `progress ${share} ${update.text}` : `progress ${share}`
}

export function failed(answer: ActionAnswer): boolean {
  return 'error' in answer
}

export const CANCEL_WAIT_MS = 40_000

export async function run(host: ActionHost, app: string, action: string, given: unknown, options: ActionOptions = {}): Promise<ActionAnswer> {
  const call = randomUUID()
  const body = { app, action, call, ...(given !== undefined && { args: given }) }
  const update = (raw: unknown) => {
    const known = updateOf(raw)
    if (known) options.update?.(known)
  }
  const asked = host.trace.step(`action(${JSON.stringify(app)}, ${JSON.stringify(action)})`, () => host.request(body, update))
  const waitMs = host.cancelWaitMs ?? CANCEL_WAIT_MS
  const unconfirmed = { error: { code: 'cancelled', message: `cancelled; the session did not answer within ${waitMs / 1000} s of the cancel` } }
  let timer: ReturnType<typeof setTimeout> | undefined
  let giveUp: (answer: unknown) => void = () => undefined
  const gaveUp = new Promise<unknown>((done) => {
    giveUp = done
  })
  const cancel = () => {
    void host.request({ cancel: call }, () => undefined).catch(() => undefined)
    timer = setTimeout(() => giveUp(unconfirmed), waitMs)
  }
  options.signal?.addEventListener('abort', cancel, { once: true })
  try {
    return answerOf(await Promise.race([asked, gaveUp]))
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', cancel)
  }
}
