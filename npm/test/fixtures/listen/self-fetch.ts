const server = Bun.serve({ port: 3000, fetch: (request) => new Response(`self ${request.method} ${new URL(request.url).pathname} ${request.headers.get('host')}`) })
const port = server.port
const calls: [string, () => Promise<Response>][] = [
  ['string', () => fetch(`http://localhost:${port}/a`)],
  ['URL', () => fetch(new URL(`http://127.0.0.1:${port}/b`))],
  ['Request', () => fetch(new Request(`http://[::1]:${port}/c`, { method: 'POST', body: 'x' }))],
  ['unserved', () => fetch('http://127.0.0.1:1/d')],
]
const results: Record<string, string> = { preconnect: typeof fetch.preconnect }
for (const [name, call] of calls) {
  try {
    results[name] = await (await call()).text()
  } catch (error) {
    results[name] = (error as { code?: string }).code ?? String(error)
  }
}
console.log(`done ${JSON.stringify(results)}`)
