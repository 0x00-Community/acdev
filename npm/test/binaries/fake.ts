import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { WINDOWS } from '../helpers.ts'

export function localTarget(platform: string = process.platform, arch: string = process.arch): string {
  const cpu = arch === 'arm64' ? 'aarch64' : 'x86_64'
  if (platform === 'darwin') return `${cpu}-apple-darwin`
  if (platform === 'win32') return `${cpu}-pc-windows-msvc`
  return `${cpu}-unknown-linux-gnu`
}

export function versionLine(kind: string, version = '1.3.0', { level = 1, min = 1, protocol = 1, target = localTarget() } = {}): string {
  return `${kind} ${version} (contract level ${level}, min level ${min}, protocol ${protocol}, target ${target})`
}

export interface FakeBinary {
  readonly said?: string
  readonly code?: number
  readonly stderr?: string
  readonly sleepMs?: number
  readonly log?: string
}

export function fakeBinary(path: string, fake: FakeBinary): string {
  mkdirSync(dirname(path), { recursive: true })
  const script = join(dirname(path), `.${path.split(/[\\/]/).pop()}.mjs`)
  writeFileSync(script, [
    "import { appendFileSync } from 'node:fs'",
    `if (${JSON.stringify(fake.log ?? '')}) appendFileSync(${JSON.stringify(fake.log ?? '')}, JSON.stringify(process.argv.slice(2)) + '\\n')`,
    `if (${fake.sleepMs ?? 0}) await new Promise((done) => setTimeout(done, ${fake.sleepMs ?? 0}))`,
    `if (${JSON.stringify(fake.stderr ?? '')}) process.stderr.write(${JSON.stringify(`${fake.stderr ?? ''}\n`)})`,
    `if (${JSON.stringify(fake.said ?? '')}) process.stdout.write(${JSON.stringify(`${fake.said ?? ''}\n`)})`,
    `process.exit(${fake.code ?? 0})`,
  ].join('\n'))
  const file = WINDOWS ? `${path}.cmd` : path
  writeFileSync(file, WINDOWS
    ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
    : `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`)
  chmodSync(file, 0o755)
  return file
}
