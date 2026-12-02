import { afterAll, describe, expect, test } from 'bun:test'
import * as nodeFs from 'node:fs'
import { join } from 'node:path'
import { AsarFs, originalCopy } from '../../src/electron/runtime/asar/fs.ts'
import { cleanup, tmp, WINDOWS } from '../helpers.ts'
import { archive, executable, link, rawArchive, unpacked } from './asar-archive.ts'

afterAll(cleanup)

type Fs = typeof nodeFs

function wrapped(disabled = () => false): { fs: Fs; original: Fs } {
  const fs = { ...nodeFs, promises: { ...nodeFs.promises } } as Fs
  const asar = new AsarFs(originalCopy(fs), disabled)
  asar.install(fs)
  return { fs, original: asar.original }
}

function app(): string {
  const dir = tmp()
  archive(join(dir, 'app.asar'), {
    'package.json': '{"name":"app","main":"main.js"}',
    'main.js': 'module.exports = 1\n',
    lib: { 'a.txt': 'alpha', deep: { 'b.txt': 'beta' } },
    alias: link('lib'),
    tool: executable('#!/bin/sh\n'),
    native: { 'addon.node': unpacked('binary') },
  })
  nodeFs.mkdirSync(join(dir, 'app.asar.unpacked', 'native'), { recursive: true })
  nodeFs.writeFileSync(join(dir, 'app.asar.unpacked', 'native', 'addon.node'), 'binary')
  return dir
}

describe('the asar file system', () => {
  test('reads files and folders inside an archive; the archive itself reads as its root folder', async () => {
    const dir = app()
    const { fs } = wrapped()
    const root = join(dir, 'app.asar')
    expect(fs.readFileSync(join(root, 'lib', 'a.txt'), 'utf8')).toBe('alpha')
    expect(fs.readFileSync(join(root, 'lib', 'deep', 'b.txt')).toString()).toBe('beta')
    expect(fs.statSync(root).isDirectory()).toBe(true)
    expect(fs.statSync(join(root, 'lib', 'a.txt')).isFile()).toBe(true)
    expect(fs.statSync(join(root, 'lib', 'a.txt')).size).toBe(5)
    expect(fs.statSync(join(root, 'lib', 'a.txt'), { bigint: true }).size).toBe(5n)
    expect(fs.statSync(join(root, 'lib', 'a.txt'))).toBeInstanceOf(nodeFs.Stats)
    expect(fs.readdirSync(root)).toEqual(['package.json', 'main.js', 'lib', 'alias', 'tool', 'native'])
    const entries = fs.readdirSync(join(root, 'lib'), { withFileTypes: true })
    expect(entries.map((entry) => [entry.name, entry.isFile(), entry.isDirectory()])).toEqual([['a.txt', true, false], ['deep', false, true]])
    expect(fs.readdirSync(join(root, 'lib'), { recursive: true })).toEqual(['a.txt', 'deep', join('deep', 'b.txt')])
    expect(fs.existsSync(join(root, 'lib', 'a.txt'))).toBe(true)
    expect(fs.existsSync(join(root, 'lib', 'nope'))).toBe(false)
    expect(await fs.promises.readFile(join(root, 'main.js'), 'utf8')).toBe('module.exports = 1\n')
    expect((await fs.promises.stat(join(root, 'lib'))).isDirectory()).toBe(true)
    expect(await fs.promises.readdir(join(root, 'lib', 'deep'))).toEqual(['b.txt'])
    const text = await new Promise((resolve, reject) => fs.readFile(join(root, 'lib', 'a.txt'), 'utf8', (error, data) => (error ? reject(error) : resolve(data))))
    expect(text).toBe('alpha')
    expect(() => fs.readFileSync(join(root, 'lib', 'nope'))).toThrow(expect.objectContaining({ code: 'ENOENT' }))
    expect(() => fs.readFileSync(join(root, 'lib'))).toThrow(expect.objectContaining({ code: 'EISDIR' }))
    expect(() => fs.readdirSync(join(root, 'main.js'))).toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
    expect(fs.statSync(join(root, 'nope'), { throwIfNoEntry: false })).toBeUndefined()
  })

  test('links resolve inside the archive; lstat sees the link, realpath the target', () => {
    const dir = app()
    const { fs } = wrapped()
    const root = join(dir, 'app.asar')
    expect(fs.readFileSync(join(root, 'alias', 'deep', 'b.txt'), 'utf8')).toBe('beta')
    expect(fs.lstatSync(join(root, 'alias')).isSymbolicLink()).toBe(true)
    expect(fs.statSync(join(root, 'alias')).isDirectory()).toBe(true)
    expect(fs.realpathSync(join(root, 'alias', 'a.txt'))).toBe(join(nodeFs.realpathSync(root), 'lib', 'a.txt'))
    expect(fs.realpathSync.native(join(root, 'alias'))).toBe(join(nodeFs.realpathSync(root), 'lib'))
  })

  test('is read-only: writing opens and W_OK are refused, and the OS refuses writes below the archive file', () => {
    const dir = app()
    const { fs } = wrapped()
    const root = join(dir, 'app.asar')
    expect(() => fs.openSync(join(root, 'main.js'), 'w')).toThrow(expect.objectContaining({ code: 'EACCES' }))
    expect(() => fs.openSync(join(root, 'main.js'), nodeFs.constants.O_RDWR)).toThrow(expect.objectContaining({ code: 'EACCES' }))
    expect(() => fs.accessSync(join(root, 'main.js'), nodeFs.constants.W_OK)).toThrow(expect.objectContaining({ code: 'EACCES' }))
    fs.accessSync(join(root, 'main.js'), nodeFs.constants.R_OK)
    expect(() => fs.writeFileSync(join(root, 'new.js'), 'x')).toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
    expect(() => fs.mkdirSync(join(root, 'made'))).toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
  })

  test('opening a packed file reads a private copy; an unpacked one comes from the .unpacked folder', () => {
    const dir = app()
    const { fs } = wrapped()
    const root = join(dir, 'app.asar')
    const fd = fs.openSync(join(root, 'lib', 'a.txt'), 'r')
    const buffer = Buffer.alloc(5)
    expect(fs.readSync(fd, buffer, 0, 5, 0)).toBe(5)
    fs.closeSync(fd)
    expect(buffer.toString()).toBe('alpha')
    expect(fs.readFileSync(join(root, 'native', 'addon.node'), 'utf8')).toBe('binary')
    if (!WINDOWS) expect(fs.statSync(join(root, 'tool')).mode & 0o111).not.toBe(0)
    const copy = join(tmp(), 'copied.txt')
    fs.copyFileSync(join(root, 'lib', 'deep', 'b.txt'), copy)
    expect(nodeFs.readFileSync(copy, 'utf8')).toBe('beta')
  })

  test('original-fs and process.noAsar see the archive as the file it is', () => {
    const dir = app()
    let off = false
    const { fs, original } = wrapped(() => off)
    const root = join(dir, 'app.asar')
    expect(original.statSync(root).isFile()).toBe(true)
    expect(() => original.readFileSync(join(root, 'main.js'))).toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
    expect(original.readFileSync(root).subarray(0, 4).readUInt32LE(0)).toBe(4)
    off = true
    expect(fs.statSync(root).isFile()).toBe(true)
    off = false
    expect(fs.statSync(root).isDirectory()).toBe(true)
  })

  test('a folder named .asar is a folder; a missing archive is ENOENT; a file that is no archive is an invalid package', () => {
    const dir = tmp()
    const { fs } = wrapped()
    nodeFs.mkdirSync(join(dir, 'node_modules.asar', 'x'), { recursive: true })
    nodeFs.writeFileSync(join(dir, 'node_modules.asar', 'x', 'i.js'), 'real')
    expect(fs.readFileSync(join(dir, 'node_modules.asar', 'x', 'i.js'), 'utf8')).toBe('real')
    expect(() => fs.readFileSync(join(dir, 'gone.asar', 'a'))).toThrow(expect.objectContaining({ code: 'ENOENT' }))
    nodeFs.writeFileSync(join(dir, 'fake.asar'), 'not an archive')
    expect(() => fs.readFileSync(join(dir, 'fake.asar', 'a'))).toThrow(/Invalid package/)
    expect(fs.existsSync(join(dir, 'fake.asar', 'a'))).toBe(false)
  })
})

describe('the asar file system with a hostile archive', () => {
  test('names reach no prototype: constructor, __proto__ and toString are not entries', () => {
    const dir = app()
    const { fs } = wrapped()
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty'])
      expect(fs.existsSync(join(dir, 'app.asar', name))).toBe(false)
  })

  test('links that leave the archive, bad names and data past the end make it an invalid package', () => {
    const dir = tmp()
    const { fs } = wrapped()
    const cases: [string, unknown, Buffer?][] = [
      ['up', { files: { up: { link: '../../etc' } } }],
      ['abs', { files: { abs: { link: '/etc' } } }],
      ['dots', { files: { '..': { size: 1, offset: '0' } } }, Buffer.from('x')],
      ['slash', { files: { 'a/b': { size: 1, offset: '0' } } }, Buffer.from('x')],
      ['past', { files: { big: { size: 100, offset: '0' } } }, Buffer.from('x')],
      ['offset', { files: { big: { size: 1, offset: '-1' } } }, Buffer.from('x')],
      ['shape', { files: { odd: 7 } }],
      ['root', { nothing: true }],
    ]
    for (const [name, header, data] of cases) {
      rawArchive(join(dir, `${name}.asar`), header, data)
      expect(() => fs.readdirSync(join(dir, `${name}.asar`))).toThrow(/Invalid package/)
    }
    const huge = Buffer.alloc(16)
    huge.writeUInt32LE(4, 0)
    huge.writeUInt32LE(0xfffffff0, 4)
    nodeFs.writeFileSync(join(dir, 'huge.asar'), huge)
    expect(() => fs.readdirSync(join(dir, 'huge.asar'))).toThrow(/Invalid package/)
  })

  test('a link loop ends in ELOOP', () => {
    const dir = tmp()
    const { fs } = wrapped()
    rawArchive(join(dir, 'loop.asar'), { files: { a: { link: 'b' }, b: { link: 'a' } } })
    expect(() => fs.readFileSync(join(dir, 'loop.asar', 'a'))).toThrow(expect.objectContaining({ code: 'ELOOP' }))
  })

  test('an unpacked entry must be a regular file inside the .unpacked folder', () => {
    if (WINDOWS) return
    const dir = tmp()
    const { fs } = wrapped()
    nodeFs.writeFileSync(join(dir, 'secret'), 'outside')
    archive(join(dir, 'a.asar'), { 'x.node': unpacked('outside'), lib: { 'y.node': unpacked('outside') } })
    nodeFs.mkdirSync(join(dir, 'a.asar.unpacked'))
    nodeFs.symlinkSync(join(dir, 'secret'), join(dir, 'a.asar.unpacked', 'x.node'))
    nodeFs.mkdirSync(join(dir, 'elsewhere'))
    nodeFs.writeFileSync(join(dir, 'elsewhere', 'y.node'), 'outside')
    nodeFs.symlinkSync(join(dir, 'elsewhere'), join(dir, 'a.asar.unpacked', 'lib'))
    expect(() => fs.readFileSync(join(dir, 'a.asar', 'x.node'))).toThrow(/not a regular file inside/)
    expect(() => fs.readFileSync(join(dir, 'a.asar', 'lib', 'y.node'))).toThrow(/not a regular file inside/)
  })
})

describe('modules in an archive, on Node.js', () => {
  const node = Bun.which('node')
  const support = new URL('../../src/electron/runtime/asar/modules.ts', import.meta.url).href

  function run(script: string): { out: string; err: string } {
    const result = Bun.spawnSync([node!, '--input-type=module', '-e', script])
    return { out: result.stdout.toString().trim(), err: result.stderr.toString() }
  }

  test('require and import load from inside archives, with node_modules, exports, json, electron and original-fs', () => {
    if (!node) return
    const dir = tmp()
    archive(join(dir, 'app.asar'), {
      'package.json': '{"name":"app","main":"main.js"}',
      'main.js': [
        "const dep = require('dep'); const sub = require('dep/feature'); const data = require('./data.json')",
        "const electron = require('electron')",
        "const archiveIsFile = require('original-fs').statSync(__dirname).isFile()",
        "module.exports = [__dirname.endsWith('app.asar'), dep, sub, data.n, electron.marker, require('./lib').name, archiveIsFile].join(' ')",
      ].join('\n'),
      'data.json': '{"n":7}',
      lib: { 'index.js': "exports.name = 'lib'" },
      node_modules: {
        dep: {
          'package.json': '{"name":"dep","exports":{".":{"require":"./cjs.js","import":"./esm.mjs"},"./feature":"./feature/index.js"}}',
          'cjs.js': "module.exports = 'dep-cjs'",
          'esm.mjs': "export default 'dep-esm'",
          feature: { 'index.js': "module.exports = 'feature'" },
        },
      },
      esm: { 'package.json': '{"type":"module"}', 'main.js': "import dep from 'dep'; import { readFileSync } from 'node:fs'; export default dep + ' ' + typeof readFileSync" },
    })
    const script = [
      `import { asarSupport } from ${JSON.stringify(support)}`,
      "import { createRequire } from 'node:module'",
      "globalThis[Symbol.for('acde.electron')] = { marker: 'shim' }",
      'const { modules } = asarSupport()',
      `const main = ${JSON.stringify(join(dir, 'app.asar', 'main.js'))}`,
      'console.log(modules, createRequire(main)(main))',
      `console.log((await import(${JSON.stringify(`file://${join(dir, 'app.asar', 'esm', 'main.js')}`)})).default)`,
    ].join('\n')
    const { out, err } = run(script)
    expect(err).toBe('')
    expect(out.split('\n')).toEqual(['true true dep-cjs feature 7 shim lib true', 'dep-esm function'])
  })

  test('original-fs is the fs from before the wrapping, for require and import', () => {
    if (!node) return
    const dir = app()
    const script = [
      `import { asarSupport } from ${JSON.stringify(support)}`,
      "import { createRequire } from 'node:module'",
      "import fs from 'node:fs'",
      'asarSupport()',
      `const root = ${JSON.stringify(join(dir, 'app.asar'))}`,
      "const original = createRequire(import.meta.url)('original-fs')",
      "const esm = await import('original-fs')",
      'console.log(fs.statSync(root).isDirectory(), original.statSync(root).isFile(), esm.statSync(root).isFile(), esm.default === original)',
    ].join('\n')
    expect(run(script).out).toBe('true true true true')
  })

  test('an addon in an archive loads from the .unpacked folder, or from a private copy when packed', () => {
    if (!node || WINDOWS) return
    const dir = tmp()
    archive(join(dir, 'app.asar'), { 'unpacked.node': unpacked('u'), 'packed.node': 'p' })
    nodeFs.mkdirSync(join(dir, 'app.asar.unpacked'))
    nodeFs.writeFileSync(join(dir, 'app.asar.unpacked', 'unpacked.node'), 'u')
    const script = [
      "import fs from 'node:fs'",
      "import { createRequire } from 'node:module'",
      "import { dirname } from 'node:path'",
      'process.dlopen = (module, file) => { module.exports = { file, text: fs.readFileSync(file, "utf8"), mode: fs.statSync(file).mode & 0o777, dir: fs.statSync(dirname(dirname(file))).mode & 0o777 } }',
      `const { asarSupport } = await import(${JSON.stringify(support)})`,
      'asarSupport()',
      `const require = createRequire(${JSON.stringify(join(dir, 'app.asar', 'index.js'))})`,
      "console.log(JSON.stringify([require('./unpacked.node'), require('./packed.node')]))",
    ].join('\n')
    const [unpackedAddon, packedAddon] = JSON.parse(run(script).out) as { file: string; text: string; mode: number; dir: number }[]
    expect(unpackedAddon!.file).toBe(join(dir, 'app.asar.unpacked', 'unpacked.node'))
    expect(packedAddon!.text).toBe('p')
    expect(packedAddon!.file.includes('app.asar')).toBe(false)
    expect(packedAddon!.mode).toBe(0o600)
    expect(packedAddon!.dir).toBe(0o700)
  })
})
