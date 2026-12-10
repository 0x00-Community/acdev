import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { API_LEVEL } from '../../src/manifest/index.ts'
import { Color } from '../../src/color.ts'
import { Doctor, type Check, type Repair } from '../../src/doctor.ts'
import { DevSession } from '../../src/dev.ts'
import { Sessions } from '../../src/session/sessions.ts'
import { Runtime } from '../../src/session/runtime.ts'
import { Versions } from '../../src/versions.ts'
import { platformKey } from '../../src/binaries/index.ts'
import { fakeBinary, versionLine } from '../binaries/fake.ts'
import { cleanup, collect, env, fakeAcdert, standIn, tmp, WINDOWS } from '../helpers.ts'

const CLI = join(import.meta.dir, '../../src/cli.ts')
const NO_ACDERT = `${dirname(process.execPath)}${WINDOWS ? ';' : ':'}${WINDOWS ? 'C:\\nonexistent' : '/nonexistent'}`

afterAll(cleanup)

function doctor(args: string[], cwd: string, vars: Record<string, string>, acdevWin?: string) {
  const given = acdevWin === undefined ? [] : ['--acdev-win', acdevWin]
  return collect([process.execPath, CLI, 'doctor', ...args, ...given], { cwd, env: env(vars) })
}

function isolated(): Record<string, string> {
  const home = tmp()
  return {
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: '', XDG_DATA_HOME: '', CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', APPDATA: '',
  }
}

function line(out: string, title: string): string {
  return out.split('\n').find((text) => text.slice(7).startsWith(`${title}: `)) ?? `(no ${title} line in)\n${out}`
}

function fixAfter(out: string, title: string): string {
  const lines = out.split('\n')
  const at = lines.findIndex((text) => text.slice(7).startsWith(`${title}: `))
  return at >= 0 && lines[at + 1]?.startsWith('       fix: ') ? lines[at + 1]!.slice('       fix: '.length) : ''
}

describe('acde doctor', () => {
  test('no acdev-win: an error that says it is not installed and how to get one; the checks that need it are skipped', async () => {
    const s = standIn()
    const ran = await collect([process.execPath, CLI, 'doctor'], { cwd: s.project, env: env(s.env) })
    expect(ran.code).toBe(1)
    expect(line(ran.stdout, 'acdev-win'))
      .toBe(`error  acdev-win: acdev-win (window emulation) is not installed: no @dopame/acdev-win-${platformKey()}`)
    expect(fixAfter(ran.stdout, 'acdev-win')).toStartWith('this acde runs from its checkout, which has no packages: '
      + 'pass --acdev-win <path of an acdev-win build>')
    expect(line(ran.stdout, 'contract level')).toBe('skip   contract level: needs an acdev-win that runs')
    expect(line(ran.stdout, 'gpu')).toBe('skip   gpu: needs an acdev-win that runs')
    expect(ran.stdout.trim().split('\n').at(-1)).toMatch(/^acde doctor: 1 error, \d+ warnings?$/)
  }, 60_000)

  test('--acdev-win that is not there, or that does not run, is an error with the reason and one fix', async () => {
    const s = standIn()
    const gone = join(tmp(), 'gone')
    const missing = await doctor([], s.project, s.env, gone)
    expect(missing.code).toBe(1)
    expect(line(missing.stdout, 'acdev-win')).toBe(`error  acdev-win: --acdev-win ${gone}: no such file`)
    expect(fixAfter(missing.stdout, 'acdev-win')).toBe('pass the path of an acdev-win binary')
    if (WINDOWS) return
    const broken = join(tmp(), 'acdert')
    writeFileSync(broken, '#!/bin/sh\necho "acdert: error while loading shared libraries: libgbm.so.1" >&2\nexit 127\n', { mode: 0o755 })
    const ran = await doctor([], s.project, s.env, broken)
    expect(ran.code).toBe(1)
    expect(line(ran.stdout, 'acdev-win')).toBe(`error  acdev-win: acdev-win (window emulation) at ${broken} does not start: `
      + '--version exited with code 127: acdert: error while loading shared libraries: libgbm.so.1')
    expect(fixAfter(ran.stdout, 'acdev-win')).toBe('install the system library named above')
  }, 60_000)

  test('a working acdev-win: its source, version and contract level, and the checks it runs on itself', async () => {
    const s = standIn()
    const ran = await doctor([], s.project, { ...s.env, FAKE_ACDERT_DOCTOR: 'ok' }, s.acdevWin)
    expect(line(ran.stdout, 'acdev-win')).toBe(`ok     acdev-win: 0.0.0, contract level ${API_LEVEL} (min ${API_LEVEL}), protocol 1, `
      + `given by --acdev-win (${s.acdevWin})`)
    expect(line(ran.stdout, 'contract level')).toBe(`ok     contract level: acde builds level ${API_LEVEL} apps; acdev-win 0.0.0 runs `
      + `level ${API_LEVEL} (acde ${Versions.acde()}, SDK ${Versions.sdk()})`)
    expect(line(ran.stdout, 'gpu')).toBe('ok     gpu: Fake GPU (Metal, integrated GPU): acdev-win draws pages on it')
    expect(line(ran.stdout, 'project')).toBe('ok     project: alpha, app (acde.config.jsonc): acde check finds nothing wrong')
    expect(line(ran.stdout, 'acde dev sessions')).toBe('ok     acde dev sessions: none running')
    expect(ran.code).toBe(0)
  }, 60_000)

  test('the GPU comes from one headless serve: not ready is an error, a CPU adapter a warning that it draws slowly', async () => {
    const s = standIn()
    const gpu = await doctor([], s.project, { ...s.env, FAKE_ACDERT_DOCTOR: 'gpu', ACDE_GPU_ALLOW_CPU: '1', ACDE_SIZE: '9x9' }, s.acdevWin)
    expect(gpu.code).toBe(1)
    expect(line(gpu.stdout, 'gpu')).toBe('error  gpu: no usable Metal driver was found')
    expect(fixAfter(gpu.stdout, 'gpu')).toBe(Doctor.NOT_READY_FIX)
    const started = readFileSync(s.env['FAKE_ACDERT_LOG']!, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { bare?: string[]; ours?: string[] })
      .find((entry) => entry.bare)!
    expect(started.bare).toEqual(['--control-fd', '3', '--headless'])
    expect(started.ours).toEqual([])
    const cannot = await doctor([], s.project, { ...s.env, FAKE_ACDERT_DOCTOR: 'cannot' }, s.acdevWin)
    expect(cannot.code).toBe(1)
    expect(line(cannot.stdout, 'gpu')).toBe('error  gpu: web layer unavailable: Fake GPU: vello\'s minimum limits: vello cannot draw on it: '
      + '4 storage buffers per shader stage, vello needs 8')
    const cpu = await doctor([], s.project, { ...s.env, FAKE_ACDERT_DOCTOR: 'cpu' }, s.acdevWin)
    expect(line(cpu.stdout, 'gpu')).toBe(`warn   gpu: Fake GPU (Metal, CPU): ${Doctor.CPU_SAYS}`)
    expect(Doctor.CPU_SAYS).toBe('a software adapter: acdev-win draws pages here, but on the CPU, so animation is slow')
    expect(fixAfter(cpu.stdout, 'gpu')).toBe(Doctor.CPU_FIX)
    expect(cpu.code).toBe(0)
    const garbage = await doctor([], s.project, { ...s.env, FAKE_ACDERT_DOCTOR: 'garbage' }, s.acdevWin)
    expect(garbage.code).toBe(1)
    expect(line(garbage.stdout, 'gpu')).toBe('error  gpu: acdev-win serve --headless exited (3) before it was ready: acdert: it broke')
  }, 60_000)

  test('an acdev-win that does not report its device tier gets the older wording; a reduced tier is named', async () => {
    const s = standIn()
    const legacy = await doctor([], s.project, { ...s.env, FAKE_ACDERT_DOCTOR: 'legacy' }, s.acdevWin)
    expect(line(legacy.stdout, 'gpu')).toBe('ok     gpu: Fake GPU (Metal, integrated GPU): acdev-win serve started on it')
    const legacyCpu = await doctor([], s.project, { ...s.env, FAKE_ACDERT_DOCTOR: 'legacy-cpu' }, s.acdevWin)
    expect(line(legacyCpu.stdout, 'gpu')).toBe(`warn   gpu: Fake GPU (Metal, CPU): ${Doctor.LEGACY_CPU_SAYS}`)
    expect(fixAfter(legacyCpu.stdout, 'gpu')).toBe(Doctor.LEGACY_CPU_FIX)
    const reduced = await doctor([], s.project, { ...s.env, FAKE_ACDERT_DOCTOR: 'reduced' }, s.acdevWin)
    expect(line(reduced.stdout, 'gpu')).toBe('ok     gpu: Fake GPU (Metal, integrated GPU): acdev-win draws pages on it (its device opened with '
      + 'no optional features, so WebGPU pages get none of the adapter\'s optional features)')
    const floor = await doctor([], s.project, { ...s.env, FAKE_ACDERT_DOCTOR: 'floor' }, s.acdevWin)
    expect(line(floor.stdout, 'gpu')).toBe('ok     gpu: Fake GPU (Metal, integrated GPU): acdev-win draws pages on it (its device opened with '
      + 'vello\'s minimum limits, so WebGPU pages get none of the adapter\'s optional features and only the lowest limits)')
  }, 60_000)

  test('a runtime from before acdev-win serve is an error that says what its --version said; nothing else starts it', async () => {
    const s = standIn()
    const ran = await doctor([], s.project, { ...s.env, FAKE_ACDERT_OLD: '1.3.0' }, s.acdevWin)
    expect(ran.code).toBe(1)
    expect(line(ran.stdout, 'acdev-win')).toBe(`error  acdev-win: acdev-win (window emulation) at ${s.acdevWin}: --version says `
      + `"acde 1.3.0 (contract level ${API_LEVEL})", not an acdev-win version line (an older or another program)`)
    expect(fixAfter(ran.stdout, 'acdev-win')).toBe(`change the --acdev-win argument, or use acdev-win ${Versions.acde()}`)
    expect(line(ran.stdout, 'contract level')).toBe('skip   contract level: needs an acdev-win that runs')
    expect(line(ran.stdout, 'gpu')).toBe('skip   gpu: needs an acdev-win that runs')
    const entries = readFileSync(s.env['FAKE_ACDERT_LOG']!, 'utf8').split('\n').filter(Boolean)
    expect(entries.filter((entry) => entry.includes('"old"') || entry.includes('"bare"'))).toEqual([])
  }, 60_000)

  test('another protocol is an error; a self-built acdev-win of another version is fine', async () => {
    const s = standIn()
    const ran = await doctor([], s.project, { ...s.env, FAKE_ACDERT_PROTOCOL: '2' }, s.acdevWin)
    expect(ran.code).toBe(1)
    expect(line(ran.stdout, 'acdev-win')).toBe(`error  acdev-win: acdev-win (window emulation) at ${s.acdevWin} speaks protocol 2, `
      + `and acde ${Versions.acde()} speaks 1`)
  }, 60_000)

  test('a runtime of another contract level is an error: acde dev would refuse it', async () => {
    const s = standIn()
    const other = API_LEVEL + 1
    const ran = await doctor([], s.project, { ...s.env, FAKE_ACDERT_LEVEL: String(other) }, s.acdevWin)
    expect(ran.code).toBe(1)
    expect(line(ran.stdout, 'contract level')).toBe(
      `error  contract level: acde builds level ${API_LEVEL} apps; acdev-win 0.0.0 runs level ${other}: acde dev refuses to start it`,
    )
    const covers = await doctor([], s.project, { ...s.env, FAKE_ACDERT_LEVEL: String(other), FAKE_ACDERT_MIN: String(API_LEVEL) },
      fakeAcdert(tmp()))
    expect(line(covers.stdout, 'contract level')).toStartWith(`ok     contract level: acde builds level ${API_LEVEL} apps; `
      + `acdev-win 0.0.0 runs levels ${API_LEVEL}–${other} `)
  }, 60_000)

  test('--json: the same checks as one object', async () => {
    const s = standIn()
    const ran = await doctor(['--json'], s.project, { ...s.env, FAKE_ACDERT_DOCTOR: 'gpu' }, s.acdevWin)
    expect(ran.code).toBe(1)
    const report = JSON.parse(ran.stdout) as { ok: boolean; checks: Check[] }
    expect(report.ok).toBe(false)
    const ids = ['acde', 'acdev-win', 'acdev-vm', 'contract', 'runtime.gpu', 'project']
    expect(report.checks.map((check) => check.id)).toEqual(expect.arrayContaining(ids))
    expect(report.checks.find((check) => check.id === 'runtime.gpu')).toEqual({
      id: 'runtime.gpu', title: 'gpu', status: 'error', summary: 'no usable Metal driver was found',
      fix: Doctor.NOT_READY_FIX,
    })
  }, 60_000)

  test('the project: acde check findings, a directory that is not a project, dependencies that are not installed', async () => {
    const s = standIn()
    const named = await doctor([tmp()], s.project, s.env, s.acdevWin)
    expect(named.code).toBe(1)
    expect(line(named.stdout, 'project')).toMatch(/^error  project: no acde project in .* \(no acde\.config\.jsonc, no acde field in package\.json\)$/)
    const nowhere = join(tmp(), 'nowhere')
    const absent = await doctor([nowhere], s.project, s.env, s.acdevWin)
    expect(absent.code).toBe(1)
    expect(line(absent.stdout, 'project')).toBe(`error  project: ${nowhere} does not exist: pass the directory of an `
      + 'acde project, or leave it out to check this machine only')
    const here = await doctor([], tmp(), s.env, s.acdevWin)
    expect(line(here.stdout, 'project')).toMatch(
      /^skip {3}project: no acde project in .*: run acde doctor in a project, or pass its directory, to check it too$/)
    const bad = join(tmp(), 'bad')
    mkdirSync(bad)
    writeFileSync(join(bad, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'Not An Id' }))
    writeFileSync(join(bad, 'index.html'), '<!doctype html><title>Bad</title>')
    const wrong = await doctor([bad], s.project, s.env, s.acdevWin)
    expect(wrong.code).toBe(1)
    expect(line(wrong.stdout, 'project')).toMatch(/^error  project: /)
    expect(fixAfter(wrong.stdout, 'project')).toBe('acde check lists them')
    writeFileSync(join(s.project, 'package.json'), JSON.stringify({ name: 'alpha', packageManager: 'bun@1.4.4', dependencies: { 'left-pad': '1.3.0' } }))
    const deps = await doctor([], s.project, s.env, s.acdevWin)
    expect(line(deps.stdout, 'dependencies')).toBe('warn   dependencies: not installed: left-pad')
    expect(fixAfter(deps.stdout, 'dependencies')).toBe('bun install')
    mkdirSync(join(dirname(s.project), 'node_modules', 'left-pad'), { recursive: true })
    writeFileSync(join(dirname(s.project), 'node_modules', 'left-pad', 'package.json'), '{"name":"left-pad","version":"1.3.0"}')
    const hoisted = await doctor([], s.project, s.env, s.acdevWin)
    expect(line(hoisted.stdout, 'dependencies')).toMatch(/^ok     dependencies: installed with bun \(runs on Bun /)
  }, 60_000)

  test('an older SDK: one line, under dependencies, with acde sdk update as the fix', async () => {
    const s = standIn()
    const old = 'https://pkgs.example.test/acdert/0.0.1/acde-api-0.0.1.tar.gz'
    const sdkLines = (out: string) => out.split('\n').filter((text) => text.includes('@acde/api'))
    const said = `warn   dependencies: @acde/api: the project has 0.0.1; this acde pairs with ${Versions.sdk()} `
    writeFileSync(join(s.project, 'package.json'), JSON.stringify({
      name: 'alpha', packageManager: 'bun@1.4.4', devDependencies: { '@acde/api': old },
    }))
    const missing = await doctor([], s.project, s.env, s.acdevWin)
    expect(sdkLines(missing.stdout)).toHaveLength(1)
    expect(sdkLines(missing.stdout)[0]).toStartWith(said)
    expect(fixAfter(missing.stdout, 'dependencies')).toBe('run acde sdk update')
    expect(line(missing.stdout, 'project')).toMatch(/^ok     project: /)
    const installed = join(dirname(s.project), 'node_modules', '@acde', 'api')
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: '@acde/api', version: '0.0.1' }))
    const stale = await doctor([], s.project, s.env, s.acdevWin)
    expect(sdkLines(stale.stdout)).toHaveLength(1)
    expect(line(stale.stdout, 'dependencies')).toStartWith(said)
    expect(fixAfter(stale.stdout, 'dependencies')).toBe('run acde sdk update')
    expect(stale.stdout).not.toContain('acde check lists them')
    const elsewhere = await doctor([s.project], tmp(), s.env, s.acdevWin)
    expect(sdkLines(elsewhere.stdout)).toHaveLength(1)
    expect(fixAfter(elsewhere.stdout, 'dependencies')).toBe(`run acde sdk update ${realpathSync(s.project)}`)
    const below = await doctor(['alpha'], dirname(s.project), s.env, s.acdevWin)
    expect(sdkLines(below.stdout)).toHaveLength(1)
    expect(fixAfter(below.stdout, 'dependencies')).toBe('run acde sdk update alpha')
    expect(fixAfter((await doctor(['.'], s.project, s.env, s.acdevWin)).stdout, 'dependencies')).toBe('run acde sdk update')
    mkdirSync(join(s.root, 'my app'))
    expect(Doctor.sdkFix(join(s.root, 'my app'), true, s.root)).toBe('run acde sdk update "my app"')
  }, 60_000)

  test('a package.json above the project that is not JSON: findings that name it, not a crash', async () => {
    const s = standIn()
    writeFileSync(join(dirname(s.project), 'package.json'), '{ not json')
    writeFileSync(join(s.project, 'package.json'), JSON.stringify({ name: 'alpha' }))
    const ran = await doctor([], s.project, s.env, s.acdevWin)
    expect(ran.code).toBe(1)
    expect(ran.stderr).not.toMatch(/^acde: /m)
    expect(line(ran.stdout, 'project')).toMatch(/^ok     project: alpha/)
    expect(line(ran.stdout, 'dependencies')).toMatch(new RegExp('^error {2}dependencies: \\S+package\\.json is not valid JSON \\(.+\\): '
      + 'acde reads it to tell which package manager the project uses$'))
    expect(fixAfter(ran.stdout, 'dependencies')).toBe('make that package.json valid JSON')
    expect(ran.stdout).toContain('acde doctor: ')
    const checked = await collect([process.execPath, CLI, 'check'], { cwd: s.project, env: env(s.env) })
    expect(checked.code).toBe(0)
    const sdk = await collect([process.execPath, CLI, 'sdk'], { cwd: s.project, env: env(s.env) })
    expect([sdk.code, sdk.stdout.trim().split('\n').at(-1)]).toEqual([0, 'run acde sdk update to add it'])
  }, 60_000)

  test('an app that waits for approval in a running acde dev: a warning that names it', async () => {
    const s = standIn()
    const dev = Bun.spawn([process.execPath, CLI, 'dev', '--acdev-win', s.acdevWin], {
      cwd: s.project, env: env({ ...s.env, FAKE_ACDERT_WAITS: '1' }), stdout: 'ignore', stderr: 'ignore',
    })
    try {
      const dir = Sessions.dir(env(s.env))
      for (let i = 0; i < 200 && Sessions.list(dir).length === 0; i++) await sleep(50)
      const ran = await doctor([], s.project, s.env, s.acdevWin)
      expect(line(ran.stdout, 'acde dev sessions')).toMatch(/^ok {5}acde dev sessions: 1 running: /)
      expect(line(ran.stdout, 'approval')).toBe(
        `warn   approval: alpha waits for approval of camera in acde dev ${dev.pid}, so its getUserMedia waits until the prompt is answered`,
      )
      expect(fixAfter(ran.stdout, 'approval')).toBe('acde allow (or acde deny): approving is the user\'s decision')
    } finally {
      dev.kill()
      await dev.exited
    }
  }, 60_000)

  test('acde dev: an acdert that exits before it is ready points at acde doctor', async () => {
    const s = standIn()
    const ran = await collect([process.execPath, CLI, 'dev', '--acdev-win', s.acdevWin], { cwd: s.project, env: env({ ...s.env, FAKE_ACDERT_FAILS: '1' }) })
    expect(ran.code).toBe(1)
    expect(ran.stderr).toContain('web layer unavailable: fake acdert has no GPU')
    expect(ran.stderr).toContain('acde: acdev-win exited (1) before it was ready; ' +
      'acde doctor checks the runtime, the GPU and this setup')
    expect(ran.stderr).toContain(`acde: ${DevSession.WINDOW_HINT}`)
  }, 60_000)

  test('acde dev and acde test --headed without a display (Linux) stop at once and point at headless', async () => {
    const s = standIn()
    const bare = env(s.env)
    delete bare['WAYLAND_DISPLAY']
    delete bare['DISPLAY']
    expect(Runtime.noDisplay(bare, 'linux')).toBe('no display here (no WAYLAND_DISPLAY or DISPLAY)')
    expect(Runtime.noDisplay({ DISPLAY: ':0' }, 'linux')).toBeNull()
    expect(Runtime.noDisplay({}, 'darwin')).toBeNull()
    expect(Runtime.noDisplay({}, 'win32')).toBeNull()
    if (process.platform !== 'linux') return
    const dev = await collect([process.execPath, CLI, 'dev', '--acdev-win', s.acdevWin], { cwd: s.project, env: bare })
    expect([dev.code, dev.stderr.trim()])
      .toEqual([1, 'acde: no display here (no WAYLAND_DISPLAY or DISPLAY): run acde dev --headless'])
    const headed = await collect([process.execPath, CLI, 'test', '--headed', '--acdev-win', s.acdevWin], { cwd: s.project, env: bare })
    expect([headed.code, headed.stderr.trim()])
      .toEqual([1, 'acde: no display here (no WAYLAND_DISPLAY or DISPLAY): run acde test without --headed'])
  }, 60_000)

  test('PATH: the acde on PATH is this one through npm\'s link, or a Windows npm shim beside its node_modules', () => {
    const prefix = tmp()
    const home = join(prefix, 'lib', 'node_modules', 'acde')
    mkdirSync(join(home, 'bin'), { recursive: true })
    writeFileSync(join(home, 'bin', 'acde-cli.js'), '')
    mkdirSync(join(prefix, 'bin'))
    if (!WINDOWS) {
      symlinkSync(join(home, 'bin', 'acde-cli.js'), join(prefix, 'bin', 'acde'))
      expect(Doctor.runs(join(prefix, 'bin', 'acde'), home)).toBe(true)
    }
    const shims = tmp()
    mkdirSync(join(shims, 'node_modules', 'acde'), { recursive: true })
    writeFileSync(join(shims, 'acde.cmd'), '')
    expect(Doctor.runs(join(shims, 'acde.cmd'), join(shims, 'node_modules', 'acde'))).toBe(true)
    expect(Doctor.runs(join(shims, 'acde.cmd'), home)).toBe(false)
    expect(Doctor.runs(join(tmp(), 'acde'), home)).toBe(false)
  })

  test('PATH and upgrade fixes follow how acde was installed: checkout, project dependency, or global', () => {
    const checkout = join(tmp(), 'acdev', 'npm')
    mkdirSync(join(checkout, 'src'), { recursive: true })
    writeFileSync(join(checkout, 'src', 'cli.ts'), '')
    expect(Doctor.pathFix(checkout, checkout)).toBe(`bun link (in ${checkout}) puts this checkout's acde on PATH`)
    expect(Doctor.upgrade('9.9.9', checkout)).toBe(`git pull in ${dirname(checkout)}`)
    const project = tmp()
    writeFileSync(join(project, 'package.json'), JSON.stringify({ devDependencies: { acde: '1.3.0' } }))
    writeFileSync(join(project, 'bun.lock'), '')
    const inProject = join(project, 'node_modules', 'acde')
    mkdirSync(inProject, { recursive: true })
    expect(Doctor.pathFix(inProject, inProject)).toBe(`acde is a dependency of ${project}: run it there as npx acde (bunx acde with bun)`)
    expect(Doctor.upgrade('9.9.9', inProject)).toBe(`in ${project}: bun add -d acde@9.9.9`)
    const global = join(tmp(), 'lib', 'node_modules', 'acde')
    mkdirSync(global, { recursive: true })
    expect(Doctor.pathFix(global, global)).toBe(`add npm's global bin directory (${WINDOWS ? 'npm prefix -g' : '$(npm prefix -g)/bin'}) to PATH`)
    expect(Doctor.upgrade('9.9.9', global)).toBe('npm install -g acde@9.9.9')
  })

  test('--online asks the npm registry (npm_config_registry, else registry.npmjs.org) for the latest acde', async () => {
    const answers: Record<string, () => Response> = {
      '/acde/latest': () => Response.json({ name: 'acde', version: '99.0.0' }),
    }
    const server = Bun.serve({ port: 0, fetch: (request) => (answers[new URL(request.url).pathname] ?? (() => new Response('no', { status: 404 })))() })
    try {
      const registry = `http://127.0.0.1:${server.port}/`
      const newer = await Doctor.latest({ npm_config_registry: registry })
      expect(newer.status).toBe('warn')
      expect(newer.summary).toBe(`acde 99.0.0 is out; this is ${Versions.acde()}`)
      expect(newer.fix).toBe(Doctor.upgrade('99.0.0'))
      answers['/acde/latest'] = () => Response.json({ name: 'acde', version: Versions.acde() })
      expect((await Doctor.latest({ npm_config_registry: registry })).summary).toBe(`acde ${Versions.acde()} is the latest release`)
      answers['/acde/latest'] = () => Response.json({ error: 'not found' })
      expect((await Doctor.latest({ npm_config_registry: registry })).summary)
        .toBe(`could not read http://127.0.0.1:${server.port}/acde/latest: it names no version (undefined)`)
    } finally {
      server.stop(true)
    }
  })

  test('acdev-vm: skipped when no package brings it, an error when given and unusable, listed like acdev-win when it runs', async () => {
    const s = standIn()
    const absent = await doctor([], s.project, s.env, s.acdevWin)
    expect(line(absent.stdout, 'acdev-vm')).toStartWith(`skip   acdev-vm: acdev-vm (VM emulation) is not installed: no @dopame/acdev-vm-${platformKey()}; `
      + 'only acde vm uses it (to add it: this acde runs from its checkout')
    const old = fakeBinary(join(tmp(), 'acdev-vm'), { said: versionLine('acdev-vm', '0.9.0', { level: API_LEVEL, min: API_LEVEL, protocol: 4 }) })
    const refused = await doctor(['--acdev-vm', old], s.project, s.env, s.acdevWin)
    expect(refused.code).toBe(1)
    expect(line(refused.stdout, 'acdev-vm')).toBe(`error  acdev-vm: acdev-vm (VM emulation) at ${old} speaks protocol 4, and acde ${Versions.acde()} speaks 1`)
    const good = fakeBinary(join(tmp(), 'acdev-vm'), { said: versionLine('acdev-vm', '0.9.0', { level: API_LEVEL, min: API_LEVEL }) })
    const listed = await doctor(['--acdev-vm', good], s.project, s.env, s.acdevWin)
    expect(line(listed.stdout, 'acdev-vm')).toBe(`ok     acdev-vm: 0.9.0, contract level ${API_LEVEL} (min ${API_LEVEL}), protocol 1, given by --acdev-vm (${good})`)
  }, 60_000)

  test('format: one line per check, a fix under it, a last line that counts', () => {
    const checks: Check[] = [
      Doctor.ok('acde', 'acde', '0.0.9'),
      Doctor.warn('skill', 'agent skill', 'not installed', 'acde skills install'),
      Doctor.error('acdert', 'acdert', 'not found', 'run the installer again'),
      Doctor.skip('contract', 'contract level', 'needs an acdert that runs'),
    ]
    expect(Doctor.format(checks, Color.palette(false))).toBe([
      'ok     acde: 0.0.9',
      'warn   agent skill: not installed',
      '       fix: acde skills install',
      'error  acdert: not found',
      '       fix: run the installer again',
      'skip   contract level: needs an acdert that runs',
      'acde doctor: 1 error, 1 warning',
    ].join('\n'))
    const coloured = Doctor.format(checks, Color.palette(true)).split('\n')
    expect(coloured[0]).toBe('\x1b[32mok    \x1b[39m acde: 0.0.9')
    expect(coloured[1]).toBe('\x1b[33mwarn  \x1b[39m agent skill: not installed')
    expect(coloured[3]).toStartWith('\x1b[1;31merror \x1b[22;39m acdert')
    expect(coloured[5]).toStartWith('\x1b[2mskip  \x1b[22m contract')
    expect(Doctor.format([checks[0]!], Color.palette(false)))
      .toBe('ok     acde: 0.0.9\nacde doctor: everything acde needs is here')
    expect(Doctor.format(checks.slice(0, 2)).split('\n').at(-1)).toBe('acde doctor: no errors, 1 warning')
    expect(Doctor.failed(checks)).toBe(true)
    expect(Doctor.failed(checks.slice(0, 2))).toBe(false)
  })

  test('format in a terminal: summaries wrap to its width, never inside a path; fix lines stay whole', () => {
    const home = '/Users/Jane Doe/Library/Application Support/acde'
    const display = 'neither WAYLAND_DISPLAY nor DISPLAY is set, so acdert app and acdert desktop cannot open a host '
      + 'window here: they would try to start a session on the screen (DRM) instead'
    const checks = [
      Doctor.warn('display', 'display', display, 'run acde dev --headless, or run it inside a graphical session'),
      Doctor.ok('acdert', 'acdert', `acdert 0.0.9 (contract level 1) at ${home}/bin/acdert (installed next to acde)`),
    ]
    const lines = Doctor.format(checks, Color.palette(false), 60).split('\n')
    expect(lines.slice(0, 5)).toEqual([
      'warn   display: neither WAYLAND_DISPLAY nor DISPLAY is set,',
      '       so acdert app and acdert desktop cannot open a host',
      '       window here: they would try to start a session on the',
      '       screen (DRM) instead',
      '       fix: run acde dev --headless, or run it inside a graphical session',
    ])
    expect(lines).toContain(`       ${home}/bin/acdert (installed`)
    const prose = lines.filter((l) => !l.includes(home) && !l.includes('fix:'))
    for (const line of prose) expect(line.length, line).toBeLessThanOrEqual(60)
  })

  test('format: not in a terminal, rows are not wrapped, ' +
    'so a path or command in a summary or fix copies whole', () => {
    const home = '/Users/Jane Doe/Library/Application Support/acde'
    const checks = [
      Doctor.warn('path', 'PATH', `acde on PATH is another one (/usr/local/bin/acdev), not this one (${home})`,
        `add ${home}/bin to PATH (the installer does that unless it is told not to)`),
      Doctor.warn('latest', 'latest release', 'acde 0.0.10 is out; this is 0.0.9', 'npm install -g acde@0.0.10'),
    ]
    expect(Doctor.format(checks, Color.palette(false), null).split('\n')).toEqual([
      `warn   PATH: acde on PATH is another one (/usr/local/bin/acdev), not this one (${home})`,
      `       fix: add ${home}/bin to PATH (the installer does that unless it is told not to)`,
      'warn   latest release: acde 0.0.10 is out; this is 0.0.9',
      '       fix: npm install -g acde@0.0.10',
      'acde doctor: no errors, 2 warnings',
    ])
  })

  test('helpers: versions compare by number; inside is about whole path segments', () => {
    expect(Versions.newer('0.0.10', '0.0.9')).toBe(true)
    expect(Versions.newer('0.0.9', '0.0.10')).toBe(false)
    expect(Versions.newer('0.0.9', '0.0.9')).toBe(false)
    expect(Versions.newer('0.1.0', '0.0.99')).toBe(true)
    expect(Versions.newer('1.3.0', '1.3.0-rc.1')).toBe(true)
    expect(Versions.newer('1.3.0-rc.2', '1.3.0-rc.10')).toBe(false)
    expect(Versions.newer('1.3.0-rc.1', '1.3.0-beta')).toBe(true)
    expect(Versions.newer('1.3.0-rc.1.1', '1.3.0-rc.1')).toBe(true)
    expect(Versions.newer('1.3.0+build.5', '1.3.0')).toBe(false)
    const root = join(tmp(), 'acdev')
    expect(Doctor.inside(join(root, 'bin', 'acdev'), root)).toBe(true)
    expect(Doctor.inside(root, root)).toBe(true)
    expect(Doctor.inside(`${root}-other`, root)).toBe(false)
    expect(Doctor.inside(join(root, '..', 'x'), root)).toBe(false)
  })
})

describe('acde doctor --fix', () => {
  const SKILL = 'install the acdev skill for the coding agents found here (acde skills install)'

  test('fixes the skill and .acde/ in .gitignore without asking, then checks again', async () => {
    const s = standIn()
    const vars: Record<string, string> = { ...s.env, ...isolated(), FAKE_ACDERT_DOCTOR: 'ok' }
    const git = spawnSync('git', ['init', '-q'], { cwd: s.project })
    const before = await doctor([], s.project, vars, s.acdevWin)
    expect(line(before.stdout, 'agent skill')).toBe('warn   agent skill: the acdev skill is not installed for any coding agent')
    const ran = await doctor(['--fix'], s.project, vars, s.acdevWin)
    expect(ran.stdout).toContain(`fixing: ${SKILL}\n`)
    expect(ran.stdout).toContain(`fixed: ${SKILL}\n`)
    expect(existsSync(join(vars['HOME']!, '.agents', 'skills', 'acdev', 'SKILL.md'))).toBe(true)
    const after = ran.stdout.slice(ran.stdout.indexOf('acde doctor: after fixing:\n'))
    expect(after).toMatch(/\nok     agent skill: current in /)
    if (git.status === 0) {
      expect(ran.stdout).toContain(`added .acde/ to ${join(s.project, '.gitignore')}\n`)
      expect(readFileSync(join(s.project, '.gitignore'), 'utf8')).toBe('.acde/\n')
      expect(line(after, 'git')).toBe('ok     git: .acde/ (the build output) is ignored')
    }
    expect(ran.code).toBe(0)
    const again = await doctor(['--fix'], s.project, vars, s.acdevWin)
    expect(again.stdout).toContain('acde doctor: nothing here it can fix; the fix lines say what to do')
    expect(again.stdout).not.toContain('after fixing')
  }, 120_000)

  test('what installs or stops something waits for --yes: without a terminal it is skipped and says so', async () => {
    const s = standIn()
    const vars: Record<string, string> = { ...s.env, ...isolated(), FAKE_ACDERT_DOCTOR: 'ok' }
    mkdirSync(join(s.project, 'local-dep'))
    writeFileSync(join(s.project, 'local-dep', 'package.json'), '{"name":"local-dep","version":"1.0.0"}')
    writeFileSync(join(s.project, 'package.json'),
      JSON.stringify({ name: 'alpha', packageManager: 'bun@1.4.4', dependencies: { 'local-dep': 'file:./local-dep' } }))
    const does = `install the project's dependencies (bun install in ${s.project})`
    const asked = await doctor(['--fix'], s.project, vars, s.acdevWin)
    expect(asked.stdout).toContain(`skipped: ${does} (it asks first: pass --yes to allow it)\n`)
    expect(existsSync(join(s.project, 'node_modules'))).toBe(false)
    const yes = await doctor(['--fix', '--yes'], s.project, vars, s.acdevWin)
    expect(yes.stdout).toContain(`fixed: ${does}\n`)
    expect(existsSync(join(s.project, 'node_modules', 'local-dep', 'package.json'))).toBe(true)
    expect(line(yes.stdout.slice(yes.stdout.indexOf('after fixing')), 'dependencies')).toMatch(/^ok     dependencies: installed with bun/)
    const refused = await doctor(['--yes'], s.project, vars, s.acdevWin)
    expect(refused.code).toBe(1)
    expect(refused.stderr).toBe('acde: doctor: --yes is for --fix (acde doctor --help)\n')
  }, 120_000)

  test('a sessions directory that is not a directory is made again', async () => {
    const s = standIn()
    const vars: Record<string, string> = { ...s.env, ...isolated(), FAKE_ACDERT_DOCTOR: 'ok' }
    const dir = Sessions.dir(env(vars))
    writeFileSync(dir, 'not a directory')
    const broken = await doctor([], s.project, vars, s.acdevWin)
    expect(broken.code).toBe(1)
    expect(line(broken.stdout, 'acde dev sessions')).toBe(`error  acde dev sessions: ${dir} is not a plain directory; remove it and run again`)
    const ran = await doctor(['--fix'], s.project, vars, s.acdevWin)
    expect(ran.stdout).toContain(`made ${dir} again\n`)
    expect(statSync(dir).isDirectory()).toBe(true)
    expect(line(ran.stdout.slice(ran.stdout.indexOf('after fixing')), 'acde dev sessions')).toBe('ok     acde dev sessions: none running')
    expect(ran.code).toBe(0)
  }, 120_000)

  test('--fix --json: one object on stdout with what was fixed; the progress goes to stderr', async () => {
    const s = standIn()
    const vars: Record<string, string> = { ...s.env, ...isolated(), FAKE_ACDERT_DOCTOR: 'ok' }
    const ran = await doctor(['--fix', '--json'], s.project, vars, s.acdevWin)
    const report = JSON.parse(ran.stdout) as { ok: boolean; fixed: { repair: Repair; result: string }[]; checks: Check[] }
    expect(report.fixed).toContainEqual(expect.objectContaining({ repair: expect.objectContaining({ action: 'skill' }), result: 'fixed' }))
    expect(report.checks.find((check) => check.id === 'skill')?.status).toBe('ok')
    expect(ran.stderr).toContain(`fixed: ${SKILL}`)
  }, 120_000)

  test('the checks say what they would fix; only problems are fixed, each once; the user may say no', async () => {
    const dir = tmp()
    const gitignore: Repair = { action: 'gitignore', target: dir, ask: false, does: 'add .acde/' }
    const asking: Repair = { action: 'gitignore', target: join(dir, 'x'), ask: true, does: 'something that asks' }
    const checks: Check[] = [
      Doctor.mend(Doctor.warn('gitignore', 'git', 'not ignored'), gitignore),
      Doctor.mend(Doctor.error('again', 'again', 'same repair'), gitignore),
      Doctor.mend(Doctor.ok('fine', 'fine', 'nothing wrong'), asking),
      Doctor.mend(Doctor.warn('ask', 'ask', 'needs asking'), asking),
      Doctor.error('gpu', 'gpu', 'no driver', 'install the driver'),
    ]
    expect(Doctor.repairs(checks)).toEqual([gitignore, asking])
    expect(JSON.parse(Doctor.json(checks)).checks[0].repair).toEqual(gitignore)
    const said: string[] = []
    const asked: string[] = []
    const fixed = await Doctor.fix(checks, {
      yes: false, output: 'capture', say: (text) => said.push(text), allowing: 'never shown',
      confirm: async (repair) => {
        asked.push(repair.does)
        return false
      },
    })
    expect(asked).toEqual(['something that asks'])
    expect(fixed.map((done) => done.result)).toEqual(['fixed', 'skipped'])
    expect(said).toEqual(['fixing: add .acde/', `added .acde/ to ${join(dir, '.gitignore')}`, 'fixed: add .acde/', 'skipped: something that asks'])
    const none: string[] = []
    expect(await Doctor.fix([checks[4]!], { yes: true, output: 'capture', say: (text) => none.push(text), confirm: null, allowing: '' }))
      .toEqual([])
    expect(none).toEqual(['acde doctor: nothing here it can fix; the fix lines say what to do'])
  })
})
