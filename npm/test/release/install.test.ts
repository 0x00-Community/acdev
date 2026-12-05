import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { which } from 'acde/launcher'
import { cleanup, skipping, tmp, WINDOWS } from '../helpers.ts'

const INSTALL_SH = join(import.meta.dir, '../../../scripts/release/install.sh')
const FNM_INSTALLER = 'https://fnm.vercel.app/install'
const UTILITIES = ['sh', 'bash', 'sed', 'grep', 'tail', 'head', 'mktemp', 'tr', 'cat', 'rm', 'cp', 'chmod', 'mkdir', 'dirname', 'env']

setDefaultTimeout(60_000)

afterAll(cleanup)

type Os = 'Darwin' | 'Linux'

interface Machine {
  readonly os?: Os
  readonly node?: string | null
  readonly brew?: 'works' | 'fails' | null
  readonly fnm?: boolean
  readonly curl?: boolean
  readonly npm?: 'ok' | 'eacces' | 'fails'
}

interface Rig {
  readonly home: string
  readonly path: string
  readonly log: string
  readonly global: string
  calls(): string[]
}

function script(file: string, body: string): void {
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
}

function rig(machine: Machine = {}): Rig {
  const root = tmp()
  const home = join(root, 'home')
  const bin = join(root, 'bin')
  const tools = join(root, 'tools')
  const templates = join(root, 'templates')
  const global = join(root, 'global')
  const log = join(root, 'calls.log')
  for (const dir of [home, bin, tools, templates, global]) mkdirSync(dir, { recursive: true })
  writeFileSync(log, '')
  for (const name of UTILITIES) {
    const real = which(name)
    if (real) symlinkSync(real, join(tools, name))
  }
  const note = (what: string) => `printf '%s\\n' "${what}" >> ${JSON.stringify(log)}`
  script(join(bin, 'uname'), `echo ${machine.os ?? 'Linux'}`)
  const nodeAt = (dir: string, version: string) => {
    mkdirSync(dir, { recursive: true })
    script(join(dir, 'node'), `echo ${version}`)
    script(join(dir, 'npm'), [
      'case $1 in',
      '  --version) echo 10.9.0 ;;',
      `  prefix) echo ${JSON.stringify(global)} ;;`,
      '  install)',
      `    ${note('npm $*')}`,
      '    shift; shift',
      `    prefix=${JSON.stringify(global)}`,
      '    if [ "$1" = --prefix ]; then prefix=$2; shift; shift; denied=; else denied=1; fi',
      `    if [ "${machine.npm ?? 'ok'}" = eacces ] && [ -n "$denied" ]; then`,
      "      echo 'npm error code EACCES' >&2; echo 'npm error syscall mkdir' >&2",
      "      echo 'npm error Error: EACCES: permission denied, mkdir /usr/lib/node_modules/acde' >&2; exit 243",
      '    fi',
      `    if [ "${machine.npm ?? 'ok'}" = fails ]; then`,
      "      echo 'npm error code E404' >&2; echo \"npm error 404 Not Found - GET https://registry.npmjs.org/$1 - Not found\" >&2; exit 1",
      '    fi',
      '    version=${1#acde}; version=${version#@}; [ -n "$version" ] || version=1.3.0',
      '    mkdir -p "$prefix/bin"',
      `    printf '#!/bin/sh\\necho %s\\n' "$version" > "$prefix/bin/acde"; chmod +x "$prefix/bin/acde" ;;`,
      'esac',
    ].join('\n'))
  }
  if (machine.node !== null) nodeAt(join(root, 'system'), machine.node ?? 'v24.11.1')
  const brewPrefix = join(root, 'brew')
  if (machine.brew) {
    script(join(bin, 'brew'), [
      'case $1 in',
      `  --prefix) echo ${JSON.stringify(brewPrefix)} ;;`,
      `  list) [ -x ${JSON.stringify(join(brewPrefix, 'bin', 'node'))} ] ;;`,
      `  install | upgrade) ${note('brew $*')}`,
      machine.brew === 'fails' ? '    exit 1 ;;' : `    mkdir -p ${JSON.stringify(join(brewPrefix, 'bin'))}; cp ${JSON.stringify(join(templates, 'node'))} ${JSON.stringify(join(templates, 'npm'))} ${JSON.stringify(join(brewPrefix, 'bin'))} ;;`,
      'esac',
    ].join('\n'))
  }
  nodeAt(templates, 'v24.11.1')
  const fnmNode = join(root, 'fnm-node', 'bin')
  const fnm = [
    'case $1 in',
    `  install) ${note('fnm $*')}; mkdir -p ${JSON.stringify(fnmNode)}; cp ${JSON.stringify(join(templates, 'node'))} ${JSON.stringify(join(templates, 'npm'))} ${JSON.stringify(fnmNode)} ;;`,
    `  default) ${note('fnm $*')} ;;`,
    `  env) echo 'export PATH="${fnmNode}:$PATH"' ;;`,
    'esac',
  ].join('\n')
  script(join(templates, 'fnm'), fnm)
  if (machine.fnm) script(join(bin, 'fnm'), fnm)
  if (machine.curl) {
    script(join(bin, 'curl'), [
      `${note('curl $*')}`,
      `echo 'while [ $# -gt 0 ]; do case $1 in --install-dir) dir=$2; shift ;; esac; shift; done; mkdir -p "$dir"; cp ${JSON.stringify(join(templates, 'fnm'))} "$dir/fnm"'`,
    ].join('\n'))
  }
  const path = [bin, ...(machine.node === null ? [] : [join(root, 'system')]), tools].join(':')
  return {
    home, path, log, global,
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean),
  }
}

async function install(r: Rig, args: string[] = []) {
  const child = Bun.spawn(['sh', INSTALL_SH, ...args], {
    cwd: r.home, env: { HOME: r.home, PATH: r.path, TMPDIR: join(r.home, '..') }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { code, stdout, stderr, out: stdout + stderr }
}

async function piped(r: Rig, answer: string, args: string[] = []) {
  let shown = ''
  let answered = false
  const child = Bun.spawn(['sh', '-c', `cat ${JSON.stringify(INSTALL_SH)} | sh -s -- "$@"`, 'sh', ...args], {
    cwd: r.home,
    env: { HOME: r.home, PATH: r.path, TMPDIR: join(r.home, '..') },
    terminal: {
      cols: 200,
      data(terminal, data) {
        shown += new TextDecoder().decode(data)
        if (!answered && shown.includes('(Y/n) ')) {
          answered = true
          terminal.write(`${answer}\r`)
        }
      },
    },
  })
  const code = await child.exited
  child.terminal?.close()
  return { code, out: shown.replace(/\r/g, ''), answered }
}

const NO_SH = skipping(WINDOWS, 'install.sh is for macOS and Linux; install.ps1 has no runner here')

describe.skipIf(NO_SH)('install.sh installs the npm package acde, and Node.js first when asked', () => {
  test('with Node.js 22.3+ and npm: npm install -g acde, then acde --version; PATH advice when its bin is not on PATH', async () => {
    const r = rig()
    const ran = await install(r)
    expect(ran.code, ran.out).toBe(0)
    expect(r.calls()).toEqual(['npm install -g acde'])
    expect(ran.stdout).toContain('acde-install: using Node.js v24.11.1 and npm 10.9.0\n')
    expect(ran.stdout).toContain(`acde-install: installed acde 1.3.0 in ${r.global}/bin\n`)
    expect(ran.stdout).toContain(`acde-install: ${r.global}/bin is not on PATH; add this line to your shell's startup file: export PATH="${r.global}/bin:$PATH"\n`)
    expect(ran.stdout.trim().split('\n').at(-1)).toBe('acde-install: done: run acde --help, or acde new my-app')
    expect(existsSync(join(r.home, '.acdev'))).toBe(false)
  })

  test('--version installs that version; a bad argument exits 2 before anything runs', async () => {
    const r = rig()
    expect((await install(r, ['--version', '1.3.0'])).code).toBe(0)
    expect((await install(r, ['--version=1.3.1', '-y'])).code).toBe(0)
    expect(r.calls()).toEqual(['npm install -g acde@1.3.0', 'npm install -g acde@1.3.1'])
    const bad = await install(r, ['--version', 'latest'])
    expect(bad.code).toBe(2)
    expect(bad.stderr).toStartWith('acde-install: --version latest: not a version such as 1.3.0\n')
    expect((await install(r, ['--no-modify-path'])).code).toBe(2)
    expect((await install(r, ['--help'])).stdout).toContain('usage: curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh')
    expect(r.calls()).toHaveLength(2)
  })

  test('no npm and no terminal: it asks nothing, installs nothing, says how, and exits 1', async () => {
    const r = rig({ node: null, brew: 'works', os: 'Darwin' })
    const ran = await install(r)
    expect(ran.code).toBe(1)
    expect(ran.stderr).toContain('acde-install: npm (Node.js) is not installed, and this is not a terminal to ask in: pass --yes to install Node.js without asking\n')
    expect(ran.stderr).toContain('acde-install: install Node.js 22.3 or newer (brew install node, or the installer from https://nodejs.org), then run this again, or run npm install -g acde\n')
    expect(r.calls()).toEqual([])
  })

  test('a Node.js older than 22.3 counts as none', async () => {
    const r = rig({ node: 'v20.11.0' })
    const ran = await install(r)
    expect(ran.code).toBe(1)
    expect(ran.stderr).toContain('acde-install: Node.js v20.11.0 is older than 22.3, and this is not a terminal to ask in')
    expect(r.calls()).toEqual([])
  })

  test('--yes on macOS: Homebrew installs Node.js, then npm installs acde', async () => {
    const r = rig({ node: null, brew: 'works', os: 'Darwin' })
    const ran = await install(r, ['--yes'])
    expect(ran.code, ran.out).toBe(0)
    expect(r.calls()).toEqual(['brew install node', 'npm install -g acde'])
    expect(ran.stdout).toContain('acde-install: npm (Node.js) is not installed; installing it (--yes)\n')
    expect(ran.stdout).toContain('acde-install: installed Node.js v24.11.1; new terminals find it, this one may not\n')
  })

  test('--yes without Homebrew or on Linux: fnm in the home directory installs the LTS; it says which line new terminals need', async () => {
    const mac = rig({ node: null, os: 'Darwin', curl: true })
    const ran = await install(mac, ['-y'])
    expect(ran.code, ran.out).toBe(0)
    const fnm = join(mac.home, '.local', 'share', 'fnm', 'fnm')
    expect(mac.calls()).toEqual([
      `curl -fsSL ${FNM_INSTALLER}`, 'fnm install --lts', 'fnm default lts-latest', 'npm install -g acde',
    ])
    expect(ran.stdout).toContain('acde-install: there is no Homebrew here (it is not installed for you); using fnm\n')
    expect(ran.stdout).toContain(`acde-install: to use Node.js and acde in new terminals, add this line to your shell's startup file: eval "$(${fnm} env --use-on-cd)"\n`)
    const linux = rig({ node: null, os: 'Linux', fnm: true })
    expect((await install(linux, ['--yes'])).code).toBe(0)
    expect(linux.calls()).toEqual(['fnm install --lts', 'fnm default lts-latest', 'npm install -g acde'])
  })

  test('when Node.js cannot be installed it says which step failed and how to finish by hand, and exits 1', async () => {
    const r = rig({ node: null, brew: 'fails', os: 'Darwin' })
    const ran = await install(r, ['--yes'])
    expect(ran.code).toBe(1)
    expect(ran.out).toContain('acde-install: Homebrew could not install Node.js; trying fnm\n')
    expect(ran.out).toContain('acde-install: fnm needs curl to install, and there is no curl\n')
    expect(ran.stderr).toContain('acde-install: installing Node.js failed\n')
    expect(r.calls()).toEqual(['brew install node'])
  })

  test('in a terminal under curl | sh it asks on the terminal: yes installs Node.js, no installs nothing and exits 1', async () => {
    const yes = rig({ node: null, brew: 'works', os: 'Darwin' })
    const agreed = await piped(yes, '')
    expect(agreed.answered).toBe(true)
    expect(agreed.out).toContain('npm (Node.js) is not installed. Install Node.js 22.3 or newer now? (Y/n) ')
    expect(agreed.code, agreed.out).toBe(0)
    expect(yes.calls()).toEqual(['brew install node', 'npm install -g acde'])
    const no = rig({ node: null, brew: 'works', os: 'Darwin' })
    const declined = await piped(no, 'n')
    expect(declined.answered).toBe(true)
    expect(declined.code).toBe(1)
    expect(declined.out).toContain('acde-install: installed nothing\n')
    expect(no.calls()).toEqual([])
    const told = rig({ node: null, brew: 'works', os: 'Darwin' })
    const unasked = await piped(told, 'n', ['--yes'])
    expect(unasked.answered).toBe(false)
    expect(unasked.code).toBe(0)
  })

  test('npm\'s global directory not writable (EACCES): installs into ~/.local without asking and says which PATH line to add', async () => {
    const r = rig({ npm: 'eacces' })
    const ran = await install(r)
    expect(ran.code, ran.out).toBe(0)
    const local = join(r.home, '.local')
    expect(r.calls()).toEqual(['npm install -g acde', `npm install -g --prefix ${local} acde`])
    expect(ran.stdout).toContain(`acde-install: npm's global directory (${r.global}) is not writable; installing into ${local} instead`)
    expect(ran.stdout).toContain(`acde-install: installed acde 1.3.0 in ${local}/bin\n`)
    expect(ran.stdout).toContain(`add this line to your shell's startup file: export PATH="${local}/bin:$PATH"`)
  })

  test('any other npm failure is reported as it is, with no fallback, and exits 1', async () => {
    const r = rig({ npm: 'fails' })
    const ran = await install(r)
    expect(ran.code).toBe(1)
    expect(r.calls()).toEqual(['npm install -g acde'])
    expect(ran.stderr).toContain('acde-install: installing acde failed:\n  npm error code E404\n')
    expect(ran.stderr).toContain('acde-install: finish by hand: npm install -g acde\n')
  })

  test('it neither downloads release archives nor touches ~/.acdev', () => {
    const text = readFileSync(INSTALL_SH, 'utf8')
    expect(text).not.toContain('.acdev')
    expect(text).not.toContain('SHA256SUMS')
    expect(text).not.toMatch(/\.tar\./)
    expect(text.split('\n').filter((l) => /^\s*sudo\s|(?:&&|\|\||;|\|)\s*sudo\s/.test(l))).toEqual([])
    const allowed = [FNM_INSTALLER, 'https://nodejs.org', 'https://nodejs.org/en/download',
      'https://dl.0x00.community/agentcomputer/acdev/install.sh', 'https://dl.0x00.community/agentcomputer/acdev/install.ps1']
    const urls = [...new Set([...text.matchAll(/https:\/\/[^\s'")]+/g)].map((m) => m[0]))]
    expect(urls.filter((url) => !allowed.includes(url))).toEqual([])
  })
})
