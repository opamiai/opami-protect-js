import type { Detection, Replacement } from "./detect-types.js";
import { unreadable } from "./detect-response.js";

/** Any UTF-16 surrogate unit, paired or lone. No `u` flag, so lone surrogates match too. */
const SURROGATE = /[\uD800-\uDFFF]/;

type Span = Detection | Replacement;

/**
 * Checks every entry against the code-point length before anything is rewritten:
 * all detections by index, then all replacements by index.
 */
function checkBounds(detections: Span[], replacements: Span[] | undefined, cpLength: number): void {
  checkList(detections, "detections", cpLength);
  if (replacements !== undefined) checkList(replacements, "replacements", cpLength);
}

function checkList(entries: Span[], name: string, cpLength: number): void {
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.codePointEnd > cpLength) throw unreadable(`${name}[${i}].end`);
    if (e.codePointStart > e.codePointEnd) throw unreadable(`${name}[${i}].start`);
  }
}

function rewrite(entries: Span[], table: Uint32Array): void {
  for (const e of entries) {
    e.start = table[e.codePointStart]!;
    e.end = table[e.codePointEnd]!;
  }
}

/**
 * Rewrites `start`/`end` on every detection and replacement from the API's code-point
 * offsets (`codePointStart`/`codePointEnd`) to UTF-16 offsets into `text`, so that
 * `text.slice(start, end)` is the detected span. One pass over `text` (O(n + d)).
 * Throws `unreadable(path)` when an offset is outside `text` or `start > end`.
 * `text` must be the exact string that was sent.
 */
export function toUtf16Offsets(
  result: { detections: Detection[]; replacements?: Replacement[] },
  text: string,
): void {
  const { detections, replacements } = result;
  if (detections.length === 0 && (replacements === undefined || replacements.length === 0)) return;

  if (!SURROGATE.test(text)) {
    // No surrogates: a code-point index is the UTF-16 index; start/end already hold it.
    checkBounds(detections, replacements, text.length);
    return;
  }

  let max = 0;
  for (const d of detections) if (d.codePointEnd > max) max = d.codePointEnd;
  if (replacements !== undefined) for (const r of replacements) if (r.codePointEnd > max) max = r.codePointEnd;

  // table[cp] = UTF-16 index of code point cp, for cp up to max (or the end of the text).
  const n = text.length;
  const table = new Uint32Array(Math.min(max, n) + 1);
  let u = 0;
  let cp = 0;
  while (u < n) {
    table[cp] = u;
    if (cp === max) break;
    const c = text.charCodeAt(u);
    if (c >= 0xd800 && c <= 0xdbff && u + 1 < n) {
      const next = text.charCodeAt(u + 1);
      u += next >= 0xdc00 && next <= 0xdfff ? 2 : 1;
    } else {
      u += 1;
    }
    cp += 1;
  }
  let cpLength = max; // when the walk stopped at max, every end is ≤ max ≤ the real length
  if (u >= n) {
    table[cp] = n;
    cpLength = cp;
  }

  checkBounds(detections, replacements, cpLength);
  rewrite(detections, table);
  if (replacements !== undefined) rewrite(replacements, table);
}
