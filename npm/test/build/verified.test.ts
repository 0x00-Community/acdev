import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { VerifiedBinaries } from '../../src/build/verified.ts'
import { cleanup, tmp } from '../helpers.ts'

afterAll(cleanup)

const macho = (tail: string) => Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from(tail)])

describe('a rebuild keeps the native binaries it did not change', () => {
  test('an unchanged addon or executable is the previous file (the system checked it); anything else is the new one', () => {
    const root = tmp()
    const [previous, next] = [join(root, 'out'), join(root, 'out.next')]
    const files: Record<string, [Buffer | string, number]> = {
      'web/node_modules/a/build/Release/a.node': [macho('same'), 0o644],
      'web/node_modules/b/build/Release/b.node': [macho('old'), 0o644],
      'web/bin/rg': [macho('tool'), 0o755],
      'web/bin/script.sh': ['#!/bin/sh\necho same\n', 0o755],
      'web/lib/c.dylib': [macho('mode'), 0o644],
    }
    for (const [path, [body, mode]] of Object.entries(files)) {
      for (const dir of [previous, next]) {
        mkdirSync(join(dir, path, '..'), { recursive: true })
        writeFileSync(join(dir, path), body)
        chmodSync(join(dir, path), mode)
      }
    }
    writeFileSync(join(next, 'web/node_modules/b/build/Release/b.node'), macho('new'))
    chmodSync(join(next, 'web/lib/c.dylib'), 0o755)
    const inode = (dir: string, path: string) => statSync(join(dir, path)).ino
    const before = Object.fromEntries(Object.keys(files).map((path) => [path, inode(previous, path)]))
    const fresh = Object.fromEntries(Object.keys(files).map((path) => [path, inode(next, path)]))
    expect(VerifiedBinaries.keep(previous, next)).toBe(2)
    expect(inode(next, 'web/node_modules/a/build/Release/a.node')).toBe(before['web/node_modules/a/build/Release/a.node']!)
    expect(inode(next, 'web/bin/rg')).toBe(before['web/bin/rg']!)
    for (const path of ['web/node_modules/b/build/Release/b.node', 'web/bin/script.sh', 'web/lib/c.dylib']) expect(inode(next, path)).toBe(fresh[path]!)
  })
})
