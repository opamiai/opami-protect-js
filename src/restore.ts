/** One entry of a placeholders list. The `Placeholder` returned by the API fits as is. */
export interface RestorePlaceholder {
  /** The placeholder as written in the text, for example `"[PERSON_1]"`. */
  readonly placeholder: string;
  /** The original text of the entity's first mention. */
  readonly text: string;
}

/** A label table, as `labels` of a result: `restore()` reads the first entry of each placeholder. */
export interface RestoreLabels {
  readonly entries?: ReadonlyArray<RestorePlaceholder>;
}

const SINGLE_TOKEN = /^\[[^[\]]+\]$/;
const TOKEN = /\[[^[\]]+\]/g;

/**
 * Puts the original text back for every listed placeholder. The list is the `placeholders` of one result, or a
 * label table (the `labels` of a result): with a table, the first entry of each placeholder is the value that
 * comes back.
 *
 * - Exact match only: a token is replaced only when it is, character for
 *   character, a `placeholder` in the list. Case and language are as written,
 *   so `[person_1]` and `[PESSOA_1]` are not `[PERSON_1]`.
 * - One pass: the text is scanned once. Restored values are not scanned again,
 *   so a value that looks like a placeholder stays as it is.
 * - Unknown tokens are kept as written. `[PERSON_1]` never matches inside
 *   `[PERSON_10]`.
 * - Pure and synchronous: no network, no client, no API key needed.
 * - Limitation: each placeholder carries the text of the entity's first
 *   mention, so every mention comes back in that form (for example
 *   "José Silva" where the source later said "José").
 *
 * @throws {TypeError} when an argument has the wrong shape. Messages never
 * include the text or any value.
 */
export function restore(text: string, placeholders: ReadonlyArray<RestorePlaceholder> | RestoreLabels): string {
  if (typeof text !== "string") {
    throw new TypeError("restore: text must be a string");
  }
  if (!Array.isArray(placeholders)) {
    const table: unknown = placeholders;
    if (typeof table !== "object" || table === null) {
      throw new TypeError("restore: placeholders must be an array or a label table");
    }
    const entries: unknown = (table as { entries?: unknown }).entries;
    if (entries === undefined || entries === null) return text; // a new table, `{}`: nothing to put back
    if (!Array.isArray(entries)) throw new TypeError("restore: labels.entries must be an array");
    return restore(text, entries as ReadonlyArray<RestorePlaceholder>);
  }
  const map = new Map<string, string>();
  for (let i = 0; i < placeholders.length; i++) {
    const entry: unknown = placeholders[i];
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as { placeholder?: unknown }).placeholder !== "string" ||
      typeof (entry as { text?: unknown }).text !== "string"
    ) {
      throw new TypeError(`restore: placeholders[${i}] must have string placeholder and text`);
    }
    const { placeholder, text: original } = entry as RestorePlaceholder;
    if (SINGLE_TOKEN.test(placeholder) && !map.has(placeholder)) {
      map.set(placeholder, original);
    }
  }
  if (map.size === 0) return text;
  return text.replace(TOKEN, (tok) => map.get(tok) ?? tok);
}
