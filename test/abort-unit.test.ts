// TS-13 (T-47): unit rows for src/abort.ts and for the attempt-signal race in callFetch / readBodyText.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as sdk from "../src/index.js";
import { APIConnectionError, APITimeoutError, OpamiProtectError } from "../src/errors.js";
import { resolveCallSignal, SIGNAL_MESSAGE, throwIfAborted } from "../src/abort.js";
import { callFetch, readBodyText } from "../src/transport.js";
import { expectSdkError } from "./helpers/leak-scan.js";

class CallerAbort extends Error {
  override name = "CallerAbort";
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** Records whether `promise` has settled; attaches handlers so it is never an unhandled rejection. */
function track(promise: Promise<unknown>): { promise: Promise<unknown>; settled: boolean } {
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

/** Lets every pending microtask run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("src/abort.ts is internal", () => {
  it("nothing from it is exported from src/index.ts", () => {
    for (const name of ["resolveCallSignal", "throwIfAborted", "SIGNAL_MESSAGE"]) expect(name in sdk).toBe(false);
  });

  it("SIGNAL_MESSAGE is TS-13's text", () => {
    expect(SIGNAL_MESSAGE).toBe("The signal of this call must be an AbortSignal, for example new AbortController().signal.");
  });
});

describe("resolveCallSignal", () => {
  it.each([undefined, null])("%s → undefined", (value) => {
    expect(resolveCallSignal(value)).toBeUndefined();
  });

  it("a real AbortSignal → the same object", () => {
    const signal = new AbortController().signal;
    expect(resolveCallSignal(signal)).toBe(signal);
    const aborted = AbortSignal.abort();
    expect(resolveCallSignal(aborted)).toBe(aborted);
  });

  it("a duck-typed EventTarget fake (no AbortSignal prototype) → the same object", () => {
    const fake = Object.assign(new EventTarget(), { aborted: false, reason: undefined });
    expect(fake).not.toBeInstanceOf(AbortSignal);
    expect(resolveCallSignal(fake)).toBe(fake);
  });

  it("a plain object with the three members → the same object", () => {
    const fake = { aborted: true, addEventListener() {}, removeEventListener() {} };
    expect(resolveCallSignal(fake)).toBe(fake);
  });

  const INVALID: Array<[string, () => unknown]> = [
    ["{}", () => ({})],
    ['"x"', () => "x"],
    ["a string", () => "SECRET-SIGNAL"],
    ["1", () => 1],
    ["true", () => true],
    ["a function", () => () => {}],
    ["{ aborted: true } (no addEventListener)", () => ({ aborted: true })],
    ["aborted not a boolean", () => ({ aborted: "no", addEventListener() {}, removeEventListener() {} })],
    ["no removeEventListener", () => ({ aborted: false, addEventListener() {} })],
    ["no addEventListener", () => ({ aborted: false, removeEventListener() {} })],
    [
      "an aborted getter that throws",
      () => ({
        get aborted(): boolean {
          throw new Error("aborted getter");
        },
        addEventListener() {},
        removeEventListener() {},
      }),
    ],
    [
      "an addEventListener getter that throws",
      () => ({
        aborted: false,
        get addEventListener(): () => void {
          throw new Error("addEventListener getter");
        },
        removeEventListener() {},
      }),
    ],
  ];

  it.each(INVALID)("%s → OpamiProtectError(SIGNAL_MESSAGE), mayHaveRun false", async (_name, make) => {
    const value = make();
    const err = await expectSdkError(() => resolveCallSignal(value), OpamiProtectError, ["SECRET-SIGNAL"]);
    expect(err.constructor).toBe(OpamiProtectError);
    expect(err.message).toBe(SIGNAL_MESSAGE);
    expect(err.mayHaveRun).toBe(false);
    expect("cause" in err).toBe(false);
  });

  it("does not use instanceof AbortSignal", () => {
    expect(resolveCallSignal.toString().includes("instanceof")).toBe(false);
  });
});

describe("throwIfAborted", () => {
  it("undefined → returns", () => {
    expect(throwIfAborted(undefined)).toBeUndefined();
  });

  it("not aborted → returns", () => {
    expect(throwIfAborted(new AbortController().signal)).toBeUndefined();
  });

  it("aborted → throws the reason itself", async () => {
    const reason = new CallerAbort("stop");
    const signal = AbortSignal.abort(reason);
    const err = await expectSdkError(() => throwIfAborted(signal), CallerAbort);
    expect(err).toBe(reason);
  });

  it("aborted with abort() → throws the same DOMException", async () => {
    const controller = new AbortController();
    controller.abort();
    const err = await expectSdkError(() => throwIfAborted(controller.signal), DOMException);
    expect(err).toBe(controller.signal.reason);
  });

  it("reads aborted and reason; never calls the signal's own throwIfAborted method", async () => {
    const reason = new CallerAbort("duck");
    const own = vi.fn();
    const duck = { aborted: true, reason, throwIfAborted: own } as unknown as AbortSignal;
    const err = await expectSdkError(() => throwIfAborted(duck), CallerAbort);
    expect(err).toBe(reason);
    expect(own).not.toHaveBeenCalled();
  });
});

describe("callFetch and readBodyText race the attempt signal", () => {
  /** The attempt's linked signal, as startAttemptTimer builds it: aborted with the caller's reason. */
  function callerAborted() {
    const caller = new AbortController();
    const timeout = new AbortController();
    const attempt = new AbortController();
    caller.signal.addEventListener("abort", () => attempt.abort(caller.signal.reason), { once: true });
    return { caller, timeout, attempt, signals: { caller: caller.signal, timeout: timeout.signal, attempt: attempt.signal } };
  }

  /** A Response whose own `text` never settles. */
  const stalledBody = () => Object.defineProperty(new Response(""), "text", { value: () => new Promise<string>(() => {}) });

  it("callFetch: the caller aborts during a fetch that never settles → the caller's reason at once", async () => {
    const { caller, signals } = callerAborted();
    const state = track(callFetch(() => new Promise<Response>(() => {}), signals));
    await flush();
    expect(state.settled).toBe(false);
    caller.abort(new CallerAbort("stop"));
    await flush();
    expect(state.settled).toBe(true);
    const err = await expectSdkError(state.promise, CallerAbort);
    expect(err).toBe(caller.signal.reason);
  });

  it("readBodyText: the caller aborts during a body read that never settles → the caller's reason at once", async () => {
    const { caller, signals } = callerAborted();
    const state = track(readBodyText(stalledBody(), signals));
    await flush();
    expect(state.settled).toBe(false);
    caller.abort(new CallerAbort("stop"));
    await flush();
    expect(state.settled).toBe(true);
    const err = await expectSdkError(state.promise, CallerAbort);
    expect(err).toBe(caller.signal.reason);
  });

  it.each(["fetch", "body"] as const)(
    "%s: only attempt aborted (caller and timeout live) → settles at once; toTransportError (unchanged) wraps attempt.reason",
    async (step) => {
      const caller = new AbortController();
      const timeout = new AbortController();
      const attempt = new AbortController();
      const signals = { caller: caller.signal, timeout: timeout.signal, attempt: attempt.signal };
      const state = track(
        step === "fetch" ? callFetch(() => new Promise<Response>(() => {}), signals) : readBodyText(stalledBody(), signals),
      );
      await flush();
      expect(state.settled).toBe(false);
      const reason = new CallerAbort("attempt");
      attempt.abort(reason);
      await flush();
      expect(state.settled).toBe(true);
      const err = await expectSdkError(state.promise, APIConnectionError);
      expect(err.cause).toBe(reason);
    },
  );

  it.each(["fetch", "body"] as const)("%s: with only { timeout }, a fired timeout → APITimeoutError (T-39)", async (step) => {
    const timeout = new AbortController();
    const signals = { timeout: timeout.signal };
    const state = track(
      step === "fetch" ? callFetch(() => new Promise<Response>(() => {}), signals) : readBodyText(stalledBody(), signals),
    );
    await flush();
    expect(state.settled).toBe(false);
    const raw = new DOMException("t", "TimeoutError");
    timeout.abort(raw);
    await flush();
    expect(state.settled).toBe(true);
    const err = await expectSdkError(state.promise, APITimeoutError);
    expect(err.cause).toBe(raw);
  });

  it("with only { timeout } that stays live, the value passes through", async () => {
    const response = new Response("ok");
    const timeout = new AbortController().signal;
    expect(await callFetch(() => Promise.resolve(response), { timeout })).toBe(response);
    expect(await readBodyText(new Response("body"), { timeout })).toBe("body");
  });
});
