import { describe, expect, test } from 'bun:test'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const REPO = join(import.meta.dir, '../../..')
const ROOTS = [
  'src', 'crates', 'npm/src', 'npm/bin', 'npm/scripts', 'npm/launcher.mjs', 'npm/create-acde', 'npm/package.json', 'scripts',
  '.github/workflows',
]
const CODE = /\.(?:rs|ts|tsx|mts|mjs|js|cmd|sh|ps1|ya?ml|json)$/
const SKIPPED = new Set(['node_modules', 'dist', 'target'])
const OURS = /\b(?:ACDEV?_[A-Z0-9_]*[A-Z0-9]|OVMF_(?:CODE|VARS))\b/g
const READS = /(?:process\.env|Bun\.env)(?:\[\s*['"`]|\.)(ACDEV?_[A-Z0-9_]+)/g

type Why = 'vm' | 'backend' | 'electron' | 'define' | 'script-local' | 'test-gate' | 'pending'

interface Allowed {
  readonly why: Why
  readonly files: readonly string[]
}

const vm = (...files: string[]): Allowed => ({ why: 'vm', files })
const pending = (...files: string[]): Allowed => ({ why: 'pending', files })

const ALLOWED: Readonly<Record<string, Allowed>> = {
  ACDEV_AGENT: vm('npm/src/vm/command.ts', 'npm/src/vm/guesttools/index.ts'),
  ACDEV_DEVD: vm('npm/src/vm/devd.ts', 'npm/src/vm/machine.ts'),
  ACDEV_QEMU_DIR: vm('npm/src/help.ts', 'npm/src/vm/host.ts'),
  ACDEV_VM_ARCH: vm('npm/src/vm/host.ts', 'npm/src/vm/machine.ts'),
  ACDEV_VM_CPUS: vm('npm/src/vm/machine.ts'),
  ACDEV_VM_DIR: vm('npm/src/help.ts', 'npm/src/vm/machine.ts', 'scripts/vm.sh'),
  ACDEV_VM_DIST: vm('npm/src/vm/machine.ts'),
  ACDEV_VM_MEMORY: vm('npm/src/vm/machine.ts'),
  ACDEV_VM_PASSWORD: vm('npm/src/help.ts', 'npm/src/vm/guest.ts'),
  ACDEV_VM_TRANSPORT: vm('npm/src/vm/machine.ts'),
  OVMF_CODE: vm('npm/src/vm/host.ts', 'npm/src/vm/machine.ts'),
  OVMF_VARS: vm('npm/src/vm/host.ts', 'npm/src/vm/machine.ts'),
  ACDEV_VIEWER_DEBUG: vm('crates/acdevtool/src/view/mod.rs'),
  ACDEV_VIEWER_WAYLAND: vm('crates/acdevtool/src/view/mod.rs'),

  ACDE_APP_CALLS: { why: 'backend', files: ['npm/src/electron/runtime/main/runtime-link.ts'] },
  ACDE_APP_CHANNEL: { why: 'backend', files: ['npm/src/session/channel.ts'] },
  ACDE_APP_CONTROL: { why: 'backend', files: ['npm/src/session/channel.ts'] },
  ACDE_APP_DATA: { why: 'backend', files: ['npm/src/electron/runtime/main/paths.ts'] },
  ACDE_APP_ID: { why: 'backend', files: ['npm/src/session/lifeline.ts', 'npm/src/session/sockets.ts'] },
  ACDE_APP_SOCKETS: { why: 'backend', files: ['npm/src/session/sockets.ts'] },
  ACDE_PLACES: { why: 'backend', files: ['npm/src/electron/runtime/main/paths.ts'] },

  ACDE_ELECTRON_NODE: { why: 'electron', files: ['npm/src/electron/runtime/protocol.ts'] },
  ACDE_ELECTRON_UTILITY: { why: 'electron', files: ['npm/src/electron/runtime/protocol.ts'] },

  ACDEV_API_LEVEL: { why: 'define', files: ['npm/scripts/dist.ts'] },
  ACDEV_MIN_API_LEVEL: { why: 'define', files: ['npm/scripts/dist.ts'] },
  ACDEV_ELECTRON_JSON: { why: 'define', files: ['npm/scripts/dist.ts', 'npm/src/electron/shim-bundle.ts'] },
  ACDEV_LISTEN_JSON: { why: 'define', files: ['npm/scripts/dist.ts', 'npm/src/build/listen-bundle.ts'] },
  ACDEV_SDK_VERSION: { why: 'define', files: ['npm/scripts/dist.ts', 'npm/src/versions.ts'] },
  ACDE_BIN: { why: 'script-local', files: ['scripts/release/npm-guard.ts', 'scripts/release/npm-packages.ts'] },
  ACDE_FILES: { why: 'script-local', files: ['scripts/release/npm-guard.ts'] },

  ...Object.fromEntries(['ACDEV_BUN', 'ACDEV_CACHE', 'ACDEV_CACHED_KEY', 'ACDEV_CHOSEN', 'ACDEV_CLI', 'ACDEV_KEY', 'ACDEV_NODE']
    .map((name) => [name, { why: 'script-local', files: ['npm/bin/acdev.cmd'] } satisfies Allowed])),

  ACDEV_HOST_E2E: { why: 'test-gate', files: ['npm/package.json'] },

  ACDEV_BROWSER: pending('npm/src/devtools.ts', 'npm/src/help.ts'),
  ACDEV_BUNDLER: pending('npm/src/build/bundler.ts'),
  ACDEV_CI_TOOLCHAINS: pending('scripts/release/build-target.sh'),
  ACDEV_DEBUG: pending('npm/src/output.ts'),
  ACDEV_ELECTRON_LOAD_ADDONS: pending('npm/src/electron/framework.ts'),
  ACDEV_FOLLOWED: pending('npm/src/cli.ts', 'npm/src/driver/acde.ts'),
  ACDEV_HOST_RUNTIME: pending('npm/launcher.mjs', 'npm/src/build/bundler.ts', 'npm/src/pm.ts'),
  ACDEV_INSTALL: pending('npm/launcher.mjs'),
  ACDEV_SDK: pending('npm/src/sdk.ts'),
  ACDEV_VM: pending('npm/src/help.ts'),
  ACDEV_WIN: pending('npm/src/e2e/settings.ts', 'npm/src/help.ts'),
  ACDE_MS: pending('npm/src/doctor.ts'),
  ACDEV_JS_DIR: pending('npm/src/session/serve.ts'),
  ...Object.fromEntries([
    'ACDE_AUDIO', 'ACDE_CANVAS_MAX_COMMANDS', 'ACDE_CAPTURE', 'ACDE_CODE_CACHE', 'ACDE_CODE_CACHE_DIR', 'ACDE_DEBUG_DIR',
    'ACDE_FRAME_STYLE', 'ACDE_GPU_CACHE_DIR', 'ACDE_HEADLESS', 'ACDE_HOST_DUMP', 'ACDE_HOST_FAULT', 'ACDE_HUD', 'ACDE_NO_VSYNC',
    'ACDE_PAINT_VERIFY', 'ACDE_PATH', 'ACDE_PROFILE_DIR', 'ACDE_PROFILE_SECONDS', 'ACDE_SCALE', 'ACDE_WEB_FPS',
  ].map((name) => [name, pending('npm/src/session/serve.ts')])),
  ACDE_COLOR_SCHEME: pending('npm/src/e2e/index.ts', 'npm/src/session/serve.ts'),
  ACDE_SIZE: pending('npm/src/e2e/index.ts', 'npm/src/session/serve.ts'),
  ACDE_STORAGE: pending('npm/src/dev.ts', 'npm/src/e2e/index.ts', 'npm/src/session/serve.ts', 'npm/src/uninstall.ts'),
  ACDE_GPU_ALLOW_CPU: pending('.github/workflows/test.yaml', 'npm/src/session/serve.ts'),
  ACDE_TEST_DESKTOP: pending('npm/src/e2e/settings.ts'),
  ACDEV_TEST_SESSION: pending('npm/src/session/sessions.ts'),
  ...Object.fromEntries(['DIRS', 'FILE', 'GUEST_HOME', 'HEADLESS', 'MARKS', 'OUT', 'PATTERN', 'RESULTS', 'RETRIES', 'TIMEOUT',
    'TRACE', 'UPDATE', 'VIDEO', 'ACDEV_WIN'].map((name) => [`ACDEV_TEST_${name}`, pending('npm/src/e2e/settings.ts')])),
}

const TEST_GATES: Readonly<Record<string, string>> = {
  ACDEV_HOST_E2E: 'runs the host tests against a real acdev-win (bun run test:host)',
  ACDEV_HOST_KEEP: 'keeps the window of the host dev test open',
  ACDEV_RUNTIME: 'the real acdev-win the host tests start',
  ACDEV_TEST_NODE: 'the node the backend tests run on',
  ACDEV_TEST_API: 'the SDK the release test packs',
  ACDEV_VM_TEST_IMAGE: 'the guest image of the VM tests',
  ACDE_APP_CALLS: 'a fixture backend reads what the runtime gives it',
  ACDE_APP_DATA: 'a fixture backend reads what the runtime gives it',
  ACDE_APP_ID: 'a fixture backend reads what the runtime gives it',
  ACDE_APP_SOCKETS: 'a fixture backend reads what the runtime gives it',
  ACDE_PLACES: 'a fixture backend reads what the runtime gives it',
  ACDEV_SDK: 'pending',
  ACDEV_HOST_RUNTIME: 'pending',
}

function files(path: string): string[] {
  if (!existsSync(path)) return []
  if (!statSync(path).isDirectory()) return CODE.test(path) ? [path] : []
  return readdirSync(path).filter((name) => !SKIPPED.has(name)).flatMap((name) => files(join(path, name)))
}

function untested(file: string, text: string): string {
  if (!file.endsWith('.rs')) return text
  const at = text.search(/^#\[cfg\(test\)\]\r?\n(?:#\[[^\n]*\]\r?\n)*mod /m)
  return at < 0 ? text : text.slice(0, at)
}

function named(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>()
  for (const file of ROOTS.flatMap((root) => files(join(REPO, root)))) {
    const path = relative(REPO, file).split(sep).join('/')
    for (const [name] of untested(file, readFileSync(file, 'utf8')).matchAll(OURS)) {
      if (!found.has(name)) found.set(name, new Set())
      found.get(name)!.add(path)
    }
  }
  return found
}

describe('environment variables: only the system\'s and the ecosystem\'s, plus the listed leftovers', () => {
  const found = named()

  test('code outside the tests names no ACDE_* / ACDEV_* variable that is not listed, and only in its listed files', () => {
    const unlisted = [...found].flatMap(([name, where]) =>
      [...where].filter((file) => !ALLOWED[name]?.files.includes(file)).map((file) => `${file}: ${name}`))
    expect(unlisted).toEqual([])
  })

  test('every listed leftover is still there (a converted one leaves the list in the same commit)', () => {
    const gone = Object.entries(ALLOWED).flatMap(([name, { files: listed }]) =>
      listed.filter((file) => !found.get(name)?.has(file)).map((file) => `${file}: ${name}`))
    expect(gone).toEqual([])
  })

  test('the tests read only the listed gates', () => {
    const reads = files(join(REPO, 'npm', 'test')).flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(READS)].map((m) => m[1]!).filter((name) => !Object.hasOwn(TEST_GATES, name))
        .map((name) => `${relative(REPO, file).split(sep).join('/')}: ${name}`))
    expect(reads).toEqual([])
  })
})
