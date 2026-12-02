import { describe, expect, test } from '../native/suite.mjs'
import { smoke, type SmokeDeps, type SmokeWeb } from '../../src/vm/smoke/index.ts'

interface Guest {
  ready?: boolean
  logins?: (number | null)[]
  before: SmokeWeb[]
  after: SmokeWeb[]
  silent?: string[]
}

function fake(guest: Guest) {
  let clock = 0
  let logged = false
  const logins = [...(guest.logins ?? [null])]
  const kept: string[] = []
  const deps: SmokeDeps = {
    ready: async () => guest.ready ?? true,
    attach: async () => ({
      webList: async () => ({ webs: logged ? guest.after : guest.before }),
      evaluate: async (web, code) => {
        if (guest.silent?.includes(web)) return new Promise(() => {})
        return code === 'document.readyState' ? 'complete' : 1
      },
      close: async () => {},
    }),
    login: async () => {
      const code = logins.shift() ?? null
      if (code !== null) throw Object.assign(new Error(`refused ${code}`), { code })
      logged = true
      return 'logged in: tester'
    },
    loginCode: (error) => (error as { code?: number }).code ?? null,
    evidence: async (label) => {
      kept.push(label)
      return `kept ${label}`
    },
    sleep: async (ms) => {
      clock += ms
    },
    now: () => clock,
    say: () => {},
    pageMs: 20,
  }
  return { deps, kept }
}

const GREETER = [{ name: 'greeter' }]
const SESSION = [{ name: 'desktop' }, { name: 'files' }]

describe('acdev vm smoke', () => {
  test('passes through the login page, the login, the desktop and every page', async () => {
    const { deps } = fake({ before: GREETER, after: SESSION })
    const result = await smoke(deps)
    expect(result.ok).toBe(true)
    expect(result.steps.map((s) => [s.name, s.ok])).toEqual([['guest', true], ['login page', true], ['login', true], ['desktop', true], ['pages', true]])
  })

  test('a first login turned down and a second that goes in is the known issue, not a failure', async () => {
    const { deps } = fake({ before: GREETER, after: SESSION, logins: [1, null] })
    const result = await smoke(deps)
    expect(result.ok).toBe(true)
    expect(result.steps.find((s) => s.name === 'login')!.text).toContain('known first login after a guest restart')
  })

  test('a login turned down twice fails and keeps evidence', async () => {
    const { deps, kept } = fake({ before: GREETER, after: SESSION, logins: [1, 1] })
    const result = await smoke(deps)
    expect([result.ok, kept]).toEqual([false, ['smoke-login']])
    expect(result.steps.at(-1)!.text).toContain('turned down twice')
  })

  test('a page that does not answer or is stalled fails the pages step', async () => {
    const { deps, kept } = fake({ before: GREETER, after: [{ name: 'desktop' }, { name: 'files', stalled: true }, { name: 'notes' }], silent: ['notes'] })
    const result = await smoke(deps)
    expect(result.ok).toBe(false)
    expect(result.steps.at(-1)!.text).toBe('not answering: files, notes (of desktop, files, notes)')
    expect(kept).toEqual(['smoke-pages'])
  })

  test('a guest already logged in skips the login page and the login and still checks the pages', async () => {
    const { deps } = fake({ before: SESSION, after: SESSION })
    const result = await smoke(deps)
    expect(result.ok).toBe(true)
    expect(result.steps.filter((s) => s.ok === null).map((s) => s.name)).toEqual(['login page', 'login'])
  })

  test('the pages step waits for pages that come up after the desktop, such as the wallpaper backends', async () => {
    const { deps } = fake({ before: GREETER, after: SESSION })
    let reads = 0
    const attach = deps.attach
    deps.attach = async () => {
      const scene = await attach()
      return { ...scene, webList: async () => ({ webs: ++reads > 6 ? [...SESSION, { name: 'backend:wallpaper#1' }] : SESSION }) }
    }
    const result = await smoke(deps)
    expect(result.steps.at(-1)!.text).toContain('backend:wallpaper#1')
  })

  test('each skipped step has a line of its own', async () => {
    const lines: string[] = []
    const { deps } = fake({ before: SESSION, after: SESSION })
    await smoke({ ...deps, say: (l) => void lines.push(l) })
    expect(lines.filter((l) => l.startsWith('skip')).map((l) => l.split(' (')[0])).toEqual(['skip login page', 'skip login'])
  })

  test('no login page at all fails at the login page', async () => {
    const { deps } = fake({ before: [], after: SESSION })
    const result = await smoke(deps)
    expect(result.steps.map((s) => [s.name, s.ok])).toEqual([['guest', true], ['login page', false]])
  })
})
