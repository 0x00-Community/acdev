import { afterAll, describe, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import { API_LEVEL } from '../../src/manifest/index.ts'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { Acde } from '../../src/driver/index.ts'
import { Sessions } from '../../src/session/sessions.ts'
import { Mcp } from '../../src/mcp.ts'
import { waitArgs } from '../../src/mcp/checks.ts'
import * as Explain from '../../src/explain/index.ts'
import { cleanup, standIn, WINDOWS } from '../helpers.ts'

const CLI = join(import.meta.dir, '../../src/cli.ts')

afterAll(cleanup)

type Block = { type: string; text?: string; data?: string; mimeType?: string }

async function connect(cwd: string, env: Record<string, string>, acdevWin: string, args: string[] = []) {
  const argv = [CLI, 'mcp', '--acdev-win', acdevWin, ...args]
  const transport = new StdioClientTransport({ command: process.execPath, args: argv, cwd, env, stderr: 'pipe' })
  const client = new Client({ name: 'acde-test', version: '0.0.0' })
  await client.connect(transport)
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as { content: Block[]; isError?: boolean }
    return { error: result.isError === true, text: result.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), content: result.content }
  }
  return { client, call }
}

describe('acde mcp', () => {
  test('lists its tools; start runs acde dev here; the tools drive it; logs; stop', async () => {
    const s = standIn()
    const { client, call } = await connect(s.project, s.env, s.acdevWin)
    try {
      const tools = (await client.listTools()).tools
      expect(tools.map((t) => t.name).sort()).toEqual([
        'act', 'action', 'answer', 'appearance', 'approvals', 'call', 'choose_button', 'choose_files', 'choose_folder', 'choose_save_file', 'clipboard', 'clock',
        'console', 'dialog',
        'doctor', 'doctor_fix', 'emulate', 'eval', 'evidence', 'explain', 'hit', 'input', 'logs', 'network', 'open', 'permissions',
        'pointer', 'query', 'render', 'resize', 'revoke', 'route', 'run', 'screenshot', 'sessions', 'snapshot', 'start', 'stop', 'timeline',
        'unroute', 'wait', 'wait_for', 'webs',
      ])
      expect(tools.find((t) => t.name === 'answer')!.annotations)
        .toMatchObject({ readOnlyHint: false, destructiveHint: true })
      expect(tools.find((t) => t.name === 'snapshot')!.annotations?.readOnlyHint).toBe(true)

      expect(tools.find((t) => t.name === 'doctor')!.annotations).toMatchObject({ readOnlyHint: true })
      expect(tools.find((t) => t.name === 'doctor_fix')!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false })
      expect(tools.find((t) => t.name === 'doctor_fix')!.inputSchema.properties).not.toHaveProperty('allow')
      const act = tools.find((t) => t.name === 'act')!
      const actions = (act.inputSchema.properties as { action: { enum: string[] } }).action.enum
      expect(actions).toEqual(expect.arrayContaining(['move', 'resize', 'raise']))
      expect(act.description).toContain('move (arg: screen "x,y", keeps the size)')
      expect(act.description).toContain('to place a window exactly, use move')
      const outside = await call('doctor_fix', { dir: '..' })
      expect(outside.error).toBe(true)
      expect(outside.text).toContain('is not inside the working directory')
      const checked = await call('doctor')
      expect(checked.error).toBe(false)
      expect(checked.text)
        .toContain(`ok     acdev-win: 0.0.0, contract level ${API_LEVEL} (min ${API_LEVEL}), protocol 1, given by --acdev-win (${s.acdevWin})`)
      expect(checked.text).toContain('ok     project: alpha, app (acde.config.jsonc): acde check finds nothing wrong')
      expect(checked.text.split('\n').at(-1)).toMatch(/^acde doctor: /)

      const none = await call('webs')
      expect(none.error).toBe(true)
      expect(none.text).toContain('no acde dev is running')
      expect((await call('logs')).error).toBe(true)

      const started = await call('start')
      expect(started.error).toBe(false)
      expect(started.text).toMatch(/^acde dev \d+ runs app alpha \(/)
      expect(started.text).toContain('alpha#7  app      alpha  7       Alpha')
      expect((await call('start')).text).toContain('stop it first')
      expect((await call('sessions')).text).toMatch(/^\* \d+  app alpha  .*\[started here\]/)

      expect((await call('snapshot', { find: 'Add', all: true })).text).toBe('snapshot {"window":null,"find":"Add","all":true}')
      expect((await call('act', { ref: 'w1.2', action: 'settext', arg: 'Buy milk' })).text).toBe('settext w1.2 "Buy milk"')
      const invalid = await call('act', { ref: 'w1.2', action: 'explode' })
      expect(invalid.error).toBe(true)
      expect(invalid.text).toContain('action')
      const confirms = await call('approvals', {})
      expect(confirms.error).toBe(true)
      expect(confirms.text).toContain('approvals: only in a session in the guest (--session vm)')
      const host = await call('call', { target: 'manager', method: 'approvals.pending' })
      expect(host.error).toBe(true)
      expect(host.text).toContain('call: only in a session in the guest (--session vm)')
      const ran = await call('run', { steps: [{ ref: 'w1.3', action: 'click' }] })
      expect(ran.error).toBe(false)
      expect(ran.text).toBe('click w1.3 null')

      const waited = await call('wait_for', { text: 'Buy milk', timeout_ms: 3000 })
      expect(waited.error).toBe(false)
      expect((await call('wait_for', { text: 'Nothing like this', timeout_ms: 200 })).text).toStartWith('waited 200 ms: "Nothing like this" did not appear')
      expect((await call('wait_for', { text: 'Nothing like this', gone: true })).text).toBe('"Nothing like this" is gone')
      const element = await call('wait', { condition: 'element', text: 'Buy milk', timeout_ms: 3000 })
      expect(element.error).toBe(false)
      expect(element.text).toStartWith('{"count":')
      const late = await call('wait', { condition: 'element', text: 'Nothing like this', timeout_ms: 200 })
      expect([late.error, late.text.includes('last value: {"count":0')]).toEqual([true, true])
      expect((await call('explain', { id: 'a-1' })).text).toContain('only in a session in the guest')

      const opened = await call('open', { app: 'beta' })
      expect(opened.text).toStartWith('opened beta: w2 "Beta"')
      expect((await call('open', { app: 'nope' })).error).toBe(true)

      const shot = await call('screenshot', { path: 'shot.png' })
      expect(shot.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' })
      expect(shot.text).toBe(`beta#8: 3x3, written to ${join(s.project, 'shot.png')}`)
      expect(readFileSync(join(s.project, 'shot.png')).subarray(1, 4).toString()).toBe('PNG')
      expect((await call('screenshot', { target: 'w1' })).text).toStartWith('alpha#7: 8x6')

      expect(JSON.parse((await call('eval', { code: 'document.title' })).text)).toEqual({ web: 'beta#8', code: 'document.title' })

      const screen = await call('screenshot', { target: 'screen' })
      expect(screen.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' })
      expect(screen.text).toBe('screen: 1x1')
      expect((await call('query', { selector: '[data-testid="add"]', window: 'w1' })).text).toBe('1 in w1:\n- button "Add" [disabled] [w1.3] <button>')
      expect((await call('query', { selector: '.ghost', window: 'w1' })).text).toBe('1 in w1:\n- generic [w1.99] <div> [hidden]')
      expect((await call('query', { selector: 'nav', window: 'w1' })).text).toBe('nothing in w1 matches "nav"')
      expect((await call('query', { selector: 'h1', window: 'w2' })).text).toBe('1 in w2:\n- heading "Beta" [level=1] [w2.1] <h1>')
      expect((await call('console')).text).toBe('next: 3\n   1 log    alpha#7  alpha ready\n   2 info   alpha#7  added Buy milk')
      expect((await call('console', { since: 3 })).text).toBe('next: 3\n(nothing)')
      expect((await call('network', { web: 'alpha' })).text).toBe('next: 2\n   1 POST   201 http://acde.local/api/tasks  (fetch 2 B 3 ms) alpha#7')
      expect((await call('choose_folder', { path: 'pick' })).text).toBe(`the next folder chooser will answer ${join(s.project, 'pick')}`)
      expect((await call('choose_folder', { cancel: true })).text).toBe('the next folder chooser will be cancelled')
      expect((await call('choose_folder', {})).error).toBe(true)
      expect((await call('choose_files', { paths: ['a.txt', 'b.txt'] })).text)
        .toBe(`the next file chooser will answer ${join(s.project, 'a.txt')}, ${join(s.project, 'b.txt')}`)
      expect((await call('choose_files', { cancel: true })).text).toBe('the next file chooser will be cancelled')
      expect((await call('choose_files', {})).error).toBe(true)
      expect((await call('choose_save_file', { path: 'out.txt' })).text).toBe(`the next save chooser will answer ${join(s.project, 'out.txt')}`)
      expect((await call('choose_save_file', { cancel: true })).text).toBe('the next save chooser will be cancelled')
      expect((await call('choose_save_file', {})).error).toBe(true)
      expect((await call('choose_button', { button: 1, checked: true })).text).toBe('the next message box will answer button 1')
      expect((await call('choose_button', { cancel: true })).text).toBe('the next message box will be cancelled')
      expect((await call('choose_button', {})).error).toBe(true)
      expect((await call('route', { url: '/api/tasks', status: 503, times: 2 })).text).toBe('route 1: any method /api/tasks → 503, 2 times')
      expect((await call('route', { url: 'tasks$', regex: true, method: 'POST', abort: 'offline' })).text).toBe('route 2: POST /tasks$/ → fails (offline)')
      expect((await call('route', { url: '/x', json: { a: 1 } })).text).toBe('route 3: any method /x → 200')
      expect((await call('unroute', { id: 2 })).text).toBe('removed 1 route, 2 left')
      expect((await call('unroute', {})).text).toBe('removed 2 routes, 0 left')
      const guarded = await call('clipboard', { text: 'hi' })
      expect(guarded.error).toBe(true)
      expect(guarded.text).toContain("has a window on screen, so its clipboard is the user's system clipboard")
      expect((await call('clipboard', { text: 'hi', system: true })).text).toBe('"hi"')
      expect((await call('clipboard', { system: true })).text).toBe('"hi"')
      expect(tools.find((t) => t.name === 'clipboard')!.annotations).toMatchObject({ destructiveHint: true, openWorldHint: true })
      expect((await call('act', { ref: 'w1.6', action: 'select', arg: ['high'] })).text).toContain('selected ["high"]')
      expect((await call('emulate', { colorScheme: 'dark' })).text).toBe('colour scheme dark (emulated)')
      expect((await call('emulate', { colorScheme: 'system' })).text).toBe('colour scheme light')
      expect(JSON.parse((await call('eval', { code: '1', target: 'desktop' })).text)).toEqual({ web: 'desktop', code: '1' })

      const logs = await call('logs', { grep: 'fake acdert' })
      expect(logs.text).toMatch(/^next: \d+\n12\.345 I acde js: fake acdert is up$/)
      const next = Number(/^next: (\d+)/.exec(logs.text)![1])
      expect((await call('logs', { since: next })).text).toBe(`next: ${next}\n(no lines)`)

      const stopped = await call('stop')
      expect(stopped.text).toMatch(/^stopped acde dev \d+$/)
      expect((await call('webs')).error).toBe(true)
    } finally {
      await client.close()
    }
  }, 60_000)

  test('attaches to an acde dev running elsewhere, and stops what it started when the client goes', async () => {
    const s = standIn()
    const outside = await Acde.launch({ cwd: s.project, env: s.env, acdevWin: s.acdevWin })
    try {
      const { client, call } = await connect(s.root, s.env, s.acdevWin, ['--session', String(outside.session.pid)])
      expect((await call('webs')).text).toContain('alpha#7')
      const logs = await call('logs')
      expect(logs.error).toBe(true)
      expect(logs.text).toContain('started elsewhere')
      await client.close()
      const here = await connect(s.project, s.env, s.acdevWin)
      try {
        const other = await here.call('start', { headless: true })
        expect(other.error).toBe(true)
        expect(other.text).toBe(`acde dev ${outside.session.pid} already runs ${outside.session.dirs.join(', ')} `
          + `(app alpha), which is not what start asked for; to use it, sessions {use: ${outside.session.pid}}; to start `
          + `another beside it, start {force: true}; or stop it first (acde stop --session ${outside.session.pid})`)
        expect((await here.call('start', { app: 'beta' })).text).toContain('which is not what start asked for')
        const reused = await here.call('start')
        expect(reused.error).toBe(false)
        expect(reused.text).toStartWith(`attached to acde dev ${outside.session.pid}, which already runs `
          + `${outside.session.dirs.join(', ')}; it was started elsewhere`)
        expect(reused.text).toContain('alpha#7')
        expect((await here.call('stop')).text).toContain('start did not run an acde dev here')
        const another = await here.call('start', { headless: true, force: true })
        expect(another.text).toMatch(/^acde dev \d+ runs app alpha/)
        expect(another.text).not.toStartWith(`acde dev ${outside.session.pid} `)
        expect((await here.call('stop')).text).toMatch(/^stopped acde dev \d+$/)
      } finally {
        await here.client.close()
      }
    } finally {
      await outside.close()
    }

    const { client, call } = await connect(s.project, s.env, s.acdevWin)
    const started = await call('start', { headless: true })
    const pid = Number(/^acde dev (\d+)/.exec(started.text)![1])
    expect((await call('clipboard', { text: 'isolated' })).text).toBe('"isolated"')
    expect((await call('pointer', { x: 10, y: 0 })).text).toBe('the pointer is at 10, 0')
    await client.close()
    const sessions = join(s.root, 'acde-dev')
    for (let i = 0; i < 100 && existsSync(join(sessions, `${pid}.json`)); i++) await Bun.sleep(50)
    expect(existsSync(join(sessions, `${pid}.json`))).toBe(false)
  }, 60_000)

  test('start passes the runtime settings acde mcp was given to its acde dev', async () => {
    const s = standIn()
    const { client, call } = await connect(s.project, s.env, s.acdevWin, ['--size', '800x600', '--null-audio', '--package-dir', s.root])
    try {
      expect((await call('start', { headless: true })).error).toBe(false)
      const runtimes = readFileSync(s.env['FAKE_ACDERT_LOG']!, 'utf8').split('\n').filter(Boolean)
        .map((line) => JSON.parse(line) as { argv?: string[]; settings?: Record<string, unknown>; path?: string | null })
        .filter((entry) => entry.argv)
      expect(runtimes.at(-1)!.settings).toMatchObject({ size: '800x600', 'null-audio': true })
      expect(runtimes.at(-1)!.path).toEndWith(s.root)
    } finally {
      await client.close()
    }
  }, 60_000)

  test('start pins the session it attaches to only once the attach worked', async () => {
    const s = standIn()
    const endpoint = WINDOWS ? `\\\\.\\pipe\\acde-test-${randomUUID()}` : join(s.root, 'once.sock')
    const once = net.createServer((socket) => {
      socket.destroy()
      once.close()
    })
    await new Promise<void>((done) => once.listen(endpoint, () => done()))
    Sessions.write({
      pid: process.pid, endpoint, dirs: [s.project], apps: ['alpha'], desktop: null, headless: false, started: 1,
      options: { desktop: null, app: null },
    }, join(s.root, 'acde-dev'))
    const { client, call } = await connect(s.project, s.env, s.acdevWin)
    try {
      const started = await call('start')
      expect(started.error).toBe(true)
      expect(started.text).toContain(`acde dev ${process.pid} is gone`)
      const webs = await call('webs')
      expect(webs.error).toBe(true)
      expect(webs.text).toContain('no acde dev is running')
    } finally {
      await client.close()
      once.close()
    }
  }, 30_000)

  test('start does not pin a session that takes the connection and drops it at once', async () => {
    const s = standIn()
    const endpoint = WINDOWS ? `\\\\.\\pipe\\acde-test-${randomUUID()}` : join(s.root, 'drops.sock')
    let taken = 0
    const drops = net.createServer((socket) => {
      socket.destroy()
      taken += 1
      if (taken === 2) drops.close()
    })
    await new Promise<void>((done) => drops.listen(endpoint, () => done()))
    Sessions.write({
      pid: process.pid, endpoint, dirs: [s.project], apps: ['alpha'], desktop: null, headless: false, started: 1,
      options: { desktop: null, app: null },
    }, join(s.root, 'acde-dev'))
    const { client, call } = await connect(s.project, s.env, s.acdevWin)
    try {
      const started = await call('start')
      expect(started.error).toBe(true)
      expect(started.text).toContain(`acde dev ${process.pid} is gone (it closed the connection on ${endpoint}`)
      const webs = await call('webs')
      expect(webs.error).toBe(true)
      expect(webs.text).toContain('no acde dev is running')
    } finally {
      await client.close()
      drops.close()
    }
  }, 30_000)

  test('act close on the only window of a single-app session succeeds and says the session ended; ' +
    'the next call says it stopped; another action that loses the connection is an error', async () => {
    const s = standIn()
    const started = await connect(s.project, s.env, s.acdevWin)
    try {
      const pid = Number(/^acde dev (\d+)/.exec((await started.call('start', { headless: true })).text)![1])
      const closed = await started.call('act', { ref: 'w1', action: 'close' })
      expect([closed.error, closed.text])
        .toEqual([false, `closed w1; acdev-win exited with it, so acde dev ${pid} ended`])
      const next = await started.call('webs')
      expect(next.error).toBe(true)
      expect(next.text).toStartWith(`the acde dev started here (pid ${pid}) stopped; last output:\n`)
    } finally {
      await started.client.close()
    }

    const outside = await Acde.launch({ cwd: s.project, env: s.env, acdevWin: s.acdevWin })
    const attached = await connect(s.project, s.env, s.acdevWin)
    try {
      const pid = outside.session.pid
      const closed = await attached.call('act', { ref: 'w1', action: 'close' })
      expect([closed.error, closed.text])
        .toEqual([false, `closed w1; acdev-win exited with it, so acde dev ${pid} ended`])
      const next = await attached.call('snapshot')
      expect(next.error).toBe(true)
      expect(next.text).toStartWith(`acde dev ${pid} stopped; no acde dev is running (`)
      expect((await attached.call('snapshot')).text).toStartWith('no acde dev is running (')
    } finally {
      await attached.client.close()
      await outside.close()
    }

    const crashing = await connect(s.project, { ...s.env, FAKE_ACDERT_DIES_ON: 'click' }, s.acdevWin)
    try {
      const pid = Number(/^acde dev (\d+)/.exec((await crashing.call('start', { headless: true })).text)![1])
      const lost = await crashing.call('act', { ref: 'w1.3', action: 'click' })
      expect([lost.error, lost.text]).toEqual([true, 'acdev-win closed the connection'])
      expect((await crashing.call('webs')).text).toStartWith(`the acde dev started here (pid ${pid}) stopped;`)
    } finally {
      await crashing.client.close()
    }
  }, 60_000)

  test('choose_folder then act; closing stdin with an act in flight ends acde mcp and its session', async () => {
    const s = standIn()
    const child = Bun.spawn([process.execPath, CLI, 'mcp', '--acdev-win', s.acdevWin], {
      cwd: s.project, env: { ...s.env, FAKE_ACDERT_HANGS_ON: 'hover' }, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore',
    })
    const answers = new Map<number, (result: unknown) => void>()
    void (async () => {
      let buffer = ''
      for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
        const lines = (buffer + chunk).split('\n')
        buffer = lines.pop()!
        for (const line of lines.filter((l) => l.trim())) {
          const message = JSON.parse(line) as { id?: number; result?: unknown }
          if (typeof message.id === 'number') answers.get(message.id)?.(message.result)
        }
      }
    })()
    let id = 0
    const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    const request = (method: string, params: object) => {
      const asked = ++id
      const answered = new Promise<unknown>((resolve) => answers.set(asked, resolve))
      send({ id: asked, method, params })
      return answered
    }
    const call = async (name: string, args: object = {}) => {
      const result = (await request('tools/call', { name, arguments: args })) as { content: Block[]; isError?: boolean }
      return { error: result.isError === true, text: result.content.map((b) => b.text).join('\n') }
    }
    const client = { name: 'acde-test', version: '0.0.0' }
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: client })
    send({ method: 'notifications/initialized' })
    try {
      const pid = Number(/^acde dev (\d+)/.exec((await call('start', { headless: true })).text)![1])
      expect((await call('choose_folder', { path: 'pick' })).error).toBe(false)
      expect(await call('act', { ref: 'w1.2', action: 'click' })).toEqual({ error: false, text: 'click w1.2 null' })
      void call('act', { ref: 'w1.2', action: 'hover' })
      await Bun.sleep(200)
      await child.stdin.end()
      const exited = await Promise.race([child.exited, Bun.sleep(20_000).then(() => 'still running')])
      expect(exited).toBe(0)
      expect(existsSync(join(s.root, 'acde-dev', `${pid}.json`))).toBe(false)
    } finally {
      child.kill('SIGKILL')
    }
  }, 60_000)

  test('approval prompts: start says what an app waits for; permissions, answer and revoke', async () => {
    const s = standIn()
    const { client, call } = await connect(s.project, { ...s.env, FAKE_ACDERT_WAITS: '1' }, s.acdevWin)
    try {
      const started = await call('start', { headless: true })
      expect(started.error).toBe(false)
      const hints = 'alpha waits for approval of camera: the answer tool allows or denies it\n' +
        'beta waits for approval of microphone: the answer tool allows or denies it'
      expect(started.text).toEndWith(hints)
      const webs = (await call('webs')).text
      expect(webs).toContain('alpha#7  app      alpha  7       Alpha\n')
      expect(webs).toEndWith(hints)
      const waiting = '  1  alpha  camera  (request)\n  2  beta  microphone  (request)'
      expect((await call('permissions')).text).toBe(`pending:\n${waiting}\ndecisions: none`)
      const several = await call('answer', { allow: false })
      expect([several.error, several.text])
        .toEqual([true, `2 approval prompts wait; name one with prompt, or with app and capability:\n${waiting}`])
      expect((await call('answer', { allow: true, prompt: 1, app: 'alpha' })).text)
        .toBe('answer: give prompt, or app and capability, not both')
      expect((await call('answer', { allow: false, app: 'alpha' })).text)
        .toBe('an approval prompt is named by its id, or by its app and its capability together')
      const unnamed = 'answer: to allow, name the app and the capability (permissions lists what waits)'
      for (const args of [{}, { prompt: 1 }, { app: 'alpha' }]) {
        const refused = await call('answer', { allow: true, ...args })
        expect([refused.error, refused.text]).toEqual([true, unnamed])
      }
      expect((await call('permissions')).text).toBe(`pending:\n${waiting}\ndecisions: none`)
      expect((await call('answer', { allow: true, app: 'alpha', capability: 'camera' })).text)
        .toBe('allowed alpha camera (prompt 1)')
      expect((await call('answer', { allow: false })).text).toBe('denied beta microphone (prompt 2)')
      const none = await call('answer', { allow: true, app: 'beta', capability: 'microphone' })
      expect([none.error, none.text]).toEqual([true,
        'no approval prompt of beta for microphone is waiting: it is already denied (revoke takes that back)'])
      expect((await call('permissions')).text)
        .toBe('pending: none\ndecisions:\n  alpha  camera  granted\n  beta  microphone  denied')
      expect((await call('revoke', { app: 'alpha', capability: 'camera' })).text).toBe('revoked alpha camera')
      const again = await call('revoke', { app: 'alpha', capability: 'camera' })
      expect([again.error, again.text])
        .toEqual([true, 'no decision about alpha camera to revoke (permissions lists the decisions)'])
    } finally {
      await client.close()
    }
  }, 60_000)
})

describe('the MCP clipboard tool', () => {
  test('the session in the guest and a headless one use their own clipboard; a host window needs system: true', () => {
    const windowed = { pid: 7, endpoint: '/run/x.sock', dirs: [], apps: [], desktop: null, started: 0 }
    expect(Mcp.clipboardRefusal(Sessions.guest(), false)).toBeNull()
    expect(Mcp.clipboardRefusal({ ...windowed, headless: true }, false)).toBeNull()
    expect(Mcp.clipboardRefusal(windowed, true)).toBeNull()
    expect(Mcp.clipboardRefusal(windowed, false)).toContain('ask the user, then call again with system: true')
  })
})

describe('the wait tool', () => {
  test('takes the same conditions as acde wait', () => {
    expect(waitArgs({ condition: 'eval', app: 'panel', code: 'ready()' }).condition).toEqual({ kind: 'eval', app: 'panel', code: 'ready()' })
    expect(waitArgs({ condition: 'eval', web: 'desktop', code: 'ok' }).condition).toEqual({ kind: 'eval', web: 'desktop', code: 'ok' })
    expect(waitArgs({ condition: 'window', gone: true, timeout_ms: 900 })).toEqual({ condition: { kind: 'window', gone: true }, timeout: 900 })
    expect(waitArgs({ condition: 'stable', selector: '.count', quiet: 200 }).condition).toEqual({ kind: 'stable', selector: '.count', quiet: 200 })
    expect(() => waitArgs({ condition: 'page' })).toThrow('wait page: needs a web')
  })
})

describe('acde explain', () => {
  test('reads facts, every rule, the action and the review as text, and asks the manager for audit.show', async () => {
    const explained: Explain.Explained = {
      facts: { by_person: false, repo: 'notes' },
      checks: [
        { rule: 1, text: '{"op":"fs.delete"}', hit: false, why: 'the rule is about fs.delete' },
        { rule: 2, text: '{"op":"git.push"}', hit: true, why: 'this rule decides' },
      ],
      action: { do: 'ask', fallback: 'deny', rule: 2 },
      review: { verdict: 'allow', reason: 'the user asked for it', cites: ['turn 4'] },
    }
    const asked: unknown[] = []
    const acde = {
      call: async (...args: unknown[]) => {
        asked.push(args)
        return explained
      },
    }
    expect(await Explain.explain(acde, 'a-7')).toBe(explained)
    expect(asked).toEqual([['manager', 'audit.show', { id: 'a-7' }]])
    expect(Explain.text('a-7', explained).split('\n')).toEqual([
      'audit a-7', 'facts:', '  by_person: false', '  repo: notes', 'rules:',
      '  rule 1: no: the rule is about fs.delete', '    {"op":"fs.delete"}', '  rule 2: hit: this rule decides', '    {"op":"git.push"}',
      'action: ask, fallback deny (rule 2)', 'review: allow: the user asked for it (cites turn 4)',
    ])
    await expect(Explain.explain(acde, ' ')).rejects.toThrow('explain: needs an audit id')
  })
})
