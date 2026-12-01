// TS-13: the per-call abort signal, checked once and honoured before every attempt. Internal: nothing here is
// exported from src/index.ts.
import { OpamiProtectError } from "./errors.js";

/** The exact message for a `signal` that is not an AbortSignal. It never contains the value. */
export const SIGNAL_MESSAGE = "The signal of this call must be an AbortSignal, for example new AbortController().signal.";

/**
 * undefined/null → undefined. An AbortSignal-like value → itself. Anything else throws
 * OpamiProtectError(SIGNAL_MESSAGE, { mayHaveRun: false }).
 * AbortSignal-like is the duck-typed test Node's `fetch` uses (no `instanceof AbortSignal`), so a signal from
 * another realm or a spec-compliant polyfill works. A getter that throws means "not a signal".
 */
export function resolveCallSignal(value: unknown): AbortSignal | undefined {
  if (value === undefined || value === null) return undefined;
  let ok = false;
  try {
    if (typeof value === "object") {
      const v = value as { aborted?: unknown; addEventListener?: unknown; removeEventListener?: unknown };
      ok =
        typeof v.aborted === "boolean" &&
        typeof v.addEventListener === "function" &&
        typeof v.removeEventListener === "function";
    }
  } catch {
    ok = false;
  }
  if (!ok) throw new OpamiProtectError(SIGNAL_MESSAGE, { mayHaveRun: false });
  return value as AbortSignal;
}

/** Throws signal.reason (the same value, never wrapped) when the signal has aborted. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal !== undefined && signal.aborted) throw signal.reason;
}
