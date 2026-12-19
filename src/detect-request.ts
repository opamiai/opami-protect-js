import type { DetectParams } from "./detect-types.js";
import { OpamiProtectError } from "./errors.js";

export const DEFAULT_MODEL = "protect-v1";
export const DETECT_PATH = "/v1/detect";

/** Fixed text: never contains the value, its type name or its contents (TS-25 Rule 1). */
export const TEXT_TYPE_MESSAGE = "The text of this call must be a string.";

/** R-12's only local check. Throws before any request; mayHaveRun is false because nothing was sent. */
export function assertTextIsString(text: unknown): asserts text is string {
  if (typeof text !== "string") {
    throw new OpamiProtectError(TEXT_TYPE_MESSAGE, { mayHaveRun: false });
  }
}

export const LABELS_TYPE_MESSAGE =
  "The labels option must be an object, for example { entries: [] }. Pass {} to start a new table.";
export const LABELS_OUTPUT_MESSAGE = 'The labels option works only with output "placeholders".';
export const LABELS_IDEMPOTENCY_KEY_MESSAGE =
  "The labels option cannot be used together with an idempotencyKey: the API refuses both together. Leave the key out.";

/**
 * Throws before any request when `labels` is set and cannot be sent: not an object, an output other than
 * "placeholders", or an idempotency key. `undefined` and `null` mean no table. Messages never hold a value.
 * A table's content is not checked here: the API answers `InvalidRequestError` for a table it refuses.
 */
export function assertLabelsUsable(labels: unknown, output: unknown, idempotencyKey: unknown): void {
  if (labels === undefined || labels === null) return;
  if (typeof labels !== "object" || Array.isArray(labels)) {
    throw new OpamiProtectError(LABELS_TYPE_MESSAGE, { mayHaveRun: false });
  }
  if (output !== "placeholders") throw new OpamiProtectError(LABELS_OUTPUT_MESSAGE, { mayHaveRun: false });
  if (idempotencyKey !== undefined && idempotencyKey !== null) {
    throw new OpamiProtectError(LABELS_IDEMPOTENCY_KEY_MESSAGE, { mayHaveRun: false });
  }
}

/**
 * Builds the JSON body: an allowlist of seven wire fields in a fixed order (`labels` last, and only when set).
 * `text`, `seed` and `output` are the values `#detect` read once from `params.text`, `params.seed` and
 * `params.output`, and `labels` the one `#detect` read from `params.labels`; none of these is read from `params` here (TS-25: the values sent are the values removed
 * from errors; TS-15: the output sent is the output the result is checked against).
 */
export function buildDetectBody(
  params: DetectParams,
  text: DetectParams["text"],
  seed: DetectParams["seed"],
  output: DetectParams["output"],
  labels?: DetectParams["labels"],
): string {
  const model = params.model;
  const exclude = params.exclude;
  const locale = params.locale;
  const body: Record<string, unknown> = {
    model: model ?? DEFAULT_MODEL,
    text,
  };
  if (exclude != null) body["exclude"] = exclude;
  if (output != null) body["output"] = output;
  if (seed != null) body["seed"] = seed;
  if (locale != null) body["locale"] = locale;
  if (labels != null) body["labels"] = labels;
  return JSON.stringify(body);
}
