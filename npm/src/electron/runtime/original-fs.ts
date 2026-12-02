type Fs = typeof import('node:fs')

const ORIGINAL = Symbol.for('acde.electron.original-fs')
const NAMED = /^[A-Za-z_$][\w$]*$/

export function originalFs(original: Fs = process.getBuiltinModule('node:fs')): void {
  ;(globalThis as Record<symbol, unknown>)[ORIGINAL] = original
  const hooks = process.getBuiltinModule('node:module') as unknown as {
    registerHooks?: (hooks: {
      resolve(specifier: string, context: unknown, next: (specifier: string, context: unknown) => unknown): unknown
      load(url: string, context: { conditions?: readonly string[] }, next: (url: string, context: unknown) => unknown): unknown
    }) => void
  }
  const named = (specifier: string) => specifier === 'original-fs' || specifier === 'node:original-fs'
  const read = `globalThis[Symbol.for(${JSON.stringify(ORIGINAL.description)})]`
  if (hooks.registerHooks) {
    const exports = Object.keys(original).filter((name) => NAMED.test(name) && name !== 'default')
    hooks.registerHooks({
      resolve: (specifier, context, next) => (named(specifier) ? { url: 'node:original-fs', shortCircuit: true } : next(specifier, context)),
      load: (url, context, next) => {
        if (url !== 'node:original-fs') return next(url, context)
        if (context.conditions?.includes('require')) return { format: 'commonjs', source: `module.exports = ${read}`, shortCircuit: true }
        return { format: 'module', source: `const fs = ${read}\nexport default fs\nexport const { ${exports.join(', ')} } = fs\n`, shortCircuit: true }
      },
    })
    return
  }
  const bun = (globalThis as unknown as { Bun?: { plugin(plugin: object): void } }).Bun
  bun?.plugin({
    name: 'electron-original-fs',
    setup(build: { module(name: string, load: () => object): void }) {
      for (const name of ['original-fs', 'node:original-fs']) build.module(name, () => ({ exports: original, loader: 'object' }))
    },
  })
}
