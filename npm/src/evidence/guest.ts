import { journalSince } from '../vm/logs.ts'

export async function guestJournal(since: Date): Promise<string> {
  const { Machine } = await import('../vm/machine.ts')
  const out: Buffer[] = []
  const err: Buffer[] = []
  const code = await new Machine().devd().run(['/bin/sh', '-c', journalSince(since)], {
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

// By name, found on the PATH of acdevd: NixOS has none of /bin/cat, /usr/bin/acdev-agent and the like.
export const AGENT = 'acdev-agent'

export function stuckArgs(wanted: readonly string[], seconds: number): string[] {
  return [AGENT, 'stuck', '--stalled', '--within', String(Math.max(1, Math.floor(seconds))), ...wanted]
}

export function stuckReport(stdout: string): StuckReport {
  const report = JSON.parse(stdout) as Partial<StuckReport>
  if (!Array.isArray(report.targets)) throw new Error(`acdev-agent stuck answered no targets: ${stdout.slice(0, 200)}`)
  return { targets: report.targets }
}

export async function guestStuck(wanted: readonly string[], seconds: number): Promise<StuckReport> {
  const { Machine } = await import('../vm/machine.ts')
  const out: Buffer[] = []
  const err: Buffer[] = []
  const code = await new Machine().devd().run(stuckArgs(wanted, seconds), {
    stdout: (chunk) => out.push(chunk),
    stderr: (chunk) => err.push(chunk),
  })
  const said = Buffer.concat(err).toString().trim()
  const hint = ' (a guest without acdev-guest-tools has no acdev-agent: acdev vm provision)'
  if (code !== 0) throw new Error(`${AGENT} stuck exited with ${code}${said ? `: ${said}` : hint}`)
  return stuckReport(Buffer.concat(out).toString())
}
