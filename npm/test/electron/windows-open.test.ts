import { afterAll, describe, expect, test } from 'bun:test'
import { Codec } from '../../src/electron/runtime/codec.ts'
import { LISTENING, electronModule } from '../../src/electron/runtime/main/index.ts'
import type { ToPage } from '../../src/electron/runtime/protocol.ts'
import { cleanup, tmp } from '../helpers.ts'

afterAll(cleanup)

type Call = Extract<ToPage, { t: 'call' }>

describe('opening and closing windows while pages come and go (Zettlr\'s splash screen)', async () => {
  process.env['PORT'] = '0'
  process.env['ACDE_APP_DATA'] = tmp()
  const electron = electronModule({
    appId: 'opener', main: 'main.js', module: false, name: 'opener', productName: 'Opener', version: '1.0.0', electron: '39.2.0',
    appPath: '/pkg/web', resourcesPath: '/pkg/resources', chrome: '142.0.0.0',
  }) as Record<string, any>
  const port = await (electron as unknown as Record<symbol, Promise<number>>)[LISTENING]
  const base = `http://127.0.0.1:${port}/__acde_electron`
  const codec = new Codec()
  const info = {
    x: 0, y: 0, visible: true, width: 800, height: 600, screen: { width: 1440, height: 900, availWidth: 1440, availHeight: 860 },
    scale: 2, dark: false, state: 'normal', focused: true, title: '',
  }
  const owners = new Map<string, number>()
  const rpc = async (message: Record<string, unknown>) => {
    const doc = String(message['doc'])
    const response = await fetch(`${base}/rpc`, { method: 'POST', body: JSON.stringify(message), headers: { 'acde-window': String(owners.get(doc) ?? 0) } })
    const { ok, value } = (await response.json()) as { ok: boolean; value: string }
    const decoded = codec.decode(value)
    if (!ok) throw decoded
    return decoded
  }
  const page = async (doc: string, window: number, url: string, boot: boolean, bw: number | null = null) => {
    owners.set(doc, window)
    const welcome = (await rpc({ op: 'hello', doc, window, url, boot, bw, info })) as { bw: number | null }
    const abort = new AbortController()
    const response = await fetch(`${base}/events?doc=${doc}`, { headers: { 'acde-window': String(window) }, signal: abort.signal })
    const reader = response.body!.getReader()
    let text = ''
    const calls: Call[] = []
    const waiter: { wake: (() => void) | null } = { wake: null }
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }))
        if (done) return
        text += new TextDecoder().decode(value)
        for (let at = text.indexOf('\n\n'); at >= 0; at = text.indexOf('\n\n')) {
          const data = text.slice(0, at).split('\n').find((line) => line.startsWith('data: '))
          text = text.slice(at + 2)
          const message = data ? (JSON.parse(data.slice(6)) as ToPage) : null
          if (message?.t === 'call') calls.push(message)
          waiter.wake?.()
        }
      }
    })()
    return {
      welcome,
      calls,
      ops: () => calls.map((call) => call.op),
      async until(op: string, ms = 2000): Promise<Call | null> {
        const end = Date.now() + ms
        for (;;) {
          const found = calls.find((call) => call.op === op)
          if (found || Date.now() > end) return found ?? null
          await new Promise<void>((resolve) => {
            waiter.wake = resolve
            setTimeout(resolve, 20)
          })
        }
      },
      answer: (call: Call, value: unknown) => rpc({ op: 'reply', doc, id: call.id, ok: true, value: codec.encode(value) }),
      leave: () => abort.abort(),
    }
  }
  const settle = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms))
  await electron['app'].whenReady()

  test('a window destroyed in the same task that makes the next one opens that one before it closes', async () => {
    const splash = new electron['BrowserWindow']({ show: false })
    void splash.loadFile('splash.html')
    const boot = await page('b1-x', 21, 'http://acde.local/__acde_electron/boot.html', true)
    await boot.until('bound')
    boot.leave()
    await settle()
    const shown = await page('s1-x', 21, 'http://acde.local/splash.html', false)
    await rpc({ op: 'event', doc: 's1-x', name: 'loaded', data: codec.encode({ url: 'http://acde.local/splash.html', title: 'Splash' }) })
    splash.destroy()
    const main = new electron['BrowserWindow']({ width: 900, height: 700 })
    const open = await shown.until('open')
    await shown.until('destroy')
    expect(open && codec.decodeArgs(open.args)[0]).toBe(main.id)
    const ops = shown.ops()
    expect(ops.indexOf('open')).toBeLessThan(ops.indexOf('destroy'))
    await shown.answer(open!, { window: 22 })
    shown.leave()
    await settle()
    expect(splash.isDestroyed()).toBe(true)
    const opened = await page('m1-x', 22, 'http://acde.local/__acde_electron/boot.html', true, main.id)
    expect(opened.welcome.bw).toBe(main.id)
    opened.leave()
    await settle()
  })

  test('a page on its way to another URL is no opener; the window\'s next page opens the waiting one', async () => {
    const first = new electron['BrowserWindow']()
    void first.loadFile('a.html')
    const boot = await page('b2-x', 31, 'http://acde.local/__acde_electron/boot.html', true)
    boot.leave()
    await settle()
    const a = await page('a2-x', 31, 'http://acde.local/a.html', false)
    await rpc({ op: 'event', doc: 'a2-x', name: 'loaded', data: codec.encode({ url: 'http://acde.local/a.html', title: 'A' }) })
    void first.loadFile('b.html')
    const second = new electron['BrowserWindow']()
    expect(await a.until('navigate')).not.toBeNull()
    expect(await a.until('open', 300)).toBeNull()
    a.leave()
    await settle()
    const b = await page('c2-x', 31, 'http://acde.local/b.html', false)
    const open = await b.until('open')
    expect(open && codec.decodeArgs(open.args)[0]).toBe(second.id)
    await b.answer(open!, { window: 33 })
    const claimed = await page('s2-x', 33, 'http://acde.local/__acde_electron/boot.html', true, second.id)
    expect(claimed.welcome.bw).toBe(second.id)
    claimed.leave()
    b.leave()
    await settle()
  })

  test('a window destroyed while its page is on the way is closed, and the page that arrives is not bound to it', async () => {
    const window = new electron['BrowserWindow']()
    const loading = window.loadFile('one.html').catch((error: Error) => error.message)
    const boot = await page('b3-x', 41, 'http://acde.local/__acde_electron/boot.html', true)
    let closed = false
    window.on('closed', () => (closed = true))
    window.destroy()
    expect(await boot.until('destroy', 300)).toBeNull()
    boot.leave()
    await settle()
    const arrived = await page('o3-x', 41, 'http://acde.local/one.html', false)
    expect(closed).toBe(true)
    expect(arrived.welcome.bw).not.toBe(window.id)
    expect(await loading).toMatch(/ERR_ABORTED/)
    arrived.leave()
    await settle()
  })
  test('when the page asked to open a window goes before it answers, the window still opens; a second boot page for it is spare', async () => {
    const host = new electron['BrowserWindow']()
    void host.loadFile('host.html').catch(() => undefined)
    const boot = await page('b4-x', 51, 'http://acde.local/__acde_electron/boot.html', true)
    boot.leave()
    await settle()
    const opener = await page('h4-x', 51, 'http://acde.local/host.html', false)
    await rpc({ op: 'event', doc: 'h4-x', name: 'loaded', data: codec.encode({ url: 'http://acde.local/host.html', title: 'Host' }) })
    const child = new electron['BrowserWindow']()
    expect(await opener.until('open')).not.toBeNull()
    opener.leave()
    await settle()
    const opened = await page('n4-x', 52, 'http://acde.local/__acde_electron/boot.html', true, child.id)
    expect(opened.welcome.bw).toBe(child.id)
    const spare = await page('p4-x', 53, 'http://acde.local/__acde_electron/boot.html', true, child.id)
    expect(spare.welcome.bw).toBeNull()
    expect(await spare.until('destroy', 4000)).not.toBeNull()
    opened.leave()
    spare.leave()
  })
})
