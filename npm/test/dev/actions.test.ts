import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
