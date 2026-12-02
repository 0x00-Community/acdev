const sys = globalThis.acde_sys
export const existsSync = path => sys.exists(path)
export const readdirSync = path => sys.readDir(path)
export const readFileSync = path => sys.readText(path)
export const lstatSync = path => {
  const stat = sys.stat(path)
  return { isDirectory: () => stat.isDirectory && !stat.isSymbolicLink, isSymbolicLink: () => stat.isSymbolicLink }
}
export const sep = '/'
export const basename = path => path.split('/').pop()
export const dirname = path => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) || '/' : '.'
export const relative = (root, child) => child.slice(root.length + 1)
function normalize(path) {
  const parts = []
  for (const part of path.split('/')) {
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  return (path.startsWith('/') ? '/' : '') + parts.join('/') || '.'
}
export const join = (...parts) => normalize(parts.join('/'))
export const posix = { join, dirname, normalize }
