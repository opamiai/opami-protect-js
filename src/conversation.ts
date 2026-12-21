// A label table held in the caller's process (the cloud API's `labels`): one conversation, many calls, the same
// placeholder for the same thing. Long texts are split without overlap and the table passes from part to part.
import { OpamiProtect } from "./client.js";
import { assertTextIsString, LABELS_IDEMPOTENCY_KEY_MESSAGE } from "./detect-request.js";
import type { DetectUsage, LabelEntry, LabelTable, Placeholder } from "./detect-types.js";
import { OpamiProtectError, TextTooLongError } from "./errors.js";
import type { ProtectOptions, ProtectResult } from "./protect.js";
import { sumModelMs } from "./detect-response.js";
import { restore } from "./restore.js";
import {
  checkMaxChars,
  DEFAULT_SESSION_MAX_CHARS,
  MIN_SESSION_MAX_CHARS,
  splitText,
  type Part,
} from "./session-split.js";
import { isAborted, noop, sumDecimals, waitTurn } from "./session.js";

/** Options of `client.conversation()`. */
export interface ConversationOptions {
  /**
   * The most Unicode code points sent in one request. Longer texts are split into parts of at most this size.
   * An integer from 1,000 to 1,000,000; default 20,000 (the production API limit). When a part is still too long
   * for the API (413 `text_too_long`), the call halves this value (not below 1,000) for the rest of that call only.
   */
  maxChars?: number;
}

/**
 * Options of `conversation.protect()`: those of `client.protect()` without `idempotencyKey` and `labels`.
 * The API refuses a label table together with an idempotency key, and the conversation sends the table itself.
 */
export type ConversationProtectOptions = Omit<ProtectOptions, "idempotencyKey" | "labels"> & {
  idempotencyKey?: never;
  labels?: never;
};

/** The result of `conversation.protect()`. */
export interface ConversationProtectResult {
  /** The whole text with its labels, such as `[PERSON_1]`. The same thing has the same label in every call of the conversation. */
  text: string;
  /** The placeholders this text uses, in order of first appearance. Each `text` is the first value of its label. */
  placeholders: Placeholder[];
  /** The conversation's whole table after this call. Also `conversation.labels`. It holds the real details. */
  labels: LabelTable;
  /** Summed over the parts sent. */
  usage: DetectUsage;
  /** One request id per part that was sent, in order. */
  requestIds: string[];
  /** The model's time summed over the parts sent, in whole milliseconds; `null` if any part did not report it. */
  modelMs: number | null;
  /** Puts the real details back into `s` with the table of this result. Not enumerable. */
  readonly restore: (s: string) => string;
}

const CONSTRUCTOR_MESSAGE = "conversation: use client.conversation()";

/** Copies a label table, keeping only the wire fields. Throws a `TypeError` naming only a field or index. */
function copyTable(value: unknown): LabelTable {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new TypeError("conversation: labels must be an object");
  const v = value as Record<string, unknown>;
  const out: LabelTable = {};
  if (v["language"] !== undefined && v["language"] !== null) {
    if (typeof v["language"] !== "string") throw new TypeError("conversation: labels.language must be a string");
    out.language = v["language"];
  }
  const entries = v["entries"];
  if (entries !== undefined && entries !== null) {
    if (!Array.isArray(entries)) throw new TypeError("conversation: labels.entries must be an array");
    out.entries = (entries as unknown[]).map((raw, i) => {
      if (raw === null || typeof raw !== "object") throw new TypeError(`conversation: labels.entries[${i}] must be an object`);
      const e = raw as Record<string, unknown>;
      if (typeof e["placeholder"] !== "string" || typeof e["text"] !== "string") {
        throw new TypeError(`conversation: labels.entries[${i}] must have string placeholder and text`);
      }
      const entry: LabelEntry = { placeholder: e["placeholder"], text: e["text"] };
      if (e["type"] !== undefined && e["type"] !== null) {
        if (typeof e["type"] !== "string") throw new TypeError(`conversation: labels.entries[${i}].type must be a string`);
        entry.type = e["type"];
      }
      return entry;
    });
  }
  return out;
}

/**
 * A conversation: texts protected one after another with one label table, so the same person keeps the same
 * placeholder in every call. Create one with `client.conversation()`, passing a saved `labels` to continue.
 *
 * - `protect(text)` sends the table with the text, keeps the updated table and returns the protected text.
 *   Calls on one conversation run one after another, in call order, because each needs the table of the one before.
 * - A text longer than `maxChars` code points is split (at a paragraph, else a sentence, else a line, else a space;
 *   no overlap) and the table passes from part to part. Parts that are only whitespace are not sent.
 * - `restore(answer)` puts the real details back: each placeholder becomes the text of its first entry, and a
 *   placeholder that is not in the table stays as written.
 * - `labels` is a plain object you can save with `JSON.stringify` and load with `client.conversation(saved)`.
 *   It holds the real details: store it as carefully as the original text. The API keeps nothing.
 * - Use one conversation per end customer. Never share a table across customers.
 * - The API refuses a table together with an `Idempotency-Key`, so these calls send no key and `protect()` takes
 *   no `idempotencyKey`. A 429 is still retried (the API never admitted the call), and so is a connection that failed before the request was sent; a 408 or 503 is not, because without a key a replay of a call that may have run could be charged twice.
 */
export class Conversation {
  readonly #client: OpamiProtect;
  readonly #maxChars: number;
  #table: LabelTable;
  #queue: Promise<unknown> = Promise.resolve();

  /** Not public: use `client.conversation()`. */
  constructor(token: typeof TOKEN, client: OpamiProtect, table: LabelTable, maxChars: number) {
    if (token !== TOKEN) throw new TypeError(CONSTRUCTOR_MESSAGE);
    this.#client = client;
    this.#table = table;
    this.#maxChars = maxChars;
  }

  /**
   * Protects `text` with this conversation's labels and keeps the updated table. Options are those of
   * `client.protect()` except `idempotencyKey`; `model`, `exclude`, `signal` and `timeout` go to every part.
   *
   * If a part fails, its error is rethrown unchanged and the table is not changed; the earlier parts of the
   * call were billed. Aborting the signal stops the call before the next part, or, while the call still waits
   * for earlier calls, at once; it rejects with `signal.reason` and sends nothing more.
   */
  async protect(text: string, options?: ConversationProtectOptions | null): Promise<ConversationProtectResult> {
    // Synchronous up to the queue: the checks run before any request, and the call takes its place at once.
    assertTextIsString(text);
    const base: Record<string, unknown> = { ...(options ?? {}) };
    if (base["idempotencyKey"] != null) throw new OpamiProtectError(LABELS_IDEMPOTENCY_KEY_MESSAGE, { mayHaveRun: false });
    delete base["idempotencyKey"];
    delete base["labels"];
    const signal = base["signal"];
    if (isAborted(signal)) throw signal.reason; // before the queue: no request, queue and table untouched
    const prev = this.#queue; // never rejects
    const run = waitTurn(prev, signal).then(() => this.#protect(text, base));
    // Released only once the earlier calls settled: a later call never overtakes an earlier running one.
    this.#queue = prev.then(() => run).then(noop, noop);
    return run;
  }

  async #protect(text: string, base: Record<string, unknown>): Promise<ConversationProtectResult> {
    const signal = base["signal"];
    let maxChars = this.#maxChars; // a 413 halves it for this call only
    let parts = splitText(text, maxChars, 0, 0);
    let table: LabelTable = this.#table;
    const pieces: string[] = [];
    const placeholders = new Map<string, Placeholder>();
    const sent: ProtectResult[] = [];
    let i = 0;
    while (i < parts.length) {
      const part: Part = parts[i]!;
      // The API refuses whitespace-only text, so a blank part of a multi-part text is copied, not sent, unless
      // every part is blank: then part 1 is sent as is, for the API's own InvalidTextError.
      if (parts.length > 1 && part.blank && !(i === 0 && parts.every((p) => p.blank))) {
        pieces.push(part.text);
        i++;
        continue;
      }
      if (isAborted(signal)) throw signal.reason;
      let result: ProtectResult;
      try {
        result = await this.#client.protect(part.text, { ...base, labels: table });
      } catch (err) {
        if (err instanceof TextTooLongError && maxChars > MIN_SESSION_MAX_CHARS) {
          // Adapting to a 413: halve maxChars, re-split the rest of the text from this part's start.
          maxChars = Math.max(MIN_SESSION_MAX_CHARS, Math.floor(maxChars / 2));
          const rest = splitText(text.slice(part.utf16Start), maxChars, 0, 0).map((p) => ({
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
      const next = result.labels;
      if (next === undefined) throw new OpamiProtectError("conversation: the result has no label table", { mayHaveRun: true });
      table = next;
      pieces.push(result.text);
      for (const p of result.placeholders) if (!placeholders.has(p.placeholder)) placeholders.set(p.placeholder, p);
      sent.push(result);
      i++;
    }
    this.#table = table; // atomic: only once every part succeeded
    const snapshot = copyTable(table);
    const out = {
      text: pieces.join(""),
      placeholders: [...placeholders.values()],
      labels: snapshot,
      usage: {
        characters: sent.reduce((sum, r) => sum + r.usage.characters, 0),
        costEur: sumDecimals(sent.map((r) => r.usage.costEur)),
      },
      requestIds: sent.map((r) => r.requestId),
      modelMs: sumModelMs(sent),
    } as ConversationProtectResult;
    Object.defineProperty(out, "restore", {
      value: (s: string): string => restore(s, snapshot),
      enumerable: false,
      writable: false,
      configurable: false,
    });
    return out;
  }

  /**
   * Puts the real details back into `s` (for example an LLM answer) with the conversation's table: each placeholder
   * becomes the text of its first entry, and a placeholder that is not in the table stays as written. Same rules
   * as the standalone `restore(s, labels)`. Pure: no network.
   */
  restore(s: string): string {
    return restore(s, this.#table);
  }

  /** A fresh copy of the table: a plain object for `JSON.stringify`. It holds the real details. */
  get labels(): LabelTable {
    return copyTable(this.#table);
  }

  /** The table, so `JSON.stringify(conversation)` saves it. It holds the real details. */
  toJSON(): LabelTable {
    return copyTable(this.#table);
  }

  /** What `util.inspect(conversation)` and `console.log(conversation)` show: the number of entries, never a value. */
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `OpamiProtectConversation { entries: ${this.#table.entries?.length ?? 0} }`;
  }

  /** `String(conversation)` is `[object OpamiProtectConversation]`. */
  get [Symbol.toStringTag](): string {
    return "OpamiProtectConversation";
  }
}

/** Not exported from the package: only `client.conversation()` can build a Conversation. */
const TOKEN: unique symbol = Symbol("OpamiProtectConversation");

/** Internal: what `client.conversation(labels, options)` returns. */
export function createConversation(
  client: OpamiProtect,
  labels: LabelTable | null | undefined,
  options: ConversationOptions | null | undefined,
): Conversation {
  const table = copyTable(labels);
  const maxChars = options?.maxChars === undefined ? DEFAULT_SESSION_MAX_CHARS : checkMaxChars(options.maxChars);
  return new Conversation(TOKEN, client, table, maxChars);
}
