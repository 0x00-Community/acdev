import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'

const args = process.argv.slice(2)
const all = (flag: string) => args.flatMap((arg, i) => (arg === flag && args[i + 1] !== undefined ? [args[i + 1]!] : []))
const one = (flag: string) => all(flag)[0] ?? ''

const pidfile = one('-pidfile')
const boots = one('-boots')
const plan = one('-plan').split(',')
const delay = Number(one('-delay') || 0)
const boot = existsSync(boots) ? readFileSync(boots, 'utf8').split('\n').filter(Boolean).length : 0
appendFileSync(boots, `${process.pid}\n`)
const step = plan[boot] ?? 'stay'

const POWERDOWN_MS = 1000
const clients = new Set<Socket>()
const servers: Server[] = []

function send(socket: Socket, message: unknown): void {
  socket.write(`${JSON.stringify(message)}\n`)
}

function end(reason: string): void {
  for (const socket of clients) send(socket, { event: 'SHUTDOWN', data: { guest: true, reason } })
  setTimeout(() => {
    rmSync(pidfile, { force: true })
    process.exit(0)
  }, 100)
}

function listen(spec: string, keeper: boolean): Promise<void> {
  const server = createServer((socket) => {
    clients.add(socket)
    socket.on('close', () => clients.delete(socket))
    socket.on('error', () => clients.delete(socket))
    send(socket, { QMP: { version: { qemu: { major: 11, minor: 1, micro: 4 } }, capabilities: [] } })
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const line = buffer.slice(0, at).trim()
        buffer = buffer.slice(at + 1)
        if (!line) continue
        const command = (JSON.parse(line) as { execute?: string }).execute
        send(socket, { return: {} })
        if (command === 'qmp_capabilities' && keeper && step === 'reset') end('guest-reset')
        if (command === 'system_reset') end('guest-reset')
        if (command === 'system_powerdown') setTimeout(() => end('guest-shutdown'), POWERDOWN_MS)
        if (command === 'quit') end('host-qmp-quit')
      }
    })
  })
  const [address = ''] = spec.split(',')
  servers.push(server)
  return new Promise((listening) => {
    if (address.startsWith('unix:')) {
      const path = address.slice('unix:'.length)
      rmSync(path, { force: true })
      server.listen(path, listening)
    } else server.listen(Number(address.split(':').pop()), '127.0.0.1', listening)
  })
}

const qmps = all('-qmp')
setTimeout(async () => {
  await Promise.all(qmps.map((spec, i) => listen(spec, i === qmps.length - 1)))
  writeFileSync(pidfile, `${process.pid}\n`)
}, boot > 0 ? delay : 0)
process.on('SIGTERM', () => end('host-signal'))
