export type FrameKind = boolean | 'overlay'

export interface ControlsChoice {
  height?: number
  color?: string
  symbolColor?: string
  visible?: boolean | 'hover'
  position?: { x: number; y: number }
  titlebarArea?: boolean
}

export interface FrameChoice {
  readonly frame: FrameKind
  readonly controls?: ControlsChoice
}

export interface ButtonPosition {
  x: number
  y: number
}

interface Overlay {
  color?: string
  symbolColor?: string
  height?: number
}

type Style = 'default' | 'hidden' | 'hiddenInset' | 'customButtonsOnHover'

export class WindowChrome {
  static readonly #STYLES: readonly Style[] = ['default', 'hidden', 'hiddenInset', 'customButtonsOnHover']
  static readonly #INSET: ButtonPosition = { x: 12, y: 11 }

  readonly #mac: boolean
  readonly #button: number
  readonly #frame: boolean
  readonly #style: Style
  #overlay: Overlay | null
  #position: ButtonPosition | null
  #buttons: boolean

  constructor(options: Record<string, unknown>, platform: string, osRelease: string) {
    this.#mac = platform === 'darwin'
    this.#button = this.#mac && Number.parseInt(osRelease, 10) >= 25 ? 16 : 14
    this.#frame = options['frame'] !== false
    const style = options['titleBarStyle']
    this.#style = WindowChrome.#STYLES.includes(style as Style) ? (style as Style) : 'default'
    const overlay = options['titleBarOverlay']
    this.#overlay = overlay === true ? {} : overlay && typeof overlay === 'object' ? WindowChrome.#overlayOf(overlay as Record<string, unknown>, {}) : null
    this.#position = WindowChrome.#positionOf(options['trafficLightPosition'])
    this.#buttons = true
  }

  static #overlayOf(given: Record<string, unknown>, now: Overlay): Overlay {
    const next = { ...now }
    if (typeof given['color'] === 'string') next.color = given['color']
    if (typeof given['symbolColor'] === 'string') next.symbolColor = given['symbolColor']
    if (typeof given['height'] === 'number' && Number.isFinite(given['height']) && given['height'] > 0) next.height = given['height']
    return next
  }

  static #positionOf(given: unknown): ButtonPosition | null {
    if (!given || typeof given !== 'object') return null
    const { x, y } = given as { x?: unknown; y?: unknown }
    return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
  }

  get hasFrame(): boolean {
    return this.#frame && this.#style === 'default'
  }

  get position(): ButtonPosition | null {
    return this.#position ? { ...this.#position } : null
  }

  setOverlay(given: unknown): void {
    if (!given || typeof given !== 'object') return
    this.#overlay = WindowChrome.#overlayOf(given as Record<string, unknown>, this.#overlay ?? {})
  }

  setPosition(given: unknown): void {
    this.#position = WindowChrome.#positionOf(given)
  }

  setButtonsVisible(on: boolean): void {
    this.#buttons = on
  }

  choice(): FrameChoice {
    if (this.hasFrame) return { frame: true }
    if (this.#mac) return this.#macChoice()
    if (this.#style === 'default' || !this.#overlay) return { frame: false }
    const { height, color, symbolColor } = this.#overlay
    return { frame: 'overlay', controls: { ...(height !== undefined && { height: WindowChrome.#height(height) }), ...(color && { color }), ...(symbolColor && { symbolColor }) } }
  }

  #macChoice(): FrameChoice {
    if (this.#style === 'default') return { frame: false }
    const controls: ControlsChoice = { titlebarArea: this.#overlay !== null }
    if (this.#style === 'customButtonsOnHover') controls.visible = 'hover'
    else if (!this.#buttons) controls.visible = false
    const at = this.#position ?? (this.#style === 'hiddenInset' ? WindowChrome.#INSET : null)
    if (at) controls.position = { x: at.x + this.#button / 2, y: at.y + this.#button / 2 }
    if (this.#overlay?.height !== undefined) controls.height = WindowChrome.#height(this.#overlay.height)
    return { frame: 'overlay', controls }
  }

  static #height(height: number): number {
    return Math.min(128, Math.max(16, Math.round(height)))
  }
}
