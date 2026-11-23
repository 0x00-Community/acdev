import { createServer } from 'node:http'

const body = Buffer.alloc(4 << 20)
createServer((_, res) => res.end(body)).listen(3000, () => console.log('ready'))
