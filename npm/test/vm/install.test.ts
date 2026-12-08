import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Machine } from '../../src/vm/machine.ts'
import {
  acceleratorFailed, BOOT, copyVars, emptyDisk, FIX_BOOT, GUEST_PATH, InstallerChanged, installPlan, installStatus, IsoInstall, isoIsNewer,
  qemuErrors, stamp, TARGET,
} from '../../src/vm/image/install.ts'
import { tmp, WINDOWS } from '../helpers.ts'

describe('acdev vm fetch from the ISO', () => {
  test('the ISO wins only when its time stamp is newer than the published image', () => {
    expect(stamp('dopameos-20261122T062717Z-x86_64.iso')).toBe('20261122T062717Z')
    expect(isoIsNewer('dopameos-20261122T062717Z-x86_64.iso', 'dopameos-20261114T054429Z-x86_64.qcow2')).toBe(true)
    expect(isoIsNewer('dopameos-20261114T054429Z-x86_64.iso', 'dopameos-20261114T054429Z-x86_64.qcow2')).toBe(false)
    expect(isoIsNewer('dopameos-20261122T062717Z-x86_64.iso', '')).toBe(true)
    expect(isoIsNewer('dopameos-x86_64.iso', 'dopameos-20261114T054429Z-x86_64.qcow2')).toBe(false)
  })

  test('the empty disk is the one disk that is free and has no partitions', () => {
    const probe = JSON.stringify({ disks: [
      { path: '/dev/sr0', busy: true, partitions: [] },
      { path: '/dev/vda', busy: false, partitions: [] },
      { path: '/dev/vdb', busy: false, partitions: [{ path: '/dev/vdb1' }] },
    ] })
    expect(emptyDisk(probe)).toBe('/dev/vda')
    expect(() => emptyDisk(JSON.stringify({ disks: [] }))).toThrow('not one empty disk')
  })

  test('an answer of another shape is the installer changing, not the installation failing', () => {
    expect(() => emptyDisk('not json')).toThrow(InstallerChanged)
    expect(() => emptyDisk(JSON.stringify({ drives: [] }))).toThrow(InstallerChanged)
    expect(() => emptyDisk(JSON.stringify({ disks: [{ name: '/dev/vda' }] }))).toThrow(InstallerChanged)
    expect(() => installStatus(JSON.stringify({ phase: 'done' }))).toThrow(InstallerChanged)
  })

  test('the status gives the step, out of how many, and its name when there is one', () => {
    expect(installStatus('')).toBe(null)
    expect(installStatus('{"state": "running"')).toBe(null)
    expect(installStatus(JSON.stringify({ state: 'running', step: 1, steps: ['partition', 'copy', 'boot'] })))
      .toEqual({ state: 'running', step: 2, steps: 3, name: 'copy' })
    expect(installStatus(JSON.stringify({ state: 'done', step: 2, steps: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] })))
      .toEqual({ state: 'done', step: 3, steps: 3, name: 'c' })
    const ces = ['step.partition', 'step.format', 'step.copy', 'step.settings', 'step.kernels', 'step.user', 'step.boot', 'step.finish']
    expect(installStatus(JSON.stringify({ state: 'done', step: 8, steps: ces, percent: null, detail: null, error: null })))
      .toEqual({ state: 'done', step: 8, steps: 8, name: null })
  })

  test('the plan installs the whole disk, portable, with the password only in the plan', () => {
    const plan = JSON.parse(installPlan('/dev/vda', 'secret')) as Record<string, unknown>
    expect(plan['where']).toEqual({ mode: 'disk', disk: '/dev/vda' })
    expect(plan['portable']).toBe(true)
    expect(plan['password']).toBe('secret')
    expect(FIX_BOOT('/dev/vda')).toContain("lsblk -lnpo NAME,PARTTYPE /dev/vda")
  })

  test('the CES ISO (NixOS, acinstaller 0.1.0): its probe gives the empty disk, its installed system keeps its boot entries', () => {
    const probe = JSON.stringify({
      uefi: true, arch: 'x86_64', source: '/run/current-system/sw/bin/dopame-install', minRoot: 21474836480, espSize: 1073741824,
      disks: [{
        path: '/dev/vda', model: null, size: 34359738368, transport: 'virtio', removable: false, table: null, sectorSize: 512,
        busy: false, partitions: [], free: [],
      }],
      dopame: null, timezones: ['Asia/Shanghai'], activation: false,
    })
    expect(emptyDisk(probe)).toBe('/dev/vda')
    expect(GUEST_PATH).toBe('export PATH="/run/current-system/sw/bin:$PATH"')
    const script = FIX_BOOT('/dev/vda')
    const branch = script.slice(script.indexOf('if [ -e "$t/etc/mkinitcpio.conf" ]; then'), script.indexOf('\nfi\n') + 3)
    expect(branch.split('\n')).toEqual([
      'if [ -e "$t/etc/mkinitcpio.conf" ]; then',
      'sed -i \'s/ autodetect//\' "$t/etc/mkinitcpio.conf"',
      'sed -i \'/^LINUX_OPTIONS=/s/"$/ console=tty0 console=ttyS0,115200n8"/\' "$t/etc/sdboot-manage.conf"',
      'arch-chroot "$t" sh -c \'mkinitcpio -P && sdboot-manage gen\'',
      `echo '${BOOT.fixed}'`,
      'else',
      `echo '${BOOT.kept}'`,
      'fi',
    ])
    expect(script).toContain(`t=${TARGET}\nmkdir -p "$t"\nmount -t acfs "$root" "$t"\nmount "$esp" "$t/boot"\nif [ -e`)
    expect(script.endsWith('sync\numount -R "$t"')).toBe(true)
  })
})

describe('socket paths stay under the AF_UNIX limit', () => {
  const long = '/home/dev/.local/share/acdev/vm/images/.install-dopameos-20261122T062717Z-x86_64.from-iso.qcow2'

  test('a deep VM directory puts its sockets in a short directory of their own', () => {
    const machine = new Machine({ ACDEV_VM_DIR: long, XDG_RUNTIME_DIR: '/run/user/1000' }, { platform: 'linux', arch: 'x64' })
    expect(join(long, 'run', 'qmp.sock').length).toBeGreaterThan(Machine.SOCKET_PATH_MOST)
    for (const path of [machine.qmp, machine.qga, join(machine.sockets, 'devd.sock')]) {
      expect(path.length).toBeLessThanOrEqual(Machine.SOCKET_PATH_MOST)
      expect(path.startsWith('/run/user/1000/acdev-')).toBe(true)
    }
  })

  test('a short VM directory keeps them in run/', () => {
    const machine = new Machine({ ACDEV_VM_DIR: '/tmp/vm' }, { platform: 'linux', arch: 'x64' })
    expect(machine.qmp).toBe('/tmp/vm/run/qmp.sock')
  })
})

describe('the installer VM that does not start', () => {
  test.skipIf(WINDOWS)('the variable store is copied writable from a read-only template (the Nix store\'s are 0444)', () => {
    const dir = tmp()
    const template = join(dir, 'OVMF_VARS.fd')
    writeFileSync(template, 'vars')
    chmodSync(template, 0o444)
    copyVars(template, join(dir, 'vars.fd'))
    expect(statSync(join(dir, 'vars.fd')).mode & 0o777).toBe(0o644)
    expect(readFileSync(join(dir, 'vars.fd'), 'utf8')).toBe('vars')
  })

  test('only an error that names the accelerator is the accelerator failing', () => {
    const vars = "qemu-system-x86_64: -drive if=pflash,format=raw,file=/w/vars.fd: Could not open '/w/vars.fd': Permission denied"
    expect(qemuErrors(`starting\n${vars}\n`)).toEqual([vars])
    expect(acceleratorFailed(vars)).toBe(false)
    expect(acceleratorFailed('qemu-system-x86_64: -accel kvm: failed to initialize kvm: Permission denied')).toBe(true)
    expect(acceleratorFailed('Could not access KVM kernel module: No such file or directory\nqemu-system-x86_64: failed to initialize kvm')).toBe(true)
    expect(acceleratorFailed('qemu-system-aarch64: -accel hvf: Error: HV_UNSUPPORTED')).toBe(true)
    expect(acceleratorFailed('C:\\qemu\\qemu-system-x86_64.exe: WHPX: No accelerator found')).toBe(true)
    expect(acceleratorFailed(''), 'nothing to go by: emulating may still start it').toBe(true)
  })

  // A QEMU that, like the real one, cannot open a variable store it may not write, fails KVM when FAKE_KVM=fail, and
  // otherwise stops with an error of its own.
  const QEMU = `#!/bin/sh
for a in "$@"; do case "$a" in if=pflash,format=raw,file=*) vars="\${a#if=pflash,format=raw,file=}";; esac; done
case " $* " in *" -accel kvm "*) if [ "$FAKE_KVM" = fail ]; then echo "qemu-system-x86_64: -accel kvm: failed to initialize kvm: No such file or directory" >&2; exit 1; fi;; esac
if [ ! -w "$vars" ]; then echo "qemu-system-x86_64: -drive if=pflash,format=raw,file=$vars: Could not open '$vars': Permission denied" >&2; exit 1; fi
echo "qemu-system-x86_64: the fake QEMU stops here" >&2
exit 1
`

  function installer(kvm: string): { machine: Machine; lines: string[]; run: () => Promise<string> } {
    const root = tmp()
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'qemu-system-x86_64'), QEMU, { mode: 0o755 })
    writeFileSync(join(bin, 'qemu-img'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    for (const name of ['OVMF_CODE.fd', 'OVMF_VARS.fd']) {
      writeFileSync(join(root, name), 'firmware')
      chmodSync(join(root, name), 0o444)
    }
    const env = {
      ...process.env, ACDEV_VM_DIR: join(root, 'vm'), ACDEV_QEMU_DIR: bin, ACDEV_VM_ARCH: 'x86_64', FAKE_KVM: kvm,
      OVMF_CODE: join(root, 'OVMF_CODE.fd'), OVMF_VARS: join(root, 'OVMF_VARS.fd'),
    }
    const linux = { platform: 'linux', arch: 'x64' } as const
    const machine = new Machine(env, linux)
    const name = 'dopameos-test-x86_64.from-iso.qcow2'
    const work = new Machine({ ...env, ACDEV_VM_DIR: join(machine.images, `.install-${name}`) }, linux)
    const lines: string[] = []
    const run = () => new IsoInstall(machine, work, true, name, (line) => lines.push(line)).run(join(root, 'x.iso'), join(machine.images, name))
    return { machine, lines, run }
  }

  test.skipIf(WINDOWS)('a failure that is not the accelerator\'s is said as QEMU said it, with no second run under TCG, and its log stays', async () => {
    const { machine, lines, run } = installer('')
    const error = await run().then(() => null, (e: Error) => e)
    expect(error?.message).toContain('vm: the installer VM did not start: qemu-system-x86_64: the fake QEMU stops here')
    expect(error?.message).not.toContain('Permission denied')
    expect(lines.join('\n')).not.toContain('TCG')
    const kept = join(machine.logs, 'install-dopameos-test-x86_64.from-iso.qcow2.qemu.log')
    expect(error?.message).toContain(`see ${kept}`)
    expect(readFileSync(kept, 'utf8')).toContain('the fake QEMU stops here')
    expect(existsSync(join(machine.images, '.install-dopameos-test-x86_64.from-iso.qcow2'))).toBe(false)
  })

  test.skipIf(WINDOWS)('KVM failing falls back to TCG once, and the error is what TCG then said', async () => {
    const { lines, run } = installer('fail')
    const error = await run().then(() => null, (e: Error) => e)
    expect(lines.filter((line) => line.includes('KVM did not start the installer VM: emulating (TCG)'))).toHaveLength(1)
    expect(error?.message).toContain('the fake QEMU stops here')
    expect(error?.message).not.toContain('failed to initialize kvm')
  })
})

