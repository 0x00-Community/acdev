import { describe, expect, test } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { Serve, type NotReady, type Ready } from '../../src/session/serve.ts'
import { skipping, tmp } from '../helpers.ts'

const REPO = join(import.meta.dir, '../../..')
const RUNTIME = process.env['ACDEV_RUNTIME'] ?? ''
const WANTED = process.env['ACDEV_HOST_E2E'] === '1'
const skip = skipping(!WANTED || !RUNTIME, 'host e2e: set ACDEV_HOST_E2E=1 and ACDEV_RUNTIME to a real acdev-win (bun run test:host)')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return name.endsWith('.rs') ? [path] : []
  })
}

function untested(text: string): string {
  const at = text.search(/^#\[cfg\(test\)\]\r?\n(?:#\[[^\n]*\]\r?\n)*mod /m)
  return at < 0 ? text : text.slice(0, at)
}

describe('acdev-win reads no variable of ours', () => {
  test('the binary\'s own code (src/, crates/hostwin) names no ACDE_* / ACDEV_* variable outside its tests', () => {
    const files = [...sources(join(REPO, 'src')), ...sources(join(REPO, 'crates', 'hostwin', 'src'))]
    expect(files.length).toBeGreaterThan(20)
    const named = files.flatMap((file) =>
      [...untested(readFileSync(file, 'utf8')).matchAll(/"ACDEV?_[A-Z0-9_]*/g)].map((m) => `${file.slice(REPO.length + 1)}: ${m[0]}"`))
    expect(named).toEqual([])
  })

  test('acde dev hands the runtime no variable of ours: its settings are arguments, the environment is left out', () => {
    const env = { HOME: '/home/me', PATH: '/bin', ACDE_PATH: '/a', ACDE_SIZE: '1280x800', ACDE_STORAGE: '', ACDEV_RUNTIME: '/x', ACDE_DEV: '/elsewhere' }
    expect(Serve.env(env)).toEqual({ HOME: '/home/me', PATH: '/bin' })
    const settings = ['--package-dir', '/a', '--size', '1280x800', '--memory-storage', '--hud']
    const argv = Serve.args({ target: { kind: 'app', id: 'notes' }, packageDirs: ['/built'], settings, dev: '/dev.sock', headless: true })
    expect(argv).toEqual(['serve', '--control-fd', '3', '--app', 'notes', '--package-dir', '/built', '--package-dir', '/a',
      '--size', '1280x800', '--memory-storage', '--hud', '--headless', '--dev', '/dev.sock'])
    expect(Serve.args({ target: null, headless: true })).toEqual(['serve', '--control-fd', '3', '--headless'])
  })
})

function serve(args: readonly string[], env: NodeJS.ProcessEnv): Promise<{ said: Ready | NotReady | null; stop: () => Promise<number | null> }> {
  const child = spawn(RUNTIME, ['serve', '--control-fd', '3', ...args], { env, stdio: ['ignore', 'ignore', 'pipe', 'pipe'] })
  child.stderr!.resume()
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)))
  const stop = () => {
    child.kill('SIGTERM')
    return exited
  }
  return Serve.ready(child.stdio[3] as Readable).then((said) => ({ said, stop }))
}

describe.skipIf(skip)('acdev-win against the real binary', () => {
  test('--help lists only serve and --version; --version is one line with the contract, protocol and target', () => {
    const help = spawnSync(RUNTIME, ['--help'], { encoding: 'utf8' })
    expect(help.status).toBe(0)
    expect(help.stdout.trim().split('\n').map((line) => line.trim().split(' ').slice(0, 2).join(' ')))
      .toEqual(['usage: acdev-win', 'acdev-win --version'])
    expect(help.stdout).toContain('acdev-win serve ')
    const version = spawnSync(RUNTIME, ['--version'], { encoding: 'utf8' })
    expect(version.stdout).toMatch(/^acdev-win \S+ \(contract level \d+, min level \d+, protocol 1, target \S+\)\n$/)
    for (const gone of ['app', 'desktop', 'doctor', 'run', 'open', 'desktops', 'sessions', 'applications']) {
      const ran = spawnSync(RUNTIME, [gone], { encoding: 'utf8' })
      expect(ran.status).toBe(2)
      expect(ran.stderr).toStartWith(`acdev-win: unknown command ${gone}\n`)
    }
  }, 60_000)

  test('a headless serve says it is ready on the control descriptor, whatever our variables in its environment say', async () => {
    const home = tmp()
    const poison = join(home, 'poison.sock')
    const env: NodeJS.ProcessEnv = {
      ...process.env, ACDE_HEADLESS: '0', ACDE_SIZE: '111x111', ACDE_SCALE: '3', ACDE_DEV: poison, ACDE_PATH: '/nonexistent',
      ACDE_STORAGE: '/nonexistent', ACDE_MANAGER_FD: '99', ACDEV_JS_DIR: '/nonexistent', ACDE_GPU_ALLOW_CPU: '1', ACDE_HOST_FAULT: 'panic',
    }
    const { said, stop } = await serve(['--headless', '--size', '800x600'], env)
    try {
      expect(said?.ready).toBe(true)
      const ready = said as Ready
      expect(ready.headless).toBe(true)
      expect(ready.screen).toEqual({ width: 800, height: 600, scale: 1 })
      expect(ready.dev).toBeNull()
      expect(ready.cdp).toBeNull()
      expect(ready.protocol).toBe(1)
      expect(ready.gpu.name).not.toBe('')
      expect(ready.gpu.cpu).toBe(ready.gpu.type === 'Cpu')
      expect(['WebGPU features', 'no optional features', "vello's minimum limits"]).toContain(ready.gpu.tier!)
      expect(ready.gpu.renderer?.computeShaders).toBe(true)
      expect(ready.gpu.renderer?.storageBuffersPerStage).toBeGreaterThanOrEqual(8)
      expect(ready.gpu.renderer?.workgroupInvocations).toBeGreaterThanOrEqual(256)
      expect(existsSync(poison)).toBe(false)
    } finally {
      await stop()
    }
  }, 60_000)

  test('with --dev the line names the endpoint it already listens on and the CDP port', async () => {
    const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\acdev-win-test-${process.pid}` : join(tmp(), 'dev.sock')
    const { said, stop } = await serve(['--headless', '--dev', endpoint], Serve.env(process.env))
    try {
      const ready = said as Ready
      expect(ready.ready).toBe(true)
      expect(ready.dev).toBe(endpoint)
      expect(ready.cdp).toBeGreaterThan(0)
      if (process.platform !== 'win32') expect(statSync(endpoint).mode & 0o777).toBe(0o600)
    } finally {
      await stop()
    }
  }, 60_000)

  test('a setting serve refuses is one line of reason, exit 2, and no ready line', async () => {
    const { said, stop } = await serve(['--scale', '9'], Serve.env(process.env))
    expect(said).toBeNull()
    expect(await stop()).toBe(2)
  }, 60_000)
})
