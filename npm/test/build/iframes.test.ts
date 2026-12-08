import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Iframes } from '../../src/build/iframes.ts'
import { AppPackage } from '../../src/package.ts'
import { cleanup, collect, env, tmp } from '../helpers.ts'

const CLI = join(import.meta.dir, '../../src/cli.ts')

function cli(args: string[], cwd: string) {
  return collect([process.execPath, CLI, ...args], { cwd, env: env({}) })
}

const PAGE = 'http://acde.local/app/demo/index.html'
const FILES = new Set(['/app/demo/index.html', '/app/demo/frame.html', '/app/demo/docs/index.html', '/app/demo/a b.html'])
const warn = (html: string, url = PAGE, base = '/app/demo/') =>
  Iframes.warnings([{ file: 'index.html', url, html, base }], (path) => FILES.has(path))
const said = (src: string) =>
  `index.html: <iframe src="${src}"> will show "Failed to fetch": an iframe loads only the app's own files or srcdoc (no backend, no network)`

afterAll(cleanup)

describe('iframe sources', () => {
  test('markup in any quoting, entities decoded; srcdoc wins over src; comments are not markup', () => {
    expect(Iframes.sources([
      '<iframe src="a.html"></iframe>',
      "<IFRAME title='x' SRC='b.html?x=1&amp;y=2'>",
      '<iframe src=c.html />',
      '<iframe srcdoc="<p>hi</p>" src="https://ignored.example"></iframe>',
      '<iframe></iframe>',
      '<!-- <iframe src="https://commented.example"></iframe> -->',
      '<iframe data-x=">" src="d.html"></iframe>',
    ].join('\n'))).toEqual(['a.html', 'b.html?x=1&y=2', 'c.html', 'd.html'])
  })

  test('literal frame.src assignments in scripts; other .src and built strings are not iframes', () => {
    expect(Iframes.sources([
      '<script>',
      "iframe.src = 'https://one.example/'",
      'const frame = document.createElement("iframe"); frame.src = "/api/two"',
      'previewFrame.src=`three.html`',
      "img.src = 'https://image.example/x.png'",
      'iframe.src = `https://${host}/four`',
      'iframe.src = url',
      '</script>',
    ].join('\n'))).toEqual(['https://one.example/', '/api/two', 'three.html'])
  })
})

describe('iframe warnings', () => {
  test('another origin warns, http and https alike', () => {
    expect(warn('<iframe src="https://example.com/embed"></iframe>')).toEqual([said('https://example.com/embed')])
    expect(warn('<iframe src="//example.com/x"></iframe>')).toEqual([said('//example.com/x')])
    expect(warn('<iframe src="https://acde.local/app/demo/frame.html"></iframe>'))
      .toEqual([said('https://acde.local/app/demo/frame.html')])
  })

  test('a path on the app origin that no packaged file answers warns: backend routes and missing files', () => {
    expect(warn('<iframe src="/api/report"></iframe>')).toEqual([said('/api/report')])
    expect(warn('<iframe src="missing.html"></iframe>')).toEqual([said('missing.html')])
    expect(warn('<iframe src="../other/index.html"></iframe>')).toEqual([said('../other/index.html')])
  })

  test('a packaged file, resolved against the page, does not warn', () => {
    expect(warn('<iframe src="frame.html"></iframe>')).toEqual([])
    expect(warn('<iframe src="./frame.html?tab=1#top"></iframe>')).toEqual([])
    expect(warn('<iframe src="/app/demo/frame.html"></iframe>')).toEqual([])
    expect(warn('<iframe src="http://acde.local/app/demo/frame.html"></iframe>')).toEqual([])
    expect(warn('<iframe src="../frame.html"></iframe>', 'http://acde.local/app/demo/docs/page.html')).toEqual([])
    expect(warn('<iframe src="docs/"></iframe>')).toEqual([])
    expect(warn('<iframe src="a%20b.html"></iframe>')).toEqual([])
    expect(warn('<iframe src="#top"></iframe>')).toEqual([])
  })

  test("an app's files are mounted at / too; a desktop's are not", () => {
    expect(warn('<iframe src="/frame.html"></iframe>')).toEqual([])
    expect(warn('<iframe src="/docs/"></iframe>', 'http://acde.local/app/demo/docs/page.html')).toEqual([])
    expect(warn('<iframe src="/frame.html"></iframe>', 'http://acde.local/desktop/home/index.html', '/desktop/home/'))
      .toEqual([said('/frame.html')])
    expect(warn('<iframe src="/app/demo/frame.html"></iframe>', 'http://acde.local/desktop/home/index.html', '/desktop/home/'))
      .toEqual([])
  })

  test('srcdoc, about:blank, data:, blob:, javascript:, an empty or missing src do not warn', () => {
    expect(warn([
      '<iframe srcdoc="<p>x</p>"></iframe>',
      '<iframe src="about:blank"></iframe>',
      '<iframe src="data:text/html,<p>x</p>"></iframe>',
      '<iframe src="blob:http://acde.local/1234"></iframe>',
      '<iframe src="javascript:void 0"></iframe>',
      '<iframe src=""></iframe>',
      '<iframe></iframe>',
      "<script>frame.src = 'about:blank'</script>",
    ].join('\n'))).toEqual([])
  })

  test('one warning per file and src, however often the page names it', () => {
    expect(warn('<iframe src="/api"></iframe><iframe src="/api"></iframe><script>iframe.src = "/api"</script>'))
      .toEqual([said('/api')])
  })
})

describe('acdev check and build', () => {
  const project = () => {
    const dir = tmp()
    writeFileSync(join(dir, 'package.json'), '{"name": "frames"}')
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'frames', label: 'Frames' }))
    writeFileSync(join(dir, 'index.html'), [
      '<!doctype html><title>frames</title>',
      '<iframe src="https://example.com/embed"></iframe>',
      '<iframe src="embed.html"></iframe>',
      '<iframe srcdoc="<p>ok</p>"></iframe>',
      '<iframe src="about:blank"></iframe>',
    ].join('\n'))
    mkdirSync(join(dir, 'public/help'), { recursive: true })
    writeFileSync(join(dir, 'public/embed.html'), '<!doctype html><p>embedded</p>')
    writeFileSync(join(dir, 'public/help/index.html'), [
      '<!doctype html>',
      '<iframe src="../embed.html"></iframe>',
      "<script>const frame = document.querySelector('iframe'); frame.src = '/app/frames/api/live'</script>",
    ].join('\n'))
    return dir
  }
  const TAIL = '> will show "Failed to fetch": an iframe loads only the app\'s own files or srcdoc (no backend, no network)'

  test('check warns for the entry page and public pages, and still exits 0', async () => {
    const dir = project()
    const checked = await cli(['check'], dir)
    expect(checked.code, checked.stderr).toBe(0)
    expect(checked.stderr).toContain(`index.html: <iframe src="https://example.com/embed"${TAIL}`)
    expect(checked.stderr).toContain(`public/help/index.html: <iframe src="/app/frames/api/live"${TAIL}`)
    expect(checked.stderr.match(/Failed to fetch/g)?.length).toBe(2)
  })

  test('build warns for the pages it packaged, and still builds', async () => {
    const dir = project()
    const out = join(dir, '.acde')
    const built = await cli(['build', '--out', out], dir)
    expect(built.code, built.stderr).toBe(0)
    expect(built.stderr).toContain(`warning: web/index.html: <iframe src="https://example.com/embed"${TAIL}`)
    expect(built.stderr).toContain(`warning: web/help/index.html: <iframe src="/app/frames/api/live"${TAIL}`)
    expect(built.stderr.match(/Failed to fetch/g)?.length).toBe(2)
    const manifest = JSON.parse(readFileSync(join(out, 'package.json'), 'utf8'))
    expect(AppPackage.iframeWarnings(out, manifest.acde)).toHaveLength(2)
  })

  test('a project with no iframe that leaves the app has nothing to say', async () => {
    const dir = project()
    writeFileSync(join(dir, 'index.html'), '<!doctype html><iframe src="embed.html"></iframe>')
    writeFileSync(join(dir, 'public/help/index.html'), '<!doctype html><iframe src="/app/frames/embed.html"></iframe>')
    const checked = await cli(['check'], dir)
    expect(checked.code, checked.stderr).toBe(0)
    expect(checked.stderr).not.toContain('Failed to fetch')
    const built = await cli(['build', '--out', join(dir, '.acde')], dir)
    expect(built.code, built.stderr).toBe(0)
    expect(built.stderr).not.toContain('Failed to fetch')
  })
})
