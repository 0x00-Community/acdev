import { Serve } from '../session/serve.ts'

export type Kind = 'acdev-win' | 'acdev-vm'

export interface KindInfo {
  readonly name: Kind
  readonly what: string
  readonly flag: string
  readonly umbrella: string
  readonly protocol: number
}

export const KINDS: Readonly<Record<Kind, KindInfo>> = {
  'acdev-win': { name: 'acdev-win', what: 'window emulation', flag: 'acdev-win', umbrella: '@dopame/acdev-win', protocol: Serve.PROTOCOL },
  'acdev-vm': { name: 'acdev-vm', what: 'VM emulation', flag: 'acdev-vm', umbrella: '@dopame/acdev-vm', protocol: 1 },
}

export const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64'] as const

export type Platform = (typeof PLATFORMS)[number]

export const TOOL = 'acdevtool'

export const GUEST = '@dopame/acdev-vm-guest'

export const GUEST_ARCHES = ['x86_64', 'aarch64'] as const

export type GuestArch = (typeof GUEST_ARCHES)[number]

export function platformKey(platform: string = process.platform, arch: string = process.arch): string {
  return `${platform}-${arch}`
}

export function platformPackage(kind: Kind, key: string = platformKey()): string {
  return `${KINDS[kind].umbrella}-${key}`
}

export function exe(program: string, platform: string = process.platform): string {
  return platform === 'win32' ? `${program}.exe` : program
}

export function programs(kind: Kind): readonly string[] {
  return kind === 'acdev-vm' ? [kind, TOOL] : [kind]
}

export function guestProgram(arch: GuestArch): string {
  return `acdev-vm-${arch}`
}
