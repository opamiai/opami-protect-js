// TS-38 Point 1: proves test/smoke/core.mjs cannot pass vacuously. The real smoke runs (workerd, Deno, Bun)
// use the packed package; here the same script runs against the source SDK and against fake SDKs that each
// break one thing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpamiProtect, restore } from "../src/index.js";
import { VERSION } from "../src/version.js";
import { EXPECTED_DETECTIONS, installTripwire, runSmoke, SMOKE_KEY } from "./smoke/core.mjs";

const SMOKE_URL = "https://api-protect.opami.ai/v1/detect";

/** The rejection of `p`, or a thrown Error when it resolves. */
async function rejectionOf(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) { // leak-scan: smoke-check errors carry no customer text; the key is a fake
    return err;
  }
  throw new Error("expected a rejection");
}

// Stand-in for TS-32's network guard (T-54 was cut for 0.1.0): a global fetch that records every call and
// rejects. The smoke script's tripwire must sit on top of it and put it back exactly.
let networkAttempts: string[] = [];
const guardFetch = (url: unknown): Promise<Response> => {
  networkAttempts.push(String(url));
  return Promise.reject(new TypeError("network guard: test reached for the network"));
};

function fetchDescriptor(): PropertyDescriptor | undefined {
  return Object.getOwnPropertyDescriptor(globalThis, "fetch");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("runSmoke", () => {
  let before: PropertyDescriptor | undefined;
  beforeEach(() => {
    networkAttempts = [];
    vi.stubGlobal("fetch", guardFetch);
    before = fetchDescriptor();
  });
  afterEach(() => {
    expect(fetchDescriptor()).toEqual(before);
    expect(globalThis.fetch).toBe(guardFetch);
    expect(networkAttempts).toEqual([]);
  });

  it("passes with the source SDK and the key option", async () => {
    const summary = await runSmoke({ OpamiProtect, restore, apiKey: SMOKE_KEY, expectedVersion: VERSION });
    expect(summary.startsWith("smoke ok: requestId=req_smoke_1")).toBe(true);
    expect(summary).toBe(
      "smoke ok: requestId=req_smoke_1, 1 request, 1 detection, global fetch tripwire on",
    );
  });

  it("passes with the source SDK and OPAMI_API_KEY", async () => {
    vi.stubEnv("OPAMI_API_KEY", SMOKE_KEY);
    const summary = await runSmoke({ OpamiProtect, restore, apiKey: undefined, expectedVersion: VERSION });
    expect(summary.startsWith("smoke ok: requestId=req_smoke_1")).toBe(true);
  });

  it("passes with the unbroken fake SDK (control for the negative rows)", async () => {
    const summary = await runSmoke({ ...fakeSdk({}), apiKey: SMOKE_KEY, expectedVersion: VERSION });
    expect(summary.startsWith("smoke ok: requestId=req_smoke_1")).toBe(true);
  });

  it.each<[string, FakePlan]>([
    ["requestId", { result: (r) => ({ ...r, requestId: "req_other" }) }],
    ["slice", { result: (r) => ({ ...r, detections: [{ ...EXPECTED_DETECTIONS[0]!, start: 2, end: 6 }] }) }],
    [
      "detections",
      {
        result: (r) => {
          const d: Record<string, unknown> = { ...EXPECTED_DETECTIONS[0]!, start: 3, end: 7 };
          delete d.codePointStart;
          return { ...r, detections: [d] };
        },
      },
    ],
    ["placeholderText", { result: (r) => ({ ...r, placeholderText: "[PERSON_1] somewhere else" }) }],
    ["restore", { restore: () => "other text" }],
    ["one-request", { calls: 2 }],
    ["global-fetch-unused", { globalFetch: "propagate" }],
    ["global-fetch-unused", { globalFetch: "swallow" }],
    ["authorization", { request: (c) => ({ ...c, headers: { ...c.headers, authorization: "Bearer not-the-key" } }) }],
    ["client-header", { request: (c) => ({ ...c, headers: { ...c.headers, "x-opami-client": "opami-protect-js/0.0.0" } }) }],
    ["body", { request: (c) => ({ ...c, body: { model: c.body.model, text: c.body.text } }) }],
    ["url", { request: (c) => ({ ...c, url: "https://api.example.invalid/v1/detect" }) }],
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    ["redirect-manual", { init: ({ redirect, ...rest }) => rest }],
    ["redirect-manual", { init: (i) => ({ ...i, redirect: "follow" }) }],
  ])("fails with smoke check failed: %s (%o)", async (name, plan) => {
    const err = await rejectionOf(runSmoke({ ...fakeSdk(plan), apiKey: SMOKE_KEY, expectedVersion: VERSION }));
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(`smoke check failed: ${name}`);
    if (plan.globalFetch === "propagate") {
      const cause = (err as Error).cause;
      expect(cause).toBeInstanceOf(TypeError);
      expect((cause as Error).message).toBe("smoke tripwire: global fetch called");
    }
  });

  it("lets the SDK's missing-key error through unchanged", async () => {
    vi.stubEnv("OPAMI_API_KEY", undefined);
    let direct: unknown;
    try {
      new OpamiProtect({ fetch: guardFetch });
    } catch (e) { // leak-scan: smoke-check errors carry no customer text; the key is a fake
      direct = e;
    }
    expect(direct).toBeInstanceOf(Error);
    const err = await rejectionOf(runSmoke({ OpamiProtect, restore, apiKey: undefined, expectedVersion: VERSION }));
    expect((err as Error).constructor).toBe((direct as Error).constructor);
    expect((err as Error).message).toBe((direct as Error).message);
    expect((err as Error).message.startsWith("smoke check failed")).toBe(false);
  });

  it("does not relabel an SDK error when no fetch was called", async () => {
    const boom = new Error("boom");
    class Rejecting {
      detect(): Promise<never> {
        return Promise.reject(boom);
      }
    }
    const err = await rejectionOf(runSmoke({ OpamiProtect: Rejecting, restore, apiKey: SMOKE_KEY, expectedVersion: VERSION }));
    expect(err).toBe(boom);
  });
});

describe("installTripwire on plain objects", () => {
  const f = (): Promise<Response> => Promise.resolve(new Response("{}"));
  const noop = (): void => undefined;

  it.each<[string, () => any, { installed: boolean; ownAfter: boolean }]>([
    ["own configurable data", () => ({ fetch: f }), { installed: true, ownAfter: true }],
    [
      "own configurable accessor",
      () => Object.defineProperty({}, "fetch", { get: () => f, set: noop, configurable: true, enumerable: true }),
      { installed: true, ownAfter: true },
    ],
    [
      "own non-configurable writable",
      () => Object.defineProperty({}, "fetch", { value: f, writable: true, configurable: false, enumerable: true }),
      { installed: true, ownAfter: true },
    ],
    [
      "own non-configurable read-only",
      () => Object.defineProperty({}, "fetch", { value: f, writable: false, configurable: false, enumerable: true }),
      { installed: false, ownAfter: true },
    ],
    ["inherited only", () => Object.create({ fetch: f }), { installed: true, ownAfter: false }],
    ["inherited, target frozen", () => Object.freeze(Object.create({ fetch: f })), { installed: false, ownAfter: false }],
    ["absent", () => ({}), { installed: true, ownAfter: false }],
  ])("%s", async (_name, make, expected) => {
    const target = make();
    const before = Object.getOwnPropertyDescriptor(target, "fetch");
    const inherited = "fetch" in target ? target.fetch : undefined;

    const wire = installTripwire(target);
    expect(wire.installed).toBe(expected.installed);

    if (expected.installed) {
      expect(target.fetch).not.toBe(inherited);
      expect(Object.getOwnPropertyDescriptor(target, "fetch")).toBeDefined();
      await expect(target.fetch("https://example.invalid/")).rejects.toThrow("smoke tripwire: global fetch called"); // leak-scan: smoke-check errors carry no customer text; the key is a fake
      expect(wire.calls()).toBe(1);
    } else {
      expect(Object.getOwnPropertyDescriptor(target, "fetch")).toEqual(before);
      expect(wire.calls()).toBe(0);
    }

    wire.restore();
    expect(Object.getOwnPropertyDescriptor(target, "fetch")).toEqual(before);
    expect(Object.prototype.hasOwnProperty.call(target, "fetch")).toBe(expected.ownAfter);
    if (inherited !== undefined) expect(target.fetch).toBe(inherited);

    wire.restore();
    expect(Object.getOwnPropertyDescriptor(target, "fetch")).toEqual(before);
    expect(Object.prototype.hasOwnProperty.call(target, "fetch")).toBe(expected.ownAfter);
  });
});

// ---- fake SDKs for the negative rows ------------------------------------------------------------------------

interface FakeRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

interface FakePlan {
  /** Tamper with the request before it is sent. */
  request?: (c: FakeRequest) => FakeRequest;
  /** Tamper with the built init before any fetch call. */
  init?: (i: RequestInit) => RequestInit;
  /** How many fake-fetch calls (default 1). */
  calls?: number;
  /** Tamper with the result before it is returned. */
  result?: (r: Record<string, unknown>) => Record<string, unknown>;
  /** "propagate": use the global fetch instead of the option, no try/catch. "swallow": also call it, and catch. */
  globalFetch?: "propagate" | "swallow";
  /** Replaces the SDK's restore(). */
  restore?: (text: string, list: any) => string;
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** A fake SDK that makes the correct call through the `fetch` option and returns the correct result, unless the plan breaks one thing. */
function fakeSdk(plan: FakePlan) {
  class FakeOpamiProtect {
    readonly #fetch: FetchFn;
    readonly #key: string;
    constructor(options: { apiKey?: string; fetch: FetchFn }) {
      this.#fetch = options.fetch;
      this.#key = options.apiKey ?? SMOKE_KEY;
    }
    async detect(params: { text: string; output: string }): Promise<Record<string, unknown>> {
      const correct: FakeRequest = {
        url: SMOKE_URL,
        headers: {
          authorization: `Bearer ${this.#key}`,
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
          "x-opami-client": `opami-protect-js/${VERSION}`,
        },
        body: { model: "protect-v1", text: params.text, output: params.output },
      };
      const req = plan.request ? plan.request(correct) : correct;
      const init0: RequestInit = { method: "POST", headers: req.headers, body: JSON.stringify(req.body), redirect: "manual" };
      const init = plan.init ? plan.init(init0) : init0;

      let res: Response;
      if (plan.globalFetch === "propagate") {
        res = await globalThis.fetch(req.url, init); // no try/catch: the rejection leaves detect() as from a real SDK
      } else {
        const f = this.#fetch;
        res = await f(req.url, init);
        for (let i = 1; i < (plan.calls ?? 1); i++) res = await f(req.url, init);
        if (plan.globalFetch === "swallow") {
          await globalThis.fetch(req.url, init).catch(() => undefined); // leak-scan: smoke-check errors carry no customer text; the key is a fake
        }
      }

      const wire = (await res.json()) as {
        request_id: string;
        model: string;
        placeholder_text: string;
        placeholders: { placeholder: string; entity_id: string; type: string; text: string }[];
      };
      const result: Record<string, unknown> = {
        requestId: wire.request_id,
        model: wire.model,
        detections: EXPECTED_DETECTIONS.map((d) => ({ ...d })),
        usage: { characters: 20, costEur: "0.00002000" },
        placeholderText: wire.placeholder_text,
        placeholders: wire.placeholders.map((p) => ({
          placeholder: p.placeholder,
          entityId: p.entity_id,
          type: p.type,
          text: p.text,
        })),
      };
      return plan.result ? plan.result(result) : result;
    }
  }
  return { OpamiProtect: FakeOpamiProtect, restore: plan.restore ?? restore };
}
