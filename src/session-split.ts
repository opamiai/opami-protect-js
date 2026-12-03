// Internal and pure (TS-47 "Splitting"): cuts a long text into overlapping parts, counted in code points.

/** Default part size in code points: the production API's `PROTECT_MAX_TEXT_CHARS`. */
export const DEFAULT_SESSION_MAX_CHARS = 20_000;
export const MIN_SESSION_MAX_CHARS = 1_000;
export const MAX_SESSION_MAX_CHARS = 1_000_000;
/** The largest overlap between two consecutive parts, in code points. */
export const SESSION_OVERLAP = 200;
/** The smallest overlap between two consecutive parts, in code points. */
export const SESSION_MIN_OVERLAP = 100;

export const MAX_CHARS_MESSAGE = "session: maxChars must be an integer from 1000 to 1000000";

/** One part of a split text: the exact slice `[cpStart, cpEnd)` (code points), which starts at `utf16Start`. */
export interface Part {
  text: string;
  utf16Start: number;
  cpStart: number;
  cpEnd: number;
  /** Only Unicode `White_Space` (the API's whitespace, Rust `char::is_whitespace`), or empty. */
  blank: boolean;
}

/** Unicode `White_Space`, never `\s`: they differ on U+FEFF (not whitespace for the API) and U+0085 (whitespace). */
const WHITE_SPACE = /^\p{White_Space}$/u;
const BLANK = /^\p{White_Space}*$/u;
const SENTENCE_ENDS = new Set([".", "!", "?", "…", "。", "！", "？"]);

/** True when `value` is an integer from 1,000 to 1,000,000. */
export function isValidMaxChars(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= MIN_SESSION_MAX_CHARS &&
    value <= MAX_SESSION_MAX_CHARS
  );
}

/** Checks the `maxChars` option (an option, not content: TS-12 holds). */
export function checkMaxChars(value: unknown): number {
  if (!isValidMaxChars(value)) throw new RangeError(MAX_CHARS_MESSAGE);
  return value;
}

/** True when `s` is made only of the API's whitespace (or is empty). */
export function isBlank(s: string): boolean {
  return BLANK.test(s);
}

function isSpace(cp: string | undefined): boolean {
  return cp !== undefined && WHITE_SPACE.test(cp);
}

/** The text up to `e` ends with `\n[ \t\r]*\n` (a blank line). */
function isParagraphCut(cps: string[], e: number): boolean {
  if (cps[e - 1] !== "\n") return false;
  let i = e - 2;
  while (i >= 0 && (cps[i] === " " || cps[i] === "\t" || cps[i] === "\r")) i--;
  return i >= 0 && cps[i] === "\n";
}

/** A sentence end then whitespace (a CRLF after the sentence end stays whole). */
function isSentenceCut(cps: string[], e: number): boolean {
  if (!isSpace(cps[e - 1])) return false;
  const before = cps[e - 2] === "\r" && cps[e - 1] === "\n" ? cps[e - 3] : cps[e - 2];
  return before !== undefined && SENTENCE_ENDS.has(before);
}

function isLineCut(cps: string[], e: number): boolean {
  return cps[e - 1] === "\n";
}

function isSpaceCut(cps: string[], e: number): boolean {
  return isSpace(cps[e - 1]);
}

const TIERS = [isParagraphCut, isSentenceCut, isLineCut, isSpaceCut];

/**
 * The end of the part that starts at `s`: the last border in the second half of the window `(s + max/2, s + max]`,
 * tier by tier; else the last whitespace in the window that leaves room for the overlap; else a hard cut.
 */
function cutAt(cps: string[], s: number, maxChars: number, overlap: number): number {
  const high = s + maxChars;
  const low = s + Math.floor(maxChars / 2);
  for (const tier of TIERS) {
    for (let e = high; e > low; e--) if (tier(cps, e)) return e;
  }
  for (let e = low; e > s + overlap; e--) if (isSpaceCut(cps, e)) return e;
  return high;
}

/** The smallest start in `[e - overlap, e - minOverlap]` right after whitespace, else `e - overlap`. */
function nextStart(cps: string[], e: number, overlap: number, minOverlap: number): number {
  for (let p = e - overlap; p <= e - minOverlap; p++) if (isSpace(cps[p - 1])) return p;
  return e - overlap;
}

/**
 * Splits `text` into parts of at most `maxChars` code points that cover it in order, consecutive parts
 * overlapping by `minOverlap` to `overlap` code points. A text of at most `maxChars` code points (`""` included)
 * is one part. Code points are never split, so no surrogate pair is cut. `maxChars` must be checked already.
 */
export function splitText(
  text: string,
  maxChars: number,
  overlap: number = SESSION_OVERLAP,
  minOverlap: number = SESSION_MIN_OVERLAP,
): Part[] {
  const cps = Array.from(text);
  const n = cps.length;
  if (n <= maxChars) return [{ text, utf16Start: 0, cpStart: 0, cpEnd: n, blank: isBlank(text) }];

  // utf16[i] = UTF-16 index of code point i
  const utf16 = new Uint32Array(n + 1);
  for (let i = 0, u = 0; i < n; i++) {
    utf16[i] = u;
    u += cps[i]!.length;
    utf16[i + 1] = u;
  }
  const ranges: Array<[number, number]> = [];
  let s = 0;
  while (n - s > maxChars) {
    const e = cutAt(cps, s, maxChars, overlap);
    ranges.push([s, e]);
    s = nextStart(cps, e, overlap, minOverlap);
  }
  ranges.push([s, n]);
  return ranges.map(([a, b]) => {
    const part = text.slice(utf16[a], utf16[b]);
    return { text: part, utf16Start: utf16[a]!, cpStart: a, cpEnd: b, blank: isBlank(part) };
  });
}
