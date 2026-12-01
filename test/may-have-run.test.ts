// TS-40 Point 1 (T-45): the may-have-run note, the class sweep and the read-only rows. Unit tests: no network.
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import * as sdk from "../src/index.js";
import { APIConnectionError, APIError, APITimeoutError, ModelUnavailableError, OpamiProtect, OpamiProtectError, RateLimitedError } from "../src/index.js";
import {
  API_ERROR_CLASSES,
  BODY_READ_FAILED_MESSAGE,
  CONNECTION_FAILED_MESSAGE,
  CONNECTION_NOT_OPENED_MESSAGE,
  MAY_HAVE_RUN_NOTE,
  MESSAGE_REMOVED,
  TIMEOUT_MESSAGE,
  apiErrorFromResponse,
  apiMessageRemoved,
  needsMayHaveRunNote,
  sanitizeCustomerText,
  withMayHaveRunNote,
} from "../src/errors.js";
import { expectSdkError } from "./helpers/leak-scan.js";

const NOTE = MAY_HAVE_RUN_NOTE;
const SECRET = "very-secret-request-text";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("withMayHaveRunNote", () => {
  const rows: Array<[string, string]> = [
    ["a.", `a. ${NOTE}`],
    ["a", `a. ${NOTE}`],
    ["a!", `a! ${NOTE}`],
    ["a?", `a? ${NOTE}`],
    ["a.  ", `a. ${NOTE}`],
    ["", NOTE],
  ];
  it.each(rows)("%j → the note once", (input, expected) => {
    expect(withMayHaveRunNote(input)).toBe(expected);
    expect(withMayHaveRunNote(withMayHaveRunNote(input))).toBe(expected);
  });

  it("returns a message that already ends with the note as it is", () => {
    const m = `x. ${NOTE}`;
    expect(withMayHaveRunNote(m)).toBe(m);
  });
});

describe("constants", () => {
  it("MAY_HAVE_RUN_NOTE is the exact string", () => {
    expect(NOTE).toBe("The call may have run on the API; to retry it, use a new Idempotency-Key.");
    expect(NOTE).toContain("may have run");
    expect(NOTE).toContain("new Idempotency-Key");
    expect(NOTE).not.toContain("undefined");
  });

  it("TS-24's messages keep their exact strings and end with the note", () => {
    expect(CONNECTION_FAILED_MESSAGE).toBe(
      "The connection to the Opami Protect API failed. The call may have run on the API; to retry it, use a new Idempotency-Key.",
    );
    expect(BODY_READ_FAILED_MESSAGE).toBe(
      "The connection to the Opami Protect API failed while the response was being read. The call may have run on the API; to retry it, use a new Idempotency-Key.",
    );
    expect(TIMEOUT_MESSAGE).toBe(
      "The request to the Opami Protect API timed out. The call may have run on the API; to retry it, use a new Idempotency-Key.",
    );
    for (const m of [CONNECTION_FAILED_MESSAGE, BODY_READ_FAILED_MESSAGE, TIMEOUT_MESSAGE]) expect(m.endsWith(NOTE)).toBe(true);
    expect(CONNECTION_NOT_OPENED_MESSAGE).not.toContain("Idempotency-Key");
  });

  it("keeps the three internals out of the public exports", () => {
    for (const n of ["MAY_HAVE_RUN_NOTE", "withMayHaveRunNote", "needsMayHaveRunNote"]) expect(Object.hasOwn(sdk, n), n).toBe(false);
  });
});

describe("ModelUnavailableError", () => {
  it("appends the note in its constructor", () => {
    const err = new ModelUnavailableError("m", { status: 503 });
    expect(err.message).toBe(`m. ${NOTE}`);
    expect(err.mayHaveRun).toBe(true);
    expect(err.code).toBe("model_unavailable");
  });

  it("leaves a message that already ends with the note unchanged", () => {
    expect(new ModelUnavailableError(`m. ${NOTE}`, { status: 503 }).message).toBe(`m. ${NOTE}`);
  });

  const body = (message?: string) => JSON.stringify({ error: { code: "model_unavailable", ...(message === undefined ? {} : { message }) } });

  it("apiErrorFromResponse with the API's real message", () => {
    const err = apiErrorFromResponse(503, new Headers(), body("The model could not process this request. Nothing was charged. Retry shortly."));
    expect(err).toBeInstanceOf(ModelUnavailableError);
    expect(err.message).toBe(
      "The model could not process this request. Nothing was charged. Retry shortly. The call may have run on the API; to retry it, use a new Idempotency-Key.",
    );
  });

  it("apiErrorFromResponse with no message", () => {
    const err = apiErrorFromResponse(503, new Headers(), body());
    expect(err.message).toBe(`The API returned HTTP 503 (model_unavailable). ${NOTE}`);
  });
});

describe("needsMayHaveRunNote", () => {
  const rows: Array<[string, OpamiProtectError, boolean]> = [
    ["ModelUnavailableError", new ModelUnavailableError("m", { status: 503 }), true],
    ["APITimeoutError", new APITimeoutError("m"), true],
    ["APIConnectionError mayHaveRun true", new APIConnectionError("m", { mayHaveRun: true }), true],
    ["APIError mayHaveRun true", new APIError("m", { status: 429, code: "rate_limited" }, { mayHaveRun: true }), true],
    ["APIConnectionError mayHaveRun false", new APIConnectionError("m", { mayHaveRun: false }), false],
    ["RateLimitedError", new RateLimitedError("m", { status: 429 }), false],
    ["plain APIError", new APIError("m", { status: 400, code: null }), false],
    ["OpamiProtectError mayHaveRun true", new OpamiProtectError("m", { mayHaveRun: true }), false],
    ["OpamiProtectError", new OpamiProtectError("m"), false],
  ];
  it.each(rows)("%s → %s", (_n, err, expected) => {
    expect(needsMayHaveRunNote(err)).toBe(expected);
  });
});

describe("sanitizeCustomerText keeps the note", () => {
  const msg = `failed for ${SECRET}`;
  const rows: Array<[string, () => OpamiProtectError, string]> = [
    ["ECONNRESET APIConnectionError", () => new APIConnectionError(msg, { mayHaveRun: true }), `${MESSAGE_REMOVED} ${NOTE}`],
    ["pre-connection APIConnectionError", () => new APIConnectionError(msg, { mayHaveRun: false }), MESSAGE_REMOVED],
    ["RateLimitedError", () => new RateLimitedError(msg, { status: 429 }), apiMessageRemoved(429, "rate_limited")],
    ["unreadable-2xx OpamiProtectError", () => new OpamiProtectError(msg, { mayHaveRun: true }), MESSAGE_REMOVED],
    ["ModelUnavailableError", () => new ModelUnavailableError(msg, { status: 503 }), `${apiMessageRemoved(503, "model_unavailable")} ${NOTE}`],
  ];
  it.each(rows)("%s", (_n, make, expected) => {
    const err = make();
    const before = {
      mayHaveRun: err.mayHaveRun,
      name: err.name,
      code: (err as { code?: unknown }).code,
      status: (err as { status?: unknown }).status,
    };
    expect(sanitizeCustomerText(err, [SECRET])).toBe(true);
    expect(err.message).toBe(expected);
    expect(err.mayHaveRun).toBe(before.mayHaveRun);
    expect(err.name).toBe(before.name);
    expect((err as { code?: unknown }).code).toBe(before.code);
    expect((err as { status?: unknown }).status).toBe(before.status);
  });
});

describe("class sweep", () => {
  type Row = { make: () => OpamiProtectError; mayHaveRun: boolean };
  const EXPECTED = new Map<unknown, Row[]>();
  EXPECTED.set(OpamiProtectError, [{ make: () => new OpamiProtectError("m"), mayHaveRun: false }]);
  EXPECTED.set(APIError, [{ make: () => new APIError("m", { status: 400, code: null }), mayHaveRun: false }]);
  EXPECTED.set(ModelUnavailableError, [{ make: () => new ModelUnavailableError("m", { status: 503 }), mayHaveRun: true }]);
  EXPECTED.set(APITimeoutError, [{ make: () => new APITimeoutError("m"), mayHaveRun: true }]);
  EXPECTED.set(APIConnectionError, [
    { make: () => new APIConnectionError("m", { mayHaveRun: true }), mayHaveRun: true },
    { make: () => new APIConnectionError("m", { mayHaveRun: false }), mayHaveRun: false },
  ]);
  for (const cls of Object.values(API_ERROR_CLASSES)) {
    if (cls === ModelUnavailableError) continue;
    EXPECTED.set(cls, [{ make: () => new cls("m", { status: 400 }), mayHaveRun: false }]);
  }

  type ErrCls = new (...a: never[]) => OpamiProtectError;
  const exported = (Object.entries(sdk) as Array<[string, unknown]>).filter(
    (e): e is [string, ErrCls] =>
      typeof e[1] === "function" && (e[1] === OpamiProtectError || e[1].prototype instanceof OpamiProtectError),
  );

  it("lists every exported error class in EXPECTED", () => {
    const unlisted = exported.filter(([, cls]) => !EXPECTED.has(cls)).map(([n]) => n);
    expect(unlisted, `exported error classes missing from EXPECTED: ${unlisted.join(", ")}`).toEqual([]);
    expect(exported.length).toBe(EXPECTED.size);
  });

  const instances = exported.flatMap(([name, cls]) => (EXPECTED.get(cls) ?? []).map((r, i) => [`${name}#${i}`, r] as const));

  it.each(instances)("%s has the expected mayHaveRun", (_n, row) => {
    expect(row.make().mayHaveRun).toBe(row.mayHaveRun);
  });

  it("SDK constructor errors have mayHaveRun false", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    const a = await expectSdkError(() => new OpamiProtect(), OpamiProtectError);
    expect(a.mayHaveRun).toBe(false);
    const b = await expectSdkError(() => new OpamiProtect("opk_x" as never), OpamiProtectError);
    expect(b.mayHaveRun).toBe(false);
  });

  describe("read-only mayHaveRun", () => {
    it.each(instances)("%s", (_n, row) => {
      const err = row.make();
      const v = err.mayHaveRun;
      expect(Object.getOwnPropertyDescriptor(err, "mayHaveRun")).toEqual({ value: v, writable: false, enumerable: true, configurable: false });
      expect(() => {
        // @ts-expect-error mayHaveRun is readonly
        err.mayHaveRun = !v;
      }).toThrow(TypeError); // leak-scan: mayHaveRun is read-only
      expect(() => Object.defineProperty(err, "mayHaveRun", { value: !v })).toThrow(TypeError); // leak-scan: mayHaveRun is read-only
      expect(() => {
        // @ts-expect-error the operand of delete must be optional
        delete err.mayHaveRun;
      }).toThrow(TypeError); // leak-scan: mayHaveRun is read-only
      expect(err.mayHaveRun).toBe(v);
    });
  });

  it("types", () => {
    expectTypeOf<OpamiProtectError["mayHaveRun"]>().toEqualTypeOf<boolean>();
    const assign = (err: OpamiProtectError) => {
      // @ts-expect-error mayHaveRun is readonly
      err.mayHaveRun = true;
    };
    expect(typeof assign).toBe("function"); // type-only row: tsc checks the directive; never called
  });
});
