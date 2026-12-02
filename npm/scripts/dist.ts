// @ts-nocheck -- acdev run reads this entry as JavaScript.
import { checkSkill } from './skill-rules.mjs'
import * as skillHost from './dist-skill-host.mjs'
import { baseUrl, makeScratch, shipLeaks } from '../../scripts/release/guard-acde.mjs'

const sys = globalThis.acde_sys
const script = decodeURIComponent(import.meta.url.slice('file://'.length)).replace(/^\/([A-Za-z]:\/)/, '$1')
const python = sys.platform === 'win32' ? 'python' : 'python3'
const helper = script.replace(/dist\.ts$/, 'dist-native.py')

function run(...args) {
  const result = sys.run([python, helper, ...args], 0)
  if (result.stderr) sys.stderr(result.stderr)
  if (result.status !== 0) throw new Error('dist: ' + (result.status ?? 'failed to start Python'))
  return result.stdout
}

function build() {
  const work = makeScratch()
  try {
    const plan = JSON.parse(run('prepare', work, ...sys.argv))
    const problems = [...checkSkill(plan.lib + '/skills/acdev', skillHost), ...shipLeaks(plan.top)]
    for (const [file, expected] of [
      ['install.sh', 'ACDEV_DIST=${ACDEV_DIST:-' + baseUrl + '}'],
      ['install.ps1', "} else { '" + baseUrl + "' }"],
    ]) {
      if (!sys.readText(plan.installers + '/' + file).includes(expected)) problems.push(file + ': unexpected download address')
    }
    if (problems.length) throw new Error(problems.join('\n'))
    sys.stdout(run('archive', work, baseUrl))
  } finally {
    sys.remove(work, true)
  }
}

try {
  build()
} catch (error) {
  sys.stderr(String(error.stack || error) + '\n')
  sys.exit(1)
}
