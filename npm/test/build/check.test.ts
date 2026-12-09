import { afterAll, describe, expect, test } from 'bun:test'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { which } from '../../launcher.mjs'
import { napiAddons, shipAddons, unloadableAddons, unloadableTraced } from '../../src/build/natives.ts'
import { Project } from '../../src/app.ts'
import { AppPackage } from '../../src/package.ts'
import { Pkgs } from '../../src/pkgs.ts'
import { Sdk } from '../../src/sdk.ts'
import { brokenSdk, cleanup, collect, env, fakePm, tmp, WINDOWS } from '../helpers.ts'

const CLI = join(import.meta.dir, '../../src/cli.ts')

function cli(args: string[], cwd: string, extra: Record<string, string> = {}) {
  return collect([process.execPath, CLI, ...args], { cwd, env: env(extra) })
}

const OLD = `${Pkgs.ACDEV}/0.0.7/acde-api-0.0.7.tar.gz`

function oldProject(dir = tmp(), fields: Record<string, unknown> = {}): string {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'old' }))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'old', ...fields, devDependencies: { '@acde/api': OLD },
  }, null, 2))
  return dir
}

afterAll(cleanup)

describe('acdev check on a project', () => {
  test('check: the SDK validator judges the config at level 1 before anything builds', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title><p>x</p>')
    const write = (config: object) => writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify(config))
    write({ type: 'app', id: 'lv', capabilities: { fs: { roots: ['/srv'] }, bogus: true, windows: true } })
    const app = await cli(['check'], dir)
    expect(app.code).toBe(1)
    expect(app.stderr).toContain('app "lv": fs.roots "/srv" is not a shared place (desktop, documents')
    expect(app.stderr).toContain('app "lv": capability "bogus" is not a system capability')
    expect(app.stderr).toContain('app "lv": acde:windows is a shell module: only system apps (of a desktop package, or the community store)')
    write({ type: 'app', id: 'lv', capabilities: {}, services: ['fs'] })
    const reserved = await cli(['check'], dir)
    expect(reserved.code).toBe(1)
    const message = 'service "fs" has the name of a system module (acde:fs); system module names are reserved'
    expect(reserved.stderr.split(message).length).toBe(2)
    const places = { fs: { roots: ['documents'] } }
    write({ type: 'app', id: 'lv', capabilities: places, schemes: ['web+lv'], requests: ['task'] })
    expect((await cli(['check'], dir)).code).toBe(0)
    write({ type: 'desktop', id: 'dk', services: { fs: 'index.html' }, apps: [] })
    expect((await cli(['check'], dir)).stderr).toContain(`error: ${message}`)
    const shell = { id: 'sys', entry: 'index.html', capabilities: { windows: true } }
    write({ type: 'desktop', id: 'dk', apps: [shell] })
    const system = await cli(['check'], dir)
    expect(system.stderr).toBe('')
    expect(system.code).toBe(0)
  })

  test('check: an app id is at most 48 bytes, the room its socket paths leave', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title><p>x</p>')
    const write = (id: string) => writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id }))
    write('a'.repeat(48))
    expect((await cli(['check'], dir)).code).toBe(0)
    write('a'.repeat(49))
    const long = await cli(['check'], dir)
    expect(long.code).toBe(1)
    expect(long.stderr).toContain('the id is 49 bytes, over the limit of 48: the app\'s Unix sockets live under ACDE_APP_SOCKETS')
  })

  test('check and acdev sdk: an SDK at another path, a tarball, or this acdev\'s own', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title><p>x</p>')
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'portable' }))
    const write = (spec: string) =>
      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        name: 'portable',
        devDependencies: { '@acde/api': spec },
      }))
    for (const spec of ['file:/Users/me/acdev/npm/acde-api', `${Pkgs.ACDEV}/0.0.7/acde-api-0.0.7.tar.gz`]) {
      write(spec)
      const checked = await cli(['check'], dir)
      expect(checked.code).toBe(0)
      expect(checked.stderr).toContain(`warning: package.json: @acde/api is ${spec}, but this acdev keeps the SDK in the project `
        + `(${Sdk.spec()}): run acdev sdk update`)
    }
    expect((await cli(['sdk'], dir)).stdout).toContain(`project: 0.0.7 (`)
    write(`file:${Sdk.dir()}`)
    expect((await cli(['check'], dir)).stderr).toContain(`warning: package.json: @acde/api is file:${Sdk.dir()}, a path on this machine only, `
      + `so the project does not install elsewhere: run acdev sdk update to keep the SDK in the project (${Sdk.spec()})`)
    write(`file:${relative(realpathSync(dir), Sdk.dir())}`)
    expect((await cli(['check'], dir)).stderr).toBe('')
    Sdk.vendor(dir)
    write(Sdk.spec())
    expect((await cli(['check'], dir)).stderr).toBe('')
    expect((await cli(['sdk'], dir)).stdout.trim().split('\n').at(-1)).toBe('up to date')
  })

  test('check: package.json names the paired SDK but node_modules holds another one', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title><p>x</p>')
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'stale' }))
    const paired = Sdk.paired()
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'stale', devDependencies: { '@acde/api': Sdk.spec() },
    }))
    Sdk.vendor(dir)
    writeFileSync(join(dir, 'package-lock.json'), '{}')
    const installed = join(dir, 'node_modules', '@acde', 'api')
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: '@acde/api', version: '0.0.1' }))
    const checked = await cli(['check'], dir)
    expect(checked.code).toBe(0)
    expect(checked.stderr).toContain(`warning: package.json names @acde/api ${paired}, but 0.0.1 is installed: `
      + 'run npm install')
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: '@acde/api', version: paired }))
    expect((await cli(['check'], dir)).stderr).toBe('')
  })

  test('acdev sdk and acdev check name the same package manager for the install', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title><p>x</p>')
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'stale' }))
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'stale', devDependencies: { '@acde/api': Sdk.spec() } }))
    Sdk.vendor(dir)
    writeFileSync(join(dir, 'bun.lock'), '{}')
    const installed = join(dir, 'node_modules', '@acde', 'api')
    mkdirSync(installed, { recursive: true })
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: '@acde/api', version: '0.0.1' }))
    const said = `package.json names @acde/api ${Sdk.paired()}, but 0.0.1 is installed: run bun install`
    expect((await cli(['check'], dir)).stderr).toContain(`warning: ${said}`)
    expect((await cli(['sdk'], dir)).stdout.trim().split('\n').at(-1)).toBe(said)
  })

  test('a failing acdev sdk update puts package.json, the lockfile and .npmrc back and says so', async () => {
    const broken = brokenSdk()
    const old = `${Pkgs.ACDEV}/0.0.7/acde-api-0.0.7.tar.gz`
    const project = (pm: string) => {
      const dir = tmp()
      writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'old' }))
      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        name: 'old', packageManager: pm, devDependencies: { '@acde/api': old },
      }, null, 2))
      return dir
    }
    const bun = project(`bun@${process.versions.bun}`)
    writeFileSync(join(bun, 'bun.lock'), 'the old lock\n')
    const before = readFileSync(join(bun, 'package.json'), 'utf8')
    const failed = await cli(['sdk', 'update'], bun, { ACDEV_SDK: broken })
    expect(failed.code).toBe(1)
    expect(failed.stderr).toContain(`so the update to ${Sdk.paired()} was undone: package.json and bun.lock are as `
      + 'before (@acde/api 0.0.7); node_modules may be half updated: run bun install to match them')
    expect(readFileSync(join(bun, 'package.json'), 'utf8')).toBe(before)
    expect(readFileSync(join(bun, 'bun.lock'), 'utf8')).toBe('the old lock\n')
    expect(existsSync(join(bun, '.npmrc'))).toBe(false)
    if (!which('npm')) return
    const npm = project('npm@11.0.0')
    const npmFailed = await cli(['sdk', 'update'], npm, { ACDEV_SDK: broken, npm_config_install_links: 'true' })
    expect(npmFailed.code).toBe(1)
    expect(npmFailed.stderr).toContain('package.json are as before (@acde/api 0.0.7)')
    expect(existsSync(join(npm, '.npmrc'))).toBe(false)
    expect(existsSync(join(npm, 'package-lock.json'))).toBe(false)
  }, 120_000)

  test('acdev sdk update changes nothing when the package manager of the project is not on PATH', async () => {
    const dir = oldProject()
    writeFileSync(join(dir, 'pnpm-lock.yaml'), 'the old lock\n')
    const before = readFileSync(join(dir, 'package.json'), 'utf8')
    const failed = await cli(['sdk', 'update'], dir, { PATH: tmp() })
    expect(failed.code).toBe(1)
    expect(failed.stderr).toBe('acdev: sdk: pnpm is not on PATH, and this project installs with pnpm: nothing was changed\n')
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
    expect(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8')).toBe('the old lock\n')
    expect(existsSync(join(dir, '.npmrc'))).toBe(false)
  })

  test('acdev sdk update puts back what it can, each file on its own, and names what it could not', async () => {
    const dir = oldProject()
    writeFileSync(join(dir, 'pnpm-lock.yaml'), 'the old lock\n')
    writeFileSync(join(dir, 'package-lock.json'), 'the old npm lock\n')
    const before = readFileSync(join(dir, 'package.json'), 'utf8')
    const bin = fakePm('pnpm', [
      "import { mkdirSync, rmSync, writeFileSync } from 'node:fs'",
      "writeFileSync('pnpm-lock.yaml', 'a new lock\\n')",
      "rmSync('package-lock.json')",
      "mkdirSync('package-lock.json')",
      "writeFileSync('yarn.lock', 'made by the install\\n')",
      'process.exit(1)',
    ].join('\n'))
    const failed = await cli(['sdk', 'update'], dir, { PATH: bin })
    expect(failed.code).toBe(1)
    expect(failed.stderr).toContain(`acdev: sdk: pnpm install exited with 1, and the update to ${Sdk.paired()} could not `
      + 'be undone completely: could not put back package-lock.json (EISDIR')
    expect(failed.stderr).toContain('; package.json and pnpm-lock.yaml are as before (@acde/api 0.0.7); '
      + 'node_modules may be half updated: run pnpm install to match them')
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
    expect(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8')).toBe('the old lock\n')
    expect(existsSync(join(dir, 'yarn.lock'))).toBe(false)
  })

  test('acdev sdk update in a workspace member keeps and writes the files where the package manager has them', async () => {
    const root = realpathSync(tmp())
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'mono', private: true, workspaces: ['packages/*'] }))
    writeFileSync(join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n")
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'the old root lock\n')
    const member = oldProject(join(root, 'packages', 'app'))
    const before = readFileSync(join(member, 'package.json'), 'utf8')
    const pnpm = fakePm('pnpm', [
      "import { writeFileSync } from 'node:fs'",
      `writeFileSync(${JSON.stringify(join(root, 'pnpm-lock.yaml'))}, 'a new root lock\\n')`,
      'process.exit(1)',
    ].join('\n'))
    const failed = await cli(['sdk', 'update'], member, { PATH: pnpm })
    expect(failed.code).toBe(1)
    expect(failed.stderr).toContain(`package.json and ${join('..', '..', 'pnpm-lock.yaml')} are as before`)
    expect(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')).toBe('the old root lock\n')
    expect(readFileSync(join(member, 'package.json'), 'utf8')).toBe(before)
    rmSync(join(root, 'pnpm-lock.yaml'))
    rmSync(join(root, 'pnpm-workspace.yaml'))
    writeFileSync(join(root, 'package-lock.json'), 'the old npm lock\n')
    const npm = (exit: number) => fakePm('npm', [
      "import { writeFileSync } from 'node:fs'",
      'const [command] = process.argv.slice(2)',
      "if (command === '--version') console.log('12.2.2')",
      `else if (command === 'prefix') console.log(${JSON.stringify(root)})`,
      'else {',
      `  writeFileSync(${JSON.stringify(join(root, 'package-lock.json'))}, 'a new npm lock\\n')`,
      `  process.exit(${exit})`,
      '}',
    ].join('\n'))
    const npmFailed = await cli(['sdk', 'update'], member, { PATH: npm(1) })
    expect(npmFailed.code).toBe(1)
    expect(npmFailed.stderr).toContain(`package.json and ${join('..', '..', 'package-lock.json')} are as before`)
    expect(readFileSync(join(root, 'package-lock.json'), 'utf8')).toBe('the old npm lock\n')
    expect(existsSync(join(root, '.npmrc'))).toBe(false)
    expect(existsSync(join(member, 'package-lock.json'))).toBe(false)
    const updated = await cli(['sdk', 'update'], member, { PATH: npm(0) })
    expect(updated.code, updated.out).toBe(0)
    expect(readFileSync(join(root, 'package-lock.json'), 'utf8')).toBe('a new npm lock\n')
    expect(existsSync(join(root, '.npmrc'))).toBe(false)
    expect(existsSync(join(member, '.npmrc'))).toBe(false)
  })

  test('acdev sdk update with npm writes this acdev\'s SDK path and no .npmrc', async () => {
    const npm = fakePm('npm', [
      'const [command] = process.argv.slice(2)',
      "if (command === '--version') console.log('11.10.0')",
      "else if (command === 'prefix') console.log(process.cwd())",
    ].join('\n'))
    const dir = oldProject(tmp(), { packageManager: 'npm@11.10.0' })
    const kept = await cli(['sdk', 'update'], dir, { PATH: npm })
    expect(kept.code, kept.out).toBe(0)
    expect(kept.stdout).toBe(`acdev: @acde/api is ${Sdk.paired()} (${Sdk.spec()}, a copy of ${Sdk.dir()}), installed with npm\n`)
    expect(existsSync(join(dir, '.npmrc'))).toBe(false)
    expect(JSON.parse(readFileSync(join(dir, Sdk.LOCAL, 'package.json'), 'utf8')).version).toBe(Sdk.paired())
  })

  test('acdev sdk update twice from a read-only SDK, then git stash: the copy stays the project\'s to change', async () => {
    if (WINDOWS || !which('git')) return
    const npm = fakePm('npm', [
      'const [command] = process.argv.slice(2)',
      "if (command === '--version') console.log('11.10.0')",
      "else if (command === 'prefix') console.log(process.cwd())",
    ].join('\n'))
    // an installed SDK as a store or a packaged install keeps it: dr-xr-xr-x directories, r--r--r-- files
    const sdk = join(tmp(), 'store', 'acde-api')
    cpSync(Sdk.dir(), sdk, { recursive: true })
    const modes = (at: string, dir: number, file: number): void => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, entry.name)
        if (entry.isDirectory()) {
          chmodSync(path, 0o755)
          modes(path, dir, file)
          chmodSync(path, dir)
        } else if (entry.isFile()) chmodSync(path, file)
      }
      chmodSync(at, dir)
    }
    modes(sdk, 0o555, 0o444)
    try {
      const dir = oldProject(tmp(), { packageManager: 'npm@11.10.0' })
      const git = (...args: string[]) => Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
        { cwd: dir, stdout: 'pipe', stderr: 'pipe' })
      for (const round of [1, 2]) {
        const updated = await cli(['sdk', 'update'], dir, { PATH: npm, ACDEV_SDK: sdk })
        expect(updated.code, `round ${round}: ${updated.out}`).toBe(0)
        expect(readdirSync(dir).filter((name) => name.startsWith(`${Sdk.LOCAL}.`))).toEqual([])
      }
      const src = join(dir, Sdk.LOCAL, 'src')
      expect(statSync(src).mode & 0o200).toBe(0o200)
      expect(statSync(join(dir, Sdk.LOCAL, 'package.json')).mode & 0o200).toBe(0o200)

      // a copy an older acdev left read-only is replaced as well
      modes(join(dir, Sdk.LOCAL), 0o555, 0o444)
      expect((await cli(['sdk', 'update'], dir, { PATH: npm, ACDEV_SDK: sdk })).code).toBe(0)

      expect(git('init', '-q').exitCode).toBe(0)
      expect(git('add', '-A').exitCode).toBe(0)
      expect(git('commit', '-q', '-m', 'sdk').exitCode).toBe(0)
      const file = join(src, readdirSync(src).find((name) => name.endsWith('.d.ts'))!)
      writeFileSync(file, `${readFileSync(file, 'utf8')}// changed\n`)
      rmSync(join(dir, Sdk.LOCAL, 'package.json'))
      const stash = git('stash')
      expect(stash.exitCode, stash.stderr.toString()).toBe(0)
      expect(readFileSync(file, 'utf8')).not.toContain('// changed')
      expect(existsSync(join(dir, Sdk.LOCAL, 'package.json'))).toBe(true)
      expect(git('checkout', '-q', '-b', 'other').exitCode).toBe(0)
    } finally {
      modes(sdk, 0o755, 0o644)
    }
  })

  test('acdev sdk update: a package manager that does not start leaves the project as it was', async () => {
    if (WINDOWS) return
    const dir = oldProject()
    writeFileSync(join(dir, 'pnpm-lock.yaml'), 'the old lock\n')
    const before = readFileSync(join(dir, 'package.json'), 'utf8')
    const bin = tmp()
    writeFileSync(join(bin, 'pnpm'), 'not a program', { mode: 0o644 })
    const failed = await cli(['sdk', 'update'], dir, { PATH: bin })
    expect(failed.code).toBe(1)
    expect(failed.stderr).toContain('acdev: sdk: pnpm install did not start (')
    expect(failed.stderr).toContain(`so the update to ${Sdk.paired()} was undone: package.json and pnpm-lock.yaml are `
      + 'as before (@acde/api 0.0.7)\n')
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
  })

  test('acdev sdk update: Ctrl+C stops the install, waits for it and then puts the project back', async () => {
    if (WINDOWS) return
    const dir = oldProject()
    writeFileSync(join(dir, 'pnpm-lock.yaml'), 'the old lock\n')
    const before = readFileSync(join(dir, 'package.json'), 'utf8')
    const bin = fakePm('pnpm', [
      "import { writeFileSync } from 'node:fs'",
      "writeFileSync('pnpm-lock.yaml', 'a new lock\\n')",
      "process.on('SIGTERM', () => {",
      "  setTimeout(() => {",
      "    writeFileSync('pnpm-lock.yaml', 'written while stopping\\n')",
      '    process.exit(143)',
      '  }, 300)',
      '})',
      "writeFileSync('started', '')",
      'setInterval(() => {}, 1000)',
    ].join('\n'))
    const child = Bun.spawn([process.execPath, CLI, 'sdk', 'update'], {
      cwd: dir, env: env({ PATH: bin }), stdout: 'pipe', stderr: 'pipe',
    })
    for (let i = 0; i < 200 && !existsSync(join(dir, 'started')); i++) await Bun.sleep(25)
    expect(existsSync(join(dir, 'started'))).toBe(true)
    child.kill('SIGINT')
    expect(await child.exited).toBe(3)
    const stderr = await new Response(child.stderr).text()
    expect(stderr).toBe(`acdev: sdk: interrupted (SIGINT), so the update to ${Sdk.paired()} was undone: package.json and `
      + 'pnpm-lock.yaml are as before (@acde/api 0.0.7); node_modules may be half updated: run pnpm install '
      + 'to match them\n')
    expect(readFileSync(join(dir, 'package.json'), 'utf8')).toBe(before)
    expect(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8')).toBe('the old lock\n')
  })

  test('acdev sdk update points package.json at this acdev\'s SDK and installs it', async () => {
    const dir = tmp()
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title><p>x</p>')
    writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({ type: 'app', id: 'old' }))
    const old = `${Pkgs.ACDEV}/0.0.7/acde-api-0.0.7.tar.gz`
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'old', packageManager: `bun@${process.versions.bun}`, devDependencies: { '@acde/api': old },
    }, null, 2))
    const updated = await cli(['sdk', 'update'], dir)
    expect(updated.code, updated.out).toBe(0)
    expect(updated.stdout).toContain(`acdev: @acde/api is ${Sdk.paired()} (${Sdk.spec()}, a copy of ${Sdk.dir()}), installed with bun`)
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    expect(pkg.devDependencies['@acde/api']).toBe(Sdk.spec())
    const installed = JSON.parse(readFileSync(join(dir, 'node_modules/@acde/api/package.json'), 'utf8'))
    expect(installed.version).toBe(Sdk.paired())
    expect(existsSync(join(dir, Sdk.LOCAL, 'src', 'index.d.ts'))).toBe(true)
    expect(existsSync(join(dir, Sdk.LOCAL, Sdk.LICENSE))).toBe(Sdk.license() !== null)
    expect((await cli(['check'], dir)).stderr).toBe('')
  }, 120_000)

  test('a failing acdev sdk update puts the project\'s SDK copy back as it was', async () => {
    if (WINDOWS) return
    const dir = oldProject()
    mkdirSync(join(dir, Sdk.LOCAL), { recursive: true })
    writeFileSync(join(dir, Sdk.LOCAL, 'package.json'), '{"name":"@acde/api","version":"0.0.7"}')
    writeFileSync(join(dir, 'pnpm-lock.yaml'), 'the old lock\n')
    const bin = tmp()
    writeFileSync(join(bin, 'pnpm'), 'not a program', { mode: 0o644 })
    const failed = await cli(['sdk', 'update'], dir, { PATH: bin })
    expect(failed.code).toBe(1)
    expect(readFileSync(join(dir, Sdk.LOCAL, 'package.json'), 'utf8')).toBe('{"name":"@acde/api","version":"0.0.7"}')
    expect(existsSync(join(dir, Sdk.LOCAL, 'src'))).toBe(false)
  })
})

test.skipIf(WINDOWS)('a built package keeps links inside it and refuses links out of it', () => {
  const dir = tmp()
  mkdirSync(join(dir, 'backend', 'bin'), { recursive: true })
  writeFileSync(join(dir, 'backend', 'bin', 'postgres'), 'elf', { mode: 0o755 })
  symlinkSync('bin/postgres', join(dir, 'backend', 'postmaster'))
  expect(AppPackage.linksLeaving(dir)).toEqual([])
  symlinkSync('../../outside', join(dir, 'backend', 'away'))
  symlinkSync('/usr/bin/env', join(dir, 'backend', 'absolute'))
  expect(AppPackage.linksLeaving(dir).map((line) => line.split(' ')[0]).sort()).toEqual([join('backend', 'absolute'), join('backend', 'away')])
})

test('native addons Bun cannot load are reported with what to use instead; N-API addons pass', () => {
  const dir = tmp()
  const pkg = (at: string, json: object, files: Record<string, string | Buffer> = {}) => {
    mkdirSync(at, { recursive: true })
    writeFileSync(join(at, 'package.json'), JSON.stringify(json))
    for (const [name, data] of Object.entries(files)) {
      mkdirSync(join(at, name, '..'), { recursive: true })
      writeFileSync(join(at, name), data)
    }
  }
  const modules = join(dir, 'node_modules')
  pkg(dir, { dependencies: { knex: '1', sharp: '1', legacy: '1' } })
  pkg(join(modules, 'knex'), { optionalDependencies: { 'better-sqlite3': '1' } })
  pkg(join(modules, 'better-sqlite3'), {}, { 'build/Release/better_sqlite3.node': 'ELF' })
  pkg(join(modules, 'sharp'), {}, { 'build/Release/sharp.node': Buffer.from('ELF napi_register_module_v1') })
  pkg(join(modules, 'legacy'), { dependencies: { nan: '2' } })
  expect(unloadableAddons(dir)).toEqual([
    'backend dependency better-sqlite3 (through knex) is a native addon Bun cannot load; use bun:sqlite or node:sqlite instead',
    'backend dependency legacy is a native addon Bun cannot load; use a pure JavaScript, WebAssembly or N-API package instead',
  ])
})

test('N-API addons that register with napi_module_register or sit under napi-v<N>/ pass; others are still reported', () => {
  const dir = tmp()
  const pkg = (at: string, json: object, files: Record<string, string> = {}) => {
    mkdirSync(at, { recursive: true })
    writeFileSync(join(at, 'package.json'), JSON.stringify(json))
    for (const [name, data] of Object.entries(files)) {
      mkdirSync(join(at, name, '..'), { recursive: true })
      writeFileSync(join(at, name), data)
    }
  }
  const modules = join(dir, 'node_modules')
  pkg(dir, { dependencies: { '@huggingface/transformers': '3', prebuilt: '1', old: '1' } })
  pkg(join(modules, '@huggingface/transformers'), { dependencies: { 'onnxruntime-node': '1' } })
  pkg(join(modules, 'onnxruntime-node'), {}, { 'bin/napi-v3/linux/x64/onnxruntime_binding.node': 'ELF napi_module_register' })
  pkg(join(modules, 'prebuilt'), {}, { 'prebuilds/napi-v6/linux-x64/prebuilt.node': 'ELF' })
  pkg(join(modules, 'old'), {}, { 'build/Release/old.node': 'ELF node::Buffer' })
  expect(unloadableAddons(dir)).toEqual([
    'backend dependency old is a native addon Bun cannot load; use a pure JavaScript, WebAssembly or N-API package instead',
  ])
})

test('a framework server output is checked by what it traced into node_modules, not by the project dependencies', () => {
  const dir = tmp()
  const pkg = (at: string, json: object, files: Record<string, string> = {}) => {
    mkdirSync(at, { recursive: true })
    writeFileSync(join(at, 'package.json'), JSON.stringify(json))
    for (const [name, data] of Object.entries(files)) {
      mkdirSync(join(at, name, '..'), { recursive: true })
      writeFileSync(join(at, name), data)
    }
  }
  pkg(dir, { dependencies: { next: '15', 'onnxruntime-node': '1', bcrypt: '5' } })
  writeFileSync(join(dir, 'acde.config.jsonc'), '{ "type": "app", "id": "opencut", "entry": "/" }')
  pkg(join(dir, 'node_modules', 'next'), {})
  pkg(join(dir, 'node_modules', 'onnxruntime-node'), {}, { 'bin/linux/onnxruntime_binding.node': 'ELF' })
  const project = new Project(dir)
  expect(project.framework).toBe('next')
  expect(project.check().filter((e) => e.includes('native addon'))).toEqual([])
  const standalone = join(dir, '.next', 'standalone')
  pkg(join(standalone, 'node_modules', 'next'), {})
  pkg(join(standalone, 'node_modules', '@scope', 'legacy'), {}, { 'build/Release/legacy.node': 'ELF' })
  pkg(join(standalone, 'node_modules', 'sharp'), {}, { 'build/Release/sharp.node': 'ELF napi_register_module_v1' })
  expect(unloadableTraced(standalone)).toEqual([
    'backend dependency @scope/legacy is a native addon Bun cannot load; use a pure JavaScript, WebAssembly or N-API package instead',
  ])
  pkg(join(standalone, 'node_modules', 'bcrypt'), {})
  expect(unloadableTraced(standalone)).toHaveLength(2)
  expect(unloadableTraced(join(dir, 'nowhere'))).toEqual([])
})

test('N-API addons go external and travel into the backend with their Linux platform packages only', () => {
  const dir = tmp()
  const pkg = (at: string, json: object, files: Record<string, string> = {}) => {
    mkdirSync(at, { recursive: true })
    writeFileSync(join(at, 'package.json'), JSON.stringify(json))
    for (const [name, data] of Object.entries(files)) {
      mkdirSync(join(at, name, '..'), { recursive: true })
      writeFileSync(join(at, name), data)
    }
  }
  const modules = join(dir, 'node_modules')
  pkg(dir, { dependencies: { sharp: '1', ms: '1' } })
  pkg(join(modules, 'ms'), {})
  pkg(join(modules, 'sharp'), { dependencies: { color: '1' }, optionalDependencies: { '@img/sharp-linux-x64': '1', '@img/sharp-darwin-arm64': '1' } })
  pkg(join(modules, 'color'), {})
  pkg(join(modules, '@img/sharp-linux-x64'), {}, { 'lib/sharp.node': 'ELF napi_register_module_v1' })
  pkg(join(modules, '@img/sharp-darwin-arm64'), {}, { 'lib/sharp.node': 'Mach-O napi_register_module_v1' })
  const addons = napiAddons(dir)
  expect([...addons.keys()]).toEqual(['sharp'])
  const out = join(dir, 'out')
  shipAddons(addons, out)
  expect(readdirSync(join(out, 'node_modules')).sort()).toEqual(['@img', 'color', 'sharp'])
  expect(readdirSync(join(out, 'node_modules', '@img'))).toEqual(['sharp-linux-x64'])
})
