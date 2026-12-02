const told = new Set<string>()

export function unsupported(what: string, why = 'not supported on acde yet'): void {
  if (told.has(what)) return
  told.add(what)
  process.stderr.write(`[electron] ${what}: ${why}\n`)
}

export function note(message: string): void {
  process.stderr.write(`[electron] ${message}\n`)
}

export function inert<T extends object>(name: string, members: Partial<T> = {}): T {
  return new Proxy(members as T, {
    get(target, key) {
      if (key in target) return (target as Record<PropertyKey, unknown>)[key]
      if (typeof key === 'symbol' || key === 'then') return undefined
      return (..._args: unknown[]) => {
        unsupported(`${name}.${key}`)
        return undefined
      }
    },
  })
}
