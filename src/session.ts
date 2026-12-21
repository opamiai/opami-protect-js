// The opt-in client-side Session (R-47, TS-47): a placeholder map held in the caller's process, long texts
// split into overlapping parts, labels linked across parts and documents by exact spelling, and a merged restore.
import { OpamiProtect } from "./client.js";
import { assertTextIsString } from "./detect-request.js";
import type { Detection, DetectUsage, Placeholder } from "./detect-types.js";
import { OpamiProtectError, TextTooLongError } from "./errors.js";
import type { ProtectOptions, ProtectResult } from "./protect.js";
import { sumModelMs } from "./detect-response.js";
import { restore } from "./restore.js";
import {
  checkMaxChars,
  DEFAULT_SESSION_MAX_CHARS,
  isValidMaxChars,
  MAX_CHARS_MESSAGE,
  MIN_SESSION_MAX_CHARS,
  splitText,
  type Part,
} from "./session-split.js";

/** Options of `client.session()`. */
export interface SessionOptions {
  /**
   * The most Unicode code points sent in one request. Longer texts are split into parts of at most this size,
   * with 100 to 200 code points of overlap. An integer from 1,000 to 1,000,000; default 20,000 (the production
   * API limit). On-premise users whose `PROTECT_MAX_TEXT_CHARS` is lower pass their own value. When a part is
   * still too long for the API (413 `text_too_long`), the session halves this value (not below 1,000) and keeps
   * the lower value.
   */
  maxChars?: number;
}

/** What `session.toJSON()` returns and `Session.fromJSON()` takes. It holds the real details: store it as carefully as the original text. */
export interface SessionData {
  version: 1;
  /** The session's current `maxChars` (lowered after a 413). */
  maxChars: number;
  /** Every session entry, in creation order; `entityId` equals `placeholder`. */
  placeholders: Placeholder[];
}

/** The result of `session.protect()`. */
export interface SessionProtectResult {
  /** The whole document with session placeholders such as `[PERSON_1]`. */
  text: string;
  /** The session entries this document's `text` uses, in order of first appearance. */
  placeholders: Placeholder[];
  /**
   * The detections kept after the parts were merged, sorted by position. Offsets index the ORIGINAL document
   * (`start`/`end` in UTF-16, `codePointStart`/`codePointEnd` as the API counts), and `entityId` is the session
   * label (for example `"[PERSON_1]"`). A detection the API wrote no placeholder entry for (its span was inside
   * another one) gets the session label of the placeholder that covers it in `text` and adds nothing to the map.
   */
  detections: Detection[];
  /** Summed over the parts sent (the overlap between parts is billed, about 1% of a long text). */
  usage: DetectUsage;
  /** One request id per part that succeeded, in order. */
  requestIds: string[];
  /** The model's time summed over the parts sent, in whole milliseconds; `null` if any part did not report it. */
  modelMs: number | null;
  /** Puts the real details back into `s` using this result's placeholders. Not enumerable. */
  readonly restore: (s: string) => string;
}

export const GUARD_MESSAGE = "session: the API placeholder text does not match its detections";
export const NO_BORDER_MESSAGE = "session: no safe border between parts";
export const KEY_LENGTH_MESSAGE = "session: idempotencyKey must be 1 to 240 characters";
const COST_MESSAGE = "session: the API usage cost is not a decimal";
const CONSTRUCTOR_MESSAGE = "session: use client.session() or Session.fromJSON()";
const MAX_KEY_LENGTH = 240;
const SINGLE_TOKEN = /^\[[^[\]]+\]$/;
const NUMBERED = /^([\s\S]*)_(\d+)$/;

/** Not exported from the package: only `client.session()` and `Session.fromJSON()` can build a Session. */
const TOKEN: unique symbol = Symbol("OpamiProtectSession");

// ---------------------------------------------------------------------------------------------------------------
// Small pure helpers

/** The inner text of a placeholder without its final `_<digits>`; `"OTHER"` when it is not one token. */
function prefixOf(placeholder: string): string {
  if (!SINGLE_TOKEN.test(placeholder)) return "OTHER";
  const inner = placeholder.slice(1, -1);
  const m = NUMBERED.exec(inner);
  const prefix = m === null ? inner : m[1]!;
  return prefix === "" ? "OTHER" : prefix;
}

/** `[prefix, n]` of a placeholder; n = 0 when it has no final `_<digits>`. */
function numberOf(placeholder: string): [string, number] {
  const inner = placeholder.slice(1, -1);
  const m = NUMBERED.exec(inner);
  if (m === null) return [inner, 0];
  const n = Number(m[2]);
  return [m[1]!, Number.isSafeInteger(n) ? n : 0];
}

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

/** Exact sum of decimal strings (no floats), with the largest number of decimals among them. */
export function sumDecimals(values: readonly string[]): string {
  let scale = 0;
  const parsed = values.map((v) => {
    const m = typeof v === "string" ? DECIMAL.exec(v) : null;
    if (m === null) throw new OpamiProtectError(COST_MESSAGE, { mayHaveRun: true });
    const frac = m[2] ?? "";
    if (frac.length > scale) scale = frac.length;
    return [m[1]!, frac] as const;
  });
  let total = 0n;
  for (const [int, frac] of parsed) total += BigInt(int + frac.padEnd(scale, "0"));
  const digits = total.toString().padStart(scale + 1, "0");
  return scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

function copyEntry(e: Placeholder): Placeholder {
  return { placeholder: e.placeholder, entityId: e.entityId, type: e.type, text: e.text };
}

function withRestore(result: Omit<SessionProtectResult, "restore">): SessionProtectResult {
  const placeholders = result.placeholders.map(copyEntry); // restore keeps its own copy
  Object.defineProperty(result, "restore", {
    value: (s: string): string => restore(s, placeholders),
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return result as SessionProtectResult;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading one part's own placeholder text (TS-47 "How the SDK uses the API's placeholder text", Greg, thread 8166,
// option 1: the session never redraws, it relabels the API's text)

/** A merged interval of one part's detections (code points into the part) and the entry whose token replaced it. */
export interface ReadInterval {
  start: number;
  end: number;
  entry: Placeholder;
}

function guardFail(): OpamiProtectError {
  return new OpamiProtectError(GUARD_MESSAGE, { mayHaveRun: true });
}

/**
 * Pure. The guard: sorts the part's detections, joins overlapping spans into merged intervals (spans that only touch
 * stay separate), and checks that `placeholderText` is exactly `gap_0 + T_1 + gap_1 + ... + T_m + gap_m`, where each
 * gap is the original text between intervals and each `T_i` is the `placeholder` of an entry. Returns the intervals
 * with their entries. Throws the fixed `OpamiProtectError` on any mismatch. An entry used by no interval is fine.
 */
export function readPart(
  partText: string,
  detections: ReadonlyArray<Pick<Detection, "codePointStart" | "codePointEnd">>,
  placeholderText: string,
  placeholders: readonly Placeholder[],
): ReadInterval[] {
  const cps = Array.from(partText);
  const spans = detections.map((d) => [d.codePointStart, d.codePointEnd] as const);
  for (const [s, e] of spans) {
    if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= s || e > cps.length) throw guardFail();
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<{ start: number; end: number }> = [];
  for (const [s, e] of spans) {
    const last = merged[merged.length - 1];
    if (last !== undefined && s < last.end) last.end = Math.max(last.end, e);
    else merged.push({ start: s, end: e });
  }
  if (typeof placeholderText !== "string") throw guardFail();
  const out: ReadInterval[] = [];
  let pos = 0; // UTF-16, in placeholderText
  let cur = 0; // code points, in partText
  for (const iv of merged) {
    const gap = cps.slice(cur, iv.start).join("");
    if (!placeholderText.startsWith(gap, pos)) throw guardFail();
    pos += gap.length;
    let entry: Placeholder | undefined;
    for (const e of placeholders) {
      const token = e.placeholder;
      if (typeof token !== "string" || token === "" || !placeholderText.startsWith(token, pos)) continue;
      if (entry === undefined || token.length > entry.placeholder.length) entry = e;
    }
    if (entry === undefined) throw guardFail();
    pos += entry.placeholder.length;
    out.push({ start: iv.start, end: iv.end, entry });
    cur = iv.end;
  }
  if (placeholderText.slice(pos) !== cps.slice(cur).join("")) throw guardFail();
  return out;
}

/**
 * Pure. TS-47 Merging step 2: the smallest offset in `[lo, hi]` that no span strictly contains
 * (`start < c < end` for none), or `undefined` when there is none.
 */
export function findCut(
  lo: number,
  hi: number,
  spans: ReadonlyArray<Pick<Detection, "codePointStart" | "codePointEnd">>,
): number | undefined {
  let c = lo;
  while (c <= hi) {
    let next = -1;
    for (const d of spans) if (d.codePointStart < c && c < d.codePointEnd && d.codePointEnd > next) next = d.codePointEnd;
    if (next < 0) return c;
    c = next; // every offset in [c, next) is strictly inside the span that ends at next
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Merging parts (TS-47 "Merging parts")

/** One part of the call in order: `result` is undefined for a blank part that was not sent. */
interface DonePart {
  part: Part;
  result: ProtectResult | undefined;
}

/** The committed map of a session, read-only during a merge. */
interface MapView {
  byText: ReadonlyMap<string, Placeholder>;
  numbers: ReadonlyMap<string, number>;
  used: ReadonlySet<string>;
}

interface Merged {
  result: Omit<SessionProtectResult, "restore">;
  staged: Placeholder[];
}

/** Pure. Merges the parts of `text` into one result; the new entries are only staged. */
function mergeParts(text: string, parts: readonly DonePart[], map: MapView): Merged {
  // Step 5 (guard) first: every sent part is read before anything of it is used.
  const intervals = parts.map(({ part, result }) =>
    result === undefined ? [] : readPart(part.text, result.detections, result.text, result.placeholders),
  );
  // Step 1: shift each part's detections to the whole text.
  const shifted: Detection[][] = parts.map(({ part, result }) =>
    (result?.detections ?? []).map((d) => ({
      ...d,
      start: d.start + part.utf16Start,
      end: d.end + part.utf16Start,
      codePointStart: d.codePointStart + part.cpStart,
      codePointEnd: d.codePointEnd + part.cpStart,
    })),
  );

  // Step 2: cut each overlap where no detection of either part is strictly inside.
  const cps = Array.from(text);
  const cuts = [0];
  for (let k = 1; k < parts.length; k++) {
    const c = findCut(parts[k]!.part.cpStart, parts[k - 1]!.part.cpEnd, shifted[k - 1]!.concat(shifted[k]!));
    if (c === undefined || c < cuts[k - 1]!) throw new OpamiProtectError(NO_BORDER_MESSAGE, { mayHaveRun: true });
    cuts.push(c);
  }
  cuts.push(cps.length);
  const inPiece = (k: number, start: number): boolean =>
    start >= cuts[k]! && (start < cuts[k + 1]! || (k === parts.length - 1 && start <= cuts[k + 1]!));

  // Steps 3-4: in each piece, the part's own text with each token replaced by the session label of its entry.
  const staged: Placeholder[] = [];
  const stagedByText = new Map<string, Placeholder>();
  const numbers = new Map(map.numbers);
  const used = new Set(map.used);
  const lookup = (t: string): Placeholder | undefined => map.byText.get(t) ?? stagedByText.get(t);
  const order: Placeholder[] = [];
  const inText = new Set<string>();
  const out: string[] = [];
  // The session label of each interval kept in its piece, for step 6.
  const labels: Map<ReadInterval, string>[] = parts.map(() => new Map<ReadInterval, string>());
  parts.forEach(({ part }, k) => {
    let pos = cuts[k]!;
    for (const iv of intervals[k]!) {
      const start = iv.start + part.cpStart;
      if (!inPiece(k, start)) continue;
      const { text: repText, type: repType, placeholder: token } = iv.entry;
      let entry = lookup(repText);
      if (entry === undefined) {
        const prefix = prefixOf(token);
        let n = (numbers.get(prefix) ?? 0) + 1;
        while (used.has(`[${prefix}_${n}]`)) n++;
        const placeholder = `[${prefix}_${n}]`;
        numbers.set(prefix, n);
        used.add(placeholder);
        entry = { placeholder, entityId: placeholder, type: repType, text: repText };
        staged.push(entry);
        stagedByText.set(repText, entry);
      }
      if (!inText.has(entry.placeholder)) {
        inText.add(entry.placeholder);
        order.push(entry);
      }
      labels[k]!.set(iv, entry.placeholder);
      out.push(cps.slice(pos, start).join(""), entry.placeholder);
      pos = iv.end + part.cpStart;
    }
    out.push(cps.slice(pos, cuts[k + 1]).join(""));
  });

  // Step 6: the detections of every piece. A detection with no part entry, or whose entry's text has no session
  // label (its token is only in a dropped overlap), takes the session label of the interval that covers it
  // (Greg, thread 8173, option A); it never keeps the API's part-local entityId and adds no entry.
  const detections: Detection[] = [];
  parts.forEach(({ result }, k) => {
    if (result === undefined) return;
    const entries = new Map<string, Placeholder>();
    for (const e of result.placeholders) if (!entries.has(e.entityId)) entries.set(e.entityId, e);
    shifted[k]!.forEach((d, i) => {
      if (!inPiece(k, d.codePointStart)) return;
      const entry = entries.get(d.entityId);
      let label = entry === undefined ? undefined : lookup(entry.text)?.placeholder;
      if (label === undefined) {
        const local = result.detections[i]!;
        const iv = intervals[k]!.find((v) => v.start <= local.codePointStart && local.codePointEnd <= v.end);
        label = iv === undefined ? undefined : labels[k]!.get(iv);
        if (label === undefined) throw guardFail();
      }
      detections.push({ ...d, entityId: label });
    });
  });
  detections.sort((a, b) => a.codePointStart - b.codePointStart || a.codePointEnd - b.codePointEnd);

  // Step 7: usage of the parts sent.
  const sent = parts.flatMap((p) => (p.result === undefined ? [] : [p.result]));
  const usage: DetectUsage = {
    characters: sent.reduce((sum, r) => sum + r.usage.characters, 0),
    costEur: sumDecimals(sent.map((r) => r.usage.costEur)),
  };
  return {
    result: {
      text: out.join(""),
      placeholders: order.map(copyEntry),
      detections,
      usage,
      requestIds: sent.map((r) => r.requestId),
      modelMs: sumModelMs(sent),
    },
    staged,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The Session

function readKeyPrefix(options: ProtectOptions | null | undefined): string | undefined {
  const key: unknown = options?.idempotencyKey;
  if (key === undefined || key === null) return undefined;
  if (typeof key !== "string" || key.length < 1 || key.length > MAX_KEY_LENGTH) throw new RangeError(KEY_LENGTH_MESSAGE);
  return key;
}

export function isAborted(signal: unknown): signal is AbortSignal {
  return typeof AbortSignal !== "undefined" && signal instanceof AbortSignal && signal.aborted;
}

export const noop = (): void => undefined;

/**
 * Waits for `prev` (the earlier calls on a session), or rejects with `signal.reason` as soon as the signal aborts.
 * The abort listener is removed when the wait ends either way. A non-`AbortSignal` value is ignored.
 */
export function waitTurn(prev: Promise<unknown>, signal: unknown): Promise<unknown> {
  if (typeof AbortSignal === "undefined" || !(signal instanceof AbortSignal)) return prev;
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener("abort", onAbort);
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- rejects with exactly signal.reason by contract (R-48)
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    void prev.then(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(undefined);
    });
  });
}

/**
 * A placeholder map held in your own process, for long texts and for many documents that should share labels.
 * Create one with `client.session()` (or `Session.fromJSON()` from stored data).
 *
 * - `protect(text)` returns placeholders that stay the same across every call on this session: a value already
 *   seen keeps its label, a new one gets the next free number. Linking is by EXACT spelling: "Ana Silva" in one
 *   part and "Dr. Silva" in another can stay two labels.
 * - A text longer than `maxChars` code points is split into parts (at a paragraph, else a sentence, else a
 *   space), with 100 to 200 code points of overlap so a name on a border is found whole. The overlap is billed
 *   (about 1% of a long text). Each part is an ordinary `detect` request with output "placeholders".
 * - The map is never sent to Opami: no request carries it, an earlier label or any session field.
 * - Use one session per document set and per end customer. Never share one across tenants: restoring with a
 *   shared map could put one tenant's people into another's answer.
 * - `toJSON()` holds the real details. Store it as carefully as the original text.
 */
export class Session {
  readonly #client: OpamiProtect;
  #maxChars: number;
  readonly #entries: Placeholder[] = [];
  readonly #byText = new Map<string, Placeholder>();
  readonly #numbers = new Map<string, number>();
  readonly #used = new Set<string>();
  #queue: Promise<unknown> = Promise.resolve();

  /** Not public: use `client.session()` or `Session.fromJSON()`. */
  constructor(token: typeof TOKEN, client: OpamiProtect, maxChars: number) {
    if (token !== TOKEN) throw new TypeError(CONSTRUCTOR_MESSAGE);
    this.#client = client;
    this.#maxChars = maxChars;
  }

  /**
   * Protects `text` with placeholders that are consistent across this session, splitting it when it is longer
   * than `maxChars` code points. Calls on one session run one after another, in call order.
   *
   * Options are those of `client.protect()`; `model`, `exclude`, `signal` and `timeout` go to every part.
   * `idempotencyKey` is a prefix: each request sends `<key>:<n>` (n = 1, 2, ... in the call, also for a one-part
   * text), so the key must be 1 to 240 characters. Without it, each part gets its own random key. The key only
   * protects the retries of one request: a session call cannot be resumed with the same key. On the cloud API,
   * re-running a call with the same key fails at part 1 with `IdempotencyKeyReusedError`; re-run with a new key
   * (the parts that succeeded before are billed again). On-premise has no `idempotency_key_reused`.
   *
   * If a part fails, its error is rethrown unchanged and the map is not changed; the earlier parts of the call
   * were billed. Aborting the signal stops the call before the next part, or, while the call still waits for
   * earlier calls on this session, at once; it rejects with `signal.reason` and sends nothing more.
   */
  async protect(text: string, options?: ProtectOptions | null): Promise<SessionProtectResult> {
    // Synchronous up to the queue: the checks run before any request, and the call takes its place at once.
    assertTextIsString(text);
    const keyPrefix = readKeyPrefix(options);
    const base: Record<string, unknown> = { ...(options ?? {}) };
    delete base["idempotencyKey"];
    const signal = options?.signal;
    if (isAborted(signal)) throw signal.reason; // before the queue: no request, queue and map untouched
    const prev = this.#queue; // never rejects
    const run = waitTurn(prev, signal).then(() => this.#protect(text, base, keyPrefix));
    // Released only once the earlier calls settled, even when this call was aborted while waiting: a later call
    // never overtakes an earlier running one.
    this.#queue = prev.then(() => run).then(noop, noop);
    return run;
  }

  async #protect(text: string, base: Record<string, unknown>, keyPrefix: string | undefined): Promise<SessionProtectResult> {
    const signal = base["signal"];
    let parts = splitText(text, this.#maxChars);
    const done: DonePart[] = [];
    let requests = 0;
    let i = 0;
    while (i < parts.length) {
      const part = parts[i]!;
      // Blank parts (TS-47): the API refuses whitespace-only text, so a blank part of a multi-part text is not
      // sent, unless every part is blank: then part 1 is sent as is, for the API's own InvalidTextError.
      if (parts.length > 1 && part.blank && !(i === 0 && parts.every((p) => p.blank))) {
        done.push({ part, result: undefined }); // a piece of its own text, copied unchanged
        i++;
        continue;
      }
      if (isAborted(signal)) throw signal.reason;
      requests++;
      const options = (keyPrefix === undefined ? { ...base } : { ...base, idempotencyKey: `${keyPrefix}:${requests}` }) as ProtectOptions;
      let result: ProtectResult;
      try {
        result = await this.#client.protect(part.text, options);
      } catch (err) {
        if (err instanceof TextTooLongError && this.#maxChars > MIN_SESSION_MAX_CHARS) {
          // Adapting to a 413: halve maxChars, re-split the rest of the text from this part's start.
          this.#maxChars = Math.max(MIN_SESSION_MAX_CHARS, Math.floor(this.#maxChars / 2));
          const rest = splitText(text.slice(part.utf16Start), this.#maxChars).map((p) => ({
            ...p,
            utf16Start: p.utf16Start + part.utf16Start,
            cpStart: p.cpStart + part.cpStart,
            cpEnd: p.cpEnd + part.cpStart,
          }));
          parts = parts.slice(0, i).concat(rest);
          continue;
        }
        throw err;
      }
      done.push({ part, result });
      i++;
    }
    const merged = mergeParts(text, done, {
      byText: this.#byText,
      numbers: this.#numbers,
      used: this.#used,
    });
    for (const entry of merged.staged) this.#add(entry); // atomic: only once every part succeeded
    return withRestore(merged.result);
  }

  #add(entry: Placeholder): void {
    this.#entries.push(entry);
    this.#byText.set(entry.text, entry);
    this.#used.add(entry.placeholder);
    const [prefix, n] = numberOf(entry.placeholder);
    if (n > (this.#numbers.get(prefix) ?? 0)) this.#numbers.set(prefix, n);
  }

  /** Puts the real details back into `s` with the session's merged map (same rules as `restore()`). */
  restore(s: string): string {
    return restore(s, this.#entries);
  }

  /** A fresh copy of every session entry, in creation order. It holds the real details. */
  get placeholders(): Placeholder[] {
    return this.#entries.map(copyEntry);
  }

  /** The session's data, for storing. It holds the real details: store it as carefully as the original text. */
  toJSON(): SessionData {
    return { version: 1, maxChars: this.#maxChars, placeholders: this.#entries.map(copyEntry) };
  }

  /**
   * Rebuilds a session from `toJSON()` data (also after `JSON.stringify` and `JSON.parse`); numbering and
   * linking continue. Throws a `TypeError` naming only the field or index when the data is not valid.
   */
  static fromJSON(client: OpamiProtect, data: SessionData): Session {
    if (!(client instanceof OpamiProtect)) throw new TypeError("session: client must be an OpamiProtect client");
    if (data === null || typeof data !== "object") throw new TypeError("session: data must be an object");
    const d = data as unknown as Record<string, unknown>;
    if (d["version"] !== 1) throw new TypeError("session: version must be 1");
    if (!isValidMaxChars(d["maxChars"])) throw new TypeError(MAX_CHARS_MESSAGE);
    const list = d["placeholders"];
    if (!Array.isArray(list)) throw new TypeError("session: placeholders must be an array");
    const session = new Session(TOKEN, client, d["maxChars"]);
    const seenPlaceholders = new Set<string>();
    const seenTexts = new Set<string>();
    list.forEach((raw: unknown, i) => {
      if (raw === null || typeof raw !== "object") throw new TypeError(`session: placeholders[${i}] must be an object`);
      const e = raw as Record<string, unknown>;
      const { placeholder, type, text } = e;
      if (typeof placeholder !== "string" || typeof type !== "string" || typeof text !== "string") {
        throw new TypeError(`session: placeholders[${i}] must have string placeholder, type and text`);
      }
      if (!SINGLE_TOKEN.test(placeholder)) throw new TypeError(`session: placeholders[${i}].placeholder must be one [...] token`);
      if (seenPlaceholders.has(placeholder)) throw new TypeError(`session: placeholders[${i}] repeats a placeholder`);
      if (seenTexts.has(text)) throw new TypeError(`session: placeholders[${i}] repeats a text`);
      seenPlaceholders.add(placeholder);
      seenTexts.add(text);
      session.#add({ placeholder, entityId: placeholder, type, text });
    });
    return session;
  }

  /** What `util.inspect(session)` and `console.log(session)` show: the number of entries, never a value. */
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `OpamiProtectSession { entries: ${this.#entries.length} }`;
  }

  /** `String(session)` is `[object OpamiProtectSession]`. */
  get [Symbol.toStringTag](): string {
    return "OpamiProtectSession";
  }
}

/** Internal: what `client.session(options)` returns. */
export function createSession(client: OpamiProtect, options: SessionOptions | null | undefined): Session {
  const maxChars = options?.maxChars === undefined ? DEFAULT_SESSION_MAX_CHARS : checkMaxChars(options.maxChars);
  return new Session(TOKEN, client, maxChars);
}
