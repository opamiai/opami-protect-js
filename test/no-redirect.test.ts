// TS-45 (R-45): requests never follow redirects; a 3xx or opaqueredirect is an APIConnectionError, not retried.
import { afterEach, describe, expect, it, vi } from "vitest";
import { APIConnectionError, OpamiProtect } from "../src/index.js";
import { CONNECTION_FAILED_MESSAGE } from "../src/errors.js";
import { collectErrorText, expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";
import { createMockApi, sequence, success, type Responder } from "./helpers/mock-api.js";

const TEXT = "Hi José";
const params = { text: TEXT };
const BASE = "https://api-protect.opami.ai";

const redirect = (status: number): Responder => () =>
  new Response(null, { status, headers: { location: "https://other.example/x" } });

const opaque: Responder = () => {
  const r = new Response(null);
  Object.defineProperty(r, "type", { value: "opaqueredirect" });
  Object.defineProperty(r, "status", { value: 0 });
  return r;
};

async function expectRedirectError(run: () => Promise<unknown>, base: string = BASE) {
  const err = await expectSdkError(run, APIConnectionError, [TEST_API_KEY, TEXT, "other.example", base]);
  expect((err as object).constructor).toBe(APIConnectionError);
  expect(err.message).toBe(CONNECTION_FAILED_MESSAGE);
  expect(err.mayHaveRun).toBe(true);
  const all = collectErrorText(err).map((c) => c.text).join("\n");
  for (const s of [TEST_API_KEY, TEXT, "other.example", base]) expect(all).not.toContain(s);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("no redirects (TS-45)", () => {
  it.each([307, 308, 302])("status %i → APIConnectionError, one request, redirect manual", async (status) => {
    const api = createMockApi(sequence(redirect(status), success()));
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, fetch: api.fetch });
    await expectRedirectError(() => client.detect(params));
    expect(api.requests).toHaveLength(1);
    expect(api.requests.every((r) => r.redirect === "manual")).toBe(true);
  });

  it("opaqueredirect with status 0 → same result", async () => {
    const api = createMockApi(sequence(opaque, success()));
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, fetch: api.fetch });
    await expectRedirectError(() => client.detect(params));
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.redirect).toBe("manual");
  });

  it("a success-path call sends redirect manual", async () => {
    const api = createMockApi();
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, fetch: api.fetch });
    await client.detect(params);
    expect(api.requests.map((r) => r.redirect)).toEqual(["manual"]);
  });

  it("custom fetch option receives init.redirect manual", async () => {
    const api = createMockApi(sequence(redirect(307), success()));
    const seen: (string | undefined)[] = [];
    const client = new OpamiProtect({
      apiKey: TEST_API_KEY,
      fetch: (url, init) => {
        seen.push(init?.redirect);
        return api.fetch(url, init);
      },
    });
    await expectRedirectError(() => client.detect(params));
    expect(seen).toEqual(["manual"]);
  });

  it("global fetch receives init.redirect manual and a 3xx gives the same result", async () => {
    const api = createMockApi(sequence(redirect(308), success()));
    const seen: (string | undefined)[] = [];
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
      seen.push(init?.redirect);
      return api.fetch(url, init);
    });
    const client = new OpamiProtect({ apiKey: TEST_API_KEY });
    await expectRedirectError(() => client.detect(params));
    expect(seen).toEqual(["manual"]);
    expect(api.requests).toHaveLength(1);
  });

  it("custom baseUrl", async () => {
    const base = "https://staging.example.test";
    const api = createMockApi(sequence(redirect(307), success()));
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, fetch: api.fetch, baseUrl: base });
    await expectRedirectError(() => client.detect(params), base);
    expect(api.requests).toHaveLength(1);
  });

  it("OPAMI_BASE_URL", async () => {
    const base = "https://env.example.test";
    vi.stubEnv("OPAMI_BASE_URL", base);
    const api = createMockApi(sequence(redirect(302), success()));
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, fetch: api.fetch });
    await expectRedirectError(() => client.detect(params), base);
    expect(api.requests).toHaveLength(1);
  });

  it("protect()", async () => {
    const api = createMockApi(sequence(redirect(307), success()));
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, fetch: api.fetch });
    await expectRedirectError(() => client.protect(TEXT));
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.redirect).toBe("manual");
  });
});
