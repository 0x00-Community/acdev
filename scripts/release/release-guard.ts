import { checkRelease } from './check-release.mjs'

import * as io from './guard-acde.mjs'

try {
  io.stdout(await checkRelease(io.options(), io))
} catch (error) {
  io.fail(`release guard: ${error instanceof Error ? error.message : error}`)
}
