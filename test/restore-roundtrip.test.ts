// R-22 / TS-22: restore() round-trips placeholder_text.
//
// The property: for a mocked "placeholders" response, restore(placeholderText, placeholders) === text
// (same UTF-16 code units: no normalisation, trimming or case change). It holds under three
// preconditions, fixed in the fixtures:
//   1. Each entity is mentioned once. With more mentions SB-12's first-mention limitation applies
//      (pinned by the repeated-mention test, which does not pretend the round trip holds).
//   2. No overlapping spans (the API merges overlaps).
//   3. The original text contains no literal equal to a LISTED placeholder. Unlisted bracketed
//      literals such as [TODO_1] and [draft] are allowed and must survive.
import { afterEach, describe, expect, it, vi } from "vitest";
import { restore } from "../src/index.js";
import { mapDetectResponse } from "../src/detect-response.js";
import { clientWith, createMockApi, TEST_KEY } from "./helpers/mock-api.js";
import { REPEATED_MENTION_CASE, ROUND_TRIP_CASES } from "./fixtures/placeholder-roundtrip.js";
import type { RoundTripCase } from "./fixtures/placeholder-roundtrip.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const ALL_CASES: readonly RoundTripCase[] = [...ROUND_TRIP_CASES, REPEATED_MENTION_CASE];

function cp(s: string): string[] {
  return [...s];
}

function okResponder(c: RoundTripCase) {
  return () =>
    new Response(JSON.stringify(c.wire), { status: 200, headers: { "content-type": "application/json" } });
}

async function runProtect(c: RoundTripCase) {
  const api = createMockApi(okResponder(c));
  const client = clientWith(api);
  const r = await client.protect(c.text, c.exclude ? { exclude: c.exclude } : undefined);
  return { api, r };
}

describe("fixture self-check", () => {
  it.each(ALL_CASES.map((c) => [c.name, c] as const))("%s: literals are consistent", (_name, c) => {
    const chars = cp(c.text);
    const w = c.wire;
    for (const d of w.detections) {
      expect(chars.slice(d.start, d.end).join("")).toBe(d.text);
    }
    expect(w.usage.characters).toBe(chars.length);
    for (const d of w.detections) {
      expect(w.placeholders.some((p) => p.entity_id === d.entity_id)).toBe(true);
    }
    for (const p of w.placeholders) {
      const first = w.detections.find((d) => d.entity_id === p.entity_id);
      expect(first).toBeDefined();
      expect(p.text).toBe(first?.text);
    }
    const byEntity = new Map(w.placeholders.map((p) => [p.entity_id, p.placeholder]));
    const rebuilt = [...w.detections]
      .sort((a, b) => b.start - a.start)
      .reduce((acc, d) => {
        const label = byEntity.get(d.entity_id) ?? "";
        return [...acc.slice(0, d.start), label, ...acc.slice(d.end)];
      }, chars)
      .join("");
    expect(rebuilt).toBe(w.placeholder_text);
  });
});

describe("mapper layer (no network, no API key)", () => {
  function noNetwork() {
    const spy = vi.fn(() => {
      throw new Error("fetch must not be called");
    });
    vi.stubGlobal("fetch", spy);
    vi.stubEnv("OPAMI_API_KEY", undefined);
    return spy;
  }

  it.each(ROUND_TRIP_CASES.map((c) => [c.name, c] as const))("%s: restore(mapped) is the original", (_n, c) => {
    const spy = noNetwork();
    const m = mapDetectResponse(c.wire);
    expect(restore(m.placeholderText ?? "", m.placeholders ?? [])).toBe(c.text);
    expect(restore(m.placeholderText ?? "", [...(m.placeholders ?? [])].reverse())).toBe(c.text);
    expect(spy).not.toHaveBeenCalled();
  });

  it("repeated mention: restores to the first mention's form (SB-12's documented limitation, not a bug)", () => {
    const spy = noNetwork();
    const c = REPEATED_MENTION_CASE;
    const m = mapDetectResponse(c.wire);
    const out = restore(m.placeholderText ?? "", m.placeholders ?? []);
    expect(out).toBe(c.restored);
    expect(out).not.toBe(c.text);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("client layer: protect() then restore", () => {
  it.each(ROUND_TRIP_CASES.map((c) => [c.name, c] as const))("%s: round trip is exact", async (_n, c) => {
    const { api, r } = await runProtect(c);
    expect(api.requests).toHaveLength(1);
    const body = JSON.parse(api.requests[0]!.bodyText) as Record<string, unknown>;
    expect(body["text"]).toBe(c.text);
    expect((body["text"] as string).length).toBe(c.text.length);
    expect(body["output"]).toBe("placeholders");
    if (c.exclude) expect(body["exclude"]).toEqual(c.exclude);
    else expect("exclude" in body).toBe(false);

    const viaStandalone = restore(r.text, r.placeholders);
    const viaBound = r.restore(r.text);
    expect(viaStandalone).toBe(c.text);
    expect(viaBound).toBe(c.text);
  });

  it("astral-nfd: stays NFD with 56 UTF-16 units", async () => {
    const c = ROUND_TRIP_CASES.find((x) => x.name === "astral-nfd")!;
    const { r } = await runProtect(c);
    const restored = restore(r.text, r.placeholders);
    expect(restored.length).toBe(56);
    expect(restored).not.toBe(restored.normalize("NFC"));
  });

  it("edges: keeps unlisted [draft] and [TODO_1]", async () => {
    const c = ROUND_TRIP_CASES.find((x) => x.name === "edges")!;
    const { r } = await runProtect(c);
    const restored = r.restore(r.text);
    expect(restored).toContain("[draft]");
    expect(restored).toContain("[TODO_1]");
  });

  it("dollar: keeps a$&b$1 and US$1 literally", async () => {
    const c = ROUND_TRIP_CASES.find((x) => x.name === "dollar")!;
    const { r } = await runProtect(c);
    const restored = r.restore(r.text);
    expect(restored).toContain("a$&b$1");
    expect(restored).toContain("US$1");
  });

  it("eleven-people: [PERSON_10] and [PERSON_11] restore to their own names", async () => {
    const c = ROUND_TRIP_CASES.find((x) => x.name === "eleven-people")!;
    const { r } = await runProtect(c);
    const restored = r.restore(r.text);
    expect(restored).toContain("Jo Roe");
    expect(restored).toContain("Kai Su");
    expect(restored).not.toContain("Ann Lee0");
  });

  it("exclude: keeps its leading space and trailing newline", async () => {
    const c = ROUND_TRIP_CASES.find((x) => x.name === "exclude")!;
    const { r } = await runProtect(c);
    const restored = r.restore(r.text);
    expect(restored.length).toBe(28);
    expect(restored.startsWith(" ")).toBe(true);
    expect(restored.endsWith("\n")).toBe(true);
  });

  it("repeated mention: restores to the first mention's form (SB-12's documented limitation, not a bug)", async () => {
    const c = REPEATED_MENTION_CASE;
    const { r } = await runProtect(c);
    expect(restore(r.text, r.placeholders)).toBe(c.restored);
    expect(r.restore(r.text)).toBe(c.restored);
    expect(r.restore(r.text)).not.toBe(c.text);
  });
});

// TS-22's test 6, through detect() (TS-15): output "placeholders" types placeholderText and
// placeholders, so no cast is needed. TEST_KEY is used by clientWith.
describe("client layer: detect({ output: \"placeholders\" }) then restore", () => {
  it.each(ROUND_TRIP_CASES.map((c) => [c.name, c] as const))("%s: round trip is exact", async (_n, c) => {
    const api = createMockApi(okResponder(c));
    const client = clientWith(api);
    const r = await client.detect({ text: c.text, output: "placeholders", ...(c.exclude ? { exclude: c.exclude } : {}) });
    expect(api.requests).toHaveLength(1);
    const body = JSON.parse(api.requests[0]!.bodyText) as Record<string, unknown>;
    expect(body["output"]).toBe("placeholders");
    if (c.exclude) expect(body["exclude"]).toEqual(c.exclude);
    else expect("exclude" in body).toBe(false);
    expect(restore(r.placeholderText, r.placeholders)).toBe(c.text);
  });
});
void TEST_KEY;
