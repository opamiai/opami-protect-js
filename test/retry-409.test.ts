// TS-41 (T-24): a 409 idempotency_key_reused on a retry rethrows the previous attempt's error,
// through client.detect(), under fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APIConnectionError,
  APIError,
  IdempotencyKeyReusedError,
  RateLimitedError,
  RequestTimeoutError,
  ServiceUnavailableError,
  AccessCheckUnavailableError,
  ModelBusyError,
  type DetectParams,
} from "../src/index.js";
import { CONNECTION_NOT_OPENED_MESSAGE, withMayHaveRunNote } from "../src/errors.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import { apiError, clientWith, connectionFailure, createMockApi, sequence, type Responder } from "./helpers/mock-api.js";

// T-18 (secretParams) has not landed: use the plain sample text.
const params: DetectParams = { text: "Hi José", idempotencyKey: "order-42" };

class CallerAbort extends Error {
  override name = "CallerAbort";
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type Cls = new (...a: any[]) => unknown;

/** The n-th response (1-based): `msg-n`, `req-n`, and `retryAfter: 0` unless given. */
const resp = (n: number, status: number, code: string, retryAfter?: number) =>
  apiError(status, code, {
    message: `msg-${n}`,
    requestId: `req-${n}`,
    ...((retryAfter ?? ([408, 429, 503].includes(status) ? 0 : undefined)) === undefined
      ? {}
      : { retryAfter: retryAfter ?? 0 }),
  });

interface Row {
  name: string;
  responders: Responder[];
  cls: Cls;
  /** 1-based index of the response whose error is expected. */
  from: number;
  status: number;
  code: string;
  /** True when the error is thrown as it is (not a may-have-run copy). */
  asIs?: boolean;
  maxRetries?: number;
  retryAfter?: number | null;
}

const retryable: Array<[string, number, string, Cls]> = [
  ["408 request_timeout", 408, "request_timeout", RequestTimeoutError],
  ["429 rate_limited", 429, "rate_limited", RateLimitedError],
  ["429 model_busy", 429, "model_busy", ModelBusyError],
  ["503 service_unavailable", 503, "service_unavailable", ServiceUnavailableError],
  ["503 access_check_unavailable", 503, "access_check_unavailable", AccessCheckUnavailableError],
];

const rows: Row[] = [
  ...retryable.map(([label, status, code, cls]): Row => ({
    name: `${label}, then 409 → response 1's class`,
    responders: [resp(1, status, code), resp(2, 409, "idempotency_key_reused")],
    cls,
    from: 1,
    status,
    code,
  })),
  { name: "409 first → IdempotencyKeyReusedError, 1 request", responders: [resp(1, 409, "idempotency_key_reused")], cls: IdempotencyKeyReusedError, from: 1, status: 409, code: "idempotency_key_reused", asIs: true },
  { name: "409 first with maxRetries 0", responders: [resp(1, 409, "idempotency_key_reused")], cls: IdempotencyKeyReusedError, from: 1, status: 409, code: "idempotency_key_reused", asIs: true, maxRetries: 0 },
  { name: "408 → 429 → 409 → the 429's error", responders: [resp(1, 408, "request_timeout"), resp(2, 429, "rate_limited"), resp(3, 409, "idempotency_key_reused")], cls: RateLimitedError, from: 2, status: 429, code: "rate_limited" },
  { name: "429 → 408 → 409 → the 408's error", responders: [resp(1, 429, "rate_limited"), resp(2, 408, "request_timeout"), resp(3, 409, "idempotency_key_reused")], cls: RequestTimeoutError, from: 2, status: 408, code: "request_timeout" },
  { name: "429 → 409 with maxRetries 5", responders: [resp(1, 429, "rate_limited"), resp(2, 409, "idempotency_key_reused")], cls: RateLimitedError, from: 1, status: 429, code: "rate_limited", maxRetries: 5 },
  { name: "429 then 409 other_conflict → that error", responders: [resp(1, 429, "rate_limited"), resp(2, 409, "other_conflict")], cls: APIError, from: 2, status: 409, code: "other_conflict", asIs: true },
  { name: "429 then 500 idempotency_key_reused → that error, not the 429", responders: [resp(1, 429, "rate_limited"), resp(2, 500, "idempotency_key_reused")], cls: IdempotencyKeyReusedError, from: 2, status: 500, code: "idempotency_key_reused", asIs: true },
];

describe("a 409 on a retry (TS-41), through client.detect()", () => {
  it.each(rows)("$name", async (row) => {
    const api = createMockApi(sequence(...row.responders));
    const client = clientWith(api, row.maxRetries === undefined ? {} : { maxRetries: row.maxRetries });
    const t0 = Date.now();
    let settledAt = -1;
    const p = expectSdkError(
      client.detect(params).finally(() => {
        settledAt = Date.now();
      }),
      row.cls,
    );
    await vi.runAllTimersAsync();
    const err = (await p) as APIError;

    expect(api.requests).toHaveLength(row.responders.length);
    expect(err.constructor).toBe(row.cls);
    expect(err.status).toBe(row.status);
    expect(err.code).toBe(row.code);
    expect(err.requestId).toBe(`req-${row.from}`);
    expect(err.retryAfter).toBe(row.status === 409 || row.status === 500 ? null : 0);
    expect(err.message).toBe(row.asIs ? `msg-${row.from}` : withMayHaveRunNote(`msg-${row.from}`));
    expect(err.mayHaveRun).toBe(!row.asIs);
    expect("cause" in err).toBe(false);
    expect(settledAt).toBe(api.requests.at(-1)!.at); // no wait after the last request
    for (const r of api.requests) expect(r.headers.get("idempotency-key")).toBe("order-42");
    if (row.responders.length > 1 && row.from === row.responders.length - 1 && row.responders.length === 2 && !row.asIs) {
      expect(api.requests[1]!.at - t0).toBe(0);
      expect(settledAt - t0).toBe(0);
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ECONNREFUSED then 409 → a copy of the APIConnectionError from attempt 1", async () => {
    const api = createMockApi(sequence(connectionFailure("ECONNREFUSED"), resp(2, 409, "idempotency_key_reused")));
    const client = clientWith(api);
    const t0 = Date.now();
    let settledAt = -1;
    const p = expectSdkError(
      client.detect(params).finally(() => {
        settledAt = Date.now();
      }),
      APIConnectionError,
    );
    await vi.runAllTimersAsync();
    const err = await p;
    expect(api.requests).toHaveLength(2);
    expect(err.constructor).toBe(APIConnectionError);
    expect(err.message).toBe(withMayHaveRunNote(CONNECTION_NOT_OPENED_MESSAGE));
    expect(err.mayHaveRun).toBe(true);
    expect(((err.cause as { cause?: { code?: string } }).cause)?.code).toBe("ECONNREFUSED");
    expect(api.requests[1]!.at - t0).toBeGreaterThanOrEqual(375);
    expect(api.requests[1]!.at - t0).toBeLessThanOrEqual(500);
    expect(settledAt).toBe(api.requests[1]!.at);
    for (const r of api.requests) expect(r.headers.get("idempotency-key")).toBe("order-42");
  });

  it("408 then 409 with no idempotencyKey → both requests carry the same generated key", async () => {
    const api = createMockApi(sequence(resp(1, 408, "request_timeout"), resp(2, 409, "idempotency_key_reused")));
    const client = clientWith(api);
    const p = expectSdkError(client.detect({ text: "Hi José" }), RequestTimeoutError);
    await vi.runAllTimersAsync();
    await p;
    const keys = api.requests.map((r) => r.headers.get("idempotency-key"));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it("abort during the Retry-After wait → the caller's reason, no second request", async () => {
    const api = createMockApi(sequence(resp(1, 429, "rate_limited", 5), resp(2, 409, "idempotency_key_reused")));
    const client = clientWith(api);
    const controller = new AbortController();
    const p = expectSdkError(client.detect({ ...params, signal: controller.signal }), CallerAbort);
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort(new CallerAbort("stop"));
    const err = await p;
    expect(err).toBe(controller.signal.reason);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
