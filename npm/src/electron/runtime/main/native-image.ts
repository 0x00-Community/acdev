const fs = process.getBuiltinModule('node:fs')
const path = process.getBuiltinModule('node:path')

function sizeOf(bytes: Buffer): { width: number; height: number } {
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47) return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) break
      const marker = bytes[at + 1]!
      const length = bytes.readUInt16BE(at + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) }
      at += 2 + length
    }
  }
  return { width: 0, height: 0 }
}

function typeOf(bytes: Buffer, file = ''): string {
  if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x89504e47) return 'image/png'
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (file.endsWith('.svg') || bytes.subarray(0, 256).toString('utf8').includes('<svg')) return 'image/svg+xml'
  if (file.endsWith('.ico')) return 'image/x-icon'
  return 'application/octet-stream'
}

export class NativeImage {
  readonly #bytes: Buffer
  readonly #type: string
  #template = false

  constructor(bytes: Buffer, type: string) {
    this.#bytes = bytes
    this.#type = type
  }

  isEmpty(): boolean {
    return this.#bytes.length === 0
  }

  getSize(): { width: number; height: number } {
    return sizeOf(this.#bytes)
  }

  getAspectRatio(): number {
    const { width, height } = this.getSize()
    return height ? width / height : 1
  }

  getScaleFactors(): number[] {
    return [1]
  }

  toPNG(): Buffer {
    return this.#type === 'image/png' ? Buffer.from(this.#bytes) : Buffer.alloc(0)
  }

  toJPEG(): Buffer {
    return this.#type === 'image/jpeg' ? Buffer.from(this.#bytes) : Buffer.alloc(0)
  }

  toBitmap(): Buffer {
    return Buffer.alloc(0)
  }

  getBitmap(): Buffer {
    return Buffer.alloc(0)
  }

  getNativeHandle(): Buffer {
    return Buffer.alloc(0)
  }

  toDataURL(): string {
    if (this.isEmpty()) return 'data:image/png;base64,'
    return `data:${this.#type};base64,${this.#bytes.toString('base64')}`
  }

  resize(): NativeImage {
    return this
  }

  crop(): NativeImage {
    return this
  }

  addRepresentation(): void {}

  setTemplateImage(on: boolean): void {
    this.#template = on
  }

  isTemplateImage(): boolean {
    return this.#template
  }

  get isMacTemplateImage(): boolean {
    return this.#template
  }
}

export const nativeImage = {
  createEmpty: () => new NativeImage(Buffer.alloc(0), 'image/png'),
  createFromPath(file: string): NativeImage {
    try {
      const bytes = fs.readFileSync(path.resolve(file))
      return new NativeImage(bytes, typeOf(bytes, file))
    } catch {
      return new NativeImage(Buffer.alloc(0), 'image/png')
    }
  },
  createFromBuffer(buffer: Buffer): NativeImage {
    const bytes = Buffer.from(buffer)
    return new NativeImage(bytes, typeOf(bytes))
  },
  createFromBitmap: () => new NativeImage(Buffer.alloc(0), 'image/png'),
  createFromDataURL(url: string): NativeImage {
    const match = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(url)
    if (!match) return new NativeImage(Buffer.alloc(0), 'image/png')
    const bytes = match[2] ? Buffer.from(match[3]!, 'base64') : Buffer.from(decodeURIComponent(match[3]!))
    return new NativeImage(bytes, match[1] || typeOf(bytes))
  },
  createFromNamedImage: () => new NativeImage(Buffer.alloc(0), 'image/png'),
  createThumbnailFromPath: async (file: string) => nativeImage.createFromPath(file),
}
