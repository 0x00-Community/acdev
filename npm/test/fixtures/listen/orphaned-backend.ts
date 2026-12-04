import { spawn } from 'node:child_process'

const child = spawn('sleep', ['60'], { stdio: 'ignore' })
console.log(`child ${child.pid}`)
setInterval(() => undefined, 1_000)
