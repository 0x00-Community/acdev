import { describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { HOST_LOOPBACK, devdUnit } from '../../src/vm/guesttools/index.ts'
import { tmp } from '../helpers.ts'

describe("the guest's way to this machine's loopback", () => {
  function run(opts: { has: boolean; insert: number; tools?: readonly string[] }) {
    const bin = tmp()
    const log = join(bin, 'calls.log')
    for (const tool of opts.tools ?? ['iptables', 'ip6tables']) {
      writeFileSync(join(bin, tool), [
        '#!/bin/sh',
        `echo "${tool} $*" >> ${JSON.stringify(log)}`,
        `case "$1" in -C) exit ${opts.has ? 0 : 1} ;; -I) exit ${opts.insert} ;; esac`,
      ].join('\n') + '\n', { mode: 0o755 })
    }
    const done = Bun.spawnSync(['/bin/sh', '-c', HOST_LOOPBACK], {
      env: { PATH: `${bin}:/usr/bin:/bin` }, stdout: 'pipe', stderr: 'pipe',
    })
    let calls: string[] = []
    try {
      calls = readFileSync(log, 'utf8').trim().split('\n')
    } catch {}
    return { code: done.exitCode, calls }
  }
  const rule = (tool: string, to: string) => `${tool} OUTPUT -d ${to} -m conntrack --ctstate NEW -j REJECT`

  test.skipIf(process.platform === 'win32')('both addresses are rejected once, and again only when missing', () => {
    const fresh = run({ has: false, insert: 0 })
    expect(fresh.code).toBe(0)
    expect(fresh.calls).toEqual([
      rule('iptables -C', '10.0.2.2/32'), rule('iptables -I', '10.0.2.2/32').replace('OUTPUT', 'OUTPUT 1'),
      rule('ip6tables -C', 'fec0::2/128'), rule('ip6tables -I', 'fec0::2/128').replace('OUTPUT', 'OUTPUT 1'),
    ])
    const again = run({ has: true, insert: 0 })
    expect(again.code).toBe(0)
    expect(again.calls).toEqual([rule('iptables -C', '10.0.2.2/32'), rule('ip6tables -C', 'fec0::2/128')])
  })

  test.skipIf(process.platform === 'win32')('a guest without iptables, and a rule that cannot be added', () => {
    expect(run({ has: false, insert: 0, tools: [] })).toEqual({ code: 0, calls: [] })
    const failed = run({ has: false, insert: 4 })
    expect(failed.code).toBe(1)
    expect(failed.calls).toHaveLength(2)
  })

  test('acdevd puts the rules in each time it starts, so they hold after the guest reboots', () => {
    const unit = devdUnit('/usr/bin/acdev-vm')
    expect(unit).toContain(`ExecStartPre=-/bin/sh -c "${HOST_LOOPBACK}"`)
    expect(unit.indexOf('ExecStartPre=-/bin/sh')).toBeLessThan(unit.indexOf('ExecStart=/usr/bin/acdev-vm devd'))
    expect(HOST_LOOPBACK).not.toMatch(/["$%\\]/)
  })
})
