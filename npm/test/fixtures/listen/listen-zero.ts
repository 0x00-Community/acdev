import { createServer } from 'node:http'
const server = createServer((_req, res) => res.end('listen-zero'))
server.listen({ port: 0, host: '::' }, () => {
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('missing listen address')
  console.log('ready', address.port)
})
