// TS-27 (T-32): non-retryable responses cause exactly one request through client.detect(), under fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APIError, type DetectParams } from "../src/index.js";
import { API_ERROR_CLASSES, type APIErrorCode } from "../src/errors.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import { apiError, clientWith, createMockApi, rawResponse, sequence, success, type Responder } from "./helpers/mock-api.js";

// T-18 (secretParams) has not landed: use the plain sample text.
const params: DetectParams = { text: "Hi José" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Cls = new (...a: any[]) => unknown;

/** The 15 known codes that are never retried, with their API status (SB-13). */
const NOT_RETRIED: ReadonlyArray<readonly [APIErrorCode, number]> = [
  ["unauthorized", 401],
  ["key_expired", 401],
  ["not_admitted", 403],
  ["account_blocked", 403],
  ["account_not_active", 403],
  ["forbidden", 403],
  ["evaluation_cap_reached", 403],
  ["invalid_request", 400],
  ["unknown_model", 400],
  ["unknown_category", 400],
  ["invalid_text", 400],
  ["text_too_long", 413],
  ["request_too_large", 413],
  ["insufficient_credit", 402],
  ["idempotency_key_reused", 409],
];
/** The five R-26 codes: retried. */
const RETRIED: readonly APIErrorCode[] = [
  "rate_limited",
  "model_busy",
  "service_unavailable",
  "access_check_unavailable",
  "request_timeout",
];
/** Answered after the API admits the request: not retried here (TS-40). */
const AFTER_ADMISSION: readonly APIErrorCode[] = ["model_unavailable"];

const STATUSES = [400, 401, 402, 403, 409, 413];
const HTML = "<html><body>Error</body></html>";

interface Row {
  name: string;
  response: Responder;
  cls: Cls;
  status: number;
  code: string | null;
  retryAfter: number | null;
  message?: string;
  maxRetries?: number;
}

const rows: Row[] = [];
for (const [code, status] of NOT_RETRIED) {
  for (const retryAfter of [undefined, 1]) {
    rows.push({
      name: `${status} ${code}${retryAfter === undefined ? "" : ", Retry-After 1"}`,
      response: apiError(status, code, retryAfter === undefined ? {} : { retryAfter }),
      cls: API_ERROR_CLASSES[code],
      status,
      code,
      retryAfter: retryAfter ?? null,
    });
  }
}
for (const status of STATUSES) {
  rows.push({
    name: `${status} unknown code new_thing, Retry-After 1`,
    response: apiError(status, "new_thing", { retryAfter: 1 }),
    cls: APIError,
    status,
    code: "new_thing",
    retryAfter: 1,
  });
  rows.push({
    name: `${status} HTML body`,
    response: rawResponse(status, HTML, { "content-type": "text/html" }),
    cls: APIError,
    status,
    code: null,
    retryAfter: null,
    message: `The API returned HTTP ${status}.`,
  });
}
rows.push(
  {
    name: "502 HTML",
    response: rawResponse(502, HTML, { "content-type": "text/html" }),
    cls: APIError,
    status: 502,
    code: null,
    retryAfter: null,
    message: "The API returned HTTP 502.",
  },
  {
    name: "502 HTML, Retry-After 1",
    response: rawResponse(502, HTML, { "content-type": "text/html", "retry-after": "1" }),
    cls: APIError,
    status: 502,
    code: null,
    retryAfter: 1,
    message: "The API returned HTTP 502.",
  },
  {
    name: "503 HTML, Retry-After 1",
    response: rawResponse(503, HTML, { "content-type": "text/html", "retry-after": "1" }),
    cls: APIError,
    status: 503,
    code: null,
    retryAfter: 1,
    message: "The API returned HTTP 503.",
  },
  {
    name: "500 new_thing",
    response: apiError(500, "new_thing", { message: "m", requestId: "r1" }),
    cls: APIError,
    status: 500,
    code: "new_thing",
    retryAfter: null,
    message: "m",
  },
  {
    name: "500 new_thing, Retry-After 1",
    response: apiError(500, "new_thing", { message: "m", requestId: "r1", retryAfter: 1 }),
    cls: APIError,
    status: 500,
    code: "new_thing",
    retryAfter: 1,
    message: "m",
  },
  {
    name: "503 service_unavailable_v2",
    response: apiError(503, "service_unavailable_v2"),
    cls: APIError,
    status: 503,
    code: "service_unavailable_v2",
    retryAfter: null,
  },
);
for (const code of ["rate_limited", "model_busy"] as const) {
  for (const retryAfter of [1, undefined]) {
    rows.push({
      name: `maxRetries 0: 429 ${code}${retryAfter === undefined ? "" : ", Retry-After 1"}`,
      response: apiError(429, code, retryAfter === undefined ? {} : { retryAfter }),
      cls: API_ERROR_CLASSES[code],
      status: 429,
      code,
      retryAfter: retryAfter ?? null,
      maxRetries: 0,
    });
  }
}

describe("non-retryable responses cause exactly one request (R-27)", () => {
  it.each(rows.map((r) => [r.name, r] as const))("%s", async (_name, row) => {
    const api = createMockApi(sequence(row.response, success()));
    const client = clientWith(api, row.maxRetries === undefined ? {} : { maxRetries: row.maxRetries });
    let settledAt = -1;
    const p = expectSdkError(
      client.detect(params).finally(() => {
        settledAt = Date.now();
      }),
      row.cls,
    );
    await vi.runAllTimersAsync();
    const err = (await p) as APIError;
    expect(api.requests).toHaveLength(1);
    expect(settledAt).toBe(api.requests[0]!.at);
    expect(vi.getTimerCount()).toBe(0);
    expect(err.constructor).toBe(row.cls);
    expect(err.status).toBe(row.status);
    expect(err.code).toBe(row.code);
    expect(err.retryAfter).toBe(row.retryAfter);
    expect(err.mayHaveRun).toBe(false);
    if (row.message !== undefined) expect(err.message).toBe(row.message);
  });
});

describe("coverage", () => {
  it("every API_ERROR_CLASSES code is in exactly one of NOT_RETRIED, RETRIED, AFTER_ADMISSION", () => {
    const lists: Array<[string, readonly string[]]> = [
      ["NOT_RETRIED", NOT_RETRIED.map(([c]) => c)],
      ["RETRIED", RETRIED],
      ["AFTER_ADMISSION", AFTER_ADMISSION],
    ];
    const problems: string[] = [];
    for (const code of Object.keys(API_ERROR_CLASSES)) {
      const where = lists.filter(([, l]) => l.includes(code)).map(([n]) => n);
      if (where.length === 0) problems.push(`${code} is unclassified`);
      if (where.length > 1) problems.push(`${code} is in ${where.join(" and ")}`);
    }
    for (const [name, l] of lists) {
      for (const code of l) if (!Object.hasOwn(API_ERROR_CLASSES, code)) problems.push(`${code} in ${name} is not a known code`);
      if (new Set(l).size !== l.length) problems.push(`${name} lists a code twice`);
    }
    expect(problems, problems.join("; ")).toEqual([]);
  });
  // T-21's fixture (test/fixtures/api-error-codes.json) has not landed: the NOT_RETRIED statuses are not checked against it.
});

describe("positive control", () => {
  it("429 rate_limited with Retry-After 1 is retried once, after 1000 ms", async () => {
    const api = createMockApi(sequence(apiError(429, "rate_limited", { retryAfter: 1 }), success()));
    const client = clientWith(api);
    const p = client.detect(params);
    await vi.runAllTimersAsync();
    await p;
    expect(api.requests).toHaveLength(2);
    expect(api.requests[1]!.at - api.requests[0]!.at).toBe(1000);
  });
});
