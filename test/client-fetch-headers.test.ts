// TS-8 Point 1 (T-37): the `fetch` option, `defaultHeaders` and `X-Opami-Client`.
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { FETCH_OPTION_MESSAGE } from "../src/client.js";
import { TIMEOUT_OPTION_MESSAGE } from "../src/timeout.js";
import { DEFAULT_BASE_URL } from "../src/base-url.js";
import { DETECT_PATH } from "../src/detect-request.js";
import * as publicApi from "../src/index.js";
import { OpamiProtect, OpamiProtectError } from "../src/index.js";
import type { ClientOptions, FetchLike } from "../src/index.js";
import {
  buildRequestHeaders,
  CLIENT_HEADER_VALUE,
  DEFAULT_HEADERS_NAME_MESSAGE,
  DEFAULT_HEADERS_TYPE_MESSAGE,
  DEFAULT_HEADERS_VALUE_MESSAGE,
  HEADER_NAME_RE,
  HEADER_VALUE_RE,
  resolveDefaultHeaders,
} from "../src/request-headers.js";
import { VERSION } from "../src/version.js";
import { expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";
import { createMockApi } from "./helpers/mock-api.js";

const PKG_VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string })
  .version;
const URL_DETECT = `${DEFAULT_BASE_URL}${DETECT_PATH}`;
const params = { text: "Hi José" };

/** The `fetch` descriptor saved before a test replaces it with a counting getter; restored in afterEach. */
let savedFetch: { descriptor: PropertyDescriptor | undefined } | null = null;

afterEach(() => {
  if (savedFetch !== null) {
    if (savedFetch.descriptor === undefined) delete (globalThis as { fetch?: unknown }).fetch;
    else Object.defineProperty(globalThis, "fetch", savedFetch.descriptor);
    savedFetch = null;
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** A client with the test key, retries off, and `options`. */
function client(options: ClientOptions = {}): OpamiProtect {
  return new OpamiProtect({ apiKey: TEST_API_KEY, maxRetries: 0, ...options });
}

/** Expects a constructor validation error with exactly `message`, `mayHaveRun: false` and no `cause`. */
async function expectOptionError(build: () => unknown, message: string, secrets: string[] = [TEST_API_KEY]) {
  const err = await expectSdkError(build, OpamiProtectError, secrets);
  expect(err.constructor).toBe(OpamiProtectError);
  expect(err.message).toBe(message);
  expect(err.mayHaveRun).toBe(false);
  expect("cause" in err).toBe(false);
  return err;
}

describe("the fetch option", () => {
  it("every request goes through it; the global fetch is never called", async () => {
    const globalSpy = vi.fn();
    vi.stubGlobal("fetch", globalSpy);
    const api = createMockApi();
    const c = client({ fetch: api.fetch });
    await c.detect(params);
    await c.detect(params);
    await c.detect(params);
    expect(api.fetch).toHaveBeenCalledTimes(3);
    expect(globalSpy).not.toHaveBeenCalled();
  });

  it("the global fetch is not even read when the option is given", async () => {
    const globalSpy = vi.fn();
    let reads = 0;
    savedFetch = { descriptor: Object.getOwnPropertyDescriptor(globalThis, "fetch") };
    Object.defineProperty(globalThis, "fetch", {
      get: () => {
        reads++;
        return globalSpy;
      },
      configurable: true,
    });
    const api = createMockApi();
    const c = client({ fetch: api.fetch });
    await c.detect(params);
    await c.detect(params);
    await c.detect(params);
    expect(reads).toBe(0);
    expect(api.fetch).toHaveBeenCalledTimes(3);
    expect(globalSpy).not.toHaveBeenCalled();
  });

  it("is called as a plain function with the URL string and init { method, headers, body, signal }", async () => {
    const api = createMockApi();
    const thisSeen: unknown[] = [];
    const calls: Array<[unknown, RequestInit]> = [];
    const f = function (this: unknown, url: string, init: RequestInit): Promise<Response> {
      thisSeen.push(this);
      calls.push([url, init]);
      return api.fetch(url, init);
    };
    await client({ fetch: f }).detect(params);
    expect(thisSeen).toEqual([undefined]);
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0]!;
    expect(typeof url).toBe("string");
    expect(url).toBe(URL_DETECT);
    expect(Object.keys(init).sort()).toEqual(["body", "headers", "method", "redirect", "signal"]);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.method).toBe("POST");
    expect(init.headers).toBeInstanceOf(Headers);
    expect(typeof init.body).toBe("string");
    expect(api.requests[0]!.url).toBe(URL_DETECT);
  });

  it("a bound function keeps its own this", async () => {
    const api = createMockApi();
    const owner = {
      seen: [] as unknown[],
      send(this: { seen: unknown[] }, url: string, init: RequestInit) {
        this.seen.push(this);
        return api.fetch(url, init);
      },
    };
    await client({ fetch: owner.send.bind(owner) }).detect(params);
    expect(owner.seen).toEqual([owner]);
  });

  it("without the option, a global fetch stubbed after construction is the one called", async () => {
    const c = client();
    const api = createMockApi();
    vi.stubGlobal("fetch", api.fetch);
    await c.detect(params);
    expect(api.fetch).toHaveBeenCalledTimes(1);
    expect(api.requests[0]!.url).toBe(URL_DETECT);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
  ])("fetch: %s uses the global fetch, looked up at call time", async (_name, value) => {
    const c = client({ fetch: value as unknown as FetchLike });
    const first = createMockApi();
    vi.stubGlobal("fetch", first.fetch);
    await c.detect(params);
    const second = createMockApi();
    vi.stubGlobal("fetch", second.fetch);
    await c.detect(params);
    expect(first.fetch).toHaveBeenCalledTimes(1);
    expect(second.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a string", "fetch"],
    ["a number", 1],
    ["an object", {}],
    ["true", true],
  ])("fetch: %s → the constructor throws FETCH_OPTION_MESSAGE", async (_name, value) => {
    await expectOptionError(() => client({ fetch: value as unknown as FetchLike }), FETCH_OPTION_MESSAGE);
  });

  it("FETCH_OPTION_MESSAGE is the exact string", () => {
    expect(FETCH_OPTION_MESSAGE).toBe(
      "The fetch option must be a function. Pass a fetch-compatible function, or leave the option out to use the global fetch.",
    );
  });
});

describe("X-Opami-Client", () => {
  it("is opami-protect-js/<VERSION> on every request", async () => {
    const api = createMockApi();
    const c = client({ fetch: api.fetch });
    await c.detect(params);
    await c.detect(params);
    expect(api.requests).toHaveLength(2);
    for (const r of api.requests) {
      expect(r.headers.get("x-opami-client")).toBe(`opami-protect-js/${VERSION}`);
      expect(r.headers.get("x-opami-client")).toBe(`opami-protect-js/${PKG_VERSION}`);
    }
    expect(CLIENT_HEADER_VALUE).toBe(`opami-protect-js/${PKG_VERSION}`);
  });

  it("cannot be replaced through defaultHeaders", async () => {
    const api = createMockApi();
    await client({ fetch: api.fetch, defaultHeaders: { "X-Opami-Client": "evil/1" } }).detect(params);
    expect(api.requests[0]!.headers.get("x-opami-client")).toBe(CLIENT_HEADER_VALUE);
  });

  it("the SDK does not set user-agent", async () => {
    const inits: RequestInit[] = [];
    const api = createMockApi();
    const f: FetchLike = (url, init) => {
      inits.push(init);
      return api.fetch(url, init);
    };
    await client({ fetch: f }).detect(params);
    expect((inits[0]!.headers as Headers).has("user-agent")).toBe(false);
    expect(api.requests[0]!.headers.get("user-agent") ?? "").not.toContain("opami-protect-js");
  });
});

describe("defaultHeaders", () => {
  it("are sent on every request", async () => {
    const api = createMockApi();
    const c = client({ fetch: api.fetch, defaultHeaders: { "X-Trace": "abc" } });
    await c.detect(params);
    await c.detect(params);
    expect(api.requests.map((r) => r.headers.get("x-trace"))).toEqual(["abc", "abc"]);
  });

  it("an object with a null prototype is accepted", async () => {
    const api = createMockApi();
    const headers = Object.assign(Object.create(null) as Record<string, string>, { "X-Trace": "n" });
    await client({ fetch: api.fetch, defaultHeaders: headers }).detect(params);
    expect(api.requests[0]!.headers.get("x-trace")).toBe("n");
  });

  it("cannot replace Authorization, Content-Type or X-Opami-Client", async () => {
    const api = createMockApi();
    await client({
      fetch: api.fetch,
      defaultHeaders: { Authorization: "Bearer other", "Content-Type": "text/plain", "X-Opami-Client": "x" },
    }).detect(params);
    const h = api.requests[0]!.headers;
    expect(h.get("authorization")).toBe(`Bearer ${TEST_API_KEY}`);
    expect(h.get("content-type")).toBe("application/json");
    expect(h.get("x-opami-client")).toBe(CLIENT_HEADER_VALUE);
  });

  it("the same name in another case: the later entry wins", async () => {
    const api = createMockApi();
    await client({ fetch: api.fetch, defaultHeaders: { "X-A": "1", "x-a": "2" } }).detect(params);
    expect(api.requests[0]!.headers.get("x-a")).toBe("2");
  });

  it("are copied: changes after construction have no effect", async () => {
    const api = createMockApi();
    const headers: Record<string, string> = { "X-Trace": "abc" };
    const c = client({ fetch: api.fetch, defaultHeaders: headers });
    headers["X-Trace"] = "changed";
    headers["X-Added"] = "new";
    await c.detect(params);
    expect(api.requests[0]!.headers.get("x-trace")).toBe("abc");
    expect(api.requests[0]!.headers.has("x-added")).toBe(false);
  });

  it("a getter is read once", async () => {
    let reads = 0;
    const headers = {
      get "X-Trace"() {
        reads++;
        return "abc";
      },
    };
    const api = createMockApi();
    const c = client({ fetch: api.fetch, defaultHeaders: headers });
    await c.detect(params);
    await c.detect(params);
    expect(reads).toBe(1);
    expect(api.requests.map((r) => r.headers.get("x-trace"))).toEqual(["abc", "abc"]);
  });

  it("symbol and non-enumerable keys are ignored", async () => {
    const api = createMockApi();
    const headers: Record<string, string> = { "X-Trace": "abc" };
    Object.defineProperty(headers, "X-Hidden", { value: "h", enumerable: false });
    (headers as Record<symbol, string>)[Symbol("x")] = "s";
    await client({ fetch: api.fetch, defaultHeaders: headers }).detect(params);
    expect(api.requests[0]!.headers.has("x-hidden")).toBe(false);
    expect(api.requests[0]!.headers.get("x-trace")).toBe("abc");
  });

  class Box {
    "X-A" = "1";
  }
  it.each([
    ["a string", "X-A: 1"],
    ["a number", 1],
    ["true", true],
    ["an array", [["X-A", "1"]]],
    ["a Map", new Map([["X-A", "1"]])],
    ["a Headers", new Headers({ "X-A": "1" })],
    ["a class instance", new Box()],
    ["a function", () => ({ "X-A": "1" })],
  ])("%s → DEFAULT_HEADERS_TYPE_MESSAGE", async (_name, value) => {
    await expectOptionError(
      () => client({ defaultHeaders: value as unknown as Record<string, string> }),
      DEFAULT_HEADERS_TYPE_MESSAGE,
    );
  });

  it.each(["", "bad name", "x:y", "é"])("name %j → DEFAULT_HEADERS_NAME_MESSAGE", async (name) => {
    const secrets = name.trim() === "" ? [TEST_API_KEY] : [TEST_API_KEY, name];
    await expectOptionError(() => client({ defaultHeaders: { [name]: "v" } }), DEFAULT_HEADERS_NAME_MESSAGE, secrets);
  });

  it.each([
    ["the number 1", 1],
    ["undefined", undefined],
    ["a value with \\r", "va\rlue"],
    ["a value with \\n", "va\nlue"],
    ["a value with \\0", "va\0lue"],
    ["a non-ASCII value", "valué"],
  ])("%s → DEFAULT_HEADERS_VALUE_MESSAGE", async (_name, value) => {
    const secrets = typeof value === "string" ? [TEST_API_KEY, value] : [TEST_API_KEY];
    await expectOptionError(
      () => client({ defaultHeaders: { "X-Extra": value as unknown as string } }),
      DEFAULT_HEADERS_VALUE_MESSAGE,
      secrets,
    );
  });

  it('a value "opk_secret\\n" is refused without appearing anywhere in the error', async () => {
    vi.stubEnv("OPAMI_API_KEY", TEST_API_KEY);
    const err = await expectOptionError(
      () => new OpamiProtect({ defaultHeaders: { "X-Extra": "opk_secret\n" } }),
      DEFAULT_HEADERS_VALUE_MESSAGE,
      [TEST_API_KEY, "opk_secret"],
    );
    expect(err.message).not.toContain("X-Extra");
  });

  it("the three messages are the exact strings", () => {
    expect(DEFAULT_HEADERS_TYPE_MESSAGE).toBe(
      "The defaultHeaders option must be a plain object that maps header names to string values.",
    );
    expect(DEFAULT_HEADERS_NAME_MESSAGE).toBe(
      "The defaultHeaders option has an invalid header name. Names may contain only letters, digits and the characters !#$%&'*+-.^_`|~.",
    );
    expect(DEFAULT_HEADERS_VALUE_MESSAGE).toBe(
      "The defaultHeaders option has an invalid header value. Values must be strings of visible ASCII characters, spaces or tabs.",
    );
  });
});

describe("request-headers helpers", () => {
  it("resolveDefaultHeaders: undefined and null give no headers", () => {
    expect(resolveDefaultHeaders(undefined)).toEqual([]);
    expect(resolveDefaultHeaders(null)).toEqual([]);
  });

  it("resolveDefaultHeaders returns frozen lower-cased pairs in Object.keys order", () => {
    const out = resolveDefaultHeaders({ "X-B": "2", "X-A": "1", "x-tab": "a\tb c" });
    expect(out).toEqual([
      ["x-b", "2"],
      ["x-a", "1"],
      ["x-tab", "a\tb c"],
    ]);
    expect(Object.isFrozen(out)).toBe(true);
    expect(out.every((pair) => Object.isFrozen(pair))).toBe(true);
  });

  it("buildRequestHeaders: defaults first, then the SDK headers win", () => {
    const h = buildRequestHeaders(
      resolveDefaultHeaders({ "X-Trace": "t", "Idempotency-Key": "fixed", "Content-Type": "text/plain" }),
      "key-1",
    );
    expect(h).toBeInstanceOf(Headers);
    const entries: Array<[string, string]> = [];
    h.forEach((value, name) => entries.push([name, value]));
    expect(entries).toEqual([
      ["content-type", "application/json"],
      ["idempotency-key", "key-1"],
      ["x-opami-client", CLIENT_HEADER_VALUE],
      ["x-trace", "t"],
    ]);
    expect(h.has("authorization")).toBe(false);
  });

  it("buildRequestHeaders returns a new Headers each time", () => {
    const d = resolveDefaultHeaders({});
    expect(buildRequestHeaders(d, "a")).not.toBe(buildRequestHeaders(d, "a"));
  });

  it("the regexes", () => {
    expect(HEADER_NAME_RE.test("X-Trace_1.~!#$%&'*+^`|")).toBe(true);
    for (const bad of ["", "a b", "a:b", "é", "a\n"]) expect(HEADER_NAME_RE.test(bad)).toBe(false);
    expect(HEADER_VALUE_RE.test("")).toBe(true);
    expect(HEADER_VALUE_RE.test("a\tb ~")).toBe(true);
    for (const bad of ["\r", "\n", "\0", "é", "\x7F"]) expect(HEADER_VALUE_RE.test(bad)).toBe(false);
  });

  it("are internal: not exported from src/index.ts", () => {
    for (const name of [
      "resolveDefaultHeaders",
      "buildRequestHeaders",
      "CLIENT_HEADER_VALUE",
      "HEADER_NAME_RE",
      "HEADER_VALUE_RE",
      "FETCH_OPTION_MESSAGE",
      "DEFAULT_HEADERS_TYPE_MESSAGE",
    ]) {
      expect(name in publicApi, name).toBe(false);
    }
  });
});

describe("the client stays private", () => {
  it("Reflect.ownKeys is [] and JSON.stringify unchanged with the options set", () => {
    const c = client({ fetch: createMockApi().fetch, timeout: 1234, defaultHeaders: { "X-Extra": "v" } });
    expect(Reflect.ownKeys(c)).toEqual([]);
    expect(JSON.stringify(c)).toBe(`{"client":"opami-protect-js","version":"${VERSION}"}`);
    expect(inspect(c, { showHidden: true, depth: Infinity, getters: true })).not.toContain("X-Extra");
  });

  it("two clients keep their own options", async () => {
    const a = createMockApi();
    const b = createMockApi();
    const ca = client({ fetch: a.fetch, defaultHeaders: { "X-Who": "a" } });
    const cb = client({ fetch: b.fetch, defaultHeaders: { "X-Who": "b" } });
    await ca.detect(params);
    await cb.detect(params);
    expect(a.requests.map((r) => r.headers.get("x-who"))).toEqual(["a"]);
    expect(b.requests.map((r) => r.headers.get("x-who"))).toEqual(["b"]);
  });

  it("each option is read once", () => {
    const reads = { fetch: 0, timeout: 0, defaultHeaders: 0 };
    const api = createMockApi();
    const options = {
      apiKey: TEST_API_KEY,
      get fetch() {
        reads.fetch++;
        return api.fetch;
      },
      get timeout() {
        reads.timeout++;
        return 1000;
      },
      get defaultHeaders() {
        reads.defaultHeaders++;
        return { "X-A": "1" };
      },
    };
    new OpamiProtect(options);
    expect(reads).toEqual({ fetch: 1, timeout: 1, defaultHeaders: 1 });
  });
});

describe("constructor order", () => {
  it("missing key + fetch: 1 → the key error", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    const err = await expectSdkError(
      () => new OpamiProtect({ fetch: 1 as unknown as FetchLike }),
      OpamiProtectError,
      [TEST_API_KEY],
    );
    expect(err.message).toContain("Missing API key");
  });

  it("fetch: 1 + an invalid defaultHeaders → the fetch error", async () => {
    await expectOptionError(
      () => client({ fetch: 1 as unknown as FetchLike, defaultHeaders: "x" as unknown as Record<string, string> }),
      FETCH_OPTION_MESSAGE,
    );
  });

  it("fetch: 1 + timeout: 0 → the fetch error", async () => {
    await expectOptionError(() => client({ fetch: 1 as unknown as FetchLike, timeout: 0 }), FETCH_OPTION_MESSAGE);
  });

  it("timeout: 0 + defaultHeaders: 1 → the timeout error", async () => {
    await expectOptionError(
      () => client({ timeout: 0, defaultHeaders: 1 as unknown as Record<string, string> }),
      TIMEOUT_OPTION_MESSAGE,
    );
  });

  // TS-9 (T-13): browser + fetch: 1 → the browser error.
});

describe("types", () => {
  it("FetchLike accepts the global fetch and a fetch with an optional init", () => {
    expectTypeOf<typeof globalThis.fetch>().toExtend<FetchLike>();
    expectTypeOf<(url: string, init?: RequestInit) => Promise<Response>>().toExtend<FetchLike>();
    expectTypeOf<ClientOptions["fetch"]>().toEqualTypeOf<FetchLike | undefined>();
    expectTypeOf<ClientOptions["defaultHeaders"]>().toEqualTypeOf<Readonly<Record<string, string>> | undefined>();
  });

  it("option rows compile (or not)", () => {
    // Never called: only the types are checked here.
    const rows = () => {
      new OpamiProtect({ fetch: globalThis.fetch });
      new OpamiProtect({ fetch: async () => new Response("{}") });
      new OpamiProtect({ defaultHeaders: { "X-A": "1" } });
      // @ts-expect-error header values must be strings
      new OpamiProtect({ defaultHeaders: { a: 1 } });
      new OpamiProtect({ timeout: 1000 });
      // @ts-expect-error the timeout is a number of milliseconds
      new OpamiProtect({ timeout: "1" });
    };
    expect(typeof rows).toBe("function");
  });
});
