import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { guestPassword } from './guest.ts'
import { GUEST_HARDWARE, HW_DIR, hardwareFiles, type GuestHardware } from './devices/guesthw.ts'
import { GUEST_BINARY, SUDO_SCRIPT, TOOLS_SCRIPT, agentCommand, stageTools, type ToolBinaries, type ToolsBuild } from './guesttools/index.ts'
import { KERNEL_SCRIPT, PKGS_SCRIPT, stageKernel, stagePkgs } from './kernelpkgs.ts'

export interface ProvisionSources {
  readonly acdes: string | null
  readonly acdesBin: string | null
  readonly acdesBins?: string | null
  readonly libacde: string | null
  readonly harness: string | null
  readonly kernelPkgs?: string | null
  readonly pkgs?: string | null
  readonly systemAgentBin?: string | null
  readonly managerNode?: string | null
  readonly proxyBin?: string | null
}

const ACDES_BUILDS = [
  { file: 'system-agent', source: 'systemAgentBin', flag: '--system-agent-bin', build: 'cargo build -p acde-system-agent' },
  { file: 'libacde_manager_node.so', source: 'managerNode', flag: '--manager-node', build: 'cargo build -p acde-manager-node' },
  { file: 'proxy', source: 'proxyBin', flag: '--proxy-bin', build: 'cargo build -p acde-proxy' },
] as const

export interface ProvisionOptions {
  readonly user: string
  readonly password: string
  readonly restart: boolean
}

export const PROVISION_DIR = '/opt/acdev/provision'

export const ACDES_SERVICES = ['acdes-system-agent', 'acdes-proxy'] as const

export const DOPAME_REMOVED = 'vm provision: --dopame was removed (it laid out only part of the dopame package: no '
  + 'wallpapers, cursors, sounds, icon theme or pi): install the dopame package instead, acde vm provision --pkgs DIR '
  + 'with its .pkg.tar.zst in DIR'

export const PRUNED = {
  bochs: { module: 'bochs', package: 'linux-ackernel-gpu-other' },
  hwsim: { module: 'mac80211_hwsim', package: 'linux-ackernel-wifi-other' },
} as const

export const PROVISION_SCRIPT = [
  '#!/bin/bash',
  'set -euo pipefail',
  'here=$(cd "$(dirname "$0")" && pwd)',
  'user=$1 password=$2 restart=$3',
  'step() { echo "acdev provision: $*"; }',
  'warned="$here/warnings"',
  ': >"$warned"',
  'warn() { echo "acdev provision: warning: $*" >&2; echo "$*" >>"$warned"; }',
  'note() { echo "acdev provision: note: $*" >&2; }',
  '',
  'step "a system upgrade leaves the provisioned acdes and dopame alone"',
  'awk -v want="acdes dopame" -f - /etc/pacman.conf >/etc/pacman.conf.acdev <<\'AWK\'',
  'BEGIN { count = split(want, wanted, " ") }',
  'function ignore() { print "IgnorePkg = " want; done = 1 }',
  '/^\\[/ { if (section == "options" && !done) ignore(); section = substr($0, 2, index($0, "]") - 2) }',
  'section == "options" && !done && /^[[:space:]]*IgnorePkg[[:space:]]*=/ {',
  '  line = $0',
  '  split($0, have, /[[:space:]=]+/)',
  '  for (i = 1; i <= count; i++) { found = 0; for (j in have) if (have[j] == wanted[i]) found = 1; if (!found) line = line " " wanted[i] }',
  '  print line; done = 1; next',
  '}',
  '{ print }',
  'END { if (section == "options" && !done) ignore() }',
  'AWK',
  'mv /etc/pacman.conf.acdev /etc/pacman.conf',
  '',
  'step "the package database"',
  'synced=0',
  'for try in 1 2 3; do',
  '  if pacman -Sy --noconfirm >/dev/null; then synced=1; break; fi',
  '  step "pacman -Sy failed (try $try of 3)"; sleep 5',
  'done',
  '[ "$synced" = 1 ] || warn "pacman -Sy kept failing (no network?): installing from what is there"',
  'for pkg in greetd xdg-user-dirs fcitx5 fcitx5-rime rime-pinyin-simp foot xdg-desktop-portal-gtk git; do',
  '  pacman -Q "$pkg" >/dev/null 2>&1 || pacman -S --noconfirm --needed "$pkg" >/dev/null || warn "could not install $pkg"',
  'done',
  'pacman -Q greetd >/dev/null 2>&1 || { echo "acdev provision: greetd is not installed" >&2; exit 3; }',
  '',
  'agent=',
  `if [ -x ${GUEST_BINARY} ]; then agent="${agentCommand().join(' ')}"; elif [ -x /usr/bin/acdev-agent ]; then agent=/usr/bin/acdev-agent; fi`,
  'if [ -n "$agent" ]; then',
  '  step "taking away what acde push put over the packages"',
  '  $agent overlay reset >/dev/null || warn "the agent could not reset the overlay: pushed files may cover the new packages"',
  'fi',
  ...KERNEL_SCRIPT,
  ...PKGS_SCRIPT,
  'restore() {',
  '  modinfo "$1" >/dev/null 2>&1 && return 0',
  '  step "the $1 module is missing (agentos-drivers prune removes $2): installing $2 back"',
  '  pacman -S --needed --noconfirm "$2" >/dev/null || { warn "could not install $2"; return 0; }',
  '  modinfo "$1" >/dev/null 2>&1 || depmod -a || true',
  '  modinfo "$1" >/dev/null 2>&1 || warn "$2 is installed but there is still no $1 module"',
  '}',
  `restore ${PRUNED.bochs.module} ${PRUNED.bochs.package}`,
  '',
  'sockets=',
  'if [ -f "$here/acdes/PKGBUILD" ]; then',
  '  step "acdes, laid out by its own PKGBUILD package()"',
  '  laid=$(mktemp -d /var/tmp/acdev-acdes.XXXXXX)',
  '  (',
  '    trap \'if [ "$?" -ne 0 ]; then rm -rf "$laid" || true; echo "acdev provision: the acdes PKGBUILD package() failed" >&2; exit 3; fi\' EXIT',
  '    set +u',
  '    srcdir="$here/acdes/src" pkgdir="$laid"',
  '    unset CARGO_TARGET_DIR',
  '    . "$here/acdes/PKGBUILD"',
  `    missing=$(pacman -T "\${depends[@]}" || true)`,
  '    if [ -n "$missing" ]; then',
  '      step "the acdes dependencies not installed yet: $(echo $missing)"',
  '      pacman -S --needed --noconfirm $missing >/dev/null || warn "could not install all of: $(echo $missing)"',
  '    fi',
  '    package',
  '  )',
  '  tar -C "$laid" -cf - . | tar -C / -xpf - --no-overwrite-dir || { rm -rf "$laid"; echo "acdev provision: laying acdes onto / failed" >&2; exit 3; }',
  `  sockets=$(find "$laid/usr/lib/systemd/system" -maxdepth 1 -name '*.socket' -printf '%f\\n' 2>/dev/null | sort || true)`,
  '  rm -rf "$laid"',
  '  systemd-sysusers',
  '  for conf in /usr/lib/tmpfiles.d/acde*.conf; do',
  '    [ ! -f "$conf" ] || systemd-tmpfiles --create "$conf"',
  '  done',
  '  chown -R greeter:greeter /var/lib/acde/greeter',
  '  glib-compile-schemas /usr/share/glib-2.0/schemas 2>/dev/null || true',
  'fi',
  '[ -x /usr/bin/acdes ] || { echo "acdev provision: /usr/bin/acdes is missing: give --pkgs (an acdes package) or --acdes the first time" >&2; exit 3; }',
  'systemctl daemon-reload',
  'for unit in $(systemctl list-units --type=service --state=active --plain --no-legend "acdes-*.service" | cut -d" " -f1); do',
  `  case " ${ACDES_SERVICES.map((unit) => `${unit}.service`).join(' ')} " in *" $unit "*) continue ;; esac`,
  '  step "$unit runs a replaced acdes binary: restarting it"',
  '  systemctl restart "$unit" || warn "$unit did not restart"',
  'done',
  'for unit in $sockets; do',
  '  step "$unit (laid out again: enabled and restarted so it listens now, not only after a reboot)"',
  '  systemctl enable "$unit" >/dev/null 2>&1 || true',
  '  systemctl restart "$unit" || warn "$unit did not start"',
  '  systemctl is-active --quiet "$unit" || warn "$unit is not listening"',
  'done',
  `for unit in ${ACDES_SERVICES.join(' ')}; do`,
  '  [ -f "/usr/lib/systemd/system/$unit.service" ] || continue',
  '  step "$unit (enabled by the acdes package; enabled again in case an older one left it off)"',
  '  systemctl enable "$unit" >/dev/null 2>&1 || warn "could not enable $unit"',
  '  systemctl restart "$unit" || warn "$unit did not start"',
  'done',
  '',
  'if [ -f "$here/harness/dopame-harness" ]; then',
  '  step "the dopame-harness build"',
  '  install -Dm755 "$here/harness/dopame-harness" /usr/lib/dopame/dopame-harness',
  'fi',
  '',
  'step "the user $user"',
  'if ! id "$user" >/dev/null 2>&1; then',
  '  groups=$(for g in wheel video input audio render seat; do if getent group "$g" >/dev/null; then printf \'%s,\' "$g"; fi; done)',
  '  if [ -n "$groups" ]; then useradd -m -G "$(printf %s "$groups" | sed \'s/,$//\')" "$user"; else useradd -m "$user"; fi',
  'fi',
  'printf \'%s:%s\\n\' "$user" "$password" | chpasswd',
  'faillock --user "$user" --reset 2>/dev/null || true',
  'su - "$user" -c \'LC_ALL=C.UTF-8 xdg-user-dirs-update --force\' >/dev/null 2>&1 || true',
  '',
  'if [ -d "$here/tools" ]; then',
  ...TOOLS_SCRIPT.map((line) => `  ${line}`),
  '  step "sudo rules for $user: the dopame guest checks swap the environment of its session agent unit"',
  `  if [ -x ${HW_DIR}/${SUDO_SCRIPT} ]; then ${HW_DIR}/${SUDO_SCRIPT} "$user" || warn "no sudo rules for $user"; fi`,
  'fi',
  '',
  'if [ -d "$here/hw" ]; then',
  `  step "simulated hardware: packages, and the units ${HW_DIR} has"`,
  `  if grep -qx acdev-wifi.service "$here/hw/on"; then restore ${PRUNED.hwsim.module} ${PRUNED.hwsim.package}; fi`,
  '  while read -r pkg; do',
  '    [ -n "$pkg" ] || continue',
  '    pacman -Q "$pkg" >/dev/null 2>&1 || pacman -S --noconfirm --needed "$pkg" >/dev/null || warn "could not install $pkg"',
  '  done <"$here/hw/packages"',
  '  if [ -f "$here/hw/btvirt" ]; then install -Dm755 "$here/hw/btvirt" /usr/local/bin/btvirt; fi',
  '  if grep -qx acdev-bt.service "$here/hw/on" && ! command -v btvirt >/dev/null; then',
  '    step "btvirt (no Arch package has it): building emulator/btvirt from the source of the installed bluez"',
  `    ${HW_DIR}/acdev-btvirt-build \\`,
  '      || note "btvirt could not be built, so the simulated Bluetooth stays off (--btvirt FILE takes a prebuilt one)"',
  '  fi',
  '  while read -r unit; do',
  '    [ -n "$unit" ] || continue',
  '    systemctl disable --now "$unit" >/dev/null 2>&1 || true',
  '    step "$unit is off"',
  '  done <"$here/hw/off"',
  '  systemctl daemon-reload',
  '  while read -r name; do',
  '    [ -n "$name" ] || continue',
  '    systemctl enable "$name" >/dev/null 2>&1 || warn "could not enable $name"',
  '    systemctl restart "$name" || warn "$name did not start"',
  '    journalctl -u "$name" -n 2 --no-pager -o cat 2>/dev/null | grep "^acdev-" | sed "s/^/acdev provision: /" || true',
  '  done <"$here/hw/on"',
  'fi',
  '',
  'step "greetd runs the acdes login screen"',
  'for g in video input; do if getent group "$g" >/dev/null; then usermod -aG "$g" greeter; fi; done',
  'mkdir -p /etc/greetd',
  'vt=$(grep -m1 -E "^[[:space:]]*vt[[:space:]]*=" /etc/greetd/config.toml 2>/dev/null || true)',
  '{',
  '  [ -z "$vt" ] || printf \'[terminal]\\n%s\\n\\n\' "$vt"',
  '  cat <<\'EOF\'',
  '[default_session]',
  'command = "/usr/bin/acdes --greeter"',
  'user = "greeter"',
  'EOF',
  '} >/etc/greetd/config.toml',
  'systemctl enable greetd >/dev/null 2>&1 || true',
  'if [ "$restart" = 1 ]; then',
  '  step "restarting greetd"',
  '  systemctl restart greetd',
  'fi',
  'if [ -s "$warned" ]; then',
  '  echo "acdev provision: done with $(wc -l <"$warned") warning(s), so it exits 4:" >&2',
  '  sed "s/^/acdev provision:   /" "$warned" >&2',
  '  exit 4',
  'fi',
  'step "done: log in as $user"',
  '',
].join('\n')

function need(path: string, what: string): string {
  const full = resolve(path)
  if (!existsSync(full)) throw new Error(`vm provision: ${what} ${path} does not exist`)
  return full
}

function stageAcdes(stage: string, sources: ProvisionSources): void {
  if (!sources.acdes) {
    if (sources.acdesBin || sources.acdesBins) {
      throw new Error('vm provision: --acdes-bin and --acdes-bins: each needs --acdes (the acdes checkout, for its PKGBUILD)')
    }
    return
  }
  if (!sources.acdesBin && !sources.acdesBins) throw new Error('vm provision: --acdes needs --acdes-bins DIR (every program of the guest build) or --acdes-bin')
  const repo = need(sources.acdes, '--acdes')
  const src = join(stage, 'acdes', 'src')
  cpSync(need(join(repo, 'packaging', 'arch', 'PKGBUILD'), 'the acdes PKGBUILD'), join(stage, 'acdes', 'PKGBUILD'))
  cpSync(join(repo, 'packaging'), join(src, 'acdes', 'packaging'), { recursive: true })
  for (const path of pkgbuildPaths(readFileSync(join(stage, 'acdes', 'PKGBUILD'), 'utf8'))) {
    cpSync(need(join(repo, path), 'what the acdes PKGBUILD installs,'), join(src, 'acdes', path), { recursive: true })
  }
  const release = join(src, 'target', 'release')
  mkdirSync(release, { recursive: true })
  if (sources.acdesBins) cpSync(need(sources.acdesBins, '--acdes-bins'), release, { recursive: true })
  if (sources.acdesBin) cpSync(need(sources.acdesBin, '--acdes-bin'), join(release, 'acdes'))
  const pkgbuild = readFileSync(join(stage, 'acdes', 'PKGBUILD'), 'utf8')
  for (const { file, source, flag } of ACDES_BUILDS) {
    const given = sources[source]
    if (given) cpSync(need(given, flag), join(release, file))
  }
  const missing = pkgbuildReleases(pkgbuild).filter((file) => !existsSync(join(release, file)))
  if (missing.length > 0) {
    throw new Error(`vm provision: this acdes PKGBUILD installs ${missing.join(', ')} from target/release: give --acdes-bins DIR with every program it builds`)
  }
  const license = sources.libacde ? join(resolve(sources.libacde), 'LICENSE') : null
  mkdirSync(join(src, 'libacde'), { recursive: true })
  if (license && existsSync(license)) cpSync(license, join(src, 'libacde', 'LICENSE'))
  else writeFileSync(join(src, 'libacde', 'LICENSE'), '')
}

export function pkgbuildReleases(pkgbuild: string): string[] {
  return [...new Set([...pkgbuild.matchAll(/\$\(_target\)\/release\/([A-Za-z0-9._-]+)/g)].map(([, file]) => file!))]
}

export function pkgbuildPaths(pkgbuild: string): string[] {
  const used = [...pkgbuild.matchAll(/\$\{?srcdir\}?\/acdes\/([A-Za-z0-9._@/*-]+)/g)].map(([, path]) => path!)
  const plain = used.map((path) => (path.includes('*') ? path.slice(0, path.indexOf('*')).replace(/[^/]*$/, '') : path).replace(/\/+$/, ''))
  return [...new Set(plain.filter((path) => path !== '' && !path.split('/').includes('..')))]
}

function stageHarness(stage: string, sources: ProvisionSources): void {
  if (!sources.harness) return
  mkdirSync(join(stage, 'harness'), { recursive: true })
  cpSync(need(sources.harness, '--harness'), join(stage, 'harness', 'dopame-harness'))
}

export interface HardwareChoice {
  readonly on: readonly GuestHardware[]
  readonly off: readonly GuestHardware[]
  readonly btvirt?: string | null
}

function stageHardware(stage: string, { on, off, btvirt }: HardwareChoice): void {
  const dir = join(stage, 'hw')
  const { units, packages, off: stopped } = hardwareFiles(on, off)
  mkdirSync(dir, { recursive: true })
  const lines = (names: readonly string[]) => names.map((name) => `${name}\n`).join('')
  writeFileSync(join(dir, 'on'), lines(Object.keys(units)))
  writeFileSync(join(dir, 'off'), lines(stopped))
  writeFileSync(join(dir, 'packages'), lines(packages))
  if (btvirt && on.includes('bluetooth')) cpSync(need(btvirt, '--btvirt'), join(dir, 'btvirt'))
}

export interface GuestTools {
  readonly binaries: ToolBinaries
  readonly build: ToolsBuild
}

export function stageProvision(
  sources: ProvisionSources, hardware: HardwareChoice = { on: GUEST_HARDWARE, off: [] }, tools: GuestTools | null = null,
): string {
  const stage = mkdtempSync(join(tmpdir(), 'acdev-provision-'))
  try {
    stageAcdes(stage, sources)
    stageHarness(stage, sources)
    stageHardware(stage, hardware)
    if (tools) stageTools(stage, tools.binaries, tools.build)
    if (sources.kernelPkgs) stageKernel(stage, sources.kernelPkgs)
    if (sources.pkgs) stagePkgs(stage, sources.pkgs)
    writeFileSync(join(stage, 'provision.sh'), PROVISION_SCRIPT, { mode: 0o755 })
    return stage
  } catch (error) {
    rmSync(stage, { recursive: true, force: true })
    throw error
  }
}

export function provisionOptions(flags: ReadonlyMap<string, string>): ProvisionOptions {
  return { user: flags.get('user') ?? 'tester', password: guestPassword(flags.get('password')), restart: !flags.has('no-restart') }
}

export function provisionSources(flags: ReadonlyMap<string, string>): ProvisionSources {
  if (flags.has('dopame')) throw new Error(DOPAME_REMOVED)
  const get = (name: string) => flags.get(name) ?? null
  return {
    acdes: get('acdes'), acdesBin: get('acdes-bin'), acdesBins: get('acdes-bins'), libacde: get('libacde'), harness: get('harness'),
    kernelPkgs: get('kernel-pkgs'), pkgs: get('pkgs'), systemAgentBin: get('system-agent-bin'), managerNode: get('manager-node'),
    proxyBin: get('proxy-bin'),
  }
}
