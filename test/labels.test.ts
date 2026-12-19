// The `labels` option of detect() and protect(): the table goes in the body, no Idempotency-Key goes with it, the
// updated table comes back on the result, and the argument errors throw before any request. Fake fetch, no network.
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  APIError,
  InvalidRequestError,
  OpamiProtectError,
  RateLimitedError,
  restore,
  type LabelEntry,
  type LabelTable,
  type PlaceholdersDetectResult,
  type ProtectResult,
} from "../src/index.js";
import {
  LABELS_IDEMPOTENCY_KEY_MESSAGE,
  LABELS_OUTPUT_MESSAGE,
  LABELS_TYPE_MESSAGE,
} from "../src/detect-request.js";
import { NO_LABELS_MESSAGE } from "../src/detect-response.js";
import { expectSdkError } from "./helpers/leak-scan.js";
import { bodyOf, failure, json, labelsApi } from "./helpers/labels-api.js";
import { clientWith, TEST_KEY } from "./helpers/mock-api.js";

const MARTA: LabelEntry = { placeholder: "[PERSON_1]", text: "Marta Silva", type: "person.name.full" };
const TABLE: LabelTable = { language: "en", entries: [MARTA] };

describe("detect() with labels", () => {
  it("sends the table as given, after the other fields, and no Idempotency-Key", async () => {
    const api = labelsApi({ names: ["Marta Silva"] });
    const client = clientWith(api);
    await client.detect({ text: "Marta Silva called.", output: "placeholders", labels: TABLE });
    const request = api.requests[0]!;
    expect(Object.keys(JSON.parse(request.bodyText))).toEqual(["model", "text", "output", "labels"]);
    expect(bodyOf(request).labels).toEqual(TABLE);
    expect(request.headers.has("idempotency-key")).toBe(false);
  });

  it("starts a table with {} and sends it as an empty object", async () => {
    const api = labelsApi({ names: ["Marta Silva"] });
    await clientWith(api).detect({ text: "Marta Silva called.", output: "placeholders", labels: {} });
    expect(JSON.parse(api.requests[0]!.bodyText).labels).toEqual({});
  });

  it("still sends a random Idempotency-Key, and no labels, without a table", async () => {
    const api = labelsApi({ names: ["Marta Silva"] });
    const client = clientWith(api);
    await client.detect({ text: "Marta Silva called.", output: "placeholders" });
    await client.detect({ text: "Marta Silva called.", output: "placeholders", labels: null as unknown as LabelTable });
    for (const r of api.requests) {
      expect(r.headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
      expect(JSON.parse(r.bodyText)).not.toHaveProperty("labels");
    }
  });

  it("drops a default idempotency-key header too, because the API refuses both together", async () => {
    const api = labelsApi({ names: [] });
    const client = clientWith(api, { defaultHeaders: { "Idempotency-Key": "from-defaults" } });
    await client.detect({ text: "Hello there", output: "placeholders", labels: {} });
    expect(api.requests[0]!.headers.has("idempotency-key")).toBe(false);
  });

  it("exposes the updated table on the result: your entries in order, then the new ones", async () => {
    const api = labelsApi({ names: ["Marta Silva", "Rui Costa"] });
    const result = await clientWith(api).detect({
      text: "Marta Silva wrote to Rui Costa.",
      output: "placeholders",
      labels: TABLE,
    });
    expect(result.placeholderText).toBe("[PERSON_1] wrote to [PERSON_2].");
    expect(result.labels).toEqual({
      language: "en",
      entries: [MARTA, { placeholder: "[PERSON_2]", text: "Rui Costa", type: "person.name.full" }],
    });
  });

  it("keeps the order of entries and several entries of one placeholder, and drops unknown keys", async () => {
    const wire = {
      language: "en",
      entries: [
        { placeholder: "[PERSON_1]", text: "Marta Silva", type: "person.name.full", extra: 1 },
        { placeholder: "[PERSON_1]", text: "Marta" },
      ],
      extra: true,
    };
    const api = labelsApi({
      names: [],
      override: () =>
        json({
          request_id: "r",
          model: "protect-v1",
          detections: [],
          usage: { characters: 1, cost_eur: "0.00000100" },
          placeholder_text: "x",
          placeholders: [],
          labels: wire,
        }),
    });
    const result = await clientWith(api).detect({ text: "x", output: "placeholders", labels: {} });
    expect(result.labels).toEqual({
      language: "en",
      entries: [{ placeholder: "[PERSON_1]", text: "Marta Silva", type: "person.name.full" }, { placeholder: "[PERSON_1]", text: "Marta" }],
    });
  });

  it("has no labels on the result when none were sent", async () => {
    const api = labelsApi({ names: [] });
    const result = await clientWith(api).detect({ text: "Hello", output: "placeholders" });
    expect(result).not.toHaveProperty("labels");
  });

  it("throws when a table was sent and the response has none, saying the call may have run", async () => {
    const api = labelsApi({ names: [], omitLabels: true });
    const err = await expectSdkError(
      clientWith(api, { maxRetries: 0 }).detect({ text: "Hello", output: "placeholders", labels: {} }),
      OpamiProtectError,
    );
    expect(err.message).toBe(NO_LABELS_MESSAGE);
    expect(err.mayHaveRun).toBe(true);
  });

  it("types the table on the result", async () => {
    const api = labelsApi({ names: [] });
    const result = await clientWith(api).detect({ text: "Hello", output: "placeholders", labels: {} });
    expectTypeOf(result).toEqualTypeOf<PlaceholdersDetectResult>();
    expectTypeOf(result.labels).toEqualTypeOf<LabelTable | undefined>();
  });
});

describe("argument errors before any request", () => {
  const rows: Array<[string, Record<string, unknown>, string]> = [
    ["no output", { labels: {} }, LABELS_OUTPUT_MESSAGE],
    ["output detections", { output: "detections", labels: {} }, LABELS_OUTPUT_MESSAGE],
    ["output replace", { output: "replace", labels: TABLE }, LABELS_OUTPUT_MESSAGE],
    ["an idempotency key", { output: "placeholders", labels: {}, idempotencyKey: "order-1" }, LABELS_IDEMPOTENCY_KEY_MESSAGE],
    ["a table that is an array", { output: "placeholders", labels: [] }, LABELS_TYPE_MESSAGE],
    ["a table that is a string", { output: "placeholders", labels: "[PERSON_1]" }, LABELS_TYPE_MESSAGE],
  ];

  it.each(rows)("detect: %s", async (_name, params, message) => {
    const api = labelsApi({ names: [] });
    const err = await expectSdkError(
      clientWith(api).detect({ text: "Marta Silva called.", ...params } as never),
      OpamiProtectError,
      ["Marta Silva", "order-1"],
    );
    expect(err.message).toBe(message);
    expect(err.mayHaveRun).toBe(false);
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it("protect: labels together with an idempotency key", async () => {
    const api = labelsApi({ names: [] });
    const err = await expectSdkError(
      clientWith(api).protect("Marta Silva called.", { labels: {}, idempotencyKey: "order-1" }),
      OpamiProtectError,
    );
    expect(err.message).toBe(LABELS_IDEMPOTENCY_KEY_MESSAGE);
    expect(api.fetch).not.toHaveBeenCalled();
  });
});

describe("protect() with labels", () => {
  it("sends the table, with output placeholders, and returns the updated one", async () => {
    const api = labelsApi({ names: ["Marta Silva", "Rui Costa"] });
    const result: ProtectResult = await clientWith(api).protect("Marta Silva wrote to Rui Costa.", { labels: TABLE });
    expect(bodyOf(api.requests[0]!).output).toBe("placeholders");
    expect(bodyOf(api.requests[0]!).labels).toEqual(TABLE);
    expect(result.text).toBe("[PERSON_1] wrote to [PERSON_2].");
    expect(result.labels?.entries).toHaveLength(2);
    expect(result.restore("[PERSON_2] replied")).toBe("Rui Costa replied");
  });

  it("has no labels on the result without a table", async () => {
    const api = labelsApi({ names: [] });
    const result = await clientWith(api).protect("Hello");
    expect(result.labels).toBeUndefined();
    expect(Object.keys(result)).not.toContain("labels");
  });
});

describe("errors and retries with labels", () => {
  it("retries a 429 with Retry-After and sends the same body, still without a key", async () => {
    // the first answer is a 429, the second the normal one
    let first = true;
    const api2 = labelsApi({
      names: ["Marta Silva"],
      override: () => {
        if (first) {
          first = false;
          return failure(429, "rate_limited", { retryAfter: 0 });
        }
        return undefined;
      },
    });
    const result = await clientWith(api2).detect({ text: "Marta Silva called.", output: "placeholders", labels: TABLE });
    expect(api2.requests).toHaveLength(2);
    expect(api2.requests[1]!.bodyText).toBe(api2.requests[0]!.bodyText);
    for (const r of api2.requests) expect(r.headers.has("idempotency-key")).toBe(false);
    expect(result.labels?.entries?.[0]).toEqual(MARTA);
  });

  it.each([
    [408, "request_timeout"],
    [503, "service_unavailable"],
    [503, "access_check_unavailable"],
  ])("with labels, a %i %s makes one request and is thrown, not replayed", async (status, code) => {
    const api = labelsApi({ names: [], override: () => failure(status, code, { retryAfter: 0 }) });
    const err = await expectSdkError(
      clientWith(api).detect({ text: "Marta Silva called.", output: "placeholders", labels: TABLE }),
      APIError,
      ["Marta Silva"],
    );
    expect(err.status).toBe(status);
    expect(api.requests).toHaveLength(1);
  });

  it.each([
    [408, "request_timeout"],
    [503, "service_unavailable"],
  ])("without labels, a %i %s is still retried with the same key", async (status, code) => {
    let first = true;
    const api = labelsApi({
      names: [],
      override: () => {
        if (!first) return undefined;
        first = false;
        return failure(status, code, { retryAfter: 0 });
      },
    });
    await clientWith(api).detect({ text: "Hello there", output: "placeholders" });
    expect(api.requests).toHaveLength(2);
    expect(api.requests[1]!.headers.get("idempotency-key")).toBe(api.requests[0]!.headers.get("idempotency-key"));
  });

  it("with labels, a connection that failed before the request was sent is retried", async () => {
    let first = true;
    const api = labelsApi({
      names: [],
      override: () => {
        if (!first) return undefined;
        first = false;
        throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("dns"), { code: "ENOTFOUND" }) });
      },
    });
    await clientWith(api).detect({ text: "Hello there", output: "placeholders", labels: {} });
    expect(api.requests).toHaveLength(2);
  });

  it("throws a 400 invalid_request as InvalidRequestError, with no label text in it", async () => {
    const api = labelsApi({
      names: [],
      override: () => failure(400, "invalid_request", { message: "labels: bad entry Marta Silva" }),
    });
    const err = await expectSdkError(
      clientWith(api, { maxRetries: 0 }).detect({ text: "Hello there", output: "placeholders", labels: TABLE }),
      InvalidRequestError,
      ["Marta Silva", TEST_KEY],
    );
    expect(err).toBeInstanceOf(InvalidRequestError);
  });

  it("does not hide a 429 once retries are used up", async () => {
    const api = labelsApi({ names: [], override: () => failure(429, "rate_limited", { retryAfter: 0 }) });
    await expectSdkError(
      clientWith(api, { maxRetries: 0 }).detect({ text: "Hello", output: "placeholders", labels: {} }),
      RateLimitedError,
    );
  });
});

describe("restore() with a label table", () => {
  const table: LabelTable = {
    language: "en",
    entries: [
      { placeholder: "[PERSON_1]", text: "Marta Silva" },
      { placeholder: "[PERSON_1]", text: "Marta" },
      { placeholder: "[PERSON_2]", text: "Rui Costa" },
    ],
  };

  it("uses the first entry of each placeholder", () => {
    expect(restore("[PERSON_1] met [PERSON_2]. [PERSON_1] left.", table)).toBe("Marta Silva met Rui Costa. Marta Silva left.");
  });

  it("leaves a placeholder that is not in the table, and never matches inside [PERSON_10]", () => {
    expect(restore("[PERSON_3] and [PERSON_10] and [PERSON_1]", table)).toBe("[PERSON_3] and [PERSON_10] and Marta Silva");
  });

  it("is a plain pass when the table is empty or {}", () => {
    expect(restore("[PERSON_1]", {})).toBe("[PERSON_1]");
    expect(restore("[PERSON_1]", { entries: [] })).toBe("[PERSON_1]");
  });

  it("still takes a placeholders list", () => {
    expect(restore("[PERSON_1]", [{ placeholder: "[PERSON_1]", text: "Ana" }])).toBe("Ana");
  });

  it("does not scan a restored value again", () => {
    expect(restore("[A_1]", { entries: [{ placeholder: "[A_1]", text: "[B_1]" }, { placeholder: "[B_1]", text: "x" }] })).toBe("[B_1]");
  });

  it("throws a TypeError for a bad shape, without the text", async () => {
    const err = await expectSdkError(() => restore("secret", "nope" as never), TypeError, ["secret"]);
    expect(err.message).toBe("restore: placeholders must be an array or a label table");
    await expectSdkError(() => restore("secret", { entries: "nope" } as never), TypeError, ["secret"]);
    await expectSdkError(() => restore("secret", null as never), TypeError, ["secret"]);
    const entry = await expectSdkError(() => restore("secret", { entries: [{ placeholder: "[A_1]" }] } as never), TypeError, ["secret"]);
    expect(entry.message).toBe("restore: placeholders[0] must have string placeholder and text");
  });
});
