const suites = []
const cases = []

export function describe(name, register) {
  suites.push(name)
  try {
    register()
  } finally {
    suites.pop()
  }
}

export function test(name, run) {
  cases.push({ name: [...suites, name].join(' / '), run })
}

function equal(actual, expected) {
  if (Object.is(actual, expected)) return true
  if (!actual || !expected || typeof actual !== 'object' || typeof expected !== 'object') return false
  if (Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected)) return false
  if (Array.isArray(actual) && actual.length !== expected.length) return false
  const keys = Object.keys(expected)
  return keys.length === Object.keys(actual).length
    && keys.every((key) => Object.hasOwn(actual, key) && equal(actual[key], expected[key]))
}

export function expect(actual) {
  function fail(matcher, expected) {
    throw new Error(`${matcher}: expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`)
  }
  return {
    toBe(expected) {
      if (!Object.is(actual, expected)) fail('toBe', expected)
    },
    toBeNull() {
      if (actual !== null) fail('toBeNull', null)
    },
    toEqual(expected) {
      if (!equal(actual, expected)) fail('toEqual', expected)
    },
    toContain(expected) {
      if (!actual.includes(expected)) fail('toContain', expected)
    },
  }
}

export async function run() {
  const sys = globalThis.acde_sys
  if (!cases.length) throw new Error('No tests registered')
  let failures = 0
  for (const entry of cases) {
    try {
      await entry.run()
      sys.stdout(`ok ${entry.name}\n`)
    } catch (error) {
      failures++
      sys.stderr(`FAIL ${entry.name}\n${error?.stack ?? error}\n`)
    }
  }
  sys.stdout(`${cases.length - failures} passed, ${failures} failed\n`)
  if (failures) sys.exit(1)
}
