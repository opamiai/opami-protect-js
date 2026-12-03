// TS-47 "How the SDK uses the API's placeholder text": the pure readPart guard and the findCut border (T-83).
import { describe, expect, it } from "vitest";
import { OpamiProtectError } from "../src/index.js";
import { findCut, GUARD_MESSAGE, readPart, sumDecimals } from "../src/session.js";
import type { Placeholder } from "../src/detect-types.js";
import { expectSdkError } from "./helpers/leak-scan.js";

const span = (codePointStart: number, codePointEnd: number) => ({ codePointStart, codePointEnd });
const entry = (placeholder: string, text: string, type = "person.name"): Placeholder => ({
  placeholder,
  entityId: `${type}#${placeholder}`,
  type,
  text,
});

async function expectGuard(fn: () => unknown): Promise<void> {
  const err = await expectSdkError(fn, OpamiProtectError);
  expect(err.message).toBe(GUARD_MESSAGE);
  expect(err.mayHaveRun).toBe(true);
}

describe("readPart", () => {
  const ANA = entry("[PERSON_1]", "Ana Silva");

  it("an overlapping chain is one merged interval with one token", () => {
    // Ana Silva(0..9), Silvana Lda(4..15), Lda paid(12..20): merged 0..20, so the text after it is ".".
    const out = readPart("Ana Silvana Lda paid.", [span(0, 9), span(4, 15), span(12, 20)], "[PERSON_1].", [ANA]);
    expect(out).toEqual([{ start: 0, end: 20, entry: ANA }]);
  });

  it("a nested span adds no interval", () => {
    const out = readPart("Call Ana Silva now", [span(5, 14), span(9, 14)], "Call [PERSON_1] now", [ANA]);
    expect(out.map((i) => [i.start, i.end])).toEqual([[5, 14]]);
  });

  it("touching spans stay two intervals; detections are sorted first", () => {
    const bea = entry("[PERSON_2]", "Bea");
    const out = readPart("AnaBea", [span(3, 6), span(0, 3)], "[PERSON_1][PERSON_2]", [entry("[PERSON_1]", "Ana"), bea]);
    expect(out.map((i) => [i.start, i.end, i.entry.text])).toEqual([
      [0, 3, "Ana"],
      [3, 6, "Bea"],
    ]);
  });

  it("works in code points: emoji before and inside spans", () => {
    const text = "😀 José 😀 Ana😀Silva!";
    // code points: 😀=0, ' '=1, José=2..6, ' '=6, 😀=7, ' '=8, Ana😀Silva=9..18, !=18
    const p1 = entry("[P_1]", "José");
    const p2 = entry("[P_2]", "Ana😀Silva");
    const out = readPart(text, [span(2, 6), span(9, 18)], "😀 [P_1] 😀 [P_2]!", [p1, p2]);
    expect(out.map((i) => i.entry)).toEqual([p1, p2]);
  });

  it("the same entry may be used twice; an entry used by no interval is not an error", () => {
    const ghost = entry("[PERSON_9]", "Ghost");
    const out = readPart("Ana Silva and Ana Silva", [span(0, 9), span(14, 23)], "[PERSON_1] and [PERSON_1]", [ANA, ghost]);
    expect(out.map((i) => i.entry)).toEqual([ANA, ANA]);
  });

  it("no detections: the text is copied", () => {
    expect(readPart("plain", [], "plain", [])).toEqual([]);
  });

  it("a gap that differs, a token that is not an entry, and a wrong token count each throw the fixed error", async () => {
    const text = "Hello Ana Silva.";
    await expectGuard(() => readPart(text, [span(6, 15)], "Hallo [PERSON_1].", [ANA]));
    await expectGuard(() => readPart(text, [span(6, 15)], "Hello [PERSON_1]!", [ANA]));
    await expectGuard(() => readPart(text, [span(6, 15)], "Hello [PERSON_2].", [ANA]));
    await expectGuard(() => readPart(text, [span(6, 15)], "Hello [PERSON_1][PERSON_1].", [ANA]));
    await expectGuard(() => readPart(text, [span(6, 15)], "Hello Ana Silva.", [ANA]));
    await expectGuard(() => readPart(text, [], "Hello [PERSON_1].", [ANA]));
    await expectGuard(() => readPart(text, [span(6, 15)], "Hello [PERSON_1].", []));
  });

  it("a span outside the part or empty throws the fixed error", async () => {
    await expectGuard(() => readPart("Ana", [span(0, 4)], "[PERSON_1]", [ANA]));
    await expectGuard(() => readPart("Ana", [span(1, 1)], "Ana", [ANA]));
  });
});

describe("findCut", () => {
  it("is the smallest offset in [lo, hi] that no span strictly contains", () => {
    expect(findCut(10, 20, [])).toBe(10);
    expect(findCut(10, 20, [span(5, 12)])).toBe(12);
    expect(findCut(10, 20, [span(10, 15)])).toBe(10); // a span that starts at lo does not contain it
    expect(findCut(10, 20, [span(5, 12), span(11, 16), span(14, 15)])).toBe(16);
  });

  it("is undefined when spans cover every offset of the overlap", () => {
    expect(findCut(10, 20, [span(5, 21)])).toBeUndefined();
    expect(findCut(10, 20, [span(5, 20), span(15, 25)])).toBeUndefined();
    expect(findCut(10, 20, [span(5, 20)])).toBe(20);
  });
});

describe("sumDecimals", () => {
  it("sums exact decimal strings with the largest scale, no floats", () => {
    expect(sumDecimals(["0.00001800", "0.00000200"])).toBe("0.00002000");
    expect(sumDecimals(["0.1", "0.2"])).toBe("0.3");
    expect(sumDecimals(["1.5", "2", "0.25"])).toBe("3.75");
    expect(sumDecimals(["7"])).toBe("7");
  });
});
