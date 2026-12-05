import { describe, expect, test } from 'bun:test'
import { join, resolve } from 'node:path'
import { RetiredEnv } from '../../src/env/retired.ts'
import { Settings } from '../../src/session/settings.ts'

const given = (flags: Record<string, string>, lists: Record<string, string[]> = {}) =>
  ({ flags: new Map(Object.entries(flags)), lists: new Map(Object.entries(lists)) })

describe('the runtime settings of acde dev', () => {
  test('become acdev-win serve arguments of the same name, in the table\'s order; folders are made absolute', () => {
    const cwd = resolve('/work/app')
    const argv = Settings.argv('dev', Settings.RUNTIME, given(
      { hud: '', size: '1280x800', 'profile-dir': 'out/profiles', 'package-dir': 'last', 'memory-storage': '' },
      { 'package-dir': ['one', resolve('/elsewhere/two')] },
    ), cwd)
    expect(argv).toEqual([
      '--package-dir', join(cwd, 'one'), '--package-dir', resolve('/elsewhere/two'), '--size', '1280x800', '--memory-storage', '--hud',
      '--profile-dir', join(cwd, 'out', 'profiles'),
    ])
    expect(Settings.argv('dev', Settings.RUNTIME, given({}))).toEqual([])
  })

  test('a value acdev-win would refuse is refused here, naming the argument and what it takes', () => {
    const refused = (flags: Record<string, string>) => () => Settings.argv('dev', Settings.RUNTIME, given(flags))
    expect(refused({ scale: '4.5' })).toThrow('dev: --scale 4.5: a scale from 0.5 to 4 (acde dev --help)')
    expect(refused({ scale: '' })).toThrow('dev: --scale : N, not empty (acde dev --help)')
    expect(refused({ 'frame-style': 'linux' })).toThrow('dev: --frame-style linux: mac or windows (acde dev --help)')
    expect(refused({ 'canvas-max-commands': '1.5' })).toThrow('dev: --canvas-max-commands 1.5: a whole number (acde dev --help)')
    expect(refused({ 'web-fps': '0' })).toThrow('dev: --web-fps 0: more than 0 (acde dev --help)')
    expect(refused({ 'profile-seconds': '0' })).toThrow('dev: --profile-seconds 0: a whole number above 0 (acde dev --help)')
    expect(refused({ storage: 'x', 'memory-storage': '' })).toThrow('dev: --storage or --memory-storage, not both (acde dev --help)')
  })

  test('the flags, switches and repeated ones the command line declares come from the same table', () => {
    expect(Settings.repeats(Settings.RUNTIME)).toEqual(['package-dir'])
    expect(Settings.switches(Settings.RUNTIME)).toContain('fake-capture')
    expect(Settings.flags(Settings.RUNTIME)).toContain('color-scheme')
    expect(Settings.flags(Settings.RUNTIME)).not.toContain('gpu-allow-cpu')
    expect(Settings.usage(Settings.RUNTIME.find((s) => s.flag === 'size')!)).toBe('--size WxH')
  })

  test('acde test takes all but what every test session fixes (its size, color scheme and empty storage)', () => {
    expect(Settings.TEST.map((s) => s.flag)).toEqual(
      Settings.RUNTIME.map((s) => s.flag).filter((flag) => !['size', 'color-scheme', 'storage', 'memory-storage'].includes(flag)))
    expect(() => Settings.argv('test', Settings.TEST, given({ 'web-fps': 'x' }))).toThrow('test: --web-fps x: more than 0 (acde test --help)')
  })
})

describe('the build settings', () => {
  test('--bundler and --load-addons become build options, and the same arguments for the acde dev a test or mcp starts', () => {
    expect(Settings.building('build', given({ bundler: 'vite', 'load-addons': '' }))).toEqual({ bundler: 'vite', loadAddons: true })
    expect(Settings.building('build', given({}))).toEqual({})
    expect(Settings.argv('test', Settings.BUILD, given({ bundler: 'bun', 'load-addons': '' }))).toEqual(['--bundler', 'bun', '--load-addons'])
    expect(() => Settings.building('install', given({ bundler: 'webpack' }))).toThrow('install: --bundler webpack: vite or bun (acde install --help)')
  })
})

describe('retired environment variables', () => {
  test('one set for a command that used to read it is a warning naming the argument; other commands say nothing', () => {
    expect(RetiredEnv.warnings('dev', { ACDE_CAPTURE: 'fake', ACDE_STORAGE: '', HOME: '/home/me' })).toEqual([
      'ACDE_STORAGE is set, but acde no longer reads it: pass --storage DIR, or --memory-storage for what the empty value did '
        + '(acde dev --help)',
      'ACDE_CAPTURE is set, but acde no longer reads it: pass --fake-capture (acde dev --help)',
    ])
    expect(RetiredEnv.warnings('webs', { ACDE_CAPTURE: 'fake' })).toEqual([])
    expect(RetiredEnv.warnings('dev', {})).toEqual([])
  })

  test('acde test and acde mcp warn too, except for what acde test fixes itself', () => {
    const env = { ACDE_HUD: '1', ACDE_SIZE: '800x600', ACDE_HEADLESS: '1' }
    expect(RetiredEnv.warnings('test', env)).toEqual(['ACDE_HUD is set, but acde no longer reads it: pass --hud (acde test --help)'])
    expect(RetiredEnv.warnings('mcp', env)).toEqual([
      'ACDE_HEADLESS is set, but acde no longer reads it: give the start tool headless: true (acde mcp --help)',
      'ACDE_SIZE is set, but acde no longer reads it: pass --size WxH (acde mcp --help)',
      'ACDE_HUD is set, but acde no longer reads it: pass --hud (acde mcp --help)',
    ])
  })
})
