// TS-26 Point 2 (T-26): R-26's acceptance tests. Retries through client.detect(), under fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccessCheckUnavailableError,
  APIConnectionError,
  APIError,
  OpamiProtect,
  OpamiProtectError,
  RateLimitedError,
  ServiceUnavailableError,
  type ClientOptions,
  type DetectParams,
  type DetectResult,
} from "../src/index.js";
import { MAX_RETRIES_MESSAGE } from "../src/retry.js";
import { TIMEOUT_OPTION_MESSAGE } from "../src/timeout.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import {
  apiError,
  clientWith,
  connectionFailure,
  createMockApi,
  sequence,
  success,
  TEST_KEY,
  UUID4_RE,
  type Responder,
} from "./helpers/mock-api.js";

// T-18 (secretParams) has not landed: use the plain sample text.
const params: DetectParams = { text: "Hi José" };
const secrets = [TEST_KEY, "José"];

class CallerAbort extends Error {
  override name = "CallerAbort";
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Records when the call settles. Rejections are passed on (`promise`) so they still go through `expectSdkError`. */
function track<T>(p: Promise<T>) {
  const state = { settled: false };
  const promise = p.finally(() => {
    state.settled = true;
  });
  promise.catch(() => {}); // leak-scan: not a check; every rejection is awaited later through expectSdkError
  return {
    promise,
    get settled() {
      return state.settled;
    },
  };
}

/**
 * Lets the in-flight attempt finish (the mock's body reads and the response handling) without moving the fake
 * clock. `setImmediate` is not faked, so this yields to the real event loop.
 */
async function flushIo(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Runs the call to the end, one timer at a time, finishing each attempt before the next timer fires. */
async function drive(call: { settled: boolean }): Promise<void> {
  for (let i = 0; i < 100; i++) {
    await flushIo();
    if (call.settled) return;
    await vi.advanceTimersToNextTimerAsync();
  }
  throw new Error("drive(): the call did not settle");
}

/** The gaps between consecutive requests, in fake ms. */
function gaps(api: ReturnType<typeof createMockApi>): number[] {
  return api.requests.slice(1).map((r, i) => r.at - api.requests[i]!.at);
}

/** Every attempt of the call sent the same request: the key's Bearer, the same body and content-type. */
function expectSameRequests(api: ReturnType<typeof createMockApi>): void {
  const [first, ...rest] = api.requests;
  expect(first).toBeDefined();
  for (const r of api.requests) expect(r.headers.get("authorization")).toBe(`Bearer ${TEST_KEY}`);
  for (const r of rest) {
    expect(r.bodyText).toBe(first!.bodyText);
    expect(r.headers.get("content-type")).toBe(first!.headers.get("content-type"));
    expect(r.headers.get("idempotency-key")).toBe(first!.headers.get("idempotency-key"));
  }
}

/** The result of a call answered by `success()` alone, under real timing (no retries involved). */
async function baseline(): Promise<DetectResult> {
  return clientWith(createMockApi(success())).detect(params);
}

function setup(responders: Responder[], options: ClientOptions = {}) {
  const api = createMockApi(sequence(...responders));
  const client = clientWith(api, options);
  return { api, client };
}

describe("Retry-After is honoured (rows 1–4)", () => {
  it("1. 429 rate_limited, Retry-After: 3, then 200 → waits exactly 3000 ms, 2 requests, the 200's result", async () => {
    const { api, client } = setup([apiError(429, "rate_limited", { retryAfter: 3 }), success()]);
    const call = track(client.detect(params));
    await flushIo();
    await vi.advanceTimersByTimeAsync(2999);
    await flushIo();
    expect(api.requests).toHaveLength(1);
    expect(call.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await call.promise;
    expect(api.requests).toHaveLength(2);
    expect(gaps(api)).toEqual([3000]);
    expect(result).toEqual(await baseline());
    expect(vi.getTimerCount()).toBe(0);
    expectSameRequests(api);
  });

  it.each([
    ["2. 429 model_busy, Retry-After: 7", 429, "model_busy", 7],
    ["3. 429 rate_limited, Retry-After: 60 (the cap is slept)", 429, "rate_limited", 60],
    ["503 service_unavailable, Retry-After: 3", 503, "service_unavailable", 3],
  ] as const)("%s → exactly that gap, 1 request at gap − 1 ms", async (_name, status, code, seconds) => {
    const { api, client } = setup([apiError(status, code, { retryAfter: seconds }), success()]);
    const call = track(client.detect(params));
    await flushIo();
    await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
    await flushIo();
    expect(api.requests).toHaveLength(1);
    expect(call.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await call.promise;
    expect(api.requests).toHaveLength(2);
    expect(gaps(api)).toEqual([seconds * 1000]);
  });

  it("Retry-After: 0 → retried after a 0 ms timer", async () => {
    const { api, client } = setup([apiError(429, "rate_limited", { retryAfter: 0 }), success()]);
    const call = track(client.detect(params));
    await flushIo();
    expect(api.requests).toHaveLength(1);
    expect(call.settled).toBe(false); // never retried synchronously
    await vi.advanceTimersByTimeAsync(0);
    await call.promise;
    expect(api.requests).toHaveLength(2);
    expect(gaps(api)).toEqual([0]);
  });

  it.each([
    [429, "rate_limited", RateLimitedError],
    [503, "service_unavailable", ServiceUnavailableError],
  ] as const)("4. %i %s, Retry-After: 61 → thrown at once, retryAfter 61, 1 request, no timer", async (status, code, cls) => {
    const { api, client } = setup([apiError(status, code, { retryAfter: 61 })]);
    const err = await expectSdkError<APIError>(client.detect(params), cls, secrets);
    expect(err).toBeInstanceOf(cls);
    expect(err.retryAfter).toBe(61);
    expect(err.status).toBe(status);
    expect(api.requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the waits do not count against the per-attempt timeout (timeout 30 000, Retry-After: 50)", async () => {
    const { api, client } = setup([apiError(429, "rate_limited", { retryAfter: 50 }), success()], { timeout: 30_000 });
    const call = track(client.detect(params));
    await flushIo();
    await vi.advanceTimersByTimeAsync(50_000);
    await call.promise;
    expect(api.requests).toHaveLength(2);
    expect(gaps(api)).toEqual([50_000]);
  });
});

describe("backoff without Retry-After (rows 5–6)", () => {
  it("5. random 0 → 503, 503, 200 waits exactly 500 then 1000", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { api, client } = setup([apiError(503, "service_unavailable"), apiError(503, "service_unavailable"), success()]);
    const call = track(client.detect(params));
    await drive(call);
    await call.promise;
    expect(api.requests).toHaveLength(3);
    expect(gaps(api)).toEqual([500, 1000]);
  });

  it("5. random 0.999999 → waits 375 then 750", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.999999);
    const { api, client } = setup([apiError(503, "service_unavailable"), apiError(503, "service_unavailable"), success()]);
    const call = track(client.detect(params));
    await drive(call);
    await call.promise;
    expect(gaps(api)).toEqual([375, 750]);
  });

  it("5. Math.random not mocked → waits in [375, 500] then [750, 1000]", async () => {
    for (let run = 0; run < 5; run++) {
      const { api, client } = setup([apiError(503, "service_unavailable"), apiError(503, "service_unavailable"), success()]);
      const call = track(client.detect(params));
      await drive(call);
      await call.promise;
      const [g1, g2] = gaps(api);
      expect(g1).toBeGreaterThanOrEqual(375);
      expect(g1).toBeLessThanOrEqual(500);
      expect(g2).toBeGreaterThanOrEqual(750);
      expect(g2).toBeLessThanOrEqual(1000);
    }
  });

  it("6. maxRetries: 10, 11 × 503, random 0 → 11 requests, gaps capped at 8000, the 11th error", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const responders = Array.from({ length: 11 }, (_, i) => apiError(503, "service_unavailable", { message: `m${i + 1}` }));
    const { api, client } = setup(responders, { maxRetries: 10 });
    const call = track(client.detect(params));
    await drive(call);
    const err = await expectSdkError(call.promise, ServiceUnavailableError, secrets);
    expect(err.message).toBe("m11");
    expect(api.requests).toHaveLength(11);
    const g = gaps(api);
    expect(g).toEqual([500, 1000, 2000, 4000, 8000, 8000, 8000, 8000, 8000, 8000]);
    for (const gap of g) expect(gap).toBeLessThanOrEqual(8000);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("retries used up (row 7)", () => {
  it("7. 3 × 503 service_unavailable → exactly 3 requests, the third error (m3), no timer left", async () => {
    const { api, client } = setup([
      apiError(503, "service_unavailable", { message: "m1" }),
      apiError(503, "service_unavailable", { message: "m2" }),
      apiError(503, "service_unavailable", { message: "m3" }),
    ]);
    const call = track(client.detect(params));
    await drive(call);
    const err = await expectSdkError(call.promise, ServiceUnavailableError, secrets);
    expect(err.message).toBe("m3");
    expect(err.code).toBe("service_unavailable");
    expect(api.requests).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
    expectSameRequests(api);
  });
});

describe("abort during the wait (row 8)", () => {
  it("abort(new CallerAbort) at +1000 ms → rejects with that same reason, no further request, no timer", async () => {
    const { api, client } = setup([apiError(503, "service_unavailable", { retryAfter: 5 }), success()]);
    const controller = new AbortController();
    const call = track(client.detect({ ...params, signal: controller.signal }));
    await flushIo();
    await vi.advanceTimersByTimeAsync(1000);
    expect(call.settled).toBe(false);
    controller.abort(new CallerAbort("stop"));
    const err = await expectSdkError(call.promise, CallerAbort, secrets);
    expect(err).toBe(controller.signal.reason);
    await vi.advanceTimersByTimeAsync(10_000);
    await flushIo();
    expect(api.requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("abort() at +1000 ms → rejects with the same DOMException, no further request, no timer", async () => {
    const { api, client } = setup([apiError(503, "service_unavailable", { retryAfter: 5 }), success()]);
    const controller = new AbortController();
    const call = track(client.detect({ ...params, signal: controller.signal }));
    await flushIo();
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort();
    const err = await expectSdkError(call.promise, DOMException, secrets);
    expect(err).toBe(controller.signal.reason);
    await vi.advanceTimersByTimeAsync(10_000);
    await flushIo();
    expect(api.requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the same Idempotency-Key on every retry (rows 9–11)", () => {
  it.each([
    [503, "access_check_unavailable"],
    [408, "request_timeout"],
  ] as const)("9. %i %s, then 200 → 2 requests, the same UUID4 key, the 200's result", async (status, code) => {
    const { api, client } = setup([apiError(status, code), success()]);
    const call = track(client.detect(params));
    await drive(call);
    expect(await call.promise).toEqual(await baseline());
    expect(api.requests).toHaveLength(2);
    const [a, b] = api.requests.map((r) => r.headers.get("idempotency-key"));
    expect(a).toMatch(UUID4_RE);
    expect(b).toBe(a);
  });

  it("9. idempotencyKey: \"order-42\", 429 then 200 → both requests send order-42", async () => {
    const { api, client } = setup([apiError(429, "rate_limited", { retryAfter: 1 }), success()]);
    const call = track(client.detect({ ...params, idempotencyKey: "order-42" }));
    await drive(call);
    await call.promise;
    expect(api.requests.map((r) => r.headers.get("idempotency-key"))).toEqual(["order-42", "order-42"]);
  });

  it.each(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"])(
    "10. fetch fails with cause.code %s, then 200 → 2 requests, the same key, gap 500 at random 0",
    async (code) => {
      vi.spyOn(Math, "random").mockReturnValue(0);
      const { api, client } = setup([connectionFailure(code), success()]);
      const call = track(client.detect(params));
      await drive(call);
      expect(await call.promise).toEqual(await baseline());
      expect(api.requests).toHaveLength(2);
      expect(api.requests[1]!.headers.get("idempotency-key")).toBe(api.requests[0]!.headers.get("idempotency-key"));
      expect(gaps(api)).toEqual([500]);
    },
  );

  it("11. 3 × ECONNREFUSED → 3 requests, APIConnectionError with mayHaveRun false", async () => {
    const { api, client } = setup([
      connectionFailure("ECONNREFUSED"),
      connectionFailure("ECONNREFUSED"),
      connectionFailure("ECONNREFUSED"),
    ]);
    const call = track(client.detect(params));
    await drive(call);
    const err = await expectSdkError(call.promise, APIConnectionError, secrets);
    expect(err.mayHaveRun).toBe(false);
    expect(api.requests).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
    expectSameRequests(api);
  });
});

describe("every attempt carries the same request (row 12)", () => {
  it("params.text is read once for a 3-attempt call", async () => {
    let reads = 0;
    const counting = {
      get text() {
        reads++;
        return "Hi José";
      },
    } as DetectParams;
    const { api, client } = setup([apiError(503, "service_unavailable"), apiError(503, "service_unavailable"), success()]);
    const call = track(client.detect(counting));
    await drive(call);
    await call.promise;
    expect(api.requests).toHaveLength(3);
    expect(reads).toBe(1);
    expectSameRequests(api);
  });
});

describe("options (row 13)", () => {
  it("maxRetries: 0, 429 Retry-After: 1 → 1 request, thrown at once", async () => {
    const { api, client } = setup([apiError(429, "rate_limited", { retryAfter: 1 })], { maxRetries: 0 });
    const err = await expectSdkError(client.detect(params), RateLimitedError, secrets);
    expect(err.retryAfter).toBe(1);
    expect(api.requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("maxRetries: 1, 3 × 503 → 2 requests, the second error", async () => {
    const { api, client } = setup(
      [
        apiError(503, "access_check_unavailable", { message: "m1" }),
        apiError(503, "access_check_unavailable", { message: "m2" }),
        apiError(503, "access_check_unavailable", { message: "m3" }),
      ],
      { maxRetries: 1 },
    );
    const call = track(client.detect(params));
    await drive(call);
    const err = await expectSdkError(call.promise, AccessCheckUnavailableError, secrets);
    expect(err.message).toBe("m2");
    expect(api.requests).toHaveLength(2);
  });

  it.each([null, undefined])("maxRetries: %s → the default 2 (3 attempts)", async (value) => {
    const { api, client } = setup(
      [apiError(503, "service_unavailable"), apiError(503, "service_unavailable"), apiError(503, "service_unavailable")],
      { maxRetries: value as never },
    );
    const call = track(client.detect(params));
    await drive(call);
    await expectSdkError(call.promise, ServiceUnavailableError, secrets);
    expect(api.requests).toHaveLength(3);
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "2", true])(
    "maxRetries: %s → the constructor throws the exact message, mayHaveRun false",
    async (value) => {
      const err = await expectSdkError(
        () => new OpamiProtect({ apiKey: TEST_KEY, maxRetries: value as never }),
        OpamiProtectError,
        secrets,
      );
      expect(err.constructor).toBe(OpamiProtectError);
      expect(err.message).toBe(MAX_RETRIES_MESSAGE);
      expect(err.mayHaveRun).toBe(false);
    },
  );

  it("maxRetries is checked after the key and the other options", async () => {
    const keyErr = await expectSdkError(() => new OpamiProtect({ apiKey: "", maxRetries: -1 }), OpamiProtectError, secrets);
    expect(keyErr.message).not.toBe(MAX_RETRIES_MESSAGE);
    expect(keyErr.message).toContain("API key");
    const timeoutErr = await expectSdkError(
      () => new OpamiProtect({ apiKey: TEST_KEY, timeout: -1, maxRetries: -1 }),
      OpamiProtectError,
      secrets,
    );
    expect(timeoutErr.message).toBe(TIMEOUT_OPTION_MESSAGE);
  });

  it("Reflect.ownKeys(client) stays []", () => {
    expect(Reflect.ownKeys(new OpamiProtect({ apiKey: TEST_KEY, maxRetries: 5 }))).toEqual([]);
  });

  it("types: maxRetries is a number", () => {
    const ok = new OpamiProtect({ apiKey: TEST_KEY, maxRetries: 3 });
    expect(ok).toBeInstanceOf(OpamiProtect);
    // @ts-expect-error maxRetries must be a number
    const bad: ClientOptions = { maxRetries: "3" };
    void bad;
  });
});
