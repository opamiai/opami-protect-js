import { afterEach, describe, expect, it, vi } from "vitest";
import { toUtf16Offsets } from "../src/offsets.js";
import * as sdk from "../src/index.js";
import { OpamiProtectError } from "../src/index.js";
import type { DetectParams, Detection, Replacement } from "../src/index.js";
import { clientWith, createMockApi, TEST_KEY } from "./helpers/mock-api.js";
import { expectSdkError } from "./helpers/leak-scan.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

// Non-ASCII characters are written as \u escapes so no editor or formatter can normalise them.
/** R-16 text in NFC: 33 code points, 35 UTF-16 units. */
const NFC = "\u{1F44B}\u{1F3FD} Olá José, mail jose@exemplo.pt";
const NFD = NFC.normalize("NFD");
const BMP = "Olá José, mail jose@exemplo.pt";
const EMAIL = "jose@exemplo.pt";

const SECRETS = ["José", EMAIL, TEST_KEY];

interface Row {
  name: string;
  text: string;
  /** José's code-point range and its UTF-16 range. */
  name_cp: [number, number];
  name_u16: [number, number];
  email_cp: [number, number];
  email_u16: [number, number];
  /** What `text.slice` gives for the name. */
  nameSlice: string;
}

const ROWS: Row[] = [
  { name: "NFC with emoji", text: NFC, name_cp: [7, 11], name_u16: [9, 13], email_cp: [18, 33], email_u16: [20, 35], nameSlice: "José" },
  { name: "NFD with emoji", text: NFD, name_cp: [8, 13], name_u16: [10, 15], email_cp: [20, 35], email_u16: [22, 37], nameSlice: "José" },
  { name: "BMP only", text: BMP, name_cp: [4, 8], name_u16: [4, 8], email_cp: [15, 30], email_u16: [15, 30], nameSlice: "José" },
];

/** The code-point slice the API would put in a detection's `text`. */
function cpSlice(text: string, start: number, end: number): string {
  return [...text].slice(start, end).join("");
}

type Span = [number, number];

/** A wire body with detections (and, in replace mode, replacements) at the given code-point ranges. */
function wireBody(text: string, spans: { name: Span; email: Span }, mode: "placeholders" | "replace" = "placeholders") {
  const detections = [
    { text: cpSlice(text, ...spans.name), type: "person.name.first", start: spans.name[0], end: spans.name[1], entity_id: "person.name#1" },
    { text: cpSlice(text, ...spans.email), type: "contact.email", start: spans.email[0], end: spans.email[1], entity_id: "contact.email#1" },
  ];
  const body: Record<string, unknown> = {
    request_id: "req_offsets",
    model: "protect-v1",
    detections,
    usage: { characters: text.length, cost_eur: "0.00001800" },
  };
  if (mode === "replace") {
    body["replaced_text"] = "replaced";
    body["replacements"] = [
      { start: spans.name[0], end: spans.name[1], type: "person.name.first", value: "Ana" },
      { start: spans.email[0], end: spans.email[1], type: "contact.email", value: "ana@example.com" },
    ];
  }
  return body;
}

/** A mock API that answers 200 with `body`. */
function respond(body: unknown) {
  return createMockApi(() => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
}

function api200(text: string, spans: { name: Span; email: Span }, mode: "placeholders" | "replace" = "placeholders") {
  return respond(wireBody(text, spans, mode));
}

/** A detection as the mapper builds it: start/end still equal to the code-point values. */
function det(codePointStart: number, codePointEnd: number): Detection {
  return { text: "", type: "t", start: codePointStart, end: codePointEnd, codePointStart, codePointEnd, entityId: "t#1", score: 1 };
}

function rep(codePointStart: number, codePointEnd: number): Replacement {
  return { start: codePointStart, end: codePointEnd, codePointStart, codePointEnd, type: "t", value: "v" };
}

/** Converts one code-point range on `text` and returns the UTF-16 range. */
function convert(text: string, start: number, end: number): Span {
  const d = det(start, end);
  toUtf16Offsets({ detections: [d] }, text);
  return [d.start, d.end];
}

describe("R-16 through the client", () => {
  it("the NFD row really is NFD", () => {
    expect(NFD.includes("́")).toBe(true);
    expect(NFD !== NFD.normalize("NFC")).toBe(true);
    expect([...NFC].length).toBe(33);
    expect([...NFD].length).toBe(35);
  });

  it.each(ROWS)("detections: $name", async (row) => {
    const api = api200(row.text, { name: row.name_cp, email: row.email_cp });
    const result = await clientWith(api).detect({ text: row.text });
    const [name, email] = result.detections;
    for (const d of result.detections) expect(row.text.slice(d.start, d.end)).toBe(d.text);
    expect([name!.start, name!.end]).toEqual(row.name_u16);
    expect([email!.start, email!.end]).toEqual(row.email_u16);
    expect([name!.codePointStart, name!.codePointEnd]).toEqual(row.name_cp);
    expect([email!.codePointStart, email!.codePointEnd]).toEqual(row.email_cp);
    expect(row.text.slice(name!.start, name!.end)).toBe(row.nameSlice);
    expect(row.text.slice(email!.start, email!.end)).toBe(EMAIL);
    if (row.text === BMP) {
      for (const d of result.detections) {
        expect(d.start).toBe(d.codePointStart);
        expect(d.end).toBe(d.codePointEnd);
      }
    }
  });

  it.each(ROWS)("replacements: $name", async (row) => {
    const api = api200(row.text, { name: row.name_cp, email: row.email_cp }, "replace");
    const result = await clientWith(api).detect({ text: row.text, output: "replace" });
    const [name, email] = result.replacements;
    expect(row.text.slice(name!.start, name!.end)).toBe(row.nameSlice);
    expect(row.text.slice(email!.start, email!.end)).toBe(EMAIL);
    expect([name!.start, name!.end]).toEqual(row.name_u16);
    expect([email!.start, email!.end]).toEqual(row.email_u16);
    expect([name!.codePointStart, name!.codePointEnd]).toEqual(row.name_cp);
    expect([email!.codePointStart, email!.codePointEnd]).toEqual(row.email_cp);
    for (const d of result.detections) expect(row.text.slice(d.start, d.end)).toBe(d.text);
  });

  it.each(ROWS)("converts against the text that was sent: $name", async (row) => {
    const api = api200(row.text, { name: row.name_cp, email: row.email_cp });
    await clientWith(api).detect({ text: row.text });
    expect(api.requests).toHaveLength(1);
    const sent = (JSON.parse(api.requests[0]!.bodyText) as { text: string }).text;
    expect(sent === row.text).toBe(true);
  });

  it("reads a text getter once per detect() call", async () => {
    let n = 0;
    const params = {
      get text() {
        n++;
        return NFC;
      },
    } as DetectParams;
    const api = api200(NFC, { name: [7, 11], email: [18, 33] });
    const result = await clientWith(api).detect(params);
    expect(n).toBe(1);
    expect([result.detections[0]!.start, result.detections[0]!.end]).toEqual([9, 13]);
  });

  it("is not exported from the package entry", () => {
    expect("toUtf16Offsets" in sdk).toBe(false);
  });
});

describe("toUtf16Offsets", () => {
  it("leaves an empty result unchanged", () => {
    const result = { detections: [] as Detection[] };
    toUtf16Offsets(result, NFC);
    expect(result).toStrictEqual({ detections: [] });
    const withEmptyReplacements = { detections: [] as Detection[], replacements: [] as Replacement[] };
    toUtf16Offsets(withEmptyReplacements, NFC);
    expect(withEmptyReplacements).toStrictEqual({ detections: [], replacements: [] });
  });

  it("maps offset 0 to 0", () => {
    expect(convert("\u{1F600}ab", 0, 1)).toEqual([0, 2]);
    expect(convert("ab\u{1F600}", 0, 2)).toEqual([0, 2]);
  });

  it("maps an end after a trailing emoji to text.length", () => {
    const text = "ab\u{1F600}";
    expect(convert(text, 2, 3)).toEqual([2, text.length]);
    expect(convert(text, 0, 3)).toEqual([0, 4]);
  });

  it("shifts by 3 after a ZWJ family (5 code points, 8 units)", () => {
    const family = "\u{1F468}‍\u{1F469}‍\u{1F467}";
    expect([...family].length).toBe(5);
    expect(family.length).toBe(8);
    const text = `${family} Zé`;
    const [s, e] = convert(text, 6, 8);
    expect([s, e]).toEqual([9, 11]);
    expect(text.slice(s, e)).toBe("Zé");
  });

  it("handles a flag (two regional indicators)", () => {
    const text = "\u{1F1F5}\u{1F1F9} Ana";
    expect(convert(text, 3, 6)).toEqual([5, 8]);
    expect(convert(text, 0, 2)).toEqual([0, 4]);
    expect(text.slice(0, 4)).toBe("\u{1F1F5}\u{1F1F9}");
  });

  it("counts a lone surrogate as one code point and one unit", () => {
    expect(convert("\uD83Dx Ana", 3, 6)).toEqual([3, 6]);
    expect(convert("\uD83D\uD83D Ana", 3, 6)).toEqual([3, 6]);
    expect(convert("\uDE00a\u{1F600}b", 3, 4)).toEqual([4, 5]);
    expect(convert("x\uD83D", 0, 2)).toEqual([0, 2]);
  });

  it("accepts start === end as an empty slice", () => {
    const text = "\u{1F600}a";
    expect(convert(text, 1, 1)).toEqual([2, 2]);
    expect(text.slice(2, 2)).toBe("");
    expect(convert(text, 2, 2)).toEqual([3, 3]);
    expect(convert(BMP, 4, 4)).toEqual([4, 4]);
  });

  it("handles adjacent astral characters", () => {
    const text = "\u{1F600}\u{1F601}\u{1F602}";
    expect(convert(text, 1, 2)).toEqual([2, 4]);
    expect(convert(text, 0, 3)).toEqual([0, 6]);
    expect(convert(text, 2, 3)).toEqual([4, 6]);
  });

  it("rewrites detections and replacements in place and keeps the raw values", () => {
    const d = det(7, 11);
    const r = rep(18, 33);
    toUtf16Offsets({ detections: [d], replacements: [r] }, NFC);
    expect(d).toStrictEqual({ ...det(7, 11), start: 9, end: 13 });
    expect(r).toStrictEqual({ ...rep(18, 33), start: 20, end: 35 });
  });

  it.each(["a\u{1F44B}\u{1F3FD}b", "é́\u{1F600}x", "\u{1F468}‍\u{1F469}‍\u{1F467} Zé", "\uD83Dx\u{1F600}"])(
    "slices every code-point range i <= j of %j like [...text]",
    (text) => {
      const chars = [...text];
      for (let i = 0; i <= chars.length; i++) {
        for (let j = i; j <= chars.length; j++) {
          const [s, e] = convert(text, i, j);
          expect(text.slice(s, e), `range ${i}-${j}`).toBe(chars.slice(i, j).join(""));
        }
      }
    },
  );
});

/** The exact "could not read" error, scanned for the text and the key. */
async function expectUnreadable(run: Promise<unknown> | (() => unknown), path: string) {
  const err = await expectSdkError(run, OpamiProtectError, SECRETS);
  expect(err.message).toBe(`The API returned a response the SDK could not read (${path}).`);
  expect(err.mayHaveRun).toBe(true);
  expect(err.cause).toBe(undefined);
  return err;
}

describe("bounds errors through the client", () => {
  it("end past the end of an astral text", async () => {
    const api = api200(NFC, { name: [7, 11], email: [18, 34] });
    await expectUnreadable(clientWith(api).detect({ text: NFC }), "detections[1].end");
  });

  it("end past the end of a BMP-only text (the fast path checks too)", async () => {
    const api = api200(BMP, { name: [4, 8], email: [15, 31] });
    await expectUnreadable(clientWith(api).detect({ text: BMP }), "detections[1].end");
    const first = api200(BMP, { name: [4, 31], email: [15, 30] });
    await expectUnreadable(clientWith(first).detect({ text: BMP }), "detections[0].end");
  });

  it("start after end", async () => {
    const api = api200(NFC, { name: [11, 7], email: [18, 33] });
    await expectUnreadable(clientWith(api).detect({ text: NFC }), "detections[0].start");
  });

  it("end past the end on a replacement", async () => {
    const body = {
      request_id: "req_offsets",
      model: "protect-v1",
      detections: [],
      usage: { characters: 1, cost_eur: "0" },
      replaced_text: "replaced",
      replacements: [{ start: 18, end: 34, type: "contact.email", value: "ana@example.com" }],
    };
    const api = respond(body);
    await expectUnreadable(clientWith(api).detect({ text: NFC, output: "replace" }), "replacements[0].end");
  });

  it("start after end on a replacement", async () => {
    const body = {
      request_id: "req_offsets",
      model: "protect-v1",
      detections: [],
      usage: { characters: 1, cost_eur: "0" },
      replaced_text: "replaced",
      replacements: [{ start: 11, end: 7, type: "person.name.first", value: "Ana" }],
    };
    const api = respond(body);
    await expectUnreadable(clientWith(api).detect({ text: NFC, output: "replace" }), "replacements[0].start");
  });

  it("a bad replacement after good detections throws", async () => {
    const body = wireBody(NFC, { name: [7, 11], email: [18, 33] }, "replace");
    (body["replacements"] as { end: number }[])[1]!.end = 34;
    const bad = respond(body);
    await expectUnreadable(clientWith(bad).detect({ text: NFC, output: "replace" }), "replacements[1].end");
  });
});

describe("no half-conversion", () => {
  it("leaves every detection unconverted when a replacement is out of range", async () => {
    const text = "\u{1F600} José";
    const d = det(2, 6);
    const r = rep(2, 99);
    await expectUnreadable(() => toUtf16Offsets({ detections: [d], replacements: [r] }, text), "replacements[0].end");
    expect(d.start).toBe(d.codePointStart);
    expect(d.end).toBe(d.codePointEnd);
    expect(r.start).toBe(2);
  });

  it("checks every entry before rewriting on BMP and astral text alike", async () => {
    const d = det(0, 1);
    const later = det(5, 3);
    await expectUnreadable(() => toUtf16Offsets({ detections: [d, later] }, "\u{1F600}abcdef"), "detections[1].start");
    expect([d.start, d.end]).toEqual([0, 1]);
  });
});
