import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { Png } from '../driver/png.ts'

/** An icon image the desktop draws as it is: PNG bytes, or an SVG document. */
export interface IconImage {
  readonly data: Uint8Array
  readonly ext: '.png' | '.svg'
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
/** Smallest edge worth taking when an icon file holds several sizes: crisp in a 128 pt Dock tile at 2x, yet not the 1024 px master. */
const WANTED_EDGE = 256
const RT_ICON = 3
const RT_GROUP_ICON = 14
const IMAGE_EXTENSIONS = ['.png', '.svg', '.icns', '.ico']
const NOT_THE_APP = /^(unins\d*|uninstall.*|elevate|squirrel|update|crashpad_handler|notification_helper)\.exe$/i

/**
 * The icon an Electron app shows in the Dock or taskbar, found where its packager puts it:
 * - a packaged app: the macOS bundle's CFBundleIconFile, the Windows executable's own icon, or the Linux install's hicolor icon;
 * - a project: electron-builder's `icon` (for this platform first) and its build resources folder, Electron Forge's
 *   `packagerConfig.icon`, then the folders templates keep the window icon in.
 * Each candidate is read by its bytes, not its name (MarkText ships a PNG named icon.icns); one that holds no PNG or SVG
 * (an icns of JPEG 2000 only) is passed over for the next.
 */
export class ElectronIcon {
  static find(dir: string, pkg: Readonly<Record<string, unknown>>, packaged: boolean, platform: NodeJS.Platform = process.platform): IconImage | null {
    for (const file of ElectronIcon.candidates(dir, pkg, packaged, platform)) {
      const image = ElectronIcon.read(file)
      if (image) return image
    }
    return null
  }

  static candidates(dir: string, pkg: Readonly<Record<string, unknown>>, packaged: boolean, platform: NodeJS.Platform): string[] {
    const out: string[] = []
    const add = (file: string | null | undefined, folders = true) => {
      if (!file) return
      for (const found of ElectronIcon.#resolveFile(file, folders)) if (!out.includes(found)) out.push(found)
    }
    if (packaged) for (const file of ElectronIcon.#packaged(dir, pkg)) add(file)
    const builder = ElectronIcon.#builderConfig(dir, pkg)
    const os = platform === 'darwin' ? 'mac' : platform === 'win32' ? 'win' : 'linux'
    const own = (section: unknown) => (section && typeof section === 'object' ? (section as Record<string, unknown>)['icon'] : undefined)
    const icons = (sections: unknown[]) => {
      for (const icon of sections) if (typeof icon === 'string') add(resolve(dir, icon))
    }
    icons([own(builder[os]), builder['icon']])
    // what electron-builder takes when the config names no icon for this platform
    const directories = builder['directories'] as Record<string, unknown> | undefined
    const resources = resolve(dir, typeof directories?.['buildResources'] === 'string' ? directories['buildResources'] : 'build')
    for (const name of ['icon', 'icons']) add(join(resources, name))
    icons(['mac', 'win', 'linux'].filter((o) => o !== os).map((o) => own(builder[o])))
    const forge = ElectronIcon.#forgeIcon(dir, pkg)
    if (forge) add(resolve(dir, forge))
    // where templates keep the window icon; files only, since a folder there (assets/icons) holds the UI's own icons
    for (const folder of ['build', 'resources', 'assets', 'public', 'static', 'src/assets', 'icons']) {
      for (const name of ['icon', 'logo', 'app-icon', 'appicon']) add(join(dir, folder, name), false)
    }
    return out
  }

  /** The best image in a file: the file itself when it is a PNG or SVG; the member closest above 256 px of an .icns, .ico or .exe. */
  static read(file: string): IconImage | null {
    let bytes: Uint8Array
    try {
      if (!statSync(file).isFile()) return null
      bytes = readFileSync(file)
    } catch {
      return null
    }
    if (ElectronIcon.#isPng(bytes)) return { data: bytes, ext: '.png' }
    if (extname(file).toLowerCase() === '.svg') return ElectronIcon.#isSvg(bytes) ? { data: bytes, ext: '.svg' } : null
    const png = ElectronIcon.fromIcns(bytes) ?? ElectronIcon.fromIco(bytes) ?? ElectronIcon.fromExe(bytes)
    return png ? { data: png, ext: '.png' } : null
  }

  /** The PNG members of an Apple icon family (ic07…ic14 and the rest); JPEG 2000 and the old packed RGB members are left out. */
  static fromIcns(bytes: Uint8Array): Uint8Array | null {
    if (bytes.length < 8 || ElectronIcon.#ascii(bytes, 0, 4) !== 'icns') return null
    const view = ElectronIcon.#view(bytes)
    const members: Uint8Array[] = []
    for (let at = 8; at + 8 <= bytes.length; ) {
      const length = view.getUint32(at + 4)
      if (length < 8 || at + length > bytes.length) break
      const data = bytes.subarray(at + 8, at + length)
      if (ElectronIcon.#isPng(data)) members.push(data)
      at += length
    }
    return ElectronIcon.#best(members)
  }

  /** The best image of a Windows icon file: a PNG member as it is, a bitmap member encoded as PNG. */
  static fromIco(bytes: Uint8Array): Uint8Array | null {
    if (bytes.length < 6) return null
    const view = ElectronIcon.#view(bytes)
    if (view.getUint16(0, true) !== 0 || view.getUint16(2, true) !== 1) return null
    const count = view.getUint16(4, true)
    if (count === 0 || 6 + count * 16 > bytes.length) return null
    const members: Uint8Array[] = []
    for (let i = 0; i < count; i++) {
      const entry = 6 + i * 16
      const size = view.getUint32(entry + 8, true)
      const offset = view.getUint32(entry + 12, true)
      if (offset + size > bytes.length || size === 0) return null
      members.push(bytes.subarray(offset, offset + size))
    }
    return ElectronIcon.#bestOf(members)
  }

  /** The application icon of a Windows executable: its first icon group (the one Explorer shows), best member. */
  static fromExe(bytes: Uint8Array): Uint8Array | null {
    if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return null
    const view = ElectronIcon.#view(bytes)
    const pe = view.getUint32(0x3c, true)
    if (pe + 24 > bytes.length || view.getUint32(pe, true) !== 0x00004550) return null
    const sections = view.getUint16(pe + 6, true)
    const optional = pe + 24
    const optionalSize = view.getUint16(pe + 20, true)
    const magic = view.getUint16(optional, true)
    const directories = optional + (magic === 0x20b ? 112 : magic === 0x10b ? 96 : -1)
    if (directories < optional || directories + 24 > optional + optionalSize) return null
    const resourceRva = view.getUint32(directories + 16, true)
    if (resourceRva === 0) return null
    const table = optional + optionalSize
    const offsetOf = (rva: number): number | null => {
      for (let i = 0; i < sections; i++) {
        const s = table + i * 40
        if (s + 40 > bytes.length) return null
        const virtualAddress = view.getUint32(s + 12, true)
        const span = Math.max(view.getUint32(s + 8, true), view.getUint32(s + 16, true))
        if (rva >= virtualAddress && rva < virtualAddress + span) return rva - virtualAddress + view.getUint32(s + 20, true)
      }
      return null
    }
    const root = offsetOf(resourceRva)
    if (root === null) return null
    type Entry = { id: number | null; at: number; leaf: boolean }
    const entries = (directory: number): Entry[] => {
      if (directory + 16 > bytes.length) return []
      const named = view.getUint16(directory + 12, true)
      const ids = view.getUint16(directory + 14, true)
      const out: Entry[] = []
      for (let i = 0; i < named + ids; i++) {
        const e = directory + 16 + i * 8
        if (e + 8 > bytes.length) break
        const name = view.getUint32(e, true)
        const target = view.getUint32(e + 4, true)
        out.push({ id: name & 0x80000000 ? null : name, at: root + (target & 0x7fffffff), leaf: (target & 0x80000000) === 0 })
      }
      return out
    }
    // the tree is type → name → language: from a name entry a data entry is at most two steps down, so a deeper
    // (or cyclic) chain is a broken file, not a reason to loop
    const data = (entry: Entry): Uint8Array | null => {
      let leaf = entry
      for (let depth = 0; !leaf.leaf; depth++) {
        const first = depth < 2 ? entries(leaf.at)[0] : undefined
        if (!first) return null
        leaf = first
      }
      if (leaf.at + 16 > bytes.length) return null
      const at = offsetOf(view.getUint32(leaf.at, true))
      const size = view.getUint32(leaf.at + 4, true)
      return at === null || at + size > bytes.length ? null : bytes.subarray(at, at + size)
    }
    const types = entries(root)
    const groups = types.find((t) => t.id === RT_GROUP_ICON)
    const icons = types.find((t) => t.id === RT_ICON)
    if (!groups || !icons || groups.leaf || icons.leaf) return null
    const group = entries(groups.at)[0]
    const directory = group && data(group)
    if (!directory || directory.length < 6) return null
    const dir = ElectronIcon.#view(directory)
    const byId = new Map(entries(icons.at).filter((e) => e.id !== null).map((e) => [e.id!, e]))
    const members: Uint8Array[] = []
    for (let i = 0; i < dir.getUint16(4, true); i++) {
      const at = 6 + i * 14
      if (at + 14 > directory.length) break
      const icon = byId.get(dir.getUint16(at + 12, true))
      const member = icon && data(icon)
      if (member) members.push(member)
    }
    return ElectronIcon.#bestOf(members)
  }

  /** A bitmap icon member (BITMAPINFOHEADER, the colour rows then the AND mask, bottom up) as RGBA. */
  static bitmap(dib: Uint8Array): { width: number; height: number; data: Uint8Array } | null {
    if (dib.length < 40) return null
    const view = ElectronIcon.#view(dib)
    const header = view.getUint32(0, true)
    const width = view.getInt32(4, true)
    const height = view.getInt32(8, true) / 2
    const bits = view.getUint16(14, true)
    const compression = view.getUint32(16, true)
    if (header < 40 || width <= 0 || height <= 0 || !Number.isInteger(height) || (compression !== 0 && compression !== 3)) return null
    if (![1, 4, 8, 24, 32].includes(bits)) return null
    const colours = bits <= 8 ? view.getUint32(32, true) || 1 << bits : 0
    const palette = header
    const pixels = palette + colours * 4
    const stride = Math.ceil((width * bits) / 32) * 4
    const maskStride = Math.ceil(width / 32) * 4
    const mask = pixels + stride * height
    if (pixels + stride * height > dib.length) return null
    const hasMask = mask + maskStride * height <= dib.length
    const out = new Uint8Array(width * height * 4)
    let anyAlpha = false
    for (let y = 0; y < height; y++) {
      const row = pixels + (height - 1 - y) * stride
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4
        let b: number, g: number, r: number, a = 255
        if (bits === 32) [b, g, r, a] = [dib[row + x * 4]!, dib[row + x * 4 + 1]!, dib[row + x * 4 + 2]!, dib[row + x * 4 + 3]!]
        else if (bits === 24) [b, g, r] = [dib[row + x * 3]!, dib[row + x * 3 + 1]!, dib[row + x * 3 + 2]!]
        else {
          const bit = x * bits
          const index = (dib[row + (bit >> 3)]! >> (8 - bits - (bit & 7))) & ((1 << bits) - 1)
          const p = palette + index * 4
          if (p + 3 > dib.length) return null
          ;[b, g, r] = [dib[p]!, dib[p + 1]!, dib[p + 2]!]
        }
        if (bits === 32 && a !== 0) anyAlpha = true
        out.set([r, g, b, a], o)
      }
    }
    // A 32-bit member with every alpha at 0 is an old one whose transparency lives in the AND mask, as for the lower depths.
    if ((bits !== 32 || !anyAlpha) && hasMask) {
      for (let y = 0; y < height; y++) {
        const row = mask + (height - 1 - y) * maskStride
        for (let x = 0; x < width; x++) out[(y * width + x) * 4 + 3] = (dib[row + (x >> 3)]! >> (7 - (x & 7))) & 1 ? 0 : 255
      }
    }
    return { width, height, data: out }
  }

  static #bestOf(members: readonly Uint8Array[]): Uint8Array | null {
    const pngs = members.map((m) => {
      if (ElectronIcon.#isPng(m)) return m
      const image = ElectronIcon.bitmap(m)
      return image ? new Uint8Array(Png.encode(image)) : null
    })
    return ElectronIcon.#best(pngs.filter((p): p is Uint8Array => p !== null))
  }

  /** The smallest PNG at least WANTED_EDGE wide, else the largest there is. */
  static #best(pngs: readonly Uint8Array[]): Uint8Array | null {
    const sized = pngs.map((data) => ({ data, edge: ElectronIcon.#pngEdge(data) })).filter((p) => p.edge > 0)
    if (!sized.length) return null
    const big = sized.filter((p) => p.edge >= WANTED_EDGE).sort((a, b) => a.edge - b.edge)
    return (big[0] ?? sized.sort((a, b) => b.edge - a.edge)[0]!).data
  }

  static #pngEdge(png: Uint8Array): number {
    if (png.length < 24 || ElectronIcon.#ascii(png, 12, 16) !== 'IHDR') return 0
    const view = ElectronIcon.#view(png)
    return Math.min(view.getUint32(16), view.getUint32(20))
  }

  static #packaged(dir: string, pkg: Readonly<Record<string, unknown>>): string[] {
    const out: string[] = []
    const resources = dirname(dir)
    // macOS: <App>.app/Contents/Resources/app; the bundle names its icon file
    const contents = dirname(resources)
    const plist = join(contents, 'Info.plist')
    if (basename(contents) === 'Contents' && existsSync(plist)) {
      const name = /<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(plist, 'utf8'))?.[1]?.trim()
      if (name) out.push(join(resources, extname(name) ? name : `${name}.icns`))
    }
    // Windows: <install>/resources/app beside <Product>.exe, whose resources hold the icon
    const install = dirname(resources)
    const product = typeof pkg['productName'] === 'string' ? pkg['productName'] : typeof pkg['name'] === 'string' ? pkg['name'] : null
    let exes: string[] = []
    try {
      exes = readdirSync(install).filter((name) => name.toLowerCase().endsWith('.exe') && !NOT_THE_APP.test(name))
    } catch {}
    exes.sort((a, b) => Number(b.slice(0, -4) === product) - Number(a.slice(0, -4) === product))
    for (const exe of exes) out.push(join(install, exe))
    // Linux: a package installs the icon into the hicolor theme under the executable's or the package's name
    const names = [basename(install), typeof pkg['name'] === 'string' ? pkg['name'] : null].filter((n): n is string => !!n)
    for (const share of [join(install, '..', 'share'), '/usr/share', '/usr/local/share']) {
      for (const name of names) {
        for (const size of ['512x512', '256x256', '1024x1024', '128x128', 'scalable']) {
          out.push(join(share, 'icons', 'hicolor', size, 'apps', `${name}${size === 'scalable' ? '.svg' : '.png'}`))
        }
        out.push(join(share, 'pixmaps', `${name}.png`))
      }
    }
    return out
  }

  /** electron-builder's options: package.json "build", or electron-builder.json / .json5 / .yml beside it. */
  static #builderConfig(dir: string, pkg: Readonly<Record<string, unknown>>): Record<string, unknown> {
    if (pkg['build'] && typeof pkg['build'] === 'object') return pkg['build'] as Record<string, unknown>
    for (const name of ['electron-builder.json', 'electron-builder.json5']) {
      const file = join(dir, name)
      if (!existsSync(file)) continue
      try {
        const parsed = Json5.parse(readFileSync(file, 'utf8'))
        if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>
      } catch {}
    }
    for (const name of ['electron-builder.yml', 'electron-builder.yaml']) {
      const file = join(dir, name)
      if (existsSync(file)) return ElectronIcon.#yamlIcons(readFileSync(file, 'utf8'))
    }
    return {}
  }

  /** The icon keys of an electron-builder YAML file: `icon`, `directories.buildResources` and `mac|win|linux.icon`, plain scalars only. */
  static #yamlIcons(text: string): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    let section: string | null = null
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\s+#.*$/, '')
      const top = /^([A-Za-z]+):\s*(.*)$/.exec(line)
      if (top) {
        section = top[1]!
        if (top[2] && section === 'icon') out['icon'] = ElectronIcon.#scalar(top[2])
        continue
      }
      const nested = /^\s+([A-Za-z]+):\s*(\S.*)$/.exec(line)
      if (!nested || !section) continue
      const [, key, value] = nested
      if (key === 'icon' && ['mac', 'win', 'linux'].includes(section)) out[section] = { icon: ElectronIcon.#scalar(value!) }
      if (key === 'buildResources' && section === 'directories') out['directories'] = { buildResources: ElectronIcon.#scalar(value!) }
    }
    return out
  }

  static #scalar(value: string): string {
    const v = value.trim()
    return /^(['"]).*\1$/.test(v) ? v.slice(1, -1) : v
  }

  /** Electron Forge's packagerConfig.icon: from package.json config.forge, or the string literal in forge.config.*. */
  static #forgeIcon(dir: string, pkg: Readonly<Record<string, unknown>>): string | null {
    const forge = (pkg['config'] as Record<string, unknown> | undefined)?.['forge']
    const packager = forge && typeof forge === 'object' ? (forge as Record<string, unknown>)['packagerConfig'] : undefined
    const icon = packager && typeof packager === 'object' ? (packager as Record<string, unknown>)['icon'] : undefined
    if (typeof icon === 'string') return icon
    for (const name of ['forge.config.js', 'forge.config.cjs', 'forge.config.mjs', 'forge.config.ts']) {
      const file = join(dir, name)
      if (!existsSync(file)) continue
      const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1')
      const found = /packagerConfig\s*:\s*\{[^}]*?\bicon\s*:\s*(['"`])([^'"`]+)\1/.exec(text)
      if (found) return found[2]!
    }
    return null
  }

  /** A path as a packager reads it: as given, or without an extension meaning any of the image kinds; a folder holds the sizes. */
  static #resolveFile(path: string, folders: boolean): string[] {
    const out: string[] = []
    const kind = (p: string) => {
      try {
        return statSync(p)
      } catch {
        return null
      }
    }
    const stat = kind(path)
    if (stat?.isFile()) out.push(path)
    else if (folders && stat?.isDirectory()) {
      const images = readdirSync(path).filter((n) => IMAGE_EXTENSIONS.includes(extname(n).toLowerCase()))
      const edge = (n: string) => Number(/(\d+)(?:x\d+)?(?:@(\d)x)?\.[a-z]+$/i.exec(n)?.[1] ?? 0)
      images.sort((a, b) => edge(b) - edge(a))
      out.push(...images.map((n) => join(path, n)))
    }
    if (!extname(path)) for (const ext of IMAGE_EXTENSIONS) if (kind(path + ext)?.isFile()) out.push(path + ext)
    return out
  }

  static #isPng(bytes: Uint8Array): boolean {
    return bytes.length > 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b)
  }

  static #isSvg(bytes: Uint8Array): boolean {
    const text = new TextDecoder().decode(bytes.subarray(0, 4096))
    return !text.includes('\0') && /<svg[\s>]/i.test(text)
  }

  static #ascii(bytes: Uint8Array, from: number, to: number): string {
    return String.fromCharCode(...bytes.subarray(from, to))
  }

  static #view(bytes: Uint8Array): DataView {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
}

/** JSON5 as electron-builder.json5 uses it: comments, trailing commas, unquoted keys, single-quoted strings. */
export class Json5 {
  static parse(text: string): unknown {
    let i = 0
    const fail = (what: string): never => {
      throw new Error(`JSON5: ${what} at ${i}`)
    }
    const space = () => {
      for (;;) {
        while (i < text.length && /\s/.test(text[i]!)) i++
        if (text.startsWith('//', i)) while (i < text.length && text[i] !== '\n') i++
        else if (text.startsWith('/*', i)) {
          const end = text.indexOf('*/', i + 2)
          i = end < 0 ? fail('an open comment') : end + 2
        } else return
      }
    }
    const string = (): string => {
      const quote = text[i++]!
      let out = ''
      while (i < text.length && text[i] !== quote) {
        if (text[i] !== '\\') {
          out += text[i++]
          continue
        }
        const c = text[++i]!
        i++
        if (c === 'u') {
          out += String.fromCharCode(parseInt(text.slice(i, i + 4), 16))
          i += 4
        } else if (c === '\n') continue
        else out += ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '0': '\0' } as Record<string, string>)[c] ?? c
      }
      if (text[i++] !== quote) fail('an open string')
      return out
    }
    const value = (): unknown => {
      space()
      const c = text[i]
      if (c === '{') {
        i++
        const out: Record<string, unknown> = {}
        for (;;) {
          space()
          if (text[i] === '}') return i++, out
          let key: string
          if (text[i] === '"' || text[i] === "'") key = string()
          else {
            const m = /^[A-Za-z_$][\w$]*/.exec(text.slice(i))
            key = m ? m[0] : fail('a key')
            i += key.length
          }
          space()
          if (text[i++] !== ':') fail('a colon')
          out[key] = value()
          space()
          if (text[i] === ',') i++
          else if (text[i] !== '}') fail('a comma')
        }
      }
      if (c === '[') {
        i++
        const out: unknown[] = []
        for (;;) {
          space()
          if (text[i] === ']') return i++, out
          out.push(value())
          space()
          if (text[i] === ',') i++
          else if (text[i] !== ']') fail('a comma')
        }
      }
      if (c === '"' || c === "'") return string()
      const m = /^(?:true|false|null|[+-]?(?:Infinity|NaN|0x[\da-f]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?))/i.exec(text.slice(i))
      if (!m) return fail('a value')
      i += m[0].length
      const word = m[0]
      return word === 'true' ? true : word === 'false' ? false : word === 'null' ? null : Number(word)
    }
    const out = value()
    space()
    if (i < text.length) fail('trailing text')
    return out
  }
}
