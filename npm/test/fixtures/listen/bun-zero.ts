const server = Bun.serve({ port: 0, hostname: '0.0.0.0', fetch: () => new Response('bun-zero') })
console.log(`ready ${server.hostname} ${server.port}`)
