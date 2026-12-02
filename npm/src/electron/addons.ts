import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { spawnSync } from 'node:child_process'
import { which } from 'acdev/launcher'

const PROBE = "try { process.dlopen({ exports: {} }, process.argv[1]); console.log('ok') } catch (e) { console.log(String(e && e.message || e).split('\\n')[0]) }"

export class NativeAddons {
  static find(root: string): string[] {
    const out: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        const stat = statSync(path, { throwIfNoEntry: false })
        if (stat?.isDirectory()) walk(path)
        else if (stat?.isFile() && name.endsWith('.node')) out.push(path)
      }
    }
    walk(root)
    return out.sort()
  }

  static report(root: string): void {
    const addons = NativeAddons.find(root)
    if (addons.length === 0) return
    const runtime = which('node') ?? which('bun')
    if (!runtime) return
    for (const addon of addons) {
      const loaded = spawnSync(runtime, ['-e', PROBE, addon], { encoding: 'utf8', timeout: 15_000 }).stdout?.trim() ?? ''
      if (loaded === 'ok') continue
      const abi = /NODE_MODULE_VERSION|self-register|napi_register_module/.test(loaded)
      const hint = abi ? 'built for another ABI (Electron\'s): rebuild it for Node.js' : 'it may still load where it is used'
      console.error(`warning: Electron: native addon ${relative(root, addon)} does not load in ${runtime}: ${loaded} (${hint})`)
    }
  }
}
