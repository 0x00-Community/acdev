import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GuestAgent, type Endpoint } from './channel.ts'

export const DEVD_LOGS = '/var/log/acdevd'

export interface LogOptions {
  readonly follow: boolean
  readonly lines: number
}

function quote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`
}

function logFile(source: string | undefined): string | null {
  if (source === undefined) return null
  if (/^\d+$/.test(source)) return `${DEVD_LOGS}/${source}.log`
  return source.startsWith('/') ? source : null
}

export function logCommand(source: string | undefined, options: LogOptions): string {
  const file = logFile(source)
  if (file) return `exec tail -n ${options.lines}${options.follow ? ' -F' : ''} ${quote(file)}`
  const unit = source === undefined ? '' : ` -u ${quote(source)}`
  return `exec journalctl --no-pager -o short-precise -n ${options.lines}${options.follow ? ' -f' : ''}${unit}`
}

export const JOURNAL_MOST = 20_000

export function journalSince(since: Date): string {
  const seconds = Math.floor(since.getTime() / 1000)
  return `exec journalctl --no-pager -o short-iso-precise -n ${JOURNAL_MOST} --since @${seconds}`
}

export class LineFilter {
  #rest = ''
  readonly #pattern: RegExp | null

  readonly write: (text: string) => void

  constructor(pattern: string | undefined, write: (text: string) => void) {
    this.write = write
    this.#pattern = pattern === undefined ? null : new RegExp(pattern, 'i')
  }

  push(chunk: Buffer): void {
    if (!this.#pattern) {
      this.write(chunk.toString())
      return
    }
    const lines = (this.#rest + chunk.toString()).split('\n')
    this.#rest = lines.pop()!
    for (const line of lines) if (this.#pattern.test(line)) this.write(`${line}\n`)
  }

  end(): void {
    if (this.#rest && (!this.#pattern || this.#pattern.test(this.#rest))) this.write(`${this.#rest}\n`)
    this.#rest = ''
  }
}

const STOP_DIAGNOSTICS = ['systemctl list-jobs --no-pager', 'journalctl -b -n 80 --no-pager -o short-monotonic']

export async function stopDiagnostics(qga: Endpoint, logs: string, waited: number, say: (line: string) => void): Promise<void> {
  let agent: GuestAgent
  try {
    agent = await GuestAgent.open(qga, 5_000)
  } catch (error) {
    say(`the guest is still up after systemctl poweroff, and the guest agent did not answer (${(error as Error).message}): no diagnostics`)
    return
  }
  const parts: string[] = []
  try {
    for (const command of STOP_DIAGNOSTICS) {
      const ran = await agent.exec(command, 15_000).catch((error: Error) => ({ code: -1, stdout: Buffer.alloc(0), stderr: Buffer.from(error.message) }))
      parts.push(`$ ${command}  (exit ${ran.code})\n${ran.stdout.toString()}${ran.stderr.toString()}`)
    }
  } finally {
    agent.close()
  }
  const text = parts.join('\n')
  mkdirSync(logs, { recursive: true })
  const file = join(logs, `stop-${new Date().toISOString().replace(/[:.]/g, '-')}.log`)
  writeFileSync(file, text)
  process.stderr.write(`${text}${text.endsWith('\n') ? '' : '\n'}`)
  say(`the guest did not power off within ${waited} s of systemctl poweroff; what it was waiting on: ${file}`)
}
