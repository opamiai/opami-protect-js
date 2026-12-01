/**
 * Reads an environment variable without a `process` identifier or Node types.
 * Returns `undefined` when `process` or `env` is missing, the value is not a
 * string, or the access throws (for example Deno without env permission).
 */
export function readEnv(name: string, g: unknown = globalThis): string | undefined {
  try {
    const value = (g as { process?: { env?: Record<string, unknown> } }).process?.env?.[name];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}
