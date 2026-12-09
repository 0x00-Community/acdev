import { afterAll, describe, expect, test } from 'bun:test'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BunBundler } from '../../src/build/bundler.ts'
import { BuildPaths } from '../../src/build/paths.ts'
import { cleanup, tmp } from '../helpers.ts'

afterAll(cleanup)

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), text)
  }
}

/**
 * A project like the ones that broke once installed: a CommonJS package reading a font next to itself through
 * __dirname (puter's svg-captcha), one resolving a sibling file as it loads (jsdom's xhr-sync-worker.js in etherpad)
 * and the app's own code reading a template relative to its __dirname, with that directory in backend.files.
 */
function project(): string {
  const dir = join(tmp(), 'project')
  write(dir, {
    'node_modules/captcha/package.json': '{ "name": "captcha", "main": "index.js" }',
    'node_modules/captcha/index.js': [
      "const fs = require('fs'), path = require('path')",
      "const font = path.join(__dirname, 'fonts', 'face.ttf')",
      "module.exports = { font, me: __filename, read: () => fs.readFileSync(font, 'utf8') }",
    ].join('\n'),
    'node_modules/captcha/fonts/face.ttf': 'FONT',
    'node_modules/captcha/index.d.ts': 'export {}',
    'node_modules/captcha/node_modules/dep/index.js': 'module.exports = 1',
    'node_modules/@s/xhr/package.json': '{ "name": "@s/xhr", "main": "lib/impl.js" }',
    'node_modules/@s/xhr/lib/impl.js': "exports.worker = require.resolve('./sync-worker.js')",
    'node_modules/@s/xhr/lib/sync-worker.js': '// the worker',
    'src/views/page.html': '<p>page</p>',
    'src/server/own.cjs': [
      "const fs = require('fs'), path = require('path')",
      "module.exports = () => fs.readFileSync(path.join(__dirname, '..', 'views', 'page.html'), 'utf8')",
    ].join('\n'),
    'src/server/main.mjs': [
      "import captcha from 'captcha'",
      "import xhr from '@s/xhr'",
      "import page from './own.cjs'",
      'export default () => ({ font: captcha.read(), me: captcha.me, worker: xhr.worker, page: page() })',
    ].join('\n'),
  })
  return dir
}

/** builds the backend as acdev build does (out = backend/src/server, root = backend), then ships backend.files */
async function build(dir: string, files: readonly string[], dev = false): Promise<string> {
  const backend = join(tmp(), 'acde', 'backend')
  const out = join(backend, 'src', 'server')
  await new BunBundler().backend({
    entry: join(dir, 'src/server/main.mjs'), out, dir, splitting: false, dev, root: backend, files,
  })
  for (const file of files) cpSync(join(dir, file), join(backend, file), { recursive: true })
  return backend
}

describe('build-machine paths in a backend bundle', () => {
  test('an installed backend reads files next to its packages and its own code, from where it is', async () => {
    const dir = project()
    const backend = await build(dir, ['src/views'])
    const server = readFileSync(join(backend, 'src/server/server.js'), 'utf8')
    // only the // <module> comments Bun writes between modules may still say where it was built
    const code = server.split('\n').filter((line) => !line.startsWith('// ')).join('\n')
    expect(code).not.toContain('acde-test-')
    expect(BuildPaths.mentions(server, dir)).toEqual([])
    expect(readFileSync(join(backend, 'node_modules/captcha/fonts/face.ttf'), 'utf8')).toBe('FONT')
    expect(existsSync(join(backend, 'node_modules/@s/xhr/lib/sync-worker.js'))).toBe(true)
    expect(existsSync(join(backend, 'node_modules/captcha/node_modules'))).toBe(false)
    expect(existsSync(join(backend, 'node_modules/captcha/index.d.ts'))).toBe(false)

    // installed: somewhere else, with the project gone
    const installed = join(tmp(), 'installed', 'backend')
    mkdirSync(join(installed, '..'), { recursive: true })
    renameSync(backend, installed)
    rmSync(dir, { recursive: true, force: true })
    const app = (await import(pathToFileURL(join(installed, 'src/server/server.js')).href)).default
    expect(app()).toEqual({
      font: 'FONT',
      me: join(installed, 'node_modules/captcha/index.js'),
      worker: join(installed, 'node_modules/@s/xhr/lib/sync-worker.js'),
      page: '<p>page</p>',
    })
  })

  test('the app reading relative to a directory backend.files do not ship is a warning', async () => {
    const dir = project()
    const said: string[] = []
    const error = console.error
    console.error = (...args: unknown[]) => void said.push(args.join(' '))
    try {
      await build(dir, [])
    } finally {
      console.error = error
    }
    expect(said).toContain('warning: backend: code in src/server/ uses its own directory, and backend.files ship nothing there')
    expect(said).toContain('note: backend: node_modules/captcha reads files next to itself; its files are copied in')
  })

  test('a development build runs where it was built and keeps the paths', async () => {
    const dir = project()
    const backend = await build(dir, ['src/views'], true)
    expect(readFileSync(join(backend, 'src/server/server.js'), 'utf8')).toContain(join(dir, 'node_modules/captcha'))
    expect(existsSync(join(backend, 'node_modules'))).toBe(false)
  })

  test('a path outside the project, or one left in the output, fails the build', () => {
    const out = join(tmp(), 'out')
    const dir = join(tmp(), 'proj')
    write(out, { 'server.js': 'var __dirname = "/elsewhere/lib";\nexport default 1\n' })
    expect(() => BuildPaths.fix(out, dir)).toThrow(/server\.js: __dirname \/elsewhere\/lib/)
    write(out, { 'server.js': `const p = ${JSON.stringify(join(dir, 'data/x.json'))}\nexport default p\n` })
    expect(() => BuildPaths.fix(out, dir)).toThrow(/names paths on this machine/)
  })

  test("Prisma's generated client: its generator settings name the place below the backend, not the build machine", async () => {
    // the shape prisma-client-js 5.22 generates with a custom output (excalidash: ../src/generated/client)
    const dir = join(tmp(), 'prisma-app')
    const client = join(dir, 'src/generated/client')
    write(dir, {
      'prisma/schema.prisma': 'generator client {}',
      'src/generated/client/schema.prisma': 'generator client {}',
      'src/generated/client/index.js': [
        "const fs = require('fs'), path = require('path')",
        'const config = {',
        '  "generator": {',
        '    "name": "client",',
        `    "output": { "value": ${JSON.stringify(client)}, "fromEnvVar": null },`,
        '    "binaryTargets": [],',
        `    "sourceFilePath": ${JSON.stringify(join(dir, 'prisma/schema.prisma'))},`,
        '    "isCustomOutput": true',
        '  },',
        '  "relativePath": "../../../prisma"',
        '}',
        'config.dirname = __dirname',
        "module.exports = { config, schema: () => fs.readFileSync(path.join(config.dirname, 'schema.prisma'), 'utf8') }",
      ].join('\n'),
      'src/server/main.mjs': [
        "import prisma from '../generated/client/index.js'",
        'export default () => ({ ...prisma.config.generator, dirname: prisma.config.dirname, schema: prisma.schema() })',
      ].join('\n'),
    })
    const backend = await build(dir, ['src/generated/client'])
    expect(BuildPaths.mentions(readFileSync(join(backend, 'src/server/server.js'), 'utf8'), dir)).toEqual([])

    const installed = join(tmp(), 'installed-prisma', 'backend')
    mkdirSync(join(installed, '..'), { recursive: true })
    renameSync(backend, installed)
    rmSync(dir, { recursive: true, force: true })
    const app = (await import(pathToFileURL(join(installed, 'src/server/server.js')).href)).default()
    expect(app.output).toEqual({ value: join(installed, 'src/generated/client'), fromEnvVar: null })
    expect(app.sourceFilePath).toBe(join(installed, 'prisma/schema.prisma'))
    expect(app.dirname).toBe(join(installed, 'src/generated/client'))
    expect(app.schema).toBe('generator client {}')
  })

  test('generator settings outside the project are left as they are', () => {
    const out = join(tmp(), 'out-prisma')
    const dir = join(tmp(), 'proj-prisma')
    write(out, { 'server.js': 'var config = { generator: { output: { value: "/elsewhere/client" }, sourceFilePath: "/elsewhere/s.prisma" } };\nexport default config\n' })
    expect(BuildPaths.fix(out, dir)).toEqual({ copied: [], unshipped: [] })
    expect(readFileSync(join(out, 'server.js'), 'utf8')).toContain('value: "/elsewhere/client"')
  })

  test('the run-time path of a place relative to the bundle', async () => {
    const at = join(tmp(), 'rt', 'a b', 'chunks')
    write(at, {
      'm.mjs': `export const up = ${BuildPaths.runtime('../node_modules/x')}\n` +
        `export const here = ${BuildPaths.runtime('')}\n`,
    })
    const m = await import(pathToFileURL(join(at, 'm.mjs')).href)
    expect(m.up).toBe(join(at, '../node_modules/x'))
    expect(m.here).toBe(at)
  })

  test('packageOf, shipped', () => {
    const dir = project()
    expect(BuildPaths.packageOf(dir, join(dir, 'node_modules/captcha/fonts'))).toBe(join('node_modules', 'captcha'))
    expect(BuildPaths.packageOf(dir, join(dir, 'node_modules/@s/xhr/lib/impl.js'))).toBe(join('node_modules', '@s', 'xhr'))
    expect(BuildPaths.packageOf(dir, join(dir, 'src/server'))).toBeNull()
    expect(BuildPaths.shipped('src/views/a', ['./src/views/'])).toBe(true)
    expect(BuildPaths.shipped('src/viewsx', ['src/views'])).toBe(false)
    expect(BuildPaths.shipped('src/db', ['src/db/migrations/sqlite'])).toBe(true)
    expect(BuildPaths.shipped('src/db', ['src/dbx/migrations'])).toBe(false)
  })
})
