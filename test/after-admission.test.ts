// TS-40 Point 2 (T-46): R-40's failures after admission cause exactly one request through client.detect(),
// under fake timers with the default maxRetries (2). T-32's three-step check proves it for each row.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APIConnectionError,
  APIError,
  APITimeoutError,
  ModelUnavailableError,
  OpamiProtectError,
  type DetectParams,
} from "../src/index.js";
import {
  API_ERROR_CLASSES,
  BODY_READ_FAILED_MESSAGE,
  CONNECTION_FAILED_MESSAGE,
  MAY_HAVE_RUN_NOTE,
  TIMEOUT_MESSAGE,
  apiMessageRemoved,
} from "../src/errors.js";
import { DEFAULT_TIMEOUT_MS } from "../src/timeout.js";
import { TEST_API_KEY, expectSdkError } from "./helpers/leak-scan.js";
import { apiError, clientWith, connectionFailure, createMockApi, sequence, success, type Responder } from "./helpers/mock-api.js";

// T-18 (secretParams, CUSTOMER_TEXT, CUSTOMER_SEED in leak-scan.ts) has not landed: local copies, same values as the other tests.
const CUSTOMER_TEXT = "SECRET-TEXT";
const CUSTOMER_SEED = "SECRET-SEED";
const IDEM = "idem-R40-7f3a9c";
function secretParams(extra: Partial<DetectParams> = {}): DetectParams {
  return { text: CUSTOMER_TEXT, seed: CUSTOMER_SEED, idempotencyKey: IDEM, ...extra };
}
const SECRETS = [IDEM, CUSTOMER_TEXT, CUSTOMER_SEED, TEST_API_KEY];

const API_MESSAGE = "The model could not process this request. Nothing was charged. Retry shortly.";

/** T-32's list of codes answered after admission (copied: it is not exported from no-retry.test.ts). */
const AFTER_ADMISSION: readonly string[] = ["model_unavailable"];
const CODES_WITH_ROWS: readonly string[] = ["model_unavailable"];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Api = ReturnType<typeof createMockApi>;

function client(api: Api, options: { timeout?: number } = {}) {
  return clientWith(api, { apiKey: TEST_API_KEY, ...options });
}

/** Runs one detect() under T-32's three-step check; `timeout` is the expected settle delay after the request. */
async function run(
  api: Api,
  cls: new (...a: any[]) => unknown,
  opts: { params?: DetectParams; timeout?: number; callTimeout?: number; secrets?: string[]; clientTimeout?: number } = {},
) {
  const params = opts.params ?? secretParams();
  const c = client(api, opts.clientTimeout === undefined ? {} : { timeout: opts.clientTimeout });
  let settledAt = -1;
  const p = expectSdkError(
    c
      .detect(opts.callTimeout === undefined ? params : { ...params, timeout: opts.callTimeout })
      .finally(() => {
        settledAt = Date.now();
      }),
    cls,
    opts.secrets ?? SECRETS,
  );
  await vi.runAllTimersAsync();
  const err = (await p) as OpamiProtectError;
  expect(api.requests).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(settledAt).toBe(api.requests[0]!.at + (opts.timeout ?? 0));
  expect(err.constructor).toBe(cls);
  expect(err).toBeInstanceOf(OpamiProtectError);
  expect(err.mayHaveRun).toBe(true);
  expect(err.message.endsWith(MAY_HAVE_RUN_NOTE)).toBe(true);
  return err;
}

describe("model_unavailable (503) is not retried (R-40)", () => {
  it("the API's real message and request_id", async () => {
    const api = createMockApi(sequence(apiError(503, "model_unavailable", { message: API_MESSAGE, requestId: "req_mu" }), success()));
    const err = (await run(api, ModelUnavailableError)) as ModelUnavailableError;
    expect(err.status).toBe(503);
    expect(err.requestId).toBe("req_mu");
    expect(err.retryAfter).toBeNull();
    expect(err.message).toBe(`${API_MESSAGE} ${MAY_HAVE_RUN_NOTE}`);
  });

  it("the same with Retry-After: 1", async () => {
    const api = createMockApi(
      sequence(apiError(503, "model_unavailable", { message: API_MESSAGE, requestId: "req_mu", retryAfter: 1 }), success()),
    );
    const err = (await run(api, ModelUnavailableError)) as ModelUnavailableError;
    expect(err.status).toBe(503);
    expect(err.requestId).toBe("req_mu");
    expect(err.retryAfter).toBe(1);
    expect(err.message).toBe(`${API_MESSAGE} ${MAY_HAVE_RUN_NOTE}`);
  });

  it("no message → the fallback plus the note", async () => {
    const api = createMockApi(
      sequence(
        () =>
          new Response(JSON.stringify({ error: { code: "model_unavailable" }, request_id: "req_mu" }), {
            status: 503,
            headers: { "content-type": "application/json" },
          }),
        success(),
      ),
    );
    const err = (await run(api, ModelUnavailableError)) as ModelUnavailableError;
    expect(err.status).toBe(503);
    expect(err.requestId).toBe("req_mu");
    expect(err.message).toBe(`The API returned HTTP 503 (model_unavailable). ${MAY_HAVE_RUN_NOTE}`);
  });

  it("without idempotencyKey: the generated key is not in the error", async () => {
    const api = createMockApi(sequence(apiError(503, "model_unavailable", { message: API_MESSAGE }), success()));
    const params = secretParams();
    delete params.idempotencyKey;
    const c = client(api);
    const p = c.detect(params).catch((e: unknown) => e); // leak-scan: captured, scanned by expectSdkError below
    await vi.runAllTimersAsync();
    const raw = await p;
    const key = api.requests[0]!.headers.get("idempotency-key")!;
    expect(key).toBeTruthy();
    const err = await expectSdkError(Promise.reject(raw), ModelUnavailableError, [key, CUSTOMER_TEXT, CUSTOMER_SEED, TEST_API_KEY]); // leak-scan: re-checks a captured error
    expect(api.requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(err.mayHaveRun).toBe(true);
    expect(err.message).toBe(`${API_MESSAGE} ${MAY_HAVE_RUN_NOTE}`);
  });

  it("echo: the message holds the request text → removed, note kept", async () => {
    const api = createMockApi(sequence(apiError(503, "model_unavailable", { message: `failed for ${CUSTOMER_TEXT}` }), success()));
    const err = await run(api, ModelUnavailableError);
    expect(err.message).toBe(`${apiMessageRemoved(503, "model_unavailable")} ${MAY_HAVE_RUN_NOTE}`);
  });

  it("echo: the message holds the API key → redacted, note kept", async () => {
    const api = createMockApi(sequence(apiError(503, "model_unavailable", { message: `bad key ${TEST_API_KEY}` }), success()));
    const err = await run(api, ModelUnavailableError);
    expect(err.message).not.toContain(TEST_API_KEY);
    expect(err.message.endsWith(MAY_HAVE_RUN_NOTE)).toBe(true);
  });
});

function withCause(code?: string) {
  const raw = Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("x"), code === undefined ? {} : { code }),
  });
  return raw;
}
const failWith =
  (raw: unknown): Responder =>
  () => {
    throw raw;
  };

describe("fetch rejections that may have connected are not retried (R-40)", () => {
  const rawNoCause = new TypeError("fetch failed");
  const rawCodeOnly = Object.assign(new TypeError("fetch failed"), { code: "ECONNREFUSED" });
  const rows: Array<[string, () => { responder: Responder; raw?: unknown }]> = [
    ["connectionFailure(ECONNRESET)", () => ({ responder: connectionFailure("ECONNRESET") })],
    ["connectionFailure() (no code)", () => ({ responder: connectionFailure() })],
    ["no cause at all", () => ({ responder: failWith(rawNoCause), raw: rawNoCause })],
    ["a cause with no code", () => { const raw = withCause(); return { responder: failWith(raw), raw }; }],
    ["raw.code ECONNREFUSED with no cause", () => ({ responder: failWith(rawCodeOnly), raw: rawCodeOnly })],
    ...["ETIMEDOUT", "EPIPE", "ECONNABORTED", "UND_ERR_SOCKET"].map(
      (code): [string, () => { responder: Responder; raw?: unknown }] => [
        `cause.code ${code}`,
        () => { const raw = withCause(code); return { responder: failWith(raw), raw }; },
      ],
    ),
  ];

  it.each(rows)("%s", async (_name, make) => {
    const { responder, raw } = make();
    let thrown: unknown;
    const wrapped: Responder = (r) => {
      try {
        return responder(r);
      } catch (e) { // leak-scan: rethrown unchanged, scanned by expectSdkError in run()
        thrown = e;
        throw e;
      }
    };
    const api = createMockApi(sequence(wrapped, success()));
    const err = (await run(api, APIConnectionError)) as APIConnectionError;
    expect(err.message).toBe(CONNECTION_FAILED_MESSAGE);
    expect(err).not.toBeInstanceOf(APIError);
    expect(err.cause).toBe(raw ?? thrown);
  });

  it("without idempotencyKey: the generated key is not in the error", async () => {
    const api = createMockApi(sequence(connectionFailure("ECONNRESET"), success()));
    const params = secretParams();
    delete params.idempotencyKey;
    const p = client(api).detect(params).catch((e: unknown) => e); // leak-scan: captured, scanned by expectSdkError below
    await vi.runAllTimersAsync();
    const raw = await p;
    const key = api.requests[0]!.headers.get("idempotency-key")!;
    expect(key).toBeTruthy();
    const err = await expectSdkError(Promise.reject(raw), APIConnectionError, [key, CUSTOMER_TEXT, CUSTOMER_SEED, TEST_API_KEY]); // leak-scan: re-checks a captured error
    expect(api.requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(err.mayHaveRun).toBe(true);
    expect(err.message).toBe(CONNECTION_FAILED_MESSAGE);
  });
});

describe("a body read that fails is not retried (R-40)", () => {
  it.each([200, 503])("response.text() rejects on %i", async (status) => {
    const raw = new TypeError("terminated");
    const api = createMockApi(
      sequence(() => Object.defineProperty(new Response("", { status }), "text", { value: () => Promise.reject(raw) }), success()),
    );
    const err = (await run(api, APIConnectionError)) as APIConnectionError;
    expect(err.message).toBe(BODY_READ_FAILED_MESSAGE);
    expect(err).not.toBeInstanceOf(APIError);
  });
});

describe("an attempt that runs past the timeout is not retried (R-40)", () => {
  /** An api whose fetch hands the attempt's signal to the responder. */
  function signalApi(make: (signal: AbortSignal) => Responder) {
    let signal!: AbortSignal;
    const base = createMockApi(sequence((r) => make(signal)(r), success()));
    const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      signal = init!.signal!;
      return base.fetch(input, init);
    });
    return { fetch, requests: base.requests } as unknown as Api;
  }
  const abortable = (signal: AbortSignal): Responder => () =>
    new Promise<Response>((_res, rej) => {
      if (signal.aborted) rej(signal.reason);
      else signal.addEventListener("abort", () => rej(signal.reason), { once: true });
    });
  const ignoring: Responder = () => new Promise<Response>(() => {});

  it("client timeout 1000, fetch rejects on abort", async () => {
    const err = (await run(signalApi((s) => abortable(s)), APITimeoutError, { clientTimeout: 1000, timeout: 1000 })) as APITimeoutError;
    expect(err.message).toBe(TIMEOUT_MESSAGE);
    expect(err).toBeInstanceOf(APIConnectionError);
    expect(err).not.toBeInstanceOf(APIError);
  });

  it("no timeout option → DEFAULT_TIMEOUT_MS", async () => {
    const err = await run(signalApi((s) => abortable(s)), APITimeoutError, { timeout: DEFAULT_TIMEOUT_MS });
    expect(err.message).toBe(TIMEOUT_MESSAGE);
  });

  it("per-call timeout 500 over the client's 1000", async () => {
    const err = await run(signalApi((s) => abortable(s)), APITimeoutError, { clientTimeout: 1000, callTimeout: 500, timeout: 500 });
    expect(err.message).toBe(TIMEOUT_MESSAGE);
  });

  it("a fetch that ignores the signal", async () => {
    const err = await run(signalApi(() => ignoring), APITimeoutError, { clientTimeout: 1000, timeout: 1000 });
    expect(err.message).toBe(TIMEOUT_MESSAGE);
  });

  it("a 200 whose body never ends", async () => {
    const api = createMockApi(
      sequence(
        () =>
          new Response(new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => {}) }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        success(),
      ),
    );
    const err = await run(api, APITimeoutError, { clientTimeout: 1000, timeout: 1000 });
    expect(err.message).toBe(TIMEOUT_MESSAGE);
  });
});

describe("positive control", () => {
  it("ECONNREFUSED (pre-connection) is retried with the same Idempotency-Key", async () => {
    const api = createMockApi(sequence(connectionFailure("ECONNREFUSED"), success()));
    const p = client(api).detect(secretParams());
    await vi.runAllTimersAsync();
    await p;
    expect(api.requests).toHaveLength(2);
    expect(api.requests[0]!.headers.get("idempotency-key")).toBe(IDEM);
    expect(api.requests[1]!.headers.get("idempotency-key")).toBe(IDEM);
  });
});

describe("coverage", () => {
  it("every code in AFTER_ADMISSION has a row here, and is a known code", () => {
    for (const code of AFTER_ADMISSION) {
      expect(CODES_WITH_ROWS).toContain(code);
      expect(Object.hasOwn(API_ERROR_CLASSES, code)).toBe(true);
    }
  });
});
