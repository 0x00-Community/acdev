import { afterAll, describe, expect, test } from 'bun:test'
import { LISTENING, electronModule } from '../../src/electron/runtime/main/index.ts'
import { cleanup, tmp } from '../helpers.ts'
import { TestPage, info } from './page-socket.ts'

afterAll(cleanup)

describe('opening and closing windows while pages come and go (Zettlr\'s splash screen)', async () => {
  process.env['PORT'] = '0'
  process.env['ACDE_APP_DATA'] = tmp()
  const electron = electronModule({
    appId: 'opener', main: 'main.js', module: false, name: 'opener', productName: 'Opener', version: '1.0.0', electron: '39.2.0',
    appPath: '/pkg/web', resourcesPath: '/pkg/resources', chrome: '142.0.0.0',
  }) as Record<string, any>
  const port = await (electron as unknown as Record<symbol, Promise<number>>)[LISTENING]
  TestPage.base = `http://127.0.0.1:${port}`
  /** a document of acde window `window` at `url`, on its own socket */
  const page = async (doc: string, window: number, url: string, boot: boolean, bw: number | null = null) => {
    const socket = await TestPage.open(window)
    const welcome = await socket.hello(doc, window, url, { boot, bw, info: { ...info, visible: true } })
    return {
      welcome,
      socket,
      ops: () => socket.ops(),
      until: (op: string, ms = 2000) => socket.call(op, ms),
      answer: (call: { head: { id: number } }, value: unknown) => socket.answer(call, value),
      loaded: (url: string, title: string) => socket.send([{ op: 'event', name: 'loaded' }, { url, title }]),
      leave: () => socket.close(),
    }
  }
  /** a window asks for the entry, as the runtime does for its document */
  const start = (window: number, query = '') =>
    fetch(`http://127.0.0.1:${port}/${query}`, { redirect: 'manual', headers: { 'acde-window': String(window), 'acde-document': '1' } })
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
    shown.loaded('http://acde.local/splash.html', 'Splash')
    splash.destroy()
    const main = new electron['BrowserWindow']({ width: 900, height: 700 })
    const open = await shown.until('open')
    await shown.until('destroy')
    expect(open && open.args[0]).toBe(main.id)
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
    a.loaded('http://acde.local/a.html', 'A')
    void first.loadFile('b.html')
    const second = new electron['BrowserWindow']()
    expect(await a.until('navigate')).not.toBeNull()
    expect(await a.until('open', 300)).toBeNull()
    a.leave()
    await settle()
    const b = await page('c2-x', 31, 'http://acde.local/b.html', false)
    const open = await b.until('open')
    expect(open && open.args[0]).toBe(second.id)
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
    opener.loaded('http://acde.local/host.html', 'Host')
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

  test('the window the closing splash opened goes straight to its page through the entry naming it; a second entry for it gets the boot page', async () => {
    const splash = new electron['BrowserWindow']({ show: false })
    void splash.loadFile('splash5.html').catch(() => undefined)
    const boot = await page('b5-x', 61, 'http://acde.local/__acde_electron/boot.html', true)
    await boot.until('bound')
    boot.leave()
    await settle()
    const shown = await page('s5-x', 61, 'http://acde.local/splash5.html', false)
    shown.loaded('http://acde.local/splash5.html', 'Splash')
    await settle()
    splash.destroy()
    const main = new electron['BrowserWindow']({ width: 900, height: 700, show: false })
    const open = await shown.until('open')
    expect(open?.args[0]).toBe(main.id)
    shown.answer(open!, { window: 62 })
    const entry = start(62, `?bw=${main.id}`)
    await settle()
    void main.loadFile('main5.html').catch(() => undefined)
    expect((await entry).headers.get('location')).toBe('http://acde.local/main5.html')
    expect((await start(63, `?bw=${main.id}`)).headers.get('location')).toBe('http://acde.local/__acde_electron/boot.html')
    expect(await shown.until('destroy')).not.toBeNull()
    shown.leave()
    await settle()
    expect(splash.isDestroyed()).toBe(true)
    const arrived = await page('m5-x', 62, 'http://acde.local/main5.html', false)
    expect(arrived.welcome.bw).toBe(main.id)
    arrived.leave()
    await settle()
  })
})
