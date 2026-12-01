// TS-24: wraps failures of exactly two steps, the fetch call and the body
// read, into APIConnectionError / APITimeoutError. Internal.
import {
  APIConnectionError,
  APITimeoutError,
  BODY_READ_FAILED_MESSAGE,
  CONNECTION_FAILED_MESSAGE,
  CONNECTION_NOT_OPENED_MESSAGE,
  TIMEOUT_MESSAGE,
} from "./errors.js";
import { isPreConnectionFailure } from "./connection-failure.js";

/** The signals one attempt can be ended by. `caller`: params.signal (TS-13). `timeout`: TS-8's per-attempt timeout signal. */
export interface AttemptSignals {
  readonly caller?: AbortSignal | undefined;
  readonly timeout?: AbortSignal | undefined;
  /** The signal passed as `init.signal` for this attempt: aborted by the caller or the timer, whichever comes first (TS-13). */
  readonly attempt?: AbortSignal | undefined;
}

/** True when `signal` has aborted and `err` is its reason. A throwing getter counts as "no". */
function isCallerAbort(signal: AbortSignal | undefined, err: unknown): boolean {
  try {
    return signal !== undefined && signal.aborted && err === signal.reason;
  } catch {
    return false;
  }
}

/** True when `signal` has aborted. A throwing getter counts as "not aborted". */
function hasFired(signal: AbortSignal | undefined): boolean {
  try {
    return signal !== undefined && signal.aborted === true;
  } catch {
    return false;
  }
}

/**
 * Classifies a failure `err` of the fetch call or the body read (TS-24), in order:
 * 1. the caller's abort reason (by identity) is returned as it is;
 * 2. a fired timeout signal gives `APITimeoutError`;
 * 3. anything else gives `APIConnectionError`; `mayHaveRun` is false only for a
 *    known pre-connection failure of the fetch call.
 * Never throws. Messages are fixed strings: nothing from `err` is copied into them.
 */
export function toTransportError(err: unknown, step: "fetch" | "body", signals: AttemptSignals = {}): unknown {
  let caller: AbortSignal | undefined;
  let timeout: AbortSignal | undefined;
  try {
    caller = signals.caller;
    timeout = signals.timeout;
  } catch {
    // an unreadable signals object counts as no signals
  }
  if (isCallerAbort(caller, err)) return err;
  if (hasFired(timeout)) return new APITimeoutError(TIMEOUT_MESSAGE, { cause: err });
  if (step === "body") return new APIConnectionError(BODY_READ_FAILED_MESSAGE, { mayHaveRun: true, cause: err });
  const mayHaveRun = !isPreConnectionFailure(err);
  return new APIConnectionError(mayHaveRun ? CONNECTION_FAILED_MESSAGE : CONNECTION_NOT_OPENED_MESSAGE, {
    mayHaveRun,
    cause: err,
  });
}

/** Cancels the body of a value that arrived after the race was lost (a late `Response`). Never throws. */
function discardLate(value: unknown): void {
  try {
    if (value === null || typeof value !== "object") return;
    const body = (value as { body?: { cancel?: () => unknown } | null }).body;
    const cancelled = body?.cancel?.();
    if (cancelled !== null && typeof cancelled === "object" && typeof (cancelled as Promise<unknown>).then === "function") {
      (cancelled as Promise<unknown>).then(undefined, () => {});
    }
  } catch {
    // ignore: a body that cannot be cancelled is left to the garbage collector
  }
}

/**
 * Settles with whichever comes first: `p`, or the abort of `signal` (rejecting with `signal.reason`).
 * With no signal it returns `p`; an already aborted signal rejects at once. A handler is always attached to
 * `p`, so a late rejection is never unhandled, and a late `Response` has its body cancelled. The abort
 * listener rejects the outer promise directly (not through `Promise.race`), so an abort wins over a `p`
 * that settles in the same dispatch. The listener is removed when the race settles.
 */
export function raceAbort<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return p;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- rejects with exactly signal.reason by contract (T-39)
      reject(signal.reason);
    };
    const done = () => {
      settled = true;
      signal.removeEventListener("abort", onAbort);
    };
    p.then(
      (value) => {
        if (settled) {
          discardLate(value);
          return;
        }
        done();
        resolve(value);
      },
      (err: unknown) => {
        if (settled) return;
        done();
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- forwards the original fetch rejection unchanged (T-39)
        reject(err);
      },
    );
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Runs the fetch call. `send` is a thunk such as `() => globalThis.fetch(url, init)`,
 * so a synchronous throw is wrapped too. The resolved value is returned untouched. The call is raced
 * against the attempt's signal (TS-13; `signals.timeout` when there is none, TS-8), so a `fetch` that ignores
 * its signal still ends at once on the caller's abort and at the timeout.
 */
export async function callFetch(send: () => Promise<Response>, signals: AttemptSignals = {}): Promise<Response> {
  try {
    const pending = send();
    return await raceAbort(pending, signals.attempt ?? signals.timeout);
  } catch (err) {
    throw toTransportError(err, "fetch", signals);
  }
}

/** Reads the response body as text. Looking up `response.text` is part of the read, so a missing or throwing `text` is wrapped too. */
export async function readBodyText(response: Response, signals: AttemptSignals = {}): Promise<string> {
  try {
    return await raceAbort(response.text(), signals.attempt ?? signals.timeout);
  } catch (err) {
    throw toTransportError(err, "body", signals);
  }
}
