import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { NativeBinary } from '../../src/electron/addons.ts'
import { Unpackaged } from '../../src/build/unpackaged.ts'
import { cleanup, collect, env, tmp } from '../helpers.ts'

const CLI = join(import.meta.dir, '../../src/cli.ts')

afterAll(cleanup)

function cli(args: string[], cwd: string) {
  return collect([process.execPath, CLI, ...args], { cwd, env: env({}) })
}

function write(file: string, data: string | Buffer): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data)
}

function elf(tag: string): Buffer {
  return Buffer.concat([Buffer.from('\x7fELF\x02\x01\x01\x00', 'latin1'), Buffer.from(tag.padEnd(64, '.'))])
}

function page(dir: string, config: Record<string, unknown> = { type: 'app', id: 'clip' }): void {
  write(join(dir, 'package.json'), '{"name": "clip"}')
  write(join(dir, 'index.html'), '<!doctype html><title>clip</title>')
  write(join(dir, 'acde.config.jsonc'), JSON.stringify(config))
}

describe('native programs the package leaves out', () => {
  test('vendor/ binaries: the build stays green and warns, naming them and how to package them', async () => {
    const dir = tmp()
    page(dir)
    write(join(dir, 'vendor/ffmpeg/ffmpeg'), elf('ffmpeg'))
    write(join(dir, 'vendor/ffmpeg/ffprobe'), elf('ffprobe'))
    write(join(dir, 'vendor/ffmpeg/README.txt'), 'how to update')
    const built = await cli(['build', '--out', join(tmp(), 'out')], dir)
    expect(built.code).toBe(0)
    expect(built.stderr).toContain('warning: vendor/: 2 native programs are not in the package (vendor/ffmpeg/ffmpeg, vendor/ffmpeg/ffprobe)')
    expect(built.stderr).toContain('backend.files')
    expect(built.stderr).toContain('public/')
    expect(built.stderr).not.toContain('README')
  })

  test('the same programs under public/, or in backend.files, are in the package and say nothing', async () => {
    const served = tmp()
    page(served)
    write(join(served, 'public/bin/ffmpeg'), elf('ffmpeg'))
    const one = await cli(['build', '--out', join(tmp(), 'out')], served)
    expect(one.code).toBe(0)
    expect(one.stderr).toBe('')
    const listed = tmp()
    page(listed, { type: 'app', id: 'clip', backend: { files: ['vendor/ffmpeg'] } })
    write(join(listed, 'server.ts'), 'export default { fetch: () => new Response("ok") }\n')
    write(join(listed, 'vendor/ffmpeg/ffmpeg'), elf('ffmpeg'))
    const two = await cli(['build', '--out', join(tmp(), 'out')], listed)
    expect(two.code).toBe(0)
    expect(two.stderr).toBe('')
  })

  test('programs in node_modules, dot folders and the build output are not looked at', async () => {
    const dir = tmp()
    page(dir)
    write(join(dir, 'node_modules/tool/bin/tool'), elf('tool'))
    write(join(dir, '.cache/tool'), elf('cached'))
    write(join(dir, 'pkg-out/web/stale'), elf('stale'))
    const built = await cli(['build', '--out', join(dir, 'pkg-out')], dir)
    expect(built.code).toBe(0)
    expect(built.stderr).toBe('')
  })

  test('a long list is cut short, one line for each top folder', () => {
    const dir = tmp()
    const out = tmp()
    for (const name of ['a', 'b', 'c', 'd', 'e']) write(join(dir, 'tools', name), elf(name))
    write(join(dir, 'helper.exe'), Buffer.concat([Buffer.from('MZ'), Buffer.alloc(62)]))
    const warnings = Unpackaged.find(dir, out)
    expect(warnings).toHaveLength(2)
    expect(warnings[0]).toStartWith('helper.exe: a native program is not in the package')
    expect(warnings[1]).toStartWith('tools/: 5 native programs are not in the package (tools/a, tools/b, tools/c and 2 more)')
  })

  test('a walk that reaches its limit says nothing, rather than miss copies it did not reach', () => {
    const dir = tmp()
    const out = tmp()
    write(join(dir, 'vendor/tool'), elf('tool'))
    write(join(out, 'backend/a.txt'), 'a')
    write(join(out, 'backend/b.txt'), 'b')
    write(join(out, 'backend/vendor/tool'), elf('tool'))
    expect(Unpackaged.find(dir, out)).toEqual([])
    expect(Unpackaged.find(dir, out, [], 2)).toEqual([])
    write(join(dir, 'vendor/other'), elf('other'))
    expect(Unpackaged.find(dir, out)).toHaveLength(1)
    expect(Unpackaged.find(dir, out, [], 2)).toEqual([])
    expect(Unpackaged.find(dir, out, [join(dir, 'vendor')])).toEqual([])
  })

  test('acde dev rebuilds do not look', async () => {
    const { AppPackage } = await import('../../src/package.ts')
    const dir = tmp()
    page(dir)
    write(join(dir, 'vendor/ffmpeg'), elf('ffmpeg'))
    const said = spyOn(console, 'error').mockImplementation(() => {})
    try {
      await new AppPackage(dir).build(join(tmp(), 'out'), { dev: true })
      expect(said.mock.calls.flat().join('\n')).not.toContain('native program')
    } finally {
      said.mockRestore()
    }
  })

  test('the format is read from the first bytes; a Java class file is not a fat Mach-O', () => {
    expect(NativeBinary.format(Buffer.from('\x7fELF\x02\x01\x01\x00', 'latin1'))).toBe('elf')
    expect(NativeBinary.format(Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]))).toBe('mach-o')
    expect(NativeBinary.format(Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2]))).toBe('mach-o')
    expect(NativeBinary.format(Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0x41]))).toBeNull()
    expect(NativeBinary.format(Buffer.from('MZ\x90\x00', 'latin1'))).toBe('pe')
    expect(NativeBinary.format(Buffer.from('#!/bin/sh\n', 'latin1'))).toBeNull()
  })
})
