import { onTestFinished, vi } from "vitest";
import { OpamiProtect } from "../../src/index.js";
import type { ClientOptions } from "../../src/index.js";

export const SAMPLE_DETECT_RESPONSE = {
  request_id: "req_test",
  model: "protect-v1",
  detections: [
    { text: "José", type: "person.name.first", start: 0, end: 4, entity_id: "person.name#1", score: 0.9731 },
  ],
  model_ms: 12,
  usage: { characters: 18, cost_eur: "0.00001800" },
};

/** `SAMPLE_DETECT_RESPONSE` plus the "placeholders" pair (TS-15). */
export const SAMPLE_PLACEHOLDERS_RESPONSE = {
  ...SAMPLE_DETECT_RESPONSE,
  placeholder_text: "[PERSON_1] Silva, Lisboa",
  placeholders: [{ placeholder: "[PERSON_1]", entity_id: "person.name#1", type: "person.name.first", text: "José" }],
};

/** `SAMPLE_DETECT_RESPONSE` plus the "replace" pair (TS-15). */
export const SAMPLE_REPLACE_RESPONSE = {
  ...SAMPLE_DETECT_RESPONSE,
  replaced_text: "Ana Silva, Lisboa",
  replacements: [{ start: 0, end: 4, type: "person.name.first", value: "Ana" }],
};

export const TEST_KEY = "opk_test";

export const UUID4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Headers;
  bodyText: string;
  /** Optional so hand-built records in other helpers stay valid; createMockApi always fills it (TS-45). */
  redirect?: string;
  /** `Date.now()` when `fetch` was called (the fake clock under fake timers). */
  at: number;
}

export type Responder = (recorded: RecordedRequest) => Response | Promise<Response>;

export function createMockApi(responder?: Responder) {
  const requests: RecordedRequest[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const at = Date.now();
    const request = new Request(input, init);
    const recorded: RecordedRequest = {
      url: request.url,
      method: request.method,
      headers: request.headers,
      bodyText: await request.text(),
      redirect: request.redirect,
      at,
    };
    requests.push(recorded);
    if (responder) return responder(recorded);
    return new Response(JSON.stringify(SAMPLE_DETECT_RESPONSE), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { fetch, requests };
}

/** A client that sends every request to `api` through the `fetch` option (TS-8); the global `fetch` is not touched. */
export function clientWith(api: ReturnType<typeof createMockApi>, options: ClientOptions = {}) {
  return new OpamiProtect({ apiKey: TEST_KEY, fetch: api.fetch, ...options });
}

/** A JSON error response, as the API sends it: `{ error: { code, message }, request_id? }`, with `Retry-After` when `retryAfter` is given. */
export function apiError(
  status: number,
  code: string,
  options: { message?: string; retryAfter?: number | string; requestId?: string } = {},
): Responder {
  return () => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (options.retryAfter !== undefined) headers["retry-after"] = String(options.retryAfter);
    const body = {
      error: { code, message: options.message ?? `The API returned ${code}.` },
      ...(options.requestId === undefined ? {} : { request_id: options.requestId }),
    };
    return new Response(JSON.stringify(body), { status, headers });
  };
}

/** The 200 `SAMPLE_DETECT_RESPONSE`. */
export function success(): Responder {
  return () =>
    new Response(JSON.stringify(SAMPLE_DETECT_RESPONSE), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
}

/** `fetch` rejects as Node/undici does: `TypeError("fetch failed")` whose `cause` has `code` when given. */
export function connectionFailure(code?: string): Responder {
  return () => {
    throw Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error("connect failed"), code === undefined ? {} : { code }),
    });
  };
}

/** Answers the n-th request with the n-th responder. An extra request fails the test (and rejects that fetch). */
export function sequence(...responders: Responder[]): Responder {
  let next = 0;
  return (recorded) => {
    const index = next++;
    const responder = responders[index];
    if (responder === undefined) {
      const message = `sequence(): unexpected request #${index + 1}; only ${responders.length} responder(s) were given`;
      onTestFinished(() => {
        throw new Error(message);
      });
      throw new Error(message);
    }
    return responder(recorded);
  };
}

/** Any response with the given status and raw body (for example an HTML error page); a new `Response` per call. */
export function rawResponse(status: number, body: string, headers: Record<string, string> = {}): Responder {
  return () => new Response(body, { status, headers });
}
