import { afterEach, describe, expect, it, vi } from "vitest";
import { readEnv } from "../src/env.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("readEnv", () => {
  it("returns a string value", () => {
    expect(readEnv("K", { process: { env: { K: "v" } } })).toBe("v");
  });

  it("returns undefined when process or env is missing", () => {
    expect(readEnv("K", {})).toBeUndefined();
    expect(readEnv("K", { process: {} })).toBeUndefined();
    expect(readEnv("K", { process: { env: {} } })).toBeUndefined();
  });

  it("returns undefined for a non-string value", () => {
    expect(readEnv("K", { process: { env: { K: 1 } } })).toBeUndefined();
  });

  it("returns undefined when the env getter throws", () => {
    const g = {
      process: {
        get env(): never {
          throw new Error("NotCapable");
        },
      },
    };
    expect(readEnv("K", g)).toBeUndefined();
  });

  it("reads the real process.env by default", () => {
    vi.stubEnv("OPAMI_API_KEY", "from-real-env");
    expect(readEnv("OPAMI_API_KEY")).toBe("from-real-env");
    vi.stubEnv("OPAMI_API_KEY", undefined);
    expect(readEnv("OPAMI_API_KEY")).toBeUndefined();
  });
});
