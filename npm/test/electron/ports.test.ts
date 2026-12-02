import { describe, expect, test } from 'bun:test'
import { Codec } from '../../src/electron/runtime/codec.ts'
import { channelClass, MessagePortMain, PortRouter, type PortLink } from '../../src/electron/runtime/main/ports.ts'

type Got = { data: unknown; ports: MessagePortMain[] }

const tick = () => new Promise((resolve) => setImmediate(resolve))

function inbox(port: MessagePortMain): Got[] {
  const got: Got[] = []
  port.on('message', (event: Got) => got.push(event))
  return got
}

describe('MessageChannelMain and MessagePortMain', () => {
  const router = new PortRouter(new Codec())
  const MessageChannelMain = channelClass(() => router)

  test('messages wait for start, then arrive in order, a task later, as structured-clone copies', async () => {
    const { port1, port2 } = new MessageChannelMain()
    const got = inbox(port2)
    const sent = { a: [1, 2], when: new Date(5), big: 10n }
    port1.postMessage(sent)
    port1.postMessage('second')
    await tick()
    expect(got).toEqual([])
    port2.start()
    expect(got).toEqual([])
    await tick()
    expect(got.map((event) => event.data)).toEqual([{ a: [1, 2], when: new Date(5), big: 10n }, 'second'])
    expect(got[0]!.data).not.toBe(sent)
    expect(got[0]!.ports).toEqual([])
  })

  test('a port moves through another port, keeps the messages queued for it, and the sent one is left inert', async () => {
    const carrier = new MessageChannelMain()
    const moving = new MessageChannelMain()
    moving.port1.postMessage('queued before the move')
    const got = inbox(carrier.port2)
    carrier.port2.start()
    carrier.port1.postMessage('here', [moving.port2])
    await tick()
    const [arrived] = got[0]!.ports
    expect(arrived).toBeInstanceOf(MessagePortMain)
    expect(arrived).not.toBe(moving.port2)
    const heard = inbox(arrived!)
    arrived!.start()
    moving.port1.postMessage('after')
    await tick()
    expect(heard.map((event) => event.data)).toEqual(['queued before the move', 'after'])
    const back = inbox(moving.port1)
    moving.port1.start()
    moving.port2.postMessage('from the old object')
    arrived!.postMessage('from the new one')
    await tick()
    expect(back.map((event) => event.data)).toEqual(['from the new one'])
    expect(() => carrier.port1.postMessage('again', [moving.port2])).toThrow('the port was transferred already')
    expect(() => carrier.port1.postMessage('self', [carrier.port1])).toThrow('a port cannot transfer itself')
  })

  test('closing one end emits close on both', async () => {
    const { port1, port2 } = new MessageChannelMain()
    const closed: string[] = []
    port1.on('close', () => closed.push('port1'))
    port2.on('close', () => closed.push('port2'))
    port1.close()
    port1.close()
    port2.postMessage('nobody listens')
    await tick()
    expect(closed).toEqual(['port1', 'port2'])
  })

  test('an end that lives across a link gets its messages and ports there, and tells when it is gone', async () => {
    const delivered: [string, unknown, readonly string[]][] = []
    const closed: string[] = []
    const link: PortLink = {
      name: 'page',
      deliver: (id, data, ports) => delivered.push([id, router.codec.unpack(data), ports]),
      closed: (id) => closed.push(id),
    }
    const local = router.bridged(link, 'page.1')
    const port = router.main(local)
    const got = inbox(port)
    port.start()
    router.send('page.1', router.codec.pack('from the page'), [])
    await tick()
    expect(got.map((event) => event.data)).toEqual(['from the page'])
    const bytes = new Uint8Array([1, 2, 3])
    port.postMessage({ bytes })
    bytes[0] = 9
    const [, carried] = delivered.splice(0)[0]!
    expect(carried).toEqual({ bytes: new Uint8Array([1, 2, 3]) })
    const extra = new MessageChannelMain()
    port.postMessage({ n: 1 }, [extra.port2])
    expect(delivered.length).toBe(1)
    const [id, data, ports] = delivered[0]!
    expect([id, data, ports.length]).toEqual(['page.1', { n: 1 }, 1])
    expect(router.owns(link, ports[0]!)).toBe(true)
    let extraClosed = false
    extra.port1.on('close', () => (extraClosed = true))
    port.on('close', () => closed.push('main'))
    router.forget(link)
    await tick()
    expect([extraClosed, closed, router.known('page.1')]).toEqual([true, ['main'], false])
  })
})
