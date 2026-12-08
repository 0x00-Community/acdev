// affine's freePort(): listen on 0, read the port, close, hand it to another program that binds it over TCP
import net from 'node:net'
const server = net.createServer()
await new Promise<void>((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => resolve())
})
const address = server.address()
const port = typeof address === 'object' && address ? address.port : 0
await new Promise<void>((resolve) => server.close(() => resolve()))
if (!port) throw new Error('could not find a free port')
const code = `require('node:net').createServer((s) => s.end('other ${port}')).listen(${port}, '127.0.0.1', () => console.log('up'))`
const other = Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', env: {} })
for await (const chunk of other.stdout) if (new TextDecoder().decode(chunk).includes('up')) break
const text = await new Promise<string>((resolve, reject) => {
  let got = ''
  const socket = net.connect({ port, host: '127.0.0.1' })
  socket.on('data', (data) => (got += data))
  socket.on('end', () => resolve(got))
  socket.on('error', reject)
})
other.kill()
console.log(`ready ${text}`)
