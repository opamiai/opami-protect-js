// A fake Opami Protect detect API for the Session tests (T-83): it answers per request body, finds known names,
// and draws `placeholder_text` with its own copy of the API renderer rule (pseudo.rs `render`); the SDK never
// redraws it, it only relabels what this fake sends.
import { createMockApi, type RecordedRequest } from "./mock-api.js";

export interface KnownName {
  text: string;
  type: string;
  /** The label prefix the API writes, e.g. "PERSON" or "PESSOA". */
  label: string;
}

export interface FakeApiOptions {
  /** The names found in every request (or per request: `(n, text) => names`, n 1-based). */
  names: KnownName[] | ((n: number, text: string) => KnownName[]);
  /** Code points above which the API answers 413 text_too_long. */
  maxChars?: number;
  /** Remember the keys that charged and answer 409 idempotency_key_reused when one comes again. */
  idempotency?: boolean;
  /** Answer request n (1-based) with this instead (return undefined to answer normally). */
  override?: (n: number, recorded: RecordedRequest) => Response | undefined;
  /** Wait before answering request n (1-based). */
  delay?: (n: number) => Promise<void> | undefined;
  /** Change the normal body before it is sent (for guard negatives). */
  edit?: (n: number, body: ApiBody) => void;
}

export interface ApiDetection {
  text: string;
  type: string;
  start: number;
  end: number;
  entity_id: string;
}
export interface ApiPlaceholder {
  placeholder: string;
  entity_id: string;
  type: string;
  text: string;
}
export interface ApiBody {
  request_id: string;
  model: string;
  detections: ApiDetection[];
  usage: { characters: number; cost_eur: string };
  placeholder_text: string;
  placeholders: ApiPlaceholder[];
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function errorResponse(status: number, code: string, message = `The API returned ${code}.`): Response {
  return json({ error: { code, message } }, status);
}

/** Every occurrence of `needle` in `text`, as code-point offsets. */
function find(text: string, needle: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const len = Array.from(needle).length;
  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at < 0) return out;
    const start = Array.from(text.slice(0, at)).length;
    out.push([start, start + len]);
    from = at + needle.length;
  }
}

/** The API's answer for `text`: detections, then the renderer walk over them. */
export function apiAnswer(text: string, names: KnownName[], requestId: string): ApiBody {
  const entityOf = new Map<string, string>();
  const detections: ApiDetection[] = [];
  for (const name of names) {
    for (const [start, end] of find(text, name.text)) {
      if (!entityOf.has(name.text)) entityOf.set(name.text, `${name.type}#${entityOf.size + 1}`);
      detections.push({ text: name.text, type: name.type, start, end, entity_id: entityOf.get(name.text)! });
    }
  }
  detections.sort((a, b) => a.start - b.start || a.end - b.end);
  const labelOf = new Map(names.map((n) => [n.text, n.label]));
  const cps = Array.from(text);
  const entries = new Map<string, ApiPlaceholder>();
  const counters = new Map<string, number>();
  let out = "";
  let cur = 0;
  for (const d of detections) {
    if (d.end <= cur) continue;
    if (d.start < cur) {
      cur = d.end;
      continue;
    }
    out += cps.slice(cur, d.start).join("");
    let entry = entries.get(d.entity_id);
    if (entry === undefined) {
      const prefix = labelOf.get(d.text)!;
      const n = (counters.get(prefix) ?? 0) + 1;
      counters.set(prefix, n);
      entry = { placeholder: `[${prefix}_${n}]`, entity_id: d.entity_id, type: d.type, text: d.text };
      entries.set(d.entity_id, entry);
    }
    out += entry.placeholder;
    cur = d.end;
  }
  out += cps.slice(cur).join("");
  const characters = cps.length;
  return {
    request_id: requestId,
    model: "protect-v1",
    detections,
    usage: { characters, cost_eur: `0.${String(characters).padStart(8, "0")}` },
    placeholder_text: out,
    placeholders: [...entries.values()],
  };
}

export function fakeApi(options: FakeApiOptions) {
  const charged = new Set<string>();
  let n = 0;
  const api = createMockApi(async (recorded) => {
    const k = ++n;
    await options.delay?.(k);
    const override = options.override?.(k, recorded);
    if (override !== undefined) return override;
    const key = recorded.headers.get("idempotency-key") ?? "";
    if (options.idempotency === true && charged.has(key)) return errorResponse(409, "idempotency_key_reused");
    const text = (JSON.parse(recorded.bodyText) as { text: string }).text;
    const length = Array.from(text).length;
    if (options.maxChars !== undefined && length > options.maxChars) return errorResponse(413, "text_too_long");
    if (/^\p{White_Space}*$/u.test(text)) return errorResponse(400, "invalid_text");
    const names = typeof options.names === "function" ? options.names(k, text) : options.names;
    const body = apiAnswer(text, names, `req_${k}`);
    options.edit?.(k, body);
    charged.add(key);
    return json(body);
  });
  return {
    api,
    /** The `text` of every request body, in order. */
    texts: () => api.requests.map((r) => (JSON.parse(r.bodyText) as { text: string }).text),
    /** The Idempotency-Key of every request, in order. */
    keys: () => api.requests.map((r) => r.headers.get("idempotency-key")),
  };
}

/** Filler of `n` code points made of words and spaces, no sentence end, no known name. */
export function filler(n: number, word = "lorem"): string {
  let s = "";
  while (s.length < n) s += `${word} `;
  return s.slice(0, n);
}
