import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync, statSync, truncateSync } from 'node:fs'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Machine } from '../machine.ts'
import { InstallerChanged, IsoInstall, isoIsNewer, type Say } from './install.ts'

export type FetchFrom = 'newest' | 'iso' | 'qcow2'

export interface Installer {
  readonly machine: Machine
  readonly work: () => Machine
  readonly kvm: boolean
}

const QCOW2 = /^[\w.-]+\.qcow2$/
const ISO = /^[\w.-]+\.iso$/

export async function newestImage(machine: Machine, latestQcow2: string, dist: string, from: FetchFrom, say: Say): Promise<string> {
  const pointer = `${dist}/${latestQcow2}`
  const qcow2 = from === 'iso' ? '' : (await text(pointer).catch(() => '')).trim()
  const guest = machine.guest
  if (guest !== 'x86_64') {
    if (QCOW2.test(qcow2) && qcow2.includes(guest)) return qcow2
    const hint = `start with --image FILE, a ${guest} image you have`
    throw new Error(`vm: no ${guest} ISO or image on ${dist} (Dopame OS ships x86_64 only so far); ${hint}`)
  }
  const iso = from === 'qcow2' ? '' : (await text(`${dist}/latest`)).trim()
  if (iso && !(ISO.test(iso) && iso.includes(guest))) throw new Error(`vm: ${dist}/latest names no ${guest} ISO (${iso})`)
  if (from === 'iso' || (from === 'newest' && iso !== '' && isoIsNewer(iso, qcow2))) {
    say(`the newest system is the ISO ${iso}${qcow2 ? ` (the image ${qcow2} is older)` : ''}: installing it into an image`)
    return `${iso.slice(0, -'.iso'.length)}${IsoInstall.FROM_ISO}`
  }
  if (!QCOW2.test(qcow2) || !qcow2.includes(guest)) throw new Error(`vm: ${pointer} names no ${guest} qcow2 image (${qcow2})`)
  return qcow2
}

export async function getImage(installer: Installer, dist: string, name: string, file: string, say: Say): Promise<void> {
  if (!name.endsWith(IsoInstall.FROM_ISO)) return download(`${dist}/${name}`, file, say)
  const iso = `${name.slice(0, -IsoInstall.FROM_ISO.length)}.iso`
  const isoFile = join(installer.machine.images, iso)
  if (!existsSync(isoFile)) await download(`${dist}/${iso}`, isoFile, say)
  try {
    await new IsoInstall(installer.machine, installer.work(), installer.kvm, name, say).run(isoFile, file)
  } catch (error) {
    if (!(error instanceof InstallerChanged)) throw error
    throw new Error(`vm: the installer's format changed (acde knows acinstall as of os ${IsoInstall.KNOWN_OS}): ${error.message}; update acde`)
  }
  rmSync(isoFile, { force: true })
  say(`installed ${name}`)
}

export async function download(url: string, file: string, say: Say): Promise<void> {
  const want = (await text(`${url}.sha256`)).trim().split(/\s+/, 1)[0]
  say(`downloading ${url}`)
  const part = `${file}.part`
  const got = await receive(url, part, want)
  if (got !== want) {
    rmSync(part, { force: true })
    throw new Error(`vm: ${basename(file)}: SHA-256 is ${got}, not ${want}`)
  }
  renameSync(part, file)
  say(`${basename(file)}: SHA-256 matches`)
}

async function receive(url: string, part: string, want: string | undefined): Promise<string> {
  let offset = statSync(part, { throwIfNoEntry: false })?.size ?? 0
  const headers = { 'Accept-Encoding': 'identity' }
  let response = await fetch(url, { headers: offset > 0 ? { ...headers, Range: `bytes=${offset}-` } : headers })
  if (offset > 0 && response.status === 416) {
    const size = /^bytes \*\/(\d+)$/i.exec(response.headers.get('content-range') ?? '')
    await response.body?.cancel()
    if (want && size && Number(size[1]) === offset && (await hashPrefix(part)).digest('hex') === want) return want
    rmSync(part, { force: true })
    offset = 0
    response = await fetch(url, { headers })
  }

  if ((response.status !== 200 && response.status !== 206) || !response.body) {
    await response.body?.cancel()
    throw new Error(`vm: ${url}: HTTP ${response.status}`)
  }
  const append = response.status === 206
  const total = append ? rangeSize(response, offset) : null
  if (append && total === null) {
    await response.body.cancel()
    throw new Error(`vm: ${url}: invalid HTTP 206 for bytes=${offset}-`)
  }
  const hash = append ? await hashPrefix(part) : createHash('sha256')
  await pipeline(Readable.fromWeb(response.body as never), async function* (chunks) {
    for await (const chunk of chunks) {
      hash.update(chunk)
      yield chunk
    }
  }, createWriteStream(part, { flags: append ? 'a' : 'w' }))
  if (total !== null && statSync(part).size !== total) {
    truncateSync(part, offset)
    throw new Error(`vm: ${url}: response size does not match Content-Range`)
  }
  return hash.digest('hex')
}

async function hashPrefix(part: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(part)) hash.update(chunk)
  return hash
}

function rangeSize(response: Response, offset: number): number | null {
  const encoding = response.headers.get('content-encoding')
  if (offset === 0 || (encoding !== null && encoding.toLowerCase() !== 'identity')) return null
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') ?? '')
  if (!range) return null
  const start = Number(range[1])
  const end = Number(range[2])
  const size = Number(range[3])
  if (!Number.isSafeInteger(size) || start !== offset || size <= offset || end !== size - 1) return null
  const length = response.headers.get('content-length')
  return length === null || Number(length) === size - offset ? size : null
}

export async function text(url: string): Promise<string> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`vm: ${url}: HTTP ${response.status}`)
  return response.text()
}
