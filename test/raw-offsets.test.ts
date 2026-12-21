// TS-36 / R-36: the API's raw code-point offsets are kept under the names codePointStart/codePointEnd while start/end
// become UTF-16 offsets. The fixtures are written as escapes so the normal form cannot drift.
// T36 is: waving hand, medium skin tone modifier, space, "Ola" with a-acute, space, "Jose" with e-acute (NFC).
import { afterEach, assert, describe, expect, test, vi } from "vitest";
import { mapDetectResponse } from "../src/detect-response.js";
import type { Detection, Replacement } from "../src/index.js";
import { toUtf16Offsets } from "../src/offsets.js";
import { clientWith, createMockApi } from "./helpers/mock-api.js";

const T36 = "\u{1F44B}\u{1F3FD} Ol\u{E1} Jos\u{E9}";
const BMP_NFC = "Ol\u{E1} Jos\u{E9}";
const BMP_NFD = BMP_NFC.normalize("NFD");
const JOSE = "Jos\u{E9}";
const OLA = "Ol\u{E1}";
const JOSE_NFD = "Jose\u{301}";
const OLA_NFD = "Ola\u{301}";
const ACCENTS_CJK = "\u{E1}\u{E9} \u{4E2D}\u{6587} x";
const ZWJ = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467} Z\u{E9}";

const OLA_TYPE = "unknown";
const JOSE_TYPE = "person.name.first";

afterEach(() => {
  vi.unstubAllGlobals();
});

interface Entry {
  word: "ola" | "jose";
  start: number;
  end: number;
}

function wire(text: string, entries: Entry[], mode: "detections"): ReturnType<typeof wireBase>;
function wire(text: string, entries: Entry[], mode: "replace"): ReturnType<typeof wireReplace>;
function wire(text: string, entries: Entry[], mode: "detections" | "replace") {
  return mode === "replace" ? wireReplace(text, entries) : wireBase(text, entries);
}

function wireBase(text: string, entries: Entry[]) {
  const detections = entries.map((e) => ({
    text: [...text].slice(e.start, e.end).join(""),
    type: e.word === "ola" ? OLA_TYPE : JOSE_TYPE,
    start: e.start,
    end: e.end,
    entity_id: `${e.word}#1`,
  }));
  return {
    request_id: "req_r36",
    model: "protect-v1",
    detections,
    usage: { characters: [...text].length, cost_eur: "0.00001100" },
  };
}

function wireReplace(text: string, entries: Entry[]) {
  return {
    ...wireBase(text, entries),
    replaced_text: "[fake] [fake]",
    replacements: entries.map((e) => ({
      start: e.start,
      end: e.end,
      type: e.word === "ola" ? OLA_TYPE : JOSE_TYPE,
      value: "[fake]",
    })),
  };
}

function apiFor(body: object) {
  return createMockApi(
    () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
  );
}

function byText<T>(list: T[], pred: (x: T) => boolean): T {
  const x = list.find(pred);
  expect(x).toBeDefined();
  assert(x !== undefined);
  return x;
}

test("1. fixtures are what the spec says", () => {
  expect(T36).toHaveLength(13);
  expect([...T36]).toHaveLength(11);
  expect(T36).toBe(T36.normalize("NFC"));
  expect(T36.slice(9, 13)).toBe(JOSE);
  expect(T36.slice(5, 8)).toBe(OLA);
  expect([...T36].slice(7, 11).join("")).toBe(JOSE);
  expect(BMP_NFD).toHaveLength(10);
  expect(BMP_NFD.includes("\u{301}")).toBe(true);
  expect(BMP_NFD).not.toBe(BMP_NFC);
  expect(BMP_NFD.slice(0, 4)).toBe(OLA_NFD);
  expect(BMP_NFD.slice(5, 10)).toBe(JOSE_NFD);
  expect(JOSE_NFD).toBe(JOSE.normalize("NFD"));
});

test("2. R-36 detections through the client", async () => {
  const body = wire(T36, [{ word: "ola", start: 3, end: 6 }, { word: "jose", start: 7, end: 11 }], "detections");
  const result = await clientWith(apiFor(body)).detect({ text: T36 });
  expect(result.detections).toHaveLength(2);
  const jose = byText(result.detections, (d) => d.text === JOSE);
  expect(jose).toMatchObject({ start: 9, end: 13, codePointStart: 7, codePointEnd: 11 });
  const ola = byText(result.detections, (d) => d.text === OLA);
  expect(ola).toMatchObject({ start: 5, end: 8, codePointStart: 3, codePointEnd: 6 });
  for (const d of result.detections) {
    expect(T36.slice(d.start, d.end)).toBe(d.text);
    const w = byText(body.detections, (x) => x.text === d.text);
    expect(d.codePointStart).toBe(w.start);
    expect(d.codePointEnd).toBe(w.end);
  }
});

test("3. R-36 replacements through the client", async () => {
  const body = wire(T36, [{ word: "ola", start: 3, end: 6 }, { word: "jose", start: 7, end: 11 }], "replace");
  const result = await clientWith(apiFor(body)).detect({ text: T36, output: "replace" });
  expect(result.replacements).toHaveLength(2);
  expect(result.detections).toHaveLength(2);
  const jose = byText(result.replacements, (r) => T36.slice(r.start, r.end) === JOSE);
  expect(jose).toMatchObject({ start: 9, end: 13, codePointStart: 7, codePointEnd: 11 });
  const ola = byText(result.replacements, (r) => T36.slice(r.start, r.end) === OLA);
  expect(ola).toMatchObject({ start: 5, end: 8, codePointStart: 3, codePointEnd: 6 });
  for (const r of result.replacements) {
    expect([OLA, JOSE]).toContain(T36.slice(r.start, r.end));
    const w = byText(body.replacements, (x) => x.type === r.type);
    expect(r.codePointStart).toBe(w.start);
    expect(r.codePointEnd).toBe(w.end);
  }
  for (const d of result.detections) {
    expect(T36.slice(d.start, d.end)).toBe(d.text);
    const w = byText(body.detections, (x) => x.text === d.text);
    expect(d.codePointStart).toBe(w.start);
    expect(d.codePointEnd).toBe(w.end);
  }
});

describe("4. BMP-only text keeps start === codePointStart", () => {
  const rows = [
    { label: "NFC", text: BMP_NFC, ola: OLA, jose: JOSE, olaEnd: 3, joseStart: 4, joseEnd: 8 },
    { label: "NFD", text: BMP_NFD, ola: OLA_NFD, jose: JOSE_NFD, olaEnd: 4, joseStart: 5, joseEnd: 10 },
  ];
  test.each(rows)("$label, default mode", async ({ text, ola, jose, olaEnd, joseStart, joseEnd }) => {
    const body = wire(text, [{ word: "ola", start: 0, end: olaEnd }, { word: "jose", start: joseStart, end: joseEnd }], "detections");
    const result = await clientWith(apiFor(body)).detect({ text });
    expect(result.detections).toHaveLength(2);
    for (const d of result.detections) {
      const w = byText(body.detections, (x) => x.text === d.text);
      expect(d.start).toBe(d.codePointStart);
      expect(d.end).toBe(d.codePointEnd);
      expect(d.start).toBe(w.start);
      expect(d.end).toBe(w.end);
      expect(text.slice(d.start, d.end)).toBe(d.type === JOSE_TYPE ? jose : ola);
    }
  });
  test.each(rows)("$label, replace mode", async ({ text, ola, jose, olaEnd, joseStart, joseEnd }) => {
    const body = wire(text, [{ word: "ola", start: 0, end: olaEnd }, { word: "jose", start: joseStart, end: joseEnd }], "replace");
    const result = await clientWith(apiFor(body)).detect({ text, output: "replace" });
    expect(result.detections).toHaveLength(2);
    expect(result.replacements).toHaveLength(2);
    for (const d of result.detections) {
      const w = byText(body.detections, (x) => x.text === d.text);
      expect(d.start).toBe(d.codePointStart);
      expect(d.end).toBe(d.codePointEnd);
      expect(d.start).toBe(w.start);
      expect(d.end).toBe(w.end);
      expect(text.slice(d.start, d.end)).toBe(d.type === JOSE_TYPE ? jose : ola);
    }
    for (const r of result.replacements) {
      const w = byText(body.replacements, (x) => x.type === r.type);
      expect(r.start).toBe(r.codePointStart);
      expect(r.end).toBe(r.codePointEnd);
      expect(r.start).toBe(w.start);
      expect(r.end).toBe(w.end);
      expect(text.slice(r.start, r.end)).toBe(r.type === JOSE_TYPE ? jose : ola);
    }
  });
});

function build(i: number, j: number): { det: Detection; rep: Replacement } {
  const det: Detection = { text: "x", type: "t", start: i, end: j, codePointStart: i, codePointEnd: j, entityId: "e#1", score: 1 };
  const rep: Replacement = { start: i, end: j, codePointStart: i, codePointEnd: j, type: "t", value: "v" };
  return { det, rep };
}

test("5. BMP-only, every range: nothing moves (unit)", () => {
  for (const text of [BMP_NFC, BMP_NFD, ACCENTS_CJK]) {
    for (let i = 0; i <= text.length; i++) {
      for (let j = i; j <= text.length; j++) {
        const { det, rep } = build(i, j);
        toUtf16Offsets({ detections: [det], replacements: [rep] }, text);
        expect(det.start).toBe(i);
        expect(det.codePointStart).toBe(i);
        expect(det.end).toBe(j);
        expect(det.codePointEnd).toBe(j);
        expect(rep.start).toBe(i);
        expect(rep.codePointStart).toBe(i);
        expect(rep.end).toBe(j);
        expect(rep.codePointEnd).toBe(j);
      }
    }
  }
});

test("6. raw values and key order are never changed (unit)", () => {
  const detKeys = ["text", "type", "start", "end", "codePointStart", "codePointEnd", "entityId", "score"];
  const repKeys = ["start", "end", "codePointStart", "codePointEnd", "type", "value"];
  for (const text of [T36, BMP_NFC, BMP_NFD, ZWJ]) {
    const n = [...text].length;
    for (let i = 0; i <= n; i++) {
      for (let j = i; j <= n; j++) {
        const { det, rep } = build(i, j);
        toUtf16Offsets({ detections: [det], replacements: [rep] }, text);
        expect(det.codePointStart).toBe(i);
        expect(det.codePointEnd).toBe(j);
        expect(rep.codePointStart).toBe(i);
        expect(rep.codePointEnd).toBe(j);
        expect(Object.keys(det)).toEqual(detKeys);
        expect(Object.keys(rep)).toEqual(repKeys);
      }
    }
  }
});

test("mapDetectResponse keeps the raw values unchanged", () => {
  const mapped = mapDetectResponse(wire(T36, [{ word: "jose", start: 7, end: 11 }], "replace"));
  for (const d of mapped.detections) expect([d.codePointStart, d.codePointEnd]).toEqual([7, 11]);
  for (const r of mapped.replacements ?? []) expect([r.codePointStart, r.codePointEnd]).toEqual([7, 11]);
});
