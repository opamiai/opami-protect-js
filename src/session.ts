// The opt-in client-side Session (R-47, TS-47): a placeholder map held in the caller's process, long texts
// split into overlapping parts, labels linked across parts and documents by exact spelling, and a merged restore.
import { OpamiProtect } from "./client.js";
import { assertTextIsString } from "./detect-request.js";
import type { Detection, DetectUsage, Placeholder } from "./detect-types.js";
import { OpamiProtectError, TextTooLongError } from "./errors.js";
import type { ProtectOptions, ProtectResult } from "./protect.js";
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
   * label (for example `"[PERSON_1]"`).
   */
  detections: Detection[];
  /** Summed over the parts sent (the overlap between parts is billed, about 1% of a long text). */
  usage: DetectUsage;
  /** One request id per part that succeeded, in order. */
  requestIds: string[];
  /** Puts the real details back into `s` using this result's placeholders. Not enumerable. */
  readonly restore: (s: string) => string;
}

export const GUARD_MESSAGE = "session: the API placeholder text does not match its detections";
export const KEY_LENGTH_MESSAGE = "session: idempotencyKey must be 1 to 240 characters";
const COST_MESSAGE = "session: the API usage cost is not a decimal";
const CONSTRUCTOR_MESSAGE = "session: use client.session() or Session.fromJSON()";
const MAX_KEY_LENGTH = 240;
const SINGLE_TOKEN = /^\[[^[\]]+\]$/;
const NUMBERED = /^([\s\S]*)_(\d+)$/;

/** Not exported from the package: only `client.session()` and `Session.fromJSON()` can build a Session. */
const TOKEN: unique symbol = Symbol("OpamiProtectSession");

// ---------------------------------------------------------------------------------------------------------------
// The API renderer's walk (TS-47 "How the API draws placeholder text")

export type DrawStatus = "written" | "skipped" | "absorbed";

export interface DrawSpan {
  codePointStart: number;
  codePointEnd: number;
}

export interface Drawing {
  text: string;
  /** Per span, in the input order. */
  status: DrawStatus[];
  /** Per span: the index of the span whose placeholder it is written as or inside (-1 when none). */
  cover: number[];
}

/**
 * Pure. Draws placeholder text the way the API does: spans sorted by `(start, end)` in code points (stable), a
 * cursor `cur`; a span with `end <= cur` is skipped, one with `start < cur < end` is absorbed (`cur = end`), any
 * other is written (`[cur, start)` copied, then `labelOf(i)`, `cur = end`). `labelOf` is called once per written
 * span, in walk order. `text` is the text or its code points.
 */
export function drawPlaceholders(
  text: string | readonly string[],
  spans: readonly DrawSpan[],
  labelOf: (index: number) => string,
): Drawing {
  const cps = typeof text === "string" ? Array.from(text) : text;
  const order = spans.map((_, i) => i);
  order.sort(
    (a, b) =>
      spans[a]!.codePointStart - spans[b]!.codePointStart ||
      spans[a]!.codePointEnd - spans[b]!.codePointEnd ||
      a - b,
  );
  const status = new Array<DrawStatus>(spans.length);
  const cover = new Array<number>(spans.length).fill(-1);
  const out: string[] = [];
  let cur = 0;
  let last = -1;
  for (const i of order) {
    const { codePointStart: start, codePointEnd: end } = spans[i]!;
    if (end <= cur) {
      status[i] = "skipped";
      cover[i] = last;
    } else if (start < cur) {
      status[i] = "absorbed";
      cover[i] = last;
      cur = end;
    } else {
      out.push(cps.slice(cur, start).join(""), labelOf(i));
      status[i] = "written";
      cover[i] = i;
      last = i;
      cur = end;
    }
  }
  out.push(cps.slice(cur).join(""));
  return { text: out.join(""), status, cover };
}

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
// Merging parts (TS-47 "Merging parts")

interface SentPart {
  part: Part;
  result: ProtectResult;
}

interface Item {
  d: Detection; // shifted to the whole text
  part: number;
  index: number;
  repText: string;
  repType: string;
  prefix: string;
}

/** The committed map of a session, read-only during a merge. */
interface MapView {
  byText: ReadonlyMap<string, Placeholder>;
  entries: readonly Placeholder[];
  numbers: ReadonlyMap<string, number>;
  used: ReadonlySet<string>;
}

interface Merged {
  result: Omit<SessionProtectResult, "restore">;
  staged: Placeholder[];
}

function guardFail(): OpamiProtectError {
  return new OpamiProtectError(GUARD_MESSAGE, { mayHaveRun: true });
}

/** Step 5: each part's own drawing must equal its `placeholderText`, with one entry per written entity. */
function guardPart(sent: SentPart): void {
  const { part, result } = sent;
  const entries = new Map<string, Placeholder>();
  for (const e of result.placeholders) if (!entries.has(e.entityId)) entries.set(e.entityId, e);
  const written = new Set<string>();
  const drawing = drawPlaceholders(part.text, result.detections, (i) => {
    const entityId = result.detections[i]!.entityId;
    const entry = entries.get(entityId);
    if (entry === undefined) throw guardFail();
    written.add(entityId);
    return entry.placeholder;
  });
  for (const e of result.placeholders) if (!written.has(e.entityId)) throw guardFail();
  if (drawing.text !== result.text) throw guardFail();
}

const overlaps = (a: Detection, b: Detection): boolean =>
  a.codePointStart < b.codePointEnd && b.codePointStart < a.codePointEnd;
const cpLength = (d: Detection): number => d.codePointEnd - d.codePointStart;

function byPosition(a: Item, b: Item): number {
  return (
    a.d.codePointStart - b.d.codePointStart ||
    a.d.codePointEnd - b.d.codePointEnd ||
    a.part - b.part ||
    a.index - b.index
  );
}

/** Pure. Merges the parts sent for `text` into one result; the new entries are only staged. */
function mergeParts(text: string, parts: readonly SentPart[], map: MapView): Merged {
  for (const p of parts) guardPart(p);

  // Steps 1-3: shift, de-duplicate between parts only, pick each detection's representative.
  let kept: Item[] = [];
  parts.forEach(({ part, result }, k) => {
    const entries = new Map<string, Placeholder>();
    for (const e of result.placeholders) if (!entries.has(e.entityId)) entries.set(e.entityId, e);
    const candidates = kept.filter((x) => x.d.codePointEnd > part.cpStart); // earlier parts only
    const removed = new Set<Item>();
    const items: Item[] = result.detections.map((d0, index) => {
      const d: Detection = {
        ...d0,
        start: d0.start + part.utf16Start,
        end: d0.end + part.utf16Start,
        codePointStart: d0.codePointStart + part.cpStart,
        codePointEnd: d0.codePointEnd + part.cpStart,
      };
      const entry = entries.get(d0.entityId);
      if (entry !== undefined) {
        return { d, part: k, index, repText: entry.text, repType: entry.type, prefix: prefixOf(entry.placeholder) };
      }
      const sameType =
        result.placeholders.find((e) => e.type === d0.type) ?? map.entries.find((e) => e.type === d0.type);
      return {
        d,
        part: k,
        index,
        repText: d0.text,
        repType: d0.type,
        prefix: sameType === undefined ? "OTHER" : prefixOf(sameType.placeholder),
      };
    });
    items.sort(byPosition);
    const add: Item[] = [];
    for (const item of items) {
      const K = candidates.filter((x) => !removed.has(x) && overlaps(x.d, item.d));
      if (K.length === 0) {
        add.push(item);
      } else if (K.every((x) => cpLength(item.d) > cpLength(x.d))) {
        for (const x of K) removed.add(x);
        add.push(item);
      }
    }
    kept = kept.filter((x) => !removed.has(x)).concat(add);
  });
  kept.sort(byPosition);

  // Step 4: draw the whole text; written spans get (or stage) the label of their representative text.
  const staged: Placeholder[] = [];
  const stagedByText = new Map<string, Placeholder>();
  const numbers = new Map(map.numbers);
  const used = new Set(map.used);
  const lookup = (t: string): Placeholder | undefined => map.byText.get(t) ?? stagedByText.get(t);
  const labels = new Array<string>(kept.length);
  const order: Placeholder[] = [];
  const inText = new Set<string>();
  const drawing = drawPlaceholders(
    Array.from(text),
    kept.map((x) => x.d),
    (i) => {
      const item = kept[i]!;
      let entry = lookup(item.repText);
      if (entry === undefined) {
        let n = (numbers.get(item.prefix) ?? 0) + 1;
        while (used.has(`[${item.prefix}_${n}]`)) n++;
        const placeholder = `[${item.prefix}_${n}]`;
        numbers.set(item.prefix, n);
        used.add(placeholder);
        entry = { placeholder, entityId: placeholder, type: item.repType, text: item.repText };
        staged.push(entry);
        stagedByText.set(item.repText, entry);
      }
      if (!inText.has(entry.placeholder)) {
        inText.add(entry.placeholder);
        order.push(entry);
      }
      labels[i] = entry.placeholder;
      return entry.placeholder;
    },
  );
  // Skipped and absorbed spans, after the walk: their representative's label if known, else their cover's.
  kept.forEach((item, i) => {
    if (drawing.status[i] === "written") return;
    const known = lookup(item.repText);
    const cover = drawing.cover[i]!;
    labels[i] = known !== undefined ? known.placeholder : cover >= 0 ? labels[cover]! : "";
  });

  // Steps 6-7.
  const detections = kept.map((x, i) => ({ ...x.d, entityId: labels[i]! }));
  const usage: DetectUsage = {
    characters: parts.reduce((sum, p) => sum + p.result.usage.characters, 0),
    costEur: sumDecimals(parts.map((p) => p.result.usage.costEur)),
  };
  return {
    result: {
      text: drawing.text,
      placeholders: order.map(copyEntry),
      detections,
      usage,
      requestIds: parts.map((p) => p.result.requestId),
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

function isAborted(signal: unknown): signal is AbortSignal {
  return typeof AbortSignal !== "undefined" && signal instanceof AbortSignal && signal.aborted;
}

const noop = (): void => undefined;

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
   * were billed. Aborting the signal stops the call before the next part, with `signal.reason`.
   */
  async protect(text: string, options?: ProtectOptions | null): Promise<SessionProtectResult> {
    // Synchronous up to the queue: the checks run before any request, and the call takes its place at once.
    assertTextIsString(text);
    const keyPrefix = readKeyPrefix(options);
    const base: Record<string, unknown> = { ...(options ?? {}) };
    delete base["idempotencyKey"];
    const run = this.#queue.then(() => this.#protect(text, base, keyPrefix));
    this.#queue = run.then(noop, noop);
    return run;
  }

  async #protect(text: string, base: Record<string, unknown>, keyPrefix: string | undefined): Promise<SessionProtectResult> {
    const signal = base["signal"];
    let parts = splitText(text, this.#maxChars);
    const sent: SentPart[] = [];
    let requests = 0;
    let i = 0;
    while (i < parts.length) {
      const part = parts[i]!;
      // Blank parts (TS-47): the API refuses whitespace-only text, so a blank part of a multi-part text is not
      // sent, unless every part is blank: then part 1 is sent as is, for the API's own InvalidTextError.
      if (parts.length > 1 && part.blank && !(i === 0 && parts.every((p) => p.blank))) {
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
      sent.push({ part, result });
      i++;
    }
    const merged = mergeParts(text, sent, {
      byText: this.#byText,
      entries: this.#entries,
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
