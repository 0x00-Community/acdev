import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ElectronApp } from '../../src/electron/framework.ts'
import { Frameworks } from '../../src/build/frameworks.ts'
import { cleanup, tmp } from '../helpers.ts'

afterAll(cleanup)

function write(file: string, text: string | Buffer): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

function project(): { dir: string; pkg: Record<string, unknown> } {
  const dir = tmp()
  const pkg = {
    name: 'notes', productName: 'Notes', version: '2.0.0', main: 'src/main.js',
    dependencies: { left: '1.0.0' }, devDependencies: { electron: '^39.2.0', tool: '1.0.0' },
  }
  write(join(dir, 'package.json'), JSON.stringify(pkg))
  write(join(dir, 'src', 'main.js'), "require('electron')\n")
  write(join(dir, 'src', 'index.html'), '<!doctype html><title>Notes</title>')
  write(join(dir, '.git', 'HEAD'), 'ref')
  write(join(dir, 'dist', 'builder-effective-config.yaml'), 'packaged')
  write(join(dir, 'dist', 'Notes-2.0.0.dmg'), 'dmg')
  for (const [name, deps] of [['left', { right: '1.0.0' }], ['right', {}], ['tool', {}], ['electron', {}]] as const) {
    write(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '1.0.0', main: 'index.js', dependencies: deps }))
    write(join(dir, 'node_modules', name, 'index.js'), `module.exports = ${JSON.stringify(name)}\n`)
  }
  write(join(dir, 'node_modules', 'electron', 'package.json'), JSON.stringify({ name: 'electron', version: '39.2.4' }))
  return { dir, pkg }
}

describe('an Electron project as an acde app', () => {
  test('is detected by its electron dependency, ahead of the build tools it also uses', () => {
    expect(Frameworks.detect({ pkg: { devDependencies: { electron: '39', vite: '8' } } })?.name).toBe('electron')
    expect(Frameworks.detect({ pkg: { devDependencies: { vite: '8' } } })?.name).toBe('vite')
  })

  test('packages the app with its production dependencies and the shim, without dev dependencies or packager output', async () => {
    const { dir, pkg } = project()
    const scratch = tmp()
    const built = await ElectronApp.build({ dir, pkg, scratch, appId: 'notes' }, {
      tool: async () => {
        throw new Error('no tool expected')
      },
      script: async () => {
        throw new Error('no script expected')
      },
      shell: async () => {
        throw new Error('no command expected')
      },
    })
    const web = built.web
    expect(existsSync(join(web, 'src', 'main.js'))).toBe(true)
    expect(existsSync(join(web, 'node_modules', 'left', 'index.js'))).toBe(true)
    expect(existsSync(join(web, 'node_modules', 'right', 'index.js'))).toBe(true)
    expect(existsSync(join(web, 'node_modules', 'tool'))).toBe(false)
    expect(existsSync(join(web, '.git'))).toBe(false)
    expect(existsSync(join(web, 'dist'))).toBe(false)
    expect(readFileSync(join(web, 'node_modules', 'electron', 'index.js'), 'utf8')).toContain("Symbol.for(\"acde.electron\")")
    expect(JSON.parse(readFileSync(join(web, 'node_modules', 'electron', 'package.json'), 'utf8')).version).toBe('39.2.4')
    expect(built.page).toBeNull() // server-rendered: the main process sends a window on to its page
    expect(existsSync(join(web, built.app.preload))).toBe(true)
    const server = readFileSync(join(built.server.dir, built.server.entry), 'utf8')
    expect(server).toContain('"main":"src/main.js"')
    expect(server).toContain('"productName":"Notes"')
    expect(built.app).toMatchObject({ requests: ['electron-window'], lifetime: 'self', multiple: true, opensItself: true, hostPaths: true, label: 'Notes' })
  })

  test('backend.files land beside the main process, in web/, even from a folder the copy of the project leaves out', async () => {
    const { Project } = await import('../../src/app.ts')
    const { dir } = project()
    write(join(dir, '.tools', 'helper'), 'helper')
    write(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'notes', backend: { files: ['.tools/helper'] } }))
    const out = join(tmp(), 'out')
    await new Project(dir).build(out)
    expect(readFileSync(join(out, 'web', '.tools', 'helper'), 'utf8')).toBe('helper')
    expect(existsSync(join(out, 'backend', '.tools'))).toBe(false)
  }, 60_000)

  test("the packager's own output it leaves out on purpose is not reported as a native program the package misses", async () => {
    const { AppPackage } = await import('../../src/package.ts')
    const { dir } = project()
    const macho = Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]), Buffer.alloc(64)])
    write(join(dir, 'dist', 'mac-arm64', 'Notes.app', 'Contents', 'MacOS', 'Notes'), macho)
    write(join(dir, 'vendor', 'helper'), Buffer.concat([macho, Buffer.from('helper')]))
    const { Unpackaged } = await import('../../src/build/unpackaged.ts')
    const out = join(tmp(), 'out')
    const said = spyOn(console, 'error').mockImplementation(() => {})
    try {
      await new AppPackage(dir).build(out, { command: 'build' })
      expect(said.mock.calls.flat().join('\n')).not.toContain('native program')
      expect(readFileSync(join(out, 'web', 'vendor', 'helper')).length).toBe(macho.length + 6)
      expect(Unpackaged.find(dir, out).map((line) => line.split(';')[0])).toEqual(['dist/: a native program is not in the package (dist/mac-arm64/Notes.app/Contents/MacOS/Notes)'])
    } finally {
      said.mockRestore()
    }
  }, 60_000)

  test('the build script runs up to its packager step; a main script it still does not make is an error', async () => {
    expect(ElectronApp.beforePackaging('vue-tsc --noEmit && vite build && electron-builder -c x.json5')).toEqual(['vue-tsc --noEmit', 'vite build'])
    expect(ElectronApp.beforePackaging('webpack --mode production')).toEqual(['webpack --mode production'])
    expect(ElectronApp.beforePackaging('electron-forge make')).toEqual([])
    const { dir, pkg } = project()
    const ran: string[] = []
    const packaged = { ...pkg, main: 'out/main.js', scripts: { build: 'tsc && electron-builder --mac' } }
    const tools = { tool: async () => {}, script: async (name: string) => void ran.push(`script ${name}`), shell: async (command: string) => void ran.push(command) }
    await expect(ElectronApp.build({ dir, pkg: packaged, scratch: tmp(), appId: 'notes' }, tools)).rejects.toThrow(/the build left no main script at out\/main.js/)
    expect(ran).toEqual(['tsc'])
  })

  test('an electron-vite config that compiles to V8 bytecode is refused before building', async () => {
    const { dir, pkg } = project()
    write(join(dir, 'electron.vite.config.ts'), "import { bytecodePlugin } from 'electron-vite'\nexport default { main: { plugins: [bytecodePlugin()] } }\n")
    const tools = { tool: async () => {}, script: async () => {}, shell: async () => {} }
    await expect(ElectronApp.build({ dir, pkg, scratch: tmp(), appId: 'notes' }, tools)).rejects.toThrow(/V8 bytecode/)
    write(join(dir, 'electron.vite.config.ts'), "// bytecodePlugin() is off\nexport default {}\n")
    await expect(ElectronApp.build({ dir, pkg, scratch: tmp(), appId: 'notes' }, tools)).resolves.toBeDefined()
  })
})

describe('an Electron Forge project', () => {
  test('keeps the dot folder its main script is in (.webpack), and leaves other dot folders out', async () => {
    const dir = tmp()
    const pkg = { name: 'notes', productName: 'Notes', version: '2.0.0', main: '.webpack/main/index.js', devDependencies: { electron: '^39.2.0' } }
    write(join(dir, 'package.json'), JSON.stringify(pkg))
    write(join(dir, '.webpack', 'main', 'index.js'), "require('electron')\n")
    write(join(dir, '.webpack', 'renderer', 'main_window', 'index.html'), '<!doctype html>')
    write(join(dir, '.husky', 'pre-commit'), 'bun test')
    const none = async () => {
      throw new Error('no tool expected')
    }
    const built = await ElectronApp.build({ dir, pkg, scratch: tmp(), appId: 'notes' }, { tool: none, script: none, shell: none })
    expect(existsSync(join(built.web, '.webpack', 'renderer', 'main_window', 'index.html'))).toBe(true)
    expect(existsSync(join(built.web, '.husky'))).toBe(false)
  })
})

describe('a packaged app', () => {
  test('is checked by what its packager shipped: a package that only lists nan, with no binary, is no error', async () => {
    const { Project } = await import('../../src/app.ts')
    const resources = join(tmp(), 'Notes.app', 'Contents', 'Resources')
    const dir = join(resources, 'app')
    write(join(resources, 'electron.asar'), '')
    write(join(dir, 'package.json'), JSON.stringify({ name: 'notes', productName: 'Notes', version: '2.0.0', main: 'main.js', dependencies: { websocket: '1' } }))
    write(join(dir, 'main.js'), "require('electron')\n")
    // websocket lists nan for its optional native parts and falls back to JavaScript without them, as it does in Electron
    write(join(dir, 'node_modules', 'websocket', 'package.json'), JSON.stringify({ name: 'websocket', dependencies: { nan: '2' } }))
    const app = new Project(dir)
    expect(app.prebuilt).toBe(true)
    expect(app.check().filter((line) => line.includes('native addon'))).toEqual([])
  })

  test('built by Electron Forge: the .webpack folder its main script is in is served under a prefix of its own, no other dot folder', async () => {
    const { Project } = await import('../../src/app.ts')
    const resources = join(tmp(), 'Notes.app', 'Contents', 'Resources')
    const dir = join(resources, 'app')
    write(join(resources, 'electron.asar'), '')
    write(join(dir, 'package.json'), JSON.stringify({ name: 'notes', productName: 'Notes', version: '2.0.0', main: '.webpack/main/index.js' }))
    write(join(dir, '.webpack', 'main', 'index.js'), "require('electron')\n")
    write(join(dir, '.webpack', 'renderer', 'main_window', 'index.html'), '<!doctype html><script src="index.js"></script>')
    write(join(dir, '.webpack', 'renderer', 'main_window', 'index.js'), '')
    write(join(dir, '.secrets', 'token'), 'not an asset')
    const out = tmp()
    const built = await new Project(dir).build(out)
    const base = `/app/${built.acde.apps[0]!.id}/`
    expect(built.acde.assets[`${base}.webpack/`]).toEqual(['web/.webpack'])
    // only the folder the framework built gets a prefix; any other dot folder stays unserved
    expect(Object.keys(built.acde.assets).filter((prefix) => prefix.includes('/.'))).toEqual([`${base}.webpack/`])
    expect(existsSync(join(out, 'web', '.webpack', 'renderer', 'main_window', 'index.js'))).toBe(true)
  }, 60_000)
})
