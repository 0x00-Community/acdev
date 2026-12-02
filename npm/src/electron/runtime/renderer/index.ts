import './polyfill-process.ts'
import { Buffer } from 'buffer'
import { BOOT_PAGE, START } from '../protocol.ts'
import { start, type IsolatedWorld } from './session.ts'
import { Transport } from './transport.ts'
import { Codec } from '../codec.ts'

const world = ((await import('acde:world').catch(() => null)) as { world: IsolatedWorld } | null)?.world ?? null
const codec = new Codec({ buffer: (bytes) => Buffer.from(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength) })
// the main process says first whether the window keeps the preload apart: a contextIsolation: false window runs it in the page's world
const transport = await Transport.connect(codec)
const boot = location.pathname === BOOT_PAGE || location.pathname === START
const shared = world !== null && !boot && transport.contextIsolation === false
if (shared) {
  transport.close()
  await world.importInMainWorld(import.meta.url)
} else await start(world, transport)
