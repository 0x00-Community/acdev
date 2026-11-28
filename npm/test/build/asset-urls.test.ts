import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AssetUrls } from '../../src/build/bundler.ts'
import { cleanup, collect, env, tmp, WINDOWS } from '../helpers.ts'

afterAll(cleanup)

describe('new URL(path, import.meta.url) in Bun builds', () => {
  test('a relative file that exists becomes a file import; code, missing files and other URLs stay', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'pic.png'), 'png')
    writeFileSync(join(dir, 'worker.js'), '')
    const file = join(dir, 'main.ts')
    const source = [
      "const a = new URL('./pic.png', import.meta.url)",
      'const b = new URL("./missing.png", import.meta.url)',
      "const c = new URL('./worker.js', import.meta.url)",
      "const d = new URL('https://example.com/x.png', import.meta.url)",
    ].join('\n')
    const out = AssetUrls.rewrite(source, file, () => '')!
    expect(out.split('\n')).toHaveLength(4)
    expect(out).toStartWith(`import __acdeAssetUrl0 from "./pic.png" with { type: 'file' }; const a = new URL(__acdeAssetUrl0, import.meta.url)`)
    expect(out).toContain('new URL("./missing.png", import.meta.url)')
    expect(out).toContain("new URL('./worker.js', import.meta.url)")
    expect(AssetUrls.rewrite('const x = 1', file, () => '')).toBeNull()
    expect(AssetUrls.loader('a.tsx')).toBe('tsx')
    expect(AssetUrls.loader('a.mjs')).toBe('js')
  })

  test('acdev build copies the file and points the URL at it', async () => {
    const dir = tmp()
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'src/pic.png'), 'png')
    writeFileSync(join(dir, 'src/main.js'), "document.title = new URL('./pic.png', import.meta.url).pathname\n")
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title><script type="module" src="./src/main.js"></script>\n')
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'urls', type: 'module' }))
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'urls', label: 'urls', icon: 'application-x-executable' }))
    const out = join(tmp(), 'out')
    const built = await collect([process.execPath, join(import.meta.dir, '../../src/cli.ts'), 'build', '--out', out], { cwd: dir, env: env({}) })
    expect(built.code, built.stderr).toBe(0)
    const files = readdirSync(join(out, 'web'))
    const png = files.find((f) => f.endsWith('.png'))!
    expect(png).toBeDefined()
    const js = files.filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(out, 'web', f), 'utf8')).join('')
    expect(js).toContain(`/app/urls/${png}`)
  }, 60_000)
})

describe('new Worker(new URL(path, import.meta.url)) builds the worker script', () => {
  test('the URL of a worker that exists is replaced by its built script, classic or module', () => {
    const dir = tmp()
    writeFileSync(join(dir, 'w.ts'), '')
    const file = join(dir, 'main.ts')
    const source = [
      "new Worker(new URL('./w.ts', import.meta.url), { type: 'module', name: 'm' })",
      'new Worker(new URL("./w.ts", import.meta.url))',
      "new SharedWorker(new URL('./missing.js', import.meta.url))",
    ].join('\n')
    const asked: [string, boolean][] = []
    const out = AssetUrls.rewrite(source, file, (entry, module) => {
      asked.push([entry, module])
      return `/app/x/w-${module ? 'm' : 'c'}.js`
    })
    expect(asked).toEqual([[join(dir, 'w.ts'), true], [join(dir, 'w.ts'), false]])
    expect(out!.split('\n')).toEqual([
      "new Worker(new URL(\"/app/x/w-m.js\", import.meta.url), { type: 'module', name: 'm' })",
      'new Worker(new URL("/app/x/w-c.js", import.meta.url))',
      "new SharedWorker(new URL('./missing.js', import.meta.url))",
    ])
  })

  for (const bundler of ['bun', 'vite']) {
    test(`${bundler}: acdev build bundles each worker with its imports and points the URL at it`, async () => {
      const dir = tmp()
      mkdirSync(join(dir, 'src'))
      writeFileSync(join(dir, 'src/main.js'), [
        "new Worker(new URL('./module.js', import.meta.url), { type: 'module' })",
        "new Worker(new URL('./classic.js', import.meta.url))",
      ].join('\n'))
      writeFileSync(join(dir, 'src/module.js'), "import { said } from './said.js'\nonmessage = () => postMessage(said)")
      writeFileSync(join(dir, 'src/classic.js'), "onmessage = () => postMessage('classic-worker')\n")
      writeFileSync(join(dir, 'src/said.js'), "export const said = 'module-worker'\n")
      writeFileSync(join(dir, 'index.html'), '<!doctype html><script type="module" src="./src/main.js"></script>')
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'workers', type: 'module' }))
      writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'workers', label: 'workers' }))
      symlinkSync(join(import.meta.dir, '../../node_modules'), join(dir, 'node_modules'), WINDOWS ? 'junction' : 'dir')
      const out = join(tmp(), 'out')
      const cli = join(import.meta.dir, '../../src/cli.ts')
      const built = await collect([process.execPath, cli, 'build', '--out', out], {
        cwd: dir, env: env({ ACDEV_BUNDLER: bundler }),
      })
      expect(built.code, built.stderr).toBe(0)
      const web = join(out, 'web')
      const scripts = readdirSync(web, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js'))
        .map((f) => [f.split('\\').join('/'), readFileSync(join(web, f), 'utf8')] as const)
      const worker = (said: string) => scripts.find(([, text]) => text.includes(said) && text.includes('postMessage'))
      const main = scripts.find(([, text]) => text.includes('new Worker'))![1]
      for (const said of ['module-worker', 'classic-worker']) {
        const [name, text] = worker(said)!
        expect(text).not.toMatch(/^\s*(import|export)\b/m)
        expect(main).toContain(`/app/workers/${name}`)
      }
    }, 60_000)
  }
})
