// TS-12 (T-56): R-12, the SDK does not pre-validate content. The one local check is a non-string `text`;
// every other value reaches the API and the caller gets the API's typed error. The network is never reached.
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  InvalidRequestError,
  InvalidTextError,
  OpamiProtect,
  OpamiProtectError,
  TextTooLongError,
  UnknownCategoryError,
  UnknownModelError,
  type DetectParams,
} from "../src/index.js";
import { TEXT_TYPE_MESSAGE } from "../src/detect-request.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import {
  clientWith,
  createMockApi,
  SAMPLE_DETECT_RESPONSE,
  SAMPLE_PLACEHOLDERS_RESPONSE,
  SAMPLE_REPLACE_RESPONSE,
  type Responder,
} from "./helpers/mock-api.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const FIXTURE_TEXT = "José Silva, Lisboa";
const REQUEST_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const EXCLUDE_51 = Array.from({ length: 51 }, (_, i) => `contact.email${i}`);

/** TS-26: no retries, so a request count is a call count. */
function newClient(api: ReturnType<typeof createMockApi>) {
  return clientWith(api, { maxRetries: 0 });
}

const json = (status: number, body: unknown): Responder => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const apiErr = (status: number, code: string, message: string): Responder =>
  json(status, { error: { code, message }, request_id: REQUEST_ID });

type Row = { name: string; value: unknown };
const circular: Record<string, unknown> = {};
circular["self"] = circular;

const NON_STRINGS: Row[] = [
  { name: "undefined", value: undefined },
  { name: "null", value: null },
  { name: "42", value: 42 },
  { name: "true", value: true },
  { name: "[]", value: [] },
  { name: '["a"]', value: ["a"] },
  { name: "{}", value: {} },
  { name: '{ s: "x" }', value: { s: "x" } },
  { name: 'new String("x")', value: new String("x") },
  { name: "Symbol", value: Symbol("x") },
  { name: "10n", value: 10n },
  { name: "function", value: () => "x" },
  { name: "circular object", value: circular },
];

async function expectTextError(run: () => Promise<unknown>): Promise<void> {
  const err = await expectSdkError(run, OpamiProtectError);
  expect(err.constructor).toBe(OpamiProtectError);
  expect(err.message).toBe(TEXT_TYPE_MESSAGE);
  expect(err.mayHaveRun).toBe(false);
  expect(err.cause).toBeUndefined();
}

describe("non-string text is refused locally (row 1)", () => {
  it.each(NON_STRINGS)("detect({ text: $name })", async ({ value }) => {
    const api = createMockApi();
    const client = newClient(api);
    await expectTextError(() => client.detect({ text: value as any }));
    expect(api.fetch).toHaveBeenCalledTimes(0);
  });

  it('detect("hello" as any)', async () => {
    const api = createMockApi();
    const client = newClient(api);
    await expectTextError(() => client.detect("hello" as any));
    expect(api.fetch).toHaveBeenCalledTimes(0);
  });

  it("client has no own keys", () => {
    expect(Reflect.ownKeys(newClient(createMockApi()))).toEqual([]);
  });
});

describe("getters (row 2)", () => {
  it("text, seed and output are read once; timeout and signal never", async () => {
    const api = createMockApi();
    const client = newClient(api);
    const reads = { text: 0, seed: 0, output: 0, timeout: 0, signal: 0 };
    const params = {
      get text() { reads.text++; return 42; },
      get seed() { reads.seed++; return "s"; },
      get output() { reads.output++; return "replace"; },
      get timeout() { reads.timeout++; return 10; },
      get signal() { reads.signal++; return undefined; },
    };
    await expectTextError(() => client.detect(params as any));
    expect(reads).toEqual({ text: 1, seed: 1, output: 1, timeout: 0, signal: 0 });
    expect(api.fetch).toHaveBeenCalledTimes(0);
  });
});

describe("order against other argument errors (row 3)", () => {
  it("an aborted signal does not win", async () => {
    const api = createMockApi();
    const client = newClient(api);
    await expectTextError(() => client.detect({ text: 42 as any, signal: AbortSignal.abort() }));
    expect(api.fetch).toHaveBeenCalledTimes(0);
  });

  it("timeout: 0 does not win", async () => {
    const api = createMockApi();
    const client = newClient(api);
    await expectTextError(() => client.detect({ text: 42 as any, timeout: 0 }));
    expect(api.fetch).toHaveBeenCalledTimes(0);
  });
});

describe("protect (row 4)", () => {
  it.each([{ name: "42", value: 42 }, { name: '{ s: "x" }', value: { s: "x" } }])("protect($name)", async ({ value }) => {
    const api = createMockApi();
    const client = newClient(api);
    await expectTextError(() => client.protect(value as any));
    expect(api.fetch).toHaveBeenCalledTimes(0);
  });
});

type ContentRow = {
  name: string;
  params: DetectParams;
  status: number;
  code: string;
  message: string;
  cls: new (...a: any[]) => Error;
};

const CONTENT_ROWS: ContentRow[] = [
  { name: "empty text", params: { text: "" }, status: 400, code: "invalid_text", message: "The text is empty or contains only whitespace.", cls: InvalidTextError },
  { name: "whitespace text", params: { text: " " }, status: 400, code: "invalid_text", message: "The text is empty or contains only whitespace.", cls: InvalidTextError },
  { name: "newline-tab text", params: { text: "\n\t" }, status: 400, code: "invalid_text", message: "The text is empty or contains only whitespace.", cls: InvalidTextError },
  { name: "2,000,000 characters", params: { text: "a".repeat(2_000_000) }, status: 413, code: "text_too_long", message: "The text is too long.", cls: TextTooLongError },
  { name: "lone surrogate", params: { text: "\uD800x" }, status: 400, code: "invalid_request", message: "The request body is not valid.", cls: InvalidRequestError },
  { name: "51 exclude entries", params: { text: "x", exclude: EXCLUDE_51 }, status: 400, code: "invalid_request", message: '"exclude" takes at most 50 entries.', cls: InvalidRequestError },
  { name: "unknown category", params: { text: "x", exclude: ["not.a.category"] }, status: 400, code: "unknown_category", message: "Unknown category.", cls: UnknownCategoryError },
  { name: "non-array exclude", params: { text: "x", exclude: "person.name" as any }, status: 400, code: "invalid_request", message: "The request body is not valid.", cls: InvalidRequestError },
  { name: "seed without output", params: { text: "x", seed: "s1" }, status: 400, code: "invalid_request", message: '"seed" and "locale" are only valid with "output": "replace".', cls: InvalidRequestError },
  { name: "seed with placeholders", params: { text: "x", seed: "s1", output: "placeholders" }, status: 400, code: "invalid_request", message: '"seed" and "locale" are only valid with "output": "replace".', cls: InvalidRequestError },
  { name: "locale xx with replace", params: { text: "x", locale: "xx", output: "replace" }, status: 400, code: "invalid_request", message: '"locale" must be "auto" or one of en, pt, fr, es, de, it, nl (a region such as pt-BR is accepted).', cls: InvalidRequestError },
  { name: "output other", params: { text: "x", output: "other" as any }, status: 400, code: "invalid_request", message: '"output" must be "detections", "placeholders" or "replace".', cls: InvalidRequestError },
  { name: "unknown model", params: { text: "x", model: "protect-v9" }, status: 400, code: "unknown_model", message: "Unknown model.", cls: UnknownModelError },
  { name: "empty model", params: { text: "x", model: "" }, status: 400, code: "invalid_request", message: "The request body is not valid.", cls: InvalidRequestError },
];

describe("R-12 content is sent and the API's typed error comes back (row 5)", () => {
  it.each(CONTENT_ROWS)("$name", async ({ params, status, code, message, cls }) => {
    const api = createMockApi(apiErr(status, code, message));
    const client = newClient(api);
    const err = (await expectSdkError(() => client.detect(params as any), cls)) as any;
    expect(err.code).toBe(code);
    expect(err.status).toBe(status);
    expect(err.requestId).toBe(REQUEST_ID);
    expect(api.requests).toHaveLength(1);
    const body = JSON.parse(api.requests[0]!.bodyText);
    expect(body.text).toBe(params.text);
    if (params.text.length === 2_000_000) expect(body.text.length).toBe(2_000_000);
    if (params.text === "\uD800x") expect(api.requests[0]!.bodyText).toContain("\\ud800");
    for (const key of ["exclude", "seed", "locale", "output"] as const) {
      if (params[key] !== undefined) expect(body[key]).toEqual(params[key]);
      else expect(key in body).toBe(false);
    }
    expect(body.model).toBe(params.model ?? "protect-v1");
  });
});

describe("the API decides: the same inputs answered 200 resolve (row 6)", () => {
  async function run(params: DetectParams, response: unknown) {
    const api = createMockApi(json(200, response));
    const result: any = await newClient(api).detect(params as any);
    expect(api.requests).toHaveLength(1);
    const body = JSON.parse(api.requests[0]!.bodyText);
    expect(body.text).toBe(params.text);
    for (const key of ["exclude", "seed", "locale", "output"] as const) {
      if (params[key] !== undefined) expect(body[key]).toEqual(params[key]);
    }
    return result;
  }

  it("6a empty text", async () => {
    const result = await run({ text: "" }, { ...SAMPLE_DETECT_RESPONSE, detections: [] });
    expect(result.detections).toEqual([]);
    expect(result.requestId).toBe(SAMPLE_DETECT_RESPONSE.request_id);
  });

  it("6b 51 exclude entries", async () => {
    const result = await run({ text: FIXTURE_TEXT, exclude: EXCLUDE_51 }, SAMPLE_DETECT_RESPONSE);
    expect(result.detections[0].start).toBe(0);
    expect(result.detections[0].end).toBe(4);
    expect(FIXTURE_TEXT.slice(0, 4)).toBe("José");
  });

  it("6c seed without output", async () => {
    const result = await run({ text: FIXTURE_TEXT, seed: "s1" }, SAMPLE_DETECT_RESPONSE);
    expect(result.detections[0].end).toBe(4);
    expect("placeholderText" in result).toBe(false);
    expect("replacedText" in result).toBe(false);
  });

  it("6d seed with placeholders", async () => {
    const result = await run({ text: FIXTURE_TEXT, seed: "s1", output: "placeholders" }, SAMPLE_PLACEHOLDERS_RESPONSE);
    expect(result.placeholderText).toBe(SAMPLE_PLACEHOLDERS_RESPONSE.placeholder_text);
    expect(result.placeholders).toHaveLength(SAMPLE_PLACEHOLDERS_RESPONSE.placeholders.length);
    expect(result.placeholders[0].placeholder).toBe("[PERSON_1]");
  });

  it("6e unknown locale with replace", async () => {
    const result = await run({ text: FIXTURE_TEXT, locale: "xx", output: "replace" }, SAMPLE_REPLACE_RESPONSE);
    expect(result.replacedText).toBe(SAMPLE_REPLACE_RESPONSE.replaced_text);
    expect(result.replacements).toHaveLength(1);
    expect(result.replacements[0].value).toBe("Ana");
  });
});

describe("platform rows, not TS-12's (row 7)", () => {
  it("exclude: [1n] gives a TypeError without the value", async () => {
    const api = createMockApi();
    const client = newClient(api);
    const err = await expectSdkError(() => client.detect({ text: "x", exclude: [1n] as any }), TypeError);
    expect(err.constructor).toBe(TypeError);
    expect(err.message).not.toContain("1");
    expect(api.fetch).toHaveBeenCalledTimes(0);
  });

  it.each([{ name: "undefined", value: undefined }, { name: "null", value: null }])(
    "detect($name) gives a TypeError",
    async ({ value }) => {
      const api = createMockApi();
      const client = newClient(api);
      const err = await expectSdkError(() => client.detect(value as any), TypeError);
      expect(err.constructor).toBe(TypeError);
      expect(api.fetch).toHaveBeenCalledTimes(0);
    },
  );
});

describe("types (row 8)", () => {
  it("compile-time rows", () => {
    const client = new OpamiProtect({ apiKey: "opk_test" });
    const never = () => {
      // @ts-expect-error text must be a string
      client.detect({ text: 42 });
      // @ts-expect-error text is required
      client.detect({});
      void client.detect({ text: "" });
      void client.detect({ text: "x", exclude: Array(51).fill("a") });
      void client.detect({ text: "x", seed: "s" });
      void client.detect({ text: "x", locale: "xx" });
    };
    expectTypeOf(never).toBeFunction();
  });
});
