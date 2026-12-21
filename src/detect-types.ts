/** What the API returns for a detect call. */
export type DetectOutput = "detections" | "placeholders" | "replace";

/** Language hint for detection. Other strings (for example "pt-BR") are accepted and sent as given. */
export type DetectLocale =
  | "auto"
  | "en"
  | "pt"
  | "fr"
  | "es"
  | "de"
  | "it"
  | "nl"
  | (string & {});

/** One spelling that a placeholder stands for, in a label table. Send entries back exactly as you received them. */
export interface LabelEntry {
  /** The label, of the form `[WORD_n]`, for example `"[PERSON_1]"`. Several entries can share one placeholder. */
  placeholder: string;
  /** One spelling the placeholder stands for, 1 to 1,000 bytes. The first entry of a placeholder is the value to put back when you restore. */
  text: string;
  /** The detection type of this spelling, for example `"person.name.full"`. Optional; at most 100 bytes. */
  type?: string;
}

/**
 * A label table: it keeps the same placeholder for the same thing across the calls of one conversation.
 * At most 5,000 entries, and 256 KiB of entry text in all. `{}` starts a new table. The API stores nothing:
 * keep the `labels` of each result and send it, unchanged, with the next text. It holds the real details, so
 * store it as carefully as the original text. Use one table per conversation and per end customer.
 */
export interface LabelTable {
  /** The language of the labels. `"auto"` or no value means the language is chosen from the text. The result returns the language used. */
  language?: string;
  /** The known spellings, in the order you received them. Left out or empty for a new table. */
  entries?: LabelEntry[];
}

export interface DetectParams {
  /**
   * The text to scan. Sent byte for byte: no trimming and no normalisation.
   * Must be a string; any other value is refused with `OpamiProtectError` before any request. Its content is
   * not checked by the SDK: an empty or whitespace-only text is sent and the API answers `InvalidTextError`.
   */
  text: string;
  /** Model to use. Defaults to "protect-v1" and is always sent explicitly. */
  model?: "protect-v1" | (string & {});
  /**
   * Entity types to leave out of the detection. Sent as given; the API checks the entries and their number
   * (`InvalidRequestError`, `UnknownCategoryError`).
   */
  exclude?: readonly string[];
  /**
   * What the response carries besides `detections`:
   * - `"detections"` (the default when left out): where the personal details are and what type they are.
   * - `"placeholders"`: also `placeholderText` and `placeholders`. Each detail becomes a placeholder such as `[PERSON_1]`; `restore()` puts the real details back.
   * - `"replace"`: also `replacedText` and `replacements`. Most details become realistic fake data of the same type. Replace is in beta and is billed at 2x: the same text costs twice as much as with `"detections"` or `"placeholders"`.
   *
   * Placeholders and replace are pseudonymisation, not anonymity: anything the model misses stays in the text, and the rest of the text can still identify a person.
   */
  output?: DetectOutput;
  /**
   * Only with output `"replace"` (beta, billed at 2x). The same seed, text and detections give the same fake values. 1 to 128 UTF-8 bytes.
   * Sent exactly as given; the SDK does not check it. With any other output, or outside 1 to 128 bytes, the API refuses the call with 400 `invalid_request`.
   * Replace is pseudonymisation, not anonymity.
   */
  seed?: string;
  /**
   * Only with output `"replace"` (beta, billed at 2x). The language of the fake values: `"auto"` or one of `"en"`, `"pt"`, `"fr"`, `"es"`, `"de"`, `"it"`, `"nl"`; a region such as `"pt-BR"` is accepted.
   * Sent exactly as given; the SDK does not check it. With any other output, or an unsupported value, the API refuses the call with 400 `invalid_request`.
   * Replace is pseudonymisation, not anonymity.
   */
  locale?: DetectLocale;
  /**
   * Only with output `"placeholders"`. A label table that keeps the labels the same across the calls of one
   * conversation: send the `labels` of the previous result with the next text, or `{}` to start a table.
   * The result has the updated table in `labels`. See `client.conversation()` for a helper that does this for you.
   * Cannot be sent with an `idempotencyKey`, and the SDK sends no `Idempotency-Key` header when it sends `labels`.
   * With another output, or together with `idempotencyKey`, the call throws `OpamiProtectError` before any request.
   * The table is not billed: only the characters of `text` are. Cloud API only.
   */
  labels?: LabelTable;
  /**
   * Sent as the Idempotency-Key header, never in the body. When left out, the SDK sends a fresh
   * random UUID for this call. Every retry of the call sends the same key, so a retried call is
   * never charged twice. Once a call has charged anything, its key is used up for 24 hours.
   * Sending the key again returns a 409 idempotency_key_reused error while that call has charged or
   * is still running. If the call ended with nothing charged (429 model_busy, 503
   * model_unavailable), the key is free and sending it again runs the call normally. Use your own
   * key (1 to 255 visible ASCII characters, for example an order ID) only for one logical operation.
   */
  idempotencyKey?: string;
  /**
   * Aborts this call. Aborting stops the request in flight, or the wait before a retry, at once, and the call
   * rejects with `signal.reason` itself (not wrapped). No retry starts after an abort. A signal that has already
   * aborted rejects before any request is sent. The SDK never aborts this signal itself.
   */
  signal?: AbortSignal;
  /**
   * Per-attempt timeout for this call, in milliseconds. Overrides the client's `timeout`. A number greater
   * than 0 and at most 2147483647; `undefined` or `null` uses the client's `timeout`.
   */
  timeout?: number;
}

/** One detected span of personal data. */
export interface Detection {
  /** The detected text, exactly as it appears in the submitted text. */
  text: string;
  /** Detected type, e.g. "person.name.first". "unknown" for spans the model did not type. */
  type: string;
  /** Start of the span as a UTF-16 index into the submitted text (use with `text.slice`). */
  start: number;
  /** End of the span (exclusive) as a UTF-16 index into the submitted text. */
  end: number;
  /** Start as the API sent it: a Unicode code point index. Same as the Python SDK's `start`. */
  codePointStart: number;
  /** End (exclusive) as the API sent it: a Unicode code point index. */
  codePointEnd: number;
  /** Opaque id; detections of the same entity in one response share it. */
  entityId: string;
  /**
   * The model's confidence in this detection, from 0 to 1. Not calibrated: 0.95 does not mean right 95% of the
   * time, so choose a cut-off from your own data. Exactly 1 where the model gives no score (checksum-validated
   * values such as an IBAN, rule matches, untyped spans) and when the API is older than the score.
   */
  score: number;
}

/** What the call used and cost. */
export interface DetectUsage {
  /** Characters billed for this call. */
  characters: number;
  /** Cost in euros as a decimal string, e.g. "0.00001800", kept as a string so no precision is lost. */
  costEur: string;
}

/** One placeholder in `placeholderText` (output "placeholders"). */
export interface Placeholder {
  /** The placeholder as it appears in `placeholderText`, e.g. "[NAME_1]". */
  placeholder: string;
  /** Opaque id of the entity; matches `entityId` on its detections. */
  entityId: string;
  /** Detected type of the entity, e.g. "person.name.first". */
  type: string;
  /** The entity's first mention in the submitted text. */
  text: string;
}

/** One fake value in `replacedText` (output "replace"). */
export interface Replacement {
  /** Start of the fake value as a UTF-16 index into `replacedText`. */
  start: number;
  /** End of the fake value (exclusive) as a UTF-16 index into `replacedText`. */
  end: number;
  /** Start as the API sent it: a Unicode code point index. */
  codePointStart: number;
  /** End (exclusive) as the API sent it: a Unicode code point index. */
  codePointEnd: number;
  /** Detected type of the replaced span, e.g. "person.name.first". */
  type: string;
  /** The fake value written into `replacedText`. */
  value: string;
}

/** The result of `detect()`. TS-15 adds the per-output fields. */
export interface DetectResultBase {
  /** The API's id for this request; quote it to support. */
  requestId: string;
  /** The model that ran. */
  model: string;
  /** The detected spans of personal data, in the order the API sent them. */
  detections: Detection[];
  /** What the call used and cost. */
  usage: DetectUsage;
  /**
   * The time the model itself took, in whole milliseconds: no queue, billing or network, so the time you
   * measure is longer. `null` if the API did not send it.
   */
  modelMs: number | null;
}

/** Result of `detect()` with output "placeholders". */
export interface PlaceholdersDetectResult extends DetectResultBase {
  /** The submitted text with each detected entity replaced by its placeholder, e.g. "Ligue para [PERSON_1]". */
  placeholderText: string;
  /** One entry per placeholder in `placeholderText`; pass them to `restore()` to put the real details back. */
  placeholders: Placeholder[];
  /**
   * Only when the call sent `labels`: the whole updated table, your entries in your order and then the new ones.
   * Send it with the next text of the conversation. With a table, each placeholder's `text` in `placeholders` is
   * the first value of its label. It holds the real details: store it as carefully as the original text.
   */
  labels?: LabelTable;
}

/**
 * Result of `detect()` with output "replace" (beta, billed at 2x).
 * Most details become realistic fake data of the same type; sensitive categories are generalised, and types without a realistic generator get a typed placeholder such as `[LEGAL_COURT_1]`.
 * This is pseudonymisation, not anonymity: anything the model misses stays in the text, among the fakes. `restore()` does not apply to replace output.
 */
export interface ReplaceDetectResult extends DetectResultBase {
  /** The submitted text with each detected entity replaced by a fake value (output "replace", beta, billed at 2x). */
  replacedText: string;
  /** One entry per fake value in `replacedText` (output "replace", beta, billed at 2x). */
  replacements: Replacement[];
}

/** The result of `detect()` for a given output; the default is the base result (output "detections"). */
export type DetectResult<O extends DetectOutput = "detections"> = O extends "placeholders"
  ? PlaceholdersDetectResult
  : O extends "replace"
    ? ReplaceDetectResult
    : DetectResultBase;
