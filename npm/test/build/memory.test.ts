import { afterAll, describe, expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppPackage } from '../../src/package.ts'
import { cleanup, collect, env, tmp } from '../helpers.ts'

const CLI = join(import.meta.dir, '../../src/cli.ts')

function cli(args: string[], cwd: string) {
  return collect([process.execPath, CLI, ...args], { cwd, env: env({}) })
}

const AT = 'app "mem": on a Dopame desktop its backend and the services it starts get'
const sized = (size: string, rule: string) =>
  `${AT} ${size} of memory (${rule}); raise heapMb for a backend that needs more. acdev dev does not limit it`

afterAll(cleanup)

describe('the memory a backend gets on a Dopame desktop', () => {
  test('4 × heapMb, at least 512 MiB, at most 4 GiB; heapMb below 32 or not a number is 256', () => {
    const note = (heapMb: unknown) => AppPackage.memoryNotes([{ id: 'mem', heapMb }])[0]
    expect(note(undefined)).toBe(sized('1 GiB', '4 × heapMb 256'))
    expect(note(640)).toBe(sized('2.5 GiB', '4 × heapMb 640'))
    expect(note(300)).toBe(sized('1.17 GiB', '4 × heapMb 300'))
    expect(note(200)).toBe(sized('800 MiB', '4 × heapMb 200'))
    expect(note(64)).toBe(sized('512 MiB', 'at least 512 MiB'))
    expect(note(16)).toBe(sized('1 GiB', '4 × heapMb 256'))
    expect(note('lots')).toBe(sized('1 GiB', '4 × heapMb 256'))
    for (const heapMb of [1024, 4096])
      expect(note(heapMb)).toBe(`${AT} 4 GiB of memory, the most there is (heapMb ${heapMb}; above 1024 it only raises each window's JS heap)`)
    expect(AppPackage.memoryNotes([])).toEqual([])
  })
})

describe('acdev check and build', () => {
  const project = (config: Record<string, unknown>, backend = true) => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), '{"name": "mem"}')
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'mem', label: 'Mem', ...config }))
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>mem</title>')
    if (backend) writeFileSync(join(dir, 'server.ts'), 'export default { fetch: () => new Response("ok") }\n')
    return dir
  }

  test('an app with a backend gets a note, not a warning, and the exit code stays 0', async () => {
    const dir = project({ heapMb: 640 })
    const checked = await cli(['check'], dir)
    expect(checked.code, checked.stderr).toBe(0)
    expect(checked.stderr).toContain(`note: ${sized('2.5 GiB', '4 × heapMb 640')}\n`)
    expect(checked.stderr).not.toContain('warning:')
    const built = await cli(['build', '--out', join(dir, '.acde')], dir)
    expect(built.code, built.stderr).toBe(0)
    expect(built.stderr).toBe(`note: ${sized('2.5 GiB', '4 × heapMb 640')}\n`)
  })

  test('the default heapMb gives 1 GiB; above 1024 it says that is the most', async () => {
    expect((await cli(['check'], project({}))).stderr).toContain(`note: ${sized('1 GiB', '4 × heapMb 256')}`)
    expect((await cli(['check'], project({ heapMb: 2048 }))).stderr)
      .toContain(`note: ${AT} 4 GiB of memory, the most there is (heapMb 2048; above 1024 it only raises each window's JS heap)`)
  })

  test('no backend, no note', async () => {
    for (const dir of [project({}, false), project({ backend: false })]) {
      const checked = await cli(['check'], dir)
      expect(checked.code, checked.stderr).toBe(0)
      expect(checked.stderr).not.toContain('on a Dopame desktop')
      const built = await cli(['build', '--out', join(dir, '.acde')], dir)
      expect(built.code, built.stderr).toBe(0)
      expect(built.stderr).not.toContain('on a Dopame desktop')
    }
  })
})
