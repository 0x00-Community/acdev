import type { ShimBundles } from './shim.ts'

declare const ACDEV_ELECTRON_JSON: string

export const SHIM: ShimBundles = JSON.parse(ACDEV_ELECTRON_JSON)
