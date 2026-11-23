const body = new Uint8Array(4 << 20)
const server = Bun.serve({ port: 3000, fetch: () => new Response(body) })
console.log(`ready ${server.port}`)

export {}
