import { afterAll, describe, expect, test } from 'bun:test'
import { Codec } from '../../src/electron/runtime/codec.ts'
import { ElectronBindings } from '../../src/electron/runtime/bindings.ts'
import { NodeBridge } from '../../src/electron/runtime/main/node-bridge.ts'
import { Places } from '../../src/electron/runtime/main/config.ts'
import { Hub } from '../../src/electron/runtime/main/hub.ts'
import { LISTENING, electronModule, originalFs, packagedArgv } from '../../src/electron/runtime/main/index.ts'
import { appMenus, shortcutOf, type AppMenuItemWire } from '../../src/electron/runtime/menus.ts'
import { Menu, MenuItem } from '../../src/electron/runtime/main/menu.ts'
import { ElectronShim } from '../../src/electron/shim.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Down, MenuNode, Welcome } from '../../src/electron/runtime/protocol.ts'
import { Wire } from '../../src/electron/runtime/wire.ts'
import { TestPage } from './page-socket.ts'
import { pathToFileURL } from 'node:url'
import { cleanup, tmp } from '../helpers.ts'

afterAll(cleanup)

describe('the IPC codec', () => {
  const codec = new Codec({ buffer: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) })
  const round = (value: unknown) => codec.decode(codec.encode(value))

  test('keeps what structured clone keeps: undefined, NaN, -0, BigInt, Date, RegExp, Map, Set, typed arrays, Buffer, errors', () => {
    const back = round({
      u: undefined, nan: NaN, zero: -0, big: 12n, date: new Date(5), re: /a+/gi,
      map: new Map([[1, 'one']]), set: new Set(['x']), f32: new Float32Array([1.5]), buffer: Buffer.from('hi'),
      error: Object.assign(new TypeError('bad'), { code: 'E_BAD' }),
    }) as Record<string, unknown>
    expect(Object.hasOwn(back, 'u')).toBe(true)
    expect(back['u']).toBeUndefined()
    expect(Number.isNaN(back['nan'])).toBe(true)
    expect(Object.is(back['zero'], -0)).toBe(true)
    expect(back['big']).toBe(12n)
    expect((back['date'] as Date).getTime()).toBe(5)
    expect(String(back['re'])).toBe('/a+/gi')
    expect([...(back['map'] as Map<number, string>)]).toEqual([[1, 'one']])
    expect([...(back['set'] as Set<string>)]).toEqual(['x'])
    expect(back['f32']).toBeInstanceOf(Float32Array)
    expect([...(back['f32'] as Float32Array)]).toEqual([1.5])
    expect(Buffer.isBuffer(back['buffer'])).toBe(true)
    expect((back['buffer'] as Buffer).toString()).toBe('hi')
    const error = back['error'] as Error & { code: string }
    expect([error.name, error.message, error.code]).toEqual(['TypeError', 'bad', 'E_BAD'])
  })

  test('drops functions, keeps shared and circular references', () => {
    const shared = { n: 1 }
    const cyclic: Record<string, unknown> = { a: shared, b: shared, f: () => 1 }
    cyclic['self'] = cyclic
    const back = round(cyclic) as Record<string, unknown>
    expect(back['a']).toBe(back['b'])
    expect(back['self']).toBe(back)
    expect(Object.hasOwn(back, 'f')).toBe(false)
  })
})

describe('menus and accelerators', () => {
  test('Electron accelerators become acde shortcuts', () => {
    expect(shortcutOf('CmdOrCtrl+Shift+Z')).toBe('mod+shift+z')
    expect(shortcutOf('Command+Plus')).toBe('super+equal')
    expect(shortcutOf('Control+Alt+F11')).toBe('ctrl+alt+F11')
    expect(shortcutOf('CommandOrControl++')).toBe('mod+equal')
    expect(shortcutOf('Alt+Up')).toBe('alt+Up')
    expect(shortcutOf(null)).toBeUndefined()
  })

  test('the menu bar keeps two levels: deeper submenus fold into their parent with a › path', () => {
    const node = (id: string, label: string, more: Partial<MenuNode> = {}): MenuNode => ({
      id, label, type: 'normal', accelerator: null, registerAccelerator: true, enabled: true, visible: true, checked: false, role: null, submenu: null, ...more,
    })
    const picked: string[] = []
    const menus = appMenus([
      node('file', '&File', {
        type: 'submenu',
        submenu: [
          node('open', '&Open…', { accelerator: 'CmdOrCtrl+O' }),
          node('sep', '', { type: 'separator' }),
          node('recent', 'Open Recent', { type: 'submenu', submenu: [node('a', 'a.txt'), node('hidden', 'gone', { visible: false })] }),
          node('wrap', 'Wrap', { type: 'checkbox', checked: true, enabled: false }),
        ],
      }),
      node('loose', 'Loose'),
    ], 'Probe', (id) => picked.push(id))
    expect(menus.map((m) => m.label)).toEqual(['Probe', 'File'])
    const file = menus[1]!.items as unknown as Record<string, unknown>[]
    expect(file.map((i) => i['type'] ?? i['label'])).toEqual(['Open…', 'separator', 'Open Recent › a.txt', 'separator', 'Wrap'])
    expect(file[0]!['shortcut']).toBe('mod+o')
    expect([file[4]!['checked'], file[4]!['disabled']]).toEqual([true, true])
    ;(file[0] as { onSelect(): void }).onSelect()
    expect(picked).toEqual(['open'])
  })

  test('an accelerator that is not registered is shown but takes no key, and a shortcut tells main it was one', () => {
    const node = (id: string, more: Partial<MenuNode> = {}): MenuNode => ({
      id, label: id, type: 'normal', accelerator: 'CmdOrCtrl+K', registerAccelerator: true, enabled: true, visible: true, checked: false, role: null, submenu: null, ...more,
    })
    const picked: [string, boolean][] = []
    const [menu] = appMenus([{ ...node('m'), type: 'submenu', accelerator: null, submenu: [node('bound'), node('shown', { registerAccelerator: false })] }], 'Probe',
      (id, accelerator) => picked.push([id, accelerator]))
    const [bound, shown] = menu!.items as readonly AppMenuItemWire[]
    expect([bound!.shortcut, bound!.registerShortcut]).toEqual(['mod+k', undefined])
    expect([shown!.shortcut, shown!.registerShortcut]).toEqual(['mod+k', false])
    bound!.onSelect!({ shortcut: true })
    shown!.onSelect!({ shortcut: false })
    expect(picked).toEqual([['bound', true], ['shown', false]])
  })

  test('registerAccelerator: false holds on Linux and Windows; macOS registers every accelerator, as Electron does', () => {
    expect([MenuItem.registers(false, 'linux'), MenuItem.registers(false, 'win32'), MenuItem.registers(false, 'darwin'), MenuItem.registers(true, 'linux')])
      .toEqual([false, false, true, true])
    const item = new MenuItem({ label: 'Shown', accelerator: 'CmdOrCtrl+K', registerAccelerator: false })
    expect(item.node().registerAccelerator).toBe(process.platform === 'darwin')
  })

  test('a click from a shortcut reaches main with triggeredByAccelerator', () => {
    const seen: boolean[] = []
    const menu = Menu.buildFromTemplate([{ id: 'go', label: 'Go', accelerator: 'F6', click: (_i: unknown, _w: unknown, event: { triggeredByAccelerator: boolean }) => seen.push(event.triggeredByAccelerator) }])
    menu.click('go', null, true)
    menu.click('go', null)
    expect(seen).toEqual([true, false])
  })
})

describe('where the app\'s files are for its windows', () => {
  const places = new Places('/pkg/web')

  test('loadFile and file: URLs inside the app map to the page origin, outside ones do not', () => {
    expect(places.urlOfFile('index.html')).toBe('http://acde.local/index.html')
    expect(places.urlOfFile('/pkg/web/sub dir/a.html', { query: { x: '1' }, hash: 'top' })).toBe('http://acde.local/sub%20dir/a.html?x=1#top')
    expect(places.urlOfFile('/etc/passwd')).toBeNull()
    expect(places.pageUrl('file:///pkg/web/index.html?a=b#c')).toBe('http://acde.local/index.html?a=b#c')
    expect(places.pageUrl('https://example.com/')).toBeNull()
  })

  test('webContents.getURL answers with the file: URL the app gave; a page of the app\'s own scheme is at that URL itself', () => {
    expect(places.fileUrl('http://acde.local/sub%20dir/a.html?x=1')).toBe('file:///pkg/web/sub%20dir/a.html?x=1')
    const served = places.fileUrl('vscode-file://vscode-app/out/index.html?a=1#b')
    expect(served).toBe('vscode-file://vscode-app/out/index.html?a=1#b')
    expect([Places.originOf(served), Places.originOf('file:///pkg/web/index.html'), Places.originOf('https://x.dev/a'), Places.originOf('nonsense')]).toEqual([
      'vscode-file://vscode-app', 'file://', 'https://x.dev', '',
    ])
  })

  test('the old protocol path is just a path of the app\'s origin now, naming no other origin', () => {
    const page = 'http://acde.local/__acde_electron/protocol/vscode-file/~vscode-app/login'
    expect(places.fileUrl(page)).toBe('file:///pkg/web/__acde_electron/protocol/vscode-file/%7Evscode-app/login')
    expect(Places.originOf(page)).toBe('http://acde.local')
  })
})

describe('Electron\'s builtin modules', () => {
  test('the main process\'s argv is a packaged app\'s: the executable, then its arguments, no script', () => {
    expect(packagedArgv(['/usr/bin/node', '/pkg/backend/server.js', '--verbose', 'a.txt'])).toEqual(['/usr/bin/node', '--verbose', 'a.txt'])
    expect(packagedArgv(['/usr/bin/node', '/pkg/backend/server.js'])).toEqual(['/usr/bin/node'])
  })

  test('on Node.js, a node:original-fs URL another hook hands on (as VS Code\'s does for fs) loads as fs', () => {
    const node = Bun.which('node')
    if (!node) return
    const shared = new URL('../../src/electron/runtime/original-fs.ts', import.meta.url).href
    const script = [
      "import { registerHooks, createRequire } from 'node:module'",
      `import { originalFs } from ${JSON.stringify(shared)}`,
      'originalFs()',
      "registerHooks({ resolve: (s, c, n) => (s === 'fs' ? { url: 'node:original-fs', format: 'builtin', shortCircuit: true } : n(s, c)) })",
      "const esm = await import('fs'); const cjs = createRequire(import.meta.url)('fs'); const named = await import('original-fs')",
      "console.log([typeof esm.readFileSync, typeof cjs.readFileSync, typeof named.readFileSync].join(' '))",
    ].join('\n')
    const run = Bun.spawnSync([node, '--input-type=module', '-e', script])
    expect(run.stdout.toString().trim()).toBe('function function function')
  })

  test('a window\'s original-fs calls reach the main process\'s original-fs, its fs calls the wrapped fs', async () => {
    const key = Symbol.for('acde.electron.original-fs')
    const store = globalThis as Record<symbol, unknown>
    const before = store[key]
    store[key] = { readFileSync: (file: string) => `original ${file}`, constants: { F_OK: 0 } }
    try {
      const bridge = new NodeBridge()
      expect(await bridge.call('original-fs', 'readFileSync', ['/x.asar'])).toBe('original /x.asar')
      expect(await bridge.call('original-fs', 'constants', [])).toEqual({ F_OK: 0 })
      expect(await bridge.call('fs', 'existsSync', [import.meta.path])).toBe(true)
    } finally {
      store[key] = before
    }
  })

  test('original-fs is Node\'s fs, on the runtime the tests run on', async () => {
    originalFs()
    const fs = await import('node:fs')
    const name = 'original-fs'
    expect(((await import(name)) as typeof fs).readFileSync).toBe(fs.readFileSync)
    expect(((await import(`node:${name}`)) as typeof fs).readFileSync).toBe(fs.readFileSync)
  })
})


describe('the main process and its windows', async () => {
  process.env['PORT'] = '0'
  process.env['ACDE_APP_DATA'] = tmp()
  const placed = tmp()
  const placement = { appId: 'probe', main: 'main.js', module: false, name: 'probe', productName: 'Probe', version: '1.2.3', electron: '39.2.0' }
  ElectronShim.place(join(placed, 'web'), join(placed, 'backend'), await ElectronShim.build(), placement)
  const electron = electronModule({
    ...placement, appPath: '/pkg/web', resourcesPath: '/pkg/resources', chrome: '142.0.0.0', utility: join(placed, 'backend', 'electron-utility.js'),
  }) as Record<string, any>
  const port = await (electron as unknown as Record<symbol, Promise<number>>)[LISTENING]
  const base = `http://127.0.0.1:${port}/__acde_electron`
  TestPage.base = `http://127.0.0.1:${port}`
  const codec = new Codec()
  /** a call that blocks the page (a synchronous XHR to /rpc) */
  const blocking = async (message: Record<string, unknown>, sender: number) => {
    const response = await fetch(`${base}/rpc`, { method: 'POST', body: JSON.stringify(message), headers: { 'acde-window': String(sender) } })
    const { ok, value } = (await response.json()) as { ok: boolean; value: string }
    const decoded = codec.decode(value)
    if (!ok) throw decoded
    return decoded
  }
  /** a window asks for the entry, as the runtime does for its document */
  const start = (window: number | null, query = '', follows = true) =>
    fetch(`http://127.0.0.1:${port}/${query}`, {
      redirect: 'manual',
      headers: { ...(window !== null && { 'acde-window': String(window) }), ...(follows && { 'acde-document': '1' }) },
    })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
  /** new windows open through the focused window's page: make that page-1 */
  const focusPage = async () => {
    page.send([{ op: 'event', name: 'focus' }, { on: true }])
    await settle()
  }
  await electron['app'].whenReady()
  electron['app'].on('window-all-closed', () => {})
  let page: TestPage
  let child: TestPage

  test('process has Electron\'s linked bindings (v8_util hidden values, features) and resourcesPath; other names are not linked', () => {
    const linked = (process as unknown as { _linkedBinding(name: string): Record<string, (...args: unknown[]) => unknown> })._linkedBinding
    const util = linked('electron_common_v8_util')
    const holder = {}
    expect(util['getHiddenValue']!(holder, 'simple')).toBeUndefined()
    util['setHiddenValue']!(holder, 'simple', true)
    expect(util['getHiddenValue']!(holder, 'simple')).toBe(true)
    expect(Object.keys(holder)).toEqual([])
    util['deleteHiddenValue']!(holder, 'simple')
    expect(util['getHiddenValue']!(holder, 'simple')).toBeUndefined()
    expect(util['getObjectHash']!(holder)).toBe(util['getObjectHash']!(holder))
    expect(util['getObjectHash']!(holder)).not.toBe(util['getObjectHash']!({}))
    expect(() => util['getHiddenValue']!(1, 'x')).toThrow(TypeError)
    expect(linked('electron_common_features')['isDesktopCapturerEnabled']!()).toBe(false)
    const bare: Record<string, unknown> = {}
    new ElectronBindings().install(bare)
    expect(() => (bare['_linkedBinding'] as (name: string) => unknown)('electron_common_nothing')).toThrow(/No such binding was linked: electron_common_nothing/)
    const fallback: Record<string, unknown> = {}
    new ElectronBindings().install(fallback, (name) => `node's ${name}`)
    expect((fallback['_linkedBinding'] as (name: string) => unknown)('node_own')).toBe("node's node_own")
    expect((process as unknown as { resourcesPath: string }).resourcesPath).toBe('/pkg/resources')
    expect(electron['app'].getAppPath()).toBe('/pkg/web')
  })

  test('the launch window asks for the entry before any BrowserWindow: the first one takes it, and it goes straight to its page', async () => {
    const asked = start(7)
    await settle()
    electron['protocol'].handle('probe-app', () => new Response('x'))
    const window = new electron['BrowserWindow']({ width: 640, height: 480, webPreferences: { preload: '/pkg/web/preload.js' } })
    void window.loadFile('index.html').catch(() => undefined)
    const answer = await asked
    expect([answer.status, answer.headers.get('location')]).toEqual([302, 'http://acde.local/index.html'])
    const again = await start(7)
    expect([again.status, again.headers.get('location')]).toEqual([302, 'http://acde.local/index.html'])
    page = await TestPage.open(7)
    expect(page.prefs).toBe(true)
    const welcome = await page.hello('page-1', 7, 'http://acde.local/index.html')
    expect([welcome.bw, welcome.navigate, welcome.prefs?.preload, welcome.prefs?.sandbox, welcome.prefs?.contextIsolation]).toEqual([
      window.id, null, 'http://acde.local/preload.js', true, true,
    ])
    expect([welcome.appPath, welcome.resourcesPath]).toEqual(['/pkg/web', '/pkg/resources'])
    expect(welcome.schemes).toContainEqual({ scheme: 'probe-app', standard: false })
    expect(welcome.versions['electron']).toBe('39.2.0')
    expect(welcome.userAgent).toMatch(/ probe\/1\.2\.3 Chrome\/142\.0\.0\.0 Electron\/39\.2\.0 /)
    electron['protocol'].unhandle('probe-app')
    expect(window.webContents.isOffscreen()).toBe(false)
    expect(window.webContents.getOwnerBrowserWindow()).toBe(window)
    expect(window.webContents.getLastWebPreferences()?.contextIsolation).toBe(true)
    expect([window.webContents.zoomLevel, window.webContents.zoomFactor]).toEqual([0, 1])
    window.webContents.setUserAgent('Custom/1')
    expect(window.webContents.getUserAgent()).toBe('Custom/1')
  })

  test('a runtime that does not take redirects, or a window nothing takes, gets the boot page; the entry needs the runtime\'s window', async () => {
    const old = await start(7, '', false)
    expect([old.status, old.headers.get('content-type')]).toEqual([200, 'text/html; charset=utf-8'])
    expect(await old.text()).toContain('<title>Probe</title>')
    const stranger = await start(13, '?bw=999')
    expect([stranger.status, stranger.headers.get('location')]).toEqual([302, 'http://acde.local/__acde_electron/boot.html'])
    const boot = await fetch(`${base}/boot.html`)
    expect([boot.status, (await boot.text()).includes('data-acde-electron-boot')]).toEqual([200, true])
    expect((await start(null)).status).toBe(403)
  })

  test('BrowserWindow frame, geometry and visibility become calls on the window, and the page tells where it is', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    const shown: string[] = []
    window.on('show', () => shown.push('show'))
    window.on('hide', () => shown.push('hide'))
    window.on('move', () => shown.push('move'))
    window.on('resize', () => shown.push('resize'))
    page.send([{ op: 'event', name: 'loaded' }, { url: 'http://acde.local/index.html', title: 'Probe' }])
    await settle()
    window.setSize(500, 400)
    window.setPosition(30, 40)
    window.setMinimumSize(300, 200)
    window.hide()
    window.show()
    expect(await page.calls(11)).toEqual([
      ['frame', { frame: true }], ['bounds', NaN, NaN, 640, 480], ['center'], ['visible', true], ['activate'], ['bounds', NaN, NaN, 500, 400], ['bounds', 30, 40, NaN, NaN],
      ['limits', 300, 200, 0, 0], ['visible', false], ['visible', true], ['activate'],
    ])
    page.send([{ op: 'event', name: 'bounds' }, { x: 30, y: 40, width: 500, height: 400 }])
    await settle()
    expect(window.getBounds()).toEqual({ x: 30, y: 40, width: 500, height: 400 })
    expect(shown).toEqual(['show', 'hide', 'show', 'resize', 'move'])
  })

  test('what the main process says to a page in one task arrives as one batch, in order, and bytes stay bytes', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    const before = page.batches.length
    window.webContents.send('a', 1)
    window.webContents.send('b', new Uint8Array([1, 2, 3]))
    window.webContents.send('c', Buffer.from('hi'))
    const got = [await page.until('ipc'), await page.until('ipc'), await page.until('ipc')]
    expect(got.map(({ head, args }) => [head.channel, ...args])).toEqual([['a', 1], ['b', new Uint8Array([1, 2, 3])], ['c', Buffer.from('hi')]])
    expect(page.batches.slice(before).map((batch) => batch.length)).toEqual([3])
    expect(page.batches.at(-1)![1]!.value!.bins.map((bin) => [...bin])).toEqual([[1, 2, 3]])
  })

  test('a scheme handled after the page said hello is served there too, standard as registered (not file:, http: or https:)', async () => {
    electron['protocol'].registerSchemesAsPrivileged([{ scheme: 'late-app2', privileges: { standard: true, secure: true } }])
    electron['protocol'].handle('late-app', () => new Response('late'))
    electron['protocol'].handle('https', () => new Response('web'))
    electron['protocol'].handle('late-app2', () => new Response('late'))
    expect(await page.calls(2)).toEqual([['scheme', 'late-app', false], ['scheme', 'late-app2', true]])
    for (const scheme of ['late-app', 'https', 'late-app2']) electron['protocol'].unhandle(scheme)
  })

  test('zoom goes to the page, which says what it became', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    window.webContents.setZoomFactor(0.8)
    window.webContents.setZoomLevel(1)
    expect(await page.calls(2)).toEqual([['zoom', 0.8], ['zoom', 1.2]])
    expect(() => window.webContents.setZoomFactor(0)).toThrow(/greater than 0/)
    page.send([{ op: 'event', name: 'zoom' }, { factor: 1.25 }])
    await settle()
    expect(window.webContents.getZoomFactor()).toBe(1.25)
  })

  test('send and invoke reach ipcMain in sequence order; handlers answer, errors come back; bytes arrive as Buffers', async () => {
    const seen: unknown[] = []
    electron['ipcMain'].on('note', (_event: unknown, n: unknown) => seen.push(n))
    electron['ipcMain'].handle('twice', (_event: unknown, n: number) => n * 2)
    electron['ipcMain'].handle('fails', () => {
      throw new RangeError('nope')
    })
    page.send([{ op: 'ipc', seq: 2, channel: 'note' }, [2]], [{ op: 'ipc', seq: 1, channel: 'note' }, [1]])
    expect(await page.request({ op: 'invoke', seq: 3, channel: 'twice' }, [21])).toBe(42)
    expect(seen).toEqual([1, 2])
    await expect(page.request({ op: 'invoke', seq: 4, channel: 'fails' }, [])).rejects.toThrow("Error invoking remote method 'fails': RangeError: nope")
    page.send([{ op: 'ipc', seq: 5, channel: 'note' }, [Buffer.from('raw')]])
    await settle()
    expect(Buffer.isBuffer(seen[2])).toBe(true)
    expect(String(seen[2])).toBe('raw')
  })

  test('a blocking sendSync does not wait for an earlier send that the blocked page has not delivered yet', async () => {
    const seen: string[] = []
    electron['ipcMain'].on('early', () => seen.push('early'))
    electron['ipcMain'].on('later', () => seen.push('later'))
    electron['ipcMain'].on('ask', (event: { returnValue: unknown }) => {
      seen.push('ask')
      event.returnValue = 'answer'
    })
    expect(await blocking({ op: 'sync', doc: 'page-1', seq: 7, channel: 'ask', args: codec.encodeArgs([]) }, 7)).toBe('answer')
    page.send([{ op: 'ipc', seq: 8, channel: 'later' }, []])
    await settle()
    expect(seen).toEqual(['ask'])
    page.send([{ op: 'ipc', seq: 6, channel: 'early' }, []])
    await settle()
    expect(seen).toEqual(['ask', 'early', 'later'])
    await expect(blocking({ op: 'sync', doc: 'page-1', seq: 7, channel: 'ask', args: codec.encodeArgs([]) }, 7)).rejects.toThrow('call 7 is out of sequence')
    await expect(blocking({ op: 'sync', doc: 'page-1', seq: 9, channel: 'ask', args: codec.encodeArgs([]) }, 9)).rejects.toThrow('unknown document page-1')
  })

  test('a second BrowserWindow opens through a page of the app, at the entry naming it, and goes straight to its page', async () => {
    const parent = electron['BrowserWindow'].fromId(1)
    await focusPage()
    const window = new electron['BrowserWindow']({ width: 420, height: 300, parent })
    const { head, args } = await page.until('call')
    expect([head.op, ...args]).toEqual(['open', window.id, [420, 300], 7, false])
    page.send([{ op: 'reply', id: head.id, ok: true }, { window: 9 }])
    const asked = start(9, `?bw=${window.id}`)
    await settle()
    void window.loadFile('child.html').catch(() => undefined)
    const answer = await asked
    expect([answer.status, answer.headers.get('location')]).toEqual([302, 'http://acde.local/child.html'])
    child = await TestPage.open(9)
    const welcome = await child.hello('page-9', 9, 'http://acde.local/child.html')
    expect(welcome.bw).toBe(window.id)
    expect(electron['BrowserWindow'].getAllWindows().length).toBe(2)
  })

  test('a page the BrowserWindow loads after the entry sent the window on, before its hello, is where the document goes next', async () => {
    await focusPage()
    const window = new electron['BrowserWindow']({ width: 300, height: 200, show: false })
    const { head } = await page.until('call')
    page.send([{ op: 'reply', id: head.id, ok: true }, { window: 15 }])
    const asked = start(15, `?bw=${window.id}`)
    await settle()
    void window.loadFile('first.html').catch(() => undefined)
    expect((await asked).headers.get('location')).toBe('http://acde.local/first.html')
    void window.loadFile('second.html').catch(() => undefined)
    const late = await TestPage.open(15)
    const welcome = await late.hello('late-15', 15, 'http://acde.local/first.html')
    expect([welcome.bw, welcome.navigate]).toEqual([window.id, 'http://acde.local/second.html'])
    late.close()
    window.destroy()
  })

  test('a window that still shows a document is not taken for a BrowserWindow; another window is', async () => {
    await focusPage()
    const window = new electron['BrowserWindow']({ width: 300, height: 200, show: false })
    const { head } = await page.until('call')
    page.send([{ op: 'reply', id: head.id, ok: true }, { window: 44 }])
    const shown = await TestPage.open(43)
    await shown.hello('shown-43', 43, 'http://acde.local/__acde_electron/boot.html', { boot: true })
    const refused = await start(43, `?bw=${window.id}`)
    expect(refused.headers.get('location')).toBe('http://acde.local/__acde_electron/boot.html')
    const asked = start(44, `?bw=${window.id}`)
    await settle()
    void window.loadFile('taken.html').catch(() => undefined)
    expect((await asked).headers.get('location')).toBe('http://acde.local/taken.html')
    shown.close()
    window.destroy()
  }, 15_000)

  test('the boot page still claims a window for a runtime that cannot open it at the entry naming it', async () => {
    await focusPage()
    const window = new electron['BrowserWindow']({ width: 300, height: 200, show: false })
    const { head } = await page.until('call')
    expect(head.op).toBe('open')
    page.send([{ op: 'reply', id: head.id, ok: true }, { window: 11 }])
    const boot = await TestPage.open(11)
    expect(boot.prefs).toBeNull()
    const welcome = await boot.hello('boot-11', 11, 'http://acde.local/__acde_electron/boot.html', { boot: true, bw: window.id })
    expect(welcome.bw).toBe(window.id)
    void window.loadFile('third.html').catch(() => undefined)
    const { head: call, args } = await boot.until('call')
    expect([call.op, ...args]).toEqual(['navigate', 'http://acde.local/third.html'])
    boot.close()
    window.destroy()
  })

  test('who a page is comes from the runtime: a socket without the window, a different window number and a stolen window are refused', async () => {
    await expect(TestPage.open(null)).rejects.toThrow('refused')
    await expect(TestPage.open(7, '/__acde_electron/elsewhere')).rejects.toThrow('refused')
    const liar = await TestPage.open(9)
    await expect(liar.hello('liar-1', 7, 'http://acde.local/')).rejects.toThrow('the page says window 7, the runtime says 9')
    expect((await liar.closed).code).toBe(1008)
    await focusPage()
    const pending = new electron['BrowserWindow']({ width: 300, height: 200 })
    await page.until('call')
    const stolen = await start(7, `?bw=${pending.id}`)
    expect(stolen.headers.get('location')).toBe('http://acde.local/index.html')
    const intruder = await TestPage.open(7)
    await expect(intruder.hello('intruder-1', 7, 'http://acde.local/__acde_electron/boot.html', { boot: true, bw: pending.id })).rejects.toThrow(
      'window 7 already has a document',
    )
    pending.destroy()
    const twins = await Promise.all([TestPage.open(7), TestPage.open(7)])
    const twice = await Promise.allSettled(twins.map((twin, i) => twin.hello(`twin-${i + 1}`, 7, 'http://acde.local/')))
    expect(twice.map((r) => r.status)).toEqual(['rejected', 'rejected'])
  }, 15_000)

  test('a document says hello once and first; a socket that breaks the framing is cut off', async () => {
    const early = await TestPage.open(7)
    early.send([{ op: 'ipc', seq: 1, channel: 'x' }, []])
    expect((await early.closed).code).toBe(1008)
    const twice = await TestPage.open(13)
    void twice.hello('once-1', 13, 'http://acde.local/').catch(() => undefined)
    const second = twice.hello('once-2', 13, 'http://acde.local/').catch((error: Error) => error)
    expect((await twice.closed).code).toBe(1008)
    expect(await second).toBeInstanceOf(Error)
    const garbled = await TestPage.open(13)
    garbled.raw(new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0, 9, 1]))
    expect((await garbled.closed).code).toBe(1007)
    const huge = await TestPage.open(13)
    huge.raw(new Uint8Array(Wire.CHUNK + 2))
    expect((await huge.closed).code).toBe(1009)
  })

  test('before hello a socket gets small batches, few sockets and a short time; after it, batches up to the page limit', async () => {
    const early = await TestPage.open(61)
    early.raw(new Uint8Array(Wire.CHUNK + 1).fill(0).map((_, i) => (i === 0 ? 1 : 0)))
    early.raw(new Uint8Array([1, 0, 0]))
    expect((await early.closed).code).toBe(1007)
    const open = await Promise.all([1, 2, 3, 4].map(() => TestPage.open(62)))
    await expect(TestPage.open(62)).rejects.toThrow('refused')
    open[0]!.close()
    await open[0]!.closed
    await settle()
    const again = await TestPage.open(62)
    for (const page of [...open.slice(1), again]) page.close()
    const hub = Hub as unknown as { GREETING_MS: number }
    const wait = hub.GREETING_MS
    hub.GREETING_MS = 100
    try {
      const silent = await TestPage.open(63)
      expect((await silent.closed).code).toBe(1008)
    } finally {
      hub.GREETING_MS = wait
    }
    const big = new Uint8Array(3 << 20).map((_, i) => i & 255)
    const got: Uint8Array[] = []
    electron['ipcMain'].on('big', (_event: unknown, bytes: Uint8Array) => got.push(bytes))
    page.send([{ op: 'ipc', seq: seq++, channel: 'big' }, [big]])
    for (let i = 0; i < 100 && got.length === 0; i++) await settle()
    expect([got[0]!.length, Buffer.compare(Buffer.from(got[0]!), Buffer.from(big))]).toEqual([3 << 20, 0])
  }, 15_000)

  test('a main-process listener that throws is its uncaught exception; the page\'s socket stays', async () => {
    const thrown: unknown[] = []
    const caught = (error: unknown) => thrown.push(error)
    process.on('uncaughtException', caught)
    electron['ipcMain'].on('throws', () => {
      throw new Error('listener failed')
    })
    try {
      page.send([{ op: 'ipc', seq: seq++, channel: 'throws' }, []])
      expect(await page.request({ op: 'invoke', seq: seq++, channel: 'twice' }, [4])).toBe(8)
      await settle()
      expect(thrown.map((error) => (error as Error).message)).toEqual(['listener failed'])
    } finally {
      process.off('uncaughtException', caught)
    }
  })

  test('a value that does not decode drops the page\'s document and nothing else; a port message that does not decode is dropped', async () => {
    const bad = await TestPage.open(71)
    await bad.hello('bad-71', 71, 'http://acde.local/')
    const head = new TextEncoder().encode(JSON.stringify({ op: 'ipc', seq: 1, channel: 'x' }))
    const value = new TextEncoder().encode('{"$":')
    const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
    bad.raw(new Uint8Array([0, ...u32(1), ...u32(head.length), ...head, ...u32(value.length), ...value, ...u32(0)]))
    expect((await bad.closed).code).toBe(1007)
    await settle()
    expect(electron['BrowserWindow'].getAllWindows().length).toBeGreaterThan(0)
    expect(await page.request({ op: 'invoke', seq: seq++, channel: 'twice' }, [5])).toBe(10)
    const { port1, port2 } = new electron['MessageChannelMain']()
    const heard: unknown[] = []
    port1.on('message', (event: { data: unknown }) => heard.push(event.data))
    port1.start()
    electron['BrowserWindow'].fromId(1).webContents.postMessage('bad-port', null, [port2])
    const id = (await page.until('ipc')).head.ports![0]!
    const portHead = new TextEncoder().encode(JSON.stringify({ op: 'port', seq: seq++, id }))
    page.raw(new Uint8Array([0, ...u32(1), ...u32(portHead.length), ...portHead, ...u32(value.length), ...value, ...u32(0)]))
    page.send([{ op: 'port', seq: seq++, id }, 'after'])
    for (let i = 0; i < 50 && heard.length === 0; i++) await settle()
    expect(heard).toEqual(['after'])
  })

  test('the first thing a socket hears is whether its window keeps the preload apart (contextIsolation)', async () => {
    const own = await TestPage.open(7)
    const stranger = await TestPage.open(404)
    expect([own.prefs, stranger.prefs]).toEqual([true, null])
    own.close()
    stranger.close()
  })

  test('a document id names its MessagePorts alone: ids with dots, utility prefixes or other characters are refused', async () => {
    for (const doc of ['u3', 'page-1.5', 'a-b.c', 'Page-1', '', 'm1']) {
      const socket = await TestPage.open(21)
      await expect(socket.hello(doc, 21, 'http://acde.local/')).rejects.toThrow('a document id is')
    }
  })

  test('a document keeps the origin it said hello with: a later URL under another origin is not taken', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    const before = window.webContents.getURL()
    electron['protocol'].handle('probe-scheme', () => new Response('x'))
    try {
      page.send([{ op: 'event', name: 'loaded' }, { url: 'probe-scheme://h/', title: 'Probe' }])
      await settle()
      expect(window.webContents.getURL()).toBe(before)
      page.send([{ op: 'event', name: 'loaded' }, { url: 'http://acde.local/index.html#moved', title: 'Probe' }])
      await settle()
      expect(window.webContents.getURL()).toBe('file:///pkg/web/index.html#moved')
    } finally {
      electron['protocol'].unhandle('probe-scheme')
      page.send([{ op: 'event', name: 'loaded' }, { url: 'http://acde.local/index.html', title: 'Probe' }])
      await settle()
    }
  })

  test('only a window that is not sandboxed reaches Node.js in the main process', async () => {
    await expect(child.request({ op: 'node', seq: 1, module: 'os', member: 'platform' }, [])).rejects.toThrow(/a sandboxed window has no Node.js/)
  })

  let seq = 9

  test('webContents.postMessage hands a MessagePortMain to the page, which talks back on it and closes it', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    const { port1, port2 } = new electron['MessageChannelMain']()
    const got: unknown[] = []
    port1.on('message', (event: { data: unknown }) => got.push(event.data))
    let closed = false
    port1.on('close', () => (closed = true))
    port1.start()
    port1.postMessage('queued for the page')
    window.webContents.postMessage('take-port', { why: 'test' }, [port2])
    const ipc = await page.until('ipc')
    expect([ipc.head.channel, ipc.args, ipc.head.ports?.length]).toEqual(['take-port', [{ why: 'test' }], 1])
    const id = ipc.head.ports![0]!
    const queued = await page.until('port')
    expect([queued.head.id, queued.value]).toEqual([id, 'queued for the page'])
    page.send([{ op: 'port', seq: seq++, id }, { back: new Uint8Array([7]) }])
    await settle()
    expect(got).toEqual([{ back: new Uint8Array([7]) }])
    child.send([{ op: 'port', seq: 2, id }, 'not yours'])
    await settle()
    expect(got).toEqual([{ back: new Uint8Array([7]) }])
    page.send([{ op: 'portclose', seq: seq++, id }])
    await settle()
    expect(closed).toBe(true)
  })

  test('ipcRenderer.postMessage gives the main process event.ports; webContents.ipc answers before ipcMain', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    const seen: string[] = []
    let received: { ports: unknown[]; senderFrame: { url: string; origin: string } } | null = null
    electron['ipcMain'].on('give-port', (event: typeof received) => {
      seen.push('ipcMain')
      received = event
    })
    window.webContents.ipc.on('give-port', () => seen.push('webContents.ipc'))
    electron['ipcMain'].handle('who', () => 'ipcMain')
    window.webContents.ipc.handle('who', () => 'webContents.ipc')
    page.send([{ op: 'ipc', seq: seq++, channel: 'give-port', ports: ['page-1.1', 'other.1'] }, ['hello']])
    expect(await page.request({ op: 'invoke', seq: seq++, channel: 'who' }, [])).toBe('webContents.ipc')
    expect(seen).toEqual(['webContents.ipc', 'ipcMain'])
    expect(received!.ports.length).toBe(1)
    expect([received!.senderFrame.url, received!.senderFrame.origin]).toEqual(['file:///pkg/web/index.html', 'file://'])
    window.webContents.ipc.removeHandler('who')
    expect(await page.request({ op: 'invoke', seq: seq++, channel: 'who' }, [])).toBe('ipcMain')
    const port = received!.ports[0] as { postMessage(data: unknown): void }
    port.postMessage('to the page port')
    const message = await page.until('port')
    expect([message.head.id, message.value]).toEqual(['page-1.1', 'to the page port'])
  })

  test('a utility process gets parentPort, argv and a port from the page; the page and the child talk over it, bytes included', async () => {
    const web = join(placed, 'web')
    mkdirSync(web, { recursive: true })
    writeFileSync(join(web, 'child.mjs'), `
      import electron, { parentPort } from 'electron'
      console.log('child up')
      process.parentPort.on('message', (event) => {
        if (event.data === 'about') process.parentPort.postMessage({ argv: process.argv.slice(2), type: process.type, same: parentPort === process.parentPort, electron: process.versions.electron, fetch: typeof electron.net.fetch })
        if (event.data === 'port') {
          const [port] = event.ports
          port.on('message', (inner) => {
            if (inner.data === 'pass') inner.ports[0].postMessage('over the passed port')
            else if (inner.data instanceof Uint8Array) port.postMessage(inner.data.map((n) => n * 2))
            else port.postMessage('echo:' + inner.data)
          })
          port.start()
        }
        if (event.data === 'exit') process.exit(3)
      })
    `)
    const utility = electron['utilityProcess'].fork(join(web, 'child.mjs'), ['--flag', 'x'], { serviceName: 'probe-service', stdio: 'pipe' })
    const out: string[] = []
    utility.stdout.on('data', (chunk: Buffer) => out.push(String(chunk)))
    await new Promise((resolve) => utility.once('spawn', resolve))
    expect(typeof utility.pid).toBe('number')
    const next = () => new Promise<unknown>((resolve) => utility.once('message', resolve))
    utility.postMessage('about')
    expect(await next()).toEqual({ argv: ['--flag', 'x'], type: 'utility', same: true, electron: '39.2.0', fetch: 'function' })

    const { port1, port2 } = new electron['MessageChannelMain']()
    const heard: unknown[] = []
    port1.on('message', (event: { data: unknown }) => heard.push(event.data))
    port1.start()
    utility.postMessage('port', [port2])
    port1.postMessage('main')
    const extra = new electron['MessageChannelMain']()
    const viaPassed: unknown[] = []
    extra.port1.on('message', (event: { data: unknown }) => viaPassed.push(event.data))
    extra.port1.start()
    port1.postMessage('pass', [extra.port2])

    let pagePort: unknown = null
    electron['ipcMain'].once('page-port', (event: { ports: unknown[] }) => (pagePort = event.ports[0]))
    page.send([{ op: 'ipc', seq: seq++, channel: 'page-port', ports: ['page-1.2'] }, []])
    await settle()
    utility.postMessage('port', [pagePort])
    page.send([{ op: 'port', seq: seq++, id: 'page-1.2' }, 'page'], [{ op: 'port', seq: seq++, id: 'page-1.2' }, new Uint8Array([1, 2, 3])])
    const echoed = [await page.until('port'), await page.until('port')]
    expect(echoed.map(({ head, value }) => [head.id, value])).toEqual([['page-1.2', 'echo:page'], ['page-1.2', new Uint8Array([2, 4, 6])]])
    for (let i = 0; i < 50 && (heard.length < 1 || viaPassed.length < 1); i++) await settle()
    expect([heard, viaPassed]).toEqual([['echo:main'], ['over the passed port']])

    let portClosed = false
    port1.on('close', () => (portClosed = true))
    const exited = new Promise<number>((resolve) => utility.once('exit', resolve))
    const gone = new Promise<unknown>((resolve) => electron['app'].once('child-process-gone', (_event: unknown, details: unknown) => resolve(details)))
    utility.postMessage('exit')
    expect(await exited).toBe(3)
    expect(await gone).toEqual({ type: 'Utility', reason: 'abnormal-exit', exitCode: 3, serviceName: 'probe-service', name: 'probe-service' })
    expect((await page.until('portclose')).head.id).toBe('page-1.2')
    await settle()
    expect([portClosed, utility.pid, out.join('')]).toEqual([true, undefined, 'child up\n'])
  }, 20_000)

  test('the two ends of one MessageChannelMain go to two windows, which then talk to each other', async () => {
    const first = electron['BrowserWindow'].fromId(1)
    const second = electron['BrowserWindow'].getAllWindows().find((window: { id: number }) => window.id !== 1)
    const { port1, port2 } = new electron['MessageChannelMain']()
    first.webContents.postMessage('pair', 'first', [port1])
    second.webContents.postMessage('pair', 'second', [port2])
    const [one, two] = [(await page.until('ipc')).head.ports![0]!, (await child.until('ipc')).head.ports![0]!]
    page.send([{ op: 'port', seq: seq++, id: one }, 'across windows'])
    const arrived = await child.until('port')
    expect([arrived.head.id, arrived.value]).toEqual([two, 'across windows'])
    child.send([{ op: 'portclose', seq: 3, id: two }])
    expect((await page.until('portclose')).head.id).toBe(one)
  })

  test('a close the main process prevents keeps the window; app paths sit in the app\'s data', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    const prevent = (event: { preventDefault(): void }) => event.preventDefault()
    window.on('close', prevent)
    expect(await page.request({ op: 'close' })).toBe(false)
    window.off('close', prevent)
    expect(await page.request({ op: 'close' })).toBe(true)
    expect(electron['app'].getPath('userData')).toBe(process.env['ACDE_APP_DATA'])
    expect(electron['app'].getPath('appData')).toBe(process.env['ACDE_APP_DATA'])
    const places = tmp()
    Object.assign(process.env, { ACDE_PLACES: places, XDG_DOCUMENTS_DIR: join(places, 'documents') })
    try {
      expect([electron['app'].getPath('home'), electron['app'].getPath('documents')]).toEqual([places, join(places, 'documents')])
    } finally {
      delete process.env['ACDE_PLACES']
      delete process.env['XDG_DOCUMENTS_DIR']
    }
    expect([electron['app'].getName(), electron['app'].getVersion(), process.versions.electron]).toEqual(['Probe', '1.2.3', '39.2.0'])
  })

  test('a window that goes away tells @electron/remote\'s registry: render-view-deleted with its id, then destroyed', () => {
    const window = new electron['BrowserWindow']({ show: false })
    const seen: unknown[] = []
    window.webContents.on('render-view-deleted', (_event: unknown, id: unknown) => seen.push(['render-view-deleted', id]))
    window.webContents.on('destroyed', () => seen.push('destroyed'))
    window.destroy()
    expect(seen).toEqual([['render-view-deleted', window.id], 'destroyed'])
    expect(window.webContents.getOwnerBrowserWindow()).toBeNull()
  })

  test('net.fetch reads file: URLs, asks the app\'s schemes unless told to bypass them; the runtime\'s acde-scheme requests reach the handler, a path never does', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'page.html'), '<p>hi</p>')
    const file = pathToFileURL(join(dir, 'page.html')).href
    const got = await electron['net'].fetch(file)
    expect([got.status, got.headers.get('content-type'), await got.text()]).toEqual([200, 'text/html', '<p>hi</p>'])
    expect(await (await electron['session'].defaultSession.fetch(file, { method: 'HEAD' })).text()).toBe('')
    await expect(electron['net'].fetch(pathToFileURL(join(dir, 'gone.html')).href)).rejects.toThrow(/ERR_FILE_NOT_FOUND/)
    await expect(electron['net'].fetch('gopher://x/')).rejects.toThrow(/ERR_UNKNOWN_URL_SCHEME/)
    electron['protocol'].handle('probe-res', (request: Request) =>
      new URL(request.url).pathname === '/refused' ? Response.error() : electron['net'].fetch(file, { bypassCustomProtocolHandlers: true }))
    expect(await (await electron['net'].fetch('probe-res://app/page.html')).text()).toBe('<p>hi</p>')
    const page = (path: string, scheme: string | null, window = '7') =>
      fetch(`http://127.0.0.1:${port}${path}`, { headers: {
        'acde-window': window,
        ...(scheme && { 'acde-scheme': scheme, 'acde-scheme-url': `${scheme}://app${path}` }),
      } })
    const served = await page('/page.html?x=1', 'probe-res')
    expect([served.status, await served.text()]).toEqual([200, '<p>hi</p>'])
    await expect(page('/refused', 'probe-res')).rejects.toThrow()
    expect((await page('/page.html', null)).status).toBe(404)
    expect((await fetch(`http://127.0.0.1:${port}/page.html`, {
      headers: { 'acde-window': '7', 'acde-scheme': 'probe-res' },
    })).status).toBe(404)
    expect((await fetch(`${base}/protocol/probe-res/~app/page.html`, { headers: { 'acde-window': '7' } })).status).toBe(404)
    expect((await fetch(`${base}/app/package.json`, { headers: { 'acde-window': '7' } })).status).toBe(403)
    expect((await fetch(`${base}/app/package.json?doc=page-1`, { headers: { 'acde-window': '9' } })).status).toBe(403)
    expect((await fetch(`${base}/app/package.json?doc=page-1`)).status).toBe(403)
    expect((await fetch(`${base}/app/package.json?doc=page-1`, { headers: { 'acde-window': '7' } })).status).toBe(404)
    electron['protocol'].unhandle('probe-res')
  })

  test('leaving for a URL the main process gave is did-start-navigation, not will-navigate', async () => {
    const contents = electron['BrowserWindow'].fromId(1).webContents
    const seen: string[] = []
    const will = () => seen.push('will')
    const started = (_: unknown, url: string, inPlace: boolean, main: boolean) => seen.push(`started ${url} ${inPlace} ${main}`)
    contents.on('will-navigate', will)
    contents.on('did-start-navigation', started)
    page.send([{ op: 'event', name: 'navigating' }, { url: 'http://acde.local/next.html' }])
    await settle()
    contents.off('will-navigate', will)
    contents.off('did-start-navigation', started)
    expect(seen).toEqual(['started file:///pkg/web/next.html false true'])
  })

  test('a session\'s protocol is the protocol module, so handlers registered through either serve the windows', async () => {
    expect(electron['session'].defaultSession.protocol).toBe(electron['protocol'])
    expect(electron['session'].fromPartition('persist:x').protocol).toBe(electron['protocol'])
    electron['session'].defaultSession.protocol.handle('probe-file', () => new Response('served'))
    expect(electron['protocol'].isProtocolHandled('probe-file')).toBe(true)
    electron['session'].defaultSession.protocol.unhandle('probe-file')
    expect(electron['protocol'].isProtocolHandled('probe-file')).toBe(false)
  })

  test('a pick in a window\'s menu runs with that window focused, though a desktop menu bar took the keyboard; one window is focused at a time', async () => {
    const [window] = electron['BrowserWindow'].getAllWindows()
    const seen: unknown[] = []
    electron['Menu'].setApplicationMenu(electron['Menu'].buildFromTemplate([{ label: 'File', submenu: [{ id: 'which', label: 'Which', click: (_item: unknown, from: unknown) => {
      seen.push([electron['BrowserWindow'].getFocusedWindow() === window, from === window])
    } }] }]))
    page.send([{ op: 'event', name: 'focus' }, { on: true }])
    await settle()
    const blurred: unknown[] = []
    window.once('blur', () => blurred.push('blur'))
    window.once('focus', () => blurred.push('focus'))
    page.send([{ op: 'event', name: 'focus' }, { on: false }])
    await settle()
    expect([blurred, electron['BrowserWindow'].getFocusedWindow()]).toEqual([['blur'], null])
    page.send([{ op: 'menu', item: 'which', accelerator: false }])
    await settle()
    expect(seen).toEqual([[true, true]])
    expect(blurred).toEqual(['blur', 'focus'])
    const other = electron['BrowserWindow'].getAllWindows().find((w: unknown) => w !== window)
    window.once('blur', () => blurred.push('blur again'))
    child.close()
    await child.closed
    child = await TestPage.open(9)
    await child.hello('focus-9', 9, 'http://acde.local/child.html')
    expect([electron['BrowserWindow'].getFocusedWindow() === other, window.isFocused(), other.isFocused(), blurred.at(-1)]).toEqual([true, false, true, 'blur again'])
    electron['Menu'].setApplicationMenu(null)
  })

  test('when its document goes, the window waits for the next one; one that never comes closes it', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    let gone = false
    window.on('closed', () => (gone = true))
    page.close()
    await settle()
    expect(gone).toBe(false)
    page = await TestPage.open(7)
    const welcome = await page.hello('page-2', 7, 'http://acde.local/index.html')
    expect([welcome.bw, gone]).toEqual([1, false])
  })

  test('with no BrowserWindow left, a launch window\'s boot page is adopted by the next one (a runtime that does not take redirects)', async () => {
    for (const window of electron['BrowserWindow'].getAllWindows()) window.closed()
    expect(electron['BrowserWindow'].getAllWindows().length).toBe(0)
    const boot = await TestPage.open(31)
    const welcome = await boot.hello('boot-31', 31, 'http://acde.local/__acde_electron/boot.html', { boot: true })
    expect(welcome.bw).toBeNull()
    const window = new electron['BrowserWindow']({ width: 640, height: 480 })
    void window.loadFile('again.html').catch(() => undefined)
    const { head, args } = await boot.until('call')
    expect([head.op, ...args]).toEqual(['bound', window.id, 'Probe', 'http://acde.local/again.html'])
    boot.close()
  })

  test('launch windows the app makes no BrowserWindow for (a reloaded main process had more) close, telling the app nothing', async () => {
    for (const window of electron['BrowserWindow'].getAllWindows()) window.closed()
    const told: string[] = []
    const second = () => told.push('second-instance')
    electron['app'].on('second-instance', second)
    const first = start(51)
    const other = start(52)
    await settle()
    const window = new electron['BrowserWindow']({ width: 640, height: 480 })
    void window.loadFile('one.html').catch(() => undefined)
    expect((await first).headers.get('location')).toBe('http://acde.local/one.html')
    expect((await other).headers.get('location')).toBe('http://acde.local/__acde_electron/boot.html')
    const spare = await TestPage.open(52)
    await spare.hello('spare-52', 52, 'http://acde.local/__acde_electron/boot.html', { boot: true })
    const { head } = await spare.until('call')
    expect(head.op).toBe('destroy')
    electron['app'].off('second-instance', second)
    expect(told).toEqual([])
    spare.close()
  }, 15_000)
})

describe('a page of the app\'s own scheme reads the app\'s files through the main process', () => {
  test('require reads the hub\'s package files for its document from another origin, and the app\'s files themselves on the app\'s origin', async () => {
    const { appFileUrl } = await import('../../src/electron/runtime/protocol.ts')
    expect(appFileUrl('http://acde.local/node_modules/x/index.js?v=1#h', 'app://obsidian.md', 'd1-x')).toBe('/__acde_electron/app/node_modules/x/index.js?doc=d1-x')
    expect(appFileUrl('http://acde.local/preload.js', 'http://acde.local', 'd1-x')).toBe('http://acde.local/preload.js')
    expect(appFileUrl('app://obsidian.md/x.js', 'app://obsidian.md', 'd1-x')).toBe('app://obsidian.md/x.js')
  })

  test('the package files are files inside the app only: no way out, no dot files, no folders', async () => {
    const { symlinkSync } = await import('node:fs')
    const root = tmp()
    const outside = tmp()
    mkdirSync(join(root, 'lib'))
    writeFileSync(join(root, 'lib', 'a.js'), 'inside')
    writeFileSync(join(root, '.env'), 'SECRET=1')
    writeFileSync(join(outside, 'secret.txt'), 'outside')
    symlinkSync(join(outside, 'secret.txt'), join(root, 'lib', 'out.txt'))
    symlinkSync(join(root, 'lib', 'a.js'), join(root, 'lib', 'alias.js'))
    const read = async (pathname: string) => {
      const bytes = await Places.packageFile(root, pathname)
      return bytes ? new TextDecoder().decode(bytes) : null
    }
    expect(await read('/lib/a.js')).toBe('inside')
    expect(await read('/lib/alias.js')).toBe('inside')
    for (const refused of ['/../' + outside.split('/').pop() + '/secret.txt', '/lib/%2e%2e/%2e%2e/etc/passwd', '/lib/out.txt', '/.env', '/lib/../.env', '/lib', '/', '/lib/%ZZ', '/lib/a.js%00']) {
      expect(await read(refused)).toBeNull()
    }
  })
})
