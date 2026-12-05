import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmp, WINDOWS } from '../helpers.ts'
import { PLATFORMS, type Platform } from '../../src/binaries/kinds.ts'
import { assemble, type Machine, machineOf, tarballName, TARGETS } from '../../../scripts/release/npm-packages.ts'
import { readTgz, writeTgz } from '../../../scripts/release/tarball.ts'

export const VERSION = '1.3.0'

export function fakeExecutable(machine: Machine, interpreter = true): Uint8Array {
  const data = new Uint8Array(256)
  const view = new DataView(data.buffer)
  if (machine.os === 'linux') {
    data.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1])
    view.setUint16(18, machine.cpu === 'x64' ? 0x3e : 0xb7, true)
    view.setBigUint64(32, 64n, true)
    view.setUint16(54, 56, true)
    view.setUint16(56, interpreter ? 1 : 0, true)
    if (interpreter) view.setUint32(64, 3, true)
  } else if (machine.os === 'darwin') {
    view.setUint32(0, 0xfeedfacf, true)
    view.setUint32(4, machine.cpu === 'x64' ? 0x01000007 : 0x0100000c, true)
  } else {
    data.set([0x4d, 0x5a])
    view.setUint32(0x3c, 64, true)
    view.setUint32(64, 0x00004550, true)
    view.setUint16(68, machine.cpu === 'x64' ? 0x8664 : 0xaa64, true)
  }
  return data
}

export function write(path: string, data: Uint8Array | string, mode = 0o644): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, data)
  chmodSync(path, mode)
}

export interface Inputs {
  readonly built: string
  readonly acde: string
}

export function inputs(skip: { vm?: boolean; platform?: Platform } = {}): Inputs {
  const root = tmp()
  const built = join(root, 'built')
  for (const platform of PLATFORMS) {
    if (platform === skip.platform) continue
    const machine = machineOf(platform)
    const exe = machine.os === 'win32' ? '.exe' : ''
    const programs = skip.vm ? ['acdev-win', 'acdevtool'] : ['acdev-win', 'acdevtool', 'acdev-vm']
    for (const program of programs) write(join(built, TARGETS[platform], `${program}${exe}`), fakeExecutable(machine), 0o755)
  }
  if (!skip.vm) {
    write(join(built, 'vm', 'acdev-vm-x86_64'), fakeExecutable({ os: 'linux', cpu: 'x64' }, false), 0o755)
    write(join(built, 'vm', 'acdev-vm-aarch64'), fakeExecutable({ os: 'linux', cpu: 'arm64' }, false), 0o755)
  }
  const acde = join(root, 'acde')
  const optionalDependencies = Object.fromEntries(PLATFORMS.map((platform) => [`@dopame/acdev-win-${platform}`, VERSION]))
  write(join(acde, 'package.json'), JSON.stringify({
    name: 'acde', version: VERSION, license: 'AGPL-3.0-only', type: 'module', bin: { acde: './bin/acde-cli.js' }, optionalDependencies,
  }))
  write(join(acde, 'bin', 'acde-cli.js'), '#!/usr/bin/env node\n', 0o755)
  write(join(acde, 'launcher.mjs'), 'export function run() {}\n')
  write(join(acde, 'dist', 'cli.js'), 'console.log(1)\n')
  write(join(acde, 'LICENSE'), 'license')
  return { built, acde }
}

export function release(given: Inputs = inputs(), placeholders = false): string {
  const out = join(tmp(), 'npm')
  assemble({ version: VERSION, built: given.built, acde: given.acde, out, placeholders })
  return out
}

export function rewrite(out: string, name: string, change: (manifest: Record<string, unknown>) => void, version = VERSION): void {
  const file = join(out, tarballName(name, version))
  const entries = readTgz(readFileSync(file)).map((entry) => {
    if (entry.path !== 'package/package.json') return { path: entry.path, data: entry.data, mode: entry.mode }
    const manifest = JSON.parse(new TextDecoder().decode(entry.data)) as Record<string, unknown>
    change(manifest)
    return { path: entry.path, data: new TextEncoder().encode(JSON.stringify(manifest)), mode: entry.mode }
  })
  writeFileSync(file, writeTgz(entries))
}

export function unpack(file: string, into: string): void {
  for (const entry of readTgz(readFileSync(file))) {
    write(join(into, entry.path.slice('package/'.length)), entry.data, WINDOWS ? 0o644 : entry.mode)
  }
}
