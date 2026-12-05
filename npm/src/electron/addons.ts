import { closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import { spawnSync } from 'node:child_process'
import { which } from 'acde/launcher'

export type Format = 'mach-o' | 'elf' | 'pe'

/** What a native addon's binary says about itself, read from its headers and symbol tables (never loaded). */
export interface AddonBinary {
  readonly format: Format
  /** Node.js names: `arm64`, `x64`, `ia32`, `arm`; a universal Mach-O lists each slice. */
  readonly arch: readonly string[]
  /** `napi`: N-API, loads in any Node.js or Bun; a number: built against that `NODE_MODULE_VERSION`;
   * `legacy`: registers itself from a constructor, ABI unknown; `none`: registers no module. */
  readonly abi: 'napi' | number | 'legacy' | 'none'
}

export interface AddonVerdict {
  readonly path: string
  readonly binary: AddonBinary | null
  /** Why it will not load here; null when it should. */
  readonly problem: string | null
}

const MAX_TABLE = 256 << 20
const PROBE = "try { process.dlopen({ exports: {} }, process.argv[1]); console.log('ok') } catch (e) { console.log(String(e && e.message || e).split('\\n')[0]) }"
const PLATFORMS: Record<Format, NodeJS.Platform[]> = { 'mach-o': ['darwin'], elf: ['linux', 'freebsd', 'openbsd'], pe: ['win32'] }
const FORMAT_NAMES: Record<Format, string> = { 'mach-o': 'macOS', elf: 'Linux', pe: 'Windows' }

class Reader {
  readonly #fd: number
  readonly size: number

  constructor(fd: number) {
    this.#fd = fd
    this.size = fstatSync(fd).size
  }

  bytes(offset: number, length: number): Buffer {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > this.size || length > MAX_TABLE)
      throw new Error('a table runs past the end of the file')
    const buffer = Buffer.alloc(length)
    if (length > 0 && readSync(this.#fd, buffer, 0, length, offset) !== length) throw new Error('short read')
    return buffer
  }
}

function cstring(table: Buffer, at: number): string {
  if (at < 0 || at >= table.length) return ''
  const end = table.indexOf(0, at)
  return table.toString('latin1', at, end < 0 ? table.length : end)
}

interface Symbols {
  readonly arch: string
  readonly exported: readonly string[]
  readonly imported: readonly string[]
}

const MACHO_CPU: Record<number, string> = { 0x01000007: 'x64', 0x0100000c: 'arm64', 7: 'ia32', 12: 'arm' }
const ELF_MACHINE: Record<number, string> = { 62: 'x64', 183: 'arm64', 3: 'ia32', 40: 'arm' }
const PE_MACHINE: Record<number, string> = { 0x8664: 'x64', 0xaa64: 'arm64', 0x14c: 'ia32', 0x1c4: 'arm' }

/** Reads the exported (and imported) symbol names of a Mach-O, ELF or PE shared library with a small parser. */
export class NativeBinary {
  static readonly HEAD = 8

  static format(head: Buffer): Format | null {
    if (head.length >= 4 && head.toString('latin1', 0, 4) === '\x7fELF') return 'elf'
    if (head.length >= 4 && (head.readUInt32LE(0) === 0xfeedfacf || head.readUInt32LE(0) === 0xfeedface)) return 'mach-o'
    if (head.length >= 8 && (head.readUInt32BE(0) === 0xcafebabe || head.readUInt32BE(0) === 0xcafebabf)) {
      const slices = head.readUInt32BE(4)
      return slices > 0 && slices < 32 ? 'mach-o' : null
    }
    if (head.length >= 2 && head.toString('latin1', 0, 2) === 'MZ') return 'pe'
    return null
  }

  static read(path: string): AddonBinary {
    const fd = openSync(path, 'r')
    try {
      const file = new Reader(fd)
      const head = file.bytes(0, Math.min(NativeBinary.HEAD, file.size))
      const format = NativeBinary.format(head)
      const magic = head.length >= 4 ? head.readUInt32BE(0) : 0
      let slices: Symbols[]
      if (format === 'mach-o' && (magic === 0xcafebabe || magic === 0xcafebabf)) slices = NativeBinary.#fat(file, magic === 0xcafebabf)
      else if (format === 'mach-o') slices = [NativeBinary.#macho(file, 0)]
      else if (format === 'elf') slices = [NativeBinary.#elf(file)]
      else if (format === 'pe') slices = [NativeBinary.#pe(file)]
      else throw new Error('not a Mach-O, ELF or PE library')
      return { format, arch: slices.map((s) => s.arch), abi: NativeBinary.abi(slices.flatMap((s) => s.exported), slices.flatMap((s) => s.imported)) }
    } finally {
      closeSync(fd)
    }
  }

  static abi(exported: readonly string[], imported: readonly string[]): AddonBinary['abi'] {
    if (exported.includes('napi_register_module_v1') || imported.includes('napi_module_register')) return 'napi'
    for (const name of exported) {
      const found = /^node_register_module_v(\d+)$/.exec(name)
      if (found) return Number(found[1])
    }
    if (imported.includes('node_module_register')) return 'legacy'
    return 'none'
  }

  static #fat(file: Reader, wide: boolean): Symbols[] {
    const count = file.bytes(4, 4).readUInt32BE(0)
    if (count > 64) throw new Error('too many slices')
    const size = wide ? 32 : 20
    const table = file.bytes(8, count * size)
    const out: Symbols[] = []
    for (let i = 0; i < count; i++) {
      const at = i * size
      const offset = wide ? Number(table.readBigUInt64BE(at + 8)) : table.readUInt32BE(at + 8)
      out.push(NativeBinary.#macho(file, offset))
    }
    return out
  }

  static #macho(file: Reader, start: number): Symbols {
    const head = file.bytes(start, 32)
    const magic = head.readUInt32LE(0)
    if (magic !== 0xfeedfacf && magic !== 0xfeedface) throw new Error('not a Mach-O slice')
    const wide = magic === 0xfeedfacf
    const arch = MACHO_CPU[head.readUInt32LE(4)] ?? `cpu ${head.readUInt32LE(4)}`
    const ncmds = head.readUInt32LE(16)
    const commands = file.bytes(start + (wide ? 32 : 28), head.readUInt32LE(20))
    const exported: string[] = []
    const imported: string[] = []
    for (let at = 0, i = 0; i < ncmds && at + 8 <= commands.length; i++) {
      const cmd = commands.readUInt32LE(at)
      const size = commands.readUInt32LE(at + 4)
      if (size < 8) break
      if (cmd === 0x2 && at + 24 <= commands.length) {
        const symoff = commands.readUInt32LE(at + 8)
        const nsyms = commands.readUInt32LE(at + 12)
        const stroff = commands.readUInt32LE(at + 16)
        const strsize = commands.readUInt32LE(at + 20)
        const entry = wide ? 16 : 12
        const symbols = file.bytes(start + symoff, nsyms * entry)
        const strings = file.bytes(start + stroff, strsize)
        for (let s = 0; s < nsyms; s++) {
          const type = symbols.readUInt8(s * entry + 4)
          if ((type & 0xe0) !== 0 || (type & 0x01) === 0) continue // stabs, or not external
          const name = cstring(strings, symbols.readUInt32LE(s * entry)).replace(/^_/, '')
          if ((type & 0x0e) === 0x0e) exported.push(name)
          else if ((type & 0x0e) === 0) imported.push(name)
        }
      }
      at += size
    }
    return { arch, exported, imported }
  }

  static #elf(file: Reader): Symbols {
    const ident = file.bytes(0, 16)
    const wide = ident[4] === 2
    const little = ident[5] === 1
    const head = file.bytes(0, wide ? 64 : 52)
    const u16 = (b: Buffer, at: number) => (little ? b.readUInt16LE(at) : b.readUInt16BE(at))
    const u32 = (b: Buffer, at: number) => (little ? b.readUInt32LE(at) : b.readUInt32BE(at))
    const word = (b: Buffer, at: number) => (wide ? Number(little ? b.readBigUInt64LE(at) : b.readBigUInt64BE(at)) : u32(b, at))
    const arch = ELF_MACHINE[u16(head, 18)] ?? `machine ${u16(head, 18)}`
    const shoff = word(head, wide ? 40 : 32)
    const shentsize = u16(head, wide ? 58 : 46)
    const shnum = u16(head, wide ? 60 : 48)
    const sections = file.bytes(shoff, shentsize * shnum)
    const section = (i: number) => {
      const at = i * shentsize
      return {
        type: u32(sections, at + 4),
        offset: word(sections, at + (wide ? 24 : 16)),
        size: word(sections, at + (wide ? 32 : 20)),
        link: u32(sections, at + (wide ? 40 : 24)),
        entsize: word(sections, at + (wide ? 56 : 36)),
      }
    }
    const exported: string[] = []
    const imported: string[] = []
    for (let i = 0; i < shnum; i++) {
      const dynsym = section(i)
      if (dynsym.type !== 11 || dynsym.link >= shnum) continue // SHT_DYNSYM
      const strtab = section(dynsym.link)
      const strings = file.bytes(strtab.offset, strtab.size)
      const symbols = file.bytes(dynsym.offset, dynsym.size)
      const entry = dynsym.entsize || (wide ? 24 : 16)
      for (let at = entry; at + entry <= symbols.length; at += entry) {
        const info = symbols.readUInt8(at + (wide ? 4 : 12))
        const shndx = u16(symbols, at + (wide ? 6 : 14))
        const bind = info >> 4
        if (bind !== 1 && bind !== 2) continue // GLOBAL, WEAK
        const name = cstring(strings, u32(symbols, at))
        if (shndx === 0) imported.push(name)
        else exported.push(name)
      }
    }
    return { arch, exported, imported }
  }

  static #pe(file: Reader): Symbols {
    const pe = file.bytes(0x3c, 4).readUInt32LE(0)
    const coff = file.bytes(pe, 24)
    if (coff.toString('latin1', 0, 4) !== 'PE\0\0') throw new Error('no PE header')
    const arch = PE_MACHINE[coff.readUInt16LE(4)] ?? `machine ${coff.readUInt16LE(4)}`
    const nsections = coff.readUInt16LE(6)
    const optionalSize = coff.readUInt16LE(20)
    const optional = file.bytes(pe + 24, optionalSize)
    const wide = optional.readUInt16LE(0) === 0x20b
    const directories = wide ? 112 : 96
    const sectionTable = file.bytes(pe + 24 + optionalSize, nsections * 40)
    const offsetOf = (rva: number) => {
      for (let i = 0; i < nsections; i++) {
        const at = i * 40
        const virtual = sectionTable.readUInt32LE(at + 12)
        const length = Math.max(sectionTable.readUInt32LE(at + 8), sectionTable.readUInt32LE(at + 16))
        if (rva >= virtual && rva < virtual + length) return rva - virtual + sectionTable.readUInt32LE(at + 20)
      }
      throw new Error('an address outside every section')
    }
    const name = (rva: number) => cstring(file.bytes(offsetOf(rva), Math.min(256, file.size - offsetOf(rva))), 0)
    const exported: string[] = []
    const imported: string[] = []
    if (optional.length >= directories + 8) {
      const rva = optional.readUInt32LE(directories)
      if (rva !== 0) {
        const table = file.bytes(offsetOf(rva), 40)
        const count = table.readUInt32LE(24)
        const names = file.bytes(offsetOf(table.readUInt32LE(32)), count * 4)
        for (let i = 0; i < count; i++) exported.push(name(names.readUInt32LE(i * 4)))
      }
    }
    if (optional.length >= directories + 16) {
      const rva = optional.readUInt32LE(directories + 8)
      for (let at = rva ? offsetOf(rva) : -1; at >= 0; at += 20) {
        const descriptor = file.bytes(at, 20)
        const thunks = descriptor.readUInt32LE(0) || descriptor.readUInt32LE(16)
        if (thunks === 0) break
        for (let t = offsetOf(thunks); ; t += wide ? 8 : 4) {
          const value = wide ? Number(file.bytes(t, 8).readBigUInt64LE(0)) : file.bytes(t, 4).readUInt32LE(0)
          if (value === 0) break
          const byOrdinal = wide ? value >= 2 ** 63 : value >= 2 ** 31
          if (!byOrdinal) imported.push(name(value + 2))
        }
      }
    }
    return { arch, exported, imported }
  }
}

/** The native addons an Electron package carries, and whether each will load in the backend's runtime. */
export class NativeAddons {
  /** Every `.node` file under `root`, not following links; an `<x>.asar.unpacked` folder is left out when `<x>.asar` is extracted next to it (it holds the same files). */
  static find(root: string): string[] {
    const out: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        const stat = lstatSync(path, { throwIfNoEntry: false })
        if (stat?.isDirectory()) {
          if (name.endsWith('.asar.unpacked') && statSync(path.slice(0, -'.unpacked'.length), { throwIfNoEntry: false })?.isDirectory()) continue
          walk(path)
        } else if (stat?.isFile() && name.endsWith('.node')) out.push(path)
      }
    }
    walk(root)
    return out.sort()
  }

  /** Judges one addon from its binary alone against this host and a runtime's `NODE_MODULE_VERSION`. */
  static judge(path: string, modules: () => number | null, platform = process.platform, arch = process.arch): AddonVerdict {
    let binary: AddonBinary
    try {
      binary = NativeBinary.read(path)
    } catch (error) {
      return { path, binary: null, problem: `unreadable: ${(error as Error).message}` }
    }
    if (!PLATFORMS[binary.format].includes(platform)) return { path, binary, problem: `built for ${FORMAT_NAMES[binary.format]}` }
    if (!binary.arch.includes(arch)) return { path, binary, problem: `built for ${binary.arch.join(', ')}, not ${arch}` }
    if (binary.abi === 'none') return { path, binary, problem: 'registers no module here (its code is for another platform)' }
    if (binary.abi === 'legacy') return { path, binary, problem: 'registers itself the pre-N-API way; it loads only where it was built for (rebuild it for Node.js)' }
    if (typeof binary.abi === 'number') {
      const want = modules()
      if (want !== binary.abi) return { path, binary, problem: `built for NODE_MODULE_VERSION ${binary.abi} (Electron's), the runtime has ${want ?? 'an unknown one'}: rebuild it for Node.js` }
    }
    return { path, binary, problem: null }
  }

  /** Warns about the addons under `root` that will not load in the runtime. `load` also dlopens each one in
   * that runtime (it runs the addon's initialisers), for when the static check is not enough. */
  static report(root: string, load = false): AddonVerdict[] {
    const addons = NativeAddons.find(root)
    if (addons.length === 0) return []
    const runtime = which('node') ?? which('bun')
    let modules: number | null | undefined
    const runtimeModules = () => {
      if (modules === undefined) {
        const answer = runtime ? spawnSync(runtime, ['-p', 'process.versions.modules'], { encoding: 'utf8', timeout: 15_000 }).stdout?.trim() : ''
        modules = answer && /^\d+$/.test(answer) ? Number(answer) : null
      }
      return modules
    }
    const verdicts = addons.map((addon) => NativeAddons.judge(addon, runtimeModules))
    for (const verdict of verdicts) {
      if (verdict.problem) console.error(`warning: Electron: native addon ${relative(root, verdict.path)} will not load: ${verdict.problem}`)
      else if (load && runtime) {
        const loaded = spawnSync(runtime, ['-e', PROBE, verdict.path], { encoding: 'utf8', timeout: 15_000 }).stdout?.trim() ?? ''
        if (loaded !== 'ok') console.error(`warning: Electron: native addon ${relative(root, verdict.path)} does not load in ${basename(runtime)}: ${loaded.split(`${root}/`).join('')}`)
      }
    }
    return verdicts
  }
}
