// TS-24 Point 1 (T-29): R-24's acceptance test. Unknown codes, non-JSON
// bodies, the x-request-id fallback, network and body-read failures, the
// caller's abort, and unit rows for toTransportError, callFetch, readBodyText
// and isPreConnectionFailure. No network: detect() rows use the mock API (T-14).
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import * as sdk from "../src/index.js";
import {
  APIConnectionError,
  APIError,
  APITimeoutError,
  InvalidRequestError,
  OpamiProtect,
  OpamiProtectError,
  type DetectParams,
} from "../src/index.js";
import {
  BODY_READ_FAILED_MESSAGE,
  CONNECTION_FAILED_MESSAGE,
  CONNECTION_NOT_OPENED_MESSAGE,
  TIMEOUT_MESSAGE,
} from "../src/errors.js";
import { isPreConnectionFailure, PRE_CONNECTION_CODES } from "../src/connection-failure.js";
import { callFetch, readBodyText, toTransportError, type AttemptSignals } from "../src/transport.js";
import { collectErrorText, expectSdkError } from "./helpers/leak-scan.js";
import { clientWith, createMockApi, TEST_KEY, type Responder } from "./helpers/mock-api.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

// T-18 (secretParams) has not landed: use the plain sample text.
const params: DetectParams = { text: "Hi José" };
const secrets = [TEST_KEY, "José"];

/** A test-local abort reason, so identity checks cannot pass by accident on a DOMException. */
class CallerAbort extends Error {
  override name = "CallerAbort";
}

const json = (value: unknown) => JSON.stringify(value);

function respond(body: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(body === "" ? null : body, { status, headers });
}

/** A client whose global fetch is the mock API answered by `responder`. */
function setup(responder: Responder) {
  const api = createMockApi(responder);
  const client = clientWith(api, { maxRetries: 0 });
  return { api, client };
}

/** `fetch failed` with `cause.code` set, as Node/undici reports a system error (T-25's responder is not there yet). */
function connectionFailure(code: string): TypeError {
  return Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("connect failed"), { code }),
  });
}

/** A Response whose own `text` is replaced, so the body read fails. */
function failingBody(status: number, text: () => Promise<string>): Response {
  return Object.defineProperty(new Response("", { status }), "text", { value: text });
}

function noHttpUndefined(err: unknown): void {
  for (const { where, text } of collectErrorText(err)) {
    expect(text.includes("HTTP undefined"), where).toBe(false);
  }
}

/** The fields every APIConnectionError row checks. */
function checkConnectionError(
  err: APIConnectionError,
  expected: { message: string; mayHaveRun: boolean; cause: unknown },
): void {
  expect(err.constructor).toBe(APIConnectionError);
  expect(err).toBeInstanceOf(OpamiProtectError);
  expect(err).not.toBeInstanceOf(APIError);
  expect(err).not.toBeInstanceOf(APITimeoutError);
  expect(err.name).toBe("APIConnectionError");
  expect(err.message).toBe(expected.message);
  expect(err.mayHaveRun).toBe(expected.mayHaveRun);
  expect(Object.hasOwn(err, "cause")).toBe(true);
  expect(err.cause).toBe(expected.cause);
  noHttpUndefined(err);
}

function checkTimeoutError(err: unknown, cause: unknown): void {
  expect((err as object).constructor).toBe(APITimeoutError);
  expect(err).toBeInstanceOf(APIConnectionError);
  expect(err).toBeInstanceOf(OpamiProtectError);
  expect(err).not.toBeInstanceOf(APIError);
  const e = err as APITimeoutError;
  expect(e.name).toBe("APITimeoutError");
  expect(e.message).toBe(TIMEOUT_MESSAGE);
  expect(e.mayHaveRun).toBe(true);
  expect(e.cause).toBe(cause);
  noHttpUndefined(e);
}

function checkApiError(
  err: APIError,
  expected: { cls: new (...a: any[]) => APIError; status: number; code: string | null; message: string; requestId: string | null },
): void {
  expect(err.constructor).toBe(expected.cls);
  expect(err).toBeInstanceOf(OpamiProtectError);
  expect(err.status).toBe(expected.status);
  expect(err.code).toBe(expected.code);
  expect(err.message).toBe(expected.message);
  expect(err.requestId).toBe(expected.requestId);
  expect(err.retryAfter).toBeNull();
  expect(err.mayHaveRun).toBe(false);
  expect(Object.hasOwn(err, "cause")).toBe(false);
}

const MARKER = "MARKER-7f3a";
const GATEWAY_HTML = `<html><head><title>502 Bad Gateway</title></head><body>${MARKER}</body></html>`;

function noGatewayText(err: unknown): void {
  for (const { where, text } of collectErrorText(err)) {
    for (const needle of [MARKER, "<html", "Bad Gateway"]) {
      expect(text.includes(needle), `${needle} in ${where}`).toBe(false);
    }
  }
}

describe("unknown code (R-24 clause 1)", () => {
  it("418 new_thing without a message → exactly APIError with the raw code", async () => {
    const { api, client } = setup(() => respond(json({ error: { code: "new_thing" } }), 418, { "content-type": "application/json" }));
    const err = await expectSdkError(client.detect(params), APIError, secrets);
    checkApiError(err, { cls: APIError, status: 418, code: "new_thing", message: "The API returned HTTP 418.", requestId: null });
    expect(api.fetch).toHaveBeenCalledTimes(1);
  });

  it("418 new_thing with a message and request_id", async () => {
    const { client } = setup(() =>
      respond(json({ error: { code: "new_thing", message: "Short and stout" }, request_id: "req_1" }), 418, {
        "content-type": "application/json",
      }),
    );
    const err = await expectSdkError(client.detect(params), APIError, secrets);
    checkApiError(err, { cls: APIError, status: 418, code: "new_thing", message: "Short and stout", requestId: "req_1" });
  });

  it('code "__proto__" → APIError with that raw code', async () => {
    const { client } = setup(() => respond('{"error":{"code":"__proto__"}}', 418, { "content-type": "application/json" }));
    const err = await expectSdkError(client.detect(params), APIError, secrets);
    checkApiError(err, { cls: APIError, status: 418, code: "__proto__", message: "The API returned HTTP 418.", requestId: null });
  });
});

describe("non-JSON bodies (R-24 clause 2)", () => {
  it("502 text/html page → exactly APIError, code null, no HTML on the error", async () => {
    const { client } = setup(() => respond(GATEWAY_HTML, 502, { "content-type": "text/html" }));
    const err = await expectSdkError(client.detect(params), APIError, secrets);
    checkApiError(err, { cls: APIError, status: 502, code: null, message: "The API returned HTTP 502.", requestId: null });
    noGatewayText(err);
  });

  it("502 text/html page with x-request-id: gw_1", async () => {
    const { client } = setup(() => respond(GATEWAY_HTML, 502, { "content-type": "text/html", "x-request-id": "gw_1" }));
    const err = await expectSdkError(client.detect(params), APIError, secrets);
    checkApiError(err, { cls: APIError, status: 502, code: null, message: "The API returned HTTP 502.", requestId: "gw_1" });
    noGatewayText(err);
  });

  it.each([
    ["503 empty body", 503, "", {}],
    ["504 text/plain", 504, "Gateway Timeout", { "content-type": "text/plain" }],
    ["500 {}", 500, "{}", { "content-type": "application/json" }],
    ['500 {"error":"oops"}', 500, '{"error":"oops"}', { "content-type": "application/json" }],
  ] as const)("%s → APIError, code null, fallback message", async (_name, status, body, headers) => {
    const { client } = setup(() => respond(body, status, headers));
    const err = await expectSdkError(client.detect(params), APIError, secrets);
    checkApiError(err, { cls: APIError, status, code: null, message: `The API returned HTTP ${status}.`, requestId: null });
    for (const { where, text } of collectErrorText(err)) {
      expect(text.includes("Gateway Timeout"), where).toBe(false);
      expect(text.includes("oops"), where).toBe(false);
    }
  });

  it("a 100 kB HTML page → APIError, code null, none of the page on the error", async () => {
    const page = `<html><body>${MARKER}${"x".repeat(100_000)}</body></html>`;
    const { client } = setup(() => respond(page, 502, { "content-type": "text/html" }));
    const err = await expectSdkError(client.detect(params), APIError, secrets);
    checkApiError(err, { cls: APIError, status: 502, code: null, message: "The API returned HTTP 502.", requestId: null });
    noGatewayText(err);
  });

  it("JSON labelled text/html is still read as JSON and keeps its code", async () => {
    const { client } = setup(() =>
      respond(json({ error: { code: "invalid_request", message: "Bad field." }, request_id: "req_h" }), 400, {
        "content-type": "text/html",
      }),
    );
    const err = await expectSdkError(client.detect(params), InvalidRequestError, secrets);
    checkApiError(err, { cls: InvalidRequestError, status: 400, code: "invalid_request", message: "Bad field.", requestId: "req_h" });
  });

  it("an unknown code labelled text/html keeps its raw code", async () => {
    const { client } = setup(() => respond(json({ error: { code: "new_thing" } }), 418, { "content-type": "text/html" }));
    const err = await expectSdkError(client.detect(params), APIError, secrets);
    checkApiError(err, { cls: APIError, status: 418, code: "new_thing", message: "The API returned HTTP 418.", requestId: null });
  });
});

describe("requestId falls back to x-request-id (R-24 clause 3)", () => {
  const unknownCode = (requestId?: string) =>
    json({ error: { code: "new_thing" }, ...(requestId === undefined ? {} : { request_id: requestId }) });

  it.each([
    ["unknown code, header only → header", unknownCode(), { "x-request-id": "hdr_1" }, "hdr_1"],
    ["unknown code, body and header → body", unknownCode("req_1"), { "x-request-id": "hdr_1" }, "req_1"],
    ["unknown code, neither → null", unknownCode(), {}, null],
  ] as const)("%s", async (_name, body, headers, requestId) => {
    const { client } = setup(() => respond(body, 418, { "content-type": "application/json", ...headers }));
    const err = await expectSdkError(client.detect(params), APIError, secrets);
    checkApiError(err, { cls: APIError, status: 418, code: "new_thing", message: "The API returned HTTP 418.", requestId });
  });

  it.each([
    ["non-JSON, header → header", { "x-request-id": "gw_1" }, "gw_1"],
    ["non-JSON, no header → null", {}, null],
  ] as const)("%s", async (_name, headers, requestId) => {
    const { client } = setup(() => respond(GATEWAY_HTML, 502, { "content-type": "text/html", ...headers }));
    const err = await expectSdkError(client.detect(params), APIError, secrets);
    checkApiError(err, { cls: APIError, status: 502, code: null, message: "The API returned HTTP 502.", requestId });
  });
});

describe("network failures: the fetch call (R-24 clause 4)", () => {
  const nested = new Error("outer", { cause: new Error("middle", { cause: new Error("inner") }) });
  const rejections: Array<[string, unknown]> = [
    ['TypeError("fetch failed")', new TypeError("fetch failed")],
    ["a string", "socket hang up"],
    ["undefined", undefined],
    ["an Error with a nested cause.cause", nested],
  ];

  it.each(rejections)("fetch rejects with %s → APIConnectionError, cause kept as it is", async (_name, raw) => {
    const { api, client } = setup(() => {
      throw raw;
    });
    const err = await expectSdkError(client.detect(params), APIConnectionError, secrets);
    checkConnectionError(err, { message: CONNECTION_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
    expect(api.fetch).toHaveBeenCalledTimes(1);
  });

  it("fetch throws synchronously → APIConnectionError", async () => {
    const raw = new TypeError("fetch failed");
    const fetchStub = vi.fn((): Promise<Response> => {
      throw raw;
    });
    vi.stubGlobal("fetch", fetchStub); // the global fetch, looked up at call time (no fetch option)
    const client = new OpamiProtect({ apiKey: TEST_KEY, maxRetries: 0 });
    const err = await expectSdkError(client.detect(params), APIConnectionError, secrets);
    checkConnectionError(err, { message: CONNECTION_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });

  it.each(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"])(
    "cause.code %s → mayHaveRun false, the not-opened message",
    async (code) => {
      const raw = connectionFailure(code);
      const { client } = setup(() => {
        throw raw;
      });
      const err = await expectSdkError(client.detect(params), APIConnectionError, secrets);
      checkConnectionError(err, { message: CONNECTION_NOT_OPENED_MESSAGE, mayHaveRun: false, cause: raw });
    },
  );

  it("cause.code ECONNRESET → mayHaveRun true", async () => {
    const raw = connectionFailure("ECONNRESET");
    const { client } = setup(() => {
      throw raw;
    });
    const err = await expectSdkError(client.detect(params), APIConnectionError, secrets);
    checkConnectionError(err, { message: CONNECTION_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
  });

  it("raw.code ECONNREFUSED with no cause → mayHaveRun true", async () => {
    const raw = Object.assign(new TypeError("fetch failed"), { code: "ECONNREFUSED" });
    const { client } = setup(() => {
      throw raw;
    });
    const err = await expectSdkError(client.detect(params), APIConnectionError, secrets);
    checkConnectionError(err, { message: CONNECTION_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
  });
});

describe("network failures: the body read", () => {
  it.each([200, 503])("%i, text() rejects → APIConnectionError, body-read message", async (status) => {
    const raw = new TypeError("terminated");
    const { client } = setup(() => failingBody(status, () => Promise.reject(raw)));
    const err = await expectSdkError(client.detect(params), APIConnectionError, secrets);
    checkConnectionError(err, { message: BODY_READ_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
  });

  it.each([200, 503])("%i, text() rejects with cause.code ECONNREFUSED → still mayHaveRun true", async (status) => {
    const raw = connectionFailure("ECONNREFUSED");
    const { client } = setup(() => failingBody(status, () => Promise.reject(raw)));
    const err = await expectSdkError(client.detect(params), APIConnectionError, secrets);
    checkConnectionError(err, { message: BODY_READ_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
  });

  it.each([200, 503])("%i, text() throws synchronously → APIConnectionError", async (status) => {
    const raw = new TypeError("Body is unusable");
    const { client } = setup(() =>
      failingBody(status, () => {
        throw raw;
      }),
    );
    const err = await expectSdkError(client.detect(params), APIConnectionError, secrets);
    checkConnectionError(err, { message: BODY_READ_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
  });

  it("a throwing text getter is part of the body read → APIConnectionError", async () => {
    const raw = new RangeError("no text");
    const { client } = setup(() =>
      Object.defineProperty(new Response("", { status: 200 }), "text", {
        get() {
          throw raw;
        },
      }),
    );
    const err = await expectSdkError(client.detect(params), APIConnectionError, secrets);
    checkConnectionError(err, { message: BODY_READ_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
  });
});

describe("not wrapped", () => {
  it("an ok getter that throws RangeError rejects with that same RangeError", async () => {
    const raw = new RangeError("bad response");
    const { client } = setup(
      () =>
        ({
          get ok(): boolean {
            throw raw;
          },
        }) as unknown as Response,
    );
    const err = await expectSdkError(client.detect(params), RangeError, secrets);
    expect(err).toBe(raw);
    expect(err).not.toBeInstanceOf(OpamiProtectError);
  });

  it("a status getter that throws after the body read rejects with that same RangeError", async () => {
    const raw = new RangeError("bad status");
    const { client } = setup(
      () =>
        ({
          ok: false,
          text: () => Promise.resolve("{}"),
          headers: new Headers(),
          get status(): number {
            throw raw;
          },
        }) as unknown as Response,
    );
    const err = await expectSdkError(client.detect(params), RangeError, secrets);
    expect(err).toBe(raw);
  });

  it("a 200 non-JSON body → exactly OpamiProtectError (unreadable body), not APIConnectionError", async () => {
    const { client } = setup(() => respond("<html>ok</html>", 200, { "content-type": "text/html" }));
    const err = await expectSdkError(client.detect(params), OpamiProtectError, secrets);
    expect(err.constructor).toBe(OpamiProtectError);
    expect(err.message).toBe("The API returned a response the SDK could not read (body).");
    expect(err.mayHaveRun).toBe(true);
    expect(Object.hasOwn(err, "cause")).toBe(false);
  });
});

describe("the caller's abort (rule 1)", () => {
  // The stubs abort the caller's signal themselves, from inside the fetch call or the body read.
  it("in fetch, abort(new CallerAbort) → that same reason", async () => {
    const controller = new AbortController();
    const { client } = setup(() => {
      controller.abort(new CallerAbort("stop"));
      throw controller.signal.reason;
    });
    const err = await expectSdkError(client.detect({ ...params, signal: controller.signal }), CallerAbort, secrets);
    expect(err).toBe(controller.signal.reason);
  });

  it("in fetch, abort() → that same DOMException", async () => {
    const controller = new AbortController();
    const { client } = setup(() => {
      controller.abort();
      throw controller.signal.reason;
    });
    const err = await expectSdkError(client.detect({ ...params, signal: controller.signal }), DOMException, secrets);
    expect(err).toBe(controller.signal.reason);
  });

  it.each([200, 503])("in the body read (%i), abort(new CallerAbort) → that same reason", async (status) => {
    const controller = new AbortController();
    const { client } = setup(() =>
      failingBody(status, () => {
        controller.abort(new CallerAbort("stop"));
        return Promise.reject(controller.signal.reason);
      }),
    );
    const err = await expectSdkError(client.detect({ ...params, signal: controller.signal }), CallerAbort, secrets);
    expect(err).toBe(controller.signal.reason);
  });

  it("in the body read, abort() → that same DOMException", async () => {
    const controller = new AbortController();
    const { client } = setup(() =>
      failingBody(200, () => {
        controller.abort();
        return Promise.reject(controller.signal.reason);
      }),
    );
    const err = await expectSdkError(client.detect({ ...params, signal: controller.signal }), DOMException, secrets);
    expect(err).toBe(controller.signal.reason);
  });

  it("the caller aborted but fetch rejects with a different error → APIConnectionError", async () => {
    const controller = new AbortController();
    const raw = new TypeError("fetch failed");
    // A fetch that fails synchronously, before the SDK's race on the attempt signal starts (TS-13): the failure
    // happened before the abort was observed. (An async fetch would lose the race to the caller's reason.)
    const fetch = (): Promise<Response> => {
      controller.abort(new CallerAbort("stop"));
      throw raw;
    };
    const client = new OpamiProtect({ apiKey: TEST_KEY, fetch, maxRetries: 0 });
    const err = await expectSdkError(client.detect({ ...params, signal: controller.signal }), APIConnectionError, secrets);
    checkConnectionError(err, { message: CONNECTION_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
  });
});

describe("toTransportError (unit)", () => {
  const live = () => new AbortController().signal;
  const fired = (reason: unknown = new CallerAbort("stop")) => AbortSignal.abort(reason);
  /** A signal-like object whose `aborted` getter throws. */
  const throwingSignal = () =>
    ({
      get aborted(): boolean {
        throw new Error("aborted getter");
      },
      get reason(): unknown {
        throw new Error("reason getter");
      },
    }) as unknown as AbortSignal;

  const steps = ["fetch", "body"] as const;
  const messageFor = (step: "fetch" | "body") => (step === "fetch" ? CONNECTION_FAILED_MESSAGE : BODY_READ_FAILED_MESSAGE);

  it.each(steps)("%s, no signals → APIConnectionError", (step) => {
    const raw = new TypeError("x");
    checkConnectionError(toTransportError(raw, step) as APIConnectionError, { message: messageFor(step), mayHaveRun: true, cause: raw });
  });

  it.each(steps)("%s, both signals live → APIConnectionError", (step) => {
    const raw = new TypeError("x");
    const out = toTransportError(raw, step, { caller: live(), timeout: live() });
    checkConnectionError(out as APIConnectionError, { message: messageFor(step), mayHaveRun: true, cause: raw });
  });

  it.each(steps)("%s, caller aborted and err is its reason → err itself", (step) => {
    const caller = fired();
    expect(toTransportError(caller.reason, step, { caller })).toBe(caller.reason);
  });

  it.each(steps)("%s, caller aborted with abort() and err is its DOMException → err itself", (step) => {
    const controller = new AbortController();
    controller.abort();
    const reason: unknown = controller.signal.reason;
    expect(reason).toBeInstanceOf(DOMException);
    expect(toTransportError(reason, step, { caller: controller.signal })).toBe(reason);
  });

  it.each(steps)("%s, caller aborted, err is a different error → APIConnectionError", (step) => {
    const raw = new TypeError("x");
    const out = toTransportError(raw, step, { caller: fired() });
    checkConnectionError(out as APIConnectionError, { message: messageFor(step), mayHaveRun: true, cause: raw });
  });

  it.each(steps)("%s, a live caller signal does not match err undefined (its reason is undefined)", (step) => {
    const out = toTransportError(undefined, step, { caller: live() });
    checkConnectionError(out as APIConnectionError, { message: messageFor(step), mayHaveRun: true, cause: undefined });
  });

  it.each(steps)("%s, timeout fired → APITimeoutError", (step) => {
    const raw = new TypeError("x");
    checkTimeoutError(toTransportError(raw, step, { timeout: fired(new DOMException("t", "TimeoutError")) }), raw);
  });

  it.each(steps)("%s, timeout fired, err is a pre-connection failure → APITimeoutError, mayHaveRun true", (step) => {
    const raw = connectionFailure("ECONNREFUSED");
    checkTimeoutError(toTransportError(raw, step, { timeout: fired() }), raw);
  });

  it.each(steps)("%s, timeout fired, caller live → APITimeoutError", (step) => {
    const raw = new TypeError("x");
    checkTimeoutError(toTransportError(raw, step, { caller: live(), timeout: fired() }), raw);
  });

  it.each(steps)("%s, rule order: both fired, err is the caller's reason → err", (step) => {
    const caller = fired(new CallerAbort("stop"));
    const timeout = fired(new DOMException("t", "TimeoutError"));
    expect(toTransportError(caller.reason, step, { caller, timeout })).toBe(caller.reason);
  });

  it.each(steps)("%s, both fired, err is not the caller's reason → APITimeoutError", (step) => {
    const raw = new TypeError("x");
    checkTimeoutError(toTransportError(raw, step, { caller: fired(), timeout: fired() }), raw);
  });

  it.each(steps)("%s, both fired, err is the timeout's reason → APITimeoutError", (step) => {
    const timeout = fired(new DOMException("t", "TimeoutError"));
    checkTimeoutError(toTransportError(timeout.reason, step, { caller: fired(), timeout }), timeout.reason);
  });

  it.each(steps)("%s, a caller signal whose aborted getter throws counts as not aborted", (step) => {
    const raw = new TypeError("x");
    const out = toTransportError(raw, step, { caller: throwingSignal() });
    checkConnectionError(out as APIConnectionError, { message: messageFor(step), mayHaveRun: true, cause: raw });
  });

  it.each(steps)("%s, a timeout signal whose aborted getter throws counts as not fired", (step) => {
    const raw = new TypeError("x");
    const out = toTransportError(raw, step, { caller: throwingSignal(), timeout: throwingSignal() });
    checkConnectionError(out as APIConnectionError, { message: messageFor(step), mayHaveRun: true, cause: raw });
  });

  it("a signals object whose getters throw counts as no signals", () => {
    const raw = new TypeError("x");
    const signals = {
      get caller(): AbortSignal {
        throw new Error("caller getter");
      },
      get timeout(): AbortSignal {
        throw new Error("timeout getter");
      },
    } as AttemptSignals;
    const out = toTransportError(raw, "fetch", signals);
    checkConnectionError(out as APIConnectionError, { message: CONNECTION_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
  });

  it("fetch: pre-connection codes → not-opened, mayHaveRun false; body: always true", () => {
    for (const code of ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]) {
      const raw = connectionFailure(code);
      checkConnectionError(toTransportError(raw, "fetch") as APIConnectionError, {
        message: CONNECTION_NOT_OPENED_MESSAGE,
        mayHaveRun: false,
        cause: raw,
      });
      checkConnectionError(toTransportError(raw, "body") as APIConnectionError, {
        message: BODY_READ_FAILED_MESSAGE,
        mayHaveRun: true,
        cause: raw,
      });
    }
  });

  it("never copies anything from err into the message", () => {
    const raw = Object.assign(new Error("RAW-MESSAGE-91c2"), { cause: { code: "RAW-CODE-91c2" } });
    for (const step of steps) {
      for (const signals of [{}, { timeout: fired() }] as AttemptSignals[]) {
        const out = toTransportError(raw, step, signals) as APIConnectionError;
        expect(out.message.includes("91c2")).toBe(false);
        expect(out.message.includes("undefined")).toBe(false);
      }
    }
  });
});

describe("callFetch and readBodyText (unit)", () => {
  it("callFetch passes the resolved Response through unchanged", async () => {
    const response = new Response("ok");
    expect(await callFetch(() => Promise.resolve(response))).toBe(response);
    expect(await callFetch(() => Promise.resolve(response), { caller: new AbortController().signal })).toBe(response);
  });

  it("callFetch wraps a synchronous throw from the thunk", async () => {
    const raw = new TypeError("Illegal invocation");
    const err = await expectSdkError(
      callFetch(() => {
        throw raw;
      }),
      APIConnectionError,
    );
    checkConnectionError(err, { message: CONNECTION_FAILED_MESSAGE, mayHaveRun: true, cause: raw });
  });

  it("callFetch passes the caller's abort reason through by identity", async () => {
    const caller = AbortSignal.abort(new CallerAbort("stop"));
    const err = await expectSdkError(callFetch(() => Promise.reject(caller.reason), { caller }), CallerAbort);
    expect(err).toBe(caller.reason);
  });

  it("readBodyText returns the exact string", async () => {
    const text = "exact ✓ text 😀 \u0000 end";
    expect(await readBodyText(new Response(text))).toBe(text);
    expect(await readBodyText(new Response(""))).toBe("");
  });

  it("readBodyText wraps a missing text method", async () => {
    const err = await expectSdkError(readBodyText({} as Response), APIConnectionError);
    expect(err.message).toBe(BODY_READ_FAILED_MESSAGE);
    expect(err.mayHaveRun).toBe(true);
    expect(err.cause).toBeInstanceOf(TypeError);
  });

  it("readBodyText gives APITimeoutError when the timeout has fired", async () => {
    const raw = new DOMException("t", "TimeoutError");
    const timeout = AbortSignal.abort(raw);
    const err = await expectSdkError(readBodyText(failingBody(200, () => Promise.reject(raw)), { timeout }), APITimeoutError);
    checkTimeoutError(err, raw);
  });
});

describe("isPreConnectionFailure (minimal; T-25 adds the full table)", () => {
  it("lists exactly the three pre-connection codes", () => {
    expect([...PRE_CONNECTION_CODES].sort()).toEqual(["EAI_AGAIN", "ECONNREFUSED", "ENOTFOUND"]);
  });

  it.each(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"])("true for cause.code %s", (code) => {
    expect(isPreConnectionFailure(connectionFailure(code))).toBe(true);
  });

  it("false for ECONNRESET, no cause, and raw.code alone", () => {
    expect(isPreConnectionFailure(connectionFailure("ECONNRESET"))).toBe(false);
    expect(isPreConnectionFailure(new TypeError("fetch failed"))).toBe(false);
    expect(isPreConnectionFailure(Object.assign(new TypeError("fetch failed"), { code: "ECONNREFUSED" }))).toBe(false);
  });
});

describe("class shape", () => {
  const FORBIDDEN = ["status", "code", "request", "headers", "init", "options", "response", "body", "params", "text", "seed"];
  const withoutStack = (err: object) =>
    Reflect.ownKeys(err)
      .map(String)
      .filter((k) => k !== "stack")
      .sort();

  it("APIConnectionError with a cause has exactly cause, mayHaveRun, message, name", () => {
    const err = new APIConnectionError("m", { mayHaveRun: true, cause: 1 });
    expect(withoutStack(err)).toEqual(["cause", "mayHaveRun", "message", "name"]);
    expect(err.cause).toBe(1);
  });

  it("APITimeoutError with a cause has the same own keys", () => {
    expect(withoutStack(new APITimeoutError("m", { cause: 1 }))).toEqual(["cause", "mayHaveRun", "message", "name"]);
  });

  it("no own cause when none is given", () => {
    for (const err of [new APIConnectionError("m", { mayHaveRun: false }), new APITimeoutError("m"), new APITimeoutError("m", {})]) {
      expect(Object.hasOwn(err, "cause")).toBe(false);
      expect(withoutStack(err)).toEqual(["mayHaveRun", "message", "name"]);
    }
  });

  it("a cause of undefined, when given, is an own property", () => {
    const err = new APIConnectionError("m", { mayHaveRun: true, cause: undefined });
    expect(Object.hasOwn(err, "cause")).toBe(true);
    expect(err.cause).toBeUndefined();
  });

  it("APIConnectionError keeps the mayHaveRun it is given", () => {
    expect(new APIConnectionError("m", { mayHaveRun: false }).mayHaveRun).toBe(false);
    expect(new APIConnectionError("m", { mayHaveRun: true }).mayHaveRun).toBe(true);
  });

  it("APITimeoutError is always mayHaveRun true", () => {
    expect(new APITimeoutError("m").mayHaveRun).toBe(true);
    const forced = new APITimeoutError("m", { mayHaveRun: false } as unknown as { cause?: unknown });
    expect(forced.mayHaveRun).toBe(true);
    expect(Object.hasOwn(forced, "cause")).toBe(false);
  });

  it("names, class tree and messages", () => {
    const conn = new APIConnectionError("m", { mayHaveRun: true });
    const timeout = new APITimeoutError("t");
    expect(conn.name).toBe("APIConnectionError");
    expect(timeout.name).toBe("APITimeoutError");
    expect(conn.message).toBe("m");
    expect(timeout).toBeInstanceOf(APIConnectionError);
    expect(timeout).toBeInstanceOf(OpamiProtectError);
    expect(timeout).toBeInstanceOf(Error);
    expect(conn).not.toBeInstanceOf(APIError);
    expect(timeout).not.toBeInstanceOf(APIError);
  });

  it.each([
    ["APIConnectionError", new APIConnectionError("m", { mayHaveRun: true, cause: 1 })],
    ["APITimeoutError", new APITimeoutError("m", { cause: 1 })],
  ] as const)("%s: name, message, cause writable or configurable; mayHaveRun read-only", async (_name, err) => {
    for (const key of ["name", "message", "cause"]) {
      const d = Object.getOwnPropertyDescriptor(err, key);
      expect(d, key).toBeDefined();
      expect(d!.writable === true || d!.configurable === true, key).toBe(true);
    }
    const m = Object.getOwnPropertyDescriptor(err, "mayHaveRun");
    expect(m?.writable).toBe(false);
    await expectSdkError(() => {
      // @ts-expect-error read-only
      err.mayHaveRun = false;
    }, TypeError);
  });

  it.each([
    ["APIConnectionError", new APIConnectionError("m", { mayHaveRun: true, cause: 1 })],
    ["APITimeoutError", new APITimeoutError("m", { cause: 1 })],
  ] as const)("%s has none of the forbidden properties", (_name, err) => {
    for (const key of FORBIDDEN) expect(key in err, key).toBe(false);
  });

  it("the options argument is read, never stored", () => {
    const options = { mayHaveRun: true, cause: 1 };
    const err = new APIConnectionError("m", options);
    for (const key of Reflect.ownKeys(err)) {
      expect(Object.getOwnPropertyDescriptor(err, key)?.value).not.toBe(options);
    }
  });

  it("both classes are exported; the internals are not", () => {
    expect((sdk as Record<string, unknown>)["APIConnectionError"]).toBe(APIConnectionError);
    expect((sdk as Record<string, unknown>)["APITimeoutError"]).toBe(APITimeoutError);
    for (const name of [
      "toTransportError",
      "callFetch",
      "readBodyText",
      "AttemptSignals",
      "CONNECTION_NOT_OPENED_MESSAGE",
      "CONNECTION_FAILED_MESSAGE",
      "BODY_READ_FAILED_MESSAGE",
      "TIMEOUT_MESSAGE",
      "isPreConnectionFailure",
      "PRE_CONNECTION_CODES",
    ]) {
      expect(Object.hasOwn(sdk, name), name).toBe(false);
    }
  });

  it("types: APITimeoutError extends APIConnectionError; neither extends APIError", () => {
    expectTypeOf<APITimeoutError>().toExtend<APIConnectionError>();
    expectTypeOf<APIConnectionError>().toExtend<OpamiProtectError>();
    expectTypeOf<APIConnectionError>().not.toExtend<APIError>();
    expectTypeOf<APITimeoutError>().not.toExtend<APIError>();
    expectTypeOf<APIConnectionError["mayHaveRun"]>().toEqualTypeOf<boolean>();
  });

  it("the client still has no own keys", () => {
    vi.stubGlobal("fetch", createMockApi().fetch);
    expect(Reflect.ownKeys(new OpamiProtect({ apiKey: TEST_KEY }))).toEqual([]);
  });
});

describe("messages", () => {
  it("the four constants are the exact strings", () => {
    expect(CONNECTION_NOT_OPENED_MESSAGE).toBe(
      "Could not connect to the Opami Protect API. The request never reached the API, so it did not run.",
    );
    expect(CONNECTION_FAILED_MESSAGE).toBe(
      "The connection to the Opami Protect API failed. The call may have run on the API; to retry it, use a new Idempotency-Key.",
    );
    expect(BODY_READ_FAILED_MESSAGE).toBe(
      "The connection to the Opami Protect API failed while the response was being read. The call may have run on the API; to retry it, use a new Idempotency-Key.",
    );
    expect(TIMEOUT_MESSAGE).toBe(
      "The request to the Opami Protect API timed out. The call may have run on the API; to retry it, use a new Idempotency-Key.",
    );
  });

  it.each([CONNECTION_NOT_OPENED_MESSAGE, CONNECTION_FAILED_MESSAGE, BODY_READ_FAILED_MESSAGE, TIMEOUT_MESSAGE])(
    "%s contains neither undefined nor HTTP",
    (message) => {
      expect(message.includes("undefined")).toBe(false);
      expect(message.includes("HTTP")).toBe(false);
    },
  );
});

// TS-24 Point 2 (T-30): R-24's timeout clause through detect(). Real timers, timeouts of 50 ms or less
// (except the caller-abort row). The network is never reached.
describe("timeout", () => {
  /** Settles only by rejecting with `init.signal.reason` when the signal aborts. */
  const rejectOnAbort = (_: unknown, init?: RequestInit): Promise<Response> =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal as AbortSignal;
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });

  function stubClient(fetchImpl: typeof fetch, options: { timeout?: number; maxRetries?: number } = {}) {
    const fetchSpy = vi.fn(fetchImpl);
    const client = new OpamiProtect({ apiKey: TEST_KEY, fetch: fetchSpy as typeof fetch, ...options });
    return { client, fetchSpy };
  }

  function checkTimeout(err: APITimeoutError): void {
    expect(err.constructor).toBe(APITimeoutError);
    expect(err).toBeInstanceOf(APIConnectionError);
    expect(err.mayHaveRun).toBe(true);
    expect(err.message).toBe(TIMEOUT_MESSAGE);
    for (const { where, text } of collectErrorText(err)) {
      expect(text.includes("HTTP undefined"), where).toBe(false);
    }
  }

  // Every timer set during a row is recorded; none may be left pending (fired or cleared => destroyed).
  let timers: unknown[];
  let setSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    timers = [];
    const real = globalThis.setTimeout;
    setSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((...args: Parameters<typeof setTimeout>) => {
      const handle = real(...args);
      timers.push(handle);
      return handle;
    }) as typeof setTimeout);
  });
  afterEach(() => {
    setSpy.mockRestore();
  });

  /** No SDK timer is left pending: every timer set by the attempt fired or was cleared. */
  function expectTimerCleared(): void {
    expect(timers.length).toBeGreaterThan(0);
    for (const t of timers) expect((t as { _destroyed: boolean })._destroyed).toBe(true);
  }

  it("client timeout: 50 with a fetch that settles only on abort → APITimeoutError, one request", async () => {
    const { client, fetchSpy } = stubClient(rejectOnAbort as typeof fetch, { timeout: 50 }); // default maxRetries
    const err = await expectSdkError(client.detect(params), APITimeoutError, secrets);
    checkTimeout(err);
    expect((err.cause as DOMException).name).toBe("TimeoutError");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expectTimerCleared();
  });

  it("per-call timeout: 50 on a client with the default timeout → APITimeoutError, one request", async () => {
    const { client, fetchSpy } = stubClient(rejectOnAbort as typeof fetch);
    const err = await expectSdkError(client.detect({ ...params, timeout: 50 }), APITimeoutError, secrets);
    checkTimeout(err);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expectTimerCleared();
  });

  it("timeout during the body read → APITimeoutError", async () => {
    const { client, fetchSpy } = stubClient(
      (async (_: unknown, init?: RequestInit) => {
        const signal = init?.signal as AbortSignal;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
          },
        });
        return new Response(body, { status: 200 });
      }) as typeof fetch,
      { timeout: 50 },
    );
    const err = await expectSdkError(client.detect(params), APITimeoutError, secrets);
    checkTimeout(err);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expectTimerCleared();
  });

  it("caller abort first (timeout 1000, abort at 10 ms) → the caller's reason, not APITimeoutError", async () => {
    const controller = new AbortController();
    const { client, fetchSpy } = stubClient(rejectOnAbort as typeof fetch, { timeout: 1000 });
    setTimeout(() => controller.abort(new CallerAbort("stop")), 10);
    const err = await expectSdkError(client.detect({ ...params, signal: controller.signal }), CallerAbort, secrets);
    expect(err).toBe(controller.signal.reason);
    expect(err).not.toBeInstanceOf(APITimeoutError);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expectTimerCleared();
  });

  it("a fetch that ignores init.signal and never settles → APITimeoutError within about the timeout", async () => {
    const { client, fetchSpy } = stubClient((() => new Promise<Response>(() => {})) as typeof fetch, { timeout: 50 });
    const started = Date.now();
    const err = await expectSdkError(client.detect(params), APITimeoutError, secrets);
    checkTimeout(err);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expectTimerCleared();
  });
});
