/** Electron's builtin `original-fs` (fs without its asar patching) is Node's `fs` here: `original-fs` and `node:original-fs`
 * resolve to `node:fs`, and a `node:original-fs` URL another resolve hook hands on (VS Code maps `fs` to it) loads as `fs`.
 * Node: `module.registerHooks`; Bun: a virtual module. For the main process and utility processes alike. */
export function originalFs(): void {
  const hooks = process.getBuiltinModule('node:module') as unknown as {
    registerHooks?: (hooks: {
      resolve(specifier: string, context: unknown, next: (specifier: string, context: unknown) => unknown): unknown
      load(url: string, context: unknown, next: (url: string, context: unknown) => unknown): unknown
    }) => void
  }
  const named = (specifier: string) => specifier === 'original-fs' || specifier === 'node:original-fs'
  if (hooks.registerHooks) {
    hooks.registerHooks({
      resolve: (specifier, context, next) => (named(specifier) ? { url: 'node:fs', format: 'builtin', shortCircuit: true } : next(specifier, context)),
      load: (url, context, next) =>
        url === 'node:original-fs'
          ? { format: 'module', source: "export * from 'node:fs'; export { default } from 'node:fs'", shortCircuit: true }
          : next(url, context),
    })
    return
  }
  const bun = (globalThis as unknown as { Bun?: { plugin(plugin: object): void } }).Bun
  const fs = process.getBuiltinModule('node:fs')
  bun?.plugin({
    name: 'electron-original-fs',
    setup(build: { module(name: string, load: () => object): void }) {
      for (const name of ['original-fs', 'node:original-fs']) build.module(name, () => ({ exports: fs, loader: 'object' }))
    },
  })
}
