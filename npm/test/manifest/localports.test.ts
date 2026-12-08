import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EPHEMERAL_PORTS, localPortRefused, localPortsProblems } from '../../src/manifest/localports.ts'
import { apartFromMemoryNotes, cleanup, collect, env, tmp } from '../helpers.ts'

const CLI = join(import.meta.dir, '../../src/cli.ts')
const cli = (args: string[], cwd: string) => collect([process.execPath, CLI, ...args], { cwd, env: env({}) })

afterAll(cleanup)

describe('backend.localPorts', () => {
  test('refuses what acdes refuses: below 1024, the box ports, the dev channel and the ephemeral range', () => {
    for (const port of [22, 631, 1023, 3128, 3129, 5252, EPHEMERAL_PORTS[0], 40857, EPHEMERAL_PORTS[1]]) {
      expect(localPortRefused(port)).not.toBeNull()
    }
    for (const port of [1024, 3306, 5432, 6379, 9092, 9200, 27017, 61000]) expect(localPortRefused(port)).toBeNull()
  })

  test('a list of at most 8 distinct port numbers, none the backend\'s own', () => {
    expect(localPortsProblems(undefined, 3000)).toEqual([])
    expect(localPortsProblems([27017, 6379], 3000)).toEqual([])
    expect(localPortsProblems(27017, 3000)).toEqual(['is a list of port numbers'])
    expect(localPortsProblems([3000], 3000)).toEqual(["3000 is the backend's own port"])
    expect(localPortsProblems([5432, 5432], 3000)).toEqual(['5432 is given twice'])
    expect(localPortsProblems(['27017', 1.5, 0, 70000], 3000)).toHaveLength(4)
    expect(localPortsProblems([2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008, 2009], 3000)).toEqual(['has 9 ports, at most 8'])
  })

  test('acdev build carries it into the installed manifest; acdev check names a refused port', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), '{"name": "crowi"}')
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>crowi</title>')
    writeFileSync(join(dir, 'server.ts'), 'export default { fetch: () => new Response("hi") }\n')
    const config = (localPorts: unknown) => JSON.stringify({
      type: 'app', id: 'crowi', label: 'Crowi', icon: 'application-x-executable', backend: { entry: 'server.ts', localPorts },
    })
    writeFileSync(join(dir, 'acde.config.jsonc'), config([27017]))
    const out = join(dir, '.acde')
    const built = await cli(['build', '--out', out], dir)
    expect(apartFromMemoryNotes(built.stderr)).toBe('')
    expect(built.code).toBe(0)
    const manifest = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
    expect(manifest.acde.apps[0].backend).toMatchObject({ port: 3000, localPorts: [27017] })
    writeFileSync(join(dir, 'acde.config.jsonc'), config([27017, 22, 5252, 40857]))
    const refused = await cli(['check'], dir)
    expect(refused.code).toBe(1)
    for (const why of ['22 is below 1024', '5252 is a system service', '40857 is in the ephemeral range']) {
      expect(refused.stderr).toContain(why)
    }
    writeFileSync(join(dir, 'acde.config.jsonc'), config([]))
    expect((await cli(['build', '--out', out], dir)).code).toBe(0)
    expect(JSON.parse(readFileSync(join(out, 'package.json'), 'utf8')).acde.apps[0].backend.localPorts).toBeUndefined()
  })

  test('the config schema offers it under backend', () => {
    const schema = readFileSync(join(import.meta.dir, '../../templates/config.schema.json'), 'utf8')
    expect(schema.match(/"localPorts": \{/g)).toHaveLength(2)
    JSON.parse(schema)
  })
})
