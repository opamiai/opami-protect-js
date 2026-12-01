// TS-6 Point 2 (T-8): every request carries `authorization: Bearer <resolved key>`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpamiProtect } from "../src/index.js";
import { createMockApi } from "./helpers/mock-api.js";

const params = { text: "Hi José" };

beforeEach(() => {
  vi.stubEnv("OPAMI_API_KEY", "env-key");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

function sentAuth(api: ReturnType<typeof createMockApi>, i = 0): string | null {
  return api.requests[i]!.headers.get("authorization");
}

describe("Authorization header", () => {
  it("uses the apiKey option over the env var", async () => {
    const api = createMockApi();
    await new OpamiProtect({ apiKey: "opt-key", fetch: api.fetch }).detect(params);
    expect(sentAuth(api)).toBe("Bearer opt-key");
  });

  it("uses OPAMI_API_KEY when no option is given", async () => {
    const api = createMockApi();
    await new OpamiProtect({ fetch: api.fetch }).detect(params);
    expect(sentAuth(api)).toBe("Bearer env-key");
  });

  it("keeps the key resolved at construction when the env var changes", async () => {
    const api = createMockApi();
    const client = new OpamiProtect({ fetch: api.fetch });
    vi.stubEnv("OPAMI_API_KEY", "changed-key");
    await client.detect(params);
    expect(sentAuth(api)).toBe("Bearer env-key");
  });

  it("does not let defaultHeaders override it, and keeps other defaults", async () => {
    const api = createMockApi();
    const client = new OpamiProtect({
      apiKey: "opt-key",
      fetch: api.fetch,
      defaultHeaders: { Authorization: "Bearer other", "x-extra": "1" },
    });
    await client.detect(params);
    expect(sentAuth(api)).toBe("Bearer opt-key");
    expect(api.requests[0]!.headers.get("x-extra")).toBe("1");
  });

  it("sends each client's own key", async () => {
    const apiA = createMockApi();
    const apiB = createMockApi();
    const a = new OpamiProtect({ apiKey: "key-a", fetch: apiA.fetch });
    const b = new OpamiProtect({ apiKey: "key-b", fetch: apiB.fetch });
    await a.detect(params);
    await b.detect(params);
    await a.detect(params);
    expect(sentAuth(apiA, 0)).toBe("Bearer key-a");
    expect(sentAuth(apiA, 1)).toBe("Bearer key-a");
    expect(sentAuth(apiB)).toBe("Bearer key-b");
  });
});
