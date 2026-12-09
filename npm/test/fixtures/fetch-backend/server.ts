import { greeting } from './lib.ts'

let go = (): void => {}

export default {
  async fetch(request: Request, server: { upgrade(request: Request): boolean; requestIP(request: Request): unknown }): Promise<Response> {
    const url = new URL(request.url)
    switch (url.pathname) {
      case '/api/hello':
        return Response.json({ hello: greeting(), url: request.url, method: request.method, runtime: process.versions.bun ? 'bun' : 'node', port: process.env.PORT ?? null })
      case '/api/echo':
        return new Response(request.body, { status: 201, headers: { 'content-type': request.headers.get('content-type') ?? 'application/octet-stream', 'x-seen': request.headers.get('x-test') ?? '' } })
      case '/api/cookies': {
        const headers = new Headers()
        headers.append('set-cookie', 'a=1; Path=/')
        headers.append('set-cookie', 'b=2; Path=/')
        return new Response('cookies', { headers })
      }
      case '/api/stream':
        return new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode('data: 0\n\n'))
              await new Promise<void>((resolve) => { go = resolve })
              controller.enqueue(new TextEncoder().encode('data: 1\n\n'))
              controller.close()
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        )
      case '/api/stream/go':
        go()
        return new Response('going')
      case '/api/peer':
        return Response.json(server.requestIP(request))
      case '/api/upgrade':
        return new Response(String(server.upgrade(request)), { status: 426 })
      case '/api/throw':
        throw new Error('boom')
    }
    return new Response('not found', { status: 404 })
  },
}
