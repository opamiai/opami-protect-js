import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceUnavailableError, type DetectParams } from "../src/index.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import {
  apiError,
  clientWith,
  connectionFailure,
  createMockApi,
  sequence,
  success,
  UUID4_RE,
} from "./helpers/mock-api.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const KEY = "idempotency-key";

describe("detect() idempotency key, one per call", () => {
  it("sends a UUID4 when no key is given", async () => {
    const api = createMockApi();
    await clientWith(api).detect({ text: "Hi José" });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.headers.get(KEY)).toMatch(UUID4_RE);
  });

  it("sends different UUID4s on two calls", async () => {
    const api = createMockApi();
    const client = clientWith(api);
    await client.detect({ text: "Hi José" });
    await client.detect({ text: "Hi José" });
    const [a, b] = api.requests.map((r) => r.headers.get(KEY));
    expect(a).toMatch(UUID4_RE);
    expect(b).toMatch(UUID4_RE);
    expect(a).not.toBe(b);
  });

  it("sends 20 distinct values on 20 calls", async () => {
    const api = createMockApi();
    const client = clientWith(api);
    for (let i = 0; i < 20; i++) await client.detect({ text: "Hi José" });
    expect(new Set(api.requests.map((r) => r.headers.get(KEY))).size).toBe(20);
  });

  it("calls crypto.randomUUID once per call without a key", async () => {
    const spy = vi.spyOn(globalThis.crypto, "randomUUID");
    const api = createMockApi();
    const client = clientWith(api);
    await client.detect({ text: "Hi José" });
    expect(spy).toHaveBeenCalledTimes(1);
    await client.detect({ text: "Hi José" });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("never calls crypto.randomUUID with a caller key and sends it", async () => {
    const spy = vi.spyOn(globalThis.crypto, "randomUUID");
    const api = createMockApi();
    await clientWith(api).detect({ text: "Hi José", idempotencyKey: "order-42" });
    expect(spy).not.toHaveBeenCalled();
    expect(api.requests[0]!.headers.get(KEY)).toBe("order-42");
  });

  it("reads crypto.randomUUID at call time", async () => {
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue("11111111-1111-4111-8111-111111111111");
    const api = createMockApi();
    await clientWith(api).detect({ text: "Hi José" });
    expect(api.requests[0]!.headers.get(KEY)).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("treats undefined and null as left out", async () => {
    const api = createMockApi();
    const client = clientWith(api);
    await client.detect({ text: "Hi José", idempotencyKey: undefined });
    await client.detect({ text: "Hi José", idempotencyKey: null } as unknown as DetectParams);
    expect(api.requests[0]!.headers.get(KEY)).toMatch(UUID4_RE);
    expect(api.requests[1]!.headers.get(KEY)).toMatch(UUID4_RE);
  });

  it("sends an empty string unchanged", async () => {
    const api = createMockApi();
    await clientWith(api).detect({ text: "Hi José", idempotencyKey: "" });
    expect(api.requests[0]!.headers.has(KEY)).toBe(true);
    expect(api.requests[0]!.headers.get(KEY)).toBe("");
  });

  it("reads the idempotencyKey property once", async () => {
    let reads = 0;
    const params = {
      text: "Hi José",
      get idempotencyKey() {
        reads++;
        return undefined;
      },
    } as DetectParams;
    const api = createMockApi();
    await clientWith(api).detect(params);
    expect(reads).toBe(1);
  });

  it("never puts the key in the body", async () => {
    const api = createMockApi();
    const client = clientWith(api);
    await client.detect({ text: "Hi José", idempotencyKey: "order-42" });
    await client.detect({ text: "Hi José" });
    expect(api.requests[0]!.bodyText).not.toContain("order-42");
    const generated = api.requests[1]!.headers.get(KEY)!;
    expect(api.requests[1]!.bodyText).not.toContain(generated);
  });

  // T-16: protect() rows
  it("an Idempotency-Key in defaultHeaders is never sent: each call gets its own UUID4", async () => {
    const api = createMockApi();
    const client = clientWith(api, { defaultHeaders: { "Idempotency-Key": "fixed" } });
    await client.detect({ text: "Hi José" });
    await client.detect({ text: "Hi José" });
    const [a, b] = api.requests.map((r) => r.headers.get(KEY));
    expect(a).toMatch(UUID4_RE);
    expect(b).toMatch(UUID4_RE);
    expect(a).not.toBe(b);
    expect([a, b]).not.toContain("fixed");
  });

  it("an Idempotency-Key in defaultHeaders gives way to the per-call key", async () => {
    const api = createMockApi();
    await clientWith(api, { defaultHeaders: { "Idempotency-Key": "fixed" } }).detect({
      text: "Hi José",
      idempotencyKey: "order-42",
    });
    expect(api.requests[0]!.headers.get(KEY)).toBe("order-42");
  });
});

describe("R-28: the same key across retries", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(Math, "random").mockReturnValue(0);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Runs one call to its end, advancing the retry timers. */
  async function settle<T>(call: Promise<T>): Promise<T> {
    call.catch(() => {}); // leak-scan: not a check; the caller awaits the same promise
    await vi.runAllTimersAsync();
    return call;
  }

  const keys = (api: ReturnType<typeof createMockApi>) => api.requests.map((r) => r.headers.get(KEY));

  it("sends one UUID4 on all 3 attempts and calls randomUUID once", async () => {
    const spy = vi.spyOn(globalThis.crypto, "randomUUID");
    const api = createMockApi(
      sequence(apiError(503, "service_unavailable"), apiError(503, "service_unavailable"), success()),
    );
    await settle(clientWith(api).detect({ text: "Hi José" }));
    expect(api.requests).toHaveLength(3);
    const [a, b, c] = keys(api);
    expect(a).toMatch(UUID4_RE);
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("sends the caller's key on both attempts of a 429 then 200, with no UUID made", async () => {
    const spy = vi.spyOn(globalThis.crypto, "randomUUID");
    const api = createMockApi(sequence(apiError(429, "rate_limited", { retryAfter: 1 }), success()));
    await settle(clientWith(api).detect({ text: "Hi José", idempotencyKey: "order-42" }));
    expect(keys(api)).toEqual(["order-42", "order-42"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("keeps the key after a connection failure", async () => {
    const api = createMockApi(sequence(connectionFailure("ECONNREFUSED"), success()));
    await settle(clientWith(api).detect({ text: "Hi José" }));
    expect(api.requests).toHaveLength(2);
    const [a, b] = keys(api);
    expect(a).toMatch(UUID4_RE);
    expect(b).toBe(a);
  });

  it("uses one key per call when two retried calls run in a row", async () => {
    const api = createMockApi(
      sequence(
        apiError(503, "service_unavailable"),
        success(),
        apiError(503, "service_unavailable"),
        success(),
      ),
    );
    const client = clientWith(api);
    await settle(client.detect({ text: "Hi José" }));
    await settle(client.detect({ text: "Hi José" }));
    const [k1, k2, k3, k4] = keys(api);
    expect(api.requests).toHaveLength(4);
    expect(k1).toMatch(UUID4_RE);
    expect(k2).toBe(k1);
    expect(k3).toMatch(UUID4_RE);
    expect(k4).toBe(k3);
    expect(k3).not.toBe(k1);
  });

  it("reads the idempotencyKey property once across 3 attempts", async () => {
    let reads = 0;
    const params = {
      text: "Hi José",
      get idempotencyKey() {
        reads++;
        return undefined;
      },
    } as DetectParams;
    const api = createMockApi(
      sequence(apiError(503, "service_unavailable"), apiError(503, "service_unavailable"), success()),
    );
    await settle(clientWith(api).detect(params));
    expect(api.requests).toHaveLength(3);
    expect(reads).toBe(1);
  });

  it("still sends a UUID4 with maxRetries 0", async () => {
    const api = createMockApi(sequence(apiError(503, "service_unavailable")));
    const call = clientWith(api, { maxRetries: 0 }).detect({ text: "Hi José" });
    call.catch(() => {}); // leak-scan: not a check; awaited through expectSdkError below
    await vi.runAllTimersAsync();
    await expectSdkError(call, ServiceUnavailableError);
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.headers.get(KEY)).toMatch(UUID4_RE);
  });
});
