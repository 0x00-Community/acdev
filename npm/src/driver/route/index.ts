import type { RouteResponse, UrlMatch } from '../types.ts'

export function urlMatcher(url: UrlMatch): (href: string) => boolean {
  if (url instanceof RegExp) return (href) => new RegExp(url.source, url.flags.replace(/[gy]/g, '')).test(href)
  let source = ''
  for (let i = 0; i < url.length; i++) {
    const c = url[i]!
    if (c === '*') {
      if (url[i + 1] === '*') {
        source += '.*'
        i++
      } else source += '[^/]*'
    } else source += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
  }
  const glob = new RegExp(`^${source}$`)
  if (!url.startsWith('/')) return (href) => glob.test(href)
  return (href) => {
    try {
      const parsed = new URL(href)
      return glob.test(`${parsed.pathname}${parsed.search}`)
    } catch {
      return false
    }
  }
}

export function routeRequest(url: UrlMatch, response: RouteResponse): Record<string, unknown> {
  return { url: url instanceof RegExp ? { regex: url.source, flags: url.flags.replace(/[gy]/g, '') } : url, ...payload(response) }
}

function payload(response: RouteResponse): Record<string, unknown> {
  if ('abort' in response) return { abort: response.abort }
  const headers: Record<string, string> = Object.fromEntries(
    Object.entries(response.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
  )
  let body: Uint8Array | null = null
  if (response.json !== undefined) {
    body = Buffer.from(JSON.stringify(response.json))
    headers['content-type'] ??= 'application/json'
  } else if (response.body !== undefined) {
    body = typeof response.body === 'string' ? Buffer.from(response.body) : response.body
    if (typeof response.body === 'string') headers['content-type'] ??= 'text/plain;charset=utf-8'
  }
  if (response.contentType !== undefined) headers['content-type'] = response.contentType
  return {
    ...(response.status !== undefined && { status: response.status }),
    ...(response.statusText !== undefined && { statusText: response.statusText }),
    headers,
    ...(body !== null && { body: Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('base64') }),
  }
}
