const gap = (req: Request) => {
  const ms = Number(new URL(req.url).searchParams.get('ms'))
  const encoder = new TextEncoder()
  return new Response(new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode('a'))
      await Bun.sleep(ms)
      controller.enqueue(encoder.encode('b'))
      controller.close()
    },
  }))
}
Bun.serve({ port: 3000, fetch: gap })
Bun.serve({ port: 3001, idleTimeout: 1, fetch: gap })
console.log('ready')

export {}
