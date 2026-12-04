#!/usr/bin/env node
import { readFileSync } from 'fs'

const engines = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).engines
const bun = typeof process.versions.bun === 'string'
const running = bun ? process.versions.bun : process.versions.node
const wanted = (bun ? engines.bun : engines.node).replace(/^>=\s*/, '')
const parts = (version) => version.split('.').map((part) => parseInt(part, 10) || 0)
const [major, minor] = parts(running)
const [needMajor, needMinor] = parts(wanted)

if (major < needMajor || (major === needMajor && minor < needMinor)) {
  const name = bun ? 'Bun' : 'Node.js'
  const update = bun ? 'bun upgrade, or https://bun.sh' : 'https://nodejs.org'
  process.stderr.write('acde: needs ' + name + ' ' + wanted + ' or newer (this is ' + running + '): update it (' + update + ')\n')
  process.exit(1)
}

import('../launcher.mjs').then(
  (launcher) => launcher.run(process.argv.slice(2)).then((code) => process.exit(code)),
).catch((error) => {
  process.stderr.write('acde: ' + (error instanceof Error ? error.message : String(error)) + '\n')
  process.exit(1)
})
