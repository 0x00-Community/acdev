import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  Binaries, Binary, BinaryProblem, Finder, flagsOf, GuestBuilds, platformKey, row, VersionCache, type CheckOptions, type Machine,
} from '../../src/binaries/index.ts'
import { cleanup, tmp, WINDOWS } from '../helpers.ts'
import { fakeBinary, localTarget, versionLine } from './fake.ts'

afterAll(cleanup)

const KEY = platformKey()
const HERE: Machine = { platform: process.platform, arch: process.arch, rosetta: false }

function installed(opts: { project?: boolean; lock?: string } = {}): { top: string; root: string } {
  const top = realpathSync(tmp())
  const root = join(top, 'node_modules', 'acde')
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'acde', version: '1.3.0' }))
  if (opts.project) writeFileSync(join(top, 'package.json'), JSON.stringify({ name: 'app', devDependencies: { acde: '1.3.0' } }))
  if (opts.lock) writeFileSync(join(top, opts.lock), '')
  return { top, root }
}

function platformPackage(top: string, kind: string, said: string, under = ''): string {
  const dir = join(top, under, 'node_modules', '@dopame', `${kind}-${KEY}`)
  mkdirSync(join(dir, 'bin'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@dopame/${kind}-${KEY}`, version: '1.3.0' }))
  return fakeBinary(join(dir, 'bin', kind), { said })
}

function options(root: string, extra: Partial<CheckOptions> = {}): CheckOptions {
  return { root, version: '1.3.0', machine: HERE, cache: null, ...extra }
}

async function refusal(work: Promise<unknown>): Promise<BinaryProblem> {
  try {
    await work
  } catch (error) {
    if (error instanceof BinaryProblem) return error
    throw error
  }
  throw new Error('it was not refused')
}

describe('the --version line', () => {
  test('gives the name, version, contract levels, protocol and target', () => {
    expect(Binary.parse(`${versionLine('acdev-win', '1.3.0', { level: 2, min: 1 })}\n`)).toEqual({
      name: 'acdev-win', version: '1.3.0', level: 2, minLevel: 1, protocol: 1, target: localTarget(),
    })
    expect(Binary.parse('acdev 1.3.0 (contract level 1)')).toBeNull()
    expect(Binary.parse('')).toBeNull()
  })

  test('the target is compared by OS and architecture, so gnu and musl builds are both Linux', () => {
    expect(Binary.targetOf('x86_64-unknown-linux-musl')).toEqual({ platform: 'linux', arch: 'x64' })
    expect(Binary.targetOf('aarch64-unknown-linux-gnu')).toEqual({ platform: 'linux', arch: 'arm64' })
    expect(Binary.targetOf('aarch64-apple-darwin')).toEqual({ platform: 'darwin', arch: 'arm64' })
    expect(Binary.targetOf('x86_64-pc-windows-msvc')).toEqual({ platform: 'win32', arch: 'x64' })
    expect(Binary.targetOf('riscv64gc-unknown-linux-gnu')).toBeNull()
  })
})

describe('finding a binary', () => {
  test('an argument comes first, resolved against the working directory', () => {
    const { top, root } = installed()
    platformPackage(top, 'acdev-win', versionLine('acdev-win'))
    expect(Finder.find('acdev-win', 'bin/mine', { root, version: '1.3.0', cwd: '/work' }))
      .toEqual({ kind: 'acdev-win', path: join('/work', 'bin/mine'), source: 'argument', from: '--acdev-win' })
  })

  test.skipIf(WINDOWS)('else the platform package next to acde; the two kinds are looked up apart', () => {
    const { top, root } = installed()
    const win = platformPackage(top, 'acdev-win', versionLine('acdev-win'))
    expect(Finder.find('acdev-win', undefined, { root, version: '1.3.0' }))
      .toEqual({ kind: 'acdev-win', path: win, source: 'package', from: `@dopame/acdev-win-${KEY}` })
    const vm = Finder.find('acdev-vm', undefined, { root, version: '1.3.0' })
    expect(vm.path).toBeNull()
    expect((vm as { reason: string }).reason).toBe(`acdev-vm (VM emulation) is not installed: no @dopame/acdev-vm-${KEY}`)
  })

  test.skipIf(WINDOWS)('a VM platform package nested under @dopame/acdev-vm (a global npm install) is found through it', () => {
    const { top, root } = installed()
    const umbrella = join(top, 'node_modules', '@dopame', 'acdev-vm')
    mkdirSync(umbrella, { recursive: true })
    writeFileSync(join(umbrella, 'package.json'), JSON.stringify({ name: '@dopame/acdev-vm', version: '1.3.0' }))
    const vm = platformPackage(umbrella, 'acdev-vm', versionLine('acdev-vm'))
    expect(Finder.find('acdev-vm', undefined, { root, version: '1.3.0' }).path).toBe(vm)
  })

  test('the fix installs only the missing kind, the way acde itself was installed', () => {
    const global = installed()
    expect(Finder.install('acdev-vm', { root: global.root, version: '1.3.0' }))
      .toBe('install it next to acde: npm install -g acde@1.3.0 @dopame/acdev-vm@1.3.0')
    expect(Finder.install('acdev-win', { root: global.root, version: '1.3.0' }))
      .toBe(`install it next to acde: npm install -g acde@1.3.0 @dopame/acdev-win-${KEY}@1.3.0`)
    const npm = installed({ project: true, lock: 'package-lock.json' })
    expect(Finder.install('acdev-vm', { root: npm.root, version: '1.3.0' }))
      .toBe(`install it into ${npm.top}: npm install -D @dopame/acdev-vm@1.3.0`)
    const bun = installed({ project: true, lock: 'bun.lock' })
    expect(Finder.install('acdev-win', { root: bun.root, version: '1.3.0' }))
      .toBe(`install it into ${bun.top}: bun add -d @dopame/acdev-win-${KEY}@1.3.0`)
    const pnpm = installed({ project: true, lock: 'pnpm-lock.yaml' })
    expect(Finder.install('acdev-vm', { root: pnpm.root, version: '1.3.0' })).toEndWith(': pnpm add -D @dopame/acdev-vm@1.3.0')
    const npx = join(tmp(), '_npx', 'abc123')
    mkdirSync(join(npx, 'node_modules', 'acde'), { recursive: true })
    writeFileSync(join(npx, 'package.json'), JSON.stringify({ dependencies: { acde: '1.3.0' } }))
    expect(Finder.install('acdev-vm', { root: join(npx, 'node_modules', 'acde'), version: '1.3.0' }))
      .toBe('install it next to acde: npm install -g acde@1.3.0 @dopame/acdev-vm@1.3.0')
    const checkout = join(import.meta.dir, '../..')
    expect(Finder.install('acdev-win', { root: checkout, version: '1.3.0' }))
      .toStartWith('this acde runs from its checkout, which has no packages: pass --acdev-win <path of an acdev-win build>')
    expect(Finder.find('acdev-win', undefined, { root: global.root, version: '1.3.0', key: 'freebsd-x64' })).toMatchObject({
      path: null, reason: 'acdev-win (window emulation) has no package for freebsd-x64',
      fix: 'pass --acdev-win <path> with an acdev-win built for this machine',
    })
  })
})

describe.skipIf(WINDOWS)('checking a binary before it starts', () => {
  test('a binary that matches is described by its version line', async () => {
    const { top, root } = installed()
    const path = platformPackage(top, 'acdev-win', versionLine('acdev-win', '1.3.0', { level: 2, min: 1 }))
    const found = await Binaries.require('acdev-win', undefined, options(root))
    expect(found).toMatchObject({ path, source: 'package', version: '1.3.0', level: 2, minLevel: 1, protocol: 1, target: localTarget() })
  })

  test('from a package the version must be acde\'s exactly; given by argument any version speaking the protocol runs', async () => {
    const { top, root } = installed()
    platformPackage(top, 'acdev-win', versionLine('acdev-win', '1.2.9'))
    const old = await refusal(Binaries.require('acdev-win', undefined, options(root)))
    expect(old.message).toEndWith(`is 1.2.9, and acde 1.3.0 runs acdev-win 1.3.0 only: install it next to acde: `
      + `npm install -g acde@1.3.0 @dopame/acdev-win-${KEY}@1.3.0`)
    const mine = fakeBinary(join(tmp(), 'acdev-win'), { said: versionLine('acdev-win', '1.4.0-dev') })
    expect((await Binaries.require('acdev-win', mine, options(root))).version).toBe('1.4.0-dev')
    const other = fakeBinary(join(tmp(), 'acdev-win'), { said: versionLine('acdev-win', '1.3.0', { protocol: 2 }) })
    expect((await refusal(Binaries.require('acdev-win', other, options(root)))).message).toBe(
      `acdev-win (window emulation) at ${other} speaks protocol 2, and acde 1.3.0 speaks 1: change the --acdev-win argument, `
        + 'or use acdev-win 1.3.0',
    )
  })

  test('each way a binary cannot be used has one reason and one fix', async () => {
    const { root } = installed()
    const at = (name: string) => join(tmp(), name)
    const cases: [string, () => Promise<unknown>, string][] = []
    const gone = at('gone')
    cases.push([gone, () => Binaries.require('acdev-win', gone, options(root)), `--acdev-win ${gone}: no such file: pass the path of an acdev-win binary`])
    const plain = at('acdev-win')
    writeFileSync(plain, '#!/bin/sh\n')
    chmodSync(plain, 0o644)
    cases.push([plain, () => Binaries.require('acdev-win', plain, options(root)), `acdev-win (window emulation) at ${plain} is not executable: chmod +x ${plain}`])
    const broken = fakeBinary(at('acdev-win'), { code: 127, stderr: 'acdev-win: error while loading shared libraries: libvulkan.so.1: cannot open shared object file' })
    cases.push([broken, () => Binaries.require('acdev-win', broken, options(root)), `acdev-win (window emulation) at ${broken} does not start: --version exited `
      + 'with code 127: acdev-win: error while loading shared libraries: libvulkan.so.1: cannot open shared object file: install the system library named above'])
    const slow = fakeBinary(at('acdev-win'), { sleepMs: 5_000, said: versionLine('acdev-win') })
    cases.push([slow, () => Binaries.require('acdev-win', slow, options(root, { timeout: 300 })), `acdev-win (window emulation) at ${slow} did not answer `
      + '--version within 0.3 s: change the --acdev-win argument, or restart the machine if it hangs'])
    const older = fakeBinary(at('acdev-win'), { said: 'acdev 1.3.0 (contract level 1)' })
    cases.push([older, () => Binaries.require('acdev-win', older, options(root)), `acdev-win (window emulation) at ${older}: --version says "acdev 1.3.0 `
      + '(contract level 1)", not an acdev-win version line (an older or another program): change the --acdev-win argument, or use acdev-win 1.3.0'])
    const vm = fakeBinary(at('acdev-vm'), { said: versionLine('acdev-vm') })
    cases.push([vm, () => Binaries.require('acdev-win', vm, options(root)), `acdev-win (window emulation) at ${vm} is acdev-vm, not acdev-win: `
      + 'change the --acdev-win argument, or pass an acdev-win binary'])
    const foreign = fakeBinary(at('acdev-win'), { said: versionLine('acdev-win', '1.3.0', { target: 'riscv64gc-unknown-linux-gnu' }) })
    cases.push([foreign, () => Binaries.require('acdev-win', foreign, options(root)), `acdev-win (window emulation) at ${foreign} is built for `
      + `riscv64gc-unknown-linux-gnu, not for this machine (${process.platform}-${process.arch}): change the --acdev-win argument, or use the `
      + `acdev-win built for ${process.platform}-${process.arch}`])
    for (const [, work, message] of cases) expect((await refusal(work())).message).toBe(message)
  })

  test('on Apple silicon with Node.js under Rosetta, an x64 package is refused; an x64 binary given by argument may run', async () => {
    const { top, root } = installed()
    const rosetta: Machine = { platform: 'darwin', arch: 'x64', rosetta: true }
    const x64 = versionLine('acdev-win', '1.3.0', { target: 'x86_64-apple-darwin' })
    const pkg = join(top, 'node_modules', '@dopame', 'acdev-win-darwin-x64')
    mkdirSync(join(pkg, 'bin'), { recursive: true })
    writeFileSync(join(pkg, 'package.json'), '{}')
    fakeBinary(join(pkg, 'bin', 'acdev-win'), { said: x64 })
    const refused = await refusal(Binaries.require('acdev-win', undefined, options(root, { machine: rosetta, key: 'darwin-x64' })))
    expect(refused.fix).toBe('use a Node.js for arm64 (this one runs under Rosetta, so npm installed the x64 package), then install again')
    const mine = fakeBinary(join(tmp(), 'acdev-win'), { said: x64 })
    expect((await Binaries.require('acdev-win', mine, options(root, { machine: rosetta }))).target).toBe('x86_64-apple-darwin')
  })

  test('the --version line is asked once per binary: by path, modification time and size; a failure is not kept', async () => {
    const { root } = installed()
    const log = join(tmp(), 'calls')
    const path = fakeBinary(join(tmp(), 'acdev-win'), { said: versionLine('acdev-win'), log })
    const cache = new VersionCache(join(tmp(), 'cache', 'binaries.json'))
    const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0)
    await Binaries.require('acdev-win', path, options(root, { cache }))
    await Binaries.require('acdev-win', path, options(root, { cache }))
    expect(calls()).toBe(1)
    const later = new Date(Date.now() + 5_000)
    utimesSync(path, later, later)
    await Binaries.require('acdev-win', path, options(root, { cache }))
    expect(calls()).toBe(2)
    const failing = fakeBinary(join(tmp(), 'acdev-win'), { code: 1, log })
    await refusal(Binaries.require('acdev-win', failing, options(root, { cache })))
    await refusal(Binaries.require('acdev-win', failing, options(root, { cache })))
    expect(calls()).toBe(4)
    const kept = JSON.parse(readFileSync(cache.file, 'utf8')) as Record<string, unknown>
    expect(Object.keys(kept)).toEqual([path])
  })

  test('a cached line is still held to the rules: a package of another version is refused after acde is upgraded', async () => {
    const { top, root } = installed()
    platformPackage(top, 'acdev-win', versionLine('acdev-win', '1.3.0'))
    const cache = new VersionCache(join(tmp(), 'binaries.json'))
    await Binaries.require('acdev-win', undefined, options(root, { cache }))
    const refused = await refusal(Binaries.require('acdev-win', undefined, options(root, { cache, version: '1.3.1' })))
    expect(refused.reason).toEndWith('is 1.3.0, and acde 1.3.1 runs acdev-win 1.3.1 only')
  })
})

describe('the acdev-vm guest build', () => {
  const host = { path: '/opt/acdev-vm', version: '1.3.0' }
  const guest = (dir: string, name: string, said: string | null) => {
    const path = join(dir, name)
    const filler = Buffer.alloc(4096, 0x7f)
    writeFileSync(path, said === null ? filler : Buffer.concat([filler, Buffer.from(said), Buffer.alloc(16), filler]))
    return path
  }
  const musl = (arch: string, version = '1.3.0', protocol = 1) => versionLine('acdev-vm', version, { target: `${arch}-unknown-linux-musl`, protocol })

  test('its version line is read from the file, a static string the host cannot run', () => {
    const dir = tmp()
    expect(GuestBuilds.stamp(readFileSync(guest(dir, 'x', musl('x86_64'))))).toEqual({
      name: 'acdev-vm', version: '1.3.0', level: 1, minLevel: 1, protocol: 1, target: 'x86_64-unknown-linux-musl',
    })
    expect(GuestBuilds.stamp(readFileSync(guest(dir, 'none', null)))).toBeNull()
  })

  test.skipIf(WINDOWS)('--guest comes first; else the guest package next to acde', () => {
    const { root } = installed()
    expect(GuestBuilds.find('x86_64', 'g/acdev-vm', { root, version: '1.3.0', cwd: '/work' }))
      .toEqual({ arch: 'x86_64', path: join('/work', 'g/acdev-vm'), source: 'argument', from: '--guest' })
    expect(() => GuestBuilds.find('x86_64', '', { root, version: '1.3.0' })).toThrow('--guest needs the path of an acdev-vm guest build')
    expect(() => GuestBuilds.find('x86_64', undefined, { root, version: '1.3.0' }))
      .toThrow('the acdev-vm guest build for x86_64 is not installed: no @dopame/acdev-vm-guest')
    const next = installed()
    const flat = join(next.top, 'node_modules', '@dopame', 'acdev-vm-guest')
    mkdirSync(flat, { recursive: true })
    writeFileSync(join(flat, 'package.json'), JSON.stringify({ name: '@dopame/acdev-vm-guest', version: '1.3.0' }))
    expect(GuestBuilds.find('aarch64', undefined, { root: next.root, version: '1.3.0' }))
      .toEqual({ arch: 'aarch64', path: join(flat, 'bin', 'acdev-vm-aarch64'), source: 'package', from: '@dopame/acdev-vm-guest' })
  })

  test.skipIf(WINDOWS)('a guest package nested under @dopame/acdev-vm (a global npm install) is found through it', () => {
    const { top, root } = installed()
    const umbrella = join(top, 'node_modules', '@dopame', 'acdev-vm')
    const nested = join(umbrella, 'node_modules', '@dopame', 'acdev-vm-guest')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(umbrella, 'package.json'), JSON.stringify({ name: '@dopame/acdev-vm', version: '1.3.0' }))
    writeFileSync(join(nested, 'package.json'), JSON.stringify({ name: '@dopame/acdev-vm-guest', version: '1.3.0' }))
    expect(GuestBuilds.find('aarch64', undefined, { root, version: '1.3.0' }))
      .toEqual({ arch: 'aarch64', path: join(nested, 'bin', 'acdev-vm-aarch64'), source: 'package', from: '@dopame/acdev-vm-guest' })
  })

  test('from the checkout the fix says how to build it', () => {
    const checkout = join(import.meta.dir, '../..')
    expect(() => GuestBuilds.find('aarch64', undefined, { root: checkout, version: '1.3.0' }))
      .toThrow('cd crates/acdev-vm && cargo build --release --target aarch64-unknown-linux-musl')
  })

  test('only a build for this guest, of this protocol and of the host acdev-vm\'s version goes in', async () => {
    const dir = tmp()
    const lookup = { root: installed().root, version: '1.3.0' }
    const found = (path: string, arch: 'x86_64' | 'aarch64' = 'x86_64') => ({ arch, path, source: 'argument' as const, from: '--guest' })
    const good = GuestBuilds.check(found(guest(dir, 'good', musl('x86_64'))), host, lookup)
    expect(good.said).toBe(musl('x86_64'))
    expect(good.version).toBe('1.3.0')
    const why = async (path: string, arch: 'x86_64' | 'aarch64' = 'x86_64') => refusal(Promise.resolve().then(() => GuestBuilds.check(found(path, arch), host, lookup)))
    expect((await why(join(dir, 'missing'))).reason).toBe(`--guest ${join(dir, 'missing')}: no such file`)
    expect((await why(dir)).reason).toBe(`the acdev-vm guest build at ${dir} is not a file`)
    expect((await why(guest(dir, 'plain', null))).reason).toEndWith('carries no acdev-vm version line (an older or another program)')
    expect((await why(guest(dir, 'arm', musl('aarch64')))).reason).toEndWith('is built for aarch64-unknown-linux-musl, and the x86_64 guest needs x86_64-unknown-linux-musl')
    expect((await why(guest(dir, 'gnu', versionLine('acdev-vm', '1.3.0', { target: 'aarch64-unknown-linux-gnu' })), 'aarch64')).reason)
      .toEndWith('and the aarch64 guest needs aarch64-unknown-linux-musl')
    expect((await why(guest(dir, 'p2', musl('x86_64', '1.3.0', 2)))).reason).toEndWith('speaks protocol 2, and acde 1.3.0 speaks 1')
    const old = await why(guest(dir, 'old', musl('x86_64', '1.2.0')))
    expect(old.reason).toEndWith('is acdev-vm 1.2.0, and the host\'s acdev-vm (/opt/acdev-vm) is 1.3.0: acde puts only the guest build of the same version into the guest')
    expect(old.fix).toStartWith('change the --guest argument; cd crates/acdev-vm && cargo build')
  })
})

describe('the table of which binary a command starts', () => {
  test('one row per command: dev and test start acdev-win first, mcp and vm start theirs later, doctor probes both', () => {
    expect(row('dev')).toEqual({ uses: ['acdev-win'], how: 'starts' })
    expect(row('test')).toEqual({ uses: ['acdev-win'], how: 'starts' })
    expect(row('test', new Map([['vm', '']]))).toEqual({ uses: ['acdev-vm'], how: 'talks' })
    expect(row('mcp')).toEqual({ uses: ['acdev-win'], how: 'later' })
    expect(row('vm')).toEqual({ uses: ['acdev-vm'], how: 'later' })
    expect(row('doctor')).toEqual({ uses: ['acdev-win', 'acdev-vm'], how: 'probes' })
    for (const name of ['new', 'check', 'build', 'sdk', 'help', 'version']) expect(row(name)).toEqual({ uses: [], how: 'none' })
    expect(row('eval')).toEqual({ uses: ['acdev-win'], how: 'talks' })
    expect(flagsOf('dev')).toEqual(['acdev-win'])
    expect(flagsOf('test')).toEqual(['acdev-win'])
    expect(flagsOf('vm')).toEqual(['acdev-vm'])
    expect(flagsOf('doctor')).toEqual(['acdev-win', 'acdev-vm'])
    expect(flagsOf('build')).toEqual([])
    expect(flagsOf('eval')).toEqual([])
    expect(() => row('nope')).toThrow('acde has no row for "nope" in its binary table')
    expect(() => row('toString')).toThrow('acde has no row for "toString" in its binary table')
  })
})
