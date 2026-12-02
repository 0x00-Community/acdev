import { afterAll, describe, expect, test } from 'bun:test'
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { NativeAddons, NativeBinary } from '../../src/electron/addons.ts'
import { cleanup, tmp } from '../helpers.ts'

afterAll(cleanup)

const FIXTURES = join(import.meta.dir, '..', 'fixtures', 'addons')
const at = (name: string) => join(FIXTURES, name)

describe('native addons, judged from their binaries without loading them', () => {
  test('the format, architectures and module registration come from the symbol tables', () => {
    expect(NativeBinary.read(at('linux-x64-napi.node'))).toEqual({ format: 'elf', arch: ['x64'], abi: 'napi' })
    expect(NativeBinary.read(at('linux-arm64-abi137.node'))).toEqual({ format: 'elf', arch: ['arm64'], abi: 137 })
    expect(NativeBinary.read(at('linux-x64-legacy.node'))).toEqual({ format: 'elf', arch: ['x64'], abi: 'legacy' })
    expect(NativeBinary.read(at('win-x64-napi.node'))).toEqual({ format: 'pe', arch: ['x64'], abi: 'napi' })
    expect(NativeBinary.read(at('mac-arm64-abi137.node'))).toEqual({ format: 'mach-o', arch: ['arm64'], abi: 137 })
    expect(NativeBinary.read(at('mac-universal-legacy.node'))).toEqual({ format: 'mach-o', arch: ['x64', 'arm64'], abi: 'legacy' })
  })

  test('the registration names decide the ABI', () => {
    expect(NativeBinary.abi(['napi_register_module_v1'], [])).toBe('napi')
    expect(NativeBinary.abi([], ['napi_module_register'])).toBe('napi')
    expect(NativeBinary.abi(['node_register_module_v143'], [])).toBe(143)
    expect(NativeBinary.abi([], ['node_module_register'])).toBe('legacy')
    expect(NativeBinary.abi(['helper'], ['malloc'])).toBe('none')
  })

  test('an addon loads when it is N-API or built for the runtime ABI, on this platform and arch', () => {
    const modules = () => 137
    expect(NativeAddons.judge(at('linux-x64-napi.node'), modules, 'linux', 'x64').problem).toBeNull()
    expect(NativeAddons.judge(at('linux-x64-napi.node'), modules, 'darwin', 'x64').problem).toBe('built for Linux')
    expect(NativeAddons.judge(at('linux-x64-napi.node'), modules, 'linux', 'arm64').problem).toBe('built for x64, not arm64')
    expect(NativeAddons.judge(at('linux-arm64-abi137.node'), modules, 'linux', 'arm64').problem).toBeNull()
    expect(NativeAddons.judge(at('linux-arm64-abi137.node'), () => 147, 'linux', 'arm64').problem).toMatch(/NODE_MODULE_VERSION 137 .* 147: rebuild it/)
    expect(NativeAddons.judge(at('win-x64-napi.node'), modules, 'win32', 'x64').problem).toBeNull()
    expect(NativeAddons.judge(at('mac-universal-legacy.node'), modules, 'darwin', 'arm64').problem).toMatch(/pre-N-API way/)
    expect(NativeAddons.judge(at('napi.c'), modules, 'linux', 'x64').problem).toMatch(/^unreadable/)
  })

  test('the report reads every addon once, skipping an .asar.unpacked folder its extracted archive already holds', () => {
    const root = tmp()
    mkdirSync(join(root, 'node_modules.asar', 'x'), { recursive: true })
    mkdirSync(join(root, 'node_modules.asar.unpacked', 'x'), { recursive: true })
    mkdirSync(join(root, 'other.asar.unpacked'), { recursive: true })
    for (const dir of ['node_modules.asar/x', 'node_modules.asar.unpacked/x', 'other.asar.unpacked']) cpSync(at('linux-x64-napi.node'), join(root, dir, 'a.node'))
    writeFileSync(join(root, 'readme.node.txt'), '')
    expect(NativeAddons.find(root).map((p) => p.slice(root.length + 1))).toEqual(['node_modules.asar/x/a.node', 'other.asar.unpacked/a.node'])
  })
})
