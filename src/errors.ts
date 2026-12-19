export interface OpamiProtectErrorOptions {
  mayHaveRun?: boolean;
  cause?: unknown;
}

/** Base class for every error the SDK throws. */
export class OpamiProtectError extends Error {
  declare readonly mayHaveRun: boolean;
  override name = "OpamiProtectError";

  constructor(message: string, options: OpamiProtectErrorOptions = {}) {
    super(message, "cause" in options ? { cause: options.cause } : undefined);
    Object.defineProperty(this, "mayHaveRun", {
      value: options.mayHaveRun ?? false,
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }
}

/** The error codes `POST /v1/detect` can return (SB-13). Each one has its own class. */
export type APIErrorCode =
  | "unauthorized"
  | "key_expired"
  | "not_admitted"
  | "account_blocked"
  | "account_not_active"
  | "forbidden"
  | "evaluation_cap_reached"
  | "invalid_request"
  | "unknown_model"
  | "unknown_category"
  | "invalid_text"
  | "text_too_long"
  | "request_too_large"
  | "request_timeout"
  | "insufficient_credit"
  | "idempotency_key_reused"
  | "rate_limited"
  | "model_busy"
  | "model_unavailable"
  | "service_unavailable"
  | "access_check_unavailable";

/** What an `APIError` is built from. */
export interface APIErrorInit {
  /** HTTP status of the response. */
  status: number;
  /** The API's error code; null when the body had none (for example a proxy's HTML page). */
  code: string | null;
  /** From the body's request_id, else the x-request-id header; null when neither is sent. */
  requestId?: string | null;
  /** Seconds from a Retry-After header in delta-seconds form; null otherwise. */
  retryAfter?: number | null;
}

/**
 * The API answered with an error (a non-2xx response). Known codes get their
 * own subclass; an unknown code or a body with no code gives a plain `APIError`.
 */
export class APIError extends OpamiProtectError {
  override name = "APIError";
  /** HTTP status of the response. */
  readonly status: number;
  /** The API's error code; null when the body had none. */
  readonly code: string | null;
  /** The request id from the body's request_id or the x-request-id header; null when neither is sent. */
  readonly requestId: string | null;
  /**
   * Seconds from the Retry-After header; null when it is missing or not in seconds.
   * When this is above 60, the SDK did not wait or retry; the error was thrown at once.
   */
  readonly retryAfter: number | null;

  /** @param options For internal use. */
  constructor(message: string, init: APIErrorInit, options?: { mayHaveRun?: boolean }) {
    super(message, { mayHaveRun: options?.mayHaveRun ?? false });
    this.status = init.status;
    this.code = init.code;
    this.requestId = init.requestId ?? null;
    this.retryAfter = init.retryAfter ?? null;
  }
}

/** 401 unauthorized: the API key is missing, malformed or not valid. */
export class UnauthorizedError extends APIError {
  override name = "UnauthorizedError";
  declare readonly code: "unauthorized";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "unauthorized" });
  }
}

/** 401 key_expired: the API key has expired. */
export class KeyExpiredError extends APIError {
  override name = "KeyExpiredError";
  declare readonly code: "key_expired";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "key_expired" });
  }
}

/** 403 not_admitted: the account has not been admitted to Opami Protect yet. */
export class NotAdmittedError extends APIError {
  override name = "NotAdmittedError";
  declare readonly code: "not_admitted";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "not_admitted" });
  }
}

/** 403 account_blocked: the account is blocked. */
export class AccountBlockedError extends APIError {
  override name = "AccountBlockedError";
  declare readonly code: "account_blocked";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "account_blocked" });
  }
}

/** 403 account_not_active: the account is not active. */
export class AccountNotActiveError extends APIError {
  override name = "AccountNotActiveError";
  declare readonly code: "account_not_active";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "account_not_active" });
  }
}

/** 403 forbidden: the key is not allowed to do this. */
export class ForbiddenError extends APIError {
  override name = "ForbiddenError";
  declare readonly code: "forbidden";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "forbidden" });
  }
}

/** 403 evaluation_cap_reached: the evaluation key has used its character allowance. */
export class EvaluationCapReachedError extends APIError {
  override name = "EvaluationCapReachedError";
  declare readonly code: "evaluation_cap_reached";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "evaluation_cap_reached" });
  }
}

/** 400 invalid_request: the request is malformed or has an invalid field. */
export class InvalidRequestError extends APIError {
  override name = "InvalidRequestError";
  declare readonly code: "invalid_request";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "invalid_request" });
  }
}

/** 400 unknown_model: the model does not exist. */
export class UnknownModelError extends APIError {
  override name = "UnknownModelError";
  declare readonly code: "unknown_model";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "unknown_model" });
  }
}

/** 400 unknown_category: a category in `exclude` does not exist. */
export class UnknownCategoryError extends APIError {
  override name = "UnknownCategoryError";
  declare readonly code: "unknown_category";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "unknown_category" });
  }
}

/** 400 invalid_text: the text is empty or not valid. */
export class InvalidTextError extends APIError {
  override name = "InvalidTextError";
  declare readonly code: "invalid_text";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "invalid_text" });
  }
}

/** 413 text_too_long: the text is longer than the API accepts. */
export class TextTooLongError extends APIError {
  override name = "TextTooLongError";
  declare readonly code: "text_too_long";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "text_too_long" });
  }
}

/** 413 request_too_large: the request body is larger than the API accepts. */
export class RequestTooLargeError extends APIError {
  override name = "RequestTooLargeError";
  declare readonly code: "request_too_large";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "request_too_large" });
  }
}

/** 408 request_timeout: the API timed out handling the request (not the client's own timeout). */
export class RequestTimeoutError extends APIError {
  override name = "RequestTimeoutError";
  declare readonly code: "request_timeout";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "request_timeout" });
  }
}

/** 402 insufficient_credit: the account has not enough credit for this call. */
export class InsufficientCreditError extends APIError {
  override name = "InsufficientCreditError";
  declare readonly code: "insufficient_credit";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "insufficient_credit" });
  }
}

/** 409 idempotency_key_reused: the Idempotency-Key was already used for a different request. */
export class IdempotencyKeyReusedError extends APIError {
  override name = "IdempotencyKeyReusedError";
  declare readonly code: "idempotency_key_reused";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "idempotency_key_reused" });
  }
}

/** 429 rate_limited: too many requests. The API sends Retry-After. */
export class RateLimitedError extends APIError {
  override name = "RateLimitedError";
  declare readonly code: "rate_limited";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "rate_limited" });
  }
}

/** 429 model_busy: the model is busy with other requests. */
export class ModelBusyError extends APIError {
  override name = "ModelBusyError";
  declare readonly code: "model_busy";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "model_busy" });
  }
}

/**
 * 503 model_unavailable: the model failed or is down; the call may have run (`mayHaveRun` is true).
 *
 * Not retried: the API may have admitted the call and claimed its Idempotency-Key. To try again, call
 * `detect()` again with a new `idempotencyKey` (or none, so the SDK makes a new one). `mayHaveRun` is always `true`.
 */
export class ModelUnavailableError extends APIError {
  override name = "ModelUnavailableError";
  declare readonly code: "model_unavailable";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(withMayHaveRunNote(message), { ...init, code: "model_unavailable" }, { mayHaveRun: true });
  }
}

/** 503 service_unavailable: the API is temporarily unavailable. */
export class ServiceUnavailableError extends APIError {
  override name = "ServiceUnavailableError";
  declare readonly code: "service_unavailable";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "service_unavailable" });
  }
}

/** 503 access_check_unavailable: the API could not check the key or account right now. */
export class AccessCheckUnavailableError extends APIError {
  override name = "AccessCheckUnavailableError";
  declare readonly code: "access_check_unavailable";
  constructor(message: string, init: Omit<APIErrorInit, "code">) {
    super(message, { ...init, code: "access_check_unavailable" });
  }
}

type APIErrorClass = new (message: string, init: Omit<APIErrorInit, "code">) => APIError;

/** The one list of known /v1/detect codes, code → class. Internal. */
export const API_ERROR_CLASSES: Readonly<Record<APIErrorCode, APIErrorClass>> = Object.freeze(
  Object.assign(Object.create(null) as object, {
    unauthorized: UnauthorizedError,
    key_expired: KeyExpiredError,
    not_admitted: NotAdmittedError,
    account_blocked: AccountBlockedError,
    account_not_active: AccountNotActiveError,
    forbidden: ForbiddenError,
    evaluation_cap_reached: EvaluationCapReachedError,
    invalid_request: InvalidRequestError,
    unknown_model: UnknownModelError,
    unknown_category: UnknownCategoryError,
    invalid_text: InvalidTextError,
    text_too_long: TextTooLongError,
    request_too_large: RequestTooLargeError,
    request_timeout: RequestTimeoutError,
    insufficient_credit: InsufficientCreditError,
    idempotency_key_reused: IdempotencyKeyReusedError,
    rate_limited: RateLimitedError,
    model_busy: ModelBusyError,
    model_unavailable: ModelUnavailableError,
    service_unavailable: ServiceUnavailableError,
    access_check_unavailable: AccessCheckUnavailableError,
  } satisfies Record<APIErrorCode, APIErrorClass>),
);

/** True when `code` is one of the known /v1/detect codes (an own key of `API_ERROR_CLASSES`). Internal. */
export function isKnownApiErrorCode(code: unknown): code is APIErrorCode {
  return typeof code === "string" && Object.hasOwn(API_ERROR_CLASSES, code);
}

/** Seconds from a Retry-After value in delta-seconds form; null for anything else (HTTP-date, decimals, overflow). Internal. */
export function parseRetryAfter(value: string | null): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number(trimmed);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Turns a non-2xx response into the right error (TS-23). Pure; never throws;
 * keeps neither `headers` nor `bodyText`. The class depends on the code only,
 * never on the status. Internal.
 */
export function apiErrorFromResponse(status: number, headers: Headers, bodyText: string): APIError {
  let json: unknown;
  try {
    json = JSON.parse(bodyText);
  } catch {
    json = undefined;
  }
  const body = isPlainObject(json) ? json : undefined;
  const error = body?.["error"];
  const code = isPlainObject(error) && typeof error["code"] === "string" ? error["code"] : null;
  const apiMessage = isPlainObject(error) ? nonEmptyString(error["message"]) : null;
  const requestId = nonEmptyString(body?.["request_id"]) ?? nonEmptyString(headers.get("x-request-id"));
  const retryAfter = parseRetryAfter(headers.get("retry-after"));

  if (isKnownApiErrorCode(code)) {
    const message = apiMessage ?? `The API returned HTTP ${status} (${code}).`;
    return new API_ERROR_CLASSES[code](message, { status, requestId, retryAfter });
  }
  const message = apiMessage ?? `The API returned HTTP ${status}.`;
  return new APIError(message, { status, code, requestId, retryAfter });
}

/**
 * The connection to the API failed, or the response could not be read. `cause`
 * holds the platform's original error. It has no `status` and no `code`.
 *
 * `mayHaveRun` is false only when the connection never opened (DNS failure or
 * connection refused); then the SDK retries it with the same Idempotency-Key
 * (see `maxRetries`).
 */
export class APIConnectionError extends OpamiProtectError {
  override name = "APIConnectionError";

  constructor(message: string, options: { mayHaveRun: boolean; cause?: unknown }) {
    super(message, options); // TS-6: cause is set only when "cause" in options
  }
}

/**
 * The SDK's own per-attempt `timeout` ran out (not the API's 408, which is
 * `RequestTimeoutError`). The call may have run: `mayHaveRun` is always true.
 */
export class APITimeoutError extends APIConnectionError {
  override name = "APITimeoutError";

  constructor(message: string, options?: { cause?: unknown }) {
    super(
      message,
      options !== undefined && "cause" in options ? { mayHaveRun: true, cause: options.cause } : { mayHaveRun: true },
    );
  }
}

/** Internal (TS-40). The sentence that ends every message of a call that may have run. */
export const MAY_HAVE_RUN_NOTE = "The call may have run on the API; to retry it, use a new Idempotency-Key.";

/** Internal (TS-40). Appends `MAY_HAVE_RUN_NOTE` once (trims trailing whitespace; adds ". " if needed). */
export function withMayHaveRunNote(message: string): string {
  const m = message.trimEnd();
  if (m.endsWith(MAY_HAVE_RUN_NOTE)) return m;
  if (m === "") return MAY_HAVE_RUN_NOTE;
  return /[.!?]$/u.test(m) ? `${m} ${MAY_HAVE_RUN_NOTE}` : `${m}. ${MAY_HAVE_RUN_NOTE}`;
}

/** Internal (TS-40). The R-40 classes (APIError, APIConnectionError), when they may have run. */
export function needsMayHaveRunNote(err: OpamiProtectError): boolean {
  return err.mayHaveRun === true && (err instanceof APIError || err instanceof APIConnectionError);
}

/** Internal (TS-24). The connection never opened, so the call did not run (`mayHaveRun: false`). */
export const CONNECTION_NOT_OPENED_MESSAGE =
  "Could not connect to the Opami Protect API. The request never reached the API, so it did not run.";
/** Internal (TS-24). The fetch call failed after the connection may have opened. */
export const CONNECTION_FAILED_MESSAGE =
  `The connection to the Opami Protect API failed. ${MAY_HAVE_RUN_NOTE}`;
/** Internal (TS-24). The response arrived but its body could not be read. */
export const BODY_READ_FAILED_MESSAGE =
  `The connection to the Opami Protect API failed while the response was being read. ${MAY_HAVE_RUN_NOTE}`;
/** Internal (TS-24). The SDK's per-attempt timeout ran out. */
export const TIMEOUT_MESSAGE =
  `The request to the Opami Protect API timed out. ${MAY_HAVE_RUN_NOTE}`;

// ---------------------------------------------------------------------------
// TS-7 Point 2: the leak-safe choke point. Internal: nothing below is exported
// from src/index.ts. `detect()`/`protect()` pass every error through
// `toLeakSafe` before it leaves the client.
// ---------------------------------------------------------------------------

/** Internal (TS-7). The message of the error that replaces one whose details held the API key. */
export const UNEXPECTED_ERROR_MESSAGE =
  "The request failed with an unexpected error. Its details were removed because they contained the API key.";

/** `containsSecret` visits at most this many objects; reaching the cap counts as found (fail safe). */
export const CONTAINS_SECRET_MAX_OBJECTS = 10_000;

type OwnRead = { ok: true; value: unknown; d: PropertyDescriptor } | { ok: false };

/**
 * Reads own property `k` of `o` through its descriptor: `d.value` for a data property, the getter called
 * inside `try` for an accessor (`Error#stack` is an own accessor on Node 26). No getter, or a getter or
 * descriptor lookup that throws, means "no value". Never throws.
 */
function readOwn(o: object, k: PropertyKey): OwnRead {
  let d: PropertyDescriptor | undefined;
  try {
    d = Object.getOwnPropertyDescriptor(o, k);
  } catch {
    return { ok: false };
  }
  if (d === undefined) return { ok: false };
  if ("value" in d) return { ok: true, value: d.value, d };
  if (typeof d.get !== "function") return { ok: false };
  try {
    return { ok: true, value: d.get.call(o), d };
  } catch {
    return { ok: false };
  }
}

/** A normal get (own or inherited) inside `try`; `undefined` when it throws. */
function safeGet(o: object, k: PropertyKey): unknown {
  try {
    return (o as Record<PropertyKey, unknown>)[k];
  } catch {
    return undefined;
  }
}

function isObjectLike(v: unknown): v is object {
  return v !== null && (typeof v === "object" || typeof v === "function");
}

/** `value instanceof C` for a global class `name`, where that global exists. A throw counts as false. */
function isInstanceOfGlobal(value: object, name: string): boolean {
  try {
    const C = (globalThis as Record<string, unknown>)[name];
    return typeof C === "function" && value instanceof (C as new (...a: never[]) => unknown);
  } catch {
    return false;
  }
}

const PLAIN_TO_STRINGS: ReadonlySet<unknown> = new Set<unknown>([
  // eslint-disable-next-line @typescript-eslint/unbound-method -- compared by identity, never called
  Object.prototype.toString,
  // eslint-disable-next-line @typescript-eslint/unbound-method -- compared by identity, never called
  Error.prototype.toString,
  Array.prototype.toString,
]);

/** True when `String(o)` could show something the walk does not see: a custom `toString` or `Symbol.toPrimitive`. */
function hasCustomStringForm(o: object): boolean {
  const toPrimitive = safeGet(o, Symbol.toPrimitive);
  if (toPrimitive !== undefined && toPrimitive !== null) return true;
  const toString = safeGet(o, "toString");
  return !PLAIN_TO_STRINGS.has(toString);
}

/** The entries of a `Map`, `Set`, `Headers`, `URLSearchParams` or `FormData` (their own keys are empty). */
function collectionEntries(o: object): unknown[] | undefined {
  const out: unknown[] = [];
  try {
    if (o instanceof Map) {
      for (const [k, v] of o) out.push(k, v);
      return out;
    }
    if (o instanceof Set) {
      for (const v of o) out.push(v);
      return out;
    }
  } catch {
    return out;
  }
  for (const name of ["Headers", "URLSearchParams", "FormData"]) {
    if (!isInstanceOfGlobal(o, name)) continue;
    try {
      const it = (o as { entries(): Iterable<[unknown, unknown]> }).entries();
      for (const [k, v] of it) out.push(k, v);
    } catch {
      // nothing more readable
    }
    return out;
  }
  return undefined;
}

/**
 * True when `secret` appears anywhere in `value`: a string; an object's `message`, `stack` and `name`; every
 * own property (string and symbol keys, enumerable or not, accessors through their getter) and the key names
 * themselves; `Map`/`Set`/`Headers`/`URLSearchParams`/`FormData` entries; and `String(value)` for an object
 * with a custom string form. Any `Request` or `Response` counts as found. Iterative, with a cycle guard and a
 * cap of 10 000 objects; reaching the cap counts as found. Never throws (a throw counts as found).
 */
export function containsSecret(value: unknown, secret: string): boolean {
  try {
    const seen = new WeakSet<object>();
    const stack: unknown[] = [value];
    let visited = 0;
    while (stack.length > 0) {
      const v = stack.pop();
      if (typeof v === "string") {
        if (v.includes(secret)) return true;
        continue;
      }
      if (!isObjectLike(v)) continue;
      if (seen.has(v)) continue;
      seen.add(v);
      if (++visited > CONTAINS_SECRET_MAX_OBJECTS) return true;

      if (isInstanceOfGlobal(v, "Request") || isInstanceOfGlobal(v, "Response")) return true;

      for (const k of ["message", "stack", "name"]) {
        const s = safeGet(v, k);
        if (typeof s === "string" && s.includes(secret)) return true;
      }

      const entries = collectionEntries(v);
      if (entries !== undefined) stack.push(...entries);

      let keys: PropertyKey[];
      try {
        keys = Reflect.ownKeys(v);
      } catch {
        return true; // an object whose keys cannot be listed cannot be shown safe
      }
      for (const k of keys) {
        if (typeof k === "string" ? k.includes(secret) : typeof k === "symbol" && (k.description ?? "").includes(secret)) return true;
        const r = readOwn(v, k);
        if (r.ok) stack.push(r.value);
      }

      if (hasCustomStringForm(v)) {
        let s: string | undefined;
        try {
          // eslint-disable-next-line @typescript-eslint/no-base-to-string -- only reached for values with a custom string form
          s = String(v);
        } catch {
          s = undefined;
        }
        if (s !== undefined && s.includes(secret)) return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

/** Replaces every occurrence of `secret` in `s` with `[redacted]`. */
export function redact(s: string, secret: string): string {
  return s.split(secret).join("[redacted]");
}

function safeString(value: unknown): string {
  try {
    return String(value);
  } catch {
    return "[unprintable value]";
  }
}

/**
 * `value` itself (same reference) when it does not contain `secret`. Otherwise an Error-like value (an
 * `Error`, or an object with a string `message`) becomes `new Error(redacted message)` with the redacted
 * `name`, keeping no stack, properties or cause; anything else becomes the redacted `String(value)`.
 */
export function scrubValue(value: unknown, secret: string): unknown {
  if (!containsSecret(value, secret)) return value;
  if (isObjectLike(value)) {
    const message = safeGet(value, "message");
    let isError: boolean;
    try {
      isError = value instanceof Error;
    } catch {
      isError = false;
    }
    if (isError || typeof message === "string") {
      const e = new Error(redact(typeof message === "string" ? message : "", secret));
      const name = safeGet(value, "name");
      if (typeof name === "string") e.name = redact(name, secret);
      return e;
    }
  }
  return redact(safeString(value), secret);
}

/** Writes `value` to own key `k` of `err` as described by TS-7. Never throws. */
function writeOwn(err: object, k: PropertyKey, d: PropertyDescriptor, value: unknown): void {
  try {
    if (d.configurable === true) {
      // Never `{ ...d, value }`: for an accessor such as `stack` that throws a TypeError.
      Object.defineProperty(err, k, { value, writable: true, enumerable: d.enumerable === true, configurable: true });
    } else if ("value" in d && d.writable === true) {
      (err as Record<PropertyKey, unknown>)[k] = value;
    } else if (typeof d.set === "function") {
      d.set.call(err, value);
    }
    // else: non-configurable and not writable; toLeakSafe's final check handles it
  } catch {
    // left as it is; toLeakSafe's final check handles it
  }
}

/**
 * Removes `secret` from `err` in place and returns it: every own string property (`message`, the `stack`
 * accessor, `name`, `code`, `requestId`, …) is redacted, and every own object property (`cause`, `errors`, …)
 * is replaced with its scrubbed value (an array becomes a new array of scrubbed entries). Other primitives are
 * never touched. Nothing is written when the value would not change, so a second run writes nothing.
 * Never throws.
 */
export function sanitizeError<E extends OpamiProtectError>(err: E, secret: string): E {
  let keys: PropertyKey[];
  try {
    keys = Reflect.ownKeys(err);
  } catch {
    return err;
  }
  for (const k of keys) {
    try {
      const r = readOwn(err, k);
      if (!r.ok) continue;
      const old = r.value;
      let next: unknown;
      if (typeof old === "string") {
        next = redact(old, secret);
      } else if (isObjectLike(old)) {
        if (Array.isArray(old)) {
          next = containsSecret(old, secret) ? Array.from(old as unknown[], (e) => scrubValue(e, secret)) : old;
        } else {
          next = scrubValue(old, secret);
        }
      } else {
        continue; // other primitives (mayHaveRun, status, retryAfter) are never touched
      }
      if (next === old) continue;
      writeOwn(err, k, r.d, next);
    } catch {
      // next key
    }
  }
  return err;
}

/**
 * True when `err` is the caller's own abort reason: `signal` has aborted and `err === signal.reason`.
 * `aborted` and `reason` are read inside one `try`; a throw means false. Never throws.
 */
export function isCallerAbort(err: unknown, signal: AbortSignal | null | undefined): boolean {
  if (signal === undefined || signal === null) return false;
  let aborted: unknown;
  let reason: unknown;
  try {
    aborted = signal.aborted;
    reason = signal.reason;
  } catch {
    return false;
  }
  return aborted === true && err === reason;
}

// ---------------------------------------------------------------------------
// TS-25 Rule 2: the request text and seed that were sent are removed at the same
// exit point. Internal: nothing below is exported from src/index.ts.
// ---------------------------------------------------------------------------

/** Internal (TS-25). The message of the error that replaces one whose details held the request text or seed. */
export const UNEXPECTED_CUSTOMER_TEXT_MESSAGE =
  "The request failed with an unexpected error. Its details were removed because they contained the request text or seed.";

/** Internal (TS-25). Replaces an identifier-like string property (`code`, `requestId`, others) that held a customer secret. */
export const CUSTOMER_TEXT_REMOVED = "[removed: contained the request text or seed]";

/** Internal (TS-25). Replaces the message of an error that is not an `APIError` with a numeric `status`. */
export const MESSAGE_REMOVED =
  "The request failed. Its message was removed because it contained the request text or seed.";

/** Internal (TS-25). The last line of a `stack` whose frames still held a customer secret. */
export const STACK_FRAMES_REMOVED = "    (stack frames removed because they contained the request text or seed)";

/** Internal (TS-25). The message of the `Error` that `scrubCustomerValue` puts in place of an error-like value. */
export const ORIGINAL_ERROR_REMOVED_MESSAGE =
  "The original error was removed because it contained the request text or seed.";

/** Internal (TS-25). The message of an `APIError` whose own message held a customer secret. `code` only when known. */
export function apiMessageRemoved(status: number, code: string | null): string {
  return `The API returned HTTP ${status}${code ? ` (${code})` : ""}. Its message was removed because it contained the request text or seed.`;
}

/** The API's request id format (UUID); such a `requestId` is kept even when a customer secret matches by chance. */
const CANONICAL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The customer secrets of one call (TS-25): `text`, `seed` and the entry texts of `labels` of the per-call
 * holder, each read once inside `try`. Strings that are not whitespace-only are kept, each raw and, when different, in the JSON-escaped form
 * it has inside the request body. Order: text, text escaped, seed, seed escaped; no duplicates. `null`, a
 * non-object or a throwing getter gives `[]`. Never throws.
 */
export function customerSecrets(sent: unknown): string[] {
  if (sent === null || typeof sent !== "object") return [];
  let text: unknown;
  let seed: unknown;
  let labels: unknown;
  try {
    text = (sent as { text?: unknown }).text;
    seed = (sent as { seed?: unknown }).seed;
    labels = (sent as { labels?: unknown }).labels;
  } catch {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (s: string) => {
    if (seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };
  const values: unknown[] = [text, seed];
  try {
    const entries: unknown = (labels as { entries?: unknown } | null | undefined)?.entries;
    if (Array.isArray(entries)) {
      for (const e of entries as unknown[]) values.push((e as { text?: unknown } | null | undefined)?.text);
    }
  } catch {
    // a table that cannot be read adds no secrets
  }
  for (const v of values) {
    if (typeof v !== "string" || /^\s*$/u.test(v)) continue;
    add(v);
    const escaped = JSON.stringify(v).slice(1, -1); // the form `v` has inside the request body
    if (escaped !== v) add(escaped);
  }
  return out;
}

function hasCustomerSecret(value: unknown, customer: readonly string[]): boolean {
  return customer.some((s) => containsSecret(value, s));
}

/** The replacement `Error`s `scrubCustomerValue` made itself (fixed messages only); returned unchanged on a second run. */
const CUSTOMER_REPLACEMENTS = new WeakSet<object>();

/**
 * `value` itself (same reference) when it holds no customer secret, when `customer` is empty, when it is a
 * replacement this function made, or when it is the string `CUSTOMER_TEXT_REMOVED`. Otherwise an Error-like
 * value (an `Error`, or an object with a string `message`) becomes a new `Error` with a fixed message (its
 * `name` copied only when clean; no stack, properties or cause kept), and anything else becomes
 * `CUSTOMER_TEXT_REMOVED`. Never throws.
 */
export function scrubCustomerValue(value: unknown, customer: readonly string[]): unknown {
  try {
    if (customer.length === 0) return value;
    if (value === CUSTOMER_TEXT_REMOVED) return value;
    if (isObjectLike(value) && CUSTOMER_REPLACEMENTS.has(value)) return value;
    if (!hasCustomerSecret(value, customer)) return value;
    if (isObjectLike(value)) {
      let isError = false;
      try {
        isError = value instanceof Error;
      } catch {
        isError = false;
      }
      if (isError || typeof safeGet(value, "message") === "string") {
        const e = new Error(ORIGINAL_ERROR_REMOVED_MESSAGE);
        const name = safeGet(value, "name");
        if (typeof name === "string" && !customer.some((s) => name.includes(s))) e.name = name;
        CUSTOMER_REPLACEMENTS.add(e);
        return e;
      }
    }
    return CUSTOMER_TEXT_REMOVED;
  } catch {
    return CUSTOMER_TEXT_REMOVED;
  }
}

/**
 * Writes `value` to own key `k` of `err` (TS-7's write order) and reports whether it went through: re-reading
 * the property must give `===` the new value. Never throws.
 */
function writeOwnChecked(err: object, k: PropertyKey, d: PropertyDescriptor, value: unknown): boolean {
  writeOwn(err, k, d, value);
  const r = readOwn(err, k);
  return r.ok && r.value === value;
}

/** The new `message` for an error whose message held a customer secret (TS-25 step 1). */
function customerMessageReplacement(err: OpamiProtectError): string {
  if (err instanceof APIError) {
    const status = safeGet(err, "status");
    if (typeof status === "number") {
      const code = safeGet(err, "code");
      return apiMessageRemoved(status, isKnownApiErrorCode(code) ? code : null);
    }
  }
  return MESSAGE_REMOVED;
}

/**
 * Removes the customer secrets from `err` in place (TS-25): free-text strings are replaced whole by fixed SDK
 * strings; `name`, a known `code` and a UUID `requestId` are kept; objects go through `scrubCustomerValue`;
 * numbers and booleans are never touched. Nothing is written when the new value is `===` the current one, so a
 * second run writes nothing. Returns `false` when a write it needed did not go through, else `true` (at once
 * for an empty list). Never throws.
 */
export function sanitizeCustomerText(err: OpamiProtectError, customer: readonly string[]): boolean {
  if (customer.length === 0) return true;
  try {
    const has = (v: unknown) => hasCustomerSecret(v, customer);
    let ok = true;
    /** Writes `next` unless it is `===` the current value (a skipped write cannot fail). */
    const set = (k: PropertyKey, d: PropertyDescriptor, old: unknown, next: unknown) => {
      if (next === old) return;
      if (!writeOwnChecked(err, k, d, next)) ok = false;
    };

    // 1. message
    let oldMessage: string | undefined;
    let newMessage: string | undefined;
    const m = readOwn(err, "message");
    if (m.ok && typeof m.value === "string") {
      oldMessage = m.value;
      newMessage = m.value;
      if (has(m.value)) {
        const base = customerMessageReplacement(err);
        const replacement = needsMayHaveRunNote(err) ? withMayHaveRunNote(base) : base;
        set("message", m.d, m.value, replacement);
        newMessage = replacement;
      }
    }

    // 2. stack: the old message swapped for the new one, then only the header if a secret is still there
    const st = readOwn(err, "stack");
    if (st.ok && typeof st.value === "string" && has(st.value)) {
      let next = st.value;
      if (oldMessage !== undefined && oldMessage !== "" && newMessage !== undefined && oldMessage !== newMessage) {
        next = next.split(oldMessage).join(newMessage);
      }
      if (has(next)) {
        const name = safeGet(err, "name");
        const message = safeGet(err, "message");
        next = `${typeof name === "string" ? name : "Error"}: ${typeof message === "string" ? message : ""}\n${STACK_FRAMES_REMOVED}`;
      }
      set("stack", st.d, st.value, next);
    }

    // 3–8. every other own property
    let keys: PropertyKey[];
    try {
      keys = Reflect.ownKeys(err);
    } catch {
      return false;
    }
    for (const k of keys) {
      if (k === "message" || k === "stack" || k === "name") continue; // steps 1 and 2; `name` is never changed
      const r = readOwn(err, k);
      if (!r.ok) continue; // a getter that throws gives no value
      const old = r.value;
      if (typeof old === "string") {
        if (k === "code" && isKnownApiErrorCode(old)) continue;
        if (k === "requestId" && CANONICAL_UUID_RE.test(old)) continue;
        if (has(old)) set(k, r.d, old, CUSTOMER_TEXT_REMOVED);
      } else if (isObjectLike(old)) {
        let next: unknown = old;
        if (Array.isArray(old)) {
          if (has(old)) {
            const entries = Array.from(old as unknown[], (e) => scrubCustomerValue(e, customer));
            if (entries.some((e, i) => e !== (old as unknown[])[i])) next = entries;
          }
        } else {
          next = scrubCustomerValue(old, customer);
        }
        set(k, r.d, old, next);
      }
      // numbers, booleans and other primitives (mayHaveRun, status, retryAfter) are never touched
    }
    return ok;
  } catch {
    return false;
  }
}

/**
 * The replacement for an error that cannot be made leak-safe in place (TS-7, TS-25): a new `OpamiProtectError`
 * whose cause is `e` scrubbed of the key and of the customer secrets.
 */
export function unexpected(
  e: unknown,
  mayHaveRun: boolean,
  key: string,
  customer: readonly string[] = [],
  message: string = UNEXPECTED_ERROR_MESSAGE,
): OpamiProtectError {
  return new OpamiProtectError(message, { cause: scrubCustomerValue(scrubValue(e, key), customer), mayHaveRun });
}

/**
 * The choke point (TS-7, TS-25): what `detect()`/`protect()` throw instead of `err`.
 * - The caller's abort reason comes back unchanged (R-13), never sanitised.
 * - An `OpamiProtectError` is sanitised in place for the key; if the key is still in it (a property that could
 *   not be rewritten), it is replaced with `OpamiProtectError(UNEXPECTED_ERROR_MESSAGE)`, keeping `mayHaveRun`.
 *   Then the customer secrets are removed; if a needed write failed, it is replaced with
 *   `OpamiProtectError(UNEXPECTED_CUSTOMER_TEXT_MESSAGE)`, keeping `mayHaveRun`.
 * - Any other value comes back unchanged when it holds neither the key nor a customer secret; otherwise it is
 *   replaced with `OpamiProtectError(UNEXPECTED_ERROR_MESSAGE or UNEXPECTED_CUSTOMER_TEXT_MESSAGE, { mayHaveRun: true })`.
 * With `customer` empty (the default) it behaves exactly as TS-7's version. Never throws.
 */
export function toLeakSafe(
  err: unknown,
  signal: AbortSignal | null | undefined,
  secret: string,
  customer: readonly string[] = [],
): unknown {
  if (isCallerAbort(err, signal)) return err;
  try {
    if (err instanceof OpamiProtectError) {
      sanitizeError(err, secret);
      if (containsSecret(err, secret)) return unexpected(err, err.mayHaveRun, secret, customer);
      if (!sanitizeCustomerText(err, customer)) {
        return unexpected(err, err.mayHaveRun, secret, customer, UNEXPECTED_CUSTOMER_TEXT_MESSAGE);
      }
      return err;
    }
    if (containsSecret(err, secret)) return unexpected(err, true, secret, customer);
    if (hasCustomerSecret(err, customer)) return unexpected(err, true, secret, customer, UNEXPECTED_CUSTOMER_TEXT_MESSAGE);
    return err;
  } catch {
    // Unreachable in practice (every step above is guarded); fail safe without the original value.
    return new OpamiProtectError(UNEXPECTED_ERROR_MESSAGE, { mayHaveRun: true });
  }
}
