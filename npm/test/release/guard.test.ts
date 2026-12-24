import { afterAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, tmp } from '../helpers.ts'
import { compression, systemTar } from '../../scripts/shipped.ts'
import { Pkgs } from '../../src/pkgs.ts'

const ROOT = join(import.meta.dir, '..', '..')
const VERSION = '0.0.5'
const TRIPLES = ['generic']

type Plant = { where: 'archive' | 'release'; triple?: string; path: string; text?: string }

function sha(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

const TARGETS = ['x86_64-unknown-linux-gnu', 'x86_64-pc-windows-msvc']

const V8 = ((): string => {
  const found = /name = "v8"\r?\nversion = "(\d+)\./.exec(readFileSync(join(ROOT, '..', 'Cargo.lock'), 'utf8'))
  if (!found) throw new Error('no v8 crate in Cargo.lock')
  const major = found[1]!
  return `${major.slice(0, -1)}.${major.slice(-1)}`
})()
const LINKED = `acdev ${V8}.99.1-rusty`
const OTHER = `${Number(V8.split('.')[0]) + 1}.0.0.0-rusty`

function pack(root: string, file: string, members: readonly string[], text: string): void {
  const stage = join(root, `.${members.join('+').replaceAll('/', '_')}`)
  for (const member of members) {
    mkdirSync(join(stage, member, '..'), { recursive: true })
    writeFileSync(join(stage, member), text)
  }
  const made = systemTar([...compression(file), '-cf', file, '-C', stage, ...new Set(members.map((member) => member.split('/')[0]!))])
  if (made.status !== 0) throw new Error(`tar failed: ${made.stderr}`)
  rmSync(stage, { recursive: true, force: true })
}

const TOOLS: Readonly<Record<string, { file: string; program: string }>> = {
  'x86_64-unknown-linux-gnu': { file: 'acdevtools-x86_64-unknown-linux-gnu.tar.zst', program: 'acdevtool' },
  'x86_64-pc-windows-msvc': { file: 'acdevtools-x86_64-pc-windows-msvc.tar.gz', program: 'acdevtool.exe' },
}

function release(plant: Plant[] = [], tamper = false, runtimeMember = '', runtimeText = LINKED): string {
  const root = tmp()
  const out = join(root, 'out')
  const version = join(out, VERSION)
  mkdirSync(version, { recursive: true })
  const lines: string[] = []
  for (const target of TARGETS) {
    const windows = target.endsWith('-windows-msvc')
    const file = `acdevrt-${target}${windows ? '.tar.gz' : '.tar.zst'}`
    pack(root, join(version, file), [runtimeMember || (windows ? 'acdev.exe' : 'acdev')], runtimeText)
    lines.push(`${sha(join(version, file))}  ${file}`)
    const tool = TOOLS[target]!
    pack(root, join(version, tool.file), [tool.program], 'binary')
    lines.push(`${sha(join(version, tool.file))}  ${tool.file}`)
  }
  pack(root, join(version, `acdev-guest-${VERSION}.tar.gz`), ['acdevd-x86_64', 'acdevd-aarch64', 'acdev-agent-x86_64', 'acdev-agent-aarch64'], 'binary')
  pack(root, join(version, `acde-api-${VERSION}.tar.gz`), ['package/package.json'], '{}')
  for (const file of [`acdev-guest-${VERSION}.tar.gz`, `acde-api-${VERSION}.tar.gz`]) lines.push(`${sha(join(version, file))}  ${file}`)
  for (const triple of TRIPLES) {
    const stage = join(root, 'stage', triple)
    const top = `acdev-${VERSION}`
    const write = (path: string, text: string) => {
      mkdirSync(join(stage, top, path, '..'), { recursive: true })
      writeFileSync(join(stage, top, path), text)
    }
    write('bin/acdev', 'shim')
    write('lib/acdev/package.json', '{"name":"acdev"}')
    write('lib/acdev/dist/cli.js', 'console.log(1)\n')
    write('lib/acdev/templates/app/index.html', '<!doctype html>')
    write('LICENSE', 'license')
    for (const item of plant.filter((p) => p.where === 'archive' && (p.triple ?? triple) === triple)) {
      write(item.path, item.text ?? '')
    }
    const name = `${top}.tar.gz`
    const file = join(version, name)
    const made = systemTar(['-czf', file, '-C', join(root, 'stage', triple), top])
    if (made.status !== 0) throw new Error(`tar failed: ${made.stderr}`)
    lines.push(`${sha(file)}  ${name}`)
  }
  writeFileSync(join(version, 'SHA256SUMS'), `${lines.join('\n')}\n`)
  writeFileSync(join(out, 'latest'), `${VERSION}\n`)
  writeFileSync(join(out, 'install.sh'), 'sh')
  writeFileSync(join(out, 'install.ps1'), 'ps1')
  writeFileSync(join(out, 'install.md'), 'md')
  writeFileSync(join(out, 'latest.json'), JSON.stringify(latest(readdirSync(version).sort())))
  if (tamper) writeFileSync(join(version, `acdev-${VERSION}.tar.gz`), 'changed after the checksum')
  for (const item of plant.filter((p) => p.where === 'release')) {
    mkdirSync(join(out, item.path, '..'), { recursive: true })
    writeFileSync(join(out, item.path), item.text ?? '')
  }
  return out
}

function latest(files: string[]) {
  const installers = { 'install.sh': sha256('sh'), 'install.ps1': sha256('ps1') }
  return { version: VERSION, tag: `v${VERSION}`, commit: 'a'.repeat(40), sdk: VERSION, base: `${Pkgs.ACDEV}/${VERSION}/`, files, installers }
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function guard(out: string): { code: number | null; out: string } {
  const child = Bun.spawnSync([
    process.execPath, '../scripts/release/release-guard.ts', '--dir', out, '--version', VERSION, '--targets', TARGETS.join(','),
  ], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' })
  return { code: child.exitCode, out: child.stdout.toString() + child.stderr.toString() }
}

afterAll(cleanup)

describe('release guard', () => {
  test('passes a release that holds exactly the allow-list', () => {
    const made = guard(release())
    expect(made.code, made.out).toBe(0)
    expect(made.out).toContain('are listed')
    expect(made.out).toContain(`every runtime links V8 ${V8}`)
  }, 180_000)

  test('fails when latest.json names another tag, no full commit or another base', () => {
    const out = release()
    const files = readdirSync(join(out, VERSION)).sort()
    writeFileSync(join(out, 'latest.json'), JSON.stringify({ ...latest(files), tag: VERSION, commit: 'abc123', base: `${Pkgs.ACDEV}/` }))
    const made = guard(out)
    expect(made.code).toBe(1)
    expect(made.out).toContain(`latest.json: tag ${VERSION}, not v${VERSION}`)
    expect(made.out).toContain('latest.json: commit abc123 is not a full sha')
    expect(made.out).toContain(`latest.json: base ${Pkgs.ACDEV}/, not ${Pkgs.ACDEV}/${VERSION}/`)
  }, 180_000)

  test("fails when latest.json's installers checksums are missing or not the installers'", () => {
    const out = release()
    const files = readdirSync(join(out, VERSION)).sort()
    writeFileSync(join(out, 'install.sh'), 'changed after the checksum')
    let made = guard(out)
    expect(made.code).toBe(1)
    expect(made.out).toContain("install.sh: not the checksum latest.json's installers names")
    const { installers: _, ...without } = latest(files)
    writeFileSync(join(out, 'latest.json'), JSON.stringify(without))
    made = guard(out)
    expect(made.code).toBe(1)
    expect(made.out).toContain('latest.json: installers names not exactly install.sh and install.ps1')
  }, 180_000)

  test('fails on a file in the release that is not on the allow-list', () => {
    const made = guard(release([{ where: 'release', path: `${VERSION}/notes.txt`, text: 'internal' }]))
    expect(made.code).toBe(1)
    expect(made.out).toContain(`${VERSION}/notes.txt: not on the allow-list`)
  }, 180_000)

  test('fails when an allowed file is missing', () => {
    const out = release()
    rmSync(join(out, 'install.sh'))
    const made = guard(out)
    expect(made.code).toBe(1)
    expect(made.out).toContain('install.sh: missing from the release')
  }, 180_000)

  test('fails when a build holds anything but the acdev runtime, or a target or the guest daemons are missing', () => {
    const wrong = guard(release([], false, 'acdert'))
    expect(wrong.code).toBe(1)
    expect(wrong.out).toContain('acdevrt-x86_64-unknown-linux-gnu.tar.zst: not exactly the files acdev')
    const guestless = release()
    rmSync(join(guestless, VERSION, `acdev-guest-${VERSION}.tar.gz`))
    expect(guard(guestless).out).toContain(`${VERSION}/acdev-guest-${VERSION}.tar.gz: missing from the release`)
    const out = release()
    rmSync(join(out, VERSION, 'acdevrt-x86_64-pc-windows-msvc.tar.gz'))
    expect(guard(out).out).toContain(`${VERSION}/acdevrt-x86_64-pc-windows-msvc.tar.gz: missing from the release`)
  }, 180_000)

  test('fails when a runtime links another V8 than the v8 crate pins', () => {
    const made = guard(release([], false, '', `acdev ${OTHER}`))
    expect(made.code, made.out).toBe(1)
    expect(made.out).toContain(`links V8 ${OTHER}, the v8 crate in Cargo.lock is V8 ${V8}`)
  }, 180_000)

  test('fails when a runtime names no V8 version at all', () => {
    const made = guard(release([], false, '', 'binary'))
    expect(made.code, made.out).toBe(1)
    expect(made.out).toContain('names no V8 version')
  }, 180_000)

  test('finds a V8 version that straddles two reads of the runtime', () => {
    const made = guard(release([], false, '', 'x'.repeat((1 << 20) - 8) + `${V8}.99.1-rusty`))
    expect(made.code, made.out).toBe(0)
  }, 180_000)

  test('fails on an archive whose checksum no longer matches', () => {
    const made = guard(release([], true))
    expect(made.code).toBe(1)
    expect(made.out).toContain('not the checksum SHA256SUMS lists')
  }, 180_000)

  const forbidden: [string, string, string, string][] = [
    ['a source map', 'lib/acdev/dist/cli.js.map', '{}', 'source map, symbol or log file'],
    ['a sourcesContent field', 'lib/acdev/dist/extra.js', 'x;var s="sourcesContent";', 'sourcesContent'],
    [
      'a sourceMappingURL comment', 'lib/acdev/dist/extra.js', 'x\n//# sourceMappingURL=cli.js.map\n',
      'source map reference',
    ],
    [
      'a sourceURL naming a file', 'lib/acdev/dist/extra.js', 'x\n//# sourceURL=../src/app.ts\n',
      'sourceURL naming a file',
    ],
    ['a TypeScript source outside the templates', 'lib/acdev/dist/app.ts', 'export {}', 'TypeScript source'],
    ['a symbol file', 'lib/acdev/dist/cli.pdb', 'pdb', 'source map, symbol or log file'],
    ['a dotenv file', '.env', 'TOKEN=1', 'dotfile or symbol bundle'],
    ['a dot directory', '.acde/state.json', '{}', 'dotfile or symbol bundle'],
    ['a test fixture', 'lib/acdev/fixtures/page.html', '<p>', 'test, fixture or log directory'],
    ['a log file', 'lib/acdev/dist/run.log', 'ran', 'source map, symbol or log file'],
    ['a GitHub token', 'lib/acdev/dist/config.js', 'x="ghp_abcdefghijklmnopqrstuvwxyz0123"', 'GitHub token'],
    ['a local build path', 'lib/acdev/dist/config.js', 'x="D:\\Projects\\demo\\acde"', 'local build path'],
  ]
  for (const [label, path, text, reason] of forbidden) {
    test(`fails on ${label} inside an archive`, () => {
      const made = guard(release([{ where: 'archive', triple: TRIPLES[0], path, text }]))
      expect(made.code, made.out).toBe(1)
      expect(made.out).toContain(reason)
    }, 180_000)
  }

  test('still passes the interpolated sourceURL the driver writes at run time', () => {
    const text = 'x=`/*# sourceURL=${name} */`'
    const made = guard(release([{ where: 'archive', triple: TRIPLES[0], path: 'lib/acdev/dist/driver/index.js', text }]))
    expect(made.code, made.out).toBe(0)
  }, 180_000)

  test("passes the TypeScript sources the SDK's declarations import from its vendor folder", () => {
    const path = 'lib/acde-api/vendor/plugin-api/src/tools.ts'
    const made = guard(release([{ where: 'archive', triple: TRIPLES[0], path, text: 'export type Caller = string' }]))
    expect(made.code, made.out).toBe(0)
  }, 180_000)

  test('a stray file beside the allowed ones is refused', () => {
    const made = guard(release([{ where: 'release', path: 'latest.bak', text: '0.0.4' }]))
    expect(made.code).toBe(1)
    expect(made.out).toContain('latest.bak: not on the allow-list')
  }, 180_000)

  test.skipIf(process.platform === 'win32')('fails on a symbolic link inside an archive', () => {
    const root = tmp()
    const top = `acdev-${VERSION}`
    const stage = join(root, 'stage')
    mkdirSync(join(stage, top, 'lib'), { recursive: true })
    writeFileSync(join(stage, top, 'LICENSE'), 'license')
    symlinkSync('/etc/hosts', join(stage, top, 'lib', 'hosts'))
    const out = release()
    const file = join(out, VERSION, `${top}.tar.gz`)
    systemTar(['-czf', file, '-C', stage, top])
    const lines = TRIPLES.map((triple) => {
      const name = `acdev-${VERSION}.tar.gz`
      return `${sha(join(out, VERSION, name))}  ${name}`
    })
    writeFileSync(join(out, VERSION, 'SHA256SUMS'), `${lines.join('\n')}\n`)
    const made = guard(out)
    expect(made.code).toBe(1)
    expect(made.out).toContain('symbolic link')
  }, 180_000)
})
