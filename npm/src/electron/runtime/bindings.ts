export interface HiddenValues {
  getHiddenValue(object: object, key: string): unknown
  setHiddenValue(object: object, key: string, value: unknown): void
  deleteHiddenValue(object: object, key: string): void
  getObjectHash(object: object): number
  requestGarbageCollectionForTesting(): void
}

const FEATURES = {
  isBuiltinSpellCheckerEnabled: false,
  isComponentBuildEnabled: false,
  isDesktopCapturerEnabled: false,
  isExtensionsEnabled: false,
  isFakeLocationProviderEnabled: false,
  isOffscreenRenderingEnabled: false,
  isPDFViewerEnabled: false,
  isPictureInPictureEnabled: false,
  isPrintingEnabled: false,
  isRunAsNodeEnabled: false,
  isTtsEnabled: false,
  isViewApiEnabled: false,
  isWinDarkModeWindowUiEnabled: false,
} as const

function v8Util(): HiddenValues {
  const hidden = new WeakMap<object, Map<string, unknown>>()
  const hashes = new WeakMap<object, number>()
  let nextHash = 0
  const check = (object: unknown, method: string): object => {
    if ((typeof object !== 'object' && typeof object !== 'function') || object === null) throw new TypeError(`v8Util.${method}: the first argument must be an object`)
    return object
  }
  return {
    getHiddenValue(object, key) {
      return hidden.get(check(object, 'getHiddenValue'))?.get(String(key))
    },
    setHiddenValue(object, key, value) {
      const owner = check(object, 'setHiddenValue')
      let values = hidden.get(owner)
      if (!values) hidden.set(owner, (values = new Map()))
      values.set(String(key), value)
    },
    deleteHiddenValue(object, key) {
      hidden.get(check(object, 'deleteHiddenValue'))?.delete(String(key))
    },
    getObjectHash(object) {
      const owner = check(object, 'getObjectHash')
      let hash = hashes.get(owner)
      if (hash === undefined) hashes.set(owner, (hash = ++nextHash))
      return hash
    },
    requestGarbageCollectionForTesting() {
      ;(globalThis as { gc?: () => void }).gc?.()
    },
  }
}

export class ElectronBindings {
  readonly #linked = new Map<string, object>()

  constructor() {
    const features = Object.fromEntries(Object.entries(FEATURES).map(([name, on]) => [name, () => on]))
    this.#linked.set('electron_common_v8_util', v8Util())
    this.#linked.set('electron_common_features', features)
  }

  get v8Util(): HiddenValues {
    return this.#linked.get('electron_common_v8_util') as HiddenValues
  }

  linked(name: string): object | undefined {
    return this.#linked.get(String(name))
  }

  install(target: Record<string, unknown>, fallback?: (name: string) => unknown): void {
    const missing = (name: string) => {
      throw new Error(`No such binding was linked: ${name}`)
    }
    const linkedBinding = (name: string) => this.linked(name) ?? (fallback ?? missing)(String(name))
    target['_linkedBinding'] = linkedBinding
  }
}
