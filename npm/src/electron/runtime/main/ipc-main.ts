import type { EventEmitter as NodeEmitter } from 'node:events'

const { EventEmitter } = process.getBuiltinModule('node:events')

type Handler = (event: object, ...args: unknown[]) => unknown

export const DELIVER = Symbol('deliver')
export const INVOKE = Symbol('invoke')
export const HANDLES = Symbol('handles')

export class IpcMain extends (EventEmitter as unknown as new () => NodeEmitter) {
  readonly #handlers = new Map<string, Handler>()

  handle(channel: string, handler: Handler): void {
    if (this.#handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
    this.#handlers.set(channel, handler)
  }

  handleOnce(channel: string, handler: Handler): void {
    this.handle(channel, (event, ...args) => {
      this.removeHandler(channel)
      return handler(event, ...args)
    })
  }

  removeHandler(channel: string): void {
    this.#handlers.delete(channel)
  }

  [HANDLES](channel: string): boolean {
    return this.#handlers.has(channel)
  }

  [DELIVER](channel: string, event: object, args: unknown[]): boolean {
    return this.emit(channel, event, ...args)
  }

  async [INVOKE](channel: string, event: object, args: unknown[]): Promise<unknown> {
    const handler = this.#handlers.get(channel)
    if (!handler) throw new Error(`No handler registered for '${channel}'`)
    try {
      return await handler(event, ...args)
    } catch (error) {
      // as Electron does: the main process prints the handler's own error with its stack; the renderer only gets the message
      console.error(`Error occurred in handler for '${channel}':`, error)
      const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      throw new Error(`Error invoking remote method '${channel}': ${message}`)
    }
  }
}
