import '../driver/place.acdev.ts'
import '../driver/ready.acdev.ts'
import '../vm/smoke.acdev.ts'
import { run } from './suite.mjs'

await run()
if (globalThis.acde_sys.argv[0]) globalThis.acde_sys.writeFile(globalThis.acde_sys.argv[0], "passed\n")
