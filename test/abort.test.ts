// TS-13 (T-47): R-13's acceptance test, per-call abort. Every in-flight, body-read and wait row runs over both
// calls (detect and protect) and both reasons (abort() → DOMException, abort(new CallerAbort) → CallerAbort).
// The network is never reached: every client gets a fetch from createAbortAwareFetch.
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  APIConnectionError,
  InvalidRequestError,
  OpamiProtect,
  OpamiProtectError,
  type ClientOptions,
  type DetectParams,
  type FetchLike,
  type ProtectOptions,
} from "../src/index.js";
import { SIGNAL_MESSAGE } from "../src/abort.js";
import { CALL_TIMEOUT_MESSAGE } from "../src/timeout.js";
import { createAbortAwareFetch } from "./helpers/abort-fetch.js";
import { expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";
import { apiError, sequence, type Responder } from "./helpers/mock-api.js";

const CUSTOMER_TEXT = "SECRET-TEXT"; // T-18 exports this from leak-scan.ts
const SECRETS = [TEST_API_KEY, CUSTOMER_TEXT];

/** A test-local abort reason, so identity checks cannot pass by accident on a DOMException. */
class CallerAbort extends Error {
  override name = "CallerAbort";
}

const FAKE_TIMERS = { toFake: ["setTimeout", "clearTimeout", "Date"] } as Parameters<typeof vi.useFakeTimers>[0];

beforeEach(() => {
  vi.useFakeTimers(FAKE_TIMERS);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A 200 with placeholders, valid for both detect() and protect() on CUSTOMER_TEXT. */
const ok = (): Responder => () =>
  new Response(
    JSON.stringify({
      request_id: "req_abort",
      model: "protect-v1",
      detections: [{ text: "SECRET", type: "person.name.first", start: 0, end: 6, entity_id: "person.name#1" }],
      usage: { characters: 11, cost_eur: "0.00001100" },
      placeholder_text: "[PERSON_1]-TEXT",
      placeholders: [{ placeholder: "[PERSON_1]", entity_id: "person.name#1", type: "person.name.first", text: "SECRET" }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );

/** A client with the test key, a 60 s timeout and default maxRetries (2), sending to `fetch`. */
function client(fetch: FetchLike, options: ClientOptions = {}): OpamiProtect {
  return new OpamiProtect({ apiKey: TEST_API_KEY, fetch, timeout: 60_000, ...options });
}

type Call = (c: OpamiProtect, signal: unknown, extra?: { timeout?: number }) => Promise<unknown>;
type ReasonClass = new (...args: any[]) => unknown;
type Abort = (controller: AbortController) => void;

const CALLS: Array<[string, Call]> = [
  ["detect", (c, signal, extra = {}) => c.detect({ text: CUSTOMER_TEXT, signal, ...extra } as DetectParams)],
  ["protect", (c, signal, extra = {}) => c.protect(CUSTOMER_TEXT, { signal, ...extra } as ProtectOptions)],
];

const REASONS: Array<[string, ReasonClass, Abort]> = [
  ["abort() → DOMException", DOMException, (controller) => controller.abort()],
  ["abort(new CallerAbort) → CallerAbort", CallerAbort, (controller) => controller.abort(new CallerAbort("stop"))],
];

/** Every (call, reason) pair. */
const GRID = CALLS.flatMap(([callName, call]) =>
  REASONS.map(([reasonName, cls, abort]) => [callName, reasonName, call, cls, abort] as const),
);

/** Records whether `promise` has settled; attaches handlers so it is never an unhandled rejection. */
function track<T>(promise: Promise<T>): { promise: Promise<T>; settled: boolean } {
  const state = { promise, settled: false };
  promise.then(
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
async function flushIo(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** Expects `promise` to reject with exactly `controller.signal.reason`, of class `cls`. */
async function expectReason(promise: Promise<unknown>, cls: ReasonClass, controller: AbortController): Promise<unknown> {
  const err = await expectSdkError(promise, cls, SECRETS);
  expect(err).toBe(controller.signal.reason);
  expect(err).not.toBeInstanceOf(APIConnectionError);
  return err;
}

describe("1. pre-aborted", () => {
  const FORMS: Array<[string, (abort: Abort) => AbortSignal]> = [
    [
      "AbortSignal.abort(reason)",
      (abort) => {
        const probe = new AbortController();
        abort(probe);
        // With no argument, AbortSignal.abort() gives a DOMException, as abort() does.
        return probe.signal.reason instanceof CallerAbort ? AbortSignal.abort(probe.signal.reason) : AbortSignal.abort();
      },
    ],
    [
      "a controller aborted before the call",
      (abort) => {
        const controller = new AbortController();
        abort(controller);
        return controller.signal;
      },
    ],
  ];

  it.each(
    GRID.flatMap(([c, r, call, cls, abort]) => FORMS.map(([form, make]) => [c, r, form, call, cls, abort, make] as const)),
  )(
    "%s, %s, %s → the reason, 0 requests, no timer, no listener",
    async (_c, _r, _form, call, cls, abort, make) => {
      const f = createAbortAwareFetch("honour");
      const signal = make(abort);
      const add = vi.spyOn(signal, "addEventListener");
      const err = await expectSdkError(call(client(f.fetch), signal), cls, SECRETS);
      expect(err).toBe(signal.reason);
      expect(f.calls).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(add).not.toHaveBeenCalled();
    },
  );
});

describe("2. in flight, the fetch honours init.signal", () => {
  it.each(GRID)("%s, %s → the reason at once, 1 request, init.signal aborted with it", async (_c, _r, call, cls, abort) => {
    const f = createAbortAwareFetch("honour");
    const controller = new AbortController();
    const state = track(call(client(f.fetch), controller.signal));
    await vi.advanceTimersByTimeAsync(10);
    expect(state.settled).toBe(false);
    expect(f.calls).toHaveLength(1);
    abort(controller);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    await expectReason(state.promise, cls, controller);
    expect(f.calls[0]!.init.signal!.aborted).toBe(true);
    expect(f.calls[0]!.init.signal!.reason).toBe(controller.signal.reason);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("3. in flight, the fetch rejects with its own AbortError", () => {
  it.each(GRID)("%s, %s → the caller's reason, not the custom DOMException", async (_c, _r, call, cls, abort) => {
    const f = createAbortAwareFetch("own-error");
    const controller = new AbortController();
    const state = track(call(client(f.fetch), controller.signal));
    await vi.advanceTimersByTimeAsync(10);
    abort(controller);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    const err = await expectReason(state.promise, cls, controller);
    expect(f.ownErrors).toHaveLength(1); // the fetch did reject with its own error
    expect(err).not.toBe(f.ownErrors[0]);
    expect(f.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("4. in flight, the fetch ignores init.signal and never settles", () => {
  it.each(GRID)("%s, %s → the reason at once, no timer, the caller listener removed", async (_c, _r, call, cls, abort) => {
    const f = createAbortAwareFetch("ignore");
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const state = track(call(client(f.fetch), controller.signal));
    await vi.advanceTimersByTimeAsync(10);
    abort(controller);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    await expectReason(state.promise, cls, controller);
    expect(vi.getTimerCount()).toBe(0);
    expect(add).toHaveBeenCalledTimes(1); // startAttemptTimer's link
    expect(add.mock.calls[0]![0]).toBe("abort");
    expect(remove).toHaveBeenCalledWith("abort", add.mock.calls[0]![1]);
    expect(f.calls).toHaveLength(1);
  });
});

describe("5. a late result after the abort", () => {
  /** Collects unhandled rejections while `run` runs. */
  async function unhandledDuring(run: () => Promise<void>): Promise<unknown[]> {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      await run();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    return unhandled;
  }

  it.each(GRID)("%s, %s → a late Response has its body cancelled", async (_c, _r, call, cls, abort) => {
    const f = createAbortAwareFetch("late");
    const controller = new AbortController();
    const state = track(call(client(f.fetch), controller.signal));
    await vi.advanceTimersByTimeAsync(10);
    abort(controller);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    await expectReason(state.promise, cls, controller);
    const cancel = vi.fn();
    const unhandled = await unhandledDuring(async () => {
      f.resolveLate(new Response(new ReadableStream<Uint8Array>({ cancel }), { status: 200 }));
      await flushIo();
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
    expect(f.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(GRID)("%s, %s → a late rejection is ignored", async (_c, _r, call, cls, abort) => {
    const f = createAbortAwareFetch("late");
    const controller = new AbortController();
    const state = track(call(client(f.fetch), controller.signal));
    await vi.advanceTimersByTimeAsync(10);
    abort(controller);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    await expectReason(state.promise, cls, controller);
    const unhandled = await unhandledDuring(async () => {
      f.rejectLate(new TypeError("late"));
      await flushIo();
    });
    expect(unhandled).toEqual([]);
    expect(f.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("6. during the body read", () => {
  const MODES = ["error-with-reason", "ignore"] as const;
  it.each(GRID.flatMap(([c, r, call, cls, abort]) => MODES.map((onAbort) => [c, r, onAbort, call, cls, abort] as const)))(
    "%s, %s, the stream on abort: %s → the reason at once, 1 request",
    async (_c, _r, onAbort, call, cls, abort) => {
      const f = createAbortAwareFetch("stalled-body", { onAbort });
      const controller = new AbortController();
      const state = track(call(client(f.fetch), controller.signal));
      await vi.advanceTimersByTimeAsync(10);
      expect(state.settled).toBe(false);
      abort(controller);
      await vi.advanceTimersByTimeAsync(0);
      expect(state.settled).toBe(true);
      await expectReason(state.promise, cls, controller);
      expect(f.calls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe("7. during the wait before a retry", () => {
  it.each(GRID)("%s, %s at +1000 ms → the reason, no further request, no timer", async (_c, _r, call, cls, abort) => {
    const responder = sequence(apiError(503, "service_unavailable", { retryAfter: 5 }), ok());
    const f = createAbortAwareFetch("respond", { responder });
    const controller = new AbortController();
    const state = track(call(client(f.fetch), controller.signal));
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.settled).toBe(false);
    expect(f.calls).toHaveLength(1);
    abort(controller);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    await expectReason(state.promise, cls, controller);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("8. between the end of the wait and the next attempt", () => {
  it.each(GRID)("%s, %s → the reason, no further request", async (_c, _r, call, cls, abort) => {
    const responder = sequence(apiError(503, "service_unavailable", { retryAfter: 5 }), ok());
    const f = createAbortAwareFetch("respond", { responder });
    const controller = new AbortController();
    const state = track(call(client(f.fetch), controller.signal));

    // 1. The 503 is handled and the wait starts; no time is advanced.
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 10 && vi.getTimerCount() !== 1; i++) await vi.advanceTimersByTimeAsync(0);
    // 2. The wait has started: one request, and the one timer is sleep's (the attempt timer was disposed).
    expect(f.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1);
    expect(state.settled).toBe(false);
    // 3. Synchronous: the wait's timer fires, sleep removes its listener and resolves.
    vi.advanceTimersByTime(5000);
    // 4. Nothing is pending: the abort below cannot reach sleep's timer or an attempt's race.
    expect(vi.getTimerCount()).toBe(0);
    // 5. Same synchronous tick.
    abort(controller);
    // 6.
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    await expectReason(state.promise, cls, controller);
    expect(f.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(f.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("9. after success", () => {
  it.each(CALLS)("%s: an abort after the call has no effect, and no listener is left", async (_c, call) => {
    const f = createAbortAwareFetch("respond", { responder: ok() });
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const result = await call(client(f.fetch), controller.signal);
    const before = JSON.stringify(result);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.stringify(result)).toBe(before);
    expect(add).toHaveBeenCalledTimes(remove.mock.calls.length);
    expect(add).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(CALLS)("%s: three calls with one long-lived signal → every listener removed after each", async (_c, call) => {
    const f = createAbortAwareFetch("respond", { responder: ok() });
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const c = client(f.fetch);
    for (let n = 1; n <= 3; n++) {
      await call(c, controller.signal);
      expect(add).toHaveBeenCalledTimes(n);
      for (const [type, listener] of add.mock.calls) expect(remove).toHaveBeenCalledWith(type, listener);
      expect(remove).toHaveBeenCalledTimes(n);
    }
    expect(f.calls).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("10. the signal check", () => {
  const throwingAborted = () =>
    ({
      get aborted(): boolean {
        throw new Error("aborted getter");
      },
      addEventListener() {},
      removeEventListener() {},
    }) as unknown;

  const INVALID: Array<[string, () => unknown]> = [
    ["{}", () => ({})],
    ['"x"', () => "x"],
    ["a string holding the customer text", () => CUSTOMER_TEXT],
    ["1", () => 1],
    ["true", () => true],
    ["{ aborted: true } (no addEventListener)", () => ({ aborted: true })],
    ["an object whose aborted getter throws", throwingAborted],
  ];

  it.each(CALLS.flatMap(([callName, call]) => INVALID.map(([name, make]) => [callName, name, call, make] as const)))(
    "%s, signal %s → OpamiProtectError(SIGNAL_MESSAGE), 0 requests",
    async (_c, _name, call, make) => {
      const f = createAbortAwareFetch("honour");
      const value = make();
      const err = await expectSdkError(call(client(f.fetch), value), OpamiProtectError, SECRETS);
      expect(err.constructor).toBe(OpamiProtectError);
      expect(err.message).toBe(SIGNAL_MESSAGE);
      expect(err.mayHaveRun).toBe(false);
      if (typeof value !== "object" && String(value).length > 1) expect(err.message.includes(String(value))).toBe(false);
      expect(f.calls).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(CALLS.flatMap(([callName, call]) => [null, undefined].map((value) => [callName, value, call] as const)))(
    "%s, signal %s → success",
    async (_c, value, call) => {
      const f = createAbortAwareFetch("respond", { responder: ok() });
      const result = (await call(client(f.fetch), value)) as { requestId: string };
      expect(result.requestId).toBe("req_abort");
      expect(f.calls).toHaveLength(1);
    },
  );

  /** A duck-typed signal built on EventTarget, with no AbortSignal prototype. */
  class FakeSignal extends EventTarget {
    aborted = false;
    reason: unknown = undefined;
    abort(reason: unknown): void {
      this.aborted = true;
      this.reason = reason;
      this.dispatchEvent(new Event("abort"));
    }
  }

  it.each(CALLS)("%s, a duck-typed EventTarget signal aborted in flight → its reason", async (_c, call) => {
    const f = createAbortAwareFetch("honour");
    const signal = new FakeSignal();
    expect(signal).not.toBeInstanceOf(AbortSignal);
    const state = track(call(client(f.fetch), signal));
    await vi.advanceTimersByTimeAsync(10);
    signal.abort(new CallerAbort("fake"));
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    const err = await expectSdkError(state.promise, CallerAbort, SECRETS);
    expect(err).toBe(signal.reason);
    expect(f.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(CALLS)("%s, pre-aborted and timeout: 0 → the timeout argument error first, 0 requests", async (_c, call) => {
    const f = createAbortAwareFetch("honour");
    const signal = AbortSignal.abort(new CallerAbort("early"));
    const err = await expectSdkError(call(client(f.fetch), signal, { timeout: 0 }), OpamiProtectError, SECRETS);
    expect(err.constructor).toBe(OpamiProtectError);
    expect(err.message).toBe(CALL_TIMEOUT_MESSAGE);
    expect(f.calls).toHaveLength(0);
  });

  describe("counting getter: the signal is read exactly once per call", () => {
    /** `detect(params)` / `protect(text, options)` where `signal` is a getter that counts its reads. */
    const GETTER_CALLS: Array<[string, (c: OpamiProtect, get: () => unknown) => Promise<unknown>]> = [
      [
        "detect",
        (c, get) =>
          c.detect({
            text: CUSTOMER_TEXT,
            get signal() {
              return get() as AbortSignal;
            },
          }),
      ],
      [
        "protect",
        (c, get) =>
          c.protect(CUSTOMER_TEXT, {
            get signal() {
              return get() as AbortSignal;
            },
          }),
      ],
    ];

    function counted(value: unknown) {
      const counter = { reads: 0 };
      return {
        counter,
        get: () => {
          counter.reads++;
          return value;
        },
      };
    }

    it.each(GETTER_CALLS)("%s: (i) a success", async (_c, run) => {
      const f = createAbortAwareFetch("respond", { responder: ok() });
      const { counter, get } = counted(new AbortController().signal);
      await run(client(f.fetch), get);
      expect(counter.reads).toBe(1);
    });

    it.each(GETTER_CALLS)("%s: (ii) a 400 API error", async (_c, run) => {
      const f = createAbortAwareFetch("respond", { responder: apiError(400, "invalid_request") });
      const { counter, get } = counted(new AbortController().signal);
      await expectSdkError(run(client(f.fetch), get), InvalidRequestError, SECRETS);
      expect(counter.reads).toBe(1);
    });

    it.each(GETTER_CALLS)("%s: (iii) an in-flight abort", async (_c, run) => {
      const f = createAbortAwareFetch("honour");
      const controller = new AbortController();
      const { counter, get } = counted(controller.signal);
      const state = track(run(client(f.fetch), get));
      await vi.advanceTimersByTimeAsync(10);
      controller.abort(new CallerAbort("stop"));
      await expectReason(state.promise, CallerAbort, controller);
      expect(counter.reads).toBe(1);
    });

    it.each(GETTER_CALLS)("%s: (iv) a pre-aborted signal", async (_c, run) => {
      const f = createAbortAwareFetch("honour");
      const signal = AbortSignal.abort(new CallerAbort("early"));
      const { counter, get } = counted(signal);
      const err = await expectSdkError(run(client(f.fetch), get), CallerAbort, SECRETS);
      expect(err).toBe(signal.reason);
      expect(counter.reads).toBe(1);
      expect(f.calls).toHaveLength(0);
    });

    it.each(GETTER_CALLS)("%s: (v) an object whose aborted getter throws", async (_c, run) => {
      const f = createAbortAwareFetch("honour");
      const { counter, get } = counted(throwingAborted());
      const err = await expectSdkError(run(client(f.fetch), get), OpamiProtectError, SECRETS);
      expect(err.message).toBe(SIGNAL_MESSAGE);
      expect(counter.reads).toBe(1);
      expect(f.calls).toHaveLength(0);
    });
  });
});

describe("11. an SDK error as the reason", () => {
  it.each(CALLS)("%s: abort(new APIConnectionError(mayHaveRun: false)) in flight → that object, not retried", async (_c, call) => {
    const random = vi.spyOn(Math, "random");
    const f = createAbortAwareFetch("honour");
    const controller = new AbortController();
    const reason = new APIConnectionError("x", { mayHaveRun: false });
    const state = track(call(client(f.fetch), controller.signal));
    await vi.advanceTimersByTimeAsync(10);
    controller.abort(reason);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.settled).toBe(true);
    const err = await expectSdkError(state.promise, APIConnectionError, SECRETS);
    expect(err).toBe(reason);
    expect(err).toBe(controller.signal.reason);
    expect(f.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    // withRetries' guard throws before any retry delay is worked out: no backoff jitter was drawn.
    expect(random).not.toHaveBeenCalled();
  });
});

describe("12. types", () => {
  it("signal is an AbortSignal on detect() and protect()", () => {
    expectTypeOf<NonNullable<DetectParams["signal"]>>().toEqualTypeOf<AbortSignal>();
    expectTypeOf<NonNullable<ProtectOptions["signal"]>>().toEqualTypeOf<AbortSignal>();
    const c = client(createAbortAwareFetch("ignore").fetch);
    const signal = new AbortController().signal;
    // Compile-time only: never called.
    const compileOnly = () => {
      void c.detect({ text: CUSTOMER_TEXT, signal });
      void c.protect(CUSTOMER_TEXT, { signal });
      // @ts-expect-error a plain object is not an AbortSignal
      void c.detect({ text: CUSTOMER_TEXT, signal: {} });
      // @ts-expect-error a plain object is not an AbortSignal
      void c.protect(CUSTOMER_TEXT, { signal: {} });
    };
    expect(typeof compileOnly).toBe("function");
  });
});
