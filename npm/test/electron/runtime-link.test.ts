import { afterAll, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { LISTENING, electronModule } from '../../src/electron/runtime/main/index.ts'
import type { RuntimeLink } from '../../src/electron/runtime/main/runtime-link.ts'
import { TestPage, info } from './page-socket.ts'
import { cleanup, skipping, tmp } from '../helpers.ts'

afterAll(cleanup)

const node = Bun.which('node')

describe('the main process talks to the runtime over fd 3, 4 and 5 (ACDE_APP_CALLS=fd)', () => {
  test.skipIf(skipping(!node || process.platform === 'win32', 'needs Node.js on a unix host'))('callSync blocks the main thread until the answer on fd 5; call takes its answer from fd 3', async () => {
    const dir = tmp()
    const script = join(dir, 'main.mjs')
    writeFileSync(script, [
      `import { RuntimeLink } from ${JSON.stringify(join(import.meta.dir, '../../src/electron/runtime/main/runtime-link.ts'))}`,
      "process.env.ACDE_APP_CALLS = 'fd'",
      'const link = RuntimeLink.open()',
      "let ticked = false; setTimeout(() => (ticked = true), 0)",
      "const picked = link.callSync('choose', { kind: 'open' })",
      "console.log(JSON.stringify({ picked, ticked, env: process.env.ACDE_APP_CALLS ?? null }))",
      "try { link.callSync('messageBox', {}) } catch (e) { console.log(JSON.stringify({ code: e.code, message: e.message })) }",
      "link.call('open', { request: { kind: 'electron-window', bw: 2 } }).then((v) => { console.log(JSON.stringify({ opened: v })); process.exit(0) })",
    ].join('\n'))
    const child = spawn(node!, ['--no-warnings', script], { stdio: ['ignore', 'pipe', 'inherit', 'pipe', 'pipe', 'pipe'] })
    const stdio = child.stdio as unknown as (Readable & Writable)[]
    const [later, calls, now] = [stdio[3]!, stdio[4]!, stdio[5]!]
    const seen: Record<string, unknown>[] = []
    let text = ''
    calls.setEncoding('utf8')
    calls.on('data', (chunk: string) => {
      text += chunk
      for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n')) {
        const call = JSON.parse(text.slice(0, at)) as { id: number; call: string; wait?: boolean }
        text = text.slice(at + 1)
        seen.push(call)
        const answer = call.call === 'messageBox'
          ? { id: call.id, ok: false, error: { message: 'no message boxes here', code: 'unsupported', status: 501 } }
          : { id: call.id, ok: true, value: call.call === 'choose' ? { paths: ['/tmp/ä.md'] } : { window: 9 } }
        setTimeout(() => (call.wait ? now : later).write(`${JSON.stringify(answer)}\n`), 50)
      }
    })
    let out = ''
    child.stdout!.on('data', (chunk) => (out += chunk))
    const code = await new Promise((resolve) => child.on('exit', resolve))
    expect(code).toBe(0)
    expect(out.trim().split('\n').map((line) => JSON.parse(line))).toEqual([
      { picked: { paths: ['/tmp/ä.md'] }, ticked: false, env: null },
      { code: 'unsupported', message: 'no message boxes here' },
      { opened: { window: 9 } },
    ])
    expect(seen.map((call) => [call['call'], call['wait'] === true])).toEqual([['choose', true], ['messageBox', true], ['open', false]])
  })
})

describe('with the call link, an app without windows lives on, opens its own and hears activate', async () => {
  process.env['PORT'] = '0'
  process.env['ACDE_APP_DATA'] = tmp()
  const asked: [string, Record<string, unknown>, boolean][] = []
  const link = {
    call: async (name: string, args: Record<string, unknown>) => {
      asked.push([name, args, false])
      return name === 'choose' ? { paths: ['/vault'] } : { window: 12 }
    },
    callSync: (name: string, args: Record<string, unknown>) => {
      asked.push([name, args, true])
      return name === 'choose' ? { paths: ['/vault'] } : { response: 1, checkboxChecked: false }
    },
  } as unknown as RuntimeLink
  const electron = electronModule({
    appId: 'alone', main: 'main.js', module: false, name: 'alone', productName: 'Alone', version: '1.0.0', electron: '39.2.0',
    appPath: '/pkg/web', resourcesPath: '/pkg/resources', chrome: '142.0.0.0',
  }, link) as Record<string, any>
  const port = await (electron as unknown as Record<symbol, Promise<number>>)[LISTENING]
  TestPage.base = `http://127.0.0.1:${port}`
  const BOOT = 'http://acde.local/__acde_electron/boot.html'
  const hello = async (doc: string, window: number, bw: number | null) => {
    const socket = await TestPage.open(window)
    const welcome = await socket.hello(doc, window, BOOT, { boot: true, bw, info: { ...info, visible: true } })
    return { welcome, calls: () => socket.ops(), leave: () => socket.close() }
  }
  const start = (window: number, signal: AbortSignal) =>
    fetch(`http://127.0.0.1:${port}/`, { redirect: 'manual', signal, headers: { 'acde-window': String(window), 'acde-document': '1' } }).catch(() => null)
  const settle = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms))
  await electron['app'].whenReady()
  const seen: unknown[][] = []
  electron['app'].on('window-all-closed', () => seen.push(['window-all-closed']))
  electron['app'].on('activate', (_event: unknown, visible: boolean) => seen.push(['activate', visible]))
  electron['app'].on('second-instance', () => seen.push(['second-instance']))

  test('the first window takes the launch page; no window is asked of the runtime before a page has come', async () => {
    const boot = await hello('b1-x', 3, null)
    const first = new electron['BrowserWindow']({ show: false })
    await settle()
    expect(first.id).toBe(1)
    expect(asked.filter(([name]) => name === 'open')).toEqual([])
    first.destroy()
    await settle(100)
    boot.leave()
    await settle()
    expect(seen).toEqual([['window-all-closed']])
  })

  test('with no page to open it from, a new BrowserWindow is opened by the runtime, and its launch page claims it', async () => {
    const next = new electron['BrowserWindow']({ width: 300, height: 200 })
    await settle()
    expect(asked.at(-1)).toEqual(['open', { request: { kind: 'electron-window', bw: next.id }, options: { size: [300, 200], hidden: true, path: `/?bw=${next.id}` } }, false])
    const claimed = await hello('b2-x', 12, next.id)
    expect(claimed.welcome.bw).toBe(next.id)
    next.destroy()
    await settle(100)
    claimed.leave()
    await settle()
  })

  test('a launch page that comes to an app with no windows emits activate with no visible windows, and goes if nobody takes it', async () => {
    const spare = await hello('b3-x', 14, null)
    await settle()
    expect(seen.filter(([name]) => name !== 'window-all-closed')).toEqual([['activate', false]])
    for (let i = 0; i < 60 && !spare.calls().includes('destroy'); i++) await settle()
    expect(spare.calls()).toContain('destroy')
    spare.leave()
    await settle()
  }, 10_000)

  test('a window that asks for the entry of an app with no windows is the user activating it: activate, and the window it makes takes it', async () => {
    seen.length = 0
    const made: unknown[] = []
    const make = () => made.push(new electron['BrowserWindow']({ show: false }))
    electron['app'].once('activate', make)
    const asking = new AbortController()
    const answered = start(16, asking.signal)
    await settle(100)
    expect(seen).toEqual([['activate', false]])
    expect((made[0] as { window: number | null }).window).toBe(16)
    asking.abort()
    await answered
    ;(made[0] as { destroy(): void }).destroy()
    await settle(100)
  })

  test('the *Sync dialogs wait on the runtime; the promise forms use it when no page is there', async () => {
    expect(electron['dialog'].showOpenDialogSync({ properties: ['openDirectory'] })).toEqual(['/vault'])
    expect(electron['dialog'].showSaveDialogSync({ defaultPath: '/x/notes.md' })).toBe('/vault')
    expect(electron['dialog'].showMessageBoxSync({ message: 'Keep?', buttons: ['Yes', 'No'] })).toBe(1)
    expect(await electron['dialog'].showOpenDialog({})).toEqual({ canceled: false, filePaths: ['/vault'], bookmarks: [] })
    expect(asked.slice(-4).map(([name, args, sync]) => [name, (args as { kind?: string }).kind ?? null, sync])).toEqual([
      ['choose', 'folder', true], ['choose', 'save', true], ['messageBox', null, true], ['choose', 'open', false],
    ])
    expect((asked.at(-3)![1] as { name: string }).name).toBe('notes.md')
  })
})
