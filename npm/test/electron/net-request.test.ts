import { afterAll, describe, expect, test } from 'bun:test'
import { netRequest, type IncomingMessage } from '../../src/electron/runtime/net-request.ts'

const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === '/echo') {
      const body = await request.text()
      return Response.json({
        method: request.method, body, agent: request.headers.get('x-agent'), many: request.headers.get('x-many'),
        authorization: request.headers.get('authorization'), cookie: request.headers.get('cookie'), type: request.headers.get('content-type'),
      }, { headers: { 'set-cookie': 'a=1' } })
    }
    if (url.pathname === '/to') return new Response(null, { status: 307, headers: { location: url.searchParams.get('url') ?? '/' } })
    if (url.pathname === '/moved') return new Response(null, { status: 302, headers: { location: '/echo' } })
    if (url.pathname === '/see-other') return new Response(null, { status: 303, headers: { location: '/echo' } })
    if (url.pathname === '/cookies') {
      const headers = new Headers()
      headers.append('set-cookie', 'a=1')
      headers.append('set-cookie', 'b=2')
      return new Response('ok', { headers })
    }
    if (url.pathname === '/slow') return new Response(new ReadableStream({ start: (c) => void c.enqueue(new TextEncoder().encode('partial')) }))
    return new Response('missing', { status: 404, statusText: 'Not Found' })
  },
})
const other = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (request) => server.fetch(request) })
afterAll(() => {
  server.stop(true)
  other.stop(true)
})

const base = `http://127.0.0.1:${server.port}`
const elsewhere = `http://127.0.0.1:${other.port}`
const handled: string[] = []
const request = netRequest({
  first: (r) => {
    handled.push(r.url)
    if (r.url.startsWith('probe-app:')) return Promise.resolve(new Response(null, { status: 302, headers: { location: `${base}/echo` } }))
    return fetch(r)
  },
  network: (r) => fetch(r),
})

function text(response: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    response.on('data', (chunk: Buffer) => chunks.push(chunk))
    response.on('end', () => resolve(Buffer.concat(chunks).toString()))
    response.on('error', reject)
  })
}

function answered(req: ReturnType<typeof request>): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    req.on('response', resolve)
    req.on('error', reject)
  })
}

describe('net.request (Electron ClientRequest)', () => {
  test('the Node-style options VS Code passes, a callback for the response, a body written before end', async () => {
    const port = server.port
    const response = new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, protocol: 'http:', path: '/echo', method: 'post', headers: { 'X-Agent': 'probe', 'x-many': ['1', '2'] } }, resolve)
      req.on('error', reject)
      req.write('hello ')
      expect(() => req.setHeader('x-late', '1')).toThrow(/after they are sent/)
      req.end('world')
    })
    const res = await response
    expect([res.statusCode, res.statusMessage, res.httpVersion]).toEqual([200, 'OK', '1.1'])
    expect(res.headers['content-type']).toContain('application/json')
    expect(res.headers['set-cookie']).toEqual(['a=1'])
    expect(JSON.parse(await text(res))).toMatchObject({ method: 'POST', body: 'hello world', agent: 'probe', many: '1, 2' })
  })

  test('a URL string, a status that is not OK, headers by name, set-cookie as a list', async () => {
    const missing = request(`${base}/nowhere`)
    expect(missing.getHeader('x')).toBeUndefined()
    missing.setHeader('Accept', 'text/plain')
    expect(missing.getHeader('accept')).toBe('text/plain')
    missing.removeHeader('accept')
    missing.end()
    const res = await answered(missing)
    expect([res.statusCode, res.statusMessage, await text(res)]).toEqual([404, 'Not Found', 'missing'])
    const cookies = request(`${base}/cookies`)
    cookies.end()
    const withCookies = await answered(cookies)
    expect(withCookies.headers['set-cookie']).toEqual(['a=1', 'b=2'])
    expect(withCookies.rawHeaders.filter((_, i, all) => all[i - 1] === 'set-cookie')).toEqual(['a=1', 'b=2'])
  })

  test('redirects: followed by default, refused in error mode, in manual mode only when followRedirect is called in the event', async () => {
    const told: unknown[][] = []
    const followed = request(`${base}/moved`)
    followed.on('redirect', (status: number, method: string, url: string) => told.push([status, method, url]))
    followed.end()
    expect(JSON.parse(await text(await answered(followed))).method).toBe('GET')
    expect(told).toEqual([[302, 'GET', `${base}/echo`]])

    const refused = request({ url: `${base}/moved`, redirect: 'error' })
    refused.end()
    await expect(answered(refused)).rejects.toThrow(/redirect policy was 'error'/)

    const seen: unknown[][] = []
    const manual = request({ url: `${base}/see-other`, method: 'POST', redirect: 'manual' })
    manual.on('redirect', (status: number, method: string, url: string) => {
      seen.push([status, method, url])
      manual.followRedirect()
    })
    manual.end('body')
    const res = await answered(manual)
    expect(seen).toEqual([[303, 'GET', `${base}/echo`]])
    expect(JSON.parse(await text(res))).toMatchObject({ method: 'GET', body: '' })

    const dropped = request({ url: `${base}/moved`, redirect: 'manual' })
    dropped.on('redirect', () => {})
    dropped.end()
    await expect(answered(dropped)).rejects.toThrow(/Redirect was cancelled/)
  })

  test('a redirect stays on http and https, and its hops never reach the app\'s own scheme handlers', async () => {
    for (const target of ['file:///etc/hosts', 'probe-app://host/secret', 'data:text/plain,x']) {
      const req = request(`${base}/to?url=${encodeURIComponent(target)}`)
      req.end()
      await expect(answered(req)).rejects.toThrow(/ERR_UNSAFE_REDIRECT/)
    }
    const fromApp = request('probe-app://host/start')
    fromApp.end()
    await expect(answered(fromApp)).rejects.toThrow(/ERR_UNSAFE_REDIRECT/)
    handled.length = 0
    const hops = request(`${base}/moved`)
    hops.end()
    await text(await answered(hops))
    expect(handled).toEqual([`${base}/moved`])
  })

  test('to another origin the credentials stay behind; a POST turned GET drops its body and body headers', async () => {
    const credentials = { authorization: 'Bearer secret', cookie: 'session=1' }
    const crossing = request({ url: `${base}/to?url=${encodeURIComponent(`${elsewhere.replace('http://', 'http://user:pw@')}/echo`)}`, headers: credentials })
    crossing.end()
    expect(JSON.parse(await text(await answered(crossing)))).toMatchObject({ authorization: null, cookie: null })
    const staying = request({ url: `${base}/to?url=/echo`, headers: credentials })
    staying.end()
    expect(JSON.parse(await text(await answered(staying)))).toMatchObject({ authorization: 'Bearer secret', cookie: 'session=1' })
    const posted = request({ url: `${base}/see-other`, method: 'POST', headers: { 'content-type': 'application/json' } })
    posted.end('{"a":1}')
    expect(JSON.parse(await text(await answered(posted)))).toMatchObject({ method: 'GET', body: '', type: null })
    const kept = request({ url: `${base}/to?url=/echo`, method: 'POST', headers: { 'content-type': 'text/plain' } })
    kept.end('same')
    expect(JSON.parse(await text(await answered(kept)))).toMatchObject({ method: 'POST', body: 'same', type: 'text/plain' })
  })

  test('abort says abort and close and no error; a refused connection is an error', async () => {
    const events: string[] = []
    const req = request(`${base}/slow`)
    for (const name of ['abort', 'close', 'error', 'response']) req.on(name, () => events.push(name))
    req.end()
    req.abort()
    await Bun.sleep(50)
    expect(events).toEqual(['abort', 'close'])
    const refused = request('http://127.0.0.1:9/')
    refused.end()
    await expect(answered(refused)).rejects.toThrow()
  })
})
