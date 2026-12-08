import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BunBundler, ViteBundler, type Bundler } from '../../src/build/bundler.ts'
import { UmdMains } from '../../src/build/umd.ts'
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

// TypeScript's UMD output, as in jsonc-parser 3.3.1: require is a parameter, so the bundler cannot follow it
const UMD = (body: string): string => `(function (factory) {
    if (typeof module === "object" && typeof module.exports === "object") {
        var v = factory(require, exports);
        if (v !== undefined) module.exports = v;
    }
    else if (typeof define === "function" && define.amd) {
        define(["require", "exports", "./impl/format"], factory);
    }
})(function (require, exports) {
    ${body}
});
`

describe('a package whose main is TypeScript UMD output', () => {
  const pkg = (dir: string, json: string): void => write(dir, {
    'node_modules/jsonc/package.json': json,
    'node_modules/jsonc/lib/umd/main.js': UMD('var format = require("./impl/format"); exports.which = format.which;'),
    'node_modules/jsonc/lib/umd/impl/format.js': UMD('exports.which = "umd";'),
    'node_modules/jsonc/lib/esm/main.js': 'export { which } from "./impl/format.js"',
    'node_modules/jsonc/lib/esm/impl/format.js': 'export const which = "esm"',
    'main.ts': "const { which } = require('jsonc')\nexport default () => which\n",
  })

  test('the backend gets its ES module build, which bundles; moved away from node_modules it still loads', async () => {
    const dir = join(tmp(), 'jsonc')
    pkg(dir, '{ "name": "jsonc", "main": "./lib/umd/main.js", "module": "./lib/esm/main.js" }')
    for (const dev of [false, true]) {
      const out = join(tmp(), `jsonc-${dev}`)
      await new BunBundler().backend({ entry: join(dir, 'main.ts'), out, dir, splitting: false, dev })
      const text = readFileSync(join(out, 'server.js'), 'utf8')
      expect(text).toContain('jsonc/lib/esm/impl/format.js\n')
      expect(text).not.toContain('./impl/format"')
      const app = await import(join(out, 'server.js'))
      expect(app.default()).toBe('esm')
    }
  })

  test('only a UMD main with a module build, and no exports, is redirected', () => {
    const dir = join(tmp(), 'jsonc-kinds')
    const main = join(dir, 'node_modules/jsonc/lib/umd/main.js')
    pkg(dir, '{ "name": "jsonc", "main": "./lib/umd/main.js", "module": "./lib/esm/main.js" }')
    expect(new UmdMains().instead(main)).toBe(join(dir, 'node_modules/jsonc/lib/esm/main.js'))
    expect(new UmdMains().instead(join(dir, 'node_modules/jsonc/lib/umd/impl/format.js'))).toBeNull()
    writeFileSync(join(dir, 'node_modules/jsonc/package.json'), '{ "name": "jsonc", "main": "./lib/umd/main.js" }')
    expect(new UmdMains().instead(main)).toBeNull()
    writeFileSync(join(dir, 'node_modules/jsonc/package.json'),
      '{ "name": "jsonc", "main": "./lib/umd/main.js", "module": "./lib/esm/main.js", "exports": "./lib/umd/main.js" }')
    expect(new UmdMains().instead(main)).toBeNull()
    writeFileSync(join(dir, 'node_modules/jsonc/package.json'),
      '{ "name": "jsonc", "main": "./lib/esm/impl/format.js", "module": "./lib/esm/main.js" }')
    expect(new UmdMains().instead(join(dir, 'node_modules/jsonc/lib/esm/impl/format.js'))).toBeNull()
  })
})

// a project with Vite installed, for ViteBundler to load it from
const VITE = join(import.meta.dir, '../fixtures/fetch-backend')

// grist: the server starts under `if (import.meta.main)`; reached through the wrapper's import it was folded away
test.each(['bun', 'vite'] as const)('the %s backend entry is the main module, its imports are not', async (name) => {
  const dir = join(tmp(), `main-${name}`)
  write(dir, {
    'lib.ts': 'export const libMain = import.meta.main\n',
    'server.ts': "import { libMain } from './lib.ts'\nexport const started: string[] = []\n" +
      "if (import.meta.main) started.push('entry')\nif (libMain) started.push('lib')\n" +
      'export default { fetch: () => new Response(started.join()) }\n',
  })
  for (const dev of [false, true]) {
    const out = join(tmp(), `main-${name}-${dev}`)
    const bundler: Bundler = name === 'bun' ? new BunBundler() : new ViteBundler(VITE)
    await bundler.backend({ entry: join(dir, 'server.ts'), out, dir, splitting: false, dev })
    const app = await import(join(out, 'server.js'))
    expect(await (await app.default.fetch()).text()).toBe('entry')
  }
})
