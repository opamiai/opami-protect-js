// TS-15 / R-15 at run time: the mode fields through the client, the output-fields guard, and the single
// read of params.output. No network: every client uses the mock API's fetch.
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpamiProtectError, type DetectParams } from "../src/index.js";
import { buildDetectBody } from "../src/detect-request.js";
import {
  assertOutputFields,
  mapDetectResponse,
  NO_PLACEHOLDERS_MESSAGE,
  NO_REPLACEMENTS_MESSAGE,
} from "../src/detect-response.js";
import { PROTECT_NO_PLACEHOLDERS_MESSAGE } from "../src/protect.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import {
  clientWith,
  createMockApi,
  SAMPLE_DETECT_RESPONSE,
  SAMPLE_PLACEHOLDERS_RESPONSE,
  SAMPLE_REPLACE_RESPONSE,
  TEST_KEY,
} from "./helpers/mock-api.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** The fixtures' text: José at 0–4, so T-19's bounds check never fails these rows. */
const TEXT = "José Silva, Lisboa";

function json(body: unknown): () => Response {
  return () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

/** R-14's mapped `SAMPLE_DETECT_RESPONSE`. */
const BASE = {
  requestId: "req_test",
  model: "protect-v1",
  detections: [
    {
      text: "José",
      type: "person.name.first",
      start: 0,
      end: 4,
      codePointStart: 0,
      codePointEnd: 4,
      entityId: "person.name#1",
      score: 0.9731,
    },
  ],
  usage: { characters: 18, costEur: "0.00001800" },
  modelMs: 12,
};
const BASE_KEYS = ["requestId", "model", "detections", "usage", "modelMs"];

describe("mode fields through the client", () => {
  it("1. output \"placeholders\": placeholderText and placeholders", async () => {
    const api = createMockApi(json(SAMPLE_PLACEHOLDERS_RESPONSE));
    const result = await clientWith(api).detect({ text: TEXT, output: "placeholders" });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.bodyText).toContain('"output":"placeholders"');
    expect(result).toStrictEqual({
      ...BASE,
      placeholderText: "[PERSON_1] Silva, Lisboa",
      placeholders: [
        { placeholder: "[PERSON_1]", entityId: "person.name#1", type: "person.name.first", text: "José" },
      ],
    });
    expect(Object.keys(result)).toEqual([...BASE_KEYS, "placeholderText", "placeholders"]);
    expect(Object.keys(result.placeholders[0]!)).toEqual(["placeholder", "entityId", "type", "text"]);
  });

  it("2. output \"replace\": replacedText and replacements", async () => {
    const api = createMockApi(json(SAMPLE_REPLACE_RESPONSE));
    const result = await clientWith(api).detect({ text: TEXT, output: "replace" });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.bodyText).toContain('"output":"replace"');
    expect(result).toStrictEqual({
      ...BASE,
      replacedText: "Ana Silva, Lisboa",
      replacements: [{ start: 0, end: 4, codePointStart: 0, codePointEnd: 4, type: "person.name.first", value: "Ana" }],
    });
    expect(Object.keys(result)).toEqual([...BASE_KEYS, "replacedText", "replacements"]);
    expect(Object.keys(result.replacements[0]!)).toEqual([
      "start",
      "end",
      "codePointStart",
      "codePointEnd",
      "type",
      "value",
    ]);
  });

  it("3. default output: exactly the base keys", async () => {
    const api = createMockApi(json(SAMPLE_DETECT_RESPONSE));
    const result = await clientWith(api).detect({ text: TEXT });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.bodyText).not.toContain('"output"');
    expect(result).toStrictEqual(BASE);
    expect(Object.keys(result)).toEqual(BASE_KEYS);
  });
});

describe("4. the output-fields guard", () => {
  const rows: [string, "placeholders" | "replace", unknown, string][] = [
    ["placeholders, no mode keys", "placeholders", SAMPLE_DETECT_RESPONSE, NO_PLACEHOLDERS_MESSAGE],
    [
      "placeholders, both null",
      "placeholders",
      { ...SAMPLE_DETECT_RESPONSE, placeholder_text: null, placeholders: null },
      NO_PLACEHOLDERS_MESSAGE,
    ],
    ["placeholders, only the replace pair", "placeholders", SAMPLE_REPLACE_RESPONSE, NO_PLACEHOLDERS_MESSAGE],
    ["replace, no mode keys", "replace", SAMPLE_DETECT_RESPONSE, NO_REPLACEMENTS_MESSAGE],
    ["replace, only the placeholder pair", "replace", SAMPLE_PLACEHOLDERS_RESPONSE, NO_REPLACEMENTS_MESSAGE],
  ];

  it.each(rows)("%s", async (_name, output, body, message) => {
    const api = createMockApi(json(body));
    const err = await expectSdkError(clientWith(api).detect({ text: TEXT, output }), OpamiProtectError, [
      "José",
      TEST_KEY,
    ]);
    expect(err.message).toBe(message);
    expect(err.constructor).toBe(OpamiProtectError);
    expect(err.mayHaveRun).toBe(true);
    expect(err.cause).toBeUndefined();
    expect(api.requests).toHaveLength(1);
  });

  it("the messages are TS-15's exact strings, and protect() shares the placeholders one", () => {
    expect(NO_PLACEHOLDERS_MESSAGE).toBe(
      "The API response did not include placeholder text. The call ran and may have been billed.",
    );
    expect(NO_REPLACEMENTS_MESSAGE).toBe(
      "The API response did not include replaced text. The call ran and may have been billed.",
    );
    expect(PROTECT_NO_PLACEHOLDERS_MESSAGE).toBe(NO_PLACEHOLDERS_MESSAGE);
  });
});

describe("5. default output with mode fields present", () => {
  it.each([
    ["default", {}],
    ["detections", { output: "detections" as const }],
    ["undefined", { output: undefined }],
  ])("%s output resolves and keeps the extra fields at run time", async (_name, extra) => {
    const api = createMockApi(json(SAMPLE_PLACEHOLDERS_RESPONSE));
    const result = await clientWith(api).detect({ text: TEXT, ...extra });
    expect(api.requests).toHaveLength(1);
    expect(Object.keys(result)).toEqual([...BASE_KEYS, "placeholderText", "placeholders"]);
  });

  it("JS null output resolves", async () => {
    const api = createMockApi(json(SAMPLE_REPLACE_RESPONSE));
    const result = await clientWith(api).detect({ text: TEXT, output: null } as unknown as DetectParams);
    expect(api.requests[0]!.bodyText).not.toContain('"output"');
    expect(result.requestId).toBe("req_test");
  });
});

describe("6. params.output is read once", () => {
  function getterParams(value: string) {
    const reads = { n: 0 };
    const params = {
      text: TEXT,
      get output() {
        reads.n++;
        return value;
      },
    } as DetectParams;
    return { params, reads };
  }

  it("detect() reads the output getter once, and the body and the guard see that value", async () => {
    const { params, reads } = getterParams("placeholders");
    const api = createMockApi(json(SAMPLE_PLACEHOLDERS_RESPONSE));
    const result = await clientWith(api).detect(params);
    expect(reads.n).toBe(1);
    expect(api.requests[0]!.bodyText).toContain('"output":"placeholders"');
    expect(Object.keys(result)).toEqual([...BASE_KEYS, "placeholderText", "placeholders"]);
  });

  it("buildDetectBody never reads params.output and sends its output argument", () => {
    const { params, reads } = getterParams("placeholders");
    const body = buildDetectBody(params, "Hi José", undefined, "replace");
    expect(reads.n).toBe(0);
    expect(body).toContain('"output":"replace"');
    expect(body).not.toContain('"placeholders"');
  });
});

describe("7. assertOutputFields unit rows", () => {
  it.each([
    ["undefined", undefined],
    ["null", null],
    ["detections", "detections"],
    ["other", "other"],
  ])("%s with a base result: no-op, same keys", (_name, output) => {
    const result = mapDetectResponse(SAMPLE_DETECT_RESPONSE);
    const before = Reflect.ownKeys(result);
    assertOutputFields(result, output);
    expect(Reflect.ownKeys(result)).toEqual(before);
    expect(result).toStrictEqual(BASE);
  });

  it.each([
    ["placeholders", SAMPLE_PLACEHOLDERS_RESPONSE],
    ["replace", SAMPLE_REPLACE_RESPONSE],
  ])("%s with its pair: passes, same keys", (output, body) => {
    const result = mapDetectResponse(body);
    const before = Reflect.ownKeys(result);
    assertOutputFields(result, output);
    expect(Reflect.ownKeys(result)).toEqual(before);
  });
});
