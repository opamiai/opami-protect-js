import { afterEach, describe, expect, it, vi } from "vitest";
import { OpamiProtect, OpamiProtectError } from "../src/index.js";
import { BROWSER_ERROR_MESSAGE } from "../src/client.js";
import { isBrowserLike } from "../src/runtime.js";
import { expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";

const SECRETS = [TEST_API_KEY, "secret"];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function stubBrowser(): void {
  vi.stubGlobal("window", {});
  vi.stubGlobal("document", {});
}

async function expectBrowserError(fn: () => unknown, secrets: string[] = SECRETS): Promise<OpamiProtectError> {
  const err = await expectSdkError(fn, OpamiProtectError, secrets);
  expect(err.constructor).toBe(OpamiProtectError);
  expect(err.message).toBe(BROWSER_ERROR_MESSAGE);
  expect(err.mayHaveRun).toBe(false);
  expect(err.cause).toBeUndefined();
  return err;
}

describe("isBrowserLike", () => {
  it.each([
    ["neither", {}, false],
    ["window only (Deno 1.x)", { window: {} }, false],
    ["document only", { document: {} }, false],
    ["window undefined, document set", { window: undefined, document: {} }, false],
    ["both", { window: {}, document: {} }, true],
    ["Workers shape", { self: {}, navigator: { userAgent: "Cloudflare-Workers" }, caches: {} }, false],
    ["Node shape", { process: {}, navigator: {} }, false],
  ])("%s", (_name, g, expected) => {
    expect(isBrowserLike(g)).toBe(expected);
  });

  it("is false for the default argument in vitest's Node environment", () => {
    expect(globalThis.window).toBeUndefined();
    expect(isBrowserLike()).toBe(false);
  });
});

describe("in a browser without the opt-out", () => {
  it("throws the browser error", async () => {
    stubBrowser();
    const err = await expectBrowserError(() => new OpamiProtect({ apiKey: TEST_API_KEY }));
    expect(err.message).toContain("API key must stay on the server");
    expect(err.message).toContain("dangerouslyAllowBrowser: true");
  });

  it("runs before key resolution: env set", async () => {
    stubBrowser();
    vi.stubEnv("OPAMI_API_KEY", "env-key");
    await expectBrowserError(() => new OpamiProtect(), [...SECRETS, "env-key"]);
  });

  it("runs before key resolution: env unset", async () => {
    stubBrowser();
    vi.stubEnv("OPAMI_API_KEY", undefined);
    const err = await expectBrowserError(() => new OpamiProtect());
    expect(err.message).not.toContain("Missing API key");
  });

  it("runs before key rules: empty and bad-character keys", async () => {
    stubBrowser();
    vi.stubEnv("OPAMI_API_KEY", "env-key");
    await expectBrowserError(() => new OpamiProtect({ apiKey: "" }));
    await expectBrowserError(() => new OpamiProtect({ apiKey: "opk_secret\n" }));
  });

  it("never reads OPAMI_API_KEY", async () => {
    stubBrowser();
    let reads = 0;
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "process");
    let captured: unknown;
    try {
      Object.defineProperty(globalThis, "process", {
        value: {
          env: new Proxy(
            {},
            {
              get: (_t, k) => {
                if (k === "OPAMI_API_KEY") reads++;
                return undefined;
              },
            },
          ),
        },
        configurable: true,
        writable: true,
      });
      try {
        new OpamiProtect();
      } catch (e) { // leak-scan: scanned through expectSdkError after process is restored
        captured = e;
      }
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "process", descriptor);
    }
    expect(reads).toBe(0);
    await expectBrowserError(() => {
      throw captured;
    });
  });

  it("TS-6's options error still wins for a string options", async () => {
    stubBrowser();
    const err = await expectSdkError(() => new OpamiProtect(TEST_API_KEY as any), OpamiProtectError, SECRETS);
    expect(err.message).not.toBe(BROWSER_ERROR_MESSAGE);
    expect(err.message).toContain("options must be an object");
  });

  it.each([["false", false], ["undefined", undefined], ['"true"', "true"], ["1", 1]])(
    "dangerouslyAllowBrowser %s does not opt out",
    async (_n, value) => {
      stubBrowser();
      await expectBrowserError(() => new OpamiProtect({ apiKey: TEST_API_KEY, dangerouslyAllowBrowser: value as any }));
    },
  );
});

describe("the opt-out", () => {
  it("true creates a client that stores nothing", () => {
    stubBrowser();
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, dangerouslyAllowBrowser: true });
    expect(Reflect.ownKeys(client)).toEqual([]);
    expect(JSON.stringify(client)).not.toContain("dangerouslyAllowBrowser");
  });

  it("true with no key gives Missing API key", async () => {
    stubBrowser();
    vi.stubEnv("OPAMI_API_KEY", undefined);
    const err = await expectSdkError(
      () => new OpamiProtect({ dangerouslyAllowBrowser: true }),
      OpamiProtectError,
      SECRETS,
    );
    expect(err.message).toMatch(/Missing API key/);
  });
});

describe("only one global", () => {
  it("window alone does not throw", () => {
    vi.stubGlobal("window", {});
    expect(new OpamiProtect({ apiKey: TEST_API_KEY })).toBeInstanceOf(OpamiProtect);
  });

  it("document alone does not throw", () => {
    vi.stubGlobal("document", {});
    expect(new OpamiProtect({ apiKey: TEST_API_KEY })).toBeInstanceOf(OpamiProtect);
  });
});

describe("real Node, no stubs", () => {
  it("creates a client with and without the option", () => {
    expect(new OpamiProtect({ apiKey: TEST_API_KEY })).toBeInstanceOf(OpamiProtect);
    expect(new OpamiProtect({ apiKey: TEST_API_KEY, dangerouslyAllowBrowser: false })).toBeInstanceOf(OpamiProtect);
    expect(new OpamiProtect({ apiKey: TEST_API_KEY, dangerouslyAllowBrowser: true })).toBeInstanceOf(OpamiProtect);
  });

  it("rejects a non-boolean value at the type level", () => {
    // @ts-expect-error dangerouslyAllowBrowser must be a boolean
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, dangerouslyAllowBrowser: "yes" });
    expect(client).toBeInstanceOf(OpamiProtect);
  });
});
