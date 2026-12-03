// TS-47 "Splitting": the pure splitter of the Session (T-83).
import { describe, expect, it } from "vitest";
import {
  checkMaxChars,
  DEFAULT_SESSION_MAX_CHARS,
  isBlank,
  MAX_CHARS_MESSAGE,
  splitText,
  type Part,
} from "../src/session-split.js";
import { expectSdkError } from "./helpers/leak-scan.js";

const cpLen = (s: string) => Array.from(s).length;

/** Every invariant of TS-47: coverage in order, exact slices, size, overlap 100..200 at a whitespace border (unless hard cut). */
function checkParts(text: string, parts: Part[], maxChars: number, { hardCutsAllowed = false } = {}) {
  const cps = Array.from(text);
  expect(parts.length).toBeGreaterThan(0);
  expect(parts[0]!.cpStart).toBe(0);
  expect(parts.at(-1)!.cpEnd).toBe(cps.length);
  for (const [i, p] of parts.entries()) {
    expect(p.text).toBe(cps.slice(p.cpStart, p.cpEnd).join(""));
    expect(text.slice(p.utf16Start, p.utf16Start + p.text.length)).toBe(p.text);
    expect(cpLen(p.text)).toBeLessThanOrEqual(maxChars);
    expect(p.blank).toBe(/^\p{White_Space}*$/u.test(p.text));
    // never a lone surrogate at either end
    expect(p.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    if (i > 0) {
      const prev = parts[i - 1]!;
      expect(p.cpStart).toBeGreaterThan(prev.cpStart);
      const overlap = prev.cpEnd - p.cpStart;
      expect(overlap).toBeGreaterThanOrEqual(100);
      expect(overlap).toBeLessThanOrEqual(200);
      const atSpace = /^\p{White_Space}$/u.test(cps[p.cpStart - 1]!);
      if (!atSpace) expect(overlap).toBe(200);
      if (!hardCutsAllowed) expect(/^\p{White_Space}$/u.test(cps[prev.cpEnd - 1]!)).toBe(true);
    }
  }
}

function words(n: number, word: string): string {
  return Array.from({ length: n }, (_, i) => `${word}${i}`).join(" ");
}

describe("splitText", () => {
  it("a text of at most maxChars code points is one part, sent as is", () => {
    for (const t of ["", "   ", "Ana Silva", "é".repeat(1000), "😀".repeat(1000)]) {
      const parts = splitText(t, 1000);
      expect(parts).toEqual([{ text: t, utf16Start: 0, cpStart: 0, cpEnd: Array.from(t).length, blank: isBlank(t) }]);
    }
  });

  it("counts code points, not UTF-16 units: 1,000 emoji (2,000 units) is one part at 1,000", () => {
    expect(splitText("😀".repeat(1000), 1000)).toHaveLength(1);
    expect(splitText("😀".repeat(1001), 1000).length).toBeGreaterThan(1);
  });

  it("generated texts: emoji, accents, CRLF and no whitespace keep every invariant", () => {
    const texts: Array<[string, number, boolean]> = [
      [words(20_000, "palavra"), 20_000, false],
      [words(5_000, "José😀Ação"), 1_000, false],
      [Array.from({ length: 3000 }, (_, i) => `Line ${i} is here.\r\n`).join(""), 1_000, false],
      [Array.from({ length: 800 }, (_, i) => `Paragraph ${i}.\n\nNext one!`).join(" "), 1_000, false],
      ["😀".repeat(5_500), 1_000, true],
      ["x".repeat(3_333), 1_000, true],
      ["a😀é".repeat(2_000), 1_000, true],
    ];
    for (const [t, max, hard] of texts) checkParts(t, splitText(t, max), max, { hardCutsAllowed: hard });
  });

  it("prefers a blank line, then a sentence end, then a line break, then a space, in the second half", () => {
    const filler = (n: number) => "w ".repeat(n / 2);
    // blank line at ~700 and sentence end at ~900: the blank line wins
    const t1 = `${filler(700)}\n\n${filler(200)}Done. ${filler(2000)}`;
    const p1 = splitText(t1, 1000);
    expect(p1[0]!.text.endsWith("\n\n")).toBe(true);
    // sentence end beats a later line break
    const t2 = `${filler(700)}Done. ${filler(100)}\n${filler(2000)}`;
    const p2 = splitText(t2, 1000)[0]!.text;
    expect(p2.endsWith("Done. ")).toBe(true);
    // a CRLF after a sentence end stays whole
    const t5 = Array.from({ length: 300 }, (_, i) => `Line ${i} is here.\r\n`).join("");
    for (const p of splitText(t5, 1000).slice(0, -1)) expect(p.text.endsWith(".\r\n")).toBe(true);
    // a line break beats plain spaces
    const t3 = `${filler(800)}\n${filler(2000)}`;
    expect(splitText(t3, 1000)[0]!.text.endsWith("\n")).toBe(true);
    // a blank line in the FIRST half does not count
    const t4 = `${filler(200)}\n\n${filler(3000)}`;
    expect(splitText(t4, 1000)[0]!.text.endsWith("\n\n")).toBe(false);
  });

  it("only whitespace in the first half: cut there; no whitespace at all: hard cut at maxChars", () => {
    const t = `${"a ".repeat(200)}${"b".repeat(3000)}`;
    const parts = splitText(t, 1000);
    expect(parts[0]!.cpEnd).toBe(400);
    checkParts(t, parts, 1000, { hardCutsAllowed: true });
    const hard = splitText("z".repeat(2500), 1000);
    expect(hard[0]!.cpEnd).toBe(1000);
    expect(hard[1]!.cpStart).toBe(800);
  });

  it("no surrogate pair is split on a hard cut", () => {
    const t = "😀".repeat(2500);
    for (const p of splitText(t, 1000)) expect(p.text).toMatch(/^(😀)+$/u);
  });

  it("the blank flag uses \\p{White_Space}: U+FEFF is not blank, U+0085 and U+3000 are", () => {
    expect(isBlank("")).toBe(true);
    expect(isBlank(" \n\t\u0085\u3000")).toBe(true);
    expect(isBlank("\uFEFF")).toBe(false);
    expect(isBlank("\uFEFF ")).toBe(false);
    const t = `Ana ${" ".repeat(5000)} Ana`;
    const parts = splitText(t, 1000);
    expect(parts.filter((p) => p.blank).length).toBeGreaterThan(0);
    expect(parts[0]!.blank).toBe(false);
    expect(parts.at(-1)!.blank).toBe(false);
  });

  it("maxChars must be an integer from 1,000 to 1,000,000", async () => {
    expect(DEFAULT_SESSION_MAX_CHARS).toBe(20_000);
    for (const ok of [1000, 20_000, 1_000_000]) expect(checkMaxChars(ok)).toBe(ok);
    for (const bad of [999, 1_000_001, 1000.5, NaN, Infinity, "2000", null, 0, -1]) {
      expect((await expectSdkError(() => checkMaxChars(bad), RangeError)).message).toBe(MAX_CHARS_MESSAGE);
    }
  });
});
