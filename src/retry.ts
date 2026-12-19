// TS-26: the retry policy and the generic retry loop. Internal: nothing here is
// exported from src/index.ts.
import {
  APIConnectionError,
  APIError,
  OpamiProtectError,
  withMayHaveRunNote,
  type APIErrorCode,
} from "./errors.js";

/** Retries after the first attempt when `maxRetries` is not given (3 attempts in all). */
export const DEFAULT_MAX_RETRIES = 2;
/** A Retry-After above this many seconds is not waited for: the error is thrown at once. */
export const RETRY_AFTER_MAX_SECONDS = 60;
/** The first backoff wait, before jitter. */
export const BACKOFF_BASE_MS = 500;
/** No backoff wait is ever longer than this. */
export const BACKOFF_MAX_MS = 8000;
/** Jitter takes off up to this share of the backoff wait. */
export const BACKOFF_JITTER = 0.25;

/** The only API errors that are retried: answered before the API admits the request, so the key is never claimed (SB-14). */
export const RETRYABLE_API_ERRORS: ReadonlyArray<readonly [number, APIErrorCode]> = Object.freeze([
  Object.freeze([429, "rate_limited"] as const),
  Object.freeze([429, "model_busy"] as const),
  Object.freeze([503, "service_unavailable"] as const),
  Object.freeze([503, "access_check_unavailable"] as const),
  Object.freeze([408, "request_timeout"] as const),
]);

/** The exact message for a bad `maxRetries` option. It never contains the value. */
export const MAX_RETRIES_MESSAGE =
  "The maxRetries option must be a whole number of 0 or more, for example new OpamiProtect({ maxRetries: 2 }).";

/**
 * True only for an `APIError` whose own (status, code) pair is one of
 * RETRYABLE_API_ERRORS, and for an `APIConnectionError` with `mayHaveRun === false`
 * (a known pre-connection failure). Everything else is thrown as it is. With `noKey` (a call that sends no
 * Idempotency-Key) an `APIError` is retried only when it is a 429.
 */
export function isRetryable(err: unknown, noKey = false): boolean {
  if (err instanceof APIError) {
    const { status, code } = err;
    // A call without an Idempotency-Key (a label table) is never replayed after a 408 or 503: the request may
    // have run and been charged, and nothing would stop a second charge. Only a 429 (never admitted) is retried.
    if (noKey && status !== 429) return false;
    return RETRYABLE_API_ERRORS.some(([s, c]) => s === status && c === code);
  }
  if (err instanceof APIConnectionError) return err.mayHaveRun === false;
  return false;
}

/** Exponential backoff with jitter for the n-th retry (n = retries already made): in [0.75 × base, base], base capped at 8000 ms. */
export function backoffDelayMs(n: number, random: () => number = Math.random): number {
  const base = Math.min(BACKOFF_BASE_MS * 2 ** Math.min(n, 30), BACKOFF_MAX_MS);
  return Math.round(base * (1 - BACKOFF_JITTER * random()));
}

/**
 * How long to wait before the next attempt after `err`, in ms, or `null` to
 * throw `err` now. Checks, in order: retryable, a retry left, Retry-After above
 * the cap, Retry-After, then backoff. Pure.
 */
export function nextRetryDelay(
  err: unknown,
  retriesDone: number,
  maxRetries: number,
  random?: () => number,
  noKey = false,
): number | null {
  if (!isRetryable(err, noKey)) return null;
  if (retriesDone >= maxRetries) return null;
  const retryAfter = err instanceof APIError ? err.retryAfter : null;
  if (retryAfter !== null) {
    if (retryAfter > RETRY_AFTER_MAX_SECONDS) return null;
    return retryAfter * 1000;
  }
  return backoffDelayMs(retriesDone, random);
}

/**
 * Waits `ms`, or rejects with exactly `signal.reason` (the same object, never
 * wrapped) as soon as `signal` aborts. A pre-aborted signal rejects with no
 * timer. The abort listener is removed when the timer fires. Never calls `unref`.
 */
export function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- rejects with exactly signal.reason by contract (T-25)
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- rejects with exactly signal.reason by contract (T-25)
      reject(signal!.reason);
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

const IDEMPOTENCY_KEY_REUSED: APIErrorCode = "idempotency_key_reused";

/** Own (status, code) pair, like `isRetryable`; never `instanceof IdempotencyKeyReusedError`. */
function isIdempotencyKeyReused(err: unknown): boolean {
  return err instanceof APIError && err.status === 409 && err.code === IDEMPOTENCY_KEY_REUSED;
}

/**
 * A same-class copy of `previous` with `mayHaveRun: true` and the may-have-run
 * note on its message (TS-41). `previous` is not changed. Own properties are
 * copied with their descriptors, `cause` included.
 */
function mayHaveRunCopy(previous: unknown): OpamiProtectError {
  const prev = previous as OpamiProtectError;
  const copy = Reflect.construct(Error, [withMayHaveRunNote(prev.message)], prev.constructor) as OpamiProtectError;
  for (const key of Reflect.ownKeys(prev)) {
    if (key === "message" || key === "mayHaveRun" || key === "stack") continue;
    Object.defineProperty(copy, key, Object.getOwnPropertyDescriptor(prev, key)!);
  }
  Object.defineProperty(copy, "mayHaveRun", { value: true, writable: false, enumerable: true, configurable: false });
  return copy;
}

/**
 * Runs `run`, retrying it after a retryable error until `maxRetries` retries
 * are used up. Always throws the attempt's own error object, except for a 409
 * on a retry (TS-41), which throws a copy of the previous attempt's error.
 */
export async function withRetries<T>(
  run: () => Promise<T>,
  maxRetries: number,
  signal: AbortSignal | undefined,
  noKey = false,
): Promise<T> {
  let previous: unknown;
  for (let retriesDone = 0; ; retriesDone++) {
    try {
      return await run();
    } catch (err) {
      // TS-13: the caller's abort reason is never retried or replaced, whatever its type.
      if (signal !== undefined && signal.aborted && err === signal.reason) throw err;
      // TS-41 / R-41 / SB-14: a 409 on a retry is our own retry hitting the claimed key; throw the previous attempt's error, no wait.
      if (retriesDone > 0 && isIdempotencyKeyReused(err)) throw mayHaveRunCopy(previous);
      const delayMs = nextRetryDelay(err, retriesDone, maxRetries, undefined, noKey);
      if (delayMs === null) throw err;
      previous = err;
      await sleep(delayMs, signal);
    }
  }
}

/** The `maxRetries` option: `undefined`/`null` → 2; a non-negative safe integer as it is; anything else throws. */
export function resolveMaxRetries(value: unknown): number {
  if (value === undefined || value === null) return DEFAULT_MAX_RETRIES;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value === 0 ? 0 : value; // -0 counts as 0
  throw new OpamiProtectError(MAX_RETRIES_MESSAGE, { mayHaveRun: false });
}
