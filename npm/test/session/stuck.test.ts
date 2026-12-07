import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as Evidence from '../../src/evidence/index.ts'
import { stuckArgs, stuckReport, type StuckReport } from '../../src/evidence/guest.ts'

const report: StuckReport = {
  targets: [
    { name: 'files#1', pid: 900, text: '== process 900: files\n== threads\n900 files\n  wchan: do_poll' },
    { name: 'lock', error: 'no pid for it in the window table or the DevTools ports' },
  ],
}

describe('evidence of a stuck page', () => {
  test('asks acdev-vm agent for the named pages and those marked not answering, within the time left', () => {
    expect(stuckArgs(['files', '1234'], 39.7)).toEqual(['/usr/bin/acdev-vm', 'agent', 'stuck', '--stalled', '--within', '39', 'files', '1234'])
    expect(stuckArgs([], 0.2)).toEqual(['/usr/bin/acdev-vm', 'agent', 'stuck', '--stalled', '--within', '1'])
    expect(stuckReport('{"targets":[]}')).toEqual({ targets: [] })
    expect(() => stuckReport('{"oops":1}')).toThrow('no targets')
  })

  test('one file per page and an index; a page without a pid says why', () => {
    const files = Evidence.stuckFiles(report)
    expect(files.map((f) => f.file)).toEqual(['index.txt', 'files#1-900.txt', 'lock.txt'])
    expect(files[0]!.body).toBe('files#1\t900\tfiles#1-900.txt\nlock\t-\tlock.txt\tno pid for it in the window table or the DevTools ports')
    expect(files[2]!.body).toContain('no process state: no pid')
    expect(Evidence.stuckFiles({ targets: [] })[0]!.body).toContain('none marked not answering')
  })

  test('the stuck folder comes first, goes into the manifest, and a failure there does not stop the rest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'acdev-stuck-'))
    try {
      const asked: (readonly string[])[] = []
      const capture = { label: 'x', since: new Date(0), stuckOf: ['files'], stuck: async (wanted: readonly string[]) => {
        asked.push(wanted)
        return report
      } }
      const kept = await Evidence.write(null, capture, join(dir, 'a'))
      expect(asked).toEqual([['files']])
      expect(kept.items[0]).toMatchObject({ file: 'stuck/', ok: true })
      expect(readdirSync(join(dir, 'a', 'stuck')).sort()).toEqual(['files#1-900.txt', 'index.txt', 'lock.txt'])
      const failing = { label: 'x', since: new Date(0), error: 'boom', stuck: async () => Promise.reject(new Error('no acdev-agent')) }
      const second = await Evidence.write(null, failing, join(dir, 'b'))
      expect(second.items.map((i) => [i.file, i.ok])).toEqual([['stuck/', false], ['error.txt', true]])
      expect(readFileSync(join(dir, 'b', 'stuck.error.txt'), 'utf8')).toContain('no acdev-agent')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
