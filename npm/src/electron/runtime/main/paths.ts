const os = process.getBuiltinModule('node:os')
const path = process.getBuiltinModule('node:path')
const fs = process.getBuiltinModule('node:fs')

export type Place = 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos'

export interface PathsHost {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly platform: string
  readonly homedir: string
  readonly tmpdir: string
  readonly execPath: string
  readonly read: (file: string) => string | null
}

export class AppPaths {
  static readonly PLACES: Readonly<Record<Place, readonly [key: string, folder: string]>> = {
    desktop: ['DESKTOP', 'Desktop'],
    documents: ['DOCUMENTS', 'Documents'],
    downloads: ['DOWNLOAD', 'Downloads'],
    music: ['MUSIC', 'Music'],
    pictures: ['PICTURES', 'Pictures'],
    videos: ['VIDEOS', 'Videos'],
  }

  static readonly MADE: ReadonlySet<string> = new Set(['userData', 'sessionData', 'logs'])

  static host(): PathsHost {
    return {
      env: process.env,
      platform: process.platform,
      homedir: os.homedir(),
      tmpdir: os.tmpdir(),
      execPath: process.execPath,
      read: (file) => {
        try {
          return fs.readFileSync(file, 'utf8')
        } catch {
          return null
        }
      },
    }
  }

  readonly #name: string
  readonly #host: PathsHost

  constructor(name: string, host: PathsHost = AppPaths.host()) {
    this.#name = name
    this.#host = host
  }

  get data(): string {
    return this.#absolute(this.#host.env['ACDE_APP_DATA']) ?? path.join(this.#host.homedir, '.config', this.#name)
  }

  get home(): string {
    return this.#absolute(this.#host.env['ACDE_PLACES']) ?? this.#host.homedir
  }

  place(place: Place): string {
    const [key, folder] = AppPaths.PLACES[place]
    const given = this.#absolute(this.#host.env[`XDG_${key}_DIR`])
    if (given) return given
    const home = this.home
    const listed = this.#host.platform === 'linux' && home === this.#host.homedir ? this.#listed(key, home) : null
    return listed ?? path.join(home, folder)
  }

  known(name: string): string | null {
    const data = this.data
    switch (name) {
      case 'home':
        return this.home
      case 'appData':
      case 'userData':
      case 'sessionData':
        return data
      case 'temp':
        return this.#host.tmpdir
      case 'exe':
      case 'module':
        return this.#host.execPath
      case 'desktop':
      case 'documents':
      case 'downloads':
      case 'music':
      case 'pictures':
      case 'videos':
        return this.place(name)
      case 'recent':
        return path.join(data, 'Recent')
      case 'logs':
        return path.join(data, 'logs')
      case 'crashDumps':
        return path.join(data, 'Crashpad')
      case 'cache':
        return path.join(data, 'Cache')
      default:
        return null
    }
  }

  #absolute(given: string | undefined): string | null {
    return given && path.isAbsolute(given) ? given : null
  }

  #listed(key: string, home: string): string | null {
    const text = this.#host.read(path.join(home, '.config', 'user-dirs.dirs'))
    if (text === null) return null
    const prefix = `XDG_${key}_DIR="`
    for (const line of text.split(/[\r\n]/)) {
      const rest = line.trimStart()
      if (!rest.startsWith(prefix)) continue
      const end = rest.indexOf('"', prefix.length)
      if (end < 0) continue
      const value = rest.slice(prefix.length, end)
      if (!value) continue
      const expanded = value === '$HOME' || value.startsWith('$HOME/') ? `${home}${value.slice('$HOME'.length)}` : value
      return path.isAbsolute(expanded) && path.resolve(expanded) !== path.resolve(home) ? expanded : null
    }
    return null
  }
}
