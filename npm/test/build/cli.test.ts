import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, delimiter, dirname, join, relative, sep } from 'node:path'
import { API_LEVEL, Manifest, SHELL_MODULES } from '../../src/manifest/index.ts'
import { which } from '../../launcher.mjs'
import { Project } from '../../src/app.ts'
import { Creator } from '../../src/create.ts'
import { Sdk } from '../../src/sdk.ts'
import { ACTIONS } from '../../src/driver/acde.ts'
import type { AppPackage } from '../../src/package.ts'
import { PackageManager } from '../../src/pm.ts'
import { Tools } from '../../src/tools.ts'
import { cleanup, collect, env, fakePm, tmp, WINDOWS } from '../helpers.ts'

const CLI = join(import.meta.dir, '../../src/cli.ts')
const APP = join(import.meta.dir, '../fixtures/app')

function cli(args: string[], cwd: string, extra: Record<string, string> = {}) {
  return collect([process.execPath, CLI, ...args], { cwd, env: env(extra) })
}

afterAll(cleanup)

async function answer(out: string, path: string, at = 'backend'): Promise<string> {
  const sockets = tmp()
  const child = Bun.spawn(
    [process.execPath, '--preload', join(out, at, 'acde-listen.js'), join(out, at, 'server.js')],
    {
      env: env({ ACDE_APP_SOCKETS: sockets }),
      stdout: 'ignore',
      stderr: 'inherit',
    },
  )
  try {
    const socket = join(sockets, '3000.sock')
    for (let i = 0; i < 200 && !existsSync(socket); i++) await Bun.sleep(25)
    return await (await fetch(`http://localhost${path}`, { unix: socket })).text()
  } finally {
    child.kill()
    await child.exited
  }
}

describe('acde build', () => {
  const out = join(tmp(), 'out')
  let built: Awaited<ReturnType<typeof cli>>
  beforeAll(async () => {
    built = await cli(['build', '--out', out], APP)
  })

  test('exits 0', () => {
    expect(built.stderr).toBe('')
    expect(built.code).toBe(0)
  })

  test('writes the manifest', () => {
    expect(JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))).toEqual({
      name: '@example/Hello_App',
      version: '1.2.3',
      private: true,
      acde: {
        apiLevel: API_LEVEL,
        apps: [
          {
            id: 'hello-app',
            label: 'Hello',
            icon: '/app/hello-app/icon.svg',
            entry: '/app/hello-app/index.html',
            capabilities: { fs: true },
            backend: { entry: '/app/hello-app/backend/server.js', port: 3000 },
          },
        ],
        assets: { '/app/hello-app/backend/': ['backend'], '/app/hello-app/': ['web'] },
      },
    })
  })

  test('web/index.html refers to /app/<id>/ files, or to public/ files at /, that exist', () => {
    const html = readFileSync(join(out, 'web/index.html'), 'utf8')
    const urls = [...html.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => m[1]!)
    expect(urls.length).toBeGreaterThanOrEqual(4)
    for (const url of urls) {
      const own = url.startsWith('/app/hello-app/')
      const rel = own ? url.slice('/app/hello-app/'.length) : url.slice(1)
      expect(own || existsSync(join(APP, 'public', rel)), url).toBe(true)
      expect(existsSync(join(out, 'web', rel)), url).toBe(true)
    }
    expect(html).not.toContain('/src/')
  })

  test('a public/ file the HTML refers to is copied once, not also bundled under a hashed name', () => {
    expect(readFileSync(join(out, 'web/index.html'), 'utf8')).toContain('href="/favicon.svg"')
    expect(readdirSync(join(out, 'web')).filter((f) => /^favicon.*\.svg$/.test(f))).toEqual(['favicon.svg'])
  })

  test('chunk URLs in the scripts are under /app/<id>/ too', () => {
    for (const file of readdirSync(join(out, 'web')).filter((f) => f.endsWith('.js'))) {
      const js = readFileSync(join(out, 'web', file), 'utf8')
      for (const [, url] of js.matchAll(/"(\/[^"]+\.(?:js|css))"/g)) {
        expect(url!).toStartWith('/app/hello-app/')
        expect(existsSync(join(out, 'web', url!.slice('/app/hello-app/'.length)))).toBe(true)
      }
      expect(js).not.toContain('import.meta.env')
    }
  })

  test('public/ is copied as it is', () => {
    expect(existsSync(join(out, 'web/favicon.svg'))).toBe(true)
    expect(existsSync(join(out, 'web/fonts/fixture.woff2'))).toBe(true)
  })

  test('CSS url(/...) into public/ stays that URL (the app directory is also at /)', () => {
    const css = readdirSync(join(out, 'web'))
      .filter((f) => f.endsWith('.css'))
      .map((f) => readFileSync(join(out, 'web', f), 'utf8'))
      .join('\n')
    expect(css).toContain('url(/fonts/fixture.woff2)')
  })

  test('an icon path is copied into web/ and the manifest names its URL', () => {
    expect(readFileSync(join(out, 'web/icon.svg'), 'utf8')).toBe(readFileSync(join(APP, 'src/logo.svg'), 'utf8'))
  })

  test('backend/server.js is one ES module, the preload beside it, a package.json that says ESM', () => {
    expect(readFileSync(join(out, 'backend/server.js'), 'utf8')).toContain('Bun.serve(')
    const preload = readFileSync(join(out, 'backend/acde-listen.js'), 'utf8')
    expect(preload).toContain('acde.listen')
    expect(preload).not.toMatch(/^\s*(import|export)\b/m)
    expect(readdirSync(join(out, 'backend')).sort()).toEqual(['acde-listen.js', 'package.json', 'server.js'])
    expect(JSON.parse(readFileSync(join(out, 'backend/package.json'), 'utf8'))).toEqual({ type: 'module' })
  })

  test('the built backend under its preload, as acde runs it, answers on <port>.sock', async () => {
    expect(await answer(out, '/api/hello')).toBe('hello from the backend')
  })
})

describe('backends', () => {
  const SQLITE_APP = join(import.meta.dir, '../fixtures/sqlite-app')

  test('bun:sqlite stays an import; Bun.file / Bun.write pass', async () => {
    const out = join(tmp(), 'out')
    const built = await cli(['build', '--out', out], SQLITE_APP)
    expect(built.stderr).toBe('')
    expect(built.code).toBe(0)
    const js = readFileSync(join(out, 'backend/server.js'), 'utf8')
    expect(js).toMatch(/from\s*["']bun:sqlite["']/)
    expect(js).toContain('process.env.PORT')
    const manifest = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
    expect(manifest.acde.apps[0].backend).toEqual({ entry: '/app/notes/backend/server.js', port: 3000 })
  })

  test("Node's modules and npm-style servers build: node:http stays an import", async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), '{"name": "node-app"}')
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>node</title><p>node</p>')
    writeFileSync(
      join(dir, 'server.js'),
      "import http from 'node:http'\nhttp.createServer((req, res) => res.end('hi')).listen(3000)\n",
    )
    const out = join(dir, '.acde')
    const built = await cli(['build', '--out', out], dir)
    expect(built.stderr).toBe('')
    expect(built.code).toBe(0)
    expect(readFileSync(join(out, 'backend/server.js'), 'utf8')).toMatch(/from\s*["'](node:)?http["']/)
    expect(await answer(out, '/')).toBe('hi')
  })

  test('backend.env and backend.runtime reach the manifest as written', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), '{"name": "envs"}')
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>envs</title>')
    writeFileSync(join(dir, 'server.ts'), 'export default { fetch: () => new Response(process.env.MODE) }\n')
    const backend = { entry: 'server.ts', runtime: 'node', env: { MODE: 'portable', DATA: '${ACDE_APP_DATA}/x' } }
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'envs', label: 'Envs', icon: 'application-x-executable', backend }))
    const out = join(dir, '.acde')
    const built = await cli(['build', '--out', out], dir)
    expect(built.code).toBe(0)
    const manifest = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
    expect(manifest.acde.apps[0].backend).toMatchObject({ runtime: 'node', env: { MODE: 'portable', DATA: '${ACDE_APP_DATA}/x' } })
  })

  test('backend.files travel at their paths, the bundle sits where its source is, so relative reads still work', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), '{"name": "files"}')
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>files</title>')
    const config = (files: string[]) =>
      JSON.stringify({ type: 'app', id: 'files', label: 'Files', icon: 'application-x-executable', backend: { entry: 'src/server.ts', files } })
    writeFileSync(join(dir, 'acde.config.jsonc'), config(['migrations', 'bin/tool']))
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src/server.ts'), [
      "import { readFileSync } from 'node:fs'",
      "import { join } from 'node:path'",
      "export default { fetch: () => new Response(readFileSync(join(import.meta.dir, '../migrations/001.sql'), 'utf8')) }",
    ].join('\n'))
    mkdirSync(join(dir, 'migrations'))
    writeFileSync(join(dir, 'migrations/001.sql'), 'create table t (x);\n')
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'bin/tool'), '#!/bin/sh\necho ok\n', { mode: 0o755 })
    const out = join(dir, '.acde')
    const built = await cli(['build', '--out', out], dir)
    expect(built.stderr).toBe('')
    expect(built.code).toBe(0)
    const manifest = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
    expect(manifest.acde.apps[0].backend.entry).toBe('/app/files/backend/src/server.js')
    expect(readFileSync(join(out, 'backend/migrations/001.sql'), 'utf8')).toBe('create table t (x);\n')
    if (!WINDOWS) expect(statSync(join(out, 'backend/bin/tool')).mode & 0o111).not.toBe(0)
    expect(await answer(out, '/', 'backend/src')).toBe('create table t (x);\n')
    writeFileSync(join(dir, 'acde.config.jsonc'), config(['../elsewhere', 'nope']))
    const refused = await cli(['check'], dir)
    expect(refused.code).toBe(1)
    expect(refused.stderr).toContain('backend.files in acde.config.jsonc: ../elsewhere is outside the project')
    expect(refused.stderr).not.toContain('nope')
  })

  test('backend.files: check leaves existence to the build, which fails on a file still missing after it', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), '{"name": "later"}')
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>later</title>')
    writeFileSync(join(dir, 'server.ts'), 'export default { fetch: () => new Response("ok") }\n')
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'later', backend: { files: ['bin/meilisearch'] } }))
    const checked = await cli(['check'], dir)
    expect(checked.stderr).toBe('')
    expect(checked.code).toBe(0)
    const out = join(dir, '.acde')
    const built = await cli(['build', '--out', out], dir)
    expect(built.code).toBe(1)
    expect(built.stderr).toContain('no bin/meilisearch (backend.files in acde.config.jsonc) after the build')
    expect(existsSync(out)).toBe(false)
  })

  test('backend.files a build script makes pass check on a clean checkout and travel in the package', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'made', scripts: { build: 'bun -e "require(\'fs\').mkdirSync(\'dist\',{recursive:true});require(\'fs\').mkdirSync(\'bin\',{recursive:true});require(\'fs\').writeFileSync(\'dist/index.html\',\'<!doctype html><title>made</title>\');require(\'fs\').writeFileSync(\'bin/tool\',\'made\')"' },
    }))
    mkdirSync(join(dir, 'node_modules'))
    writeFileSync(join(dir, 'server.ts'), 'export default { fetch: () => new Response("ok") }\n')
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'made', framework: 'script', backend: { files: ['bin/tool'] } }))
    const checked = await cli(['check'], dir)
    expect(checked.code).toBe(0)
    const out = join(tmp(), 'out')
    const built = await cli(['build', '--out', out], dir)
    expect(built.code).toBe(0)
    expect(readFileSync(join(out, 'backend/bin/tool'), 'utf8')).toBe('made')
  })

  test("backend.files reach the backend a framework builds (Next.js's standalone server)", async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'nx', dependencies: { next: '16.0.0' } }))
    mkdirSync(join(dir, 'node_modules/next'), { recursive: true })
    writeFileSync(join(dir, 'node_modules/next/package.json'), JSON.stringify({ name: 'next', version: '16.0.0', bin: { next: 'cli.js' } }))
    writeFileSync(join(dir, 'node_modules/next/cli.js'), [
      "const fs = require('node:fs')",
      "fs.mkdirSync('.next/standalone', { recursive: true })",
      "fs.writeFileSync('.next/standalone/server.js', 'module.exports = {}\\n')",
    ].join('\n'))
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'bin/tool'), 'tool')
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'nx', backend: { files: ['bin/tool'] } }))
    const checked = await cli(['check'], dir)
    expect(checked.stderr).toBe('')
    expect(checked.code).toBe(0)
    const out = join(tmp(), 'out')
    const built = await cli(['build', '--out', out], dir)
    expect(built.code).toBe(0)
    const manifest = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
    expect(manifest.acde.apps[0].backend.entry).toBe('/app/nx/backend/server.js')
    expect(readFileSync(join(out, 'backend/bin/tool'), 'utf8')).toBe('tool')
  })

  test('backend.files with no backend to carry them fail check and build, whatever the app is', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), '{"name": "bare"}')
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>bare</title>')
    mkdirSync(join(dir, 'bin'))
    writeFileSync(join(dir, 'bin/tool'), 'tool')
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'bare', backend: { files: ['bin/tool'] } }))
    const said = 'backend.files in acde.config.jsonc: there is no backend to carry them'
    const checked = await cli(['check'], dir)
    expect(checked.code).toBe(1)
    expect(checked.stderr).toContain(said)
    const built = await cli(['build', '--out', join(dir, '.acde')], dir)
    expect(built.code).toBe(1)
    expect(built.stderr).toContain(said)
    const scripted = tmp()
    writeFileSync(join(scripted, 'package.json'), JSON.stringify({
      name: 'scripted', scripts: { build: 'bun -e "require(\'fs\').mkdirSync(\'dist\',{recursive:true});require(\'fs\').writeFileSync(\'dist/index.html\',\'<!doctype html>\')"' },
    }))
    mkdirSync(join(scripted, 'node_modules'))
    mkdirSync(join(scripted, 'bin'))
    writeFileSync(join(scripted, 'bin/tool'), 'tool')
    writeFileSync(join(scripted, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'scripted', framework: 'script', backend: { files: ['bin/tool'] } }))
    const framed = await cli(['build', '--out', join(tmp(), 'out')], scripted)
    expect(framed.code).toBe(1)
    expect(framed.stderr).toContain('backend.files in acde.config.jsonc: the build made no backend to carry them')
  })

  test('backend.files travel with a desktop app and with a backend that renders the pages', async () => {
    const desk = tmp()
    writeFileSync(join(desk, 'package.json'), '{"name": "desk"}')
    writeFileSync(join(desk, 'index.html'), '<!doctype html><title>desk</title>')
    mkdirSync(join(desk, 'notes/data'), { recursive: true })
    writeFileSync(join(desk, 'notes/index.html'), '<!doctype html><title>notes</title>')
    writeFileSync(join(desk, 'notes/server.ts'), 'export default { fetch: () => new Response("ok") }\n')
    writeFileSync(join(desk, 'notes/data/words.txt'), 'words')
    writeFileSync(join(desk, 'acde.config.jsonc'), JSON.stringify({
      type: 'desktop', id: 'desk',
      apps: [{ id: 'notes', entry: 'notes/index.html', backend: { entry: 'notes/server.ts', files: ['notes/data'] } }],
    }))
    const out = join(tmp(), 'out')
    const built = await cli(['build', '--out', out], desk)
    expect(built.code).toBe(0)
    expect(readFileSync(join(out, 'apps/notes/backend/notes/data/words.txt'), 'utf8')).toBe('words')
    const rendered = tmp()
    writeFileSync(join(rendered, 'package.json'), '{"name": "rendered"}')
    writeFileSync(join(rendered, 'server.ts'), 'export default { fetch: () => new Response("ok") }\n')
    writeFileSync(join(rendered, 'words.txt'), 'words')
    writeFileSync(join(rendered, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'rendered', entry: '/', backend: { files: ['words.txt'] } }))
    const renderedOut = join(tmp(), 'out')
    expect((await cli(['build', '--out', renderedOut], rendered)).code).toBe(0)
    expect(readFileSync(join(renderedOut, 'backend/words.txt'), 'utf8')).toBe('words')
  })

  test('backend.files outside the project fail check in a framework app and in a desktop app too', async () => {
    const app = tmp()
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'scripted', scripts: { build: 'true' } }))
    writeFileSync(join(app, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'scripted', framework: 'script', backend: { files: ['../elsewhere'] } }))
    const framed = await cli(['check'], app)
    expect(framed.code).toBe(1)
    expect(framed.stderr).toContain('backend.files in acde.config.jsonc: ../elsewhere is outside the project')
    const desk = tmp()
    writeFileSync(join(desk, 'package.json'), '{"name": "desk"}')
    writeFileSync(join(desk, 'index.html'), '<!doctype html><title>desk</title>')
    mkdirSync(join(desk, 'notes'))
    writeFileSync(join(desk, 'notes/index.html'), '<!doctype html><title>notes</title>')
    writeFileSync(join(desk, 'server.ts'), 'export default { fetch: () => new Response("ok") }\n')
    writeFileSync(join(desk, 'acde.config.jsonc'), JSON.stringify({
      type: 'desktop', id: 'desk', apps: [{ id: 'notes', entry: 'notes/index.html', backend: { files: ['../elsewhere'] } }],
    }))
    const desktop = await cli(['check'], desk)
    expect(desktop.code).toBe(1)
    expect(desktop.stderr).toContain('apps notes: backend.files in acde.config.jsonc: ../elsewhere is outside the project')
  })

  test('entry "/": the backend renders the pages, public/ is still served at the app root', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), '{"name": "rendered"}')
    writeFileSync(join(dir, 'acde.config.jsonc'), '{ "type": "app", "id": "rendered", "label": "Rendered", "icon": "application-x-executable", "entry": "/" }')
    writeFileSync(
      join(dir, 'server.ts'),
      "export default { fetch: (r: Request) => new Response(`<!doctype html><title>${new URL(r.url).pathname}</title>`, { headers: { 'content-type': 'text/html' } }) }\n",
    )
    mkdirSync(join(dir, 'public'))
    writeFileSync(join(dir, 'public/robots.txt'), 'nothing\n')
    const out = join(dir, '.acde')
    const built = await cli(['build', '--out', out], dir)
    expect(built.stderr).toBe('')
    expect(built.code).toBe(0)
    const manifest = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
    expect(manifest.acde.apps[0]).toMatchObject({ id: 'rendered', entry: '/app/rendered/', backend: { entry: '/app/rendered/backend/server.js', port: 3000 } })
    expect(typeof Manifest.app(manifest.acde.apps[0])).toBe('object')
    expect(readFileSync(join(out, 'web/robots.txt'), 'utf8')).toBe('nothing\n')
    expect(await answer(out, '/a/b.html')).toBe('<!doctype html><title>/a/b.html</title>')
    expect((await cli(['check'], dir)).code).toBe(0)
  })

  test('entry "/" without a backend, or another path ending in /, is an error of acde check and acde build', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), '{"name": "rendered"}')
    writeFileSync(join(dir, 'acde.config.jsonc'), '{ "type": "app", "id": "rendered", "label": "Rendered", "icon": "application-x-executable", "entry": "/" }')
    const checked = await cli(['check'], dir)
    expect(checked.code).not.toBe(0)
    expect(checked.stdout + checked.stderr).toContain('entry "/" in acde.config.jsonc means the backend renders the pages, but there is no backend')
    expect((await cli(['build', '--out', join(dir, '.acde')], dir)).code).not.toBe(0)
    writeFileSync(join(dir, 'server.ts'), 'export default { fetch: () => new Response("x") }\n')
    const config = { type: 'app', id: 'rendered', label: 'Rendered', icon: 'application-x-executable', entry: '/home/' }
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify(config))
    const other = await cli(['check'], dir)
    expect(other.code).not.toBe(0)
    expect(other.stdout + other.stderr).toContain('an entry ending in / means the backend renders the pages, and it is "/"')
  })
})

describe('acde install / dev', () => {
  test('install copies the package to $XDG_DATA_HOME/acde/packages/<id>, replacing an older copy', async () => {
    const data = tmp()
    const out = join(tmp(), 'out')
    const dest = join(data, 'acde/packages/hello-app')
    expect((await cli(['install', '--out', out], APP, { XDG_DATA_HOME: data })).code).toBe(0)
    expect(existsSync(join(dest, 'package.json'))).toBe(true)
    writeFileSync(join(dest, 'stale'), '')
    expect((await cli(['install', `--out=${out}`], APP, { XDG_DATA_HOME: data })).code).toBe(0)
    expect(existsSync(join(dest, 'stale'))).toBe(false)
    expect(existsSync(join(dest, 'web/index.html'))).toBe(true)
  })

  test('dev with an --acdev-win that does not exist fails before building', async () => {
    const out = join(tmp(), 'out')
    const result = await cli(['dev', '--out', out, '--acdev-win', join(tmp(), 'no-acdert')], APP)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('no-acdert: no such file')
    expect(existsSync(out)).toBe(false)
  })
})

describe('acde.config.jsonc', () => {
  test('optional, services, schemes and requests reach the built manifest', async () => {
    const dir = tmp()
    const config = { type: 'app', id: 'opt', capabilities: { fs: true, terminal: true }, optional: ['terminal'] }
    const accepts = { schemes: ['web+notes'], requests: ['add-note'] }
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ ...config, ...accepts, services: ['clock'] }))
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title><p>x</p>')
    const out = join(tmp(), 'out')
    const result = await cli(['build', '--out', out], dir)
    expect(result.code, result.stderr).toBe(0)
    const app = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8')).acde.apps[0]
    expect(app.optional).toEqual(['terminal'])
    expect(app.services).toEqual(['clock'])
    expect(app.schemes).toEqual(['web+notes'])
    expect(app.requests).toEqual(['add-note'])
  })

  test('new app: builds a window app from index.html', async () => {
    const data = tmp()
    const dir = join(tmp(), 'hello')
    expect((await cli(['new', dir, '--label', 'Hi', '--no-install'], tmp())).code).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).devDependencies['@acde/api']).toBe(
      Sdk.spec(),
    )
    expect((await cli(['check'], dir)).stdout).toContain('app (acde.config.jsonc)')
    const installed = await cli(['install'], dir, { XDG_DATA_HOME: data, XDG_CURRENT_DESKTOP: 'GNOME' })
    expect(installed.code).toBe(0)
    expect(installed.stdout).toMatch(new RegExp('^acde: built app hello into \\.acde\nacde: installed hello in .+ \\(\\d+(?: ms|\\.\\d s)\\)\n'
      + 'acde: to open it in the Dopame desktop: acde dev --desktop dopame \\(with the Dopame desktop package installed\\)\n$'))
    if (process.platform === 'linux') {
      const inSession = await cli(['install'], dir, { XDG_DATA_HOME: data, XDG_CURRENT_DESKTOP: 'acde' })
      expect(inSession.stdout).toEndWith('acde: open it from the app launcher of this Dopame session\n')
    }
    const built = JSON.parse(readFileSync(join(data, 'acde/packages/hello/package.json'), 'utf8'))
    expect(built.acde).toEqual({
      apiLevel: API_LEVEL,
      apps: [{ id: 'hello', label: 'Hi', icon: 'application-x-executable', entry: '/app/hello/index.html', capabilities: {} }],
      assets: { '/app/hello/': ['web'] },
    })
    expect(existsSync(join(data, 'acde/packages/hello/web/index.html'))).toBe(true)
  })

  test('new --template desktop: builds a desktop, its services and its apps', async () => {
    const dir = join(tmp(), 'mine')
    const made = await cli(['new', dir, '--template', 'desktop', '--label', '我的桌面', '--no-install'], tmp())
    expect(made.code).toBe(0)
    writeFileSync(join(dir, 'clock.js'), 'export default () => ({ methods: { now: () => Date.now() } })\n')
    writeFileSync(join(dir, 'notes.html'), '<!doctype html><title>Notes</title><p>notes</p>\n')
    const config = readFileSync(join(dir, 'acde.config.jsonc'), 'utf8')
    writeFileSync(
      join(dir, 'acde.config.jsonc'),
      config
        .replace('"services": {}', '"services": { "clock": "clock.js" }')
        .replace(
          '"apps": []',
          '"apps": [{ "id": "notes", "label": "Notes", "entry": "notes.html", "backend": false }]',
        ),
    )
    const out = join(tmp(), 'out')
    const result = await cli(['build', '--out', out], dir)
    expect(result.stderr).toBe('')
    const built = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
    expect(built.acde.apiLevel).toBe(API_LEVEL)
    expect(built.acde.desktops).toEqual([
      { id: 'mine', name: '我的桌面', entry: 'desktop/index.html', services: ['clock'] },
    ])
    expect(built.acde.services).toEqual([{ name: 'clock', module: 'services/clock.js' }])
    expect(built.acde.apps).toEqual([{ id: 'notes', label: 'Notes', icon: 'application-x-executable', entry: '/app/notes/notes.html' }])
    expect(built.acde.assets).toEqual({ '/desktop/mine/': ['desktop'], '/app/notes/': ['apps/notes/web'] })
    for (const file of ['desktop/index.html', 'services/clock.js', 'apps/notes/web/notes.html'])
      expect(existsSync(join(out, file))).toBe(true)
    const scripts = readdirSync(join(out, 'desktop'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => readFileSync(join(out, 'desktop', f), 'utf8'))
    expect(scripts.some((text) => /from\s*"acde:apps"/.test(text))).toBe(true)
  })

  test('a desktop config grants a service shell modules: the built desktop lists {name, modules}', async () => {
    const dir = join(tmp(), 'mine')
    expect((await cli(['new', dir, '--template', 'desktop', '--no-install'], tmp())).code).toBe(0)
    writeFileSync(join(dir, 'clock.js'), "export default async (ctx) => ({ api: { clock: await ctx.import('acde:windows') } })\n")
    writeFileSync(join(dir, 'plain.js'), 'export default () => ({ api: { plain: { now: () => Date.now() } } })\n')
    const config = readFileSync(join(dir, 'acde.config.jsonc'), 'utf8')
    const write = (services: string) =>
      writeFileSync(join(dir, 'acde.config.jsonc'), config.replace('"services": {}', `"services": ${services}`))
    write('{ "clock": { "module": "clock.js", "modules": ["windows", "session"] }, "plain": "plain.js", ' +
      '"bare": { "module": "plain.js" } }')
    const checked = await cli(['check'], dir)
    expect(checked.stderr).toBe('')
    expect(checked.code).toBe(0)
    const out = join(tmp(), 'out')
    const result = await cli(['build', '--out', out], dir)
    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    const built = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
    expect(built.acde.desktops[0].services).toEqual([{ name: 'clock', modules: ['windows', 'session'] }, 'plain', 'bare'])
    expect(built.acde.services).toEqual([
      { name: 'clock', module: 'services/clock.js' },
      { name: 'plain', module: 'services/plain.js' },
      { name: 'bare', module: 'services/bare.js' },
    ])
    expect(Manifest.desktopServices(built.acde.desktops[0].services)).toEqual([
      { name: 'clock', modules: ['windows', 'session'] },
      { name: 'plain', modules: [] },
      { name: 'bare', modules: [] },
    ])
    const shell = SHELL_MODULES.join(', ')
    const refused: [string, string][] = [
      ['{ "clock": { "module": "clock.js", "modules": ["fs"] } }',
        `services in acde.config.jsonc: service "clock": modules lists shell modules (${shell})`],
      ['{ "clock": { "module": "clock.js", "modules": "windows" } }',
        `services in acde.config.jsonc: service "clock": modules lists shell modules (${shell})`],
      ['{ "clock": { "modules": ["windows"] } }',
        'services in acde.config.jsonc: service "clock": a service is its module or {module, modules}'],
      ['{ "clock": { "module": "clock.js", "shell": ["windows"] } }',
        'services in acde.config.jsonc: service "clock": "shell" is not a field of a service (module, modules)'],
      ['{ "clock": { "module": "gone.js", "modules": ["windows"] } }', 'no gone.js (services.clock in acde.config.jsonc)'],
    ]
    for (const [services, message] of refused) {
      write(services)
      const check = await cli(['check'], dir)
      expect(check.stderr, services).toContain(`error: ${message}\n`)
      expect(check.code, services).toBe(1)
      const build = await cli(['build', '--out', out], dir)
      expect(build.stderr, services).toContain(message)
      expect(build.code, services).toBe(1)
    }
  })

  test('a hand-written package (package.json acde.apps) installs as a link', async () => {
    const data = tmp()
    const dir = tmp()
    mkdirSync(join(dir, 'ui'))
    writeFileSync(join(dir, 'ui/app.js'), 'export default { mount() { return () => {} } }\n')
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'by-hand',
        acde: { apiLevel: API_LEVEL, apps: [{ id: 'by-hand', label: 'x', icon: 'apps', entry: '/ui/app.js' }],
          assets: { '/ui/': ['ui'] } },
      }),
    )
    expect((await cli(['install'], dir, { XDG_DATA_HOME: data })).code).toBe(0)
    expect(readlinkSync(join(data, 'acde/packages/by-hand'))).toBe(realpathSync(dir))
    rmSync(join(dir, 'ui/app.js'))
    const result = await cli(['check'], dir)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('is in no assets directory')
  })

  test('check: a hand-written package states the contract level of the SDK', async () => {
    const dir = tmp()
    mkdirSync(join(dir, 'ui'))
    writeFileSync(join(dir, 'ui/app.js'), 'export default { mount() { return () => {} } }\n')
    const write = (level: unknown) =>
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          name: 'leveled',
          acde: {
            ...(level !== undefined && { apiLevel: level }),
            apps: [{ id: 'leveled', label: 'x', icon: 'application-x-executable', entry: '/ui/app.js' }],
            assets: { '/ui/': ['ui'] },
          },
        }),
      )
    write(API_LEVEL)
    const right = await cli(['check'], dir)
    expect(right.code).toBe(0)
    expect(right.stderr).toBe('')
    write(undefined)
    const missing = await cli(['check'], dir)
    expect(missing.code).toBe(1)
    expect(missing.stderr).toContain(`error: no acde.apiLevel: a package built before contract levels`)
    expect(missing.stderr).toContain(`(level ${API_LEVEL})`)
    write(API_LEVEL + 1)
    const wrong = await cli(['check'], dir)
    expect(wrong.code).toBe(1)
    expect(wrong.stderr).toContain(`error: acde.apiLevel ${API_LEVEL + 1}: needs level ${API_LEVEL + 1}`)
    write('1')
    const typed = await cli(['check'], dir)
    expect(typed.code).toBe(1)
    expect(typed.stderr).toContain('error: acde.apiLevel must be a positive whole number')
  })

  test('new . in a fresh git checkout (only .git there)', async () => {
    const dir = tmp()
    mkdirSync(join(dir, '.git'))
    const created = await cli(['new', '.', '--id', 'pomodoro', '--no-install'], dir)
    expect(created.code, created.stderr).toBe(0)
    writeFileSync(join(dir, 'stray'), '')
    expect((await cli(['new', '.', '--id', 'again', '--no-install'], dir)).stderr)
      .toContain(`is not empty: pick another name, such as ${join('..', `${basename(dir)}-2`)}`)
    expect((await cli(['new', basename(dir), '--no-install'], dirname(dir))).stderr)
      .toContain(`${basename(dir)} is not empty: pick another name, such as ${basename(dir)}-2`)
  })

  test('new in a directory whose name gives no id: --id names it, and without --id the error says to give one', async () => {
    const dir = tmp()
    const given = await cli(['new', '记账 本', '--id', 'jizhang', '--label', '记账 本', '--no-install'], dir)
    expect(given.code, given.stderr).toBe(0)
    const config = readFileSync(join(dir, '记账 本', 'acde.config.jsonc'), 'utf8')
    expect(config).toContain('"id": "jizhang"')
    expect(config).toContain('"label": "记账 本"')
    const none = await cli(['new', '账本', '--no-install'], dir)
    expect(none.code).not.toBe(0)
    expect(none.stderr).toContain('"账本" gives no id (lowercase letters, digits and -): give one with --id')
    expect(existsSync(join(dir, '账本'))).toBe(false)
    expect((await cli(['new', '账本', '--id', 'Bad Id', '--no-install'], dir)).stderr).toContain('id "Bad Id": lowercase letters, digits and -')
  })

  test('new without --label shows the directory name; a name whose id would drop letters needs --id', async () => {
    const dir = tmp()
    const config = (name: string) => readFileSync(join(dir, name, 'acde.config.jsonc'), 'utf8')
    expect((await cli(['new', '记账 本', '--id', 'jizhang', '--no-install'], dir)).code).toBe(0)
    expect(config('记账 本')).toContain('"label": "记账 本"')
    expect((await cli(['new', 'My App', '--no-install'], dir)).code).toBe(0)
    expect(config('My App')).toContain('"id": "my-app"')
    expect(config('My App')).toContain('"label": "My App"')
    for (const [name, id, dropped] of [['记账 本2', '2', '记账本'], ['记账本 Ledger', 'ledger', '记账本'], ['Café', 'caf', 'é']] as const) {
      const refused = await cli(['new', name, '--no-install'], dir)
      expect(refused.code, name).not.toBe(0)
      expect(refused.stderr).toContain(`"${name}" gives the id "${id}" only by dropping "${dropped}" (an id has lowercase `
        + `letters, digits and -): give one with --id, such as --id ${id}`)
      expect(existsSync(join(dir, name))).toBe(false)
    }
    expect((await cli(['new', '记账本 Ledger', '--id', 'ledger', '--no-install'], dir)).code).toBe(0)
    expect(config('记账本 Ledger')).toContain('"label": "记账本 Ledger"')
  })

  test('outside a project, sdk with an unknown word: say what to do next', async () => {
    const dir = tmp()
    const checked = await cli(['check'], dir)
    expect(checked.code).toBe(1)
    expect(checked.stderr).toContain(`no acde.config.jsonc or package.json in ${realpathSync(dir)}: not an acde `
      + 'project; run this in a project directory (or pass it), or create one with acde new <name>')
    const frob = await cli(['sdk', 'frob'], dir)
    expect(frob.code).toBe(1)
    expect(frob.stderr).toContain('sdk: frob is not a subcommand or a directory: the only subcommand is update '
      + '(acde sdk update [dir]); acde sdk [dir] shows the SDK of a project')
    expect((await cli(['sdk'], dir)).stderr).toContain(': run it in a project directory, or pass one (acde new <name> ')
  })

  test('new --template html --backend: the page answers from server.ts', async () => {
    const dir = join(tmp(), 'with-api')
    const made = await cli(['new', dir, '--template', 'html', '--backend', '--label', 'API', '--no-install'], tmp())
    expect(made.code).toBe(0)
    expect(made.stdout).toMatch(/^acde: HTML in (?:.+[\\/])?with-api \(\d+(?: ms|\.\d s)\)\. next: cd /m)
    expect(made.stdout).toContain(`acde: then:\n  ${Creator.LATER.join('\n  ')}\n`)
    for (const step of Creator.LATER) expect(step.length).toBeLessThanOrEqual(70)
    expect(made.stdout).toContain('\n  acde install: build it and add it to this machine\'s desktop\n')
    const out = join(tmp(), 'out')
    expect((await cli(['build', '--out', out], dir)).code).toBe(0)
    expect(JSON.parse(readFileSync(join(out, 'package.json'), 'utf8')).acde.apps[0].backend).toEqual({
      entry: '/app/with-api/backend/server.js',
      port: 3000,
    })
    expect(JSON.parse(await answer(out, '/api/hello')).hello).toBe('API')
  })

  test('new: the next steps quote a directory with spaces as typed in a shell', () => {
    const dir = join(tmp(), 'my app')
    mkdirSync(dir)
    const rel = relative(process.cwd(), dir)
    const pm = new PackageManager('pnpm')
    const starter = Creator.starter('react')
    const steps = Creator.next({ pkg: { dir } as AppPackage, dir, starter, installed: false, pm })
    expect(steps).toEqual([`cd "${rel}"`, 'pnpm install', 'pnpm acde:dev'])
  })

  test('a framework project gets acde.config.jsonc, the SDK and .acde/ ignored', () => {
    const dir = tmp()
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'made-by-vite', devDependencies: { vite: '^7.0.0' } }),
    )
    writeFileSync(join(dir, '.gitignore'), 'node_modules')
    writeFileSync(join(dir, 'index.html'), '<html><head><title>made-by-vite</title></head></html>')
    Creator.adopt(dir, 'made-by-vite', 'Vite & App', 'React')
    const page = '<html><head><title>Vite &amp; App</title></head></html>'
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toBe(page)
    Creator.adopt(dir, 'made-by-vite', 'Vite App', 'React')
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    expect(pkg.devDependencies).toEqual({ vite: '^7.0.0', '@acde/api': Sdk.spec() })
    expect(pkg.scripts).toEqual({ 'acde:dev': 'acde dev', 'acde:build': 'acde build', 'acde:check': 'acde check' })
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('node_modules\n.acde/\n')
    expect(readFileSync(join(dir, 'acde.config.jsonc'), 'utf8')).toContain('"label": "Vite App"')
    Creator.adopt(dir, 'made-by-vite', 'Vite App', 'React')
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('node_modules\n.acde/\n')
  })

  test('new: no directory and no terminal, or a template that does not exist', async () => {
    expect((await cli(['new'], tmp())).stderr).toContain('new: a directory')
    expect((await cli(['new', 'x', '--template', 'angular'], tmp())).stderr).toContain(
      'template "angular": one of html, react',
    )
  })

  test('check: a missing entry, a wrong type', async () => {
    const dir = join(tmp(), 'bad')
    expect((await cli(['new', dir, '--no-install'], tmp())).code).toBe(0)
    rmSync(join(dir, 'index.html'))
    expect((await cli(['check'], dir)).stderr).toContain('no index.html (entry in acde.config.jsonc)')
    writeFileSync(join(dir, 'acde.config.jsonc'), '{ "type": "widget" }')
    expect((await cli(['check'], dir)).stderr).toContain('"type" is "app" (a window app) or "desktop"')
  })
})

describe('a project made by acde from its checkout', () => {
  const API = realpathSync(join(import.meta.dir, '../../../vendor/libacde-next/acde-api'))
  const ROOT = realpathSync(join(import.meta.dir, '../..'))

  function tools(names: readonly string[]): string {
    const bin = tmp()
    const entry = join(ROOT, 'bin/acde-cli.js')
    if (WINDOWS) {
      writeFileSync(join(bin, 'acde.cmd'), `@echo off\r\n"${process.execPath}" "${entry}" %*\r\n`)
      return bin
    }
    for (const name of names) {
      const found = name === 'bun' ? process.execPath : which(name)
      if (!found) throw new Error(`${name} is not on PATH`)
      writeFileSync(join(bin, name), `#!/bin/sh\nexec ${JSON.stringify(realpathSync(found))} "$@"\n`, { mode: 0o755 })
    }
    writeFileSync(
      join(bin, 'acde'),
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(entry)} "$@"\n`,
      { mode: 0o755 },
    )
    return bin
  }

  function basePath(program: string): string[] {
    if (!WINDOWS) return ['/usr/bin', '/bin']
    if (program === process.execPath) return [join(process.env['SystemRoot'] ?? 'C:/Windows', 'System32')]
    return (process.env['PATH'] ?? '').split(delimiter).filter(Boolean)
  }

  function run(argv: string[], cwd: string, path: string, extra: Record<string, string> = {}) {
    const program = argv[0]!
    const PATH = [path, ...basePath(program)].join(delimiter)
    return collect([which(program) ?? program, ...argv.slice(1)], {
      cwd, env: env({ PATH, npm_config_user_agent: '', ...extra }),
    })
  }

  test('the SDK is acde-api of the libacde-next submodule, copied into the project; --sdk names another', () => {
    expect(Creator.INSTALLED).toBe(false)
    const { version } = JSON.parse(readFileSync(join(API, 'package.json'), 'utf8')) as { version: string }
    expect(Sdk.paired()).toBe(version)
    try {
      expect(Sdk.spec()).toBe('file:./.acde-sdk')
      expect(Sdk.dir()).toBe(realpathSync(API))
      const other = tmp()
      Sdk.use(other)
      expect(Sdk.dir()).toBe(realpathSync(other))
    } finally {
      Sdk.use(null)
    }
  })

  test('new projects get no .npmrc: the SDK is a path, not a URL npm 12 refuses', async () => {
    const npm = (version: string) => fakePm('npm', `console.log(${JSON.stringify(version)})`)
    const twelve = join(tmp(), 'with-npm-12')
    expect((await cli(['new', twelve, '--pm', 'npm', '--no-install'], tmp(), { PATH: npm('12.2.2') })).code).toBe(0)
    expect(existsSync(join(twelve, '.npmrc'))).toBe(false)
    expect(JSON.parse(readFileSync(join(twelve, 'package.json'), 'utf8')).packageManager).toBe('npm@12.2.2')
  })

  test('npm, pnpm and yarn projects get vite for the html and desktop templates, bun ones do not', () => {
    for (const [pm, vite] of [
      ['bun', undefined],
      ['npm', Creator.VITE],
      ['pnpm', Creator.VITE],
      ['yarn', Creator.VITE],
    ] as const) {
      for (const kind of ['app', 'desktop'] as const) {
        const dir = join(tmp(), `${kind}-${pm}`)
        Creator.lay(dir, kind, pm, `${kind}-${pm}`, `${kind}-${pm}`)
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
        expect(pkg.devDependencies['vite']).toBe(vite)
        expect(pkg.devDependencies['acde']).toBeUndefined()
        expect(pkg.scripts).toEqual({ dev: 'acde dev', build: 'acde build', check: 'acde check' })
      }
    }
  })

  test('which package manager: the user agent, else the runtime acde runs on', () => {
    const saved = {
      path: process.env['PATH'],
    }
    const bin = tmp()
    writeFileSync(join(bin, WINDOWS ? 'pnpm.cmd' : 'pnpm'), '')
    try {
      expect(PackageManager.invoking({ npm_config_user_agent: 'pnpm/10.23.0 npm/? node/v24.0.0 darwin arm64' }, 'node').name).toBe('pnpm')
      const other = { npm_config_user_agent: 'other/1.0.0 darwin arm64' }
      expect(PackageManager.invoking(other).name).toBe('bun')
      expect(PackageManager.invoking(other, 'node').name).toBe('npm')
      expect(() => PackageManager.named('other')).toThrow('one of bun, npm, pnpm, yarn')
      process.env['PATH'] = bin
      expect(() => PackageManager.named('yarn').exec('create-vite@latest', ['x'])).toThrow('yarn is not on PATH')
      const classic = tmp()
      const fake = (name: string, said: string) => WINDOWS
        ? writeFileSync(join(classic, `${name}.cmd`), `@echo ${said}\r\n`)
        : writeFileSync(join(classic, name), `#!/bin/sh\necho ${said}\n`, { mode: 0o755 })
      fake('yarn', '1.22.22')
      process.env['PATH'] = classic
      expect(() => PackageManager.named('yarn').exec('create-vite@latest', ['x'])).toThrow('yarn 1 has no yarn dlx')
      fake('npx', '11.0.0')
      expect(PackageManager.named('yarn').exec('create-vite@latest', ['x'])).toEqual([
        expect.stringMatching(/(?:^|[/\\])npx(?:\.cmd)?$/i), '--yes', 'create-vite@latest', 'x',
      ])
      process.env['PATH'] = bin
      expect(PackageManager.named('pnpm').exec('create-vite@latest', ['x'])).toEqual([
        expect.stringMatching(/(?:^|[/\\])pnpm(?:\.(?:exe|cmd|bat))?$/i),
        'dlx',
        'create-vite@latest',
        'x',
      ])
      expect(PackageManager.named('bun').exec('sv@latest', ['create'])).toEqual([
        process.execPath,
        'x',
        '--bun',
        'sv@latest',
        'create',
      ])
    } finally {
      for (const [key, value] of [
        ['PATH', saved.path],
      ] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })

  const LOCKS = { bun: 'bun.lock', npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' } as const

  for (const pm of ['bun', 'npm', 'pnpm', 'yarn'] as const) {
    const skip = pm !== 'bun' && (!which(pm) || !which('node'))
    test.skipIf(skip)(`${pm}: acde new copies this acdev's SDK into the project and installs it; run build`, async () => {
      {
        const dir = join(tmp(), `by-${pm}`)
        const path = tools(pm === 'bun' ? ['bun'] : [pm, 'node', 'bun'])
        const argv = [process.execPath, join(ROOT, 'src/cli.ts'), 'new', dir, '--pm', pm, '--yes']
        const PATH = [path, ...basePath(pm === 'bun' ? process.execPath : pm)].join(delimiter)
        const made = await run(argv, tmp(), path, { PATH })
        expect(made.code, made.out).toBe(0)
        const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
        expect(pkg.packageManager).toStartWith(`${pm}@`)
        expect(pkg.devDependencies['@acde/api']).toBe(Sdk.spec())
        expect(readFileSync(join(dir, LOCKS[pm]), 'utf8')).toContain('.acde-sdk')
        expect(existsSync(join(dir, 'node_modules/@acde/api/package.json'))).toBe(true)
        expect(existsSync(join(dir, '.acde-sdk', 'src', 'index.d.ts'))).toBe(true)
        expect(readFileSync(join(dir, '.gitignore'), 'utf8')).not.toContain('.acde-sdk')
        const build = pm === 'bun' ? [process.execPath, 'run', 'build'] : [pm, 'run', 'build']
        const built = await run(build, dir, path)
        expect(built.out).toContain(`built app by-${pm}`)
        expect(built.code).toBe(0)
      }
    }, 180_000)
  }
})

describe('public/ and icons', () => {
  const PNG_BYTES = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
      '0000000d4944415478da63f8cfc0f01f0005000201a1d1d1ff0000000049454e44ae426082',
    'hex',
  )

  function project(files: Record<string, string | Buffer>): string {
    const dir = tmp()
    for (const [name, data] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true })
      writeFileSync(join(dir, name), data)
    }
    return dir
  }

  test('CSS url(/...) that is nowhere: the error names the file and public/', async () => {
    const dir = project({
      'package.json': '{"name": "lost-font"}',
      'index.html': '<!doctype html><link rel="stylesheet" href="./style.css"><p>x</p>',
      'style.css': "@font-face { font-family: X; src: url('/fonts/gone.woff2'); }",
    })
    const result = await cli(['build', '--out', join(dir, '.acde')], dir)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(`/fonts/gone.woff2 in style.css: there is no ${join('public/fonts/gone.woff2')}`)
  })

  test('an invalid selector drops only its rule, with a warning, as a browser does', async () => {
    const dir = project({
      'package.json': '{"name": "boot"}',
      'index.html': '<!doctype html><link rel="stylesheet" href="./style.css"><p>x</p>',
      'style.css': '.a { color: red; }\n.b::before input { color: blue; }\n.c { color: green; }\n',
    })
    const result = await cli(['build', '--out', join(dir, '.acde')], dir)
    expect(result.code).toBe(0)
    expect(result.stderr).toContain('warning: style.css:2:')
    expect(result.stderr).toContain('the rule is dropped, as a browser drops it')
    const web = join(dir, '.acde', 'web')
    const css = readdirSync(web).filter((file) => file.endsWith('.css')).map((file) => readFileSync(join(web, file), 'utf8')).join('\n')
    expect(css).toMatch(/color:\s*red/)
    expect(css).toMatch(/color:\s*green/)
    expect(css).not.toContain('input')
  })

  test('an HTML reference to /x that is nowhere names public/ too', async () => {
    const dir = project({
      'package.json': '{"name": "lost-icon"}',
      'index.html': '<!doctype html><link rel="icon" href="/gone.svg"><p>x</p>',
    })
    const result = await cli(['build', '--out', join(dir, '.acde')], dir)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain(`/gone.svg in index.html: there is no ${join('public/gone.svg')}`)
  })

  test('a desktop page and its apps: CSS url(/...) into public/ is bundled (no / mount there)', async () => {
    const dir = project({
      'acde.config.jsonc': JSON.stringify({
        type: 'desktop',
        id: 'deck',
        apps: [{ id: 'cards', label: 'Cards', entry: 'cards.html', icon: 'art/cards.png', backend: false }],
      }),
      'index.html': '<!doctype html><link rel="stylesheet" href="./desk.css"><p>desk</p>',
      'desk.css': 'body { background: url(/wall.svg); }',
      'cards.html': '<!doctype html><link rel="stylesheet" href="./desk.css"><p>cards</p>',
      'public/wall.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'art/cards.png': PNG_BYTES,
    })
    const out = join(dir, '.acde')
    const result = await cli(['build', '--out', out], dir)
    expect(result.stderr).toBe('')
    expect(result.code).toBe(0)
    const css = (web: string) =>
      readdirSync(join(out, web))
        .filter((f) => f.endsWith('.css'))
        .map((f) => readFileSync(join(out, web, f), 'utf8'))
        .join('')
    for (const [web, prefix] of [
      ['desktop', '/desktop/deck/'],
      ['apps/cards/web', '/app/cards/'],
    ] as const) {
      expect(css(web)).not.toContain('url(/wall.svg)')
      expect(css(web)).toMatch(new RegExp(`url\\((?:data:image/svg|${prefix}wall-)`))
    }
    const built = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
    expect(built.acde.apps[0].icon).toBe('/app/cards/icon.png')
    expect(readFileSync(join(out, 'apps/cards/web/icon.png')).equals(PNG_BYTES)).toBe(true)
  })

  test('an icon name stays a name; a missing or non-image icon file fails check and build', async () => {
    const named = project({
      'acde.config.jsonc': JSON.stringify({ type: 'app', id: 'named', icon: 'timer' }),
      'index.html': '<!doctype html><p>x</p>',
    })
    expect((await cli(['build', '--out', join(named, '.acde')], named)).code).toBe(0)
    expect(JSON.parse(readFileSync(join(named, '.acde/package.json'), 'utf8')).acde.apps[0].icon).toBe('timer')
    const cases: [string, Record<string, string | Buffer>, string][] = [
      ['icons/none.svg', {}, 'no such file'],
      ['icon.txt', { 'icon.txt': 'hi' }, 'an icon image is .svg or .png'],
      ['fake.png', { 'fake.png': '<svg xmlns="http://www.w3.org/2000/svg"/>' }, 'not a PNG image'],
      ['fake.svg', { 'fake.svg': PNG_BYTES }, 'not an SVG image'],
    ]
    for (const [icon, files, problem] of cases) {
      const dir = project({
        'acde.config.jsonc': JSON.stringify({ type: 'app', id: 'iconic', icon }),
        'index.html': '<!doctype html><p>x</p>',
        ...files,
      })
      const message = `icon ${JSON.stringify(icon)} in acde.config.jsonc: ${problem}`
      expect((await cli(['check'], dir)).stderr).toContain(message)
      const built = await cli(['build', '--out', join(dir, '.acde')], dir)
      expect(built.code).toBe(1)
      expect(built.stderr).toContain(message)
    }
  })
})
