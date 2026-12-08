import { describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { AGENT as PUSH_AGENT } from '../../src/push/index.ts'
import { AGENT as STUCK_AGENT } from '../../src/evidence/guest.ts'
import { Machine } from '../../src/vm/machine.ts'
import { tmp } from '../helpers.ts'

const SRC = join(import.meta.dir, '..', '..', 'src')

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : [])
}

// NixOS guests have /bin/sh and nothing else in /bin or /usr/bin; acdevd finds a command by name on its PATH.
describe('commands run in the guest', () => {
  test('are named, not given as /bin or /usr/bin paths (other than /bin/sh)', () => {
    const found: string[] = []
    for (const file of sources(SRC)) {
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/(?:\.(?:run|detach)\(|\bargv = )\[\s*'(\/[^']*)'/g)) {
        if (match[1] !== '/bin/sh') found.push(`${relative(SRC, file)}: ${match[1]}`)
      }
    }
    expect(found).toEqual([])
    expect(PUSH_AGENT).toBe('acdev-agent')
    expect(STUCK_AGENT).toBe('acdev-agent')
  })

  test("the guest agent's commands put NixOS's system PATH first: mount too", async () => {
    const machine = new Machine({ ACDEV_VM_DIR: tmp(), OVMF_CODE: '/c.fd', OVMF_VARS: '/v.fd' }, { platform: 'linux', arch: 'x64' })
    mkdirSync(machine.run, { recursive: true })
    writeFileSync(join(machine.run, 'share'), '/home/me/project\n')
    spyOn(machine, 'running').mockReturnValue(1)
    const commands: string[] = []
    spyOn(machine, 'exec').mockImplementation(async (command: string) => {
      commands.push(command)
      return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
    })
    expect(await machine.mount()).toBe('/home/me/project')
    expect(commands).toHaveLength(1)
    expect(commands[0]).toStartWith('export PATH=/run/current-system/sw/bin:')
    expect(commands[0]).toContain(`mount -t 9p`)
  })
})
