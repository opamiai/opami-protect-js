// TS-26 (T-25): the shared mock-api responders (apiError, success,
// connectionFailure, sequence) and the `at` field on recorded requests.
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiErrorFromResponse, RateLimitedError } from "../src/errors.js";
import { isPreConnectionFailure } from "../src/connection-failure.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import {
  apiError,
  connectionFailure,
  createMockApi,
  SAMPLE_DETECT_RESPONSE,
  sequence,
  success,
  type RecordedRequest,
} from "./helpers/mock-api.js";

afterEach(() => {
  vi.useRealTimers();
});

const recorded: RecordedRequest = { url: "", method: "POST", headers: new Headers(), bodyText: "", at: 0 };

describe("mock-api responders", () => {
  it("apiError builds a JSON error the SDK maps to the right class, with Retry-After and request id", async () => {
    const response = await apiError(429, "rate_limited", { message: "slow", retryAfter: 3, requestId: "r1" })(recorded);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("3");
    const err = apiErrorFromResponse(response.status, response.headers, await response.text());
    expect(err).toBeInstanceOf(RateLimitedError);
    expect(err).toMatchObject({ status: 429, code: "rate_limited", message: "slow", requestId: "r1", retryAfter: 3 });
  });

  it("apiError sends no Retry-After when none is given", async () => {
    const response = await apiError(503, "service_unavailable")(recorded);
    expect(response.headers.has("retry-after")).toBe(false);
    expect(JSON.parse(await response.text())).toEqual({
      error: { code: "service_unavailable", message: "The API returned service_unavailable." },
    });
  });

  it("success returns the 200 SAMPLE_DETECT_RESPONSE", async () => {
    const response = await success()(recorded);
    expect(response.status).toBe(200);
    expect(JSON.parse(await response.text())).toEqual(SAMPLE_DETECT_RESPONSE);
  });

  it("connectionFailure rejects with TypeError('fetch failed') and cause.code when given", async () => {
    const withCode = await expectSdkError(async () => connectionFailure("ECONNREFUSED")(recorded), TypeError);
    expect(withCode.message).toBe("fetch failed");
    expect((withCode.cause as { code?: unknown }).code).toBe("ECONNREFUSED");
    expect(isPreConnectionFailure(withCode)).toBe(true);

    const noCode = await expectSdkError(async () => connectionFailure()(recorded), TypeError);
    expect(noCode.cause).toBeInstanceOf(Error);
    expect(Object.hasOwn(noCode.cause as object, "code")).toBe(false);
    expect(isPreConnectionFailure(noCode)).toBe(false);
  });

  it("sequence answers in order, and a rejected attempt still counts as a request", async () => {
    const api = createMockApi(sequence(connectionFailure("ENOTFOUND"), apiError(503, "service_unavailable"), success()));
    await expectSdkError(api.fetch("https://api.test/v1/detect", { method: "POST", body: "a" }), TypeError);
    expect((await api.fetch("https://api.test/v1/detect", { method: "POST", body: "b" })).status).toBe(503);
    expect((await api.fetch("https://api.test/v1/detect", { method: "POST", body: "c" })).status).toBe(200);
    expect(api.requests.map((r) => r.bodyText)).toEqual(["a", "b", "c"]);
  });

  it("each recorded request has `at`: Date.now() when fetch was called (the fake clock under fake timers)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(1_000_000);
    const api = createMockApi();
    await api.fetch("https://api.test/v1/detect", { method: "POST", body: "x" });
    await vi.advanceTimersByTimeAsync(3000);
    await api.fetch("https://api.test/v1/detect", { method: "POST", body: "y" });
    expect(api.requests.map((r) => r.at)).toEqual([1_000_000, 1_003_000]);
  });
});
