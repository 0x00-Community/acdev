export declare const NODE_MINIMUM: readonly [number, number]
export declare const BUN_MINIMUM: readonly [number, number]
export declare function atLeast(version: string, minimum: readonly [number, number]): boolean
export declare function runtimes(env?: Record<string, string | undefined>): { bun: string | null; node: string | null }
export declare function cliFile(root?: string): string
export declare function cliRuntime(root?: string): string
export declare function cliEnv(
  exe: string,
  env?: Record<string, string | undefined>,
  platform?: NodeJS.Platform,
): Record<string, string | undefined>
