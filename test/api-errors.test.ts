// TS-23 Point 1 (T-20): APIError, the 20 code classes, API_ERROR_CLASSES and
// apiErrorFromResponse. No network: detect() rows use the mock API (T-14).
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import * as sdk from "../src/index.js";
import { MAY_HAVE_RUN_NOTE } from "../src/errors.js";
import {
  APIError,
  ModelUnavailableError,
  OpamiProtectError,
  RateLimitedError,
  type DetectParams,
} from "../src/index.js";
import { API_ERROR_CLASSES, apiErrorFromResponse, isKnownApiErrorCode, parseRetryAfter } from "../src/errors.js";
import { collectErrorText, expectSdkError } from "./helpers/leak-scan.js";
import { clientWith, createMockApi, TEST_KEY } from "./helpers/mock-api.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

type AnyErrorClass = new (...a: any[]) => APIError;

interface Expected {
  cls: AnyErrorClass;
  code: string | null;
  message: string;
  requestId: string | null;
  retryAfter: number | null;
  mayHaveRun: boolean;
}

interface Row {
  name: string;
  status: number;
  headers?: Record<string, string>;
  body: string;
  expected: Expected;
}

const json = (value: unknown) => JSON.stringify(value);
const apiBody = (code: unknown, message?: unknown, requestId?: unknown) =>
  json({ error: { code, ...(message === undefined ? {} : { message }) }, ...(requestId === undefined ? {} : { request_id: requestId }) });

const plain = (code: string | null, message: string, extra: Partial<Expected> = {}): Expected => ({
  cls: APIError,
  code,
  message,
  requestId: null,
  retryAfter: null,
  mayHaveRun: false,
  ...extra,
});

/** Every row of TS-23's "Error cases" table except the body-read and error.rs rows. */
const ROWS: Row[] = [
  {
    name: "429 rate_limited with Retry-After: 1",
    status: 429,
    headers: { "retry-after": "1" },
    body: apiBody("rate_limited", "Too many requests.", "r1"),
    expected: { cls: RateLimitedError, code: "rate_limited", message: "Too many requests.", requestId: "r1", retryAfter: 1, mayHaveRun: false },
  },
  {
    name: "503 model_unavailable",
    status: 503,
    body: apiBody("model_unavailable", "The model is unavailable.", "r2"),
    expected: { cls: ModelUnavailableError, code: "model_unavailable", message: `The model is unavailable. ${MAY_HAVE_RUN_NOTE}`, requestId: "r2", retryAfter: null, mayHaveRun: true },
  },
  {
    name: "known code with an unusual status (500 rate_limited)",
    status: 500,
    body: apiBody("rate_limited", "Slow down."),
    expected: { cls: RateLimitedError, code: "rate_limited", message: "Slow down.", requestId: null, retryAfter: null, mayHaveRun: false },
  },
  {
    name: "unknown code (418 teapot)",
    status: 418,
    body: apiBody("teapot", "I am a teapot."),
    expected: plain("teapot", "I am a teapot."),
  },
  ...["__proto__", "constructor", "toString", ""].map(
    (code): Row => ({
      name: `code ${JSON.stringify(code)}`,
      status: 400,
      body: apiBody(code, "m"),
      expected: plain(code, "m"),
    }),
  ),
  {
    name: "code 42",
    status: 400,
    body: apiBody(42, "m"),
    expected: plain(null, "m"),
  },
  {
    name: "code null",
    status: 400,
    body: apiBody(null, "m"),
    expected: plain(null, "m"),
  },
  {
    name: "code missing",
    status: 400,
    body: json({ error: { message: "m" } }),
    expected: plain(null, "m"),
  },
  {
    name: "error not an object",
    status: 400,
    body: json({ error: "rate_limited" }),
    expected: plain(null, "The API returned HTTP 400."),
  },
  { name: "body null", status: 400, body: "null", expected: plain(null, "The API returned HTTP 400.") },
  { name: "body []", status: 400, body: "[]", expected: plain(null, "The API returned HTTP 400.") },
  { name: 'body "str"', status: 400, body: '"str"', expected: plain(null, "The API returned HTTP 400.") },
  {
    name: "body not JSON (gateway HTML)",
    status: 502,
    body: "<html><body>502 Bad Gateway</body></html>",
    expected: plain(null, "The API returned HTTP 502."),
  },
  {
    name: "message missing, known code",
    status: 429,
    body: apiBody("rate_limited"),
    expected: { cls: RateLimitedError, code: "rate_limited", message: "The API returned HTTP 429 (rate_limited).", requestId: null, retryAfter: null, mayHaveRun: false },
  },
  {
    name: "message not a string, known code",
    status: 401,
    body: apiBody("unauthorized", 7),
    expected: { cls: sdk.UnauthorizedError, code: "unauthorized", message: "The API returned HTTP 401 (unauthorized).", requestId: null, retryAfter: null, mayHaveRun: false },
  },
  {
    name: 'message "", known code',
    status: 503,
    body: apiBody("model_unavailable", ""),
    expected: { cls: ModelUnavailableError, code: "model_unavailable", message: `The API returned HTTP 503 (model_unavailable). ${MAY_HAVE_RUN_NOTE}`, requestId: null, retryAfter: null, mayHaveRun: true },
  },
  {
    name: "message missing, unknown code (no code in the message)",
    status: 418,
    body: apiBody("teapot"),
    expected: plain("teapot", "The API returned HTTP 418."),
  },
  {
    name: 'message "", unknown code',
    status: 400,
    body: apiBody("toString", ""),
    expected: plain("toString", "The API returned HTTP 400."),
  },
  {
    name: "no request_id, x-request-id: h1",
    status: 400,
    headers: { "x-request-id": "h1" },
    body: apiBody("invalid_request", "m"),
    expected: { cls: sdk.InvalidRequestError, code: "invalid_request", message: "m", requestId: "h1", retryAfter: null, mayHaveRun: false },
  },
  {
    name: "both request_id and x-request-id: body wins",
    status: 400,
    headers: { "x-request-id": "h1" },
    body: apiBody("invalid_request", "m", "b1"),
    expected: { cls: sdk.InvalidRequestError, code: "invalid_request", message: "m", requestId: "b1", retryAfter: null, mayHaveRun: false },
  },
  {
    name: "neither request_id nor x-request-id",
    status: 400,
    body: apiBody("invalid_request", "m"),
    expected: { cls: sdk.InvalidRequestError, code: "invalid_request", message: "m", requestId: null, retryAfter: null, mayHaveRun: false },
  },
  {
    name: "non-string request_id and no header",
    status: 400,
    body: apiBody("invalid_request", "m", 12),
    expected: { cls: sdk.InvalidRequestError, code: "invalid_request", message: "m", requestId: null, retryAfter: null, mayHaveRun: false },
  },
  {
    name: "non-string request_id and x-request-id: h1 (header used)",
    status: 400,
    headers: { "x-request-id": "h1" },
    body: apiBody("invalid_request", "m", 12),
    expected: { cls: sdk.InvalidRequestError, code: "invalid_request", message: "m", requestId: "h1", retryAfter: null, mayHaveRun: false },
  },
  {
    name: 'empty request_id and empty x-request-id',
    status: 400,
    headers: { "x-request-id": "" },
    body: apiBody("invalid_request", "m", ""),
    expected: { cls: sdk.InvalidRequestError, code: "invalid_request", message: "m", requestId: null, retryAfter: null, mayHaveRun: false },
  },
  ...(
    [
      ["7", 7],
      [" 7 ", 7],
      ["0", 0],
      ["Wed, 21 Oct 2026 07:28:00 GMT", null],
      ["1.5", null],
      ["-1", null],
      ["", null],
      ["1e3", null],
      ["99999999999999999999", null],
    ] as const
  ).map(
    ([value, seconds]): Row => ({
      name: `Retry-After ${JSON.stringify(value)}`,
      status: 429,
      headers: { "retry-after": value },
      body: apiBody("model_busy", "busy"),
      expected: { cls: sdk.ModelBusyError, code: "model_busy", message: "busy", requestId: null, retryAfter: seconds, mayHaveRun: false },
    }),
  ),
];

function checkError(err: APIError, status: number, e: Expected): void {
  expect(err.constructor).toBe(e.cls);
  expect(err).toBeInstanceOf(APIError);
  expect(err).toBeInstanceOf(OpamiProtectError);
  expect(err).toBeInstanceOf(Error);
  expect(err.name).toBe(e.cls.name);
  expect(err.status).toBe(status);
  expect(err.code).toBe(e.code);
  expect(err.message).toBe(e.message);
  expect(err.requestId).toBe(e.requestId);
  expect(err.retryAfter).toBe(e.retryAfter);
  expect(err.mayHaveRun).toBe(e.mayHaveRun);
}

describe("apiErrorFromResponse", () => {
  it.each(ROWS.map((r) => [r.name, r] as const))("%s", (_name, row) => {
    const err = apiErrorFromResponse(row.status, new Headers(row.headers), row.body);
    checkError(err, row.status, row.expected);
  });

  it("never throws on odd bodies", () => {
    const odd = ["", "{", "null", "[]", '{"error":null}', '{"error":{"code":{}}}', `<html>${"x".repeat(100_000)}</html>`];
    for (const body of odd) {
      const err = apiErrorFromResponse(500, new Headers(), body);
      expect(err.constructor).toBe(APIError);
      expect(err.code).toBeNull();
      expect(err.message).toBe("The API returned HTTP 500.");
    }
  });

  it("never copies a 502 HTML body into the error", () => {
    const MARKER = "MARKER_7f3c_body_text";
    const err = apiErrorFromResponse(502, new Headers(), `<html><body>${MARKER} Bad Gateway</body></html>`);
    const texts = collectErrorText(err);
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.filter((t) => t.text.includes(MARKER)).map((t) => t.where)).toEqual([]);
  });

  it("parseRetryAfter reads null as null", () => {
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter("12")).toBe(12);
  });
});

const OWN_KEYS = ["code", "mayHaveRun", "message", "name", "requestId", "retryAfter", "stack", "status"];

describe("error instances", () => {
  const instances: Array<[string, APIError]> = [
    ["APIError", new APIError("m", { status: 400, code: "teapot", requestId: "r", retryAfter: 1 })],
    ...Object.values(API_ERROR_CLASSES).map((cls): [string, APIError] => [cls.name, new cls("m", { status: 400, requestId: "r", retryAfter: 1 })]),
  ];

  it.each(instances)("%s has only the expected own keys", (_name, err) => {
    const keys = Reflect.ownKeys(err).map(String).sort();
    const expected = keys.includes("stack") ? OWN_KEYS : OWN_KEYS.filter((k) => k !== "stack");
    expect(keys).toEqual(expected);
  });

  it.each(instances)("%s fields are writable or configurable; mayHaveRun is read-only", async (_name, err) => {
    for (const key of ["code", "message", "requestId", "name", "status", "retryAfter"]) {
      const d = Object.getOwnPropertyDescriptor(err, key);
      expect(d, key).toBeDefined();
      expect(d!.writable === true || d!.configurable === true, key).toBe(true);
    }
    const m = Object.getOwnPropertyDescriptor(err, "mayHaveRun");
    expect(m?.writable).toBe(false);
    await expectSdkError(() => {
      // @ts-expect-error read-only
      err.mayHaveRun = true;
    }, TypeError);
  });

  it("builds a RateLimitedError directly", () => {
    const err = new RateLimitedError("m", { status: 429 });
    expect(err.code).toBe("rate_limited");
    expect(err.requestId).toBeNull();
    expect(err.retryAfter).toBeNull();
    expect(err.mayHaveRun).toBe(false);
    expect(err.name).toBe("RateLimitedError");
  });

  it("builds an APIError directly", () => {
    const err = new APIError("m", { status: 400, code: null });
    expect(err.mayHaveRun).toBe(false);
    expect(err.code).toBeNull();
    expect(err.name).toBe("APIError");
  });

  it("builds a ModelUnavailableError directly", () => {
    expect(new ModelUnavailableError("m", { status: 503 }).mayHaveRun).toBe(true);
  });
});

const pascal = (code: string) =>
  code
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");

describe("API_ERROR_CLASSES", () => {
  const entries = Object.entries(API_ERROR_CLASSES);

  it("is frozen with a null prototype and 20 keys", () => {
    expect(Object.isFrozen(API_ERROR_CLASSES)).toBe(true);
    expect(Object.getPrototypeOf(API_ERROR_CLASSES)).toBeNull();
    expect(Object.keys(API_ERROR_CLASSES)).toHaveLength(20);
  });

  it.each(entries)("%s → its class", (code, cls) => {
    const err = new cls("m", { status: 400 });
    expect(err.code).toBe(code);
    expect(cls.name).toBe(`${pascal(code)}Error`);
    expect(err.name).toBe(cls.name);
    expect(err.mayHaveRun).toBe(code === "model_unavailable");
    expect((sdk as Record<string, unknown>)[cls.name]).toBe(cls);
  });

  it("keeps the internals out of the public exports", () => {
    for (const name of ["API_ERROR_CLASSES", "isKnownApiErrorCode", "apiErrorFromResponse", "parseRetryAfter"]) {
      expect(Object.hasOwn(sdk, name), name).toBe(false);
    }
    expect((sdk as Record<string, unknown>)["APIError"]).toBe(APIError);
  });

  it("isKnownApiErrorCode", () => {
    for (const code of Object.keys(API_ERROR_CLASSES)) expect(isKnownApiErrorCode(code), code).toBe(true);
    for (const code of ["__proto__", "toString", "constructor", "", null, 42, undefined, "teapot"]) {
      expect(isKnownApiErrorCode(code), String(code)).toBe(false);
    }
  });
});

describe("through detect()", () => {
  // T-18 (secretParams) has not landed: use the plain sample text.
  const params: DetectParams = { text: "Hi José" };
  const secrets = [TEST_KEY, "José"];

  it("429 rate_limited with Retry-After: 2 → RateLimitedError, retryAfter 2", async () => {
    const api = createMockApi(
      () =>
        new Response(apiBody("rate_limited", "Too many requests.", "req_429"), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "2" },
        }),
    );
    const client = clientWith(api, { maxRetries: 0 });
    const err = await expectSdkError(client.detect(params), RateLimitedError, secrets);
    checkError(err, 429, {
      cls: RateLimitedError,
      code: "rate_limited",
      message: "Too many requests.",
      requestId: "req_429",
      retryAfter: 2,
      mayHaveRun: false,
    });
    expect(api.fetch).toHaveBeenCalledTimes(1);
  });

  it("503 model_unavailable → ModelUnavailableError, mayHaveRun true", async () => {
    const api = createMockApi(
      () =>
        new Response(apiBody("model_unavailable", "The model is unavailable."), {
          status: 503,
          headers: { "content-type": "application/json", "x-request-id": "req_503" },
        }),
    );
    const client = clientWith(api, { maxRetries: 0 });
    const err = await expectSdkError(client.detect(params), ModelUnavailableError, secrets);
    checkError(err, 503, {
      cls: ModelUnavailableError,
      code: "model_unavailable",
      message: `The model is unavailable. ${MAY_HAVE_RUN_NOTE}`,
      requestId: "req_503",
      retryAfter: null,
      mayHaveRun: true,
    });
    expect(api.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("types", () => {
  it("narrows code on subclasses", () => {
    expectTypeOf<RateLimitedError["code"]>().toEqualTypeOf<"rate_limited">();
    expectTypeOf<APIError["code"]>().toEqualTypeOf<string | null>();
    expectTypeOf<sdk.APIErrorCode>().toEqualTypeOf<keyof typeof API_ERROR_CLASSES>();
  });
});
