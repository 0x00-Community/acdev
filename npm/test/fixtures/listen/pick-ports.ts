// langfuse's pickPorts(): freePort() (listen on 0, read the port, close) until it has COUNT different ports,
// each for another program to bind over TCP. While each server listens, a connect to its port must reach it.
import net from 'node:net'

const COUNT = Number(process.env['PICK_COUNT'] ?? 7)
const TRIES = COUNT * 4

async function freePort(): Promise<number> {
  const server = net.createServer((socket) => socket.end(`pong ${(server.address() as net.AddressInfo).port}`))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const { port } = server.address() as net.AddressInfo
  if (port > 0) {
    const answer = await new Promise<string>((resolve, reject) => {
      let got = ''
      const socket = net.connect({ port, host: '127.0.0.1' })
      socket.on('data', (data) => (got += data))
      socket.on('end', () => resolve(got))
      socket.on('error', reject)
    })
    if (answer !== `pong ${port}`) throw new Error(`port ${port} answered ${JSON.stringify(answer)}`)
  }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

const taken = new Set<number>()
const repeated: number[] = []
for (let tries = 0; taken.size < COUNT && tries < TRIES; tries++) {
  const port = await freePort()
  if (taken.has(port)) repeated.push(port)
  else taken.add(port)
}
console.log(`ready ${taken.size === COUNT ? 'ok' : 'stuck'} ${[...taken].join(',')} repeated ${repeated.join(',') || '-'}`)
