import type { Env } from '../session/sockets.ts'

export interface Retired {
  readonly name: string
  readonly commands: readonly string[] | null
  readonly instead: string
}

const SESSIONS = ['dev', 'test', 'mcp']
const NOT_TEST = ['dev', 'mcp']
const BUILDS = ['build', 'install', 'dev', 'test', 'mcp']

const setting = (name: string, flag: string, value = '', commands = SESSIONS): Retired =>
  ({ name, commands, instead: `pass --${flag}${value ? ` ${value}` : ''}` })

export class RetiredEnv {
  static readonly LIST: readonly Retired[] = [
    setting('ACDE_PATH', 'package-dir', 'DIR (once for each directory)'),
    setting('ACDE_HEADLESS', 'headless', '', ['dev']),
    { name: 'ACDE_HEADLESS', commands: ['mcp'], instead: 'give the start tool headless: true' },
    setting('ACDE_SIZE', 'size', 'WxH', NOT_TEST),
    setting('ACDE_SCALE', 'scale', 'N'),
    { name: 'ACDE_STORAGE', commands: NOT_TEST, instead: 'pass --storage DIR, or --memory-storage for what the empty value did' },
    { name: 'ACDE_STORAGE', commands: ['uninstall'], instead: 'pass --storage DIR, the directory acde dev --storage used' },
    setting('ACDE_COLOR_SCHEME', 'color-scheme', 'light|dark', NOT_TEST),
    setting('ACDE_FRAME_STYLE', 'frame-style', 'mac|windows'),
    setting('ACDE_AUDIO', 'null-audio'),
    setting('ACDE_CAPTURE', 'fake-capture'),
    setting('ACDE_HUD', 'hud'),
    setting('ACDE_NO_VSYNC', 'no-vsync'),
    setting('ACDE_HOST_DUMP', 'host-dump', 'DIR'),
    setting('ACDE_HOST_FAULT', 'host-fault', 'FAULT[:MS]'),
    setting('ACDE_GPU_CACHE_DIR', 'gpu-cache-dir', 'DIR'),
    setting('ACDE_CODE_CACHE', 'no-code-cache'),
    setting('ACDE_CODE_CACHE_DIR', 'code-cache-dir', 'DIR'),
    setting('ACDE_PAINT_VERIFY', 'paint-verify'),
    setting('ACDE_CANVAS_MAX_COMMANDS', 'canvas-max-commands', 'N'),
    setting('ACDE_WEB_FPS', 'web-fps', 'N'),
    setting('ACDE_PROFILE_DIR', 'profile-dir', 'DIR'),
    setting('ACDE_PROFILE_SECONDS', 'profile-seconds', 'N'),
    setting('ACDE_DEBUG_DIR', 'debug-dir', 'DIR'),
    setting('ACDEV_JS_DIR', 'js-dir', 'DIR'),
    { name: 'ACDEV_DEBUG', commands: null, instead: 'pass --debug' },
    { name: 'ACDEV_BROWSER', commands: ['dev', 'devtools'], instead: 'pass --browser PATH, or --browser none' },
    { name: 'ACDEV_SDK', commands: ['new', 'sdk'], instead: 'pass --sdk DIR' },
    {
      name: 'ACDEV_INSTALL',
      commands: null,
      instead: 'nothing to pass: an installed acde finds its install directory from where it runs',
    },
    { name: 'ACDEV_BUNDLER', commands: BUILDS, instead: 'pass --bundler vite|bun' },
    { name: 'ACDEV_ELECTRON_LOAD_ADDONS', commands: BUILDS, instead: 'pass --load-addons' },
    { name: 'ACDEV_DEVD', commands: ['vm'], instead: 'pass --guest PATH, an acdev-vm guest build of the same version as the host acdev-vm' },
    { name: 'ACDEV_AGENT', commands: ['vm'], instead: 'pass --guest PATH: acdev-vm agent is in the same guest build as acdevd' },
    {
      name: 'ACDEV_VM_DIR',
      commands: null,
      instead: 'pass --vm-dir DIR to acde vm, and with --session vm (acde test: with --vm) to the commands that reach the guest',
    },
    {
      name: 'ACDEV_VM_ARCH',
      commands: ['vm'],
      instead: 'pass --arch x86_64|aarch64 to vm start or vm fetch; the folder keeps the arch of its last start',
    },
    { name: 'ACDEV_VM_CPUS', commands: ['vm'], instead: 'pass --cpus N to vm start' },
    { name: 'ACDEV_VM_MEMORY', commands: ['vm'], instead: 'pass --memory SIZE (like 8G) to vm start' },
    { name: 'ACDEV_VM_TRANSPORT', commands: ['vm'], instead: 'pass --transport vsock|unix|tcp to vm start' },
    { name: 'ACDEV_VM_DIST', commands: ['vm'], instead: 'pass --dist URL to vm fetch' },
    { name: 'ACDEV_VM_PASSWORD', commands: ['vm'], instead: 'pass --password PASSWORD to vm provision, vm login or vm smoke' },
    { name: 'ACDEV_VM_PASSWORD', commands: ['test'], instead: 'pass --password PASSWORD with --vm' },
    {
      name: 'ACDE_GPU_ALLOW_CPU',
      commands: SESSIONS,
      instead: 'nothing to pass: acdev-win draws on a software adapter by itself when the machine has no GPU',
    },
  ]

  static warnings(command: string, env: Env = process.env): string[] {
    return RetiredEnv.LIST
      .filter((retired) => env[retired.name] !== undefined && (retired.commands === null || retired.commands.includes(command)))
      .map((retired) => `${retired.name} is set, but acde no longer reads it: ${retired.instead} (acde ${command} --help)`)
  }
}
