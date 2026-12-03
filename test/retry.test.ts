// TS-26 Point 1 (T-25): the pure retry module. isPreConnectionFailure,
// isRetryable, backoffDelayMs, nextRetryDelay, sleep, withRetries and
// resolveMaxRetries, with no client and no fetch.
import { types } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  API_ERROR_CLASSES,
  APIConnectionError,
  APIError,
  APITimeoutError,
  IdempotencyKeyReusedError,
  withMayHaveRunNote,
  OpamiProtectError,
  RateLimitedError,
  ServiceUnavailableError,
  type APIErrorCode,
} from "../src/errors.js";
import { isPreConnectionFailure, PRE_CONNECTION_CODES } from "../src/connection-failure.js";
import {
  BACKOFF_BASE_MS,
  BACKOFF_JITTER,
  BACKOFF_MAX_MS,
  backoffDelayMs,
  DEFAULT_MAX_RETRIES,
  isRetryable,
  nextRetryDelay,
  resolveMaxRetries,
  RETRY_AFTER_MAX_SECONDS,
  RETRYABLE_API_ERRORS,
  sleep,
  withRetries,
} from "../src/retry.js";
import * as sdk from "../src/index.js";
import { expectSdkError } from "./helpers/leak-scan.js";

/** A test-local abort reason, so identity checks cannot pass by accident on a DOMException. */
class CallerAbort extends Error {
  override name = "CallerAbort";
}

const FAKE_TIMERS = { toFake: ["setTimeout", "clearTimeout", "Date"] } as Parameters<typeof vi.useFakeTimers>[0];

afterEach(() => {
  vi.restoreAllMocks(); // first, so a spy on the fake setTimeout is undone before the real timers come back
  vi.useRealTimers();
});

const unavailable = (message = "m", retryAfter: number | null = null) =>
  new ServiceUnavailableError(message, { status: 503, retryAfter });
const rateLimited = (retryAfter: number | null) => new RateLimitedError("slow down", { status: 429, retryAfter });
const notOpened = () => new APIConnectionError("not opened", { mayHaveRun: false });

describe("constants", () => {
  it("match TS-26's Data section", () => {
    expect(DEFAULT_MAX_RETRIES).toBe(2);
    expect(RETRY_AFTER_MAX_SECONDS).toBe(60);
    expect(BACKOFF_BASE_MS).toBe(500);
    expect(BACKOFF_MAX_MS).toBe(8000);
    expect(BACKOFF_JITTER).toBe(0.25);
    expect(RETRYABLE_API_ERRORS).toEqual([
      [429, "rate_limited"],
      [429, "model_busy"],
      [503, "service_unavailable"],
      [503, "access_check_unavailable"],
      [408, "request_timeout"],
    ]);
    expect(Object.isFrozen(RETRYABLE_API_ERRORS)).toBe(true);
    expect(RETRYABLE_API_ERRORS.every((pair) => Object.isFrozen(pair))).toBe(true);
  });

  it("the retry module is internal: nothing from it is exported from src/index.ts", () => {
    for (const name of ["withRetries", "sleep", "isRetryable", "nextRetryDelay", "backoffDelayMs", "resolveMaxRetries", "isPreConnectionFailure", "PRE_CONNECTION_CODES", "DEFAULT_MAX_RETRIES"]) {
      expect(Object.hasOwn(sdk, name)).toBe(false);
    }
  });
});

describe("isPreConnectionFailure", () => {
  const withCause = (cause: unknown) => Object.assign(new TypeError("fetch failed"), { cause });
  const withCode = (code: unknown) => withCause(Object.assign(new Error("connect failed"), { code }));

  it("PRE_CONNECTION_CODES holds exactly the three codes", () => {
    expect([...PRE_CONNECTION_CODES].sort()).toEqual(["EAI_AGAIN", "ECONNREFUSED", "ENOTFOUND"]);
  });

  it.each(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"])("is true for cause.code %s", (code) => {
    expect(isPreConnectionFailure(withCode(code))).toBe(true);
  });

  it("is true for an AggregateError cause with code set (multi-address refusal)", () => {
    const cause = Object.assign(new AggregateError([new Error("a"), new Error("b")], "refused"), { code: "ECONNREFUSED" });
    expect(isPreConnectionFailure(withCause(cause))).toBe(true);
  });

  const throwingCause = Object.defineProperty(new TypeError("fetch failed"), "cause", {
    get() {
      throw new Error("getter");
    },
  });
  const throwingCode = withCause(
    Object.defineProperty({}, "code", {
      get() {
        throw new Error("getter");
      },
    }),
  );
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const hostileProxy = new Proxy(
    {},
    {
      get() {
        throw new Error("trap");
      },
      has() {
        throw new Error("trap");
      },
    },
  );

  const falseRows: Array<[string, unknown]> = [
    ["cause.code ECONNRESET", withCode("ECONNRESET")],
    ["cause.code ETIMEDOUT", withCode("ETIMEDOUT")],
    ["cause.code UND_ERR_SOCKET", withCode("UND_ERR_SOCKET")],
    ["no cause", new TypeError("fetch failed")],
    ["a string cause", withCause("ECONNREFUSED")],
    ["cause: null", withCause(null)],
    ["cause.code 42", withCode(42)],
    ["cause without code", withCause(new Error("connect failed"))],
    ["raw.code ECONNREFUSED with no cause", Object.assign(new TypeError("fetch failed"), { code: "ECONNREFUSED" })],
    ["cause.cause.code ECONNREFUSED", withCause(Object.assign(new Error("outer"), { cause: Object.assign(new Error("inner"), { code: "ECONNREFUSED" }) }))],
    ["errors[] holding ECONNREFUSED", withCause(new AggregateError([Object.assign(new Error("a"), { code: "ECONNREFUSED" })], "x"))],
    ["a cause getter that throws", throwingCause],
    ["a cause.code getter that throws", throwingCode],
    ["a revoked proxy", revoked.proxy],
    ["a proxy whose traps throw", hostileProxy],
    ["a cause that is a revoked proxy", withCause(revoked.proxy)],
    ["null", null],
    ["undefined", undefined],
    ["a string", "ECONNREFUSED"],
    ["a number", 42],
  ];

  it.each(falseRows)("is false for %s, and never throws", (_name, raw) => {
    expect(isPreConnectionFailure(raw)).toBe(false);
  });
});

describe("isRetryable", () => {
  // T-21's fixture (test/fixtures/api-error-codes.json) has not landed: these are TS-23's statuses (SB-13).
  const FIXTURE_STATUSES = [400, 401, 402, 403, 408, 409, 413, 429, 503];
  const RETRYABLE = new Set(["429 rate_limited", "429 model_busy", "503 service_unavailable", "503 access_check_unavailable", "408 request_timeout"]);
  const grid = (Object.keys(API_ERROR_CLASSES) as APIErrorCode[]).flatMap((code) =>
    FIXTURE_STATUSES.map((status) => [code, status, RETRYABLE.has(`${status} ${code}`)] as const),
  );

  it("the grid covers all 21 classes and all five pairs", () => {
    expect(grid).toHaveLength(21 * FIXTURE_STATUSES.length);
    expect(grid.filter(([, , expected]) => expected)).toHaveLength(5);
  });

  it.each(grid)("%s with status %i → %s", (code, status, expected) => {
    const err = new API_ERROR_CLASSES[code]("m", { status });
    expect(isRetryable(err)).toBe(expected);
  });

  it("checks the own (status, code) fields, not the subclass", () => {
    expect(isRetryable(new APIError("m", { status: 429, code: "rate_limited" }))).toBe(true);
    expect(isRetryable(new APIError("m", { status: 503, code: "service_unavailable" }))).toBe(true);
  });

  const falseRows: Array<[string, unknown]> = [
    ["500 rate_limited", new RateLimitedError("m", { status: 500 })],
    ["503 model_unavailable", new API_ERROR_CLASSES.model_unavailable("m", { status: 503 })],
    ["APIError with code null", new APIError("m", { status: 503, code: null })],
    ['APIError with code "service_unavailable_v2"', new APIError("m", { status: 503, code: "service_unavailable_v2" })],
    ["APITimeoutError", new APITimeoutError("t")],
    ["APIConnectionError with mayHaveRun true", new APIConnectionError("c", { mayHaveRun: true })],
    ["the unreadable-2xx OpamiProtectError", new OpamiProtectError("unreadable", { mayHaveRun: true })],
    ["an OpamiProtectError with mayHaveRun false", new OpamiProtectError("bad option", { mayHaveRun: false })],
    ["a DOMException AbortError", new DOMException("aborted", "AbortError")],
    ["a CallerAbort", new CallerAbort("stop")],
    ["a TypeError", new TypeError("fetch failed")],
    ["a plain object shaped like a 429", { status: 429, code: "rate_limited" }],
    ["undefined", undefined],
    ["a string", "rate_limited"],
  ];

  it.each(falseRows)("is false for %s", (_name, err) => {
    expect(isRetryable(err)).toBe(false);
  });

  it("is true for APIConnectionError with mayHaveRun false", () => {
    expect(isRetryable(notOpened())).toBe(true);
  });
});

describe("backoffDelayMs", () => {
  it("with random 0: 500, 1000, 2000, 4000, 8000, 8000", () => {
    expect([0, 1, 2, 3, 4, 5].map((n) => backoffDelayMs(n, () => 0))).toEqual([500, 1000, 2000, 4000, 8000, 8000]);
  });

  it("with random 0.999999: 375, 750, 1500, 3000, 6000, 6000", () => {
    expect([0, 1, 2, 3, 4, 5].map((n) => backoffDelayMs(n, () => 0.999999))).toEqual([375, 750, 1500, 3000, 6000, 6000]);
  });

  it("is a finite integer in [375, 8000] for every n up to 200, 1e6 and 2**53", () => {
    const ns = [...Array.from({ length: 201 }, (_, i) => i), 1e6, 2 ** 53];
    for (const n of ns) {
      for (const r of [0, 0.5, 0.999999]) {
        const d = backoffDelayMs(n, () => r);
        expect(Number.isInteger(d), `n=${n} r=${r} gave ${d}`).toBe(true);
        expect(d).toBeGreaterThanOrEqual(375);
        expect(d).toBeLessThanOrEqual(8000);
      }
    }
  });

  it("reads Math.random at call time", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    expect(backoffDelayMs(0)).toBe(500);
    vi.spyOn(Math, "random").mockReturnValue(0.999999);
    expect(backoffDelayMs(1)).toBe(750);
  });
});

describe("nextRetryDelay", () => {
  const zero = () => 0;

  it("1. not retryable → null, even with retries left and retryAfter set", () => {
    expect(nextRetryDelay(new RateLimitedError("m", { status: 500, retryAfter: 3 }), 0, 2, zero)).toBeNull();
    expect(nextRetryDelay(new TypeError("x"), 0, 2, zero)).toBeNull();
    expect(nextRetryDelay(new CallerAbort("stop"), 0, 2, zero)).toBeNull();
  });

  it("2. no retry left → null, also with retryAfter: 1", () => {
    expect(nextRetryDelay(unavailable(), 2, 2, zero)).toBeNull();
    expect(nextRetryDelay(rateLimited(1), 2, 2, zero)).toBeNull();
    expect(nextRetryDelay(rateLimited(1), 0, 0, zero)).toBeNull();
    expect(nextRetryDelay(notOpened(), 3, 2, zero)).toBeNull();
  });

  it("3. retryAfter 61 → null, even with retries left", () => {
    expect(nextRetryDelay(rateLimited(61), 0, 2, zero)).toBeNull();
    expect(nextRetryDelay(unavailable("m", 61), 0, 10, zero)).toBeNull();
    expect(nextRetryDelay(rateLimited(3600), 0, 2, zero)).toBeNull();
  });

  it.each([
    [0, 0],
    [3, 3000],
    [60, 60_000],
  ])("4. retryAfter %i → %i ms, whatever retriesDone is", (retryAfter, ms) => {
    expect(nextRetryDelay(rateLimited(retryAfter), 0, 2, zero)).toBe(ms);
    expect(nextRetryDelay(unavailable("m", retryAfter), 1, 2, zero)).toBe(ms);
  });

  it("5. retryAfter null → backoffDelayMs(retriesDone)", () => {
    expect(nextRetryDelay(unavailable(), 0, 2, zero)).toBe(500);
    expect(nextRetryDelay(unavailable(), 1, 2, zero)).toBe(1000);
    expect(nextRetryDelay(unavailable(), 9, 10, zero)).toBe(8000);
    expect(nextRetryDelay(unavailable(), 1, 2, () => 0.999999)).toBe(750);
  });

  it("5. a connection error → backoff", () => {
    expect(nextRetryDelay(notOpened(), 0, 2, zero)).toBe(500);
    expect(nextRetryDelay(notOpened(), 2, 5, zero)).toBe(2000);
  });

  it("uses Math.random when no random is given", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    expect(nextRetryDelay(unavailable(), 1, 2)).toBe(1000);
  });
});

describe("sleep (fake timers)", () => {
  beforeEach(() => {
    vi.useFakeTimers(FAKE_TIMERS);
  });

  /** Records whether `p` has resolved, without handling a rejection. */
  function track(p: Promise<void>) {
    const state = { resolved: false };
    void p.then(() => {
      state.resolved = true;
    });
    return state;
  }

  it("resolves at exactly ms: still pending at ms - 1", async () => {
    const state = track(sleep(1000, undefined));
    await vi.advanceTimersByTimeAsync(999);
    expect(state.resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.resolved).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sleep(0) waits on a 0 ms timer, never synchronously", async () => {
    const state = track(sleep(0, undefined));
    expect(vi.getTimerCount()).toBe(1);
    await Promise.resolve();
    expect(state.resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.resolved).toBe(true);
  });

  it("works with a signal that never aborts", async () => {
    const state = track(sleep(500, new AbortController().signal));
    await vi.advanceTimersByTimeAsync(500);
    expect(state.resolved).toBe(true);
  });

  it("an abort with a CallerAbort rejects with that same object, and no timer is left", async () => {
    const controller = new AbortController();
    const p = sleep(5000, controller.signal);
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort(new CallerAbort("x"));
    const err = await expectSdkError(p, CallerAbort);
    expect(err).toBe(controller.signal.reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("abort() rejects with the signal's DOMException by identity, and no timer is left", async () => {
    const controller = new AbortController();
    const p = sleep(5000, controller.signal);
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort();
    const err = await expectSdkError(p, DOMException);
    expect(err).toBe(controller.signal.reason);
    expect(err.name).toBe("AbortError");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a pre-aborted signal rejects with its reason and creates no timer", async () => {
    const controller = new AbortController();
    controller.abort(new CallerAbort("early"));
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const p = sleep(1000, controller.signal);
    expect(vi.getTimerCount()).toBe(0);
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    const err = await expectSdkError(p, CallerAbort);
    expect(err).toBe(controller.signal.reason);
  });

  it("removes the abort listener when the timer fires", async () => {
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const state = track(sleep(200, controller.signal));
    expect(add).toHaveBeenCalledTimes(1);
    const [type, handler] = add.mock.calls[0]!;
    expect(type).toBe("abort");
    await vi.advanceTimersByTimeAsync(200);
    expect(state.resolved).toBe(true);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0]![0]).toBe("abort");
    expect(remove.mock.calls[0]![1]).toBe(handler);
  });

  it("never calls unref on the timer", async () => {
    const unref = vi.fn();
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      const t = real(fn, ms);
      return Object.assign(t, { unref }) as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout);
    const state = track(sleep(10, undefined));
    await vi.advanceTimersByTimeAsync(10);
    expect(state.resolved).toBe(true);
    expect(unref).not.toHaveBeenCalled();
  });
});

describe("withRetries (stub run, fake timers)", () => {
  beforeEach(() => {
    vi.useFakeTimers(FAKE_TIMERS);
    vi.spyOn(Math, "random").mockReturnValue(0);
  });

  /** A `run` that answers each call with the next queued outcome: an Error is thrown, anything else is returned. */
  function stubRun<T>(...outcomes: Array<T | Error>) {
    return vi.fn(async () => {
      const outcome = outcomes.shift();
      if (outcome instanceof Error) throw outcome;
      return outcome as T;
    });
  }

  it("success on the first try → 1 call, no timer", async () => {
    const run = stubRun("ok");
    await expect(withRetries(run, 2, undefined)).resolves.toBe("ok");
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("2 retryable failures then success → 3 calls and the success value, after 500 then 1000 ms", async () => {
    const run = stubRun<string>(unavailable("m1"), notOpened(), "ok");
    const result = { value: undefined as string | undefined };
    void withRetries(run, 2, undefined).then((v) => {
      result.value = v;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(499);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(3);
    expect(result.value).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("honours retryAfter: waits exactly 3000 ms", async () => {
    const run = stubRun<string>(rateLimited(3), "ok");
    const p = withRetries(run, 2, undefined);
    await vi.advanceTimersByTimeAsync(2999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    await expect(p).resolves.toBe("ok");
  });

  it("3 failures → the third error object, thrown with no further wait", async () => {
    const e1 = unavailable("m1");
    const e2 = unavailable("m2");
    const e3 = unavailable("m3");
    const run = stubRun<string>(e1, e2, e3);
    const p = withRetries(run, 2, undefined);
    const settled = { done: false };
    void p.then(
      () => {},
      () => {
        settled.done = true;
      },
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(3);
    // The third call has failed: the loop throws at once, with no timer pending.
    expect(settled.done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    const err = await expectSdkError(p, ServiceUnavailableError);
    expect(err).toBe(e3);
    expect(err.message).toBe("m3");
  });

  it("retryAfter above 60 → thrown at once with its own retryAfter, 1 call, no timer", async () => {
    const e = rateLimited(61);
    const run = stubRun<string>(e);
    const err = await expectSdkError(withRetries(run, 2, undefined), RateLimitedError);
    expect(err).toBe(e);
    expect(err.retryAfter).toBe(61);
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a non-retryable error → 1 call, the same object", async () => {
    const e = new APITimeoutError("t");
    const run = stubRun<string>(e, "never");
    const err = await expectSdkError(withRetries(run, 2, undefined), APITimeoutError);
    expect(err).toBe(e);
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("maxRetries: 0 → 1 call, thrown at once", async () => {
    const e = rateLimited(1);
    const run = stubRun<string>(e, "never");
    const err = await expectSdkError(withRetries(run, 0, undefined), RateLimitedError);
    expect(err).toBe(e);
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("an abort during the wait rejects with signal.reason and starts no further attempt", async () => {
    const controller = new AbortController();
    const run = stubRun<string>(unavailable("m", 5), "never");
    const p = withRetries(run, 2, controller.signal);
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort(new CallerAbort("stop"));
    const err = await expectSdkError(p, CallerAbort);
    expect(err).toBe(controller.signal.reason);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe("TS-13: the caller's abort reason is never retried", () => {
    // Without the guard, an aborted signal still ends the loop (sleep rejects at once with the reason), but only
    // after a retry delay has been worked out. Math.random (mocked in beforeEach) shows whether that happened.
    it("an aborted signal whose reason is a retryable APIConnectionError → 1 call, the same object, no timer", async () => {
      const reason = new APIConnectionError("x", { mayHaveRun: false });
      expect(isRetryable(reason)).toBe(true);
      const controller = new AbortController();
      controller.abort(reason);
      const run = vi.fn(async (): Promise<string> => {
        throw controller.signal.reason;
      });
      const err = await expectSdkError(withRetries(run, 2, controller.signal), APIConnectionError);
      expect(err).toBe(reason);
      expect(run).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(Math.random).not.toHaveBeenCalled();
    });

    it("the abort lands during run → the same object, 1 call, no timer", async () => {
      const reason = new APIConnectionError("x", { mayHaveRun: false });
      const controller = new AbortController();
      const run = vi.fn(async (): Promise<string> => {
        controller.abort(reason);
        throw reason;
      });
      const err = await expectSdkError(withRetries(run, 2, controller.signal), APIConnectionError);
      expect(err).toBe(reason);
      expect(run).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(Math.random).not.toHaveBeenCalled();
    });

    it("a different error while the signal has aborted is not the guard's: the wait rejects with the reason", async () => {
      const controller = new AbortController();
      controller.abort(new CallerAbort("stop"));
      const run = stubRun<string>(notOpened(), "never");
      const err = await expectSdkError(withRetries(run, 2, controller.signal), CallerAbort);
      expect(err).toBe(controller.signal.reason);
      expect(run).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("a live signal does not trigger the guard", async () => {
      const controller = new AbortController();
      const run = stubRun<string>(notOpened(), "ok");
      const p = withRetries(run, 2, controller.signal);
      await vi.advanceTimersByTimeAsync(500);
      expect(await p).toBe("ok");
      expect(run).toHaveBeenCalledTimes(2);
    });
  });
});

describe("withRetries: 409 on a retry (TS-41)", () => {
  const A = () => new RateLimitedError("msg-A", { status: 429, requestId: "req-A", retryAfter: 0 });
  const B = () => new ServiceUnavailableError("msg-B", { status: 503, requestId: "req-B", retryAfter: 0 });
  const C = () => new IdempotencyKeyReusedError("msg-C", { status: 409, requestId: "req-C" });
  const D = () => new APIError("msg-D", { status: 500, code: "idempotency_key_reused", requestId: "req-D" });
  const E = () => new APIError("msg-E", { status: 409, code: "other_conflict", requestId: "req-E" });
  const F = () => new APIConnectionError("not opened", { mayHaveRun: false, cause: new Error("ECONNREFUSED") });

  beforeEach(() => {
    vi.useFakeTimers(FAKE_TIMERS);
    vi.spyOn(Math, "random").mockReturnValue(0);
  });

  function stubRun(...errors: Error[]) {
    return vi.fn(async (): Promise<string> => {
      throw errors.shift()!;
    });
  }

  function expectCopy(err: any, r: any, snapshot: { message: string; keys: Array<string | symbol> }) {
    expect(err).not.toBe(r);
    expect(err.constructor).toBe(r.constructor);
    expect(err).toBeInstanceOf(r.constructor);
    expect(types.isNativeError(err)).toBe(true);
    for (const key of Reflect.ownKeys(r)) {
      if (key === "message" || key === "mayHaveRun" || key === "stack") continue;
      expect(err[key]).toBe(r[key]);
    }
    if (!("cause" in r)) expect("cause" in err).toBe(false);
    expect(err.message).toBe(withMayHaveRunNote(snapshot.message));
    expect(Object.getOwnPropertyDescriptor(err, "mayHaveRun")).toEqual({
      value: true,
      writable: false,
      enumerable: true,
      configurable: false,
    });
    expect(r.mayHaveRun).toBe(false);
    expect(r.message).toBe(snapshot.message);
    expect(Reflect.ownKeys(r)).toEqual(snapshot.keys);
  }

  const rows: Array<{
    name: string;
    errors: Array<() => Error>;
    copyOf?: number; // index of the error that is copied
    same?: number; // index of the error that is thrown as it is
    maxRetries?: number;
    timed?: boolean;
  }> = [
    { name: "(A, C) → a copy of A", errors: [A, C], copyOf: 0, timed: true },
    { name: "(A, B, C) → a copy of B", errors: [A, B, C], copyOf: 1, timed: true },
    { name: "(C) → exactly C", errors: [C], same: 0 },
    { name: "(A, C) with maxRetries 5 → a copy of A", errors: [A, C], copyOf: 0, maxRetries: 5, timed: true },
    { name: "(A, D) → D", errors: [A, D], same: 1 },
    { name: "(A, E) → E", errors: [A, E], same: 1 },
    { name: "(F, C) → a copy of F, cause kept", errors: [F, C], copyOf: 0 },
  ];

  it.each(rows)("$name", async (row) => {
    const errors = row.errors.map((make) => make());
    const snapshots = errors.map((e) => ({ message: e.message, keys: Reflect.ownKeys(e) }));
    const run = stubRun(...errors);
    const t0 = Date.now();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const cls = row.copyOf !== undefined ? errors[row.copyOf]!.constructor : errors[row.same!]!.constructor;
    const p = expectSdkError(withRetries(run, row.maxRetries ?? 2, undefined), cls as new (...a: any[]) => Error);
    await vi.runAllTimersAsync();
    const err = await p;
    expect(run).toHaveBeenCalledTimes(errors.length);
    expect(setTimeoutSpy).toHaveBeenCalledTimes(errors.length - 1);
    expect(vi.getTimerCount()).toBe(0);
    if (row.timed) expect(Date.now() - t0).toBe(0);
    if (row.same !== undefined) expect(err).toBe(errors[row.same]);
    else expectCopy(err, errors[row.copyOf!], snapshots[row.copyOf!]!);
    if (row.name.startsWith("(F")) expect((err as any).cause).toBe((errors[0] as any).cause);
  });
});

describe("resolveMaxRetries", () => {
  const MESSAGE =
    "The maxRetries option must be a whole number of 0 or more, for example new OpamiProtect({ maxRetries: 2 }).";

  it.each([
    [undefined, 2],
    [null, 2],
    [0, 0],
    [1, 1],
    [5, 5],
    [1e6, 1e6],
    [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  ])("%s → %s", (value, expected) => {
    expect(resolveMaxRetries(value)).toBe(expected);
  });

  it("-0 counts as 0", () => {
    expect(Object.is(resolveMaxRetries(-0), 0)).toBe(true);
  });

  it.each([
    ["-1", -1],
    ["1.5", 1.5],
    ["NaN", NaN],
    ["Infinity", Infinity],
    ["-Infinity", -Infinity],
    ["2 ** 53", 2 ** 53],
    ['"2"', "2"],
    ["true", true],
    ["false", false],
    ["2n", 2n],
    ["{}", {}],
    ["[2]", [2]],
    ["a Number object", new Number(2)],
  ])("throws for %s, with the exact message and mayHaveRun false", async (_name, value) => {
    const err = await expectSdkError(() => resolveMaxRetries(value), OpamiProtectError);
    expect(err.constructor).toBe(OpamiProtectError);
    expect(err.message).toBe(MESSAGE);
    expect(err.mayHaveRun).toBe(false);
  });
});
