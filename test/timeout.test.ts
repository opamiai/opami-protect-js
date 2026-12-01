// TS-8 Point 2 (T-39): the client `timeout` option, the per-call `timeout`, the attempt timer and the race.
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { TIMEOUT_MESSAGE } from "../src/errors.js";
import {
  APIConnectionError,
  APIError,
  APITimeoutError,
  OpamiProtect,
  OpamiProtectError,
  type ClientOptions,
  type DetectParams,
  type FetchLike,
} from "../src/index.js";
import {
  CALL_TIMEOUT_MESSAGE,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  resolveCallTimeout,
  resolveTimeoutOption,
  startAttemptTimer,
  TIMEOUT_OPTION_MESSAGE,
  TIMEOUT_REASON,
} from "../src/timeout.js";
import { raceAbort } from "../src/transport.js";
import { expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";
import { createMockApi } from "./helpers/mock-api.js";

const params: DetectParams = { text: "Hi José" };

class CallerAbort extends Error {
  override name = "CallerAbort";
}

const INVALID = [0, -0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 2_147_483_648, "1000", "50", true, {}, [], 1n];
const VALID = [0.5, 1, 1000, 2_147_483_647];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A client with the test key, retries off, and `options`. */
function client(options: ClientOptions = {}): OpamiProtect {
  return new OpamiProtect({ apiKey: TEST_API_KEY, maxRetries: 0, ...options });
}

/** A `fetch` that settles only by rejecting with `init.signal.reason` when the signal aborts. */
function abortableFetch() {
  const inits: RequestInit[] = [];
  const fetch = vi.fn((_url: string, init: RequestInit) => {
    inits.push(init);
    return new Promise<Response>((_resolve, reject) => {
      const s = init.signal!;
      if (s.aborted) reject(s.reason);
      else s.addEventListener("abort", () => reject(s.reason), { once: true });
    });
  });
  return { fetch, inits };
}

/** A `fetch` that ignores `init.signal`; the test settles it (or never does) by hand. */
function ignoringFetch() {
  let resolve!: (r: Response) => void;
  let reject!: (e: unknown) => void;
  const fetch = vi.fn(
    () =>
      new Promise<Response>((res, rej) => {
        resolve = res;
        reject = rej;
      }),
  );
  return {
    fetch,
    resolve: (r: Response) => resolve(r),
    reject: (e: unknown) => reject(e),
  };
}

/** Records whether `p` has settled, attaching handlers so it is never an unhandled rejection. */
function track(p: Promise<unknown>): { settled: boolean } {
  const state = { settled: false };
  p.then(
    () => {
      state.settled = true;
    },
    () => {
      state.settled = true;
    },
  );
  return state;
}

/** Lets real I/O callbacks and every pending microtask run (setImmediate is not faked). */
async function flush(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise<void>((r) => setImmediate(r));
}

/**
 * Runs `p` with fake time: still pending at `ms - 1` (where `atPending` runs), settled at `ms`;
 * returns the APITimeoutError after checking its shape.
 */
async function expectTimeoutAt(p: Promise<unknown>, ms: number, atPending?: () => void): Promise<APITimeoutError> {
  const state = track(p);
  await vi.advanceTimersByTimeAsync(ms - 1);
  expect(state.settled).toBe(false);
  atPending?.();
  await vi.advanceTimersByTimeAsync(1);
  expect(state.settled).toBe(true);
  const err = await expectSdkError(p, APITimeoutError);
  expect(err.constructor).toBe(APITimeoutError);
  expect(err.message).toBe(TIMEOUT_MESSAGE);
  expect(err.mayHaveRun).toBe(true);
  expect(err.cause).toBeInstanceOf(DOMException);
  expect((err.cause as DOMException).name).toBe("TimeoutError");
  expect((err.cause as DOMException).message).toBe(TIMEOUT_REASON);
  return err;
}

/** Expects a validation error with exactly `message`, `mayHaveRun: false` and no `cause`. */
async function expectValidationError(run: Promise<unknown> | (() => unknown), message: string) {
  const err = await expectSdkError(run, OpamiProtectError);
  expect(err.constructor).toBe(OpamiProtectError);
  expect(err.message).toBe(message);
  expect(err.mayHaveRun).toBe(false);
  expect("cause" in err).toBe(false);
}

describe("constants", () => {
  it("have the TS-8 values", () => {
    expect(DEFAULT_TIMEOUT_MS).toBe(65_000);
    expect(MAX_TIMEOUT_MS).toBe(2_147_483_647);
    expect(TIMEOUT_REASON).toBe("The request timed out.");
    expect(TIMEOUT_OPTION_MESSAGE).toBe(
      "The timeout option must be a number of milliseconds greater than 0 and at most 2147483647.",
    );
    expect(CALL_TIMEOUT_MESSAGE).toBe(
      "The timeout of this call must be a number of milliseconds greater than 0 and at most 2147483647.",
    );
  });
});

describe("resolveTimeoutOption", () => {
  it.each([undefined, null])("%s → the default 65 000", (value) => {
    expect(resolveTimeoutOption(value)).toBe(65_000);
  });

  it.each(VALID)("%s is accepted as it is", (value) => {
    expect(resolveTimeoutOption(value)).toBe(value);
  });

  it.each(INVALID)("%s throws TIMEOUT_OPTION_MESSAGE", async (value) => {
    await expectValidationError(() => resolveTimeoutOption(value), TIMEOUT_OPTION_MESSAGE);
  });

  it.each(INVALID)("new OpamiProtect({ timeout: %s }) throws TIMEOUT_OPTION_MESSAGE", async (value) => {
    await expectValidationError(() => client({ timeout: value as number }), TIMEOUT_OPTION_MESSAGE);
  });

  it("the constructor reads the option once", () => {
    let reads = 0;
    new OpamiProtect({
      apiKey: TEST_API_KEY,
      get timeout() {
        reads++;
        return 1000;
      },
    });
    expect(reads).toBe(1);
  });
});

describe("resolveCallTimeout", () => {
  it.each([undefined, null])("%s → the client's timeout", (value) => {
    expect(resolveCallTimeout(value, 5000)).toBe(5000);
    expect(resolveCallTimeout(value, 0.5)).toBe(0.5);
  });

  it.each(VALID)("%s is accepted as it is", (value) => {
    expect(resolveCallTimeout(value, 5000)).toBe(value);
  });

  it.each(INVALID)("%s throws CALL_TIMEOUT_MESSAGE", async (value) => {
    await expectValidationError(() => resolveCallTimeout(value, 5000), CALL_TIMEOUT_MESSAGE);
  });

  it.each(INVALID)("detect({ timeout: %s }) rejects with CALL_TIMEOUT_MESSAGE and sends 0 requests", async (value) => {
    const api = createMockApi();
    const c = client({ fetch: api.fetch });
    await expectValidationError(c.detect({ ...params, timeout: value as number }), CALL_TIMEOUT_MESSAGE);
    expect(api.fetch).toHaveBeenCalledTimes(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("detect reads params.timeout once", async () => {
    const api = createMockApi();
    let reads = 0;
    const p = {
      text: "Hi José",
      get timeout() {
        reads++;
        return 1000;
      },
    };
    await client({ fetch: api.fetch }).detect(p);
    expect(reads).toBe(1);
  });
});

describe("the per-attempt timer through detect", () => {
  it("default 65 000: pending at 64 999, APITimeoutError at 65 000, 1 request", async () => {
    const f = abortableFetch();
    const err = await expectTimeoutAt(client({ fetch: f.fetch }).detect(params), 65_000, () => {
      expect(f.inits[0]!.signal!.aborted).toBe(false);
    });
    expect(f.inits[0]!.signal!.aborted).toBe(true);
    expect(err.cause).toBe(f.inits[0]!.signal!.reason);
    expect(f.fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("client timeout: 5000 fires at 5000", async () => {
    const f = abortableFetch();
    await expectTimeoutAt(client({ fetch: f.fetch, timeout: 5000 }).detect(params), 5000);
    expect(f.fetch).toHaveBeenCalledTimes(1);
  });

  it("per-call timeout: 1000 on a 5000 client fires at 1000", async () => {
    const f = abortableFetch();
    await expectTimeoutAt(client({ fetch: f.fetch, timeout: 5000 }).detect({ ...params, timeout: 1000 }), 1000);
  });

  it("per-call timeout: null on a 5000 client fires at 5000", async () => {
    const f = abortableFetch();
    const p = client({ fetch: f.fetch, timeout: 5000 }).detect({ ...params, timeout: null as unknown as number });
    await expectTimeoutAt(p, 5000);
  });

  it("init.signal is the attempt's signal, an AbortSignal, set on every request", async () => {
    const api = createMockApi();
    const inits: RequestInit[] = [];
    const f: FetchLike = (url, init) => {
      inits.push(init);
      return api.fetch(url, init);
    };
    await client({ fetch: f }).detect(params);
    expect(Object.keys(inits[0]!).sort()).toEqual(["body", "headers", "method", "redirect", "signal"]);
    expect(inits[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(inits[0]!.signal!.aborted).toBe(false);
  });
});

describe("race: a fetch or a body that ignores the signal", () => {
  it("a fetch that ignores init.signal and never settles → APITimeoutError at the timeout", async () => {
    const f = ignoringFetch();
    await expectTimeoutAt(client({ fetch: f.fetch, timeout: 1000 }).detect(params), 1000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a late Response has its body cancelled", async () => {
    const f = ignoringFetch();
    await expectTimeoutAt(client({ fetch: f.fetch, timeout: 1000 }).detect(params), 1000);
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    f.resolve(new Response(stream, { status: 200 }));
    await flush();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("a late Response whose body cancel rejects, or that has no body, causes no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      for (const late of [
        new Response(new ReadableStream({ cancel: () => Promise.reject(new Error("cancel failed")) })),
        new Response(null, { status: 204 }),
        { body: { cancel: () => { throw new Error("sync cancel failed"); } } } as unknown as Response,
      ]) {
        const f = ignoringFetch();
        await expectTimeoutAt(client({ fetch: f.fetch, timeout: 1000 }).detect(params), 1000);
        f.resolve(late);
        await flush();
      }
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });

  it("a fetch that rejects late causes no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const f = ignoringFetch();
      await expectTimeoutAt(client({ fetch: f.fetch, timeout: 1000 }).detect(params), 1000);
      f.reject(new TypeError("fetch failed"));
      await flush();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });

  it("a 200 body that never ends and ignores the signal → APITimeoutError at the timeout", async () => {
    const stalled = new ReadableStream<Uint8Array>({ pull: () => new Promise<void>(() => {}) });
    const fetch = vi.fn(async () => new Response(stalled, { status: 200, headers: { "content-type": "application/json" } }));
    await expectTimeoutAt(client({ fetch, timeout: 1000 }).detect(params), 1000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the caller's signal", () => {
  it("caller aborts first → its reason itself; init.signal.reason is the same object", async () => {
    const f = abortableFetch();
    const controller = new AbortController();
    setTimeout(() => controller.abort(new CallerAbort("stop")), 10);
    const p = client({ fetch: f.fetch, timeout: 60_000 }).detect({ ...params, signal: controller.signal });
    const state = track(p);
    await vi.advanceTimersByTimeAsync(10);
    expect(state.settled).toBe(true);
    const err = await expectSdkError(p, CallerAbort);
    expect(err).toBe(controller.signal.reason);
    expect(f.inits[0]!.signal!.reason).toBe(controller.signal.reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("an already aborted caller signal → the caller's reason, and no request (TS-13: checked before the attempt)", async () => {
    const f = abortableFetch();
    const controller = new AbortController();
    controller.abort(new CallerAbort("early"));
    const err = await expectSdkError(
      client({ fetch: f.fetch }).detect({ ...params, signal: controller.signal }),
      CallerAbort,
    );
    expect(err).toBe(controller.signal.reason);
    expect(f.inits).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the timer fires first → APITimeoutError; the caller's signal is not aborted", async () => {
    const f = abortableFetch();
    const controller = new AbortController();
    const p = client({ fetch: f.fetch, timeout: 1000 }).detect({ ...params, signal: controller.signal });
    await expectTimeoutAt(p, 1000);
    expect(controller.signal.aborted).toBe(false);
    expect(f.inits[0]!.signal).not.toBe(controller.signal);
    expect(f.inits[0]!.signal!.reason).toBeInstanceOf(DOMException);
  });
});

describe("no timer and no caller listener left after the attempt settles", () => {
  type Scenario = (signal: AbortSignal, controller: AbortController) => Promise<void>;

  const scenarios: Record<string, Scenario> = {
    success: async (signal) => {
      const api = createMockApi();
      const result = await client({ fetch: api.fetch }).detect({ ...params, signal });
      expect(result.requestId).toBe("req_test");
    },
    "a 400": async (signal) => {
      const api = createMockApi(
        () =>
          new Response(JSON.stringify({ error: { code: "invalid_request", message: "bad" }, request_id: "r" }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
      );
      const err = await expectSdkError(client({ fetch: api.fetch }).detect({ ...params, signal }), APIError);
      expect(err.status).toBe(400);
    },
    "a fetch TypeError": async (signal) => {
      const fetch = vi.fn(() => Promise.reject(new TypeError("fetch failed")));
      await expectSdkError(client({ fetch }).detect({ ...params, signal }), APIConnectionError);
    },
    "a timeout": async (signal) => {
      const f = abortableFetch();
      await expectTimeoutAt(client({ fetch: f.fetch, timeout: 1000 }).detect({ ...params, signal }), 1000);
    },
    "a caller abort": async (signal, controller) => {
      const f = abortableFetch();
      const p = client({ fetch: f.fetch, timeout: 60_000 }).detect({ ...params, signal });
      track(p);
      await vi.advanceTimersByTimeAsync(10);
      controller.abort(new CallerAbort("stop"));
      await expectSdkError(p, CallerAbort);
    },
  };

  it.each(Object.keys(scenarios))("after %s", async (name) => {
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    await scenarios[name]!(controller.signal, controller);
    expect(vi.getTimerCount()).toBe(0);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]![0]).toBe("abort");
    const listener = add.mock.calls[0]![1];
    expect(remove).toHaveBeenCalledWith("abort", listener);
  });

  it.each(["success", "a 400", "a fetch TypeError", "a timeout"])("after %s without a caller signal", async (name) => {
    await scenarios[name]!(undefined as unknown as AbortSignal, new AbortController());
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("startAttemptTimer (unit)", () => {
  it("without a caller, signal is the timeout signal, aborted only by the timer", async () => {
    const t = startAttemptTimer(100);
    expect(t.signal).toBe(t.timeout);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(t.timeout.aborted).toBe(true);
    expect(t.timeout.reason).toBeInstanceOf(DOMException);
    expect((t.timeout.reason as DOMException).name).toBe("TimeoutError");
    expect((t.timeout.reason as DOMException).message).toBe(TIMEOUT_REASON);
    t.dispose();
  });

  it("with a caller, the linked signal carries the caller's reason; the timeout signal stays clear", () => {
    const controller = new AbortController();
    const t = startAttemptTimer(100, controller.signal);
    expect(t.signal).not.toBe(t.timeout);
    expect(t.signal).not.toBe(controller.signal);
    const reason = new CallerAbort("stop");
    controller.abort(reason);
    expect(t.signal.reason).toBe(reason);
    expect(t.timeout.aborted).toBe(false);
    t.dispose();
  });

  it("does not use AbortSignal.any", () => {
    const any = vi.spyOn(AbortSignal, "any");
    startAttemptTimer(100, new AbortController().signal).dispose();
    expect(any).not.toHaveBeenCalled();
  });

  it("dispose clears the timer and is idempotent", async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const t = startAttemptTimer(100, controller.signal);
    t.dispose();
    t.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(t.timeout.aborted).toBe(false);
    expect(t.signal.aborted).toBe(false);
  });
});

describe("raceAbort (unit)", () => {
  it("with no signal returns p itself", () => {
    const p = Promise.resolve(1);
    expect(raceAbort(p, undefined)).toBe(p);
  });

  it("resolves with p's value", async () => {
    expect(await raceAbort(Promise.resolve("v"), new AbortController().signal)).toBe("v");
  });

  it("rejects with p's error", async () => {
    const raw = new TypeError("x");
    const err = await expectSdkError(raceAbort(Promise.reject(raw), new AbortController().signal), TypeError);
    expect(err).toBe(raw);
  });

  it("rejects with signal.reason when the signal is already aborted", async () => {
    const reason = new CallerAbort("pre");
    const err = await expectSdkError(raceAbort(Promise.resolve("v"), AbortSignal.abort(reason)), CallerAbort);
    expect(err).toBe(reason);
  });

  it("rejects with signal.reason when the signal aborts later", async () => {
    const controller = new AbortController();
    const p = raceAbort(new Promise<string>(() => {}), controller.signal);
    const reason = new CallerAbort("later");
    controller.abort(reason);
    const err = await expectSdkError(p, CallerAbort);
    expect(err).toBe(reason);
  });

  it("the abort wins over a p that rejects in the same abort dispatch", async () => {
    const controller = new AbortController();
    const own = new Promise<string>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(new TypeError("own abort error")));
    });
    const p = raceAbort(own, controller.signal);
    const reason = new CallerAbort("race");
    controller.abort(reason);
    expect(await expectSdkError(p, CallerAbort)).toBe(reason);
  });

  it("removes its listener when p settles first, and adds it with once when waiting", async () => {
    const settlers = [() => Promise.resolve("v"), () => Promise.reject(new TypeError("x"))];
    for (const settle of settlers) {
      const controller = new AbortController();
      const add = vi.spyOn(controller.signal, "addEventListener");
      const remove = vi.spyOn(controller.signal, "removeEventListener");
      const p = raceAbort(settle(), controller.signal);
      track(p);
      await flush();
      expect(add).toHaveBeenCalledTimes(1);
      expect(add.mock.calls[0]![2]).toEqual({ once: true });
      expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0]![1]);
    }
  });
});

describe("types", () => {
  it("timeout is a number on ClientOptions and DetectParams", () => {
    expectTypeOf<ClientOptions["timeout"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<DetectParams["timeout"]>().toEqualTypeOf<number | undefined>();
    // Never called: only the types are checked here.
    const rows = (c: OpamiProtect) => {
      void c.detect({ text: "x", timeout: 50 });
      new OpamiProtect({ timeout: 1000 });
    };
    expect(typeof rows).toBe("function");
  });
});
