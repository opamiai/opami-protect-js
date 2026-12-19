// A fake Opami Protect detect API for the label table tests: it answers per request body, finds a fixed list of
// names, and reuses the label of a table entry (same spelling, or a first name that is the short form of exactly
// one known name). The SDK never redraws the text; it only sends the table and reads what this fake sends.
import { createMockApi, type RecordedRequest } from "./mock-api.js";

export interface WireEntry {
  placeholder: string;
  text: string;
  type?: string;
}
export interface WireTable {
  language?: string;
  entries?: WireEntry[];
}

export interface LabelsApiOptions {
  /** The names this API finds, longest first is not needed: they are tried in the order given. */
  names: string[];
  /** Wait before answering request n (1-based). */
  delay?: (n: number) => Promise<void> | undefined;
  /** Answer request n (1-based) with this instead (return undefined to answer normally). */
  override?: (n: number, recorded: RecordedRequest) => Response | undefined;
  /** Leave `labels` out of the answer. */
  omitLabels?: boolean;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Every request body of the fake, parsed. */
export function bodyOf(recorded: RecordedRequest): { text: string; output?: string; labels?: WireTable } {
  return JSON.parse(recorded.bodyText) as { text: string; output?: string; labels?: WireTable };
}

export function labelsApi(options: LabelsApiOptions) {
  let n = 0;
  const api = createMockApi(async (recorded) => {
    const call = ++n;
    await options.delay?.(call);
    const forced = options.override?.(call, recorded);
    if (forced !== undefined) return forced;
    const body = bodyOf(recorded);
    const table: WireTable = { language: body.labels?.language ?? "en", entries: [...(body.labels?.entries ?? [])] };
    const entries = table.entries!;
    const found: Array<{ start: number; end: number; name: string }> = [];
    for (const name of options.names) {
      let from = 0;
      for (;;) {
        const at = body.text.indexOf(name, from);
        if (at < 0) break;
        if (!found.some((f) => at < f.end && f.start < at + name.length)) found.push({ start: at, end: at + name.length, name });
        from = at + name.length;
      }
    }
    found.sort((a, b) => a.start - b.start);
    const used: string[] = [];
    let out = "";
    let pos = 0;
    for (const f of found) {
      let entry = entries.find((e) => e.text === f.name);
      if (entry === undefined) {
        const longer = entries.filter((e) => e.text.startsWith(`${f.name} `));
        const labels = new Set(longer.map((e) => e.placeholder));
        const placeholder =
          labels.size === 1
            ? [...labels][0]!
            : `[PERSON_${new Set(entries.map((e) => e.placeholder)).size + 1}]`;
        entry = { placeholder, text: f.name, type: f.name.includes(" ") ? "person.name.full" : "person.name.given" };
        entries.push(entry);
      }
      if (!used.includes(entry.placeholder)) used.push(entry.placeholder);
      out += body.text.slice(pos, f.start) + entry.placeholder;
      pos = f.end;
    }
    out += body.text.slice(pos);
    const first = (placeholder: string) => entries.find((e) => e.placeholder === placeholder)!;
    const response: Record<string, unknown> = {
      request_id: `req_${call}`,
      model: "protect-v1",
      detections: found.map((f, i) => ({ text: f.name, type: "person.name", start: f.start, end: f.end, entity_id: `person.name#${i + 1}` })),
      usage: { characters: Array.from(body.text).length, cost_eur: "0.00001000" },
      placeholder_text: out,
      placeholders: used.map((p) => ({ placeholder: p, entity_id: p, type: first(p).type ?? "person.name", text: first(p).text })),
    };
    if (body.labels !== undefined && !options.omitLabels) response["labels"] = table;
    return json(response);
  });
  return api;
}


/** An API error response, as the API sends it, with `Retry-After` when `retryAfter` is given. */
export function failure(status: number, code: string, options: { message?: string; retryAfter?: number } = {}): Response {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.retryAfter !== undefined) headers["retry-after"] = String(options.retryAfter);
  const message = options.message ?? `The API returned ${code}.`;
  return new Response(JSON.stringify({ error: { code, message } }), { status, headers });
}
