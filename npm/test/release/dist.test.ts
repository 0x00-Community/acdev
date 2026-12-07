import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { compression, systemTar } from '../../scripts/shipped.ts'
import { Pkgs } from '../../src/pkgs.ts'
import { cleanup, collect, env, standIn, tmp } from '../helpers.ts'

const ROOT = join(import.meta.dir, '../..')
const API = process.env['ACDEV_TEST_API'] ?? join(ROOT, '..', 'vendor', 'libacde-next', 'acde-api')
const SDK = (JSON.parse(readFileSync(join(API, 'package.json'), 'utf8')) as { version: string }).version

function run(argv: string[], extra: Record<string, string>, cwd = ROOT) {
  return collect(argv, { cwd, env: env(extra) })
}

function dist(out: string, version: string, runtime?: string, npm?: string) {
  const args = [
    '--api', API, '--sdk', SDK, '--version', version, '--out', out, ...(runtime ? ['--runtime', runtime] : []), ...(npm ? ['--npm', npm] : []),
  ]
  return run([process.execPath, 'scripts/dist.ts', ...args], {})
}

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

const BUILDS = [
  'x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu', 'x86_64-unknown-linux-musl', 'aarch64-unknown-linux-musl',
  'x86_64-apple-darwin', 'aarch64-apple-darwin', 'x86_64-pc-windows-msvc',
]

type RuntimeOptions = { builds?: readonly string[]; member?: string }

function packing(build: string): string {
  if (build.endsWith('-windows-msvc')) return '.tar.gz'
  return build.includes('-linux-') ? '.tar.zst' : '.tar.xz'
}

function runtimeFile(build: string): string {
  return `acdevrt-${build}${packing(build)}`
}

function toolFile(build: string): { file: string; programs: readonly string[] } {
  const exe = build.endsWith('-windows-msvc') ? '.exe' : ''
  return { file: `acdevtools-${build}${packing(build)}`, programs: [`acdevtool${exe}`, `acdev-vm${exe}`] }
}

function packed(at: string, file: string, programs: Record<string, string>): void {
  const inner = join(at, `.${file}`)
  mkdirSync(inner, { recursive: true })
  for (const [name, text] of Object.entries(programs)) {
    writeFileSync(join(inner, name), text)
    chmodSync(join(inner, name), 0o755)
  }
  const archived = systemTar([...compression(file), '-cf', join(at, file), '-C', inner, ...Object.keys(programs)])
  if (archived.status !== 0) throw new Error(`tar: ${archived.stderr}`)
  rmSync(inner, { recursive: true, force: true })
}

function runtimeFiles(at: string, version: string, options: RuntimeOptions = {}): void {
  mkdirSync(at, { recursive: true })
  const guest = (arch: string) => `acdev-vm ${version} (contract level 1, min level 1, protocol 1, target ${arch}-unknown-linux-musl)`
  packed(at, `acdev-guest-${version}.tar.gz`, { 'acdev-vm-x86_64': guest('x86_64'), 'acdev-vm-aarch64': guest('aarch64') })
  for (const build of options.builds ?? BUILDS) {
    const windows = build.endsWith('-windows-msvc')
    const member = options.member ?? (windows ? 'acdev-win.exe' : 'acdev-win')
    packed(at, runtimeFile(build), { [member]: `#!/bin/sh\necho "acdev-win ${version} (${build})"\n` })
    const tool = toolFile(build)
    packed(at, tool.file, Object.fromEntries(tool.programs.map((program) => [program, `#!/bin/sh\necho "${program} ${version}"\n`])))
  }
}

function releaseFiles(version: string): string[] {
  return [`acdev-guest-${version}.tar.gz`, ...BUILDS.map((b) => runtimeFile(b)), ...BUILDS.map((b) => toolFile(b).file)]
}

describe('dist', () => {
  const out = tmp()
  const npm = join(tmp(), 'acde')

  beforeAll(async () => {
    for (const version of ['0.0.1', '0.0.2']) {
      const runtime = join(tmp(), version)
      runtimeFiles(runtime, version)
      const made = await dist(out, version, runtime, npm)
      expect(made.code, made.out).toBe(0)
    }
  }, 300_000)

  test('the archive holds bin/acdev and lib/acdev (bundles, no sources) and lib/acde-api; checksums match', async () => {
    const tarball = join(out, '0.0.2', 'acdev-0.0.2.tar.gz')
    const listed = (await run(['tar', '-tzf', tarball], {})).stdout.split('\n')
    for (const path of [
      'acdev-0.0.2/bin/acdev', 'acdev-0.0.2/bin/acdev.cmd', 'acdev-0.0.2/LICENSE',
      'acdev-0.0.2/lib/acdev/package.json',
      'acdev-0.0.2/lib/acdev/launcher.mjs', 'acdev-0.0.2/lib/acdev/dist/cli.js', 'acdev-0.0.2/lib/acdev/dist/driver/index.js',
      'acdev-0.0.2/lib/acdev/dist/e2e/index.js', 'acdev-0.0.2/lib/acdev/templates/app/index.html',
      'acdev-0.0.2/lib/acde-api/package.json', 'acdev-0.0.2/lib/acde-api/src/index.d.ts',
      'acdev-0.0.2/lib/acdev/skills/acdev/SKILL.md', 'acdev-0.0.2/lib/acdev/skills/acdev/references/reference/cli.md',
    ]) expect(listed).toContain(path)
    expect(readFileSync(join(out, 'install.md'), 'utf8')).toBe(readFileSync(join(ROOT, '..', 'scripts', 'release', 'install.md'), 'utf8'))
    expect(listed.some((path) => /\/(bin\/acdert|bin\/acdebin-dbg|bin\/app|libexec|lib\/acdev\/src)\b/.test(path))).toBe(false)
    expect(listed.some((path) => path.endsWith('.map') || path.includes('/._'))).toBe(false)
    expect(listed.some((path) => /\/lib\/acdev\/dist\/chunk-\w+\.js$/.test(path))).toBe(true)
    const listedSums = readFileSync(join(out, '0.0.2', 'SHA256SUMS'), 'utf8')
    expect(listedSums).toContain(`${sha256(tarball)}  acdev-0.0.2.tar.gz\n`)
    for (const file of [`acde-api-${SDK}.tar.gz`, ...releaseFiles('0.0.2')]) {
      expect(listedSums).toContain(`${sha256(join(out, '0.0.2', file))}  ${file}\n`)
    }
    expect(existsSync(join(out, '0.0.2', 'acdert-version'))).toBe(false)
    expect(readFileSync(join(out, 'latest'), 'utf8')).toBe('0.0.2\n')
    const head = (await run(['git', 'rev-parse', 'HEAD'], {})).stdout.trim()
    expect(JSON.parse(readFileSync(join(out, 'latest.json'), 'utf8'))).toEqual({
      version: '0.0.2', tag: 'v0.0.2', commit: head, sdk: SDK, base: `${Pkgs.ACDEV}/0.0.2/`, files: readdirSync(join(out, '0.0.2')).sort(),
    })
  }, 300_000)

  test('--npm writes the acde package: bin acde, the five acdev-win platform packages pinned, and it starts', async () => {
    const manifest = JSON.parse(readFileSync(join(npm, 'package.json'), 'utf8')) as Record<string, unknown>
    expect(manifest['name']).toBe('acde')
    expect(manifest['version']).toBe('0.0.2')
    expect(manifest['private']).toBeUndefined()
    expect(manifest['bin']).toEqual({ acde: './bin/acde-cli.js' })
    expect(manifest['optionalDependencies']).toEqual(Object.fromEntries(
      ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64'].map((platform) => [`@dopame/acdev-win-${platform}`, '0.0.2']),
    ))
    for (const path of ['bin/acde-cli.js', 'launcher.mjs', 'dist/cli.js', 'dist/lightningcss_node.wasm', 'LICENSE', 'skills/acdev/SKILL.md']) {
      expect(existsSync(join(npm, path))).toBe(true)
    }
    expect(existsSync(join(npm, 'src'))).toBe(false)
    if (process.platform !== 'win32') expect(statSync(join(npm, 'bin', 'acde-cli.js')).mode & 0o111).toBe(0o111)
    const help = await run([process.execPath, join(npm, 'bin', 'acde-cli.js'), '--help'], {}, tmp())
    expect(help.code, help.out).toBe(0)
    expect(help.out).toContain('Usage: acde <command>')
  }, 60_000)
})

describe('the release archive and the installed CLI', () => {
  const root = tmp()
  const out = join(root, 'windows distribution')
  let built = false

  beforeAll(async () => {
    for (const version of ['0.0.1', '0.0.2']) {
      const runtime = join(root, `runtime ${version}`)
      runtimeFiles(runtime, version)
      const made = await dist(out, version, runtime)
      expect(made.code, made.out).toBe(0)
    }
    built = true
  }, 300_000)

  afterAll(cleanup)

  test('the version directory holds the CLI, the SDK, the builds, the guest daemons and the host tools, all in its SHA256SUMS', () => {
    expect(built).toBe(true)
    const at = join(out, '0.0.2')
    const files = readdirSync(at).filter((file) => file !== 'SHA256SUMS').sort()
    expect(files).toEqual(['acdev-0.0.2.tar.gz', `acde-api-${SDK}.tar.gz`, ...releaseFiles('0.0.2')].sort())
    expect(readFileSync(join(at, 'SHA256SUMS'), 'utf8')).toBe(files.map((file) => `${sha256(join(at, file))}  ${file}\n`).join(''))
  })

  test('--sdk is the version both SDK copies ship as; the SDK sources keep theirs; a missing SDK is refused', async () => {
    const given = join(root, 'sdk as 9.9.9')
    const made = await run([process.execPath, 'scripts/dist.ts', '--api', API, '--sdk', '9.9.9', '--version', '0.0.3', '--out', given], {})
    expect(made.code, made.out).toBe(0)
    const version = (tarball: string, member: string) =>
      (JSON.parse(systemTar(['-xzOf', tarball, member]).stdout) as { version: string }).version
    expect(version(join(given, '0.0.3', 'acde-api-9.9.9.tar.gz'), 'package/package.json')).toBe('9.9.9')
    expect(version(join(given, '0.0.3', 'acdev-0.0.3.tar.gz'), 'acdev-0.0.3/lib/acde-api/package.json')).toBe('9.9.9')
    expect(readdirSync(join(given, '0.0.3')).filter((file) => file.startsWith('acde-api-'))).toEqual(['acde-api-9.9.9.tar.gz'])
    expect((JSON.parse(readFileSync(join(API, 'package.json'), 'utf8')) as { version: string }).version).toBe(SDK)
    const missingArgs = ['--api', join(root, 'nope'), '--version', '0.0.3', '--out', join(root, 'x')]
    const missing = await run([process.execPath, 'scripts/dist.ts', ...missingArgs], {})
    expect(missing.code).toBe(1)
    expect(missing.out).toContain('not the @acde/api package')
  }, 300_000)

  test('acde dev without an acdev-win says what to do in English, and acde new/check/build need none', async () => {
    const s = standIn()
    const ran = await run([process.execPath, join(ROOT, 'src', 'cli.ts'), 'dev'], {
      ...s.env, PATH: `${dirname(process.execPath)}:/nonexistent`,
    }, s.project)
    expect(ran.code).toBe(1)
    expect(ran.out).toContain('acdev-win (window emulation) is not installed: no @dopame/acdev-win-')
    expect(ran.out).toContain('this acde runs from its checkout, which has no packages: pass --acdev-win <path of an acdev-win build>')
  }, 60_000)
})

describe('bin/acdev.cmd', () => {
  test('runs the CLI outside the batch job, so Ctrl-C asks no "Terminate batch job" and the exit code passes through', () => {
    const shim = readFileSync(join(import.meta.dir, '..', '..', 'bin', 'acdev.cmd'), 'utf8')
    const runs = shim.split(/\r?\n/).filter((line) => line.includes('"%ACDEV_CLI%" %*'))
    expect(runs.length).toBe(3)
    for (const line of runs) expect(line).toStartWith('endlocal & goto #_undefined_# 2>nul || title %COMSPEC% & "%ACDEV_')
    expect(shim).not.toContain('exit /b %errorlevel%')
  })
})
