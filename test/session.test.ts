// T-83 / TS-47: client.session() and the Session class, against a fake API that answers per request body.
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  IdempotencyKeyReusedError,
  InvalidTextError,
  OpamiProtect,
  OpamiProtectError,
  RequestTooLargeError,
  Session,
  TextTooLongError,
  type SessionData,
} from "../src/index.js";
import { GUARD_MESSAGE, KEY_LENGTH_MESSAGE } from "../src/session.js";
import { MAX_CHARS_MESSAGE, splitText } from "../src/session-split.js";
import { clientWith, UUID4_RE } from "./helpers/mock-api.js";
import { errorResponse, fakeApi, filler, type KnownName } from "./helpers/session-api.js";

const PERSON = (text: string): KnownName => ({ text, type: "person.name", label: "PERSON" });
const ORG = (text: string): KnownName => ({ text, type: "org.name", label: "ORG" });

const cp = (s: string) => Array.from(s).length;

function setup(options: Parameters<typeof fakeApi>[0], session: { maxChars?: number } = {}, client: { maxRetries?: number } = {}) {
  const fake = fakeApi(options);
  const c = clientWith(fake.api, client);
  return { ...fake, client: c, session: c.session(session) };
}

/** Every detection points at its own text in the original, in both offset systems, and the map is one-to-one. */
function checkResult(text: string, result: Awaited<ReturnType<Session["protect"]>>, session: Session) {
  const cps = Array.from(text);
  for (const d of result.detections) {
    expect(text.slice(d.start, d.end)).toBe(d.text);
    expect(cps.slice(d.codePointStart, d.codePointEnd).join("")).toBe(d.text);
    expect(d.entityId).toMatch(/^\[[^[\]]+\]$/);
  }
  const all = session.placeholders;
  expect(new Set(all.map((e) => e.placeholder)).size).toBe(all.length);
  expect(new Set(all.map((e) => e.text)).size).toBe(all.length);
  for (const e of all) expect(e.entityId).toBe(e.placeholder);
}

describe("acceptance", () => {
  it("1. a 60,000-character text with the same name on page 1 and page 3: one label, exact restore", async () => {
    const page = (n: number) => `${filler(20_000, `café😀${n}`)}. `;
    const text = `Olá José Antônio 😀, ${page(1)}${page(2)} De novo José Antônio, ação! ${page(3)} Fim.`;
    expect(cp(text)).toBeGreaterThan(60_000);
    const { session, texts } = setup({ names: [PERSON("José Antônio")] });
    const result = await session.protect(text);
    expect(texts().length).toBeGreaterThanOrEqual(3);
    expect(result.placeholders).toEqual([
      { placeholder: "[PERSON_1]", entityId: "[PERSON_1]", type: "person.name", text: "José Antônio" },
    ]);
    expect(result.text.split("[PERSON_1]")).toHaveLength(3);
    expect(result.text).not.toContain("José Antônio");
    expect(result.detections).toHaveLength(2);
    expect(session.restore(result.text)).toBe(text);
    expect(result.restore(result.text)).toBe(text);
    checkResult(text, result, session);
  });

  it("2. two documents share labels; different people never share one (relabelled from the API's own numbers)", async () => {
    const { session } = setup({ names: [PERSON("Ana Silva"), PERSON("Bruno Costa"), PERSON("Carla Dias")] });
    const a = await session.protect("Ana Silva met Bruno Costa.");
    expect(a.text).toBe("[PERSON_1] met [PERSON_2].");
    const b = await session.protect("Carla Dias, then Bruno Costa and Ana Silva.");
    // the API answered [PERSON_1] for Carla here: the session gives her the next free number
    expect(b.text).toBe("[PERSON_3], then [PERSON_2] and [PERSON_1].");
    expect(b.placeholders.map((p) => p.placeholder)).toEqual(["[PERSON_3]", "[PERSON_2]", "[PERSON_1]"]);
    expect(session.placeholders.map((p) => [p.placeholder, p.text])).toEqual([
      ["[PERSON_1]", "Ana Silva"],
      ["[PERSON_2]", "Bruno Costa"],
      ["[PERSON_3]", "Carla Dias"],
    ]);
    expect(session.restore(b.text)).toBe("Carla Dias, then Bruno Costa and Ana Silva.");
    checkResult("Carla Dias, then Bruno Costa and Ana Silva.", b, session);
  });

  it("3. a name on a split border is found once, whole", async () => {
    // "Maria Fernanda" crosses the end of part 1, which only sees "Maria".
    const head = filler(990);
    const text = `${head}Maria Fernanda ${filler(1500)}`;
    const parts = splitText(text, 1000);
    expect(parts[0]!.cpEnd).toBeGreaterThan(990);
    expect(parts[0]!.cpEnd).toBeLessThan(1004);
    const { session } = setup({ names: [PERSON("Maria Fernanda"), PERSON("Maria")] }, { maxChars: 1000 });
    const result = await session.protect(text);
    const around = result.detections.filter((d) => d.codePointStart < 1004 && d.codePointEnd > 990);
    expect(around.map((d) => d.text)).toEqual(["Maria Fernanda"]);
    expect(session.placeholders.map((p) => p.text)).toEqual(["Maria Fernanda"]);
    expect(result.text).toBe(`${head}[PERSON_1] ${filler(1500)}`);
    expect(session.restore(result.text)).toBe(text);
  });

  it("4. restore with the merged map equals the original (several names over many parts, emoji, accents)", async () => {
    const names = ["Ana Silva", "João Gonçalves", "Zoë 😀 Müller", "Émile Zola"];
    let text = "";
    for (let i = 0; i < 40; i++) text += `${filler(300, "texto")}${names[i % names.length]} disse olá. `;
    const { session } = setup({ names: names.map(PERSON) }, { maxChars: 1000 });
    const result = await session.protect(text);
    expect(session.placeholders).toHaveLength(4);
    expect(session.restore(result.text)).toBe(text);
    checkResult(text, result, session);
  });

  it("5. no request carries the map, an earlier label or a session field", async () => {
    const { session, api, texts } = setup({ names: [PERSON("Ana Silva"), PERSON("Bruno Costa")] }, { maxChars: 1000 });
    const doc1 = `Ana Silva ${filler(2500)} Bruno Costa`;
    await session.protect(doc1, { exclude: ["contact.email"] });
    await session.protect("Bruno Costa again", { exclude: ["contact.email"] });
    for (const r of api.requests) {
      const body = JSON.parse(r.bodyText) as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(["model", "text", "exclude", "output"]);
      expect(body["output"]).toBe("placeholders");
      expect(r.bodyText).not.toMatch(/\[PERSON_|session|placeholders"\s*:\s*\[/i);
      const headerNames: string[] = [];
      r.headers.forEach((v, k) => {
        headerNames.push(k);
        expect(v).not.toMatch(/PERSON|Ana|Bruno/);
      });
      expect(headerNames.sort()).toEqual(["authorization", "content-type", "idempotency-key", "x-opami-client"]);
    }
    // every body text is exactly a slice of the document it came from
    const parts = splitText(doc1, 1000).filter((p) => !p.blank);
    expect(texts()).toEqual([...parts.map((p) => p.text), "Bruno Costa again"]);
  });

  it("6. a text under the limit makes exactly one request with the whole text", async () => {
    const { session, texts } = setup({ names: [PERSON("Ana Silva")] });
    const text = `Ana Silva ${filler(19_000)}`;
    const result = await session.protect(text);
    expect(texts()).toEqual([text]);
    expect(result.requestIds).toEqual(["req_1"]);
  });
});

describe("labels", () => {
  it("the first label for a spelling is kept across languages", async () => {
    let lang = "PERSON";
    const { session } = setup({ names: () => [{ text: "Ana Silva", type: "person.name", label: lang }, { text: "Rui Melo", type: "person.name", label: lang }] });
    expect((await session.protect("Ana Silva")).text).toBe("[PERSON_1]");
    lang = "PESSOA";
    const r = await session.protect("Rui Melo e Ana Silva");
    expect(r.text).toBe("[PESSOA_1] e [PERSON_1]");
  });

  it("numbers continue per prefix and never reuse a loaded label", async () => {
    const fake = fakeApi({ names: [PERSON("Novo Nome")] });
    const c = clientWith(fake.api);
    const s = Session.fromJSON(c, {
      version: 1,
      maxChars: 20_000,
      placeholders: [{ placeholder: "[PERSON_7]", entityId: "[PERSON_7]", type: "person.name", text: "Velho" }],
    });
    expect((await s.protect("Novo Nome")).text).toBe("[PERSON_8]");
  });

  it("the drawn text equals the API's placeholderText for a one-part text", async () => {
    const names = [PERSON("Ana"), PERSON("Ana Silva"), ORG("Silva Lda"), PERSON("Rui")];
    const text = "Ana Silva Lda paid Rui. Ana went home. Rui too.";
    const { session, client } = setup({ names });
    const own = await client.protect(text);
    const r = await session.protect(text);
    expect(r.text).toBe(own.text); // fresh session: the API's labels are the session's labels
    expect(r.detections.map((d) => [d.text, d.start, d.end])).toEqual(
      [...own.detections].sort((a, b) => a.start - b.start || a.end - b.end).map((d) => [d.text, d.start, d.end]),
    );
  });

  it("summed usage and costEur, requestIds in order", async () => {
    const { session, texts } = setup({ names: [] }, { maxChars: 1000 });
    const text = filler(2500);
    const r = await session.protect(text);
    const chars = texts().map(cp);
    expect(r.usage.characters).toBe(chars.reduce((a, b) => a + b, 0));
    expect(r.usage.costEur).toBe(`0.${String(r.usage.characters).padStart(8, "0")}`);
    expect(r.requestIds).toEqual(texts().map((_, i) => `req_${i + 1}`));
  });

  it("result restore is not enumerable and bound to this result's placeholders", async () => {
    const { session } = setup({ names: [PERSON("Ana Silva"), PERSON("Rui Melo")] });
    const a = await session.protect("Ana Silva");
    await session.protect("Rui Melo");
    expect(Object.keys(a)).toEqual(["text", "placeholders", "detections", "usage", "requestIds"]);
    expect(a.restore("[PERSON_1] [PERSON_2]")).toBe("Ana Silva [PERSON_2]");
    expect(session.restore("[PERSON_1] [PERSON_2]")).toBe("Ana Silva Rui Melo");
  });
});

describe("overlapping detections", () => {
  // Detections Ana Silva(0..9), Silvana Lda(4..15), Lda paid(12..20): the renderer writes one placeholder.
  const NAMES = [PERSON("Ana Silva"), ORG("Silvana Lda"), ORG("Lda paid")];
  const TEXT = "Ana Silvana Lda paid. Bye.";

  it("(a)(b)(e) one part with overlapping detections: no throw, API text relabelled, absorbed entity gets the cover label and no entry", async () => {
    const { session, client } = setup({ names: NAMES });
    const own = await client.protect(TEXT);
    expect(own.text).toBe("[PERSON_1]. Bye.");
    const r = await session.protect(TEXT);
    expect(r.text).toBe(own.text);
    expect(r.detections.map((d) => [d.text, d.entityId])).toEqual([
      ["Ana Silva", "[PERSON_1]"],
      ["Silvana Lda", "[PERSON_1]"],
      ["Lda paid", "[PERSON_1]"],
    ]);
    expect(session.placeholders).toHaveLength(1);
    expect(r.placeholders).toHaveLength(1);
  });

  it("(c) an absorbed entity whose spelling is already in the map keeps its earlier label", async () => {
    const { session } = setup({ names: NAMES });
    expect((await session.protect("We met Silvana Lda.")).text).toBe("We met [ORG_1].");
    const r = await session.protect(TEXT);
    expect(r.text.startsWith("[PERSON_1]")).toBe(true);
    expect(r.detections.find((d) => d.text === "Silvana Lda")!.entityId).toBe("[ORG_1]");
    expect(r.detections.find((d) => d.text === "Lda paid")!.entityId).toBe("[PERSON_1]");
    expect(r.placeholders.map((p) => p.placeholder)).toEqual(["[PERSON_1]"]);
    expect(session.placeholders).toHaveLength(2);
  });

  describe("(d) a later-part detection overlapping two kept earlier ones", () => {
    const head = filler(920);
    const text = `${head}Ana Silva Lda ${filler(1200)}`;
    const at = 920;

    it("replaces both when longer than each", async () => {
      const { session } = setup(
        { names: (n) => (n === 1 ? [PERSON("Ana Silva"), ORG("Lda")] : [ORG("Ana Silva Lda")]) },
        { maxChars: 1000 },
      );
      const r = await session.protect(text);
      const around = r.detections.filter((d) => d.codePointStart >= at && d.codePointEnd <= at + 13);
      expect(around.map((d) => d.text)).toEqual(["Ana Silva Lda"]);
      expect(session.placeholders.map((p) => p.text)).toEqual(["Ana Silva Lda"]);
      expect(session.restore(r.text)).toBe(text);
    });

    it("is dropped when it is not longer than one of them", async () => {
      const { session } = setup(
        { names: (n) => (n === 1 ? [PERSON("Ana Silva"), ORG("Silva Lda")] : [PERSON("Silva")]) },
        { maxChars: 1000 },
      );
      const r = await session.protect(text);
      expect(r.detections.map((d) => d.text)).toEqual(["Ana Silva", "Silva Lda"]);
      expect(r.detections.map((d) => d.entityId)).toEqual(["[PERSON_1]", "[PERSON_1]"]);
      expect(r.text).toBe(`${head}[PERSON_1] ${filler(1200)}`); // as the API itself draws it
    });

    it("a span found in both parts is kept once", async () => {
      const { session } = setup({ names: [PERSON("Ana Silva")] }, { maxChars: 1000 });
      const r = await session.protect(text);
      expect(r.detections).toHaveLength(1);
      expect(r.text).toBe(`${head}[PERSON_1] Lda ${filler(1200)}`);
    });
  });

  describe("(f) the guard", () => {
    const cases: Array<[string, (n: number, body: import("./helpers/session-api.js").ApiBody) => void]> = [
      ["a written span with no entry", (_n, b) => { b.placeholders = []; }],
      [
        "an entry with no written span",
        (_n, b) => {
          b.placeholders.push({ placeholder: "[PERSON_9]", entity_id: "ghost", type: "person.name", text: "Ghost" });
        },
      ],
      ["a changed placeholderText", (_n, b) => { b.placeholder_text += "!"; }],
    ];
    it.each(cases)("%s → the fixed OpamiProtectError, map unchanged", async (_name, edit) => {
      const { session } = setup({ names: [PERSON("Ana Silva")], edit });
      const err = await session.protect("Hello Ana Silva").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(OpamiProtectError);
      expect((err as OpamiProtectError).message).toBe(GUARD_MESSAGE);
      expect((err as OpamiProtectError).mayHaveRun).toBe(true);
      expect(session.placeholders).toEqual([]);
    });
  });
});

describe("413 and part errors", () => {
  it("(g) a 413 halves maxChars, re-splits the rest, keeps the lower value; requestIds and usage skip the 413", async () => {
    const text = `Ana Silva ${filler(4500)} Ana Silva`;
    const { session, api, keys } = setup(
      { names: [PERSON("Ana Silva")], override: (n) => (n === 2 ? errorResponse(413, "text_too_long") : undefined) },
      { maxChars: 2000 },
    );
    const r = await session.protect(text, { idempotencyKey: "doc" });
    expect(session.toJSON().maxChars).toBe(1000);
    const bodies = api.requests.map((q) => (JSON.parse(q.bodyText) as { text: string }).text);
    expect(cp(bodies[0]!)).toBeGreaterThan(1000); // sent at 2000
    for (const b of bodies.slice(2)) expect(cp(b)).toBeLessThanOrEqual(1000); // the rest at 1000
    expect(r.requestIds).not.toContain("req_2");
    expect(r.requestIds).toEqual(bodies.map((_, i) => `req_${i + 1}`).filter((id) => id !== "req_2"));
    const billed = bodies.filter((_, i) => i !== 1).reduce((s, b) => s + cp(b), 0);
    expect(r.usage.characters).toBe(billed);
    expect(keys()).toEqual(bodies.map((_, i) => `doc:${i + 1}`)); // the re-sent part takes the next number
    expect(r.text.split("[PERSON_1]")).toHaveLength(3);
    expect(session.restore(r.text)).toBe(text);
    // the lower value stays for later calls
    const next = await session.protect(filler(1500));
    expect(next.requestIds).toHaveLength(2);
  });

  it("a 413 at maxChars 1,000 is rethrown", async () => {
    const { session } = setup({ names: [], maxChars: 500 }, { maxChars: 1000 });
    await expect(session.protect(filler(800))).rejects.toBeInstanceOf(TextTooLongError);
    expect(session.toJSON().maxChars).toBe(1000);
  });

  it("(h) RequestTooLargeError from a part is rethrown unchanged, map and maxChars unchanged", async () => {
    const { session } = setup(
      { names: [PERSON("Ana Silva")], override: (n) => (n === 2 ? errorResponse(413, "request_too_large") : undefined) },
      { maxChars: 2000 },
    );
    await session.protect("Ana Silva");
    const before = session.toJSON();
    await expect(session.protect(`Rui ${filler(4000)}`)).rejects.toBeInstanceOf(RequestTooLargeError);
    expect(session.toJSON()).toEqual(before);
  });

  it("a failed part leaves the map unchanged; the next call is not blocked", async () => {
    const { session } = setup(
      { names: [PERSON("Ana Silva"), PERSON("Rui Melo")], override: (n) => (n === 3 ? errorResponse(400, "invalid_request") : undefined) },
      { maxChars: 1000 },
    );
    await session.protect("Ana Silva"); // request 1
    await expect(session.protect(`Rui Melo ${filler(1500)}`)).rejects.toBeInstanceOf(OpamiProtectError); // 2 ok, 3 fails
    expect(session.placeholders.map((p) => p.text)).toEqual(["Ana Silva"]);
    expect((await session.protect("Rui Melo")).text).toBe("[PERSON_2]");
  });

  it("calls on one session run in call order: the second call sends nothing until the first is done", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { session, texts } = setup({
      names: [PERSON("Ana Silva"), PERSON("Rui Melo")],
      delay: (n) => (n === 1 ? gate : undefined),
    });
    const first = session.protect("Rui Melo");
    const second = session.protect("Ana Silva");
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
    expect(texts()).toEqual(["Rui Melo"]);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(texts()).toEqual(["Rui Melo", "Ana Silva"]);
    expect(a.text).toBe("[PERSON_1]");
    expect(b.text).toBe("[PERSON_2]");
  });

  it("an abort between parts rejects with signal.reason and sends no further part", async () => {
    const controller = new AbortController();
    const reason = new Error("stop");
    const { session, api } = setup(
      {
        names: [],
        override: (n) => {
          if (n === 1) controller.abort(reason);
          return undefined;
        },
      },
      { maxChars: 1000 },
    );
    // the abort lands while request 1 is answered: request 1's own response may or may not be used, but no part 2
    await expect(session.protect(filler(2500), { signal: controller.signal })).rejects.toBe(reason);
    expect(api.requests).toHaveLength(1);
    expect(session.placeholders).toEqual([]);
  });

  it("non-string text: the same OpamiProtectError as protect(), before any request", async () => {
    const { session, api } = setup({ names: [] });
    await expect(session.protect(42 as unknown as string)).rejects.toBeInstanceOf(OpamiProtectError);
    expect(api.requests).toHaveLength(0);
  });
});

describe("idempotencyKey", () => {
  it("(i) a 3-part call sends <key>:1..3; a one-part text sends <key>:1; no key → one UUID4 per part", async () => {
    const { session, keys, api } = setup({ names: [] }, { maxChars: 1000 });
    const text = filler(2400);
    expect(splitText(text, 1000)).toHaveLength(3);
    await session.protect(text, { idempotencyKey: "order-7" });
    expect(keys()).toEqual(["order-7:1", "order-7:2", "order-7:3"]);
    await session.protect("short", { idempotencyKey: "order-8" });
    expect(keys().at(-1)).toBe("order-8:1");
    api.requests.length = 0;
    await session.protect(text);
    const k = keys();
    expect(k).toHaveLength(3);
    for (const key of k) expect(key).toMatch(UUID4_RE);
    expect(new Set(k).size).toBe(3);
  });

  it("(i) a retried request resends its own key", async () => {
    const fake = fakeApi({
      names: [],
      override: (n) =>
        n === 2
          ? new Response(JSON.stringify({ error: { code: "service_unavailable", message: "x" } }), {
              status: 503,
              headers: { "content-type": "application/json", "retry-after": "0" },
            })
          : undefined,
    });
    const session = clientWith(fake.api).session({ maxChars: 1000 });
    await session.protect(filler(1500), { idempotencyKey: "k" });
    expect(fake.keys()).toEqual(["k:1", "k:2", "k:2"]);
  });

  it("(j) a 240-character key is accepted; 241, 255 and \"\" throw the fixed RangeError with no request", async () => {
    const { session, keys, api } = setup({ names: [PERSON("Ana Silva")] }, { maxChars: 1000 });
    const k240 = "k".repeat(240);
    await session.protect(`Ana Silva ${filler(1500)}`, { idempotencyKey: k240 });
    expect(keys()).toEqual([`${k240}:1`, `${k240}:2`]);
    const before = session.toJSON();
    const sent = api.requests.length;
    for (const bad of ["x".repeat(241), "y".repeat(255), ""]) {
      const err = await session.protect("Ana Silva", { idempotencyKey: bad }).catch((e: unknown) => e);
      expect(err).toEqual(new RangeError(KEY_LENGTH_MESSAGE));
      if (bad !== "") expect((err as Error).message).not.toContain(bad);
    }
    expect(api.requests).toHaveLength(sent);
    expect(session.toJSON()).toEqual(before);
  });

  it("(k) a re-run with the same key fails at <key>:1 with IdempotencyKeyReusedError; a new key succeeds and bills part 1 again", async () => {
    let failPart2 = true;
    const fake = fakeApi({
      names: [PERSON("Ana Silva")],
      idempotency: true,
      override: (n, r) =>
        failPart2 && r.headers.get("idempotency-key") === "run:2" ? errorResponse(400, "invalid_request") : undefined,
    });
    const session = clientWith(fake.api).session({ maxChars: 1000 });
    const text = `Ana Silva ${filler(1500)}`;
    await expect(session.protect(text, { idempotencyKey: "run" })).rejects.toBeInstanceOf(OpamiProtectError);
    expect(session.placeholders).toEqual([]);
    failPart2 = false;
    const sent = fake.api.requests.length;
    await expect(session.protect(text, { idempotencyKey: "run" })).rejects.toBeInstanceOf(IdempotencyKeyReusedError);
    expect(fake.keys().slice(sent)).toEqual(["run:1"]);
    expect(session.placeholders).toEqual([]);
    const ok = await session.protect(text, { idempotencyKey: "run-2" });
    expect(fake.keys().slice(sent + 1)).toEqual(["run-2:1", "run-2:2"]);
    expect(ok.usage.characters).toBe(fake.texts().slice(sent + 1).reduce((s, t) => s + cp(t), 0));
    expect(session.placeholders.map((p) => p.text)).toEqual(["Ana Silva"]);
  });
});

describe("blank parts", () => {
  it("(l) a long whitespace run between two names: no blank request, no gap in the keys, exact restore", async () => {
    const gap = " \n".repeat(25_000);
    const text = `Ana Silva ${gap} Ana Silva`;
    const { session, texts, keys } = setup({ names: [PERSON("Ana Silva")] });
    const r = await session.protect(text, { idempotencyKey: "doc" });
    for (const t of texts()) expect(/^\p{White_Space}*$/u.test(t)).toBe(false);
    expect(keys()).toEqual(["doc:1", "doc:2"]);
    expect(r.requestIds).toEqual(["req_1", "req_2"]);
    expect(r.usage.characters).toBe(texts().reduce((s, t) => s + cp(t), 0));
    expect(r.placeholders).toHaveLength(1);
    expect(r.text).toBe(`[PERSON_1] ${gap} [PERSON_1]`);
    expect(session.restore(r.text)).toBe(text);
  });

  it("(m) a part of U+FEFF is sent; a part of U+0085 and U+3000 is not", async () => {
    const a = setup({ names: [PERSON("Ana Silva")] }, { maxChars: 1000 });
    const feff = `Ana Silva ${"\uFEFF".repeat(3000)} Ana Silva`;
    await a.session.protect(feff);
    expect(a.texts().some((t) => /^\uFEFF+$/u.test(t))).toBe(true);
    const b = setup({ names: [PERSON("Ana Silva")] }, { maxChars: 1000 });
    const ws = `Ana Silva ${"\u0085\u3000".repeat(1500)} Ana Silva`;
    const r = await b.session.protect(ws);
    expect(b.texts()).toHaveLength(2);
    expect(b.session.restore(r.text)).toBe(ws);
  });

  it("(n) a one-part blank text and a multi-part all-whitespace text each send one request and reject with InvalidTextError", async () => {
    const { session, texts } = setup({ names: [] }, { maxChars: 1000 });
    await expect(session.protect("   ")).rejects.toBeInstanceOf(InvalidTextError);
    expect(texts()).toEqual(["   "]);
    await expect(session.protect(" ".repeat(5000))).rejects.toBeInstanceOf(InvalidTextError);
    expect(texts()).toHaveLength(2);
    expect(cp(texts()[1]!)).toBeLessThanOrEqual(1000);
    expect(session.placeholders).toEqual([]);
  });
});

describe("storing and loading", () => {
  it("toJSON → JSON → fromJSON keeps numbering and linking", async () => {
    const fake = fakeApi({ names: [PERSON("Ana Silva"), PERSON("Rui Melo"), ORG("Opami Lda")] });
    const client = clientWith(fake.api);
    const s1 = client.session({ maxChars: 5000 });
    await s1.protect("Ana Silva works at Opami Lda.");
    const data = JSON.parse(JSON.stringify(s1)) as SessionData;
    expect(data).toEqual(s1.toJSON());
    expect(data.version).toBe(1);
    expect(data.maxChars).toBe(5000);
    const s2 = Session.fromJSON(client, data);
    const r = await s2.protect("Rui Melo and Ana Silva.");
    expect(r.text).toBe("[PERSON_2] and [PERSON_1].");
    expect(s2.placeholders.map((p) => p.placeholder)).toEqual(["[PERSON_1]", "[ORG_1]", "[PERSON_2]"]);
    expect(s1.placeholders).toHaveLength(2); // independent
  });

  it("fromJSON refuses bad data with a TypeError naming only the field or index", () => {
    const client = new OpamiProtect({ apiKey: "opk_x", fetch: async () => new Response("") });
    const entry = (placeholder: string, text: string) => ({ placeholder, entityId: placeholder, type: "t", text });
    const bad: Array<[unknown, string]> = [
      [null, "session: data must be an object"],
      [{ version: 2, maxChars: 1000, placeholders: [] }, "session: version must be 1"],
      [{ version: 1, maxChars: 999, placeholders: [] }, MAX_CHARS_MESSAGE],
      [{ version: 1, maxChars: 1000, placeholders: {} }, "session: placeholders must be an array"],
      [{ version: 1, maxChars: 1000, placeholders: ["SECRET"] }, "session: placeholders[0] must be an object"],
      [{ version: 1, maxChars: 1000, placeholders: [{ placeholder: "[A_1]", type: "t" }] }, "session: placeholders[0] must have string placeholder, type and text"],
      [{ version: 1, maxChars: 1000, placeholders: [entry("SECRET_1", "Ana")] }, "session: placeholders[0].placeholder must be one [...] token"],
      [{ version: 1, maxChars: 1000, placeholders: [entry("[A_1]", "Ana"), entry("[A_1]", "Rui")] }, "session: placeholders[1] repeats a placeholder"],
      [{ version: 1, maxChars: 1000, placeholders: [entry("[A_1]", "Ana"), entry("[A_2]", "Ana")] }, "session: placeholders[1] repeats a text"],
    ];
    for (const [data, message] of bad) {
      expect(() => Session.fromJSON(client, data as SessionData)).toThrow(new TypeError(message));
    }
    expect(() => Session.fromJSON({} as OpamiProtect, { version: 1, maxChars: 1000, placeholders: [] })).toThrow(TypeError);
  });

  it("client.session() checks maxChars with the fixed RangeError", () => {
    const client = new OpamiProtect({ apiKey: "opk_x", fetch: async () => new Response("") });
    for (const bad of [999, 1_000_001, 1500.5, "2000"]) {
      expect(() => client.session({ maxChars: bad as number })).toThrow(new RangeError(MAX_CHARS_MESSAGE));
    }
    expect(client.session().toJSON()).toEqual({ version: 1, maxChars: 20_000, placeholders: [] });
    expect(client.session({ maxChars: 1000 }).toJSON().maxChars).toBe(1000);
  });

  it("new Session() is not public", () => {
    const client = new OpamiProtect({ apiKey: "opk_x", fetch: async () => new Response("") });
    const Ctor = Session as unknown as new (...a: unknown[]) => Session;
    expect(() => new Ctor(Symbol("OpamiProtectSession"), client, 1000)).toThrow(TypeError);
  });

  it("placeholders is a fresh copy", async () => {
    const { session } = setup({ names: [PERSON("Ana Silva")] });
    await session.protect("Ana Silva");
    const p = session.placeholders;
    p[0]!.text = "changed";
    p.push({ placeholder: "[X_1]", entityId: "[X_1]", type: "t", text: "x" });
    expect(session.placeholders).toEqual([
      { placeholder: "[PERSON_1]", entityId: "[PERSON_1]", type: "person.name", text: "Ana Silva" },
    ]);
  });

  it("util.inspect(session) and String(session) show no real value", async () => {
    const { session } = setup({ names: [PERSON("Ana Silva")] });
    await session.protect("Ana Silva");
    expect(inspect(session)).toBe("OpamiProtectSession { entries: 1 }");
    expect(inspect(session, { showHidden: true, depth: Infinity })).not.toContain("Ana");
    expect(String(session)).toBe("[object OpamiProtectSession]");
    expect(`${session}`).not.toContain("Ana");
  });
});
