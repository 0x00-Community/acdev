// listen on 0 skips a port another program holds: it moves on to the next one and the app sees no EADDRINUSE.
import net from 'node:net'

const errors: string[] = []

async function holdOutside(port: number): Promise<() => void> {
  // a program without the preload, binding the port over TCP
  const code = `require('node:net').createServer().listen(${port}, '127.0.0.1', () => console.log('held'))`
  const other = Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'inherit', env: {} })
  for await (const chunk of other.stdout) if (new TextDecoder().decode(chunk).includes('held')) break
  return () => other.kill()
}

async function nodeListen(): Promise<{ server: net.Server; port: number }> {
  const server = net.createServer((socket) => socket.end('node'))
  server.on('error', (error) => errors.push(`node ${String(error)}`))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  return { server, port: (server.address() as net.AddressInfo).port }
}

const first = await nodeListen()
const releaseNode = await holdOutside(first.port + 1)
const second = await nodeListen()
const reached = await new Promise<string>((resolve, reject) => {
  let got = ''
  const socket = net.connect({ port: second.port, host: '127.0.0.1' })
  socket.on('data', (data) => (got += data))
  socket.on('end', () => resolve(got))
  socket.on('error', reject)
})
releaseNode()

const releaseBun = await holdOutside(second.port + 1)
const bun = Bun.serve({ port: 0, fetch: () => new Response('bun') })
const bunText = await (await fetch(`http://127.0.0.1:${bun.port}/`)).text()
releaseBun()

console.log(
  `ready node ${second.port - first.port} ${reached} bun ${(bun.port as number) - second.port} ${bunText} errors ${errors.length}`,
)
first.server.close()
second.server.close()
await bun.stop(true)
