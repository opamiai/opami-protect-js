// TS-7 Point 2 (T-12): unit tests for the leak-safe helpers in src/errors.ts,
// on hand-built values. The end-to-end error-path table is in no-key-leak.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONTAINS_SECRET_MAX_OBJECTS,
  OpamiProtectError,
  UNEXPECTED_ERROR_MESSAGE,
  UnauthorizedError,
  containsSecret,
  isCallerAbort,
  redact,
  sanitizeError,
  scrubValue,
  toLeakSafe,
} from "../src/errors.js";
import { assertNoSecrets, TEST_API_KEY } from "./helpers/leak-scan.js";

const KEY = TEST_API_KEY;

/** A caller-defined abort reason. */
class CallerAbort extends Error {
  override name = "CallerAbort";
}

/** A class whose `toString` (on its prototype) shows the key. */
class Token {
  toString(): string {
    return `Bearer ${KEY}`;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

function withStack(stack: string): Error {
  const e = new Error("no key here");
  e.stack = stack; // through the own accessor's setter: the descriptor stays an accessor
  return e;
}

function nestedChain(objects: number): object {
  let o: object = {};
  for (let i = 1; i < objects; i++) o = { next: o };
  return o;
}

const WITH_KEY: Array<[string, () => unknown]> = [
  ["a string", () => `Bearer ${KEY}`],
  ["an Error with the key in message", () => new Error(`bad: Bearer ${KEY}`)],
  ["an Error with the key in stack only (own accessor)", () => withStack(`Error: no key here\n    at ${KEY} (x.js:1:1)`)],
  [
    "the key in cause.cause.message",
    () => new Error("a", { cause: new Error("b", { cause: new Error(`Bearer ${KEY}`) }) }),
  ],
  ["the key in cause.headers.authorization", () => new Error("a", { cause: { headers: { authorization: `Bearer ${KEY}` } } })],
  ["the key in a symbol-keyed property", () => Object.assign(new Error("a"), { [Symbol("detail")]: `Bearer ${KEY}` })],
  [
    "the key behind a getter",
    () =>
      Object.defineProperty(new Error("a"), "token", { get: () => `Bearer ${KEY}`, enumerable: false, configurable: true }),
  ],
  ["the key in an errors[] entry's property", () => new AggregateError([{ detail: `Bearer ${KEY}` }], "several failed")],
  ["a plain object as cause", () => new Error("a", { cause: { info: `Bearer ${KEY}` } })],
  ["a string as cause", () => new Error("a", { cause: `Bearer ${KEY}` })],
  ["a Map key", () => new Error("a", { cause: new Map([[`Bearer ${KEY}`, 1]]) })],
  ["a Map value", () => new Error("a", { cause: new Map([["authorization", `Bearer ${KEY}`]]) })],
  ["a Set entry", () => new Error("a", { cause: new Set([`Bearer ${KEY}`]) })],
  ["a Headers entry", () => new Error("a", { cause: new Headers({ authorization: `Bearer ${KEY}` }) })],
  ["a URLSearchParams entry", () => new URLSearchParams({ key: KEY })],
  [
    "a FormData entry",
    () => {
      const f = new FormData();
      f.append("key", KEY);
      return f;
    },
  ],
  ["any Request (fail safe)", () => new Request("https://example.com/")],
  ["any Response (fail safe)", () => new Response("nothing")],
  ["a class with toString on its prototype", () => new Token()],
  ["a property name holding the key", () => ({ [KEY]: 1 })],
  [
    "a cycle with the key",
    () => {
      const a: Record<string, unknown> = { s: `Bearer ${KEY}` };
      a.self = a;
      return a;
    },
  ],
];

const WITHOUT_KEY: Array<[string, () => unknown]> = [
  ["a string", () => "Bearer opk_other"],
  ["an Error", () => new Error("bad", { cause: { headers: new Headers({ a: "b" }) } })],
  [
    "the key only behind a getter that throws",
    () =>
      Object.defineProperty(new Error("a"), "token", {
        get() {
          throw new Error(`Bearer ${KEY}`);
        },
        configurable: true,
      }),
  ],
  [
    "a cycle without the key",
    () => {
      const a: Record<string, unknown> = { s: "plain" };
      a.self = a;
      return a;
    },
  ],
  ["a Map, a Set and a Date", () => ({ m: new Map([["a", 1]]), s: new Set(["b"]), d: new Date(0) })],
  ["a chain of exactly the cap", () => nestedChain(CONTAINS_SECRET_MAX_OBJECTS)],
];

describe("containsSecret", () => {
  it.each(WITH_KEY)("%s → true", (_name, make) => {
    expect(containsSecret(make(), KEY)).toBe(true);
  });

  it.each(WITHOUT_KEY)("%s → false", (_name, make) => {
    expect(containsSecret(make(), KEY)).toBe(false);
  });

  it("the stack row really reads an own accessor (Node 26)", () => {
    const d = Object.getOwnPropertyDescriptor(withStack("x"), "stack");
    expect(typeof d?.get).toBe("function");
  });

  it("one object past the cap counts as found", () => {
    expect(containsSecret(nestedChain(CONTAINS_SECRET_MAX_OBJECTS + 1), KEY)).toBe(true);
    expect(CONTAINS_SECRET_MAX_OBJECTS).toBe(10_000);
  });

  it("primitives other than strings → false", () => {
    for (const v of [undefined, null, 1, 1n, true, Symbol("opk_secret")]) expect(containsSecret(v, KEY)).toBe(false);
  });
});

describe("scrubValue", () => {
  it.each(WITH_KEY.filter(([name]) => !name.includes("Request") && !name.includes("Response")))(
    "%s → a new value without the key",
    (_name, make) => {
      const v = make();
      const out = scrubValue(v, KEY);
      expect(out).not.toBe(v);
      expect(containsSecret(out, KEY)).toBe(false);
      assertNoSecrets(out);
    },
  );

  it.each(WITHOUT_KEY)("%s → the same reference", (_name, make) => {
    const v = make();
    expect(scrubValue(v, KEY)).toBe(v);
  });

  it("an Error becomes a new Error with the redacted message and name, and no stack, properties or cause", () => {
    const original = Object.assign(new TypeError(`fetch failed: Bearer ${KEY}`, { cause: new Error("inner") }), {
      extra: "x",
    });
    const out = scrubValue(original, KEY) as Error;
    expect(out.constructor).toBe(Error);
    expect(out.message).toBe("fetch failed: Bearer [redacted]");
    expect(out.name).toBe("TypeError");
    expect(Object.hasOwn(out, "cause")).toBe(false);
    expect(Object.hasOwn(out, "extra")).toBe(false);
    expect(out.stack).not.toBe(original.stack);
    expect(out.stack).not.toContain(KEY);
  });

  it("an object with a string message becomes an Error", () => {
    const out = scrubValue({ message: `m ${KEY}`, name: `n ${KEY}` }, KEY) as Error;
    expect(out).toBeInstanceOf(Error);
    expect(out.message).toBe("m [redacted]");
    expect(out.name).toBe("n [redacted]");
  });

  it("anything else becomes the redacted String(value)", () => {
    expect(scrubValue(`Bearer ${KEY}`, KEY)).toBe("Bearer [redacted]");
    expect(scrubValue(new Token(), KEY)).toBe("Bearer [redacted]");
    expect(scrubValue({ a: KEY }, KEY)).toBe("[object Object]");
  });

  it('a value whose String() throws becomes "[unprintable value]"', () => {
    const v = {
      s: KEY,
      toString(): string {
        throw new Error("no");
      },
    };
    expect(scrubValue(v, KEY)).toBe("[unprintable value]");
  });
});

describe("redact", () => {
  it("replaces every occurrence, short keys included", () => {
    expect(redact(`a ${KEY} b ${KEY}`, KEY)).toBe("a [redacted] b [redacted]");
    expect(redact("kayak", "k")).toBe("[redacted]aya[redacted]");
  });
});

/** Every own property descriptor of `o`, getters and setters included, for before/after comparisons. */
function descriptors(o: object): Map<PropertyKey, PropertyDescriptor> {
  return new Map(Reflect.ownKeys(o).map((k) => [k, Object.getOwnPropertyDescriptor(o, k)!]));
}

describe("sanitizeError", () => {
  const REAL: Array<[string, () => OpamiProtectError]> = [
    ["OpamiProtectError", () => new OpamiProtectError(`bad: Bearer ${KEY}`, { mayHaveRun: true })],
    ["a subclass (UnauthorizedError)", () => new UnauthorizedError(`bad: Bearer ${KEY}`, { status: 401, requestId: `req_${KEY}` })],
  ];

  it.each(REAL)("a real %s with the key in the message: message and stack redacted, stack a data property, keys kept", (_n, make) => {
    const err = make();
    expect(err.stack).toContain(KEY);
    expect(typeof Object.getOwnPropertyDescriptor(err, "stack")?.get).toBe("function");
    const keys = Object.keys(err);
    const mayHaveRun = Object.getOwnPropertyDescriptor(err, "mayHaveRun");

    const out = sanitizeError(err, KEY); // a TypeError here fails the test

    expect(out).toBe(err);
    expect(err.message).toBe("bad: Bearer [redacted]");
    expect(err.stack).not.toContain(KEY);
    expect(err.stack).toContain("[redacted]");
    const stack = Object.getOwnPropertyDescriptor(err, "stack")!;
    expect("value" in stack).toBe(true);
    expect(stack.enumerable).toBe(false);
    expect(Object.keys(err)).toEqual(keys);
    expect(Object.getOwnPropertyDescriptor(err, "mayHaveRun")).toEqual(mayHaveRun);
    assertNoSecrets(err);
  });

  it("redacts string properties of a subclass and leaves the other primitives alone", () => {
    const err = new UnauthorizedError("m", { status: 401, requestId: `req_${KEY}`, retryAfter: 3 });
    sanitizeError(err, KEY);
    expect(err.requestId).toBe("req_[redacted]");
    expect(err.status).toBe(401);
    expect(err.retryAfter).toBe(3);
    expect(err.code).toBe("unauthorized");
    expect(err.mayHaveRun).toBe(false);
  });

  it("an own string property and own accessors with a setter that hold the key are redacted", () => {
    const err = new OpamiProtectError("m");
    Object.defineProperty(err, "detail", { value: `x ${KEY}`, writable: true, enumerable: true, configurable: false });
    let fixed = `Bearer ${KEY}`;
    const setter = vi.fn((v: string) => {
      fixed = v;
    });
    Object.defineProperty(err, "fixedToken", { get: () => fixed, set: setter, enumerable: false, configurable: false });
    let loose = `Bearer ${KEY}`;
    Object.defineProperty(err, "looseToken", {
      get: () => loose,
      set: (v: string) => {
        loose = v;
      },
      enumerable: true,
      configurable: true,
    });

    sanitizeError(err, KEY);

    expect((err as unknown as { detail: string }).detail).toBe("x [redacted]");
    expect((err as unknown as { fixedToken: string }).fixedToken).toBe("Bearer [redacted]");
    expect(setter).toHaveBeenCalledTimes(1);
    expect(typeof Object.getOwnPropertyDescriptor(err, "fixedToken")?.get).toBe("function"); // non-configurable: the setter path
    expect(Object.getOwnPropertyDescriptor(err, "looseToken")).toEqual({
      value: "Bearer [redacted]",
      writable: true,
      enumerable: true,
      configurable: true,
    });
    assertNoSecrets(err);
  });

  it("object properties are scrubbed; without the key they keep their identity", () => {
    const clean = new Error("clean");
    const dirty = new Error(`Bearer ${KEY}`);
    const withCause = new OpamiProtectError("m", { cause: dirty });
    const cleanCause = new OpamiProtectError("m", { cause: clean });
    const withErrors = Object.assign(new OpamiProtectError("m"), { errors: [clean, dirty] });

    sanitizeError(withCause, KEY);
    sanitizeError(cleanCause, KEY);
    sanitizeError(withErrors, KEY);

    expect(withCause.cause).not.toBe(dirty);
    expect((withCause.cause as Error).message).toBe("Bearer [redacted]");
    expect(cleanCause.cause).toBe(clean);
    const errors = (withErrors as unknown as { errors: unknown[] }).errors;
    expect(Array.isArray(errors)).toBe(true);
    expect(errors[0]).toBe(clean);
    expect((errors[1] as Error).message).toBe("Bearer [redacted]");
    for (const e of [withCause, cleanCause, withErrors]) assertNoSecrets(e);
  });

  it("a second run writes nothing and gives the same result", () => {
    const err = new UnauthorizedError(`bad: Bearer ${KEY}`, { status: 401, requestId: `req_${KEY}` });
    let token = `Bearer ${KEY}`;
    const setter = vi.fn((v: string) => {
      token = v;
    });
    Object.defineProperty(err, "token", { get: () => token, set: setter, configurable: false });
    Object.defineProperty(err, "cause", { value: new Error(`c ${KEY}`), writable: true, configurable: true });

    sanitizeError(err, KEY);
    const after = descriptors(err);
    const values = Reflect.ownKeys(err).map((k) => (err as unknown as Record<PropertyKey, unknown>)[k]);
    expect(setter).toHaveBeenCalledTimes(1);

    const define = vi.spyOn(Object, "defineProperty");
    sanitizeError(err, KEY);
    const defineCalls = define.mock.calls.length;
    define.mockRestore();
    expect(defineCalls).toBe(0);

    expect(setter).toHaveBeenCalledTimes(1);
    expect(descriptors(err)).toEqual(after);
    expect(Reflect.ownKeys(err).map((k) => (err as unknown as Record<PropertyKey, unknown>)[k])).toEqual(values);
  });

  it("an error without the key is not written at all", () => {
    const err = new UnauthorizedError("clean", { status: 401 });
    const before = descriptors(err);
    const define = vi.spyOn(Object, "defineProperty");
    sanitizeError(err, KEY);
    const defineCalls = define.mock.calls.length;
    define.mockRestore();
    expect(defineCalls).toBe(0);
    expect(descriptors(err)).toEqual(before);
  });

  it("never throws: a throwing getter, a throwing setter and a frozen property are left as they are", () => {
    const err = new OpamiProtectError(`m ${KEY}`);
    Object.defineProperty(err, "bad", {
      get() {
        throw new Error("no");
      },
      configurable: false,
    });
    Object.defineProperty(err, "badSet", {
      get: () => KEY,
      set() {
        throw new Error("no");
      },
      configurable: false,
    });
    Object.defineProperty(err, "frozen", { value: KEY, writable: false, configurable: false });
    expect(sanitizeError(err, KEY)).toBe(err);
    expect(err.message).toBe("m [redacted]");
    expect((err as unknown as { frozen: string }).frozen).toBe(KEY);
  });
});

/** A signal-like object (as `resolveCallSignal` accepts) whose getters are under the test's control. */
function signalLike(props: PropertyDescriptorMap): AbortSignal {
  return Object.defineProperties({ addEventListener() {}, removeEventListener() {} }, props) as unknown as AbortSignal;
}

describe("isCallerAbort", () => {
  it("true only for an aborted signal whose reason is err", () => {
    const c = new AbortController();
    const reason = new CallerAbort("stop");
    expect(isCallerAbort(reason, c.signal)).toBe(false);
    c.abort(reason);
    expect(isCallerAbort(reason, c.signal)).toBe(true);
    expect(isCallerAbort(new CallerAbort("stop"), c.signal)).toBe(false);
    expect(isCallerAbort(reason, undefined)).toBe(false);
    expect(isCallerAbort(reason, null)).toBe(false);
  });

  it("a throwing aborted or reason getter → false", () => {
    const err = new Error("x");
    const throwing = () => {
      throw new Error("getter");
    };
    expect(isCallerAbort(err, signalLike({ aborted: { get: throwing }, reason: { value: err } }))).toBe(false);
    expect(isCallerAbort(err, signalLike({ aborted: { value: true }, reason: { get: throwing } }))).toBe(false);
  });
});

describe("toLeakSafe", () => {
  it("the caller's abort reason with the key → the same object, unchanged", () => {
    const c = new AbortController();
    const reason = new CallerAbort(`stop ${KEY}`);
    const stack = reason.stack;
    c.abort(reason);
    const out = toLeakSafe(reason, c.signal, KEY);
    expect(out).toBe(reason);
    expect(reason.message).toBe(`stop ${KEY}`);
    expect(reason.stack).toBe(stack);
    expect(typeof Object.getOwnPropertyDescriptor(reason, "stack")?.get).toBe("function");
  });

  it("an OpamiProtectError with the key → the same object, redacted", () => {
    const err = new UnauthorizedError(`bad ${KEY}`, { status: 401 });
    const out = toLeakSafe(err, undefined, KEY);
    expect(out).toBe(err);
    expect(err.message).toBe("bad [redacted]");
    assertNoSecrets(out);
  });

  it.each([true, false])(
    "an OpamiProtectError (mayHaveRun %s) with the key in a non-configurable, non-writable property → a new OpamiProtectError",
    (mayHaveRun) => {
      const err = new OpamiProtectError(`bad ${KEY}`, { mayHaveRun });
      Object.defineProperty(err, "detail", { value: `Bearer ${KEY}`, enumerable: true, writable: false, configurable: false });
      const out = toLeakSafe(err, undefined, KEY) as OpamiProtectError;
      expect(out).not.toBe(err);
      expect(out.constructor).toBe(OpamiProtectError);
      expect(out.message).toBe(UNEXPECTED_ERROR_MESSAGE);
      expect(out.mayHaveRun).toBe(mayHaveRun);
      expect(out.cause).toBeInstanceOf(Error);
      assertNoSecrets(out);
    },
  );

  it("a RangeError with the key → OpamiProtectError, mayHaveRun true, scrubbed cause", () => {
    const err = new RangeError(`bad response: Bearer ${KEY}`);
    const out = toLeakSafe(err, undefined, KEY) as OpamiProtectError;
    expect(out.constructor).toBe(OpamiProtectError);
    expect(out.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(out.mayHaveRun).toBe(true);
    expect((out.cause as Error).message).toBe("bad response: Bearer [redacted]");
    expect((out.cause as Error).name).toBe("RangeError");
    assertNoSecrets(out);
  });

  it("a RangeError without the key → the same object", () => {
    const err = new RangeError("bad response");
    expect(toLeakSafe(err, undefined, KEY)).toBe(err);
  });

  it("a string with the key → OpamiProtectError with the redacted string as cause", () => {
    const out = toLeakSafe(`Bearer ${KEY}`, undefined, KEY) as OpamiProtectError;
    expect(out.constructor).toBe(OpamiProtectError);
    expect(out.cause).toBe("Bearer [redacted]");
  });

  it("an aborted signal whose reason is another value: err is treated as a normal error", () => {
    const c = new AbortController();
    c.abort(new CallerAbort("stop"));
    const err = new OpamiProtectError(`bad ${KEY}`);
    expect(toLeakSafe(err, c.signal, KEY)).toBe(err);
    expect(err.message).toBe("bad [redacted]");
  });

  describe("a signal-like object whose getter throws: no throw, err treated as a normal error", () => {
    const throwing = () => {
      throw new Error("getter");
    };
    const SIGNALS: Array<[string, (err: unknown) => AbortSignal]> = [
      ["aborted getter throws", (err) => signalLike({ aborted: { get: throwing }, reason: { value: err } })],
      ["reason getter throws", () => signalLike({ aborted: { value: true }, reason: { get: throwing } })],
    ];

    it.each(SIGNALS)("%s, an OpamiProtectError with the key → redacted", (_n, make) => {
      const err = new OpamiProtectError(`bad ${KEY}`);
      const out = toLeakSafe(err, make(err), KEY);
      expect(out).toBe(err);
      expect(err.message).toBe("bad [redacted]");
      assertNoSecrets(out);
    });

    it.each(SIGNALS)("%s, a clean RangeError → the same object", (_n, make) => {
      const err = new RangeError("clean");
      expect(toLeakSafe(err, make(err), KEY)).toBe(err);
    });

    it.each(SIGNALS)("%s, a RangeError with the key → replaced", (_n, make) => {
      const err = new RangeError(`bad ${KEY}`);
      const out = toLeakSafe(err, make(err), KEY);
      expect(out).toBeInstanceOf(OpamiProtectError);
      assertNoSecrets(out);
    });
  });
});
