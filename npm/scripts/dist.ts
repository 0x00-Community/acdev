import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import {
  chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import JavaScriptObfuscator from 'javascript-obfuscator'
import ts from 'typescript'
import { Bundler } from '../src/build/bundler.ts'
import { ElectronShim } from '../src/electron/shim.ts'
import { API_LEVEL, MIN_API_LEVEL } from '../src/manifest/level.ts'
import { Pkgs } from '../src/pkgs.ts'
import { CSS_WASM, shipLeaks } from './shipped.ts'
import { skillProblems } from './skill.ts'

const ROOT = resolve(import.meta.dirname, '..')
const INSTALLERS = resolve(ROOT, '..', 'scripts', 'release')
const SELF = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  version: string
  description: string
  license: string
  repository: object
  engines: object
}
const CLI = 'src/cli.ts'
const SHARED = ['src/driver/index.ts', 'src/e2e/index.ts']
const OBFUSCATION_SEED = 1
const PINNED_TIME = new Date('2000-01-01T00:00:00Z')
const OBFUSCATION = {
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal' as const,
  renameGlobals: true,
  reservedStrings: ['getBuiltinModule'],
  seed: OBFUSCATION_SEED,
  selfDefending: false,
  simplify: true,
  sourceMap: false,
  stringArray: true,
  stringArrayEncoding: ['base64' as const],
  stringArrayThreshold: 0.75,
  target: 'node' as const,
  unicodeEscapeSequence: false,
}

const { values } = parseArgs({
  options: {
    api: { type: 'string', default: join(ROOT, '..', 'vendor', 'libacde-next', 'acde-api') },
    sdk: { type: 'string' },
    commit: { type: 'string' },
    runtime: { type: 'string' },
    ces: { type: 'boolean', default: false },
    version: { type: 'string', default: SELF.version },
    out: { type: 'string', default: join(ROOT, '.dist') },
  },
})

const api = resolve(values.api!)
const version = values.version!
const out = resolve(values.out!)
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`--version ${version}: x.y.z`)
if (values.ces && !/^1\.2\.3-ces\.[1-9][0-9]*$/.test(version)) throw new Error('expected a CES prerelease version')
if (!existsSync(join(api, 'package.json')) || !existsSync(join(api, 'src', 'index.d.ts'))) {
  throw new Error(`--api ${api}: not the @acde/api package (package.json and src/index.d.ts)`)
}
const sdk = JSON.parse(readFileSync(join(api, 'package.json'), 'utf8')) as { name?: string; version?: string }
if (sdk.name !== '@acde/api') throw new Error(`--api ${api} is ${sdk.name}, not @acde/api`)
const sdkVersion = values.sdk ?? sdk.version ?? ''
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(sdkVersion)) throw new Error(`--sdk ${sdkVersion}: x.y.z`)
const commit = values.commit ?? headCommit()
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`--commit ${commit}: the full sha of the acdev commit this release is built from`)
const runtime = values.runtime === undefined ? null : resolve(values.runtime)
if (runtime !== null && !existsSync(runtime)) throw new Error(`--runtime ${runtime}: no such directory`)

const skill = join(ROOT, 'skills', 'acdev')
const unfit = skillProblems(skill)
if (unfit.length > 0) throw new Error(`skills/acdev does not follow the skill rules:\n${unfit.join('\n')}`)

const name = `acdev-${version}`
const dir = join(out, version)
const stage = join(dir, '.stage')
const top = join(stage, name)
const lib = join(top, 'lib', 'acdev')
rmSync(stage, { recursive: true, force: true })

mkdirSync(join(top, 'bin'), { recursive: true })
mkdirSync(join(lib, 'dist'), { recursive: true })
copyFileSync(join(ROOT, 'bin', 'acdev.sh'), join(top, 'bin', 'acdev'))
chmodSync(join(top, 'bin', 'acdev'), 0o755)
const cmd = readFileSync(join(ROOT, 'bin', 'acdev.cmd'), 'utf8').replace(/\r?\n/g, '\r\n')
writeFileSync(join(top, 'bin', 'acdev.cmd'), cmd)
for (const path of ['templates', 'skills', 'launcher.d.mts']) cpSync(join(ROOT, path), join(lib, path), { recursive: true })
copyFileSync(join(ROOT, 'LICENSE'), join(top, 'LICENSE'))
copyFileSync(join(ROOT, 'LICENSE'), join(lib, 'LICENSE'))
const preload = {
  ACDEV_LISTEN_JSON: JSON.stringify(JSON.stringify(await Bundler.buildPreload())),
  ACDEV_ELECTRON_JSON: JSON.stringify(JSON.stringify(await ElectronShim.build())),
  ACDEV_SDK_VERSION: JSON.stringify(sdkVersion),
  ACDEV_API_LEVEL: String(API_LEVEL),
  ACDEV_MIN_API_LEVEL: String(MIN_API_LEVEL),
}
await bundle([CLI], join(lib, 'dist'), 'cli.js', 'node')
await bundle(SHARED, join(lib, 'dist'), undefined, 'bun')
await bundle(['launcher.mjs'], lib, 'launcher.mjs', 'node')
copyFileSync(fileURLToPath(import.meta.resolve('lightningcss-wasm/lightningcss_node.wasm')), join(top, CSS_WASM))
declarations(join(lib, 'dist', 'types'))
writeFileSync(join(lib, 'package.json'), `${JSON.stringify(published(), null, 2)}\n`)
const skipped = (from: string) => !/[\\/](node_modules|test)$/.test(from)
const copySdk = (into: string) => {
  cpSync(api, into, { recursive: true, filter: skipped })
  const manifest = JSON.parse(readFileSync(join(into, 'package.json'), 'utf8')) as Record<string, unknown>
  writeFileSync(join(into, 'package.json'), `${JSON.stringify({ ...manifest, version: sdkVersion }, null, 2)}\n`)
}
copySdk(join(top, 'lib', 'acde-api'))
const license = [join(api, 'LICENSE'), join(api, '..', 'LICENSE')].find((file) => existsSync(file))
if (!license) throw new Error(`dist: no LICENSE in ${api} or its parent, which projects get with their SDK copy (.acde-sdk)`)
cpSync(license, join(top, 'lib', 'acde-api', 'LICENSE'))
pinTimes(top)

const leaking = shipLeaks(top)
if (leaking.length > 0) {
  rmSync(stage, { recursive: true, force: true })
  throw new Error(`dist would ship sources or source maps:\n${leaking.join('\n')}`)
}

const tarball = join(dir, `${name}.tar.gz`)
const plain = join(dir, `${name}.tar`)
const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows'
const tarExe = process.platform === 'win32' ? join(systemRoot, 'System32', 'tar.exe') : 'tar'
const tarFlags = process.platform === 'darwin' ? ['--no-xattrs', '--no-mac-metadata'] : []
const tar = spawnSync(tarExe, ['-cf', plain, ...tarFlags, '-C', stage, name], {
  stdio: 'inherit',
  env: { ...process.env, COPYFILE_DISABLE: '1' },
})
if (tar.status !== 0) throw new Error(`tar for ${tarball} failed`)
writeFileSync(tarball, gzipSync(readFileSync(plain), { level: 9 }))
rmSync(plain, { force: true })
rmSync(stage, { recursive: true, force: true })

const sum = createHash('sha256').update(readFileSync(tarball)).digest('hex')
const sdkStage = join(dir, '.sdk')
rmSync(sdkStage, { recursive: true, force: true })
copySdk(join(sdkStage, 'package'))
pinTimes(sdkStage)
const sdkPlain = join(dir, `acde-api-${sdkVersion}.tar`)
const sdkTar = spawnSync(tarExe, ['-cf', sdkPlain, ...tarFlags, '-C', sdkStage, 'package'], {
  stdio: 'inherit',
  env: { ...process.env, COPYFILE_DISABLE: '1' },
})
rmSync(sdkStage, { recursive: true, force: true })
if (sdkTar.status !== 0) throw new Error(`tar for acde-api-${sdkVersion}.tar.gz failed`)
writeFileSync(`${sdkPlain}.gz`, gzipSync(readFileSync(sdkPlain), { level: 9 }))
rmSync(sdkPlain, { force: true })
if (runtime !== null) for (const file of readdirSync(runtime)) copyFileSync(join(runtime, file), join(dir, file))
const sums = readdirSync(dir).filter((file) => file !== 'SHA256SUMS' && !file.startsWith('.')).sort()
  .map((file) => `${createHash('sha256').update(readFileSync(join(dir, file))).digest('hex')}  ${file}\n`)
writeFileSync(join(dir, 'SHA256SUMS'), sums.join(''))
writeFileSync(join(out, 'latest'), `${version}\n`)
const files = readdirSync(dir).filter((file) => !file.startsWith('.')).sort()
const distribution = values.ces ? `${Pkgs.BASE}/ces/acdev` : Pkgs.ACDEV
const tag = values.ces ? `ces-${version.slice('1.2.3-ces.'.length)}` : `v${version}`
const prefix = values.ces ? tag : version
const scripts = ['install.sh', 'install.ps1'].map((file) => readFileSync(join(INSTALLERS, file), 'utf8'))
const addresses = Pkgs.scriptProblems(scripts[0]!, scripts[1]!)
if (addresses.length > 0) throw new Error(addresses.join('\n'))
for (const file of ['install.sh', 'install.ps1', 'install.md']) {
  const source = join(INSTALLERS, file)
  if (values.ces) {
    let script = readFileSync(source, 'utf8')
      .replaceAll(`${Pkgs.ACDEV}/install.`, `${distribution}/${tag}/install.`)
      .replaceAll(Pkgs.ACDEV, distribution)
    if (file === 'install.sh') {
      script = script.replace('  version=\n', `  version=${version}\n`)
        .replaceAll('$ACDEV_DIST/$version/', `$ACDEV_DIST/${tag}/`)
        .replaceAll('$ACDEV_DIST/install.', `$ACDEV_DIST/${tag}/install.`)
    }
    if (file === 'install.ps1') {
      script = script.replace('[string]$Version = $env:ACDEV_VERSION,',
        `[string]$Version = $(if ($env:ACDEV_VERSION) { $env:ACDEV_VERSION } else { '${version}' }),`)
        .replaceAll('$dist/$Version/', `$dist/${tag}/`)
        .replaceAll('$dist/install.', `$dist/${tag}/install.`)
    }
    writeFileSync(join(out, file), script)
  } else {
    copyFileSync(source, join(out, file))
  }
}
// installers: what acdev update checks an installer against before it runs it (the installers sit beside SHA256SUMS,
// which lists only the version directory)
const installers = Object.fromEntries(['install.sh', 'install.ps1']
  .map((file) => [file, createHash('sha256').update(readFileSync(join(out, file))).digest('hex')]))
const latest = { version, tag, commit, sdk: sdkVersion, base: `${distribution}/${prefix}/`, files, installers }
writeFileSync(join(out, 'latest.json'), `${JSON.stringify(latest, null, 2)}\n`)
console.log(`${tarball}\n${sum}`)

function headCommit(): string {
  const head = spawnSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' })
  if (head.status !== 0) throw new Error(`dist: ${ROOT} is not in a git checkout: give --commit <the full sha of the acdev commit>`)
  return head.stdout.trim()
}

async function bundle(
  entries: string[], outdir: string, file: string | undefined, target: 'node' | 'bun',
): Promise<void> {
  const shared = entries.length > 1
  const built = await Bun.build({
    entrypoints: entries.map((entry) => join(ROOT, entry)),
    outdir,
    target,
    format: 'esm',
    splitting: shared || file === 'cli.js',
    root: shared ? join(ROOT, 'src') : ROOT,
    naming: { entry: shared ? '[dir]/[name].js' : file!, chunk: 'chunk-[hash].js' },
    minify: true,
    sourcemap: 'none',
    external: ['acdev/launcher'],
    define: preload,
  })
  if (!built.success) throw new AggregateError(built.logs, `bundling ${entries.join(', ')} failed`)
  for (const output of built.outputs) {
    if (output.kind !== 'entry-point' && output.kind !== 'chunk') continue
    const minified = (await output.text()).replace(/^#!.*\n(\/\/ @bun.*\n)?/, '')
    writeFileSync(output.path, JavaScriptObfuscator.obfuscate(minified, OBFUSCATION).getObfuscatedCode())
  }
}

function declarations(outDir: string): void {
  const config = ts.readConfigFile(join(ROOT, 'tsconfig.json'), ts.sys.readFile).config
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, ROOT)
  const program = ts.createProgram([join(ROOT, 'src/driver/index.ts'), join(ROOT, 'src/e2e/index.ts')], {
    ...parsed.options,
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
    declarationMap: false,
    sourceMap: false,
    rootDir: join(ROOT, 'src'),
    outDir,
  })
  const formatHost = {
    getCanonicalFileName: (file: string) => file,
    getCurrentDirectory: () => ROOT,
    getNewLine: () => '\n',
  }
  const diagnostics = ts.getPreEmitDiagnostics(program)
  if (diagnostics.length > 0) throw new Error(ts.formatDiagnostics(diagnostics, formatHost))
  if (program.emit().emitSkipped) throw new Error('declaration emit skipped')
}

function pinTimes(path: string): void {
  utimesSync(path, PINNED_TIME, PINNED_TIME)
  if (statSync(path).isDirectory()) for (const entry of readdirSync(path)) pinTimes(join(path, entry))
}

function published() {
  return {
    name: 'acdev',
    version,
    description: SELF.description,
    license: SELF.license,
    repository: SELF.repository,
    type: 'module',
    engines: SELF.engines,
    exports: {
      './launcher': { types: './launcher.d.mts', default: './launcher.mjs' },
      './driver': { types: './dist/types/driver/index.d.ts', default: './dist/driver/index.js' },
      './test': { types: './dist/types/e2e/index.d.ts', default: './dist/e2e/index.js' },
      './package.json': './package.json',
    },
  }
}
