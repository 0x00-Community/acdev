import { spawnSync } from 'node:child_process'
import type { StartOptions } from '../machine.ts'

export function qemuListed(system: string, option: '-display' | '-audiodev' | '-object'): string[] {
  const listed = spawnSync(system, [option, 'help'], { encoding: 'utf8', timeout: 30_000 })
  return (listed.stdout ?? '').split('\n').map((line) => line.trim()).filter((line) => /^[a-z][a-z0-9-]*$/.test(line))
}

export function chooseWindow(
  platform: NodeJS.Platform, display: NonNullable<StartOptions['display']>, available: readonly string[], say: (line: string) => void, outputs = 1,
): NonNullable<StartOptions['display']> {
  if (platform !== 'linux') return display
  if (display === 'sdl' && !available.includes('sdl')) {
    throw new Error('vm: --sdl: this QEMU has no SDL display (qemu-system -display help); install QEMU with SDL, or use --gtk')
  }
  if (display === 'sdl' && outputs > 1) {
    throw new Error(`vm: --sdl with --outputs ${outputs}: SDL never reports a size for displays 1 and up, so the guest sees them `
      + 'disconnected; use the GTK window (--gtk, one tab per display) or --headless')
  }
  if (display !== 'window') return display
  if (outputs > 1) {
    say(`--outputs ${outputs}: the window is GTK, one tab per display (SDL cannot show displays 1 and up)`)
    return 'gtk'
  }
  if (available.includes('sdl')) return 'sdl'
  say('this QEMU has no SDL display (qemu-system -display help lists none): the window is GTK, where the guest starts at the '
    + 'small first window size; install QEMU with SDL for a 1280x800 start')
  return 'gtk'
}

export function wslg(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env['WSL_DISTRO_NAME']) && Boolean(env['DISPLAY'])
}

export function qemuEnv(env: NodeJS.ProcessEnv, display: string): Record<string, string> {
  if (!wslg(env) || env['GDK_BACKEND'] || !display.startsWith('gtk')) return {}
  return { GDK_BACKEND: 'x11' }
}

export function windowed(display: StartOptions['display']): boolean {
  return display !== 'none' && display !== 'vnc' && display !== 'viewer'
}
