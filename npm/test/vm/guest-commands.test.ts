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

// QEMU's user network makes the guest's 10.0.2.2 (fec0::2) this machine's loopback: the guest rejects new connections
// there. The guest command runs here under /bin/sh with stand-ins for ip, iptables and ip6tables that log their calls.
describe("the guest's way to this machine's loopback", () => {
  function run(opts: { addr: string; has: boolean; insert: number; tools?: readonly string[] }) {
    const bin = tmp()
    const log = join(bin, 'calls.log')
    writeFileSync(join(bin, 'ip'), `#!/bin/sh\necho "2: eth0    inet ${opts.addr}/24 brd 10.0.2.255 scope global eth0"\n`,
      { mode: 0o755 })
    for (const tool of opts.tools ?? ['iptables', 'ip6tables']) {
      writeFileSync(join(bin, tool), [
        '#!/bin/sh',
        `echo "${tool} $*" >> ${JSON.stringify(log)}`,
        `case "$1" in -C) exit ${opts.has ? 0 : 1} ;; -I) exit ${opts.insert} ;; esac`,
      ].join('\n') + '\n', { mode: 0o755 })
    }
    const done = Bun.spawnSync(['/bin/sh', '-c', Machine.HOST_LOOPBACK], {
      env: { PATH: `${bin}:/usr/bin:/bin` }, stdout: 'pipe', stderr: 'pipe',
    })
    let calls: string[] = []
    try {
      calls = readFileSync(log, 'utf8').trim().split('\n')
    } catch {}
    return { code: done.exitCode, calls }
  }
  const rule = (tool: string, to: string) => `${tool} OUTPUT -d ${to} -m conntrack --ctstate NEW -j REJECT`

  test.skipIf(process.platform === 'win32')('on the user network both addresses are rejected once, and again only when missing', () => {
    const fresh = run({ addr: '10.0.2.15', has: false, insert: 0 })
    expect(fresh.code).toBe(0)
    expect(fresh.calls).toEqual([
      rule('iptables -C', '10.0.2.2/32'), rule('iptables -I', '10.0.2.2/32').replace('OUTPUT', 'OUTPUT 1'),
      rule('ip6tables -C', 'fec0::2/128'), rule('ip6tables -I', 'fec0::2/128').replace('OUTPUT', 'OUTPUT 1'),
    ])
    const again = run({ addr: '10.0.2.15', has: true, insert: 0 })
    expect(again.code).toBe(0)
    expect(again.calls).toEqual([rule('iptables -C', '10.0.2.2/32'), rule('ip6tables -C', 'fec0::2/128')])
  })

  test.skipIf(process.platform === 'win32')('another network, a guest without iptables, and a rule that cannot be added', () => {
    expect(run({ addr: '192.168.1.20', has: false, insert: 0 })).toEqual({ code: 0, calls: [] })
    expect(run({ addr: '10.0.2.15', has: false, insert: 0, tools: [] })).toEqual({ code: 0, calls: [] })
    const failed = run({ addr: '10.0.2.15', has: false, insert: 4 })
    expect(failed.code).toBe(1)
    expect(failed.calls).toHaveLength(2)
  })
})
