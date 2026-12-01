import { afterEach, describe, expect, it, vi } from "vitest";
import { OpamiProtect, OpamiProtectError, type ClientOptions } from "../src/index.js";
import { BROWSER_ERROR_MESSAGE } from "../src/client.js";
import { DEFAULT_BASE_URL, LOOPBACK_HOSTS, resolveBaseUrl } from "../src/base-url.js";
import { clientWith, createMockApi } from "./helpers/mock-api.js";
import { expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";

// The shared mock answers with a detection at offsets 0–4 ("José"), so the input must contain it.
const SAMPLE_TEXT = "José Silva, Lisboa";

const SRC_OPT = "the baseUrl option";
const SRC_ENV = "the OPAMI_BASE_URL environment variable";
const NOT_STRING = 'The baseUrl option must be a string, such as "https://api-protect.opami.ai".';
const EMPTY = (src: string) => `The base URL is empty (from ${src}). Remove it to use the default API URL.`;
const NOT_URL = (src: string) =>
  `The base URL (from ${src}) is not a valid absolute URL. It must look like "https://api-protect.opami.ai".`;
const PROTOCOL = (src: string) =>
  `The base URL (from ${src}) must use https. Plain http is allowed only for localhost, 127.0.0.1 and [::1].`;
const PARTS = (src: string) =>
  `The base URL (from ${src}) must not contain a user name, password, query string or fragment.`;
const MISSING_KEY =
  "Missing API key. Pass it as the apiKey option (new OpamiProtect({ apiKey })) or set the OPAMI_API_KEY environment variable.";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Sends one detect() through a client built with the given options and returns what fetch got. */
async function detectUrl(options: ClientOptions) {
  const api = createMockApi();
  await clientWith(api, options).detect({ text: SAMPLE_TEXT });
  expect(api.fetch.mock.calls).toHaveLength(1);
  expect(typeof api.fetch.mock.calls[0]?.[0]).toBe("string");
  expect(api.requests[0]?.url).toBe(api.fetch.mock.calls[0]?.[0]);
  return { raw: api.fetch.mock.calls[0]?.[0] as string, requestUrl: api.requests[0]?.url };
}

/** Builds a client that must throw, checks the class, exact message, mayHaveRun, no cause and no secrets. */
async function expectBaseUrlError(run: () => unknown, message: string, secrets: string[] = [TEST_API_KEY]) {
  const err = await expectSdkError(run, OpamiProtectError, secrets);
  expect(err.message).toBe(message);
  expect(err.mayHaveRun).toBe(false);
  expect("cause" in err).toBe(false);
  expect(err.cause).toBeUndefined();
}

describe("R-10: default URL and the five cases", () => {
  it("case 1: no baseUrl and no OPAMI_BASE_URL → exactly the production /v1/detect over POST", async () => {
    vi.stubEnv("OPAMI_BASE_URL", undefined);
    const api = createMockApi();
    await clientWith(api).detect({ text: SAMPLE_TEXT });
    expect(api.fetch).toHaveBeenCalledTimes(1);
    expect(api.fetch.mock.calls[0]?.[0]).toBe("https://api-protect.opami.ai/v1/detect");
    expect(api.fetch.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(api.requests[0]?.url).toBe("https://api-protect.opami.ai/v1/detect");
    expect(api.requests[0]?.method).toBe("POST");
    expect(DEFAULT_BASE_URL).toBe("https://api-protect.opami.ai");
    expect(DEFAULT_BASE_URL.startsWith("https://")).toBe(true);
  });

  it("case 2: baseUrl option → /v1/detect under it", async () => {
    vi.stubEnv("OPAMI_BASE_URL", undefined);
    const got = await detectUrl({ baseUrl: "https://staging.example.test" });
    expect(got.raw).toBe("https://staging.example.test/v1/detect");
    expect(got.requestUrl).toBe("https://staging.example.test/v1/detect");
  });

  it("case 3: OPAMI_BASE_URL with no option → /v1/detect under the env value", async () => {
    vi.stubEnv("OPAMI_BASE_URL", "https://ci.example.test");
    const got = await detectUrl({});
    expect(got.raw).toBe("https://ci.example.test/v1/detect");
    expect(got.requestUrl).toBe("https://ci.example.test/v1/detect");
  });

  it("case 4: both set → the option's URL", async () => {
    vi.stubEnv("OPAMI_BASE_URL", "https://ci.example.test");
    const got = await detectUrl({ baseUrl: "https://staging.example.test" });
    expect(got.raw).toBe("https://staging.example.test/v1/detect");
  });

  it("case 5: trailing slashes from the option and from the env → no // and the table's URLs", async () => {
    vi.stubEnv("OPAMI_BASE_URL", undefined);
    expect((await detectUrl({ baseUrl: "https://staging.example.test/" })).raw).toBe(
      "https://staging.example.test/v1/detect",
    );
    expect((await detectUrl({ baseUrl: "https://gw.example.test/protect//" })).raw).toBe(
      "https://gw.example.test/protect/v1/detect",
    );
    vi.stubEnv("OPAMI_BASE_URL", "https://staging.example.test/");
    expect((await detectUrl({})).raw).toBe("https://staging.example.test/v1/detect");
    vi.stubEnv("OPAMI_BASE_URL", "https://gw.example.test/protect//");
    expect((await detectUrl({})).raw).toBe("https://gw.example.test/protect/v1/detect");
  });
});

describe("non-throwing rows of the error-case table", () => {
  it("null option → env is used", async () => {
    vi.stubEnv("OPAMI_BASE_URL", "https://ci.example.test");
    expect((await detectUrl({ baseUrl: null as unknown as string })).raw).toBe("https://ci.example.test/v1/detect");
  });

  it("upper case host, default port 443 → lower case, no port", async () => {
    vi.stubEnv("OPAMI_BASE_URL", undefined);
    const got = await detectUrl({ baseUrl: "HTTPS://Staging.Example.TEST:443/" });
    expect(got.raw).toBe("https://staging.example.test/v1/detect");
    expect(got.requestUrl).toBe("https://staging.example.test/v1/detect");
  });

  it("a custom port is kept", async () => {
    vi.stubEnv("OPAMI_BASE_URL", undefined);
    expect((await detectUrl({ baseUrl: "https://staging.example.test:8443" })).raw).toBe(
      "https://staging.example.test:8443/v1/detect",
    );
  });

  it("the loopback http forms are allowed", async () => {
    vi.stubEnv("OPAMI_BASE_URL", undefined);
    expect((await detectUrl({ baseUrl: "http://localhost:8787" })).raw).toBe("http://localhost:8787/v1/detect");
    expect((await detectUrl({ baseUrl: "http://127.0.0.1:8787/" })).raw).toBe("http://127.0.0.1:8787/v1/detect");
    expect((await detectUrl({ baseUrl: "http://[::1]:8787" })).raw).toBe("http://[::1]:8787/v1/detect");
    expect([...LOOPBACK_HOSTS]).toEqual(["localhost", "127.0.0.1", "[::1]"]);
  });

  it("a trailing newline in the env value is trimmed by URL", async () => {
    vi.stubEnv("OPAMI_BASE_URL", "https://ci.example.test\n");
    expect((await detectUrl({})).raw).toBe("https://ci.example.test/v1/detect");
  });
});

describe("OPAMI_BASE_URL is read once, and only when needed", () => {
  it("the env is read once at construction, not again on detect()", async () => {
    vi.stubEnv("OPAMI_BASE_URL", "https://ci.example.test");
    const api = createMockApi();
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, fetch: api.fetch });
    vi.stubEnv("OPAMI_BASE_URL", "https://other.example.test");
    await client.detect({ text: SAMPLE_TEXT });
    expect(api.fetch.mock.calls[0]?.[0]).toBe("https://ci.example.test/v1/detect");
  });

  it("resolveBaseUrl calls the env thunk exactly once when the option is missing", () => {
    const env = vi.fn(() => "https://ci.example.test");
    expect(resolveBaseUrl(undefined, env)).toBe("https://ci.example.test");
    expect(env).toHaveBeenCalledTimes(1);
  });

  it("the env is not read when the option is given, valid or not", async () => {
    const env = vi.fn(() => "https://ci.example.test");
    expect(resolveBaseUrl("https://staging.example.test", env)).toBe("https://staging.example.test");
    for (const bad of ["", 123, {}, "nope"]) {
      await expectSdkError(() => resolveBaseUrl(bad, env), OpamiProtectError, [TEST_API_KEY]);
    }
    expect(env).not.toHaveBeenCalled();
  });

  it("option given and env \"not a url\" → no error, the option wins", async () => {
    vi.stubEnv("OPAMI_BASE_URL", "not a url");
    expect((await detectUrl({ baseUrl: "https://staging.example.test" })).raw).toBe(
      "https://staging.example.test/v1/detect",
    );
  });

  it("env access that throws → the default URL, no error", async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "process");
    // Only the construction runs with the throwing `process`; restored before detect() (as Deno without env permission).
    Object.defineProperty(globalThis, "process", {
      configurable: true,
      get() {
        return {
          get env(): never {
            throw new Error("NotCapable");
          },
        };
      },
    });
    const api = createMockApi();
    let client: OpamiProtect;
    try {
      client = new OpamiProtect({ apiKey: TEST_API_KEY, fetch: api.fetch });
    } finally {
      if (original) Object.defineProperty(globalThis, "process", original);
    }
    await client.detect({ text: SAMPLE_TEXT });
    expect(api.fetch.mock.calls[0]?.[0]).toBe("https://api-protect.opami.ai/v1/detect");
  });
});

describe("throwing rows of the error-case table", () => {
  it("a non-string option throws and the env is not read", async () => {
    const env = vi.fn(() => "https://ci.example.test");
    await expectSdkError(() => resolveBaseUrl(123, env), OpamiProtectError, [TEST_API_KEY]);
    await expectSdkError(() => resolveBaseUrl({}, env), OpamiProtectError, [TEST_API_KEY]);
    expect(env).not.toHaveBeenCalled();
    for (const bad of [123, {}]) {
      await expectBaseUrlError(
        () => new OpamiProtect({ apiKey: TEST_API_KEY, baseUrl: bad as unknown as string }),
        NOT_STRING,
      );
    }
  });

  it("an empty option throws and does not fall back to the env", async () => {
    vi.stubEnv("OPAMI_BASE_URL", "https://ci.example.test");
    await expectBaseUrlError(() => new OpamiProtect({ apiKey: TEST_API_KEY, baseUrl: "" }), EMPTY(SRC_OPT));
  });

  it("an empty env value throws and does not fall back to the default", async () => {
    vi.stubEnv("OPAMI_BASE_URL", "");
    await expectBaseUrlError(() => new OpamiProtect({ apiKey: TEST_API_KEY }), EMPTY(SRC_ENV));
  });

  it("values that are not absolute URLs throw from the option", async () => {
    for (const bad of ["api-protect.opami.ai", "/v1", "   "]) {
      await expectBaseUrlError(() => new OpamiProtect({ apiKey: TEST_API_KEY, baseUrl: bad }), NOT_URL(SRC_OPT));
    }
  });

  it("values that are not absolute URLs throw from the env", async () => {
    vi.stubEnv("OPAMI_BASE_URL", "api-protect.opami.ai");
    await expectBaseUrlError(() => new OpamiProtect({ apiKey: TEST_API_KEY }), NOT_URL(SRC_ENV));
  });

  it("a non-https scheme that is not loopback throws", async () => {
    for (const bad of ["http://staging.example.test", "ftp://x.test", "file:///tmp"]) {
      await expectBaseUrlError(() => new OpamiProtect({ apiKey: TEST_API_KEY, baseUrl: bad }), PROTOCOL(SRC_OPT));
    }
    vi.stubEnv("OPAMI_BASE_URL", "http://staging.example.test");
    await expectBaseUrlError(() => new OpamiProtect({ apiKey: TEST_API_KEY }), PROTOCOL(SRC_ENV));
  });

  it("credentials in the URL throw, and the secret appears in no part of the error", async () => {
    await expectBaseUrlError(
      () => new OpamiProtect({ apiKey: TEST_API_KEY, baseUrl: "https://user:opk_secret@staging.example.test" }),
      PARTS(SRC_OPT),
      [TEST_API_KEY, "opk_secret", "user:"],
    );
    vi.stubEnv("OPAMI_BASE_URL", "https://user:opk_secret@staging.example.test");
    await expectBaseUrlError(
      () => new OpamiProtect({ apiKey: TEST_API_KEY }),
      PARTS(SRC_ENV),
      [TEST_API_KEY, "opk_secret", "user:"],
    );
  });

  it("a query string or a fragment throws", async () => {
    for (const bad of ["https://staging.example.test/?a=1", "https://staging.example.test/#x"]) {
      await expectBaseUrlError(() => new OpamiProtect({ apiKey: TEST_API_KEY, baseUrl: bad }), PARTS(SRC_OPT));
    }
  });
});

describe("check order", () => {
  it("in a browser, an invalid baseUrl gets the browser error first (TS-9)", async () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {});
    await expectBaseUrlError(
      () => new OpamiProtect({ apiKey: TEST_API_KEY, baseUrl: "nope" }),
      BROWSER_ERROR_MESSAGE,
    );
  });

  it("with no key anywhere, an invalid baseUrl gets the missing-key error first", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    await expectBaseUrlError(() => new OpamiProtect({ baseUrl: "nope" }), MISSING_KEY);
  });
});

describe("no public state", () => {
  it("Reflect.ownKeys(client) is [] and JSON does not show the base URL", () => {
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, baseUrl: "https://staging.example.test" });
    expect(Reflect.ownKeys(client)).toEqual([]);
    expect(JSON.stringify(client)).not.toContain("staging");
  });
});

describe("types", () => {
  it("baseUrl is a string option", () => {
    const opts: ClientOptions = { apiKey: TEST_API_KEY, baseUrl: "https://x.test" };
    expect(opts.baseUrl).toBe("https://x.test");
    // Not called (it would throw at runtime): only checked by the compiler.
    const notCalled = () => {
      // @ts-expect-error baseUrl must be a string
      return new OpamiProtect({ apiKey: TEST_API_KEY, baseUrl: 1 });
    };
    expect(typeof notCalled).toBe("function");
  });
});
