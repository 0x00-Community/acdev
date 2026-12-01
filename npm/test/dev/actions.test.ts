import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as Action from '../../src/driver/action/index.ts'
import { unhandled, unhandledActions } from '../../src/manifest/actions.ts'
import { cleanup, tmp } from '../helpers.ts'

afterAll(cleanup)

const NOTES = { id: 'notes', actions: [{ name: 'export' }, { name: 'search' }] }

describe('acdev dev: declared actions nothing handles', () => {
  test('an action whose name is no string literal in the code is named; one in any quotes is not', () => {
    expect(unhandled([NOTES], 'actions.handle("export", run)')).toEqual([expect.stringContaining('declares the action search')])
    expect(unhandled([NOTES], "handle('export'); handle(`search`)")).toEqual([])
    expect(unhandled([NOTES], 'const exporting = 1; search()')).toHaveLength(2)
  })

  test('the built code is read from the package, without node_modules', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ acde: { apps: [NOTES, { id: 'plain' }] } }))
    mkdirSync(join(dir, 'app'))
    mkdirSync(join(dir, 'node_modules'))
    writeFileSync(join(dir, 'app', 'main.js'), 'handle("export", f)')
    writeFileSync(join(dir, 'node_modules', 'x.js'), 'handle("search", f)')
    expect(unhandledActions(dir)).toEqual([expect.stringContaining('app notes declares the action search')])
  })
})

describe('acdev action', () => {
  test('the arguments are a JSON object or nothing', () => {
    expect(Action.args(undefined)).toBeUndefined()
    expect(Action.args(' ')).toBeUndefined()
    expect(Action.args('{"format":"md"}')).toEqual({ format: 'md' })
    expect(() => Action.args('[1]')).toThrow('a JSON object')
    expect(() => Action.args('{')).toThrow('not JSON')
  })

  test('updates and answers are checked; progress lines show a share', () => {
    expect(Action.updateOf({ kind: 'pending' })).toEqual({ kind: 'pending' })
    expect(Action.updateOf({ kind: 'progress', done: 0.4, text: 'pages' })).toEqual({ kind: 'progress', done: 0.4, text: 'pages' })
    expect(Action.updateOf({ kind: 'progress' })).toBeNull()
    expect(Action.updateLine({ kind: 'progress', done: 0.4, text: 'pages' })).toBe('progress 40% pages')
    expect(Action.updateLine({ kind: 'progress', done: 3 })).toBe('progress 100%')
    expect(Action.answerOf({ ok: true, output: 1, approved: false })).toEqual({ ok: true, output: 1, approved: false })
    expect(Action.answerOf({ error: { code: 'no_handler', message: 'm' } })).toEqual({ error: { code: 'no_handler', message: 'm' } })
    expect(Action.answerOf({ ok: true, untrusted: true })).toEqual({ ok: true, untrusted: true })
    expect(Action.failed(Action.answerOf('nonsense'))).toBe(true)
  })

  test('run sends a tagged call, hands on updates, cancels by the tag on abort, ', async () => {
    const sent: Readonly<Record<string, unknown>>[] = []
    let finish: (value: unknown) => void = () => undefined
    const host: Action.ActionHost = {
      trace: { step: (_, run) => run() },
      request: (body, update) => {
        sent.push(body)
        if (body['cancel'] !== undefined) return Promise.resolve({ cancelled: true })
        update({ kind: 'pending' })
        update({ kind: 'nonsense' })
        return new Promise((done) => {
          finish = done
        })
      },
    }
    const updates: Action.ActionUpdate[] = []
    const stop = new AbortController()
    const answer = Action.run(host, 'notes', 'export', { format: 'md' }, { update: (u) => void updates.push(u), signal: stop.signal })
    stop.abort()
    finish({ error: { code: 'cancelled', message: 'the caller cancelled it' }, approved: false })
    expect(await answer).toEqual({ error: { code: 'cancelled', message: 'the caller cancelled it' }, approved: false })
    expect(updates).toEqual([{ kind: 'pending' }])
    expect(sent[0]).toMatchObject({ app: 'notes', action: 'export', args: { format: 'md' } })
    expect(sent[1]).toEqual({ cancel: sent[0]!['call'] })
  })

  test('a cancel the session never answers ends in cancelled after the wait', async () => {
    const host: Action.ActionHost = {
      cancelWaitMs: 20,
      trace: { step: (_, run) => run() },
      request: (body) => (body['cancel'] !== undefined ? Promise.resolve({ cancelled: true }) : new Promise(() => undefined)),
    }
    const stop = new AbortController()
    const answer = Action.run(host, 'notes', 'export', undefined, { signal: stop.signal })
    stop.abort()
    expect(await answer).toEqual({ error: { code: 'cancelled', message: 'cancelled; the session did not answer within 0.02 s of the cancel' } })
  })
})
