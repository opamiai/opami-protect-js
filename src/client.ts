import { resolveCallSignal, throwIfAborted } from "./abort.js";
import { resolveApiKey } from "./api-key.js";
import { readEnv } from "./env.js";
import { resolveBaseUrl } from "./base-url.js";
import { assertLabelsUsable, assertTextIsString, buildDetectBody, DETECT_PATH } from "./detect-request.js";
import { assertOutputFields, handleDetectResponse, type MappedDetectResponse } from "./detect-response.js";
import { toUtf16Offsets } from "./offsets.js";
import type {
  DetectOutput,
  DetectParams,
  DetectResult,
  DetectResultBase,
  LabelTable,
  PlaceholdersDetectResult,
  ReplaceDetectResult,
} from "./detect-types.js";
import { APIConnectionError, CONNECTION_FAILED_MESSAGE, customerSecrets, OpamiProtectError, toLeakSafe } from "./errors.js";
import { toProtectDetectParams, toProtectResult } from "./protect.js";
import type { ProtectOptions, ProtectResult } from "./protect.js";
import { createConversation, type Conversation, type ConversationOptions } from "./conversation.js";
import { createSession, type Session, type SessionOptions } from "./session.js";
import { buildRequestHeaders, resolveDefaultHeaders, type DefaultHeaders } from "./request-headers.js";
import { resolveMaxRetries, withRetries } from "./retry.js";
import { resolveCallTimeout, resolveTimeoutOption, startAttemptTimer } from "./timeout.js";
import { callFetch, type AttemptSignals } from "./transport.js";
import { isBrowserLike } from "./runtime.js";
import { VERSION } from "./version.js";

/** A `fetch`-compatible function: called with the URL string and a `RequestInit`. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** Opami Protect API key. Defaults to the OPAMI_API_KEY environment variable. */
  apiKey?: string;
  /**
   * Base URL of the API. For staging and tests only: unsupported, and may change without notice.
   * Leave it unset in production.
   */
  baseUrl?: string;
  /**
   * A `fetch` implementation used for every request instead of the global `fetch`, for tests, proxies or
   * unusual runtimes. It is called as a plain function with the URL string and a `RequestInit` (method,
   * headers, body and an abort signal), and must honour `init.signal`.
   */
  fetch?: FetchLike;
  /**
   * How long one attempt may take, in milliseconds, from sending the request to reading the whole response.
   * When it runs out, the attempt is aborted and `APITimeoutError` is thrown; it is not retried, because the
   * call may have run. Default 65 000. Waits between retries do not count. `detect({ timeout })` overrides it
   * for one call.
   */
  timeout?: number;
  /**
   * Extra headers sent with every request. They cannot replace the SDK's own `Authorization`,
   * `Content-Type`, `Idempotency-Key` and `X-Opami-Client` headers.
   */
  defaultHeaders?: Readonly<Record<string, string>>;
  /**
   * Allow the client to be created in a browser (where `window` and `document` exist).
   * Off by default: code that runs in a browser exposes your API key to anyone who opens the page.
   * Only set this if you understand that risk, for example in an internal tool.
   */
  dangerouslyAllowBrowser?: boolean;
  /**
   * How many times a call is retried after an error the API returned before accepting the request
   * (429 rate_limited or model_busy, 503 service_unavailable or access_check_unavailable, 408 request_timeout)
   * or after a connection that failed before it opened. Default 2, so 3 attempts in all. 0 turns retries off.
   * Every retry sends the same Idempotency-Key. The SDK waits as long as Retry-After says, up to 60 s;
   * a longer Retry-After is not waited for, and the error is thrown at once with `retryAfter` set.
   * Without Retry-After it waits about 0.5 s, 1 s, 2 s and so on (with jitter), never more than 8 s.
   */
  maxRetries?: number;
}

export const FETCH_OPTION_MESSAGE =
  "The fetch option must be a function. Pass a fetch-compatible function, or leave the option out to use the global fetch.";

/** `undefined`/`null` → no custom fetch; a function is kept as it is; anything else throws. */
function resolveFetchOption(value: unknown): FetchLike | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "function") throw new OpamiProtectError(FETCH_OPTION_MESSAGE);
  return value as FetchLike;
}

const OPTIONS_NOT_OBJECT_MESSAGE =
  "The OpamiProtect options must be an object, for example new OpamiProtect({ apiKey }). To use the OPAMI_API_KEY environment variable, call new OpamiProtect() with no argument.";

/** Internal: the message of the error thrown when the client is created in a browser (TS-9). */
export const BROWSER_ERROR_MESSAGE =
  "OpamiProtect cannot run in a browser: your Opami Protect API key must stay on the server, and code running in a browser exposes it to anyone who opens the page. Create the client in server code instead (a Node service, a serverless or edge function, or a route handler or server action). If you understand the risk, for example in an internal tool, pass dangerouslyAllowBrowser: true.";

/**
 * The values one call has resolved, carried out of `#detect` to the call's exit point (TS-25's holder, TS-13
 * section 5). Created per call in `detect()`/`protect()`; never stored on `this` or on an error. `text` and
 * `seed` are the values that went into the request body (TS-25), filled by `#detect` before `fetch`.
 */
type SentValues = { signal?: AbortSignal; text?: unknown; seed?: unknown; labels?: unknown };

/**
 * The Opami Protect client. The API key is held only in a native private
 * field. The client has no own public properties; every piece of config is a
 * private `#` field, and the options object is never stored (TS-7).
 */
export class OpamiProtect {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: FetchLike | undefined;
  readonly #timeout: number;
  readonly #defaultHeaders: DefaultHeaders;
  readonly #maxRetries: number;

  constructor(options: ClientOptions | null = {}) {
    if (options != null && typeof options !== "object") {
      throw new OpamiProtectError(OPTIONS_NOT_OBJECT_MESSAGE);
    }
    if (options?.dangerouslyAllowBrowser !== true && isBrowserLike()) {
      throw new OpamiProtectError(BROWSER_ERROR_MESSAGE, { mayHaveRun: false });
    }
    this.#apiKey = resolveApiKey(options?.apiKey, () => readEnv("OPAMI_API_KEY"));
    this.#baseUrl = resolveBaseUrl(options?.baseUrl, () => readEnv("OPAMI_BASE_URL"));
    this.#fetch = resolveFetchOption(options?.fetch);
    this.#timeout = resolveTimeoutOption(options?.timeout);
    this.#defaultHeaders = resolveDefaultHeaders(options?.defaultHeaders);
    this.#maxRetries = resolveMaxRetries(options?.maxRetries);
  }

  /** What `JSON.stringify(client)` shows: no key, no headers, no base URL. */
  toJSON(): { client: "opami-protect-js"; version: string } {
    return { client: "opami-protect-js", version: VERSION };
  }

  /** What `util.inspect(client)` and `console.log(client)` show (Node, Deno, Bun). */
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return "OpamiProtect { apiKey: [redacted] }";
  }

  /** `String(client)` is `[object OpamiProtect]`. */
  get [Symbol.toStringTag](): string {
    return "OpamiProtect";
  }

  // Used by the request code (TS-8, TS-11).
  #authHeaders(): Record<string, string> {
    return { authorization: `Bearer ${this.#apiKey}` };
  }

  /**
   * Sends one request. A custom `fetch` is called as a plain function (`this` is undefined); otherwise the
   * global `fetch` is looked up at call time and called as a method of `globalThis` (TS-8, TS-24).
   */
  #send(url: string, init: RequestInit): Promise<Response> {
    if (this.#fetch !== undefined) {
      const f = this.#fetch;
      return f(url, init);
    }
    return globalThis.fetch(url, init);
  }

  /**
   * Detects personal details in `text` (`POST /v1/detect`). The result type follows the `output` the call
   * sends: "placeholders" adds `placeholderText` and `placeholders`, "replace" adds `replacedText` and
   * `replacements`, and the default ("detections") has neither.
   */
  detect(params: DetectParams & { output: "placeholders" }): Promise<PlaceholdersDetectResult>;
  /**
   * Detects personal details in `text` (`POST /v1/detect`). The result type follows the `output` the call
   * sends: "placeholders" adds `placeholderText` and `placeholders`, "replace" adds `replacedText` and
   * `replacements`, and the default ("detections") has neither.
   *
   * With output "replace" (beta, billed at 2x), the result also has `replacedText` and `replacements`. Replace is pseudonymisation, not anonymity.
   */
  detect(params: DetectParams & { output: "replace" }): Promise<ReplaceDetectResult>;
  /**
   * Detects personal details in `text` (`POST /v1/detect`). The result type follows the `output` the call
   * sends: "placeholders" adds `placeholderText` and `placeholders`, "replace" adds `replacedText` and
   * `replacements`, and the default ("detections") has neither.
   */
  detect(params: DetectParams & { output?: "detections" | undefined }): Promise<DetectResultBase>;
  /**
   * Detects personal details in `text` (`POST /v1/detect`). The result type follows the `output` the call
   * sends: "placeholders" adds `placeholderText` and `placeholders`, "replace" adds `replacedText` and
   * `replacements`, and the default ("detections") has neither.
   */
  detect(params: DetectParams): Promise<DetectResult<DetectOutput>>;
  async detect(params: DetectParams): Promise<DetectResult<DetectOutput>> {
    const sent: SentValues = {}; // per call, local, never on `this` or on an error
    try {
      return await this.#detect(params, sent);
    } catch (err) {
      // never params.signal/params.text/params.seed: each read once, in #detect (TS-13 section 5a, TS-25)
      throw this.#leakSafe(err, sent.signal, customerSecrets(sent));
    }
  }

  /**
   * Detects personal details and replaces them with placeholders (output "placeholders").
   * The other detect options (`model`, `exclude`, `idempotencyKey`, `signal`, `timeout`) pass through.
   * With `labels` (a label table) the result has the updated table in `labels`; see `client.conversation()`.
   * The result's `restore(s)` puts the real details back using this call's placeholders.
   */
  async protect(text: string, options?: ProtectOptions): Promise<ProtectResult> {
    const sent: SentValues = {}; // per call, local, never on `this` or on an error
    try {
      return await this.#protect(text, options, sent);
    } catch (err) {
      // never options.signal or the text argument: the holder has what #detect sent (TS-13 section 5a, TS-25)
      throw this.#leakSafe(err, sent.signal, customerSecrets(sent));
    }
  }

  /**
   * Starts a client-side Session (no request, no I/O): a placeholder map held in your own process, so labels stay
   * the same across long texts (split into overlapping parts of at most `maxChars` code points, default 20,000)
   * and across many documents. Linking is by exact spelling. The map is never sent to Opami. See `Session`.
   *
   * @throws {RangeError} when `maxChars` is not an integer from 1,000 to 1,000,000.
   */
  session(options?: SessionOptions | null): Session {
    return createSession(this, options);
  }

  /**
   * Starts a conversation (no request, no I/O): a label table held in your own process, sent with each text, so
   * the same person keeps the same placeholder in every call of the conversation. Pass a table you saved from
   * `conversation.labels` to continue it. Texts longer than `maxChars` code points are split, and the table is
   * passed from part to part. Calls on one conversation run one after another. See `Conversation`.
   *
   * @throws {TypeError} when `labels` is not a label table.
   * @throws {RangeError} when `maxChars` is not an integer from 1,000 to 1,000,000.
   */
  conversation(labels?: LabelTable | null, options?: ConversationOptions | null): Conversation {
    return createConversation(this, labels, options);
  }

  /**
   * The one choke point every error passes through before it leaves a public I/O method (TS-7): the caller's
   * abort reason unchanged, SDK errors sanitised, foreign errors holding the key replaced; then the same for the
   * request text and seed that were sent (`customer`, TS-25). Any new public method that does I/O must use the
   * same `try`/`catch` wrapper and per-call holder (the method coverage test enforces it).
   */
  #leakSafe(err: unknown, signal: AbortSignal | undefined, customer: readonly string[]): unknown {
    return toLeakSafe(err, signal, this.#apiKey, customer);
  }

  async #protect(text: string, options: ProtectOptions | null | undefined, sent: SentValues): Promise<ProtectResult> {
    const result = await this.#detect(toProtectDetectParams(text, options), sent);
    return toProtectResult(result);
  }

  async #detect(params: DetectParams, sent: SentValues): Promise<MappedDetectResponse> {
    const text = params.text; // the only read of params.text in the SDK
    const seed = params.seed; // the only read of params.seed in the SDK (TS-25)
    const output = params.output; // the only read of params.output in the SDK (TS-15)
    const labels = params.labels; // the only read of params.labels in the SDK
    const givenKey = params.idempotencyKey; // the only read of params.idempotencyKey in the SDK
    assertTextIsString(text); // R-12: the only local argument check on content, on the local (TS-12)
    assertLabelsUsable(labels, output, givenKey); // labels need output "placeholders" and no key; before any request
    const body = buildDetectBody(params, text, seed, output, labels); // once per call: every attempt sends the same bytes
    sent.text = text; sent.seed = seed; sent.labels = labels; // TS-25: the values sent, for the exit point; before fetch and any await
    // R-28: once per call, before any retry. A call with a label table sends no key: the API refuses both together.
    const idempotencyKey: string | undefined = labels != null ? undefined : givenKey ?? crypto.randomUUID();
    const signal = resolveCallSignal(params.signal); // the only read of params.signal in the SDK (TS-13)
    sent.signal = signal; // for the exit point (TS-13 section 5): it never reads params.signal again
    const timeoutMs = resolveCallTimeout(params.timeout, this.#timeout); // read once, before any request
    const result = await withRetries(
      () => this.#attempt(body, idempotencyKey, signal, timeoutMs),
      this.#maxRetries,
      signal,
      idempotencyKey === undefined, // no key (a label table): a 408 or 503 is not replayed
    );
    assertOutputFields(result, output, labels != null); // TS-15: the output that was sent, never params.output again
    toUtf16Offsets(result, text);
    return result;
  }

  /** One attempt (TS-26): never reads `params`, so every attempt sends the same body, key and signal. */
  async #attempt(
    body: string,
    idempotencyKey: string | undefined,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<MappedDetectResponse> {
    // TS-13: no attempt starts once the caller has aborted (a pre-aborted signal, or an abort after the wait's
    // timer fired). Synchronous from here to send(): fetch never gets a signal that is already aborted.
    throwIfAborted(signal);
    // A new Headers per attempt: a custom fetch that changes init.headers cannot affect the next attempt.
    const headers = buildRequestHeaders(this.#defaultHeaders, idempotencyKey);
    for (const [name, value] of Object.entries(this.#authHeaders())) headers.set(name, value);
    const url = `${this.#baseUrl}${DETECT_PATH}`;
    // One attempt, under its own timer: it covers the fetch call and the body read (TS-8 Point 2).
    const timer = startAttemptTimer(timeoutMs, signal);
    const signals: AttemptSignals = { caller: signal, timeout: timer.timeout, attempt: timer.signal };
    try {
      const init: RequestInit = { method: "POST", headers, body, signal: timer.signal, redirect: "manual" };
      const response = await callFetch(() => this.#send(url, init), signals);
      // TS-45: a redirect is never followed (so the text and the key are never re-sent) and never retried.
      if ((response.status >= 300 && response.status < 400) || response.type === "opaqueredirect") {
        try {
          void response.body?.cancel().catch(() => undefined);
        } catch {
          // nothing more to release
        }
        throw new APIConnectionError(CONNECTION_FAILED_MESSAGE, { mayHaveRun: true });
      }
      return await handleDetectResponse(response, signals);
    } finally {
      timer.dispose();
    }
  }
}
