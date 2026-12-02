import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Asar } from '../../src/electron/asar.ts'
import { AppPackage } from '../../src/package.ts'
import { ElectronApp } from '../../src/electron/framework.ts'
import { Frameworks } from '../../src/build/frameworks.ts'
import { cleanup, tmp, WINDOWS } from '../helpers.ts'
import { archive, executable, link, unpacked } from './asar-archive.ts'

afterAll(cleanup)

function write(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

describe('asar archives', () => {
  test('extract to real files, with unpacked entries, links and the executable bit', () => {
    const dir = tmp()
    const file = join(dir, 'node_modules.asar')
    archive(file, {
      left: { 'package.json': '{"name":"left"}', 'index.js': 'module.exports = 1\n', bin: executable('#!/bin/sh\n') },
      native: { 'addon.node': unpacked('binary') },
      alias: link('left'),
    })
    write(join(dir, 'node_modules.asar.unpacked', 'native', 'addon.node'), 'binary')
    const into = join(dir, 'out')
    expect(Asar.extract(file, into)).toEqual({ files: 3, unpacked: 1 })
    expect(readFileSync(join(into, 'left', 'index.js'), 'utf8')).toBe('module.exports = 1\n')
    expect(readFileSync(join(into, 'native', 'addon.node'), 'utf8')).toBe('binary')
    expect(readlinkSync(join(into, 'alias'))).toBe('left')
    expect(readFileSync(join(into, 'alias', 'package.json'), 'utf8')).toBe('{"name":"left"}')
    if (!WINDOWS) expect(statSync(join(into, 'left', 'bin')).mode & 0o111).not.toBe(0)
  })

  test('refuse names that are not one plain path component', () => {
    const dir = tmp()
    for (const [i, name] of ['.', '..', 'a/b', 'a\\b', 'a\0b'].entries()) {
      archive(join(dir, `${i}.asar`), { [name]: 'x' })
      expect(() => Asar.extract(join(dir, `${i}.asar`), join(dir, `${i}`))).toThrow(/bad entry name/)
      expect(existsSync(join(dir, `${i}`))).toBe(false)
    }
  })

  test('never write through an existing path, and leave nothing behind when they fail', () => {
    const dir = tmp()
    archive(join(dir, 'a.asar'), { 'x.js': 'x' })
    write(join(dir, 'there', 'keep'), 'mine')
    expect(() => Asar.extract(join(dir, 'a.asar'), join(dir, 'there'))).toThrow(/EEXIST/)
    expect(readFileSync(join(dir, 'there', 'keep'), 'utf8')).toBe('mine')
    archive(join(dir, 'b.asar'), { ok: { 'a.js': 'a' }, bad: link('/etc') })
    expect(() => Asar.extract(join(dir, 'b.asar'), join(dir, 'b'))).toThrow(/leaves the archive/)
    expect(existsSync(join(dir, 'b'))).toBe(false)
  })

  test('refuse sibling names this file system cannot tell apart', () => {
    const dir = tmp()
    archive(join(dir, 'a.asar'), { 'Index.js': 'A', 'index.js': 'a' })
    archive(join(dir, 'b.asar'), { 'caf\u00e9.js': 'composed', 'cafe\u0301.js': 'decomposed' })
    if (Asar.caseInsensitive(dir)) {
      expect(() => Asar.extract(join(dir, 'a.asar'), join(dir, 'a'))).toThrow(/are the same name here/)
      expect(() => Asar.extract(join(dir, 'b.asar'), join(dir, 'b'))).toThrow(/are the same name here/)
    } else {
      expect(Asar.extract(join(dir, 'a.asar'), join(dir, 'a')).files).toBe(2)
      expect(readFileSync(join(dir, 'a', 'Index.js'), 'utf8')).toBe('A')
    }
  })

  test('copy only regular files from inside the unpacked folder', () => {
    if (WINDOWS) return
    const dir = tmp()
    write(join(dir, 'secret'), 'outside')
    archive(join(dir, 'a.asar'), { 'x.node': unpacked('outside') })
    mkdirSync(join(dir, 'a.asar.unpacked'))
    symlinkSync(join(dir, 'secret'), join(dir, 'a.asar.unpacked', 'x.node'))
    expect(() => Asar.extract(join(dir, 'a.asar'), join(dir, 'a'))).toThrow(/not a regular file inside/)
    archive(join(dir, 'b.asar'), { lib: { 'x.node': unpacked('outside') } })
    mkdirSync(join(dir, 'b.asar.unpacked'))
    write(join(dir, 'elsewhere', 'x.node'), 'outside')
    symlinkSync(join(dir, 'elsewhere'), join(dir, 'b.asar.unpacked', 'lib'))
    expect(() => Asar.extract(join(dir, 'b.asar'), join(dir, 'b'))).toThrow(/not a regular file inside/)
  })

  test('refuse entries that leave the archive or a missing unpacked file', () => {
    const dir = tmp()
    archive(join(dir, 'a.asar'), { up: link('../../etc') })
    expect(() => Asar.extract(join(dir, 'a.asar'), join(dir, 'a'))).toThrow(/leaves the archive/)
    archive(join(dir, 'b.asar'), { '..': 'x' })
    expect(() => Asar.extract(join(dir, 'b.asar'), join(dir, 'b'))).toThrow(/bad entry name/)
    archive(join(dir, 'c.asar'), { gone: unpacked('x') })
    expect(() => Asar.extract(join(dir, 'c.asar'), join(dir, 'c'))).toThrow(/is unpacked, but .* is missing/)
    write(join(dir, 'd.asar'), 'not an archive')
    expect(() => Asar.extract(join(dir, 'd.asar'), join(dir, 'd'))).toThrow(/not an asar archive/)
  })
})

describe('a packaged Electron app (resources/app) as an acde app', () => {
  function packaged(): { dir: string; pkg: Record<string, unknown> } {
    const contents = join(tmp(), 'Code.app', 'Contents')
    write(join(contents, 'Frameworks', 'Electron Framework.framework', 'Resources', 'Info.plist'),
      '<plist><dict><key>CFBundleVersion</key>\n\t<string>43.7.7</string></dict></plist>')
    const dir = join(contents, 'Resources', 'app')
    const pkg = { name: 'code', productName: 'Code', version: '1.0.0', main: './out/main.js', type: 'module' }
    write(join(dir, 'package.json'), JSON.stringify(pkg))
    write(join(dir, 'out', 'main.js'), "import { app } from 'electron'\n")
    write(join(dir, 'out', 'index.html'), '<!doctype html>')
    archive(join(dir, 'node_modules.asar'), { left: { 'package.json': '{"name":"left"}', 'index.js': 'module.exports = 1\n' } })
    write(join(dir, '.acde', 'web', 'stale.js'), 'an earlier build')
    write(join(dir, '.git', 'HEAD'), 'ref')
    return { dir, pkg }
  }

  test('is detected by its archives or by the Electron bundle around it, without an electron dependency', () => {
    const { dir, pkg } = packaged()
    expect(Frameworks.detect({ pkg, dir })?.name).toBe('electron')
    expect(ElectronApp.detect(new Set(), { main: 'index.js' }, tmp())).toBe(false)
    expect(ElectronApp.detect(new Set(), {}, dir)).toBe(false)
  })

  test('its code is not scanned for acde: imports: a built app is not ours to check', () => {
    const { dir, pkg } = packaged()
    write(join(dir, 'extensions', 'x', 'main.js'), "export const fs = await import('acde:fs')\n")
    expect(new AppPackage(dir).imports().errors).toEqual([])
    const source = join(tmp(), 'source')
    write(join(source, 'package.json'), JSON.stringify({ ...pkg, devDependencies: { electron: '43.7.7' } }))
    write(join(source, 'src', 'main.js'), "export const fs = await import('acde:fs')\n")
    expect(new AppPackage(source).imports().errors.join('\n')).toMatch(/acde:fs|fs/)
  })

  test('builds with its archives extracted in place, the bundle Electron version and a Node.js backend', async () => {
    const { dir, pkg } = packaged()
    const none = async () => {
      throw new Error('a packaged app runs no build step')
    }
    const built = await ElectronApp.build({ dir, pkg, scratch: tmp(), appId: 'code' }, { tool: none, script: none, shell: none })
    expect(statSync(join(built.web, 'node_modules.asar')).isDirectory()).toBe(true)
    expect(readFileSync(join(built.web, 'node_modules.asar', 'left', 'index.js'), 'utf8')).toBe('module.exports = 1\n')
    expect(existsSync(join(built.web, 'out', 'main.js'))).toBe(true)
    expect(JSON.parse(readFileSync(join(built.web, 'node_modules', 'electron', 'package.json'), 'utf8')).version).toBe('43.7.7')
    expect(built.app.runtime).toBe('node')
    expect(existsSync(join(built.web, '.acde'))).toBe(false)
    expect(existsSync(join(built.web, '.git'))).toBe(false)
    expect(Frameworks.LIST.find((f) => f.name === 'electron')!.built!(dir, pkg)).toBe(true)
    expect(existsSync(join(dir, 'node_modules.asar'))).toBe(true)
    expect(statSync(join(dir, 'node_modules.asar')).isFile()).toBe(true)
  })

  test('ships the rest of Resources as process.resourcesPath, without the app folder or Electron\'s own archives', async () => {
    const { dir, pkg } = packaged()
    const resources = dirname(dir)
    write(join(resources, 'static', 'locales', 'en.json'), '{}')
    write(join(resources, 'default_app.asar'), 'electron')
    archive(join(resources, 'extra.asar'), { 'main.js': 'x' })
    const none = async () => {
      throw new Error('a packaged app runs no build step')
    }
    const built = await ElectronApp.build({ dir, pkg, scratch: tmp(), appId: 'code' }, { tool: none, script: none, shell: none })
    expect(readdirSync(built.resources!).sort()).toEqual(['extra.asar', 'static'])
    expect(statSync(join(built.resources!, 'extra.asar')).isFile()).toBe(true)
    const server = readFileSync(join(built.server.dir, 'server.js'), 'utf8')
    expect(server).toContain("appPath: fileURLToPath(new URL('../web/', import.meta.url))")
    expect(server).toContain("resourcesPath: fileURLToPath(new URL('../resources', import.meta.url))")
  })

  test('an app folder beside app.asar is the archive extracted: the main process runs from resources/app.asar', async () => {
    const dir = join(tmp(), 'Obs.app', 'Contents', 'Resources', 'app')
    const pkg = { name: 'obs', version: '1.0.0', main: 'main.js' }
    const files = { 'package.json': JSON.stringify(pkg), 'main.js': "require('electron')\n" }
    for (const [name, text] of Object.entries(files)) write(join(dir, name), text)
    archive(join(dirname(dir), 'app.asar'), files)
    archive(join(dirname(dir), 'obs.asar'), { 'index.html': '<!doctype html>' })
    write(join(dirname(dir), '..', 'Frameworks', 'Electron Framework.framework', 'Resources', 'Info.plist'),
      '<plist><dict><key>CFBundleVersion</key>\n\t<string>39.2.0</string></dict></plist>')
    expect(ElectronApp.archived(dir)).toBe(true)
    const none = async () => {
      throw new Error('a packaged app runs no build step')
    }
    const built = await ElectronApp.build({ dir, pkg, scratch: tmp(), appId: 'obs' }, { tool: none, script: none, shell: none })
    expect(readdirSync(built.resources!).sort()).toEqual(['app.asar', 'obs.asar'])
    expect(readFileSync(join(built.web, 'main.js'), 'utf8')).toBe("require('electron')\n")
    expect(readFileSync(join(built.server.dir, 'server.js'), 'utf8')).toContain("appPath: fileURLToPath(new URL('../resources/app.asar', import.meta.url))")
  })

  test('outside an Electron bundle, nothing beside the app folder is taken but its own app.asar', async () => {
    const downloads = tmp()
    const dir = join(downloads, 'app')
    const pkg = { name: 'loose', version: '1.0.0', main: 'main.js' }
    const files = { 'package.json': JSON.stringify(pkg), 'main.js': '1\n' }
    for (const [name, text] of Object.entries(files)) write(join(dir, name), text)
    archive(join(downloads, 'app.asar'), files)
    archive(join(dir, 'node_modules.asar'), { left: { 'index.js': '1' } })
    write(join(downloads, 'unrelated.txt'), 'not the app\'s')
    archive(join(downloads, 'other.asar'), { 'x.js': 'x' })
    expect(ElectronApp.inBundle(dir)).toBe(false)
    const none = async () => {
      throw new Error('a packaged app runs no build step')
    }
    const built = await ElectronApp.build({ dir, pkg, scratch: tmp(), appId: 'loose' }, { tool: none, script: none, shell: none })
    expect(readdirSync(built.resources!)).toEqual(['app.asar'])
  })
})

