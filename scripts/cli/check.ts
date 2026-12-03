import { AppPackage } from '../../npm/src/package.ts'
import { Color } from '../../npm/src/color.ts'
import { Help } from '../../npm/src/help.ts'
import { Output } from '../../npm/src/output.ts'

export function checkProject(dir: string, platform: string | null = AppPackage.here(), webRoot?: string) {
  if (platform !== null) AppPackage.platformKey(platform)
  const pkg = new AppPackage(dir, webRoot)
  return { name: pkg.name, kind: pkg.kind, findings: pkg.check(), target: platform === null ? null : pkg.platform(platform) }
}

export function runCheck(args: string[]): number {
  const sys = globalThis.acde_sys
  try {
    const boundary = args.indexOf('--')
    if ((boundary < 0 ? args : args.slice(0, boundary)).some(arg => arg === '-h' || arg === '--help')) {
      const help = Help.commands([], []).find(cmd => cmd.name === 'check')!
      sys.stdout(Help.command(help) + '\n')
      return 0
    }
    let platform = AppPackage.here()
    let webRoot: string | undefined
    const dirs: string[] = []
    let positional = false
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!
      if (positional) dirs.push(arg)
      else if (arg === '--') positional = true
      else if (arg === '--web-root' && webRoot === undefined) {
        webRoot = args[++i]
        if (!webRoot || webRoot.startsWith('-')) throw new Error('check: --web-root needs a directory')
      }
      else if (arg.startsWith('--platform=')) platform = arg.slice('--platform='.length)
      else if (arg === '--platform') {
        if (++i === args.length) throw new Error('check: --platform needs a value (acdev check --help)')
        platform = args[i]!
      } else if (arg.startsWith('--') || ['-o', '-t', '-u'].includes(arg)) {
        throw new Error(`check: unknown argument ${arg} (acdev check --help)`)
      } else dirs.push(arg)
    }
    if (dirs.length > 1) throw new Error(`check: 0 to 1 arguments, not ${dirs.length} (acdev check --help)`)
    const { name, kind, findings, target } = checkProject(dirs[0] ?? '.', platform, webRoot)
    const out = Color.palette()
    const err = Color.palette(Color.enabled(process.stderr))
    for (const warning of findings.warnings) sys.stderr(`${err.warn('warning:')} ${warning}\n`)
    for (const note of findings.notes) sys.stderr(`${err.dim('note:')} ${note}\n`)
    for (const error of findings.errors) sys.stderr(`${err.error('error:')} ${error}\n`)
    if (!findings.errors.length) sys.stdout(`${out.ok('ok:')} ${name}, ${kind}\n`)
    if (target) {
      for (const note of target.notes) sys.stderr(`${err.dim('note:')} ${note}\n`)
      for (const error of target.errors) sys.stderr(`${err.error('error:')} ${error}\n`)
      if (target.errors.length) sys.stderr(`hint: to run on ${platform} without it, list the capability in "optional" and import it dynamically: await import('acde:<name>') rejects where the platform lacks it\n`)
      else sys.stdout(`${out.ok('ok:')} ${platform} (${target.modes.join(', ')}): every required capability is there\n`)
    }
    return findings.errors.length || target?.errors.length ? 1 : 0
  } catch (error) {
    Output.fail(error)
    return 1
  }
}
