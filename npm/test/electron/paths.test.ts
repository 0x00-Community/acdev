import { describe, expect, test } from 'bun:test'
import { AppPaths, type PathsHost } from '../../src/electron/runtime/main/paths.ts'

const host = (env: Record<string, string>, platform = 'darwin', files: Record<string, string> = {}): PathsHost => ({
  env, platform, homedir: '/Users/me', tmpdir: '/var/folders/x/T', execPath: '/usr/local/bin/node', read: (file) => files[file] ?? null,
})

describe("app.getPath: the session's places and the app's own data, never the user's real folders", () => {
  test('acdev dev: home is the places folder, documents and the others come from its XDG_<NAME>_DIR (lowercase folders)', () => {
    const places = '/Users/me/.local/share/acdev/places'
    const env = { ACDE_APP_DATA: '/data/acde/apps/obsidian', ACDE_PLACES: places }
    for (const [key, folder] of [['DESKTOP', 'desktop'], ['DOCUMENTS', 'documents'], ['DOWNLOAD', 'downloads'], ['MUSIC', 'music'], ['PICTURES', 'pictures'], ['VIDEOS', 'videos']])
      Object.assign(env, { [`XDG_${key}_DIR`]: `${places}/${folder}` })
    const paths = new AppPaths('obsidian', host(env))
    expect(paths.known('home')).toBe(places)
    expect(['desktop', 'documents', 'downloads', 'music', 'pictures', 'videos'].map((name) => paths.known(name))).toEqual(
      ['desktop', 'documents', 'downloads', 'music', 'pictures', 'videos'].map((name) => `${places}/${name}`),
    )
  })

  test('Dopame.app: a places folder without the variables keeps its capitalised folders', () => {
    const paths = new AppPaths('zettlr', host({ ACDE_APP_DATA: '/d', ACDE_PLACES: '/Users/me/Dopame' }))
    expect(paths.known('documents')).toBe('/Users/me/Dopame/Documents')
    expect(paths.known('downloads')).toBe('/Users/me/Dopame/Downloads')
  })

  test("the app's data holds userData, appData, sessionData, logs, crash dumps and recent; temp is the session's", () => {
    const paths = new AppPaths('obsidian', host({ ACDE_APP_DATA: '/data/acde/apps/obsidian' }))
    expect(['userData', 'appData', 'sessionData', 'logs', 'crashDumps', 'recent', 'temp', 'exe'].map((name) => paths.known(name))).toEqual([
      '/data/acde/apps/obsidian', '/data/acde/apps/obsidian', '/data/acde/apps/obsidian', '/data/acde/apps/obsidian/logs',
      '/data/acde/apps/obsidian/Crashpad', '/data/acde/apps/obsidian/Recent', '/var/folders/x/T', '/usr/local/bin/node',
    ])
    expect(paths.known('nonsense')).toBeNull()
  })

  test('without a places folder (Dopame OS, whose home is the user\'s): Linux reads user-dirs.dirs like the runtime, else home/<Folder>', () => {
    const list = ['# xdg-user-dirs', 'XDG_DOCUMENTS_DIR="$HOME/文档"', 'XDG_MUSIC_DIR="/srv/music"', 'XDG_DESKTOP_DIR="$HOME/"', 'XDG_VIDEOS_DIR="relative"'].join('\n')
    const linux = new AppPaths('notes', host({ ACDE_APP_DATA: '/d' }, 'linux', { '/Users/me/.config/user-dirs.dirs': list }))
    expect(['documents', 'music', 'desktop', 'videos', 'pictures'].map((name) => linux.known(name))).toEqual([
      '/Users/me/文档', '/srv/music', '/Users/me/Desktop', '/Users/me/Videos', '/Users/me/Pictures',
    ])
    expect(new AppPaths('notes', host({ ACDE_APP_DATA: '/d' })).known('documents')).toBe('/Users/me/Documents')
    expect(new AppPaths('notes', host({ ACDE_APP_DATA: '/d', XDG_DOCUMENTS_DIR: 'relative' })).known('documents')).toBe('/Users/me/Documents')
  })
})
