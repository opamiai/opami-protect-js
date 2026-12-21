import type { DetectParams, Detection, DetectUsage, LabelTable, Placeholder } from "./detect-types.js";
import { NO_PLACEHOLDERS_MESSAGE, type MappedDetectResponse } from "./detect-response.js";
import { restore } from "./restore.js";
import { OpamiProtectError } from "./errors.js";

/**
 * Options of `client.protect()`: the detect options without `output`, `seed` and `locale`.
 * The output is always "placeholders", and the API accepts `seed` and `locale` only with "replace".
 */
export type ProtectOptions = Omit<DetectParams, "text" | "output" | "seed" | "locale"> & {
  output?: never;
  seed?: never;
  locale?: never;
};

/** The result of `client.protect()`. */
export interface ProtectResult {
  /** The input with every kept detection replaced by a placeholder such as `[PERSON_1]` (the API's `placeholder_text`). */
  text: string;
  /**
   * One entry per placeholder. Keep these (or the whole result) if you restore later: the API keeps
   * nothing, and neither does the SDK.
   */
  placeholders: Placeholder[];
  /** Detections in the ORIGINAL input text: offsets index the text passed to `protect()`, not `text`. */
  detections: Detection[];
  /** What the call used and cost. */
  usage: DetectUsage;
  /** The API's id for this request; quote it to support. */
  requestId: string;
  /** The time the model itself took, in whole milliseconds; `null` if the API did not send it. */
  modelMs: number | null;
  /**
   * Only when the call sent `labels`: the whole updated label table. Send it with the next text of the
   * conversation, or use `client.conversation()`, which does it for you. It holds the real details: store it as
   * carefully as the original text.
   */
  labels?: LabelTable;
  /**
   * Puts the original details back into `s` (for example an LLM answer), using this result's
   * placeholders. Same rules as the standalone `restore(s, placeholders)`. It is not enumerable, so
   * `JSON.stringify`, `structuredClone` and spread do not copy it. To restore from stored data, call
   * `restore(s, stored.placeholders)`.
   */
  readonly restore: (s: string) => string;
}

/** The same string as the detect guard's message (TS-15), so both checks fail the same way. */
export const PROTECT_NO_PLACEHOLDERS_MESSAGE = NO_PLACEHOLDERS_MESSAGE;

/** Pure. Builds the detect params for protect(): drops text/output/seed/locale from options, then sets text and output. */
export function toProtectDetectParams(
  text: string,
  options: ProtectOptions | null | undefined,
): DetectParams {
  const rest = { ...(options ?? {}) } as Partial<DetectParams> & Record<string, unknown>;
  delete rest.text;
  delete rest.output;
  delete rest.seed;
  delete rest.locale;
  return { ...rest, text, output: "placeholders" };
}

/** Pure. Turns a mapped placeholders-mode detect response into a ProtectResult with a bound restore. */
export function toProtectResult(result: MappedDetectResponse): ProtectResult {
  const placeholderText = result.placeholderText;
  const placeholders = result.placeholders;
  if (typeof placeholderText !== "string" || !Array.isArray(placeholders)) {
    throw new OpamiProtectError(PROTECT_NO_PLACEHOLDERS_MESSAGE, { mayHaveRun: true });
  }
  const out = {
    text: placeholderText,
    placeholders,
    detections: result.detections,
    usage: result.usage,
    requestId: result.requestId,
    modelMs: result.modelMs,
  } as ProtectResult;
  if (result.labels !== undefined) out.labels = result.labels;
  Object.defineProperty(out, "restore", {
    value: (s: string): string => restore(s, placeholders),
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return out;
}
