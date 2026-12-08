/**
 * backend.localPorts: the loopback ports on the user's machine an app's backend box may reach (its own database, say).
 * acdes forwards each declared port into the box and refuses the rest (acde_run::profile::local_port_refused); acdev
 * check refuses the same ports, so a developer learns at build time what acdes would drop with a warning at install.
 */
export const MAX_LOCAL_PORTS = 8
/** Below are the system's own services (ssh, DNS, printing …). */
export const LOWEST_LOCAL_PORT = 1024
/** The box's own forwards: the system proxy and the model socket. */
export const BOX_PORTS: readonly number[] = [3128, 3129]
/** Fixed ports the system listens on. */
export const SYSTEM_PORTS: ReadonlyMap<number, string> = new Map([[5252, 'acdevd, the dev channel']])
/**
 * The kernel's ephemeral range, where acdes and Dopame listen on ports the kernel picks. acdes reads the running
 * system's range; this is Linux's default, the one the CES image keeps.
 */
export const EPHEMERAL_PORTS: readonly [number, number] = [32768, 60999]

/** Why an app may not declare this local port, or null when it may. */
export function localPortRefused(port: number): string | null {
  if (port < LOWEST_LOCAL_PORT) return `${port} is below ${LOWEST_LOCAL_PORT}, the system's own services`
  if (BOX_PORTS.includes(port)) return `${port} is the box's own forward (${BOX_PORTS.join(', ')})`
  const system = SYSTEM_PORTS.get(port)
  if (system) return `${port} is a system service (${system})`
  const [low, high] = EPHEMERAL_PORTS
  if (port >= low && port <= high) return `${port} is in the ephemeral range ${low}-${high}, where the system's own services listen`
  return null
}

/** What is wrong with a backend.localPorts value (empty when nothing is); own is the backend's own port. */
export function localPortsProblems(value: unknown, own: number): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) return ['is a list of port numbers']
  const problems: string[] = []
  if (value.length > MAX_LOCAL_PORTS) problems.push(`has ${value.length} ports, at most ${MAX_LOCAL_PORTS}`)
  const seen = new Set<number>()
  for (const port of value) {
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      problems.push(`${JSON.stringify(port)} is not a port number`)
      continue
    }
    const refused = localPortRefused(port) ?? (port === own ? `${port} is the backend's own port` : null)
    if (refused) problems.push(refused)
    else if (seen.has(port)) problems.push(`${port} is given twice`)
    seen.add(port)
  }
  return problems
}
