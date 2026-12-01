/** fetch rejection cause codes that mean the connection never opened, so the API never saw the request (SB-14, #4772). */
export const PRE_CONNECTION_CODES: ReadonlySet<string> = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);

/**
 * True when a raw fetch rejection is a known pre-connection failure:
 * `raw.cause.code` is one of PRE_CONNECTION_CODES. Reads exactly that one
 * path (not `raw.code`, not `raw.cause.cause`), guards every read and never
 * throws. Runtimes that give no cause code get `false`.
 */
export function isPreConnectionFailure(raw: unknown): boolean {
  try {
    if (typeof raw !== "object" || raw === null) return false;
    const cause: unknown = (raw as { cause?: unknown }).cause;
    if (typeof cause !== "object" || cause === null) return false;
    const code: unknown = (cause as { code?: unknown }).code;
    return typeof code === "string" && PRE_CONNECTION_CODES.has(code);
  } catch {
    return false;
  }
}
