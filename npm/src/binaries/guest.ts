import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Binary, BinaryProblem, type VersionLine } from './check.ts'
import { Finder, type Lookup, type Source } from './find.ts'
import { GUEST, guestProgram, KINDS, type GuestArch } from './kinds.ts'

export interface GuestFound {
  readonly arch: GuestArch
  readonly path: string
  readonly source: Source
  readonly from: string
}

export interface GuestChecked extends GuestFound, VersionLine {
  readonly said: string
}

export interface Host {
  readonly path: string
  readonly version: string
}

export class GuestBuilds {
  static readonly FLAG = 'guest'
  static readonly STAMP = /acdev-vm \d+\.\d+\.\d+\S* \(contract level \d+, min level \d+, protocol \d+, target [A-Za-z0-9_.-]+\)/

  static target(arch: GuestArch): string {
    return `${arch}-unknown-linux-musl`
  }

  static build(arch: GuestArch): string {
    return `cd crates/acdev-vm && cargo build --release --target ${GuestBuilds.target(arch)} `
      + `(it lands in crates/acdev-vm/target/${GuestBuilds.target(arch)}/release/acdev-vm)`
  }

  static find(arch: GuestArch, given: string | undefined, lookup: Lookup): GuestFound {
    const vm = 'acdev-vm'
    if (given !== undefined) {
      if (given === '') throw new BinaryProblem(vm, `--${GuestBuilds.FLAG} needs the path of an acdev-vm guest build`, GuestBuilds.build(arch))
      return { arch, path: resolve(lookup.cwd ?? process.cwd(), given), source: 'argument', from: `--${GuestBuilds.FLAG}` }
    }
    const from = join(lookup.root, 'package.json')
    const dir = Finder.resolve(GUEST, from) ?? Finder.through(KINDS[vm].umbrella, GUEST, from)
    if (dir === null) {
      const place = Finder.place(lookup.root)
      const fix = place.kind === 'checkout'
        ? `this acde runs from its checkout, which has no packages: pass --${GuestBuilds.FLAG} <path of an acdev-vm guest build>; ${GuestBuilds.build(arch)}`
        : Finder.install(vm, lookup)
      throw new BinaryProblem(vm, `the acdev-vm guest build for ${arch} is not installed: no ${GUEST}`, fix)
    }
    return { arch, path: join(dir, 'bin', guestProgram(arch)), source: 'package', from: GUEST }
  }

  static stamp(data: Buffer): VersionLine | null {
    const found = GuestBuilds.STAMP.exec(data.toString('latin1'))
    return found ? Binary.parse(found[0]) : null
  }

  static check(found: GuestFound, host: Host, lookup: Lookup): GuestChecked {
    const { arch, path, source } = found
    const where = `the acdev-vm guest build at ${path}`
    const repair = source === 'argument' ? `change the --${GuestBuilds.FLAG} argument; ${GuestBuilds.build(arch)}` : Finder.install('acdev-vm', lookup)
    const problem = (reason: string) => new BinaryProblem('acdev-vm', reason, repair)
    let data: Buffer
    try {
      if (!statSync(path).isFile()) throw problem(`${where} is not a file`)
      data = readFileSync(path)
    } catch (error) {
      if (error instanceof BinaryProblem) throw error
      throw problem(source === 'argument' ? `--${GuestBuilds.FLAG} ${path}: no such file` : `${found.from} is installed without ${guestProgram(arch)} (${path})`)
    }
    const line = GuestBuilds.stamp(data)
    if (line === null) throw problem(`${where} carries no acdev-vm version line (an older or another program)`)
    const said = `${line.name} ${line.version} (contract level ${line.level}, min level ${line.minLevel}, protocol ${line.protocol}, target ${line.target})`
    if (line.target !== GuestBuilds.target(arch)) throw problem(`${where} is built for ${line.target}, and the ${arch} guest needs ${GuestBuilds.target(arch)}`)
    if (line.protocol !== KINDS['acdev-vm'].protocol) {
      throw problem(`${where} speaks protocol ${line.protocol}, and acde ${lookup.version} speaks ${KINDS['acdev-vm'].protocol}`)
    }
    if (line.version !== host.version) {
      throw problem(`${where} is acdev-vm ${line.version}, and the host's acdev-vm (${host.path}) is ${host.version}: `
        + 'acde puts only the guest build of the same version into the guest')
    }
    return { ...found, ...line, said }
  }
}
