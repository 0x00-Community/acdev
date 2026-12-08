export const CONFIGS = ['acde.config.jsonc', 'acde.config.json'] as const

// The id a project gets from its name when its config gives none.
export function idOf(name: string): string | null {
  const id = name
    .replace(/^@[^/]*\//, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return id || null
}
