import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BunBundler } from '../../src/build/bundler.ts'
import { cleanup, tmp } from '../helpers.ts'

afterAll(cleanup)

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
}

describe('one target for development and release', () => {
  // a package whose main is a UMD file and whose module is ESM: target bun and target node used to pick different ones
  test('a backend package resolves to the same file in both', async () => {
    const dir = join(tmp(), 'umd')
    write(dir, {
      'node_modules/twin/package.json': '{ "name": "twin", "main": "./umd/main.js", "module": "./esm/main.js" }',
      'node_modules/twin/umd/main.js': 'exports.which = "umd"',
      'node_modules/twin/esm/main.js': 'export const which = "esm"',
      'main.mjs': "import { which } from 'twin'\nexport default () => which\n",
    })
    const files = await Promise.all([false, true].map(async (dev) => {
      const out = join(tmp(), `umd-${dev}`)
      await new BunBundler().backend({ entry: join(dir, 'main.mjs'), out, dir, splitting: false, dev })
      return readFileSync(join(out, 'server.js'), 'utf8').match(/\/\/ node_modules\/twin\/\S+/g)
    }))
    expect(files[1]).toEqual(files[0]!)
  })
})
