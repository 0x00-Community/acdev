import { afterAll, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, tmp } from '../helpers.ts'
import { systemTar } from '../../scripts/shipped.ts'

const SCRIPTS = join(import.meta.dir, '../../../scripts/release')
const SOURCE = 'registry+https://github.com/rust-lang/crates.io-index'
const VERSION = '1.2.3-ces.2'
const TARGETS = ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu']
const COMMIT = 'a'.repeat(40)
const libacde = { name: 'libacde', version: '1.1.1-ces.3', source: SOURCE, checksum: 'b'.repeat(64), sdkCommit: 'c'.repeat(40) }
const digest = (content: string | Buffer) => createHash('sha256').update(content).digest('hex')

afterAll(cleanup)

test('CES provenance binds each packed runtime to one registry crate and SDK', () => {
  const cwd = tmp()
  const out = join(cwd, 'release', VERSION)
  mkdirSync(out, { recursive: true })
  const manifest = join(cwd, 'release/latest.json')
  writeFileSync(manifest, JSON.stringify({ version: VERSION, commit: COMMIT }))
  const record = (target: string, source = libacde) => {
    const dir = join(cwd, 'built', target)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'acdev'), target)
    writeFileSync(join(dir, 'acdevtool'), 'helper')
    writeFileSync(join(dir, 'libacde-source.json'), JSON.stringify({
      target, acdevCommit: COMMIT, libacde: source, lockChecksum: 'd'.repeat(64), runtimeChecksum: digest(target),
    }))
  }
  for (const target of TARGETS) record(target)
  const vm = join(cwd, 'built/vm')
  mkdirSync(vm)
  for (const arch of ['x86_64', 'aarch64']) {
    for (const program of ['acdevd', 'acdev-agent']) writeFileSync(join(vm, `${program}-${arch}`), 'guest helper')
  }
  const pack = Bun.spawnSync(['sh', join(SCRIPTS, 'pack.sh'), VERSION, 'built', out], { cwd })
  expect(pack.exitCode, pack.stderr.toString()).toBe(0)
  const attach = () => Bun.spawnSync([
    process.execPath, join(SCRIPTS, 'ces-provenance.ts'), 'attach', manifest, ...TARGETS,
  ], { cwd })
  const release = attach()
  expect(release.exitCode, release.stderr.toString()).toBe(0)
  const artifacts = Object.fromEntries(TARGETS.map((target) => {
    const archive = `acdevrt-${target}.tar.zst`
    const path = join(out, archive)
    const member = systemTar(['--zstd', '-xOf', path, 'libacde.json'])
    expect(member.status, member.stderr).toBe(0)
    expect(JSON.parse(member.stdout)).toEqual(libacde)
    return [archive, digest(readFileSync(path))]
  }))
  expect(JSON.parse(readFileSync(manifest, 'utf8')).libacde).toEqual({ ...libacde, artifacts })

  record(TARGETS[1]!, { ...libacde, checksum: 'f'.repeat(64) })
  const mixed = attach()
  expect(mixed.exitCode).not.toBe(0)
  expect(mixed.stderr.toString()).toContain('mixed libacde build sources')

  record(TARGETS[1]!)
  writeFileSync(join(cwd, 'built', TARGETS[1]!, 'acdev'), 'different executable')
  const changed = attach()
  expect(changed.exitCode).not.toBe(0)
  expect(changed.stderr.toString()).toContain('does not match the packaged runtime')
})
