import { afterAll, describe, expect, test } from 'bun:test'
import { Codec } from '../../src/electron/runtime/codec.ts'
import { ElectronBindings } from '../../src/electron/runtime/bindings.ts'
import { NodeBridge } from '../../src/electron/runtime/main/node-bridge.ts'
import { Places } from '../../src/electron/runtime/main/config.ts'
import { LISTENING, electronModule, originalFs, packagedArgv } from '../../src/electron/runtime/main/index.ts'
import { appMenus, shortcutOf, type AppMenuItemWire } from '../../src/electron/runtime/menus.ts'
import { Menu, MenuItem } from '../../src/electron/runtime/main/menu.ts'
import { ElectronShim } from '../../src/electron/shim.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MenuNode, ToPage, Welcome } from '../../src/electron/runtime/protocol.ts'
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
  const places = new Places('/pkg/web', (scheme) => scheme === 'vscode-file')

  test('loadFile and file: URLs inside the app map to the page origin, outside ones do not', () => {
    expect(places.urlOfFile('index.html')).toBe('http://acde.local/index.html')
    expect(places.urlOfFile('/pkg/web/sub dir/a.html', { query: { x: '1' }, hash: 'top' })).toBe('http://acde.local/sub%20dir/a.html?x=1#top')
    expect(places.urlOfFile('/etc/passwd')).toBeNull()
    expect(places.pageUrl('file:///pkg/web/index.html?a=b#c')).toBe('http://acde.local/index.html?a=b#c')
    expect(places.pageUrl('https://example.com/')).toBeNull()
  })

  test('webContents.getURL answers with the file: URL the app gave, or the URL of the app\'s own protocol', () => {
    expect(places.fileUrl('http://acde.local/sub%20dir/a.html?x=1')).toBe('file:///pkg/web/sub%20dir/a.html?x=1')
    const served = places.fileUrl('http://acde.local/__acde_electron/protocol/vscode-file/~vscode-app/out/index.html?a=1#b')
    expect(served).toBe('vscode-file://vscode-app/out/index.html?a=1#b')
    expect([Places.originOf(served), Places.originOf('file:///pkg/web/index.html'), Places.originOf('https://x.dev/a')]).toEqual([
      'vscode-file://vscode-app', 'file://', 'https://x.dev',
    ])
  })

  test('a page under a scheme the app does not handle keeps its acde URL, so it names no other origin', () => {
    const page = 'http://acde.local/__acde_electron/protocol/https/~bank.example/login'
    expect(places.fileUrl(page)).toBe(page)
    expect(Places.originOf(places.fileUrl(page))).toBe('http://acde.local')
  })

  test('a page of a scheme the app handles answers with that URL, and its frame has the scheme\'s origin', () => {
    const given = 'vscode-file://vscode-app/pkg/web/out/work%20bench.html?x=1#y'
    const page = Places.protocolPage(new URL(given))
    expect(page).toBe('http://acde.local/__acde_electron/protocol/vscode-file/~vscode-app/pkg/web/out/work%20bench.html?x=1#y')
    const serving = new Places('/pkg/web', (scheme) => ['vscode-file', 'app'].includes(scheme))
    expect(serving.fileUrl(page)).toBe(given)
    expect(serving.fileUrl(Places.protocolPage(new URL('app://./index.html')))).toBe('app://./index.html')
    expect(serving.fileUrl(Places.protocolPage(new URL('app:///index.html')))).toBe('app:///index.html')
    expect(Places.protocolTarget('/__acde_electron/protocol/app/x/y')).toBeNull()
    expect([Places.originOf(given), Places.originOf('nonsense')]).toEqual(['vscode-file://vscode-app', ''])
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
  const info = {
    x: 0, y: 0, visible: false, width: 800, height: 600, screen: { width: 1440, height: 900, availWidth: 1440, availHeight: 860 },
    scale: 2, dark: false, state: 'normal', focused: true, title: '',
  }
  const windows: Record<string, number> = { 'boot-1': 7, 'page-1': 7, 'boot-2': 9, 'page-9': 9, 'intruder-1': 7, 'twin-1': 7, 'twin-2': 7, 'liar-1': 7, 'focus-9': 9 }
  const rpc = async (message: Record<string, unknown>, sender = windows[String(message['doc'])] ?? 0) => {
    const response = await fetch(`${base}/rpc`, { method: 'POST', body: JSON.stringify(message), headers: { 'acde-window': String(sender) } })
    const { ok, value } = (await response.json()) as { ok: boolean; value: string }
    const decoded = new Codec().decode(value)
    if (!ok) throw decoded
    return decoded
  }
  const events = async (doc: string) => {
    const response = await fetch(`${base}/events?doc=${doc}`, { headers: { 'acde-window': String(windows[doc] ?? 0) } })
    const reader = response.body!.getReader()
    let text = ''
    return {
      async next(): Promise<ToPage> {
        for (;;) {
          const at = text.indexOf('\n\n')
          if (at >= 0) {
            const block = text.slice(0, at)
            text = text.slice(at + 2)
            const data = block.split('\n').find((line) => line.startsWith('data: '))
            if (data) return JSON.parse(data.slice(6)) as ToPage
            continue
          }
          const { value } = await reader.read()
          text += new TextDecoder().decode(value)
        }
      },
      close: () => reader.cancel(),
    }
  }
  await electron['app'].whenReady()
  let pageStream: Awaited<ReturnType<typeof events>> | null = null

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

  test('the launch window is adopted by the first BrowserWindow and sent to the page it loads', async () => {
    electron['protocol'].handle('probe-app', () => new Response('x'))
    const welcome = (await rpc({ op: 'hello', doc: 'boot-1', window: 7, url: 'http://acde.local/__acde_electron/boot.html', boot: true, bw: null, info })) as Welcome
    expect(welcome.bw).toBeNull()
    expect([welcome.appPath, welcome.resourcesPath]).toEqual(['/pkg/web', '/pkg/resources'])
    expect(welcome.schemes).toContain('probe-app')
    expect(welcome.userAgent).toBeNull()
    electron['protocol'].unhandle('probe-app')
    const stream = await events('boot-1')
    const window = new electron['BrowserWindow']({ width: 640, height: 480, webPreferences: { preload: '/pkg/web/preload.js' } })
    void window.loadFile('index.html')
    const calls: Extract<ToPage, { t: 'call' }>[] = []
    for (let call = (await stream.next()) as Extract<ToPage, { t: 'call' }>; ; call = (await stream.next()) as Extract<ToPage, { t: 'call' }>) {
      calls.push(call)
      if (call.op === 'bound') break
    }
    expect(calls.map((call) => [call.op, ...new Codec().decodeArgs(call.args)])).toEqual([['bound', window.id, 'Probe', 'http://acde.local/index.html']])
    await stream.close()
    const page = (await rpc({ op: 'hello', doc: 'page-1', window: 7, url: 'http://acde.local/index.html', boot: false, bw: null, info })) as Welcome
    expect([page.bw, page.prefs?.preload, page.prefs?.sandbox, page.prefs?.contextIsolation]).toEqual([window.id, 'http://acde.local/preload.js', true, true])
    expect(page.versions['electron']).toBe('39.2.0')
    expect(page.userAgent).toMatch(/ probe\/1\.2\.3 Chrome\/142\.0\.0\.0 Electron\/39\.2\.0 /)
    expect(window.webContents.isOffscreen()).toBe(false)
    expect(window.webContents.getOwnerBrowserWindow()).toBe(window)
    expect(window.webContents.getLastWebPreferences()?.contextIsolation).toBe(true)
    expect([window.webContents.zoomLevel, window.webContents.zoomFactor]).toEqual([0, 1])
    window.webContents.setUserAgent('Custom/1')
    expect(window.webContents.getUserAgent()).toBe('Custom/1')
    pageStream = await events('page-1')
  })

  test('BrowserWindow frame, geometry and visibility become calls on the window, and the page tells where it is', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    const shown: string[] = []
    window.on('show', () => shown.push('show'))
    window.on('hide', () => shown.push('hide'))
    window.on('move', () => shown.push('move'))
    window.on('resize', () => shown.push('resize'))
    await rpc({ op: 'event', doc: 'page-1', name: 'loaded', data: new Codec().encode({ url: 'http://acde.local/index.html', title: 'Probe' }) })
    window.setSize(500, 400)
    window.setPosition(30, 40)
    window.setMinimumSize(300, 200)
    window.hide()
    window.show()
    const calls: unknown[][] = []
    while (calls.length < 11) {
      const call = (await pageStream!.next()) as Extract<ToPage, { t: 'call' }>
      calls.push([call.op, ...new Codec().decodeArgs(call.args)])
    }
    expect(calls).toEqual([
      ['frame', { frame: true }], ['bounds', NaN, NaN, 640, 480], ['center'], ['visible', true], ['activate'], ['bounds', NaN, NaN, 500, 400], ['bounds', 30, 40, NaN, NaN],
      ['limits', 300, 200, 0, 0], ['visible', false], ['visible', true], ['activate'],
    ])
    await rpc({ op: 'event', doc: 'page-1', name: 'bounds', data: new Codec().encode({ x: 30, y: 40, width: 500, height: 400 }) })
    expect(window.getBounds()).toEqual({ x: 30, y: 40, width: 500, height: 400 })
    expect(shown).toEqual(['show', 'hide', 'show', 'resize', 'move'])
  })

  test('a scheme handled after the page said hello is aliased there too (not file:, http: or https:)', async () => {
    electron['protocol'].handle('late-app', () => new Response('late'))
    electron['protocol'].handle('https', () => new Response('web'))
    electron['protocol'].handle('late-app2', () => new Response('late'))
    const calls: unknown[][] = []
    while (calls.length < 2) {
      const call = (await pageStream!.next()) as Extract<ToPage, { t: 'call' }>
      calls.push([call.op, ...new Codec().decodeArgs(call.args)])
    }
    expect(calls).toEqual([['alias', 'late-app'], ['alias', 'late-app2']])
    for (const scheme of ['late-app', 'https', 'late-app2']) electron['protocol'].unhandle(scheme)
  })

  test('zoom goes to the page, which says what it became', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    window.webContents.setZoomFactor(0.8)
    window.webContents.setZoomLevel(1)
    const calls: unknown[][] = []
    while (calls.length < 2) {
      const call = (await pageStream!.next()) as Extract<ToPage, { t: 'call' }>
      calls.push([call.op, ...new Codec().decodeArgs(call.args)])
    }
    expect(calls).toEqual([['zoom', 0.8], ['zoom', 1.2]])
    expect(() => window.webContents.setZoomFactor(0)).toThrow(/greater than 0/)
    await rpc({ op: 'event', doc: 'page-1', name: 'zoom', data: new Codec().encode({ factor: 1.25 }) })
    expect(window.webContents.getZoomFactor()).toBe(1.25)
  })

  test('send and invoke reach ipcMain in the order the page sent them; handlers answer, errors come back', async () => {
    const seen: unknown[] = []
    electron['ipcMain'].on('note', (_event: unknown, n: number) => seen.push(n))
    electron['ipcMain'].handle('twice', (_event: unknown, n: number) => n * 2)
    electron['ipcMain'].handle('fails', () => {
      throw new RangeError('nope')
    })
    const codec = new Codec()
    const late = rpc({ op: 'ipc', doc: 'page-1', seq: 2, channel: 'note', args: codec.encodeArgs([2]) })
    await rpc({ op: 'ipc', doc: 'page-1', seq: 1, channel: 'note', args: codec.encodeArgs([1]) })
    await late
    expect(seen).toEqual([1, 2])
    expect(await rpc({ op: 'invoke', doc: 'page-1', seq: 3, channel: 'twice', args: codec.encodeArgs([21]) })).toBe(42)
    await expect(rpc({ op: 'invoke', doc: 'page-1', seq: 4, channel: 'fails', args: codec.encodeArgs([]) })).rejects.toThrow(
      "Error invoking remote method 'fails': RangeError: nope",
    )
  })

  test('a blocking sendSync does not wait for an earlier send that the blocked page has not delivered yet', async () => {
    const seen: string[] = []
    electron['ipcMain'].on('early', () => seen.push('early'))
    electron['ipcMain'].on('later', () => seen.push('later'))
    electron['ipcMain'].on('ask', (event: { returnValue: unknown }) => {
      seen.push('ask')
      event.returnValue = 'answer'
    })
    const codec = new Codec()
    expect(await rpc({ op: 'sync', doc: 'page-1', seq: 6, channel: 'ask', args: codec.encodeArgs([]) })).toBe('answer')
    await rpc({ op: 'ipc', doc: 'page-1', seq: 7, channel: 'later', args: codec.encodeArgs([]) })
    expect(seen).toEqual(['ask'])
    await rpc({ op: 'ipc', doc: 'page-1', seq: 5, channel: 'early', args: codec.encodeArgs([]) })
    expect(seen).toEqual(['ask', 'early', 'later'])
  })

  test('a second BrowserWindow is opened through a page of the app, with its size and parent', async () => {
    const stream = pageStream!
    const parent = electron['BrowserWindow'].fromId(1)
    const child = new electron['BrowserWindow']({ width: 420, height: 300, parent })
    let call = (await stream.next()) as Extract<ToPage, { t: 'call' }>
    while (call.op !== 'open') call = (await stream.next()) as Extract<ToPage, { t: 'call' }>
    expect(new Codec().decodeArgs(call.args)).toEqual([child.id, [420, 300], 7, false])
    await rpc({ op: 'reply', doc: 'page-1', id: call.id, ok: true, value: new Codec().encode({ window: 9 }) })
    const opened = (await rpc({ op: 'hello', doc: 'boot-2', window: 9, url: 'http://acde.local/__acde_electron/boot.html', boot: true, bw: child.id, info })) as Welcome
    expect(opened.bw).toBe(child.id)
    expect(electron['BrowserWindow'].getAllWindows().length).toBe(2)
  })

  test('who a page is comes from the runtime: another window\'s documents, a different window number and a stolen window are refused', async () => {
    const codec = new Codec()
    await expect(rpc({ op: 'ipc', doc: 'page-1', seq: 99, channel: 'x', args: codec.encodeArgs([]) }, 9)).rejects.toThrow('unknown document page-1')
    await expect(rpc({ op: 'hello', doc: 'liar-1', window: 7, url: 'http://acde.local/', boot: false, bw: null, info }, 9)).rejects.toThrow(
      'the page says window 7, the runtime says 9',
    )
    const pending = new electron['BrowserWindow']({ width: 300, height: 200 })
    await expect(
      rpc({ op: 'hello', doc: 'intruder-1', window: 7, url: 'http://acde.local/__acde_electron/boot.html', boot: true, bw: pending.id, info }),
    ).rejects.toThrow('window 7 already has a document')
    pending.destroy()
    const twice = await Promise.allSettled([
      rpc({ op: 'hello', doc: 'twin-1', window: 7, url: 'http://acde.local/', boot: false, bw: null, info }),
      rpc({ op: 'hello', doc: 'twin-2', window: 7, url: 'http://acde.local/', boot: false, bw: null, info }),
    ])
    expect(twice.map((r) => r.status)).toEqual(['rejected', 'rejected'])
  }, 15_000)

  test('a world asks, without a document, whether its window keeps the preload apart (contextIsolation)', async () => {
    expect(await rpc({ op: 'prefs', doc: '', window: 7 }, 7)).toEqual({ contextIsolation: true })
    expect(await rpc({ op: 'prefs', doc: '', window: 404 }, 404)).toBeNull()
    await expect(rpc({ op: 'prefs', doc: '', window: 7 }, 9)).rejects.toThrow('the page says window 7, the runtime says 9')
  })

  test('a document id names its MessagePorts alone: ids with dots, utility prefixes or other characters are refused', async () => {
    for (const doc of ['u3', 'page-1.5', 'a-b.c', 'Page-1', '', 'm1'])
      await expect(rpc({ op: 'hello', doc, window: 7, url: 'http://acde.local/', boot: false, bw: null, info }, 7)).rejects.toThrow('a document id is')
  })

  test('a document keeps the origin it said hello with: a later URL under another origin is not taken', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    const before = window.webContents.getURL()
    electron['protocol'].handle('probe-scheme', () => new Response('x'))
    try {
      await rpc({ op: 'event', doc: 'page-1', name: 'loaded', data: new Codec().encode({ url: 'http://acde.local/__acde_electron/protocol/probe-scheme/~h/', title: 'Probe' }) })
      expect(window.webContents.getURL()).toBe(before)
      await rpc({ op: 'event', doc: 'page-1', name: 'loaded', data: new Codec().encode({ url: 'http://acde.local/index.html#moved', title: 'Probe' }) })
      expect(window.webContents.getURL()).toBe('file:///pkg/web/index.html#moved')
    } finally {
      electron['protocol'].unhandle('probe-scheme')
      await rpc({ op: 'event', doc: 'page-1', name: 'loaded', data: new Codec().encode({ url: 'http://acde.local/index.html', title: 'Probe' }) })
    }
  })

  test('only a window that is not sandboxed reaches Node.js in the main process', async () => {
    const codec = new Codec()
    const boot = await events('boot-2')
    await boot.close()
    await rpc({ op: 'hello', doc: 'page-9', window: 9, url: 'http://acde.local/child.html', boot: false, bw: null, info })
    await expect(rpc({ op: 'node', doc: 'page-9', seq: 1, module: 'os', member: 'platform', args: codec.encodeArgs([]) })).rejects.toThrow(/a sandboxed window has no Node.js/)
  })

  const codec = new Codec()
  let seq = 8
  const until = async <T extends ToPage['t']>(t: T, stream = pageStream!): Promise<Extract<ToPage, { t: T }>> => {
    for (;;) {
      const message = await stream.next()
      if (message.t === t) return message as Extract<ToPage, { t: T }>
    }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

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
    const ipc = await until('ipc')
    expect([ipc.channel, codec.decodeArgs(ipc.args), ipc.ports?.length]).toEqual(['take-port', [{ why: 'test' }], 1])
    const id = ipc.ports![0]!
    const queued = await until('port')
    expect([queued.id, codec.decode(queued.data)]).toEqual([id, 'queued for the page'])
    await rpc({ op: 'port', doc: 'page-1', seq: seq++, id, data: codec.encode({ back: 1 }) })
    await settle()
    expect(got).toEqual([{ back: 1 }])
    await expect(rpc({ op: 'port', doc: 'page-9', seq: 2, id, data: codec.encode('not yours') })).resolves.toBeNull()
    await settle()
    expect(got).toEqual([{ back: 1 }])
    await rpc({ op: 'portclose', doc: 'page-1', seq: seq++, id })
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
    await rpc({ op: 'ipc', doc: 'page-1', seq: seq++, channel: 'give-port', args: codec.encodeArgs(['hello']), ports: ['page-1.1', 'other.1'] })
    expect(seen).toEqual(['webContents.ipc', 'ipcMain'])
    expect(received!.ports.length).toBe(1)
    expect([received!.senderFrame.url, received!.senderFrame.origin]).toEqual(['file:///pkg/web/index.html', 'file://'])
    expect(await rpc({ op: 'invoke', doc: 'page-1', seq: seq++, channel: 'who', args: codec.encodeArgs([]) })).toBe('webContents.ipc')
    window.webContents.ipc.removeHandler('who')
    expect(await rpc({ op: 'invoke', doc: 'page-1', seq: seq++, channel: 'who', args: codec.encodeArgs([]) })).toBe('ipcMain')
    const port = received!.ports[0] as { postMessage(data: unknown): void; on(name: string, run: (e: { data: unknown }) => void): void; start(): void }
    port.postMessage('to the page port')
    const message = await until('port')
    expect([message.id, codec.decode(message.data)]).toEqual(['page-1.1', 'to the page port'])
  })

  test('a utility process gets parentPort, argv and a port from the page; the page and the child talk over it', async () => {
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
            else port.postMessage('echo:' + inner.data)
          })
          port.start()
        }
        if (event.data === 'exit') process.exit(3)
      })
    `)
    const child = electron['utilityProcess'].fork(join(web, 'child.mjs'), ['--flag', 'x'], { serviceName: 'probe-service', stdio: 'pipe' })
    const out: string[] = []
    child.stdout.on('data', (chunk: Buffer) => out.push(String(chunk)))
    await new Promise((resolve) => child.once('spawn', resolve))
    expect(typeof child.pid).toBe('number')
    const next = () => new Promise<unknown>((resolve) => child.once('message', resolve))
    child.postMessage('about')
    expect(await next()).toEqual({ argv: ['--flag', 'x'], type: 'utility', same: true, electron: '39.2.0', fetch: 'function' })

    const { port1, port2 } = new electron['MessageChannelMain']()
    const heard: unknown[] = []
    port1.on('message', (event: { data: unknown }) => heard.push(event.data))
    port1.start()
    child.postMessage('port', [port2])
    port1.postMessage('main')
    const extra = new electron['MessageChannelMain']()
    const viaPassed: unknown[] = []
    extra.port1.on('message', (event: { data: unknown }) => viaPassed.push(event.data))
    extra.port1.start()
    port1.postMessage('pass', [extra.port2])

    let pagePort: unknown = null
    electron['ipcMain'].once('page-port', (event: { ports: unknown[] }) => (pagePort = event.ports[0]))
    await rpc({ op: 'ipc', doc: 'page-1', seq: seq++, channel: 'page-port', args: codec.encodeArgs([]), ports: ['page-1.2'] })
    child.postMessage('port', [pagePort])
    await rpc({ op: 'port', doc: 'page-1', seq: seq++, id: 'page-1.2', data: codec.encode('page') })
    const echoed = await until('port')
    expect([echoed.id, codec.decode(echoed.data)]).toEqual(['page-1.2', 'echo:page'])
    for (let i = 0; i < 50 && (heard.length < 1 || viaPassed.length < 1); i++) await settle()
    expect([heard, viaPassed]).toEqual([['echo:main'], ['over the passed port']])

    let portClosed = false
    port1.on('close', () => (portClosed = true))
    const exited = new Promise<number>((resolve) => child.once('exit', resolve))
    const gone = new Promise<unknown>((resolve) => electron['app'].once('child-process-gone', (_event: unknown, details: unknown) => resolve(details)))
    child.postMessage('exit')
    expect(await exited).toBe(3)
    expect(await gone).toEqual({ type: 'Utility', reason: 'abnormal-exit', exitCode: 3, serviceName: 'probe-service', name: 'probe-service' })
    const pageClosed = await until('portclose')
    expect(pageClosed.id).toBe('page-1.2')
    await settle()
    expect([portClosed, child.pid, out.join('')]).toEqual([true, undefined, 'child up\n'])
  }, 20_000)

  test('the two ends of one MessageChannelMain go to two windows, which then talk to each other', async () => {
    const first = electron['BrowserWindow'].fromId(1)
    const second = electron['BrowserWindow'].getAllWindows().find((window: { id: number }) => window.id !== 1)
    const other = await events('page-9')
    const { port1, port2 } = new electron['MessageChannelMain']()
    first.webContents.postMessage('pair', 'first', [port1])
    second.webContents.postMessage('pair', 'second', [port2])
    const [one, two] = [(await until('ipc')).ports![0]!, (await until('ipc', other)).ports![0]!]
    await rpc({ op: 'port', doc: 'page-1', seq: seq++, id: one, data: codec.encode('across windows') })
    const arrived = await until('port', other)
    expect([arrived.id, codec.decode(arrived.data)]).toEqual([two, 'across windows'])
    await rpc({ op: 'portclose', doc: 'page-9', seq: 3, id: two })
    expect((await until('portclose')).id).toBe(one)
    await other.close()
  })

  test('a close the main process prevents keeps the window; app paths sit in the app\'s data', async () => {
    const window = electron['BrowserWindow'].fromId(1)
    const prevent = (event: { preventDefault(): void }) => event.preventDefault()
    window.on('close', prevent)
    expect(await rpc({ op: 'close', doc: 'page-1' })).toBe(false)
    window.off('close', prevent)
    expect(await rpc({ op: 'close', doc: 'page-1' })).toBe(true)
    expect(electron['app'].getPath('userData')).toBe(process.env['ACDE_APP_DATA'])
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

  test('net.fetch reads file: URLs, asks the app\'s schemes unless told to bypass them, and a handler\'s Response.error fails the page\'s request', async () => {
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
    expect(await (await fetch(`${base}/protocol/probe-res/~app/page.html`)).text()).toBe('<p>hi</p>')
    await expect(fetch(`${base}/protocol/probe-res/~app/refused`)).rejects.toThrow()
    electron['protocol'].unhandle('probe-res')
  })

  test('leaving for a URL the main process gave is did-start-navigation, not will-navigate', async () => {
    const contents = electron['BrowserWindow'].fromId(1).webContents
    const seen: string[] = []
    const will = () => seen.push('will')
    const started = (_: unknown, url: string, inPlace: boolean, main: boolean) => seen.push(`started ${url} ${inPlace} ${main}`)
    contents.on('will-navigate', will)
    contents.on('did-start-navigation', started)
    await rpc({ op: 'event', doc: 'page-1', name: 'navigating', data: new Codec().encode({ url: 'http://acde.local/next.html' }) })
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
    await rpc({ op: 'event', doc: 'page-1', name: 'focus', data: new Codec().encode({ on: true }) })
    const blurred: unknown[] = []
    window.once('blur', () => blurred.push('blur'))
    window.once('focus', () => blurred.push('focus'))
    await rpc({ op: 'event', doc: 'page-1', name: 'focus', data: new Codec().encode({ on: false }) })
    expect([blurred, electron['BrowserWindow'].getFocusedWindow()]).toEqual([['blur'], null])
    await rpc({ op: 'menu', doc: 'page-1', item: 'which', accelerator: false })
    expect(seen).toEqual([[true, true]])
    expect(blurred).toEqual(['blur', 'focus'])
    const other = electron['BrowserWindow'].getAllWindows().find((w: unknown) => w !== window)
    window.once('blur', () => blurred.push('blur again'))
    await rpc({ op: 'hello', doc: 'focus-9', window: 9, url: 'http://acde.local/child.html', boot: false, bw: null, info })
    expect([electron['BrowserWindow'].getFocusedWindow() === other, window.isFocused(), other.isFocused(), blurred.at(-1)]).toEqual([true, false, true, 'blur again'])
    electron['Menu'].setApplicationMenu(null)
  })
})
