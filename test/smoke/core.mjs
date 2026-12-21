// Runtime-neutral smoke check (TS-38, R-38). No imports and only web-standard globals, so the same file runs
// unchanged in Node (vitest), workerd, Deno and Bun. Each runtime passes in the SDK copy it loaded from the
// built package. Every non-ASCII character is written as a \u escape.

export const SMOKE_TEXT = "\u{1F44B} Jos\u00e9 Silva, Lisboa";
export const SMOKE_KEY = "smoke-test-key-not-real";
export const SMOKE_REQUEST_ID = "req_smoke_1";

/** Wire format (snake_case), with the API's code-point offsets. */
export const SMOKE_RESPONSE = {
  request_id: "req_smoke_1",
  model: "protect-v1",
  detections: [{ text: "Jos\u00e9", type: "person.name.first", start: 2, end: 6, entity_id: "person.name#1", score: 0.9731 }],
  model_ms: 12,
  usage: { characters: 20, cost_eur: "0.00002000" },
  placeholder_text: "\u{1F44B} [PERSON_1] Silva, Lisboa",
  placeholders: [{ placeholder: "[PERSON_1]", entity_id: "person.name#1", type: "person.name.first", text: "Jos\u00e9" }],
};

/** What the SDK must return: UTF-16 `start`/`end`, the API's code points kept alongside. */
export const EXPECTED_DETECTIONS = [
  {
    text: "Jos\u00e9",
    type: "person.name.first",
    start: 3,
    end: 7,
    codePointStart: 2,
    codePointEnd: 6,
    entityId: "person.name#1",
    score: 0.9731,
  },
];

const EXPECTED_URL = "https://api-protect.opami.ai/v1/detect";
const EXPECTED_PLACEHOLDER_TEXT = "\u{1F44B} [PERSON_1] Silva, Lisboa";
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Swaps target.fetch for a rejecting tripwire if it can. Never throws. */
export function installTripwire(target) {
  let count = 0;
  const tripwire = function () {
    count += 1;
    return Promise.reject(new TypeError("smoke tripwire: global fetch called"));
  };
  const calls = () => count;
  const notInstalled = { installed: false, calls, restore() {} };

  let own;
  try {
    own = Object.getOwnPropertyDescriptor(target, "fetch");
  } catch {
    return notInstalled;
  }

  let undo;
  try {
    if (own !== undefined) {
      if (own.configurable === true) {
        // data or accessor: put the saved descriptor back exactly
        undo = () => Object.defineProperty(target, "fetch", own);
        Object.defineProperty(target, "fetch", {
          value: tripwire,
          writable: true,
          configurable: true,
          enumerable: own.enumerable,
        });
      } else if ("value" in own && own.writable === true) {
        undo = () => {
          target.fetch = own.value;
        };
        target.fetch = tripwire;
      } else {
        return notInstalled;
      }
    } else if (Object.isExtensible(target)) {
      // inherited (as in workerd) or missing: shadow it with an own property, removed again on restore
      undo = () => {
        delete target.fetch;
      };
      Object.defineProperty(target, "fetch", {
        value: tripwire,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    } else {
      return notInstalled;
    }
    if (target.fetch !== tripwire) throw new Error("tripwire did not take");
  } catch {
    try {
      undo?.();
    } catch {
      // nothing more can be undone
    }
    return notInstalled;
  }

  let active = true;
  return {
    installed: true,
    calls,
    restore() {
      if (!active) return;
      active = false;
      undo();
    },
  };
}

/** Deep equality of plain JSON values: same key sets, same array order; object key order is ignored. */
function canonicalEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, i) => canonicalEqual(value, b[i]))
    );
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return (
    keysA.length === keysB.length &&
    keysA.every((key) => Object.prototype.hasOwnProperty.call(b, key) && canonicalEqual(a[key], b[key]))
  );
}

function check(name, ok, detail) {
  if (!ok) throw new Error(`smoke check failed: ${name}${detail === undefined ? "" : `: ${detail}`}`);
}

function parsesTo(body, expected) {
  if (typeof body !== "string") return false;
  try {
    return canonicalEqual(JSON.parse(body), expected);
  } catch {
    return false;
  }
}

/** Runs the one smoke call and throws Error("smoke check failed: <name>[: <detail>]") on the first failed check. */
export async function runSmoke({ OpamiProtect, restore, apiKey, expectedVersion }) {
  const wire = installTripwire(globalThis);
  try {
    const requests = [];
    // A plain function: the SDK calls it unbound (TS-8).
    const fakeFetch = async function (url, init) {
      requests.push({ url, init, request: new Request(url, init) });
      return new Response(JSON.stringify(SMOKE_RESPONSE), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const client = new OpamiProtect(apiKey === undefined ? { fetch: fakeFetch } : { apiKey, fetch: fakeFetch });

    let result;
    try {
      result = await client.detect({ text: SMOKE_TEXT, output: "placeholders" });
    } catch (err) {
      if (wire.calls() > 0) throw new Error("smoke check failed: global-fetch-unused", { cause: err });
      throw err;
    }

    check("global-fetch-unused", wire.calls() === 0);
    check("one-request", requests.length === 1);
    const { url, init, request } = requests[0];
    const headers = new Headers(init?.headers);
    check("url", url === EXPECTED_URL);
    check("method", init?.method === "POST");
    check("redirect-manual", request.redirect === "manual");
    check("authorization", headers.get("authorization") === `Bearer ${SMOKE_KEY}`);
    check("client-header", headers.get("x-opami-client") === `opami-protect-js/${expectedVersion}`);
    check("idempotency-key", UUID4.test(headers.get("idempotency-key") ?? ""));
    check("body", parsesTo(init?.body, { model: "protect-v1", text: SMOKE_TEXT, output: "placeholders" }));
    check("requestId", result?.requestId === SMOKE_REQUEST_ID);
    const first = result?.detections?.[0];
    check("slice", typeof first === "object" && first !== null, "no detection");
    check("slice", SMOKE_TEXT.slice(first.start, first.end) === "Jos\u00e9");
    check("detections", canonicalEqual(result.detections, EXPECTED_DETECTIONS));
    check("placeholderText", result.placeholderText === EXPECTED_PLACEHOLDER_TEXT);
    let restored;
    try {
      restored = restore(result.placeholderText, result.placeholders);
    } catch {
      restored = undefined;
    }
    check("restore", restored === SMOKE_TEXT);

    return (
      `smoke ok: requestId=${SMOKE_REQUEST_ID}, 1 request, 1 detection, global fetch tripwire ` +
      (wire.installed ? "on" : "not installable")
    );
  } finally {
    wire.restore();
  }
}
