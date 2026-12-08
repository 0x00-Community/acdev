import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { which } from '../../launcher.mjs'
import { compression, systemTar } from '../../scripts/shipped.ts'
import { Pkgs } from '../../src/pkgs.ts'
import { cleanup, collect, env, skipping, standIn, tmp, WINDOWS } from '../helpers.ts'

const ROOT = join(import.meta.dir, '../..')
const API = process.env['ACDEV_TEST_API'] ?? join(ROOT, '..', 'vendor', 'libacde-next', 'acde-api')
const SDK = (JSON.parse(readFileSync(join(API, 'package.json'), 'utf8')) as { version: string }).version
const FETCHER = which('curl') ?? which('wget')

function run(argv: string[], extra: Record<string, string>, cwd = ROOT) {
  return collect(argv, { cwd, env: env(extra) })
}

function dist(out: string, version: string, runtime?: string, ces = false) {
  const args = ['--api', API, '--sdk', SDK, '--version', version, '--out', out, ...(runtime ? ['--runtime', runtime] : []), ...(ces ? ['--ces'] : [])]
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

function toolFile(build: string): { file: string; program: string } {
  const windows = build.endsWith('-windows-msvc')
  return { file: `acdevtools-${build}${packing(build)}`, program: windows ? 'acdevtool.exe' : 'acdevtool' }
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
  const guest = (arch: string) => `#!/bin/sh\necho "acdevd ${version} (${arch})"\n`
  packed(at, `acdev-guest-${version}.tar.gz`, { 'acdevd-x86_64': guest('x86_64'), 'acdevd-aarch64': guest('aarch64') })
  for (const build of options.builds ?? BUILDS) {
    const windows = build.endsWith('-windows-msvc')
    const member = options.member ?? (windows ? 'acdev.exe' : 'acdev')
    packed(at, runtimeFile(build), { [member]: `#!/bin/sh\necho "acdev runtime ${version} (${build})"\n` })
    const tool = toolFile(build)
    packed(at, tool.file, { [tool.program]: `#!/bin/sh\necho "${tool.program} ${version}"\n` })
  }
}

function releaseFiles(version: string): string[] {
  return [`acdev-guest-${version}.tar.gz`, ...BUILDS.map((b) => runtimeFile(b)), ...BUILDS.map((b) => toolFile(b).file)]
}

function sums(at: string): void {
  const files = readdirSync(at).filter((file) => file !== 'SHA256SUMS' && !file.startsWith('.')).sort()
  writeFileSync(join(at, 'SHA256SUMS'), files.map((file) => `${sha256(join(at, file))}  ${file}\n`).join(''))
}

function variant(out: string, name: string, version: string, change: (at: string) => void): void {
  const at = join(out, name, version)
  mkdirSync(at, { recursive: true })
  for (const file of readdirSync(join(out, version))) writeFileSync(join(at, file), readFileSync(join(out, version, file)))
  writeFileSync(join(out, name, 'latest'), `${version}\n`)
  change(at)
}

function serve(root: string): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const file = join(root, decodeURIComponent(new URL(request.url).pathname))
      if (!existsSync(file) || !lstatSync(file).isFile()) return new Response('not found', { status: 404 })
      return new Response(Bun.file(file))
    },
  })
}

const NO_INSTALL_SH =skipping(WINDOWS, 'install.sh on Windows: install.ps1 is tested instead')
  || skipping(!FETCHER, 'install.sh needs curl or wget')

describe.skipIf(NO_INSTALL_SH)('dist and install.sh', () => {
  const out = tmp()
  let server: ReturnType<typeof Bun.serve>
  let base: string

  const GUARDED = 'case ":$PATH:" in *":$HOME/.acdev/bin:"*) ;; *) export PATH="$HOME/.acdev/bin:$PATH" ;; esac'

  function install(home: string, args: string[] = [], extra: Record<string, string> = {}) {
    return run(['sh', join(out, 'install.sh'), ...args], {
      HOME: home, SHELL: '/bin/zsh', ACDEV_DIST: base,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ZDOTDIR: '', XDG_CONFIG_HOME: join(home, '.config'), ...extra,
    }, home)
  }

  beforeAll(async () => {
    for (const version of ['0.0.1', '0.0.2']) {
      const runtime = join(tmp(), version)
      runtimeFiles(runtime, version)
      const made = await dist(out, version, runtime)
      expect(made.code, made.out).toBe(0)
    }
    variant(out, 'tampered', '0.0.2', (at) => writeFileSync(join(at, 'acdev-guest-0.0.2.tar.gz'), 'changed after the checksum'))
    variant(out, 'missing', '0.0.2', (at) => rmSync(join(at, 'acdev-guest-0.0.2.tar.gz')))
    variant(out, 'elsewhere', '0.0.2', (at) => {
      for (const build of BUILDS.filter((b) => !b.endsWith('-windows-msvc'))) rmSync(join(at, runtimeFile(build)))
      sums(at)
    })
    variant(out, 'hollow', '0.0.2', (at) => {
      runtimeFiles(at, '0.0.2', { member: 'other' })
      sums(at)
    })
    server = serve(out)
    base = `http://127.0.0.1:${server.port}`
  }, 300_000)

  afterAll(() => {
    server?.stop(true)
  })

  test('a tagged CES installer installs its version without a latest pointer', async () => {
    const version = '1.2.3-ces.3'
    const ces = tmp()
    const runtime = tmp()
    runtimeFiles(runtime, version)
    const made = await dist(ces, version, runtime, true)
    expect(made.code, made.out).toBe(0)
    const requested: string[] = []
    const exact = Bun.serve({
      hostname: '127.0.0.1', port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname
        requested.push(path)
        if (!path.startsWith('/ces-3/')) return new Response('not found', { status: 404 })
        const file = join(ces, version, path.slice('/ces-3/'.length))
        return existsSync(file) ? new Response(Bun.file(file)) : new Response('not found', { status: 404 })
      },
    })
    try {
      const home = tmp()
      const result = await run(['sh', join(ces, 'install.sh'), '--no-modify-path'], {
        HOME: home, ACDEV_INSTALL: join(home, 'acdev'), ACDEV_DIST: `http://127.0.0.1:${exact.port}`,
      }, home)
      expect(result.code, result.out).toBe(0)
      expect(result.out).toContain(`installed acdev ${version}`)
      expect(requested).toContain('/ces-3/SHA256SUMS')
      expect(requested).not.toContain('/latest')
      expect(readFileSync(join(ces, 'install.ps1'), 'utf8')).toContain(`else { '${version}' }`)
      expect(readFileSync(join(ces, 'install.md'), 'utf8')).toContain('/ces/acdev/ces-3/install.sh')
    } finally {
      exact.stop(true)
    }
  }, 150_000)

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
      installers: { 'install.sh': sha256(join(out, 'install.sh')), 'install.ps1': sha256(join(out, 'install.ps1')) },
    })
  }, 300_000)

  test('install.sh: latest and its acdev runtime into ~/.acdev, current and bin links, PATH in .zshrc once', async () => {
    const home = tmp()
    const first = await install(home)
    expect(first.code, first.out).toBe(0)
    expect(first.out).toContain('installed acdev 0.0.2 with acdev runtime 0.0.2')
    for (const file of ['acdev-0.0.2.tar.gz', 'acdev-guest-0.0.2.tar.gz']) {
      expect(first.out, 'no terminal: the size first, then the checked file').toContain(`downloading ${file} (`)
      expect(first.out).toMatch(new RegExp(`${file.replace(/\./g, '\\.')}: (\\d+ KB|\\d+\\.\\d MB), SHA-256 matches`))
    }
    expect(first.stdout.trimEnd().split('\n').at(-1)).toBe(`  export PATH="${join(home, '.acdev', 'bin')}:$PATH"`)
    const libexec = join(home, '.acdev', 'current', 'libexec')
    const runtime = join(libexec, 'acdev')
    expect(statSync(runtime).mode & 0o111).not.toBe(0)
    expect((await run(['sh', runtime], {})).stdout).toStartWith('acdev runtime 0.0.2 (')
    for (const arch of ['x86_64', 'aarch64']) {
      expect((await run(['sh', join(libexec, `acdevd-${arch}`)], {})).stdout).toBe(`acdevd 0.0.2 (${arch})\n`)
    }
    expect(existsSync(join(libexec, 'acdevtool'))).toBe(true)
    expect(existsSync(join(libexec, 'app'))).toBe(false)
    expect(readlinkSync(join(home, '.acdev', 'current'))).toBe('versions/0.0.2')
    expect(readlinkSync(join(home, '.acdev', 'bin'))).toBe('current/bin')
    const line = `\n# acdev\n${GUARDED}\n`
    const startup = ['.zshrc', '.zprofile', '.profile', ...(which('bash') ? ['.bashrc'] : [])]
    for (const file of startup) {
      expect(readFileSync(join(home, file), 'utf8'), file).toBe(line)
      expect(first.out).toContain(`added $HOME/.acdev/bin to PATH in ${join(home, file)}`)
    }
    const again = await install(home, ['--version', '0.0.1'])
    expect(again.code, again.out).toBe(0)
    expect(readlinkSync(join(home, '.acdev', 'current'))).toBe('versions/0.0.1')
    for (const file of startup) expect(readFileSync(join(home, file), 'utf8').match(/# acdev\n/g), file).toHaveLength(1)
    const bin = join(home, '.acdev', 'bin')
    const once = (shell: string, files: string[]) => {
      const script = `${files.map((f) => `. ./${f}`).join('; ')}; echo "$PATH"`
      return run([shell, '-c', script], { HOME: home, PATH: '/usr/bin:/bin' }, home)
    }
    const sourced = await once('sh', startup)
    expect(sourced.stdout.trim().split(':').filter((dir) => dir === bin), 'every file read, acde once').toHaveLength(1)
    if (which('zsh')) {
      const zsh = await once('zsh', ['.zprofile', '.zshrc'])
      expect(zsh.stdout.trim().split(':').filter((dir) => dir === bin), 'a login and interactive zsh').toHaveLength(1)
    }
    if (which('bash')) {
      const login = await run(['bash', '-lc', 'command -v acdev'], { HOME: home, PATH: '/usr/bin:/bin' }, home)
      expect(login.stdout.trim(), 'a login bash finds acdev').toBe(join(home, '.acdev', 'bin', 'acdev'))
    }
  }, 60_000)

  test('install.sh keeps the new and the previous version, and an older one only while a program in it runs',
    async () => {
      const home = tmp()
      const versions = join(home, '.acdev', 'versions')
      for (const old of ['0.0.0', '0.0.0-busy']) mkdirSync(join(versions, old, 'bin'), { recursive: true })
      const busy = join(versions, '0.0.0-busy', 'bin', 'hold')
      writeFileSync(busy, 'sleep 30\n')
      const running = Bun.spawn(['/bin/sh', busy], { stdout: 'ignore', stderr: 'ignore' })
      try {
        const first = await install(home, ['--version', '0.0.1'])
        expect(first.code, first.out).toBe(0)
        expect(first.out).toContain(`removed acdev 0.0.0 (${join(versions, '0.0.0')})`)
        expect(first.out).toContain(`kept acdev 0.0.0-busy (${join(versions, '0.0.0-busy')}): a program in it`)
        const second = await install(home)
        expect(second.code, second.out).toBe(0)
        expect(readdirSync(versions).filter((name) => !name.startsWith('.')).sort())
          .toEqual(['0.0.0-busy', '0.0.1', '0.0.2'])
        expect(second.out).toContain(`kept acdev 0.0.0-busy (${join(versions, '0.0.0-busy')}): a program in it`)
      } finally {
        running.kill()
        await running.exited
      }
      const third = await install(home, ['--version', '0.0.1'])
      expect(third.code, third.out).toBe(0)
      expect(readdirSync(versions).filter((name) => !name.startsWith('.')).sort()).toEqual(['0.0.1', '0.0.2'])
    }, 120_000)

  test('install.sh: the unguarded PATH line of an earlier install becomes the guarded one, in place', async () => {
    const home = tmp()
    const earlier = '# mine\n\n# acde\nexport PATH="$HOME/.acdev/bin:$PATH"\nalias ll="ls -l"\n'
    writeFileSync(join(home, '.zshrc'), earlier)
    const ran = await install(home)
    expect(ran.code, ran.out).toBe(0)
    expect(readFileSync(join(home, '.zshrc'), 'utf8')).toBe(`# mine\n\n# acde\n${GUARDED}\nalias ll="ls -l"\n`)
    expect(ran.out).toContain(`made the acdev PATH line in ${join(home, '.zshrc')} add $HOME/.acdev/bin only once`)
    expect(readFileSync(join(home, '.zprofile'), 'utf8')).toBe(`\n# acdev\n${GUARDED}\n`)
  }, 60_000)

  test('install.sh: a progress bar in a terminal, none when captured, a line per checked file either way', async () => {
    const captured = await install(tmp(), ['--no-modify-path'])
    expect(captured.code, captured.out).toBe(0)
    expect(captured.out).toMatch(/: acdevrt-[\w-]+\.tar\.(xz|zst): \d+ KB, SHA-256 matches\n/)
    expect(captured.out).toMatch(/: acdev-guest-0\.0\.2\.tar\.gz: \d+ KB, SHA-256 matches\n/)
    expect(captured.out).not.toContain('%')
    const home = tmp()
    let shown = ''
    const decoder = new TextDecoder()
    const proc = Bun.spawn(['sh', join(out, 'install.sh'), '--no-modify-path'], {
      cwd: home,
      env: env({
        HOME: home, SHELL: '/bin/zsh', ACDEV_DIST: base,
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ZDOTDIR: '',
      }),
      terminal: { cols: 100, rows: 30, data(_terminal, data) { shown += decoder.decode(data, { stream: true }) } },
    })
    expect(await proc.exited, shown).toBe(0)
    expect(shown).toMatch(/100(\.0)?%/)
    expect(shown).toContain('installed acdev 0.0.2 with acdev runtime 0.0.2')
  }, 60_000)

  test('install.sh fails early and clearly', async () => {
    const home = tmp()
    expect((await install(home, ['--version', '9.9.9'])).stderr).toContain('is there an acdev 9.9.9?')
    expect((await install(home, ['--bogus'])).stderr).toContain('unknown argument: --bogus')
    const tampered = tmp()
    for (const file of ['latest', 'install.sh']) writeFileSync(join(tampered, file), readFileSync(join(out, file)))
    mkdirSync(join(tampered, '0.0.2'))
    writeFileSync(join(tampered, '0.0.2', 'acdev-0.0.2.tar.gz'), 'not a tarball')
    writeFileSync(join(tampered, '0.0.2', 'SHA256SUMS'), readFileSync(join(out, '0.0.2', 'SHA256SUMS')))
    const tamperedServer = Bun.serve({
      port: 0,
      fetch(request) {
        const file = join(tampered, new URL(request.url).pathname)
        return existsSync(file) ? new Response(Bun.file(file)) : new Response('not found', { status: 404 })
      },
    })
    try {
      const bad = await install(home, [], { ACDEV_DIST: `http://127.0.0.1:${tamperedServer.port}` })
      expect(bad.code).toBe(1)
      expect(bad.stderr).toContain('does not match its checksum')
      expect(existsSync(join(home, '.acdev', 'current'))).toBe(false)
    } finally {
      tamperedServer.stop(true)
    }
  })

  test('install.sh: a bad or missing runtime file, or no build here, keeps the previous install', async () => {
    const home = tmp()
    expect((await install(home, ['--no-modify-path', '--version', '0.0.1'])).code).toBe(0)
    const failing: [string, string][] = [
      ['tampered', 'acdev-guest-0.0.2.tar.gz does not match its checksum'],
      ['missing', `could not download ${base}/missing/0.0.2/acdev-guest-0.0.2.tar.gz`],
      ['elsewhere', 'acdev 0.0.2 has no acdev runtime for this platform'],
      ['hollow', 'does not hold the runtime acdev'],
    ]
    for (const [mirror, said] of failing) {
      const bad = await install(home, ['--no-modify-path'], { ACDEV_DIST: `${base}/${mirror}` })
      expect(bad.code, bad.out).toBe(1)
      expect(bad.stderr).toContain(said)
      expect(readlinkSync(join(home, '.acdev', 'current'))).toBe('versions/0.0.1')
      expect(existsSync(join(home, '.acdev', 'versions', '0.0.2'))).toBe(false)
    }
    const unsupported = await install(home, ['--no-modify-path'], { ACDEV_DIST: `${base}/elsewhere` })
    expect(unsupported.stderr).toContain('it is built for: x86_64-pc-windows-msvc')
  }, 120_000)

  test('bin/acdev starts the CLI with bun', async () => {
    const home = tmp()
    expect((await install(home, ['--no-modify-path'])).code).toBe(0)
    const acde = join(home, '.acdev', 'bin', 'acdev')
    const tools = tmp()
    const usage = await run(['sh', acde, '--help'], { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` })
    expect(usage.code).toBe(0)
    expect(usage.stdout).toContain('Usage: acdev <command>')
  }, 60_000)

  test('acdev doctor --fix --yes runs the installer again when the acdev runtime next to acde is gone', async () => {
    const home = tmp()
    expect((await install(home, ['--no-modify-path'])).code).toBe(0)
    const runtime = join(home, '.acdev', 'versions', '0.0.2', 'libexec', 'acdev')
    rmSync(runtime)
    const acde = join(home, '.acdev', 'bin', 'acdev')
    const vars = {
      HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, ACDEV_DIST: base,
      XDG_CONFIG_HOME: '', XDG_DATA_HOME: '', CLAUDE_CONFIG_DIR: '', CODEX_HOME: '',
    }
    const does = `run the installer of acdev 0.0.2 again (${base}/install.sh), which downloads the acdev runtime released with it, ` +
      'checks it against SHA256SUMS and puts it next to acdev'
    const checked = await run(['sh', acde, 'doctor'], vars, home)
    const none = 'acdev dev needs the Dopame runtime (libexec/acdev of an install) and found none: '
    expect(checked.stdout).toContain(`${none}no ${realpathSync(home)}`)
    const asked = await run(['sh', acde, 'doctor', '--fix'], vars, home)
    expect(asked.stdout).toContain(`skipped: ${does} (it asks first: pass --yes to allow it)\n`)
    expect(asked.stdout).toContain('fixed: install the acdev skill for the coding agents found here (acdev skills install)\n')
    expect(existsSync(runtime)).toBe(false)
    const fixed = await run(['sh', acde, 'doctor', '--fix', '--yes'], vars, home)
    expect(fixed.out).toContain('installed acdev 0.0.2 with acdev runtime 0.0.2')
    expect(fixed.stdout).toContain(`fixed: ${does}\n`)
    expect(existsSync(runtime)).toBe(true)
    expect(readlinkSync(join(home, '.acdev', 'current'))).toBe('versions/0.0.2')
    expect(existsSync(join(home, '.zshrc'))).toBe(false)
  }, 120_000)

  test('the installed skill is linked through current, so another version brings its own', async () => {
    const home = tmp()
    expect((await install(home, ['--no-modify-path'])).code).toBe(0)
    const acde = join(home, '.acdev', 'bin', 'acdev')
    const vars = { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, XDG_CONFIG_HOME: '', CLAUDE_CONFIG_DIR: '' }
    mkdirSync(join(home, '.claude'))
    const linked = await run(['sh', acde, 'skills', 'install'], vars)
    expect(linked.code, linked.out).toBe(0)
    const through = join(realpathSync(home), '.acdev', 'current', 'lib', 'acdev', 'skills', 'acdev')
    for (const dest of [join(home, '.agents', 'skills', 'acdev'), join(home, '.claude', 'skills', 'acdev')]) {
      expect(readlinkSync(dest)).toBe(through)
      expect(realpathSync(dest)).toBe(join(realpathSync(home), '.acdev', 'versions', '0.0.2', 'lib', 'acdev', 'skills', 'acdev'))
      expect(readFileSync(join(dest, 'SKILL.md'), 'utf8')).toBe(readFileSync(join(ROOT, 'skills', 'acdev', 'SKILL.md'), 'utf8'))
    }
    expect((await run(['sh', acde, 'skills', 'path'], vars)).stdout.trim()).toBe(through)
    expect((await install(home, ['--version', '0.0.1', '--no-modify-path'])).code).toBe(0)
    expect(realpathSync(join(home, '.claude', 'skills', 'acdev')))
      .toBe(join(realpathSync(home), '.acdev', 'versions', '0.0.1', 'lib', 'acdev', 'skills', 'acdev'))
    expect((await run(['sh', acde, 'skills'], vars)).stdout).toContain(`link, current   ${join(home, '.claude', 'skills', 'acdev')}`)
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
    const windows = runtimeFile('x86_64-pc-windows-msvc')
    variant(out, 'tampered', '0.0.2', (at) => writeFileSync(join(at, windows), 'changed after the checksum'))
    variant(out, 'missing', '0.0.2', (at) => rmSync(join(at, 'acdev-guest-0.0.2.tar.gz')))
    variant(out, 'elsewhere', '0.0.2', (at) => {
      for (const build of BUILDS.filter((b) => !['x86_64-unknown-linux-gnu', 'aarch64-apple-darwin'].includes(b))) {
        rmSync(join(at, runtimeFile(build)))
      }
      sums(at)
    })
    variant(out, 'hollow', '0.0.2', (at) => {
      runtimeFiles(at, '0.0.2', { member: 'other.exe' })
      sums(at)
    })
    built = true
  }, 300_000)

  function installPs1(home: string, mirror: string, extra: Record<string, string> = {}) {
    const powershell = which('pwsh') ?? which('powershell')
    expect(powershell).not.toBeNull()
    const dist = mirror === 'release' ? extra['ACDEV_DIST']! : `${extra['ACDEV_DIST']}/${mirror}`
    return run([
      powershell!, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(out, 'install.ps1'),
      '-NoModifyPath',
    ], { ACDEV_INSTALL: home, ...extra, ACDEV_DIST: dist }, root)
  }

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

  test('Windows x64: install.ps1 and the installed CLI work in paths containing spaces', async () => {
    expect(built).toBe(true)
    if (process.platform !== 'win32' || process.arch !== 'x64') return
    const home = join(root, 'acde installation')
    const server = serve(out)
    try {
      const result = await installPs1(home, 'release', { ACDEV_DIST: server.url.origin })
      expect(result.code, result.out).toBe(0)
      expect(result.out).toContain('installed acdev 0.0.2 with acdev runtime 0.0.2')
      expect(result.out).toMatch(/acdev: acdevrt-x86_64-pc-windows-msvc\.tar\.gz: \d+ KB, SHA-256 matches/)
      expect(result.out).toContain('acdev: acdev-guest-0.0.2.tar.gz: ')
      expect(result.out).toContain('acdev: acdevtools-x86_64-pc-windows-msvc.tar.gz: ')
      const bin = join(home, 'current', 'bin')
      expect(result.stdout.trimEnd().split(/\r?\n/).at(-1)).toBe(`  $env:Path = "${bin};$env:Path"`)
    } finally {
      server.stop(true)
    }

    const current = join(home, 'current')
    expect(realpathSync(current)).toBe(realpathSync(join(home, 'versions', '0.0.2')))
    expect(readFileSync(join(current, 'libexec', 'acdev.exe'), 'utf8')).toBe(
      '#!/bin/sh\necho "acdev runtime 0.0.2 (x86_64-pc-windows-msvc)"\n',
    )
    for (const name of ['acdevd-x86_64', 'acdevd-aarch64', 'acdevtool.exe']) expect(existsSync(join(current, 'libexec', name))).toBe(true)
    expect(existsSync(join(current, 'libexec', 'app'))).toBe(false)
    expect(existsSync(join(current, 'lib', 'acdev', 'src'))).toBe(false)
    expect(readFileSync(join(current, 'LICENSE'), 'utf8')).toBe(readFileSync(join(ROOT, 'LICENSE'), 'utf8'))
    const entries = join(current, 'lib', 'acdev', 'dist')
    const exported = await run([process.execPath, '-e', `
      const names = async (file) => Object.keys(await import(file)).sort().join(',')
      console.log(await names(${JSON.stringify(join(entries, 'driver', 'index.js'))}))
      console.log(await names(${JSON.stringify(join(entries, 'e2e', 'index.js'))}))
    `], {}, root)
    expect(exported.code, exported.out).toBe(0)
    const [driver, test] = exported.stdout.trim().split('\n')
    expect(driver).toContain('Acde,')
    expect(test).toContain('expect')

    const shim = join(current, 'bin', 'acdev.cmd')
    const project = join(root, 'hello world')
    const build = join(root, 'build output')
    const withApi = join(root, 'with api')
    const apiBuild = join(root, 'api build')
    const path = [dirname(process.execPath), process.env['PATH']].join(delimiter)
    for (const args of [
      ['new', project, '--yes', '--no-install', '--id', 'hello', '--pm', 'bun'],
      ['check', project],
      ['build', project, '--out', build],
      ['new', withApi, '--template', 'html', '--backend', '--yes', '--no-install', '--id', 'with-api', '--pm', 'bun'],
      ['build', withApi, '--out', apiBuild],
    ]) {
      const ran = await run([shim, ...args], { ACDEV_INSTALL: home, PATH: path }, root)
      expect(ran.code, ran.out).toBe(0)
    }
    expect(existsSync(join(build, 'web', 'index.html'))).toBe(true)
    const preload = readFileSync(join(apiBuild, 'backend', 'acde-listen.js'), 'utf8')
    expect(preload).toContain('process.getBuiltinModule')
    expect(preload).toContain('ACDE_APP_SOCKETS')
    const manifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')) as {
      devDependencies?: Record<string, string>
    }
    const api = manifest.devDependencies?.['@acde/api'] ?? ''
    expect(api).toBe(`${Pkgs.ACDEV}/${SDK}/acde-api-${SDK}.tar.gz`)
    expect(api).not.toContain(home)
  }, 300_000)

  test('Windows x64: install.ps1 keeps the new and the previous version and removes older ones', async () => {
    expect(built).toBe(true)
    if (process.platform !== 'win32' || process.arch !== 'x64') return
    const home = join(root, 'pruned installation')
    mkdirSync(join(home, 'versions', '0.0.0', 'bin'), { recursive: true })
    const server = serve(out)
    const dist = { ACDEV_DIST: server.url.origin }
    try {
      expect((await installPs1(home, 'release', { ...dist, ACDEV_VERSION: '0.0.1' })).code).toBe(0)
      const second = await installPs1(home, 'release', dist)
      expect(second.code, second.out).toBe(0)
      expect(second.out).toContain(`removed acdev 0.0.0 (${join(home, 'versions', '0.0.0')})`)
      expect(readdirSync(join(home, 'versions')).sort()).toEqual(['0.0.1', '0.0.2'])
    } finally {
      server.stop(true)
    }
  }, 300_000)

  test('Windows x64: a bad or missing runtime file, or no build for Windows, keeps the previous install', async () => {
    expect(built).toBe(true)
    if (process.platform !== 'win32' || process.arch !== 'x64') return
    const home = join(root, 'kept installation')
    const server = serve(out)
    const dist = { ACDEV_DIST: server.url.origin }
    try {
      expect((await installPs1(home, 'release', dist)).code).toBe(0)
      const before = readFileSync(join(home, 'current', 'libexec', 'acdev.exe'))
      writeFileSync(join(home, 'current', 'marker'), 'kept')
      const failing: [string, string][] = [
        ['tampered', 'checksum mismatch for acdevrt-x86_64-pc-windows-msvc.tar.gz'],
        ['hollow', 'acdevrt-x86_64-pc-windows-msvc.tar.gz does not hold acdev.exe'],
        ['missing', `could not download ${server.url.origin}/missing/0.0.2/acdev-guest-0.0.2.tar.gz`],
        ['elsewhere', 'acdev 0.0.2 has no acdev runtime for this platform (x86_64-pc-windows-msvc); ' +
          'it is built for: aarch64-apple-darwin x86_64-unknown-linux-gnu'],
      ]
      for (const [mirror, said] of failing) {
        const bad = await installPs1(home, mirror, dist)
        expect(bad.code, bad.out).not.toBe(0)
        const plain = bad.out.replace(/\x1b\[[0-9;]*m/g, '').replace(/\s*\|\s*/g, ' ').replace(/\s+/g, ' ')
        expect(plain).toContain(said)
        expect(readFileSync(join(home, 'current', 'marker'), 'utf8')).toBe('kept')
        expect(readFileSync(join(home, 'current', 'libexec', 'acdev.exe'))).toEqual(before)
      }
    } finally {
      server.stop(true)
    }
  }, 300_000)

  test('acdev dev without a runtime says what to do in English, and acdev new/check/build need none', async () => {
    const s = standIn()
    const home = tmp()
    const ran = await run([process.execPath, join(ROOT, 'src', 'cli.ts'), 'dev'], {
      ...s.env, ACDEV_RUNTIME: '', PATH: `${dirname(process.execPath)}:/nonexistent`,
    }, s.project)
    expect(ran.code).toBe(1)
    expect(ran.out).toContain('acdev dev needs the Dopame runtime (libexec/acdev of an install) and found none')
    expect(ran.out).toContain('set ACDEV_RUNTIME to the runtime binary')
    expect(home).toBeTruthy()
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
