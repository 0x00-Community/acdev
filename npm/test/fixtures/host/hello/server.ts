export default {
  fetch(request: Request): Response {
    const url = new URL(request.url)
    if (url.pathname === '/api/hello') return Response.json({ hello: 'hi', pid: process.pid, cookie: request.headers.get('cookie') ?? '' })
    if (url.pathname === '/api/login') return Response.json({ ok: true }, { headers: { 'set-cookie': 'sid=hello; Path=/; HttpOnly' } })
    if (url.pathname === '/api/crash') {
      console.error('hello-backend crashes on purpose')
      process.exit(3)
    }
    return new Response('not found', { status: 404 })
  },
}
