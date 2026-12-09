import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import type { GuestChecked } from '../../binaries/index.ts'
import { GuestAgent, type Endpoint } from '../channel.ts'
import type { Devd } from '../devd.ts'
import { GUEST_BINARY, devdUnit } from './index.ts'

export interface DevdTarget {
  readonly qga: Endpoint
  devd(): Devd
  describeLink(): string
}

export const DEVD = '/usr/local/bin/acdev-vm'
export const PACKAGED_DEVD = GUEST_BINARY
export const LEGACY_DEVD = '/usr/local/bin/acdevd'
export const DEVD_UNIT = '/etc/systemd/system/acdevd.service'
export const STAGED_UNIT = '/run/acdevd.service.acde'
export const DROP_IN = '/run/systemd/system/acdevd.service.d/acde.conf'

export const HOST_LOOPBACK_RULES = 'OUTPUT -d 10.0.2.2/32 (fec0::2/128) -m conntrack --ctstate NEW -j REJECT'

export const HOST_LOOPBACK = "if ip -o -4 addr show | grep -q ' 10\\.0\\.2\\.15/'; then "
  + [['iptables', '10.0.2.2/32'], ['ip6tables', 'fec0::2/128']].map(([tool, to]) => {
    const rule = `-d ${to} -m conntrack --ctstate NEW -j REJECT`
    return `if command -v ${tool} >/dev/null 2>&1; then ${tool} -C OUTPUT ${rule} 2>/dev/null || ${tool} -I OUTPUT 1 ${rule} || exit 1; fi`
  }).join('; ')
  + '; fi'

export async function installDevd(target: DevdTarget, guest: GuestChecked, say: (line: string) => void, seconds = 30): Promise<string> {
  const data = readFileSync(guest.path)
  const sum = createHash('sha256').update(data).digest('hex')
  const loose = `${DEVD} ${LEGACY_DEVD}`
  const agent = await GuestAgent.open(target.qga)
  try {
    const blocked = await agent.exec(HOST_LOOPBACK, 30_000)
    if (blocked.code !== 0) {
      say(`warning: the guest can still reach this machine's loopback services through 10.0.2.2: ${HOST_LOOPBACK_RULES} `
        + `failed (exit ${blocked.code}: ${blocked.stderr.toString().trim()})`)
    }
    const sums = await agent.exec(`sha256sum ${DEVD} ${PACKAGED_DEVD} ${LEGACY_DEVD} 2>/dev/null`, 30_000)
    const there = sums.stdout.toString().split('\n')
    const has = (path: string, same: boolean) => there.some((line) => line.endsWith(` ${path}`) && line.startsWith(sum) === same)
    if (has(PACKAGED_DEVD, true)) {
      const stray = there.some((line) => line.endsWith(` ${DEVD}`) || line.endsWith(` ${LEGACY_DEVD}`))
      await check(agent, stray ? `rm -f ${loose} ${DEVD_UNIT} && systemctl daemon-reload && systemctl restart acdevd`
        : 'systemctl is-active -q acdevd || systemctl restart acdevd')
    } else {
      const fresh = !has(DEVD, true)
      if (fresh) {
        say(`installing ${guest.said} in the guest as acdevd`)
        await check(agent, `mkdir -p ${posix.dirname(DEVD)}`)
        await agent.write(`${DEVD}.new`, data)
      }
      await agent.write(STAGED_UNIT, Buffer.from(devdUnit(DEVD)))
      await check(agent, placeDevd(fresh))
    }
  } finally {
    agent.close()
  }
  return sameVersion(await devdVersion(target, seconds), guest.version)
}

async function devdVersion(target: DevdTarget, seconds: number): Promise<string> {
  const devd = target.devd()
  const deadline = Date.now() + seconds * 1000
  for (;;) {
    try {
      return await devd.version()
    } catch (error) {
      if (Date.now() > deadline) throw new Error(`vm: acdevd does not answer over ${target.describeLink()}: ${(error as Error).message}`)
      await new Promise((done) => setTimeout(done, 1_000))
    }
  }
}

export function placeDevd(fresh: boolean): string {
  const same = (a: string, b: string) => `[ "$(cat ${a})" = "$(cat ${b} 2>/dev/null)" ]`
  const dropIn = `[Service]\nExecStart=\nExecStart=${DEVD} devd\n`
  return [
    'set -e',
    `changed=${fresh ? 1 : ''}`,
    ...(fresh ? [`chmod 755 ${DEVD}.new`, `mv ${DEVD}.new ${DEVD}`, `rm -f ${LEGACY_DEVD}`] : []),
    `if [ -w ${posix.dirname(DEVD_UNIT)} ]; then`,
    `  if ${same(STAGED_UNIT, DEVD_UNIT)}; then rm -f ${STAGED_UNIT}; `
      + `else mv ${STAGED_UNIT} ${DEVD_UNIT}; changed=1; fi`,
    '  systemctl daemon-reload',
    '  systemctl enable acdevd >/dev/null 2>&1',
    'else',
    `  rm -f ${STAGED_UNIT}`,
    `  mkdir -p ${posix.dirname(DROP_IN)}`,
    `  printf '${dropIn}' > ${DROP_IN}.new`,
    `  if ${same(`${DROP_IN}.new`, DROP_IN)}; then rm -f ${DROP_IN}.new; `
      + `else mv ${DROP_IN}.new ${DROP_IN}; changed=1; fi`,
    '  systemctl daemon-reload',
    'fi',
    'if [ -n "$changed" ]; then systemctl restart acdevd; else systemctl is-active -q acdevd || systemctl restart acdevd; fi',
  ].join('\n')
}

export function sameVersion(running: string, want: string): string {
  if (running !== want) {
    throw new Error(`vm: the guest's acdevd is acdev-vm ${running}, and this acde's acdev-vm is ${want} (an older acdev-guest-tools `
      + 'package in the guest answers first): acde vm provision puts the current one in')
  }
  return running
}

async function check(agent: GuestAgent, command: string): Promise<void> {
  const done = await agent.exec(command, 120_000)
  if (done.code !== 0) throw new Error(`vm: ${command}: exit ${done.code}: ${done.stderr.toString().trim()}`)
}
