import type { Plugin } from 'vite'

const PREFIX = 'acde:'
const STUB = '\0acde-stub:'
const NAME = '__acde_name__'

const stub = (name: string): string => `const fail = (path) => Promise.reject(new Error(\`\${path}: only there when the app runs in acde\`))
const make = (path) => new Proxy(function () {}, {
  get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'on' ? () => () => false : make(\`\${path}.\${key}\`)),
  apply: () => fail(path),
})
const value = make(${JSON.stringify(PREFIX + name)})
export { value as ${JSON.stringify(name)} }
export default value
`

export default function acdeVite(): Plugin {
  let serve = false
  return {
    name: 'acde',
    enforce: 'pre',
    configResolved(config) {
      serve = config.command === 'serve'
    },
    resolveId(id) {
      if (!id.startsWith(PREFIX)) return null
      return serve ? STUB + id.slice(PREFIX.length) : { id, external: true }
    },
    load(id) {
      return id.startsWith(STUB) ? stub(id.slice(STUB.length)) : null
    },
  }
}

export const STANDALONE_FILE = 'acde.vite.ts'

export function standalone(): string {
  return `// acde: modules exist only when the app runs in acde (acdev dev, acdev build). This plugin lets the project's own
// Vite scripts work too: in \`vite\` every acde: import is a stand-in whose calls reject, in \`vite build\` it stays an
// import for the runtime to fill. Written by acdev new; acdev build adds the same plugin by itself.
import type { Plugin } from 'vite'

const PREFIX = ${JSON.stringify(PREFIX)}
const STUB = ${JSON.stringify(STUB)}
const stub = (name: string): string => ${JSON.stringify(stub(NAME))}
  .replace(${JSON.stringify(JSON.stringify(PREFIX + NAME))}, JSON.stringify(PREFIX + name))
  .replace(${JSON.stringify(JSON.stringify(NAME))}, JSON.stringify(name))

export default function acde(): Plugin {
  let serve = false
  return {
    name: 'acde',
    enforce: 'pre',
    configResolved(config) {
      serve = config.command === 'serve'
    },
    resolveId(id) {
      if (!id.startsWith(PREFIX)) return null
      return serve ? STUB + id.slice(PREFIX.length) : { id, external: true }
    },
    load(id) {
      return id.startsWith(STUB) ? stub(id.slice(STUB.length)) : null
    },
  }
}
`
}
