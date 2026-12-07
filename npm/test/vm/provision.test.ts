import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readlinkSync, rmSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, tmp } from '../helpers.ts'
import {
  DOPAME_REMOVED, PROVISION_SCRIPT, pkgbuildPaths, provisionOptions, provisionSources, stageProvision,
} from '../../src/vm/provision.ts'

afterAll(cleanup)

describe('acdev vm provision', () => {
  test('stages acdes for its own PKGBUILD, the harness and the script', () => {
    const repo = tmp()
    mkdirSync(join(repo, 'acdes', 'packaging', 'arch'), { recursive: true })
    writeFileSync(join(repo, 'acdes', 'packaging', 'arch', 'PKGBUILD'), 'package() { :; }\n')
    for (const bin of ['acdes-bin', 'harness']) writeFileSync(join(repo, bin), bin)
    const sources = {
      acdes: join(repo, 'acdes'), acdesBin: join(repo, 'acdes-bin'), libacde: null, harness: join(repo, 'harness'),
    }
    const stage = stageProvision(sources)
    try {
      for (const file of ['provision.sh', 'acdes/PKGBUILD', 'acdes/src/target/release/acdes',
        'acdes/src/acdes/packaging/arch/PKGBUILD', 'harness/dopame-harness']) {
        expect(existsSync(join(stage, file))).toBe(true)
      }
      expect(readFileSync(join(stage, 'provision.sh'), 'utf8')).toBe(PROVISION_SCRIPT)
      expect(existsSync(join(stage, 'dopame'))).toBe(false)
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
    expect(() => stageProvision({ ...sources, acdesBin: null })).toThrow('--acdes needs --acdes-bin')
    expect(() => stageProvision({ ...sources, acdes: null })).toThrow('needs --acdes')
    const src = ['$', '{srcdir}/acdes'].join('')
    expect(pkgbuildPaths(`install -Dm644 "${src}/protocol/a/policy.json" x\ncp $srcdir/acdes/docs/*.md y\n`
      + `z "${src}/../etc/passwd" "${src}/protocol/a/policy.json"`)).toEqual(['protocol/a/policy.json', 'docs'])
    mkdirSync(join(repo, 'acdes', 'protocol'), { recursive: true })
    writeFileSync(join(repo, 'acdes', 'protocol', 'policy.json'), '{}')
    writeFileSync(join(repo, 'acdes', 'packaging', 'arch', 'PKGBUILD'), `package() { install "${src}/protocol/policy.json"; }\n`)
    const used = stageProvision(sources)
    try {
      expect(existsSync(join(used, 'acdes/src/acdes/protocol/policy.json'))).toBe(true)
    } finally {
      rmSync(used, { recursive: true, force: true })
    }
    writeFileSync(join(repo, 'acdes', 'packaging', 'arch', 'PKGBUILD'), `package() { install "${src}/docs/gone.md"; }\n`)
    expect(() => stageProvision(sources)).toThrow('docs/gone.md')
    writeFileSync(join(repo, 'acdes', 'packaging', 'arch', 'PKGBUILD'), 'package() { install "$(_target)/release/system-agent"; }\n')
    expect(() => stageProvision(sources)).toThrow('installs system-agent from target/release: give --acdes-bins DIR')
    writeFileSync(join(repo, 'system-agent'), 'system-agent')
    const withAgent = stageProvision({ ...sources, systemAgentBin: join(repo, 'system-agent') })
    try {
      expect(existsSync(join(withAgent, 'acdes/src/target/release/system-agent'))).toBe(true)
    } finally {
      rmSync(withAgent, { recursive: true, force: true })
    }
    const node = `install -Dm755 "$(_target)/release/libacde_manager_node.so" "${['$', '{pkgdir}'].join('')}/usr/lib/acdes/manager.node"`
    writeFileSync(join(repo, 'acdes', 'packaging', 'arch', 'PKGBUILD'), `package() { ${node}; }\n`)
    expect(() => stageProvision(sources)).toThrow('installs libacde_manager_node.so from target/release')
    writeFileSync(join(repo, 'manager.so'), 'node module')
    const withNode = stageProvision({ ...sources, managerNode: join(repo, 'manager.so') })
    try {
      expect(readFileSync(join(withNode, 'acdes/src/target/release/libacde_manager_node.so'), 'utf8')).toBe('node module')
    } finally {
      rmSync(withNode, { recursive: true, force: true })
    }
    expect(provisionSources(new Map([['manager-node', '/m.so']])).managerNode).toBe('/m.so')
    const bins = join(repo, 'bins')
    mkdirSync(bins, { recursive: true })
    for (const file of ['acdes', 'proxy', 'greeter-look']) writeFileSync(join(bins, file), file)
    writeFileSync(join(repo, 'acdes', 'packaging', 'arch', 'PKGBUILD'),
      'package() { install "$(_target)/release/acdes" a; install "$(_target)/release/greeter-look" b; install "$(_target)/release/proxy" c; }\n')
    const fromDir = stageProvision({ ...sources, acdesBin: null, acdesBins: bins })
    try {
      expect(readFileSync(join(fromDir, 'acdes/src/target/release/greeter-look'), 'utf8')).toBe('greeter-look')
    } finally {
      rmSync(fromDir, { recursive: true, force: true })
    }
    rmSync(join(bins, 'greeter-look'))
    expect(() => stageProvision({ ...sources, acdesBin: null, acdesBins: bins })).toThrow('installs greeter-look from target/release')
    expect(provisionSources(new Map([['acdes-bins', '/b']])).acdesBins).toBe('/b')
    writeFileSync(join(repo, 'acdes', 'packaging', 'arch', 'PKGBUILD'), 'package() { install -Dm755 "$(_target)/release/proxy" x; }\n')
    expect(() => stageProvision(sources)).toThrow('installs proxy from target/release')
    writeFileSync(join(repo, 'proxy'), 'proxy')
    const withProxy = stageProvision({ ...sources, proxyBin: join(repo, 'proxy') })
    try {
      expect(readFileSync(join(withProxy, 'acdes/src/target/release/proxy'), 'utf8')).toBe('proxy')
    } finally {
      rmSync(withProxy, { recursive: true, force: true })
    }
    expect(provisionSources(new Map([['proxy-bin', '/p']])).proxyBin).toBe('/p')
  })

  test.each(['libacde', 'libacde-next'])('stages the real license requested by %s recipes', (name) => {
    const root = tmp()
    const repo = join(root, 'acdes')
    const recipe = join(repo, 'packaging', 'arch', 'PKGBUILD')
    mkdirSync(join(recipe, '..'), { recursive: true })
    writeFileSync(recipe, 'package() { install "${srcdir}/' + name + '/LICENSE" "${pkgdir}/LICENSE"; }\n')
    const binary = join(root, 'acdes-bin')
    writeFileSync(binary, 'acdes')
    const libacde = join(root, name)
    const sources = { acdes: repo, acdesBin: binary, libacde: null, harness: null }
    expect(() => stageProvision(sources)).toThrow(`missing ${name}/LICENSE`)

    mkdirSync(libacde)
    writeFileSync(join(libacde, 'LICENSE'), 'the license\n')
    const stage = stageProvision(sources)
    try {
      expect(readFileSync(join(stage, 'acdes', 'src', name, 'LICENSE'), 'utf8')).toBe('the license\n')
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }

    const given = join(root, 'explicit')
    mkdirSync(given)
    writeFileSync(join(given, 'LICENSE'), '')
    expect(() => stageProvision({ ...sources, libacde: given })).toThrow(`missing ${name}/LICENSE`)
    writeFileSync(join(given, 'LICENSE'), 'explicit license\n')
    const explicit = stageProvision({ ...sources, libacde: given })
    try {
      expect(readFileSync(join(explicit, 'acdes', 'src', name, 'LICENSE'), 'utf8')).toBe('explicit license\n')
    } finally {
      rmSync(explicit, { recursive: true, force: true })
    }
  })

  test.each([true, false])('package() only applies the archive and continues when its install commands succeed (%p)', (missing) => {
    const here = tmp()
    mkdirSync(join(here, 'acdes', 'src'), { recursive: true })
    if (!missing) writeFileSync(join(here, 'acdes', 'src', 'fixture'), 'present\n')
    writeFileSync(join(here, 'acdes', 'PKGBUILD'), [
      'depends=()',
      'package() {',
      '  install -m 644 "$srcdir/fixture" "$pkgdir/fixture"',
      '  echo "package continued"',
      '}',
    ].join('\n'))
    const block = PROVISION_SCRIPT.slice(PROVISION_SCRIPT.indexOf('sockets=\n'), PROVISION_SCRIPT.indexOf('  systemd-sysusers\n'))
      .replace('mktemp -d /var/tmp/acdev-acdes.XXXXXX', 'mktemp -d "$here/laid.XXXXXX"')
    const script = ['set -euo pipefail', 'here=$1', 'step() { :; }', 'pacman() { :; }',
      'tar() { if [ "$1" = -C ] && [ "$2" = / ]; then echo "archive applied"; fi; }',
      block, 'fi', 'echo "would configure greetd"'].join('\n')
    const run = Bun.spawnSync(['bash', '-c', script, 'fixture', here])
    const stdout = run.stdout.toString()
    if (missing) {
      expect(run.exitCode, stdout).toBe(3)
      expect(run.stderr.toString()).toContain('the acdes PKGBUILD package() failed')
      expect(stdout).toBe('')
    } else {
      expect(run.exitCode, run.stderr.toString()).toBe(0)
      expect(stdout.trim()).toBe('package continued\narchive applied\nwould configure greetd')
    }
    expect(readdirSync(here)).toEqual(['acdes'])
  })

  test('the script lays out acdes by package(), sets the user and greetd, and takes the defaults it is told', () => {
    const lines = ['. "$here/acdes/PKGBUILD"', 'printf \'%s:%s\\n\' "$user" "$password" | chpasswd', 'command = "/usr/bin/acdes --greeter"', 'pacman -Sy',
      'for unit in acdes-system-agent acdes-proxy; do', '/usr/lib/acdev/acdev-dev-sudo "$user"']
    for (const line of lines) {
      expect(PROVISION_SCRIPT).toContain(line)
    }
    expect(PROVISION_SCRIPT).toContain('install -Dm755 "$here/harness/dopame-harness" /usr/lib/dopame/dopame-harness')
    expect(PROVISION_SCRIPT).not.toContain('/usr/share/acde/packages/dopame')
    expect(provisionOptions(new Map(), {})).toEqual({ user: 'tester', password: 'dopame-dev', restart: true })
    expect(provisionOptions(new Map([['user', 'qa'], ['no-restart', '']]), { ACDEV_VM_PASSWORD: 'x' })).toEqual({ user: 'qa', password: 'x', restart: false })
  })

  test('package() lays acdes into an empty pkgdir, then tar puts it on / without touching existing folders', () => {
    expect(PROVISION_SCRIPT).toContain('srcdir="$here/acdes/src" pkgdir="$laid"')
    expect(PROVISION_SCRIPT).not.toContain('pkgdir=""')
    expect(PROVISION_SCRIPT).toContain('tar -C "$laid" -cf - . | tar -C / -xpf - --no-overwrite-dir')
    expect(PROVISION_SCRIPT).not.toContain('ln -sf acdes /usr/bin/acdert')
    const checked = Bun.spawnSync(['bash', '-n'], { stdin: new TextEncoder().encode(PROVISION_SCRIPT) })
    expect(checked.exitCode, checked.stderr.toString()).toBe(0)
  })

  test('the sockets package() lays out are enabled and restarted, so a second provision listens without a reboot', () => {
    const laid = PROVISION_SCRIPT.indexOf("sockets=$(find \"$laid/usr/lib/systemd/system\" -maxdepth 1 -name '*.socket'")
    expect(laid).toBeGreaterThan(-1)
    expect(laid).toBeLessThan(PROVISION_SCRIPT.indexOf('  rm -rf "$laid"\n  systemd-sysusers'))
    const loop = PROVISION_SCRIPT.indexOf('for unit in $sockets; do')
    expect(loop).toBeGreaterThan(PROVISION_SCRIPT.indexOf('systemctl daemon-reload'))
    expect(PROVISION_SCRIPT.slice(loop)).toContain('systemctl restart "$unit" || warn "$unit did not start"')
    expect(PROVISION_SCRIPT.slice(loop)).toContain('systemctl is-active --quiet "$unit" || warn "$unit is not listening"')
  })

  test.skipIf(process.platform !== 'linux')('laying out twice from scratch: the links package() makes replace the ones the last run left', () => {
    const root = tmp()
    const lay = (target: string) => {
      const laid = join(root, `laid-${target.length}`)
      mkdirSync(join(laid, 'wants'), { recursive: true })
      symlinkSync(target, join(laid, 'wants', 'acdes-greeter-look.socket'))
      const tar = `tar -C "${laid}" -cf - . | tar -C "${join(root, 'slash')}" -xpf - --no-overwrite-dir`
      const result = Bun.spawnSync(['bash', '-c', `set -euo pipefail; mkdir -p "${join(root, 'slash')}"; ${tar}`])
      expect(result.exitCode, result.stderr.toString()).toBe(0)
    }
    lay('../old.socket')
    lay('../acdes-greeter-look.socket')
    expect(readlinkSync(join(root, 'slash', 'wants', 'acdes-greeter-look.socket'))).toBe('../acdes-greeter-look.socket')
  })

  test('--dopame is gone: it stops with the way to install the dopame package instead', () => {
    expect(() => provisionSources(new Map([['dopame', '/src/dopame']]))).toThrow(DOPAME_REMOVED)
    expect(DOPAME_REMOVED).toContain('acdev vm provision --pkgs DIR')
    expect(provisionSources(new Map([['harness', '/h'], ['pkgs', '/p']]))).toMatchObject({ harness: '/h', pkgs: '/p' })
  })
})
