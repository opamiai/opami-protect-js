// Self-tests for test/helpers/leak-scan.ts. The lines that check a helper
// failure catch that failure on purpose, so they carry a leak-scan marker.
import { describe, expect, it } from "vitest";
import { assertNoSecrets, collectErrorText, expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";

const K = TEST_API_KEY;

class CallerAbort extends Error {}

describe("collectErrorText", () => {
  it("covers String, message, stack, JSON and inspect", () => {
    const where = collectErrorText(new Error("m")).map((t) => t.where);
    expect(where).toEqual(
      expect.arrayContaining([
        "String(err)",
        "err.message",
        "err.stack",
        "JSON.stringify(err)",
        "util.inspect(err, { showHidden, depth: Infinity, getters })",
        "stack",
      ]),
    );
  });

  it("survives a cycle", () => {
    const a: Record<string, unknown> = { x: "y" };
    a.self = a;
    expect(collectErrorText(a).some((t) => t.where === "x")).toBe(true);
  });
});

describe("assertNoSecrets", () => {
  it("passes for a clean error and with no secrets", () => {
    assertNoSecrets(new Error("fine"));
    assertNoSecrets(new Error(K), []);
  });

  const leaky: Array<[string, () => unknown, RegExp]> = [
    ["message", () => new Error(`Bearer ${K}`), /err\.message/],
    [
      "stack only",
      () => {
        const e = new Error("m");
        e.stack = `Error: m\n    at ${K}`;
        return e;
      },
      /found in stack/,
    ],
    ["cause.cause.message", () => new Error("a", { cause: new Error("b", { cause: new Error(K) }) }), /cause\.cause\.message/],
    ["cause.headers.authorization", () => new Error("a", { cause: { headers: { authorization: `Bearer ${K}` } } }), /cause\.headers\.authorization/],
    ["errors[]", () => new AggregateError([new Error("x"), Object.assign(new Error("y"), { detail: K })], "agg"), /errors\.1\.detail/],
    ["symbol key", () => Object.assign(new Error("a"), { [Symbol("s")]: K }), /\[Symbol\(s\)\]/],
    [
      "getter",
      () => Object.defineProperty(new Error("a"), "hidden", { get: () => K, enumerable: false }),
      /hidden/,
    ],
    ["Map value", () => new Error("a", { cause: new Map([["k", K]]) }), /cause\.<map value 0>/],
    ["Set entry", () => new Error("a", { cause: new Set([K]) }), /cause\.<set entry 0>/],
    ["Headers", () => new Error("a", { cause: new Headers({ authorization: `Bearer ${K}` }) }), /cause\.<header authorization>/],
    ["string thrown", () => `Bearer ${K}`, /String\(err\)/],
  ];

  it.each(leaky)("fails for the key in %s, naming the path and the secret", (_n, make, path) => {
    const value = make();
    expect(() => assertNoSecrets(value)).toThrow(path); // leak-scan: checks the helper's own failure
    expect(() => assertNoSecrets(value)).toThrow(`"${K}"`); // leak-scan: checks the helper's own failure
  });

  it("skips a getter that throws", () => {
    const e = Object.defineProperty(new Error("a"), "boom", {
      get() {
        throw new Error("no");
      },
    });
    assertNoSecrets(e);
  });

  it("rejects an empty secret", () => {
    expect(() => assertNoSecrets(new Error("a"), [""])).toThrow(/non-empty/); // leak-scan: checks the helper's own failure
  });
});

describe("expectSdkError", () => {
  it("returns the error for a sync throw and a rejected promise", async () => {
    const a = await expectSdkError(() => {
      throw new RangeError("r");
    }, RangeError);
    expect(a.message).toBe("r");
    const b = await expectSdkError(Promise.reject(new TypeError("t")), TypeError);
    expect(b.message).toBe("t");
    const c = await expectSdkError(async () => {
      throw new CallerAbort("stop");
    }, CallerAbort);
    expect(c).toBeInstanceOf(CallerAbort);
  });

  it("accepts DOMException", async () => {
    const controller = new AbortController();
    controller.abort();
    const err = await expectSdkError(Promise.reject(controller.signal.reason), DOMException);
    expect(err).toBe(controller.signal.reason);
  });

  it("fails when nothing is thrown", async () => {
    await expect(expectSdkError(() => 1, Error)).rejects.toThrow(/nothing was thrown/); // leak-scan: checks the helper's own failure
  });

  it("fails for the wrong class", async () => {
    await expect(expectSdkError(Promise.reject(new TypeError("t")), RangeError)).rejects.toThrow(/class RangeError, got TypeError/); // leak-scan: checks the helper's own failure
  });

  it("fails when the error holds a secret", async () => {
    await expect(expectSdkError(Promise.reject(new Error(K)), Error)).rejects.toThrow(/Secret leaked/); // leak-scan: checks the helper's own failure
  });

  it("uses the caller's secrets", async () => {
    await expectSdkError(Promise.reject(new Error(K)), Error, []);
    await expect(expectSdkError(Promise.reject(new Error("SECRET-TEXT")), Error, ["SECRET-TEXT"])).rejects.toThrow(/SECRET-TEXT/); // leak-scan: checks the helper's own failure
  });
});
