import { createServer } from 'node:http'
import { join } from 'node:path'

const dir = process.env['ACDE_APP_SOCKETS']!
const ip = (server: { requestIP(request: Request): unknown }) => (request: Request) => Response.json(server.requestIP(request))
const serve: Bun.Server<undefined> = Bun.serve({ port: 3000, fetch: (request) => ip(serve)(request) })
const own: Bun.Server<undefined> = Bun.serve({ unix: join(dir, 'own.sock'), fetch: (request) => ip(own)(request) })
const node = createServer((req, res) => {
  res.end(JSON.stringify({ address: req.socket.remoteAddress, family: req.socket.remoteFamily, port: req.socket.remotePort ?? null }))
})
node.listen(3001, () => {
  Bun.listen({
    port: 3002,
    socket: {
      data(socket) {
        socket.end(`HTTP/1.1 200 OK\r\ncontent-length: ${String(socket.remoteAddress).length}\r\nconnection: close\r\n\r\n${socket.remoteAddress}`)
      },
    },
  })
  console.log('ready')
})
