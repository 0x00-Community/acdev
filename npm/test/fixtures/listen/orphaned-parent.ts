import { spawn } from 'node:child_process'
import { join } from 'node:path'

const [listen] = process.argv.slice(2)
const backend = spawn(process.execPath, ['--preload', listen!, join(import.meta.dir, 'orphaned-backend.ts')], {
  detached: true,
  stdio: ['ignore', 'inherit', 'inherit'],
})
console.log(`backend ${backend.pid}`)
setInterval(() => undefined, 1_000)
