export function setTimeout(callback, milliseconds = 0, ...args) {
  return globalThis.acde_host.setTimer(milliseconds, () => callback(...args), true)
}

export function clearTimeout(id) {
  if (id !== undefined) globalThis.acde_host.clearTimer(id)
}
