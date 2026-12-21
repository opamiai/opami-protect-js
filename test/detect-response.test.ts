import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { mapDetectResponse, sumModelMs } from "../src/detect-response.js";
import { APIConnectionError, OpamiProtectError } from "../src/index.js";
import type { DetectResult, Detection, DetectUsage, Placeholder, Replacement } from "../src/index.js";
import { clientWith, createMockApi, SAMPLE_DETECT_RESPONSE, TEST_KEY } from "./helpers/mock-api.js";
import { expectSdkError } from "./helpers/leak-scan.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** R-14: the API README sample, mapped. */
const R14_RESULT = {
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

const RESULT_KEYS = ["requestId", "model", "detections", "usage", "modelMs"];
const DETECTION_KEYS = ["text", "type", "start", "end", "codePointStart", "codePointEnd", "entityId", "score"];

/** A fresh deep copy of the wire sample, to change per test. */
function wire(): Record<string, any> {
  return structuredClone(SAMPLE_DETECT_RESPONSE) as Record<string, any>;
}

function with200(bodyText: string) {
  return createMockApi(() => new Response(bodyText, { status: 200, headers: { "content-type": "application/json" } }));
}

const SECRETS = ["José", TEST_KEY];

describe("R-14 through the client", () => {
  it("maps the README sample to the camelCase result", async () => {
    const result = await clientWith(createMockApi()).detect({ text: "José Silva, Lisboa" });
    expect(result).toStrictEqual(R14_RESULT);
    expect(Object.keys(result)).toEqual(RESULT_KEYS);
    expect(Object.keys(result.detections[0]!)).toEqual(DETECTION_KEYS);
    expect(Object.keys(result.usage)).toEqual(["characters", "costEur"]);
    expect(typeof result.usage.costEur).toBe("string");
    expect(result.usage.costEur).toBe("0.00001800");
  });
});

describe("mapDetectResponse", () => {
  it("maps the sample", () => {
    expect(mapDetectResponse(wire())).toStrictEqual(R14_RESULT);
  });

  it("drops extras at the top level, in a detection and in usage", () => {
    const w = wire();
    w.new_field = { nested: 1 };
    w.detections[0].band = "high";
    w.usage.currency = "USD";
    const result = mapDetectResponse(w);
    expect(result).toStrictEqual(R14_RESULT);
    const json = JSON.stringify(result);
    expect(json.includes("new_field")).toBe(false);
    expect(json.includes("band")).toBe(false);
    expect(json.includes("currency")).toBe(false);
  });

  it("ignores a wire key named __proto__", () => {
    const w = JSON.parse(
      '{"request_id":"req_test","model":"protect-v1","detections":[],"usage":{"characters":0,"cost_eur":"0"},"__proto__":{"polluted":true}}',
    );
    const result = mapDetectResponse(w);
    expect(result).toStrictEqual({ requestId: "req_test", model: "protect-v1", detections: [], usage: { characters: 0, costEur: "0" }, modelMs: null });
    expect("polluted" in result).toBe(false);
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });

  it("maps placeholder_text and placeholders, dropping extras", () => {
    const w = wire();
    w.placeholder_text = "[NAME_1] Silva, Lisboa";
    w.placeholders = [
      { placeholder: "[NAME_1]", entity_id: "person.name#1", type: "person.name.first", text: "José", foo: "bar" },
    ];
    const result = mapDetectResponse(w);
    expect(result).toStrictEqual({
      ...R14_RESULT,
      placeholderText: "[NAME_1] Silva, Lisboa",
      placeholders: [{ placeholder: "[NAME_1]", entityId: "person.name#1", type: "person.name.first", text: "José" }],
    });
    expect(Object.keys(result)).toEqual([...RESULT_KEYS, "placeholderText", "placeholders"]);
    expect(Object.keys(result.placeholders![0]!)).toEqual(["placeholder", "entityId", "type", "text"]);
    expect(JSON.stringify(result).includes("foo")).toBe(false);
  });

  it("maps replaced_text and replacements, dropping extras", () => {
    const w = wire();
    w.replaced_text = "Ana Silva, Lisboa";
    w.replacements = [{ start: 0, end: 3, type: "person.name.first", value: "Ana", foo: "bar" }];
    const result = mapDetectResponse(w);
    expect(result).toStrictEqual({
      ...R14_RESULT,
      replacedText: "Ana Silva, Lisboa",
      replacements: [{ start: 0, end: 3, codePointStart: 0, codePointEnd: 3, type: "person.name.first", value: "Ana" }],
    });
    expect(Object.keys(result)).toEqual([...RESULT_KEYS, "replacedText", "replacements"]);
    expect(Object.keys(result.replacements![0]!)).toEqual(["start", "end", "codePointStart", "codePointEnd", "type", "value"]);
    expect(JSON.stringify(result).includes("foo")).toBe(false);
  });

  it("creates no mode keys for null or absent mode fields", () => {
    const w = wire();
    w.placeholder_text = null;
    w.replaced_text = null;
    w.replacements = null;
    const result = mapDetectResponse(w);
    expect(result).toStrictEqual(R14_RESULT);
    expect(Object.keys(result)).toEqual(RESULT_KEYS);
    expect("placeholderText" in result).toBe(false);
    expect("placeholders" in result).toBe(false);
    expect("replacedText" in result).toBe(false);
    expect("replacements" in result).toBe(false);
    expect(Object.keys(mapDetectResponse(wire()))).toEqual(RESULT_KEYS);
  });

  it("maps empty detections", () => {
    const w = wire();
    w.detections = [];
    expect(mapDetectResponse(w).detections).toStrictEqual([]);
  });

  it('keeps type "unknown"', () => {
    const w = wire();
    w.detections[0].type = "unknown";
    expect(mapDetectResponse(w).detections[0]!.type).toBe("unknown");
  });

  it("shares no object with the input", () => {
    const w = wire();
    w.placeholder_text = "[NAME_1]";
    w.placeholders = [{ placeholder: "[NAME_1]", entity_id: "e", type: "t", text: "José" }];
    w.replaced_text = "Ana";
    w.replacements = [{ start: 0, end: 3, type: "t", value: "Ana" }];
    const result = mapDetectResponse(w);
    expect(result).not.toBe(w);
    expect(result.detections).not.toBe(w.detections);
    expect(result.detections[0]).not.toBe(w.detections[0]);
    expect(result.usage).not.toBe(w.usage);
    expect(result.placeholders).not.toBe(w.placeholders);
    expect(result.placeholders![0]).not.toBe(w.placeholders[0]);
    expect(result.replacements).not.toBe(w.replacements);
    expect(result.replacements![0]).not.toBe(w.replacements[0]);
  });
});

/** [name, raw 200 body text, path in the message] */
function mutated(change: (w: Record<string, any>) => void): string {
  const w = wire();
  change(w);
  return JSON.stringify(w);
}

const UNREADABLE: [string, string, string][] = [
  ["body not JSON", "José Silva <html>", "body"],
  ["body null", "null", "body"],
  ["body an array", "[]", "body"],
  ["body a string", '"str"', "body"],
  ["request_id missing", mutated((w) => delete w.request_id), "request_id"],
  ["request_id a number", mutated((w) => (w.request_id = 1)), "request_id"],
  ["model missing", mutated((w) => delete w.model), "model"],
  ["detections not an array", mutated((w) => (w.detections = { 0: w.detections[0] })), "detections"],
  ["detections entry null", mutated((w) => (w.detections = [null])), "detections[0]"],
  ["detection text missing", mutated((w) => delete w.detections[0].text), "detections[0].text"],
  ["detection type null", mutated((w) => (w.detections[0].type = null)), "detections[0].type"],
  ['start "0"', mutated((w) => (w.detections[0].start = "0")), "detections[0].start"],
  ["start -1", mutated((w) => (w.detections[0].start = -1)), "detections[0].start"],
  ["start 1.5", mutated((w) => (w.detections[0].start = 1.5)), "detections[0].start"],
  ["start 2**53", mutated((w) => (w.detections[0].start = 2 ** 53)), "detections[0].start"],
  ["end missing", mutated((w) => delete w.detections[0].end), "detections[0].end"],
  ["entity_id missing", mutated((w) => delete w.detections[0].entity_id), "detections[0].entity_id"],
  ["score null", mutated((w) => (w.detections[0].score = null)), "detections[0].score"],
  ['score "0.9"', mutated((w) => (w.detections[0].score = "0.9")), "detections[0].score"],
  ["score true", mutated((w) => (w.detections[0].score = true)), "detections[0].score"],
  ["score 1.5", mutated((w) => (w.detections[0].score = 1.5)), "detections[0].score"],
  ["score -0.1", mutated((w) => (w.detections[0].score = -0.1)), "detections[0].score"],
  ["model_ms null", mutated((w) => (w.model_ms = null)), "model_ms"],
  ['model_ms "12"', mutated((w) => (w.model_ms = "12")), "model_ms"],
  ["model_ms 1.5", mutated((w) => (w.model_ms = 1.5)), "model_ms"],
  ["model_ms -1", mutated((w) => (w.model_ms = -1)), "model_ms"],
  ["second detection bad", mutated((w) => w.detections.push({ ...w.detections[0], end: "4" })), "detections[1].end"],
  ["usage not an object", mutated((w) => (w.usage = [])), "usage"],
  ["usage.characters 1.5", mutated((w) => (w.usage.characters = 1.5)), "usage.characters"],
  ["cost_eur a number", mutated((w) => (w.usage.cost_eur = 0.000018)), "usage.cost_eur"],
  ["cost_eur missing, only cost_usd", mutated((w) => { delete w.usage.cost_eur; w.usage.cost_usd = "0.00001800"; }), "usage.cost_eur"],
  ["placeholder_text without placeholders", mutated((w) => (w.placeholder_text = "[NAME_1]")), "placeholders"],
  ["placeholders without placeholder_text", mutated((w) => (w.placeholders = [])), "placeholder_text"],
  [
    "placeholder entity_id missing",
    mutated((w) => {
      w.placeholder_text = "[NAME_1]";
      w.placeholders = [{ placeholder: "[NAME_1]", type: "t", text: "José" }];
    }),
    "placeholders[0].entity_id",
  ],
  ["replaced_text without replacements", mutated((w) => (w.replaced_text = "Ana")), "replacements"],
  [
    "replacement start -1",
    mutated((w) => {
      w.replaced_text = "Ana";
      w.replacements = [{ start: -1, end: 3, type: "t", value: "Ana" }];
    }),
    "replacements[0].start",
  ],
];

describe("unreadable 2xx responses", () => {
  it.each(UNREADABLE)("%s → (%s)", async (_name, bodyText, path) => {
    const client = clientWith(with200(bodyText));
    const err = await expectSdkError(client.detect({ text: "José Silva, Lisboa" }), OpamiProtectError, SECRETS);
    expect(err.message).toBe(`The API returned a response the SDK could not read (${path}).`);
    expect(err.mayHaveRun).toBe(true);
    expect(err.cause).toBeUndefined();
    expect("cause" in err).toBe(false);
  });

  it("puts José in the not-JSON body", () => {
    expect(UNREADABLE[0]![1].includes("José")).toBe(true);
  });

  it("wraps a body read rejection into APIConnectionError (TS-24), keeping it as cause", async () => {
    const boom = new TypeError("connection dropped");
    const api = createMockApi(() => {
      const res = new Response("{}", { status: 200 });
      vi.spyOn(res, "text").mockRejectedValue(boom);
      return res;
    });
    const err = await expectSdkError(clientWith(api).detect({ text: "José" }), APIConnectionError, SECRETS);
    expect(err.mayHaveRun).toBe(true);
    expect(err.cause).toBe(boom);
  });
});

describe("types", () => {
  it("types the result", async () => {
    const result = await clientWith(createMockApi()).detect({ text: "José Silva, Lisboa" });
    expectTypeOf(result).toEqualTypeOf<DetectResult>();
    expectTypeOf(result.usage).toEqualTypeOf<DetectUsage>();
    expectTypeOf(result.usage.costEur).toEqualTypeOf<string>();
    expectTypeOf(result.detections).toEqualTypeOf<Detection[]>();
    expectTypeOf(result.detections[0]!.codePointStart).toEqualTypeOf<number>();
    // @ts-expect-error the result is camelCase only
    expect(result.request_id).toBeUndefined();
    // @ts-expect-error mode fields are not on the base result (TS-15 adds them)
    expect(result.placeholderText).toBeUndefined();
  });

  it("exports Placeholder and Replacement", () => {
    const p: Placeholder = { placeholder: "[NAME_1]", entityId: "e", type: "t", text: "José" };
    const r: Replacement = { start: 0, end: 3, codePointStart: 0, codePointEnd: 3, type: "t", value: "Ana" };
    expectTypeOf(p.entityId).toEqualTypeOf<string>();
    expectTypeOf(r.codePointEnd).toEqualTypeOf<number>();
  });
});

describe("score and model_ms", () => {
  it("passes the score and model_ms through", () => {
    const result = mapDetectResponse(wire());
    expect(result.detections[0]!.score).toBe(0.9731);
    expect(result.modelMs).toBe(12);
  });

  it("an older API without them: score 1, modelMs null", () => {
    const w = wire();
    delete w.detections[0].score;
    delete w.model_ms;
    const result = mapDetectResponse(w);
    expect(result.detections[0]!.score).toBe(1);
    expect(result.modelMs).toBeNull();
  });

  it("accepts the whole numbers 0 and 1 as scores", () => {
    for (const score of [0, 1]) {
      const w = wire();
      w.detections[0].score = score;
      expect(mapDetectResponse(w).detections[0]!.score).toBe(score);
    }
  });

  it("sums the model time of several calls, or null if one did not report it", () => {
    expect(sumModelMs([{ modelMs: 12 }, { modelMs: 30 }])).toBe(42);
    expect(sumModelMs([])).toBe(0);
    expect(sumModelMs([{ modelMs: 12 }, { modelMs: null }])).toBeNull();
  });
});
