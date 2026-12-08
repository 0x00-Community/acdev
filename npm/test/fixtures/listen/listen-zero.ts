import { createServer } from 'node:http'
const server = createServer((_req, res) => res.end('listen-zero'))
server.listen({ port: 0, host: '::' }, () => {
  const address = server.address()
  console.log(`ready ${typeof address === 'object' && address ? `${address.address} ${address.port}` : address}`)
})
