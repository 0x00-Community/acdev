import { scanLeaks } from '../../npm/scripts/shipped-rules.mjs'

const sys = globalThis.acde_sys
const host = globalThis.acde_host
export const baseUrl = 'https://dl.0x00.community/agentcomputer/acdev'
export const tokenShapes = [
  [/ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/, 'GitHub token'],
  [/AKIA[0-9A-Z]{16}/, 'AWS access key id'],
  [/aws_secret_access_[k]ey/i, 'AWS secret key name'],
  [/-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----[\s\S]*?(-----END (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----|$)/, 'private key'],
]

export function options() {
  const values = { dir: 'out', version: '', targets: '' }
  const args = sys.argv
  for (let i = 0; i < args.length; i++) {
    const match = /^--(dir|version|targets)(?:=([\s\S]*))?$/.exec(args[i])
    if (!match) throw new Error(`unexpected argument: ${args[i]}`)
    const value = match[2] ?? args[++i]
    if (value === undefined || (match[2] === undefined && value.startsWith('-'))) throw new Error(`--${match[1]} requires a value`)
    values[match[1]] = value
  }
  return values
}

export const stdout = message => sys.stdout(message + '\n')
export function fail(message) {
  sys.stderr(message + '\n')
  sys.exit(1)
}

export const exists = path => sys.exists(path)
export const readText = path => sys.readText(path)
export const readDir = path => sys.readDir(path)
export const mkdir = path => sys.mkdir(path, false)
export const remove = path => sys.remove(path, true)

export function makeScratch() {
  const env = sys.env()
  const tmp = sys.platform === 'win32' ? env.TEMP || env.TMP : env.TMPDIR || '/tmp'
  if (!tmp) throw new Error('no temporary directory')
  const path = `${tmp}/acde-release-guard-${host.randomUUID()}`
  if (sys.platform === 'win32') mkdir(path)
  else sys.privateDir(path)
  return path
}

export function systemTar(args) {
  const tar = sys.platform === 'win32' ? `${sys.env().SystemRoot || 'C:\\Windows'}/System32/tar.exe` : 'tar'
  return sys.run([tar, ...args], 0)
}

export async function sha256(path) {
  const hash = new Uint8Array(await host.digest('SHA-256', sys.readFile(path)))
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
}

export function listFiles(root) {
  const entries = []
  function walk(prefix) {
    for (const name of readDir(`${root}/${prefix}`)) {
      const path = prefix + name
      const file = `${root}/${path}`
      const stat = sys.stat(file)
      if (!stat || stat.isSymbolicLink) entries.push({ path, file, link: true })
      else if (stat.isDirectory) walk(path + '/')
      else entries.push({ path, file, link: false })
    }
  }
  walk('')
  return entries
}

function readLatin1(file) {
  const bytes = sys.readFile(file)
  const chunks = []
  for (let i = 0; i < bytes.length; i += 16384) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 16384)))
  return chunks.join('')
}

export function shipLeaks(root) {
  return scanLeaks(root, { exists, listFiles, readLatin1, tokenShapes })
}
