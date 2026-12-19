// R-7 / TS-7: the API key never leaks. Point 1 (T-11): the client surface,
// the constructor errors, no logging, and VERSION. Point 2 (T-12): the
// error-path table, and the class and method coverage.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as sdk from "../src/index.js";
import { OpamiProtect, OpamiProtectError } from "../src/index.js";
import type { FetchLike } from "../src/index.js";
import { BROWSER_ERROR_MESSAGE } from "../src/client.js";
import { API_ERROR_CLASSES, MAY_HAVE_RUN_NOTE, UNEXPECTED_ERROR_MESSAGE, type APIErrorCode } from "../src/errors.js";
import { VERSION } from "../src/version.js";
import { apiError, sequence, type Responder } from "./helpers/mock-api.js";
import { assertNoSecrets, expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("client surface", () => {
  const builds: Array<[string, () => OpamiProtect]> = [
    [
      "apiKey option",
      () => {
        vi.stubEnv("OPAMI_API_KEY", undefined);
        return new OpamiProtect({ apiKey: TEST_API_KEY });
      },
    ],
    [
      "OPAMI_API_KEY",
      () => {
        vi.stubEnv("OPAMI_API_KEY", TEST_API_KEY);
        return new OpamiProtect();
      },
    ],
    [
      "defaultHeaders option holding the key",
      () => {
        vi.stubEnv("OPAMI_API_KEY", undefined);
        return new OpamiProtect({ apiKey: TEST_API_KEY, defaultHeaders: { "X-Extra": TEST_API_KEY } });
      },
    ],
  ];

  it.each(builds)("built from the %s shows no key", (_name, build) => {
    const client = build();
    const views: Array<[string, string]> = [
      ["String(client)", String(client)],
      ["template literal", `${client}`],
      ["JSON.stringify(client)", JSON.stringify(client)],
      ["util.inspect(client)", inspect(client)],
      [
        "util.inspect(client, { showHidden, depth: Infinity, getters })",
        inspect(client, { showHidden: true, depth: Infinity, getters: true }),
      ],
      ["{ ...client }", inspect({ ...client }, { showHidden: true, depth: Infinity, getters: true })],
      ["JSON.stringify({ ...client })", JSON.stringify({ ...client })],
      ["structuredClone(client)", inspect(structuredClone(client), { showHidden: true, depth: Infinity, getters: true })],
    ];
    for (const [where, text] of views) {
      expect(text, where).not.toContain(TEST_API_KEY);
      expect(text, where).not.toContain("secret");
    }
    assertNoSecrets(client, [TEST_API_KEY, "secret"]);

    expect(Reflect.ownKeys(client)).toEqual([]);
    expect(JSON.stringify(client)).toBe(`{"client":"opami-protect-js","version":"${VERSION}"}`);
    expect(String(client)).toBe("[object OpamiProtect]");
    expect(inspect(client)).toBe("OpamiProtect { apiKey: [redacted] }");
  });

  it("does not override toString, and the inspect method takes no parameters", () => {
    expect(Object.prototype.hasOwnProperty.call(OpamiProtect.prototype, "toString")).toBe(false);
    const custom = Object.getOwnPropertyDescriptor(OpamiProtect.prototype, Symbol.for("nodejs.util.inspect.custom"));
    expect(typeof custom?.value).toBe("function");
    expect((custom?.value as () => string).length).toBe(0);
  });
});

describe("constructor errors leak nothing", () => {
  // TS-6 rule 4 (T-7) rejects these; T-7 tests the exact message. These rows only scan.
  const badKeys = ["opk_secret\n", "opk secret", "opk_sécret"];
  const secretsFor = (key: string) => [key, TEST_API_KEY, "secret", "sécret"];

  it.each(badKeys)("apiKey option %j", async (key) => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    await expectSdkError(() => new OpamiProtect({ apiKey: key }), OpamiProtectError, secretsFor(key));
  });

  it.each(badKeys)("OPAMI_API_KEY %j", async (key) => {
    vi.stubEnv("OPAMI_API_KEY", key);
    await expectSdkError(() => new OpamiProtect(), OpamiProtectError, secretsFor(key));
  });

  // Only as the option: process.env cuts a value at the NUL, so through the
  // env var the key would be the valid "opk_secret" and nothing would throw.
  it('apiKey option "opk_secret\\u0000"', async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    const key = "opk_secret\u0000";
    await expectSdkError(() => new OpamiProtect({ apiKey: key }), OpamiProtectError, secretsFor(key));
  });

  it("the key passed as the options argument", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    await expectSdkError(() => new OpamiProtect(TEST_API_KEY as any), OpamiProtectError, [TEST_API_KEY, "secret"]);
  });
});

/** Removes comments from TypeScript source, keeping string and template literal contents. */
function stripComments(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 2;
      out += " ";
    } else if (c === '"' || c === "'" || c === "`") {
      const start = i++;
      while (i < src.length && src[i] !== c) i += src[i] === "\\" ? 2 : 1;
      i++;
      out += src.slice(start, i);
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const CONSOLE = /\bconsole\s*\./;

describe("no logging", () => {
  it("comment stripping keeps code and strings", () => {
    expect(CONSOLE.test(stripComments('const u = "https://x"; console.log(u);'))).toBe(true);
    expect(CONSOLE.test(stripComments("const a = 1; // console.log(a)"))).toBe(false);
    expect(CONSOLE.test(stripComments("/* console.log(a) */ const a = 1;"))).toBe(false);
    expect(CONSOLE.test(stripComments("/**\n * console.warn(x)\n */\nconsole . error(1)"))).toBe(true);
  });

  it("no file in src/ calls console", () => {
    const files = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" })
      .map((p) => `src/${p.split(sep).join("/")}`)
      .filter((p) => p.endsWith(".ts"));
    expect(files).toContain("src/client.ts");
    const offenders = files.filter((f) => CONSOLE.test(stripComments(readFileSync(join(ROOT, f), "utf8"))));
    expect(offenders, "The SDK writes no log lines (SB-3, TS-7)").toEqual([]);
  });
});

describe("VERSION", () => {
  it("equals version in package.json", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});

// ---------------------------------------------------------------------------
// The error-path table (TS-7, T-12). Every row goes through `expectSdkError`,
// with `fetch` mocked through the `fetch` option and `maxRetries: 0` unless the
// row tests retries. `exact` is the error's exact `constructor`; the class
// coverage check below reads it.
// ---------------------------------------------------------------------------

type AnyClass = new (...a: any[]) => unknown;

interface Row {
  name: string;
  /** The exact class of the error the row produces (checked with `err.constructor`). */
  exact: AnyClass;
  run: () => Promise<unknown> | unknown;
  /** Defaults to `[TEST_API_KEY]`. */
  secrets?: string[];
  check?: (err: any) => void;
}

/** A test-local abort reason, so the abort rows can prove the caller's own class comes out. */
class CallerAbort extends Error {
  override name = "CallerAbort";
}

const LONG_TIMEOUT = 600_000; // far longer than any test: an abort reported as APITimeoutError fails the row
const BEARER = `Bearer ${TEST_API_KEY}`;

function client(fetch: unknown, options: Partial<sdk.ClientOptions> = {}): OpamiProtect {
  return new OpamiProtect({ apiKey: TEST_API_KEY, fetch: fetch as FetchLike, maxRetries: 0, ...options });
}

/** A `fetch` that answers every request with `responder` and counts the requests. */
function responding(responder: Responder) {
  const counter = { requests: 0 };
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    counter.requests++;
    return responder({
      url,
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      bodyText: typeof init.body === "string" ? init.body : "",
      at: Date.now(),
    });
  };
  return { fetch, counter };
}

function detectWith(responder: Responder, options: Partial<sdk.ClientOptions> = {}) {
  return () => client(responding(responder).fetch, options).detect({ text: "hi" });
}

function rejecting(value: unknown): FetchLike {
  return () => Promise.reject(value);
}

/** The SB-13 status of each API error code. */
const API_CODE_STATUS: Record<APIErrorCode, number> = {
  unauthorized: 401,
  key_expired: 401,
  not_admitted: 403,
  account_blocked: 403,
  account_not_active: 403,
  forbidden: 403,
  evaluation_cap_reached: 403,
  invalid_request: 400,
  unknown_model: 400,
  unknown_category: 400,
  invalid_text: 400,
  text_too_long: 413,
  request_too_large: 413,
  request_timeout: 408,
  insufficient_credit: 402,
  idempotency_key_reused: 409,
  rate_limited: 429,
  model_busy: 429,
  model_unavailable: 503,
  service_unavailable: 503,
  access_check_unavailable: 503,
};

const API_CODE_ROWS: Row[] = (Object.keys(API_CODE_STATUS) as APIErrorCode[]).map((code) => ({
  name: `API error ${API_CODE_STATUS[code]} ${code}, the key in the message`,
  exact: API_ERROR_CLASSES[code],
  run: detectWith(apiError(API_CODE_STATUS[code], code, { message: `Echoed by a proxy: ${BEARER}`, requestId: "req_1" })),
  check: (err) => {
    expect(err.message).toBe(
      code === "model_unavailable" ? `Echoed by a proxy: Bearer [redacted]. ${MAY_HAVE_RUN_NOTE}` : "Echoed by a proxy: Bearer [redacted]",
    );
    expect(err.code).toBe(code);
    expect(err.status).toBe(API_CODE_STATUS[code]);
    expect(err.requestId).toBe("req_1");
  },
}));

/** A `fetch` whose response is a plain object: reading `status`, `ok` or `headers` throws `thrown`. */
function brokenResponse(thrown: unknown): FetchLike {
  const throwing = () => {
    throw thrown;
  };
  const response = Object.defineProperties({}, { status: { get: throwing }, ok: { get: throwing }, headers: { get: throwing } });
  return () => Promise.resolve(response as unknown as Response);
}

const CLEAN_RANGE_ERROR = new RangeError("bad response");

/** detect() with a signal; `onCall` sees the controller once the fetch call has started. */
async function abortedCall(
  fetchImpl: (init: RequestInit, started: () => void) => Promise<Response>,
  reason: unknown,
  options: { waitMs?: number; maxRetries?: number; expect?: number } = {},
) {
  const controller = new AbortController();
  let started!: () => void;
  const startedP = new Promise<void>((r) => (started = r));
  let requests = 0;
  const fetch: FetchLike = (_url, init) => {
    requests++;
    return fetchImpl(init, started);
  };
  const c = client(fetch, { timeout: LONG_TIMEOUT, maxRetries: options.maxRetries ?? 0 });
  const p = c.detect({ text: "hi", signal: controller.signal });
  await startedP;
  if (options.waitMs !== undefined) await new Promise((r) => setTimeout(r, options.waitMs));
  if (reason === undefined) controller.abort();
  else controller.abort(reason);
  return { p, controller, requests: () => requests };
}

const inFlight = (init: RequestInit, started: () => void) => {
  started();
  void init;
  return new Promise<Response>(() => {});
};

const duringBodyRead = (init: RequestInit, started: () => void) => {
  const response = new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  Object.defineProperty(response, "text", {
    value: () => {
      started();
      return new Promise<string>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
      });
    },
  });
  return Promise.resolve(response);
};

const duringBackoff = (init: RequestInit, started: () => void) => {
  void init;
  started();
  return Promise.resolve(apiError(503, "service_unavailable", { retryAfter: 30 })({} as never) as Response);
};

/** An abort row: `err === controller.signal.reason`, and the request count is as expected. */
function abortRow(name: string, exact: AnyClass, fetchImpl: typeof inFlight, makeReason: () => unknown, extra: Partial<Row> = {}, opts: { waitMs?: number; maxRetries?: number } = {}): Row {
  let call: Awaited<ReturnType<typeof abortedCall>> | undefined;
  return {
    name,
    exact,
    run: async () => {
      call = await abortedCall(fetchImpl, makeReason(), opts);
      return call.p;
    },
    ...extra,
    check: (err) => {
      expect(err).toBe(call!.controller.signal.reason);
      expect(call!.requests()).toBe(1);
      extra.check?.(err);
    },
  };
}

const ROWS: Row[] = [
  // API errors (TS-23, TS-24)
  ...API_CODE_ROWS,
  {
    name: "API error with the key in request_id",
    exact: sdk.InvalidRequestError,
    run: detectWith(apiError(400, "invalid_request", { message: "Bad request.", requestId: `req_${TEST_API_KEY}` })),
    check: (err) => expect(err.requestId).toBe("req_[redacted]"),
  },
  {
    name: "unknown code 418, the key in the message",
    exact: sdk.APIError,
    run: detectWith(apiError(418, "teapot", { message: BEARER })),
    check: (err) => {
      expect(err.code).toBe("teapot");
      expect(err.status).toBe(418);
    },
  },
  {
    name: "502 HTML body holding the key: the body is never copied",
    exact: sdk.APIError,
    run: detectWith(
      () => new Response(`<html><body>PROXY-PAGE ${BEARER}</body></html>`, { status: 502, headers: { "content-type": "text/html" } }),
    ),
    secrets: [TEST_API_KEY, "PROXY-PAGE", "<html"],
    check: (err) => {
      expect(err.code).toBe(null);
      expect(err.status).toBe(502);
    },
  },
  {
    name: "JSON error body without request_id",
    exact: sdk.InvalidTextError,
    run: detectWith(apiError(400, "invalid_text", { message: `no id ${BEARER}` })),
    check: (err) => expect(err.requestId).toBe(null),
  },

  // Network: TS-24 wraps the fetch() call
  {
    name: "fetch rejects with TypeError holding the key",
    exact: sdk.APIConnectionError,
    run: () => client(rejecting(new TypeError(`fetch failed: ${BEARER}`))).detect({ text: "hi" }),
    check: (err) => expect(err.cause.message).toBe("fetch failed: Bearer [redacted]"),
  },
  {
    name: 'fetch rejects with the string "Bearer opk_secret"',
    exact: sdk.APIConnectionError,
    run: () => client(rejecting(BEARER)).detect({ text: "hi" }),
    check: (err) => expect(err.cause).toBe("Bearer [redacted]"),
  },
  {
    name: "fetch rejects with an Error whose cause holds { headers: { authorization } }",
    exact: sdk.APIConnectionError,
    run: () =>
      client(rejecting(new Error("fetch failed", { cause: { headers: { authorization: BEARER } } }))).detect({ text: "hi" }),
  },
  {
    name: "fetch rejects with an Error whose cause.cause holds { headers: { authorization } }",
    exact: sdk.APIConnectionError,
    run: () =>
      client(
        rejecting(new Error("fetch failed", { cause: new Error("inner", { cause: { headers: { authorization: BEARER } } }) })),
      ).detect({ text: "hi" }),
  },
  {
    name: "fetch rejects with an Error whose cause is a Headers holding the key",
    exact: sdk.APIConnectionError,
    run: () =>
      client(rejecting(new Error("fetch failed", { cause: new Headers({ authorization: BEARER }) }))).detect({ text: "hi" }),
  },
  {
    name: "fetch throws a TypeError holding the key synchronously",
    exact: sdk.APIConnectionError,
    run: () =>
      client(() => {
        throw new TypeError(`sync: ${BEARER}`);
      }).detect({ text: "hi" }),
  },
  {
    name: "a clean fetch failure keeps its cause",
    exact: sdk.APIConnectionError,
    run: () => client(rejecting(CLEAN_RANGE_ERROR)).detect({ text: "hi" }),
    check: (err) => expect(err.cause).toBe(CLEAN_RANGE_ERROR),
  },

  // Body read: TS-24 wraps it
  {
    name: "the body read rejects with an Error holding the key",
    exact: sdk.APIConnectionError,
    run: () => {
      const response = new Response("{}", { status: 200 });
      Object.defineProperty(response, "text", { value: () => Promise.reject(new Error(`read failed: ${BEARER}`)) });
      return client(() => Promise.resolve(response)).detect({ text: "hi" });
    },
    check: (err) => expect(err.mayHaveRun).toBe(true),
  },

  // Unexpected errors, outside TS-24's wrapping
  {
    name: "a non-Response whose status/ok/headers getters throw a RangeError holding the key",
    exact: OpamiProtectError,
    run: () => client(brokenResponse(new RangeError(`bad response: ${BEARER}`))).detect({ text: "hi" }),
    check: (err) => {
      expect(err.message).toBe(UNEXPECTED_ERROR_MESSAGE);
      expect(err.mayHaveRun).toBe(true);
      expect(err.cause).toBeInstanceOf(Error);
      expect(err.cause.message).toBe("bad response: Bearer [redacted]");
    },
  },
  {
    name: "the same with a clean RangeError: that very object comes out",
    exact: RangeError,
    run: () => client(brokenResponse(CLEAN_RANGE_ERROR)).detect({ text: "hi" }),
    check: (err) => expect(err).toBe(CLEAN_RANGE_ERROR),
  },

  // Timeout (TS-8)
  {
    name: "the per-attempt timeout runs out",
    exact: sdk.APITimeoutError,
    run: () => client(() => new Promise<Response>(() => {}), { timeout: 50 }).detect({ text: "hi" }),
  },

  // Abort (TS-13): the caller's reason itself, never wrapped or sanitised
  abortRow("abort() in flight → DOMException", DOMException, inFlight, () => undefined),
  abortRow("abort(new CallerAbort) in flight → CallerAbort", CallerAbort, inFlight, () => new CallerAbort("stop")),
  abortRow(
    "abort(new CallerAbort) during the body read → CallerAbort",
    CallerAbort,
    duringBodyRead,
    () => new CallerAbort("stop"),
  ),
  abortRow("abort() during the backoff wait → DOMException", DOMException, duringBackoff, () => undefined, {}, { waitMs: 20, maxRetries: 1 }),
  abortRow(
    "abort(new CallerAbort) during the backoff wait → CallerAbort",
    CallerAbort,
    duringBackoff,
    () => new CallerAbort("stop"),
    {},
    { waitMs: 20, maxRetries: 1 },
  ),
  abortRow(
    "abort with a CallerAbort holding the key → the same object, message unchanged",
    CallerAbort,
    inFlight,
    () => new CallerAbort(`stop ${TEST_API_KEY}`),
    { secrets: [], check: (err) => expect(err.message).toBe(`stop ${TEST_API_KEY}`) },
  ),

  // Retries used up (TS-26)
  {
    name: "retries used up on 429 rate_limited",
    exact: sdk.RateLimitedError,
    run: async () => {
      const api = responding(
        sequence(
          apiError(429, "rate_limited", { message: BEARER, retryAfter: 0 }),
          apiError(429, "rate_limited", { message: BEARER, retryAfter: 0 }),
        ),
      );
      return client(api.fetch, { maxRetries: 1 })
        .detect({ text: "hi" })
        .finally(() => expect(api.counter.requests).toBe(2));
    },
  },
  {
    name: "retries used up on 503 service_unavailable",
    exact: sdk.ServiceUnavailableError,
    run: async () => {
      const api = responding(
        sequence(
          apiError(503, "service_unavailable", { message: BEARER, retryAfter: 0 }),
          apiError(503, "service_unavailable", { message: BEARER, retryAfter: 0 }),
        ),
      );
      return client(api.fetch, { maxRetries: 1 })
        .detect({ text: "hi" })
        .finally(() => expect(api.counter.requests).toBe(2));
    },
  },
  {
    name: "a 409 on a retry that rethrows the previous error",
    exact: sdk.RateLimitedError,
    run: async () => {
      const api = responding(
        sequence(
          apiError(429, "rate_limited", { message: BEARER, retryAfter: 0 }),
          apiError(409, "idempotency_key_reused"),
        ),
      );
      // retries on: no maxRetries: 0 here
      const c = new OpamiProtect({ apiKey: TEST_API_KEY, fetch: api.fetch as FetchLike });
      return c.detect({ text: "hi" }).finally(() => expect(api.counter.requests).toBe(2));
    },
  },

  // Browser guard (TS-9)
  {
    name: "the browser guard, window and document stubbed",
    exact: OpamiProtectError,
    run: () => {
      vi.stubGlobal("window", {});
      vi.stubGlobal("document", {});
      return new OpamiProtect({ apiKey: TEST_API_KEY });
    },
    check: (err) => expect(err.message).toBe(BROWSER_ERROR_MESSAGE),
  },
];

/** No SDK error carries the request, its headers, init, options or the response (TS-7). */
const FORBIDDEN_PROPS = ["request", "headers", "init", "options", "response"];

describe("error-path table", () => {
  it.each(ROWS.map((r) => [r.name, r] as const))("%s", async (_name, row) => {
    const err = await expectSdkError(row.run, row.exact, row.secrets);
    expect((err as object).constructor).toBe(row.exact);
    if (err instanceof OpamiProtectError) {
      for (const p of FORBIDDEN_PROPS) expect(Object.hasOwn(err, p), p).toBe(false);
    }
    row.check?.(err);
  });

  it("has one row per API error code", () => {
    expect(Object.keys(API_CODE_STATUS).sort()).toEqual(Object.keys(API_ERROR_CLASSES).sort());
  });
});

describe("class coverage", () => {
  it("every exported OpamiProtectError class has a row that produces exactly it", () => {
    const errorClasses = Object.entries(sdk).filter(
      ([, v]) => typeof v === "function" && (v === OpamiProtectError || v.prototype instanceof OpamiProtectError),
    );
    expect(errorClasses.length).toBeGreaterThan(20);
    const produced = new Set<unknown>(ROWS.map((r) => r.exact));
    const missing = errorClasses.filter(([, v]) => !produced.has(v)).map(([name]) => name);
    expect(missing, `exported error classes with no row in the error-path table: ${missing.join(", ")}`).toEqual([]);
  });
});

/** Every public method that does I/O, called on a client whose fetch rejects with the key. */
const METHOD_ROWS: Record<string, (c: OpamiProtect) => Promise<unknown>> = {
  detect: (c) => c.detect({ text: "hi" }),
  protect: (c) => c.protect("hi"),
};

/** Synchronous methods that do no I/O, each with a one-line reason. */
const NON_IO_METHODS: Record<string, string> = {
  session: "builds a Session in memory; its requests go through protect() (see the Session.prototype block)",
  conversation: "builds a Conversation in memory; its requests go through protect() (see the Conversation.prototype block)",
};

describe("method coverage", () => {
  it.each(Object.entries(METHOD_ROWS))("%s: a fetch rejecting with the key → APIConnectionError, no leak", async (_name, call) => {
    const c = client(rejecting(new TypeError(`fetch failed: ${BEARER}`)));
    await expectSdkError(call(c), sdk.APIConnectionError);
  });

  it("every public method is in METHOD_ROWS or NON_IO_METHODS, and no entry is stale", () => {
    const proto = OpamiProtect.prototype;
    const methods = Object.getOwnPropertyNames(proto).filter((k) => {
      if (k === "constructor" || k === "toJSON") return false;
      const d = Object.getOwnPropertyDescriptor(proto, k); // never proto[k]: a getter would run on the prototype
      return d !== undefined && "value" in d && typeof d.value === "function";
    });
    const listed = new Set([...Object.keys(METHOD_ROWS), ...Object.keys(NON_IO_METHODS)]);
    const missing = methods.filter((m) => !listed.has(m));
    const stale = [...listed].filter((m) => !methods.includes(m));
    expect(missing, `public methods with no METHOD_ROWS or NON_IO_METHODS entry: ${missing.join(", ")}`).toEqual([]);
    expect(stale, `METHOD_ROWS/NON_IO_METHODS entries that are no longer methods: ${stale.join(", ")}`).toEqual([]);
    for (const [m, reason] of Object.entries(NON_IO_METHODS)) expect(reason.trim(), m).not.toBe("");
  });
});

/** Session.prototype (T-83): its one I/O method goes through client.protect(); the others do no I/O. */
const SESSION_IO_METHODS: Record<string, (s: sdk.Session) => Promise<unknown>> = {
  protect: (s) => s.protect("hi"),
};
const SESSION_NON_IO_METHODS: Record<string, string> = {
  restore: "pure string replace with the in-memory map",
  toJSON: "returns the in-memory map; holds no key",
};

describe("Session method coverage", () => {
  it.each(Object.entries(SESSION_IO_METHODS))("%s: a fetch rejecting with the key → APIConnectionError, no leak", async (_name, call) => {
    const s = client(rejecting(new TypeError(`fetch failed: ${BEARER}`))).session();
    await expectSdkError(call(s), sdk.APIConnectionError);
  });

  it("every public Session method is listed, and no entry is stale", () => {
    const proto = sdk.Session.prototype;
    const methods = Object.getOwnPropertyNames(proto).filter((k) => {
      if (k === "constructor") return false;
      const d = Object.getOwnPropertyDescriptor(proto, k);
      return d !== undefined && "value" in d && typeof d.value === "function";
    });
    const listed = new Set([...Object.keys(SESSION_IO_METHODS), ...Object.keys(SESSION_NON_IO_METHODS)]);
    expect(methods.filter((m) => !listed.has(m))).toEqual([]);
    expect([...listed].filter((m) => !methods.includes(m))).toEqual([]);
  });

  it("a Session never shows the key: inspect, String, JSON", () => {
    const s = client(rejecting(new Error("unused"))).session();
    assertNoSecrets(s);
    expect(inspect(s, { showHidden: true, depth: Infinity })).not.toContain(TEST_API_KEY);
    expect(JSON.stringify(s)).not.toContain(TEST_API_KEY);
  });
});

/** Conversation.prototype: its one I/O method goes through client.protect(); the others do no I/O. */
const CONVERSATION_IO_METHODS: Record<string, (c: sdk.Conversation) => Promise<unknown>> = {
  protect: (c) => c.protect("hi"),
};
const CONVERSATION_NON_IO_METHODS: Record<string, string> = {
  restore: "pure string replace with the in-memory table",
  toJSON: "returns a copy of the in-memory table; holds no key",
};

describe("Conversation method coverage", () => {
  it.each(Object.entries(CONVERSATION_IO_METHODS))("%s: a fetch rejecting with the key → APIConnectionError, no leak", async (_name, call) => {
    const c = client(rejecting(new TypeError(`fetch failed: ${BEARER}`))).conversation();
    await expectSdkError(call(c), sdk.APIConnectionError);
  });

  it("every public Conversation method is listed, and no entry is stale", () => {
    const proto = sdk.Conversation.prototype;
    const methods = Object.getOwnPropertyNames(proto).filter((k) => {
      if (k === "constructor") return false;
      const d = Object.getOwnPropertyDescriptor(proto, k);
      return d !== undefined && "value" in d && typeof d.value === "function";
    });
    const listed = new Set([...Object.keys(CONVERSATION_IO_METHODS), ...Object.keys(CONVERSATION_NON_IO_METHODS)]);
    expect(methods.filter((m) => !listed.has(m))).toEqual([]);
    expect([...listed].filter((m) => !methods.includes(m))).toEqual([]);
  });

  it("a Conversation never shows the key: inspect, String, JSON", () => {
    const c = client(rejecting(new Error("unused"))).conversation();
    assertNoSecrets(c);
    expect(inspect(c, { showHidden: true, depth: Infinity })).not.toContain(TEST_API_KEY);
    expect(JSON.stringify(c)).not.toContain(TEST_API_KEY);
  });
});
