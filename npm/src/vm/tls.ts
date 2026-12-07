import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const TLS_ID = 'acde-tls'

const FILES = ['ca-cert.pem', 'server-cert.pem', 'server-key.pem', 'client-cert.pem', 'client-key.pem'] as const

const OID = {
  ecPublicKey: '1.2.840.10045.2.1',
  prime256v1: '1.2.840.10045.3.1.7',
  ecdsaWithSha256: '1.2.840.10045.4.3.2',
  commonName: '2.5.4.3',
  subjectKeyIdentifier: '2.5.29.14',
  keyUsage: '2.5.29.15',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
  authorityKeyIdentifier: '2.5.29.35',
  extKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1',
  clientAuth: '1.3.6.1.5.5.7.3.2',
} as const

const USAGE = { digitalSignature: 0x80, keyEncipherment: 0x20, keyCertSign: 0x04, cRLSign: 0x02 } as const

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n])
  const bytes: number[] = []
  for (let rest = n; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff)
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function tlv(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content)
  return Buffer.concat([Buffer.from([tag]), length(body.length), body])
}

const sequence = (...items: Buffer[]) => tlv(0x30, ...items)
const set = (...items: Buffer[]) => tlv(0x31, ...items)
const octets = (bytes: Buffer) => tlv(0x04, bytes)
const explicit = (n: number, content: Buffer) => tlv(0xa0 | n, content)
const TRUE = Buffer.from([0x01, 0x01, 0xff])

function integer(bytes: Buffer): Buffer {
  let start = 0
  while (start < bytes.length - 1 && bytes[start] === 0) start++
  const trimmed = bytes.subarray(start)
  return tlv(0x02, (trimmed[0]! & 0x80) !== 0 ? Buffer.concat([Buffer.from([0]), trimmed]) : trimmed)
}

function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split('.').map(Number)
  const bytes = [first * 40 + second]
  for (const arc of rest) {
    const parts = [arc & 0x7f]
    for (let value = Math.floor(arc / 128); value > 0; value = Math.floor(value / 128)) parts.unshift((value & 0x7f) | 0x80)
    bytes.push(...parts)
  }
  return tlv(0x06, Buffer.from(bytes))
}

function bits(bytes: Buffer, unused = 0): Buffer {
  return tlv(0x03, Buffer.from([unused]), bytes)
}

function usage(flags: number): Buffer {
  let unused = 0
  while (unused < 8 && (flags & (1 << unused)) === 0) unused++
  return bits(Buffer.from([flags]), unused)
}

function time(at: Date): Buffer {
  const iso = at.toISOString()
  const digits = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`
  return at.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(digits.slice(2))) : tlv(0x18, Buffer.from(digits))
}

function name(common: string): Buffer {
  return sequence(set(sequence(oid(OID.commonName), tlv(0x0c, Buffer.from(common, 'utf8')))))
}

function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return sequence(oid(id), ...(critical ? [TRUE] : []), octets(value))
}

interface Party {
  readonly name: string
  readonly key: KeyObject
  readonly id: Buffer
}

function party(common: string): Party & { readonly secret: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const spki = publicKey.export({ type: 'spki', format: 'der' })
  return { name: common, key: publicKey, secret: privateKey, id: createHash('sha1').update(spki.subarray(spki.length - 65)).digest() }
}

type Role = 'ca' | 'server' | 'client'

function certificate(subject: Party, issuer: Party & { readonly secret: KeyObject }, role: Role, from: Date, to: Date): Buffer {
  const algorithm = sequence(oid(OID.ecdsaWithSha256))
  const extensions = [
    extension(OID.basicConstraints, true, role === 'ca' ? sequence(TRUE) : sequence()),
    extension(OID.keyUsage, true, usage(role === 'ca'
      ? USAGE.keyCertSign | USAGE.cRLSign : USAGE.digitalSignature | USAGE.keyEncipherment)),
    extension(OID.subjectKeyIdentifier, false, octets(subject.id)),
    ...(role === 'ca' ? [] : [
      extension(OID.authorityKeyIdentifier, false, sequence(tlv(0x80, issuer.id))),
      extension(OID.extKeyUsage, false, sequence(oid(role === 'server' ? OID.serverAuth : OID.clientAuth))),
    ]),
    ...(role === 'server' ? [extension(OID.subjectAltName, false, sequence(tlv(0x87, Buffer.from([127, 0, 0, 1]))))] : []),
  ]
  const tbs = sequence(
    explicit(0, integer(Buffer.from([2]))),
    integer(Buffer.concat([Buffer.from([0x40]), randomBytes(15)])),
    algorithm,
    name(issuer.name),
    sequence(time(from), time(to)),
    name(subject.name),
    subject.key.export({ type: 'spki', format: 'der' }),
    explicit(3, sequence(...extensions)),
  )
  return sequence(tbs, algorithm, bits(sign('sha256', tbs, issuer.secret)))
}

function pem(label: string, der: Buffer): string {
  const lines = der.toString('base64').match(/.{1,64}/g) ?? []
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`
}

export const VALID_DAYS = 3650

export function makeCredentials(dir: string, now: Date = new Date(), restrict: (dir: string) => void = () => undefined): void {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  restrict(dir)
  const from = new Date(now.getTime() - 3_600_000)
  const to = new Date(now.getTime() + VALID_DAYS * 86_400_000)
  const ca = party(`acde VM ${randomBytes(4).toString('hex')}`)
  const server = party('acde VM QEMU')
  const client = party('acde')
  const key = (secret: KeyObject) => secret.export({ type: 'pkcs8', format: 'pem' }).toString()
  const write = (file: (typeof FILES)[number], text: string) => writeFileSync(join(dir, file), text, { mode: 0o600 })
  write('ca-cert.pem', pem('CERTIFICATE', certificate(ca, ca, 'ca', from, to)))
  write('server-cert.pem', pem('CERTIFICATE', certificate(server, ca, 'server', from, to)))
  write('server-key.pem', key(server.secret))
  write('client-cert.pem', pem('CERTIFICATE', certificate(client, ca, 'client', from, to)))
  write('client-key.pem', key(client.secret))
}

export interface ClientCredentials {
  readonly ca: string
  readonly cert: string
  readonly key: string
}

export function clientCredentials(dir: string): ClientCredentials {
  const read = (file: (typeof FILES)[number]) => readFileSync(join(dir, file), 'utf8')
  return { ca: read('ca-cert.pem'), cert: read('client-cert.pem'), key: read('client-key.pem') }
}

export function tlsObject(dir: string): string {
  return `tls-creds-x509,id=${TLS_ID},endpoint=server,dir=${dir},verify-peer=on`
}

export interface Ran {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

export type Run = (file: string, args: readonly string[]) => Ran

const runWindows: Run = (file, args) => {
  const ran = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  return { status: ran.status, stdout: ran.stdout ?? '', stderr: ran.stderr ?? ran.error?.message ?? '' }
}

export function userSid(run: Run = runWindows): string {
  const ran = run('whoami', ['/user', '/fo', 'csv', '/nh'])
  const sid = /"(S-1-[0-9-]+)"/.exec(ran.stdout)?.[1]
  if (ran.status !== 0 || !sid) throw new Error(`vm: whoami /user did not give this user's SID: ${(ran.stderr || ran.stdout).trim()}`)
  return sid
}

export function userOnly(dir: string, run: Run = runWindows): void {
  const args = [dir, '/inheritance:r', '/grant:r', `*${userSid(run)}:(OI)(CI)F`]
  const ran = run('icacls', args)
  if (ran.status !== 0) throw new Error(`vm: icacls ${args.join(' ')} failed: ${(ran.stderr || ran.stdout).trim()}`)
}
