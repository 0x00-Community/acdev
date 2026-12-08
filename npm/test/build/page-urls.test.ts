import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apartFromMemoryNotes, cleanup, collect, env, tmp, WINDOWS } from '../helpers.ts'

const CLI = join(import.meta.dir, '../../src/cli.ts')
const MODULES = join(import.meta.dir, '../../node_modules')
const BUNDLERS = ['bun', 'vite'] as const

afterAll(cleanup)

function project(files: Record<string, string>): string {
  const dir = tmp()
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  symlinkSync(MODULES, join(dir, 'node_modules'), WINDOWS ? 'junction' : 'dir')
  return dir
}

function build(dir: string, bundler: string) {
  const out = join(tmp(), 'out')
  return collect([process.execPath, CLI, 'build', '--out', out], { cwd: dir, env: env({ ACDEV_BUNDLER: bundler }) })
    .then((ran) => ({ ...ran, web: join(out, 'web') }))
}

const VITE_LEAVES = ['can\'t be bundled without type="module" attribute', 'will remain unchanged to be resolved at runtime']
const WEBPACK = 'var chi = {};\n' +
  '(function (module) { module.exports = { squared: 1 } })(typeof module === "object" ? module : {});\n'

describe('a <script> without type="module" is not bundled', () => {
  for (const bundler of BUNDLERS) {
    test(`${bundler}: the tags stay, the files are copied as they are, the module script is bundled`, async () => {
      const dir = project({
        'acde.config.jsonc': '{ "type": "app", "id": "chef", "entry": "site/index.html", "backend": false }',
        'site/index.html': '<!doctype html><body>' +
          '<script src="assets/main.js?v=3"></script>' +
          '<script type="text/javascript" defer src="./lib/old%20code.js"></script>' +
          '<script nomodule src="/legacy.js"></script>' +
          '<script src="https://example.com/x.js"></script>' +
          '<script type="module" src="./app.ts"></script></body>',
        'site/assets/main.js': WEBPACK,
        'site/lib/old code.js': 'var old = this\n',
        'site/app.ts': 'export const ready: boolean = true\nconsole.log(ready)\n',
        'public/legacy.js': 'var legacy = 1\n',
      })
      const result = await build(dir, bundler)
      expect(result.stderr.split('\n').filter((line) => line && !VITE_LEAVES.some((note) => line.includes(note)))).toEqual([])
      expect(result.code).toBe(0)
      const html = readFileSync(join(result.web, 'index.html'), 'utf8')
      expect(html).toContain('<script src="assets/main.js?v=3"></script>')
      expect(html).toContain('<script type="text/javascript" defer src="./lib/old%20code.js"></script>')
      expect(html).toMatch(/<script nomodule src="(?:\/app\/chef)?\/legacy\.js"><\/script>/)
      expect(html).toContain('<script src="https://example.com/x.js"></script>')
      expect(html).not.toContain('app.ts')
      expect(readFileSync(join(result.web, 'assets/main.js'), 'utf8')).toBe(WEBPACK)
      expect(readFileSync(join(result.web, 'lib/old code.js'), 'utf8')).toBe('var old = this\n')
      expect(readFileSync(join(result.web, 'legacy.js'), 'utf8')).toBe('var legacy = 1\n')
      const bundled = readdirSync(result.web, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.js') && !['assets/main.js', 'lib/old code.js', 'legacy.js'].includes(file))
        .map((file) => readFileSync(join(result.web, file), 'utf8'))
      expect(bundled.join('\n')).toContain('console.log')
      expect(bundled.join('\n')).not.toContain('module.exports')
    })

    test(`${bundler}: a missing file, or one outside the page's folder, fails the build`, async () => {
      const missing = await build(project({
        'package.json': '{"name": "gone"}',
        'index.html': '<!doctype html><script src="./gone.js"></script>',
      }), bundler)
      expect(missing.code).toBe(1)
      expect(missing.stderr).toContain('./gone.js in index.html: there is no gone.js')
      const outside = await build(project({
        'acde.config.jsonc': '{ "type": "app", "id": "up", "entry": "site/index.html" }',
        'site/index.html': '<!doctype html><script src="../shared.js"></script>',
        'shared.js': 'var shared = 1\n',
      }), bundler)
      expect(outside.code).toBe(1)
      expect(outside.stderr).toContain('../shared.js in site/index.html: a <script> without type="module" is copied ' +
        'as it is next to the page, so its file is in site/')
      expect(existsSync(join(outside.web, 'shared.js'))).toBe(false)
    })
  }
})

describe('a URL starting with / that is no file is left to the backend', () => {
  for (const bundler of BUNDLERS) {
    test(`${bundler}: with a backend the build keeps it; without one it fails`, async () => {
      const files = {
        'index.html': '<!doctype html><link rel="stylesheet" href="./style.css">' +
          '<link rel="icon" href="/b/icon.svg"><script src="/b/sync.js"></script><p>x</p>',
        'style.css': 'body { background: url(/b/bg.png); }',
      }
      const served = await build(project({
        'acde.config.jsonc': '{ "type": "app", "id": "vorld", "backend": { "entry": "api.ts" } }',
        'api.ts': 'export default { fetch: () => new Response("b") }\n',
        ...files,
      }), bundler)
      expect(apartFromMemoryNotes(served.stderr).split('\n').filter((line) => line && !VITE_LEAVES.some((note) => line.includes(note)))).toEqual([])
      expect(served.code).toBe(0)
      const html = readFileSync(join(served.web, 'index.html'), 'utf8')
      expect(html).toContain('<script src="/b/sync.js"></script>')
      expect(html).toMatch(/<link rel="icon" href="\/b\/icon\.svg">/)
      const css = readdirSync(served.web, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.css'))
        .map((file) => readFileSync(join(served.web, file), 'utf8')).join('\n')
      expect(css).toContain('url(/b/bg.png)')
      const alone = await build(project({
        'acde.config.jsonc': '{ "type": "app", "id": "vorld", "backend": false }',
        ...files,
      }), bundler)
      expect(alone.code).toBe(1)
      expect(alone.stderr).toContain('in index.html: there is no public/b/')
    })
  }
})

describe('a page only an <iframe> names is built as a page of its own', () => {
  const script = (web: string, page: string): string => {
    const src = /<script[^>]*\ssrc="\/app\/frames\/([^"]+)"/.exec(readFileSync(join(web, page), 'utf8'))![1]!
    return readFileSync(join(web, src), 'utf8')
  }

  for (const bundler of BUNDLERS) {
    test(`${bundler}: frames and the frames in them land beside the page, with their scripts`, async () => {
      const result = await build(project({
        'acde.config.jsonc': '{ "type": "app", "id": "frames", "entry": "site/index.html", "backend": false }',
        'site/index.html': '<!doctype html><iframe src="child.html?x=1"></iframe>' +
          '<iframe src="https://example.com/"></iframe><iframe srcdoc="<p>x</p>"></iframe>',
        'site/child.html': '<!doctype html><iframe src=\'deep/grand.html\'></iframe><iframe src="child.html"></iframe>' +
          '<script type="module" src="./child.ts"></script>',
        'site/child.ts': "console.log('in-child')\n",
        'site/deep/grand.html': '<!doctype html><script type="module" src="./grand.ts"></script>',
        'site/deep/grand.ts': "console.log('in-grand')\n",
      }), bundler)
      // the frames it packaged load; only the one on another origin is warned about
      expect(result.stderr).toBe('warning: web/index.html: <iframe src="https://example.com/"> will show "Failed to fetch": ' +
        "an iframe loads only the app's own files or srcdoc (no backend, no network)\n")
      expect(result.code).toBe(0)
      expect(script(result.web, 'child.html')).toContain('in-child')
      expect(script(result.web, 'deep/grand.html')).toContain('in-grand')
    })

    test(`${bundler}: a frame page outside the page's folder fails the build`, async () => {
      const outside = await build(project({
        'acde.config.jsonc': '{ "type": "app", "id": "frames", "entry": "site/index.html", "backend": false }',
        'site/index.html': '<!doctype html><iframe src="../up.html"></iframe>',
        'up.html': '<!doctype html><p>up</p>',
      }), bundler)
      expect(outside.code).toBe(1)
      expect(outside.stderr).toContain("../up.html in site/index.html: the page of an <iframe> is built beside the app's page, " +
        'so its file is in site/')
    })
  }
})
