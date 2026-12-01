// TS-8 Point 2: the per-attempt timeout. Internal.
import { OpamiProtectError } from "./errors.js";

/** The client's default per-attempt timeout: just above the API's own 60 s limit, so its 408 arrives first. */
export const DEFAULT_TIMEOUT_MS = 65_000;

/** The largest delay `setTimeout` honours; above it Node fires at once. */
export const MAX_TIMEOUT_MS = 2_147_483_647;

/** The message of the `TimeoutError` `DOMException` the attempt's signal is aborted with. */
export const TIMEOUT_REASON = "The request timed out.";

export const TIMEOUT_OPTION_MESSAGE =
  "The timeout option must be a number of milliseconds greater than 0 and at most 2147483647.";

export const CALL_TIMEOUT_MESSAGE =
  "The timeout of this call must be a number of milliseconds greater than 0 and at most 2147483647.";

function isValidTimeout(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= MAX_TIMEOUT_MS;
}

/** The client's `timeout` option: `undefined`/`null` → the default; a valid number → itself; anything else throws. */
export function resolveTimeoutOption(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_TIMEOUT_MS;
  if (!isValidTimeout(value)) throw new OpamiProtectError(TIMEOUT_OPTION_MESSAGE, { mayHaveRun: false });
  return value;
}

/** A call's `timeout`: `undefined`/`null` → the client's timeout; a valid number → itself; anything else throws. */
export function resolveCallTimeout(value: unknown, clientTimeout: number): number {
  if (value === undefined || value === null) return clientTimeout;
  if (!isValidTimeout(value)) throw new OpamiProtectError(CALL_TIMEOUT_MESSAGE, { mayHaveRun: false });
  return value;
}

export interface AttemptTimer {
  /** Aborted only by the timer. Goes into `AttemptSignals.timeout`. */
  readonly timeout: AbortSignal;
  /** The signal for `init.signal`: the timeout signal, or one linked to the caller's signal and the timeout. */
  readonly signal: AbortSignal;
  /** Clears the timer and removes the listener on the caller's signal. Idempotent. */
  dispose(): void;
}

/**
 * Starts the timer for one attempt. The caller's signal is never aborted by the SDK, and its reason never
 * carries the timeout. Linked by hand (not `AbortSignal.any`) so `dispose()` can remove the listener from a
 * long-lived caller signal.
 */
export function startAttemptTimer(ms: number, caller?: AbortSignal): AttemptTimer {
  const timeoutController = new AbortController();
  const timeout = timeoutController.signal;

  let linked: AbortController | undefined;
  let onCallerAbort: (() => void) | undefined;
  if (caller !== undefined) {
    const l = new AbortController();
    linked = l;
    if (caller.aborted) {
      l.abort(caller.reason);
    } else {
      onCallerAbort = () => l.abort(caller.reason);
      caller.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    timer = undefined;
    const reason = new DOMException(TIMEOUT_REASON, "TimeoutError");
    timeoutController.abort(reason);
    linked?.abort(reason); // no effect if the caller's abort came first
  }, ms);

  return {
    timeout,
    signal: linked === undefined ? timeout : linked.signal,
    dispose() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      if (onCallerAbort !== undefined && caller !== undefined) {
        caller.removeEventListener("abort", onCallerAbort);
        onCallerAbort = undefined;
      }
    },
  };
}
