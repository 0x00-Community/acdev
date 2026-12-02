import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Codec } from '../../src/electron/runtime/codec.ts'
import { LISTENING, electronModule } from '../../src/electron/runtime/main/index.ts'
import { Windows } from '../../src/electron/runtime/main/windows.ts'
import type { Down } from '../../src/electron/runtime/protocol.ts'
import { TestPage, info } from './page-socket.ts'
import { PageWatches, type WatchSink, type WatchTransport } from '../../src/electron/runtime/renderer/watch.ts'
import { cleanup, tmp } from '../helpers.ts'

afterAll(cleanup)

const BOOT = 'http://acde.local/__acde_electron/boot.html'
const settle = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms))

describe('fs.watch and fs.watchFile of a window with Node.js run in the main process and stream back', async () => {
  process.env['PORT'] = '0'
  process.env['ACDE_APP_DATA'] = tmp()
  const electron = electronModule({
    appId: 'watcher', main: 'main.js', module: false, name: 'watcher', productName: 'Watcher', version: '1.0.0', electron: '39.2.0',
    appPath: '/pkg/web', resourcesPath: '/pkg/resources', chrome: '142.0.0.0',
  }) as Record<string, any>
  const port = await (electron as unknown as Record<symbol, Promise<number>>)[LISTENING]
  TestPage.base = `http://127.0.0.1:${port}`
  const codec = new Codec()
  const page = async (doc: string, window: number, url: string, boot: boolean, bw: number | null = null) => {
    const socket = await TestPage.open(window)
    await socket.hello(doc, window, url, { boot, bw, info: { ...info, visible: true } })
    let seq = 1
    return {
      socket,
      watched: (id: string) => socket.batches.flat().filter((item) => item.head.t === 'watch' && item.head.id === id)
        .map((item) => ({ event: (item.head as Extract<Down, { t: 'watch' }>).event, args: item.value ? codec.unpackArgs(item.value) : [] })),
      async until(check: () => boolean, ms = 3000): Promise<boolean> {
        for (const end = Date.now() + ms; Date.now() < end; await settle(20)) if (check()) return true
        return check()
      },
      node: (module: string, member: string, args: unknown[]) => socket.request({ op: 'node', seq: seq++, module, member }, args),
      leave: () => socket.close(),
    }
  }
  await electron['app'].whenReady()
  const window = new electron['BrowserWindow']({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } })
  void window.loadFile('index.html').catch(() => undefined)
  const boot = await page('b1-x', 5, BOOT, true)
  await boot.socket.call('bound')
  boot.leave()
  await settle()
  const doc = await page('p1-x', 5, 'http://acde.local/index.html', false)
  const dir = tmp()

  test('a change in a watched folder streams to the page with its event type and file name', async () => {
    await doc.node('fs', 'watch', ['w1', dir, { encoding: 'utf8' }])
    writeFileSync(join(dir, 'note.md'), 'hello')
    expect(await doc.until(() => doc.watched('w1').some((m) => m.event === 'change' && m.args[1] === 'note.md'))).toBe(true)
    expect(['rename', 'change']).toContain(doc.watched('w1')[0]!.args[0] as string)
  })

  test('the page makes its watcher with a blocking call (a synchronous XHR to /rpc), as fs.watch is synchronous', async () => {
    const blocking = async (message: Record<string, unknown>) => {
      const response = await fetch(`http://127.0.0.1:${port}/__acde_electron/rpc`, { method: 'POST', body: JSON.stringify(message), headers: { 'acde-window': '5' } })
      const { ok, value } = (await response.json()) as { ok: boolean; value: string }
      const decoded = codec.decode(value)
      if (!ok) throw decoded
      return decoded
    }
    const seq = 100
    await blocking({ op: 'node', doc: 'p1-x', seq, module: 'fs', member: 'watch', args: codec.encodeArgs(['w7', dir, {}]) })
    writeFileSync(join(dir, 'blocked.md'), 'x')
    expect(await doc.until(() => doc.watched('w7').some((m) => m.args[1] === 'blocked.md'))).toBe(true)
    await doc.node('fs', 'unwatch', ['w7'])
  })

  test('watching a path that is not there throws ENOENT at once, as Node does', async () => {
    const error = (await doc.node('fs', 'watch', ['w9', join(dir, 'missing'), {}]).catch((e) => e)) as { code?: string }
    expect(error.code).toBe('ENOENT')
  })

  test('after unwatch the folder sends nothing more to that watcher', async () => {
    await doc.node('fs', 'unwatch', ['w1'])
    const before = doc.watched('w1').length
    writeFileSync(join(dir, 'after.md'), 'x')
    await settle(400)
    expect(doc.watched('w1').length).toBe(before)
  })

  test('fs.watchFile polls the file and sends both stats, with their kind', async () => {
    const file = join(dir, 'polled.txt')
    writeFileSync(file, 'a')
    await doc.node('original-fs', 'watchFile', ['w2', file, { interval: 30 }])
    await settle(100)
    writeFileSync(file, 'abc')
    utimesSync(file, new Date(), new Date(Date.now() + 5000))
    expect(await doc.until(() => doc.watched('w2').some((m) => m.event === 'stat'))).toBe(true)
    const [current, previous] = doc.watched('w2')[0]!.args as { $stats: Record<string, unknown> }[]
    expect(current!.$stats['isFile']).toBe(true)
    expect(current!.$stats['size']).toBe(3)
    expect(previous!.$stats['size']).toBe(1)
    await doc.node('original-fs', 'unwatch', ['w2'])
  })

  test('the generic bridge does not make watchers: they belong to a document', async () => {
    await expect(doc.node('fs', 'promises.watch', [dir])).rejects.toThrow(/per window/)
    await expect(doc.node('fs', 'unwatchFile', [dir])).rejects.toThrow(/per window/)
    await expect(doc.node('fs', 'watch', ['bad id', dir, {}])).rejects.toThrow(/not a watcher id/)
  })

  test('a sandboxed window cannot watch', async () => {
    const sandboxed = new electron['BrowserWindow']({ show: false })
    void sandboxed.loadFile('sandboxed.html').catch(() => undefined)
    const open = await doc.socket.call('open')
    expect(open).not.toBeNull()
    doc.socket.answer(open!, { window: 6 })
    const claimed = await page('b2-x', 6, BOOT, true, sandboxed.id)
    claimed.leave()
    await settle()
    const other = await page('p2-x', 6, 'http://acde.local/sandboxed.html', false)
    await expect(other.node('fs', 'watch', ['w1', dir, {}])).rejects.toThrow(/sandboxed window has no Node.js/)
    other.leave()
  })

  test('when the document goes away its watchers in the main process are closed', async () => {
    await doc.node('fs', 'watch', ['w3', dir, {}])
    await doc.node('fs', 'watchFile', ['w4', join(dir, 'note.md'), { interval: 50 }])
    expect(Windows.current!.watching).toBe(2)
    doc.leave()
    expect(await doc.until(() => Windows.current!.watching === 0)).toBe(true)
  })
})

describe('the page side of fs.watch, fs.watchFile and fs.promises.watch', () => {
  const fake = () => {
    let sink: WatchSink = () => {}
    const calls: [string, string, unknown[]][] = []
    const transport = {
      watched: (given: WatchSink) => (sink = given),
      nodeSync: (module: string, member: string, args: unknown[]) => {
        calls.push([module, member, args])
        if (String(args[1]).includes('missing')) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
        return null
      },
      node: (module: string, member: string, args: unknown[]) => {
        calls.push([module, member, args])
        return Promise.resolve(null)
      },
    }
    const stats = (value: unknown) => ({ converted: value })
    const watches = new PageWatches(transport satisfies WatchTransport, stats)
    return { watches, calls, fire: (id: string, event: 'change' | 'error' | 'stat', args: unknown[]) => sink(id, event, args) }
  }

  test('a watcher hears its changes until close, then emits close once and hears nothing', async () => {
    const { watches, calls, fire } = fake()
    const heard: unknown[][] = []
    const watcher = watches.watch('fs', '/vault', { recursive: true }, (...args: unknown[]) => heard.push(args))
    expect(calls[0]).toEqual(['fs', 'watch', ['w1', '/vault', { recursive: true, encoding: 'utf8' }]])
    expect(watcher.ref()).toBe(watcher)
    expect(watcher.unref()).toBe(watcher)
    fire('w1', 'change', ['rename', 'a.md'])
    let closes = 0
    watcher.on('close', () => closes++)
    watcher.close()
    watcher.close()
    fire('w1', 'change', ['change', 'b.md'])
    await settle(0)
    expect(heard).toEqual([['rename', 'a.md']])
    expect(closes).toBe(1)
    expect(calls.filter(([, member]) => member === 'unwatch')).toEqual([['fs', 'unwatch', ['w1']]])
  })

  test('an error from the main process ends the watcher; a missing path throws at once', () => {
    const { watches, fire } = fake()
    const watcher = watches.watch('original-fs', new URL('file:///vault/x'))
    const errors: unknown[] = []
    watcher.on('error', (error: unknown) => errors.push(error))
    fire('w1', 'error', [new Error('gone')])
    fire('w1', 'change', ['rename', 'late'])
    expect(errors.length).toBe(1)
    expect(() => watches.watch('fs', '/missing')).toThrow(/ENOENT/)
  })

  test('an aborted signal closes the watcher', async () => {
    const { watches } = fake()
    const abort = new AbortController()
    const watcher = watches.watch('fs', '/vault', { signal: abort.signal })
    const closed = new Promise((resolve) => watcher.on('close', resolve))
    abort.abort()
    await closed
    expect(watcher.closed).toBe(true)
  })

  test('watchFile shares one watcher per path; unwatchFile stops it when the last listener goes', () => {
    const { watches, calls, fire } = fake()
    const a: unknown[] = []
    const b: unknown[] = []
    const one = (curr: unknown) => a.push(curr)
    const two = (curr: unknown) => b.push(curr)
    const first = watches.watchFile('fs', '/vault/x.md', { interval: 100 }, one)
    const second = watches.watchFile('fs', '/vault/x.md', two)
    expect(first).toBe(second)
    expect(calls.filter(([, member]) => member === 'watchFile').length).toBe(1)
    fire('w1', 'stat', [{ size: 2 }, { size: 1 }])
    expect(a).toEqual([{ converted: { size: 2 } }])
    expect(b.length).toBe(1)
    watches.unwatchFile('fs', '/vault/x.md', one)
    expect(calls.some(([, member]) => member === 'unwatch')).toBe(false)
    let stopped = false
    first.on('stop', () => (stopped = true))
    watches.unwatchFile('fs', '/vault/x.md')
    expect(calls.filter(([, member]) => member === 'unwatch')).toEqual([['fs', 'unwatch', ['w1']]])
    expect(stopped).toBe(true)
    expect(() => watches.watchFile('fs', '/vault/y.md', {})).toThrow(/listener/)
  })

  test('fs.promises.watch yields changes, and closes its watcher when the loop ends or the signal aborts', async () => {
    const { watches, calls, fire } = fake()
    const abort = new AbortController()
    const seen: unknown[] = []
    const looping = (async () => {
      for await (const change of watches.watchAsync('fs', '/vault', { signal: abort.signal })) {
        seen.push(change)
        if (seen.length === 2) break
      }
    })()
    await settle(0)
    fire('w1', 'change', ['rename', 'a.md'])
    fire('w1', 'change', ['change', 'b.md'])
    await looping
    expect(seen).toEqual([{ eventType: 'rename', filename: 'a.md' }, { eventType: 'change', filename: 'b.md' }])
    expect(calls.filter(([, member]) => member === 'unwatch').length).toBe(1)
    const aborted = (async () => {
      for await (const _ of watches.watchAsync('fs', '/vault', { signal: abort.signal })) void _
    })()
    await settle(0)
    abort.abort()
    const early = new AbortController()
    early.abort()
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' })
    expect(calls.filter(([, member]) => member === 'unwatch').length).toBe(2)
    const never = watches.watchAsync('fs', '/vault', { signal: early.signal })
    await expect(never.next()).rejects.toMatchObject({ name: 'AbortError' })
  })
})
