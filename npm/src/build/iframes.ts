import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { InlineStyles } from './inline-styles.ts'

export interface Page {
  readonly file: string
  readonly url: string
  readonly html: string
  // the asset prefix the page is served under: /app/<id>/ (an app's files are mounted at / too) or /desktop/<id>/
  readonly base: string
}

// An app's iframe shows only the app's own packaged files or a srcdoc: the desktop serves it no backend route and no
// network, so anything else shows "Failed to fetch". acdev finds the iframes a page names literally, in its markup or
// as frame.src = '…' in its scripts, and warns; it never fails a check or a build over one.
export class Iframes {
  static readonly ORIGIN = 'http://acde.local'
  static readonly COMMENT = /<!--[\s\S]*?-->/g
  static readonly TAG = /<iframe\b((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/gi
  static readonly ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g
  static readonly ASSIGNED = /\b([A-Za-z_$][\w$]*)\s*\.\s*src\s*=\s*(["'`])((?:(?!\2)[^\\\r\n])*)\2/g
  static readonly SKIPPED = new Set(['node_modules', '.git'])

  // The src of each iframe the page names literally; an iframe with a srcdoc shows that instead, so it has none
  static sources(html: string): string[] {
    const text = html.replace(Iframes.COMMENT, '')
    const found: string[] = []
    for (const [, attributes = ''] of text.matchAll(Iframes.TAG)) {
      const named = new Map<string, string>()
      for (const [, name, value] of attributes.matchAll(Iframes.ATTRIBUTE)) {
        const key = name!.toLowerCase()
        if (!named.has(key)) named.set(key, value === undefined ? '' : InlineStyles.decode(Iframes.#unquoted(value)))
      }
      const src = named.get('src')
      if (!named.has('srcdoc') && src !== undefined) found.push(src)
    }
    for (const [, target, quote, src] of text.matchAll(Iframes.ASSIGNED)) {
      if (/frame/i.test(target!) && !(quote === '`' && src!.includes('${'))) found.push(src!)
    }
    return found
  }

  static #unquoted(value: string): string {
    return value.startsWith('"') || value.startsWith("'") ? value.slice(1, -1) : value
  }

  // One warning for each src that leaves the app's own files: another origin, or a path no packaged file answers
  static warnings(pages: readonly Page[], packaged: (path: string) => boolean): string[] {
    const out: string[] = []
    for (const page of pages) {
      for (const src of Iframes.sources(page.html)) {
        if (src.trim() === '') continue
        let url: URL
        try {
          url = new URL(src.trim(), page.url)
        } catch {
          continue
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
        if (url.origin === Iframes.ORIGIN && Iframes.#packaged(url.pathname, page.base, packaged)) continue
        out.push(`${page.file}: <iframe src="${src}"> will show "Failed to fetch": `
          + 'an iframe loads only the app\'s own files or srcdoc (no backend, no network)')
      }
    }
    return [...new Set(out)]
  }

  static #packaged(pathname: string, base: string, packaged: (path: string) => boolean): boolean {
    let path: string
    try {
      path = decodeURIComponent(pathname)
    } catch {
      return false
    }
    const paths = base.startsWith('/app/') && !path.startsWith(base) ? [path, base + path.slice(1)] : [path]
    return paths.some((at) => packaged(at) || (at.endsWith('/') && packaged(`${at}index.html`)))
  }

  // The .html files under dir, as pages served from url prefix base
  static pages(root: string, dir: string, base: string): Page[] {
    const pages: Page[] = []
    const walk = (at: string) => {
      let entries
      try {
        entries = readdirSync(at, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const path = join(at, entry.name)
        if (entry.isDirectory() && !Iframes.SKIPPED.has(entry.name)) walk(path)
        else if (entry.isFile() && /\.html?$/i.test(entry.name)) pages.push(Iframes.page(root, path, base, Iframes.posix(relative(dir, path))))
      }
    }
    walk(dir)
    return pages
  }

  static page(root: string, file: string, base: string, at: string): Page {
    const html = readFileSync(file, 'utf8')
    return { file: Iframes.posix(relative(root, file)), url: Iframes.ORIGIN + base + at, html, base }
  }

  static posix(path: string): string {
    return path.split(sep).join('/')
  }
}
