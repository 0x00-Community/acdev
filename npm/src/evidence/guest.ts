import { agentCommand } from '../vm/guesttools/index.ts'
import { journalSince } from '../vm/logs.ts'
import type { Machine } from '../vm/machine.ts'

export interface GuestCapture {
  readonly journal: ((since: Date) => Promise<string>) | null
  readonly stuck: ((wanted: readonly string[], seconds: number) => Promise<StuckReport>) | null
}

export function guestCapture(vm: Machine | null): GuestCapture {
  if (vm === null) return { journal: null, stuck: null }
  return { journal: (since) => guestJournal(vm, since), stuck: (wanted, seconds) => guestStuck(vm, wanted, seconds) }
}

export async function guestJournal(vm: Machine, since: Date): Promise<string> {
  const out: Buffer[] = []
  const err: Buffer[] = []
  const code = await vm.devd().run(['/bin/sh', '-c', journalSince(since)], {
    stdout: (chunk) => out.push(chunk),
    stderr: (chunk) => err.push(chunk),
  })
  if (code !== 0) throw new Error(`journalctl in the guest exited with ${code}: ${Buffer.concat(err).toString().trim()}`)
  return Buffer.concat(out).toString()
}

export interface StuckTarget {
  readonly name: string
  readonly pid?: number
  readonly text?: string
  readonly error?: string
}

export interface StuckReport {
  readonly targets: readonly StuckTarget[]
}


export function stuckArgs(wanted: readonly string[], seconds: number): string[] {
  return agentCommand('stuck', '--stalled', '--within', String(Math.max(1, Math.floor(seconds))), ...wanted)
}

export function stuckReport(stdout: string): StuckReport {
  const report = JSON.parse(stdout) as Partial<StuckReport>
  if (!Array.isArray(report.targets)) throw new Error(`acdev-vm agent stuck answered no targets: ${stdout.slice(0, 200)}`)
  return { targets: report.targets }
}

export async function guestStuck(vm: Machine, wanted: readonly string[], seconds: number): Promise<StuckReport> {
  const out: Buffer[] = []
  const err: Buffer[] = []
  const code = await vm.devd().run(stuckArgs(wanted, seconds), {
    stdout: (chunk) => out.push(chunk),
    stderr: (chunk) => err.push(chunk),
  })
  const said = Buffer.concat(err).toString().trim()
  const hint = ' (a guest without acdev-guest-tools has no acdev-vm agent: acde vm provision)'
  if (code !== 0) throw new Error(`${agentCommand('stuck').join(' ')} exited with ${code}${said ? `: ${said}` : hint}`)
  return stuckReport(Buffer.concat(out).toString())
}
