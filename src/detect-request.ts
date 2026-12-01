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

/**
 * Builds the JSON body: an allowlist of six wire fields in a fixed order.
 * `text`, `seed` and `output` are the values `#detect` read once from `params.text`, `params.seed` and
 * `params.output`; none of these is read from `params` here (TS-25: the values sent are the values removed
 * from errors; TS-15: the output sent is the output the result is checked against).
 */
export function buildDetectBody(
  params: DetectParams,
  text: DetectParams["text"],
  seed: DetectParams["seed"],
  output: DetectParams["output"],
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
  return JSON.stringify(body);
}
