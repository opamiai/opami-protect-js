// TS-25 Point 1 (T-17): unit tests for the customer-text helpers in src/errors.ts, on hand-built values.
// The end-to-end error-path table for customer text is T-18's no-customer-text-leak.test.ts.
// File names must not contain the test secrets: paths appear in `stack`.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APIError,
  CUSTOMER_TEXT_REMOVED,
  InvalidRequestError,
  InvalidTextError,
  MESSAGE_REMOVED,
  ORIGINAL_ERROR_REMOVED_MESSAGE,
  OpamiProtectError,
  STACK_FRAMES_REMOVED,
  UNEXPECTED_CUSTOMER_TEXT_MESSAGE,
  UNEXPECTED_ERROR_MESSAGE,
  apiMessageRemoved,
  MAY_HAVE_RUN_NOTE,
  customerSecrets,
  sanitizeCustomerText,
  scrubCustomerValue,
  toLeakSafe,
  unexpected,
} from "../src/errors.js";
import { assertNoSecrets, TEST_API_KEY } from "./helpers/leak-scan.js";

const KEY = TEST_API_KEY;
const TEXT = "SECRET-TEXT";
const SEED = "SECRET-SEED";
const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const TRICKY = 'a\nb"c';
const TRICKY_JSON = JSON.stringify(TRICKY).slice(1, -1);

/** A caller-defined abort reason. */
class CallerAbort extends Error {
  override name = "CallerAbort";
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** A real `APIError` (status 400, known code `invalid_request`, UUID request id, retryAfter 3). */
function apiErr(message: string, init: Partial<ConstructorParameters<typeof APIError>[1]> = {}, mayHaveRun = false): APIError {
  return new APIError(
    message,
    { status: 400, code: "invalid_request", requestId: UUID, retryAfter: 3, ...init },
    { mayHaveRun },
  );
}

/** Reads every own property's value (getters called), for "nothing changed" checks. */
function ownValues(o: object): Map<PropertyKey, unknown> {
  const out = new Map<PropertyKey, unknown>();
  for (const k of Reflect.ownKeys(o)) {
    const d = Object.getOwnPropertyDescriptor(o, k)!;
    out.set(k, "value" in d ? d.value : d.get?.call(o));
  }
  return out;
}

describe("customerSecrets", () => {
  it("gives the text and the seed", () => {
    expect(customerSecrets({ text: TEXT, seed: SEED })).toEqual([TEXT, SEED]);
  });

  it.each([
    ["an empty string", ""],
    ["a space", " "],
    ["newline and tab", "\n\t"],
    ["a number", 42],
    ["undefined", undefined],
    ["null", null],
  ])("skips %s", (_name, v) => {
    expect(customerSecrets({ text: v, seed: v })).toEqual([]);
    expect(customerSecrets({ text: v, seed: SEED })).toEqual([SEED]);
  });

  it("gives one entry when text and seed are equal", () => {
    expect(customerSecrets({ text: TEXT, seed: TEXT })).toEqual([TEXT]);
  });

  it("gives the raw and the JSON-escaped form of a text with a newline and a quote, raw first", () => {
    const out = customerSecrets({ text: TRICKY });
    expect(out).toEqual([TRICKY, TRICKY_JSON]);
    expect(out[1]).toBe('a\\nb\\"c');
    expect(out[1]).toHaveLength(7);
  });

  it("gives one entry for a text with nothing to escape", () => {
    expect(customerSecrets({ text: TEXT })).toEqual([TEXT]);
  });

  it("does not add a seed equal to the text's escaped form twice", () => {
    const out = customerSecrets({ text: TRICKY, seed: TRICKY_JSON });
    expect(out).toEqual([TRICKY, TRICKY_JSON, JSON.stringify(TRICKY_JSON).slice(1, -1)]);
    expect(new Set(out).size).toBe(out.length);
  });

  it("orders text, text escaped, seed, seed escaped", () => {
    expect(customerSecrets({ text: "a\nb", seed: 'c"d' })).toEqual(["a\nb", "a\\nb", 'c"d', 'c\\"d']);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a number", 42],
    ["a string", TEXT],
    ["a throwing text getter", { get text(): string { throw new Error("boom"); }, seed: SEED }],
    ["a throwing seed getter", { text: TEXT, get seed(): string { throw new Error("boom"); } }],
  ])("gives [] without throwing for %s", (_name, v) => {
    expect(customerSecrets(v)).toEqual([]);
  });

  it("reads each getter once", () => {
    const reads = { text: 0, seed: 0 };
    const holder = {
      get text() {
        reads.text++;
        return TEXT;
      },
      get seed() {
        reads.seed++;
        return SEED;
      },
    };
    expect(customerSecrets(holder)).toEqual([TEXT, SEED]);
    expect(reads).toEqual({ text: 1, seed: 1 });
  });
});

describe("scrubCustomerValue", () => {
  it("returns the same reference when clean or when the list is empty", () => {
    const clean = new Error("fine");
    expect(scrubCustomerValue(clean, [TEXT])).toBe(clean);
    const dirty = new Error(`bad ${TEXT}`);
    expect(scrubCustomerValue(dirty, [])).toBe(dirty);
    const obj = { a: 1 };
    expect(scrubCustomerValue(obj, [TEXT])).toBe(obj);
    expect(scrubCustomerValue("fine", [TEXT])).toBe("fine");
  });

  it("replaces an Error with a new Error with the fixed message and the clean name", () => {
    const original = new RangeError(`bad ${TEXT}`, { cause: new Error("inner") });
    const out = scrubCustomerValue(original, [TEXT]) as Error;
    expect(out).not.toBe(original);
    expect(out).toBeInstanceOf(Error);
    expect(out).not.toBeInstanceOf(RangeError);
    expect(out.message).toBe(ORIGINAL_ERROR_REMOVED_MESSAGE);
    expect(out.name).toBe("RangeError");
    expect(Object.hasOwn(out, "cause")).toBe(false);
    assertNoSecrets(out, [TEXT]);
  });

  it("does not copy a name that holds the secret", () => {
    const original = Object.assign(new Error("fine"), { name: `Err ${TEXT}` });
    const out = scrubCustomerValue(original, [TEXT]) as Error;
    expect(out.name).toBe("Error");
    assertNoSecrets(out, [TEXT]);
  });

  it("treats an object with a string message as Error-like", () => {
    const out = scrubCustomerValue({ message: `bad ${TEXT}` }, [TEXT]) as Error;
    expect(out).toBeInstanceOf(Error);
    expect(out.message).toBe(ORIGINAL_ERROR_REMOVED_MESSAGE);
  });

  it("replaces a string and any other value with CUSTOMER_TEXT_REMOVED", () => {
    expect(scrubCustomerValue(`x ${TEXT}`, [TEXT])).toBe(CUSTOMER_TEXT_REMOVED);
    expect(scrubCustomerValue({ info: TEXT }, [TEXT])).toBe(CUSTOMER_TEXT_REMOVED);
    expect(scrubCustomerValue([TEXT], [TEXT])).toBe(CUSTOMER_TEXT_REMOVED);
  });

  it("returns its own replacements and CUSTOMER_TEXT_REMOVED unchanged, even for a short secret", () => {
    const first = scrubCustomerValue(new Error("e"), ["e"]);
    expect(first).toBeInstanceOf(Error);
    expect(scrubCustomerValue(first, ["e"])).toBe(first);
    expect(scrubCustomerValue(CUSTOMER_TEXT_REMOVED, ["e"])).toBe(CUSTOMER_TEXT_REMOVED);
  });

  it("looks for the escaped form when it is in the list", () => {
    const body = JSON.stringify({ text: TRICKY });
    expect(scrubCustomerValue(new Error(body), [TRICKY])).toBeInstanceOf(Error);
    expect((scrubCustomerValue(new Error(body), [TRICKY]) as Error).message).toBe(body); // same object: raw form not in it
    expect((scrubCustomerValue(new Error(body), customerSecrets({ text: TRICKY })) as Error).message).toBe(
      ORIGINAL_ERROR_REMOVED_MESSAGE,
    );
  });
});

describe("sanitizeCustomerText", () => {
  it("replaces a message with the secret (and so the stack) and keeps name, status, code, requestId, retryAfter, mayHaveRun", () => {
    const err = apiErr(`bad: ${TEXT} ${SEED}`, {}, true);
    expect(err.stack).toContain(TEXT); // V8 builds the stack on first read: read it now, as TS-7's pass does
    expect(sanitizeCustomerText(err, [TEXT, SEED])).toBe(true);
    expect(err.message).toBe(`${apiMessageRemoved(400, "invalid_request")} ${MAY_HAVE_RUN_NOTE}`); // mayHaveRun true: TS-40 keeps the note
    expect(err.message).toBe(
      "The API returned HTTP 400 (invalid_request). Its message was removed because it contained the request text or seed. The call may have run on the API; to retry it, use a new Idempotency-Key.",
    );
    expect(err.stack).toContain(err.message);
    expect(err.name).toBe("APIError");
    expect(err.status).toBe(400);
    expect(err.code).toBe("invalid_request");
    expect(err.requestId).toBe(UUID);
    expect(err.retryAfter).toBe(3);
    expect(err.mayHaveRun).toBe(true);
    assertNoSecrets(err, [TEXT, SEED]);
  });

  it("works on a code subclass", () => {
    const err = new InvalidRequestError(`bad: ${TEXT}`, { status: 400, requestId: UUID });
    expect(err.stack).toContain(TEXT);
    expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
    expect(err).toBeInstanceOf(InvalidRequestError);
    expect(err.name).toBe("InvalidRequestError");
    expect(err.message).toBe(apiMessageRemoved(400, "invalid_request"));
    assertNoSecrets(err, [TEXT]);
  });

  it("cleans a secret in the stack only", () => {
    const err = apiErr("clean message");
    err.stack = `APIError: clean message\n    at ${TEXT} (x.js:1:1)`; // through the own accessor's setter
    expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
    expect(err.message).toBe("clean message");
    expect(err.stack).toBe(`APIError: clean message\n${STACK_FRAMES_REMOVED}`);
    assertNoSecrets(err, [TEXT]);
  });

  it("keeps a known code that contains the secret", () => {
    const err = apiErr("clean");
    expect(sanitizeCustomerText(err, ["request"])).toBe(true);
    expect(err.code).toBe("invalid_request");
  });

  it("replaces an unknown code that contains the secret", () => {
    const err = apiErr("clean", { status: 418, code: `teapot ${TEXT}` });
    expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
    expect(err.code).toBe(CUSTOMER_TEXT_REMOVED);
    assertNoSecrets(err, [TEXT]);
  });

  it("keeps a UUID requestId and replaces a non-UUID one", () => {
    const uuid = apiErr("clean");
    expect(sanitizeCustomerText(uuid, ["d9cb"])).toBe(true);
    expect(uuid.requestId).toBe(UUID);
    const other = apiErr("clean", { requestId: `req ${TEXT}` });
    expect(sanitizeCustomerText(other, [TEXT])).toBe(true);
    expect(other.requestId).toBe(CUSTOMER_TEXT_REMOVED);
  });

  it("replaces a symbol-keyed and a non-enumerable string property", () => {
    const sym = Symbol("detail");
    const err = Object.assign(apiErr("clean"), { [sym]: `x ${TEXT}` });
    Object.defineProperty(err, "hidden", { value: `y ${TEXT}`, enumerable: false, writable: true, configurable: true });
    expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
    expect((err as unknown as Record<symbol, unknown>)[sym]).toBe(CUSTOMER_TEXT_REMOVED);
    expect((err as unknown as Record<string, unknown>)["hidden"]).toBe(CUSTOMER_TEXT_REMOVED);
    assertNoSecrets(err, [TEXT]);
  });

  it("replaces a cause whose cause.message holds the secret", () => {
    const err = new OpamiProtectError("clean", { cause: new Error("a", { cause: new Error(`b ${TEXT}`) }) });
    expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
    expect((err.cause as Error).message).toBe(ORIGINAL_ERROR_REMOVED_MESSAGE);
    assertNoSecrets(err, [TEXT]);
  });

  it("replaces a plain-object cause and a string cause", () => {
    const obj = new OpamiProtectError("clean", { cause: { info: TEXT } });
    expect(sanitizeCustomerText(obj, [TEXT])).toBe(true);
    expect(obj.cause).toBe(CUSTOMER_TEXT_REMOVED);
    const str = new OpamiProtectError("clean", { cause: `x ${TEXT}` });
    expect(sanitizeCustomerText(str, [TEXT])).toBe(true);
    expect(str.cause).toBe(CUSTOMER_TEXT_REMOVED);
  });

  it("rewrites an errors[] entry and keeps the clean ones", () => {
    const clean = new Error("ok");
    const errors = [clean, new Error(`bad ${TEXT}`)];
    const err = Object.assign(new OpamiProtectError("clean"), { errors });
    expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
    expect(err.errors).not.toBe(errors);
    expect(err.errors[0]).toBe(clean);
    expect((err.errors[1] as Error).message).toBe(ORIGINAL_ERROR_REMOVED_MESSAGE);
    assertNoSecrets(err, [TEXT]);
  });

  it("keeps the identity of every clean value", () => {
    const cause = new Error("fine");
    const errors = [new Error("ok")];
    const err = Object.assign(new OpamiProtectError(`bad ${TEXT}`, { cause }), { errors, extra: "fine" });
    expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
    expect(err.cause).toBe(cause);
    expect(err.errors).toBe(errors);
    expect(err.extra).toBe("fine");
  });

  it("gives the same values on a second run and writes nothing", () => {
    const err = Object.assign(apiErr(`bad ${TEXT}`, { requestId: `req ${TEXT}` }), {
      cause: new Error(TEXT),
      errors: [new Error(TEXT)],
      [Symbol("s")]: TEXT,
    });
    expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
    const after = ownValues(err);
    const define = vi.spyOn(Object, "defineProperty");
    const second = sanitizeCustomerText(err, [TEXT]);
    const writes = define.mock.calls.filter((c) => c[0] === err).length;
    define.mockRestore();
    expect(second).toBe(true);
    expect(writes).toBe(0);
    expect(ownValues(err)).toEqual(after);
    for (const [k, v] of ownValues(err)) expect(v).toBe(after.get(k));
  });

  it("second run with a short secret writes nothing and keeps references", () => {
    const err = apiErr("bad value e");
    void err.stack; // materialise the own accessor's value
    Object.assign(err, { cause: new RangeError("e"), errors: [new Error("e")] });
    let note = "x e";
    let setterCalls = 0;
    Object.defineProperty(err, "note", {
      get: () => note,
      set: (v: string) => {
        setterCalls++;
        note = v;
      },
      enumerable: true,
      configurable: false,
    });
    const e = err as APIError & { note: string; errors: unknown[] };

    expect(sanitizeCustomerText(err, ["e"])).toBe(true);
    expect(e.note).toBe(CUSTOMER_TEXT_REMOVED);
    expect(setterCalls).toBe(1);
    expect(e.message).toBe(apiMessageRemoved(400, "invalid_request"));
    expect(e.code).toBe("invalid_request");
    expect(e.name).toBe("APIError");
    const cause = e.cause;
    const errors = e.errors;
    const message = e.message;
    const stack = e.stack;
    expect((cause as Error).message).toBe(ORIGINAL_ERROR_REMOVED_MESSAGE);
    expect((cause as Error).name).toBe("Error"); // "RangeError" holds the secret "e", so it is not copied

    expect(sanitizeCustomerText(err, ["e"])).toBe(true);
    expect(setterCalls).toBe(1);
    expect(e.cause).toBe(cause);
    expect(e.errors).toBe(errors);
    expect(e.message).toBe(message);
    expect(e.stack).toBe(stack);
  });

  it("removes the JSON-escaped form when the list has it", () => {
    const json = JSON.stringify({ text: TRICKY });
    const make = () => new OpamiProtectError(`upstream: ${json}`, { cause: new Error(`echo ${json}`) });
    expect(json).toContain(TRICKY_JSON);
    expect(json).not.toContain(TRICKY);

    const err = make();
    expect(sanitizeCustomerText(err, customerSecrets({ text: TRICKY }))).toBe(true);
    expect(err.message).toBe(MESSAGE_REMOVED);
    expect((err.cause as Error).message).toBe(ORIGINAL_ERROR_REMOVED_MESSAGE);
    assertNoSecrets(err, [TRICKY, TRICKY_JSON]);

    // With only the raw form, nothing matches: this is why customerSecrets adds the escaped form.
    const untouched = make();
    const cause = untouched.cause;
    expect(sanitizeCustomerText(untouched, [TRICKY])).toBe(true);
    expect(untouched.message).toBe(`upstream: ${json}`);
    expect(untouched.cause).toBe(cause);
  });

  it("returns true and leaves the error untouched for an empty list", () => {
    const cause = new Error(TEXT);
    const err = new OpamiProtectError(`bad ${TEXT}`, { cause });
    const before = ownValues(err);
    expect(sanitizeCustomerText(err, [])).toBe(true);
    expect(err.message).toBe(`bad ${TEXT}`);
    expect(err.cause).toBe(cause);
    for (const [k, v] of ownValues(err)) expect(v).toBe(before.get(k));
  });

  describe("message guard", () => {
    it("an APIError without a numeric status gets MESSAGE_REMOVED, never 'HTTP undefined'", () => {
      const err = apiErr(`bad ${TEXT}`);
      Object.defineProperty(err, "status", { value: undefined });
      expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
      expect(err.message).toBe(MESSAGE_REMOVED);
      expect(err.message).not.toContain("HTTP undefined");
      expect(err.stack).not.toContain("HTTP undefined");
    });

    it("a plain OpamiProtectError gets MESSAGE_REMOVED", () => {
      const err = new OpamiProtectError(`bad ${TEXT}`);
      expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
      expect(err.message).toBe(MESSAGE_REMOVED);
      expect(err.message).toBe(
        "The request failed. Its message was removed because it contained the request text or seed.",
      );
    });

    it("an APIError with status 400 and an unknown code gets apiMessageRemoved(400, null)", () => {
      const err = apiErr(`bad ${TEXT}`, { code: "teapot" });
      expect(sanitizeCustomerText(err, [TEXT])).toBe(true);
      expect(err.message).toBe(apiMessageRemoved(400, null));
      expect(err.message).toBe(
        "The API returned HTTP 400. Its message was removed because it contained the request text or seed.",
      );
      expect(err.code).toBe("teapot");
    });
  });

  describe("a write that fails", () => {
    function withFixedDetail(mayHaveRun: boolean): OpamiProtectError {
      const err = new OpamiProtectError("clean", { mayHaveRun });
      Object.defineProperty(err, "detail", { value: `x ${TEXT}`, enumerable: true, writable: false, configurable: false });
      return err;
    }
    function frozen(mayHaveRun: boolean): OpamiProtectError {
      return Object.freeze(new OpamiProtectError(`bad ${TEXT}`, { mayHaveRun }));
    }

    it.each([
      ["a non-writable, non-configurable property", withFixedDetail],
      ["a frozen error", frozen],
    ])("%s: returns false without throwing", (_name, make) => {
      expect(sanitizeCustomerText(make(false), [TEXT])).toBe(false);
    });

    it.each([
      ["a non-writable, non-configurable property", withFixedDetail, true],
      ["a non-writable, non-configurable property", withFixedDetail, false],
      ["a frozen error", frozen, true],
      ["a frozen error", frozen, false],
    ])("%s (mayHaveRun %s): toLeakSafe gives a new OpamiProtectError with a clean cause", (_name, make, mayHaveRun) => {
      const err = make(mayHaveRun);
      const out = toLeakSafe(err, undefined, KEY, [TEXT]) as OpamiProtectError;
      expect(out).not.toBe(err);
      expect(out.constructor).toBe(OpamiProtectError);
      expect(out.message).toBe(UNEXPECTED_CUSTOMER_TEXT_MESSAGE);
      expect(out.mayHaveRun).toBe(mayHaveRun);
      expect((out.cause as Error).message).toBe(ORIGINAL_ERROR_REMOVED_MESSAGE);
      assertNoSecrets(out, [KEY, TEXT]);
    });
  });
});

describe("toLeakSafe with customer secrets", () => {
  it("returns the caller's abort reason unchanged, even with the text in it", () => {
    const controller = new AbortController();
    const reason = new CallerAbort(`stop: ${TEXT}`);
    controller.abort(reason);
    const out = toLeakSafe(reason, controller.signal, KEY, [TEXT]);
    expect(out).toBe(reason);
    expect(reason.message).toBe(`stop: ${TEXT}`);
  });

  it("returns an OpamiProtectError with the text as the same object, cleaned", () => {
    const err = apiErr(`bad ${TEXT}`, {}, true);
    expect(toLeakSafe(err, undefined, KEY, [TEXT])).toBe(err);
    expect(err.message).toBe(`${apiMessageRemoved(400, "invalid_request")} ${MAY_HAVE_RUN_NOTE}`);
    expect(err.mayHaveRun).toBe(true);
    assertNoSecrets(err, [KEY, TEXT]);
  });

  it("runs TS-7's key fallback first: the key in a frozen property and the text elsewhere", () => {
    const err = new OpamiProtectError(`bad ${TEXT}`, { mayHaveRun: true });
    Object.defineProperty(err, "detail", { value: `Bearer ${KEY}`, enumerable: true, writable: false, configurable: false });
    const out = toLeakSafe(err, undefined, KEY, [TEXT]) as OpamiProtectError;
    expect(out).not.toBe(err);
    expect(out.constructor).toBe(OpamiProtectError);
    expect(out.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(out.mayHaveRun).toBe(true);
    assertNoSecrets(out, [KEY, TEXT]);
  });

  it("replaces a foreign error with the text", () => {
    const err = new RangeError(`bad response: ${TEXT} ${SEED}`);
    const out = toLeakSafe(err, undefined, KEY, [TEXT, SEED]) as OpamiProtectError;
    expect(out.constructor).toBe(OpamiProtectError);
    expect(out.message).toBe(UNEXPECTED_CUSTOMER_TEXT_MESSAGE);
    expect(out.mayHaveRun).toBe(true);
    expect((out.cause as Error).message).toBe(ORIGINAL_ERROR_REMOVED_MESSAGE);
    expect((out.cause as Error).name).toBe("RangeError");
    assertNoSecrets(out, [KEY, TEXT, SEED]);
  });

  it("keeps the identity of a foreign error without the text", () => {
    const err = new RangeError("bad response");
    expect(toLeakSafe(err, undefined, KEY, [TEXT, SEED])).toBe(err);
  });

  it("uses TS-7's message for a foreign error with both the key and the text, with a cause free of both", () => {
    const err = new RangeError(`bad response: Bearer ${KEY} ${TEXT}`);
    const out = toLeakSafe(err, undefined, KEY, [TEXT]) as OpamiProtectError;
    expect(out.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(out.mayHaveRun).toBe(true);
    assertNoSecrets(out, [KEY, TEXT]);
  });

  it("does not fall back for a short secret found in the kept name and known code", () => {
    const err = new InvalidTextError("The text is bad e", { status: 400, requestId: UUID });
    expect(toLeakSafe(err, undefined, KEY, ["e"])).toBe(err);
    expect(err.name).toBe("InvalidTextError");
    expect(err.code).toBe("invalid_text");
    expect(err.requestId).toBe(UUID);
    expect(err.message).toBe(apiMessageRemoved(400, "invalid_text"));
    expect(err.constructor).toBe(InvalidTextError);
  });

  it("keeps the API's invalid_text message for a whitespace-only text", () => {
    const message = "The text is empty or contains only whitespace.";
    const err = new InvalidTextError(message, { status: 400, requestId: UUID });
    expect(toLeakSafe(err, undefined, KEY, customerSecrets({ text: " " }))).toBe(err);
    expect(err.message).toBe(message);
  });

  it("with three arguments behaves as TS-7's version", () => {
    const foreign = new RangeError(`bad ${TEXT}`);
    expect(toLeakSafe(foreign, undefined, KEY)).toBe(foreign);
    const sdk = new OpamiProtectError(`bad ${TEXT}`);
    expect(toLeakSafe(sdk, undefined, KEY)).toBe(sdk);
    expect(sdk.message).toBe(`bad ${TEXT}`);
    const withKey = new RangeError(`Bearer ${KEY}`);
    const out = toLeakSafe(withKey, undefined, KEY) as OpamiProtectError;
    expect(out.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(out.mayHaveRun).toBe(true);
    assertNoSecrets(out, [KEY]);
  });

  it("unexpected() defaults to TS-7's message and scrubs the cause for both", () => {
    const e = new RangeError(`Bearer ${KEY} ${TEXT}`);
    const plain = unexpected(e, false, KEY);
    expect(plain.message).toBe(UNEXPECTED_ERROR_MESSAGE);
    expect(plain.mayHaveRun).toBe(false);
    const both = unexpected(e, true, KEY, [TEXT], UNEXPECTED_CUSTOMER_TEXT_MESSAGE);
    expect(both.message).toBe(UNEXPECTED_CUSTOMER_TEXT_MESSAGE);
    expect(both.mayHaveRun).toBe(true);
    assertNoSecrets(both, [KEY, TEXT]);
  });
});
