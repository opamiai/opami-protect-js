import { afterEach, describe, expect, it, vi } from "vitest";
import { OpamiProtect, OpamiProtectError, RateLimitedError, restore } from "../src/index.js";
import { mapDetectResponse } from "../src/detect-response.js";
import type { ProtectOptions } from "../src/index.js";
import { PROTECT_NO_PLACEHOLDERS_MESSAGE, toProtectDetectParams } from "../src/protect.js";
import { clientWith, createMockApi, SAMPLE_DETECT_RESPONSE } from "./helpers/mock-api.js";
import { createAbortAwareFetch } from "./helpers/abort-fetch.js";
import { expectSdkError, TEST_API_KEY } from "./helpers/leak-scan.js";

const CUSTOMER_TEXT = "SECRET-TEXT"; // T-18 exports this from leak-scan.ts

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const PROTECT_RESPONSE = {
  request_id: "req_protect",
  model: "protect-v1",
  detections: [{ text: "José", type: "person.name.first", start: 11, end: 15, entity_id: "person.name#1" }],
  usage: { characters: 15, cost_eur: "0.00001500" },
  placeholder_text: "Ligue para [PERSON_1]",
  placeholders: [
    { placeholder: "[PERSON_1]", entity_id: "person.name#1", type: "person.name.first", text: "José" },
  ],
};

const PROTECT_RESPONSE_ANA = {
  request_id: "req_protect_ana",
  model: "protect-v1",
  detections: [{ text: "Ana", type: "person.name.first", start: 11, end: 14, entity_id: "person.name#1" }],
  usage: { characters: 14, cost_eur: "0.00001400" },
  placeholder_text: "Ligue para [PERSON_1]",
  placeholders: [
    { placeholder: "[PERSON_1]", entity_id: "person.name#1", type: "person.name.first", text: "Ana" },
  ],
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const TEXT_JOSE = "Ligue para José";

describe("protect()", () => {
  it("1. R-20: one request, placeholders output, bound restore", async () => {
    const api = createMockApi(() => json(PROTECT_RESPONSE));
    const client = clientWith(api);
    const result = await client.protect(TEXT_JOSE, { exclude: ["contact.email"] });
    expect(api.requests).toHaveLength(1);
    const body = JSON.parse(api.requests[0]!.bodyText);
    expect(Object.keys(body)).toEqual(["model", "text", "exclude", "output"]);
    expect(body).toEqual({
      model: "protect-v1",
      text: TEXT_JOSE,
      exclude: ["contact.email"],
      output: "placeholders",
    });
    expect(result.text).toBe("Ligue para [PERSON_1]");
    expect(result.placeholders).toEqual([
      { placeholder: "[PERSON_1]", entityId: "person.name#1", type: "person.name.first", text: "José" },
    ]);
    expect(result.placeholders).toStrictEqual(mapDetectResponse(PROTECT_RESPONSE).placeholders);
    expect(result.restore("Olá [PERSON_1]")).toBe("Olá José");
    expect(result.requestId).toBe("req_protect");
    const detected = await client.detect({ text: TEXT_JOSE, output: "placeholders" });
    expect(result.usage).toStrictEqual(detected.usage);
    expect(result.detections).toStrictEqual(detected.detections);
  });

  it("2. result shape", async () => {
    const client = clientWith(createMockApi(() => json(PROTECT_RESPONSE)));
    const result = await client.protect(TEXT_JOSE);
    expect(Object.keys(result)).toEqual(["text", "placeholders", "detections", "usage", "requestId", "modelMs"]);
    const d = Object.getOwnPropertyDescriptor(result, "restore")!;
    expect(d.enumerable).toBe(false);
    expect(d.writable).toBe(false);
    expect(d.configurable).toBe(false);
    const parsed = JSON.parse(JSON.stringify(result));
    expect("restore" in parsed).toBe(false);
    expect("model" in parsed).toBe(false);
    const cloned = structuredClone(result);
    expect("restore" in cloned).toBe(false);
    const { restore: r } = result;
    expect(r("[PERSON_1]")).toBe("José");
  });

  it("3. no shared state", async () => {
    const api = createMockApi((req) =>
      json(JSON.parse(req.bodyText).text === "Ligue para Ana" ? PROTECT_RESPONSE_ANA : PROTECT_RESPONSE),
    );
    const client = clientWith(api);
    const r1 = await client.protect(TEXT_JOSE);
    const r2 = await client.protect("Ligue para Ana");
    expect(api.requests).toHaveLength(2);
    expect(r1.restore("[PERSON_1]")).toBe("José");
    expect(r2.restore("[PERSON_1]")).toBe("Ana");
    expect(r1.restore("[PERSON_1]")).toBe("José");
    expect(r1.restore).not.toBe(r2.restore);
    expect(r1.placeholders).not.toBe(r2.placeholders);
    expect(r1.requestId).toBe("req_protect");
    expect(r2.requestId).toBe("req_protect_ana");
    expect(Reflect.ownKeys(client)).toEqual([]);
  });

  it("4. bound restore equals the standalone restore", async () => {
    const client = clientWith(createMockApi(() => json(PROTECT_RESPONSE)));
    const result = await client.protect(TEXT_JOSE);
    for (const s of ["Olá [PERSON_1]", "[PERSON_1][PERSON_1]", "[PERSON_10]", ""]) {
      expect(result.restore(s)).toBe(restore(s, result.placeholders));
    }
    await expectSdkError(() => result.restore(123 as any), TypeError);
  });

  it("5. toProtectDetectParams", () => {
    const signal = new AbortController().signal;
    const exclude = ["contact.email"];
    const options = { model: "protect-v2", exclude, idempotencyKey: "order-42", signal, timeout: 5000 };
    const params = toProtectDetectParams("t", options);
    expect(params.model).toBe("protect-v2");
    expect(params.exclude).toBe(exclude);
    expect(params.idempotencyKey).toBe("order-42");
    expect(params.signal).toBe(signal);
    expect(params.timeout).toBe(5000);
    expect(params.text).toBe("t");
    expect(params.output).toBe("placeholders");
    for (const o of [undefined, null, {}]) {
      expect(toProtectDetectParams("t", o)).toStrictEqual({ text: "t", output: "placeholders" });
    }
    const js = { text: "other", output: "replace", seed: "s", locale: "pt", exclude } as any;
    const frozen = Object.freeze({ ...js });
    const p2 = toProtectDetectParams("first", frozen);
    expect(p2.text).toBe("first");
    expect(p2.output).toBe("placeholders");
    expect("seed" in p2).toBe(false);
    expect("locale" in p2).toBe(false);
    expect(frozen).toEqual(js);
  });

  it("6. pass-through on the wire", async () => {
    const api = createMockApi(() => json(PROTECT_RESPONSE));
    const client = clientWith(api);
    await client.protect(TEXT_JOSE, { model: "protect-v2", idempotencyKey: "order-42" });
    expect(api.requests[0]!.bodyText).toContain('"model":"protect-v2"');
    expect(api.requests[0]!.bodyText).toContain('"output":"placeholders"');
    expect(api.requests[0]!.headers.get("idempotency-key")).toBe("order-42");

    const api2 = createMockApi(() => json(PROTECT_RESPONSE));
    const c2 = clientWith(api2);
    await c2.protect(TEXT_JOSE);
    await c2.detect({ text: TEXT_JOSE, output: "placeholders" });
    expect(api2.requests[0]!.headers.has("idempotency-key")).toBe(
      api2.requests[1]!.headers.has("idempotency-key"),
    );
  });

  const secrets = [TEST_API_KEY, CUSTOMER_TEXT];

  describe("7. malformed 200", () => {
    const groupA: [string, unknown][] = [
      ["no mode keys", SAMPLE_DETECT_RESPONSE],
      ["both null", { ...SAMPLE_DETECT_RESPONSE, placeholder_text: null, placeholders: null }],
      ["replace pair only", { ...SAMPLE_DETECT_RESPONSE, replaced_text: "Ligue para Ana", replacements: [] }],
    ];
    it.each(groupA)("(a) %s: protect's own error", async (_n, body) => {
      const client = clientWith(createMockApi(() => json(body)));
      const err = await expectSdkError(client.protect(CUSTOMER_TEXT), OpamiProtectError, secrets);
      expect(err.constructor).toBe(OpamiProtectError);
      expect(err.message).toBe(PROTECT_NO_PLACEHOLDERS_MESSAGE);
      expect(err.mayHaveRun).toBe(true);
    });

    const groupB: [string, unknown, string][] = [
      [
        "placeholder_text: 5",
        { ...PROTECT_RESPONSE, detections: [], placeholder_text: 5 },
        "The API returned a response the SDK could not read (placeholder_text).",
      ],
      [
        "placeholders: null",
        { ...PROTECT_RESPONSE, detections: [], placeholders: null },
        "The API returned a response the SDK could not read (placeholders).",
      ],
      [
        "text null, placeholders []",
        { ...SAMPLE_DETECT_RESPONSE, placeholder_text: null, placeholders: [] },
        "The API returned a response the SDK could not read (placeholder_text).",
      ],
    ];
    it.each(groupB)("(b) %s: the unreadable error passes through", async (_n, body, message) => {
      const client = clientWith(createMockApi(() => json(body)));
      const err = await expectSdkError(client.protect(CUSTOMER_TEXT), OpamiProtectError, secrets);
      expect(err.message).toBe(message);
      expect(err.message).not.toBe(PROTECT_NO_PLACEHOLDERS_MESSAGE);
      expect(err.mayHaveRun).toBe(true);
      expect(err.cause).toBeUndefined();
      const viaDetect = await expectSdkError(
        client.detect({ text: CUSTOMER_TEXT, output: "placeholders" }),
        OpamiProtectError,
        secrets,
      );
      expect(err.constructor).toBe(viaDetect.constructor);
      expect(err.message).toBe(viaDetect.message);
      expect(err.mayHaveRun).toBe(viaDetect.mayHaveRun);
    });
  });

  it("8. API errors pass through like detect", async () => {
    const responder = () =>
      json({ error: { code: "rate_limited", message: "Slow down" } }, 429, { "retry-after": "0" });
    const client = clientWith(createMockApi(responder), { maxRetries: 0 });
    const a = await expectSdkError(client.protect(CUSTOMER_TEXT), OpamiProtectError, secrets);
    const b = await expectSdkError(
      client.detect({ text: CUSTOMER_TEXT, output: "placeholders" }),
      OpamiProtectError,
      secrets,
    );
    expect(a.constructor).toBe(b.constructor);
    expect(a.mayHaveRun).toBe(b.mayHaveRun);
    void RateLimitedError;
    void OpamiProtect;
  });
});

describe("R-42: protect() always sends placeholders output", () => {
  const signal = new AbortController().signal;
  const exclude = ["contact.email"];
  const makeJsOptions = () =>
    ({
      text: "other",
      output: "replace",
      seed: "s",
      locale: "pt",
      model: "protect-v2",
      exclude,
      idempotencyKey: "order-42",
      signal,
    }) as unknown as ProtectOptions;

  it("1. R-42's exact call", async () => {
    const api = createMockApi(() => json(PROTECT_RESPONSE));
    const client = clientWith(api);
    const result = await client.protect("Ligue para José", {
      output: "replace",
      seed: "x",
      locale: "pt",
      exclude: ["contact.email"],
    } as unknown as ProtectOptions);
    expect(api.requests).toHaveLength(1);
    const { bodyText } = api.requests[0]!;
    const body = JSON.parse(bodyText);
    expect(Object.keys(body)).toEqual(["model", "text", "exclude", "output"]);
    expect(body).toEqual({
      model: "protect-v1",
      text: "Ligue para José",
      exclude: ["contact.email"],
      output: "placeholders",
    });
    expect(bodyText).not.toContain('"seed"');
    expect(bodyText).not.toContain('"locale"');
    expect(bodyText).not.toContain('"replace"');
    expect(result.text).toBe("Ligue para [PERSON_1]");
    expect(result.restore("[PERSON_1]")).toBe("José");
  });

  it("2. every pass-through key with every forbidden key, on the wire", async () => {
    const api = createMockApi(() => json(PROTECT_RESPONSE));
    const client = clientWith(api);
    const jsOptions = makeJsOptions();
    const before = { ...jsOptions };
    await client.protect("Ligue para José", jsOptions);
    expect(api.requests).toHaveLength(1);
    const req = api.requests[0]!;
    const body = JSON.parse(req.bodyText);
    expect(Object.keys(body)).toEqual(["model", "text", "exclude", "output"]);
    expect(body).toEqual({
      model: "protect-v2",
      text: "Ligue para José",
      exclude: ["contact.email"],
      output: "placeholders",
    });
    expect(req.headers.get("idempotency-key")).toBe("order-42");
    expect(jsOptions).toStrictEqual(before);
    expect(jsOptions.exclude).toBe(exclude);
    expect(jsOptions.exclude).toEqual(["contact.email"]);
  });

  it("3. the pure builder keeps identity", () => {
    const params = toProtectDetectParams("Ligue para José", makeJsOptions());
    expect(params.signal).toBe(signal);
    expect(params.exclude).toBe(exclude);
    expect(params.model).toBe("protect-v2");
    expect(params.idempotencyKey).toBe("order-42");
    expect(params.output).toBe("placeholders");
    expect(params.text).toBe("Ligue para José");
    expect("seed" in params).toBe(false);
    expect("locale" in params).toBe(false);
  });

  it.each([
    ["null values", { output: null, seed: null, locale: null }],
    ["odd values", { output: "placeholders", seed: "", locale: "auto" }],
  ])("4. %s for forbidden keys", async (_name, opts) => {
    const api = createMockApi(() => json(PROTECT_RESPONSE));
    const client = clientWith(api);
    await client.protect("Ligue para José", opts as unknown as ProtectOptions);
    expect(api.requests).toHaveLength(1);
    const { bodyText } = api.requests[0]!;
    expect(bodyText).toContain('"output":"placeholders"');
    const body = JSON.parse(bodyText);
    expect("seed" in body).toBe(false);
    expect("locale" in body).toBe(false);
  });

  it("5. a pre-aborted signal: protect() rejects with its reason, like detect(), and sends nothing (TS-13)", async () => {
    const f = createAbortAwareFetch("honour");
    const client = new OpamiProtect({ apiKey: TEST_API_KEY, fetch: f.fetch });
    const controller = new AbortController();
    controller.abort();
    const signal = controller.signal;
    const reason: unknown = signal.reason;
    expect(reason).toBeInstanceOf(DOMException);
    const err = await expectSdkError(
      client.protect(CUSTOMER_TEXT, { signal, output: "replace" } as unknown as ProtectOptions),
      DOMException,
      [TEST_API_KEY, CUSTOMER_TEXT],
    );
    expect(err).toBe(reason);
    const detectErr = await expectSdkError(
      client.detect({ text: CUSTOMER_TEXT, output: "placeholders", signal }),
      DOMException,
      [TEST_API_KEY, CUSTOMER_TEXT],
    );
    expect(detectErr.constructor).toBe(err.constructor);
    expect(detectErr).toBe(reason);
    expect(f.calls).toHaveLength(0); // T-27's "api.requests.length === 0": this fetch is the client's only one
  });
});
