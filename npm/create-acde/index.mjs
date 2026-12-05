#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const WINDOWS = process.platform === 'win32'
const INTERRUPTED = 3
const REINSTALL = 'run npm create acde@latest again'

function acde() {
  const require = createRequire(import.meta.url)
  let manifest
  try {
    manifest = require.resolve('acde/package.json')
  } catch {
    throw new Error(`the acde package it depends on is not installed next to it: ${REINSTALL}`)
  }
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin && pkg.bin.acde
  if (typeof bin !== 'string') throw new Error(`the acde package at ${dirname(manifest)} has no acde command: ${REINSTALL}`)
  return join(dirname(manifest), bin)
}

function run(file, args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, ...args], { stdio: 'inherit' })
    const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal) => [signal, () => child.kill(signal)])
    if (!WINDOWS) for (const [signal, handler] of handlers) process.on(signal, handler)
    child.on('error', (error) => {
      process.stderr.write(`create-acde: could not run acde: ${error.message}\n`)
      resolve(1)
    })
    child.on('exit', (code, signal) => {
      for (const [signal, handler] of handlers) process.off(signal, handler)
      resolve(code ?? (signal === 'SIGINT' ? INTERRUPTED : 1))
    })
  })
}

let file
try {
  file = acde()
} catch (error) {
  process.stderr.write(`create-acde: ${error.message}\n`)
  process.exit(1)
}
const code = await run(file, ['new', ...process.argv.slice(2)])
if (code === 0) process.stdout.write('create-acde: to run the project, go into its directory and run npx acde dev\n')
process.exit(code)
