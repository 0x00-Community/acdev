// Bun.serve({port: 0}) COUNT times, each stopped before the next: every port differs.
const COUNT = Number(process.env['PICK_COUNT'] ?? 7)
const ports: number[] = []
for (let i = 0; i < COUNT; i++) {
  const server = Bun.serve({ port: 0, fetch: () => new Response(`bun ${i}`) })
  const text = await (await fetch(`http://127.0.0.1:${server.port}/`)).text()
  if (text !== `bun ${i}`) throw new Error(`port ${server.port} answered ${text}`)
  ports.push(server.port as number)
  await server.stop(true)
}
console.log(`ready ${new Set(ports).size === COUNT ? 'ok' : 'repeated'} ${ports.join(',')}`)
