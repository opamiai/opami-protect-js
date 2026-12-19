// TS-8 Point 1: the `defaultHeaders` option and the request headers. Internal:
// not exported from src/index.ts.
import { OpamiProtectError } from "./errors.js";
import { VERSION } from "./version.js";

/** The value of the `X-Opami-Client` header sent on every request. */
export const CLIENT_HEADER_VALUE = `opami-protect-js/${VERSION}`;

/** A header name: an RFC 9110 token. */
export const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** A header value: visible ASCII, spaces and tabs (portable on every runtime). */
export const HEADER_VALUE_RE = /^[\t\x20-\x7E]*$/;

export const DEFAULT_HEADERS_TYPE_MESSAGE =
  "The defaultHeaders option must be a plain object that maps header names to string values.";
export const DEFAULT_HEADERS_NAME_MESSAGE =
  "The defaultHeaders option has an invalid header name. Names may contain only letters, digits and the characters !#$%&'*+-.^_`|~.";
export const DEFAULT_HEADERS_VALUE_MESSAGE =
  "The defaultHeaders option has an invalid header value. Values must be strings of visible ASCII characters, spaces or tabs.";

export type DefaultHeaders = ReadonlyArray<readonly [string, string]>;

const NO_HEADERS: DefaultHeaders = Object.freeze([]);

/**
 * Checks and copies the `defaultHeaders` option. `undefined`/`null` → no
 * headers. Otherwise a plain object (prototype `Object.prototype` or `null`)
 * whose own enumerable string keys are valid header names mapping to valid
 * string values. Each value is read once. Returns frozen `[lowerCaseName, value]`
 * pairs in `Object.keys` order. Messages never hold a name or value.
 */
export function resolveDefaultHeaders(value: unknown): DefaultHeaders {
  if (value === undefined || value === null) return NO_HEADERS;
  if (typeof value !== "object") throw new OpamiProtectError(DEFAULT_HEADERS_TYPE_MESSAGE);
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new OpamiProtectError(DEFAULT_HEADERS_TYPE_MESSAGE);
  const out: Array<readonly [string, string]> = [];
  for (const name of Object.keys(value)) {
    if (!HEADER_NAME_RE.test(name)) throw new OpamiProtectError(DEFAULT_HEADERS_NAME_MESSAGE);
    const v: unknown = (value as Record<string, unknown>)[name]; // the only read of this entry
    if (typeof v !== "string" || !HEADER_VALUE_RE.test(v)) throw new OpamiProtectError(DEFAULT_HEADERS_VALUE_MESSAGE);
    out.push(Object.freeze([name.toLowerCase(), v] as const));
  }
  return Object.freeze(out);
}

/**
 * A new `Headers` for one request, in TS-8's order: each default, then
 * `x-opami-client`, `content-type` and `idempotency-key`, each with `set`, so
 * the SDK's headers win. The client sets `authorization` after this; this
 * helper never receives the key or the client.
 */
export function buildRequestHeaders(defaults: DefaultHeaders, idempotencyKey: string | undefined): Headers {
  const headers = new Headers();
  for (const [name, value] of defaults) headers.set(name, value);
  headers.set("x-opami-client", CLIENT_HEADER_VALUE);
  headers.set("content-type", "application/json");
  // No key for a call with a label table: the API refuses `labels` together with an Idempotency-Key header.
  if (idempotencyKey === undefined) headers.delete("idempotency-key");
  else headers.set("idempotency-key", idempotencyKey);
  return headers;
}
