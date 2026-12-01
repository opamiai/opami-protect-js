import { afterEach, describe, expect, it, vi } from "vitest";
import { assertTextIsString, buildDetectBody, DEFAULT_MODEL, TEXT_TYPE_MESSAGE } from "../src/detect-request.js";
import { InvalidRequestError, OpamiProtectError, type DetectParams } from "../src/index.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import {
  apiError,
  clientWith,
  createMockApi,
  SAMPLE_DETECT_RESPONSE,
  SAMPLE_REPLACE_RESPONSE,
  TEST_KEY,
  UUID4_RE,
} from "./helpers/mock-api.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const KEYS = ["model", "text", "exclude", "output", "seed", "locale"];

/** Every option set, with TS-11's values. */
function everyOption(text: string, idempotencyKey: string): DetectParams {
  return {
    text,
    model: "protect-v1",
    exclude: ["contact.email"],
    output: "replace",
    seed: "s1",
    locale: "pt-BR",
    idempotencyKey,
    signal: new AbortController().signal,
    timeout: 5000,
  };
}

/** True when `needle` appears as a contiguous run of bytes in `haystack`. */
function containsBytes(haystack: Uint8Array, needle: number[]): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

/**
 * A direct call with the text, seed and output read from the params, as `#detect` passes them:
 * `buildDetectBody(p, p.text, p.seed, p.output)`.
 */
function bodyOf(p: DetectParams): string {
  return buildDetectBody(p, p.text, p.seed, p.output);
}

describe("buildDetectBody", () => {
  it("sends the minimal body", () => {
    expect(bodyOf({ text: "Hi Jos\u00e9" })).toBe('{"model":"protect-v1","text":"Hi Jos\u00e9"}');
  });

  it("pins the default model", () => {
    expect(DEFAULT_MODEL).toBe("protect-v1");
  });

  it("sends exactly six keys in order with every option set", () => {
    const body = bodyOf(everyOption("Hi", "k-1"));
    expect(Object.keys(JSON.parse(body))).toEqual(KEYS);
    expect(JSON.parse(body)).toEqual({
      model: "protect-v1",
      text: "Hi",
      exclude: ["contact.email"],
      output: "replace",
      seed: "s1",
      locale: "pt-BR",
    });
    expect(body).not.toContain("k-1");
    expect(body).not.toContain("idempotencyKey");
    expect(body).not.toContain("timeout");
    expect(body).not.toContain("signal");
  });

  it("treats undefined and null like missing", () => {
    const expected = '{"model":"protect-v1","text":"x"}';
    const undef = { text: "x", model: undefined, exclude: undefined, output: undefined, seed: undefined, locale: undefined };
    const nul = { text: "x", model: null, exclude: null, output: null, seed: null, locale: null };
    expect(bodyOf(undef)).toBe(expected);
    expect(bodyOf(nul as unknown as DetectParams)).toBe(expected);
    expect(bodyOf(nul as unknown as DetectParams)).not.toContain("null");
  });

  it("sends an empty model, drops extras and snake_case keys", () => {
    expect(bodyOf({ text: "x", model: "" })).toBe('{"model":"","text":"x"}');
    const extra = { text: "x", foo: 1, id_key: 2, idempotency_key: "z", __proto__: { bar: 1 } } as unknown as DetectParams;
    expect(bodyOf(extra)).toBe('{"model":"protect-v1","text":"x"}');
  });

  it("sends R-12 cases unchanged", () => {
    expect(bodyOf({ text: "" })).toBe('{"model":"protect-v1","text":""}');
    const many = Array.from({ length: 51 }, (_, i) => `type.${i}`);
    expect(JSON.parse(bodyOf({ text: "x", exclude: many })).exclude).toEqual(many);
    expect(JSON.parse(bodyOf({ text: "x", exclude: [] })).exclude).toEqual([]);
    expect(bodyOf({ text: "x", seed: "s1" })).toBe('{"model":"protect-v1","text":"x","seed":"s1"}');
    expect(JSON.parse(bodyOf({ text: "x", seed: "" })).seed).toBe("");
    expect(bodyOf({ text: "x", locale: "xx" })).toBe('{"model":"protect-v1","text":"x","locale":"xx"}');
    expect(JSON.parse(bodyOf({ text: "x", locale: "" })).locale).toBe("");
    expect(JSON.parse(bodyOf({ text: "x", output: "nope" as never })).output).toBe("nope");
  });

  it("puts its text argument in the body and never reads params.text", () => {
    let n = 0;
    const params = {
      get text() {
        n++;
        return "other";
      },
    } as DetectParams;
    expect(buildDetectBody(params, "Hi Jos\u00e9", undefined, undefined)).toBe('{"model":"protect-v1","text":"Hi Jos\u00e9"}');
    expect(n).toBe(0);
  });

  it("puts its seed argument in the body and never reads params.seed (TS-25)", () => {
    let n = 0;
    const params = {
      text: "x",
      get seed() {
        n++;
        return "other";
      },
    } as DetectParams;
    expect(buildDetectBody(params, params.text, "s-1", undefined)).toBe('{"model":"protect-v1","text":"x","seed":"s-1"}');
    expect(n).toBe(0);
  });

  // Invisible and NFD characters are written as \u escapes so no editor or formatter can normalise them.
  it.each([
    ["leading and trailing spaces", "  Hi Jos\u00e9  "],
    ["CRLF", "a\r\nb"],
    ["NFD", "Jose\u0301"],
    ["NFC", "Jos\u00e9"],
    ["emoji with skin tone", "\u{1F44B}\u{1F3FD} Ana"],
    ["ZWJ", "a\u200Db"],
    ["BOM", "\uFEFFx"],
    ["NUL", "a\u0000b"],
  ])("sends %s byte for byte", (_name, text) => {
    const parsed = JSON.parse(bodyOf({ text })) as { text: string };
    expect(parsed.text === text).toBe(true);
    expect(parsed.text.length).toBe(text.length);
  });

  it("keeps NFD and NFC apart and sends the NFD bytes 65 CC 81", () => {
    expect("Jose\u0301").not.toBe("Jos\u00e9");
    const bodyText = bodyOf({ text: "Jose\u0301" });
    expect(containsBytes(new TextEncoder().encode(bodyText), [0x65, 0xcc, 0x81])).toBe(true);
  });
});

describe("detect() request", () => {
  it("posts the minimal request", async () => {
    const api = createMockApi();
    const client = clientWith(api);
    const result = await client.detect({ text: "Hi Jos\u00e9" });
    expect(api.requests).toHaveLength(1);
    const r = api.requests[0]!;
    expect(r.method).toBe("POST");
    expect(r.url).toBe("https://api-protect.opami.ai/v1/detect");
    expect(r.headers.get("content-type")).toBe("application/json");
    expect(r.bodyText).toBe('{"model":"protect-v1","text":"Hi Jos\u00e9"}');
    expect(r.headers.get("idempotency-key")).toMatch(UUID4_RE);
    expect(r.headers.get("authorization")).toBe(`Bearer ${TEST_KEY}`);
    expect(result.requestId).toBe(SAMPLE_DETECT_RESPONSE.request_id);
  });

  it("reads a text getter once per call", async () => {
    let n = 0;
    const params = {
      get text() {
        n++;
        return "Hi Jos\u00e9";
      },
    } as DetectParams;
    const api = createMockApi();
    await clientWith(api).detect(params);
    expect(n).toBe(1);
    expect(api.requests[0]!.bodyText).toBe('{"model":"protect-v1","text":"Hi Jos\u00e9"}');
  });

  it("reads a seed getter once per call (TS-25)", async () => {
    let n = 0;
    const params = {
      text: "Hi Jos\u00e9",
      get seed() {
        n++;
        return "s-1";
      },
    } as DetectParams;
    const api = createMockApi();
    await clientWith(api).detect(params);
    expect(n).toBe(1);
    expect(api.requests[0]!.bodyText).toBe('{"model":"protect-v1","text":"Hi Jos\u00e9","seed":"s-1"}');
  });

  it("reads the text and seed getters once each when the call fails, and removes both from the error (TS-25)", async () => {
    const reads = { text: 0, seed: 0 };
    const params = {
      get text() {
        reads.text++;
        return "SECRET-TEXT";
      },
      get seed() {
        reads.seed++;
        return "SECRET-SEED";
      },
      output: "replace",
    } as DetectParams;
    const api = createMockApi(apiError(400, "invalid_request", { message: "bad: SECRET-TEXT SECRET-SEED" }));
    const err = await expectSdkError(clientWith(api).detect(params), InvalidRequestError, [
      TEST_KEY,
      "SECRET-TEXT",
      "SECRET-SEED",
    ]);
    expect(reads).toEqual({ text: 1, seed: 1 });
    expect(err.code).toBe("invalid_request");
  });

  it("sends every option in the body and the idempotency key as a header only", async () => {
    // output "replace": the answer carries the replace pair (TS-15's guard)
    const api = createMockApi(() => new Response(JSON.stringify(SAMPLE_REPLACE_RESPONSE), { status: 200 }));
    await clientWith(api).detect(everyOption("Hi Jos\u00e9", "order-42"));
    expect(api.requests).toHaveLength(1);
    const r = api.requests[0]!;
    expect(Object.keys(JSON.parse(r.bodyText))).toEqual(KEYS);
    expect(r.headers.get("idempotency-key")).toBe("order-42");
    expect(r.bodyText).not.toContain("order-42");
  });
});

describe("types", () => {
  it("accepts any locale and model string, refuses a bad output and a numeric seed", () => {
    const ok: DetectParams = { text: "x", locale: "pt-BR" };
    const v2: DetectParams = { text: "x", model: "protect-v2" };
    // @ts-expect-error output must be one of the three modes
    const bad: DetectParams = { text: "x", output: "other" };
    // @ts-expect-error seed is a string on the wire
    const numSeed: DetectParams = { text: "x", seed: 7 };
    expect(ok.locale).toBe("pt-BR");
    expect(v2.model).toBe("protect-v2");
    expect(bad.text).toBe("x");
    expect(numSeed.text).toBe("x");
  });
});

describe("assertTextIsString (TS-12)", () => {
  it.each(["", "x", "\uD800"])("returns for %j", (v) => {
    expect(assertTextIsString(v)).toBeUndefined();
  });

  it.each([
    { name: "42", value: 42 },
    { name: "null", value: null },
    { name: 'new String("x")', value: new String("x") },
    { name: "Symbol()", value: Symbol() },
  ])("throws OpamiProtectError for $name", async ({ value }) => {
    const err = await expectSdkError(() => assertTextIsString(value), OpamiProtectError);
    expect(err.message).toBe(TEXT_TYPE_MESSAGE);
    expect(err.mayHaveRun).toBe(false);
    expect(err.cause).toBeUndefined();
  });
});
