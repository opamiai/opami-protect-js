// TS-47 "How the API draws placeholder text": the pure drawPlaceholders walk (T-83).
import { describe, expect, it } from "vitest";
import { drawPlaceholders, sumDecimals } from "../src/session.js";

const span = (codePointStart: number, codePointEnd: number) => ({ codePointStart, codePointEnd });

describe("drawPlaceholders", () => {
  // pseudo.rs renders this case with a hand-made mask (0, 15), giving "[PERSON_1] paid.". The detect path masks the
  // merged spans, here (0, 20), so the API's own output for these detections is "[PERSON_1].".
  it("pseudo.rs case with the detect path's merged mask: the chain is written once, the rest absorbed", () => {
    const labels = ["[PERSON_1]", "[PERSON_2]", "[ORG_1]"];
    const calls: number[] = [];
    const d = drawPlaceholders("Ana Silvana Lda paid.", [span(0, 9), span(4, 15), span(12, 20)], (i) => {
      calls.push(i);
      return labels[i]!;
    });
    expect(d.text).toBe("[PERSON_1].");
    expect(calls).toEqual([0]); // one entry
    expect(d.status).toEqual(["written", "absorbed", "absorbed"]);
    expect(d.cover).toEqual([0, 0, 0]);
  });

  it("a nested span (wholly inside) is skipped", () => {
    const d = drawPlaceholders("Call Ana Silva now", [span(5, 14), span(9, 14)], () => "[P_1]");
    expect(d.text).toBe("Call [P_1] now");
    expect(d.status).toEqual(["written", "skipped"]);
    expect(d.cover).toEqual([0, 0]);
  });

  it("sorts by (start, end); equal spans keep the order of detections", () => {
    const d = drawPlaceholders("ab Ana cd", [span(3, 6), span(3, 6), span(0, 2)], (i) => `[X_${i}]`);
    expect(d.text).toBe("[X_2] [X_0] cd");
    expect(d.status).toEqual(["written", "skipped", "written"]);
    // the shorter of two spans with the same start comes first and absorbs nothing: the longer one is absorbed
    const e = drawPlaceholders("Ana Silva x", [span(0, 9), span(0, 3)], (i) => `[Y_${i}]`);
    expect(e.text).toBe("[Y_1] x");
    expect(e.status).toEqual(["absorbed", "written"]);
  });

  it("works in code points: emoji before and inside spans", () => {
    const text = "😀 José 😀 Ana😀Silva!";
    // code points: 😀=0, ' '=1, José=2..6, ' '=6, 😀=7, ' '=8, Ana😀Silva=9..18, !=18
    const d = drawPlaceholders(text, [span(2, 6), span(9, 18)], (i) => (i === 0 ? "[P_1]" : "[P_2]"));
    expect(d.text).toBe("😀 [P_1] 😀 [P_2]!");
  });

  it("touching spans are both written; an empty span list copies the text", () => {
    expect(drawPlaceholders("AnaBea", [span(0, 3), span(3, 6)], (i) => `[P_${i}]`).text).toBe("[P_0][P_1]");
    expect(drawPlaceholders("plain", [], () => "x").text).toBe("plain");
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
