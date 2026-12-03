// A child the main process starts as Node.js: child_process.fork, or the app's own executable (process.execPath) with
// ELECTRON_RUN_AS_NODE. Electron's executable is then Node.js that still reads asar archives, so the script and its
// modules may lie in app.asar (Logseq's db-worker-node.js does). Loaded before the script (--import, or --preload under
// Bun), this gives the child the same archive support the main process has, and Electron's version keys.
import { asarSupport } from '../asar/modules.ts'
import { NODE_ENV, type NodeSetup } from '../protocol.ts'

asarSupport()
const setup = ((): Partial<NodeSetup> => {
  try {
    return JSON.parse(process.env[NODE_ENV] ?? '{}') as Partial<NodeSetup>
  } catch {
    return {}
  }
})()
const versions = process.versions as Record<string, string>
for (const [key, value] of Object.entries({ electron: setup.electron, chrome: setup.chrome })) {
  if (typeof value !== 'string') continue
  try {
    Object.defineProperty(versions, key, { value, enumerable: true, configurable: true, writable: false })
  } catch {
    versions[key] = value
  }
}
