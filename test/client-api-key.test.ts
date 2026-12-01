import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveApiKey } from "../src/api-key.js";
import { OpamiProtect, OpamiProtectError } from "../src/index.js";
import { expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";

const SECRET = TEST_API_KEY;

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Runs `fn`, expects an OpamiProtectError scanned for `secrets`, and checks the validation-error shape. */
async function expectValidationError(fn: () => unknown, secrets: string[] = [SECRET]): Promise<OpamiProtectError> {
  const err = await expectSdkError(fn, OpamiProtectError, secrets);
  expect(err).toBeInstanceOf(Error);
  expect(err.name).toBe("OpamiProtectError");
  expect(err.mayHaveRun).toBe(false);
  expect(err.message).toContain("apiKey");
  expect(err.message).toContain("OPAMI_API_KEY");
  for (const s of secrets) {
    expect(err.message).not.toContain(s);
    expect(err.stack ?? "").not.toContain(s);
  }
  return err;
}

describe("resolveApiKey", () => {
  it("uses the option and never calls env", () => {
    const env = vi.fn(() => "e");
    expect(resolveApiKey("k", env)).toBe("k");
    expect(env).not.toHaveBeenCalled();
  });

  it("falls back to env for undefined and null", () => {
    const env = vi.fn(() => "e");
    expect(resolveApiKey(undefined, env)).toBe("e");
    expect(resolveApiKey(null, env)).toBe("e");
  });

  it("does not call env for an empty, invalid or non-string option", async () => {
    const env = vi.fn(() => "e");
    await expectSdkError(() => resolveApiKey("", env), OpamiProtectError);
    await expectSdkError(() => resolveApiKey("a b", env), OpamiProtectError, ["a b"]);
    await expectSdkError(() => resolveApiKey(123, env), OpamiProtectError, ["123"]);
    expect(env).not.toHaveBeenCalled();
  });

  it("throws the exact non-string message", async () => {
    const err = await expectSdkError(() => resolveApiKey(123, () => undefined), OpamiProtectError);
    expect(err.message).toBe(
      "The apiKey option must be a string. Pass the key as a string, or leave the option out to use OPAMI_API_KEY.",
    );
  });

  it("reports missing, and empty from each source", async () => {
    const missing = await expectSdkError(() => resolveApiKey(undefined, () => undefined), OpamiProtectError);
    expect(missing.message).toMatch(/Missing API key/);
    const emptyEnv = await expectSdkError(() => resolveApiKey(undefined, () => ""), OpamiProtectError);
    expect(emptyEnv.message).toMatch(/empty \(from the OPAMI_API_KEY environment variable\)/);
    const emptyOption = await expectSdkError(() => resolveApiKey("", () => "e"), OpamiProtectError);
    expect(emptyOption.message).toMatch(/empty \(from the apiKey option\)/);
  });

  it("rejects bad characters from either source", async () => {
    const fromEnv = await expectSdkError(() => resolveApiKey(undefined, () => "zq9\n"), OpamiProtectError, ["zq9"]);
    expect(fromEnv.message).toMatch(/from the OPAMI_API_KEY environment variable\) contains a character/);
    const fromOption = await expectSdkError(() => resolveApiKey(" zq9", () => undefined), OpamiProtectError, ["zq9"]);
    expect(fromOption.message).toMatch(/from the apiKey option\) contains a character/);
  });
});

describe("new OpamiProtect", () => {
  it("uses the option even when env is set", () => {
    vi.stubEnv("OPAMI_API_KEY", "e");
    expect(new OpamiProtect({ apiKey: "k" })).toBeInstanceOf(OpamiProtect);
  });

  it.each([
    ["no argument", () => new OpamiProtect()],
    ["{}", () => new OpamiProtect({})],
    ["undefined", () => new OpamiProtect(undefined)],
    ["null", () => new OpamiProtect(null)],
    ["apiKey undefined", () => new OpamiProtect({ apiKey: undefined })],
    ["apiKey null", () => new OpamiProtect({ apiKey: null as any })],
  ])("uses env with %s", (_n, make) => {
    vi.stubEnv("OPAMI_API_KEY", "e");
    expect(make()).toBeInstanceOf(OpamiProtect);
  });

  it("throws when neither option nor env is set", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    const err = await expectValidationError(() => new OpamiProtect());
    expect(err.message).toMatch(/^Missing API key/);
  });

  it("throws when env is empty", async () => {
    vi.stubEnv("OPAMI_API_KEY", "");
    const err = await expectValidationError(() => new OpamiProtect());
    expect(err.message).toContain("empty (from the OPAMI_API_KEY environment variable)");
  });

  it("throws for an empty option and does not fall back", async () => {
    vi.stubEnv("OPAMI_API_KEY", "env-secret-7");
    const err = await expectValidationError(() => new OpamiProtect({ apiKey: "" }), ["env-secret-7"]);
    expect(err.message).toContain("empty (from the apiKey option)");
  });

  it("throws for a non-string apiKey", async () => {
    vi.stubEnv("OPAMI_API_KEY", "e");
    // @ts-expect-error wrong type on purpose
    const err = await expectValidationError(() => new OpamiProtect({ apiKey: 98765431 }), ["98765431"]);
    expect(err.message).toBe(
      "The apiKey option must be a string. Pass the key as a string, or leave the option out to use OPAMI_API_KEY.",
    );
  });

  it.each([SECRET, 123])("rejects a non-object options (%s) without using env", async (value) => {
    vi.stubEnv("OPAMI_API_KEY", "env-key");
    const err = await expectValidationError(() => new OpamiProtect(value as any), [SECRET, "env-key"]);
    expect(err.message).toMatch(/^The OpamiProtect options must be an object/);
  });

  it.each(["zq9\n", " zq9", "zq9 é"])("rejects bad character key %j", async (key) => {
    vi.stubEnv("OPAMI_API_KEY", "e");
    const err = await expectValidationError(() => new OpamiProtect({ apiKey: key }), [key]);
    expect(err.message).toContain("contains a character that is not allowed in an HTTP header");
  });

  it("rejects a bad env key without leaking it", async () => {
    vi.stubEnv("OPAMI_API_KEY", "bad key");
    await expectValidationError(() => new OpamiProtect(), ["bad key"]);
  });

  it("works without process when the option is given, throws OpamiProtectError otherwise", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    const desc = Object.getOwnPropertyDescriptor(globalThis, "process")!;
    let ok: unknown;
    let pending: Promise<OpamiProtectError>;
    try {
      Object.defineProperty(globalThis, "process", { value: undefined, configurable: true, writable: true });
      ok = new OpamiProtect({ apiKey: "k" });
      // expectValidationError calls the function synchronously, before `process` is restored.
      pending = expectValidationError(() => new OpamiProtect());
    } finally {
      Object.defineProperty(globalThis, "process", desc);
    }
    expect(ok).toBeInstanceOf(OpamiProtect);
    const verr = await pending;
    expect(verr.message).toMatch(/^Missing API key/);
  });

  it("keeps the key out of JSON.stringify", () => {
    vi.stubEnv("OPAMI_API_KEY", "env-key");
    expect(JSON.stringify(new OpamiProtect({ apiKey: SECRET }))).not.toContain(SECRET);
  });
});

describe("OpamiProtectError", () => {
  it("has a read-only mayHaveRun, default false", async () => {
    const e = new OpamiProtectError("m");
    expect(e.mayHaveRun).toBe(false);
    expect(new OpamiProtectError("m", { mayHaveRun: true }).mayHaveRun).toBe(true);
    await expectSdkError(() => {
      // @ts-expect-error read-only
      e.mayHaveRun = true;
    }, TypeError);
  });

  it("passes the cause through", () => {
    const c = new Error("c");
    expect(new OpamiProtectError("m", { cause: c }).cause).toBe(c);
  });
});
