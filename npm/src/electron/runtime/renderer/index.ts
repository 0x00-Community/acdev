import './polyfill-process.ts'
import { BOOT_PAGE } from '../protocol.ts'
import { start, type IsolatedWorld } from './session.ts'
import { Transport } from './transport.ts'
import { Codec } from '../codec.ts'

const world = ((await import('acde:world').catch(() => null)) as { world: IsolatedWorld } | null)?.world ?? null
const own = ((await import('acde:window')) as { window: { id: number } }).window
const shared = world !== null && location.pathname !== BOOT_PAGE && (await new Transport(new Codec()).prefs(own.id))?.contextIsolation === false
if (shared) await world.importInMainWorld(import.meta.url)
else await start(world)
