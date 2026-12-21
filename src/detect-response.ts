import type { Detection, DetectResult, DetectUsage, LabelEntry, LabelTable, Placeholder, Replacement } from "./detect-types.js";
import { OpamiProtectError, apiErrorFromResponse } from "./errors.js";
import { readBodyText, type AttemptSignals } from "./transport.js";

/** Internal: DetectResult plus the mode fields when the API sent them. TS-15 narrows this. */
export type MappedDetectResponse = DetectResult & {
  placeholderText?: string;
  placeholders?: Placeholder[];
  replacedText?: string;
  replacements?: Replacement[];
  labels?: LabelTable;
};

type WireObject = Record<string, unknown>;

/**
 * A 2xx body the SDK cannot read. `path` holds only wire key names and array
 * indices, never a value. No `cause`: V8's JSON.parse message quotes the body,
 * which holds the customer's text (R-25). A 2xx means the API ran and billed it.
 */
export function unreadable(path: string): OpamiProtectError {
  return new OpamiProtectError(`The API returned a response the SDK could not read (${path}).`, { mayHaveRun: true });
}

function isPlainObject(v: unknown): v is WireObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function obj(v: unknown, path: string): WireObject {
  if (!isPlainObject(v)) throw unreadable(path);
  return v;
}

function str(v: unknown, path: string): string {
  if (typeof v !== "string") throw unreadable(path);
  return v;
}

/** A safe integer ≥ 0. */
function count(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw unreadable(path);
  return v;
}

/** An array of plain objects, each mapped by `map`. */
function list<T>(v: unknown, path: string, map: (item: WireObject, itemPath: string) => T): T[] {
  if (!Array.isArray(v)) throw unreadable(path);
  const out: T[] = [];
  for (let i = 0; i < v.length; i++) {
    const itemPath = `${path}[${i}]`;
    out.push(map(obj(v[i], itemPath), itemPath));
  }
  return out;
}

function mapDetection(d: WireObject, path: string): Detection {
  const text = str(d.text, `${path}.text`);
  const type = str(d.type, `${path}.type`);
  const codePointStart = count(d.start, `${path}.start`);
  const codePointEnd = count(d.end, `${path}.end`);
  const entityId = str(d.entity_id, `${path}.entity_id`);
  const score = d.score === undefined ? 1 : unit(d.score, `${path}.score`);
  // start/end start as code points; #detect converts them (toUtf16Offsets)
  return { text, type, start: codePointStart, end: codePointEnd, codePointStart, codePointEnd, entityId, score };
}

/** A finite number from 0 to 1. */
function unit(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) throw unreadable(path);
  return v;
}

/** The model time of several calls: their sum, or null if any call did not report it. */
export function sumModelMs(results: ReadonlyArray<{ modelMs: number | null }>): number | null {
  let total = 0;
  for (const r of results) {
    if (r.modelMs === null) return null;
    total += r.modelMs;
  }
  return total;
}

function mapPlaceholder(p: WireObject, path: string): Placeholder {
  const placeholder = str(p.placeholder, `${path}.placeholder`);
  const entityId = str(p.entity_id, `${path}.entity_id`);
  const type = str(p.type, `${path}.type`);
  const text = str(p.text, `${path}.text`);
  return { placeholder, entityId, type, text };
}

function mapLabelEntry(e: WireObject, path: string): LabelEntry {
  const placeholder = str(e.placeholder, `${path}.placeholder`);
  const text = str(e.text, `${path}.text`);
  const entry: LabelEntry = { placeholder, text };
  if (e.type != null) entry.type = str(e.type, `${path}.type`);
  return entry;
}

function mapLabels(v: unknown): LabelTable {
  const table = obj(v, "labels");
  const out: LabelTable = {};
  if (table.language != null) out.language = str(table.language, "labels.language");
  out.entries = table.entries == null ? [] : list(table.entries, "labels.entries", mapLabelEntry);
  return out;
}

function mapReplacement(r: WireObject, path: string): Replacement {
  const codePointStart = count(r.start, `${path}.start`);
  const codePointEnd = count(r.end, `${path}.end`);
  const type = str(r.type, `${path}.type`);
  const value = str(r.value, `${path}.value`);
  // start/end start as code points; #detect converts them (toUtf16Offsets)
  return { start: codePointStart, end: codePointEnd, codePointStart, codePointEnd, type, value };
}

function mapUsage(u: WireObject): DetectUsage {
  const characters = count(u.characters, "usage.characters");
  // Never parsed or rounded: "0.00001800" stays exactly that string (SB-8).
  const costEur = str(u.cost_eur, "usage.cost_eur");
  return { characters, costEur };
}

/**
 * Maps the wire JSON of a 2xx `POST /v1/detect` to the SDK's camelCase result.
 * Builds new objects from a fixed list of wire keys, so unknown keys are
 * dropped at every level; known keys are checked and a bad one throws
 * `unreadable(path)`. Pure: no I/O.
 */
export function mapDetectResponse(json: unknown): MappedDetectResponse {
  const body = obj(json, "body");
  const requestId = str(body.request_id, "request_id");
  const model = str(body.model, "model");
  const detections = list(body.detections, "detections", mapDetection);
  const usage = mapUsage(obj(body.usage, "usage"));
  const modelMs = body.model_ms === undefined ? null : count(body.model_ms, "model_ms");
  const result: MappedDetectResponse = { requestId, model, detections, usage, modelMs };

  const placeholderText = body.placeholder_text;
  const placeholders = body.placeholders;
  if (placeholderText != null || placeholders != null) {
    result.placeholderText = str(placeholderText, "placeholder_text");
    result.placeholders = list(placeholders, "placeholders", mapPlaceholder);
  }

  const replacedText = body.replaced_text;
  const replacements = body.replacements;
  if (replacedText != null || replacements != null) {
    result.replacedText = str(replacedText, "replaced_text");
    result.replacements = list(replacements, "replacements", mapReplacement);
  }

  if (body.labels != null) result.labels = mapLabels(body.labels);

  return result;
}

export const NO_PLACEHOLDERS_MESSAGE =
  "The API response did not include placeholder text. The call ran and may have been billed.";
export const NO_LABELS_MESSAGE =
  "The API response did not include the label table. The call ran and may have been billed.";
export const NO_REPLACEMENTS_MESSAGE =
  "The API response did not include replaced text. The call ran and may have been billed.";

/**
 * Throws when a 200 response lacks the fields of the output that was sent (TS-15), so a
 * `PlaceholdersDetectResult` or `ReplaceDetectResult` never lacks its typed fields. `output` is the value
 * `#detect` read once and sent; any value other than "placeholders" or "replace" is not checked. Never adds
 * or deletes keys. `sentLabels` is true when the call sent a label table: the response must then carry one. No `cause`, and no text or response data in the error (R-25).
 */
export function assertOutputFields(result: MappedDetectResponse, output: unknown, sentLabels = false): void {
  if (output === "placeholders") {
    if (typeof result.placeholderText !== "string" || !Array.isArray(result.placeholders)) {
      throw new OpamiProtectError(NO_PLACEHOLDERS_MESSAGE, { mayHaveRun: true });
    }
    if (sentLabels && (typeof result.labels !== "object" || result.labels === null)) {
      throw new OpamiProtectError(NO_LABELS_MESSAGE, { mayHaveRun: true });
    }
  } else if (output === "replace") {
    if (typeof result.replacedText !== "string" || !Array.isArray(result.replacements)) {
      throw new OpamiProtectError(NO_REPLACEMENTS_MESSAGE, { mayHaveRun: true });
    }
  }
}

/**
 * Reads a `POST /v1/detect` response. Only the body read is wrapped (TS-24):
 * `ok` is read before it, `status` and `headers` after it, outside the wrapper.
 */
export async function handleDetectResponse(
  response: Response,
  signals: AttemptSignals = {},
): Promise<MappedDetectResponse> {
  if (response.ok) {
    const raw = await readBodyText(response, signals);
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      throw unreadable("body"); // no cause: V8's SyntaxError quotes the body
    }
    return mapDetectResponse(json);
  }
  const bodyText = await readBodyText(response, signals);
  throw apiErrorFromResponse(response.status, response.headers, bodyText);
}
